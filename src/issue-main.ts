// The agents' side of the board (bin/issue): an agent says what it has done to its issue.
//   issue ready "what changed"   the work is finished: the summary is posted to the issue's thread
//                                and the issue moves to In Review (`-` reads the summary from stdin)
//   issue runner restart         stops the board's runner and starts a new one, from its pinned
//                                checkout (when the screen says it's failing, or it gave up)
//   issue runner start [--wait]  starts the runner when none runs (Rex's config runs it, with --wait,
//                                when the Rex server starts: it waits up to a minute for Rex to answer)
// It never talks to the board itself (agents have no board secret): it asks the runner through the
// queue (src/requests.ts), then waits a little to say whether the runner did it. Its issue is the
// one whose agent runs in this pane ($REX_BLOCK, the issue's rex.block), else its branch issue-<n>.

import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { enqueue, ensureRunner, readDown, readStatus, restartRunner, runnerPid, waitForRex } from "./requests"

const USAGE = 'usage: issue ready "what changed"   (or: issue ready - < summary.md)\n       issue runner restart\n       issue runner start [--wait]'
const die = (why: string, code = 1): never => {
  console.error(`issue: ${why}`)
  process.exit(code)
}

function branchIssue(): string {
  try {
    const b = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
    return b.match(/^issue-(\d+)$/)?.[1] ?? ""
  } catch {
    return ""
  }
}

const [cmd, ...rest] = process.argv.slice(2)
if (cmd === "-h" || cmd === "--help" || cmd === "help") {
  console.log(USAGE)
  process.exit(0)
}
if (cmd === "runner") {
  const sub = rest.join(" ")
  if (sub === "start" || sub === "start --wait") {
    if (sub.endsWith("--wait") && runnerPid() === null && !(await waitForRex(60000))) die("Rex's server didn't answer within a minute, so no runner was started")
    try {
      const how = await ensureRunner()
      const pid = runnerPid()
      if (how === "down") die(`the runner crashed too often and its supervisor gave up (${readDown()?.error ?? "no error kept"}); \`issue runner restart\` starts it again`)
      console.log(`issue: ${how === "running" ? `the runner is running (process ${pid})` : how === "starting" ? "a runner was started moments ago" : "started the runner in a background tab of the Rex session board"}`)
      process.exit(0)
    } catch (err) {
      die(`couldn't start the runner: ${(err as Error).message}`)
    }
  }
  if (sub !== "restart") die(`runner takes start or restart\n${USAGE}`, 2)
  try {
    const was = await restartRunner()
    console.log(`issue: ${was === null ? "no runner was running" : `stopped the runner (process ${was})`}; started a new one in a background tab`)
    process.exit(0)
  } catch (err) {
    die(`couldn't restart the runner: ${(err as Error).message}`)
  }
}
if (cmd !== "ready") die(cmd ? `no command ${cmd}\n${USAGE}` : USAGE, 2)
const text = (rest.length === 1 && rest[0] === "-" ? await Bun.stdin.text() : rest.join(" ")).trim()
if (!text) die(`ready needs a summary of what changed\n${USAGE}`, 2)

const block = process.env.REX_BLOCK || undefined
const issue = branchIssue()
if (!block && !issue) die("can't tell which issue this is: not in an agent's Rex pane, nor on a branch issue-<n>")

const asked = Date.now()
const file = enqueue({ kind: "ready", issue, ...(block ? { block } : {}), text, id: crypto.randomUUID() })
if (runnerPid() === null) {
  console.log("issue: queued; the board's runner isn't running, so the issue moves to In Review when it starts")
  process.exit(0)
}
for (let i = 0; i < 40 && existsSync(file); i++) await Bun.sleep(250)
if (existsSync(file)) {
  console.log("issue: queued; the runner hasn't taken it yet, it will")
  process.exit(0)
}
const s = readStatus()
if (s?.error && (s.errorAt ?? 0) >= asked && s.error.startsWith("couldn't ready")) die(s.error.replace(/^couldn't ready on #\S*: /, "the runner couldn't hand it off: "))
console.log("issue: handed off; it is In Review with your summary on its thread")
