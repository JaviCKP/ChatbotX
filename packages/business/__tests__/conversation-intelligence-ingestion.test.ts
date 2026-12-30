import type { IntelligenceDetails } from "@chatbotx.io/database/partials"
import type {
  ConversationAnalysisModel,
  ConversationEpisodeModel,
  CustomerIssueOccurrenceModel,
} from "@chatbotx.io/database/types"
import { beforeEach, expect, test, vi } from "vitest"
import { aggregateIssueOccurrences } from "../src/conversation-intelligence/issue-outcome"

const repo = vi.hoisted(() => ({
  episodeOccurrence: vi.fn(),
  updateOccurrence: vi.fn(),
  get: vi.fn(),
  update: vi.fn(),
  event: vi.fn(),
  retainedHistory: vi.fn(),
  matching: vi.fn(),
  insert: vi.fn(),
  insertOccurrence: vi.fn(),
  commitments: vi.fn(),
  insertCommitment: vi.fn(),
  updateCommitment: vi.fn(),
  outcomeSources: vi.fn(),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  customerIssueRepository: repo,
}))

import {
  ingestIntelligenceIssues,
  restoreRetainedIssue,
} from "../src/conversation-intelligence/issue-ingestion"

// Opaque transaction identity passed through to the repository test doubles.
const tx = {} as Parameters<typeof ingestIntelligenceIssues>[3]
const episode = {
  id: "10",
  workspaceId: "1",
  contactId: "2",
  inboxId: "3",
  startedAt: new Date("2026-12-01"),
} as ConversationEpisodeModel
const analysis = {
  id: "20",
  analyzedAt: new Date("2026-12-02"),
  sources: [{ createdAt: "2026-12-01T01:00:00Z" }],
} as ConversationAnalysisModel
const candidate = {
  key: "delivery",
  businessKey: "Order-1",
  intent: "Delivery",
  title: "Delivery delayed",
  outcome: "WAITING_BUSINESS" as const,
  priority: "HIGH" as const,
  refs: ["m1"],
}
const details = (
  patch: Partial<IntelligenceDetails> = {},
): IntelligenceDetails => ({
  issues: [candidate],
  commitments: [],
  sentiment: "UNKNOWN",
  topics: [],
  findings: [],
  evaluations: [],
  ...patch,
})
const occurrence = (id: string, key: string, outcome: string) =>
  ({
    id,
    candidateKey: key,
    outcome,
    priority: "HIGH",
  }) as CustomerIssueOccurrenceModel
