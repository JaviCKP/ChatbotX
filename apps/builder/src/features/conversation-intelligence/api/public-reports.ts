import { workspaceTokenAuthAPIForScope } from "@/orpc"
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

const base =
  workspaceTokenAuthAPIForScope("analytics").errors(intelligenceErrors)
export const intelligenceReportsPublic = {
  getReports: base
    .route({
      method: "GET",
      path: "/v1/conversation-intelligence/reports",
      summary: "Get conversation intelligence reports",
      description:
        "Source-validated conversation intelligence metrics. Uses workspace timezone, scoped Channel/Inbox filters and previous equal-length period. Includes relative change (%) when defined and B4 finding titles, contact and conversation IDs. No model calls.",
      tags: ["Conversation Intelligence"],
    })
    .input(reportRequest)
    .output(reportResource)
    .handler(({ context, input }) => getIntelligenceReports(context, input)),
  exportReports: base
    .route({
      method: "GET",
      path: "/v1/conversation-intelligence/reports/export",
      summary: "Export conversation intelligence reports",
      description:
        "Source-validated conversation intelligence metrics. Uses workspace timezone, scoped Channel/Inbox filters and previous equal-length period. Includes relative change (%) when defined and B4 finding titles, contact and conversation IDs. No model calls.",
      tags: ["Conversation Intelligence"],
    })
    .input(reportRequest)
    .output(reportExportResource)
    .handler(({ context, input }) => exportIntelligenceReports(context, input)),
}
