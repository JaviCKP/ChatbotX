import {
  conversationIntelligenceService,
  intelligenceException,
  intelligenceIssuesEnabled,
} from "@chatbotx.io/business"
import type {
  IntelligenceAnalysisRequest,
  IntelligenceSettingsInput,
} from "@chatbotx.io/database/partials"
import { enqueueConversationIntelligence } from "@chatbotx.io/worker-config"
import { canManageTranslation } from "@/features/translation/lib/assert-can-manage"
import {
  conversationScopeForCaller,
  type MemberScopeContext,
} from "@/lib/public-api/member-scope"

export type IntelligenceCaller = MemberScopeContext & {
  oauthPrincipal?: { subject: string }
  apiToken?: { id: string }
  accountToken?: { id: string }

  member?: NonNullable<MemberScopeContext["member"]> & { role: string }
}
export const canManageIntelligence = (caller: IntelligenceCaller) =>
  !caller.member || canManageTranslation(caller.member)
export function assertManageIntelligence(caller: IntelligenceCaller) {
  if (!canManageIntelligence(caller)) {
    throw intelligenceException("forbidden", 403)
  }
}
export async function getIntelligenceSettings(caller: IntelligenceCaller) {
  const settings = await conversationIntelligenceService.getSettings(
    caller.workspace.id,
  )
  return {
    enabled: false,
    enabledAt: null,
    activationVersion: 0,
    version: 0,
    idleSeconds: 600,
    intents: [],
    orderedModels: [],
    reasoning: "low" as const,
    intentDefaultsVersion: 1,
    ...settings,
    canManage: canManageIntelligence(caller),
  }
}
export async function listModels(caller: IntelligenceCaller) {
  const { listIntelligenceModels } = await import(
    "@chatbotx.io/ai/conversation-intelligence"
  )
  return listIntelligenceModels(caller.workspace.id)
}
export async function updateIntelligenceSettings(
  caller: IntelligenceCaller,
  request: IntelligenceSettingsInput,
) {
  assertManageIntelligence(caller)
  let normalized = request
  if (request.enabled) {
    const { effectiveIntelligenceModels } = await import(
      "@chatbotx.io/ai/conversation-intelligence"
    )
    const effective = await effectiveIntelligenceModels(
      caller.workspace.id,
      request.orderedModels,
    )
    if (!effective.length) {
      throw intelligenceException("modelUnavailable")
    }
    const platform = effective.find(
      (model) => "kind" in model && model.kind === "aiPlatform",
    )
    if (platform) {
      normalized = {
        ...request,
        orderedModels: [
          platform,
          ...request.orderedModels.filter(
            (model) => !("kind" in model && model.kind === "aiPlatform"),
          ),
        ],
      }
    }
  }
  await conversationIntelligenceService.updateSettings(
    caller.workspace.id,
    normalized,
  )
  return getIntelligenceSettings(caller)
}
export async function disableIntelligence(
  caller: IntelligenceCaller,
  expectedVersion: number,
) {
  assertManageIntelligence(caller)
  await conversationIntelligenceService.disable(
    caller.workspace.id,
    expectedVersion,
  )
  return getIntelligenceSettings(caller)
}
export async function getIntelligence(caller: IntelligenceCaller, id: string) {
  const state = await conversationIntelligenceService.get({
    workspaceId: caller.workspace.id,
    conversationId: id,
    scope: await conversationScopeForCaller(caller),
  })
  return {
    ...state,
    analysis: state.analysis
      ? {
          ...state.analysis,
          details: publicDetails(caller, state.analysis.details),
          sources: state.analysis.sources.map(({ id, createdAt }) => ({
            id,
            createdAt,
          })),
        }
      : null,
    canAnalyze: canManageIntelligence(caller),
  }
}
export async function requestIntelligence(
  caller: IntelligenceCaller,
  input: IntelligenceAnalysisRequest & { id: string },
) {
  assertManageIntelligence(caller)
  const result = await conversationIntelligenceService.request({
    ...input,
    workspaceId: caller.workspace.id,
    conversationId: input.id,
    scope: await conversationScopeForCaller(caller),
    actor: manualActor(caller),
    assertModelReady: async () => {
      const { effectiveIntelligenceModels } = await import(
        "@chatbotx.io/ai/conversation-intelligence"
      )
      const settings = await conversationIntelligenceService.getSettings(
        caller.workspace.id,
      )
      if (
        !(
          await effectiveIntelligenceModels(
            caller.workspace.id,
            settings?.orderedModels ?? [],
          )
        ).length
      ) {
        throw intelligenceException("modelUnavailable")
      }
    },
  })
  if (result.disposition === "queued") {
    try {
      await enqueueConversationIntelligence(result.job)
    } catch {
      throw intelligenceException("recoveryPending", 503)
    }
  }
  return result
}
export async function getEvidence(
  caller: IntelligenceCaller,
  input: { id: string; analysisId: string; referenceId: string },
) {
  return conversationIntelligenceService.evidence({
    ...input,
    workspaceId: caller.workspace.id,
    conversationId: input.id,
    scope: await conversationScopeForCaller(caller),
  })
}

export function manualActor(caller: IntelligenceCaller) {
  if (caller.member) {
    return `member:${caller.member.userId}`
  }
  if (caller.oauthPrincipal) {
    return `member:${caller.oauthPrincipal.subject}`
  }
  if (caller.accountToken) {
    return `account:${caller.accountToken.id}`
  }
  return `token:${caller.apiToken?.id ?? ""}`
}

export async function listIntelligenceHistory(
  caller: IntelligenceCaller,
  input: { id: string; before?: string },
) {
  return conversationIntelligenceService.history({
    ...input,
    workspaceId: caller.workspace.id,
    conversationId: input.id,
    scope: await conversationScopeForCaller(caller),
  })
}
export async function listIntelligenceVersions(
  caller: IntelligenceCaller,
  input: { id: string; episodeId: string; before?: string },
) {
  return conversationIntelligenceService.versions({
    ...input,
    workspaceId: caller.workspace.id,
    conversationId: input.id,
    scope: await conversationScopeForCaller(caller),
  })
}
export async function getIntelligenceAnalysis(
  caller: IntelligenceCaller,
  input: { id: string; analysisId: string },
) {
  const analysis = await conversationIntelligenceService.analysis({
    ...input,
    workspaceId: caller.workspace.id,
    conversationId: input.id,
    scope: await conversationScopeForCaller(caller),
  })
  return {
    ...analysis,
    details: publicDetails(caller, analysis.details),
    sources: analysis.sources.map(({ id, createdAt }) => ({ id, createdAt })),
  }
}

export function intelligenceCapabilities(caller: IntelligenceCaller) {
  const admin = canManageIntelligence(caller)
  return {
    issues: intelligenceIssuesEnabled(),
    canEdit:
      admin || caller.member?.permissions.editConversationIntelligence === true,
    canVerify:
      admin ||
      caller.member?.permissions.verifyConversationCommitments === true,
    canViewEvaluations:
      admin || caller.member?.permissions.viewConversationEvaluations === true,
  }
}

function publicDetails(
  caller: IntelligenceCaller,
  details: import("@chatbotx.io/database/partials").IntelligenceDetails | null,
) {
  if (!details) {
    return null
  }
  const canView = intelligenceCapabilities(caller).canViewEvaluations
  return {
    ...details,
    improvements: canView ? details.improvements : undefined,
    evaluations: canView ? details.evaluations : [],
  }
}
