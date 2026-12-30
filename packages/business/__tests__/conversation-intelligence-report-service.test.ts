import { beforeEach, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  batch: vi.fn(),
  sources: vi.fn(),
  workspace: vi.fn(),
  enabled: vi.fn(),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  intelligenceReportRepository: { load: mocks.load },
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { findForAuth: mocks.workspace },
}))
vi.mock("../src/conversation/member-scope", () => ({
  conversationMemberScope: { sqlWhere: () => undefined },
}))
vi.mock("../src/conversation-intelligence/capabilities", () => ({
  intelligenceIssuesEnabled: mocks.enabled,
}))
vi.mock("../src/conversation-intelligence/service", () => ({
  conversationIntelligenceService: {
    sourceBatch: mocks.batch,
    readSources: mocks.sources,
  },
  intelligenceException: (reason: string) => new Error(reason),
}))

import {
  csvCell,
  intelligenceReports,
} from "../src/conversation-intelligence/reports"

const input = {
  workspaceId: "1",
  from: new Date("2026-12-01"),
  to: new Date("2026-12-08"),
}
beforeEach(() => {
  vi.resetAllMocks()
  mocks.enabled.mockReturnValue(true)
  mocks.workspace.mockResolvedValue({ timezone: "Asia/Ho_Chi_Minh" })
  mocks.load.mockResolvedValue({
    episodes: [],
    analyses: [],
    issues: [],
    occurrences: [],
    commitments: [],
    events: [],
  })
  mocks.sources.mockResolvedValue([{ text: "source" }])
})
test("feature gate, invalid range, missing workspace and bounded overflow fail explicitly", async () => {
  mocks.enabled.mockReturnValue(false)
  await expect(intelligenceReports.get(input)).rejects.toThrow("unavailable")
  expect(mocks.load).not.toHaveBeenCalled()
  mocks.enabled.mockReturnValue(true)
  await expect(
    intelligenceReports.get({ ...input, to: input.from }),
  ).rejects.toThrow("invalidRange")
  mocks.workspace.mockResolvedValue(null)
  await expect(intelligenceReports.get(input)).rejects.toThrow("forbidden")
  mocks.workspace.mockResolvedValue({ timezone: "UTC" })
  mocks.load.mockResolvedValue(null)
  await expect(intelligenceReports.get(input)).rejects.toThrow("reportLimit")
})
test("empty report has 26 cards, equal previous duration and no misleading current comparison", async () => {
  const report = await intelligenceReports.get(input)
  expect(report.cards).toHaveLength(26)
  expect(report.previousFrom).toEqual(new Date("2026-11-24"))
  expect(report.cards.find((card) => card.id === "I1")?.previous).toBeNull()
  expect(report.cards.find((card) => card.id === "O1")?.previous).toBe(0)
})
test("invalid or inaccessible analysis sources remove derived issues, aliases, commitments and events", async () => {
  mocks.load.mockResolvedValue({
    episodes: [{ id: "2", conversationId: "3", startedAt: input.from }],
    analyses: [
      {
        id: "4",
        episodeId: "2",
        sources: [],
        analyzedAt: input.from,
        versionNo: 1,
      },
    ],
    issues: [{ id: "5" }, { id: "6", canonicalId: "5" }],
    occurrences: [{ issueId: "5", analysisId: "4" }],
    commitments: [{ analysisId: "4", issueId: "5", state: "PENDING" }],
    events: [
      { issueId: "5", createdAt: input.from, payload: { outcome: "RESOLVED" } },
    ],
  })
  mocks.sources.mockResolvedValue(null)
  const report = await intelligenceReports.get(input)
  for (const id of ["O1", "I1", "C3", "O3"]) {
    expect(report.cards.find((card) => card.id === id)?.value).toBe(0)
  }
})
test("source-valid rows and standalone promises contribute while preserving filters", async () => {
  mocks.load.mockResolvedValue({
    episodes: [
      {
        id: "2",
        conversationId: "3",
        startedAt: input.from,
        jobState: "completed",
      },
    ],
    analyses: [
      {
        id: "4",
        episodeId: "2",
        sources: [],
        analyzedAt: input.from,
        versionNo: 1,
        output: { outcome: "RESOLVED" },
      },
    ],
    issues: [
      {
        id: "5",
        state: "OPEN",
        firstReportedAt: input.from,
        contactId: "7",
        priority: "HIGH",
        intent: "delivery",
      },
    ],
    occurrences: [{ issueId: "5", analysisId: "4" }],
    commitments: [
      {
        analysisId: "4",
        issueId: null,
        createdAt: input.from,
        state: "PENDING",
      },
    ],
    events: [
      { issueId: "5", createdAt: input.from, payload: { outcome: "RESOLVED" } },
    ],
  })
  const report = await intelligenceReports.get({
    ...input,
    channels: ["web"],
    inboxIds: ["9"],
  })
  expect(mocks.load).toHaveBeenCalledWith(
    expect.objectContaining({ channels: ["web"], inboxIds: ["9"] }),
  )
  expect(report.cards.find((card) => card.id === "O1")?.value).toBe(1)
  expect(report.cards.find((card) => card.id === "C3")?.value).toBe(1)
  const csv = await intelligenceReports.export(input)
  expect(csv.content).toContain('"O1","period","count","1"')
  expect(csv.contentType).toBe("text/csv;charset=utf-8")
})
test("CSV quoting handles delimiters, quotes, formula prefixes and Unicode", () => {
  expect(csvCell('hello,"world"')).toBe('"hello,""world"""')
  expect(csvCell("=SUM(1,2)")).toBe('"\'=SUM(1,2)"')
  expect(csvCell("  @command")).toBe('"\'  @command"')
  expect(csvCell(-78.8)).toBe('"-78.8"')
  expect(csvCell("-1+1")).toBe('"\'-1+1"')
  expect(csvCell("Khách hàng")).toBe('"Khách hàng"')
})

