import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { setTimeout as delay } from "node:timers/promises"

// An actual HTTP compatible-provider adapter. No call can leave this process.
export function startProvider(port, controlToken) {
  const calls = []
  let failure = false
  let latency = 0
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) {
      chunks.push(chunk)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}")
    res.setHeader("content-type", "application/json")
    if (req.url === "/control") {
      if (req.headers.authorization !== `Bearer ${controlToken}`) {
        res.writeHead(403).end("{}")
        return
      }
      if ("failure" in body) {
        failure = body.failure
      }
      if ("latency" in body) {
        latency = body.latency
      }
      res.end(JSON.stringify({ calls }))
      return
    }
    if (!req.url?.endsWith("/chat/completions")) {
      res.writeHead(404).end("{}")
      return
    }
    const prompt = JSON.stringify(body.messages)
    const isCall = prompt.includes("Summarize a support call")
    calls.push({
      model: body.model,
      kind: isCall ? "call" : "chat",
      at: Date.now(),
    })
    await delay(latency)
    if (failure === "all" || (failure && body.model === "ci-first")) {
      res
        .writeHead(503)
        .end(JSON.stringify({ error: { message: "Fixture failure" } }))
      return
    }
    const output = isCall
      ? {
          summary: "CI E2E call: delivery follow-up.",
          keyPoints: ["Customer asked about delivery"],
          actionItems: ["Check delivery status"],
        }
      : {
          title: "CI E2E delivery",
          summary: "CI E2E summary: customer requests delivery support.",
          outcome: "WAITING_BUSINESS",
          priority: "HIGH",
          nextAction: "Check delivery status.",
          refs: ["m1"],
          details: {
            issues: [
              {
                key: "delivery",
                businessKey: "E2E-1",
                intent: "delivery",
                title: "CI E2E delivery issue",
                outcome: "WAITING_BUSINESS",
                priority: "HIGH",
                refs: ["m1"],
              },
            ],
            commitments: [
              {
                key: "delivery-followup",
                issueKey: "delivery",
                description: "CI E2E delivery follow-up",
                responsibleParty: "Support",
                dueAt: null,
                refs: ["m1"],
              },
              {
                key: "standalone-call",
                issueKey: null,
                description: "CI E2E callback",
                responsibleParty: "Support",
                dueAt: null,
                refs: ["m1"],
              },
            ],
            sentiment: "NEUTRAL",
            topics: ["delivery"],
            findings: [
              {
                code: "delivery_pending",
                title: "Unresolved delivery request",
                priority: "MEDIUM",
                reason: "The order has not arrived.",
                suggestedAction: "Follow up on the missing order.",
                status: "OPEN",
                refs: ["m1"],
              },
            ],
            improvements: [
              { suggestion: "Explain the next delivery step.", refs: ["m1"] },
            ],
            evaluations: [],
          },
          intents: [
            {
              label: "Delivery support",
              description: "Customer needs delivery details.",
              outcome: "WAITING_BUSINESS",
              refs: ["m1"],
            },
          ],
        }
    if (!isCall && prompt.includes("CI_MULTI_ISSUE")) {
      const base = output.details.issues[0]
      output.details.issues.push(
        {
          ...base,
          key: "uncertain",
          priority: "URGENT",
          businessKey: null,
          title: "Unidentified delivery",
        },
        {
          ...base,
          key: "separate",
          priority: "LOW",
          businessKey: "E2E-3",
          title: "Separate order",
        },
      )
    }
    res.end(
      JSON.stringify({
        id: randomUUID(),
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: body.model,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: JSON.stringify(output) },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
      }),
    )
  })
  return new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () => resolve(server)),
  )
}
