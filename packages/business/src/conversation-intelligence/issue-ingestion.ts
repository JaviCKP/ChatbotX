import type { Transaction } from "@chatbotx.io/database/client"
import type { IntelligenceDetails } from "@chatbotx.io/database/partials"
import { customerIssueRepository as repository } from "@chatbotx.io/database/repositories"
import type {
  ConversationAnalysisModel,
  ConversationEpisodeModel,
} from "@chatbotx.io/database/types"
import { intelligenceException } from "./exception"
import { matchCustomerIssue, normalizeIssueKey } from "./issue-matching"
import { aggregateIssueOccurrences } from "./issue-outcome"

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
    const identity = businessKey ? `${intent}:${businessKey}` : key
    const normalized = { ...issue, key, intent, businessKey }
    const previous = issues.get(identity)
    if (
      !(key && intent) ||
      (identityKeys.has(key) && identityKeys.get(key) !== identity) ||
      (previous &&
        JSON.stringify({ ...previous, key }) !== JSON.stringify(normalized))
    ) {
      throw intelligenceException("invalidOutput")
    }
    identityKeys.set(key, identity)
    issues.set(identity, normalized)
  }
  const issueIds = new Map<string, string>()
  const touched = new Set<string>()
  for (const [candidateKey, candidate] of issues) {
    const existing = await repository.episodeOccurrence(
      workspaceId,
      episode.id,
      candidateKey,
      tx,
    )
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
          refs: candidate.refs,
          outcome: candidate.outcome,
          priority: candidate.priority,
        },
        tx,
      )
      const issue = await repository.get(workspaceId, existing.issueId, tx)
      if (issue) {
        await repository.update(
          workspaceId,
          issue.id,
          {
            version: issue.version + 1,
            outcome: candidate.outcome,
            priority: candidate.priority,
            state: candidate.outcome === "RESOLVED" ? "CLOSED" : "OPEN",
          },
          tx,
        )
      }
      touched.add(existing.issueId)
      issueIds.set(candidateKey, existing.issueId)
      continue
    }
    const intent = normalizeIssueKey(candidate.intent)
    const matches = await repository.matching(
      workspaceId,
      episode.contactId,
      episode.inboxId,
      intent,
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
          firstReportedAt: new Date(
            Math.min(
              ...candidate.refs.map((ref) =>
                new Date(
                  analysis.sources[Number(ref.slice(1)) - 1]?.createdAt ??
                    episode.startedAt,
                ).getTime(),
              ),
            ),
          ),
          firstResolvedAt: null,
        },
        tx,
      ))
    if (matching.match) {
      await repository.update(
        workspaceId,
        issue.id,
        {
          version: issue.version + 1,
          outcome: candidate.outcome,
          priority: candidate.priority,
          state: candidate.outcome === "RESOLVED" ? "CLOSED" : "OPEN",
        },
        tx,
      )
    }
    touched.add(issue.id)
    issueIds.set(candidateKey, issue.id)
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
  for (const id of touched) {
    const issue = await repository.get(workspaceId, id, tx)
    const occurrences = await repository.occurrences(workspaceId, id, tx)
    if (occurrences.length > 500) {
      throw new Error("Issue occurrence limit exceeded")
    }
    if (!issue) {
      throw new Error("Issue missing during analysis transaction")
    }
    const aggregate = aggregateIssueOccurrences(occurrences)
    await repository.update(
      workspaceId,
      id,
      {
        ...aggregate,
        firstResolvedAt:
          issue.firstResolvedAt ??
          (aggregate.outcome === "RESOLVED" ? analysis.analyzedAt : null),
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
          ? (issueIds.get(
              identityKeys.get(candidate.issueKey) ?? candidate.issueKey,
            ) ?? null)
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
