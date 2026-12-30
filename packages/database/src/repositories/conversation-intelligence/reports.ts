import { and, db, desc, eq, inArray, or, type SQL, sql } from "../../client"
import {
  conversationAnalysisModel as analysis,
  customerCommitmentModel as commitment,
  conversationModel as conversation,
  conversationEpisodeModel as episode,
  customerIssueEventModel as event,
  inboxModel as inbox,
  customerIssueModel as issue,
  customerIssueOccurrenceModel as occurrence,
} from "../../schema"

type ReportWindow = {
  workspaceId: string
  previousFrom: Date
  /** Start of the current period; [previousFrom, from) is the previous one. */
  from: Date
  to: Date
  /** IANA timezone that defines report days. */
  timezone: string
  scope?: SQL
  inboxIds?: string[]
  channels?: string[]
}

function visibleEpisodes(input: ReportWindow) {
  return db
    .select({ id: episode.id })
    .from(episode)
    .innerJoin(
      conversation,
      and(
        eq(conversation.id, episode.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
      ),
    )
    .innerJoin(
      inbox,
      and(
        eq(inbox.id, episode.inboxId),
        eq(inbox.workspaceId, input.workspaceId),
      ),
    )
    .where(
      and(
        eq(episode.workspaceId, input.workspaceId),
        input.scope,
        input.inboxIds?.length
          ? inArray(episode.inboxId, input.inboxIds)
          : undefined,
        input.channels?.length
          ? inArray(inbox.channel, input.channels)
          : undefined,
      ),
    )
}

const limit = 10_001
/** Return null on overflow before passing an oversized cohort into the next query. */
export const intelligenceReportRepository = {
  visibleEpisodes,
  async load(input: ReportWindow) {
    const { workspaceId, previousFrom, from, to, timezone } = input
    const visible = visibleEpisodes(input)
    const period = (field: SQL) =>
      sql`${field} >= ${previousFrom} AND ${field} < ${to}`
    const eventPeriod = period(sql`${event.createdAt}`)
    // Which of the two compared periods a row falls in.
    const bucket = (field: SQL) => sql`(${field} >= ${from})`
    const relevantCommitment = or(
      eq(commitment.state, "PENDING"),
      period(sql`${commitment.createdAt}`),
      period(sql`${commitment.verifiedAt}`),
    )
    // An issue is indivisible: do not expose it through just one accessible occurrence.
    const accessible = sql`NOT EXISTS (SELECT 1 FROM ${occurrence} o WHERE o."workspaceId"=${workspaceId} AND o."issueId"=${issue.id} AND o."episodeId" NOT IN (${visible}))
      AND NOT EXISTS (SELECT 1 FROM ${commitment} c WHERE c."workspaceId"=${workspaceId} AND c."issueId"=${issue.id} AND c."episodeId" NOT IN (${visible}))`
    const eventIssues = db
      .select({ id: event.issueId })
      .from(event)
      .where(and(eq(event.workspaceId, workspaceId), eventPeriod))
    const historicalIssues = db
      .select({ id: issue.canonicalId })
      .from(issue)
      .where(
        and(
          eq(issue.workspaceId, workspaceId),
          sql`${issue.canonicalId} IS NOT NULL`,
          or(
            period(sql`${issue.firstReportedAt}`),
            period(sql`${issue.firstResolvedAt}`),
            inArray(issue.id, eventIssues),
          ),
        ),
      )
    const scopedIssues = db
      .select({ id: issue.id })
      .from(issue)
      .innerJoin(inbox, eq(inbox.id, issue.inboxId))
      .where(
        and(
          eq(issue.workspaceId, workspaceId),
          eq(inbox.workspaceId, workspaceId),
          input.inboxIds?.length
            ? inArray(issue.inboxId, input.inboxIds)
            : undefined,
          input.channels?.length
            ? inArray(inbox.channel, input.channels)
            : undefined,
          accessible,
          or(
            and(eq(issue.state, "OPEN"), sql`${issue.outcome} <> 'RESOLVED'`),
            period(sql`${issue.firstReportedAt}`),
            period(sql`${issue.firstResolvedAt}`),
            inArray(issue.id, eventIssues),
            inArray(issue.id, historicalIssues),
            inArray(
              issue.id,
              db
                .select({ id: commitment.issueId })
                .from(commitment)
                .where(
                  and(
                    eq(commitment.workspaceId, workspaceId),
                    relevantCommitment,
                  ),
                ),
            ),
          ),
        ),
      )
    const issues = await db
      .select()
      .from(issue)
      .where(inArray(issue.id, scopedIssues))
      .limit(limit)
    if (issues.length === limit) {
      return null
    }
    const ids = issues.map((item) => item.id)
    const [occurrences, commitments] = await Promise.all([
      db
        .select({
          issueId: occurrence.issueId,
          analysisId: occurrence.analysisId,
        })
        .from(occurrence)
        .where(
          and(
            eq(occurrence.workspaceId, workspaceId),
            inArray(occurrence.issueId, ids),
          ),
        )
        .limit(limit),
      db
        .select({
          id: commitment.id,
          issueId: commitment.issueId,
          analysisId: commitment.analysisId,
          state: commitment.state,
          verifiedAt: commitment.verifiedAt,
          createdAt: commitment.createdAt,
          responsibleParty: commitment.responsibleParty,
          dueAt: commitment.dueAt,
        })
        .from(commitment)
        .where(
          and(
            eq(commitment.workspaceId, workspaceId),
            inArray(commitment.episodeId, visible),
            or(
              inArray(commitment.issueId, ids),
              and(sql`${commitment.issueId} IS NULL`, relevantCommitment),
            ),
          ),
        )
        .limit(limit),
    ])
    if (occurrences.length === limit || commitments.length === limit) {
      return null
    }
    const aliasIds = issues
      .filter((item) => item.canonicalId)
      .map((item) => item.id)
    // An analysis that left the outcome unchanged matters only as the issue's
    // last state of a report day; outcome changes and staff events always count.
    // row_number, not DISTINCT ON: each bound parameter is a distinct expression.
    const lastDailyDetections = sql`SELECT d.id FROM (
      SELECT ${event.id} AS id, row_number() OVER (
        PARTITION BY ${event.issueId}, ${bucket(sql`${event.createdAt}`)},
          (${event.createdAt} AT TIME ZONE ${timezone})::date
        ORDER BY ${event.createdAt} DESC, ${event.id} DESC
      ) AS rank
      FROM ${event}
      WHERE ${and(
        eq(event.workspaceId, workspaceId),
        eq(event.type, "DETECTED"),
        eventPeriod,
        inArray(event.issueId, ids),
      )}
    ) d WHERE d.rank = 1`
    const events = await db
      .select()
      .from(event)
      .where(
        and(
          eq(event.workspaceId, workspaceId),
          or(
            and(
              eventPeriod,
              inArray(event.issueId, ids),
              or(
                sql`${event.type} <> 'DETECTED'`,
                sql`coalesce(${event.payload}->>'outcomeChanged','true') <> 'false'`,
                sql`${event.id} IN (${lastDailyDetections})`,
              ),
            ),
            // A later merge changed the live canonicalId, but not these issues' identity at period end.
            aliasIds.length
              ? and(
                  or(
                    eq(event.type, "MERGE"),
                    sql`${event.payload}->>'redirected' = 'true'`,
                  ),
                  sql`${event.createdAt} >= ${to}`,
                  inArray(sql<string>`${event.payload}->>'sourceId'`, aliasIds),
                )
              : undefined,
            and(
              eq(event.type, "VERIFY"),
              inArray(
                event.commitmentId,
                commitments
                  .filter((item) => item.state === "VERIFIED")
                  .map((item) => item.id),
              ),
            ),
          ),
        ),
      )
      .limit(limit)
    if (events.length === limit) {
      return null
    }
    const linked = new Set(
      [...occurrences, ...commitments].flatMap((item) =>
        item.analysisId ? [item.analysisId] : [],
      ),
    )
    for (const row of events) {
      if (
        row.type === "DETECTED" &&
        typeof row.payload.analysisId === "string"
      ) {
        linked.add(row.payload.analysisId)
      }
      if (row.type !== "VERIFY") {
        continue
      }
      const request = row.payload.request
      if (request && typeof request === "object" && "evidence" in request) {
        const evidence = request.evidence
        if (
          evidence &&
          typeof evidence === "object" &&
          "analysisId" in evidence &&
          typeof evidence.analysisId === "string"
        ) {
          linked.add(evidence.analysisId)
        }
      }
    }
    // Each period reads only the newest version of an episode.
    const latestVersions = sql`SELECT v.id FROM (
      SELECT ${analysis.id} AS id, row_number() OVER (
        PARTITION BY ${analysis.episodeId}, ${bucket(sql`${analysis.analyzedAt}`)}
        ORDER BY ${analysis.versionNo} DESC
      ) AS rank
      FROM ${analysis}
      WHERE ${and(
        eq(analysis.workspaceId, workspaceId),
        inArray(analysis.episodeId, visible),
        period(sql`${analysis.analyzedAt}`),
      )}
    ) v WHERE v.rank = 1`
    // B4 dates a finding by its unbroken run of versions per conversation. That
    // needs every window version of a conversation with findings, plus its last
    // earlier version: a run already open then started before both periods.
    const findingChats = db
      .select({ id: episode.conversationId })
      .from(analysis)
      .innerJoin(episode, eq(episode.id, analysis.episodeId))
      .where(
        and(
          eq(analysis.workspaceId, workspaceId),
          inArray(episode.id, visible),
          period(sql`${analysis.analyzedAt}`),
          sql`jsonb_array_length(${analysis.details}->'findings')>0`,
        ),
      )
    const earlierRuns = db
      .selectDistinctOn([episode.conversationId], { id: analysis.id })
      .from(analysis)
      .innerJoin(episode, eq(episode.id, analysis.episodeId))
      .where(
        and(
          eq(analysis.workspaceId, workspaceId),
          inArray(episode.id, visible),
          inArray(episode.conversationId, findingChats),
          sql`${analysis.analyzedAt} < ${previousFrom}`,
        ),
      )
      .orderBy(
        episode.conversationId,
        desc(analysis.analyzedAt),
        desc(analysis.id),
      )
    const rows = await db
      .select({
        analysis: {
          id: analysis.id,
          episodeId: analysis.episodeId,
          sources: analysis.sources,
          versionNo: analysis.versionNo,
          analyzedAt: analysis.analyzedAt,
          output: sql<
            Pick<typeof analysis.$inferSelect.output, "outcome">
          >`jsonb_build_object('outcome', ${analysis.output}->'outcome')`,
          details: sql<Pick<
            NonNullable<typeof analysis.$inferSelect.details>,
            "sentiment" | "findings"
          > | null>`jsonb_build_object('sentiment',${analysis.details}->'sentiment','findings',${analysis.details}->'findings')`,
        },
      })
      .from(analysis)
      .innerJoin(episode, eq(episode.id, analysis.episodeId))
      .where(
        and(
          eq(analysis.workspaceId, workspaceId),
          inArray(analysis.episodeId, visible),
          or(
            sql`${analysis.id} IN (${latestVersions})`,
            inArray(analysis.id, [...linked]),
            and(
              period(sql`${analysis.analyzedAt}`),
              inArray(episode.conversationId, findingChats),
            ),
            inArray(analysis.id, earlierRuns),
          ),
        ),
      )
      .limit(limit)
    if (rows.length === limit) {
      return null
    }
    const analyses = rows.map((row) => row.analysis)
    const episodes = await db
      .select({
        id: episode.id,
        workspaceId: episode.workspaceId,
        conversationId: episode.conversationId,
        contactId: episode.contactId,
        startedAt: episode.startedAt,
        jobState: episode.jobState,
      })
      .from(episode)
      .where(
        and(
          inArray(episode.id, visible),
          or(
            period(sql`${episode.startedAt}`),
            inArray(episode.id, [
              ...new Set(analyses.map((item) => item.episodeId)),
            ]),
          ),
        ),
      )
      .limit(limit)
    return episodes.length === limit
      ? null
      : { issues, occurrences, events, commitments, analyses, episodes }
  },
}
