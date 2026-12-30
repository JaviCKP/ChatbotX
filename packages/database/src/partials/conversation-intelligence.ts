import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { type AIAgentModelConfig, aiAgentModelConfig } from "./ai"

export function intelligenceModelKey(model: AIAgentModelConfig) {
  if ("integrationId" in model) {
    return `openaiCompatible-${model.integrationId}`
  }
  return "kind" in model ? model.kind : model.provider
}
export const intelligenceIdleSeconds = [
  300, 600, 900, 1200, 1800, 2700, 3600, 7200, 10_800, 21_600, 28_800, 43_200,
  86_400,
] as const
export const intelligenceReasoning = z.enum(["none", "low", "medium", "high"])
export const intelligenceJobState = z.enum([
  "pending",
  "running",
  "completed",
  "failed",
  "disabled",
  "invalidated",
])
export const intelligenceOutcome = z.enum([
  "RESOLVED",
  "PARTIALLY_RESOLVED",
  "UNRESOLVED",
  "WAITING_CUSTOMER",
  "WAITING_BUSINESS",
  "ABANDONED",
  "UNKNOWN",
])
export const intelligencePriority = z.enum([
  "URGENT",
  "HIGH",
  "MEDIUM",
  "LOW",
  "NONE",
])
export const intelligenceReason = z.enum([
  "disabled",
  "empty",
  "sourceUnavailable",
  "modelUnavailable",
  "quotaExceeded",
  "attemptBudgetExhausted",
  "invalidOutput",
  "providerError",
  "recoveryPending",
  "conflict",
])
export const intelligenceSettingsInput = z.strictObject({
  expectedVersion: z
    .number()
    .int()
    .nonnegative()
    .describe(
      "Version returned by conversationIntelligence.getSettings; zero before the first save.",
    ),
  enabled: z
    .boolean()
    .describe("Enable future eligible messages only; never backfill history."),
  idleSeconds: z
    .number()
    .int()
    .refine((value) =>
      intelligenceIdleSeconds.some((option) => option === value),
    )
    .describe(
      "Idle delay in seconds; one of the 13 supported values from 300 to 86400.",
    ),
  intents: z
    .array(z.string().trim().min(1).max(80))
    .max(50)
    .describe(
      "Optional natural-language examples; empty uses the versioned defaults.",
    ),
  orderedModels: z
    .array(aiAgentModelConfig)
    .max(20)
    .describe(
      "Model overrides for connected providers. AI Platform is first when available, then connected providers in catalog order. At most three attempts. A maximum of 20 entries includes Platform.",
    ),
  reasoning: intelligenceReasoning.describe(
    "Reasoning effort where supported by the selected model.",
  ),
})
export type IntelligenceSettingsInput = z.infer<
  typeof intelligenceSettingsInput
>

/** Internal provenance; never accept it from a public message request. */
export const intelligenceAcceptance = z.strictObject({
  acceptedAt: z.iso.datetime(),
  sourceSentAt: z.iso.datetime().nullable(),
  origin: z.enum(["live", "import", "replay"]),
})
export type IntelligenceAcceptance = z.infer<typeof intelligenceAcceptance>
export const intelligenceSource = z.strictObject({
  id: zodBigintAsString(),
  createdAt: z.iso.datetime(),
  acceptedAt: z.iso.datetime(),
  hash: z.string().min(1).max(128),
})
export type IntelligenceSource = z.infer<typeof intelligenceSource>
export const intelligenceCoverage = z.strictObject({
  eligible: z.number().int().nonnegative(),
  included: z.number().int().nonnegative(),
  omitted: z.number().int().nonnegative(),
  partial: z.boolean(),
})
const refs = z.array(z.string().min(1).max(20)).min(1).max(20)
/** All fields required for strict structured-output providers. No tools. */
export const intelligenceOutput = z.strictObject({
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(6000),
  outcome: intelligenceOutcome,
  priority: intelligencePriority,
  nextAction: z.string().max(2000).nullable(),
  refs,
  intents: z
    .array(
      z.strictObject({
        label: z.string().trim().min(1).max(120),
        description: z.string().max(1000),
        outcome: intelligenceOutcome,
        refs,
      }),
    )
    .max(30),
})
export type IntelligenceOutput = z.infer<typeof intelligenceOutput>
export const intelligenceLease = z.strictObject({
  id: z.string(),
  until: z.iso.datetime(),
  sourceRevision: z.number().int(),
  settingsVersion: z.number().int(),
  attempt: z.number().int(),
  origin: z.enum(["automatic", "manual"]),
  language: z.string(),
})
export type IntelligenceLease = z.infer<typeof intelligenceLease>
export const intelligenceManualRequest = z.strictObject({
  at: z.iso.datetime(),
  actor: z.string().max(100),
  sourceRevision: z.number().int(),
  settingsVersion: z.number().int(),
})
export type IntelligenceManualRequest = z.infer<
  typeof intelligenceManualRequest
>
export const intelligenceAnalysisRequest = z.strictObject({
  episodeId: zodBigintAsString().describe(
    "Current episode id from conversationIntelligence.get.",
  ),
  expectedSourceRevision: z
    .number()
    .int()
    .positive()
    .describe(
      "Current sourceRevision from conversationIntelligence.get; rejects stale previews.",
    ),
  expectedSettingsVersion: z
    .number()
    .int()
    .positive()
    .describe(
      "Current settingsVersion from conversationIntelligence.get; rejects stale previews.",
    ),
})
export type IntelligenceAnalysisRequest = z.infer<
  typeof intelligenceAnalysisRequest
>

export function publicMessageAttributes(
  attributes: Record<string, unknown> | null,
) {
  if (!attributes) {
    return attributes
  }
  const { _conversationIntelligence, ...publicAttributes } = attributes
  return publicAttributes
}

export const intelligenceDefaultExamples = [
  "service_inquiry",
  "product_inquiry",
  "pricing_inquiry",
  "availability_inquiry",
  "booking_request",
  "order_request",
  "support_request",
  "complaint",
  "billing_issue",
  "payment_issue",
  "cancellation_request",
  "refund_request",
  "rescheduling_request",
  "account_update",
  "follow_up",
  "general_information",
  "sales_opportunity",
  "feedback",
  "other",
  "unclear",
] as const
