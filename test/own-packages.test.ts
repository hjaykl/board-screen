// The runner's checkouts' own packages (DEV-14321, ownPackages in src/checkout.ts): a link to the main
// checkout's node_modules is made a copy, so a landing's landed hook installing that again leaves the
// known-good runner's packages as they were. Real git in a temporary repo.
import {
  afterAll,
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  checkoutAt,
  ownPackages,
  ownRunnerPackages,
  slots,
} from "../src/checkout"

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-own-")))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
const temp = () => {
  const d = join(tmp, String(n++))
  mkdirSync(d, { recursive: true })
  return d
}

/** A node_modules in `dir` with one package at `version` and its command in .bin, linked as npm does. */
function packages(dir: string, version: string) {
  mkdirSync(join(dir, "node_modules/pkg/bin"), { recursive: true })
  mkdirSync(join(dir, "node_modules/.bin"), { recursive: true })
  writeFileSync(join(dir, "node_modules/pkg/package.json"), JSON.stringify({ version }))
  writeFileSync(join(dir, "node_modules/pkg/bin/run"), "")
  symlinkSync("../pkg/bin/run", join(dir, "node_modules/.bin/run"))
}
const version = (dir: string) => JSON.parse(readFileSync(join(dir, "node_modules/pkg/package.json"), "utf8")).version

test("a linked node_modules is made a copy of its own, its commands' links as they were; the main checkout's is untouched", () => {
  const main = temp()
  packages(main, "1.0.0")
  const slot = temp()
  symlinkSync(join(main, "node_modules"), join(slot, "node_modules"))
  expect(ownPackages(slot, temp())).toBe(false) // a link to another checkout's is left
  expect(ownPackages(slot, main)).toBe(true)
  expect(lstatSync(join(slot, "node_modules")).isSymbolicLink()).toBe(false)
  expect(readlinkSync(join(slot, "node_modules/.bin/run"))).toBe("../pkg/bin/run")
  // the main checkout installed again: the copy keeps what it had
  rmSync(join(main, "node_modules"), { recursive: true })
  packages(main, "2.0.0")
  expect(version(slot)).toBe("1.0.0")
  expect(ownPackages(slot)).toBe(false) // its own already
  expect(ownPackages(temp())).toBe(false) // none at all
})

test("only the runner's checkouts linked to that checkout are copied", () => {
  const dir = temp()
  const main = temp()
  packages(main, "1.0.0")
  const [a, b] = slots(dir)
  mkdirSync(a, { recursive: true })
  mkdirSync(b, { recursive: true })
  symlinkSync(join(main, "node_modules"), join(a, "node_modules"))
  packages(b, "0.9.0")
  expect(ownRunnerPackages(dir, main)).toEqual([a])
  expect(lstatSync(join(a, "node_modules")).isSymbolicLink()).toBe(false)
  expect(version(b)).toBe("0.9.0")
  expect(ownRunnerPackages(join(tmp, "none"), main)).toEqual([]) // no runner checkouts yet
})

test("a runner checkout's setup that links the main checkout's node_modules ends with a copy of its own", async () => {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env }).trim()
  const repo = temp()
  git(repo, "init", "-q", "-b", "main")
  mkdirSync(join(repo, ".board"))
  writeFileSync(join(repo, ".board/worktree-setup"), '#!/bin/sh\nln -s "$BOARD_REPO/node_modules" node_modules\n')
  chmodSync(join(repo, ".board/worktree-setup"), 0o755)
  writeFileSync(join(repo, ".gitignore"), "node_modules\n")
  git(repo, "add", ".")
  git(repo, "commit", "-qm", "first")
  packages(repo, "1.0.0")
  const dir = temp()
  const [a] = slots(dir)
  await checkoutAt(repo, a, git(repo, "rev-parse", "HEAD"), dir)
  expect(lstatSync(join(a, "node_modules")).isSymbolicLink()).toBe(false)
  rmSync(join(repo, "node_modules"), { recursive: true })
  packages(repo, "2.0.0")
  expect(version(a)).toBe("1.0.0")
})
