import { createServer } from "node:http"

// Low-memory HTTP host for the unchanged production feature routers. This does
// not exercise Next's proxy/session UI; the browser phase uses Next itself.
const { createOpenAPIHandler } = await import(
  "../../../apps/builder/src/lib/orpc/handlers.ts"
)
const { conversationIntelligencePublicRouter } = await import(
  "../../../apps/builder/src/features/conversation-intelligence/api/public.ts"
)
const { whatsappCallsPublicRouter } = await import(
  "../../../apps/builder/src/features/whatsapp-calls/api/public.ts"
)
const handler = createOpenAPIHandler(
  {
    conversationIntelligence: conversationIntelligencePublicRouter,
    whatsappCalls: whatsappCallsPublicRouter,
  },
  { title: "CI E2E", logLabel: "CI E2E" },
)
const server = createServer(async (req, res) => {
  if (req.url === "/api/health") {
    res.writeHead(200, { "content-type": "application/json" }).end("{}")
    return
  }
  try {
    const chunks = []
    for await (const chunk of req) {
      chunks.push(chunk)
    }
    const headers = new Headers()
    for (const [key, value] of Object.entries(req.headers)) {
      if (value !== undefined) {
        headers.set(key, Array.isArray(value) ? value.join(", ") : value)
      }
    }
    const url = new URL(req.url, process.env.NEXT_PUBLIC_BUILDER_URL).href
    const request = new Request(url, {
      method: req.method,
      headers,
      ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
    })
    const result = await handler.handle(request, {
      prefix: "/api",
      context: { headers, url },
    })
    const response =
      result.response ?? new Response("Not found", { status: 404 })
    res.writeHead(response.status, Object.fromEntries(response.headers))
    res.end(Buffer.from(await response.arrayBuffer()))
  } catch (error) {
    process.stderr.write(`${error.stack}\n`)
    res
      .writeHead(500, { "content-type": "application/json" })
      .end(
        JSON.stringify({ error: "Test HTTP host failed; see api-server.log" }),
      )
  }
})
server.listen(Number(process.env.CI_BUILDER_PORT), "127.0.0.1")
