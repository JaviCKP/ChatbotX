import { conversationIntelligenceService } from "@chatbotx.io/business"
import { distributedLock } from "@chatbotx.io/redis"
import { enqueueConversationIntelligence } from "@chatbotx.io/worker-config"

import { normalizeError } from "universal-error-normalizer"
import { logger } from "../../lib/logger"

export const reconcileConversationIntelligence = () =>
  distributedLock.runExclusive({
    key: "schedule:conversation-intelligence",
    timeoutInSeconds: 55,
    fn: async () => {
      const errors: unknown[] = []
      try {
        await conversationIntelligenceService.reconcileStorage()
      } catch (error) {
        logger.warn(
          { err: normalizeError(error) },
          "Intelligence storage reconciliation incomplete",
        )
        errors.push(error)
      }
      for (const job of await conversationIntelligenceService.dueJobs()) {
        try {
          await enqueueConversationIntelligence(job)
        } catch (error) {
          logger.warn(
            {
              err: normalizeError(error),
              workspaceId: job.workspaceId,
              episodeId: job.episodeId,
            },
            "Intelligence enqueue failed",
          )
          errors.push(error)
        }
      }
      if (errors.length) {
        throw new AggregateError(
          errors,
          "Conversation intelligence reconciliation incomplete",
        )
      }
    },
  })
