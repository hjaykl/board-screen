// `issue` (bin/issue): the board from a shell. Two sides:
//
// The agents' own, about the issue they work on (its pane, $REX_BLOCK, the issue's rex.block, else
// its branch: issue-<n>, or any other name, which the runner finds as an issue's `branch` label, as
// with pull requests on, a name from the title: DEV-12673, DEV-13335). These never talk to the board: they ask the runner through the queue
// (src/requests.ts), wait a little for its answer (answers/<id>.json) and print that.
//   issue ready "what changed"   the work is finished: the summary is posted to the issue's thread
//                                and the issue moves to In Review (`-` reads the summary from stdin)
//   issue thread [--since <id>]  prints the issue's thread as Markdown, each message under who wrote
//                                it and its ID (--since: only the messages after that one)
//   issue new "title" [--body <text>|-] [--status backlog|todo] [--needs DEV-a]...
//                                files an issue in this issue's team and project, labelled from=<it>,
//                                in Backlog unless --status todo, noted in this issue's thread
//   issue follow-up "what's left"
//                                a Done issue's agent, resurrected by Jacob writing to it, has work
//                                that needs another landing (DEV-828): a follow-up issue linked to the
//                                Done one, which this agent moves onto; it says where to work (the
//                                first line is its title, the rest its text; `-` reads stdin)
//   issue log "what happened" [--decision]
//                                adds an entry to Jacob's daily log (DEV-12640): a note, or a decision
//                                with its reason, under this issue, with the agent as its author and
//                                the issue's project (`-` reads stdin)
//   issue suggest <act> [DEV-n] [value…] [--and <act> …]… --why "…" [--together] [--project p]
//                                a project's keeper, or the lead, puts a change to Jacob (DEV-147,
//                                src/suggestions.ts); the runner knows which it is from its pane
//   issue runner restart         stops the board's runner and starts a new one, from its pinned
//                                checkout (when the screen says it's failing, or it gave up); from
//                                main when main was moved back past it (a rollback, DEV-16822)
//   issue runner start [--wait]  starts the runner when none runs (Rex's config runs it, with --wait,
//                                when the Rex server starts: it waits up to a minute for Rex to answer)
//
// Jacob's (DEV-334): list, show, next, new (outside an agent's worktree and pane), edit, move,
// needs, cancel, reply, send, assign, resurrect, keeper, lead, focus (DEV-135), milestone, linear (an import from Linear,
// which this process reads itself with the keychain's key, DEV-13111), suggestions, accept, drop, in
// src/issue-cmd.ts, through the screen's own Actions. These read and write the board as Jacob, with
// the screen's credentials (bin/issue finds them as bin/board-screen does), and leave the runner what
// touches an agent, as the screen does. From a keeper's pane, or the lead's, only the reading ones run (DEV-147).

import { execFileSync } from "node:child_process"
import {
  existsSync,
  rmSync,
} from "node:fs"
import { join } from "node:path"
import {
  Actions,
  type Eyes,
} from "./actions"
import { loadConfig } from "./config"
import {
  readAsked,
  readBrief,
} from "./lead-read"
import { Linear } from "./linear"
import {
  fromBranch,
  parseLog,
  parseNew,
  parseThread,
} from "./issue-args"
import {
  isJacobCommand,
  jacob,
  type JacobCommand,
  needsPanes,
  refusedInPane,
  USAGE_JACOB,
} from "./issue-cmd"
import {
  ACTS,
  parseSuggest,
  suggesterOf,
} from "./suggestions"
import {
  REVIEW_BLOCK,
  REX_BLOCK,
} from "./labels"
import {
  enqueue,
  readDown,
  type Request,
  runnerPid,
  takeAnswer,
} from "./requests"
import {
  ensureRunner,
  restartRunner,
  RUNNER_SESSION,
  waitForRex,
} from "./start"
import { Store } from "./store"
import { Watcher } from "./watch"

