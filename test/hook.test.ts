// The test-slot hook (DEV-18129): which commands it puts in a slot and how it caps their workers
// (src/hook.ts, pure, over made-up files), that what it makes is allowed and what it didn't make isn't,
// and the two ways in, Claude Code's and pi's (src/hook-main.ts). No agent and no slot is used: the
// commands it makes are never run.
import {
  afterAll,
  expect,
  test,
} from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  hookFlags,
  startLine,
} from "../src/agents"
import {
  allowed,
  allowedByPrefix,
  bashRules,
  parts,
  refused,
  rewrite,
  workers,
} from "../src/hook"
import piExtension from "../src/hook-main"

const ROOT = realpathSync(join(import.meta.dir, ".."))
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-hook-")))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

const pkg = (scripts: Record<string, string>) => JSON.stringify({ scripts })
const vitest = (version: string) => JSON.stringify({ name: "vitest", version })
const FILES: Record<string, string> = {
  "/board/package.json": pkg({ test: "bin/cached test:run", "test:run": "bin/test-slot --evidence sh -c 'bun test'" }),
  "/r/package.json": pkg({ test: "jest", "test:all": "jest && eslint .", "test:capped": "jest -w 2", "test:e2e": "tsc && playwright test", "test:node": "node --test", "test:watch": "jest --watch", "test:dev": "jest --watch" }),
  "/r/web/node_modules/vitest/package.json": vitest("4.1.12"),
  "/r/web/package.json": pkg({ test: "cross-env TZ=UTC vitest run" }),
  "/v2/node_modules/vitest/package.json": vitest("2.1.9"),
}
/** The command as rewritten, with S for the slot; null when it's left alone. */
const run = (command: string, cwd = "/r") => rewrite(command, { cwd, n: 3, read: (p) => FILES[p] ?? null, slot: "S" })

test("each runner waits for a slot, and is capped when it sets no workers", () => {
  const cases: [string, string | null][] = [
    ["jest", "S jest --maxWorkers=3"],
    ["npx jest src -t 'a b'", "S npx jest --maxWorkers=3 src -t 'a b'"],
    ["pnpm exec jest", "S pnpm exec jest --maxWorkers=3"],
    ["./node_modules/.bin/jest", "S ./node_modules/.bin/jest --maxWorkers=3"],
    ["npx playwright test --project=x", "S npx playwright test --workers=3 --project=x"],
    ["go test ./... -run X", "S go test -p 3 ./... -run X"],
    ["cargo test", "S cargo test -j 3"],
    ["pytest -n auto -q", "S pytest -n 3 -q"],
    ["uv run pytest --numprocesses=logical", "S uv run pytest --numprocesses=3"],
    ["python -m pytest tests", "S python -m pytest tests"],
    ["bun test a.test.ts", "S bun test a.test.ts"],
    ["npx tsc --noEmit", "S npx tsc --noEmit"],
    ["npx turbo run test", "S npx turbo run test"],
    ["make test", "S make test"],
    // its own workers stand
    ["npx jest --maxWorkers=50%", "S npx jest --maxWorkers=50%"],
    ["npx jest -i", "S npx jest -i"],
    ["npx playwright test -j4", "S npx playwright test -j4"],
    ["go test -p 8 ./...", "S go test -p 8 ./..."],
    ["pytest -n 8", "S pytest -n 8"],
  ]
  for (const [from, to] of cases) expect([from, run(from)]).toEqual([from, to])
})

test("vitest is capped as its installed version takes it, and not at all when that isn't known", () => {
  expect(run("npx vitest run a", "/r/web")).toBe("S npx vitest run --maxWorkers=3 a")
  expect(run("npx vitest", "/r/web/src")).toBe("S npx vitest --maxWorkers=3")
  // 1 and 2 fail every run whose maximum is under their default minimum; 4 refuses --minWorkers.
  expect(run("npx vitest run", "/v2")).toBe("S npx vitest run --minWorkers=1 --maxWorkers=3")
  expect(run("npx vitest run", "/r")).toBe("S npx vitest run")
})

