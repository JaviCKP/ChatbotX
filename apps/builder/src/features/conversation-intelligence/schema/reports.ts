import { channelTypes } from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
export const reportRequest = z.object({
  from: z.coerce
    .date()
    .describe("Inclusive start instant, aligned to the workspace timezone"),
  to: z.coerce
    .date()
    .describe("Exclusive end instant; at most 90 days after from"),
  inboxIds: z
    .array(zodBigintAsString())
    .max(100)
    .optional()
    .describe(
      "Inbox ids from inboxes.list; omitted selects all readable Inboxes",
    ),
  channels: z
    .array(channelTypes)
    .max(50)
    .optional()
    .describe("Channel types to include; omitted selects all channels"),
})
export const reportResource = z.object({
  from: z.coerce.date(),
  to: z.coerce.date(),
  previousFrom: z.coerce.date(),
  timezone: z.string(),
  updatedAt: z.coerce.date(),
  cards: z.array(
    z.object({
      id: z.string(),
      tab: z.enum(["outcomes", "issues", "commitments", "business"]),
      unit: z.enum(["count", "percent", "hours"]),
      basis: z.enum(["period", "current", "series", "breakdown"]),
      value: z.number().nullable(),
      previous: z.number().nullable(),
      changePercent: z
        .number()
        .nullable()
        .optional()
        .describe(
          "Relative change versus previous, null for current, unknown or zero baseline",
        ),
      rows: z.array(
        z.object({
          label: z.string(),
          value: z.number().nullable(),
          series: z.string().nullable(),
          contactId: zodBigintAsString().optional(),
          conversationId: zodBigintAsString().optional(),
          findingCode: z.string().optional(),
          findingTitle: z.string().optional(),
        }),
      ),
    }),
  ),
})
export const reportExportResource = z.object({
  filename: z.string(),
  contentType: z.string(),
  content: z.string(),
})
