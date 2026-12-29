import type { CustomerIssueOccurrenceModel } from "@chatbotx.io/database/types"

const rank = { NONE: 0, LOW: 1, MEDIUM: 2, HIGH: 3, URGENT: 4 }
/** Each business problem contributes its latest occurrence, even across episodes. */
export function aggregateIssueOccurrences(
  occurrences: CustomerIssueOccurrenceModel[],
) {
  const latest = new Map<string, CustomerIssueOccurrenceModel>()
  for (const occurrence of occurrences) {
    const previous = latest.get(occurrence.candidateKey)
    if (!previous || BigInt(previous.id) < BigInt(occurrence.id)) {
      latest.set(occurrence.candidateKey, occurrence)
    }
  }
  const values = [...latest.values()]
  const outcomes = values.map((item) => item.outcome)
  let outcome: CustomerIssueOccurrenceModel["outcome"] = "UNKNOWN"
  if (outcomes.length && outcomes.every((item) => item === "RESOLVED")) {
    outcome = "RESOLVED"
  } else if (
    outcomes.includes("RESOLVED") ||
    outcomes.includes("PARTIALLY_RESOLVED")
  ) {
    outcome = "PARTIALLY_RESOLVED"
  } else if (outcomes.includes("WAITING_BUSINESS")) {
    outcome = "WAITING_BUSINESS"
  } else if (outcomes.includes("WAITING_CUSTOMER")) {
    outcome = "WAITING_CUSTOMER"
  } else {
    outcome = outcomes.at(-1) ?? "UNKNOWN"
  }
  const priority = values.reduce<CustomerIssueOccurrenceModel["priority"]>(
    (current, item) =>
      rank[item.priority] > rank[current] ? item.priority : current,
    "NONE",
  )
  return {
    outcome,
    priority,
    state: outcome === "RESOLVED" ? ("CLOSED" as const) : ("OPEN" as const),
  }
}
