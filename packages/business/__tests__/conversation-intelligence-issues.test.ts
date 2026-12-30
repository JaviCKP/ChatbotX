import type { IssueCommand } from "@chatbotx.io/database/partials"
import type {
  CustomerCommitmentModel,
  CustomerIssueEventModel,
  CustomerIssueModel,
  CustomerIssueOccurrenceModel,
} from "@chatbotx.io/database/types"
import { beforeEach, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  issues: [] as CustomerIssueModel[],
  occurrences: [] as CustomerIssueOccurrenceModel[],
  events: [] as CustomerIssueEventModel[],
  commitments: [] as CustomerCommitmentModel[],
  access: vi.fn(),
  analysis: vi.fn(),
  episodes: vi.fn(),
  evidence: vi.fn(),
  writable: vi.fn(),
}))
vi.mock("../src/conversation-intelligence/service", () => ({
  conversationIntelligenceService: {
    assertAccess: state.access,
    assertWritable: state.writable,
    readableAnalyses: async (_input: object, ids: string[]) => {
      const records = new Map()
      for (const id of ids) {
        const result = await state
          .analysis({ analysisId: id })
          .catch(() => null)
        if (result) {
          records.set(id, {
            episodeId: id === "61" ? "71" : "70",
            conversationId: "40",
            sourceCount: 2,
          })
        }
      }
      return records
    },
    readableEpisodes: state.episodes,
    analysis: state.analysis,
    evidence: state.evidence,
  },
  intelligenceException: (reason: string, status = 422) =>
    Object.assign(new Error(reason), {
      data: { reason },
      httpStatusCode: status,
    }),
}))
vi.mock("../src/conversation-intelligence/capabilities", () => ({
  intelligenceIssuesEnabled: () => true,
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  conversationIntelligenceRepository: {
    current: async () => ({
      inboxId: "30",
      conversationId: "40",
      contactId: "20",
    }),
    episode: async () => ({
      conversationId: "40",
      contactId: "20",
      inboxId: "30",
    }),
    workspace: async () => ({ scheduledDeletionAt: null }),
    locked: async (_id: string, run: (tx: object) => unknown) => {
      const snapshot = structuredClone({
        issues: state.issues,
        occurrences: state.occurrences,
        commitments: state.commitments,
        events: state.events,
      })
      try {
        return await run({})
      } catch (error) {
        Object.assign(state, snapshot)
        throw error
      }
    },
  },
  customerIssueRepository: {
    issueSources: async () => ({
      occurrences: state.occurrences,
      commitments: state.commitments.filter((item) => item.issueId),
    }),
    verifications: async () =>
      state.events.filter((item) => item.type === "VERIFY"),
    list: async () => state.issues.filter((item) => !item.canonicalId),
    standaloneCommitments: async (
      _workspace: string,
      _contact: string,
      _inbox: string,
      before?: string,
    ) =>
      state.commitments
        .filter(
          (item) =>
            !item.issueId && (!before || Number(item.id) < Number(before)),
        )
        .map((commitment) => ({ commitment, conversationId: "40" })),
    events: async (_workspace: string, id: string) =>
      state.events.filter((item) => item.issueId === id),
    verification: async (_workspace: string, id: string) =>
      state.events.find(
        (item) => item.commitmentId === id && item.type === "VERIFY",
      ),
    redirectAliases: () => undefined,
    get: async (_workspace: string, id: string) =>
      state.issues.find((item) => item.id === id),
    outcomeSources: async (_workspace: string, id: string) =>
      state.occurrences.filter((item) => item.issueId === id),
    occurrences: async (_workspace: string, id: string) =>
      state.occurrences.filter((item) => item.issueId === id),
    issueCommitments: async (_workspace: string, id: string) =>
      state.commitments.filter((item) => item.issueId === id),
    operation: async (_workspace: string, id: string) =>
      state.events.find((item) => item.operationId === id),
    update: (
      _workspace: string,
      id: string,
      patch: Partial<CustomerIssueModel>,
    ) => {
      const item = state.issues.find((row) => row.id === id)
      if (!item) {
        throw new Error("missing")
      }
      Object.assign(item, patch)
      return { ...item }
    },
    insert: (item: CustomerIssueModel) => {
      const row = { ...item, id: "3" }
      state.issues.push(row)
      return row
    },
    moveSources: (
      _workspace: string,
      source: string,
      target: string,
      ids: string[],
      commitments: string[],
    ) => {
      for (const row of state.occurrences) {
        if (row.issueId === source && ids.includes(row.id)) {
          row.issueId = target
          row.proposedIssueId = null
          row.reviewVersion++
        }
      }
      for (const row of state.commitments) {
        if (row.issueId === source && commitments.includes(row.id)) {
          row.issueId = target
          row.version++
        }
      }
      return true
    },
    updateOccurrence: (
      _workspace: string,
      id: string,
      patch: Partial<CustomerIssueOccurrenceModel>,
    ) => {
      Object.assign(state.occurrences.find((row) => row.id === id) ?? {}, patch)
    },
    updateCommitment: (
      _workspace: string,
      id: string,
      patch: Partial<CustomerCommitmentModel>,
    ) => {
      Object.assign(state.commitments.find((row) => row.id === id) ?? {}, patch)
    },
    commitment: async (_workspace: string, id: string) =>
      state.commitments.find((row) => row.id === id),
    event: (item: CustomerIssueEventModel) => {
      const row = { ...item, id: String(90 + state.events.length) }
      state.events.push(row)
      return row
    },
  },
}))

