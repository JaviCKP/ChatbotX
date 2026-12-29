import {
  intelligenceException,
  intelligenceReports,
} from "@chatbotx.io/business"
import { conversationScopeForCaller } from "@/lib/public-api/member-scope"
import { canManageIntelligence, type IntelligenceCaller } from "./operations"

async function reportScope(caller: IntelligenceCaller) {
  if (
    caller.member &&
    !(canManageIntelligence(caller) || caller.member.permissions.analytics)
  ) {
    throw intelligenceException("forbidden", 403)
  }
  return {
    workspaceId: caller.workspace.id,
    scope: await conversationScopeForCaller(caller),
  }
}
type Input = { from: Date; to: Date; inboxIds?: string[]; channels?: string[] }
export async function getIntelligenceReports(
  caller: IntelligenceCaller,
  input: Input,
) {
  return intelligenceReports.get({ ...input, ...(await reportScope(caller)) })
}
export async function exportIntelligenceReports(
  caller: IntelligenceCaller,
  input: Input,
) {
  return intelligenceReports.export({
    ...input,
    ...(await reportScope(caller)),
  })
}
