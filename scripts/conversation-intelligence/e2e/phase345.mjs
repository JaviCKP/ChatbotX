import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { recorder } from "./common.mjs"

const command = (patch) => ({
  operationId: randomUUID(),
  command: "CORRECT",
  issueId: null,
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
  outcome: null,
  priority: null,
  reason: "E2E reviewed source",
  evidence: null,
  ...patch,
})

// One waiting episode, one urgent open issue and two promises, one verified.
const expectedMetrics = {
  O1: 1,
  O2: 0,
  O3: 0,
  O4: null,
  O5: 0,
  O6: 1,
  O7: 1,
  I1: 1,
  I2: 1,
  I3: 0,
  I4: 1,
  I5: 1,
  I6: 0,
  I7: 1,
  I8: 1,
  I9: 1,
  C1: 2,
  C2: 1,
  C3: 1,
  C4: 0,
  C5: 3,
  C6: 1,
  B1: 1,
  B2: 1,
  B3: 1,
  B4: 1,
}

function checkMetrics(report, csv, from, to) {
  assert.deepEqual(
    Object.fromEntries(report.cards.map(({ id, value }) => [id, value])),
    expectedMetrics,
  )
  const expectedLines = [
    '"metric","basis","unit","value","label","series","from","to","timezone","previous","changePercent","contactId","conversationId","findingCode","findingTitle"',
  ]
  for (const card of report.cards) {
    const noComparison =
      card.basis === "current" || ["O2", "O4", "O5"].includes(card.id)
    assert.equal(card.previous, noComparison ? null : 0, card.id)
    if (card.id === "C5") {
      assert.deepEqual(
        card.rows.map(({ series, value }) => [series, value]),
        [
          ["new", 2],
          ["verified", 1],
        ],
      )
    }
    const rows = card.rows.length
      ? card.rows
      : [{ value: card.value, label: "" }]
    for (const row of rows) {
      const fields = [
        card.id,
        card.basis,
        card.unit,
        row.value ?? "",
        row.label,
        row.series ?? "",
        from,
        to,
        report.timezone,
        card.previous ?? "",
        card.changePercent ?? "",
        row.contactId ?? "",
        row.conversationId ?? "",
        row.findingCode ?? "",
        row.findingTitle ?? "",
      ]
      expectedLines.push(
        fields
          .map((field) => `"${String(field).replaceAll('"', '""')}"`)
          .join(","),
      )
    }
  }
  assert.deepEqual(csv.content.split("\r\n"), expectedLines)
}

