// Loaded only in disposable test processes. Refuse accidental external fetches.
const original = globalThis.fetch
const hosts = new Set(["localhost", "127.0.0.1", "[::1]"])
globalThis.fetch = (input, options) => {
  const url = new URL(
    typeof input === "string" || input instanceof URL ? input : input.url,
  )
  if (!hosts.has(url.hostname)) {
    throw new Error(`CI E2E blocked external fetch: ${url.hostname}`)
  }
  return original(input, { ...options, redirect: "error" })
}
