import type { intelligenceReportRepository } from "@chatbotx.io/database/repositories"
import type {
  ConversationAnalysisModel,
  ConversationEpisodeModel,
  CustomerCommitmentModel,
  CustomerIssueEventModel,
  CustomerIssueModel,
} from "@chatbotx.io/database/types"
import { describe, expect, test } from "vitest"
import {
  matchCustomerIssue,
  normalizeIssueKey,
} from "../src/conversation-intelligence/issue-matching"
import { calculateIntelligenceReports } from "../src/conversation-intelligence/report-calculation"
import { intelligenceReportCatalog } from "../src/conversation-intelligence/report-catalog"

type Data = NonNullable<
  Awaited<ReturnType<typeof intelligenceReportRepository.load>>
>
const from = new Date("2026-12-01T00:00:00Z"),
  to = new Date("2026-12-08T00:00:00Z"),
  now = new Date("2026-12-08T12:00:00Z")
const issue = (patch: Partial<CustomerIssueModel> = {}) =>
  ({
    id: "1",
    workspaceId: "10",
    contactId: "20",
    inboxId: "30",
    title: "Delivery",
    intent: "delivery",
    businessKey: "order-1",
    canonicalId: null,
    state: "OPEN",
    outcome: "WAITING_BUSINESS",
    priority: "HIGH",
    version: 1,
    createdAt: from,
    updatedAt: from,
    firstReportedAt: from,
    firstResolvedAt: null,
    ...patch,
  }) as CustomerIssueModel
const analysis = (patch: Partial<ConversationAnalysisModel> = {}) =>
  ({
    id: "50",
    episodeId: "40",
    analyzedAt: new Date("2026-12-02"),
    versionNo: 1,
    output: { outcome: "WAITING_BUSINESS" },
    details: { sentiment: "NEUTRAL", findings: [] },
    ...patch,
  }) as ConversationAnalysisModel
const event = (patch: Partial<CustomerIssueEventModel> = {}) =>
  ({
    id: "60",
    type: "DETECTED",
    issueId: "1",
    createdAt: new Date("2026-12-02"),
    payload: { outcome: "RESOLVED" },
    ...patch,
  }) as CustomerIssueEventModel
const data = (patch: Partial<Data> = {}): Data => ({
  episodes: [],
  analyses: [],
  issues: [],
  occurrences: [],
  commitments: [],
  events: [],
  ...patch,
})
const calculate = (fixture: Data) =>
  new Map(
    calculateIntelligenceReports(
      fixture,
      from,
      to,
      "Asia/Ho_Chi_Minh",
      now,
    ).map((card) => [card.id, card]),
  )