import { stableStringify } from "../src/audit/diff"
import { customerIssueService } from "../src/conversation-intelligence/issues"

const access = {
  workspaceId: "10",
  conversationId: "40",
  actor: "member:50",
  canEdit: true,
  canVerify: true,
}
function required<T>(value: T | undefined): T {
  if (!value) {
    throw new Error("Missing test fixture")
  }
  return value
}
const command = (patch: Partial<IssueCommand> = {}): IssueCommand => ({
  operationId: "00112233-4455-4677-8899-aabbccddeeff",
  command: "CORRECT",
  issueId: "1",
  expectedVersion: 1,
  targetId: null,
  targetVersion: null,
  occurrenceIds: [],
  commitmentIds: [],
  commitmentId: null,
  reviewId: null,
  acceptMatch: null,
  title: null,
  state: null,
  outcome: "RESOLVED",
  priority: null,
  reason: "Confirmed by agent",
  evidence: null,
  ...patch,
})
beforeEach(() => {
  vi.clearAllMocks()
  state.access.mockResolvedValue({ contactId: "20" })
  state.analysis.mockResolvedValue({ id: "60" })
  state.episodes.mockResolvedValue(new Map([["70", "40"]]))
  state.issues = ["1", "2"].map((id) => ({
    id,
    workspaceId: "10",
    contactId: "20",
    inboxId: "30",
    title: `Issue ${id}`,
    intent: "delivery",
    businessKey: null,
    canonicalId: null,
    state: "OPEN",
    outcome: "WAITING_BUSINESS",
    priority: "HIGH",
    version: 1,
    firstReportedAt: new Date("2026-12-01"),
    firstResolvedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  }))
  state.occurrences = ["1", "2"].map((id) => ({
    id: `${id}0`,
    workspaceId: "10",
    issueId: id,
    episodeId: "70",
    analysisId: "60",
    candidateKey: id,
    refs: ["m1"],
    outcome: "WAITING_BUSINESS",
    priority: "HIGH",
    proposedIssueId: null,
    reviewVersion: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
  }))
  state.events = []
  state.commitments = []
})
test("correction increments version and records reason without changing OPEN independently", async () => {
  await customerIssueService.command(access, command())
  expect(state.issues[0]).toMatchObject({
    version: 2,
    state: "OPEN",
    outcome: "RESOLVED",
  })
  expect(state.events[0]).toMatchObject({
    actor: "member:50",
    reason: "Confirmed by agent",
    type: "CORRECT",
  })
})
test("a retry after JSONB key reordering is idempotent, but a changed payload conflicts", async () => {
  const result = await customerIssueService.command(access, command())
  const event = state.events[0]
  if (event) {
    event.payload.request = JSON.parse(stableStringify(command()))
  }
  expect(await customerIssueService.command(access, command())).toMatchObject({
    eventId: result.eventId,
    reused: true,
  })
  expect(state.events).toHaveLength(1)
  await expect(
    customerIssueService.command(access, command({ reason: "Changed" })),
  ).rejects.toMatchObject({ httpStatusCode: 409 })
})
test("missing capability and stale version refuse writes", async () => {
  await expect(
    customerIssueService.command({ ...access, canEdit: false }, command()),
  ).rejects.toMatchObject({ httpStatusCode: 403 })
  await expect(
    customerIssueService.command(access, command({ expectedVersion: 3 })),
  ).rejects.toMatchObject({ httpStatusCode: 409 })
  expect(state.events).toHaveLength(0)
})
test("merge moves occurrences and keeps a canonical alias; self-merge is refused", async () => {
  await expect(
    customerIssueService.command(
      access,
      command({ command: "MERGE", targetId: "1", targetVersion: 1 }),
    ),
  ).rejects.toMatchObject({ httpStatusCode: 409 })
  await customerIssueService.command(
    access,
    command({ command: "MERGE", targetId: "2", targetVersion: 1 }),
  )
  expect(state.issues[0]?.canonicalId).toBe("2")
  expect(state.occurrences.every((item) => item.issueId === "2")).toBe(true)
})
test("failed split rolls the new issue back when no occurrences were selected", async () => {
  await expect(
    customerIssueService.command(
      access,
      command({ command: "SPLIT", title: "New issue" }),
    ),
  ).rejects.toBeDefined()
  expect(state.issues).toHaveLength(2)
})
test("move touches only selected occurrences and updates both versions", async () => {
  await customerIssueService.command(
    access,
    command({
      command: "MOVE",
      targetId: "2",
      targetVersion: 1,
      occurrenceIds: ["10"],
    }),
  )
  expect(state.occurrences.find((item) => item.id === "10")?.issueId).toBe("2")
  expect(state.issues.map((item) => item.version)).toEqual([2, 2])
  expect(state.issues[0]?.canonicalId).toBe("2")
  expect(state.events.at(-1)?.payload.redirected).toBe(true)
})
test("verification requires explicit readable evidence and preserves the original promise", async () => {
  state.commitments = [
    {
      id: "80",
      workspaceId: "10",
      issueId: null,
      episodeId: "70",
      analysisId: "60",
      state: "PENDING",
      version: 1,
      description: "Check delivery",
      refs: ["m1"],
    } as CustomerCommitmentModel,
  ]
  const request = command({
    command: "VERIFY",
    commitmentId: "80",
    issueId: null,
  })
  await expect(
    customerIssueService.command(access, request),
  ).rejects.toBeDefined()
  await customerIssueService.command(access, {
    ...request,
    evidence: { analysisId: "61", referenceId: "m2" },
  })
  expect(state.evidence).toHaveBeenCalledWith(
    expect.objectContaining({ analysisId: "61", referenceId: "m2" }),
  )
  expect(state.commitments[0]).toMatchObject({
    state: "VERIFIED",
    version: 2,
    description: "Check delivery",
  })
})

