import {
  and,
  type DatabaseClient,
  db,
  desc,
  eq,
  inArray,
  lt,
  type SQL,
  sql,
} from "../../client"
import {
  conversationAnalysisModel as analysis,
  customerCommitmentModel as commitment,
  conversationModel as conversation,
  conversationEpisodeModel as episode,
  customerIssueEventModel as event,
  customerIssueModel as issue,
  customerIssueOccurrenceModel as occurrence,
} from "../../schema"

const first = <T>(rows: T[]) => {
  const row = rows[0]
  if (!row) {
    throw new Error("Issue write returned no row")
  }
  return row
}
export const customerIssueRepository = {
  async issueSources(
    workspaceId: string,
    ids: string[],
    tx: DatabaseClient = db,
  ) {
    const limit = 500 * ids.length + 1
    const [occurrences, commitments] = await Promise.all([
      tx.query.customerIssueOccurrenceModel.findMany({
        where: { workspaceId, issueId: { in: ids } },
        orderBy: { id: "asc" },
        limit,
      }),
      tx.query.customerCommitmentModel.findMany({
        where: { workspaceId, issueId: { in: ids } },
        orderBy: { id: "desc" },
        limit,
      }),
    ])
    return { occurrences, commitments }
  },
  verifications(workspaceId: string, ids: string[], tx: DatabaseClient = db) {
    return tx
      .selectDistinctOn([event.commitmentId])
      .from(event)
      .where(
        and(
          eq(event.workspaceId, workspaceId),
          eq(event.type, "VERIFY"),
          inArray(event.commitmentId, ids),
        ),
      )
      .orderBy(event.commitmentId, desc(event.id))
  },
  analyses(
    workspaceId: string,
    ids: string[],
    scope?: SQL,
    tx: DatabaseClient = db,
  ) {
    return tx
      .select({ analysis, episode })
      .from(analysis)
      .innerJoin(
        episode,
        and(
          eq(episode.id, analysis.episodeId),
          eq(episode.workspaceId, workspaceId),
        ),
      )
      .innerJoin(
        conversation,
        and(
          eq(conversation.id, episode.conversationId),
          eq(conversation.workspaceId, workspaceId),
        ),
      )
      .where(
        and(
          eq(analysis.workspaceId, workspaceId),
          inArray(analysis.id, ids),
          scope,
        ),
      )
  },
  async redirectAliases(
    workspaceId: string,
    sourceId: string,
    targetId: string,
    tx: DatabaseClient,
  ) {
    const aliases = await tx.query.customerIssueModel.findMany({
      where: { workspaceId, canonicalId: sourceId },
      columns: { id: true },
      limit: 501,
    })
    if (aliases.length > 500) {
      throw new Error("Issue alias limit exceeded")
    }
    if (aliases.length) {
      await tx
        .update(issue)
        .set({ canonicalId: targetId })
        .where(
          and(
            eq(issue.workspaceId, workspaceId),
            inArray(
              issue.id,
              aliases.map((item) => item.id),
            ),
          ),
        )
    }
  },
  async removeDetections(
    workspaceId: string,
    analysisIds: string[],
    tx: DatabaseClient,
  ) {
    const affected = await tx
      .select({ issueId: occurrence.issueId })
      .from(occurrence)
      .where(
        and(
          eq(occurrence.workspaceId, workspaceId),
          inArray(occurrence.analysisId, analysisIds),
        ),
      )
    // A reanalysis may already have replaced the original occurrence.
    const removed = await tx
      .delete(event)
      .where(
        and(
          eq(event.workspaceId, workspaceId),
          eq(event.type, "DETECTED"),
          inArray(sql<string>`${event.payload}->>'analysisId'`, analysisIds),
        ),
      )
      .returning({ issueId: event.issueId })
    return new Set(
      [...affected, ...removed].flatMap((row) =>
        row.issueId ? [row.issueId] : [],
      ),
    )
  },
  /**
   * Explicit staff corrections still in force. Analysis aggregates (DETECTED) do
   * not end a correction; only a manual merge, move, split or accepted review does.
   */
  async retainedHistory(
    workspaceId: string,
    issueId: string,
    tx: DatabaseClient,
  ) {
    const scope = and(
      eq(event.workspaceId, workspaceId),
      eq(event.issueId, issueId),
    )
    const [first] = await tx
      .select({ at: event.createdAt })
      .from(event)
      .where(
        and(
          scope,
          sql`${event.payload}->>'outcome' = 'RESOLVED'`,
          sql`coalesce(${event.payload}->>'outcomeChanged','true') = 'true'`,
          sql`(${event.type} <> 'REVIEW' OR ${event.payload}->'request'->>'acceptMatch' = 'true')`,
        ),
      )
      .orderBy(event.createdAt, event.id)
      .limit(1)
    // Keep the latest explicit correction per field since the last surviving aggregate.
    const [aggregate] = await tx
      .select({ id: event.id })
      .from(event)
      .where(
        and(
          scope,
          sql`(${event.type} IN ('MERGE','MOVE','SPLIT') OR
        (${event.type}='REVIEW' AND ${event.payload}->'request'->>'acceptMatch' = 'true'))`,
        ),
      )
      .orderBy(desc(event.id))
      .limit(1)
    const mask = sql`(${event.type} = 'REOPEN', ${event.payload}->'request'->>'outcome' IS NOT NULL,
      ${event.payload}->'request'->>'priority' IS NOT NULL,${event.payload}->'request'->>'state' IS NOT NULL)`
    const corrections = await tx
      .selectDistinctOn([mask], {
        id: event.id,
        type: event.type,
        payload: event.payload,
        createdAt: event.createdAt,
      })
      .from(event)
      .where(
        and(
          scope,
          inArray(event.type, ["CORRECT", "REOPEN"]),
          aggregate ? sql`${event.id} > ${aggregate.id}` : undefined,
        ),
      )
      .orderBy(mask, desc(event.id))
    return { firstResolvedAt: first?.at ?? null, corrections }
  },
  /** Removes source-less issues. One a person acted on keeps its history. */
  async pruneOrphans(workspaceId: string, tx: DatabaseClient) {
    await tx.execute(sql`DELETE FROM ${issue} WHERE ${issue.id} IN (
      SELECT i.id FROM "CustomerIssue" i WHERE i."workspaceId" = ${workspaceId} AND i."canonicalId" IS NULL
      AND NOT EXISTS (SELECT 1 FROM "CustomerIssueOccurrence" o WHERE o."issueId" = i.id)
      AND NOT EXISTS (SELECT 1 FROM "CustomerCommitment" c WHERE c."issueId" = i.id)
      AND NOT EXISTS (SELECT 1 FROM "CustomerIssueEvent" e WHERE e."workspaceId" = ${workspaceId} AND e."issueId" = i.id AND e.actor <> 'analysis')
      LIMIT 100)`)
  },
  /**
   * Before analyses are deleted: a pending commitment exists only as AI
   * evidence and goes with them; a handled one survives (its FK sets null).
   */
  async removePendingCommitments(
    workspaceId: string,
    analysisIds: string[],
    tx: DatabaseClient,
  ) {
    await tx
      .delete(commitment)
      .where(
        and(
          eq(commitment.workspaceId, workspaceId),
          eq(commitment.state, "PENDING"),
          inArray(commitment.analysisId, analysisIds),
        ),
      )
  },
  /** Conversation of each episode the caller may read, for sources without an analysis. */
  readableEpisodes(
    workspaceId: string,
    ids: string[],
    scope?: SQL,
    tx: DatabaseClient = db,
  ) {
    return tx
      .select({ id: episode.id, conversationId: episode.conversationId })
      .from(episode)
      .innerJoin(
        conversation,
        and(
          eq(conversation.id, episode.conversationId),
          eq(conversation.workspaceId, workspaceId),
        ),
      )
      .where(
        and(
          eq(episode.workspaceId, workspaceId),
          inArray(episode.id, ids),
          scope,
        ),
      )
  },
  list(
    workspaceId: string,
    contactId: string,
    inboxId: string,
    before?: string,
    tx: DatabaseClient = db,
    sort?: "priority",
  ) {
    if (sort === "priority") {
      // The enum is declared URGENT through NONE. Resolve the tie-breaker
      // within the same contact and Inbox, without exposing hidden priorities.
      const cursor = before
        ? sql`(
        SELECT p.priority FROM "CustomerIssue" p
        WHERE p."workspaceId" = ${workspaceId} AND p."contactId" = ${contactId}
          AND p."inboxId" = ${inboxId} AND p.id = ${before}
      )`
        : undefined
      return tx
        .select()
        .from(issue)
        .where(
          and(
            eq(issue.workspaceId, workspaceId),
            eq(issue.contactId, contactId),
            eq(issue.inboxId, inboxId),
            sql`${issue.canonicalId} IS NULL`,
            cursor
              ? sql`(${issue.priority}, -${issue.id}) > (${cursor}, -CAST(${before} AS bigint))`
              : undefined,
          ),
        )
        .orderBy(issue.priority, desc(issue.id))
        .limit(51)
    }
    return tx.query.customerIssueModel.findMany({
      where: {
        workspaceId,
        contactId,
        inboxId,
        canonicalId: { isNull: true },
        ...(before ? { id: { lt: before } } : {}),
      },
      orderBy: { id: "desc" },
      limit: 51,
    })
  },
  get(workspaceId: string, id: string, tx: DatabaseClient = db) {
    return tx.query.customerIssueModel.findFirst({ where: { workspaceId, id } })
  },
  async matching(
    workspaceId: string,
    contactId: string,
    inboxId: string,
    intent: string,
    businessKey: string | null,
    tx: DatabaseClient,
  ) {
    const scope = and(
      eq(issue.workspaceId, workspaceId),
      eq(issue.contactId, contactId),
      eq(issue.inboxId, inboxId),
      sql`${issue.canonicalId} IS NULL`,
    )
    // The business key identifies the problem; the intent label may be reworded.
    // Two rows suffice to distinguish a unique exact match from an ambiguous one.
    const exact = businessKey
      ? await tx
          .select()
          .from(issue)
          .where(and(scope, eq(issue.businessKey, businessKey)))
          .orderBy(desc(issue.id))
          .limit(2)
      : []
    if (exact.length === 1) {
      return exact
    }
    const [proposal] = await tx
      .select()
      .from(issue)
      .where(
        and(
          scope,
          eq(issue.state, "OPEN"),
          sql`${issue.outcome} <> 'RESOLVED'`,
          businessKey
            ? sql`((${issue.intent} = ${intent} AND ${issue.businessKey} IS NULL) OR ${issue.businessKey} = ${businessKey})`
            : eq(issue.intent, intent),
        ),
      )
      .orderBy(desc(issue.id))
      .limit(1)
    if (proposal) {
      return [proposal, ...exact.filter((row) => row.id !== proposal.id)]
    }
    return exact
  },
  occurrences(workspaceId: string, issueId: string, tx: DatabaseClient = db) {
    return tx.query.customerIssueOccurrenceModel.findMany({
      where: { workspaceId, issueId },
      orderBy: { id: "asc" },
      limit: 501,
    })
  },
  outcomeSources(workspaceId: string, issueId: string, tx: DatabaseClient) {
    return tx
      .select({
        id: occurrence.id,
        episodeId: occurrence.episodeId,
        analysisId: occurrence.analysisId,
        candidateKey: occurrence.candidateKey,
        priority: occurrence.priority,
        outcome: occurrence.outcome,
        // Send time of the newest message the occurrence cites (refs are "m<n>").
        // Epoch milliseconds, so no driver timestamp format is parsed.
        evidenceAt: sql<number | null>`(
          SELECT extract(epoch FROM max((s."sources" -> (substr(r.ref, 2)::int - 1) ->> 'createdAt')::timestamptz)) * 1000
          FROM "ConversationAnalysis" s, jsonb_array_elements_text(${occurrence.refs}) AS r(ref)
          WHERE s.id = ${occurrence.analysisId} AND s."workspaceId" = ${workspaceId}
        )`.mapWith(Number),
        legacyIssues: sql<
          NonNullable<typeof analysis.$inferSelect.details>["issues"] | null
        >`${analysis.details}->'issues'`,
      })
      .from(occurrence)
      .leftJoin(
        analysis,
        and(
          eq(analysis.workspaceId, workspaceId),
          eq(analysis.id, occurrence.analysisId),
          sql`${occurrence.candidateKey} NOT LIKE '["BUSINESS",%' AND ${occurrence.candidateKey} NOT LIKE '["CANDIDATE",%'`,
        ),
      )
      .where(
        and(
          eq(occurrence.workspaceId, workspaceId),
          eq(occurrence.issueId, issueId),
        ),
      )
      .orderBy(occurrence.id)
      .limit(501)
  },
  async episodeOccurrence(
    workspaceId: string,
    episodeId: string,
    candidateKey: string,
    legacyKey: string,
    businessKey: string | null,
    tx: DatabaseClient,
  ) {
    // Keys written as ["BUSINESS", intent, businessKey] belong to the same problem.
    const previous = businessKey
      ? sql`(CASE WHEN ${occurrence.candidateKey} LIKE '["BUSINESS",%'
          THEN jsonb_array_length(${occurrence.candidateKey}::jsonb) = 3
            AND ${occurrence.candidateKey}::jsonb ->> 2 = ${businessKey}
          ELSE false END)`
      : sql`false`
    const [row] = await tx
      .select({
        id: occurrence.id,
        issueId: occurrence.issueId,
        analysisId: occurrence.analysisId,
        candidateKey: occurrence.candidateKey,
        legacyIssues: sql<
          NonNullable<typeof analysis.$inferSelect.details>["issues"] | null
        >`CASE WHEN ${occurrence.candidateKey} = ${legacyKey} THEN ${analysis.details}->'issues' END`,
      })
      .from(occurrence)
      .innerJoin(
        analysis,
        and(
          eq(analysis.workspaceId, workspaceId),
          eq(analysis.id, occurrence.analysisId),
        ),
      )
      .where(
        and(
          eq(occurrence.workspaceId, workspaceId),
          eq(occurrence.episodeId, episodeId),
          sql`(${inArray(occurrence.candidateKey, [candidateKey, legacyKey])} OR ${previous})`,
        ),
      )
      .orderBy(
        sql`(${occurrence.candidateKey} = ${candidateKey}) DESC`,
        sql`(${occurrence.candidateKey} = ${legacyKey}) DESC`,
        desc(occurrence.id),
      )
      .limit(1)
    return row
  },
  /** Issues already recorded for an episode, newest first, for key reuse. */
  knownIssues(workspaceId: string, episodeId: string, tx: DatabaseClient) {
    return tx
      .select({
        candidateKey: occurrence.candidateKey,
        outcome: occurrence.outcome,
        title: issue.title,
        intent: issue.intent,
        businessKey: issue.businessKey,
        details: sql<
          NonNullable<typeof analysis.$inferSelect.details>["issues"] | null
        >`${analysis.details}->'issues'`,
      })
      .from(occurrence)
      .innerJoin(
        issue,
        and(
          eq(issue.workspaceId, workspaceId),
          eq(issue.id, occurrence.issueId),
        ),
      )
      .leftJoin(
        analysis,
        and(
          eq(analysis.workspaceId, workspaceId),
          eq(analysis.id, occurrence.analysisId),
        ),
      )
      .where(
        and(
          eq(occurrence.workspaceId, workspaceId),
          eq(occurrence.episodeId, episodeId),
        ),
      )
      .orderBy(desc(occurrence.id))
      .limit(50)
  },
  commitments(workspaceId: string, episodeId: string, tx: DatabaseClient = db) {
    return tx.query.customerCommitmentModel.findMany({
      where: { workspaceId, episodeId },
      orderBy: { id: "desc" },
      limit: 501,
    })
  },
  standaloneCommitments(
    workspaceId: string,
    contactId: string,
    inboxId: string,
    before?: string,
  ) {
    return db
      .select({ commitment, conversationId: episode.conversationId })
      .from(commitment)
      .innerJoin(
        episode,
        and(
          eq(episode.id, commitment.episodeId),
          eq(episode.workspaceId, commitment.workspaceId),
        ),
      )
      .where(
        and(
          eq(commitment.workspaceId, workspaceId),
          eq(episode.contactId, contactId),
          eq(episode.inboxId, inboxId),
          sql`${commitment.issueId} IS NULL`,
          before ? lt(commitment.id, before) : undefined,
        ),
      )
      .orderBy(desc(commitment.id))
      .limit(501)
  },
  issueCommitments(
    workspaceId: string,
    issueId: string,
    tx: DatabaseClient = db,
  ) {
    return tx.query.customerCommitmentModel.findMany({
      where: { workspaceId, issueId },
      orderBy: { id: "desc" },
      limit: 501,
    })
  },
  commitment(workspaceId: string, id: string, tx: DatabaseClient = db) {
    return tx.query.customerCommitmentModel.findFirst({
      where: { workspaceId, id },
    })
  },
  events(workspaceId: string, issueId: string, before?: string) {
    return db
      .select()
      .from(event)
      .where(
        and(
          eq(event.workspaceId, workspaceId),
          sql`(${event.issueId} = ${issueId} OR ${event.issueId} IN (SELECT id FROM "CustomerIssue" WHERE "workspaceId" = ${workspaceId} AND "canonicalId" = ${issueId}))`,
          before ? lt(event.id, before) : undefined,
        ),
      )
      .orderBy(desc(event.id))
      .limit(51)
  },
  operation(workspaceId: string, operationId: string, tx: DatabaseClient) {
    return tx.query.customerIssueEventModel.findFirst({
      where: { workspaceId, operationId },
    })
  },
  async insert(data: typeof issue.$inferInsert, tx: DatabaseClient) {
    return first(await tx.insert(issue).values(data).returning())
  },
  async update(
    workspaceId: string,
    id: string,
    data: Partial<typeof issue.$inferInsert>,
    tx: DatabaseClient,
  ) {
    return first(
      await tx
        .update(issue)
        .set(data)
        .where(and(eq(issue.workspaceId, workspaceId), eq(issue.id, id)))
        .returning(),
    )
  },
  async moveSources(
    workspaceId: string,
    sourceId: string,
    targetId: string,
    occurrenceIds: string[],
    commitmentIds: string[],
    tx: DatabaseClient,
  ) {
    const moved = await tx
      .update(occurrence)
      .set({
        issueId: targetId,
        proposedIssueId: null,
        reviewVersion: sql`${occurrence.reviewVersion} + 1`,
      })
      .where(
        and(
          eq(occurrence.workspaceId, workspaceId),
          eq(occurrence.issueId, sourceId),
          inArray(occurrence.id, occurrenceIds),
        ),
      )
      .returning({ id: occurrence.id })
    if (moved.length !== occurrenceIds.length) {
      return false
    }
    if (!commitmentIds.length) {
      return true
    }
    const linked = await tx
      .update(commitment)
      .set({
        issueId: targetId,
        version: sql`${commitment.version} + 1`,
      })
      .where(
        and(
          eq(commitment.workspaceId, workspaceId),
          eq(commitment.issueId, sourceId),
          inArray(commitment.id, commitmentIds),
        ),
      )
      .returning({ id: commitment.id })
    return linked.length === commitmentIds.length
  },
  async insertOccurrence(
    data: typeof occurrence.$inferInsert,
    tx: DatabaseClient,
  ) {
    return first(await tx.insert(occurrence).values(data).returning())
  },
  async updateOccurrence(
    workspaceId: string,
    id: string,
    data: Partial<typeof occurrence.$inferInsert>,
    tx: DatabaseClient,
  ) {
    return first(
      await tx
        .update(occurrence)
        .set(data)
        .where(
          and(eq(occurrence.workspaceId, workspaceId), eq(occurrence.id, id)),
        )
        .returning(),
    )
  },
  async insertCommitment(
    data: typeof commitment.$inferInsert,
    tx: DatabaseClient,
  ) {
    return first(await tx.insert(commitment).values(data).returning())
  },
  async updateCommitment(
    workspaceId: string,
    id: string,
    data: Partial<typeof commitment.$inferInsert>,
    tx: DatabaseClient,
  ) {
    return first(
      await tx
        .update(commitment)
        .set(data)
        .where(
          and(eq(commitment.workspaceId, workspaceId), eq(commitment.id, id)),
        )
        .returning(),
    )
  },
  async event(data: typeof event.$inferInsert, tx: DatabaseClient) {
    return first(await tx.insert(event).values(data).returning())
  },
}
