import type { IntelligenceOutput } from "@chatbotx.io/database/partials"
import type {
  ConversationEpisodeModel,
  ConversationIntelligenceSettingModel,
  MessageModel,
} from "@chatbotx.io/database/types"
import { beforeEach, expect, test, vi } from "vitest"

const r = vi.hoisted(() => ({
  pruneOrphans: vi.fn(),
  removeDetections: vi.fn(),
  removePendingCommitments: vi.fn(),
  enabled: vi.fn(),
  sources: vi.fn(),
  episodesById: vi.fn(),
  analysesById: vi.fn(),
  recovery: vi.fn(),
  retentionPage: vi.fn(),
  deleteAnalysis: vi.fn(),
  checkpoint: vi.fn(),
  workspace: vi.fn(),
  settings: vi.fn(),
  saveSettings: vi.fn(),
  disable: vi.fn(),
  current: vi.fn(),
  episode: vi.fn(),
  latest: vi.fn(),
  updateEpisode: vi.fn(),
  insertEpisode: vi.fn(),
  sourceAvailable: vi.fn(),
  hasActiveLease: vi.fn(),
  nextVersion: vi.fn(),
  insertAnalysis: vi.fn(),
  recoverySettings: vi.fn(),
  due: vi.fn(),
  expired: vi.fn(),
  episodeAt: vi.fn(),
  conversation: vi.fn(),
  source: vi.fn(),
  freeze: vi.fn(),
  manual: vi.fn(),
  contactInbox: vi.fn(),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  conversationIntelligenceRepository: {
    ...r,
    locked: (_id: string, callback: (tx: object) => unknown) => callback({}),
  },
  customerIssueRepository: {
    removeDetections: r.removeDetections,
    removePendingCommitments: r.removePendingCommitments,
    pruneOrphans: r.pruneOrphans,
    knownIssues: async () => [],
    commitments: async () => [],
  },
}))
vi.mock("../src/conversation/service", () => ({
  conversationService: { findByOrFail: r.conversation },
}))
vi.mock("../src/message/service", () => ({
  messageService: {
    findById: r.source,
    findManyForIntelligence: r.sources,
    listIntelligenceRecovery: r.recovery,
  },
}))
vi.mock("../src/contact-inbox/service", () => ({
  contactInboxService: { findByIdForWorkspace: r.contactInbox },
}))
vi.mock("../src/workspace-lifecycle/with-blocked-owner-guard", () => ({
  resolveWorkspaceFreezeReasonById: r.freeze,
}))
vi.mock("../src/conversation-intelligence/authorization", () => ({
  manualIntelligenceAuthorized: r.manual,
}))

import { sourceOf } from "../src/conversation-intelligence/policy"
import { conversationIntelligenceService as service } from "../src/conversation-intelligence/service"