test("a package.json test script is read one level for its cap, passed as its package manager passes flags", () => {
  const cases: [string, string | null][] = [
    ["npm test", "S npm test -- --maxWorkers=3"],
    ["npm t", "S npm t -- --maxWorkers=3"],
    ["npm test src > out.txt 2>&1", "S npm test src -- --maxWorkers=3 > out.txt 2>&1"],
    ["npm test -- src", "S npm test -- --maxWorkers=3 src"],
    ["pnpm test", "S pnpm test --maxWorkers=3"],
    ["yarn test src", "S yarn test src --maxWorkers=3"],
    ["bun run test", "S bun run test --maxWorkers=3"],
    ["npm run test:e2e", "S npm run test:e2e -- --workers=3"],
    // slot only: not a runner, not the last command, capped already, another folder's, no such script
    ["npm run test:node", "S npm run test:node"],
    ["npm run test:all", "S npm run test:all"],
    ["npm run test:capped", "S npm run test:capped"],
    ["npm test -- -w 2", "S npm test -- -w 2"],
    ["npm test --prefix web", "S npm test --prefix web"],
    ["pnpm -r test", "S pnpm -r test"],
    ["npm run test:gone", "S npm run test:gone"],
  ]
  for (const [from, to] of cases) expect([from, run(from)]).toEqual([from, to])
})

test("in a longer command only the test run changes, read where its cd went", () => {
  const cases: [string, string | null][] = [
    ["cd web && npm test 2>&1 | tail -5", "cd web && S npm test -- --maxWorkers=3 2>&1 | tail -5"],
    ["cd $DIR && npm test", "cd $DIR && S npm test"],
    ["(cd web && npx jest); npm test", "(cd web && S npx jest --maxWorkers=3); S npm test"],
    ["CI=1 timeout 300 npx jest $(git diff --name-only) &> o", "CI=1 timeout 300 S npx jest --maxWorkers=3 $(git diff --name-only) &> o"],
    ["command npx jest", "command S npx jest --maxWorkers=3"],
    ["if npx jest; then echo y; fi", "if S npx jest --maxWorkers=3; then echo y; fi"],
    ["npx jest # npm test", "S npx jest --maxWorkers=3 # npm test"],
    ["git status \\\n && npx tsc\nnpx jest", "git status \\\n && S npx tsc\nS npx jest --maxWorkers=3"],
  ]
  for (const [from, to] of cases) expect([from, run(from)]).toEqual([from, to])
})

test("left alone: not a test run, one that watches or lists, one in a slot already, one it can't read", () => {
  for (const c of [
    "ls", "npm install jest", "npx playwright install", "git commit -m 'npm test; npx jest'", 'echo "a; npm test"', "grep -r jest .", "npm run testing",
    "npx jest --watch", "npx tsc -w", "npm run test:watch", "npm run test:dev", "npm test -- --watch", "npx vitest watch", "npx vitest list", "npx jest --version", "npx playwright test --ui",
    "command -v pytest || pip install pytest", "if command -v jest; then echo y; fi", "command -V jest", "command -pv jest", // looked up, not run
    "make test deploy", "npx turbo run test deploy", "npx turbo run test --filter=web", "npm run test-deploy", // more than the tests may run
    "env CI=1 npx jest", "cross-env NODE_ENV=test jest", "exec npx jest", "gtimeout 60 npx jest", // Claude Code's rules don't look past these
    "/x/bin/test-slot npx jest", "test-slot sh -c 'npx jest && npx tsc'",
    "cat > x.sh <<'EOF'\nnpm test\nEOF", "echo `npx jest`", "case $1 in jest) vitest;; esac", "jest() { :; }", "a=(npx jest)", "npx jest 'open", 'echo "$(cat "a; npm test")"', "npx jest )",
  ]) expect([c, run(c)]).toEqual([c, null])
  // board-screen's own queue themselves, and a replay from its cache takes no slot (DEV-14204)
  expect(run("npm test", "/board")).toBeNull()
})

test("the cap shares the cores between the slots, at least 1", () => {
  expect([workers(12, 4), workers(10, 3), workers(2, 3)]).toEqual([3, 3, 1])
})

/** Whether Claude Code's allow rules let a command run: each simple command, past `A=b` and
 *  `timeout 5`, matches a rule or only reads (as it documents them). */
function lets(command: string, rules: string[]): boolean {
  return parts(command)!.every((p) => {
    const c = p.words.map((w) => w.text).join(" ").replace(/^(?:NODE_ENV=\S+ )?(?:timeout \d+ )?/, "")
    return /^(?:cd|tail) /.test(c) || refused(c, rules.map((r) => r.slice(5, -1)))
  })
}

test("a command that was allowed is still allowed once rewritten", () => {
  const before = ["Bash(npm test *)", "Bash(npm run test:unit)", "Bash(npx jest *)", "Bash(pytest *)", "Bash(go test *)"]
  for (const c of ["npm test", "npx jest src", "cd web && npm test 2>&1 | tail -5", "NODE_ENV=test npx jest", "timeout 60 npx jest", "pytest -n auto", "go test ./...", "npm run test:unit"]) {
    expect([c, lets(c, before)]).toEqual([c, true])
    const after = run(c)!
    expect([after, lets(after, before)]).toEqual([after, false]) // judged as rewritten: why our rules are needed
    expect([after, lets(after, [...before, ...allowed("S")])]).toEqual([after, true])
  }
})

