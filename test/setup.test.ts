// bin/board-setup (DEV-12709): a new machine's config, settings, secrets, server and first project, and
// a second run that changes nothing. The server is the real one, in this process, on a free port;
// what's missing is faked.

import {
  afterAll,
  describe,
  expect,
  test,
} from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { board } from "@vercel/board"
import {
  KIND,
  KINDS,
} from "../src/labels"
import { serveBoard } from "../src/server/board"
import { readCallers } from "../src/server/callers"
import { readSettings } from "../src/server/settings"
import {
  CONFIG_TEMPLATE,
  nodeProblem,
  setup,
  type SetupOptions,
} from "../src/setup"
import { freePort } from "./ports"

const dirs: string[] = []
const stops: (() => Promise<void>)[] = []
afterAll(async () => {
  for (const s of stops) await s()
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

function machine(): SetupOptions {
  const d = mkdtempSync(join(tmpdir(), "board-setup-"))
  dirs.push(d)
  return { config: join(d, "config.json"), settings: join(d, "vb/settings"), data: join(d, "board"), port: freePort(), me: "jacob" }
}

/** Setup's deps: nothing missing, unless said, and the real server, started once, as bin/board-server
 *  start is (it does nothing when the board answers). */
function deps(o: SetupOptions, missing: string[] = []) {
  let started = false
  const lines: string[] = []
  return {
    lines,
    starts: () => started,
    d: {
      missing: async () => missing,
      log: (l: string) => void lines.push(l),
      startServer: async () => {
        if (started) return
        const s = readSettings(o.settings)!
        const srv = await serveBoard({ dir: s.server!, url: s.url!, callers: readCallers(s.callers), owner: s.me!, port: o.port })
        stops.push(srv.stop)
        started = true
      },
    },
  }
}

const snapshot = (o: SetupOptions) => [o.config, o.settings, join(o.settings, "../callers.env")].map((p) => readFileSync(p, "utf8"))

describe("bin/board-setup", () => {
  test("makes a board on a new machine, and a second run changes nothing", async () => {
    const o = machine()
    const a = deps(o)
    const first = await setup(o, a.d)
    expect(first).toMatchObject({ ok: true, wrote: [o.config, o.settings], callers: ["jacob", "agent"], projects: ["dev/setup"], issues: 0 })
    expect(JSON.parse(readFileSync(o.config, "utf8"))).toEqual(CONFIG_TEMPLATE)
    const settings = readFileSync(o.settings, "utf8")
    expect(settings).toContain(`board_url=http://127.0.0.1:${o.port}/api/board`)
    expect(settings).toContain(`board_server=${o.data}`)
    expect(settings).toMatch(/^vb=.*\/node_modules\/\.bin\/vb$/m) // for the dotfiles' vb-as
    expect(settings).toContain(`callers_file=${join(o.settings, "../callers.env")}`) // bin/board-screen reads it there
    const secrets = readCallers(join(o.settings, "../callers.env"))
    for (const s of secrets.values()) {
      expect(settings).not.toContain(s)
      expect(a.lines.join("\n")).not.toContain(s) // never printed
    }
    expect(statSync(join(o.settings, "../callers.env")).mode & 0o777).toBe(0o600)

    const before = snapshot(o)
    const second = await setup(o, a.d)
    expect(second).toMatchObject({ ok: true, wrote: [], callers: [], projects: [] })
    expect(snapshot(o)).toEqual(before)
    Object.assign(process.env, { BOARD_URL: `http://127.0.0.1:${o.port}/api/board`, BOARD_TOKEN: secrets.get("jacob") })
    try {
      const { threads } = await board().threads({ channel: "dev", label: { [KIND]: KINDS.project } })
      expect(threads.map((t) => [t.message.text.split("\n")[0], t.message.labels])).toEqual([["Setup", { kind: "project", project: "setup" }]])
    } finally {
      Object.assign(process.env, { BOARD_URL: "http://127.0.0.1:9/api/board", BOARD_TOKEN: "test" })
    }
  })

  test("keeps a config of its own, and makes each of its teams' first project", async () => {
    const o = machine()
    writeFileSync(o.config, JSON.stringify({ ...CONFIG_TEMPLATE, teams: [{ channel: "dev", key: "DEV", name: "Dev" }, { channel: "ops", key: "OPS", name: "Ops" }], repos: { app: "~/Dev/app" } }))
    const kept = readFileSync(o.config, "utf8")
    const r = await setup(o, deps(o).d)
    expect(r.projects).toEqual(["dev/setup", "ops/setup"])
    expect(readFileSync(o.config, "utf8")).toBe(kept)
  })

  test("names what's missing, and still makes the board", async () => {
    const o = machine()
    const a = deps(o, ["gh, GitHub's CLI"])
    const r = await setup(o, a.d)
    expect(r.ok).toBe(false)
    expect(r.projects).toEqual(["dev/setup"])
    expect(a.lines[0]).toBe("✕ missing: gh, GitHub's CLI")
  })

  test("names a Node too old or missing for vb, and takes 22.18 or later (DEV-12867)", () => {
    expect(nodeProblem("v22.18.0\n")).toBeNull()
    expect(nodeProblem("v24.1.0")).toBeNull()
    expect(nodeProblem("v23.0.0")).toBeNull()
    expect(nodeProblem("v22.17.1")).toContain("this is v22.17.1")
    expect(nodeProblem("v20.11.0")).toContain("Node 22.18 or later")
    expect(nodeProblem(null)).toContain("Node 22.18 or later")
    expect(nodeProblem("nonsense")).toContain('said "nonsense"')
  })

  test("leaves settings that name another board alone, and makes no board", async () => {
    const o = machine()
    mkdirSync(join(o.settings, ".."), { recursive: true })
    const lab = `board_url=https://vb-api.example.dev/api/board\nme=jacob\nworker=agent\ncallers_file=${join(o.settings, "../callers.env")}\n`
    writeFileSync(o.settings, lab)
    writeFileSync(join(o.settings, "../callers.env"), `jacob=${"x".repeat(40)}\n`)
    const a = deps(o)
    const r = await setup(o, a.d)
    expect(r).toMatchObject({ ok: false, callers: [], projects: [] })
    expect(a.starts()).toBe(false)
    expect(readFileSync(o.settings, "utf8")).toBe(lab)
    expect(readFileSync(join(o.settings, "../callers.env"), "utf8")).toBe(`jacob=${"x".repeat(40)}\n`)
    expect(a.lines.at(-1)).toContain("kept elsewhere (no board_server line): setup leaves it and makes no board")
  })
})
