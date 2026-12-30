import { beforeEach, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  enqueue: vi.fn(),
  reconcileStorage: vi.fn(),
  dueJobs: vi.fn(),
  claim: vi.fn(),
  context: vi.fn(),
  finish: vi.fn(),
  fail: vi.fn(),
  generate: vi.fn(),
  guard: vi.fn(),
  platformError: vi.fn(),
}))
vi.mock("@chatbotx.io/ai/conversation-intelligence", () => ({
  generateConversationAnalysis: mocks.generate,
}))
vi.mock("@chatbotx.io/business", () => ({
  conversationIntelligenceService: mocks,
  withBlockedOwnerGuard: mocks.guard,
}))
vi.mock("@chatbotx.io/business/ai-platform/client", () => ({
  isAiPlatformError: mocks.platformError,
}))
vi.mock("../src/lib/logger", () => ({ logger: { warn: vi.fn() } }))

import { handleAnalyzeConversation } from "../src/ai-agent/handlers/analyze-conversation"

const job = {
  workspaceId: "1",
  conversationId: "2",
  episodeId: "3",
  settingsVersion: 1,
  sourceRevision: 1,
  dueAt: new Date(0).toISOString(),
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.platformError.mockReturnValue(false)
  mocks.guard.mockImplementation((_id, run) => run())
  mocks.claim.mockResolvedValue({
    episode: {},
    setting: {},
    lease: { attempt: 1 },
  })
  mocks.context.mockResolvedValue([{ text: "Help", sender: "contact" }])
  mocks.generate.mockResolvedValue({
    output: {},
    model: "test",
    usage: { inputTokens: 1, outputTokens: 2 },
  })
  mocks.finish.mockResolvedValue({ id: "4" })
  mocks.fail.mockResolvedValue(undefined)
})
test("runs generation only for the authoritative claim and persists the result", async () => {
  await handleAnalyzeConversation(job)
  expect(mocks.generate).toHaveBeenCalledTimes(1)
  expect(mocks.finish).toHaveBeenCalledWith(
    job,
    { attempt: 1 },
    expect.objectContaining({ model: "test" }),
  )
  mocks.claim.mockResolvedValue(null)
  await handleAnalyzeConversation(job)
  expect(mocks.generate).toHaveBeenCalledTimes(1)
})
test("does not call the model for a removed source", async () => {
  mocks.context.mockResolvedValue(null)
  await handleAnalyzeConversation(job)
  expect(mocks.generate).not.toHaveBeenCalled()
  expect(mocks.fail).toHaveBeenCalledWith(
    job,
    { attempt: 1 },
    "sourceUnavailable",
  )
})
test("persists provider failure before requesting retry", async () => {
  mocks.generate.mockRejectedValue(new Error("provider down"))
  await expect(handleAnalyzeConversation(job)).rejects.toThrow("providerError")
  expect(mocks.fail).toHaveBeenCalledWith(job, { attempt: 1 }, "providerError")
})
test("an occurrence limit stops retries after the first paid generation", async () => {
  const { ChatbotXException } = await import("@chatbotx.io/business/errors")
  const error = new ChatbotXException(
    "Limit reached",
    "conversationIntelligence",
    422,
  )
  error.data = { reason: "tooManyOccurrences" }
  mocks.finish.mockRejectedValueOnce(error)
  await handleAnalyzeConversation(job)
  expect(mocks.generate).toHaveBeenCalledTimes(1)
  expect(mocks.fail).toHaveBeenCalledWith(
    job,
    { attempt: 1 },
    "tooManyOccurrences",
  )
})
test("blocked workspace exits without retry or paid work", async () => {
  mocks.guard.mockResolvedValue(undefined)
  await handleAnalyzeConversation(job)
  expect(mocks.claim).not.toHaveBeenCalled()
  expect(mocks.generate).not.toHaveBeenCalled()
})

test("classifies exhausted credits without logging provider payloads", async () => {
  mocks.platformError.mockReturnValue(true)
  mocks.generate.mockRejectedValue({ reason: "creditsExhausted" })
  await expect(handleAnalyzeConversation(job)).rejects.toThrow("quotaExceeded")
  expect(mocks.fail).toHaveBeenCalledWith(job, { attempt: 1 }, "quotaExceeded")
})
test("classifies unavailable models for a translated status", async () => {
  const { ChatbotXException } = await import("@chatbotx.io/business/errors")
  const error = new ChatbotXException(
    "Unavailable",
    "conversationIntelligence",
    422,
  )
  error.data = { reason: "modelUnavailable" }
  mocks.generate.mockRejectedValue(error)
  await expect(handleAnalyzeConversation(job)).rejects.toThrow(
    "modelUnavailable",
  )
  expect(mocks.fail).toHaveBeenCalledWith(
    job,
    { attempt: 1 },
    "modelUnavailable",
  )
})

vi.mock("@chatbotx.io/redis", () => ({
  distributedLock: {
    runExclusive: ({ fn }: { fn: () => Promise<void> }) => fn(),
  },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueConversationIntelligence: mocks.enqueue,
}))
test("schedules other work even after a failed retention scan and a queue failure", async () => {
  const { reconcileConversationIntelligence } = await import(
    "../src/schedule/handlers/reconcile-conversation-intelligence"
  )
  mocks.reconcileStorage.mockRejectedValueOnce(new Error("offline"))
  const other = { ...job, workspaceId: "9" }
  mocks.dueJobs.mockResolvedValue([job, other])
  mocks.enqueue.mockRejectedValueOnce(new Error("queue unavailable"))
  await expect(reconcileConversationIntelligence()).rejects.toThrow(
    "incomplete",
  )
  expect(mocks.enqueue).toHaveBeenLastCalledWith(other)
})
