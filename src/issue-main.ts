// The agents' side of the board (bin/issue): an agent says what it has done to its issue.
//   issue ready "what changed"   the work is finished: the summary is posted to the issue's thread
//                                and the issue moves to In Review (`-` reads the summary from stdin)
//   issue thread [--since <id>]  prints the issue's thread as Markdown, each message under who wrote
//                                it and its ID (--since: only the messages after that one)
//   issue new "title" [--body <text>|-] [--status backlog|todo] [--needs DEV-a]...
//                                files an issue in this issue's team and project, labelled from=<it>,
//                                in Backlog unless --status todo, noted in this issue's thread
//   issue follow-up "what's left"
//                                a Done issue's agent, brought back by Jacob writing to it, has work
//                                that needs another landing (DEV-828): a follow-up issue linked to the
//                                Done one, which this agent moves onto; it says where to work (the
//                                first line is its title, the rest its text; `-` reads stdin)
//   issue runner restart         stops the board's runner and starts a new one, from its pinned
//                                checkout (when the screen says it's failing, or it gave up)
//   issue runner start [--wait]  starts the runner when none runs (Rex's config runs it, with --wait,
//                                when the Rex server starts: it waits up to a minute for Rex to answer)
// It never talks to the board itself (agents have no board secret): it asks the runner through the
// queue (src/requests.ts), then waits a little for its answer (answers/<id>.json) and prints that.
// Its issue is the one whose agent runs in this pane ($REX_BLOCK, the issue's rex.block), else its branch issue-<n>.

import { execFileSync } from "node:child_process"
import { existsSync, rmSync } from "node:fs"
import { parseNew, parseThread } from "./issue-args"
import { enqueue, readDown, runnerPid, takeAnswer, type Request } from "./requests"
import { ensureRunner, restartRunner, RUNNER_SESSION, waitForRex } from "./start"

const USAGE = [
  'usage: issue ready "what changed"   (or: issue ready - < summary.md)',
  "       issue thread [--since <id>]",
  '       issue new "title" [--body "text" | --body - < body.md] [--status backlog|todo] [--needs DEV-a]...',
  '       issue follow-up "what\'s left"   (a Done issue\'s work that needs another landing; `-` reads stdin)',
  "       issue runner restart",
  "       issue runner start [--wait]",
].join("\n")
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
      console.log(`issue: ${how === "running" ? `the runner is running (process ${pid})` : how === "starting" ? "a runner was started moments ago" : `started the runner in a background tab of the Rex session ${RUNNER_SESSION()}`}`)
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
if (cmd !== "ready" && cmd !== "thread" && cmd !== "new" && cmd !== "follow-up") die(cmd ? `no command ${cmd}\n${USAGE}` : USAGE, 2)

const block = process.env.REX_BLOCK || undefined
const issue = branchIssue()
const which = () => {
  if (!block && !issue) die("can't tell which issue this is: not in an agent's Rex pane, nor on a branch issue-<n>")
}

/** What to say of a request still in the queue: what it does once the runner gets to it, and what in
 *  the thread then shows it was done. */
const LATER: Partial<Record<Request["kind"], { does: string; shows: string }>> = {
  ready: { does: "the issue moves to In Review", shows: "your summary" },
  file: { does: "it's filed", shows: 'its "filed" note' },
  followUp: { does: "it's opened", shows: 'its "Follow-up:" note' },
}

/** Asks the runner and prints its answer, waiting up to `ms` for it. */
async function ask(req: Request & { id: string }, ms = 30000): Promise<never> {
  if (runnerPid() === null) {
    if (req.kind === "thread") die("the board's runner isn't running, so it can't read the thread: `issue runner start` starts it")
    enqueue(req)
    console.log(`issue: queued; the board's runner isn't running, so ${LATER[req.kind]?.does} when it starts (\`issue thread\` then shows it)`)
    process.exit(0)
  }
  const file = enqueue(req)
  for (let waited = 0; waited < ms; waited += 200) {
    const a = takeAnswer(req.id)
    if (a?.ok) {
      console.log(req.kind === "ready" ? `issue: ${a.text}` : a.text)
      process.exit(0)
    }
    if (a) die(req.kind === "ready" ? `the runner couldn't hand it off: ${a.error}` : a.error)
    await Bun.sleep(200)
  }
  // Not taken yet: a thread read later is no use, so it goes; anything else is still done.
  if (req.kind === "thread" && existsSync(file)) {
    rmSync(file, { force: true })
    die("the runner is busy and didn't get to it; try again in a minute")
  }
  console.log(req.kind === "thread" ? "issue: the runner didn't answer in time; try again" : `issue: queued; the runner hasn't answered yet, so check \`issue thread\` for ${LATER[req.kind]?.shows} before asking again`)
  process.exit(req.kind === "thread" ? 1 : 0)
}

if (cmd === "thread") {
  const a = parseThread(rest)
  if (typeof a === "string") throw die(`${a}\n${USAGE}`, 2)
  which()
  await ask({ kind: "thread", issue, ...(block ? { block } : {}), id: crypto.randomUUID(), ...a })
}
if (cmd === "new") {
  const a = await parseNew(rest)
  if (typeof a === "string") throw die(`${a}\n${USAGE}`, 2)
  which()
  await ask({ kind: "file", issue, ...(block ? { block } : {}), id: crypto.randomUUID(), title: a.title, status: a.status, ...(a.body ? { body: a.body } : {}), ...(a.needs.length ? { needs: a.needs } : {}) })
}

const text = (rest.length === 1 && rest[0] === "-" ? await Bun.stdin.text() : rest.join(" ")).trim()
if (cmd === "follow-up") {
  if (!text) die(`follow-up needs a title: what's left\n${USAGE}`, 2)
  which()
  // Its answer is where to work; a new worktree's setup can take a while.
  await ask({ kind: "followUp", issue, ...(block ? { block } : {}), text, id: crypto.randomUUID() }, 120000)
}
if (!text) die(`ready needs a summary of what changed\n${USAGE}`, 2)
which()

// Answered once its reviewer has started, whose worktree may need setting up first.
await ask({ kind: "ready", issue, ...(block ? { block } : {}), text, id: crypto.randomUUID() })