beforeEach(() => {
  vi.resetAllMocks()
  repo.matching.mockResolvedValue([])
  repo.commitments.mockResolvedValue([])
  repo.insert.mockResolvedValue({ id: "30" })
  repo.get.mockResolvedValue({ id: "30", version: 1, firstResolvedAt: null })
  repo.insertOccurrence.mockResolvedValue({ id: "40" })
  repo.outcomeSources.mockResolvedValue([
    occurrence("40", "delivery:order-1", "WAITING_BUSINESS"),
  ])
})
test("ingests explicit identity and actual first source time inside the same transaction", async () => {
  await ingestIntelligenceIssues(episode, analysis, details(), tx)
  expect(repo.episodeOccurrence).toHaveBeenCalledWith(
    "1",
    "10",
    JSON.stringify(["BUSINESS", "delivery", "order-1"]),
    "delivery:order-1",
    tx,
  )
  expect(repo.insert).toHaveBeenCalledWith(
    expect.objectContaining({
      workspaceId: "1",
      contactId: "2",
      inboxId: "3",
      businessKey: "order-1",
      firstReportedAt: new Date("2026-12-01T01:00:00Z"),
    }),
    tx,
  )
  expect(repo.insertOccurrence).toHaveBeenCalledWith(
    expect.objectContaining({ issueId: "30", refs: ["m1"] }),
    tx,
  )
  expect(repo.event).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "DETECTED",
      operationId: "analysis:20:30",
    }),
    tx,
  )
})
test("reanalysis updates occurrence and audit without duplicating the issue", async () => {
  repo.episodeOccurrence.mockResolvedValue({ id: "40", issueId: "30" })
  repo.get.mockResolvedValue({ id: "30", version: 2, firstResolvedAt: null })
  await ingestIntelligenceIssues(
    episode,
    analysis,
    details({ issues: [{ ...candidate, outcome: "RESOLVED" }] }),
    tx,
  )
  expect(repo.insert).not.toHaveBeenCalled()
  expect(repo.updateOccurrence).toHaveBeenCalledWith(
    "1",
    "40",
    expect.objectContaining({ analysisId: "20", outcome: "RESOLVED" }),
    expect.anything(),
  )
  expect(repo.event).toHaveBeenCalledWith(
    expect.objectContaining({ operationId: "analysis:20:30" }),
    expect.anything(),
  )
})
test("new episodes match exact business identity and keep ambiguous identity as proposal", async () => {
  repo.matching.mockResolvedValue([
    {
      id: "30",
      businessKey: "order-1",
      intent: "delivery",
      state: "OPEN",
      version: 3,
      firstResolvedAt: null,
    },
  ])
  await ingestIntelligenceIssues(episode, analysis, details(), tx)
  expect(repo.insert).not.toHaveBeenCalled()
  expect(repo.update).toHaveBeenCalledWith(
    "1",
    "30",
    expect.objectContaining({ version: 4 }),
    expect.anything(),
  )
  repo.insert.mockClear()
  await ingestIntelligenceIssues(
    episode,
    analysis,
    details({ issues: [{ ...candidate, businessKey: null }] }),
    tx,
  )
  expect(repo.insert).toHaveBeenCalled()
  expect(repo.insertOccurrence).toHaveBeenLastCalledWith(
    expect.objectContaining({ proposedIssueId: "30" }),
    expect.anything(),
  )
})
test("standalone commitments survive and verified promises cannot be reset by AI", async () => {
  const promise = {
    key: "callback",
    issueKey: null,
    description: "Call tomorrow",
    responsibleParty: null,
    dueAt: null,
    refs: ["m1"],
  }
  await ingestIntelligenceIssues(
    episode,
    analysis,
    details({ issues: [], commitments: [promise] }),
    tx,
  )
  expect(repo.insertCommitment).toHaveBeenCalledWith(
    expect.objectContaining({ issueId: null, state: "PENDING", dueAt: null }),
    expect.anything(),
  )
  repo.insertCommitment.mockClear()
  repo.commitments.mockResolvedValue([
    { candidateKey: "callback", state: "VERIFIED" },
  ])
  await ingestIntelligenceIssues(
    episode,
    analysis,
    details({
      commitments: [
        { ...promise, issueKey: "delivery", dueAt: "2026-12-03T00:00:00Z" },
      ],
    }),
    tx,
  )
  expect(repo.insertCommitment).not.toHaveBeenCalled()
})
test("aggregation uses latest occurrence of each problem and keeps merged unresolved work open", () => {
  expect(
    aggregateIssueOccurrences([
      occurrence("1", "order-1", "WAITING_BUSINESS"),
      occurrence("3", "order-1", "RESOLVED"),
      occurrence("2", "order-1", "UNRESOLVED"),
    ]).state,
  ).toBe("CLOSED")
  expect(
    aggregateIssueOccurrences([
      occurrence("3", "order-1", "RESOLVED"),
      occurrence("4", "order-2", "WAITING_CUSTOMER"),
    ]).outcome,
  ).toBe("PARTIALLY_RESOLVED")
  expect(aggregateIssueOccurrences([])).toEqual({
    state: "OPEN",
    outcome: "UNKNOWN",
    priority: "NONE",
  })
})

const promiseCandidate = {
  key: "call",
  issueKey: null,
  description: "Call",
  responsibleParty: "Agent",
  dueAt: "2026-12-03T00:00:00Z",
  refs: ["m1"],
}
test("updates only pending evidence once without reassigning moved commitments", async () => {
  repo.commitments.mockResolvedValue([
    {
      candidateKey: "call",
      id: "5",
      issueId: "9",
      version: 3,
      state: "PENDING",
      analysisId: "19",
    },
  ])
  await ingestIntelligenceIssues(
    episode,
    analysis,
    details({
      issues: [],
      commitments: [promiseCandidate, { ...promiseCandidate, key: " CALL " }],
    }),
    tx,
  )
  expect(repo.updateCommitment).toHaveBeenCalledTimes(1)
  const patch = repo.updateCommitment.mock.calls[0]?.[2]
  expect(patch).toMatchObject({
    version: 4,
    analysisId: "20",
    dueAt: new Date(promiseCandidate.dueAt),
    responsibleParty: "Agent",
    refs: ["m1"],
  })
  expect(patch).not.toHaveProperty("issueId")
})
test("contradictory normalized keys reject before writes", async () => {
  await expect(
    ingestIntelligenceIssues(
      episode,
      analysis,
      details({
        commitments: [
          promiseCandidate,
          { ...promiseCandidate, key: "CALL", description: "Different" },
        ],
      }),
      tx,
    ),
  ).rejects.toMatchObject({ data: { reason: "invalidOutput" } })
  expect(repo.insert).not.toHaveBeenCalled()
})

