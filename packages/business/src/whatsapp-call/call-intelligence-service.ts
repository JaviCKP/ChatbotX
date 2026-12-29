import type { WhatsappCallAiSummary } from "@chatbotx.io/database/partials"
import { conversationIntelligenceRepository as repository } from "@chatbotx.io/database/repositories"
import { createId } from "@chatbotx.io/utils"
import {
  conversationIntelligenceService,
  intelligenceException,
} from "../conversation-intelligence/service"
import { notFoundException, summaryAlreadyGeneratingException } from "../errors"
import { hashSourceText } from "../translation/source-hash"

const textOf = (call: {
  transcript: string | null
  transcriptSegments: { text: string }[] | null
}) =>
  call.transcript ||
  call.transcriptSegments?.map((part) => part.text).join(" ") ||
  ""
export const callIntelligenceService = {
  async claim(workspaceId: string, callId: string) {
    await conversationIntelligenceService.assertWritable(workspaceId)
    return repository.locked(workspaceId, async (tx) => {
      const call = await repository.call(workspaceId, callId, tx)
      if (!call) {
        throw notFoundException("Call not found")
      }
      const workspace = await repository.workspace(workspaceId, tx)
      if (
        !workspace ||
        workspace.scheduledDeletionAt ||
        !(await repository.sourceAvailable(workspaceId, call.inboxId, tx))
      ) {
        throw intelligenceException("sourceUnavailable", 409)
      }
      const text = textOf(call)
      if (!text.trim()) {
        throw intelligenceException("empty")
      }
      const setting = await repository.settings(workspaceId, tx)
      if (!setting) {
        throw intelligenceException("modelUnavailable")
      }
      const sourceHash = await hashSourceText(text)
      const previous = call.aiSummaryGeneration
      if (
        previous?.sourceHash === sourceHash &&
        previous.completedVersion === setting.version &&
        call.aiSummary
      ) {
        return { reused: call.aiSummary }
      }
      if (previous?.leaseUntil && new Date(previous.leaseUntil) > new Date()) {
        throw summaryAlreadyGeneratingException()
      }
      const attempts =
        previous?.sourceHash === sourceHash ? previous.attempts : 0
      if (attempts >= 3) {
        throw intelligenceException("attemptBudgetExhausted")
      }
      const lease = {
        sourceHash,
        settingsVersion: setting.version,
        attempts: attempts + 1,
        leaseId: createId(),
        leaseUntil: new Date(Date.now() + 90_000).toISOString(),
        completedVersion: null,
      }
      await repository.updateCall(
        workspaceId,
        callId,
        {
          aiSummaryGeneration: lease,
          ...(previous && previous.sourceHash !== sourceHash
            ? { aiSummary: null, aiSummaryProvider: null, aiSummarizedAt: null }
            : {}),
        },
        tx,
      )
      return {
        lease,
        setting,
        text: text.slice(-48_000),
        language: workspace?.language ?? "en",
      }
    })
  },
  async settle(input: {
    workspaceId: string
    callId: string
    leaseId: string
    result?: WhatsappCallAiSummary
    model?: string
  }) {
    if (input.result) {
      await conversationIntelligenceService.assertWritable(input.workspaceId)
    }
    return repository.locked(input.workspaceId, async (tx) => {
      const call = await repository.call(input.workspaceId, input.callId, tx)
      const state = call?.aiSummaryGeneration
      if (!(call && state) || state.leaseId !== input.leaseId) {
        return false
      }
      const setting = await repository.settings(input.workspaceId, tx)
      const workspace = await repository.workspace(input.workspaceId, tx)
      const valid =
        !!input.result &&
        !!workspace &&
        !workspace.scheduledDeletionAt &&
        (await repository.sourceAvailable(
          input.workspaceId,
          call.inboxId,
          tx,
        )) &&
        setting?.version === state.settingsVersion &&
        (await hashSourceText(textOf(call))) === state.sourceHash &&
        !!state.leaseUntil &&
        new Date(state.leaseUntil) > new Date()
      await repository.updateCall(
        input.workspaceId,
        input.callId,
        {
          aiSummaryGeneration: {
            ...state,
            leaseId: null,
            leaseUntil: null,
            completedVersion: valid ? state.settingsVersion : null,
          },
          ...(valid
            ? {
                aiSummary: input.result,
                aiSummaryProvider: input.model,
                aiSummarizedAt: new Date(),
              }
            : {}),
        },
        tx,
      )
      return valid
    })
  },
}