let episode: ConversationEpisodeModel
let setting: ConversationIntelligenceSettingModel
let message: MessageModel
const output: IntelligenceOutput = {
  title: "Delivery",
  summary: "Waiting",
  refs: ["m1"],
  outcome: "WAITING_BUSINESS",
  priority: "HIGH",
  nextAction: null,
  intents: [],
}
const scope = { workspaceId: "1", conversationId: "2" }
const request = () => ({
  ...scope,
  episodeId: "3",
  expectedSettingsVersion: 1,
  expectedSourceRevision: 1,
  actor: "user:7",
})
const job = () => service.toJob(episode)
const result = () => ({
  output,
  model: "fixture",
  usage: { inputTokens: 1, outputTokens: 1 },
})
beforeEach(async () => {
  vi.resetAllMocks()
  const at = new Date("2026-12-01T00:00:00Z")
  setting = {
    workspaceId: "1",
    enabled: true,
    version: 1,
    activationVersion: 1,
    enabledAt: at,
    idleSeconds: 600,
    reasoning: "low",
    intents: [],
    orderedModels: [],
    id: "111",
    createdAt: at,
    updatedAt: at,
    intentDefaultsVersion: 1,
    recoveryCursor: null,
    retentionCursor: null,
    reconciledAt: null,
  }
  message = {
    id: "4",
    workspaceId: "1",
    conversationId: "2",
    contactInboxId: "5",
    createdAt: at,
    type: "message",
    messageType: "incoming",
    senderType: "contact",
    text: "Delivery",
    deletedAt: null,
    sendError: null,
  } as MessageModel
  episode = {
    id: "3",
    ...scope,
    contactId: "6",
    inboxId: "8",
    startedAt: at,
    lastEligibleAt: at,
    activationStartedAt: at,
    dueAt: at,
    autoDueAt: at,
    sourceRevision: 1,
    settingsVersion: 1,
    activationVersion: 1,
    attempts: 0,
    eligibleMessageCount: 1,
    jobState: "pending",
    sources: [await sourceOf(message, at.toISOString())],
    processingSnapshot: null,
    manualRequest: null,
    latestAnalysisId: null,
    closedAt: null,
    errorCode: null,
  } as ConversationEpisodeModel
  r.workspace.mockResolvedValue({
    id: "1",
    language: "en",
    scheduledDeletionAt: null,
  })
  r.enabled.mockImplementation(async () => (setting.enabled ? setting : null))
  r.removeDetections.mockResolvedValue(new Set())
  r.settings.mockImplementation(async () => setting)
  r.saveSettings.mockImplementation(async (value) =>
    Object.assign(setting, value),
  )
  r.current.mockImplementation(async () => episode)
  r.episodesById.mockImplementation(async () => [episode])
  r.analysesById.mockImplementation(async () => await r.retentionPage())
  r.episode.mockImplementation(async () => episode)
  r.updateEpisode.mockImplementation(async (_workspace, _id, patch) =>
    Object.assign(episode, patch),
  )
  r.insertEpisode.mockImplementation(async (value) => ({
    ...episode,
    ...value,
  }))
  r.insertAnalysis.mockImplementation(async (value) => ({ ...value, id: "9" }))
  r.nextVersion.mockResolvedValue(1)
  r.sourceAvailable.mockResolvedValue(true)
  r.hasActiveLease.mockResolvedValue(false)
  r.conversation.mockResolvedValue({ id: "2", contactId: "6", sourceId: null })
  r.source.mockImplementation(async () => message)
  r.sources.mockImplementation(async () => [await r.source()].filter(Boolean))
  r.contactInbox.mockResolvedValue({ inboxId: "8", channel: "webchat" })
  r.freeze.mockResolvedValue({ freezeReason: null })
  r.manual.mockResolvedValue(true)
  r.checkpoint.mockResolvedValue(undefined)
  r.recoverySettings.mockResolvedValue([])
  r.due.mockResolvedValue([])
  r.expired.mockResolvedValue([])
  r.episodeAt.mockResolvedValue([])
})
function required<T>(value: T | null | undefined): T {
  if (!value) {
    throw new Error("Expected fixture result")
  }
  return value
}
test("settings enable establishes activation boundary and disable honors version", async () => {
  setting.enabled = false
  await service.updateSettings("1", {
    enabled: true,
    expectedVersion: 1,
    idleSeconds: 600,
    intents: ["Delivery"],
    orderedModels: [],
    reasoning: "low",
  })
  expect(setting).toMatchObject({
    enabled: true,
    activationVersion: 2,
    version: 2,
  })
  expect(setting.enabledAt?.getTime()).toBeGreaterThan(
    new Date("2026-12-01").getTime(),
  )
  await expect(service.disable("1", 1)).rejects.toMatchObject({
    httpStatusCode: 409,
  })
  await service.disable("1", 2)
  expect(r.disable).toHaveBeenCalled()
  r.freeze.mockResolvedValue({ freezeReason: "ownerBlocked" })
  await expect(service.assertWritable("1")).rejects.toMatchObject({
    httpStatusCode: 403,
  })
  await expect(service.assertWritable("1", true)).resolves.toBeUndefined()
})
test.each([
  { activationVersion: 2 },
  { sourceRevision: 2 },
  { jobState: "completed" },
  { attempts: 3 },
  { dueAt: new Date("2099-01-01") },
])("claim refuses stale or ineligible work: %j", async (patch) => {
  const queued = job()
  Object.assign(episode, patch)
  expect(await service.claim(queued)).toBeNull()
  expect(r.updateEpisode).not.toHaveBeenCalled()
})
test("claim fences disabled settings, active leases, removed sources and revoked manual permission", async () => {
  setting.enabled = false
  expect(await service.claim(job())).toBeNull()
  setting.enabled = true
  r.hasActiveLease.mockResolvedValue(true)
  expect(await service.claim(job())).toBeNull()
  r.hasActiveLease.mockResolvedValue(false)
  r.sourceAvailable.mockResolvedValue(false)
  expect(await service.claim(job())).toBeNull()
  expect(episode.errorCode).toBe("sourceUnavailable")
  r.sourceAvailable.mockResolvedValue(true)
  episode.manualRequest = {
    at: new Date().toISOString(),
    actor: "user:7",
    sourceRevision: 1,
    settingsVersion: 1,
  }
  r.manual.mockResolvedValue(false)
  expect(await service.claim(job())).toBeNull()
  expect(episode.manualRequest).toBeNull()
})
test("lease is exclusive and failure cannot overwrite a different lease or source revision", async () => {
  const claim = required(await service.claim(job()))
  expect(episode.attempts).toBe(1)
  expect(await service.claim(job())).toBeNull()
  await service.fail(job(), { ...claim.lease, id: "other" }, "providerError")
  expect(episode.jobState).toBe("running")
  episode.sourceRevision = 2
  await service.fail(job(), claim.lease, "providerError")
  expect(episode.processingSnapshot).toBeNull()
  expect(episode.jobState).toBe("running")
})
test("failed model work keeps attempt budget and exposes retry state", async () => {
  const claim = required(await service.claim(job()))
  await service.fail(job(), claim.lease, "providerError")
  expect(episode).toMatchObject({
    attempts: 1,
    jobState: "failed",
    errorCode: "providerError",
    processingSnapshot: null,
  })
})
test("manual request queues once, returns running and reuses completed analysis without provider readiness", async () => {
  const readiness = vi.fn()
  expect(
    (await service.request({ ...request(), assertModelReady: readiness }))
      .disposition,
  ).toBe("queued")
  expect(readiness).toHaveBeenCalledTimes(1)
  const claim = required(await service.claim(job()))
  expect(claim.lease.origin).toBe("manual")
  expect((await service.request(request())).disposition).toBe("running")
  episode.latestAnalysisId = "9"
  r.latest.mockResolvedValue({ id: "9", sourceRevision: 1, settingsVersion: 1 })
  readiness.mockRejectedValue(new Error("provider disconnected"))
  expect(
    (await service.request({ ...request(), assertModelReady: readiness }))
      .disposition,
  ).toBe("reused")
  expect(readiness).toHaveBeenCalledTimes(1)
})
test("manual refuses version conflicts, exhausted budget and missing sources", async () => {
  await expect(
    service.request({ ...request(), expectedSourceRevision: 2 }),
  ).rejects.toMatchObject({ httpStatusCode: 409 })
  episode.attempts = 3
  await expect(service.request(request())).rejects.toMatchObject({
    data: { reason: "attemptBudgetExhausted" },
  })
  episode.attempts = 0
  r.sourceAvailable.mockResolvedValue(false)
  await expect(service.request(request())).rejects.toMatchObject({
    data: { reason: "sourceUnavailable" },
  })
  setting.enabled = false
  await expect(service.request(request())).rejects.toMatchObject({
    data: { reason: "disabled" },
  })
  setting.enabled = true
  episode.activationVersion = 2
  await expect(service.request(request())).rejects.toMatchObject({
    data: { reason: "empty" },
  })
})
test("completed analysis persists immutable source coverage and rejects foreign references", async () => {
  const claim = required(await service.claim(job()))
  await expect(
    service.finish(job(), claim.lease, {
      ...result(),
      output: { ...output, refs: ["m99"] },
    }),
  ).rejects.toMatchObject({ data: { reason: "invalidOutput" } })
  await expect(
    service.finish(job(), claim.lease, {
      ...result(),
      details: {
        issues: [],
        commitments: [],
        findings: [],
        topics: [],
        evaluations: [],
        sentiment: "MIXED",
        improvements: [{ suggestion: "Confirm the order", refs: ["m99"] }],
      },
    }),
  ).rejects.toMatchObject({ data: { reason: "invalidOutput" } })
  const analysis = required(await service.finish(job(), claim.lease, result()))
  expect(analysis).toMatchObject({
    id: "9",
    versionNo: 1,
    coverage: { included: 1, omitted: 0, partial: false },
  })
  expect(episode).toMatchObject({
    latestAnalysisId: "9",
    jobState: "completed",
    processingSnapshot: null,
  })
  expect(await service.finish(job(), claim.lease, result())).toBeNull()
})
test.each([
  "disabled",
  "newRevision",
  "expired",
  "removedSource",
  "revokedManual",
])("finish discards obsolete result: %s", async (reason) => {
  const claim = required(await service.claim(job()))
  if (reason === "disabled") {
    setting.enabled = false
  }
  if (reason === "newRevision") {
    episode.sourceRevision = 2
  }
  if (reason === "expired") {
    claim.lease.until = "2020-01-01T00:00:00Z"
  }
  if (reason === "removedSource") {
    r.source.mockResolvedValue(null)
  }
  if (reason === "revokedManual") {
    claim.lease.origin = "manual"
    r.manual.mockResolvedValue(false)
  }
  expect(await service.finish(job(), claim.lease, result())).toBeNull()
  expect(r.insertAnalysis).not.toHaveBeenCalled()
  expect(episode.processingSnapshot).toBeNull()
})
test("preview distinguishes disabled, empty, unavailable, exhausted and reusable states", async () => {
  expect((await service.get(scope)).preview.included).toBe(1)
  setting.enabled = false
  expect((await service.get(scope)).preview.blockedReason).toBe("disabled")
  setting.enabled = true
  episode.activationVersion = 2
  expect((await service.get(scope)).preview.blockedReason).toBe("empty")
  episode.activationVersion = 1
  r.source.mockResolvedValue(null)
  expect((await service.get(scope)).preview.blockedReason).toBe(
    "sourceUnavailable",
  )
  r.source.mockResolvedValue(message)
  episode.attempts = 3
  expect((await service.get(scope)).preview.blockedReason).toBe(
    "attemptBudgetExhausted",
  )
  episode.latestAnalysisId = "9"
  r.latest.mockResolvedValue({
    id: "9",
    output,
    sources: episode.sources,
    sourceRevision: 1,
    settingsVersion: 1,
  })
  expect((await service.get(scope)).preview.charge).toBe("none")
})
test("source validation rejects edited, removed and cross-conversation evidence", async () => {
  expect(await service.readSources(episode, episode.sources)).toHaveLength(1)
  message.text = "Edited"
  expect(await service.readSources(episode, episode.sources)).toBeNull()
  message.text = "Delivery"
  message.conversationId = "other"
  expect(await service.readSources(episode, episode.sources)).toBeNull()
  r.source.mockResolvedValue(null)
  expect(await service.readSources(episode, episode.sources)).toBeNull()
})
test("empty recovery scans do not create work", async () => {
  expect(await service.dueJobs()).toEqual([])
  await service.reconcileStorage()
  expect(r.updateEpisode).not.toHaveBeenCalled()
})

