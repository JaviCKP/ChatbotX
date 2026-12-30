import { type IssueCandidate, issueGroup } from "@chatbotx.io/database/partials"
import type { CustomerIssueModel } from "@chatbotx.io/database/types"

export const normalizeIssueKey = (key: string) =>
  key.normalize("NFC").trim().toLocaleLowerCase("en")
// Uppercase tags cannot collide with the old lowercased, delimiter-based keys.
export function issueIdentity(candidate: IssueCandidate) {
  const businessKey =
    candidate.businessKey && normalizeIssueKey(candidate.businessKey)
  return businessKey
    ? JSON.stringify([
        "BUSINESS",
        normalizeIssueKey(candidate.intent),
        businessKey,
      ])
    : JSON.stringify(["CANDIDATE", normalizeIssueKey(candidate.key)])
}

export function legacyIssueKey(candidate: IssueCandidate) {
  const businessKey =
    candidate.businessKey && normalizeIssueKey(candidate.businessKey)
  return businessKey
    ? `${normalizeIssueKey(candidate.intent)}:${businessKey}`
    : normalizeIssueKey(candidate.key)
}

/** A topic alone is never enough to merge two orders. Ambiguous matches remain review proposals. */
export function matchCustomerIssue(
  candidate: IssueCandidate,
  issues: CustomerIssueModel[],
) {
  const businessKey = candidate.businessKey
    ? normalizeIssueKey(candidate.businessKey)
    : null
  const exact = businessKey
    ? issues.filter(
        (issue) =>
          issue.businessKey === businessKey &&
          issue.intent === normalizeIssueKey(candidate.intent),
      )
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
