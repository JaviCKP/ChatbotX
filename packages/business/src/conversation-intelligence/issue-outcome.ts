import {
  type IssueCandidate,
  issueCommand,
} from "@chatbotx.io/database/partials"
import type {
  CustomerIssueEventModel,
  CustomerIssueOccurrenceModel,
} from "@chatbotx.io/database/types"
import {
  currentIssueIdentity,
  issueIdentity,
  legacyIssueKey,
} from "./issue-matching"

type OutcomeSource = Pick<
  CustomerIssueOccurrenceModel,
  "id" | "episodeId" | "analysisId" | "candidateKey" | "outcome" | "priority"
> & {
  legacyIssues?: IssueCandidate[] | null
  /** Send time (epoch ms) of the newest message the occurrence cites. */
  evidenceAt?: number | null
}
type Outcome = CustomerIssueOccurrenceModel["outcome"]
type Priority = CustomerIssueOccurrenceModel["priority"]

const rank = { NONE: 0, LOW: 1, MEDIUM: 2, HIGH: 3, URGENT: 4 }
const newer = (a: string, b: string) => BigInt(a) > BigInt(b)

/** Several problems of one episode: all resolved, some resolved, or the most pressing wait. */
export function combineOutcomes(outcomes: Outcome[]): Outcome {
  if (outcomes.length && outcomes.every((item) => item === "RESOLVED")) {
    return "RESOLVED"
  }
  if (
    outcomes.includes("RESOLVED") ||
    outcomes.includes("PARTIALLY_RESOLVED")
  ) {
    return "PARTIALLY_RESOLVED"
  }
  if (outcomes.includes("WAITING_BUSINESS")) {
    return "WAITING_BUSINESS"
  }
  if (outcomes.includes("WAITING_CUSTOMER")) {
    return "WAITING_CUSTOMER"
  }
  return outcomes.at(-1) ?? "UNKNOWN"
}

export function maxPriority(priorities: Priority[]): Priority {
  return priorities.reduce<Priority>(
    (current, item) => (rank[item] > rank[current] ? item : current),
    "NONE",
  )
}

/**
 * Occurrences still in force. Within an episode only the newest analysis that
 * saw the issue counts: an occurrence that analysis no longer cites is superseded.
 */
export function effectiveOccurrences<T extends OutcomeSource>(
  occurrences: T[],
) {
  const latestAnalysis = new Map<string, string>()
  for (const item of occurrences) {
    const current = latestAnalysis.get(item.episodeId)
    if (!current || newer(item.analysisId, current)) {
      latestAnalysis.set(item.episodeId, item.analysisId)
    }
  }
  const latest = new Map<string, T>()
  for (const item of occurrences) {
    if (item.analysisId !== latestAnalysis.get(item.episodeId)) {
      continue
    }
    const original = item.legacyIssues?.find(
      (candidate) => legacyIssueKey(candidate) === item.candidateKey,
    )
    const key = `${item.episodeId}\u0000${
      original
        ? issueIdentity(original)
        : currentIssueIdentity(item.candidateKey)
    }`
    const previous = latest.get(key)
    if (!previous || newer(item.id, previous.id)) {
      latest.set(key, item)
    }
  }
  return [...latest.values()]
}

/**
 * One issue is one business problem, even when merged across episodes: the newest
 * episode decides the outcome; priority is the highest still in force.
 */
export function aggregateIssueOccurrences(occurrences: OutcomeSource[]) {
  const values = effectiveOccurrences(occurrences)
  const lastEpisode = values.reduce<string | null>(
    (current, item) =>
      !current || newer(item.episodeId, current) ? item.episodeId : current,
    null,
  )
  const outcome = combineOutcomes(
    values
      .filter((item) => item.episodeId === lastEpisode)
      .sort((a, b) => (newer(a.id, b.id) ? 1 : -1))
      .map((item) => item.outcome),
  )
  return {
    outcome,
    priority: maxPriority(values.map((item) => item.priority)),
    state: outcome === "RESOLVED" ? ("CLOSED" as const) : ("OPEN" as const),
  }
}

type Correction = Pick<
  CustomerIssueEventModel,
  "id" | "type" | "payload" | "createdAt"
>

/**
 * The analysis aggregate with staff corrections replayed on top. A correction
 * holds until an occurrence cites a message sent after it: new customer
 * messages are new evidence, so the analysis decides again.
 */
export function resolveIssueOutcome(
  occurrences: OutcomeSource[],
  corrections: Correction[],
) {
  const aggregate = aggregateIssueOccurrences(occurrences)
  if (!corrections.length) {
    return aggregate
  }
  const correctedAt = Math.max(
    ...corrections.map((event) => event.createdAt.getTime()),
  )
  const evidenceAt = Math.max(
    0,
    ...effectiveOccurrences(occurrences).map((item) => item.evidenceAt ?? 0),
  )
  if (evidenceAt > correctedAt) {
    return aggregate
  }
  for (const event of [...corrections].sort((a, b) =>
    newer(a.id, b.id) ? 1 : -1,
  )) {
    const request = issueCommand.parse(event.payload.request)
    if (event.type === "REOPEN") {
      aggregate.state = "OPEN"
      aggregate.outcome =
        request.outcome && request.outcome !== "RESOLVED"
          ? request.outcome
          : "WAITING_BUSINESS"
    } else {
      aggregate.state = request.state ?? aggregate.state
      aggregate.outcome = request.outcome ?? aggregate.outcome
    }
    aggregate.priority = request.priority ?? aggregate.priority
  }
  return aggregate
}