function liveMessage(at = "2026-12-01T01:00:00Z") {
  message.id = "10"
  message.contentAttributes = {
    _conversationIntelligence: {
      acceptedAt: at,
      sourceSentAt: null,
      origin: "live",
    },
  }
  return message
}
test("accepted live message extends current episode once and advances idle deadline", async () => {
  const first = required(await service.accept(liveMessage()))
  expect(first.sourceRevision).toBe(2)
  expect(episode.sources).toHaveLength(2)
  expect(episode.dueAt).toEqual(new Date("2026-12-01T01:10:00Z"))
  expect(await service.accept(message)).toBeNull()
  expect(episode.sourceRevision).toBe(2)
})
test("first live message creates an episode and idle gap closes the old episode", async () => {
  r.current.mockResolvedValue(null)
  expect(await service.accept(liveMessage())).not.toBeNull()
  expect(r.insertEpisode).toHaveBeenCalledWith(
    expect.objectContaining({
      activationVersion: 1,
      sourceRevision: 1,
      contactId: "6",
      inboxId: "8",
    }),
    expect.anything(),
  )
  r.current.mockImplementation(async () => episode)
  await service.accept(liveMessage("2026-12-03T00:00:00Z"))
  expect(r.updateEpisode).toHaveBeenCalledWith(
    "1",
    "3",
    expect.objectContaining({ closeReason: "idleGap" }),
    expect.anything(),
  )
})
test("activation changes and already closed episodes create fresh episodes", async () => {
  episode.activationVersion = 0
  await service.accept(liveMessage())
  expect(r.updateEpisode).toHaveBeenCalledWith(
    "1",
    "3",
    expect.objectContaining({ closeReason: "activationChanged" }),
    expect.anything(),
  )
  episode.closedAt = new Date()
  await service.accept(liveMessage())
  expect(r.insertEpisode).toHaveBeenCalledTimes(2)
})
test("non-live, ineligible and SMTP messages never schedule analysis", async () => {
  message.text = " "
  expect(await service.accept(message)).toBeNull()
  message.text = "Delivery"
  expect(await service.accept(message)).toBeNull()
  liveMessage()
  r.contactInbox.mockResolvedValue({ channel: "smtp" })
  expect(await service.accept(message)).toBeNull()
  r.contactInbox.mockResolvedValue(null)
  expect(await service.accept(message)).toBeNull()
  r.contactInbox.mockResolvedValue({ channel: "webchat", inboxId: "8" })
  setting.enabled = false
  expect(await service.accept(message)).toBeNull()
  setting.enabled = true
  r.workspace.mockResolvedValue({ scheduledDeletionAt: new Date() })
  await expect(service.accept(message)).rejects.toMatchObject({
    httpStatusCode: 409,
  })
})
test("late messages displaced from bounded context cannot increment revision", async () => {
  const source = required(episode.sources[0])
  episode.sources = Array.from({ length: 100 }, (_, index) => ({
    ...source,
    id: String(1000 + index),
    acceptedAt: "2026-12-01T02:00:00Z",
  }))
  expect(await service.accept(liveMessage())).toBeNull()
  expect(episode.sourceRevision).toBe(1)
})
test("due scan reconciles settings and edited sources instead of stale snapshots", async () => {
  r.due.mockResolvedValue([{ episode }])
  setting.version = 2
  expect(await service.dueJobs()).toHaveLength(1)
  expect(episode.settingsVersion).toBe(2)
  message.text = "Updated source"
  await service.dueJobs()
  expect(episode.sourceRevision).toBe(2)
  expect(episode.latestAnalysisId).toBeNull()
  r.source.mockResolvedValue(null)
  await service.dueJobs()
  expect(episode).toMatchObject({
    jobState: "invalidated",
    errorCode: "sourceUnavailable",
    sources: [],
  })
  setting.enabled = false
  expect(await service.dueJobs()).toEqual([])
})
test("retention deletes source-invalid analyses and records bounded recovery checkpoint", async () => {
  r.recoverySettings.mockResolvedValue([setting])
  r.recovery.mockResolvedValue([])
  r.retentionPage.mockResolvedValue([
    { id: "9", episodeId: "3", sources: episode.sources },
  ])
  r.source.mockResolvedValue(null)
  await service.reconcileStorage()
  expect(r.deleteAnalysis).toHaveBeenCalledWith("1", "9", expect.anything())
  // Pending AI-only commitments go first; handled ones survive the FK set null.
  expect(r.removePendingCommitments).toHaveBeenCalledWith(
    "1",
    ["9"],
    expect.anything(),
  )
  expect(r.removePendingCommitments.mock.invocationCallOrder[0]).toBeLessThan(
    r.deleteAnalysis.mock.invocationCallOrder[0] ?? 0,
  )
  expect(r.checkpoint).toHaveBeenCalledWith(
    "1",
    1,
    expect.objectContaining({ retentionCursor: null, recoveryCursor: null }),
    setting.reconciledAt,
  )
})

