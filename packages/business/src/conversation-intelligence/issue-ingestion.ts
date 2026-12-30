import type { Transaction } from "@chatbotx.io/database/client"
import type { IntelligenceDetails } from "@chatbotx.io/database/partials"
import { customerIssueRepository as repository } from "@chatbotx.io/database/repositories"
import type {
  ConversationAnalysisModel,
  ConversationEpisodeModel,
} from "@chatbotx.io/database/types"
import { intelligenceException } from "./exception"
import {
  currentIssueIdentity,
  issueIdentity,
  legacyIssueKey,
  matchCustomerIssue,
  normalizeIssueKey,
} from "./issue-matching"
import {
  combineOutcomes,
  maxPriority,
  resolveIssueOutcome,
} from "./issue-outcome"

const KNOWN_LIMIT = 50

/** Earliest or latest send time of the cited messages, or null without a source. */
function refTime(
  analysis: ConversationAnalysisModel,
  refs: string[],
  mode: "min" | "max",
) {
  const times = refs.flatMap((ref) => {
    const createdAt = analysis.sources[Number(ref.slice(1)) - 1]?.createdAt
    return createdAt ? [new Date(createdAt).getTime()] : []
  })
  if (!times.length) {
    return null
  }
  return new Date(mode === "min" ? Math.min(...times) : Math.max(...times))
}

/** Earlier findings of an episode, so a reanalysis reuses the same keys. */
export async function knownEpisodeFindings(
  workspaceId: string,
  episodeId: string,
  tx: Transaction,
) {
  const [occurrences, commitments] = await Promise.all([
    repository.knownIssues(workspaceId, episodeId, tx),
    repository.commitments(workspaceId, episodeId, tx),
  ])
  const issues = new Map<
    string,
    {
      key: string
      title: string
      intent: string
      businessKey: string | null
      outcome: string
    }
  >()
  for (const row of occurrences) {
    const identity = currentIssueIdentity(row.candidateKey)
    if (issues.has(identity)) {
      continue
    }
    const original = row.details?.find(
      (item) =>
        issueIdentity(item) === identity ||
        legacyIssueKey(item) === row.candidateKey,
    )
    const parsed: unknown = row.candidateKey.startsWith('["CANDIDATE",')
      ? JSON.parse(row.candidateKey)
      : null
    const key =
      original?.key ??
      (Array.isArray(parsed) && typeof parsed[1] === "string"
        ? parsed[1]
        : (row.businessKey ?? row.candidateKey))
    issues.set(identity, {
      key,
      title: row.title,
      intent: row.intent,
      businessKey: row.businessKey,
      outcome: row.outcome,
    })
  }
  return {
    issues: [...issues.values()].slice(0, KNOWN_LIMIT),
    commitments: commitments.slice(0, KNOWN_LIMIT).map((item) => ({
      key: item.candidateKey,
      description: item.description,
      state: item.state,
    })),
  }
}
export type KnownEpisodeFindings = Awaited<
  ReturnType<typeof knownEpisodeFindings>
>

