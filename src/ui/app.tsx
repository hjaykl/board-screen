// The screen: Home (needs you + projects) → a project's board → an issue's thread, with the
// stacked split as the other layout. One App holds where Jacob is (src/ui/view.ts), what each key
// does (which key, where, is src/ui/keys.ts) and how the views are laid out; the views themselves are home.tsx, board.tsx, thread.tsx and
// help.tsx, and the overlays are in overlays/. The board and the agents come from the Store and the Watcher, which tell it when
// they change; what Jacob does goes through Actions (src/actions.ts).

import type {
  ScrollBoxRenderable,
  Selection,
  TextareaRenderable,
} from "@opentui/core"
import {
  useKeyboard,
  useRenderer,
  useTerminalDimensions,
} from "@opentui/react"
import { spawnSync } from "node:child_process"
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import {
  type Config,
  cwdFor as repoCwd,
  repoProblem,
} from "../config"
import type { History } from "../field"
import {
  blockerChoices,
  columnOf,
  family,
  firstLine,
  hisReview,
  type Issue,
  matchesQuery,
  milestoneOf,
  milestoneRows,
  milestoneText,
  type NeedsYou,
  needsYou,
  nextStatus,
  NO_MILESTONE,
  type Project,
  projectOf,
  projectRows,
  repoOf,
  reviewFacts,
  type Status,
  subIssues,
  type Team,
} from "../model"
import { stoppedQuestion } from "../resurrect"
import type { Todo } from "../todos"
import {
  askedNote,
  roundsFor,
} from "../review"
import { stuckText } from "../stuck"
import { verdictMark } from "../events"
import type { Store } from "../store"
import {
  type Actions,
  type LinearReader,
  noSubIssue,
  type Outcome,
} from "../actions"
import { linearQuestion } from "../linear-look"
import type { Watcher } from "../watch"
import {
  BOLD,
  fit,
  t,
  wrap,
} from "./theme"
import {
  command,
  tooLong,
} from "../field"
import { whyOf } from "../writes"
import { useField } from "./field"
import {
  copiedNote,
  copyText,
  HEAD,
  MSG,
  selectionText,
  TITLE,
} from "./copy"
import {
  Board,
  ProjectHead,
  projectHeadLines,
  Tabs,
} from "./board"
import {
  Home,
  type Note,
  noteLine,
  type ReviewRow,
  runnerMark,
} from "./home"
import { Help } from "./help"
import { BlockerPicker } from "./overlays/blockers"
import {
  FILTER_ROWS,
  FilterPicker,
  FilterRow,
} from "./overlays/filter"
import { FinishTodo } from "./overlays/finish"
import { LinearImport } from "./overlays/linear"
import {
  LOG_FIELD,
  LogField,
} from "./overlays/log"
import { MilestonePicker } from "./overlays/milestone"
import {
  NEW_ISSUE,
  NewIssue,
} from "./overlays/new"
import { Picker } from "./overlays/pick"
import { SearchField } from "./overlays/search"
import { NewTodo } from "./overlays/todo"
import {
  type Action,
  hintLine,
  hints,
  type KeyEvent,
  lookup,
  type MapName,
  press,
  type ThreadAt,
} from "./keys"
import { Thread } from "./thread"
import { useBoard } from "./use-board"
import { useFilter } from "./use-filter"
import { useHomeSelection } from "./use-home"
import { useLinearImport } from "./use-linear"
import { useLog } from "./use-log"
import { useMilestonePick } from "./use-milestone"
import { useThreadFocus } from "./use-thread"
import { useTodos } from "./use-todos"
import {
  type BoardView,
  type Mode,
  type Tab,
  TABS,
  type View,
} from "./view"
import {
  LINEAR,
  MILESTONE,
  PROJECT,
  REPO,
  STATUS,
} from "../labels"

/** The split's panes, in rows of the body (what the project's head, the filter row, search and the
 *  filter picker leave): the board's column heads and a card, and the thread's state line, a message
 *  and its field. At less, its panes drew over each other (DEV-10160). A thread's relation lines take
 *  only the rows left over beyond those (DEV-12262). */
const BOARD_ROWS = 3
const THREAD_ROWS = 8
const SPLIT_ROWS = BOARD_ROWS + 1 + THREAD_ROWS

/** `clipboard` puts copied text on the clipboard, `openUrl` opens a link (tests pass their own); true
 *  if it took it. `linear` reads Linear for I (DEV-13114); without it, I says Linear can't be read. */