// What `issue help` prints, in this order, not name order: the agents' own, then Jacob's.
const USAGE = [
  'usage: issue ready "what changed"   (or: issue ready - < summary.md)',
  "       issue thread [--since <id>]",
  '       issue new "title" [--body "text" | --body - < body.md] [--status backlog|todo] [--needs DEV-a]...',
  '       issue follow-up "what\'s left"   (a Done issue\'s work that needs another landing; `-` reads stdin)',
  '       issue log "what happened" [--decision]   (an entry in today\'s daily log; `-` reads stdin)',
  `       issue suggest <act> [DEV-n] [value…] [--and <act> [DEV-n] [value…]]… --why "…" [--together] [--project p]`,
  `                    (the keeper's or the lead's: a change for Jacob to accept or drop; the acts are ${ACTS.join(", ")}:`,
  "                    assign DEV-n [profile], cancel DEV-n [reason], milestone DEV-n <slug>|none, move DEV-n <column> [profile],",
  '                    needs DEV-n +DEV-a -DEV-b, new "title", todo "title"; at most 8 changes, a new or todo alone)',
  "       issue runner restart",
  "       issue runner start [--wait]",
  "Jacob's, on any issue:",
  USAGE_JACOB,
].join("\n")
const die = (why: string, code = 1): never => {
  console.error(`issue: ${why}`)
  process.exit(code)
}

/** What the branch checked out here says of the issue (fromBranch): issue-<n>'s, else its name. */
function branchIssue(): { issue: string; branch?: string } {
  try {
    return fromBranch(execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim())
  } catch {
    return { issue: "" }
  }
}
let read: ReturnType<typeof branchIssue> | undefined
const here = () => (read ??= branchIssue())

const [cmd, ...rest] = process.argv.slice(2)
if (cmd === "-h" || cmd === "--help" || cmd === "help") {
  console.log(USAGE)
  process.exit(0)
}

/** The board as the screen holds it, read as Jacob; dies when bin/issue found no credentials. */
async function board(): Promise<{ store: Store; config: ReturnType<typeof loadConfig> }> {
  if (!process.env.BOARD_URL || !process.env.BOARD_TOKEN) die("no board to reach: bin/issue reads its address and Jacob's caller from ~/.config/vb (VB_SETTINGS), as bin/board-screen does, and found none")
  let config: ReturnType<typeof loadConfig>
  try {
    config = loadConfig()
  } catch (err) {
    throw die((err as Error).message)
  }
  const store = new Store(config.teams, config)
  try {
    await store.load()
  } catch (err) {
    die(`couldn't read the board at ${process.env.BOARD_URL}: ${(err as Error).message}`)
  }
  return { store, config }
}

/** Jacob's commands that leave the runner nothing to do: one a line, in name order. */
const READS: readonly string[] = [
  "drop",
  "focus",
  "linear",
  "list",
  "next",
  "show",
  "suggestions",
  "todo",
]

/** Runs one of Jacob's commands (src/issue-cmd.ts) and exits with its answer. */
async function asJacob(c: JacobCommand, args: string[], held?: Awaited<ReturnType<typeof board>>): Promise<never> {
  const json = args.includes("--json")
  const { store, config } = held ?? (await board())
  // A keeper's pane (DEV-147), or the lead's: only reading runs, and a change is a suggestion.
  const refused = refusedInPane(c, args, suggesterOf(store, process.env.REX_BLOCK))
  if (refused) {
    store.stop()
    die(refused)
  }
  const said: string[] = []
  const watcher = new Watcher(store)
  let noPanes: string | null = null
  if (needsPanes(c, args)) {
    await watcher.look()
    noPanes = watcher.error
  }
  const eyes: Eyes = {
    agentRow: watcher.agentRow,
    blocked: () => watcher.blocked(),
    choice: watcher.choice,
    dead: () => watcher.dead(),
    listed: watcher.listed,
    running: watcher.running,
    say: (why) => void said.push(why),
    startNote: (i, moved) => watcher.startNote(i, moved),
    fullFor: (i) => watcher.fullFor(i),
  }
  let linear: Linear | null = null
  const r = await jacob(c, args.filter((a) => a !== "--json"), {
    actions: new Actions(store, eyes),
    brief: async (focus) =>
      readBrief(store, {
        asked: await readAsked(store),
        blocked: watcher.blocked(),
        cli: join(import.meta.dir, "../bin/issue"),
        ...(focus !== undefined ? { focus } : {}),
        log: config.log?.channel ?? null,
        profiles: Object.keys(config.profiles),
        start: watcher.startFacts(),
      }),
    config,
    eyes,
    json,
    linear: () => (linear ??= new Linear()),
    noPanes,
    ...(process.env.REX_BLOCK ? { pane: process.env.REX_BLOCK } : {}),
    said,
    stdin: () => Bun.stdin.text(),
    store,
  })
  store.stop()
  if (r.code === 0) console.log(r.out)
  else console.error(r.code === 2 || json ? r.out : `issue: ${r.out}`)
  // What touches an agent, or Done's clear-up, waits in the queue for the runner.
  if (r.code === 0 && !READS.includes(c) && !(c === "lead" && args.includes("--brief")) && runnerPid() === null) console.error("issue: the board's runner isn't running, so what it does next (starting, sending, clearing up) waits: `issue runner start` starts it")
  process.exit(r.code)
}