test("90 calendar days crossing daylight saving are allowed; longer periods are rejected", async () => {
  mocks.workspace.mockResolvedValue({ timezone: "America/New_York" })
  const report = await intelligenceReports.get({
    ...input,
    from: new Date("2026-09-01T04:00:00Z"),
    to: new Date("2026-11-30T05:00:00Z"),
  })
  expect(report.previousFrom).toEqual(new Date("2026-06-03T04:00:00Z"))
  await expect(
    intelligenceReports.get({
      ...input,
      from: new Date("2026-09-01T04:00:00Z"),
      to: new Date("2026-12-01T05:00:00Z"),
    }),
  ).rejects.toThrow("invalidRange")
})

test("10,000 events fit and the previous period spans local DST midnight", async () => {
  mocks.workspace.mockResolvedValue({ timezone: "America/New_York" })
  mocks.load.mockResolvedValue({
    episodes: [],
    analyses: [],
    issues: [],
    occurrences: [],
    commitments: [],
    events: new Array(10_000).fill({ type: "VERIFY" }),
  })
  const report = await intelligenceReports.get({
    ...input,
    from: new Date("2026-03-08T05:00:00Z"),
    to: new Date("2026-03-09T04:00:00Z"),
  })
  expect(report.previousFrom.toISOString()).toBe("2026-03-07T05:00:00.000Z")
  expect(mocks.load).toHaveBeenCalledWith(
    expect.objectContaining({ previousFrom: report.previousFrom }),
  )
})

test.each([
  ["3", "m1", 1],
  ["3", "m2", 0],
  ["8", "m1", 0],
  ["3", null, 0],
])("verification must cite an available source in its conversation (%s, %s)", async (conversationId, referenceId, count) => {
  mocks.load.mockResolvedValue({
    episodes: [
      {
        id: "2",
        conversationId: "3",
        startedAt: input.from,
        jobState: "completed",
      },
    ],
    analyses: [
      {
        id: "4",
        episodeId: "2",
        sources: [{ id: "9" }],
        analyzedAt: input.from,
        versionNo: 1,
        output: { outcome: "RESOLVED" },
      },
    ],
    issues: [],
    occurrences: [],
    commitments: [
      {
        id: "5",
        analysisId: "4",
        issueId: null,
        createdAt: input.from,
        verifiedAt: input.from,
        state: "VERIFIED",
      },
    ],
    events: [
      {
        commitmentId: "5",
        type: "VERIFY",
        createdAt: input.from,
        payload: {
          conversationId,
          request: referenceId
            ? { evidence: { analysisId: "4", referenceId } }
            : null,
        },
      },
    ],
  })
  const report = await intelligenceReports.get(input)
  expect(report.cards.find((card) => card.id === "C2")?.value).toBe(count)
})
test("rejects 91 workspace days even when the elapsed time fits the DST allowance", async () => {
  await expect(
    intelligenceReports.get({
      ...input,
      from: new Date("2026-01-01"),
      to: new Date("2026-04-02"),
    }),
  ).rejects.toThrow("invalidRange")
  expect(mocks.load).not.toHaveBeenCalled()
})

