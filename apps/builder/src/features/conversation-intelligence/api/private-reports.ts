import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  exportIntelligenceReports,
  getIntelligenceReports,
} from "../lib/report-operations"
import { intelligenceErrors } from "../schema/errors"
import {
  reportExportResource,
  reportRequest,
  reportResource,
} from "../schema/reports"

const base = authorizedAPI.errors(intelligenceErrors)
const workspace = z.object({ workspaceId: zodBigintAsString() })
export const intelligenceReportsPrivate = {
  getReports: base
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversation-intelligence/reports",
      summary: "getReports",
      description:
        "Source-validated conversation intelligence metrics. Uses workspace timezone, scoped Channel/Inbox filters and previous equal-length period. No model calls.",
      tags: ["Conversation Intelligence"],
    })
    .input(reportRequest.extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(reportResource)
    .handler(({ context, input }) =>
      getIntelligenceReports(
        { ...context, member: context.workspaceMember },
        input,
      ),
    ),
  exportReports: base
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversation-intelligence/reports/export",
      summary: "exportReports",
      description:
        "Source-validated conversation intelligence metrics. Uses workspace timezone, scoped Channel/Inbox filters and previous equal-length period. No model calls.",
      tags: ["Conversation Intelligence"],
    })
    .input(reportRequest.extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(reportExportResource)
    .handler(({ context, input }) =>
      exportIntelligenceReports(
        { ...context, member: context.workspaceMember },
        input,
      ),
    ),
}