test("list excludes derived metadata after source permission is removed", async () => {
  state.analysis.mockRejectedValue(
    Object.assign(new Error("gone"), { httpStatusCode: 404 }),
  )
  expect(await customerIssueService.list(access)).toEqual({
    items: [],
    commitments: [],
    nextCursor: null,
    nextCommitmentsCursor: null,
  })
})
test("list, detail and audit expose only readable sources and follow merged aliases", async () => {
  const list = await customerIssueService.list(access)
  expect(list.items.map((item) => item.occurrenceCount)).toEqual([1, 1])
  required(state.issues[0]).canonicalId = "2"
  const detail = await customerIssueService.get({ ...access, issueId: "1" })
  expect(detail.redirectedFrom).toBe("1")
  expect(detail.issue.id).toBe("2")
  expect(detail.occurrences[0]?.conversationId).toBe("40")
  await customerIssueService.command(access, command({ issueId: "2" }))
  const audit = await customerIssueService.events({ ...access, issueId: "2" })
  expect(audit.items[0]?.reason).toBe("Confirmed by agent")
  expect(audit.items[0]).not.toHaveProperty("payload")
})
test("merged audit follows the same target and source permissions as detail and replay", async () => {
  const original = await customerIssueService.command(access, command())
  const alias = { ...access, issueId: "1" }
  required(state.issues[0]).canonicalId = "2"
  required(state.occurrences[0]).issueId = "2"
  const latest = await customerIssueService.command(
    access,
    command({
      issueId: "2",
      operationId: "00000000-0000-4000-8000-000000000007",
    }),
  )
  const audit = await customerIssueService.events(alias)
  expect(audit.items.map((event) => event.id)).toContain(latest.eventId)
  expect(await customerIssueService.command(access, command())).toMatchObject({
    eventId: original.eventId,
    reused: true,
  })
  state.analysis.mockRejectedValue(new Error("gone"))
  await expect(customerIssueService.get(alias)).rejects.toThrow(
    "Issue source not found",
  )
  await expect(customerIssueService.events(alias)).rejects.toThrow(
    "Issue source not found",
  )
  await expect(customerIssueService.command(access, command())).rejects.toThrow(
    "Issue source not found",
  )
})
test("read refuses foreign contact, missing sources and occurrence overflow", async () => {
  required(state.issues[0]).contactId = "999"
  await expect(
    customerIssueService.get({ ...access, issueId: "1" }),
  ).rejects.toBeDefined()
  required(state.issues[0]).contactId = "20"
  state.occurrences = []
  await expect(
    customerIssueService.get({ ...access, issueId: "1" }),
  ).rejects.toBeDefined()
  state.occurrences = Array.from(
    { length: 501 },
    () => ({ issueId: "1" }) as CustomerIssueOccurrenceModel,
  )
  await expect(
    customerIssueService.get({ ...access, issueId: "1" }),
  ).rejects.toThrow("tooManyOccurrences")
})
test("reopen preserves first-resolution time but cannot keep a resolved outcome", async () => {
  const firstResolvedAt = new Date("2026-12-02")
  required(state.issues[0]).firstResolvedAt = firstResolvedAt
  required(state.issues[0]).state = "CLOSED"
  await customerIssueService.command(access, command({ command: "REOPEN" }))
  expect(state.issues[0]).toMatchObject({
    state: "OPEN",
    outcome: "WAITING_BUSINESS",
    firstResolvedAt,
  })
})
test("splitting all sources is rejected without creating an empty issue", async () => {
  await expect(
    customerIssueService.command(
      access,
      command({ command: "SPLIT", title: "Other", occurrenceIds: ["10"] }),
    ),
  ).rejects.toMatchObject({ data: { reason: "invalidOutput" } })
  expect(state.issues).toHaveLength(2)
})
test("split moves selected sources and retains the source issue", async () => {
  state.occurrences.push({ ...required(state.occurrences[0]), id: "11" })
  const result = await customerIssueService.command(
    access,
    command({
      command: "SPLIT",
      title: "Split delivery",
      occurrenceIds: ["10"],
    }),
  )
  expect(result.issueId).toBe("3")
  expect(state.occurrences[0]?.issueId).toBe("3")
  expect(state.issues[0]?.canonicalId).toBeNull()
})
test("review rejection clears the proposal without moving its occurrence", async () => {
  required(state.occurrences[0]).proposedIssueId = "2"
  await customerIssueService.command(
    access,
    command({ command: "REVIEW", reviewId: "10", acceptMatch: false }),
  )
  expect(state.occurrences[0]).toMatchObject({
    issueId: "1",
    proposedIssueId: null,
    reviewVersion: 2,
  })
})
test("review acceptance moves only the proposed occurrence and checks target version", async () => {
  required(state.occurrences[0]).proposedIssueId = "2"
  const request = command({
    command: "REVIEW",
    reviewId: "10",
    acceptMatch: true,
    targetId: "2",
    targetVersion: 1,
  })
  await expect(
    customerIssueService.command(access, { ...request, targetVersion: 9 }),
  ).rejects.toThrow("conflict")
  await customerIssueService.command(access, request)
  expect(state.issues[0]?.canonicalId).toBe("2")
  expect(state.occurrences[0]).toMatchObject({
    issueId: "2",
    proposedIssueId: null,
  })
})
test("a moved commitment must belong to the selected occurrences", async () => {
  state.commitments = [
    {
      id: "80",
      issueId: "1",
      episodeId: "71",
      analysisId: "61",
      version: 1,
    } as CustomerCommitmentModel,
  ]
  await expect(
    customerIssueService.command(
      access,
      command({
        command: "MOVE",
        targetId: "2",
        targetVersion: 1,
        occurrenceIds: ["10"],
        commitmentIds: ["80"],
      }),
    ),
  ).rejects.toThrow("invalidOutput")
  expect(state.occurrences[0]?.issueId).toBe("1")
  required(state.commitments[0]).episodeId = "70"
  required(state.commitments[0]).analysisId = "60"
  await customerIssueService.command(
    access,
    command({
      command: "MOVE",
      targetId: "2",
      targetVersion: 1,
      occurrenceIds: ["10"],
      commitmentIds: ["80"],
    }),
  )
  expect(state.commitments[0]).toMatchObject({ issueId: "2", version: 2 })
})
test("standalone verification replay rechecks source access and cannot change actor", async () => {
  state.commitments = [
    {
      id: "80",
      issueId: null,
      episodeId: "70",
      analysisId: "60",
      version: 1,
      state: "PENDING",
    } as CustomerCommitmentModel,
  ]
  const request = command({
    command: "VERIFY",
    commitmentId: "80",
    issueId: null,
    evidence: { analysisId: "60", referenceId: "m1" },
  })
  await customerIssueService.command(access, request)
  expect((await customerIssueService.list(access)).commitments[0]?.state).toBe(
    "VERIFIED",
  )
  expect((await customerIssueService.command(access, request)).reused).toBe(
    true,
  )
  await expect(
    customerIssueService.command({ ...access, actor: "member:other" }, request),
  ).rejects.toThrow("conflict")
  state.evidence.mockRejectedValue(
    Object.assign(new Error("gone"), { httpStatusCode: 404 }),
  )
  await expect(customerIssueService.command(access, request)).rejects.toThrow(
    "gone",
  )
  required(state.events[0]).payload.conversationId = "inaccessible"
  expect((await customerIssueService.list(access)).commitments).toHaveLength(0)
})