test("issue keys normalize before occurrence writes and conflicting identities roll back", async () => {
  const duplicate = { ...candidate, key: " DELIVERY ", businessKey: "order-1" }
  await ingestIntelligenceIssues(
    episode,
    analysis,
    details({ issues: [candidate, duplicate] }),
    tx,
  )
  expect(repo.insertOccurrence).toHaveBeenCalledTimes(1)
  await expect(
    ingestIntelligenceIssues(
      episode,
      analysis,
      details({ issues: [candidate, { ...duplicate, businessKey: "other" }] }),
      tx,
    ),
  ).rejects.toMatchObject({ data: { reason: "invalidOutput" } })
  expect(repo.insertOccurrence).toHaveBeenCalledTimes(1)
})
test.each([
  "VERIFIED",
  "CANCELLED",
])("preserves %s and rejects a 501st new commitment", async (state) => {
  repo.commitments.mockResolvedValue([{ candidateKey: "call", state }])
  await ingestIntelligenceIssues(
    episode,
    analysis,
    details({ issues: [], commitments: [promiseCandidate] }),
    tx,
  )
  expect(repo.updateCommitment).not.toHaveBeenCalled()
  repo.commitments.mockResolvedValue(
    new Array(500).fill({ candidateKey: "another" }),
  )
  await expect(
    ingestIntelligenceIssues(
      episode,
      analysis,
      details({ issues: [], commitments: [promiseCandidate] }),
      tx,
    ),
  ).rejects.toMatchObject({ data: { reason: "tooManyOccurrences" } })
  expect(repo.insertCommitment).not.toHaveBeenCalled()
})
test("a sparse later output preserves previously sourced dates and owners, and an identical revision is skipped", async () => {
  const dueAt = new Date(promiseCandidate.dueAt)
  const item = {
    candidateKey: "call",
    state: "PENDING",
    id: "5",
    version: 3,
    responsibleParty: "Agent",
    dueAt,
    analysisId: "19",
  }
  repo.commitments.mockResolvedValue([item])
  const update = details({
    issues: [],
    commitments: [{ ...promiseCandidate, dueAt: null, responsibleParty: null }],
  })
  await ingestIntelligenceIssues(episode, analysis, update, tx)
  expect(repo.updateCommitment).toHaveBeenCalledWith(
    "1",
    "5",
    expect.objectContaining({ responsibleParty: "Agent", dueAt }),
    tx,
  )
  item.analysisId = analysis.id
  await ingestIntelligenceIssues(episode, analysis, update, tx)
  expect(repo.updateCommitment).toHaveBeenCalledTimes(1)
})

test("replaying the same analysis never updates the occurrence or issues another event", async () => {
  repo.episodeOccurrence.mockResolvedValue({
    issueId: "30",
    analysisId: analysis.id,
  })
  await ingestIntelligenceIssues(episode, analysis, details(), tx)
  expect(repo.updateOccurrence).not.toHaveBeenCalled()
  expect(repo.insertOccurrence).not.toHaveBeenCalled()
  expect(repo.event).not.toHaveBeenCalled()
})
test("rejects additions at the episode commitment limit while allowing a replay", async () => {
  const existing = Array.from({ length: 500 }, (_, i) => ({
    candidateKey: String(i),
  }))
  repo.commitments.mockResolvedValue(existing)
  await ingestIntelligenceIssues(episode, analysis, details({ issues: [] }), tx)
  await expect(
    ingestIntelligenceIssues(
      episode,
      analysis,
      details({ issues: [], commitments: [promiseCandidate] }),
      tx,
    ),
  ).rejects.toMatchObject({ data: { reason: "tooManyOccurrences" } })
  expect(repo.insertCommitment).not.toHaveBeenCalled()
})

