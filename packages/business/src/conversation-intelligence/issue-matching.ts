import { type IssueCandidate, issueGroup } from "@chatbotx.io/database/partials"
import type { CustomerIssueModel } from "@chatbotx.io/database/types"

export const normalizeIssueKey = (key: string) =>
  key.normalize("NFC").trim().toLocaleLowerCase("en")
// Uppercase tags cannot collide with the old lowercased, delimiter-based keys.
// A business key (order ID) identifies the problem; the intent label is only a hint.
export function issueIdentity(candidate: IssueCandidate) {
  const businessKey =
    candidate.businessKey && normalizeIssueKey(candidate.businessKey)
  return businessKey
    ? JSON.stringify(["BUSINESS", businessKey])
    : JSON.stringify(["CANDIDATE", normalizeIssueKey(candidate.key)])
}

/** Maps a stored candidate key, including the old ["BUSINESS", intent, businessKey], to the current identity. */
export function currentIssueIdentity(candidateKey: string) {
  if (!candidateKey.startsWith('["BUSINESS",')) {
    return candidateKey
  }
  const parsed: unknown = JSON.parse(candidateKey)
  return Array.isArray(parsed) && parsed.length === 3
    ? JSON.stringify(["BUSINESS", parsed[2]])
    : candidateKey
}

export function legacyIssueKey(candidate: IssueCandidate) {
  const businessKey =
    candidate.businessKey && normalizeIssueKey(candidate.businessKey)
  return businessKey
    ? `${normalizeIssueKey(candidate.intent)}:${businessKey}`
    : normalizeIssueKey(candidate.key)
}

/**
 * A topic alone is never enough to merge two orders. One issue with the same
 * business key matches whatever the intent label; several remain a review proposal.
 */
export function matchCustomerIssue(
  candidate: IssueCandidate,
  issues: CustomerIssueModel[],
) {
  const businessKey = candidate.businessKey
    ? normalizeIssueKey(candidate.businessKey)
    : null
  const exact = businessKey
    ? issues.filter((issue) => issue.businessKey === businessKey)
    : []
  if (exact.length === 1) {
    return { match: exact[0], proposal: undefined }
  }
  const proposal = issues.find(
    (issue) =>
      issueGroup(issue) === "OPEN" &&
      (!(businessKey && issue.businessKey) ||
        issue.businessKey === businessKey),
  )
  return { match: undefined, proposal }
}
