import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { localUrl } from "./common.mjs"

const require = createRequire(
  new URL("../../../apps/worker/package.json", import.meta.url),
)
const authRequire = createRequire(
  new URL("../../../apps/builder/package.json", import.meta.url),
)
const { hashPassword } = authRequire("better-auth/crypto")
const { intelligenceResource } = authRequire(
  "./src/features/conversation-intelligence/schema/resource.ts",
)
const {
  assertThrowawayDatabase,
} = require("./__tests__/integration/support/real-database.ts")
const {
  seedContact,
  seedWebchatChannel,
} = require("./__tests__/integration/support/seed.ts")
const { db, eq } = require("@chatbotx.io/database/client")
const schema = require("@chatbotx.io/database/schema")
const { ROOT_TENANT_ID } = require("@chatbotx.io/database/partials")
const { userRepository } = require("@chatbotx.io/database/repositories")
const { createId } = require("@chatbotx.io/utils")
const {
  conversationIntelligenceService: ci,
  workspaceService,
  workspaceApiTokenService,
  userService,
  messageService,
} = require("@chatbotx.io/business")
const {
  generateWorkspaceToken,
} = require("@chatbotx.io/business/workspace-api-token/credentials")
const {
  integrationOpenaiCompatibleService: compatible,
} = require("@chatbotx.io/business/integration-openai-compatible/service")
const { createQueueWorker } = require("./src/lib/create-queue-worker.ts")
const {
  handleAnalyzeConversation,
} = require("./src/ai-agent/handlers/analyze-conversation.ts")
const {
  acceptIntelligenceMessage,
} = require("./src/ai-agent/lib/accept-intelligence-message.ts")
const {
  queueNames,
  AIJobAction,
  enqueueConversationIntelligence,
} = require("@chatbotx.io/worker-config")
require("@chatbotx.io/business/audit")

