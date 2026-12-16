// This machine's own board (DEV-12709): its callers file, its settings, the server's auth and grants,
// that it listens on 127.0.0.1 only, and bin/board-server's start, stop and restart as processes.

import {
  afterAll,
  afterEach,
  describe,
  expect,
  test,
} from "bun:test"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import {
  networkInterfaces,
  tmpdir,
} from "node:os"
import { join } from "node:path"
import { board } from "@vercel/board"
import {
  boardServer,
  serveBoard,
} from "../src/server/board"
import {
  ensureCallers,
  readCallers,
  secretsToNames,
} from "../src/server/callers"
import {
  localAddress,
  parseSettings,
  readSettings,
} from "../src/server/settings"
import { startWait } from "../src/server-main"
import { freePort } from "./ports"

const dirs: string[] = []
const fresh = () => {
  const d = mkdtempSync(join(tmpdir(), "board-server-"))
  dirs.push(d)
  return d
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

const JACOB = "j".repeat(43)
const AGENT = "a".repeat(43)

describe("the callers file", () => {
  test("gives each caller it lacks a secret of its own, only for this user, and keeps the ones it has", () => {
    const path = join(fresh(), "vb/callers.env")
    expect(ensureCallers(path, ["jacob", "agent"])).toEqual(["jacob", "agent"])
    const first = readCallers(path)
    expect(first.get("jacob")!.length).toBeGreaterThanOrEqual(32)
    expect(first.get("jacob")).not.toBe(first.get("agent"))
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(ensureCallers(path, ["jacob", "agent"])).toEqual([])
    expect(readCallers(path)).toEqual(first)
    writeFileSync(path, `lab=${"x".repeat(40)}`, { mode: 0o644 }) // another board's, no newline at the end
    expect(ensureCallers(path, ["lab", "jacob"])).toEqual(["jacob"])
    expect(readCallers(path).get("lab")).toBe("x".repeat(40))
    expect(statSync(path).mode & 0o777).toBe(0o600)
  })

  test("refuses a short secret, or two callers with one", () => {
    expect(() => secretsToNames(new Map([["jacob", "short"]]))).toThrow("too short")
    expect(() => secretsToNames(new Map([["jacob", JACOB], ["agent", JACOB]]))).toThrow("the same secret")
  })
})

describe("the settings", () => {
  test("are read as bin/board-screen reads them: the last of a key wins, ~ is home, callers.env beside", () => {
    expect(parseSettings("# x\nme=a\nme=b\nboard_url=http://x")).toEqual({ me: "b", board_url: "http://x" })
    const dir = fresh()
    writeFileSync(join(dir, "settings"), "board_url=http://127.0.0.1:4180/api/board\nme=jacob\ncallers_file=/c.env\nboard_server=/b\n")
    expect(readSettings(join(dir, "settings"))).toEqual({ url: "http://127.0.0.1:4180/api/board", me: "jacob", worker: null, callers: "/c.env", server: "/b" })
    // Without the line it's ~/.config/vb/callers.env, as bin/board-screen has it, which a test never reaches.
    writeFileSync(join(dir, "settings"), "board_url=http://127.0.0.1:4180/api/board\n")
    expect(() => readSettings(join(dir, "settings"))).toThrow("a test asked for")
    expect(readSettings(join(dir, "none"))).toBeNull()
  })

  test("a local board's address is on this machine, over http, with a port", () => {
    expect(localAddress("http://127.0.0.1:4180/api/board")).toEqual({ port: 4180, path: "/api/board" })
    expect(localAddress("http://localhost:4180/api/board")?.port).toBe(4180)
    expect(localAddress("https://vb-api.example.dev/api/board")).toBeNull()
    expect(localAddress("http://10.0.0.2:4180/api/board")).toBeNull()
    expect(localAddress("http://127.0.0.1/api/board")).toBeNull()
  })
})

describe("the server", () => {
  const callers = new Map([["jacob", JACOB], ["agent", AGENT]])
  const serve = (dir: string, port = freePort()) => serveBoard({ dir, url: `http://127.0.0.1:${port}/api/board`, callers, owner: "jacob", port })
  // A handle reads BOARD_URL and BOARD_TOKEN when it calls, so the caller is whoever was set last;
  // they go back to test/preload.ts's after each test.
  const was = { BOARD_URL: process.env.BOARD_URL!, BOARD_TOKEN: process.env.BOARD_TOKEN! }
  afterEach(() => void Object.assign(process.env, was))
  const as = (url: string, secret: string) => (Object.assign(process.env, { BOARD_URL: url, BOARD_TOKEN: secret }), board())

  test("asks every request for a caller's secret: none and an unknown one are refused", async () => {
    const s = await serve(fresh())
    try {
      const url = `http://127.0.0.1:${s.port}/api/board`
      expect((await fetch(`${url}/channels`)).status).toBe(401)
      expect((await fetch(`${url}/channels`, { headers: { authorization: `Bearer ${"x".repeat(43)}` } })).status).toBe(401)
      expect((await fetch(`${url}/channels`, { headers: { authorization: `Bearer ${JACOB}` } })).status).toBe(200)
      expect(await (await fetch(`http://127.0.0.1:${s.port}/healthz`)).text()).toContain("ok")
    } finally {
      await s.stop()
    }
  })

  test("its owner may do everything; another caller may only read", async () => {
    const s = await serve(fresh())
    try {
      const url = `http://127.0.0.1:${s.port}/api/board`
      const jacob = as(url, JACOB)
      await jacob.post("dev", "hello")
      expect((await jacob.grants()).length).toBe(2)
      const agent = as(url, AGENT)
      expect((await agent.channel("dev").messages()).messages.map((m) => [m.text, m.author?.handle])).toEqual([["hello", "jacob"]])
      await expect(agent.post("dev", "mine")).rejects.toThrow("can't post")
      await expect(agent.grants()).rejects.toThrow("manage")
    } finally {
      await s.stop()
    }
  })

  test("listens on 127.0.0.1 only: not on this machine's other addresses", async () => {
    const s = await serve(fresh())
    try {
      expect(s.hostname).toBe("127.0.0.1")
      const others = Object.values(networkInterfaces()).flat().filter((a) => a && !a.internal && a.family === "IPv4").map((a) => a!.address)
      for (const ip of others) await expect(fetch(`http://${ip}:${s.port}/healthz`, { signal: AbortSignal.timeout(2000) })).rejects.toThrow()
    } finally {
      await s.stop()
    }
  })

  test("keeps the board across a restart, with its grants as they were, and a second one on the port fails", async () => {
    const dir = fresh()
    const port = freePort()
    const url = `http://127.0.0.1:${port}/api/board`
    const s = await serve(dir, port)
    await expect(serve(fresh(), port)).rejects.toThrow()
    await as(url, JACOB).post("dev", "kept")
    const g = (await s.team.grants()).find((x) => x.principals.some((p) => "userId" in p && p.userId === "agent"))!
    await s.team.updateGrant(g.id, { can: { "*": ["read", "react"] } })
    await s.stop()
    const again = await serve(dir, port)
    try {
      expect((await as(url, JACOB).channel("dev").messages()).messages.map((m) => m.text)).toEqual(["kept"])
      const grants = await again.team.grants()
      expect(grants.length).toBe(2) // none added, the defaults still gone
      expect(grants.find((x) => x.id === g.id)?.can).toEqual({ "*": ["read", "react"] })
    } finally {
      await again.stop()
    }
  })

  test("a wide-open grant added on purpose outlives a restart; a start stopped before the defaults went finishes them (DEV-12867)", async () => {
    const dir = fresh()
    const port = freePort()
    // A first start stopped after the callers' grants, before the defaults went.
    const half = boardServer({ dir, url: `http://127.0.0.1:${port}/api/board`, callers, owner: "jacob" })
    for (const name of ["jacob", "agent"]) await half.team.createGrant({ principals: [{ kind: "user", userId: name }], can: name === "jacob" ? { "*": "all" } : { "*": ["read"] } })
    expect((await half.team.grants()).length).toBe(5)
    await half.close()
    const s = await serve(dir, port)
    expect((await s.team.grants()).map((g) => g.principals[0]!.kind)).toEqual(["user", "user"])
    const mine = (await s.team.createGrant({ principals: [{ kind: "all-users" }], can: { "*": ["read"] } })).grant
    await s.stop()
    const again = await serve(dir, port)
    try {
      expect((await again.team.grants()).map((g) => g.id)).toContain(mine.id)
    } finally {
      await again.stop()
    }
  })
})

describe("bin/board-server", () => {
  const BIN = join(import.meta.dir, "../bin/board-server")
  function machine() {
    const dir = fresh()
    const port = freePort()
    writeFileSync(join(dir, "settings"), `board_url=http://127.0.0.1:${port}/api/board\nme=jacob\ncallers_file=${dir}/callers.env\nboard_server=${dir}/board\n`)
    ensureCallers(join(dir, "callers.env"), ["jacob"])
    const run = async (...args: string[]) => {
      // start waits 45 s, not 15, for a server that a loaded machine brings up slowly (DEV-15687).
      const p = Bun.spawn([BIN, ...args], { env: { ...process.env, VB_SETTINGS: join(dir, "settings"), BOARD_SERVER_WAIT: "45" }, stdout: "pipe", stderr: "pipe" })
      const [out, err] = [await new Response(p.stdout).text(), await new Response(p.stderr).text()]
      return { code: await p.exited, out: out + err }
    }
    return { dir, port, run }
  }

  test("starts once, in the background, stops, and says so; status follows", async () => {
    const m = machine()
    try {
      expect((await m.run("status")).code).toBe(1)
      const [a, b] = await Promise.all([m.run("start"), m.run("start")]) // two starters at once: one server
      expect([a, b]).toMatchObject([{ code: 0 }, { code: 0 }]) // a failure prints what start said
      expect((await m.run("start")).out).toContain("running at")
      const st = await m.run("status")
      expect(st.code).toBe(0)
      expect(st.out).toContain(`kept in ${m.dir}/board`)
      const pid = Number(readFileSync(join(m.dir, "board/server.pid"), "utf8"))
      expect(Bun.spawnSync(["pgrep", "-f", `${m.dir}`]).stdout.toString().trim()).toBe("") // its command line names no folder or secret
      const stop = await m.run("stop")
      expect(stop.out).toContain(`stopped (process ${pid})`)
      expect((await m.run("status")).code).toBe(1)
      expect(existsSync(join(m.dir, "board/server.pid"))).toBe(false)
      expect((await m.run("stop")).out).toContain("not running")
    } finally {
      await m.run("stop")
    }
  }, 120000) // its starts may each wait 45 s

  test("stops and restarts a server whose supervisor was killed with KILL, by its group or by its port (DEV-12867)", async () => {
    const m = machine()
    const healthz = async () => (await fetch(`http://127.0.0.1:${m.port}/healthz`).then((r) => r.ok, () => false))
    const killSupervisor = async () => {
      const sup = Number(readFileSync(join(m.dir, "board/server.pid"), "utf8"))
      process.kill(sup, "SIGKILL")
      while (Bun.spawnSync(["ps", "-p", String(sup)]).exitCode === 0) await Bun.sleep(50)
      expect(await healthz()).toBe(true) // its server runs on, orphaned
    }
    try {
      expect(await m.run("start")).toMatchObject({ code: 0 })
      await killSupervisor()
      const r = await m.run("restart")
      expect(r).toMatchObject({ code: 0 })
      expect(r.out).toContain("stopped (the server its supervisor left, process ")
      expect(r.out).toContain("started at")
      // Without the pid file it is found by what listens on the port.
      await killSupervisor()
      rmSync(join(m.dir, "board/server.pid"))
      const s = await m.run("stop")
      expect(s.out).toContain("stopped (the server its supervisor left, process ")
      expect(await healthz()).toBe(false)
      expect((await m.run("stop")).out).toContain("not running")
    } finally {
      await m.run("stop")
    }
  }, 120000) // its starts may each wait 45 s

  test("leaves alone another folder's board on its port: stop and restart refuse, naming its process (DEV-12867)", async () => {
    const a = machine()
    const b = machine()
    // b's settings name a's port, as a scratch board started without --port would.
    writeFileSync(join(b.dir, "settings"), `board_url=http://127.0.0.1:${a.port}/api/board\nme=jacob\ncallers_file=${b.dir}/callers.env\nboard_server=${b.dir}/board\n`)
    const healthz = async () => (await fetch(`http://127.0.0.1:${a.port}/healthz`).then((r) => r.ok, () => false))
    try {
      expect(await a.run("start")).toMatchObject({ code: 0 })
      const supA = Number(readFileSync(join(a.dir, "board/server.pid"), "utf8"))
      for (const cmd of ["stop", "restart"]) {
        const r = await b.run(cmd)
        expect(r.code).toBe(1)
        expect(r.out).toMatch(/but it isn't a server of .*: stop it by hand/)
        expect(r.out).toMatch(/\(process \d+\)/)
        expect(await healthz()).toBe(true)
      }
      expect(Bun.spawnSync(["ps", "-p", String(supA)]).exitCode).toBe(0) // a's supervisor runs on
      expect(existsSync(join(b.dir, "board/local.db"))).toBe(false) // and b made no board
    } finally {
      await a.run("stop")
      await b.run("stop")
    }
  }, 120000) // its starts may each wait 45 s

  test("start waits 15 s for the board, or BOARD_SERVER_WAIT seconds (DEV-15687)", () => {
    expect(startWait({})).toBe(15000)
    expect(startWait({ BOARD_SERVER_WAIT: "45" })).toBe(45000)
    expect(startWait({ BOARD_SERVER_WAIT: "soon" })).toBe(15000)
    expect(startWait({ BOARD_SERVER_WAIT: "0" })).toBe(15000)
  })

  test("says why when the settings keep no board here", async () => {
    const m = machine()
    writeFileSync(join(m.dir, "settings"), "board_url=https://vb-api.example.dev/api/board\nme=jacob\ncallers_file=/none\n")
    const r = await m.run("start")
    expect(r.code).toBe(1)
    expect(r.out).toContain("has no board_server line")
  })
})
