// The test-slot hook's rules (DEV-18129): which commands an agent runs are test runs, and what each is
// rewritten to, so that any repo's tests wait for one of the machine's test slots (src/slots.ts) and
// take their share of its cores, with nothing added to the repo. src/hook-main.ts is what Claude Code
// and pi call; src/agents.ts starts agents with it.
//
// A test run gets `bin/test-slot` put in front of it where it stands, and a worker cap when it sets
// none: `cd web && npx jest src | tail` becomes `cd web && …/bin/test-slot npx jest --maxWorkers=3 src |
// tail`. In place, not `test-slot sh -c '…'` around the lot, for two reasons. Claude Code judges the
// rewritten command, a part at a time: wrapped whole, allowing the wrapped form would allow whatever
// else is on the line (`npm test; rm -rf x`). And a `cd` inside `sh -c` no longer moves the agent's shell.
//
// It never blocks a command, and leaves alone one that isn't a test run, one that only watches or
// lists (a watcher would hold its slot for ever), and one it can't read (a heredoc, backticks).
//
// Pure: files are read through `read`. Tested by test/hook.test.ts.

import {
  dirname,
  join,
  resolve,
} from "node:path"

/** A file's text, or null when there is none. */
type Read = (path: string) => string | null
/** Where the command runs (null: a `cd` it can't follow), and how files are read there. */
type Place = { dir: string | null; read: Read }

type Runner = {
  /** The words that run it, after any launcher. */
  words: string[]
  launchers: readonly string[]
  /** Known only with nothing after it: its other words are more targets or tasks to run (`make test
   *  deploy`), which a rule for this one would allow too. */
  alone?: true
  /** Flags that mean it sets its own workers. */
  own: string[]
  /** The cap's flags for `n` workers; null for none (it has no such flag, or which one isn't known). */
  cap: (n: number, at: Place) => string | null
  /** Flags that mean it doesn't run the tests once: it watches, lists, or prints. */
  idle: string[]
  /** Subcommands the cap goes after. Without one it runs the tests too. */
  subs?: string[]
  /** Subcommands that aren't a test run. */
  notSubs?: string[]
}

const BINS = ["", "./node_modules/.bin/", "node_modules/.bin/"] as const
const JS = [...BINS, "bunx ", "npm exec -- ", "npx ", "npx --no ", "npx --no-install ", "npx --yes ", "npx -y ", "pnpm ", "pnpm exec ", "yarn ", "yarn exec ", "yarn run "] as const
const PYTHON = ["", ".venv/bin/", "./.venv/bin/", "poetry run ", "uv run "] as const
const none = () => null

/** Vitest's cap, by the version installed: up to 3 it needs the minimum as well (1 and 2 fail every
 *  run whose maximum is under their default minimum), which 4 refuses as an unknown option. */