test("retention preserves analyses and checkpoint when shard lookup fails", async () => {
  episode.latestAnalysisId = "9"
  r.recoverySettings.mockResolvedValue([setting])
  r.recovery.mockResolvedValue([])
  r.retentionPage.mockResolvedValue([
    { id: "9", episodeId: "3", sources: episode.sources },
  ])
  // Legacy findById swallows the shard error, whereas the batch rejects.
  r.source.mockResolvedValue(null)
  r.sources.mockRejectedValue(new Error("offline"))
  const failed = vi.fn()
  await service.reconcileStorage().catch(failed)
  expect(r.deleteAnalysis).not.toHaveBeenCalled()
  expect(r.pruneOrphans).not.toHaveBeenCalled()
  expect(r.updateEpisode).not.toHaveBeenCalled()
  expect(r.checkpoint).toHaveBeenCalledWith(
    "1",
    setting.version,
    expect.objectContaining({
      retentionCursor: setting.retentionCursor,
      reconciledAt: expect.any(Date),
    }),
    setting.reconciledAt,
  )
  expect(failed).toHaveBeenCalled()
  expect(episode.latestAnalysisId).toBe("9")
})
test("replaying December 25 and 28 preserves the completed second episode", async () => {
  const first = { ...liveMessage("2026-12-25T00:00:00Z"), id: "1" }
  const second = { ...liveMessage("2026-12-28T00:00:00Z"), id: "2" }
  const startedAt = new Date("2026-12-28T00:00:00Z")
  Object.assign(episode, {
    startedAt,
    lastEligibleAt: startedAt,
    jobState: "completed",
    sources: [await sourceOf(second, startedAt.toISOString())],
  })
  r.recoverySettings.mockResolvedValue([setting])
  r.recovery.mockResolvedValue([first, second])
  r.retentionPage.mockResolvedValue([])
  await service.reconcileStorage()
  await service.reconcileStorage()
  expect(episode.sources.map((source) => source.id)).toEqual(["2"])
  expect(episode).toMatchObject({ sourceRevision: 1, jobState: "completed" })
  expect(r.updateEpisode).not.toHaveBeenCalled()
})