test("a 501st occurrence aborts ingestion before changing the issue or committing an event", async () => {
  repo.outcomeSources.mockResolvedValue(
    Array.from({ length: 501 }, (_, index) =>
      occurrence(String(index), "delivery:order-1", "WAITING_BUSINESS"),
    ),
  )
  await expect(
    ingestIntelligenceIssues(episode, analysis, details(), tx),
  ).rejects.toMatchObject({ data: { reason: "tooManyOccurrences" } })
  expect(repo.update).not.toHaveBeenCalled()
  expect(repo.event).not.toHaveBeenCalled()
})

test("separates delimiter collisions, legacy identities and free keys", async () => {
  repo.episodeOccurrence.mockResolvedValue({
    id: "90",
    issueId: "30",
    candidateKey: "a:b:c",
    legacyIssues: [{ ...candidate, intent: "a:b", businessKey: "c" }],
  })
  const issues = [
    { ...candidate, key: "one", intent: "a:b", businessKey: "c" },
    { ...candidate, key: "two", intent: "a", businessKey: "b:c" },
    { ...candidate, key: "a:b:c", businessKey: null },
  ]
  await ingestIntelligenceIssues(episode, analysis, details({ issues }), tx)
  expect(repo.updateOccurrence).toHaveBeenCalledTimes(1)
  expect(repo.insertOccurrence).toHaveBeenCalledTimes(2)
  expect(
    new Set(repo.episodeOccurrence.mock.calls.map((call) => call[2])).size,
  ).toBe(3)
})

test("a later resolution supersedes the original identity after a legacy occurrence moves", () => {
  const old = {
    ...occurrence("1", "delivery:order-1", "WAITING_BUSINESS"),
    legacyIssues: [candidate],
  }
  const resolved = occurrence(
    "2",
    JSON.stringify(["BUSINESS", "delivery", "order-1"]),
    "RESOLVED",
  )
  expect(aggregateIssueOccurrences([old, resolved]).state).toBe("CLOSED")
  const freeKey = {
    ...old,
    legacyIssues: [{ ...candidate, key: old.candidateKey, businessKey: null }],
  }
  expect(aggregateIssueOccurrences([freeKey, resolved]).state).toBe("OPEN")
})

test("retention restores the surviving source outcome and keeps explicit corrections", async () => {
  repo.outcomeSources.mockResolvedValue([
    occurrence("1", "delivery", "WAITING_BUSINESS"),
  ])
  repo.retainedHistory.mockResolvedValue({
    firstResolvedAt: null,
    corrections: [],
  })
  await restoreRetainedIssue("1", "30", tx)
  expect(repo.update).toHaveBeenCalledWith(
    "1",
    "30",
    expect.objectContaining({
      outcome: "WAITING_BUSINESS",
      state: "OPEN",
      firstResolvedAt: null,
      version: 2,
    }),
    tx,
  )
})

test("retention replays corrections in event order and keeps manual priority after reopening", async () => {
  const request = {
    operationId: "00112233-4455-4677-8899-aabbccddeeff",
    command: "CORRECT",
    issueId: "30",
    expectedVersion: 1,
    targetId: null,
    targetVersion: null,
    occurrenceIds: [],
    commitmentIds: [],
    commitmentId: null,
    reviewId: null,
    acceptMatch: null,
    title: null,
    state: "CLOSED",
    outcome: "RESOLVED",
    priority: "URGENT",
    reason: "Reviewed",
    evidence: null,
  }
  const firstResolvedAt = new Date("2026-12-03")
  repo.retainedHistory.mockResolvedValue({
    firstResolvedAt,
    corrections: [
      {
        id: "10",
        type: "REOPEN",
        payload: {
          request: {
            ...request,
            command: "REOPEN",
            priority: null,
            outcome: null,
          },
        },
      },
      { id: "9", type: "CORRECT", payload: { request } },
    ],
  })
  await restoreRetainedIssue("1", "30", tx)
  expect(repo.update).toHaveBeenCalledWith(
    "1",
    "30",
    {
      outcome: "WAITING_BUSINESS",
      state: "OPEN",
      priority: "URGENT",
      firstResolvedAt,
      version: 2,
    },
    tx,
  )
})
