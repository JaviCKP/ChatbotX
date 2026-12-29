// @vitest-environment node
import { db, eq, sql } from "@chatbotx.io/database/client"
import {
  intelligenceSnapshotRepository,
  conversationIntelligenceRepository as repository,
} from "@chatbotx.io/database/repositories"
import {
  contactInboxModel,
  contactModel,
  conversationModel,
  inboxModel,
  messageModel,
  userModel,
  whatsappCallModel,
  workspaceMemberModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"
import { conversationIntelligenceService as service } from "../../src/conversation-intelligence/service"
import { callIntelligenceService } from "../../src/whatsapp-call/call-intelligence-service"
import { FULL_WORKSPACE_MEMBER_PERMISSIONS } from "../../src/workspace-member/permissions"

vi.mock("../../src/workspace-lifecycle/with-blocked-owner-guard", () => ({
  resolveWorkspaceFreezeReasonById: vi
    .fn()
    .mockResolvedValue({ freezeReason: null }),
}))
vi.mock("@chatbotx.io/redis", async (original) => ({
  ...(await original<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, load: () => Promise<unknown>) => load(),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
}))

const databaseUrl = process.env.DATABASE_URL
  ? new URL(process.env.DATABASE_URL)
  : null
const expected = process.env.E2E_THROWAWAY_DATABASE
const disposable =
  expected &&
  /^chatbotx_it_ci_[a-f0-9]{12}$/.test(expected) &&
  databaseUrl?.hostname === "127.0.0.1" &&
  databaseUrl.pathname === `/${expected}`
const enabled =
  disposable ||
  (databaseUrl?.port === "55432" && databaseUrl.pathname === "/ci_test")
describe.skipIf(!enabled)(
  "conversation intelligence transactions on isolated PostgreSQL",
  () => {
    const ownerId = createId(),
      workspaceId = createId(),
      contactId = createId(),
      inboxId = createId(),
      contactInboxId = createId(),
      conversationId = createId()
    let verifiedDatabase = false
    beforeAll(async () => {
      const { rows } = await db.execute<{ name: string }>(
        sql`SELECT current_database() AS name`,
      )
      expect(rows[0]?.name).toEqual(disposable ? expected : "ci_test")
      verifiedDatabase = true
      await db
        .insert(userModel)
        .values({ id: ownerId, email: `ci-${ownerId}@example.test` })
      await db
        .insert(workspaceModel)
        .values({ id: workspaceId, ownerId, name: "CI isolated test" })
      await db.insert(workspaceMemberModel).values({
        workspaceId,
        userId: ownerId,
        role: "owner",
        permissions: FULL_WORKSPACE_MEMBER_PERMISSIONS,
      })
      await db.insert(contactModel).values({ id: contactId, workspaceId })
      await db.insert(inboxModel).values({
        id: inboxId,
        workspaceId,
        channel: "webchat",
        name: "CI test",
        sourceId: createId(),
      })
      await db.insert(contactInboxModel).values({
        id: contactInboxId,
        originalContactId: contactId,
        contactId,
        inboxId,
        channel: "webchat",
        source: "webchat",
        sourceId: createId(),
      })
      await db
        .insert(conversationModel)
        .values({ id: conversationId, contactId, workspaceId })
    })
    afterAll(async () => {
      if (!verifiedDatabase) {
        return
      }
      await db
        .delete(messageModel)
        .where(eq(messageModel.workspaceId, workspaceId))
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, ownerId))
    })
    const accept = async (
      text: string,
      persistOnly = false,
      now = new Date(),
    ) => {
      const [message] = await db
        .insert(messageModel)
        .values({
          workspaceId,
          conversationId,
          contactInboxId,
          text,
          messageType: "incoming",
          contentType: "text",
          senderType: "contact",
          sourceId: createId(),
          createdAt: now,
          contentAttributes: {
            _conversationIntelligence: {
              acceptedAt: now.toISOString(),
              sourceSentAt: now.toISOString(),
              origin: "live",
            },
          },
        })
        .returning()
      if (!message) {
        throw new Error("Message not inserted")
      }
      return {
        message,
        job: persistOnly ? null : await service.accept(message),
      }
    }
    test("CAS, activation, timer, duplicate input, manual reuse, concurrency and disable fence", async () => {
      expect((await accept("Before activation")).job).toBeNull()
      const setting = await service.updateSettings(workspaceId, {
        expectedVersion: 0,
        enabled: true,
        idleSeconds: 600,
        intents: [],
        orderedModels: [],
        reasoning: "low",
      })
      await expect(
        service.updateSettings(workspaceId, {
          expectedVersion: 0,
          enabled: true,
          idleSeconds: 600,
          intents: [],
          orderedModels: [],
          reasoning: "low",
        }),
      ).rejects.toMatchObject({ httpStatusCode: 409 })
      const first = await accept("I need delivery help")
      if (!first.job) {
        throw new Error("Expected job")
      }
      expect(await service.accept(first.message)).toBeNull()
      expect(await service.claim(first.job)).toBeNull()
      const request = {
        workspaceId,
        conversationId,
        episodeId: first.job.episodeId,
        expectedSourceRevision: first.job.sourceRevision,
        expectedSettingsVersion: setting.version,
        actor: `member:${ownerId}`,
      }
      const [manual1, manual2] = await Promise.all([
        service.request(request),
        service.request(request),
      ])
      expect(manual1.job.episodeId).toBe(manual2.job.episodeId)
      const claims = await Promise.all([
        service.claim(manual1.job),
        service.claim(manual2.job),
      ])
      expect(claims.filter(Boolean)).toHaveLength(1)
      const claim = claims.find((value) => value !== null)
      if (!claim) {
        throw new Error("Expected claim")
      }
      expect((await service.request(request)).disposition).toBe("running")
      const saved = await service.finish(manual1.job, claim.lease, {
        output: {
          title: "Delivery",
          summary: "Customer requests delivery help",
          outcome: "WAITING_BUSINESS",
          priority: "LOW",
          nextAction: "Check shipment",
          refs: ["m1"],
          intents: [
            {
              label: "Delivery help",
              description: "Check shipment",
              outcome: "WAITING_BUSINESS",
              refs: ["m1"],
            },
          ],
        },
        model: "test/adapter",
        usage: { inputTokens: 10, outputTokens: 20 },
      })
      expect(saved?.versionNo).toBe(1)
      const filters = {
        intelligenceOutcomes: ["WAITING_BUSINESS" as const],
        intelligencePriorities: ["LOW" as const],
        needsAttention: true,
      }
      const candidates = await intelligenceSnapshotRepository.candidates(
        workspaceId,
        filters,
        {
          scope: { id: { in: [conversationId] } },
        },
      )
      expect(candidates.map(({ analysis }) => analysis.id)).toEqual([saved?.id])
      expect(
        await intelligenceSnapshotRepository.candidates(workspaceId, filters, {
          scope: { id: { in: [createId()] } },
        }),
      ).toEqual([])
      expect((await service.request(request)).disposition).toBe("reused")
      expect(await service.claim(manual1.job)).toBeNull()
      const second = await accept("There is a new address")
      expect(second.job?.sourceRevision).toBe(2)
      expect((await service.get({ workspaceId, conversationId })).stale).toBe(
        true,
      )
      await service.disable(workspaceId, setting.version)
      if (second.job) {
        expect(await service.claim(second.job)).toBeNull()
      }
      const current = await repository.settings(workspaceId)
      expect(current?.enabled).toBe(false)
    })
    const activate = async () => {
      let current = await repository.settings(workspaceId)
      if (current?.enabled) {
        await service.disable(workspaceId, current.version)
        current = await repository.settings(workspaceId)
      }
      return service.updateSettings(workspaceId, {
        expectedVersion: current?.version ?? 0,
        enabled: true,
        idleSeconds: 300,
        intents: [],
        orderedModels: [],
        reasoning: "low",
      })
    }
    const manual = async () => {
      const current = await repository.current(workspaceId, conversationId)
      const setting = await repository.settings(workspaceId)
      if (!(current && setting)) {
        throw new Error("Fixture is missing")
      }
      return service.request({
        workspaceId,
        conversationId,
        episodeId: current.id,
        expectedSourceRevision: current.sourceRevision,
        expectedSettingsVersion: setting.version,
        actor: `member:${ownerId}`,
      })
    }
    test("recovers shard-to-main writes and deduplicates repeated recovery scans", async () => {
      await activate()
      const { message } = await accept("Recover this committed message", true)
      await service.reconcileStorage()
      const episode = await repository.current(workspaceId, conversationId)
      expect(episode?.sources.some((source) => source.id === message.id)).toBe(
        true,
      )
      await service.reconcileStorage()
      expect(
        (await repository.current(workspaceId, conversationId))?.sourceRevision,
      ).toBe(episode?.sourceRevision)
    })
    test("recovery preserves a completed episode across a 24h boundary and page restart", async () => {
      await activate()
      const start = Date.now()
      vi.useFakeTimers({ toFake: ["Date"] })
      try {
        await accept("Previous", false, new Date(start))
        vi.setSystemTime(start + 3 * 86_400_000)
        const { message } = await accept("New")
        const request = await manual()
        const claimed = await service.claim(request.job)
        if (!claimed) {
          throw new Error("Expected claim")
        }
        await service.finish(request.job, claimed.lease, {
          output: {
            title: "New",
            summary: "New",
            refs: ["m1"],
            outcome: "UNKNOWN",
            priority: "NONE",
            intents: [],
            nextAction: null,
          },
          model: "fixture",
          usage: { inputTokens: 1, outputTokens: 1 },
        })
        await service.reconcileStorage()
        await service.reconcileStorage()
        const current = await repository.current(workspaceId, conversationId)
        expect(current).toMatchObject({
          sourceRevision: 1,
          jobState: "completed",
        })
        expect(current?.sources.map((source) => source.id)).toEqual([
          message.id,
        ])
      } finally {
        vi.useRealTimers()
      }
      // A later activation wins even if a previous producer was ahead of our clock.
      const setting = await activate()
      await accept("Next activation")
      const current = await repository.current(workspaceId, conversationId)
      expect(current?.activationVersion).toBe(setting.activationVersion)
      expect(current?.closedAt).toBeNull()
    })
    test("settings revision redrive preserves attempts and invalidates the old tuple", async () => {
      const setting = await activate()
      await accept("Pending settings revision")
      const request = await manual()
      const claim = await service.claim(request.job)
      if (!claim) {
        throw new Error("Expected claim")
      }
      await service.fail(request.job, claim.lease, "providerError")
      await service.updateSettings(workspaceId, {
        expectedVersion: setting.version,
        enabled: true,
        idleSeconds: 600,
        intents: ["Support"],
        orderedModels: [],
        reasoning: "medium",
      })
      await repository.locked(workspaceId, (tx) =>
        repository.updateEpisode(
          workspaceId,
          request.job.episodeId,
          { dueAt: new Date(0) },
          tx,
        ),
      )
      const jobs = await service.dueJobs()
      const redriven = jobs.find(
        (job) => job.episodeId === request.job.episodeId,
      )
      expect(redriven?.settingsVersion).toBe(setting.version + 1)
      expect(
        (await repository.current(workspaceId, conversationId))?.attempts,
      ).toBe(1)
      expect(await service.claim(request.job)).toBeNull()
    })
    test("manual authority is checked again after queueing", async () => {
      await activate()
      await accept("Revoked manual request")
      const request = await manual()
      await db
        .delete(workspaceMemberModel)
        .where(eq(workspaceMemberModel.userId, ownerId))
      expect(await service.claim(request.job)).toBeNull()
      const episode = await repository.current(workspaceId, conversationId)
      expect(episode?.manualRequest).toBeNull()
      expect(episode?.attempts).toBe(0)
      await db.insert(workspaceMemberModel).values({
        workspaceId,
        userId: ownerId,
        role: "owner",
        permissions: FULL_WORKSPACE_MEMBER_PERMISSIONS,
      })
    })
    test("a revoked membership during inference fences the result at commit", async () => {
      await activate()
      await accept("Recheck membership after running")
      const request = await manual()
      const claim = await service.claim(request.job)
      if (!claim) {
        throw new Error("Expected a running job")
      }
      await db
        .delete(workspaceMemberModel)
        .where(eq(workspaceMemberModel.userId, ownerId))
      try {
        const result = await service.finish(request.job, claim.lease, {
          output: {
            title: "Revoked",
            summary: "Member removed",
            outcome: "UNKNOWN",
            priority: "NONE",
            nextAction: null,
            refs: ["m1"],
            intents: [],
          },
          model: "test/adapter",
          usage: { inputTokens: 1, outputTokens: 1 },
        })
        expect(result).toBeNull()
        expect(
          await repository.current(workspaceId, conversationId),
        ).toMatchObject({
          latestAnalysisId: null,
          manualRequest: null,
          processingSnapshot: null,
        })
      } finally {
        await db.insert(workspaceMemberModel).values({
          workspaceId,
          userId: ownerId,
          role: "owner",
          permissions: FULL_WORKSPACE_MEMBER_PERMISSIONS,
        })
      }
    })
    test("overlapping recovery scans fence crashed workers and stop after three leases", async () => {
      await activate()
      await accept("Worker stopped after claiming")
      const { job } = await manual()
      for (let attempt = 1; attempt <= 3; attempt++) {
        const claim = await service.claim(job)
        if (!claim) {
          throw new Error("Expected a lease")
        }
        expect(claim.lease.attempt).toBe(attempt)
        await repository.locked(workspaceId, (tx) =>
          repository.updateEpisode(
            workspaceId,
            job.episodeId,
            {
              processingSnapshot: {
                ...claim.lease,
                until: new Date(0).toISOString(),
              },
            },
            tx,
          ),
        )
        const scans = await Promise.all([service.dueJobs(), service.dueJobs()])
        expect(
          scans.flat().some((row) => row.episodeId === job.episodeId),
        ).toBe(attempt < 3)
        await service.fail(job, claim.lease, "providerError")
        expect(
          await repository.current(workspaceId, conversationId),
        ).toMatchObject({
          attempts: attempt,
          jobState: attempt === 3 ? "failed" : "pending",
          processingSnapshot: null,
        })
      }
      expect(await service.claim(job)).toBeNull()
      expect(
        await repository.current(workspaceId, conversationId),
      ).toMatchObject({
        manualRequest: null,
        errorCode: "attemptBudgetExhausted",
      })
    })
    test("shared attempt budget cannot be reset by repeated manual requests", async () => {
      await activate()
      await accept("Failure budget")
      for (let attempt = 1; attempt <= 3; attempt++) {
        const request = await manual()
        const claim = await service.claim(request.job)
        expect(claim?.lease.attempt).toBe(attempt)
        if (claim) {
          await service.fail(request.job, claim.lease, "providerError")
        }
      }
      await expect(manual()).rejects.toMatchObject({
        data: { reason: "attemptBudgetExhausted" },
      })
      const state = await service.get({ workspaceId, conversationId })
      expect(state.episode?.attempts).toBe(3)
    })
    test("outside-conversation scope and workspace reads fail closed", async () => {
      await expect(
        service.get({
          workspaceId,
          conversationId,
          scope: { chatScope: "none", teamIds: [], userId: ownerId },
        }),
      ).rejects.toMatchObject({ code: "notFound" })
      await expect(
        service.get({ workspaceId: createId(), conversationId }),
      ).rejects.toMatchObject({ code: "notFound" })
    })
    test("source edits advance the revision and removed sources invalidate results", async () => {
      await activate()
      const first = await accept("Original source")
      const request = await manual()
      const claim = await service.claim(request.job)
      if (!claim) {
        throw new Error("Expected claim")
      }
      const result = {
        output: {
          title: "Support",
          summary: "Original source",
          outcome: "UNKNOWN" as const,
          priority: "NONE" as const,
          nextAction: null,
          refs: ["m1"],
          intents: [],
        },
        model: "test/adapter",
        usage: { inputTokens: 1, outputTokens: 1 },
      }
      const saved = await service.finish(request.job, claim.lease, result)
      expect(saved).not.toBeNull()
      await db
        .update(messageModel)
        .set({ text: "Edited source" })
        .where(eq(messageModel.id, first.message.id))
      expect(
        (await service.get({ workspaceId, conversationId })).analysis,
      ).toBeNull()
      await service.reconcileStorage()
      const updated = await repository.current(workspaceId, conversationId)
      expect(updated?.sourceRevision).toBe(2)
      expect(updated?.latestAnalysisId).toBeNull()
      if (saved) {
        expect(
          await repository.latest(workspaceId, request.job.episodeId, saved.id),
        ).toBeNull()
      }
      await db.delete(messageModel).where(eq(messageModel.id, first.message.id))
      await repository.locked(workspaceId, (tx) =>
        repository.updateEpisode(
          workspaceId,
          request.job.episodeId,
          { dueAt: new Date(0) },
          tx,
        ),
      )
      await service.dueJobs()
      expect(
        (await repository.current(workspaceId, conversationId))?.jobState,
      ).toBe("invalidated")
    })
    test("evidence validates references and expired/old leases cannot commit", async () => {
      await activate()
      await accept("Source citation")
      const request = await manual()
      const claim = await service.claim(request.job)
      if (!claim) {
        throw new Error("Expected lease")
      }
      const result = {
        output: {
          title: "Citation",
          summary: "Source citation",
          outcome: "UNKNOWN" as const,
          priority: "NONE" as const,
          nextAction: null,
          refs: ["m1"],
          intents: [],
        },
        model: "test",
        usage: { inputTokens: 1, outputTokens: 1 },
      }
      await expect(
        service.finish(request.job, claim.lease, {
          ...result,
          output: { ...result.output, refs: ["m999"] },
        }),
      ).rejects.toMatchObject({ data: { reason: "invalidOutput" } })
      expect(
        await service.finish(
          request.job,
          { ...claim.lease, id: "obsolete" },
          result,
        ),
      ).toBeNull()
      const saved = await service.finish(request.job, claim.lease, result)
      if (!saved) {
        throw new Error("Expected result")
      }
      expect(
        (
          await service.evidence({
            workspaceId,
            conversationId,
            analysisId: saved.id,
            referenceId: "m1",
          })
        ).text,
      ).toBe("Source citation")
      await expect(
        service.evidence({
          workspaceId,
          conversationId,
          analysisId: saved.id,
          referenceId: "m999",
        }),
      ).rejects.toMatchObject({ code: "notFound" })
      await expect(
        service.evidence({
          workspaceId,
          conversationId,
          analysisId: createId(),
          referenceId: "m1",
        }),
      ).rejects.toMatchObject({ code: "notFound" })
      await accept("New source during an old run")
      const second = await manual()
      const secondClaim = await service.claim(second.job)
      if (!secondClaim) {
        throw new Error("Expected lease")
      }
      expect(
        await service.finish(
          second.job,
          { ...secondClaim.lease, until: new Date(0).toISOString() },
          result,
        ),
      ).toBeNull()
    })
    test("disabling fences an already running result and a new activation starts a new episode", async () => {
      const setting = await activate()
      const original = await accept("Old activation")
      const request = await manual()
      const claim = await service.claim(request.job)
      if (!claim) {
        throw new Error("Expected lease")
      }
      await service.disable(workspaceId, setting.version)
      await expect(manual()).rejects.toMatchObject({
        data: { reason: "disabled" },
      })
      expect(
        await service.finish(request.job, claim.lease, {
          output: {
            title: "Obsolete",
            summary: "Must not be saved",
            outcome: "UNKNOWN",
            priority: "NONE",
            nextAction: null,
            refs: ["m1"],
            intents: [],
          },
          model: "test",
          usage: { inputTokens: 1, outputTokens: 1 },
        }),
      ).toBeNull()
      await activate()
      const fresh = await accept("New activation")
      expect(fresh.job?.episodeId).not.toBe(original.job?.episodeId)
      expect(
        (await repository.current(workspaceId, conversationId))?.sources,
      ).toHaveLength(1)
      await expect(
        service.request({
          workspaceId,
          conversationId,
          actor: `member:${ownerId}`,
          episodeId: request.job.episodeId,
          expectedSourceRevision: 1,
          expectedSettingsVersion: setting.version,
        }),
      ).rejects.toMatchObject({ data: { reason: "conflict" } })
    })
    test("invalid provenance, non-direct channels, and quota gates prevent paid work", async () => {
      await activate()
      const { message } = await accept("Provenance guard", true)
      expect(await service.accept({ ...message, text: "" })).toBeNull()
      expect(
        await service.accept({ ...message, contentAttributes: null }),
      ).toBeNull()
      await db
        .update(conversationModel)
        .set({ sourceId: "comment-fixture" })
        .where(eq(conversationModel.id, conversationId))
      expect(await service.accept(message)).toBeNull()
      await db
        .update(conversationModel)
        .set({ sourceId: null })
        .where(eq(conversationModel.id, conversationId))
      const { resolveWorkspaceFreezeReasonById } = await import(
        "../../src/workspace-lifecycle/with-blocked-owner-guard"
      )
      vi.mocked(resolveWorkspaceFreezeReasonById).mockResolvedValueOnce({
        freezeReason: "ownerBlocked",
      } as Awaited<ReturnType<typeof resolveWorkspaceFreezeReasonById>>)
      await expect(service.assertWritable(workspaceId)).rejects.toMatchObject({
        data: { reason: "quotaExceeded" },
      })
    })
    test("call summaries fence concurrent/transcript-stale work, reuse success and preserve retry budget", async () => {
      const callId = createId()
      await db.insert(whatsappCallModel).values({
        id: callId,
        workspaceId,
        conversationId,
        contactInboxId,
        inboxId,
        direction: "userInitiated",
        transcript: "Customer requests delivery support",
      })
      const claims = await Promise.allSettled([
        callIntelligenceService.claim(workspaceId, callId),
        callIntelligenceService.claim(workspaceId, callId),
      ])
      expect(
        claims.filter((value) => value.status === "fulfilled"),
      ).toHaveLength(1)
      const claim = claims.find((value) => value.status === "fulfilled")
      if (claim?.status !== "fulfilled" || !claim.value.lease) {
        throw new Error("Missing lease")
      }
      expect(
        await callIntelligenceService.settle({
          workspaceId,
          callId,
          leaseId: "invalid",
          result: { summary: "Wrong" },
        }),
      ).toBe(false)
      expect(
        await callIntelligenceService.settle({
          workspaceId,
          callId,
          leaseId: claim.value.lease.leaseId,
          result: { summary: "Delivery help" },
          model: "fake",
        }),
      ).toBe(true)
      expect(
        (await callIntelligenceService.claim(workspaceId, callId)).reused,
      ).toEqual({ summary: "Delivery help" })
      await db
        .update(whatsappCallModel)
        .set({ transcript: "A changed transcript" })
        .where(eq(whatsappCallModel.id, callId))
      const changed = await callIntelligenceService.claim(workspaceId, callId)
      if (!changed.lease) {
        throw new Error("Missing changed lease")
      }
      expect(changed.lease.attempts).toBe(1)
      await db
        .update(whatsappCallModel)
        .set({ transcript: "Another transcript" })
        .where(eq(whatsappCallModel.id, callId))
      expect(
        await callIntelligenceService.settle({
          workspaceId,
          callId,
          leaseId: changed.lease.leaseId,
          result: { summary: "Stale" },
        }),
      ).toBe(false)
      for (let attempt = 1; attempt <= 3; attempt++) {
        const failed = await callIntelligenceService.claim(workspaceId, callId)
        if (!failed.lease) {
          throw new Error("Missing failed lease")
        }
        expect(failed.lease.attempts).toBe(attempt)
        await callIntelligenceService.settle({
          workspaceId,
          callId,
          leaseId: failed.lease.leaseId,
        })
      }
      await expect(
        callIntelligenceService.claim(workspaceId, callId),
      ).rejects.toMatchObject({ data: { reason: "attemptBudgetExhausted" } })
      await db
        .update(whatsappCallModel)
        .set({ transcript: "" })
        .where(eq(whatsappCallModel.id, callId))
      await expect(
        callIntelligenceService.claim(workspaceId, callId),
      ).rejects.toMatchObject({ data: { reason: "empty" } })
      await expect(
        callIntelligenceService.claim(createId(), callId),
      ).rejects.toMatchObject({ httpStatusCode: 404 })
    })
  },
)