test("late arrivals inside the open interval join once and exactly 24 hours starts another episode", async () => {
  episode.lastEligibleAt = new Date("2026-12-01T03:00:00Z")
  expect(await service.accept(liveMessage())).not.toBeNull()
  expect(await service.accept(message)).toBeNull()
  expect(episode.lastEligibleAt.getUTCHours()).toBe(3)
  await service.accept({ ...liveMessage("2026-12-02T03:00:00Z"), id: "12" })
  expect(r.insertEpisode).toHaveBeenCalledTimes(1)
})
test("a replay outside the 100 message window does not reset attempts", async () => {
  for (let index = 0; index < 100; index++) {
    await service.accept({ ...liveMessage(), id: String(100 + index) })
  }
  episode.attempts = 2
  expect(episode.sources).toHaveLength(100)
  expect(
    await service.accept({ ...liveMessage("2026-12-01T00:00:00Z"), id: "4" }),
  ).toBeNull()
  expect(episode).toMatchObject({ sourceRevision: 101, attempts: 2 })
})
test("a second read can disprove a missing source before retention writes", async () => {
  r.recoverySettings.mockResolvedValue([setting])
  r.recovery.mockResolvedValue([])
  r.retentionPage.mockResolvedValue([
    { id: "9", episodeId: "3", sources: episode.sources },
  ])
  r.sources.mockResolvedValueOnce([])
  await service.reconcileStorage()
  expect(r.deleteAnalysis).not.toHaveBeenCalled()
  expect(r.sources).toHaveBeenCalledTimes(2)
})
test.each([
  1, 3,
])("crash after attempt %i expires once, late completion cannot commit", async (attempt) => {
  vi.useFakeTimers()
  try {
    episode.attempts = attempt - 1
    const claim = required(await service.claim(job()))
    const crashed = structuredClone(episode)
    r.expired.mockResolvedValue([crashed])
    vi.advanceTimersByTime(150_000)
    await service.dueJobs()
    await service.dueJobs()
    expect(episode.jobState).toBe(attempt === 3 ? "failed" : "pending")
    expect(episode.processingSnapshot).toBeNull()
    if (attempt === 3) {
      expect(episode.errorCode).toBe("attemptBudgetExhausted")
      expect(await service.claim(job())).toBeNull()
    }
    expect(await service.finish(job(), claim.lease, result())).toBeNull()
    expect(r.insertAnalysis).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

test("an evicted replay stays outside a previously full window after retention shrinks it", async () => {
  episode.eligibleMessageCount = 99
  episode.sources = [
    await sourceOf({ ...message, id: "10" }, episode.startedAt.toISOString()),
  ]
  expect(
    await service.accept({
      ...liveMessage(episode.startedAt.toISOString()),
      id: "9",
    }),
  ).toBeNull()
  expect(r.updateEpisode).not.toHaveBeenCalled()
})
test("the final expired lease ignores a late provider failure", async () => {
  episode.attempts = 2
  const { lease } = required(await service.claim(job()))
  lease.until = "2020-01-01T00:00:00Z"
  await service.fail(job(), lease, "providerError")
  expect(episode).toMatchObject({
    jobState: "failed",
    errorCode: "attemptBudgetExhausted",
    processingSnapshot: null,
    manualRequest: null,
  })
})
test("source windows deduplicate IDs and timestamp pairs before dispatching shard batches", async () => {
  const refs = Array.from({ length: 501 }, (_, index) => ({
    ...required(episode.sources[0]),
    id: String(index + 1),
  }))
  await service.sourceBatch("1", [...refs, ...refs])
  expect(r.sources).toHaveBeenCalledTimes(2)
  expect(r.sources.mock.calls[0]?.[1]).toHaveLength(500)
  expect(r.sources.mock.calls[1]?.[1]).toHaveLength(1)
})

test("an edit during initial inference schedules the refreshed revision without a new message", async () => {
  const claimed = required(await service.claim(job()))
  const updated = { ...message, text: "updated while running" }
  r.sources.mockResolvedValue([updated])
  expect(await service.finish(job(), claimed.lease, result())).toBeNull()
  expect(episode).toMatchObject({
    sourceRevision: 2,
    attempts: 0,
    jobState: "pending",
    processingSnapshot: null,
    latestAnalysisId: null,
  })
  expect(await service.context(episode)).toMatchObject([{ text: updated.text }])
  episode.dueAt = new Date(0)
  const next = required(await service.claim(job()))
  expect(await service.finish(job(), next.lease, result())).toMatchObject({
    sourceRevision: 2,
  })
})
test("disabled acceptance avoids loading conversation and contact inbox", async () => {
  setting.enabled = false
  expect(await service.accept(liveMessage())).toBeNull()
  expect(r.conversation).not.toHaveBeenCalled()
  expect(r.contactInbox).not.toHaveBeenCalled()
  expect(r.workspace).not.toHaveBeenCalled()
})
test("a deterministic issue limit ends this revision without another inference", async () => {
  const claimed = required(await service.claim(job()))
  await service.fail(job(), claimed.lease, "tooManyOccurrences")
  expect(episode).toMatchObject({
    jobState: "invalidated",
    processingSnapshot: null,
    attempts: 1,
  })
  expect(await service.claim(job())).toBeNull()
})

test("ten failed recovery pages rotate so the eleventh workspace can progress", async () => {
  const workspaces = Array.from({ length: 11 }, (_, i) => ({
    ...setting,
    workspaceId: String(i + 1),
    reconciledAt: null as Date | null,
  }))
  r.recoverySettings.mockImplementation(async () =>
    workspaces
      .toSorted((a, b) => Number(a.reconciledAt) - Number(b.reconciledAt))
      .slice(0, 10),
  )
  r.checkpoint.mockImplementation(async (id, _, patch) =>
    Object.assign(
      required(workspaces.find((row) => row.workspaceId === id)),
      patch,
    ),
  )
  r.recovery.mockRejectedValue(new Error("offline"))
  r.retentionPage.mockResolvedValue([])
  await expect(service.reconcileStorage()).rejects.toThrow()
  await expect(service.reconcileStorage()).rejects.toThrow()
  expect(r.retentionPage).toHaveBeenCalledWith("11", setting.retentionCursor)
})