test("every way to start a test run that it knows is allowed as rewritten, and nothing else behind the slot is", () => {
  const rules = allowed("S")
  for (const r of rules) {
    const command = r.slice("Bash(S ".length, -1).replace(/:\*\*$/, ":unit").replace(/ \*$/, "")
    const after = run(command)
    expect([command, after !== null && lets(after, rules)]).toEqual([command, true])
  }
  for (const c of ["S rm -rf x", "S sh -c 'npx jest'", "S npx jest; rm -rf x", "S npx cowsay", "S npm install", "S pnpm exec rm x", "S make test deploy", "S npx turbo run test deploy", "S npm run test-deploy", "S npm run tests"]) expect([c, lets(c, rules)]).toEqual([c, false])
  expect(run("npx jest; rm -rf x")).toBe("S npx jest --maxWorkers=3; rm -rf x") // so the rm is still judged
})

test("a deny or ask rule's command is known, however the rule is written", () => {
  const { allow, refuse: rules } = bashRules(JSON.stringify({ permissions: { allow: ["Bash(npx tsc *)"], ask: ["Bash(npm run test:*)", "Read(x)"], deny: ["Bash(npx jest *)"] } }))
  expect([allow, rules]).toEqual([["npx tsc *"], ["npx jest *", "npm run test:*"]])
  for (const c of ["npx jest", "npx jest src", "cd web && CI=1 npx jest | tail", "npm run test"]) expect([c, refused(c, rules)]).toEqual([c, true])
  for (const c of ["npx tsc", "npx jestx", "npm test"]) expect([c, refused(c, rules)]).toEqual([c, false])
  for (const text of [null, "{", "[]"]) expect(bashRules(text)).toEqual({ allow: [], refuse: [] })
})

test("a command allowed by what comes before its test run is known, unless the rule allows it with a slot too", () => {
  expect(allowedByPrefix("cd web && CI=1 npm test", ["CI=1 npm test"])).toBe(true)
  expect(allowedByPrefix("CI=1 npx jest src", ["CI=1 npx jest *"])).toBe(true)
  for (const rule of ["*", "CI=1 *", "npm test", "npx jest *"]) expect([rule, allowedByPrefix("CI=1 npm test", [rule])]).toEqual([rule, false])
  expect(allowedByPrefix("npm test", ["npm test"])).toBe(false) // our own rules allow it wrapped
})

// ---- the two ways in

const repo = join(tmp, "repo")
mkdirSync(join(repo, ".claude"), { recursive: true })
writeFileSync(join(repo, ".claude/settings.json"), JSON.stringify({ permissions: { allow: ["Bash(FOO=1 npx jest *)"], deny: ["Bash(npx tsc *)"] } }))

/** What bin/board-hook answers a tool call with. */
function hook(stdin: string, env: Record<string, string | undefined> = {}) {
  const p = Bun.spawnSync([join(ROOT, "bin/board-hook")], { env: { ...process.env, CLAUDE_PROJECT_DIR: repo, TEST_SLOT_HELD: undefined, ...env }, stdin: Buffer.from(stdin) })
  return { code: p.exitCode, out: p.stdout.toString() }
}
const call = (command: string) => JSON.stringify({ cwd: repo, hook_event_name: "PreToolUse", tool_input: { command, description: "Run it", timeout: 5000 }, tool_name: "Bash" })

test("Claude Code's hook gives back the whole input with the command changed, and no decision", () => {
  const { code, out } = hook(call("npx jest --maxWorkers=1"))
  expect(code).toBe(0)
  expect(JSON.parse(out)).toEqual({
    hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { command: `${join(ROOT, "bin/test-slot")} npx jest --maxWorkers=1`, description: "Run it", timeout: 5000 } },
  })
})

test("Claude Code's hook says nothing to anything else: another command, a denied one, inside a slot, not a call", () => {
  const nothing = { code: 0, out: "" }
  expect(hook(call("ls"))).toEqual(nothing)
  expect(hook(call("npx tsc --noEmit"))).toEqual(nothing) // the project denies it: left for its rule to stop
  expect(hook(call("FOO=1 npx jest src"))).toEqual(nothing) // the project allows it as written
  expect(hook(call("npx jest"), { TEST_SLOT_HELD: "1" })).toEqual(nothing)
  expect(hook("not json")).toEqual(nothing)
})