export function App({ store, watcher, actions, config, history, clipboard, openUrl, linear }: { store: Store; watcher: Watcher; actions: Actions; config: Config; history?: History; clipboard?: (text: string) => boolean; openUrl?: (url: string) => boolean; linear?: () => LinearReader }) {
  useSyncExternalStore(store.subscribe, () => store.version)
  useSyncExternalStore(watcher.subscribe, () => watcher.version)
  const renderer = useRenderer()
  const { width, height } = useTerminalDimensions()

  const [stack, setStack] = useState<View[]>([{ kind: "home" }])
  const view = stack[stack.length - 1]!
  const [mode, setMode] = useState<Mode>("normal")
  const [split, setSplit] = useState(false)
  const [focusThread, setFocusThread] = useState(false)
  const [pick, setPick] = useState<{ id: string; at: number } | null>(null) // the A picker: whose agent, the highlighted profile
  const [note, setNote] = useState<Note | null>(null)
  const [ask, setAsk] = useState<{ text: string; yes: () => void; no?: () => void } | null>(null) // a yes/no question, in confirm mode
  const [slash, setSlash] = useState<{ raw: string; text: string; name: string } | null>(null) // an unlisted /command with words: command or post? in slash mode
  const [stoppedAsk, setStoppedAsk] = useState<{ id: string; text: string; resurrect: boolean } | null>(null) // resurrect or re-assign a stopped agent, in stopped mode
  const [frame, setFrame] = useState(0)
  const pending = useRef("") // the first key of gg, gt, gh, gb
  const field = useRef<TextareaRenderable>(null)
  const newField = useRef<TextareaRenderable>(null)
  const logField = useRef<TextareaRenderable>(null)
  const blockField = useRef<TextareaRenderable>(null)
  const [blocking, setBlocking] = useState<{ id: string; query: string; at: number } | null>(null) // the B picker: whose blockers, the search, the highlighted row
  const [changes, setChanges] = useState(false) // the field is open for what to change (x): sending it asks for changes
  const helpScroll = useRef<ScrollBoxRenderable>(null)
  const searchField = useRef<TextareaRenderable>(null)
  const [subOf, setSubOf] = useState<string | null>(null) // C: the parent of the sub-issue being made
  // What Jacob typed leaves a field only once it has arrived: a message the board has, a command that
  // was taken, an issue or to-do that was made (DEV-10164). Refused, it stays, to be fixed or sent again.
  // `busy` while the board hasn't answered, so a second enter doesn't send it twice.
  const busy = useRef(false)

  const issues = store.issues()
  const projects = store.projects()
  const working = watcher.working()
  const blocked = watcher.blocked()
  const needs = needsYou(issues, blocked)
  const milestones = store.milestones()
  const rows = projectRows(projects, issues, working, blocked, { milestones, todos: store.todos() })
  const byId = useMemo(() => new Map(issues.map((i) => [i.id, i])), [store.version])
  const kids = useMemo(() => subIssues(issues), [store.version])
  const youIds = new Set(needs.map((n) => n.issue.id))
  const familyOf = (i: Issue) => family(i, kids, youIds, working)

  // A spinner only while something works.
  useEffect(() => {
    if (!working.size) return
    const h = setInterval(() => setFrame((f) => f + 1), 120)
    return () => clearInterval(h)
  }, [working.size])

  // The board view on screen, or the one a thread was opened from: its project and tab decide the
  // issues that j/k and [ ] walk through.
  const place = stack.findLast((v): v is BoardView => v.kind === "board")
  const boardProject = place?.project ?? null
  const tab: Tab = place?.tab ?? "board"
  const filt = useFilter({ issues, projects, milestones, config, boardProject, setStack })
  const filter = filt.filter
  const narrow = width < 80
  const oneList = narrow || tab === "backlog"
  const board = useBoard({ issues, byId, kids, filter, tab, oneList, setNote })
  const { columns, flat, selected } = board
  const threadIssue = view.kind === "thread" ? (byId.get(view.id) ?? null) : split && view.kind === "board" ? selected : null
  // Jacob's to-dos (DEV-160): those an open issue waits on are in Needs you, the rest under it.
  const todos = useTodos({ store, actions, config, view, thread: view.kind === "thread" || (view.kind === "board" && split && focusThread) ? threadIssue : null, byId, boardProject, team: filter.team, busy, setNote, setMode, clearErr: () => clearErr() })
  const { waited, shown: shownTodos } = todos
  const home = useHomeSelection([...needs.map((n) => n.issue.id), ...waited.map((x) => `todo:${x.todo.id}`), ...shownTodos.map((x) => `todo:${x.id}`), ...rows.map((r) => r.project.id)])
  // The to-do on Home's selected row, if it is one's.
  const homeTodo: Todo | null = view.kind === "home" ? (waited[home.row - needs.length]?.todo ?? shownTodos[home.row - needs.length - waited.length] ?? null) : null
  // Home's first project row: under the Needs-you rows and the to-dos. Whatever finds Home's selected
  // project counts from here (enter, n), since the to-dos came between (DEV-160).
  const firstProject = needs.length + waited.length + shownTodos.length
  const homeProject = view.kind === "home" && home.row >= firstProject ? (rows[home.row - firstProject] ?? null) : null
  const failure = store.readError ?? watcher.error
  const status: Note | null = note ?? (failure ? { text: failure, bad: true } : null)
  const harness = threadIssue?.agent ? (config.profiles[threadIssue.agent]?.agent ?? threadIssue.agent) : null
  const focus = useThreadFocus({ issue: threadIssue, store, kids, setNote })
  const { relations, relAt, messages, msgFocus, scroll } = focus
  const blockFor = blocking ? (byId.get(blocking.id) ?? null) : null
  const choices = blockFor ? blockerChoices(issues, blockFor, blocking!.query) : []
  // A Done issue's answer on screen, its thread open (in the split, focused: passing over a card isn't
  // reading it) and read from the board: seen (DEV-10120). One that comes while the thread is already
  // open is seen at the next key, so a screen left open with nobody at it doesn't take it for read.
  // Help covers the thread: what comes behind it is seen once help closes.
  const reading = threadIssue && mode !== "help" && (view.kind === "thread" || focusThread) && (store.replies(threadIssue.id) ?? []).some((r) => r.agent) ? threadIssue.id : null
  const sawAnswer = () => void (reading && threadIssue && actions.seen(threadIssue))
  useEffect(sawAnswer, [reading])
  const logger = useLog({ store, log: config.log, field: logField, setNote, setMode })
  const mpick = useMilestonePick({ actions, byId, setNote, setMode })
  // Where Jacob is as of the last render, for an answer that comes later (I's follow-up).
  const here = useRef({ view, mode })
  here.current = { view, mode }
  const importer = useLinearImport({
    actions,
    config,
    linear,
    where: () => here.current,
    setNote,
    setMode,
    ask: (text, yes) => (setAsk({ text, yes }), setMode("confirm")),
    open: (i) => go({ kind: "thread", id: i.id }),
    clearErr: () => clearErr(),
  })
  const msg = useField(field, { issues, profiles: Object.keys(config.profiles), issue: threadIssue, harness, hide: threadIssue ? notFor(threadIssue) : [] }, history)

  const go = (v: View) => setStack((s) => [...s, v])
  const back = () => {
    if (mode !== "normal") return setMode("normal")
    if (split && focusThread) return setFocusThread(false)
    if (stack.length > 1) setStack((s) => s.slice(0, -1))
  }
  const quit = () => {
    watcher.stop()
    store.stop()
    renderer.destroy()
    process.exit(0)
  }
  const clearErr = () => {
    setNote(null)
    if (store.readError) store.clearReadError()
    watcher.error = null
  }

  // ---- copying

  // A note that goes by itself: "copied 3 lines".
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const flash = (text: string) => {
    const n = { text }
    setNote(n)
    if (noteTimer.current) clearTimeout(noteTimer.current)
    noteTimer.current = setTimeout(() => setNote((x) => (x === n ? null : x)), 2500)
  }
  // A note says what just happened, so it goes after a while: `› approved QAA-1099: merging` was
  // still there after the merge had failed (DEV-10160). A failure stays until the next key.
  useEffect(() => {
    if (!note || note.bad) return
    const h = setTimeout(() => setNote((x) => (x === note ? null : x)), NOTE_MS)
    return () => clearTimeout(h)
  }, [note])
  const copy = (text: string) => {
    if (!text) return
    if ((clipboard ?? ((s) => copyText(s, (x) => renderer.copyToClipboardOSC52(x))))(text)) flash(copiedNote(text))
    else setNote({ text: "couldn't reach the clipboard", bad: true })
  }
  // Letting go of a drag copies it; the selection stays highlighted until the next click or esc.
  const sourceOf = useRef<(id: string) => string | null>(() => null)
  sourceOf.current = (id) => {
    if (id.startsWith(MSG)) return messages.find((m) => MSG + m.id === id)?.text ?? null
    if (id.startsWith(HEAD)) return ((i) => (i ? `${i.key}  ${i.title}` : null))(byId.get(id.slice(HEAD.length)))
    if (id.startsWith(TITLE)) return byId.get(id.slice(TITLE.length))?.title ?? null
    return null
  }
  const copyRef = useRef(copy)
  copyRef.current = copy
  useEffect(() => {
    const onSelection = (sel: Selection) => {
      // A plain click selects nothing; a double or triple click selects a word or a line.
      if (sel.behavior === "cell" && sel.anchor.x === sel.focus.x && sel.anchor.y === sel.focus.y) return renderer.clearSelection()
      copyRef.current(selectionText(sel, (id) => sourceOf.current(id)))
    }
    renderer.on("selection", onSelection)
    return () => void renderer.off("selection", onSelection)
  }, [renderer])
  const issueText = (i: Issue) => `${i.key} ${i.title}`

  // ---- actions on an issue

  // A parent steps from the column it is shown in, which its sub-issues decide (columnOf, DEV-10063).
  // One shown in Done because they all are, its own task still open, completes with > (anything that
  // waits on it is waiting on that task) and steps back to In Review with <. A done issue says it
  // can't reopen, rather than a key that does nothing (a Done parent can show in Todo).
  const move = (i: Issue, dir: 1 | -1) => {
    // < > on a Done card did nothing and said nothing (DEV-10160), a Done parent shown elsewhere too.
    if (i.status === "done") return setNote({ text: `${i.key} is done and can't reopen: write in its thread, or make a follow-up issue`, bad: true })
    if (i.status === "canceled") return setNote({ text: `${i.key} is canceled: it moves no further`, bad: true })
    const from = columnOf(i, kids)
    const s = from === "done" ? (dir > 0 ? "done" : "review") : nextStatus(from, dir)
    if (s !== from || from === "done") void moveTo(i, s)
  }
  // What stops a move, or asks first, is Actions' (beforeMove), as `issue move` asks it: into Done asks
  // when the issue still waits on others, or its branch has work that isn't on main. Only a yes moves
  // it (and drops what it waits on).
  const moveTo = async (i: Issue, s: Status) => {
    const q = await actions.beforeMove(i, s, cwdFor(i), repoProblem(config, repoName(i)))
    if (q && "refused" in q) return setNote({ text: q.refused, bad: true })
    if (!q) return void actions.move(i, s, cwdFor(i)).then((moved) => {
      if (!moved) return // the watcher's error says why
      if (s === "todo" || s === "backlog") setNote({ text: watcher.startNote({ ...i, status: s }, true) })
    })
    field.current?.blur()
    setAsk({ text: q.question, yes: () => void actions.move(i, s, cwdFor(i), q.drop) })
    setMode("confirm")
  }
  // enter on a question about Linear (DEV-13125): its yes/no, rather than the thread (a key further).
  // A yes to Done may ask what a move to Done asks first.
  const answerLinear = (i: Issue) => {
    if (!i.linearAsk) return
    const said = (r: Outcome | { question: string; drop: string[] }) => {
      if ("question" in r) {
        setAsk({ text: r.question, yes: () => void actions.answerLinear(i, true, cwdFor(i), r.drop).then(said) })
        return setMode("confirm")
      }
      setNote("refused" in r ? { text: r.refused, bad: true } : { text: r.text })
    }
    field.current?.blur()
    setAsk({ text: linearQuestion(i.linearAsk.kind, store.labelOf(i.id, LINEAR) ?? "its Linear issue", i.key), yes: () => void actions.answerLinear(i, true, cwdFor(i)).then(said), no: () => void actions.answerLinear(i, false, cwdFor(i)).then(said) })
    setMode("confirm")
  }
  const repoName = (i: Issue) => store.labelOf(i.id, REPO) ?? repoOf(i, byId) // a sub-issue's, its parent's
  const cwdFor = (i: Issue) => repoCwd(config, repoName(i))
  // Assigning (A, /agent): an issue naming a repo that isn't there is assigned all the same, but
  // the runner won't start it (DEV-9967), so the status line says why now rather than later.
  const assign = (i: Issue, profile: string) => {
    const why = repoProblem(config, repoName(i))
    void actions.assign(i, profile, cwdFor(i)).then((text) => {
      if (text === null) return setNote(null) // not assigned: the watcher's error says why
      setNote(why && i.status !== "done" && i.status !== "canceled" ? { text: `${i.key} won't start: ${why}`, bad: true } : { text })
    })
  }
  // What works on an issue's repo (R, a, gd) is refused at once, with the reason, when it names one
  // that isn't there: not run against the cwd or a missing folder, which said "isn't a git repo"
  // (DEV-9967). True when refused.
  const noRepo = (i: Issue, what: string) => {
    const why = repoProblem(config, repoName(i))
    if (why) setNote({ text: `${i.key} can't ${what}: ${why}`, bad: true })
    return !!why
  }
  // Approving merges (the runner lands it); it asks first when the issue still waits on others, or
  // has nothing to land and the reviewer asked for changes.
  const approve = async (i: Issue) => {
    if (i.merging) return setNote({ text: `${i.key} is already being merged`, bad: true })
    if (noRepo(i, "merge")) return
    const approved = (ok: boolean) => void (ok && setNote({ text: `approved ${i.key}: merging` })) // else the watcher's error says why
    const q = await actions.beforeApprove(i, cwdFor(i))
    if (!q) return void actions.approve(i, cwdFor(i)).then(approved)
    field.current?.blur()
    setAsk({ text: q.question, yes: () => void actions.approve(i, cwdFor(i), q.drop).then(approved) })
    setMode("confirm")
  }
  // Restarts the runner: straight away when it's failing or down, after a yes when it looks fine.
  const restartRunner = () => {
    const go = () => (setNote({ text: "restarting the runner" }), void watcher.restartRunner())
    if (watcher.runner !== "running") return go()
    field.current?.blur()
    setAsk({ text: "The runner looks fine. Restart it anyway?", yes: go })
    setMode("confirm")
  }
  // What Jacob's review row shows: the worker's summary, the reviewer's verdict, the diff's size.
  const facts = (n: NeedsYou): ReviewRow | null => {
    if (n.kind !== "review") return null
    const f = reviewFacts(store.replies(n.issue.id) ?? [])
    return { ...f, diff: watcher.diffSize(n.issue, cwdFor(n.issue)) }
  }
  // A card in In Review shows the reviewer's latest verdict (src/events.ts), from its thread, its
  // round out of its project's review.rounds (DEV-15154).
  const verdictOf = (i: Issue) => (i.status === "review" ? verdictMark(store.replies(i.id) ?? [], roundsFor((k) => store.projectLabel(projectOf(i, byId), k))) : null)
  // A stuck agent's row says why (src/stuck.ts); one whose tab is gone, what resurrecting it offers.
  const reason = (n: NeedsYou) => (n.issue.stuck ? stuckText(n.issue.stuck, { turnAt: n.issue.turnAt, resurrect: watcher.choice(n.issue).resurrect }) : "")
  const review = async (i: Issue) => {
    if (noRepo(i, "be reviewed")) return
    if (await actions.review(i, cwdFor(i))) setNote({ text: askedNote(i.key, { name: config.reviewer, profile: config.profiles[config.reviewer]! }, i.agent ? (config.profiles[i.agent] ?? null) : null) })
  }
  // A stopped agent (its tab closed) is resurrected by writing to it: the question's r resurrects
  // the same conversation, A starts a new one. r is never a key of its own (it walks relation lines).
  const resurrect = (i: Issue) => {
    if (actions.resurrect(i, cwdFor(i)) === "queued") setNote({ text: `resurrecting ${i.key}'s ${i.agent ?? "agent"}` })
  }
  // Writing to a Done issue brought its agent back (DEV-828): the state line said it would.
  const resurrected = (i: Issue) => setNote({ text: `bringing back ${i.agent ?? "its agent"} on ${i.key} with your message (it stays Done)` })
  // Writing to a stopped agent: the message is on the board, and goes to whichever Jacob picks.
  const askStopped = (i: Issue) => {
    const c = watcher.choice(i)
    field.current?.blur()
    setStoppedAsk({ id: i.id, text: stoppedQuestion(i.key, i.agent ?? "agent", c), resurrect: c.resurrect })
    setMode("stopped")
  }
  const profiles = Object.keys(config.profiles)
  // A: the picker for an issue's agent. It keeps whose it is: on Home that's the row's, not the board's
  // selection.
  const startPick = (i: Issue) => {
    setPick({ id: i.id, at: Math.max(0, profiles.indexOf(config.defaultProfile)) })
    setMode("pick")
  }
  // B: the picker for an issue's blockers. Each enter adds or removes one on the board at once.
  const startBlockers = (i: Issue) => {
    if (i.status === "done" || i.status === "canceled") return setNote({ text: `${i.key} is ${i.status}: what it waits on can't change`, bad: true }) // as changeNeeds says
    field.current?.blur()
    setBlocking({ id: i.id, query: "", at: 0 })
    setMode("blockers")
  }
  const toggleBlocker = async () => {
    const i = blockFor
    const b = choices[blocking?.at ?? 0]
    if (!i || !b) return
    const has = i.needs.includes(b.id)
    const r = await (has ? actions.changeNeeds(i, [], [b.id]) : actions.changeNeeds(i, [b.id]))
    if ("refused" in r) return setNote({ text: r.refused, bad: true })
    setNote({ text: r.text })
    blockField.current?.setText("")
    setBlocking((x) => x && { ...x, query: "", at: 0 })
  }
  // Takes `sent` out of a field, leaving what he typed after it meanwhile; a field that holds something
  // else by now (another thread's) is left alone.
  const emptyField = (ta: TextareaRenderable | null, sent: string) => {
    if (!ta || !ta.plainText.startsWith(sent)) return
    ta.setText(ta.plainText.slice(sent.length))
    ta.gotoBufferEnd()
  }
  const taken = (raw: string) => {
    msg.history.add(raw)
    emptyField(field.current, raw)
    setChanges(false)
  }
  // A command isn't a message, so once taken it leaves typing: the keys are the issue's again, as the
  // header offers them (a approve), not letters in the field. (/edit is still writing one.)
  const leaveField = () => {
    field.current?.blur()
    setMode((m) => (m === "insert" ? "normal" : m))
  }
  // One of the agent's own commands, typed into its pane; it leaves the field once the runner has it.
  const toAgent = (i: Issue, raw: string, text: string) =>
    void actions.command(i, text).then((ok) => {
      if (!ok) return // it has no running agent: the watcher's error says so
      taken(raw)
      leaveField()
      setNote({ text: `sent ${text.split(" ")[0]} to ${i.agent}` })
    })
  const sendField = () => {
    const raw = field.current?.plainText ?? ""
    const text = raw.trim()
    if (!text || !threadIssue || busy.current) return
    clearErr() // the last try's
    const cmd = command(text, { profiles, harness })
    if (cmd?.kind === "bad") return setNote({ text: cmd.why, bad: true, typing: true })
    if (!cmd) return void post(threadIssue, raw, text, changes)
    // /changes where there's no review of his to answer was posted as a plain message (DEV-10160).
    if (cmd.kind === "screen" && cmd.name === "changes" && !hisReview(threadIssue)) return setNote({ text: `/changes: ${threadIssue.key} isn't in your review, so there are no changes to ask for · write to ${threadIssue.agent ?? "it"} instead`, bad: true, typing: true })
    if (cmd.kind === "screen" && cmd.name === "changes") return void post(threadIssue, raw, cmd.text, true)
    if (cmd.kind === "agent") return toAgent(threadIssue, raw, cmd.text)
    // "/review-pr 123" or "/tmp is full"? Only Jacob knows: asked while an agent runs to take it,
    // else posted as before (DEV-10740).
    if (cmd.kind === "unlisted") {
      if (!watcher.running(threadIssue)) return void post(threadIssue, raw, text, changes)
      field.current?.blur()
      setSlash({ raw, text: cmd.text, name: cmd.name })
      return setMode("slash")
    }
    taken(raw)
    if (cmd.name === "edit") return void editField()
    leaveField()
    if (cmd.name === "move") return void moveTo(threadIssue, cmd.status)
    if (cmd.name === "review") return void review(threadIssue)
    if (cmd.name === "agent" && cmd.profile) return assign(threadIssue, cmd.profile)
    startPick(threadIssue)
  }
  // Jacob's words, onto the board and to the issue's agent; `raw` is what the field holds. `asked` (x,
  // or /changes): an issue in his review goes back to In Progress. Writing alone is a question and
  // leaves it in his review (DEV-830).
  const post = async (i: Issue, raw: string, text: string, asked: boolean) => {
    const long = tooLong(text)
    if (long) return setNote({ text: `not sent: ${long}`, bad: true })
    msg.history.add(raw) // now, so ↑ has it even if he leaves the thread before the answer
    const was = hisReview(i)
    busy.current = true
    setNote({ text: "sending" })
    const r = await (asked ? actions.requestChanges(i, text, cwdFor(i)) : actions.message(i, text, cwdFor(i))).finally(() => (busy.current = false))
    if (r !== null && typeof r === "object") {
      const kept = field.current?.plainText.startsWith(raw)
      return setNote({ text: `not sent to ${i.key}: ${r.refused}${kept ? "" : " · ↑ in the field brings it back"}`, bad: true })
    }
    emptyField(field.current, raw)
    setNote(null)
    if (asked) {
      field.current?.blur()
      setChanges(false)
      setMode((m) => (m === "insert" ? "normal" : m))
    }
    if (r === "stopped") return askStopped(i)
    if (r === "resurrected") return resurrected(i)
    if (asked && was && store.labelOf(i.id, STATUS) === "progress") setNote({ text: `asked for changes on ${i.key}: back to In Progress${r === "sent" ? `, with ${i.agent ?? "its agent"}` : ""}` })
  }
  // ctrl+g: what a field holds, written in $EDITOR and put back (the message field's, or n's).
  const editField = async (ta: React.RefObject<TextareaRenderable | null> = field) => {
    const dir = mkdtempSync(join(tmpdir(), "board-screen-"))
    const file = join(dir, "message.md")
    writeFileSync(file, ta.current?.plainText ?? "")
    await renderer.suspend()
    spawnSync(process.env.VISUAL || process.env.EDITOR || "nvim", [file], { stdio: "inherit" })
    await renderer.resume()
    ta.current?.setText(readFileSync(file, "utf8").replace(/\n+$/, ""))
    ta.current?.focus()
  }
  // c: a new issue; C: a sub-issue of `of`, which a done or canceled issue can't take (its work is
  // over: more is a follow-up issue). The form stays open, with the title, until the issue is made.
  const startNew = (of: Issue | null = null) => {
    const no = of && noSubIssue(of)
    if (no) return setNote({ text: no, bad: true })
    field.current?.blur()
    setSubOf(of?.id ?? null)
    setMode("new")
  }
  const createIssue = async () => {
    const raw = newField.current?.plainText ?? ""
    const title = raw.trim()
    if (busy.current) return
    if (!title) return setMode("normal")
    clearErr() // the last try's
    const long = tooLong(title, "an issue's text")
    if (long) return setNote({ text: `not created: ${long}`, bad: true })
    const make = async (team: Team, labels: Record<string, string>, parent: Issue | null = null) => {
      busy.current = true
      setNote({ text: "creating" })
      let made: Issue
      try {
        made = await actions.create(title, { team, labels, parent })
      } catch (err) {
        return void setNote({ text: `not created: ${whyOf(err)}`, bad: true })
      } finally {
        busy.current = false
      }
      setNote(null)
      if (newField.current?.plainText === raw) setMode("normal")
      else emptyField(newField.current, raw) // he typed on: that's the next one's title
      return made
    }
    const parent = subOf ? (byId.get(subOf) ?? null) : null
    if (subOf) {
      // A sub-issue: Actions.create gives it its parent's team, repo and project.
      if (!parent) return setNote({ text: "its parent is gone from the board", bad: true })
      const made = await make(parent.team, {}, parent)
      if (!made) return
      board.unfold(parent.id)
      board.select(made.id)
      return setNote({ text: `${made.key} is a sub-issue of ${parent.key}` })
    }
    // The filter row's team, repo and milestone apply only where the row shows: on Home they're out of
    // sight, and a hidden repo label would start the agent in the wrong folder. A milestone (DEV-13974)
    // brings its project, so the issue is in it and the board still shows it.
    const onBoard = view.kind === "board"
    const team = (onBoard && config.teams.find((x) => x.key === filter.team)) || (selected && selected.team) || config.teams[0]!
    const labels: Record<string, string> = boardProject ? { [PROJECT]: boardProject } : {}
    if (onBoard && filter.repo) labels[REPO] = filter.repo
    const goal = onBoard && filter.milestone && filter.milestone !== NO_MILESTONE ? filter.milestone : null
    if (goal) (labels[PROJECT] = goal.slice(0, goal.lastIndexOf("/"))), (labels[MILESTONE] = goal.slice(goal.lastIndexOf("/") + 1))
    if (tab === "backlog") labels[STATUS] = "backlog"
    const made = await make(team, labels)
    if (!made) return
    // A kept search that the new title doesn't match would hide it at once: drop the search instead.
    if (!matchesQuery(made, filter.query)) setQuery("")
    board.select(made.id)
  }

  // n: today's log, in the project on screen (DEV-133): a thread's issue's (or its parent's), a
  // project's board, Home's project row. Elsewhere, in none.
  const startLog = () => {
    const shown = view.kind === "thread" || (split && focusThread) ? threadIssue : null
    field.current?.blur()
    // On Home: the selected project's row, or a to-do's own project (DEV-160).
    logger.start(shown ? projectOf(shown, byId) : view.kind === "board" ? boardProject : homeTodo ? homeTodo.project : (homeProject?.project.slug ?? null))
  }

  const switchTab = (dir: 1 | -1) => {
    if (view.kind !== "board") return
    const k = TABS.findIndex((x) => x.tab === view.tab)
    const next = TABS[(k + dir + TABS.length) % TABS.length]!.tab
    setStack((s) => [...s.slice(0, -1), { ...view, tab: next }])
  }

  const step = (dir: 1 | -1) => {
    // [ ] in a thread: the previous or next issue on the board it came from
    if (view.kind !== "thread") return
    const k = flat.findIndex((i) => i.id === view.id)
    const next = flat[k + dir]
    if (next) setStack((s) => [...s.slice(0, -1), { kind: "thread", id: next.id }])
  }

  // ---- the filter row

  // / searches the board on screen; from Home the whole board, from a thread the board it came from.
  const startSearch = () => {
    if (view.kind === "home") go({ kind: "board", project: null, tab: "board" })
    else if (view.kind === "thread") {
      const at = stack.findLastIndex((v) => v.kind === "board")
      setStack((s) => (at >= 0 ? s.slice(0, at + 1) : [...s, { kind: "board", project: null, tab: "board" }]))
    }
    field.current?.blur()
    setMode("search")
  }
  const setQuery = filt.setQuery
  const startFilter = () => (filt.start(), setMode("filter"))

  // ---- what each key does: which key, where, is src/ui/keys.ts

  const onThread = view.kind === "thread" || (view.kind === "board" && split && focusThread)
  // What an issue's keys act on: the thread's issue, the board's card, Home's Needs-you row.
  const target = onThread ? threadIssue : view.kind === "board" ? selected : view.kind === "home" ? (needs[home.row]?.issue ?? null) : null
  const keyMaps: MapName[] = [
    "anywhere",
    ...(view.kind === "home" ? (["home"] as const) : []),
    ...(view.kind === "board" ? (["boardview"] as const) : []),
    ...(onThread ? (["thread"] as const) : view.kind === "board" ? (["board"] as const) : []),
    ...(target ? (["issue"] as const) : []),
  ]
  // A question on the bottom line is answered by the next key, whatever it is.
  const endConfirm = () => (setMode("normal"), setAsk(null))
  const endStopped = () => {
    setMode("normal")
    setStoppedAsk(null)
    return stoppedAsk ? (byId.get(stoppedAsk.id) ?? null) : null
  }
  // The slash question's answer: the field still holds the text, so any other key goes back to it.
  const endSlash = (then: (s: NonNullable<typeof slash>, i: Issue) => void) => {
    setSlash(null)
    setMode("insert")
    if (slash && threadIssue) then(slash, threadIssue)
  }
  const leftStopped = (i: Issue) => setNote({ text: `your message is on the board; ${stoppedAsk!.resurrect ? "r resurrects" : "A re-assigns"} ${i.key}'s agent` })
  const write = () => (setChanges(false), setMode("insert"))
  // gx: a link of the focused message, else of the newest message that has one; again, its next.
  const linkAt = useRef<{ id: string; at: number } | null>(null)
  const openLink = () => {
    const m = msgFocus !== null ? messages[msgFocus] : messages.findLast((x) => linksIn(x.text).length)
    const links = m ? linksIn(m.text) : []
    if (!m || !links.length) return setNote({ text: msgFocus !== null ? "this message has no link · { } focuses another" : "no message here has a link" })
    const at = linkAt.current?.id === m.id ? (linkAt.current.at + 1) % links.length : 0
    linkAt.current = { id: m.id, at }
    const url = links[at]!
    const opened = (openUrl ?? openInBrowser)(url)
    setNote(opened ? { text: `opened ${url}${links.length > 1 ? ` (${at + 1} of ${links.length}: gx for the next)` : ""}` } : { text: `couldn't open ${url}`, bad: true })
  }
  const act: Record<Action, (key: KeyEvent) => void> = {
    quit,
    // anywhere
    allIssues: () => setStack((s) => [...s.filter((v) => v.kind === "home"), { kind: "board", project: null, tab: "board" }]),
    home: () => setStack([{ kind: "home" }]),
    search: startSearch,
    help: () => setMode("help"),
    // esc lets go of the innermost thing first: a selection, a relation line, the search, a message.
    escape: () => {
      if (renderer.hasSelection) return renderer.clearSelection()
      if (relAt !== null) return focus.dropRelation()
      if (view.kind === "board" && filter.query) return setQuery("")
      if (msgFocus !== null && onThread) return focus.dropMessage()
      back()
    },
    q: () => (stack.length > 1 ? back() : quit()),
    restartRunner,
    log: startLog,
    // Home
    homeDown: () => home.moveTo((r) => r + 1),
    homeUp: () => home.moveTo((r) => r - 1),
    homeFirst: () => home.moveTo(() => 0),
    homeLast: () => home.moveTo(() => home.rows - 1),
    homeOpen: () => {
      if (home.row < needs.length && needs[home.row]!.kind === "linear") answerLinear(needs[home.row]!.issue)
      else if (home.row < needs.length) go({ kind: "thread", id: needs[home.row]!.issue.id })
      else if (home.row < needs.length + waited.length) go({ kind: "thread", id: waited[home.row - needs.length]!.issues[0]!.id })
      else if (homeTodo) {
        // A to-do has no thread of its own here: enter opens the issue it came from, else says what it is.
        const from = homeTodo.from ? store.find(homeTodo.from) : null
        if (from) go({ kind: "thread", id: from.id })
        else setNote({ text: homeTodo.why ? firstLine(homeTodo.why) : `${homeTodo.title}: x when it's done` })
      } else if (homeProject) go({ kind: "board", project: homeProject.project.slug, tab: "board" })
    },
    newIssue: () => startNew(),
    importLinear: () => (field.current?.blur(), importer.start()),
    newTodo: () => (field.current?.blur(), todos.start()),
    finishTodo: () => todos.startFinish(homeTodo),
    allTodos: todos.toggleAll,
    // u: the project keeper writes the project's update now (DEV-100): Home's project row, or a project's view.
    keeper: () => {
      const slug = view.kind === "home" ? (homeProject?.project.slug ?? null) : view.kind === "board" ? boardProject : null
      if (!slug) return setNote({ text: view.kind === "home" ? "u asks the keeper for a project's update: on a project's row" : "u asks the keeper for a project's update: in a project's view" })
      const r = actions.keeper(slug)
      setNote("refused" in r ? { text: r.refused, bad: true } : { text: r.text })
    },
    // a board, either of the split's panes
    split: () => {
      if (!split && bodyH < SPLIT_ROWS) return setNote({ text: `the split needs ${SPLIT_ROWS} rows for the board and the thread; this view has ${Math.max(0, bodyH)}`, bad: true })
      setSplit(!split)
      setFocusThread(false)
    },
    panes: () => void (split && setFocusThread((f) => !f)),
    // the board
    boardLeft: () => board.move(-1, 0),
    boardRight: () => board.move(1, 0),
    boardDown: () => board.move(0, 1),
    boardUp: () => board.move(0, -1),
    boardFirst: () => board.move(0, -Infinity),
    boardLast: () => board.move(0, Infinity),
    boardOpen: () => void (selected && (split ? setFocusThread(true) : go({ kind: "thread", id: selected.id }))),
    tabBack: () => switchTab(-1),
    tabOn: () => switchTab(1),
    filter: startFilter,
    foldOpen: () => board.fold("o"),
    foldClose: () => board.fold("c"),
    foldToggle: () => board.fold("a"),
    foldAll: () => board.fold("R"),
    foldNone: () => board.fold("M"),
    // a thread
    write,
    requestChanges: () => {
      if (!threadIssue) return
      if (!hisReview(threadIssue)) return setNote({ text: `${threadIssue.key} isn't in your review: x requests changes on one that is` })
      setChanges(true)
      setMode("insert")
    },
    scrollDown: () => scroll.current?.scrollBy(1),
    scrollUp: () => scroll.current?.scrollBy(-1),
    pageDown: () => scroll.current?.scrollBy(0.5, "viewport"),
    pageUp: () => scroll.current?.scrollBy(-0.5, "viewport"),
    threadTop: () => scroll.current?.scrollTo(0),
    threadBottom: () => scroll.current?.scrollTo(scroll.current.scrollHeight),
    openLink,
    prevIssue: () => step(-1),
    nextIssue: () => step(1),
    prevMessage: () => focus.stepMessage(-1),
    nextMessage: () => focus.stepMessage(1),
    copyMessage: () => {
      const m = messages[msgFocus ?? messages.length - 1]
      if (m) copy(m.text)
    },
    relation: focus.nextRelation,
    // enter: the highlighted relation's thread, else the focused event's fold, else writing.
    threadEnter: () => {
      if (relAt !== null) {
        const r = relations[relAt]!
        focus.dropRelation()
        if (byId.has(r.id)) return go({ kind: "thread", id: r.id })
        return setNote(store.todo(r.id) ? { text: `${store.keyOf(r.id)} is a to-do of yours: x on its Home row finishes it` } : { text: `${store.keyOf(r.id)} isn't on this board`, bad: true })
      }
      if (msgFocus !== null && messages[msgFocus]?.fold) {
        const id = messages[msgFocus]!.id
        return focus.toggleFold(id)
      }
      write()
    },
    // an issue's (only dispatched when there is one)
    copyIssue: () => copy(issueText(target!)),
    assign: () => startPick(target!),
    review: () => void review(target!),
    blockers: () => startBlockers(target!),
    milestone: () => (field.current?.blur(), mpick.start(target!)),
    subIssue: () => startNew(target!),
    moveBack: () => move(target!, -1),
    moveOn: () => move(target!, 1),
    approve: () => (target!.status === "review" ? void approve(target!) : setNote({ text: `${target!.key} isn't in review: a approves one that is` })),
    diff: () => void (!noRepo(target!, "show a diff") && actions.openDiff(target!, cwdFor(target!))),
    agentTab: () => void actions.goTo(target!),
    // writing
    editor: () => void editField(),
    stopTyping: () => {
      field.current?.blur()
      setChanges(false)
      setMode("normal")
    },
    // the overlays
    closeNew: () => setMode("normal"),
    logEditor: () => void editField(logField),
    closeLog: () => setMode("normal"),
    closeTodo: () => setMode("normal"),
    closeLinear: importer.cancel,
    closeFinish: todos.cancelFinish,
    pickDown: () => setPick((p) => p && { ...p, at: Math.min(profiles.length - 1, p.at + 1) }),
    pickUp: () => setPick((p) => p && { ...p, at: Math.max(0, p.at - 1) }),
    pickAssign: () => {
      setMode("normal")
      const i = pick && byId.get(pick.id)
      if (i) assign(i, profiles[pick.at]!)
    },
    closePick: () => setMode("normal"),
    blockerDown: () => setBlocking((x) => x && { ...x, at: Math.min(choices.length - 1, x.at + 1) }),
    blockerUp: () => setBlocking((x) => x && { ...x, at: Math.max(0, x.at - 1) }),
    closeBlockers: () => (setMode("normal"), setBlocking(null)),
    milestoneDown: () => mpick.move(1),
    milestoneUp: () => mpick.move(-1),
    milestoneSet: () => void mpick.choose(),
    closeMilestone: mpick.close,
    dropSearch: () => (setQuery(""), setMode("normal")),
    filterDown: () => filt.move(1),
    filterUp: () => filt.move(-1),
    filterLeft: () => filt.switchField(-1),
    filterRight: () => filt.switchField(1),
    filterAll: filt.all,
    closeFilter: () => setMode("normal"),
    helpDown: () => helpScroll.current?.scrollBy(1),
    helpUp: () => helpScroll.current?.scrollBy(-1),
    helpPageDown: () => helpScroll.current?.scrollBy(0.5, "viewport"),
    helpPageUp: () => helpScroll.current?.scrollBy(-0.5, "viewport"),
    closeHelp: () => setMode("normal"),
    yes: () => (endConfirm(), ask?.yes()),
    no: () => (endConfirm(), ask?.no?.()),
    slashCommand: () => endSlash((s, i) => toAgent(i, s.raw, s.text)),
    slashPost: () => endSlash((s, i) => void post(i, s.raw, s.text, changes)),
    slashKeep: () => endSlash(() => {}),
    resurrect: () => {
      const i = endStopped()
      if (i) stoppedAsk!.resurrect ? resurrect(i) : leftStopped(i)
    },
    reassign: () => {
      const i = endStopped()
      if (i) startPick(i)
    },
    leaveStopped: () => {
      const i = endStopped()
      if (i) leftStopped(i)
    },
  }

  useKeyboard((key) => {
    sawAnswer()
    const always = lookup(["always"], key)
    if (always) return act[always](key)
    if (mode === "insert") {
      // The next key clears what was wrong with a command (`✕ move to what?`), and the line has its
      // hints back. Only that: a message the board refused may say so while he types the next one.
      if (note?.typing) setNote(null)
      if (msg.onKey(key)) return
    }
    // In a mode its map has the keys, and the rest go to its field (if it has one).
    if (mode !== "normal") {
      const a = lookup([mode], key)
      return void (a && act[a](key))
    }
    if (status) clearErr()
    const r = press(keyMaps, key, pending.current)
    pending.current = r && "pending" in r ? r.pending : ""
    if (r && "action" in r) act[r.action](key)
  })

  useEffect(() => {
    if (mode === "insert") (field.current?.focus(), msg.sync())
    if (mode === "new") newField.current?.focus()
    if (mode === "log") logField.current?.focus()
    if (mode === "todo") todos.newField.current?.focus()
    if (mode === "linear") importer.field.current?.focus()
    if (mode === "finish") todos.finishField.current?.focus()
    if (mode === "blockers") blockField.current?.focus()
    if (mode === "search") {
      searchField.current?.setText(filter.query)
      searchField.current?.gotoBufferEnd()
      searchField.current?.focus()
    }
  }, [mode])

  // ---- drawing

  // The top line's right-hand side: what needs Jacob, the feed, the runner, a new version.
  const needCount = needs.length + watcher.alerts.length + waited.length
  const others = [
    { s: needCount ? `  ● ${needCount} need you` : "  nothing needs you", c: needCount ? t.you : t.dim },
    ...(store.feed !== "live" ? [{ s: `  ◌ ${store.feed}`, c: t.bad }] : []),
  ]
  const fresh = watcher.newVersion ? [{ s: "  new version: reopen to update", c: t.you }] : []
  // A thread's title keeps TITLE_MIN cells (or all of it, if shorter): a failing runner's error,
  // which could take the whole line, is cut first (DEV-10160).
  const crumbW = Bun.stringWidth(crumbs(view, projects, byId, width))
  const keep = view.kind === "thread" ? Math.min(crumbW, TITLE_MIN) : view.kind === "home" ? crumbW : 0
  const runnerM = runnerMark(watcher, view.kind === "home", Date.now(), width - 2 - keep - [...others, ...fresh].reduce((n, x) => n + Bun.stringWidth(x.s), 0) - 2)
  const right = [...others, ...(runnerM ? [{ s: `  ${runnerM.text}`, c: runnerM.bad ? t.bad : t.dim }] : []), ...fresh]
  const rightW = right.reduce((n, x) => n + Bun.stringWidth(x.s), 0)
  const header = (
    <box height={1} flexDirection="row" paddingLeft={1} paddingRight={1}>
      {/* A thread's title is cut to the room the right-hand side leaves, with an ellipsis (DEV-10160). */}
      <text id={view.kind === "thread" ? HEAD + view.id : undefined} fg={t.text} attributes={BOLD} flexShrink={view.kind === "board" ? 0 : 1}>
        {crumbs(view, projects, byId, width, width - 2 - rightW)}
      </text>
      {view.kind === "board" ? <Tabs at={view.tab} /> : null}
      <box flexGrow={1} />
      <text selectable={false}>
        {right.map((x) => (
          <span key={x.s} fg={x.c}>
            {x.s}
          </span>
        ))}
      </text>
    </box>
  )

  // What a thread's issue is at, for its line of hints.
  const threadAt: ThreadAt = !threadIssue
    ? "other"
    : relAt !== null
      ? "relation"
      : hisReview(threadIssue)
        ? "review"
        : threadIssue.status === "done" || threadIssue.status === "canceled"
          ? "done"
          : threadIssue.status === "backlog" || threadIssue.status === "todo"
            ? "planning" // assigned or not: it has no tab or diff yet, and R is for work under way
            : threadIssue.agent
              ? "working"
              : "other"
  // A failure too long for the line takes a second one rather than being cut (DEV-10160).
  const noteText = status ? noteLine(status) : null
  const footerH = status?.bad && noteText && Bun.stringWidth(noteText) > width - 2 ? 2 : 1
  const footer = (
    <box height={footerH} paddingLeft={1}>
      {mode === "confirm" && ask ? (
        <text fg={t.you} selectable={false}>{fit(`? ${ask.text}  ${hintLine("confirm")}`, width - 2)}</text>
      ) : mode === "slash" && slash ? (
        <text fg={t.you} selectable={false}>{fit(`? Send ${slash.name} … to ${threadIssue?.agent ?? "the agent"} as a command, or post it?  ${hintLine("slash")}`, width - 2)}</text>
      ) : mode === "stopped" && stoppedAsk ? (
        <text fg={t.you} selectable={false}>{fit(`? ${stoppedAsk.text}`, width - 2)}</text>
      ) : (
        <text fg={status ? (status.bad ? t.bad : t.text) : t.dim} selectable={false}>{noteText ? wrap(noteText, width - 2, footerH) : fit((mode === "insert" && !changes && threadIssue && watcher.afterDone(threadIssue)?.hint) || hints(view, mode, split, focusThread, changes, threadAt, !!homeTodo), width - 2)}</text>
      )}
    </box>
  )

  // A project's board opens under the project's head: what it is, its branch, its latest update.
  const project = view.kind === "board" && boardProject ? (projects.find((p) => p.slug === boardProject) ?? null) : null
  const headRows = project ? milestoneRows(project.slug, milestones, issues, store.todos()) : []
  const head = project && !(split && focusThread) ? <ProjectHead project={project} width={width - 2} milestones={headRows} /> : null
  const row = view.kind === "board" ? (
    <FilterRow filter={filter} names={filt.nameOf} focus={mode === "filter" ? filt.field : null} searching={mode === "search"} found={board.found} elsewhere={board.elsewhere} tab={tab} width={width - 2} />
  ) : null
  // The search field and the filter picker sit under the board, which shrinks to make room, so it
  // stays whole while they change it.
  const overlayH = mode === "search" ? 1 : mode === "filter" ? 1 + Math.min(FILTER_ROWS, filt.values(filt.field).length) : 0
  // What c, A and B open takes lines from Home's list, so the row they act on stays in sight.
  const homeOverlayH = mode === "new" || mode === "todo" || mode === "finish" || mode === "linear" ? NEW_ISSUE : mode === "log" ? LOG_FIELD : mode === "pick" ? 1 + profiles.length : mode === "blockers" ? 2 + Math.max(1, choices.length) : mode === "milestone" ? 1 + mpick.choices.length : 0
  const bodyH = height - 1 - footerH - (head ? projectHeadLines(headRows) : 0) - (row ? 1 : 0) - overlayH
  // An issue's milestone as its thread's header shows it (DEV-13974): its name, or its slug marked
  // unknown when its project doesn't define it; a sub-issue's comes from its parent.
  const milestoneName = (i: Issue): string | null => {
    const slug = milestoneOf(i, byId)
    const where = projectOf(i, byId)
    if (!slug) return null
    const r = where ? milestoneRows(where, milestones, issues, store.todos()).find((x) => x.milestone.slug === slug) : null
    return r ? milestoneText(r, { count: false }) : `✕ ${slug} (unknown)`
  }
  // The open issue's thread: the whole body when zoomed, the lower half of the split.
  const thread = (i: Issue, relRows: number) => (
    <Thread
      issue={i}
      column={(x) => columnOf(x, kids)}
      diff={i.status === "review" ? watcher.diffSize(i, cwdFor(i)) : null}
      store={store}
      live={watcher.live(i)}
      stopped={watcher.stopped(i)}
      afterDone={watcher.afterDone(i)?.line ?? null}
      reviewing={watcher.reviewing(i)}
      reviewWait={watcher.reviewWait(i)}
      frame={frame}
      width={width}
      mode={mode}
      field={field}
      scroll={scroll}
      onSend={sendField}
      popup={msg.popup}
      length={msg.length}
      onField={msg.sync}
      relations={relations}
      relAt={relAt}
      relRows={relRows}
      msgAt={msgFocus}
      unfolded={focus.unfolded}
      byId={byId}
      changes={changes}
      milestone={milestoneName(i)}
    />
  )
  let body: React.ReactNode
  if (width < 40 || height < 12) body = <text fg={t.dim}>The terminal is too small ({width}×{height}); it needs 40×12.</text>
  else if (view.kind === "home") body = <Home needs={needs} alerts={watcher.alerts} waited={waited} todos={shownTodos} todoCount={todos.yours.length} facts={facts} reason={reason} rows={rows} row={home.row} width={width} height={Math.max(0, bodyH - homeOverlayH)} frame={frame} />
  else if (view.kind === "thread" && threadIssue)
    body = thread(threadIssue, bodyH - THREAD_ROWS)
  else if (view.kind === "thread") body = <text fg={t.dim}>This issue is gone from the board.</text>
  else if (split && threadIssue) {
    // Too short for both (the terminal shrank, or search opened): the pane with the keys has the
    // body. The thread stays mounted under the board, so its field keeps a draft (DEV-10160).
    const both = focusThread || bodyH >= SPLIT_ROWS
    // The thread's relation lines come on top of its rows: the board gives way to them down to its
    // own rows, and what is still short of room the thread caps (DEV-12262).
    const boardH = focusThread ? 1 : both ? Math.max(BOARD_ROWS, Math.min(Math.floor(bodyH / 2), bodyH - 1 - THREAD_ROWS - relations.length)) : Math.max(0, bodyH - 1)
    body = (
      <box flexDirection="column" flexGrow={1}>
        <box height={boardH} flexShrink={0}>
          {focusThread ? (
            <text fg={t.dim} selectable={false}>{fit(columns.map((c) => `${c.icon} ${c.name} ${c.count}`).join("   "), width - 2)}</text>
          ) : (
            <Board columns={columns} selected={selected} width={width} height={boardH} narrow={oneList} watcher={watcher} keyOf={store.keyOf.bind(store)} verdictOf={verdictOf} frame={frame} family={familyOf} open={board.open} />
          )}
        </box>
        {/* The lower pane's issue, on its rule: the selection moves it (DEV-10160). */}
        <box height={1} flexShrink={0}>
          <text fg={focusThread ? t.accent : t.faint} selectable={false}>{rule(threadIssue, width - 2, both ? "" : " · tab shows its thread")}</text>
        </box>
        <box flexDirection="column" flexGrow={1} visible={both}>
          {thread(threadIssue, bodyH - boardH - 1 - THREAD_ROWS)}
        </box>
      </box>
    )
  } else body = <Board columns={columns} selected={selected} width={width} height={bodyH} narrow={oneList} watcher={watcher} keyOf={store.keyOf.bind(store)} verdictOf={verdictOf} frame={frame} family={familyOf} open={board.open} empty={boardProject} filtered={!!(filter.query.trim() || filter.team || filter.milestone || filter.repo)} />

  return (
    <box flexDirection="column" width={width} height={height}>
      {/* Help hides the view rather than replacing it: the thread keeps its scroll and what's typed. */}
      <box flexDirection="column" width={width} height={height} visible={mode !== "help"}>
        {header}
        {/* Clipped: what doesn't fit above a picker must not run on under it, where NO_COLOR's picker,
            having no background, lets the message field's ▌ through as a second highlight (DEV-1251). */}
        <box flexGrow={1} flexDirection="column" paddingLeft={1} paddingRight={1} overflow="hidden">
          {head}
          {row}
          {body}
        </box>
        {mode === "new" ? (
          <NewIssue field={newField} team={(selected?.team ?? config.teams[0]!).key} project={boardProject} parent={subOf ? (byId.get(subOf) ?? null) : null} onSubmit={() => void createIssue()} />
        ) : null}
        {mode === "log" ? <LogField field={logField} project={logger.project} onSubmit={() => void logger.submit()} /> : null}
        {mode === "todo" ? (
          <NewTodo field={todos.newField} team={todos.place().team.key} project={todos.place().project} from={todos.place().from?.key ?? null} onSubmit={() => void todos.create()} />
        ) : null}
        {mode === "linear" ? <LinearImport field={importer.field} onSubmit={() => void importer.submit()} /> : null}
        {mode === "finish" && todos.finishing ? (
          <FinishTodo field={todos.finishField} todo={todos.finishing} waiting={todos.waitingKeys(todos.finishing.id)} width={width} onSubmit={() => void todos.finish()} />
        ) : null}
        {mode === "pick" && pick ? <Picker profiles={profiles} config={config} at={pick.at} /> : null}
        {mode === "blockers" && blockFor ? (
          <BlockerPicker
            field={blockField}
            issue={blockFor}
            choices={choices}
            at={blocking!.at}
            width={width}
            onQuery={() => setBlocking((x) => x && { ...x, query: blockField.current?.plainText ?? "", at: 0 })}
            onSubmit={() => void toggleBlocker()}
          />
        ) : null}
        {mode === "milestone" && mpick.issue && mpick.project ? <MilestonePicker issue={mpick.issue} project={projects.find((x) => x.slug === mpick.project)?.name ?? mpick.project} choices={mpick.choices} at={mpick.at} width={width} /> : null}
        {mode === "filter" ? <FilterPicker field={filt.field} values={filt.values(filt.field)} at={filt.at} width={width} /> : null}
        {mode === "search" ? <SearchField field={searchField} width={width} onQuery={() => setQuery(searchField.current?.plainText ?? "")} onSubmit={() => setMode("normal")} /> : null}
        {footer}
      </box>
      {mode === "help" ? <Help scroll={helpScroll} /> : null}
    </box>
  )
}

