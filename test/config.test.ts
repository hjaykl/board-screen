// The config file (src/config.ts).
import { expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadConfig } from "../src/config"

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
