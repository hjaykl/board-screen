// A board kept on this machine (DEV-12709): the work laptop can't reach the lab's board, so it keeps
// its own. It is @vercel/board's own pieces, as the lab's vb is: `board()` over `local()` (SQLite in
// one folder), with a verifier that knows the callers file's secrets. Only what vb adds for Gitea is
// left out. It listens on 127.0.0.1 only, so nothing off this machine reaches it.

import {
  board,
  type CallerRequest,
  HttpError,
} from "@vercel/board"
import { local } from "@vercel/board/backend-local"
import { secretsToNames } from "./callers"

/** Every caller's principal: `callers:user:<name>`, a scheme no sync registers, so it can't be taken
 *  for a platform's user. */
export const principalOf = (name: string) => `callers:user:${name}`

/** The grants a new board starts with that let in whole groups (every person, every project, every
 *  app): the owner's own grant replaces them, so a caller is only what its grant says. Only the
 *  board's own, never written (`at` null), go: one Jacob adds or changes later stays (DEV-12867). */
const WIDE_OPEN = new Set(["all-users", "all-projects", "all-apps"])

export type BoardServerOptions = {
  /** Where the board is kept: one SQLite file, local.db, and its attachments beside it. */
  dir: string
  /** The board's address, which it says in discovery: `http://127.0.0.1:<port>/api/board`. */
  url: string
  /** Each caller's secret, by name (src/server/callers.ts). */
  callers: Map<string, string>
  /** The caller who may do everything (the settings' `me`): every other caller may only read. */
  owner: string
}

/** The board and its verifier, not yet listening: `fetch` answers a request, `start()` sets the
 *  grants (before anyone is let in), `close()` closes the board's file. */
export function boardServer(o: BoardServerOptions) {
  const names = secretsToNames(o.callers)
  if (![...names.values()].includes(o.owner)) throw new Error(`the callers file has no ${o.owner}, the board's owner`)
  const path = new URL(o.url).pathname.replace(/\/$/, "")

  /** Who a request is, by the secret it sends: null with none (the board then lets it in nowhere),
   *  401 with one it doesn't know. */
  const authenticate = (request: CallerRequest) => {
    if (request.credential === null) return null
    const name = names.get(request.credential)
    if (!name) throw new HttpError(401, "unauthorized", "this board doesn't know that secret")
    return { id: principalOf(name), kind: "person" as const, handle: name }
  }

  const backend = local({ dir: o.dir })
  const team = board({ backend, url: o.url, basePath: path, authenticate })

  /** Each caller without a grant gets one (the owner everything, the rest read), then the wide-open
   *  grants the board started with go, untouched ones only. A grant already there is left alone, so
   *  one made or changed with `vb grants` outlives a restart, a wide-open one too (DEV-12867). The
   *  owner's comes first, so the board is never left with nobody to manage it. A start stopped
   *  between the two finishes on the next, since a starting grant is known by itself, not by whether
   *  the callers have theirs yet. */
  async function start() {
    const before = await team.grants()
    const named = new Set(before.flatMap((g) => g.principals.flatMap((p) => ("userId" in p && p.userId ? [p.userId] : []))))
    const callers = [o.owner, ...[...names.values()].filter((n) => n !== o.owner)]
    for (const name of callers) {
      if (named.has(name)) continue
      await team.createGrant({ principals: [{ kind: "user", userId: name }], can: name === o.owner ? { "*": "all" } : { "*": ["read"] } })
    }
    for (const g of before) if (g.at === null && g.principals.some((p) => WIDE_OPEN.has(p.kind))) await team.revokeGrant(g.id, { lockMeOut: true })
  }

  /** The board, and `/healthz` before it: what `board-server start` waits for. */
  const fetch = (request: Request) => (new URL(request.url).pathname === "/healthz" ? new Response(HEALTHY) : team.fetch(request))

  return { team, fetch, start, close: () => backend.close() }
}

/** What `/healthz` answers, so a starter can tell this server from something else on the port. */
export const HEALTHY = "board-screen board: ok\n"

/** Listens on 127.0.0.1:`port` (0: any free port), after setting the grants. The live feed is a
 *  stream the board closes itself every few minutes, so Bun's idle timeout (10 s) is off. Throws when
 *  the port is taken: that is how a second server on one board stops. */
export async function serveBoard(o: BoardServerOptions & { port: number }) {
  const b = boardServer(o)
  await b.start()
  const server = Bun.serve({ hostname: "127.0.0.1", port: o.port, idleTimeout: 0, fetch: b.fetch })
  return {
    port: server.port!,
    hostname: server.hostname,
    team: b.team,
    stop: async () => {
      await server.stop(true)
      await b.close()
    },
  }
}