/** Where Jacob is, on the top line. Narrow, a project's view gives just its name, so the name isn't
 *  the part that's cut. A thread's title is cut to `room`, with an ellipsis. */
function crumbs(view: View, projects: Project[], byId: Map<string, Issue>, width = 120, room = width): string {
  if (view.kind === "home") return "Home"
  if (view.kind === "board" && view.project) {
    const name = fit(projects.find((p) => p.slug === view.project)?.name ?? view.project, Math.max(12, width - 40))
    return width < 100 ? name : `Projects › ${name}`
  }
  if (view.kind === "board") return "All issues"
  const i = byId.get(view.id)
  return i ? `${i.key}  ${fit(i.title, room - Bun.stringWidth(i.key) - 2)}` : `#${view.id}`
}

/** The fewest cells of a thread's key and title the top line keeps beside its right-hand side. */
const TITLE_MIN = 24

/** How long a note (not a failure) stays on the bottom line. */
const NOTE_MS = 5000

/** A pane's rule with the issue it shows: `─ DEV-3  Its title ─────…`, `w` cells. */
function rule(i: Issue, w: number, after = ""): string {
  const label = ` ${i.key}  ${fit(i.title, w - 8 - Bun.stringWidth(i.key) - Bun.stringWidth(after))}${after} `
  return "─" + label + "─".repeat(Math.max(0, w - 1 - Bun.stringWidth(label)))
}