/** Real HTTP routers, SQL and worker; fixture model is deterministic. */
export async function runPhase345(h, results) {
  const test = recorder(results)
  const { api, ok, control, save, manual, complete } = h
  const f = await control(h.fixture, "seed")
  const path = `conversations/${f.conversationId}/intelligence`
  let latest
  const ready =
    await test("P3–5: worker persists extended analysis", async () => {
      await h.modelControl({ failure: false, latency: 0 })
      await save(f)
      await control(f, "message", {
        text: "Order E2E-1 has not arrived. Please call me tomorrow.",
      })
      await ok(manual(f))
      latest = await complete(f)
      assert.equal(latest.analysis.details.issues.length, 1)
      assert.equal(latest.analysis.details.commitments.length, 2)
    })
  if (!ready) {
    results.push({
      name: "P3–5 dependent scenarios",
      status: "blocked",
      error: "Extended worker fixture failed",
    })
    return
  }
  await test("P3: episode history, versions, historical evidence and scope", async () => {
    const history = await ok(api(f, "GET", `${path}/history`))
    assert(history.items.some((item) => item.id === latest.episode.id))
    const versions = await ok(
      api(f, "GET", `${path}/versions?episodeId=${latest.episode.id}`),
    )
    assert(versions.items.some((item) => item.id === latest.analysis.id))
    const historical = await ok(
      api(f, "GET", `${path}/analysis?analysisId=${latest.analysis.id}`),
    )
    assert.equal(historical.id, latest.analysis.id)
    const source = await ok(
      api(f, "GET", `${path}/evidence/m1?analysisId=${historical.id}`),
    )
    assert(source.text.includes("E2E-1"))
    const foreign = await control(f, "seed")
    assert.equal((await api(foreign, "GET", `${path}/history`)).status, 404)
    assert.equal(
      (await api(f, "GET", `${path}/history`, undefined, f.wrongScopeToken))
        .status,
      403,
    )
  })
  await test("P4: issue correction, replay, CAS and audit", async () => {
    const list = await ok(api(f, "GET", `${path}/issues`))
    assert.equal(list.items.length, 1)
    assert.equal(list.commitments.length, 1, "Standalone promise retained")
    const issuesOnly = await ok(api(f, "GET", `${path}/issues?section=issues`))
    const standaloneOnly = await ok(
      api(f, "GET", `${path}/issues?section=commitments`),
    )
    assert.deepEqual(issuesOnly.items, list.items)
    assert.deepEqual(issuesOnly.commitments, [])
    assert.deepEqual(standaloneOnly.items, [])
    assert.deepEqual(standaloneOnly.commitments, list.commitments)
    assert.equal(standaloneOnly.nextCommitmentsCursor, null)
    const issue = list.items[0]
    const patch = command({
      issueId: issue.id,
      expectedVersion: issue.version,
      priority: "URGENT",
    })
    assert.equal(
      (await api(f, "POST", `${path}/issues/command`, patch, f.readonlyToken))
        .status,
      403,
    )
    const first = await ok(api(f, "POST", `${path}/issues/command`, patch))
    const replay = await ok(api(f, "POST", `${path}/issues/command`, patch))
    assert.equal(replay.eventId, first.eventId)
    assert.equal(replay.reused, true)
    assert.equal(
      (
        await api(f, "POST", `${path}/issues/command`, {
          ...patch,
          operationId: randomUUID(),
        })
      ).status,
      409,
    )
    const detail = await ok(api(f, "GET", `${path}/issues/${issue.id}`))
    assert.equal(detail.issue.priority, "URGENT")
    const audit = await ok(api(f, "GET", `${path}/issues/${issue.id}/events`))
    assert(audit.items.some((item) => item.reason === patch.reason))
  })
  await test("P4: standalone verification requires current source evidence", async () => {
    const list = await ok(api(f, "GET", `${path}/issues`))
    const promise = list.commitments[0]
    const verify = command({
      command: "VERIFY",
      commitmentId: promise.id,
      expectedVersion: promise.version,
    })
    assert.equal(
      (await api(f, "POST", `${path}/issues/command`, verify)).status,
      422,
    )
    const valid = {
      ...verify,
      evidence: { analysisId: latest.analysis.id, referenceId: "m1" },
    }
    await ok(api(f, "POST", `${path}/issues/command`, valid))
    const updated = await ok(api(f, "GET", `${path}/issues`))
    assert.equal(
      updated.commitments.find((item) => item.id === promise.id).state,
      "VERIFIED",
    )
  })
  await test("P5: all 26 metrics, CSV and analytics scope", async () => {
    const from = new Date(Date.now() - 86_400_000).toISOString()
    const to = new Date(Date.now() + 86_400_000).toISOString()
    const query = new URLSearchParams({ from, to }).toString()
    const endpoint = `conversation-intelligence/reports?${query}`
    const report = await ok(api(f, "GET", endpoint))
    assert.equal(report.cards.length, 26)
    assert.equal(new Set(report.cards.map((card) => card.id)).size, 26)
    assert.equal(report.cards.find((card) => card.id === "O1").value, 1)
    assert.equal(report.cards.find((card) => card.id === "C2").value, 1)
    assert.equal(report.cards.find((card) => card.id === "I2").value, 1)
    const csv = await ok(
      api(f, "GET", `conversation-intelligence/reports/export?${query}`),
    )
    checkMetrics(report, csv, from, to)
    const finding = report.cards.find((card) => card.id === "B4").rows[0]
    assert.equal(finding.conversationId, f.conversationId)
    assert(finding.contactId)
    assert.equal(finding.findingTitle, "Unresolved delivery request")
    assert.equal(finding.findingCode, "delivery_pending")
    assert(csv.content.startsWith('"metric","basis","unit"'))
    assert(csv.content.includes('"C2"'))
    for (const card of report.cards) {
      assert(
        csv.content.includes(`"${card.id}","${card.basis}","${card.unit}"`),
      )
    }
    assert.equal(
      (await api(f, "GET", endpoint, undefined, f.wrongScopeToken)).status,
      403,
    )
  })
  await test("P4: concurrent editors, reopen, review, move, split and merge with a pending commitment", async () => {
    const workspace = await control(h.fixture, "seed")
    await save(workspace)
    await control(workspace, "message", {
      text: "CI_MULTI_ISSUE delivery E2E-1 and E2E-3",
    })
    await ok(manual(workspace))
    await complete(workspace)
    const endpoint = `conversations/${workspace.conversationId}/intelligence/issues`
    const read = (id) => ok(api(workspace, "GET", `${endpoint}/${id}`))
    const send = (issue, patch, token) =>
      api(
        workspace,
        "POST",
        `${endpoint}/command`,
        command({
          issueId: issue.id,
          expectedVersion: issue.version,
          ...patch,
        }),
        token,
      )
    const list = await ok(api(workspace, "GET", endpoint))
    assert.equal(list.items.length, 3)
    const ordered = await ok(api(workspace, "GET", `${endpoint}?sort=priority`))
    assert.deepEqual(
      ordered.items.map((item) => item.priority),
      ["URGENT", "HIGH", "LOW"],
    )
    const next = await ok(
      api(
        workspace,
        "GET",
        `${endpoint}?sort=priority&before=${ordered.items[0].id}`,
      ),
    )
    assert.deepEqual(next.items, ordered.items.slice(1))
    const details = await Promise.all(list.items.map(({ id }) => read(id)))
    const first = details.find((row) => row.commitments.length)
    const proposed = details.find(
      (row) => row.issue.title === "Unidentified delivery",
    )
    const other = details.find((row) => row.issue.title === "Separate order")
    assert(first && proposed && other)
    const target = (row) => ({
      targetId: row.issue.id,
      targetVersion: row.issue.version,
    })
    const racing = await Promise.all([
      send(first.issue, { outcome: "RESOLVED", state: "CLOSED" }),
      send(
        first.issue,
        { outcome: "RESOLVED", state: "CLOSED", title: "Updated delivery" },
        workspace.secondEditorToken,
      ),
    ])
    assert.deepEqual(racing.map((result) => result.status).sort(), [200, 409])
    const closed = await read(first.issue.id)
    assert.equal(closed.issue.state, "CLOSED")
    await ok(send(closed.issue, { command: "REOPEN" }))
    const reopened = await read(first.issue.id)
    assert.equal(reopened.issue.state, "OPEN")
    const occurrence = proposed.occurrences[0]
    assert.equal(occurrence.proposedIssueId, first.issue.id)
    await ok(
      send(proposed.issue, {
        command: "REVIEW",
        ...target(reopened),
        reviewId: occurrence.id,
        acceptMatch: true,
      }),
    )
    const reviewed = await read(first.issue.id)
    assert.equal(reviewed.occurrences.length, 2)
    await ok(
      send(reviewed.issue, {
        command: "MOVE",
        ...target(other),
        occurrenceIds: [occurrence.id],
      }),
    )
    const moved = await read(other.issue.id)
    assert.equal(moved.occurrences.length, 2)
    const split = await ok(
      send(moved.issue, {
        command: "SPLIT",
        title: "New delivery",
        occurrenceIds: [occurrence.id],
      }),
    )
    const destination = await read(split.issueId)
    const remaining = await read(first.issue.id)
    const blocked = await send(remaining.issue, {
      command: "MOVE",
      ...target(destination),
      occurrenceIds: [remaining.occurrences[0].id],
    })
    assert.equal(blocked.status, 422)
    await ok(
      send(remaining.issue, { command: "MERGE", ...target(destination) }),
    )
    const merged = await read(split.issueId)
    assert.equal(merged.occurrences.length, 2)
    assert.equal(merged.commitments[0].id, first.commitments[0].id)
    assert.equal(merged.commitments[0].state, "PENDING")
    const history = (id, query = "") =>
      ok(api(workspace, "GET", `${endpoint}/${id}/events${query}`))
    const audit = await history(merged.issue.id)
    assert.equal(audit.items[0].type, "MERGE")
    assert(audit.items.some((event) => event.type === "REOPEN"))
    assert.deepEqual(await history(remaining.issue.id), audit)
    const older = await history(
      remaining.issue.id,
      `?before=${audit.items[0].id}`,
    )
    assert.deepEqual(older.items, audit.items.slice(1))
  })
}
