import type {
  customerCommitmentState,
  IntelligenceDetails,
  IssueCommand,
  intelligenceJobState,
  intelligenceOutcome,
  intelligencePriority,
} from "@chatbotx.io/database/partials"
export const outcomes = {
  RESOLVED: "resolved",
  PARTIALLY_RESOLVED: "partiallyResolved",
  UNRESOLVED: "unresolved",
  WAITING_CUSTOMER: "waitingCustomer",
  WAITING_BUSINESS: "waitingBusiness",
  ABANDONED: "abandoned",
  UNKNOWN: "unknown",
} as const satisfies Record<
  (typeof intelligenceOutcome.options)[number],
  string
>
export const priorities = {
  URGENT: "urgent",
  HIGH: "high",
  MEDIUM: "medium",
  LOW: "low",
  NONE: "none",
} as const satisfies Record<
  (typeof intelligencePriority.options)[number],
  string
>
export const stateKeys = {
  pending: "pending",
  running: "running",
  completed: "completed",
  failed: "failed",
  disabled: "disabled",
  invalidated: "sourceUnavailable",
} as const satisfies Record<
  (typeof intelligenceJobState.options)[number],
  string
>
export const commandKeys = {
  CORRECT: "correctIssue",
  REOPEN: "reopenIssue",
  MERGE: "mergeIssue",
  SPLIT: "splitIssue",
  MOVE: "moveIssue",
  REVIEW: "reviewMatch",
  VERIFY: "verifyCommitments",
} as const satisfies Record<IssueCommand["command"], string>
export const sentiment = {
  MIXED: "mixed",
  POSITIVE: "positive",
  NEUTRAL: "neutral",
  NEGATIVE: "negative",
  UNKNOWN: "unknown",
} as const satisfies Record<IntelligenceDetails["sentiment"], string>
export const commitmentStates = {
  PENDING: "pendingVerification",
  VERIFIED: "verified",
  CANCELLED: "cancelled",
} as const satisfies Record<
  (typeof customerCommitmentState.options)[number],
  string
>

export const verdicts = {
  PASS: "passed",
  FAIL: "notPassed",
  INSUFFICIENT_EVIDENCE: "insufficientEvidence",
} as const satisfies Record<
  NonNullable<IntelligenceDetails["evaluations"][number]["result"]>,
  string
>