describe("conversation intelligence metrics", () => {
  test("all 26 metrics have unique stable IDs and empty ratios are unknown", () => {
    expect(new Set(intelligenceReportCatalog.map(([id]) => id)).size).toBe(26)
    const cards = calculate(data())
    expect(cards.get("O2")?.value).toBeNull()
    expect(cards.get("O4")?.value).toBeNull()
    expect(cards.get("I1")?.value).toBe(0)
  })
  test("multiple versions of one episode count once using latest completed output in the period", () => {
    const cards = calculate(
      data({
        analyses: [
          analysis(),
          analysis({
            id: "51",
            versionNo: 2,
            output: {
              outcome: "RESOLVED",
            } as ConversationAnalysisModel["output"],
          }),
        ],
      }),
    )
    expect(cards.get("O1")?.value).toBe(1)
    expect(cards.get("O6")?.rows).toEqual([
      { label: "RESOLVED", value: 1, series: null },
    ])
  })
  test("the end boundary is exclusive and a later result does not replace period output", () => {
    const cards = calculate(
      data({
        analyses: [
          analysis(),
          analysis({ id: "51", versionNo: 2, analyzedAt: to }),
        ],
      }),
    )
    expect(cards.get("O6")?.rows[0]?.label).toBe("WAITING_BUSINESS")
  })
  test("aliases are excluded from current counts and resolved events count canonical issues once", () => {
    const cards = calculate(
      data({
        issues: [issue(), issue({ id: "2", canonicalId: "1" })],
        events: [event(), event({ id: "61", issueId: "2" })],
      }),
    )
    expect(cards.get("I1")?.value).toBe(1)
    expect(cards.get("O3")?.value).toBe(1)
  })
  test("resolution denominator excludes UNKNOWN and current OPEN differs from period resolution", () => {
    const cards = calculate(
      data({
        issues: [issue(), issue({ id: "2" }), issue({ id: "3" })],
        events: [
          event(),
          event({ issueId: "2", payload: { outcome: "UNRESOLVED" } }),
          event({ issueId: "3", payload: { outcome: "UNKNOWN" } }),
        ],
      }),
    )
    expect(cards.get("O2")?.value).toBe(50)
    expect(cards.get("I1")?.value).toBe(3)
  })
  test("first-resolution hours keep the original first report timestamp", () => {
    const cards = calculate(
      data({
        issues: [issue({ firstResolvedAt: new Date("2026-12-02T12:00:00Z") })],
      }),
    )
    expect(cards.get("O4")?.value).toBe(36)
  })
  test("standalone commitments count, unknown deadlines stay pending, and only VERIFIED is fulfilled", () => {
    const commitment = {
      id: "70",
      issueId: null,
      createdAt: from,
      state: "PENDING",
      dueAt: null,
      verifiedAt: null,
      responsibleParty: null,
    } as CustomerCommitmentModel
    const cards = calculate(
      data({
        commitments: [
          commitment,
          { ...commitment, id: "71", dueAt: from },
          {
            ...commitment,
            id: "72",
            state: "VERIFIED",
            verifiedAt: new Date("2026-12-03"),
          },
        ],
      }),
    )
    expect(cards.get("C1")?.value).toBe(3)
    expect(cards.get("C2")?.value).toBe(1)
    expect(cards.get("C3")?.value).toBe(2)
    expect(cards.get("C4")?.value).toBe(1)
  })
  test("daily buckets follow workspace midnight", () => {
    const cards = calculate(
      data({
        issues: [issue({ firstReportedAt: new Date("2026-12-01T18:00:00Z") })],
      }),
    )
    expect(cards.get("I7")?.rows[0]?.label).toBe("2026-12-02")
  })
  test("finding first-seen time is stable across revisions", () => {
    const finding = {
      code: "delivery",
      title: "Delivery pending",
      reason: "Delay",
      status: "OPEN",
      suggestedAction: null,
      priority: "HIGH",
      refs: ["m1"],
    } as const
    const details = {
      issues: [],
      commitments: [],
      sentiment: "NEUTRAL",
      topics: [],
      findings: [{ ...finding, refs: ["m1"] }],
      evaluations: [],
    } as NonNullable<ConversationAnalysisModel["details"]>
    const cards = calculate(
      data({
        episodes: [
          {
            id: "40",
            conversationId: "80",
            contactId: "20",
            startedAt: from,
            jobState: "completed",
          } as ConversationEpisodeModel,
        ],
        analyses: [
          analysis({ details }),
          analysis({ id: "51", versionNo: 2, details }),
          analysis({
            id: "52",
            versionNo: 3,
            analyzedAt: to,
            details: {
              ...details,
              findings: [{ ...finding, refs: ["m1"], status: "CLOSED" }],
            },
          }),
        ],
      }),
    )
    expect(cards.get("B4")?.value).toBe(1)
    expect(cards.get("B4")?.rows).toEqual([
      expect.objectContaining({
        conversationId: "80",
        contactId: "20",
        findingCode: "delivery",
        findingTitle: "Delivery pending",
        label: "Delay",
      }),
    ])
    // A finding the newest analysis no longer reports is not active.
    expect(
      calculate(
        data({
          episodes: [
            {
              id: "40",
              conversationId: "80",
              contactId: "20",
              startedAt: from,
              jobState: "completed",
            } as ConversationEpisodeModel,
          ],
          analyses: [
            analysis({ details }),
            analysis({
              id: "51",
              versionNo: 2,
              analyzedAt: new Date("2026-12-03"),
              details: { ...details, findings: [] },
            }),
          ],
        }),
      ).get("B4")?.value,
    ).toBe(0)
  })
  test("a reanalysis that keeps an issue resolved is not a new resolution", () => {
    const resolvedEarlier = calculate(
      data({
        issues: [issue({ outcome: "RESOLVED", state: "CLOSED" })],
        events: [
          event({ payload: { outcome: "RESOLVED", outcomeChanged: false } }),
        ],
      }),
    )
    expect(resolvedEarlier.get("O3")?.value).toBe(0)
    expect(resolvedEarlier.get("I6")?.value).toBe(0)
    expect(
      resolvedEarlier
        .get("I7")
        ?.rows.filter((row) => row.series === "resolved"),
    ).toEqual([])
    expect(resolvedEarlier.get("O2")?.value).toBe(100)
    // Events written before the flag existed keep counting as resolutions.
    expect(
      calculate(data({ issues: [issue()], events: [event()] })).get("O3")
        ?.value,
    ).toBe(1)
  })
})
test("matching requires a stable business entity and treats missing identity as a review proposal", () => {
  const candidate = {
    key: "delivery",
    businessKey: "ORDER-1",
    intent: "Delivery",
    title: "Delivery",
    outcome: "WAITING_BUSINESS",
    priority: "HIGH",
    refs: ["m1"],
  } as const
  expect(
    matchCustomerIssue({ ...candidate, refs: ["m1"] }, [issue()]).match?.id,
  ).toBe("1")
  expect(
    matchCustomerIssue({ ...candidate, businessKey: "order-2", refs: ["m1"] }, [
      issue(),
    ]).match,
  ).toBeUndefined()
  expect(
    matchCustomerIssue({ ...candidate, businessKey: null, refs: ["m1"] }, [
      issue(),
    ]).proposal?.id,
  ).toBe("1")
  expect(normalizeIssueKey("  ORDER-1 ")).toBe("order-1")
  // The order identifies the problem; a reworded intent still matches.
  expect(
    matchCustomerIssue({ ...candidate, intent: "Hoàn tiền đơn hàng" }, [
      issue(),
    ]).match?.id,
  ).toBe("1")
  // Two issues on the same order stay a review proposal.
  expect(
    matchCustomerIssue(candidate, [issue(), issue({ id: "2" })]).match,
  ).toBeUndefined()
})

