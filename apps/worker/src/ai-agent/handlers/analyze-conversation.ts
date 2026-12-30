import { generateConversationAnalysis } from "@chatbotx.io/ai/conversation-intelligence"
import {
  conversationIntelligenceService,
  withBlockedOwnerGuard,
} from "@chatbotx.io/business"
import { isAiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import type { AIJobAnalyzeConversation } from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"

export async function handleAnalyzeConversation(
  data: AIJobAnalyzeConversation["data"],
) {
  return await withBlockedOwnerGuard(data.workspaceId, async () => {
    const claim = await conversationIntelligenceService.claim(data)
    if (!claim) {
      return
    }
    try {
      const context = await conversationIntelligenceService.context(
        claim.episode,
      )
      if (!context?.length) {
        await conversationIntelligenceService.fail(
          data,
          claim.lease,
          "sourceUnavailable",
        )
        return
      }
      const result = await generateConversationAnalysis({
        ...data,
        ...claim,
        messages: context,
      })
      await conversationIntelligenceService.finish(data, claim.lease, result)
    } catch (err) {
      let reason:
        | "invalidOutput"
        | "quotaExceeded"
        | "modelUnavailable"
        | "providerError" = "providerError"
      if (
        err instanceof ChatbotXException &&
        err.data?.reason === "tooManyOccurrences"
      ) {
        await conversationIntelligenceService.fail(
          data,
          claim.lease,
          "tooManyOccurrences",
        )
        return
      }
      if (isAiPlatformError(err) && err.reason === "creditsExhausted") {
        reason = "quotaExceeded"
      }
      if (
        err instanceof ChatbotXException &&
        err.data?.reason === "modelUnavailable"
      ) {
        reason = "modelUnavailable"
      }
      if (
        err instanceof ChatbotXException &&
        err.data?.reason === "invalidOutput"
      ) {
        reason = "invalidOutput"
      }
      await conversationIntelligenceService.fail(data, claim.lease, reason)
      // Do not log provider responses or chat text.
      logger.warn(
        {
          workspaceId: data.workspaceId,
          episodeId: data.episodeId,
          attempt: claim.lease.attempt,
          revision: data.sourceRevision,
          conversationId: data.conversationId,
          reason,
        },
        "Conversation analysis failed",
      )
      throw new Error(`Conversation analysis failed: ${reason}`)
    }
  })
}