/** Whether `issue new` here is an agent filing from its issue: in an issue's worktree (on issue-<n>, or
 *  a branch that is an open issue's `branch` label), or in the pane of an issue's agent or reviewer.
 *  Anywhere else, such as a feature branch of Jacob's own, or a finished issue's branch he checked
 *  out, it's Jacob's. */
if (isJacobCommand(cmd) && cmd !== "new") await asJacob(cmd, rest)
// Without the board to ask (no credentials, or it can't be read), it's the agent's, as it always was;
// why it couldn't be read is kept, for when that can't tell the issue either.
let unread: string | null = null
if (cmd === "new" && !here().issue && process.env.BOARD_URL && process.env.BOARD_TOKEN) {
  const held = await (async () => {
    try {
      const config = loadConfig()
      const store = new Store(config.teams, config)
      await store.load()
      return { store, config }
    } catch (err) {
      unread = (err as Error).message
      return null
    }
  })()
  const block = process.env.REX_BLOCK
  const agents =
    (!!block && !!held?.store.issues().some((i) => held.store.labelOf(i.id, REX_BLOCK) === block || held.store.labelOf(i.id, REVIEW_BLOCK) === block)) ||
    (!!here().branch && !!held?.store.onBranch(here().branch!).some((i) => i.status !== "done" && i.status !== "canceled"))
  if (held && !agents) await asJacob("new", rest, held)
  held?.store.stop()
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
    const was = await restartRunner(undefined, (line) => console.log(`issue: ${line}`))
    console.log(`issue: ${was === null ? "no runner was running" : `stopped the runner (process ${was})`}; started a new one in a background tab`)
    process.exit(0)
  } catch (err) {
    die(`couldn't restart the runner: ${(err as Error).message}`)
  }
}
/** An agent's own commands, about its issue: one a line, in name order. */
const AGENTS_OWN: readonly (string | undefined)[] = [
  "follow-up",
  "log",
  "new",
  "ready",
  "suggest",
  "thread",
]
if (!AGENTS_OWN.includes(cmd)) die(cmd ? `no command ${cmd}\n${USAGE}` : USAGE, 2)

const block = process.env.REX_BLOCK || undefined
const { issue, branch } = here()
// A branch of another name than issue-<n> is only an agent's when the board says an issue is on it:
// when the board couldn't be read, `issue new` there may be Jacob's own, so it says why rather than
// queue it for the runner to refuse. With no credentials it goes by branch, as an agent's would.
const which = () => {
  if (block || issue || (branch && !unread)) return
  const where = branch ? `nor on issue-<n>, and whether ${branch} is an issue's branch needs the board` : "nor on an issue's branch"
  die(`can't tell which issue this is: not in an agent's Rex pane, ${where}${unread ? `; and as Jacob's, the board couldn't be read: ${unread}` : ""}`)
}

/** What to say of a request still in the queue: what it does once the runner gets to it, and what in
 *  the thread then shows it was done (an entry in the log shows in no thread). */