test("daily outcomes retain each day and resolutions deduplicate per issue per day", () => {
  const cards = calculate(
    data({
      issues: [issue()],
      events: [
        event({ createdAt: new Date("2026-12-02T01:00:00Z") }),
        event({ createdAt: new Date("2026-12-02T02:00:00Z") }),
        event({
          createdAt: new Date("2026-12-03T01:00:00Z"),
          payload: { outcome: "WAITING_CUSTOMER" },
        }),
        event({ createdAt: new Date("2026-12-04T01:00:00Z") }),
      ],
    }),
  )
  expect(cards.get("O3")?.value).toBe(1)
  expect(cards.get("O5")?.rows).toEqual([
    { label: "2026-12-02", value: 100, series: null },
    { label: "2026-12-03", value: 0, series: null },
    { label: "2026-12-04", value: 100, series: null },
  ])
  expect(
    cards.get("I7")?.rows.filter((row) => row.series === "resolved"),
  ).toEqual([
    { label: "2026-12-02", value: 1, series: "resolved" },
    { label: "2026-12-04", value: 1, series: "resolved" },
  ])
})

test("verification and rejected review never replace the last outcome", () => {
  const cards = calculate(
    data({
      issues: [issue()],
      events: [
        event(),
        event({
          id: "61",
          type: "VERIFY",
          payload: { request: { outcome: "UNKNOWN" } },
        }),
        event({
          id: "62",
          type: "REVIEW",
          payload: { request: { acceptMatch: false }, outcome: "UNKNOWN" },
        }),
      ],
    }),
  )
  expect(cards.get("O2")?.value).toBe(100)
  expect(cards.get("O3")?.value).toBe(1)
  expect(cards.get("O5")?.rows[0]?.value).toBe(100)
})
test("same timestamp uses numeric event order and a reopen retains the resolution count", () => {
  const cards = calculate(
    data({
      issues: [issue()],
      events: [
        event({
          id: "100",
          type: "REOPEN",
          payload: { request: { outcome: "RESOLVED" } },
        }),
        event({ id: "99" }),
      ],
      analyses: [analysis(), analysis({ id: "52", episodeId: "41" })],
    }),
  )
  expect(cards.get("O1")?.value).toBe(2)
  expect(cards.get("O6")?.value).toBe(2)
  expect(cards.get("O2")?.value).toBe(0)
  expect(cards.get("O3")?.value).toBe(1)
})

