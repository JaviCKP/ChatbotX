/** Feature availability. Analysis storage and retention require the complete schema. */
export function intelligenceIssuesEnabled() {
  return process.env.CONVERSATION_INTELLIGENCE_ISSUES === "true"
}
