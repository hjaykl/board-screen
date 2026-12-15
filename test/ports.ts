// A port for a test's own server (DEV-12709).

/** A port on 127.0.0.1 nothing listens on just now. */
export function freePort(): number {
  const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
  const port = s.port!
  s.stop(true)
  return port
}