test("metadata-only corrections cannot add resolutions and later jobs cannot rewrite historical coverage", () => {
  const episodes = [
    {
      id: "40",
      startedAt: from,
      jobState: "completed",
    } as ConversationEpisodeModel,
  ]
  const cards = calculate(
    data({
      episodes,
      issues: [issue()],
      events: [
        event({
          type: "CORRECT",
          payload: { outcome: "RESOLVED", outcomeChanged: false },
        }),
      ],
      analyses: [analysis({ analyzedAt: to })],
    }),
  )
  expect(cards.get("O3")?.value).toBe(0)
  // O2 measures the state at period end, so an unchanged outcome still counts.
  expect(cards.get("O2")?.value).toBe(100)
  expect(cards.get("O7")?.rows).toEqual([
    { label: "UNKNOWN", value: 1, series: null },
  ])
  expect(
    calculate(data({ episodes, analyses: [analysis()] })).get("O7")?.rows[0]
      ?.label,
  ).toBe("completed")
})

test("a merge on the exclusive end boundary keeps both historical issues and their outcomes", () => {
  const cards = calculate(
    data({
      issues: [
        issue(),
        issue({
          id: "2",
          canonicalId: "1",
          firstResolvedAt: new Date("2026-12-02"),
        }),
      ],
      events: [
        event({ payload: { outcome: "UNRESOLVED" } }),
        event({ id: "61", issueId: "2" }),
        event({
          id: "62",
          type: "MERGE",
          createdAt: to,
          payload: { sourceId: "2", outcome: "UNRESOLVED" },
        }),
      ],
    }),
  )
  expect(cards.get("O2")?.value).toBe(50)
  expect(cards.get("O4")?.value).toBe(24)
  expect(cards.get("I5")?.value).toBe(2)
  expect(cards.get("I1")?.value).toBe(1)
})

test("period identity follows the original merge chain before a subsequent redirect", () => {
  const cards = calculate(
    data({
      issues: [
        issue(),
        issue({ id: "2", canonicalId: "1" }),
        issue({ id: "3", canonicalId: "1" }),
      ],
      events: [
        event({ payload: { outcome: "UNRESOLVED" } }),
        event({ id: "61", issueId: "3" }),
        event({
          id: "62",
          issueId: "2",
          type: "MERGE",
          payload: { sourceId: "3", outcome: "RESOLVED" },
        }),
        event({
          id: "63",
          type: "MERGE",
          createdAt: to,
          payload: { sourceId: "2", outcome: "UNRESOLVED" },
        }),
      ],
    }),
  )
  expect(cards.get("O2")?.value).toBe(50)
  expect(cards.get("O3")?.value).toBe(1)
  expect(cards.get("I5")?.value).toBe(2)
})

test("current counts, unique contacts and resolution trend reflect the Inbox groups", () => {
  const outcomes = [
    "RESOLVED",
    "RESOLVED",
    "RESOLVED",
    "UNRESOLVED",
    "WAITING_CUSTOMER",
    "UNKNOWN",
  ]
  const cards = calculate(
    data({
      issues: outcomes.map((_, index) =>
        issue({
          id: String(index + 1),
          priority: index > 3 ? "HIGH" : "LOW",
          outcome: index < 3 ? "RESOLVED" : "WAITING_CUSTOMER",
        }),
      ),
      events: outcomes.map((outcome, index) =>
        event({
          id: String(index + 1),
          issueId: String(index + 1),
          payload: { outcome },
        }),
      ),
    }),
  )
  expect(cards.get("I1")?.value).toBe(3)
  expect(cards.get("I3")?.value).toBe(2)
  expect(cards.get("I4")?.value).toBe(1)
  expect(cards.get("I5")?.value).toBe(6)
  expect(cards.get("I6")?.value).toBe(3)
  expect(cards.get("O5")?.rows[0]?.value).toBe(60)
})
test("most frequent issues rank by frequency and mixed reactions stay separate", () => {
  const sample = analysis()
  if (!sample.details) {
    throw new Error("Fixture requires details")
  }
  sample.details.sentiment = "MIXED"
  const cards = calculate(
    data({
      analyses: [sample],
      issues: [
        issue({ intent: "account" }),
        issue({ id: "2" }),
        issue({ id: "3" }),
      ],
    }),
  )
  expect(cards.get("B1")?.rows[0]?.label).toBe("MIXED")
  expect(cards.get("B2")?.rows[0]?.series).toBe("MIXED")
  expect(cards.get("B3")?.rows[0]).toMatchObject({
    label: "delivery",
    value: 2,
  })
})
