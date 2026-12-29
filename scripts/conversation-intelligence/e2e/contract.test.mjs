import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { test } from "node:test"
import { startProvider } from "./provider.mjs"

const require = createRequire(
  new URL("../../../apps/builder/package.json", import.meta.url),
)
const {
  intelligenceGenerationOutput,
} = require("@chatbotx.io/database/partials")

test("fixture provider returns schema-valid Phase 3–5 output over HTTP", async () => {
  const server = await startProvider(0, "contract-local-only")
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const response = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "ci-first",
        messages: [{ role: "user", content: "m1: Please check delivery" }],
      }),
    })
    assert.equal(response.status, 200)
    const data = await response.json()
    const output = intelligenceGenerationOutput.parse(
      JSON.parse(data.choices[0].message.content),
    )
    assert.equal(output.details.issues.length, 1)
    assert.equal(
      output.details.commitments.filter((item) => item.issueKey === null)
        .length,
      1,
    )
    assert.deepEqual(output.refs, ["m1"])
    assert.equal(
      (await fetch(`${base}/control`, { method: "POST", body: "{}" })).status,
      403,
    )
    const control = await fetch(`${base}/control`, {
      method: "POST",
      headers: { authorization: "Bearer contract-local-only" },
      body: JSON.stringify({ failure: true }),
    })
    assert.equal((await control.json()).calls.length, 1)
    const failed = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "ci-first", messages: [] }),
    })
    assert.equal(failed.status, 503)
    const fallback = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model: "ci-second", messages: [] }),
    })
    assert.equal(fallback.status, 200)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
