// The config file (src/config.ts).
import { expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { loadConfig, readLog } from "../src/config"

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
