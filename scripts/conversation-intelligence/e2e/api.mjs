import assert from "node:assert/strict"
import { setTimeout as delay } from "node:timers/promises"
import { json, localUrl, poll, recorder } from "./common.mjs"

export async function runApi(env, initial, report) {
  const record = recorder(report)
  const control = async (f, action, extra = {}) => {
    const r = await json(
      `${env.CI_CONTROL_URL}/control`,
      { workspaceId: f.workspaceId, action, ...extra },
      env.CI_CONTROL_TOKEN,
    )
    assert.equal(r.status, 200, `Fixture ${action}: ${JSON.stringify(r.body)}`)
    return r.body
  }
  const modelControl = async (body) =>
    (await json(`${env.CI_MOCK_URL}/control`, body, env.CI_CONTROL_TOKEN)).body
  const api = async (f, method, path, body, token = f.token) => {
    const url = `${env.NEXT_PUBLIC_BUILDER_URL}/api/v1/${path}`
    localUrl(url)
    const r = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(180_000),
      redirect: "error",
    })
    const text = await r.text()
    let data
    try {
      data = JSON.parse(text)
    } catch {
      throw new Error(
        `API ${method} ${path}: HTTP ${r.status}, non-JSON response`,
      )
    }
    return { status: r.status, body: data }
  }
  const ok = async (request) => {
    const r = await request
    assert.equal(r.status, 200, JSON.stringify(r.body))
    return r.body
  }
  const path = (f) => `conversations/${f.conversationId}/intelligence`
  const get = async (f) => {
    const response = await api(f, "GET", path(f))
    if (response.status === 500) {
      const issues = await control(f, "validate-state")
      assert.fail(
        `GET intelligence returned HTTP 500; DTO issues: ${JSON.stringify(issues)}`,
      )
    }
    return ok(response)
  }
  const settings = (f) =>
    ok(api(f, "GET", "conversation-intelligence/settings"))
  const save = async (f, patch = {}) => {
    const s = await settings(f)
    return ok(
      api(f, "PATCH", "conversation-intelligence/settings/update", {
        expectedVersion: s.version,
        enabled: true,
        idleSeconds: 300,
        intents: [],
        orderedModels: [],
        reasoning: "low",
        ...patch,
      }),
    )
  }
  const manual = async (f) => {
    const s = await get(f)
    assert(s.episode, "Expected current episode")
    return api(f, "POST", `${path(f)}/analyze`, {
      episodeId: s.episode.id,
      expectedSourceRevision: s.episode.sourceRevision,
      expectedSettingsVersion: s.settingsVersion,
    })
  }
  const complete = (f) =>
    poll(
      () => get(f),
      (s) => s.episode?.jobState === "completed" && !!s.analysis && !s.stale,
      "persisted analysis",
    )
  const fresh = () => control(initial, "seed")
  const completeWorker = (f) =>
    poll(
      () => control(f, "state"),
      (s) => s.episode?.jobState === "completed" && !!s.analysis && !s.stale,
      "worker result persisted in database",
    )
  let main = initial
  await record(
    "settings: default, all 13 idle values, validation, CAS",
    async () => {
      const s = await settings(main)
      assert.equal(s.enabled, false)
      assert.equal(s.idleSeconds, 600)
      const catalog = await ok(
        api(main, "GET", "conversation-intelligence/models"),
      )
      assert.equal(catalog.filter((c) => c.available).length, 2)
      for (const idleSeconds of [
        300, 600, 900, 1200, 1800, 2700, 3600, 7200, 10_800, 21_600, 28_800,
        43_200, 86_400,
      ]) {
        await save(main, { enabled: false, idleSeconds })
      }
      const invalid = await api(
        main,
        "PATCH",
        "conversation-intelligence/settings/update",
        {
          expectedVersion: 13,
          enabled: true,
          idleSeconds: 1,
          intents: [],
          orderedModels: [],
          reasoning: "low",
        },
      )
      assert([400, 422].includes(invalid.status))
      const conflict = await api(
        main,
        "PATCH",
        "conversation-intelligence/settings/update",
        {
          expectedVersion: 0,
          enabled: true,
          idleSeconds: 300,
          intents: [],
          orderedModels: [],
          reasoning: "low",
        },
      )
      assert.equal(conflict.status, 409)
    },
  )
  await record("scope: readonly, wrong scope, foreign workspace", async () => {
    const s = await settings(main)
    const payload = {
      expectedVersion: s.version,
      enabled: true,
      idleSeconds: 300,
      intents: [],
      orderedModels: [],
      reasoning: "low",
    }
    assert.equal(
      (
        await api(
          main,
          "PATCH",
          "conversation-intelligence/settings/update",
          payload,
          main.readonlyToken,
        )
      ).status,
      403,
    )
    assert.equal(
      (await api(main, "GET", path(main), undefined, main.wrongScopeToken))
        .status,
      403,
    )
    const foreign = await fresh()
    assert.equal((await api(foreign, "GET", path(main))).status, 404)
  })
  await record(
    "eligibility: imported messages and blank text do not start an episode",
    async () => {
      const f = await fresh()
      await save(f)
      await control(f, "message", {
        origin: "import",
        text: "Imported history",
      })
      await control(f, "message", { text: "   " })
      assert.equal((await get(f)).episode, null)
      await control(f, "message", { text: "Live customer message" })
      assert.equal((await get(f)).episode.eligibleMessageCount, 1)
    },
  )
  await record(
    "manual: disconnected providers block generation without a model call",
    async () => {
      const f = await fresh()
      await save(f)
      await control(f, "message")
      await control(f, "disconnect")
      const before = (await modelControl({})).calls.length
      const response = await manual(f)
      assert.equal(response.status, 422)
      assert.equal(response.body.data.reason, "modelUnavailable")
      assert.equal((await modelControl({})).calls.length, before)
      assert.equal((await control(f, "stats")).analyses, 0)
    },
  )
  await record(
    "worker persistence: automatic summary, source snapshot and model usage",
    async () => {
      const f = await fresh()
      await save(f)
      const source = await control(f, "message", { text: "Delivery evidence" })
      const before = (await modelControl({})).calls.length
      await control(f, "advance")
      const done = await completeWorker(f)
      assert.equal(done.analysis.output.title, "CI E2E delivery")
      assert.equal(done.analysis.sources[0].id, source.id)
      assert.equal(done.analysis.coverage.included, 1)
      assert.equal((await control(f, "stats")).analyses, 1)
      assert.equal((await modelControl({})).calls.length, before + 1)
      const evidence = await ok(
        api(f, "GET", `${path(f)}/evidence/m1?analysisId=${done.analysis.id}`),
      )
      assert.equal(evidence.messageId, source.id)
      assert.equal(evidence.text, "Delivery evidence")
    },
  )
  await record(
    "activation and automatic worker: persist, timer, dedupe, evidence",
    async () => {
      await control(main, "message", { text: "Before activation" })
      assert.equal((await get(main)).episode, null)
      await save(main)
      assert.equal((await get(main)).episode, null)
      const first = await control(main, "message", {
        text: "Where is my delivery?",
      })
      const one = await get(main)
      assert.equal(one.episode.eligibleMessageCount, 1)
      assert(new Date(one.episode.dueAt).getTime() >= Date.now() + 290_000)
      await control(main, "message", { text: "Please check the delivery date" })
      const two = await get(main)
      assert.equal(two.episode.sourceRevision, one.episode.sourceRevision + 1)
      assert(new Date(two.episode.autoDueAt) >= new Date(one.episode.autoDueAt))
      assert.equal(two.analysis, null)
      await control(main, "advance")
      const done = await complete(main)
      assert.equal(done.analysis.output.title, "CI E2E delivery")
      assert.equal(done.analysis.coverage.included, 2)
      const evidence = await ok(
        api(
          main,
          "GET",
          `${path(main)}/evidence/m1?analysisId=${done.analysis.id}`,
        ),
      )
      assert.equal(evidence.messageId, first.id)
      assert.equal(evidence.text, "Where is my delivery?")
      assert.equal((await control(main, "stats")).analyses, 1)
    },
  )
  await record(
    "manual: preview has no side effects; duplicate requests share one result",
    async () => {
      main = await fresh()
      await save(main)
      await control(main, "message", { text: "Any update?" })
      const before = (await modelControl({})).calls.length
      const snapshot = await get(main)
      assert.equal(snapshot.preview.charge, "usageBased")
      assert.equal((await modelControl({})).calls.length, before)
      const responses = await Promise.all([manual(main), manual(main)])
      for (const r of responses) {
        assert.equal(r.status, 200, JSON.stringify(r.body))
      }
      const completed = await completeWorker(main)
      assert.equal((await modelControl({})).calls.length, before + 1)
      const reused = await ok(
        api(main, "POST", `${path(main)}/analyze`, {
          episodeId: completed.episode.id,
          expectedSourceRevision: completed.episode.sourceRevision,
          expectedSettingsVersion: completed.settingsVersion,
        }),
      )
      assert.equal(reused.disposition, "reused")
      assert.equal((await modelControl({})).calls.length, before + 1)
    },
  )
  await record(
    "fallback: failed first provider -> second, bounded durable attempts",
    async () => {
      const f = await fresh()
      await save(f)
      const before = (await modelControl({ failure: true })).calls.length
      try {
        await control(f, "message")
        await ok(manual(f))
        const done = await completeWorker(f)
        const calls = (await modelControl({})).calls.slice(before)
        assert.deepEqual(
          calls.map((c) => c.model),
          ["ci-first", "ci-second"],
        )
        assert.equal(done.episode.attempts, 2)
      } finally {
        await modelControl({ failure: false })
      }
    },
  )
  await record(
    "retry budget: three failed model calls; manual cannot reset attempts",
    async () => {
      const f = await fresh()
      await save(f)
      await control(f, "message")
      const before = (await modelControl({ failure: "all" })).calls.length
      try {
        await ok(manual(f))
        const done = await poll(
          () => get(f),
          (s) => s.episode?.attempts === 3 && s.episode.jobState === "failed",
          "durable retry budget",
        )
        assert.equal(done.preview.blockedReason, "attemptBudgetExhausted")
        assert.equal((await modelControl({})).calls.length, before + 3)
        const response = await manual(f)
        assert.equal(response.status, 422)
        assert.equal(response.body.data.reason, "attemptBudgetExhausted")
        assert.equal((await modelControl({})).calls.length, before + 3)
      } finally {
        await modelControl({ failure: false })
      }
    },
  )
  await record(
    "disable fences running result; re-enable excludes old activation",
    async () => {
      const f = await fresh()
      await save(f)
      await control(f, "message")
      await modelControl({ latency: 2000 })
      try {
        await ok(manual(f))
        await poll(
          () => get(f),
          (s) => s.episode?.jobState === "running",
          "worker running",
        )
        const s = await settings(f)
        await ok(
          api(f, "POST", "conversation-intelligence/disable", {
            expectedVersion: s.version,
          }),
        )
        await delay(2500)
        assert.equal((await get(f)).analysis, null)
        await save(f)
        await control(f, "message", { text: "New activation message" })
        assert.equal((await get(f)).episode.eligibleMessageCount, 1)
      } finally {
        await modelControl({ latency: 0 })
      }
    },
  )
  await record(
    "source invalidation: deleted evidence is no longer returned",
    async () => {
      const f = await fresh()
      await save(f)
      const m = await control(f, "message")
      await ok(manual(f))
      const done = await completeWorker(f)
      await control(f, "edit-source", { id: m.id, deleted: true })
      const changed = await get(f)
      assert.equal(changed.analysis, null)
      assert.equal(changed.sourceUnavailable, true)
      assert.equal(
        (
          await api(
            f,
            "GET",
            `${path(f)}/evidence/m1?analysisId=${done.analysis.id}`,
          )
        ).status,
        404,
      )
      await control(f, "reconcile")
    },
  )
  await record(
    "call: shared policy while chat off, persisted reuse, empty transcript",
    async () => {
      const f = await fresh()
      await save(f, { enabled: false })
      const callPath = `whatsapp/calls/${f.callId}/summary/generate`
      const before = (await modelControl({})).calls.length
      const result = await ok(
        api(f, "POST", callPath, { useWorkspaceSettings: true }),
      )
      assert.equal(result.summary.summary, "CI E2E call: delivery follow-up.")
      await ok(api(f, "POST", callPath, { useWorkspaceSettings: true }))
      assert.equal((await modelControl({})).calls.length, before + 1)
      await control(f, "empty-call")
      assert(
        [400, 422].includes(
          (await api(f, "POST", callPath, { useWorkspaceSettings: true }))
            .status,
        ),
      )
    },
  )
  await record(
    "call: concurrent requests generate once; read-only cannot generate",
    async () => {
      const f = await fresh()
      await save(f, { enabled: false })
      const callPath = `whatsapp/calls/${f.callId}/summary/generate`
      assert.equal(
        (
          await api(
            f,
            "POST",
            callPath,
            { useWorkspaceSettings: true },
            f.readonlyToken,
          )
        ).status,
        403,
      )
      const before = (await modelControl({ latency: 1000 })).calls.length
      try {
        const responses = await Promise.all([
          api(f, "POST", callPath, { useWorkspaceSettings: true }),
          api(f, "POST", callPath, { useWorkspaceSettings: true }),
        ])
        assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409])
        assert.equal((await modelControl({})).calls.length, before + 1)
      } finally {
        await modelControl({ latency: 0 })
      }
    },
  )
  // Genuine regression assertions: failures remain failures (no expected-failure/skip).
  await record(
    "PA02: saving an unchanged policy must preserve version",
    async () => {
      const f = await fresh()
      const s = await save(f)
      const next = await save(f)
      assert.equal(
        next.version,
        s.version,
        "Unchanged save bumped settings version",
      )
    },
  )
  await record(
    "PA03: valid result can be reused after provider disconnect",
    async () => {
      const f = await fresh()
      await save(f)
      await control(f, "message")
      await ok(manual(f))
      const done = await completeWorker(f)
      await control(f, "disconnect")
      const r = await api(f, "POST", `${path(f)}/analyze`, {
        episodeId: done.episode.id,
        expectedSourceRevision: done.episode.sourceRevision,
        expectedSettingsVersion: done.settingsVersion,
      })
      assert.equal(
        r.status,
        200,
        "Reusing a valid result should not require a connected model",
      )
      assert.equal(r.body.disposition, "reused")
    },
  )
  // Independent, clean workspace for browser assertions, even if regressions fail above.
  await control(initial, "quiesce")
  main = await fresh()
  return {
    fixture: main,
    api,
    ok,
    get,
    save,
    manual,
    complete,
    control,
    modelControl,
    settings,
  }
}
