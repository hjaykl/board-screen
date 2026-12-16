// The config file (src/config.ts).
import {
  expect,
  test,
} from "bun:test"
import {
  mkdtempSync,
  writeFileSync,
} from "node:fs"
import {
  homedir,
  tmpdir,
} from "node:os"
import { join } from "node:path"
import {
  loadConfig,
  readLinear,
  readLog,
} from "../src/config"

test("a config that isn't valid JSON says which file (DEV-10160)", () => {
  const path = join(mkdtempSync(join(tmpdir(), "board-config-")), "config.json")
  writeFileSync(path, "{ broken }")
  const was = process.env.BOARD_SCREEN_CONFIG
  process.env.BOARD_SCREEN_CONFIG = path
  try {
    expect(() => loadConfig()).toThrow(`${path} isn't valid JSON: `)
  } finally {
    process.env.BOARD_SCREEN_CONFIG = was
  }
})

test("the log's channel is `log` unless it says, never a team's; its export is off unless it names a folder (DEV-133)", () => {
  const teams = [{ channel: "dev", key: "DEV", name: "Dev" }]
  expect(readLog({}, teams)).toEqual({ channel: "log", export: null })
  expect(readLog({ channel: "notes", export: "~/Notes/log" }, teams)).toEqual({ channel: "notes", export: join(homedir(), "Notes/log") })
  expect(() => readLog({ channel: "dev" }, teams)).toThrow("log.channel is dev, a team's channel")
  expect(() => readLog({ export: "" }, teams)).toThrow("log.export isn't a folder")
})

test("linear: off unless it says; each Linear team names one of the config's teams, by key or channel (DEV-13108)", () => {
  const teams = [{ channel: "dev", key: "DEV", name: "Dev" }, { channel: "web", key: "WEB", name: "Web" }]
  expect(readLinear({}, teams)).toEqual({ teams: {}, projects: {} })
  expect(readLinear({ teams: { eng: { team: "web", project: "checkout" }, OPS: { team: "DEV" } }, projects: { "Payments v2": "payments" } }, teams)).toEqual({
    teams: { ENG: { team: "WEB", project: "checkout" }, OPS: { team: "DEV" } },
    projects: { "Payments v2": "payments" },
  })
  expect(() => readLinear({ teams: { ENG: { team: "nope" } } }, teams)).toThrow("linear.teams.ENG names nope, which isn't one of its teams (DEV and WEB)")
  expect(() => readLinear({ teams: { ENG: "web" } }, teams)).toThrow("linear.teams.ENG names no team")
  expect(() => readLinear({ teams: { ENG: { team: "web", project: "" } } }, teams)).toThrow("linear.teams.ENG.project isn't a project's name")
  expect(() => readLinear({ projects: { X: 3 } }, teams)).toThrow("linear.projects.X isn't a project's name")
  expect(() => readLinear([], teams)).toThrow("linear isn't { teams, projects }")

  const path = join(mkdtempSync(join(tmpdir(), "board-config-")), "config.json")
  const was = process.env.BOARD_SCREEN_CONFIG
  process.env.BOARD_SCREEN_CONFIG = path
  try {
    writeFileSync(path, JSON.stringify({ teams }))
    expect(loadConfig().linear).toBeUndefined()
    writeFileSync(path, JSON.stringify({ teams, linear: { teams: { ENG: { team: "dev" } } } }))
    expect(loadConfig().linear).toEqual({ teams: { ENG: { team: "DEV" } }, projects: {} })
  } finally {
    process.env.BOARD_SCREEN_CONFIG = was
  }
})

test("keepAwake is off unless it says true; anything but true or false is refused (DEV-16805)", () => {
  const load = (extra: Record<string, unknown>) => {
    const path = join(mkdtempSync(join(tmpdir(), "board-config-")), "config.json")
    writeFileSync(path, JSON.stringify({ teams: [{ channel: "dev", key: "DEV", name: "Dev" }], ...extra }))
    const was = process.env.BOARD_SCREEN_CONFIG
    process.env.BOARD_SCREEN_CONFIG = path
    try {
      return loadConfig()
    } finally {
      process.env.BOARD_SCREEN_CONFIG = was
    }
  }
  expect(load({}).keepAwake).toBeUndefined()
  expect(load({ keepAwake: false }).keepAwake).toBeUndefined()
  expect(load({ keepAwake: true }).keepAwake).toBe(true)
  expect(() => load({ keepAwake: "yes" })).toThrow("keepAwake isn't true or false")
})