const LATER: Partial<Record<Request["kind"], { does: string; shows?: string }>> = {
  ready: { does: "the issue moves to In Review", shows: "your summary" },
  file: { does: "it's filed", shows: 'its "filed" note' },
  followUp: { does: "it's opened", shows: 'its "Follow-up:" note' },
  log: { does: "it's logged" },
  suggest: { does: "it's filed" },
}

/** Asks the runner and prints its answer, waiting up to `ms` for it. */
async function ask(req: Request & { id: string }, ms = 30000): Promise<never> {
  if (runnerPid() === null) {
    if (req.kind === "thread") die("the board's runner isn't running, so it can't read the thread: `issue runner start` starts it")
    enqueue(req)
    console.log(`issue: queued; the board's runner isn't running, so ${LATER[req.kind]?.does} when it starts${LATER[req.kind]?.shows ? " (`issue thread` then shows it)" : ""}`)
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
  // An entry shows nowhere an agent can read, and asked again it's logged twice.
  if (req.kind === "log") {
    console.log("issue: queued; the runner hasn't answered yet, but it will log it: don't ask again")
    process.exit(0)
  }
  // Asked again it is the same suggestion (its key), but the answer would say so: no need.
  if (req.kind === "suggest") {
    console.log("issue: queued; the runner hasn't answered yet, but it will file it: don't ask again")
    process.exit(0)
  }
  console.log(req.kind === "thread" ? "issue: the runner didn't answer in time; try again" : `issue: queued; the runner hasn't answered yet, so check \`issue thread\` for ${LATER[req.kind]?.shows} before asking again`)
  process.exit(req.kind === "thread" ? 1 : 0)
}

if (cmd === "thread") {
  const a = parseThread(rest)
  if (typeof a === "string") throw die(`${a}\n${USAGE}`, 2)
  which()
  await ask({ kind: "thread", issue, ...(block ? { block } : {}), ...(branch ? { branch } : {}), id: crypto.randomUUID(), ...a })
}
if (cmd === "new") {
  const a = await parseNew(rest)
  if (typeof a === "string") throw die(`${a}\n${USAGE}`, 2)
  which()
  await ask({ kind: "file", issue, ...(block ? { block } : {}), ...(branch ? { branch } : {}), id: crypto.randomUUID(), title: a.title, status: a.status, ...(a.body ? { body: a.body } : {}), ...(a.needs.length ? { needs: a.needs } : {}) })
}

if (cmd === "log") {
  const a = await parseLog(rest)
  if (typeof a === "string") throw die(`${a}\n${USAGE}`, 2)
  which()
  await ask({ kind: "log", issue, ...(block ? { block } : {}), ...(branch ? { branch } : {}), id: crypto.randomUUID(), ...a })
}

if (cmd === "suggest") {
  const a = parseSuggest(rest)
  if (typeof a === "string") throw die(`${a}\n${USAGE}`, 2)
  if (!block) die("only a project's keeper, or the lead, files a suggestion, from its own Rex pane, and this is no Rex pane ($REX_BLOCK is unset)")
  await ask({ kind: "suggest", block: block!, id: crypto.randomUUID(), parts: a.parts, why: a.why, ...(a.together ? { together: true } : {}), ...(a.project ? { project: a.project } : {}) })
}

const text = (rest.length === 1 && rest[0] === "-" ? await Bun.stdin.text() : rest.join(" ")).trim()
if (cmd === "follow-up") {
  if (!text) die(`follow-up needs a title: what's left\n${USAGE}`, 2)
  which()
  // Its answer is where to work; a new worktree's setup can take a while.
  await ask({ kind: "followUp", issue, ...(block ? { block } : {}), ...(branch ? { branch } : {}), text, id: crypto.randomUUID() }, 120000)
}
if (!text) die(`ready needs a summary of what changed\n${USAGE}`, 2)
which()

// Answered once its reviewer has started, whose worktree may need setting up first, and its branch
// rebased onto its base, after a fetch of up to 30s with pull requests on (DEV-15260): a conflict
// there is the answer, so it is worth the wait. Under the agents' own two-minute limit on a command.
await ask({ kind: "ready", issue, ...(block ? { block } : {}), ...(branch ? { branch } : {}), text, id: crypto.randomUUID() }, 90000)
