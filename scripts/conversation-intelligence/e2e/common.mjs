import assert from "node:assert/strict"
import { setTimeout as delay } from "node:timers/promises"

export const cases = [
  "P3: history, versions, evidence and workspace scope",
  "P4: issue correction, optimistic concurrency, idempotent replay, audit and standalone verification",
  "P5: 26 report cards, CSV and analytics permissions",
  "migration: five CI migrations on an empty disposable baseline",
  "settings: defaults, 13 idle values, validation and conflict",
  "scope: read-only token, wrong scope and foreign workspace",
  "activation: no old-message backfill; live messages update idle/revision",
  "eligibility: imported messages and blank text do not start analysis",
  "automatic: real BullMQ worker, model adapter, persisted result and evidence",
  "manual: preview, cancel/no job, repeated requests, reuse and concurrency",
  "manual: no connected provider blocks generation without model usage",
  "fallback: first adapter fails, second succeeds, durable attempt budget",
  "retry: three failed model attempts; manual cannot reset exhausted budget",
  "disable: pending/running fences and re-enable boundary",
  "source: deleted evidence invalidates derived results",
  "call: transcript, shared policy while auto-chat is off, reuse, concurrency and read-only",
  "regression: no-op save preserves version and reuse (PA02)",
  "regression: reuse after provider disconnect (PA03)",
  "browser: General entry, Settings/General active, Back to General",
  "browser: save/reopen/cancel, defaults, connected models and conflict",
  "browser: Inbox Insights, manual preview/result, source, desktop/mobile",
]
export function localUrl(value) {
  const url = new URL(value)
  assert(["127.0.0.1", "localhost"].includes(url.hostname), "Loopback required")
  return url
}
export async function poll(read, predicate, label, timeout = 60_000) {
  const until = Date.now() + timeout
  do {
    const value = await read()
    if (predicate(value)) {
      return value
    }
    await delay(500)
  } while (Date.now() < until)
  throw new Error(`Timed out: ${label}`)
}
export function recorder(report) {
  return async (name, run) => {
    const start = Date.now()
    try {
      await run()
      report.push({ name, status: "passed", ms: Date.now() - start })
      process.stdout.write(`PASS ${name}\n`)
      return true
    } catch (error) {
      report.push({
        name,
        status: "failed",
        ms: Date.now() - start,
        error: error.message,
      })
      process.stdout.write(`FAIL ${name}: ${error.message}\n`)
      return false
    }
  }
}
export async function json(url, body, token) {
  localUrl(url)
  const response = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(180_000),
  })
  return { status: response.status, body: await response.json() }
}