function vitestCap(n: number, { dir, read }: Place): string | null {
  const pkg = dir === null ? null : upward(dir, "node_modules/vitest/package.json", read)
  const major = Number(/"version"\s*:\s*"(\d+)\./.exec(pkg?.text ?? "")?.[1] ?? 0)
  if (!major) return null
  return major >= 4 ? `--maxWorkers=${n}` : `--minWorkers=1 --maxWorkers=${n}`
}

/** The test runners, one a line, in name order. */
const RUNNERS: Runner[] = [
  { words: ["bun", "test"], launchers: BINS, own: [], cap: none, idle: ["--hot", "--watch"] },
  { words: ["cargo", "test"], launchers: [""], own: ["--jobs", "-j"], cap: (n) => `-j ${n}`, idle: [] },
  { words: ["go", "test"], launchers: [""], own: ["-p", "--p"], cap: (n) => `-p ${n}`, idle: [] },
  { words: ["jest"], launchers: JS, own: ["--max-workers", "--maxWorkers", "--run-in-band", "--runInBand", "-i", "-w"], cap: (n) => `--maxWorkers=${n}`, idle: ["--clearCache", "--init", "--listTests", "--showConfig", "--watch", "--watchAll"] },
  { words: ["make", "test"], launchers: [""], alone: true, own: [], cap: none, idle: [] },
  { words: ["playwright", "test"], launchers: JS, own: ["--workers", "-j"], cap: (n) => `--workers=${n}`, idle: ["--debug", "--list", "--ui"] },
  { words: ["pytest"], launchers: PYTHON, own: [], cap: none, idle: ["--co", "--collect-only", "--fixtures"] }, // its `-n auto`: pytestAuto
  { words: ["python", "-m", "pytest"], launchers: PYTHON, own: [], cap: none, idle: ["--co", "--collect-only", "--fixtures"] },
  { words: ["python3", "-m", "pytest"], launchers: PYTHON, own: [], cap: none, idle: ["--co", "--collect-only", "--fixtures"] },
  { words: ["tsc"], launchers: JS, own: [], cap: none, idle: ["--init", "--showConfig", "--watch", "-v", "-w"] },
  { words: ["turbo", "run", "test"], launchers: JS, alone: true, own: [], cap: none, idle: [] },
  { words: ["turbo", "test"], launchers: JS, alone: true, own: [], cap: none, idle: [] },
  { words: ["vitest"], launchers: JS, own: ["--file-parallelism", "--fileParallelism", "--max-workers", "--maxWorkers", "--min-workers", "--minWorkers", "--no-file-parallelism", "--poolOptions"], cap: vitestCap, idle: ["--ui", "--watch", "-w"], subs: ["bench", "related", "run"], notSubs: ["dev", "init", "list", "watch"] },
]
const IDLE = ["--help", "--version", "-h"]

/** What runs package.json's script named next (`test`, `test:unit`): `dashes` when the script's own
 *  flags go after `--` (pnpm, yarn and bun pass them as they are, and `--` with them). `here`: the
 *  script is this folder's, so it can be read. */
const SCRIPTS: { head: string; dashes: boolean; here: boolean }[] = [
  { head: "bun run", dashes: false, here: true },
  { head: "npm", dashes: true, here: true },
  { head: "npm --silent", dashes: true, here: true },
  { head: "npm -s", dashes: true, here: true },
  { head: "npm run", dashes: true, here: true },
  { head: "npm run --silent", dashes: true, here: true },
  { head: "npm run -s", dashes: true, here: true },
  { head: "npm run-script", dashes: true, here: true },
  { head: "pnpm", dashes: false, here: true },
  { head: "pnpm -r", dashes: false, here: false },
  { head: "pnpm -r run", dashes: false, here: false },
  { head: "pnpm run", dashes: false, here: true },
  { head: "yarn", dashes: false, here: true },
  { head: "yarn run", dashes: false, here: true },
]
const TEST_SCRIPT = /^test(:[\w:.-]+)?$/
/** Flags that make the script another folder's. */
const ELSEWHERE = ["--cwd", "--dir", "--filter", "--prefix", "--workspace", "--workspaces", "-C", "-F", "-w", "-ws"]

// ---- reading a command

type Word = { text: string; start: number; end: number }
/** One simple command: its words (redirections left out), and where its arguments end: before its
 *  first redirection, else after its last word. */
type Part = { words: Word[]; redirect: number | null; depth: number }

/** Where the `$(…)` whose `(` is at `i` ends (after its `)`), or null when it can't be read. */
function pastSubstitution(s: string, i: number): number | null {
  for (let depth = 0; i < s.length; ) {
    const ch = s[i]!
    if (ch === "`" || s.startsWith("<<", i)) return null
    if (ch === "\\") i += 2
    else if (ch === "'" || ch === '"') {
      const end = pastQuote(s, i)
      if (end === null) return null
      i = end
    } else {
      if (ch === "(") depth++
      if (ch === ")" && --depth === 0) return i + 1
      i++
    }
  }
  return null
}

/** Where the quote that opens at `i` ends (after the closing one), or null. */
function pastQuote(s: string, i: number): number | null {
  const quote = s[i]!
  for (i++; i < s.length; ) {
    const ch = s[i]!
    if (ch === quote) return i + 1
    if (quote === '"' && ch === "`") return null
    if (quote === '"' && ch === "\\") i += 2
    else if (quote === '"' && s.startsWith("$(", i)) {
      const end = pastSubstitution(s, i + 1)
      if (end === null) return null
      i = end
    } else i++
  }
  return null
}

/** A shell command's simple commands, with where each word is; null when it holds something this
 *  doesn't read (a heredoc, backticks, a function, `case`, an array, a quote left open). What is inside
 *  `$(…)` is part of its word. */
export function parts(s: string): Part[] | null {
  const out: Part[] = []
  let depth = 0
  let part: Part = { words: [], redirect: null, depth }
  let word: Word | null = null
  let target = false // the next word is a redirection's file
  const endWord = () => {
    if (word && !target) part.words.push(word)
    if (word) target = false
    word = null
  }
  const endPart = () => {
    endWord()
    target = false
    if (part.words.length) out.push(part)
    part = { words: [], redirect: null, depth }
  }
  /** Adds s[i..to) to the word, as `text`. */
  const add = (i: number, to: number, text: string) => {
    word ??= { text: "", start: i, end: i }
    word.text += text
    word.end = to
  }
  for (let i = 0; i < s.length; ) {
    const ch = s[i]!
    const open = word as Word | null
    if (ch === "`") return null
    if (ch === "\\") {
      if (s[i + 1] !== "\n") add(i, Math.min(i + 2, s.length), s[i + 1] ?? "")
      i += 2
    } else if (ch === "'" || ch === '"') {
      const end = pastQuote(s, i)
      if (end === null) return null
      add(i, end, s.slice(i + 1, end - 1))
      i = end
    } else if (ch === "$" && (s[i + 1] === "(" || s[i + 1] === "{")) {
      const close = s[i + 1] === "(" ? pastSubstitution(s, i + 1) : s.indexOf("}", i) + 1
      if (!close) return null
      add(i, close, s.slice(i, close))
      i = close
    } else if (ch === "#" && !open) {
      while (i < s.length && s[i] !== "\n") i++
    } else if (ch === " " || ch === "\t") {
      endWord()
      i++
    } else if (ch === "<" || ch === ">" || (ch === "&" && s[i + 1] === ">")) {
      const op = /^(?:&>>?|<<<|<&|<>|<|>>|>&|>\||>)/.exec(s.slice(i))![0]
      if ((s.startsWith("<<", i) && op !== "<<<") || s[i + op.length] === "(") return null
      let at = i
      if (open && /^\d+$/.test(open.text) && !target) {
        at = open.start // the file descriptor of `2>`
        word = null
      }
      endWord()
      part.redirect ??= at
      target = true
      i += op.length
    } else if (ch === "(") {
      if (open || s[i + 1] === "(" || (part.words.length && start(part.words) < part.words.length)) return null
      endPart()
      depth++
      part.depth = depth
      i++
    } else if (ch === ")") {
      if (depth === 0) return null // a `case` pattern
      endWord()
      endPart()
      depth--
      part.depth = depth
      i++
    } else if (ch === ";" || ch === "&" || ch === "|" || ch === "\n") {
      endPart()
      i++
    } else {
      add(i, i + 1, ch)
      i++
    }
  }
  endPart()
  return depth === 0 ? out : null
}

const KEYWORDS = new Set(["!", "do", "elif", "else", "if", "then", "until", "while", "{"])
/** Commands that run the one after their own flags and numbers, and that Claude Code's rules look past
 *  as well, so the slot goes inside them and its rule still matches. Others (`env`, `exec`, `gtimeout`)
 *  aren't looked past there: a rule that allowed the command wouldn't match it with a slot in the
 *  middle, so a test run behind one is left alone. */
const WRAPPERS = new Set(["command", "nice", "nohup", "stdbuf", "time", "timeout"])
/** What a package.json script may have before its runner. A script is only read, never rewritten. */
const SCRIPT_WRAPPERS = new Set([...WRAPPERS, "cross-env", "env", "exec", "gtimeout"])

/** Where a simple command's own words start: after keywords, `A=b` and wrappers. Past its end for
 *  `command -v x`, which only looks x up. */
function start(words: Word[], wrappers = WRAPPERS): number {
  let k = 0
  for (let wrapped = false; k < words.length; k++) {
    const t = words[k]!.text
    if (t === "command" && /^-\w*[vV]/.test(words[k + 1]?.text ?? "")) return words.length
    if (wrappers.has(t)) wrapped = true
    else if (!(KEYWORDS.has(t) || /^[A-Za-z_]\w*=/.test(t) || (wrapped && /^(?:-|\d)/.test(t)))) break
  }
  return k
}

// ---- what it runs

const sets = (word: string, flag: string) => word === flag || word.startsWith(`${flag}=`) || word.startsWith(`${flag}.`) || (flag.length === 2 && word.startsWith(flag) && /^\d/.test(word.slice(2)))
const hasAny = (words: string[], flags: string[]) => words.some((w) => flags.some((f) => sets(w, f)))

/** The runner these words start, and how many words name it. The longest name wins. */
function runnerOf(words: string[]): { runner: Runner; length: number } | null {
  for (const runner of RUNNERS)
    for (const launcher of runner.launchers) {
      const head = (launcher + runner.words.join(" ")).split(" ")
      if (head.every((h, i) => words[i] === h)) return { runner, length: head.length }
    }
  return null
}

const idle = (runner: Runner, args: string[]) => args.some((a) => runner.idle.includes(a) || IDLE.includes(a)) || (runner.notSubs ?? []).includes(args[0] ?? "")

/** The nearest file called `name` in `dir` or a folder above it. */
function upward(dir: string, name: string, read: Read): { dir: string; text: string } | null {
  for (let d = dir; ; d = dirname(d)) {
    const text = read(join(d, name))
    if (text !== null) return { dir: d, text }
    if (dirname(d) === d) return null
  }
}

/** package.json's scripts for a command run in `dir`, and its folder. */
function scriptsAt({ dir, read }: Place): { dir: string; scripts: Record<string, unknown> } | null {
  const pkg = dir === null ? null : upward(dir, "package.json", read)
  if (!pkg) return null
  try {
    return { dir: pkg.dir, scripts: (JSON.parse(pkg.text) as { scripts?: Record<string, unknown> }).scripts ?? {} }
  } catch {
    return null
  }
}

/** Whether a script waits for a slot itself, in its own text or a script it names (board-screen's
 *  `test` is `bin/cached test:run`, whose replays take no slot, DEV-14204). */
function queues(scripts: Record<string, unknown>, name: string, seen = new Set<string>()): boolean {
  const text = Object.hasOwn(scripts, name) ? scripts[name] : undefined
  if (typeof text !== "string" || seen.has(name)) return false
  seen.add(name)
  return slotted(text) || text.split(/[\s'";&|]+/).some((w) => queues(scripts, w, seen))
}

/** What a package.json script is, read one level: `leave` it alone (it queues itself, or watches), or
 *  the cap its last command takes, which is the one a script's extra flags reach. */
function scriptRun(name: string, n: number, at: Place): { leave: boolean; cap: string | null } {
  const found = scriptsAt(at)
  const text = found && Object.hasOwn(found.scripts, name) ? found.scripts[name] : undefined
  if (!found || typeof text !== "string") return { leave: false, cap: null }
  if (queues(found.scripts, name)) return { leave: true, cap: null }
  const all = parts(text)
  if (!all) return { leave: false, cap: null }
  const runs = all.map((p) => {
    const words = p.words.slice(start(p.words, SCRIPT_WRAPPERS)).map((w) => w.text)
    const r = runnerOf(words)
    return r && { runner: r.runner, args: words.slice(r.length) }
  })
  if (runs.some((r) => r && idle(r.runner, r.args))) return { leave: true, cap: null }
  const last = runs.at(-1)
  // Past a `--` or go's `-args`, a flag is no longer the runner's.
  if (!last || hasAny(last.args, last.runner.own) || last.args.some((a) => a === "--" || a === "-args")) return { leave: false, cap: null }
  return { leave: false, cap: last.runner.cap(n, { ...at, dir: found.dir }) }
}

type Edit = { at: number; end: number; text: string }

/** pytest-xdist's `-n auto` (a worker a core) to `-n <n>`. Without `-n` it is one process, and the
 *  flag needs a plugin, so nothing is added. */
function pytestAuto(words: Word[], n: number): Edit[] {
  return words.flatMap((w, i) => {
    const joined = /^(-n=?|--numprocesses=)(?:auto|logical)$/.exec(w.text)
    if (joined) return [{ at: w.start, end: w.end, text: `${joined[1]}${n}` }]
    const before = words[i - 1]?.text
    return (w.text === "auto" || w.text === "logical") && (before === "-n" || before === "--numprocesses") ? [{ at: w.start, end: w.end, text: String(n) }] : []
  })
}

/** Whether a command or a script has bin/test-slot run something already. */
const slotted = (s: string) => /(?:^|[\s/;&|('"])test-slot\s/.test(s)

/** The edits that put one simple command in a slot with a cap; none when it isn't a test run. */
function edits(part: Part, o: { slot: string; n: number }, at: Place): Edit[] {
  const words = part.words.slice(start(part.words))
  const texts = words.map((w) => w.text)
  if (!words.length) return []
  const insert = (pos: number, text: string): Edit => ({ at: pos, end: pos, text })
  const slot = insert(words[0]!.start, `${o.slot} `)

  const found = runnerOf(texts)
  if (found) {
    const { runner } = found
    const args = texts.slice(found.length)
    if (idle(runner, args) || (runner.alone && args.length)) return []
    if (runner.words.at(-1) === "pytest") return [slot, ...pytestAuto(words.slice(found.length), o.n)]
    const cap = hasAny(args, runner.own) ? null : runner.cap(o.n, at)
    const after = words[found.length - 1 + ((runner.subs ?? []).includes(args[0] ?? "") ? 1 : 0)]!
    return cap ? [slot, insert(after.end, ` ${cap}`)] : [slot]
  }

  for (const s of SCRIPTS) {
    const head = s.head.split(" ")
    const name = texts[head.length]
    if (name === undefined || !head.every((h, i) => texts[i] === h)) continue
    if (!(TEST_SCRIPT.test(name) || (name === "t" && (s.head === "npm" || s.head === "pnpm")))) continue
    const args = words.slice(head.length + 1)
    const argTexts = args.map((a) => a.text)
    if (/watch/.test(name) || argTexts.some((a) => IDLE.includes(a) || a === "--watch" || a === "--watchAll" || a === "--ui")) return []
    const run = s.here && !hasAny(argTexts, ELSEWHERE) ? scriptRun(name === "t" ? "test" : name, o.n, at) : { leave: false, cap: null }
    if (run.leave) return []
    const dashes = args.find((a) => a.text === "--")
    const own = RUNNERS.flatMap((r) => r.own)
    if (!run.cap || hasAny(argTexts, own) || (dashes && !s.dashes)) return [slot]
    if (dashes) return [slot, insert(dashes.end, ` ${run.cap}`)]
    return [slot, insert(part.redirect !== null ? part.redirect : words.at(-1)!.end, part.redirect !== null ? `${s.dashes ? "-- " : ""}${run.cap} ` : `${s.dashes ? " --" : ""} ${run.cap}`)]
  }
  return []
}

const quote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`)

/** The workers one run may have: the cores shared between the slots, at least 1. */
export const workers = (cores: number, slots: number) => Math.max(1, Math.floor(cores / slots))

/** `command` with each test run in it in a slot (`slot`: bin/test-slot's path) and capped at `n`
 *  workers, run from `cwd`; null to leave it as it is. */
export function rewrite(command: string, o: { cwd: string; n: number; read: Read; slot: string }): string | null {
  if (slotted(command)) return null // in one already
  const all = parts(command)
  if (!all) return null
  let dir: string | null = o.cwd
  let moved = 0 // how deep in subshells the last cd was
  const out: Edit[] = []
  for (const p of all) {
    if (p.depth < moved) dir = null // out of the subshell that moved
    const [first, to, ...more] = p.words.slice(start(p.words)).map((w) => w.text)
    if (first === "cd" || first === "pushd" || first === "popd") {
      dir = first === "cd" && dir !== null && to && !more.length && !/^[-~]|[$*?]/.test(to) ? resolve(dir, to) : null
      moved = p.depth
    } else out.push(...edits(p, { slot: quote(o.slot), n: o.n }, { dir, read: o.read }))
  }
  if (!out.length) return null
  return out.sort((a, b) => b.at - a.at).reduce((s, e) => s.slice(0, e.at) + e.text + s.slice(e.end), command)
}

// ---- Claude Code's settings

/** The `Bash(…)` rules in a settings file's text: what its deny and ask rules name, and its allow rules. */
export type Rules = { allow: string[]; refuse: string[] }
export function bashRules(text: string | null): Rules {
  try {
    const { permissions } = JSON.parse(text ?? "{}") as { permissions?: { allow?: unknown; ask?: unknown; deny?: unknown } }
    const named = (l: unknown) => (Array.isArray(l) ? l : []).flatMap((r) => /^Bash\((.*)\)$/s.exec(String(r))?.[1] ?? [])
    return { allow: named(permissions?.allow), refuse: [...named(permissions?.deny), ...named(permissions?.ask)] }
  } catch {
    return { allow: [], refuse: [] }
  }
}

/** Whether a Bash rule (what is between its brackets) matches a simple command. */
function matches(rule: string, command: string): boolean {
  const glob = rule.replace(/:\*$/, " *")
  const body = (g: string) => g.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")
  return new RegExp(`^${glob.endsWith(" *") ? `${body(glob.slice(0, -2))}(?: .*)?` : body(glob)}$`, "s").test(command)
}

const textOf = (words: Word[]) => words.map((w) => w.text).join(" ")

/** Whether a deny or ask rule names something in `command`. Claude Code judges the command as
 *  rewritten, which `Bash(npm test *)` no longer matches, so one a rule stops is left as it is, for the
 *  rule to stop. */
export function refused(command: string, refuse: string[]): boolean {
  const all = (parts(command) ?? []).map((p) => textOf(p.words.slice(start(p.words))))
  return refuse.some((rule) => [command, ...all].some((c) => matches(rule, c)))
}

/** Whether an allow rule lets part of `command` run by what comes before its own words (`CI=1 npm
 *  test`), and wouldn't with a slot in between. Our own rules start at the slot, and Claude Code looks
 *  past only some variables, so such a command is left as it is, still allowed. */
export function allowedByPrefix(command: string, allow: string[]): boolean {
  return (parts(command) ?? []).some((p) => {
    const k = start(p.words)
    if (k === 0 || k === p.words.length) return false
    const slotted = `${textOf(p.words.slice(0, k))} test-slot ${textOf(p.words.slice(k))}`
    return allow.some((rule) => matches(rule, textOf(p.words)) && !matches(rule, slotted))
  })
}

/** The permission rules that allow the wrapped forms: one for each way to start a test run that
 *  `rewrite` knows, not `test-slot *`, which would allow any command at all put behind it. */
export function allowed(slot: string): string[] {
  const s = quote(slot)
  return [
    ...RUNNERS.flatMap((r) => r.launchers.map((l) => `Bash(${s} ${l}${r.words.join(" ")}${r.alone ? "" : " *"})`)),
    // `test` and `test:unit`, not `test-deploy`. Two stars: a rule's last `:*` means ` *`.
    ...SCRIPTS.flatMap((x) => [`Bash(${s} ${x.head} test *)`, `Bash(${s} ${x.head} test:**)`]),
    `Bash(${s} npm t *)`,
    `Bash(${s} pnpm t *)`,
  ]
}

/** The settings an agent's Claude Code is started with (`--settings`), beside Jacob's and the repo's
 *  own: the hook, and leave to run what it makes. */
export const claudeSettings = (o: { hook: string; slot: string }) => ({
  hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: quote(o.hook), timeout: 10 }] }] },
  permissions: { allow: allowed(o.slot) },
})
