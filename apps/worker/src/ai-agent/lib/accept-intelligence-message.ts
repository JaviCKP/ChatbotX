import {
  conversationIntelligenceService,
  messageService,
} from "@chatbotx.io/business"
import type { MessageModel } from "@chatbotx.io/database/types"
import { enqueueConversationIntelligence } from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"

/** Never retry a delivered send because analysis bookkeeping failed. */
export async function acceptIntelligenceMessage(
  message: MessageModel,
  stamp = false,
) {
  try {
    const stored = stamp
      ? await messageService.stampIntelligenceAcceptance(message, new Date())
      : message
    if (!stored) {
      return
    }
    const job = await conversationIntelligenceService.accept(stored)
    if (job) {
      await enqueueConversationIntelligence(job)
    }
  } catch (err) {
    logger.warn(
      {
        err,
        workspaceId: message.workspaceId,
        conversationId: message.conversationId,
        messageId: message.id,
      },
      "Conversation intelligence acceptance needs recovery",
    )
  }
}
