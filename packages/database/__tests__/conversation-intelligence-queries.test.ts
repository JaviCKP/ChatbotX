import { expect, test } from "vitest"
import { sql } from "../src/client"
import { intelligenceReportRepository } from "../src/repositories/conversation-intelligence/reports"
import { conversationIntelligenceRepository as repo } from "../src/repositories/conversation-intelligence/repository"
import { intelligenceSnapshotRepository } from "../src/repositories/conversation-intelligence/snapshots"

test("latest snapshot filters stay workspace-scoped and combine enum groups before pagination", () => {
  const query = intelligenceSnapshotRepository
    .candidates(
      "101",
      {
        intelligenceOutcomes: ["RESOLVED", "WAITING_BUSINESS"],
        intelligencePriorities: ["HIGH"],
        needsAttention: true,
      },
      { scope: { OR: [{ assignedUserId: "202" }] }, conversationIds: ["303"] },
    )
    .toSQL()
  expect(query.sql).toContain('"ConversationEpisode"."workspaceId" =')
  expect(query.sql).toContain("NOT EXISTS")
  expect(query.sql).toContain('newer."conversationId"')
  expect(query.sql).toContain('newer."activationVersion"')
  expect(query.sql).toContain('"assignedUserId"')
  expect(query.sql).toContain("->>'outcome' in")
  expect(query.sql).toContain("->>'priority' in")
  expect(query.params).toEqual(
    expect.arrayContaining([
      "101",
      "202",
      "303",
      "RESOLVED",
      "WAITING_BUSINESS",
      "HIGH",
      5001,
    ]),
  )
})
test("an empty authorized conversation page never selects every snapshot", () => {
  const query = intelligenceSnapshotRepository
    .candidates("101", {}, { conversationIds: [] })
    .toSQL()
  expect(query.sql).toContain("1 = 0")
})

test("expired lease sweep includes missing leases independently of the attempt budget", () => {
  const expired = repo.expired().toSQL()
  expect(expired.sql).toContain("coalesce")
  expect(expired.sql).toContain("<= now()")
  expect(expired.params).toEqual(expect.arrayContaining(["running", 100]))
  expect(repo.due().toSQL().sql).toContain('"attempts" < 3')
  expect(repo.due().toSQL().sql).toContain(
    'row_number() over (partition by "ConversationEpisode"."workspaceId"',
  )
  const point = repo.episodeAt("1", "2", 3, new Date()).toSQL()
  expect(point.params).toEqual(expect.arrayContaining(["1", "2", 3]))
  expect(point.sql).toContain('order by "ConversationEpisode"."startedAt" desc')
})

test("report eligibility applies workspace, assigned scope, channel and inbox inside the cohort", () => {
  const { sql: query, params } = intelligenceReportRepository
    .visibleEpisodes({
      workspaceId: "101",
      previousFrom: new Date(),
      to: new Date(),
      scope: sql`"Conversation"."assignedUserId" = ${"202"}`,
      channels: ["messenger"],
      inboxIds: ["303"],
    })
    .toSQL()
  expect(params).toEqual(
    expect.arrayContaining(["101", "202", "303", "messenger"]),
  )
  expect(query).toContain('"assignedUserId"')
  expect(query).not.toContain("limit")
})
