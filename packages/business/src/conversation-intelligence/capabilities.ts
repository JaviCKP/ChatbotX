/** Deployment capability: enable only after applying the reviewed issues migration. */
export function intelligenceIssuesEnabled() {
  return process.env.CONVERSATION_INTELLIGENCE_ISSUES === "true"
}