localUrl(process.env.DATABASE_URL)
localUrl(process.env.REDIS_URL)
localUrl(process.env.CI_MOCK_URL)
await assertThrowawayDatabase()
const fixtures = new Map()
async function token(workspaceId, permission = "full", scopes = null) {
  const key = await generateWorkspaceToken()
  await workspaceApiTokenService.createToken({
    workspaceId,
    name: "CI E2E",
    permission,
    scopes,
    tokenHash: key.tokenHash,
    tokenPrefix: key.tokenPrefix,
  })
  return key.token
}
async function seed() {
  const password = randomBytes(24).toString("hex")
  const email = `ci-${createId()}@example.test`
  const { userId } = await userRepository.insertWithCredential({
    email,
    name: "CI E2E Owner",
    hashedPassword: await hashPassword(password),
    tenantId: ROOT_TENANT_ID,
  })
  await userService.clearMustChangePassword(userId)
  const tenantId = await workspaceService.resolveWorkspaceTenant({
    ownerId: userId,
  })
  const workspace = await workspaceService.create({
    data: { name: "CI E2E", ownerId: userId, tenantId, language: "en" },
    createdBy: userId,
    consumeInstallIntent: false,
  })
  const workspaceId = workspace.id
  const { inboxId } = await seedWebchatChannel(workspaceId)
  const contact = await seedContact({
    workspaceId,
    inboxId,
    channel: "webchat",
    sourceId: createId(),
    firstName: "CI E2E Customer",
  })
  for (const [name, model] of [
    ["CI First adapter", "ci-first"],
    ["CI Fallback adapter", "ci-second"],
  ]) {
    await compatible.connect({
      workspaceId,
      name,
      preset: "custom",
      baseURL: `${process.env.CI_MOCK_URL}/v1`,
      defaultModel: model,
      apiKey: "ci-test-only",
      enabled: true,
      autoReply: false,
    })
  }
  const callId = createId()
  // Fixture records, never a real telephony connection or customer call.
  await db.insert(schema.whatsappCallModel).values({
    id: callId,
    workspaceId,
    inboxId,
    contactInboxId: contact.contactInboxId,
    conversationId: contact.conversationId,
    direction: "userInitiated",
    status: "completed",
    transcript: "Customer: where is my delivery? Agent: I will check.",
  })
  const f = {
    workspaceId,
    inboxId,
    ...contact,
    callId,
    email,
    password,
    token: await token(workspaceId),
    secondEditorToken: await token(workspaceId, "full", ["inbox"]),
    readonlyToken: await token(workspaceId, "read_only"),
    wrongScopeToken: await token(workspaceId, "full", ["contacts"]),
  }
  fixtures.set(workspaceId, f)
  return f
}
const initial = await seed()
writeFileSync(process.env.CI_FIXTURE_FILE, JSON.stringify(initial), {
  mode: 0o600,
})
const worker = createQueueWorker(
  queueNames.enum.aiAgent,
  (job) => {
    assert.equal(
      job.data.type,
      AIJobAction.analyzeConversation,
      "Only CI analysis jobs are allowed in this test worker",
    )
    return handleAnalyzeConversation(job.data.data)
  },
  { concurrency: 2 },
)
await worker.waitUntilReady()
async function control(body) {
  if (body.action === "seed") {
    return seed()
  }
  if (body.action === "quiesce") {
    for (const workspaceId of fixtures.keys()) {
      const setting = await ci.getSettings(workspaceId)
      if (setting?.enabled) {
        await ci.disable(workspaceId, setting.version)
      }
    }
    return { done: true }
  }
  const f = fixtures.get(body.workspaceId)
  assert(f, "Unknown fixture workspace")
  if (body.action === "state") {
    return ci.get({
      workspaceId: f.workspaceId,
      conversationId: f.conversationId,
    })
  }
  if (body.action === "validate-state") {
    const state = await ci.get({
      workspaceId: f.workspaceId,
      conversationId: f.conversationId,
    })
    const parsed = intelligenceResource.safeParse({
      ...state,
      canAnalyze: true,
    })
    return parsed.success
      ? []
      : parsed.error.issues.map(({ path, code, message }) => ({
          path,
          code,
          message,
        }))
  }
  if (body.action === "message") {
    const at = new Date()
    const { message } = await messageService.createOrUpdate({
      id: createId(),
      workspaceId: f.workspaceId,
      conversationId: f.conversationId,
      contactInboxId: f.contactInboxId,
      sourceId: createId(),
      type: "message",
      senderType: "contact",
      messageType: "incoming",
      contentType: "text",
      text: body.text ?? "Please check delivery",
      createdAt: at,
      contentAttributes: {
        _conversationIntelligence: {
          acceptedAt: at.toISOString(),
          sourceSentAt: at.toISOString(),
          origin: body.origin ?? "live",
        },
      },
    })
    // Real post-persist producer -> real BullMQ -> real handler. Channel transport is not under test.
    await acceptIntelligenceMessage(message)
    return { id: message.id, createdAt: message.createdAt }
  }
  if (body.action === "advance") {
    // Explicit fixture clock shortcut: inspect scheduled dueAt before calling this.
    const episode = await db.query.conversationEpisodeModel.findFirst({
      where: {
        workspaceId: f.workspaceId,
        conversationId: f.conversationId,
        closedAt: { isNull: true },
      },
    })
    assert(episode, "No current episode")
    await db
      .update(schema.conversationEpisodeModel)
      .set({ dueAt: new Date() })
      .where(eq(schema.conversationEpisodeModel.id, episode.id))
    for (const job of await ci.dueJobs()) {
      await enqueueConversationIntelligence(job)
    }
    return { advanced: true }
  }
  if (body.action === "reconcile") {
    await ci.reconcileStorage()
    for (const job of await ci.dueJobs()) {
      await enqueueConversationIntelligence(job)
    }
    return { reconciled: true }
  }
  if (body.action === "disconnect" || body.action === "connect") {
    for (const row of await compatible.listByWorkspaceId(f.workspaceId)) {
      await compatible.update(f.workspaceId, row.id, {
        enabled: body.action === "connect",
      })
    }
    return { done: true }
  }
  if (body.action === "edit-source") {
    const row = await db.query.messageModel.findFirst({
      where: { workspaceId: f.workspaceId, id: body.id },
    })
    assert(row, "Source must belong to fixture")
    await db
      .update(schema.messageModel)
      .set(
        body.deleted
          ? { deletedAt: new Date() }
          : { text: "Edited fixture source" },
      )
      .where(eq(schema.messageModel.id, row.id))
    return { done: true }
  }
  if (body.action === "empty-call") {
    await db
      .update(schema.whatsappCallModel)
      .set({ transcript: null, transcriptSegments: null })
      .where(eq(schema.whatsappCallModel.id, f.callId))
    return { done: true }
  }
  if (body.action === "stats") {
    const analyses = await db
      .select({ id: schema.conversationAnalysisModel.id })
      .from(schema.conversationAnalysisModel)
      .where(eq(schema.conversationAnalysisModel.workspaceId, f.workspaceId))
    return { analyses: analyses.length }
  }
  throw new Error("Unknown fixture action")
}
const server = createServer(async (req, res) => {
  res.setHeader("content-type", "application/json")
  if (req.headers.authorization !== `Bearer ${process.env.CI_CONTROL_TOKEN}`) {
    res.writeHead(403).end("{}")
    return
  }
  try {
    const chunks = []
    for await (const chunk of req) {
      chunks.push(chunk)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}")
    res.end(
      JSON.stringify(
        req.url === "/health" ? { ready: true } : await control(body),
      ),
    )
  } catch (error) {
    process.stderr.write(`${error.stack}\n`)
    res.writeHead(500).end(JSON.stringify({ error: error.message }))
  }
})
server.listen(Number(process.env.CI_CONTROL_PORT), "127.0.0.1")
// This is a test harness entry, not a production worker entry.
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, async () => {
    server.close()
    await worker.close()
    await db.$client.end()
    process.exit(0)
  })
}
