import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import {
  chmodSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:net"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { runApi } from "./api.mjs"
import { cases, json, poll } from "./common.mjs"
import { runPhase345 } from "./phase345.mjs"
import { startProvider } from "./provider.mjs"
import { runUi } from "./ui.mjs"

const args = process.argv.slice(2)
if (args.includes("--help") || args.includes("--list")) {
  process.stdout.write(
    `Usage: bash scripts/conversation-intelligence/e2e/run.sh [--api-only] --approve-disposable-migrations | --preflight\nDisposable Docker PostgreSQL/Redis, production routers/worker, fake AI HTTP adapter.\nNeeds Docker, pnpm and systemd user scopes. Full mode also needs installed Chromium.\nNo existing DATABASE_URL, Redis, tokens or paid keys are accepted.\n\n${cases.map((x) => `- ${x}`).join("\n")}\n`,
  )
  process.exit(0)
}
assert(
  args.every((a) =>
    ["--api-only", "--preflight", "--approve-disposable-migrations"].includes(
      a,
    ),
  ),
  "Unknown argument; use --help",
)
if (args.includes("--preflight")) {
  const checks = []
  for (const [cmd, argv] of [
    ["node", ["--version"]],
    ["pnpm", ["--version"]],
    ["docker", ["info", "--format", "{{.ServerVersion}}"]],
  ]) {
    try {
      execFileSync(cmd, argv, { stdio: "pipe" })
      checks.push({ name: cmd, status: "passed" })
    } catch {
      checks.push({ name: cmd, status: "blocked" })
    }
  }
  process.stdout.write(
    `${JSON.stringify(
      {
        mode: "read-only preflight",
        checks,
        runtime: "not-run",
        reason:
          "Migration approval required by AGENTS.md. No databases or containers created.",
      },
      null,
      2,
    )}\n`,
  )
  process.exit(checks.some((check) => check.status === "blocked") ? 1 : 0)
}
assert(
  args.includes("--approve-disposable-migrations"),
  "AGENTS.md requires explicit migration approval, even for disposable E2E. Use --preflight until approval is available.",
)
assert.equal(
  process.env.CI_E2E_LIMITED,
  "1",
  "Use run.sh to enforce the configured memory limit",
)
const memoryGB = Number(process.env.CI_E2E_MEMORY_GB)
const builderHeapMB = Number(process.env.CI_E2E_BUILDER_HEAP_MB)
assert(Number.isInteger(memoryGB) && memoryGB >= 4 && memoryGB <= 12)
assert(
  Number.isInteger(builderHeapMB) &&
    builderHeapMB >= 1536 &&
    builderHeapMB <= memoryGB * 512,
)
const here = import.meta.dirname,
  root = resolve(here, "../../.."),
  builder = join(root, "apps/builder")
const stamp = new Date().toISOString().replaceAll(":", "-")
const dir = join(root, "test-results/conversation-intelligence", stamp)
mkdirSync(dir, { recursive: true, mode: 0o700 })
chmodSync(dir, 0o700)
const secret = () => randomBytes(32).toString("hex")
const database = `chatbotx_it_ci_${randomBytes(6).toString("hex")}`
const children = [],
  containers = [],
  results = []
let mock,
  stage = "preflight",
  failed = false
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR,
  NODE_OPTIONS: "--max-old-space-size=1536",
  NODE_ENV: "development",
  CONVERSATION_INTELLIGENCE_ISSUES: "true",
  GOMAXPROCS: "2",
  RAYON_NUM_THREADS: "2",
  NEXT_TELEMETRY_DISABLED: "1",
  __NEXT_PROCESSED_ENV: "true",
  NEXT_PUBLIC_EDITION: "community",
  FORCE_PUBLIC_HTTPS: "false",
  E2E_THROWAWAY_DATABASE: database,
  DATABASE_DEBUG: "false",
  LOG_LEVEL: "error",
  BETTER_AUTH_SECRET: secret(),
  ENCRYPTION_KEY: secret(),
  REALTIME_BROADCAST_SECRET: secret(),
  REALTIME_HOST: "127.0.0.1",
  SMTP_SERVER: "smtp://127.0.0.1:1",
  SMTP_FROM: "e2e@example.test",
  S3_REGION: "us-east-1",
  S3_ENDPOINT: "http://127.0.0.1:1",
  S3_ACCESS_KEY_ID: "local-only",
  S3_SECRET_ACCESS_KEY: secret(),
  S3_BUCKET: "ci-e2e",
  NEXT_PUBLIC_STORAGE_URL: "http://127.0.0.1:1/assets",
  JAVASCRIPT_EXECUTOR_URL: "http://127.0.0.1:1",
  JAVASCRIPT_EXECUTOR_TOKEN: secret(),
  CI_CONTROL_TOKEN: secret(),
  CI_FIXTURE_FILE: join(dir, "fixture.json"),
}
async function port() {
  const server = createServer()
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const n = server.address().port
  await new Promise((r) => server.close(r))
  return String(n)
}
function docker(args, input) {
  return execFileSync("docker", args, {
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  }).trim()
}
function container(image, portNumber, memory, vars = {}) {
  const id = execFileSync(
    "docker",
    [
      "run",
      "--rm",
      "-d",
      `--memory=${memory}m`,
      `--memory-swap=${memory}m`,
      "--cpus=1",
      "--label",
      "chatbotx.ci-e2e=true",
      "-p",
      `127.0.0.1::${portNumber}`,
      ...Object.keys(vars).flatMap((k) => ["-e", k]),
      image,
    ],
    { env: { ...process.env, ...vars }, encoding: "utf8" },
  ).trim()
  containers.push(id)
  return docker(["port", id, `${portNumber}/tcp`])
}
function start(name, cmd, args, cwd = root, extra = {}) {
  const fd = openSync(join(dir, `${name}.log`), "a", 0o600)
  const child = spawn(cmd, args, {
    cwd,
    env: { ...env, ...extra },
    stdio: ["ignore", fd, fd],
    detached: true,
  })
  closeSync(fd)
  children.push(child)
  return child
}
async function run(name, cmd, args, cwd = root) {
  const child = start(name, cmd, args, cwd)
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject)
    child.once("exit", resolve)
  })
  assert.equal(code, 0, `${name} failed; see ${name}.log`)
}
async function cleanup() {
  for (const child of children.toReversed()) {
    try {
      process.kill(-child.pid, "SIGTERM")
    } catch {
      /* Child/container may already be gone. */
    }
  }
  await delay(1000)
  for (const child of children.toReversed()) {
    try {
      process.kill(-child.pid, "SIGKILL")
    } catch {
      /* Child/container may already be gone. */
    }
  }
  if (mock) {
    await new Promise((r) => mock.close(r))
  }
  for (const id of containers.toReversed()) {
    try {
      docker(["rm", "-f", id])
    } catch {
      /* Child/container may already be gone. */
    }
  }
  rmSync(env.CI_FIXTURE_FILE, { force: true })
}
let stopping = false
function writeReport() {
  const report = {
    date: new Date().toISOString(),
    scope:
      "Phase 1–5 local API/worker/browser; fixture ingress, real BullMQ and SQL; fake HTTP model",
    limits: {
      nodeMemory: `${memoryGB}G`,
      builderHeapMB,
      postgresMemory: "448M",
      redisMemory: "96M",
      swap: 0,
      concurrentRunners: 1,
    },
    results,
    limitations: [
      "Message transport is fixture post-persist ingress, not a real channel webhook.",
      "Idle dueAt is inspected, then advanced only in the throwaway DB.",
      "Compatible provider usage is simulated. This runner does not certify AI Platform credits or every BYOK vendor.",
      "Only the five CI migrations are replayed; full historical migration chain is not certified.",
      "API phase mounts production feature routers in a local HTTP host; Next proxy/session UI is exercised only by the separate browser phase.",
    ],
  }
  writeFileSync(join(dir, "report.json"), JSON.stringify(report, null, 2))
  process.stdout.write(`Report: ${join(dir, "report.json")}\n`)
}
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    if (stopping) {
      return
    }
    stopping = true
    results.push({
      name: stage,
      status: "blocked",
      error: `Interrupted by ${signal}; inspect the systemd scope for resource limits`,
    })
    writeReport()
    await cleanup()
    process.exit(130)
  })
}
try {
  docker(["info", "--format", "{{.ServerVersion}}"])
  // Inspect local images: do not download a different image implicitly.
  for (const image of ["pgvector/pgvector:0.8.7-pg16", "redis:7-alpine"]) {
    docker(["image", "inspect", image, "--format", "{{.Id}}"])
  }
  const password = secret()
  const pg = container("pgvector/pgvector:0.8.7-pg16", 5432, 448, {
    POSTGRES_USER: "chatbotx",
    POSTGRES_PASSWORD: password,
    POSTGRES_DB: database,
  })
  const redis = container("redis:7-alpine", 6379, 96)
  env.DATABASE_URL = `postgresql://chatbotx:${password}@${pg}/${database}`
  env.REDIS_URL = `redis://${redis}`
  await poll(
    () => {
      try {
        return docker([
          "exec",
          containers[0],
          "pg_isready",
          "-U",
          "chatbotx",
          "-d",
          database,
        ])
      } catch {
        return ""
      }
    },
    (x) => x.includes("accepting"),
    "test PostgreSQL",
    30_000,
  )
  stage = "schema and migrations"
  process.stdout.write("Starting schema and migrations\n")
  await run(
    "schema",
    "pnpm",
    ["exec", "drizzle-kit", "export"],
    join(root, "packages/database"),
  )
  const exportLog = readFileSync(join(dir, "schema.log"), "utf8")
  const first = exportLog.search(/CREATE (TYPE|TABLE|SCHEMA)/)
  assert(first >= 0, "Schema export did not return SQL")
  const exported = exportLog.slice(first)
  const psql = (sql) =>
    docker(
      [
        "exec",
        "-i",
        containers[0],
        "psql",
        "-Xq",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "chatbotx",
        "-d",
        database,
      ],
      sql,
    )
  psql(
    `CREATE EXTENSION vector;CREATE EXTENSION pg_trgm;CREATE EXTENSION unaccent; CREATE FUNCTION public.contact_search_fold(text) RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT lower(public.unaccent('public.unaccent'::regdictionary,$1)) $$;\n${exported}`,
  )
  // Reconstruct an EMPTY pre-CI baseline, then execute the actual five migration files.
  // This validates CI migrations, not the repository's entire historical migration chain.
  psql(
    'DROP TABLE "CustomerIssueEvent", "CustomerCommitment", "CustomerIssueOccurrence", "CustomerIssue", "ConversationAnalysis", "ConversationEpisode", "ConversationIntelligenceSetting"; DROP TYPE "customerIssueState", "customerIssueOutcome", "customerIssuePriority", "customerCommitmentState", "customerIssueEventType", "conversationIntelligenceReason", "conversationIntelligenceJobState", "conversationIntelligenceReasoning"; ALTER TABLE "WhatsappCall" DROP COLUMN "aiSummaryGeneration";',
  )
  for (const folder of [
    "20261227154857_conversation_intelligence",
    "20261227160853_conversation_intelligence_recovery",
    "20261227161323_call_intelligence_generation",
    "20261228114701_customer_issues_commitments",
    "20261228121238_customer_issue_checks",
  ]) {
    psql(
      readFileSync(
        join(root, "packages/database/drizzle", folder, "migration.sql"),
        "utf8",
      ),
    )
  }
  psql(
    `CREATE TABLE IF NOT EXISTS "_shard_meta" (key text PRIMARY KEY,value text NOT NULL,"updatedAt" timestamptz DEFAULT now() NOT NULL);INSERT INTO "Tenant"(id) VALUES(1);`,
  )
  results.push({
    name: "five CI migrations applied on empty disposable baseline",
    status: "passed",
  })
  env.CI_CONTROL_PORT = await port()
  env.CI_CONTROL_URL = `http://127.0.0.1:${env.CI_CONTROL_PORT}`
  env.CI_BUILDER_PORT = await port()
  env.NEXT_PUBLIC_BUILDER_URL = `http://localhost:${env.CI_BUILDER_PORT}`
  env.NEXT_PUBLIC_BROKER_URL = env.NEXT_PUBLIC_BUILDER_URL
  env.BETTER_AUTH_URL = env.NEXT_PUBLIC_BUILDER_URL
  const mockPort = await port()
  env.CI_MOCK_URL = `http://127.0.0.1:${mockPort}`
  mock = await startProvider(Number(mockPort), env.CI_CONTROL_TOKEN)
  stage = "business integration"
  process.stdout.write("Starting business integration\n")
  const suite = "business-integration"
  try {
    await run(suite, "pnpm", [
      "--filter",
      "@chatbotx.io/business",
      "exec",
      "vitest",
      "run",
      "conversation-intelligence-db.test.ts",
      "--maxWorkers=1",
    ])
    const log = readFileSync(join(dir, `${suite}.log`), "utf8")
    assert(
      !log.includes("skipped") && log.includes("passed"),
      "Expected the DB suite to run",
    )
    results.push({ name: stage, status: "passed" })
  } catch (error) {
    results.push({ name: stage, status: "failed", error: error.message })
  }
  stage = "fixture and worker"
  process.stdout.write("Starting fixture and worker\n")
  const fixtureProcess = start("fixture", process.execPath, [
    "--import",
    "tsx",
    "--import",
    join(here, "network-guard.mjs"),
    join(here, "fixture.mjs"),
  ])
  await poll(
    async () => {
      assert.equal(
        fixtureProcess.exitCode,
        null,
        "Fixture exited; see fixture.log",
      )
      try {
        return (
          await json(
            `${env.CI_CONTROL_URL}/health`,
            undefined,
            env.CI_CONTROL_TOKEN,
          )
        ).status
      } catch {
        return 0
      }
    },
    (s) => s === 200,
    "fixture worker readiness",
    90_000,
  )
  const f = JSON.parse(readFileSync(env.CI_FIXTURE_FILE, "utf8"))
  stage = "API HTTP host"
  process.stdout.write("Starting production API routers\n")
  const apiProcess = start(
    "api-server",
    process.execPath,
    [
      "--conditions=react-server",
      "--import",
      "tsx",
      "--import",
      join(here, "network-guard.mjs"),
      join(here, "api-server.mjs"),
    ],
    builder,
    { TSX_TSCONFIG_PATH: join(builder, "tsconfig.json") },
  )
  await poll(
    async () => {
      assert.equal(
        apiProcess.exitCode,
        null,
        "API host exited; see api-server.log",
      )
      try {
        return (
          await fetch(`${env.NEXT_PUBLIC_BUILDER_URL}/api/health`, {
            signal: AbortSignal.timeout(5000),
          })
        ).status
      } catch {
        return 0
      }
    },
    (s) => s === 200,
    "API HTTP host health",
    180_000,
  )
  stage = "API and worker E2E"
  process.stdout.write("Starting API and worker E2E\n")
  const helpers = await runApi(env, f, results)
  await runPhase345(helpers, results)
  if (args.includes("--api-only")) {
    results.push({
      name: "browser E2E",
      status: "not-run",
      reason: "--api-only requested",
    })
  } else {
    // Release the API host before compiling Next; never overlap two servers.
    process.kill(-apiProcess.pid, "SIGTERM")
    await new Promise((resolve) => apiProcess.once("exit", resolve))
    stage = "realtime for browser E2E"
    const realtimePort = await port()
    env.REALTIME_PROXY_URL = `http://127.0.0.1:${realtimePort}`
    const realtime = start(
      "realtime",
      process.execPath,
      [
        "--import",
        "tsx",
        "--import",
        join(here, "network-guard.mjs"),
        "src/main.ts",
      ],
      join(root, "apps/realtime"),
      { PORT: String(realtimePort) },
    )
    await poll(
      async () => {
        assert.equal(
          realtime.exitCode,
          null,
          "Realtime exited; see realtime.log",
        )
        assert.equal(realtime.signalCode, null, "Realtime interrupted")
        try {
          const response = await fetch(`${env.REALTIME_PROXY_URL}/health`, {
            signal: AbortSignal.timeout(5000),
          })
          return response.ok
        } catch {
          return false
        }
      },
      Boolean,
      "Realtime readiness",
      30_000,
    )
    stage = "builder for browser E2E"
    process.stdout.write("Starting Next.js for browser E2E\n")
    const builderProcess = start(
      "builder",
      process.execPath,
      ["--import", join(here, "network-guard.mjs"), join(here, "builder.mjs")],
      builder,
      { NODE_OPTIONS: `--max-old-space-size=${builderHeapMB}` },
    )
    writeReport()
    await poll(
      async () => {
        assert.equal(
          builderProcess.exitCode,
          null,
          "Builder exited; see builder.log",
        )
        assert.equal(
          builderProcess.signalCode,
          null,
          "Builder killed; see systemd memory limit",
        )
        try {
          return (
            await fetch(`${env.NEXT_PUBLIC_BUILDER_URL}/api/health`, {
              signal: AbortSignal.timeout(5000),
            })
          ).status
        } catch {
          return 0
        }
      },
      (s) => s === 200,
      "Next.js readiness",
      300_000,
    )
    stage = "browser E2E"
    process.stdout.write("Starting browser E2E\n")
    await runUi(env, helpers, results, dir)
  }
} catch (error) {
  failed = true
  results.push({ name: stage, status: "blocked", error: error.message })
  process.stderr.write(`${stage}: ${error.message}\n`)
} finally {
  await cleanup()
  writeReport()
  process.exitCode =
    failed ||
    results.some((r) => r.status === "failed" || r.status === "blocked")
      ? 1
      : 0
}