test("relative changes use a nonzero previous period, never the current snapshot", async () => {
  const issues = Array.from({ length: 315 }, (_, index) => ({
    id: String(index + 1),
    intent: "delivery",
    state: "OPEN",
    priority: "HIGH",
    contactId: "5",
    firstReportedAt: index < 51 ? input.from : new Date("2026-11-26"),
  }))
  const events = issues.slice(0, 40).map(({ id }, index) => ({
    id,
    issueId: id,
    createdAt: index < 7 ? input.from : new Date("2026-11-26"),
    type: "CORRECT",
    payload: { outcome: "RESOLVED" },
  }))
  mocks.load.mockResolvedValue({
    issues,
    events,
    episodes: [
      {
        id: "2",
        startedAt: input.from,
        jobState: "completed",
        conversationId: "12",
      },
    ],
    analyses: [
      {
        id: "4",
        episodeId: "2",
        sources: [],
        analyzedAt: input.from,
        output: { outcome: "UNRESOLVED" },
      },
    ],
    occurrences: issues.map((row) => ({ issueId: row.id, analysisId: "4" })),
    commitments: [],
  })
  const report = await intelligenceReports.get(input)
  const byId = new Map(report.cards.map((card) => [card.id, card]))
  expect(byId.get("I5")).toMatchObject({
    value: 51,
    previous: 264,
    changePercent: -80.7,
  })
  expect(byId.get("O3")).toMatchObject({
    value: 7,
    previous: 33,
    changePercent: -78.8,
  })
  expect(byId.get("I1")?.changePercent).toBeNull()
  expect(byId.get("O1")?.changePercent).toBeNull()
})

test("deleted detections cannot contribute to a surviving issue or CSV", async () => {
  const data = {
    episodes: [{ id: "2", conversationId: "3", startedAt: input.from }],
    analyses: [
      {
        id: "4",
        episodeId: "2",
        sources: [],
        analyzedAt: input.from,
        versionNo: 1,
        output: { outcome: "WAITING_BUSINESS" },
      },
    ],
    issues: [
      {
        id: "5",
        state: "OPEN",
        outcome: "WAITING_BUSINESS",
        firstReportedAt: input.from,
        priority: "HIGH",
        intent: "delivery",
      },
    ],
    occurrences: [{ issueId: "5", analysisId: "4" }],
    commitments: [],
    events: [
      {
        id: "6",
        type: "DETECTED",
        issueId: "5",
        createdAt: input.from,
        payload: { analysisId: "4", outcome: "WAITING_BUSINESS" },
      },
      {
        id: "7",
        type: "DETECTED",
        issueId: "5",
        createdAt: input.from,
        payload: { analysisId: "99", outcome: "RESOLVED" },
      },
    ],
  }
  mocks.load.mockImplementation(async () => structuredClone(data))
  const report = await intelligenceReports.get(input)
  expect(report.cards.find((card) => card.id === "I1")?.value).toBe(1)
  for (const id of ["O2", "O3", "I6"]) {
    expect(report.cards.find((card) => card.id === id)?.value).toBe(0)
  }
  expect((await intelligenceReports.export(input)).content).toContain(
    '"O3","period","count","0"',
  )
})

test("processes source windows independently of report length", async () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({
    id: String(i),
    episodeId: "2",
    sources: [{ id: String(i) }],
    analyzedAt: input.from,
    versionNo: i,
    output: { outcome: "UNKNOWN" },
  }))
  mocks.load.mockResolvedValue({
    episodes: [{ id: "2", startedAt: input.from, conversationId: "3" }],
    analyses: rows,
    issues: [],
    events: [],
    commitments: [],
    occurrences: [],
  })
  await intelligenceReports.get(input)
  expect(mocks.batch.mock.calls.map((call) => call[1].length)).toEqual([
    50, 50, 1,
  ])
  expect(mocks.sources).toHaveBeenCalledTimes(101)
})
test("a handled commitment keeps counting after its source analysis is removed", async () => {
  const verifiedAt = new Date("2026-12-03")
  mocks.load.mockResolvedValue({
    episodes: [],
    analyses: [],
    issues: [],
    occurrences: [],
    commitments: [
      {
        id: "8",
        analysisId: null,
        issueId: null,
        createdAt: input.from,
        state: "VERIFIED",
        verifiedAt,
      },
      // A pending commitment without its analysis has no evidence left.
      {
        id: "9",
        analysisId: null,
        issueId: null,
        createdAt: input.from,
        state: "PENDING",
      },
    ],
    events: [],
  })
  const report = await intelligenceReports.get(input)
  expect(report.cards.find((card) => card.id === "C2")?.value).toBe(1)
  expect(report.cards.find((card) => card.id === "C3")?.value).toBe(0)
})
