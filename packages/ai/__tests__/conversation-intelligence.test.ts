import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  catalog: vi.fn(),
  integration: vi.fn(),
  compatible: vi.fn(),
  generate: vi.fn(),
  resolve: vi.fn(),
  writable: vi.fn(),
  settings: vi.fn(),
  operation: vi.fn(),
}))
vi.mock("@chatbotx.io/business/ai-platform", () => ({
  aiPlatformWorkspaceService: { getStatus: mocks.catalog },
}))
vi.mock("@chatbotx.io/business/integration-openai-compatible/service", () => ({
  integrationOpenaiCompatibleService: { listByWorkspaceId: mocks.compatible },
}))
vi.mock("../src/server/factory", () => ({
  getAIIntegrationInDB: mocks.integration,
}))
vi.mock("../src/server/services/translation-model", () => ({
  resolveTranslationModel: mocks.resolve,
}))
vi.mock("@chatbotx.io/business", () => ({
  CI_DEFAULT_INTENTS: ["support"],
  conversationIntelligenceService: {
    assertWritable: mocks.writable,
    getSettings: mocks.settings,
  },
  intelligenceException: (reason: string) => new Error(reason),
}))
vi.mock("@chatbotx.io/business/ai-platform/runtime", () => ({
  withPlatformOperation: mocks.operation,
}))
vi.mock("ai", () => ({
  generateText: mocks.generate,
  Output: { object: (value: unknown) => value },
}))
vi.mock("../src/server/services/translator", () => ({
  quickAnswerSettings: () => ({ reasoning: "none" }),
}))

import type { ConversationIntelligenceSettingModel } from "@chatbotx.io/database/types"
import {
  generateConversationAnalysis,
  intelligenceReasoningSettings,
} from "../src/server/services/conversation-analysis"
import {
  effectiveIntelligenceModels,
  listIntelligenceModels,
} from "../src/server/services/conversation-intelligence-models"

beforeEach(() => {
  vi.clearAllMocks()
  mocks.catalog.mockResolvedValue({
    enabled: true,
    available: true,
    defaultModels: { chat: "test-model" },
    models: [
      { model: "test-model", name: "Test model", capabilities: ["chat"] },
    ],
  })
  mocks.integration.mockResolvedValue(null)
  mocks.compatible.mockResolvedValue([
    {
      id: "12",
      name: "Local adapter",
      defaultModel: "local-model",
      enabled: true,
    },
  ])
  mocks.resolve.mockResolvedValue({
    model: { provider: "openai.chat", modelId: "test-model" },
    modelId: "test/model",
  })
  mocks.writable.mockResolvedValue(undefined)
  mocks.settings.mockResolvedValue({ enabled: true, version: 1 })
  mocks.operation.mockImplementation((_context, run) => run())
  mocks.generate.mockResolvedValue({
    output: { summary: "Test" },
    usage: { inputTokens: 10, outputTokens: 20 },
  })
})
describe("conversation intelligence model policy", () => {
  test("projects all connected compatible models and puts Platform first without autoReply", async () => {
    const models = await effectiveIntelligenceModels("1", [
      { kind: "openaiCompatible", integrationId: "12", model: "local-model" },
    ])
    expect(models[0]).toEqual({ kind: "aiPlatform", model: "test-model" })
    expect(models[1]).toMatchObject({ integrationId: "12" })
    expect(
      (await listIntelligenceModels("1")).find(
        (entry) => entry.key === "openaiCompatible-12",
      )?.name,
    ).toBe("Local adapter")
  })
  test("removed connections are not used and duplicates do not create fallback attempts", async () => {
    mocks.catalog.mockResolvedValue({
      enabled: false,
      available: false,
      defaultModels: {},
      models: [],
    })
    expect(
      await effectiveIntelligenceModels("1", [
        { kind: "openaiCompatible", integrationId: "999", model: "x" },
      ]),
    ).toEqual([
      { kind: "openaiCompatible", integrationId: "12", model: "local-model" },
    ])
    const saved = {
      kind: "openaiCompatible" as const,
      integrationId: "12",
      model: "local-model",
    }
    expect(await effectiveIntelligenceModels("1", [saved, saved])).toHaveLength(
      1,
    )
  })
  test("durable attempt selects fallback, disables SDK retries and retains operation identity", async () => {
    const setting: ConversationIntelligenceSettingModel = {
      id: "1",
      workspaceId: "1",
      createdAt: new Date(),
      updatedAt: new Date(),
      version: 1,
      activationVersion: 1,
      enabled: true,
      enabledAt: new Date(),
      idleSeconds: 300,
      intentDefaultsVersion: 1,
      recoveryCursor: null,
      retentionCursor: null,
      reconciledAt: null,
      orderedModels: [
        { kind: "openaiCompatible", integrationId: "12", model: "local-model" },
      ],
      reasoning: "low",
      intents: [],
    }
    const input = {
      workspaceId: "1",
      conversationId: "2",
      episodeId: "3",
      setting,
      lease: {
        id: "4",
        until: new Date().toISOString(),
        sourceRevision: 1,
        settingsVersion: 1,
        attempt: 2,
        origin: "automatic" as const,
        language: "vi",
      },
      messages: [
        {
          text: "Help",
          sender: "contact",
          source: { id: "42", hash: "internal" },
        },
      ],
    }
    await generateConversationAnalysis(input)
    expect(mocks.resolve).toHaveBeenCalledWith(
      expect.objectContaining({
        modelConfig: expect.objectContaining({ integrationId: "12" }),
      }),
    )
    expect(JSON.parse(mocks.generate.mock.calls[0]?.[0].prompt)).toEqual([
      { ref: "m1", text: "Help", sender: "contact" },
    ])
    expect(mocks.generate).toHaveBeenCalledWith(
      expect.objectContaining({
        maxRetries: 0,
        abortSignal: expect.any(AbortSignal),
      }),
    )
    expect(mocks.operation).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: "ci-3-1-1-2", attempt: 2 }),
      expect.any(Function),
    )
    mocks.settings.mockResolvedValue({ enabled: false, version: 2 })
    await expect(generateConversationAnalysis(input)).rejects.toThrow(
      "disabled",
    )
    expect(mocks.generate).toHaveBeenCalledTimes(1)
  })
  test("connected providers are included automatically in registry order, ignoring saved order", async () => {
    const models = await effectiveIntelligenceModels("1", [
      { kind: "openaiCompatible", integrationId: "12", model: "local-model" },
      { kind: "aiPlatform", model: "test-model" },
    ])
    expect(
      models.map((model) => ("kind" in model ? model.kind : model.provider)),
    ).toEqual(["aiPlatform", "openaiCompatible"])
    mocks.catalog.mockResolvedValue({
      enabled: false,
      available: false,
      defaultModels: {},
      models: [],
    })
    mocks.compatible.mockResolvedValue([])
    expect(await effectiveIntelligenceModels("1", [])).toEqual([])
  })
  test("none reasoning uses the shared quick-answer policy", () => {
    expect(intelligenceReasoningSettings("model", "none")).toEqual({
      reasoning: "none",
    })
  })
})