test.each([
  "MOVE",
  "SPLIT",
  "REVIEW",
] as const)("%s refuses to strand a pending commitment on the last occurrence", async (action) => {
  required(state.occurrences[0]).proposedIssueId = "2"
  state.commitments = [
    {
      id: "80",
      workspaceId: "10",
      issueId: "1",
      episodeId: "70",
      analysisId: "60",
      candidateKey: "delivery",
      description: "Call",
      state: "PENDING",
      version: 1,
      refs: ["m1"],
      dueAt: null,
      responsibleParty: null,
      verifiedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ]
  const request = command({
    command: action,
    targetId: action === "SPLIT" ? null : "2",
    targetVersion: 1,
    title: "new issue",
    reviewId: "10",
    acceptMatch: true,
    occurrenceIds: ["10"],
  })
  await expect(customerIssueService.command(access, request)).rejects.toThrow(
    "selectCommitments",
  )
  expect(state.events).toHaveLength(0)
  expect(state.occurrences[0]?.issueId).toBe("1")
  const retry = { ...request, commitmentIds: ["80"] }
  if (action === "SPLIT") {
    await expect(customerIssueService.command(access, retry)).rejects.toThrow(
      "invalidOutput",
    )
    expect(state.commitments[0]?.issueId).toBe("1")
    return
  }
  await customerIssueService.command(access, retry)
  expect((await customerIssueService.command(access, retry)).reused).toBe(true)
  expect(state.commitments[0]?.issueId).toBe("2")
})

test("501 standalone commitments use a separate cursor even with an empty issue page", async () => {
  state.issues = []
  state.commitments = Array.from({ length: 501 }, (_, index) => ({
    id: String(501 - index),
    workspaceId: "10",
    issueId: null,
    episodeId: "70",
    analysisId: "60",
    candidateKey: String(index),
    description: "Call",
    state: "PENDING",
    version: 1,
    refs: ["m1"],
    dueAt: null,
    responsibleParty: null,
    verifiedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  }))
  const first = await customerIssueService.list(access)
  expect(state.analysis).toHaveBeenCalledTimes(1)
  expect(first.commitments).toHaveLength(500)
  expect(first.nextCursor).toBeNull()
  expect(first.nextCommitmentsCursor).toBe("2")
  const last = await customerIssueService.list({
    ...access,
    section: "commitments",
    commitmentsBefore: first.nextCommitmentsCursor ?? undefined,
  })
  expect(last.commitments.map((item) => item.id)).toEqual(["1"])
  expect(last.nextCommitmentsCursor).toBeNull()
  expect(
    (await customerIssueService.list({ ...access, section: "issues" }))
      .commitments,
  ).toEqual([])
})

test("a handled commitment whose analysis was removed stays readable through its episode", async () => {
  const retained = {
    id: "90",
    workspaceId: "10",
    issueId: "1",
    episodeId: "70",
    analysisId: null,
    candidateKey: "call",
    description: "Call back",
    responsibleParty: null,
    dueAt: null,
    refs: ["m1"],
    state: "VERIFIED",
    verifiedAt: new Date("2026-12-02"),
    version: 2,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as CustomerCommitmentModel
  state.commitments = [retained]
  const detail = await customerIssueService.get({ ...access, issueId: "1" })
  expect(detail.commitments.map((item) => item.id)).toEqual(["90"])
  expect(state.episodes).toHaveBeenCalledWith(
    expect.anything(),
    ["70"],
    undefined,
  )
  // Without access to the episode's conversation the issue stays hidden.
  state.episodes.mockResolvedValue(new Map())
  await expect(
    customerIssueService.get({ ...access, issueId: "1" }),
  ).rejects.toThrow("Issue source not found")
  // A pending commitment cannot outlive its evidence.
  state.episodes.mockResolvedValue(new Map([["70", "40"]]))
  state.commitments = [{ ...retained, state: "PENDING", verifiedAt: null }]
  await expect(
    customerIssueService.get({ ...access, issueId: "1" }),
  ).rejects.toThrow("Issue source not found")
})
