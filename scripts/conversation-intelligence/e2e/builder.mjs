import { createServer } from "node:http"
import { createRequire } from "node:module"
import { resolve } from "node:path"

const root = resolve(import.meta.dirname, "../../..")
const dir = resolve(root, "apps/builder")
const require = createRequire(resolve(dir, "package.json"))
const next = require("next")
const loadConfig = require("next/dist/server/config").default
const { PHASE_DEVELOPMENT_SERVER } = require("next/constants")
const conf = await loadConfig(PHASE_DEVELOPMENT_SERVER, dir)
// Separate compile/cache/lock directory; never replace another developer's dev build.
conf.distDir = ".next/ci-phase12-e2e"
conf.experimental.cpus = 1
conf.experimental.turbopackMemoryEviction = "full"
const port = Number(process.env.CI_BUILDER_PORT)
const app = next({
  dev: true,
  turbopack: true,
  dir,
  conf,
  hostname: "localhost",
  port,
})
await app.prepare()
createServer(app.getRequestHandler()).listen(port, "127.0.0.1")
