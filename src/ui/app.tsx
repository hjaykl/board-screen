// The screen: Home (needs you + projects) → a project's board → an issue's thread, and the lead's view (L), with the
// stacked split as the other layout. One App holds where Jacob is (src/ui/view.ts), what each key
// does (which key, where, is src/ui/keys.ts) and how the views are laid out; the views themselves are home.tsx, board.tsx, thread.tsx, lead.tsx and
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
import {
  basename,
  join,
} from "node:path"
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
import {
  columnOf,
  countsAs,
  family,
  firstLine,
  hisReview,
  type Issue,
  milestoneOf,
  milestoneRows,
  milestoneText,
  type NeedsYou,
  needsYou,
  nextStatus,
  passes,
  prAskWhat,
  prDraft,
  prFeedback,
  type Project,
  projectOf,
  projectRows,
  repoOf,
  reviewFacts,
  type Status,
  subIssues,
} from "../model"
import { stoppedQuestion } from "../resurrect"
import {
  GitHub,
  type Repo,
} from "../github"
import { originRepo } from "../runner/github"
import { stagesOf } from "../review"
import type { Todo } from "../todos"
import {
  askedNote,
  roundsFor,
} from "../review"
import { stuckText } from "../stuck"
import {
  familySummary,
  followable,
  topOf,
  viewKey,
} from "../sub-issues"
import {
  namedIssues,
  needsYouWhat,
} from "../next"
import {
  prUrl,
  verdictMark,
} from "../events"
import type { Store } from "../store"
import {
  type Actions,
  type LinearReader,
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
  History,
  tooLong,
} from "../field"
import {
  emptyField,
  useField,
} from "./field"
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
  statusName,
  Tabs,
} from "./board"
import {
  failedRuns,
  ownPr,
  prMatches,
  prNumbers,
} from "./pr-rows"
import { Prs } from "./prs"
import {
  type PrLink,
  type PrSource,
  usePrs,
} from "./use-prs"
import {
  Home,
  type Note,
  noteLine,
  type ReviewRow,
  runnerMark,
} from "./home"
import { Help } from "./help"
import { LeadView } from "./lead"
import { FilterRow } from "./overlays/filter"
import {
  overlayActions,
  overlayOf,
} from "./overlays/list"
import type { Given } from "./overlays/overlay"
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
import { useBlockers } from "./use-blockers"
import { useBoard } from "./use-board"
import { useSubIssues } from "./use-sub-issues"
import {
  openingViews,
  ViewPrefs,
} from "./view-prefs"
import { useFilter } from "./use-filter"
import { useHomeSelection } from "./use-home"
import { useSpend } from "./use-spend"
import { useLead } from "./use-lead"
import { useLinearImport } from "./use-linear"
import { useLog } from "./use-log"
import { useMilestonePick } from "./use-milestone"
import {
  type SuggestionRow,
  useNext,
} from "./use-next"
import { useNewIssue } from "./use-new-issue"
import { usePick } from "./use-pick"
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
  PR,
  PR_REF,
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
 *  if it took it. `editor` gives back text written in $EDITOR (ctrl+g, the lead's e), from what it starts
 *  with; tests pass their own. `linear` reads Linear for I (DEV-13114); without it, I says Linear can't be read.
 *  `github` and `origin` read the PRs tab's pull requests (DEV-12729): gh, and the GitHub repo of a
 *  folder's origin (tests pass fakes). `views` keeps which board views show sub-issues flat (DEV-17928)
 *  and the view to open on next time (DEV-18135); without it, they last only as long as the screen. */
export function App({
  actions,
  clipboard,
  config,
  editor,
  github,
  history,
  linear,
  openUrl,
  origin,
  store,
  views,
  watcher,
}: {
  actions: Actions
  clipboard?: (text: string) => boolean
  config: Config
  editor?: (text: string) => Promise<string | null>
  github?: GitHub
  history?: History
  linear?: () => LinearReader
  openUrl?: (url: string) => boolean
  origin?: (folder: string) => Promise<Repo | null>
  store: Store
  views?: ViewPrefs
  watcher: Watcher
}) {
  useSyncExternalStore(store.subscribe, () => store.version)
  useSyncExternalStore(watcher.subscribe, () => watcher.version)
  const renderer = useRenderer()
  const { width, height } = useTerminalDimensions()

  // Each opening is a new process: it opens on the view the last one closed on (DEV-18135).
  const prefs = useMemo(() => views ?? new ViewPrefs(null), [views])
  const [last] = useState(prefs.last)
  const [stack, setStack] = useState<View[]>(() => openingViews(last, store.issues(), store.projects()))
  const view = stack[stack.length - 1]!
  const [mode, setMode] = useState<Mode>("normal")
  const [split, setSplit] = useState(false)
  const [focusThread, setFocusThread] = useState(false)
  const [note, setNote] = useState<Note | null>(null)
  const [ask, setAsk] = useState<{ text: string; yes: () => void; no?: () => void } | null>(null) // a yes/no question, in confirm mode
  const [slash, setSlash] = useState<{ raw: string; text: string; name: string } | null>(null) // an unlisted /command with words: command or post? in slash mode
  const [stoppedAsk, setStoppedAsk] = useState<{ id: string; text: string; resurrect: boolean } | null>(null) // resurrect or re-assign a stopped agent, in stopped mode
  const [frame, setFrame] = useState(0)
  const pending = useRef("") // the first key of gg, gt, gh, gb
  const field = useRef<TextareaRenderable>(null)
  const logField = useRef<TextareaRenderable>(null)
  const [changes, setChanges] = useState(false) // the field is open for what to change (x): sending it asks for changes
  const helpScroll = useRef<ScrollBoxRenderable>(null)
  const searchField = useRef<TextareaRenderable>(null)
  // What Jacob typed leaves a field only once it has arrived: a message the board has, a command that
  // was taken, an issue or to-do that was made (DEV-10164). Refused, it stays, to be fixed or sent again.
  // `busy` while the board hasn't answered, so a second enter doesn't send it twice.
  const busy = useRef(false)

  const issues = store.issues()
  const projects = store.projects()
  const working = watcher.working()
  const blocked = watcher.blocked()
  const dead = watcher.dead()
  const needs = needsYou(issues, blocked, dead)
  const milestones = store.milestones()
  const rows = projectRows({
    blocked,
    dead,
    issues,
    milestones,
    projects,
    todos: store.todos(),
    working,
  })
  const byId = useMemo(() => new Map(issues.map((i) => [i.id, i])), [store.version])
  const kids = useMemo(() => subIssues(issues), [store.version])
  const youIds = new Set(needs.map((n) => n.issue.id))
  const familyOf = (i: Issue) => {
    const f = family(i, kids, youIds, working)
    // Flat, a parent's card sums up its sub-issues (DEV-17928). Their own cards are on the board, each
    // with its own mark, so the parent says ● you or a spinner only for itself: a stuck one is
    // counted in the summary (`1 stuck`) rather than hiding it behind ● you.
    return f && subs.flat ? { ...f, summary: familySummary(i, kids), you: youIds.has(i.id), working: false } : f
  }

  // What Jacob sent, for ↑ in every message field: a thread's and the lead's view's share it, as a shell's.
  const sent = useMemo(() => history ?? new History(), [history])
  // The lead's view (DEV-16997): its thread, its run, u, e and its field (DEV-149).
  const onLead = view.kind === "lead"
  const lead = useLead({ actions, edit: (text) => inEditor(text), history: sent, issues, open: onLead, profiles: Object.keys(config.profiles), setNote, store, watcher })

  // A spinner only while something works.
  const spinning = working.size + (lead.run.state === "working" ? 1 : 0)
  useEffect(() => {
    if (!spinning) return
    const h = setInterval(() => setFrame((f) => f + 1), 120)
    return () => clearInterval(h)
  }, [spinning])

  // The board view on screen, or the one a thread was opened from: its project and tab decide the
  // issues that j/k and [ ] walk through.
  const place = stack.findLast((v): v is BoardView => v.kind === "board")
  const boardProject = place?.project ?? null
  const filt = useFilter({
    boardProject,
    config,
    issues,
    milestones,
    projects,
    setStack,
    start: last?.filter,
  })
  const filter = filt.filter
  // The PRs tab is there while a project in view has pull requests on (DEV-12729): the board's own
  // project, else any. A view it was open on that loses it shows the board.
  const inView = boardProject ? [boardProject] : [...new Set([...projects.map((x) => x.slug), ...issues.map((i) => i.project).filter((x): x is string => !!x)])]
  const prProjects = new Set(inView.filter((slug) => stagesOf(store.projectSettings(slug)).prs))
  const tabs = TABS.filter((x) => x.tab !== "prs" || prProjects.size)
  const tab: Tab = place?.tab === "prs" && !prProjects.size ? "board" : (place?.tab ?? "board")
  const narrow = width < 80
  const oneList = narrow || tab === "backlog"
  // Nested or flat (DEV-17928), kept per board view: its project and the repo it is narrowed to.
  const subs = useSubIssues(prefs, viewKey(boardProject, filter.repo))
  const board = useBoard({
    byId,
    filter,
    flat: subs.flat,
    issues,
    kids,
    oneList,
    setNote,
    start: last?.card,
    tab,
  })
  const { columns, flat, selected } = board
  // Flat, a sub-issue's card names its nearest parent (DEV-17928); a parent label that loops or names
  // no issue makes no sub-issue (subIssues), so no chip either.
  const chipOf = (i: Issue) => (subs.flat && i.parent && kids.get(i.parent)?.some((k) => k.id === i.id) ? (byId.get(i.parent)?.title ?? null) : null)
  const onPrs = view.kind === "board" && tab === "prs"
  const threadIssue = view.kind === "thread" ? (byId.get(view.id) ?? null) : split && view.kind === "board" && !onPrs ? selected : null
  // The PRs tab's repos: those its projects' issues work in (and a project's own repo label), as the
  // filter's repo narrows them; an issue naming none works in the config's cwd. Its issues' pull
  // requests (its own and those it links, pr and pr.ref: DEV-12726), by their folder and number, link
  // each PR to the issue it's from.
  const repoName = (i: Issue) => store.labelOf(i.id, REPO) ?? repoOf(i, byId) // a sub-issue's, its parent's
  const prFolder = (name: string | null) => (name ? (config.repos[name] ?? name) : config.cwd)
  const prIssues = issues.filter((i) => prProjects.has(projectOf(i, byId) ?? ""))
  const prNames = [...new Set([...prIssues.map(repoName), ...[...prProjects].map((slug) => store.projectLabel(slug, REPO))])].filter((n) => !filter.repo || n === filter.repo)
  // Each PR's issue, best first: its own (the runner's, while pr.state is set), then one it closes,
  // then one it only refers to (pr.ref), whatever order the issues come in; at a tie, an open issue.
  const prLinks = new Map<string, PrLink>()
  for (const i of prIssues) {
    const closing = prNumbers(store.labelOf(i.id, PR))
    const ranked = [...closing.map((n, k) => ({ n, rank: k === 0 && ownPr(i, n) ? 0 : 1 })), ...prNumbers(store.labelOf(i.id, PR_REF)).map((n) => ({ n, rank: 2 }))]
    for (const { n, rank } of ranked) {
      const k = `${prFolder(repoName(i))}#${n}`
      const had = prLinks.get(k)
      const shut = (x: Issue) => x.status === "done" || x.status === "canceled"
      if (!had || rank < had.rank || (rank === had.rank && shut(had.issue) && !shut(i))) prLinks.set(k, { issue: i, rank })
    }
  }
  // Its own PRs closed without merging while it waits on him (in review): Yours, read by number.
  const closedOf = (folder: string) => prIssues.filter((i) => i.status === "review" && i.pr?.state === "closed" && prFolder(repoName(i)) === folder).map((i) => i.pr!.number)
  const prSources: PrSource[] = (prNames.length ? prNames : filter.repo ? [] : [null]).map((name) => ({ closed: closedOf(prFolder(name)), name: name ?? basename(config.cwd), folder: prFolder(name), problem: repoProblem(config, name) }))
  const gh = useMemo(() => github ?? new GitHub(), [github])
  const prs = usePrs({
    frame,
    github: gh,
    link: (folder, n) => prLinks.get(`${folder}#${n}`) ?? null,
    open: onPrs,
    origin: origin ?? originRepo,
    passes: (r) => prMatches(r, filter.query) && (!r.issue || passes(r.issue, { ...filter, query: "" }, r.issue.parent ? (byId.get(r.issue.parent) ?? null) : null, byId)),
    sources: prSources,
    working: (i) => watcher.live(i)?.state === "working",
  })
  // Jacob's to-dos (DEV-160): those an open issue waits on are in Needs you, the rest under it.
  const todos = useTodos({
    actions,
    boardProject,
    busy,
    byId,
    clearErr: () => clearErr(),
    config,
    setMode,
    setNote,
    store,
    team: filter.team,
    thread: view.kind === "thread" || (view.kind === "board" && split && focusThread) ? threadIssue : null,
    view,
  })
  const { waited, shown: shownTodos } = todos
  // Next (DEV-1095): the open suggestions, a canceled need's among Needs you, and where things stand,
  // which points to what is Jacob's move (an issue in Needs you, a to-do an issue waits on).
  const next = useNext({
    actions,
    ask: (text, yes) => (field.current?.blur(), setAsk({ text, yes }), setMode("confirm")),
    config,
    issues,
    noRepo: (i) => repoProblem(config, repoName(i)),
    setNote,
    store,
    watcher,
    yours: new Set([...needs.map((n) => n.issue.id), ...waited.map((x) => x.todo.id)]),
  })
  const needSugs = next.needsYou
  // Home's rows, in order: Needs you (its issues, the suggestions in it, the to-dos issues wait on),
  // Next, Your to-dos, the projects. Each place below counts from where its rows start.
  const atSugs = needs.length
  const atWaited = atSugs + needSugs.length
  const atNext = atWaited + waited.length
  const atTodos = atNext + next.nextIds.length
  const home = useHomeSelection([...needs.map((n) => n.issue.id), ...needSugs.map((x) => `sug:${x.s.id}`), ...waited.map((x) => `todo:${x.todo.id}`), ...next.nextIds, ...shownTodos.map((x) => `todo:${x.id}`), ...rows.map((r) => r.project.id)], last?.home)
  useEffect(() => {
    const { project: _, ...row } = filter // the board view's own
    prefs.keep({ card: place ? (selected?.id ?? null) : null, filter: row, home: home.id, stack })
  })
  const spend = useSpend({ store, config }) // what agents spent: a Done issue's, the month's (DEV-16807)
  const inRange = (from: number, n: number) => home.row >= from && home.row < from + n
  // The to-do on Home's selected row, if it is one's.
  const homeTodo: Todo | null = view.kind !== "home" ? null : inRange(atWaited, waited.length) ? waited[home.row - atWaited]!.todo : inRange(atTodos, shownTodos.length) ? shownTodos[home.row - atTodos]! : null
  // The suggestion on Home's selected row, if it is one's: in Needs you, or in Next (a part, when opened).
  const homeSug: SuggestionRow | null = view.kind !== "home" ? null : inRange(atSugs, needSugs.length) ? { s: needSugs[home.row - atSugs]!.s, part: null } : inRange(atNext, next.nextIds.length) ? next.nextAt[home.row - atNext]! : null
  // Home's first project row: under Needs you, Next and the to-dos. Whatever finds Home's selected
  // project counts from here (enter, n), since the to-dos came between (DEV-160).
  const firstProject = atTodos + shownTodos.length
  const homeProject = view.kind === "home" && home.row >= firstProject ? (rows[home.row - firstProject] ?? null) : null
  const failure = store.readError ?? watcher.error
  const status: Note | null = note ?? (failure ? { text: failure, bad: true } : null)
  const harness = threadIssue?.agent ? (config.profiles[threadIssue.agent]?.agent ?? threadIssue.agent) : null
  const focus = useThreadFocus({ issue: threadIssue, store, kids, setNote })
  const { relations, relLines, relAt, relStop, messages, msgFocus, scroll } = focus
  // What scrolls, and whose messages { } y gx go through: the lead's view's, else the thread's.
  const scrolled = onLead ? lead.scroll : scroll
  const shown = onLead ? lead : focus
  // What the thread's field held when L opened the lead's view, which replaces the thread: back in it
  // when that thread is on screen again (DEV-16997, review 1).
  const held = useRef<{ id: string; text: string } | null>(null)
  useEffect(() => {
    const h = held.current
    if (!h || onLead) return
    held.current = null
    // At its end, as emptyField leaves it, so what he types next goes after it (review 3).
    if (threadIssue?.id === h.id && field.current && !field.current.plainText) (field.current.setText(h.text), field.current.gotoBufferEnd())
  }, [view])
  // A Done issue's answer on screen, its thread open (in the split, focused: passing over a card isn't
  // reading it) and read from the board: seen (DEV-10120). One that comes while the thread is already
  // open is seen at the next key, so a screen left open with nobody at it doesn't take it for read.
  // Help covers the thread: what comes behind it is seen once help closes.
  const reading = threadIssue && mode !== "help" && (view.kind === "thread" || focusThread) && (store.replies(threadIssue.id) ?? []).some((r) => r.agent) ? threadIssue.id : null
  const sawAnswer = () => void (reading && threadIssue && actions.seen(threadIssue))
  useEffect(sawAnswer, [reading])
  const logger = useLog({ store, log: config.log, field: logField, setNote, setMode })
  const mpick = useMilestonePick({ actions, byId, setNote, setMode })
  const pick = usePick({ assign: (i, profile) => assign(i, profile), byId, config, setMode })
  const blocking = useBlockers({ actions, blur: () => field.current?.blur(), byId, issues, setNote, setMode })
  const newIssue = useNewIssue({
    actions,
    blur: () => field.current?.blur(),
    board,
    boardProject,
    busy,
    byId,
    clearErr: () => clearErr(),
    config,
    filter,
    onBoard: view.kind === "board",
    selected,
    setMode,
    setNote,
    setParent: (id) => filt.setParent(id),
    setQuery: (query) => setQuery(query),
    tab,
  })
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
  const msg = useField(field, { issues, profiles: Object.keys(config.profiles), issue: threadIssue, harness, hide: threadIssue ? notFor(threadIssue) : [] }, sent)

  const go = (v: View) => setStack((s) => [...s, v])
  const back = () => {
    if (mode !== "normal") return setMode("normal")
    // Only while the split is on screen: over it, the lead's view goes back to it as he left it (DEV-16997).
    if (split && focusThread && view.kind === "board") return setFocusThread(false)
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
    if (id.startsWith(MSG)) return (messages.find((m) => MSG + m.id === id) ?? lead.messages.find((m) => MSG + m.id === id))?.text ?? null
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
    const from = i.parked ? i.status : columnOf(i, kids) // a parked one is In Review, shown in Done (DEV-17906)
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
  // A yes/no question on a Needs-you row, answered by enter on it rather than opening the thread (a key
  // further). A yes to Done may ask what a move to Done asks first; `answer` takes that one's drop.
  const askYesNo = (text: string, answer: (yes: boolean, drop?: string[]) => Promise<Outcome | { question: string; drop: string[] }>) => {
    const said = (r: Outcome | { question: string; drop: string[] }) => {
      if ("question" in r) {
        setAsk({ text: r.question, yes: () => void answer(true, r.drop).then(said) })
        return setMode("confirm")
      }
      setNote("refused" in r ? { text: r.refused, bad: true } : { text: r.text })
    }
    field.current?.blur()
    setAsk({ text, yes: () => void answer(true).then(said), no: () => void answer(false).then(said) })
    setMode("confirm")
  }
  // A question about Linear (DEV-13125).
  const answerLinear = (i: Issue) => {
    if (i.linearAsk) askYesNo(linearQuestion(i.linearAsk.kind, store.labelOf(i.id, LINEAR) ?? "its Linear issue", i.key), (yes, drop) => actions.answerLinear(i, yes, cwdFor(i), drop, repoProblem(config, repoName(i))))
  }
  // Whether a merged PR he didn't open finishes it (DEV-12726).
  const answerMerged = (i: Issue) => {
    if (i.prAsk) askYesNo(`${prAskWhat(i.prAsk).replace(/: Done\?$/, "")}: is ${i.key} Done?`, (yes, drop) => actions.answerMerged(i, yes, cwdFor(i), drop, repoProblem(config, repoName(i))))
  }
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
    // Teammates' feedback waiting for his go (DEV-12718): a is no changes, the PR the team's again.
    if (prFeedback(i)) return void actions.noChanges(i).then((ok) => ok && setNote({ text: `no changes for ${i.key}: PR #${i.pr!.number} is the team's again` }))
    // A draft pull request: a marks it ready for review (DEV-12700), nothing to land or ask.
    if (prDraft(i)) return void (actions.markReady(i) && setNote({ text: `marking ${i.key}'s PR #${i.pr!.number} ready for review` }))
    // Parked (DEV-17906): approved already; O opens its pull request.
    if (i.parked) return setNote({ text: `${i.key} is approved and parked: O opens its pull request`, bad: true })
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
  const verdictOf = (i: Issue) => (i.status === "review" ? verdictMark(store.replies(i.id) ?? [], roundsFor(store.settingsFor(i, projectOf(i, byId)))) : null)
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
  const resurrected = (i: Issue) => setNote({ text: `bringing back ${i.agent ?? "its agent"} on ${i.key} with your message (it stays ${i.parked ? "parked" : "Done"})` })
  // Writing to a stopped agent: the message is on the board, and goes to whichever Jacob picks.
  const askStopped = (i: Issue) => {
    const c = watcher.choice(i)
    field.current?.blur()
    setStoppedAsk({ id: i.id, text: stoppedQuestion(i.key, i.agent ?? "agent", c), resurrect: c.resurrect })
    setMode("stopped")
  }
  // What arrived leaves the field, and the draft held for it while the lead's view is over its thread,
  // so it doesn't come back to be sent twice (DEV-10164; DEV-16997, review 2). What was typed after stays.
  const arrived = (i: Issue, raw: string) => {
    emptyField(field.current, raw)
    const h = held.current
    if (h?.id === i.id && h.text.startsWith(raw)) held.current = h.text.length > raw.length ? { id: h.id, text: h.text.slice(raw.length) } : null
  }
  const taken = (i: Issue, raw: string) => {
    msg.history.add(raw)
    arrived(i, raw)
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
      taken(i, raw)
      leaveField()
      setNote({ text: `sent ${text.split(" ")[0]} to ${i.agent}` })
    })
  const sendField = () => {
    if (onLead) return void lead.send()
    const raw = field.current?.plainText ?? ""
    const text = raw.trim()
    if (!text || !threadIssue || busy.current) return
    clearErr() // the last try's
    const cmd = command(text, { profiles: pick.profiles, harness })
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
    taken(threadIssue, raw)
    if (cmd.name === "edit") return void editField()
    leaveField()
    if (cmd.name === "move") return void moveTo(threadIssue, cmd.status)
    if (cmd.name === "review") return void review(threadIssue)
    if (cmd.name === "agent" && cmd.profile) return assign(threadIssue, cmd.profile)
    pick.start(threadIssue)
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
    arrived(i, raw)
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
  // Text written in $EDITOR, from what it starts with: the screen steps aside while it is open.
  const inEditor = async (text: string): Promise<string | null> => {
    if (editor) return editor(text)
    const dir = mkdtempSync(join(tmpdir(), "board-screen-"))
    const file = join(dir, "message.md")
    writeFileSync(file, text)
    await renderer.suspend()
    spawnSync(process.env.VISUAL || process.env.EDITOR || "nvim", [file], { stdio: "inherit" })
    await renderer.resume()
    return readFileSync(file, "utf8").replace(/\n+$/, "")
  }
  // ctrl+g: what a field holds, written in $EDITOR and put back (the message field's, or n's).
  const editField = async (ta: React.RefObject<TextareaRenderable | null> = field) => {
    const written = await inEditor(ta.current?.plainText ?? "")
    if (written !== null) ta.current?.setText(written)
    ta.current?.focus()
  }
  // enter on a suggestion in Next (DEV-1095): one that changes one issue opens it; several open into a
  // line a part, or close again; a new issue or a to-do has none, so the bottom line says why. On a
  // part, its issue.
  const openSuggestion = ({ s, part }: SuggestionRow) => {
    const ids = part ? (part.issue ? [part.issue] : []) : namedIssues(s)
    if (ids.length > 1) return next.toggle(s)
    const i = ids.length ? store.find(ids[0]!) : null
    if (i) return go({ kind: "thread", id: i.id })
    setNote({ text: ids.length ? `${next.keyOf(ids[0]!)} isn't on the board` : s.why ? firstLine(s.why) : `${s.line}: y does it, x drops it` })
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
    const k = tabs.findIndex((x) => x.tab === tab)
    const next = tabs[(k + dir + tabs.length) % tabs.length]!.tab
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
    if (view.kind === "home" || view.kind === "lead") go({ kind: "board", project: null, tab: "board" })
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

  const onThread = view.kind === "thread" || (view.kind === "board" && split && focusThread && !onPrs)
  // What an issue's keys act on: the thread's issue, the board's card, Home's Needs-you row. The PRs
  // tab has keys of its own instead (DEV-12729).
  const target = onThread ? threadIssue : onPrs ? null : view.kind === "board" ? selected : view.kind === "home" ? (needs[home.row]?.issue ?? (inRange(atSugs, needSugs.length) ? needSugs[home.row - atSugs]!.issue : null)) : null
  const keyMaps: MapName[] = onPrs
    ? ["anywhere", "prs"]
    : [
        "anywhere",
        ...(view.kind === "home" ? (["home"] as const) : []),
        ...(onLead ? (["lead"] as const) : []),
        ...(view.kind === "board" ? (["boardview"] as const) : []),
        ...(onThread ? (["thread"] as const) : view.kind === "board" ? (["board"] as const) : []),
        ...(target ? (["issue"] as const) : []),
      ]
  // The PRs tab's keys: the selected pull request's thread, its page, marking a draft ready (a
  // request to the runner, as a on its card), re-running its failed checks (gh, in the background).
  const browse = (url: string) => setNote((openUrl ?? openInBrowser)(url) ? { text: `opened ${url}` } : { text: `couldn't open ${url}`, bad: true })
  const prReady = () => {
    const r = prs.selected
    if (!r) return
    const n = r.pr.number
    if (!r.pr.draft) return setNote({ text: `PR #${n} is ready for review already: it's the team's to merge, on GitHub` })
    if (!r.issue) return setNote({ text: `PR #${n} isn't from the board: gx opens it, to mark it ready on GitHub` })
    if (!prDraft(r.issue) || r.issue.pr?.number !== n) return setNote({ text: `the board doesn't have PR #${n} as ${r.issue.key}'s draft: gx opens it, to mark it ready on GitHub`, bad: true })
    if (actions.markReady(r.issue)) setNote({ text: `marking ${r.issue.key}'s PR #${n} ready for review` })
  }
  const prRerun = () => {
    const r = prs.selected
    if (!r) return
    const n = r.pr.number
    const runs = failedRuns(r.pr)
    if (!runs.length) return setNote({ text: r.pr.checks.some((c) => c.state === "fail") ? `PR #${n}'s failed checks aren't GitHub Actions runs, so gh can't re-run them: gx opens it` : `PR #${n} has no failed checks to re-run` })
    setNote({ text: `re-running PR #${n}'s failed checks · a replay: it only fixes a flaky check` })
    void Promise.all(runs.map((id) => gh.rerunFailed(r.repo, id))).then(prs.refresh, (err: Error) => setNote({ text: `couldn't re-run PR #${n}'s checks: ${err.message}`, bad: true }))
  }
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
    // With no message focused, its pull request's, wherever its event is (DEV-12700: gx open PR).
    const { messages, msgFocus } = shown
    const pr = msgFocus === null && !onLead && threadIssue?.pr ? prUrl(store.replies(threadIssue.id) ?? [], threadIssue.pr.number) : null
    if (pr) return setNote((openUrl ?? openInBrowser)(pr) ? { text: `opened ${pr}` } : { text: `couldn't open ${pr}`, bad: true })
    const m = msgFocus !== null ? messages[msgFocus] : messages.findLast((x) => linksIn(x.text).length)
    const links = m ? linksIn(m.text) : []
    if (!m || !links.length) return setNote({ text: msgFocus !== null ? `this ${onLead ? "answer" : "message"} has no link · { } focuses another` : onLead ? "no answer here has a link" : "no message here has a link" })
    const at = linkAt.current?.id === m.id ? (linkAt.current.at + 1) % links.length : 0
    linkAt.current = { id: m.id, at }
    const url = links[at]!
    const opened = (openUrl ?? openInBrowser)(url)
    setNote(opened ? { text: `opened ${url}${links.length > 1 ? ` (${at + 1} of ${links.length}: gx for the next)` : ""}` } : { text: `couldn't open ${url}`, bad: true })
  }
  // What an overlay is drawn with and acts on, and the one that is open.
  const given: Given = {
    blocking,
    boardProject,
    byId,
    config,
    editField,
    filt,
    importer,
    logField,
    logger,
    mpick,
    newIssue,
    pick,
    projects,
    searchField,
    selected,
    setMode,
    todos,
    width,
  }
  const overlay = overlayOf(mode)
  const act: Record<Action, (key: KeyEvent) => void> = {
    ...overlayActions(given),
    quit,
    // anywhere
    allIssues: () => setStack((s) => [...s.filter((v) => v.kind === "home"), { kind: "board", project: null, tab: "board" }]),
    home: () => setStack([{ kind: "home" }]),
    // L: the lead's view, over wherever he is, so esc goes back there (DEV-16997).
    // A thread's draft is held while the lead's view is over it, and put back after (review 1).
    lead: () => {
      if (onLead) return
      const text = field.current?.plainText ?? ""
      held.current = threadIssue && text ? { id: threadIssue.id, text } : null
      lead.dropMessage() // a fresh look: y copies the newest answer
      go({ kind: "lead" })
    },
    search: startSearch,
    help: () => setMode("help"),
    // esc lets go of the innermost thing first: a selection, a relation line, the search, a message.
    escape: () => {
      if (renderer.hasSelection) return renderer.clearSelection()
      if (relAt !== null) return focus.dropRelation()
      // Closing an opened suggestion puts the selection on it first, so a part's row going doesn't
      // leave it on the next suggestion, where y would act on that one.
      if (view.kind === "home" && next.open) return (home.select(`sug:${next.open}`), next.close())
      if (view.kind === "board" && filter.query) return setQuery("")
      if (msgFocus !== null && onThread) return focus.dropMessage()
      if (onLead && lead.msgFocus !== null) return lead.dropMessage()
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
      else if (home.row < needs.length && needs[home.row]!.kind === "merged") answerMerged(needs[home.row]!.issue)
      else if (home.row < needs.length) go({ kind: "thread", id: needs[home.row]!.issue.id })
      else if (inRange(atSugs, needSugs.length)) go({ kind: "thread", id: needSugs[home.row - atSugs]!.issue.id })
      else if (inRange(atWaited, waited.length)) go({ kind: "thread", id: waited[home.row - atWaited]!.issues[0]!.id })
      else if (homeSug) openSuggestion(homeSug)
      else if (homeTodo) {
        // A to-do has no thread of its own here: enter opens the issue it came from, else says what it is.
        const from = homeTodo.from ? store.find(homeTodo.from) : null
        if (from) go({ kind: "thread", id: from.id })
        else setNote({ text: homeTodo.why ? firstLine(homeTodo.why) : `${homeTodo.title}: x when it's done` })
      } else if (homeProject) go({ kind: "board", project: homeProject.project.slug, tab: "board" })
    },
    newIssue: () => newIssue.start(),
    importLinear: () => (field.current?.blur(), importer.start()),
    newTodo: () => (field.current?.blur(), todos.start()),
    // x: on a suggestion's row it drops it (DEV-1095); else it finishes a to-do.
    finishTodo: () => (homeSug ? (home.select(`sug:${homeSug.s.id}`), next.drop(homeSug.s)) : todos.startFinish(homeTodo)),
    // y: on a suggestion's row it does it, all of it (DEV-1095); elsewhere it is an issue's y.
    homeYes: () => (homeSug ? (home.select(`sug:${homeSug.s.id}`), next.accept(homeSug.s)) : target && copy(issueText(target))),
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
    subIssuesMode: () => {
      const to = subs.toggle()
      // The card selected stays selected, by its ID: before any move the selection is only each mode's
      // first card, a different one. A sub-issue selected while flat has its parents' folds opened.
      if (selected) board.select(selected.id)
      if (to === "nested" && selected) board.reveal(selected.id)
      setNote({ text: to === "flat" ? "sub-issues flat: each in its own column, its parent named · zi nests them" : "sub-issues nested under their parents · zi shows them flat" })
    },
    followParent: () => {
      if (!selected) return
      // The highest parent this board shows: on a project's board, one of another project would
      // follow nothing here (the filter counts it as all).
      const top = followable(selected, byId, boardProject)
      if (top === selected && !kids.has(selected.id))
        return setNote({ text: topOf(selected, byId) === selected ? `${selected.key} has no sub-issues and no parent: nothing to follow` : `${selected.key}'s parent is in another project: nothing to follow on this board` })
      const again = filter.parent === top.id
      filt.setParent(again ? null : top.id)
      setNote({ text: again ? "following no parent: all issues" : `following ${top.key} and its sub-issues · P again shows all` })
    },
    // the PRs tab
    prsDown: () => prs.move(1),
    prsUp: () => prs.move(-1),
    prsFirst: () => prs.move(-Infinity),
    prsLast: () => prs.move(Infinity),
    prsOpen: () => void (prs.selected && (prs.selected.issue ? go({ kind: "thread", id: prs.selected.issue.id }) : browse(prs.selected.pr.url))),
    prsBrowse: () => void (prs.selected && browse(prs.selected.pr.url)),
    prsReady: prReady,
    prsRerun: prRerun,
    // a thread
    write,
    requestChanges: () => {
      if (!threadIssue) return
      if (!hisReview(threadIssue)) return setNote({ text: `${threadIssue.key} isn't in your review: x requests changes on one that is` })
      // His go on teammates' feedback (DEV-12718): the field opens with the go, to send as it is or edit
      // ("…but keep the old name"). What he had typed already stays.
      if (prFeedback(threadIssue) && !field.current?.plainText.trim()) (field.current?.setText(GO), field.current?.gotoBufferEnd())
      setChanges(true)
      setMode("insert")
    },
    scrollDown: () => scrolled.current?.scrollBy(1),
    scrollUp: () => scrolled.current?.scrollBy(-1),
    pageDown: () => scrolled.current?.scrollBy(0.5, "viewport"),
    pageUp: () => scrolled.current?.scrollBy(-0.5, "viewport"),
    threadTop: () => scrolled.current?.scrollTo(0),
    threadBottom: () => scrolled.current?.scrollTo(scrolled.current.scrollHeight),
    openLink,
    prevIssue: () => step(-1),
    nextIssue: () => step(1),
    prevMessage: () => shown.stepMessage(-1),
    nextMessage: () => shown.stepMessage(1),
    copyMessage: () => {
      const m = shown.messages[shown.msgFocus ?? shown.messages.length - 1]
      if (m) copy(m.text)
      else if (onLead) setNote({ text: "nothing here yet · u asks the lead what's next, i writes to it" })
    },
    // the lead's view
    askLead: lead.ask,
    editFocus: () => void lead.editFocus(),
    relation: focus.nextRelation,
    relationsOpen: () => focus.foldRelations("o"),
    relationsClose: () => focus.foldRelations("c"),
    relationsToggle: () => focus.foldRelations("a"),
    // enter: the highlighted relation's thread, else the focused event's fold, else writing.
    threadEnter: () => {
      if (relStop?.type === "more") return focus.foldRelations("o")
      if (relStop) {
        const r = relations[relStop.at]!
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
    assign: () => pick.start(target!),
    review: () => void review(target!),
    blockers: () => blocking.start(target!),
    milestone: () => (field.current?.blur(), mpick.start(target!)),
    subIssue: () => newIssue.start(target!),
    moveBack: () => move(target!, -1),
    moveOn: () => move(target!, 1),
    approve: () => (target!.status === "review" ? void approve(target!) : setNote({ text: `${target!.key} isn't in review: a approves one that is` })),
    openPr: () => void (!noRepo(target!, "open a pull request") && actions.openPrs([target!], cwdFor) && setNote({ text: `opening ${target!.key}'s pull request: its agent writes the description first` })),
    diff: () => void (!noRepo(target!, "show a diff") && actions.openDiff(target!, cwdFor(target!))),
    agentTab: () => void actions.goTo(target!),
    // writing
    editor: () => void editField(onLead ? lead.field : field),
    stopTyping: () => {
      field.current?.blur()
      lead.field.current?.blur()
      setChanges(false)
      setMode("normal")
    },
    // Help
    helpDown: () => helpScroll.current?.scrollBy(1),
    helpUp: () => helpScroll.current?.scrollBy(-1),
    helpPageDown: () => helpScroll.current?.scrollBy(0.5, "viewport"),
    helpPageUp: () => helpScroll.current?.scrollBy(-0.5, "viewport"),
    closeHelp: () => setMode("normal"),
    // the questions on the bottom line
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
      if (i) pick.start(i)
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
      if ((onLead ? lead.msg : msg).onKey(key)) return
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
    if (mode === "insert" && onLead) (lead.field.current?.focus(), lead.msg.sync())
    else if (mode === "insert") (field.current?.focus(), msg.sync())
    overlay?.focus?.(given)
  }, [mode])

  // ---- drawing

  // The top line's right-hand side: what needs Jacob, the feed, the runner, a new version.
  const needCount = needs.length + watcher.alerts.length + needSugs.length + waited.length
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
      {view.kind === "board" ? <Tabs at={tab} flat={subs.flat} tabs={tabs} /> : null}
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
      : prFeedback(threadIssue)
        ? "feedback"
      : prDraft(threadIssue)
        ? "pr"
      : threadIssue.parked && !threadIssue.parkedOpen
        ? "parked"
      : hisReview(threadIssue)
        ? "review"
        : threadIssue.status === "done" || threadIssue.status === "canceled"
          ? "done"
          : threadIssue.status === "backlog" || threadIssue.status === "todo"
            ? "planning" // assigned or not: it has no tab or diff yet, and R is for work under way
            : threadIssue.agent
              ? "working"
              : "other"
  const hintsFor = {
    at: threadAt,
    changes,
    focusThread,
    mode,
    split,
    suggestion: !!homeSug,
    todo: !!homeTodo,
    view: view.kind === "board" ? { ...view, tab } : view,
  }
  // A failure too long for the line takes a second one rather than being cut (DEV-10160).
  const noteText = status ? noteLine(status) : null
  const footerH = (status?.bad || status?.long) && noteText && Bun.stringWidth(noteText) > width - 2 ? 2 : 1
  const footer = (
    <box height={footerH} paddingLeft={1}>
      {mode === "confirm" && ask ? (
        <text fg={t.you} selectable={false}>{fit(`? ${ask.text}  ${hintLine("confirm")}`, width - 2)}</text>
      ) : mode === "slash" && slash ? (
        <text fg={t.you} selectable={false}>{fit(`? Send ${slash.name} … to ${threadIssue?.agent ?? "the agent"} as a command, or post it?  ${hintLine("slash")}`, width - 2)}</text>
      ) : mode === "stopped" && stoppedAsk ? (
        <text fg={t.you} selectable={false}>{fit(`? ${stoppedAsk.text}`, width - 2)}</text>
      ) : (
        <text fg={status ? (status.bad ? t.bad : t.text) : t.dim} selectable={false}>{noteText ? wrap(noteText, width - 2, footerH) : fit((mode === "insert" && !changes && !onLead && threadIssue && watcher.afterDone(threadIssue)?.hint) || hints(hintsFor), width - 2)}</text>
      )}
    </box>
  )

  // A project's board opens under the project's head: what it is, its branch, its latest update.
  const project = view.kind === "board" && boardProject ? (projects.find((p) => p.slug === boardProject) ?? null) : null
  const headRows = project ? milestoneRows(project.slug, milestones, issues, store.todos()) : []
  const head = project && !(split && focusThread) ? <ProjectHead project={project} width={width - 2} milestones={headRows} /> : null
  const row = view.kind === "board" ? (
    <FilterRow
      canceled={onPrs ? 0 : board.canceled}
      elsewhere={onPrs ? 0 : board.elsewhere}
      filter={filter}
      focus={mode === "filter" ? filt.field : null}
      found={onPrs ? prs.rows.length : board.found}
      names={filt.nameOf}
      searching={mode === "search"}
      tab={tab}
      width={width - 2}
    />
  ) : null
  // The search field and the filter picker sit under the board, which shrinks to make room, so it
  // stays whole while they change it.
  const overlayH = overlay?.boardLines?.(given) ?? 0
  // What c, A, B and others open takes lines from Home's list, so the row they act on stays in sight.
  const homeOverlayH = overlay?.homeLines?.(given) ?? 0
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
      column={(x) => countsAs(x, kids)} // what it is, not where its card is drawn: parked work isn't Done (DEV-17906)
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
      keys={onThread}
      relations={relations}
      relLines={relLines}
      relAt={relAt}
      relRows={relRows}
      msgAt={msgFocus}
      unfolded={focus.unfolded}
      byId={byId}
      changes={changes}
      milestone={milestoneName(i)}
      cost={spend.issue(i).header}
      doneCost={spend.issue(i).done}
    />
  )
  let body: React.ReactNode
  if (width < 40 || height < 12) body = <text fg={t.dim}>The terminal is too small ({width}×{height}); it needs 40×12.</text>
  else if (view.kind === "home")
    body = (
      <Home
        alerts={watcher.alerts}
        facts={facts}
        frame={frame}
        height={Math.max(0, bodyH - homeOverlayH)}
        lead={lead.morning}
        needs={needs}
        needSugs={needSugs.map((x) => ({ ...x, what: `${needsYouWhat(x.s, next.keyOf)} · y drop it` }))}
        next={next.data}
        reason={reason}
        row={home.row}
        rows={rows}
        spend={spend.month()}
        todoCount={todos.yours.length}
        todos={shownTodos}
        waited={waited}
        width={width}
      />
    )
  else if (view.kind === "lead")
    body = (
      <LeadView
        field={lead.field}
        frame={frame}
        height={bodyH}
        lead={lead.lead}
        length={lead.msg.length}
        live={lead.live}
        msgAt={lead.msgFocus}
        onField={lead.msg.sync}
        onSend={sendField}
        popup={lead.msg.popup}
        replies={lead.replies}
        run={lead.run}
        scroll={lead.scroll}
        typing={mode === "insert"}
        width={width}
        written={lead.written}
      />
    )
  else if (view.kind === "thread" && threadIssue)
    body = thread(threadIssue, bodyH - THREAD_ROWS)
  else if (view.kind === "thread") body = <text fg={t.dim}>This issue is gone from the board.</text>
  else if (onPrs) body = <Prs groups={prs.groups} height={bodyH} notes={prs.notes} repos={prs.repos} selected={prs.selected} status={(i) => statusName(countsAs(i, kids))} width={width - 2} />
  else if (split && threadIssue) {
    // Too short for both (the terminal shrank, or search opened): the pane with the keys has the
    // body. The thread stays mounted under the board, so its field keeps a draft (DEV-10160).
    const both = focusThread || bodyH >= SPLIT_ROWS
    // The thread's relation lines come on top of its rows: the board gives way to them down to its
    // own rows, and what is still short of room the thread caps (DEV-12262).
    const boardH = focusThread ? 1 : both ? Math.max(BOARD_ROWS, Math.min(Math.floor(bodyH / 2), bodyH - 1 - THREAD_ROWS - relLines.length)) : Math.max(0, bodyH - 1)
    body = (
      <box flexDirection="column" flexGrow={1}>
        <box height={boardH} flexShrink={0}>
          {focusThread ? (
            <text fg={t.dim} selectable={false}>{fit(columns.map((c) => `${c.icon} ${c.name} ${c.count}`).join("   "), width - 2)}</text>
          ) : (
            <Board
              chipOf={chipOf}
              columns={columns}
              family={familyOf}
              flat={subs.flat}
              frame={frame}
              height={boardH}
              keyOf={store.keyOf.bind(store)}
              narrow={oneList}
              open={board.open}
              selected={selected}
              tree={board.tree}
              verdictOf={verdictOf}
              watcher={watcher}
              width={width}
            />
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
  } else
    body = (
      <Board
        chipOf={chipOf}
        columns={columns}
        empty={boardProject}
        family={familyOf}
        flat={subs.flat}
        filtered={!!(filter.query.trim() || filter.team || filter.milestone || filter.repo || filter.parent)}
        frame={frame}
        height={bodyH}
        keyOf={store.keyOf.bind(store)}
        narrow={oneList}
        open={board.open}
        selected={selected}
        tree={board.tree}
        verdictOf={verdictOf}
        watcher={watcher}
        width={width}
      />
    )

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
        {overlay?.draw(given)}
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
  if (view.kind === "lead") return "Lead"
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

/** What `x` on teammates' feedback opens the field with (DEV-12718): his go, as the worker proposed. */
const GO = "Make the changes you proposed."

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
