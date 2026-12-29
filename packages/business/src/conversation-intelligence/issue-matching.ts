import { type IssueCandidate, issueGroup } from "@chatbotx.io/database/partials"
import type { CustomerIssueModel } from "@chatbotx.io/database/types"

export const normalizeIssueKey = (key: string) =>
  key.normalize("NFC").trim().toLocaleLowerCase("en")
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