/** Called inside the analysis commit transaction; no provider calls or independent commit. */
export async function ingestIntelligenceIssues(
  episode: ConversationEpisodeModel,
  analysis: ConversationAnalysisModel,
  details: IntelligenceDetails,
  tx: Transaction,
) {
  const workspaceId = episode.workspaceId
  const candidates = new Map<
    string,
    IntelligenceDetails["commitments"][number]
  >()
  for (const item of details.commitments) {
    const key = normalizeIssueKey(item.key)
    const normalized = {
      ...item,
      key,
      issueKey: item.issueKey ? normalizeIssueKey(item.issueKey) : null,
    }
    const previous = candidates.get(key)
    if (
      !key ||
      (previous && JSON.stringify(previous) !== JSON.stringify(normalized))
    ) {
      throw intelligenceException("invalidOutput")
    }
    candidates.set(key, normalized)
  }
  // A model may repeat the same normalized issue key in one response.
  const issues = new Map<string, IntelligenceDetails["issues"][number]>()
  const identityKeys = new Map<string, string>()
  for (const issue of details.issues) {
    const key = normalizeIssueKey(issue.key)
    const intent = normalizeIssueKey(issue.intent)
    const businessKey = issue.businessKey
      ? normalizeIssueKey(issue.businessKey)
      : null
    const identity = issueIdentity(issue)
    const normalized = { ...issue, key, intent, businessKey }
    const previous = issues.get(identity)
    if (
      !(key && intent) ||
      (identityKeys.has(key) && identityKeys.get(key) !== identity)
    ) {
      throw intelligenceException("invalidOutput")
    }
    identityKeys.set(key, identity)
    if (
      previous &&
      JSON.stringify({ ...previous, key }) !== JSON.stringify(normalized)
    ) {
      if (!businessKey) {
        throw intelligenceException("invalidOutput")
      }
      // One order under two labels is one problem: keep the first label.
      issues.set(identity, {
        ...previous,
        outcome: combineOutcomes([previous.outcome, normalized.outcome]),
        priority: maxPriority([previous.priority, normalized.priority]),
        refs: [...new Set([...previous.refs, ...normalized.refs])],
      })
      continue
    }
    issues.set(identity, normalized)
  }
  const issueIds = new Map<string, string>()
  const touched = new Map<string, number>()
  const created = new Set<string>()
  // Messages this analysis cites per issue: their time dates a resolution.
  const cited = new Map<string, string[]>()
  const cite = (issueId: string, refs: string[]) =>
    cited.set(issueId, [...(cited.get(issueId) ?? []), ...refs])
  for (const [candidateKey, candidate] of issues) {
    // Old episodes used an unescaped delimiter. Only reuse such a row if its
    // original analysis confirms the identity, including after a manual move.
    // Keys of the ["BUSINESS", intent, businessKey] format match by business key.
    const legacyKey = legacyIssueKey(candidate)
    const stored = await repository.episodeOccurrence(
      workspaceId,
      episode.id,
      candidateKey,
      legacyKey,
      candidate.businessKey,
      tx,
    )
    const existing =
      stored?.candidateKey === legacyKey &&
      !stored.legacyIssues?.some((item) => issueIdentity(item) === candidateKey)
        ? null
        : stored
    if (existing) {
      if (existing.analysisId === analysis.id) {
        issueIds.set(candidateKey, existing.issueId)
        continue
      }
      await repository.updateOccurrence(
        workspaceId,
        existing.id,
        {
          analysisId: analysis.id,
          candidateKey,
          refs: candidate.refs,
          outcome: candidate.outcome,
          priority: candidate.priority,
        },
        tx,
      )
      const issue = await repository.get(workspaceId, existing.issueId, tx)
      if (!issue) {
        throw intelligenceException("invalidOutput")
      }
      touched.set(issue.id, (touched.get(issue.id) ?? issue.version) + 1)
      issueIds.set(candidateKey, existing.issueId)
      cite(issue.id, candidate.refs)
      continue
    }
    const intent = normalizeIssueKey(candidate.intent)
    const matches = await repository.matching(
      workspaceId,
      episode.contactId,
      episode.inboxId,
      intent,
      candidate.businessKey,
      tx,
    )
    const matching = matchCustomerIssue(candidate, matches)
    const issue =
      matching.match ??
      (await repository.insert(
        {
          workspaceId,
          contactId: episode.contactId,
          inboxId: episode.inboxId,
          title: candidate.title,
          intent,
          businessKey: candidate.businessKey
            ? normalizeIssueKey(candidate.businessKey)
            : null,
          state: candidate.outcome === "RESOLVED" ? "CLOSED" : "OPEN",
          outcome: candidate.outcome,
          priority: candidate.priority,
          version: 1,
          firstReportedAt:
            refTime(analysis, candidate.refs, "min") ?? episode.startedAt,
          firstResolvedAt: null,
        },
        tx,
      ))
    const version = touched.get(issue.id) ?? issue.version
    touched.set(issue.id, matching.match ? version + 1 : version)
    if (!matching.match) {
      created.add(issue.id)
    }
    issueIds.set(candidateKey, issue.id)
    cite(issue.id, candidate.refs)
    await repository.insertOccurrence(
      {
        workspaceId,
        issueId: issue.id,
        episodeId: episode.id,
        analysisId: analysis.id,
        candidateKey,
        refs: candidate.refs,
        outcome: candidate.outcome,
        priority: candidate.priority,
        proposedIssueId: matching.proposal?.id ?? null,
        reviewVersion: 1,
      },
      tx,
    )
  }
  for (const [id, version] of touched) {
    const issue = await repository.get(workspaceId, id, tx)
    const occurrences = await repository.outcomeSources(workspaceId, id, tx)
    if (occurrences.length > 500) {
      throw intelligenceException("tooManyOccurrences")
    }
    if (!issue) {
      throw new Error("Issue missing during analysis transaction")
    }
    // Staff corrections survive a reanalysis unless newer messages are cited.
    const { corrections } = await repository.retainedHistory(
      workspaceId,
      id,
      tx,
    )
    const aggregate = resolveIssueOutcome(occurrences, corrections)
    // A new issue has no earlier outcome, so its first one is a change.
    const outcomeChanged =
      created.has(id) || issue.outcome !== aggregate.outcome
    await repository.update(
      workspaceId,
      id,
      {
        ...aggregate,
        version,
        // Resolution time is when the resolving messages were sent, not analysis time.
        firstResolvedAt:
          issue.firstResolvedAt ??
          (aggregate.outcome === "RESOLVED"
            ? (refTime(analysis, cited.get(id) ?? [], "max") ??
              analysis.analyzedAt)
            : null),
      },
      tx,
    )
    await repository.event(
      {
        workspaceId,
        issueId: id,
        type: "DETECTED",
        operationId: `analysis:${analysis.id}:${id}`,
        actor: "analysis",
        reason: "Source-supported issue updated",
        payload: {
          episodeId: episode.id,
          analysisId: analysis.id,
          ...aggregate,
          outcomeChanged,
        },
      },
      tx,
    )
  }
  const commitments = await repository.commitments(workspaceId, episode.id, tx)
  if (commitments.length > 500) {
    throw intelligenceException("tooManyOccurrences")
  }
  const byKey = new Map(commitments.map((item) => [item.candidateKey, item]))
  const additions = [...candidates.keys()].filter((key) => !byKey.has(key))
  if (commitments.length + additions.length > 500) {
    throw intelligenceException("tooManyOccurrences")
  }
  for (const [candidateKey, candidate] of candidates) {
    const existing = byKey.get(candidateKey)
    if (existing) {
      if (existing.state === "PENDING" && existing.analysisId !== analysis.id) {
        await repository.updateCommitment(
          workspaceId,
          existing.id,
          {
            analysisId: analysis.id,
            description: candidate.description,
            responsibleParty:
              candidate.responsibleParty?.trim() || existing.responsibleParty,
            dueAt: candidate.dueAt ? new Date(candidate.dueAt) : existing.dueAt,
            refs: candidate.refs,
            version: existing.version + 1,
          },
          tx,
        )
      }
      continue
    }
    await repository.insertCommitment(
      {
        workspaceId,
        episodeId: episode.id,
        analysisId: analysis.id,
        issueId: candidate.issueKey
          ? (issueIds.get(identityKeys.get(candidate.issueKey) ?? "") ?? null)
          : null,
        candidateKey,
        description: candidate.description,
        responsibleParty: candidate.responsibleParty,
        dueAt: candidate.dueAt ? new Date(candidate.dueAt) : null,
        refs: candidate.refs,
        state: "PENDING",
        version: 1,
      },
      tx,
    )
  }
}

// Called after the analysis FK cascades and before releasing the workspace lock.
export async function restoreRetainedIssue(
  workspaceId: string,
  issueId: string,
  tx: Transaction,
) {
  const issue = await repository.get(workspaceId, issueId, tx)
  if (!issue || issue.canonicalId) {
    return
  }
  const occurrences = await repository.outcomeSources(workspaceId, issueId, tx)
  if (occurrences.length > 500) {
    throw intelligenceException("tooManyOccurrences")
  }
  const { firstResolvedAt, corrections } = await repository.retainedHistory(
    workspaceId,
    issueId,
    tx,
  )
  const aggregate = resolveIssueOutcome(occurrences, corrections)
  await repository.update(
    workspaceId,
    issueId,
    { ...aggregate, firstResolvedAt, version: issue.version + 1 },
    tx,
  )
}
