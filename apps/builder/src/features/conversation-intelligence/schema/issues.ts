import {
  customerCommitmentState,
  customerIssueEventType,
  customerIssueState,
  intelligenceOutcome,
  intelligencePriority,
  issueCommand,
} from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { conversationRequest, historyRequest } from "./action"

const id = zodBigintAsString()
export const issueRequest = conversationRequest.extend({
  issueId: id.describe("Issue id from conversationIntelligence.listIssues"),
})
export const issueEventsRequest = issueRequest.extend({
  before: id.optional().describe("Cursor from listIssueEvents.nextCursor"),
})
export const issueListRequest = historyRequest.extend({
  sort: z
    .literal("priority")
    .optional()
    .describe(
      "Urgent to lowest, newest first within a priority. Repeat on every page. Default: newest first.",
    ),
  commitmentsBefore: id
    .optional()
    .describe("Cursor from listIssues.nextCommitmentsCursor"),
  section: z
    .enum(["all", "issues", "commitments"])
    .optional()
    .describe(
      "Defaults to all. Request only the next page of issues or standalone commitments.",
    ),
})
export const issueCommandRequest = conversationRequest.extend(
  issueCommand.shape,
)
export const capabilitiesResource = z.object({
  issues: z.boolean(),
  canEdit: z.boolean(),
  canVerify: z.boolean(),
  canViewEvaluations: z.boolean(),
})
const issueResource = z.object({
  id,
  title: z.string(),
  intent: z.string(),
  businessKey: z.string().nullable(),
  canonicalId: id.nullable(),
  state: customerIssueState,
  outcome: intelligenceOutcome,
  priority: intelligencePriority,
  version: z.number(),
  firstReportedAt: z.coerce.date(),
  firstResolvedAt: z.coerce.date().nullable(),
})
const commitmentResource = z.object({
  id,
  issueId: id.nullable(),
  episodeId: id,
  conversationId: id,
  analysisId: id
    .nullable()
    .describe(
      "Source analysis. Null when it was removed after the commitment was verified or cancelled.",
    ),
  description: z.string(),
  responsibleParty: z.string().nullable(),
  dueAt: z.coerce.date().nullable(),
  state: customerCommitmentState,
  verifiedAt: z.coerce.date().nullable(),
  version: z.number(),
  refs: z.array(z.string()),
})
export const issueListResource = z.object({
  items: z.array(issueResource.extend({ occurrenceCount: z.number() })),
  commitments: z.array(commitmentResource),
  nextCommitmentsCursor: id.nullable().optional(),
  nextCursor: id.nullable(),
})
export const issueDetailResource = z.object({
  issue: issueResource,
  redirectedFrom: id.nullable(),
  occurrences: z.array(
    z.object({
      id,
      episodeId: id,
      conversationId: id,
      analysisId: id,
      refs: z.array(z.string()),
      outcome: intelligenceOutcome,
      priority: intelligencePriority,
      proposedIssueId: id.nullable(),
      reviewVersion: z.number(),
    }),
  ),
  commitments: z.array(commitmentResource),
})
export const issueEventsResource = z.object({
  items: z.array(
    z.object({
      id,
      createdAt: z.coerce.date(),
      actor: z.string(),
      reason: z.string(),
      type: customerIssueEventType,
    }),
  ),
  nextCursor: id.nullable(),
})
export const issueCommandResource = z.object({
  issueId: id.nullable(),
  commitmentId: id.nullable(),
  eventId: id,
  reused: z.boolean(),
})