/** The links in a message, in order: bare URLs and Markdown links' targets alike. What Markdown or a
 *  sentence puts after one isn't part of it (`**url**`, `url.`, a table's `|`, the `)` closing a
 *  link), but a URL's own balanced parentheses are (`…/Foo_(bar)`). */
export function linksIn(text: string): string[] {
  const trim = (url: string) => {
    for (;;) {
      const count = (c: string) => url.split(c).length - 1
      const next = /[.,;:!?*_'"]$/.test(url) || (url.endsWith(")") && count(")") > count("(")) || (url.endsWith("]") && count("]") > count("[")) ? url.slice(0, -1) : url
      if (next === url) return url
      url = next
    }
  }
  return [...new Set([...text.matchAll(/https?:\/\/[^\s<>`"'|]+/g)].map((m) => trim(m[0])))]
}

const openInBrowser = (url: string) => spawnSync(process.platform === "darwin" ? "open" : "xdg-open", [url], { stdio: "ignore" }).status === 0

/** The screen's own commands the / menu leaves out for an issue (DEV-10160): /review outside In
 *  Progress and In Review (cantReview says why, if typed all the same), /changes outside Jacob's
 *  review. */
function notFor(i: Issue): string[] {
  return [...(i.status === "progress" || i.status === "review" ? [] : ["review"]), ...(hisReview(i) ? [] : ["changes"])]
}