test("pi's extension changes the bash call in place, and no other tool's", () => {
  let handler: (event: { toolName: string; input: { command?: unknown } }, ctx: { cwd: string }) => void = () => {}
  piExtension({ on: (_, h) => void (handler = h) })
  const held = process.env.TEST_SLOT_HELD // set when these tests run in a slot
  delete process.env.TEST_SLOT_HELD
  try {
    const bash = { toolName: "bash", input: { command: "npx jest -i" } }
    const other = { toolName: "read", input: { command: "npx jest -i" } }
    handler(bash, { cwd: repo })
    handler(other, { cwd: repo })
    expect([bash.input.command, other.input.command]).toEqual([`${join(ROOT, "bin/test-slot")} npx jest -i`, "npx jest -i"])
  } finally {
    if (held !== undefined) process.env.TEST_SLOT_HELD = held
  }
})

test("an agent starts with the hook from outside its repo: Claude Code by a settings file, pi by an extension", () => {
  const [flag, path] = hookFlags("claude")
  expect([flag, path]).toEqual(["--settings", join(process.env.BOARD_SCREEN_STATE!, "agent-settings.json")])
  const settings = JSON.parse(readFileSync(path!, "utf8"))
  expect(settings.hooks.PreToolUse).toEqual([{ matcher: "Bash", hooks: [{ type: "command", command: join(ROOT, "bin/board-hook"), timeout: 10 }] }])
  expect(settings.permissions).toEqual({ allow: allowed(join(ROOT, "bin/test-slot")) })
  expect(hookFlags("pi")).toEqual(["-e", join(ROOT, "src/hook-main.ts")])
  expect(hookFlags("codex")).toEqual([])
})

test("an agent's start line has its model, its effort by its harness's flag, our flags, then its brief from a file", () => {
  const brief = '"$(cat /t/brief.md && rm -f /t/brief.md)"'
  expect(startLine({ agent: "claude", model: "opus", effort: "high" }, ["--settings", "/a b/s.json"], "/t/brief.md")).toBe(`claude --model opus --effort high --settings '/a b/s.json' ${brief}`)
  expect(startLine({ agent: "pi", model: "github-copilot/x", effort: "low" }, ["-e", "/h.ts"], "/t/brief.md")).toBe(`pi --model github-copilot/x --thinking low -e /h.ts ${brief}`)
  expect(startLine({ agent: "claude" }, [], "/t/brief.md")).toBe(`claude ${brief}`)
})

/** Runs `argv` as an agent in a work repo would: in a folder with a .env and a bunfig.toml of its own,
 *  under NODE_ENV=test, and with nothing saying it's under our tests. Home and state are temporary. */
function inWorkRepo(argv: string[], stdin = "") {
  const dir = mkdtempSync(join(tmp, "work-"))
  writeFileSync(join(dir, ".env"), "FROM_DOTENV=leaked\n")
  writeFileSync(join(dir, ".env.test"), "FROM_DOTENV=leaked\n")
  writeFileSync(join(dir, "bunfig.toml"), 'preload = ["./pre.ts"]\n')
  writeFileSync(join(dir, "pre.ts"), 'console.log("preload ran")\n')
  const env = { HOME: dir, NODE_ENV: "test", PATH: process.env.PATH, XDG_CONFIG_HOME: join(dir, "config"), XDG_STATE_HOME: join(dir, "state") }
  const p = Bun.spawnSync(argv, { cwd: dir, env, stdin: Buffer.from(stdin) })
  return { code: p.exitCode, err: p.stderr.toString(), out: p.stdout.toString() }
}

test("in a work repo the slot runs the command under NODE_ENV=test, with nothing from the repo's .env or bunfig.toml", () => {
  const show = 'echo "NODE_ENV=$NODE_ENV dotenv=$FROM_DOTENV held=$TEST_SLOT_HELD aside=$TEST_SLOT_NODE_ENV"; exit 3'
  expect(inWorkRepo([join(ROOT, "bin/test-slot"), "--label", "x", "sh", "-c", show])).toEqual({ code: 3, err: "", out: "NODE_ENV=test dotenv= held=1 aside=\n" })
})

test("in a work repo the hook still answers under NODE_ENV=test, and runs nothing of the repo's", () => {
  const { code, err, out } = inWorkRepo([join(ROOT, "bin/board-hook")], call("NODE_ENV=test npx jest -i"))
  expect([code, err]).toEqual([0, ""])
  expect(JSON.parse(out).hookSpecificOutput.updatedInput.command).toBe(`NODE_ENV=test ${join(ROOT, "bin/test-slot")} npx jest -i`)
})
