// The screen: Home (needs you + projects) → a project's board → an issue's thread, with the
// stacked split as the other layout. One App holds where Jacob is (src/ui/view.ts), what the keys
// do and how the views are laid out; the views themselves are home.tsx, board.tsx, thread.tsx and
// overlays.tsx. The board and the agents come from the Store and the Watcher, which tell it when
// they change.

import type { ScrollBoxRenderable, Selection, TextareaRenderable } from "@opentui/core"
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { cwdFor as repoCwd, repoProblem, type Config } from "../config"
import type { History } from "../field"
import { COLUMNS, FILTER_FIELDS, ancestorIs, family, foldRows, repoOf, subIssues, blockerChoices, filterValues, matchesQuery, needsYou, nextStatus, passes, projectRows, reviewFacts, type Filter, type FilterField, type Issue, type NeedsYou, type Project, type Status, type Team } from "../model"
import { stoppedQuestion } from "../resurrect"
import { askedNote } from "../review"
import { stuckText } from "../stuck"
import { threadItems, verdictMark } from "../events"
import type { Store } from "../store"
import { hisReview, type Watcher } from "../watch"
import { BOLD, fit, t } from "./theme"
import { command, forAgent, tooLong } from "../field"
import { whyOf } from "../writes"
import { useField } from "./field"
import { MSG, TITLE, copiedNote, copyText, selectionText } from "./copy"
import { Board, ProjectHead, PROJECT_HEAD, Tabs, BACKLOG } from "./board"
import { Home, noteLine, runnerMark, type Note, type ReviewRow } from "./home"
import { BlockerPicker, FilterPicker, FilterRow, FILTER_ROWS, Help, NEW_ISSUE, NewIssue, Picker, SearchField } from "./overlays"
import { Thread } from "./thread"
import { TABS, type BoardView, type Mode, type Relation, type Tab, type View } from "./view"

// A key as the screen names it: a shifted letter as its capital.
const k0 = (key: { name: string; shift?: boolean }) => (key.shift && key.name.length === 1 ? key.name.toUpperCase() : key.name)

/** `clipboard` puts copied text on the clipboard (tests pass their own); true if it took it. */
export function App({ store, watcher, config, history, clipboard }: { store: Store; watcher: Watcher; config: Config; history?: History; clipboard?: (text: string) => boolean }) {
  useSyncExternalStore(store.subscribe, () => store.version)
  useSyncExternalStore(watcher.subscribe, () => watcher.version)
  const renderer = useRenderer()
  const { width, height } = useTerminalDimensions()

  const [stack, setStack] = useState<View[]>([{ kind: "home" }])
  const view = stack[stack.length - 1]!
  const [mode, setMode] = useState<Mode>("normal")
  const [split, setSplit] = useState(false)
  const [focusThread, setFocusThread] = useState(false)
  const [sel, setSel] = useState<string | null>(null) // the selected issue on a board
  const [homeSel, setHomeSel] = useState<{ id: string | null; at: number }>({ id: null, at: 0 }) // Home's row: what it is, and where it was
  const [pick, setPick] = useState<{ id: string; at: number } | null>(null) // the A picker: whose agent, the highlighted profile
  const [note, setNote] = useState<Note | null>(null)
  const [ask, setAsk] = useState<{ text: string; yes: () => void } | null>(null) // a yes/no question, in confirm mode
  const [revive, setRevive] = useState<{ id: string; text: string; resurrect: boolean } | null>(null) // resurrect or re-assign a stopped agent, in stopped mode
  const [frame, setFrame] = useState(0)
  const pending = useRef("") // the first key of gg, gt, gh, gb
  const field = useRef<TextareaRenderable>(null)
  const newField = useRef<TextareaRenderable>(null)
  const blockField = useRef<TextareaRenderable>(null)
  const [blocking, setBlocking] = useState<{ id: string; query: string; at: number } | null>(null) // the B picker: whose blockers, the search, the highlighted row
  const [changes, setChanges] = useState(false) // the field is open for what to change (x): sending it asks for changes
  const [rel, setRel] = useState<{ id: string; at: number } | null>(null) // the highlighted relation line in a thread (r)
  const [msgAt, setMsgAt] = useState<{ id: string; at: number } | null>(null) // the focused message in a thread ({ }), what y copies
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set()) // event lines opened (enter): reply IDs
  const scroll = useRef<ScrollBoxRenderable>(null)
  const helpScroll = useRef<ScrollBoxRenderable>(null)
  // The filter row: team and repo (the project is the board view's own) and the / search. Kept
  // across board views, and shown on each, so what's hidden is never a surprise.
  const [filt, setFilt] = useState<Omit<Filter, "project">>({ team: null, repo: null, query: "" })
  const [filtering, setFiltering] = useState<{ field: number; at: number }>({ field: 0, at: 0 }) // f: the field, and the highlighted value (0 = all)
  const searchField = useRef<TextareaRenderable>(null)
  // The board's open folds: parents whose sub-issues show under them (zo/zc/za, zR all, zM none).
  // Folded by default, so a parent is one card.
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  const [subOf, setSubOf] = useState<string | null>(null) // C: the parent of the sub-issue being made

  const issues = store.issues()
  const projects = store.projects()
  const working = watcher.working()
  const blocked = watcher.blocked()
  const needs = needsYou(issues, blocked)
  const rows = projectRows(projects, issues, working, blocked)
  // Home's selection stays on its issue or project when a row above it comes or goes, so `a` never
  // approves a neighbour that slid under it (DEV-1249); when its own row goes, the next takes its place.
  const homeIds = [...needs.map((n) => n.issue.id), ...rows.map((r) => r.project.id)]
  const homeClamp = (at: number) => Math.max(0, Math.min(homeIds.length - 1, at))
  const homeRowOf = (s: typeof homeSel) => {
    const at = s.id === null ? -1 : homeIds.indexOf(s.id)
    return at >= 0 ? at : homeClamp(s.at)
  }
  const homeRow = homeRowOf(homeSel)
  const setHomeRow = (to: (row: number) => number) =>
    setHomeSel((s) => {
      const at = homeClamp(to(homeRowOf(s)))
      return { id: homeIds[at] ?? null, at }
    })
  const homeId = homeIds[homeRow] ?? null
  useEffect(() => {
    // Until Jacob moves it, it's the top row, whatever that is.
    if (homeSel.id !== null && homeId !== null) setHomeSel({ id: homeId, at: homeRow })
  }, [homeId, homeRow])
  const byId = useMemo(() => new Map(issues.map((i) => [i.id, i])), [store.version])
  const kids = useMemo(() => subIssues(issues), [store.version])
  const parentOf = (i: Issue) => (i.parent ? (byId.get(i.parent) ?? null) : null)
  const youIds = new Set(needs.map((n) => n.issue.id))
  const familyOf = (i: Issue) => family(i, kids, youIds)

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
  const filter: Filter = { ...filt, project: boardProject }
  const statuses = tab === "backlog" ? [BACKLOG] : COLUMNS
  const inTab = (i: Issue, cols: { status: Status }[]) => cols.some((c) => c.status === i.status)
  const passing = (i: Issue) => passes(i, filter, parentOf(i))
  const onView = (i: Issue) => inTab(i, statuses) && passing(i)
  // A sub-issue is a card of its own only when none of its parents is on this view; otherwise it
  // is under its parent, shown when the parent's fold is open.
  const shown = (i: Issue) => onView(i) && !ancestorIs(i, byId, onView)
  const columns = statuses.map((c) => {
    const top = issues.filter((i) => i.status === c.status && shown(i)).sort((a, b) => (c.status === "done" ? Number(b.id) - Number(a.id) : Number(a.id) - Number(b.id)))
    const rows = foldRows(top, kids, open)
    return { ...c, count: top.length, issues: rows.map((r) => r.issue), depth: new Map(rows.map((r) => [r.issue.id, r.depth])) }
  })
  const flat = columns.flatMap((c) => c.issues)
  const depthOf = (i: Issue) => columns.find((c) => c.depth.has(i.id))?.depth.get(i.id) ?? 0
  const found = columns.reduce((n, c) => n + c.count, 0)
  // How many the search finds in the other tab, so a miss on this one says where to look.
  const elsewhere = filt.query.trim() ? issues.filter((i) => passing(i) && inTab(i, tab === "backlog" ? COLUMNS : [BACKLOG]) && !ancestorIs(i, byId, passing)).length : 0
  const repoNames = Object.keys(config.repos)
  const fieldValues = (f: FilterField) => [{ value: null as string | null, name: "all" }, ...filterValues(f, issues, projects, config.teams, repoNames)]
  const narrow = width < 80
  const oneList = narrow || tab === "backlog"
  const selected = (sel && flat.find((i) => i.id === sel)) || flat[0] || null
  const threadIssue = view.kind === "thread" ? (byId.get(view.id) ?? null) : split && view.kind === "board" ? selected : null
  const failure = store.readError ?? watcher.error
  const status: Note | null = note ?? (failure ? { text: failure, bad: true } : null)
  const harness = threadIssue?.agent ? (config.profiles[threadIssue.agent]?.agent ?? threadIssue.agent) : null
  const relations: Relation[] = threadIssue
    ? [
        ...(threadIssue.parent ? [{ kind: "parent" as const, id: threadIssue.parent }] : []),
        ...(kids.get(threadIssue.id) ?? []).map((k) => ({ kind: "sub" as const, id: k.id })),
        ...threadIssue.blockedBy.map((id) => ({ kind: "by" as const, id })), ...store.dependents(threadIssue.id).map((id) => ({ kind: "blocks" as const, id })),
      ]
    : []
  const relAt = rel && threadIssue && rel.id === threadIssue.id && rel.at < relations.length ? rel.at : null
  const blockFor = blocking ? (byId.get(blocking.id) ?? null) : null
  const choices = blockFor ? blockerChoices(issues, blockFor, blocking!.query) : []
  // The thread's messages, oldest first: the issue's own text, then its replies as the thread shows
  // them (an approval and its landing are one line). { } walk them.
  const messages: { id: string; text: string; fold?: boolean }[] = threadIssue
    ? [{ id: threadIssue.id, text: threadIssue.body || threadIssue.title }, ...threadItems(store.replies(threadIssue.id) ?? []).map((it) => ({ id: it.reply.id, text: it.reply.text, fold: it.type === "event" && it.fold !== null }))]
    : []
  const msgFocus = msgAt && threadIssue && msgAt.id === threadIssue.id && msgAt.at < messages.length ? msgAt.at : null
  // A Done issue's answer on screen, its thread open (in the split, focused: passing over a card isn't
  // reading it) and read from the board: seen (DEV-10120). One that comes while the thread is already
  // open is seen at the next key, so a screen left open with nobody at it doesn't take it for read.
  // Help covers the thread: what comes behind it is seen once help closes.
  const reading = threadIssue && mode !== "help" && (view.kind === "thread" || focusThread) && (store.replies(threadIssue.id) ?? []).some((r) => r.agent) ? threadIssue.id : null
  const sawAnswer = () => void (reading && threadIssue && watcher.seen(threadIssue))
  useEffect(sawAnswer, [reading])
  const msg = useField(field, { issues, profiles: Object.keys(config.profiles), issue: threadIssue, harness }, history)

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
  const copy = (text: string) => {
    if (!text) return
    if ((clipboard ?? ((s) => copyText(s, (x) => renderer.copyToClipboardOSC52(x))))(text)) flash(copiedNote(text))
    else setNote({ text: "couldn't reach the clipboard", bad: true })
  }
  // Letting go of a drag copies it; the selection stays highlighted until the next click or esc.
  const sourceOf = useRef<(id: string) => string | null>(() => null)
  sourceOf.current = (id) => {
    if (id.startsWith(MSG)) return messages.find((m) => MSG + m.id === id)?.text ?? null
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
  // { } in a thread: the previous or next message, scrolled into view.
  const stepMessage = (dir: 1 | -1) => {
    if (!threadIssue || !messages.length) return
    const at = Math.max(0, Math.min(messages.length - 1, msgFocus === null ? (dir < 0 ? messages.length - 1 : 0) : msgFocus + dir))
    setMsgAt({ id: threadIssue.id, at })
    scroll.current?.scrollChildIntoView(MSG + messages[at]!.id)
  }

  // ---- actions on an issue

  const move = (i: Issue, dir: 1 | -1) => {
    const s = nextStatus(i.status, dir)
    if (s !== i.status) void moveTo(i, s)
  }
  // Into Done asks first when the issue still waits on others, or its branch has work that isn't
  // on main. Only a yes moves it (and drops what it waits on).
  const moveTo = async (i: Issue, s: Status) => {
    const q = s === "done" && i.status !== "done" ? await watcher.beforeDone(i, cwdFor(i), repoProblem(config, repoName(i))) : null
    if (!q) return void watcher.move(i, s, cwdFor(i)).then((moved) => {
      if (!moved) return // the watcher's error says why
      if (s === "todo" || s === "backlog") setNote({ text: watcher.startNote({ ...i, status: s }, true) })
    })
    field.current?.blur()
    setAsk({ text: q.question, yes: () => void watcher.move(i, s, cwdFor(i), q.drop) })
    setMode("confirm")
  }
  const repoName = (i: Issue) => store.labelOf(i.id, "repo") ?? repoOf(i, byId) // a sub-issue's, its parent's
  const cwdFor = (i: Issue) => repoCwd(config, repoName(i))
  // Assigning (A, /agent): an issue naming a repo that isn't there is assigned all the same, but
  // the runner won't start it (DEV-9967), so the status line says why now rather than later.
  const assign = (i: Issue, profile: string) => {
    const why = repoProblem(config, repoName(i))
    void watcher.assign(i, profile, cwdFor(i)).then((text) => {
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
    const q = await watcher.beforeApprove(i, cwdFor(i))
    if (!q) return void watcher.approve(i, cwdFor(i)).then(approved)
    field.current?.blur()
    setAsk({ text: q.question, yes: () => void watcher.approve(i, cwdFor(i), q.drop).then(approved) })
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
  // A card in In Review shows the reviewer's latest verdict (src/events.ts), from its thread.
  const verdictOf = (i: Issue) => (i.status === "review" ? verdictMark(store.replies(i.id) ?? []) : null)
  // A stuck agent's row says why (src/stuck.ts); one whose tab is gone, what bringing it back offers.
  const reason = (n: NeedsYou) => (n.issue.stuck ? stuckText(n.issue.stuck, { turnAt: n.issue.turnAt, resurrect: watcher.choice(n.issue).resurrect }) : "")
  const review = async (i: Issue) => {
    if (noRepo(i, "be reviewed")) return
    if (await watcher.review(i, cwdFor(i))) setNote({ text: askedNote(i.key, { name: config.reviewer, profile: config.profiles[config.reviewer]! }, i.agent ? (config.profiles[i.agent] ?? null) : null) })
  }
  // A stopped agent (its tab closed) is brought back by writing to it: the question's r resurrects
  // the same conversation, A starts a new one. r is never a key of its own (it walks relation lines).
  const resurrect = (i: Issue) => {
    if (watcher.resurrect(i, cwdFor(i)) === "queued") setNote({ text: `resurrecting ${i.key}'s ${i.agent ?? "agent"}` })
  }
  // Writing to a Done issue brought its agent back (DEV-828): the state line said it would.
  const revived = (i: Issue) => setNote({ text: `bringing back ${i.agent ?? "its agent"} on ${i.key} with your message (it stays Done)` })
  // Writing to a stopped agent: the message is on the board, and goes to whichever Jacob picks.
  const askStopped = (i: Issue) => {
    const c = watcher.choice(i)
    field.current?.blur()
    setRevive({ id: i.id, text: stoppedQuestion(i.key, i.agent ?? "agent", c), resurrect: c.resurrect })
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
    if (i.status === "done" || i.status === "canceled") return setNote({ text: `${i.key} is ${i.status}: what it waits on can't change`, bad: true })
    field.current?.blur()
    setBlocking({ id: i.id, query: "", at: 0 })
    setMode("blockers")
  }
  const toggleBlocker = async () => {
    const i = blockFor
    const b = choices[blocking?.at ?? 0]
    if (!i || !b) return
    const has = i.needs.includes(b.id)
    const why = await store.setNeeds(i.id, has ? i.needs.filter((n) => n !== b.id) : [...i.needs, b.id])
    if (why) return setNote({ text: `${i.key} can't wait on ${b.key}: ${why}`, bad: true })
    setNote({ text: has ? `${i.key} no longer waits on ${b.key}` : `${i.key} waits on ${b.key}` })
    blockField.current?.setText("")
    setBlocking((x) => x && { ...x, query: "", at: 0 })
  }
  // r in a thread walks its relation lines; enter on one opens that issue's thread.
  const nextRelation = () => {
    if (!threadIssue || !relations.length) return setNote({ text: `${threadIssue?.key ?? "it"} has no sub-issues or blockers · C makes a sub-issue · B adds a blocker` })
    const at = relAt === null ? 0 : relAt + 1
    setRel(at < relations.length ? { id: threadIssue.id, at } : null)
  }
  // What Jacob typed leaves a field only once it has arrived: a message the board has, a command that
  // was taken, an issue that was made (DEV-10164). Refused, it stays, to be fixed or sent again. `busy`
  // while the board hasn't answered, so a second enter doesn't send it twice.
  const busy = useRef(false)
  // Takes `sent` out of a field, leaving what he typed after it meanwhile; a field that holds something
  // else by now (another thread's) is left alone.
  const emptyField = (ta: TextareaRenderable | null, sent: string) => {
    if (!ta || !ta.plainText.startsWith(sent)) return
    ta.setText(ta.plainText.slice(sent.length))
    ta.gotoBufferEnd()
  }
  const sendField = () => {
    const raw = field.current?.plainText ?? ""
    const text = raw.trim()
    if (!text || !threadIssue || busy.current) return
    clearErr() // the last try's
    const cmd = command(text, { profiles, harness })
    if (cmd?.kind === "bad") return setNote({ text: cmd.why, bad: true, typing: true })
    if (!cmd) return void post(threadIssue, raw, text, changes)
    if (cmd.kind === "screen" && cmd.name === "changes") return void post(threadIssue, raw, cmd.text, true)
    const taken = () => {
      msg.history.add(raw)
      emptyField(field.current, raw)
      setChanges(false)
    }
    // A command isn't a message, so once taken it leaves typing: the keys are the issue's again, as the
    // header offers them (a approve), not letters in the field. (/edit is still writing one.)
    const leave = () => {
      field.current?.blur()
      setMode((m) => (m === "insert" ? "normal" : m))
    }
    if (cmd.kind === "agent") {
      return void watcher.command(threadIssue, cmd.text).then((ok) => {
        if (!ok) return // it has no running agent: the watcher's error says so
        taken()
        leave()
        setNote({ text: `sent ${cmd.text.split(" ")[0]} to ${threadIssue.agent}` })
      })
    }
    taken()
    if (cmd.name === "edit") return void editField()
    leave()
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
    const r = await (asked ? watcher.requestChanges(i, text, forAgent(text, issues), cwdFor(i)) : watcher.message(i, text, forAgent(text, issues), cwdFor(i))).finally(() => (busy.current = false))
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
    if (r === "revived") return revived(i)
    if (asked && was && store.labelOf(i.id, "status") === "progress") setNote({ text: `asked for changes on ${i.key}: back to In Progress${r === "sent" ? `, with ${i.agent ?? "its agent"}` : ""}` })
  }
  const editField = async () => {
    const dir = mkdtempSync(join(tmpdir(), "board-screen-"))
    const file = join(dir, "message.md")
    writeFileSync(file, field.current?.plainText ?? "")
    await renderer.suspend()
    spawnSync(process.env.VISUAL || process.env.EDITOR || "nvim", [file], { stdio: "inherit" })
    await renderer.resume()
    field.current?.setText(readFileSync(file, "utf8").replace(/\n+$/, ""))
    field.current?.focus()
  }
  // c: a new issue; C: a sub-issue of `of`, which a done or canceled issue can't take (its work is
  // over: more is a follow-up issue). The form stays open, with the title, until the issue is made.
  const startNew = (of: Issue | null = null) => {
    if (of && (of.status === "done" || of.status === "canceled")) return setNote({ text: `${of.key} is ${of.status === "done" ? "done" : "canceled"}: more work is a follow-up issue, not a sub-issue`, bad: true })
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
    const make = async (team: Team, labels: Record<string, string>) => {
      busy.current = true
      setNote({ text: "creating" })
      let made: Issue
      try {
        made = await store.createIssue(team, title, labels)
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
      // A sub-issue: in its parent's team, labelled parent=<id> and with its parent's repo (so its
      // agent works where the parent's branch is); its project comes from the parent. It waits in
      // the backlog with a backlog parent.
      if (!parent) return setNote({ text: "its parent is gone from the board", bad: true })
      const repo = repoOf(parent, byId)
      const made = await make(parent.team, { parent: parent.id, ...(repo ? { repo } : {}), ...(parent.status === "backlog" ? { status: "backlog" } : {}) })
      if (!made) return
      setOpen((s) => new Set(s).add(parent.id))
      setSel(made.id)
      return setNote({ text: `${made.key} is a sub-issue of ${parent.key}` })
    }
    // The filter row's team and repo apply only where the row shows: on Home they're out of sight,
    // and a hidden repo label would start the agent in the wrong folder.
    const onBoard = view.kind === "board"
    const team = (onBoard && config.teams.find((x) => x.key === filt.team)) || (selected && selected.team) || config.teams[0]!
    const labels: Record<string, string> = boardProject ? { project: boardProject } : {}
    if (onBoard && filt.repo) labels.repo = filt.repo
    if (tab === "backlog") labels.status = "backlog"
    const made = await make(team, labels)
    if (!made) return
    // A kept search that the new title doesn't match would hide it at once: drop the search instead.
    if (!matchesQuery(made, filt.query)) setQuery("")
    setSel(made.id)
  }

  // ---- moving the board selection

  const moveSel = (dx: number, dy: number) => {
    if (!flat.length) return
    if (oneList) {
      const k = Math.max(0, flat.indexOf(selected!))
      return setSel(flat[Math.max(0, Math.min(flat.length - 1, k + dy))]!.id)
    }
    let ci = Math.max(0, columns.findIndex((c) => c.issues.includes(selected!)))
    let ri = columns[ci]!.issues.indexOf(selected!)
    if (dx) {
      for (let n = ci + dx; n >= 0 && n < columns.length; n += dx) {
        if (columns[n]!.issues.length) {
          ci = n
          ri = Math.min(ri, columns[n]!.issues.length - 1)
          break
        }
      }
    }
    if (dy === Infinity) ri = columns[ci]!.issues.length - 1
    else if (dy === -Infinity) ri = 0
    else ri = Math.max(0, Math.min(columns[ci]!.issues.length - 1, ri + dy))
    setSel(columns[ci]!.issues[ri]!.id)
  }

  // ---- folds: a parent's sub-issues under its card

  // The row a nested sub-issue hangs from, up to the column's own card.
  const topOf = (i: Issue) => {
    let x = i
    for (let n = 0; depthOf(x) > 0 && parentOf(x) && n < 20; n++) x = parentOf(x)!
    return x
  }
  const fold = (c: string) => {
    if (c === "R") return setOpen(new Set(kids.keys()))
    if (c === "M") {
      if (selected) setSel(topOf(selected).id)
      return setOpen(new Set())
    }
    if (!selected) return
    const has = kids.has(selected.id)
    const up = depthOf(selected) > 0 ? parentOf(selected) : null
    const openIt = () => setOpen((s) => new Set(s).add(selected.id))
    // Closing a fold puts the selection on the card it closed, as vim's cursor goes to the fold.
    const close = (x: Issue) => {
      setOpen((s) => {
        const n = new Set(s)
        n.delete(x.id)
        return n
      })
      setSel(x.id)
    }
    const none = () => setNote({ text: `${selected.key} has no sub-issues · C makes one` })
    if (c === "o") return has ? openIt() : none()
    if (c === "c") return has && open.has(selected.id) ? close(selected) : up ? close(up) : has ? undefined : none()
    if (c === "a") return has ? (open.has(selected.id) ? close(selected) : openIt()) : up ? close(up) : none()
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
  const setQuery = (query: string) => setFilt((f) => ({ ...f, query }))
  const fieldNow = (f: FilterField) => (f === "project" ? boardProject : filt[f])
  const startFilter = () => {
    const f = FILTER_FIELDS[filtering.field]!
    setFiltering({ field: filtering.field, at: Math.max(0, fieldValues(f).findIndex((v) => v.value === fieldNow(f))) })
    setMode("filter")
  }
  const setField = (f: FilterField, value: string | null) => {
    if (f !== "project") return setFilt((x) => ({ ...x, [f]: value }))
    setStack((s) => s.map((v, k) => (k === s.length - 1 && v.kind === "board" ? { ...v, project: value } : v)))
  }
  const filterKey = (key: { name: string; ctrl?: boolean }) => {
    const f = FILTER_FIELDS[filtering.field]!
    const values = fieldValues(f)
    if (key.name === "escape" || key.name === "return" || key.name === "f") return setMode("normal")
    if (key.name === "j" || key.name === "down" || key.name === "k" || key.name === "up") {
      const at = Math.max(0, Math.min(values.length - 1, filtering.at + (key.name === "j" || key.name === "down" ? 1 : -1)))
      setFiltering({ field: filtering.field, at })
      return setField(f, values[at]!.value)
    }
    if (key.name === "h" || key.name === "l" || key.name === "left" || key.name === "right" || key.name === "tab") {
      const next = (filtering.field + (key.name === "h" || key.name === "left" ? -1 : 1) + FILTER_FIELDS.length) % FILTER_FIELDS.length
      const g = FILTER_FIELDS[next]!
      return setFiltering({ field: next, at: Math.max(0, fieldValues(g).findIndex((v) => v.value === fieldNow(g))) })
    }
    if (key.name === "x") {
      setFiltering({ field: filtering.field, at: 0 })
      return setField(f, null)
    }
  }

  useKeyboard((key) => {
    sawAnswer()
    if (key.ctrl && key.name === "c") return quit()
    if (mode === "search") {
      // The search field has the keys; enter (its submit) keeps the search, esc drops it.
      if (key.name === "escape") return (setQuery(""), setMode("normal"))
      return
    }
    if (mode === "filter") return filterKey(key)
    if (mode === "insert") {
      // The next key clears what was wrong with a command (`✕ move to what?`), and the line has its
      // hints back. Only that: a message the board refused may say so while he types the next one.
      if (note?.typing) setNote(null)
      if (msg.onKey(key)) return
      if (key.name === "escape") {
        field.current?.blur()
        setChanges(false)
        setMode("normal")
      } else if (key.ctrl && key.name === "g") void editField()
      return
    }
    if (mode === "new") {
      if (key.name === "escape") setMode("normal")
      return
    }
    if (mode === "blockers") {
      // The search field has the keys; these move through the list. Enter is the field's submit.
      const n = choices.length
      if (key.name === "escape") return (setMode("normal"), setBlocking(null))
      if (key.name === "down" || (key.ctrl && key.name === "n")) setBlocking((x) => x && { ...x, at: Math.min(n - 1, x.at + 1) })
      if (key.name === "up" || (key.ctrl && key.name === "p")) setBlocking((x) => x && { ...x, at: Math.max(0, x.at - 1) })
      return
    }
    if (mode === "help") {
      const h = helpScroll.current
      if (key.name === "j" || key.name === "down") return h?.scrollBy(1)
      if (key.name === "k" || key.name === "up") return h?.scrollBy(-1)
      if (key.ctrl && key.name === "d") return h?.scrollBy(0.5, "viewport")
      if (key.ctrl && key.name === "u") return h?.scrollBy(-0.5, "viewport")
      return setMode("normal")
    }
    if (mode === "confirm") {
      setMode("normal")
      setAsk(null)
      if (key.name === "y" && !key.ctrl) ask?.yes()
      return
    }
    if (mode === "stopped") {
      const i = revive ? (byId.get(revive.id) ?? null) : null
      setMode("normal")
      setRevive(null)
      if (!i) return
      if (k0(key) === "r" && revive!.resurrect) return resurrect(i)
      if (k0(key) === "A") return startPick(i)
      return setNote({ text: `your message is on the board; ${revive!.resurrect ? "r resurrects" : "A re-assigns"} ${i.key}'s agent` })
    }
    if (mode === "pick") {
      if (key.name === "escape") setMode("normal")
      else if (key.name === "j" || key.name === "down") setPick((p) => p && { ...p, at: Math.min(profiles.length - 1, p.at + 1) })
      else if (key.name === "k" || key.name === "up") setPick((p) => p && { ...p, at: Math.max(0, p.at - 1) })
      else if (key.name === "return") {
        setMode("normal")
        const i = pick && byId.get(pick.id)
        if (i) assign(i, profiles[pick.at]!)
      }
      return
    }

    if (status) clearErr()
    const k = k0(key)
    const seq = pending.current + k
    pending.current = ""
    const onThread = view.kind === "thread" || (view.kind === "board" && split && focusThread)
    const target = onThread ? threadIssue : view.kind === "board" ? selected : view.kind === "home" ? needs[homeRow]?.issue : null

    // keys anywhere
    if (k === "g" && !seq.startsWith("gg")) {
      if (seq === "g") return void (pending.current = "g")
    }
    if (seq === "gh") return setStack([{ kind: "home" }])
    if (seq === "gb" || k === "b") return setStack((s) => [...s.filter((v) => v.kind === "home"), { kind: "board", project: null, tab: "board" }])
    if (seq === "gt") return target ? void watcher.goTo(target) : undefined
    if (seq === "gd") return target && !noRepo(target, "show a diff") ? void watcher.openDiff(target, cwdFor(target)) : undefined
    if (seq === "gr") return restartRunner()
    // z: folds, on a board (zo open, zc close, za toggle, zR all open, zM all closed).
    if (seq === "z") return void (pending.current = "z")
    if (seq.length === 2 && seq[0] === "z") return view.kind === "board" && !onThread ? fold(seq[1]!) : undefined
    if (k === "?") return setMode("help")
    if (k === "escape" && renderer.hasSelection) return renderer.clearSelection()
    if (k === "escape" && relAt !== null) return setRel(null)
    if (k === "escape" && view.kind === "board" && filt.query && mode === "normal") return setQuery("")
    if (k === "escape" && msgFocus !== null && onThread) return setMsgAt(null)
    if (k === "escape") return back()
    if (k === "/") return startSearch()
    if (k === "q") return stack.length > 1 ? back() : quit()

    if (view.kind === "home") {
      if (k === "j" || k === "down") return setHomeRow((r) => r + 1)
      if (k === "k" || k === "up") return setHomeRow((r) => r - 1)
      if (seq === "gg") return setHomeRow(() => 0)
      if (k === "G") return setHomeRow(() => homeIds.length - 1)
      if (k === "return") {
        if (homeRow < needs.length) go({ kind: "thread", id: needs[homeRow]!.issue.id })
        else if (rows[homeRow - needs.length]) go({ kind: "board", project: rows[homeRow - needs.length]!.project.slug, tab: "board" })
        return
      }
      if (k === "c") return startNew()
      // The rest are the issue keys, below: a Needs-you row takes them all (a project row has no issue).
    }

    if (split && view.kind === "board" && k === "tab") return setFocusThread((f) => !f)
    if (view.kind === "board" && k === "s") return (setSplit((s) => !s), setFocusThread(false))

    if (onThread) {
      if (k === "return" && relAt !== null) {
        const r = relations[relAt]!
        setRel(null)
        return byId.has(r.id) ? go({ kind: "thread", id: r.id }) : setNote({ text: `${store.keyOf(r.id)} isn't on this board`, bad: true })
      }
      if (k === "r") return nextRelation()
      if (k === "{" || (key.shift && k === "[")) return stepMessage(-1)
      if (k === "}" || (key.shift && k === "]")) return stepMessage(1)
      if (k === "y") {
        const m = messages[msgFocus ?? messages.length - 1]
        return m ? copy(m.text) : undefined
      }
      // enter on an event line with something folded under it opens (or folds) it.
      if (k === "return" && msgFocus !== null && messages[msgFocus]?.fold) {
        const id = messages[msgFocus]!.id
        const opening = !unfolded.has(id)
        setUnfolded((s) => {
          const n = new Set(s)
          if (!n.delete(id)) n.add(id)
          return n
        })
        // An opened fold reads from its event line down: at the end of the thread, the bottom
        // stuck to the view and showed only its last findings (DEV-10407).
        if (opening) scroll.current?.scrollChildIntoView(MSG + id, { align: "start" })
        return
      }
      if (k === "i" || k === "return") return (setChanges(false), setMode("insert"))
      if (k === "x" && threadIssue) {
        if (!hisReview(threadIssue)) return setNote({ text: `${threadIssue.key} isn't in your review: x requests changes on one that is` })
        return (setChanges(true), setMode("insert"))
      }
      if (k === "j" || k === "down") return scroll.current?.scrollBy(1)
      if (k === "k" || k === "up") return scroll.current?.scrollBy(-1)
      if (key.ctrl && k === "d") return scroll.current?.scrollBy(0.5, "viewport")
      if (key.ctrl && k === "u") return scroll.current?.scrollBy(-0.5, "viewport")
      if (k === "[") return step(-1)
      if (k === "]") return step(1)
    } else if (view.kind === "board") {
      if (k === "h" || k === "left") return moveSel(-1, 0)
      if (k === "l" || k === "right") return moveSel(1, 0)
      if (k === "j" || k === "down") return moveSel(0, 1)
      if (k === "k" || k === "up") return moveSel(0, -1)
      if (seq === "gg") return moveSel(0, -Infinity)
      if (k === "G") return moveSel(0, Infinity)
      if (k === "return" && selected) return split ? setFocusThread(true) : go({ kind: "thread", id: selected.id })
      if (k === "c") return startNew()
      if (k === "f") return startFilter()
      if (k === "[") return switchTab(-1)
      if (k === "]") return switchTab(1)
    }
    if (!target) return
    if (k === "y") return copy(issueText(target))
    if (k === "A") return startPick(target)
    if (k === "R") return void review(target)
    if (k === "B") return startBlockers(target)
    if (k === "C") return startNew(target)
    if (k === ">" || (key.shift && k === ".")) return move(target, 1)
    if (k === "<" || (key.shift && k === ",")) return move(target, -1)
    if (k === "a") return target.status === "review" ? void approve(target) : setNote({ text: `${target.key} isn't in review: a approves one that is` })
  })

  useEffect(() => {
    if (mode === "insert") (field.current?.focus(), msg.sync())
    if (mode === "new") newField.current?.focus()
    if (mode === "blockers") blockField.current?.focus()
    if (mode === "search") {
      searchField.current?.setText(filt.query)
      searchField.current?.gotoBufferEnd()
      searchField.current?.focus()
    }
  }, [mode])

  // ---- drawing

  const header = (
    <box height={1} flexDirection="row" paddingLeft={1} paddingRight={1}>
      <text fg={t.text} attributes={BOLD} flexShrink={view.kind === "board" ? 0 : 1}>
        {crumbs(view, projects, byId, width)}
      </text>
      {view.kind === "board" ? <Tabs at={view.tab} /> : null}
      <box flexGrow={1} />
      <text selectable={false}>
        {"  "}
        {needs.length + watcher.alerts.length ? <span fg={t.you}>● {needs.length + watcher.alerts.length} need you</span> : <span fg={t.dim}>nothing needs you</span>}
        {store.feed !== "live" ? <span fg={t.bad}>{`  ◌ ${store.feed}`}</span> : ""}
        {(() => {
          const m = runnerMark(watcher, view.kind === "home")
          return m ? <span fg={m.bad ? t.bad : t.dim}>{`  ${m.text}`}</span> : ""
        })()}
        {watcher.newVersion ? <span fg={t.you}>{"  new version: reopen to update"}</span> : ""}
      </text>
    </box>
  )

  const footer = (
    <box height={1} paddingLeft={1}>
      {mode === "confirm" && ask ? (
        <text fg={t.you} selectable={false}>{fit(`? ${ask.text}  y yes · any other key no`, width - 2)}</text>
      ) : mode === "stopped" && revive ? (
        <text fg={t.you} selectable={false}>{fit(`? ${revive.text}`, width - 2)}</text>
      ) : (
        <text fg={status ? (status.bad ? t.bad : t.text) : t.dim} selectable={false}>{fit(status ? noteLine(status) : (mode === "insert" && !changes && threadIssue && watcher.afterDone(threadIssue)?.hint) || hints(view, mode, split, focusThread, changes), width - 2)}</text>
      )}
    </box>
  )

  // A project's board opens under the project's head: what it is, its branch, its latest update.
  const project = view.kind === "board" && boardProject ? (projects.find((p) => p.slug === boardProject) ?? null) : null
  const head = project && !(split && focusThread) ? <ProjectHead project={project} width={width - 2} /> : null
  const row = view.kind === "board" ? (
    <FilterRow filter={filter} names={(f) => fieldValues(f).find((v) => v.value === fieldNow(f))?.name ?? fieldNow(f) ?? "all"} focus={mode === "filter" ? FILTER_FIELDS[filtering.field]! : null} searching={mode === "search"} found={found} elsewhere={elsewhere} tab={tab} width={width - 2} />
  ) : null
  // The search field and the filter picker sit under the board, which shrinks to make room, so it
  // stays whole while they change it.
  const overlayH = mode === "search" ? 1 : mode === "filter" ? 1 + Math.min(FILTER_ROWS, fieldValues(FILTER_FIELDS[filtering.field]!).length) : 0
  // What c, A and B open takes lines from Home's list, so the row they act on stays in sight.
  const homeOverlayH = mode === "new" ? NEW_ISSUE : mode === "pick" ? 1 + profiles.length : mode === "blockers" ? 2 + Math.max(1, choices.length) : 0
  const bodyH = height - 2 - (head ? PROJECT_HEAD : 0) - (row ? 1 : 0) - overlayH
  // The open issue's thread: the whole body when zoomed, the lower half of the split.
  const thread = (i: Issue) => (
    <Thread
      issue={i}
      diff={i.status === "review" ? watcher.diffSize(i, cwdFor(i)) : null}
      store={store}
      live={watcher.live(i)}
      stopped={watcher.stopped(i)}
      afterDone={watcher.afterDone(i)?.line ?? null}
      reviewing={watcher.reviewing(i)}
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
      msgAt={msgFocus}
      unfolded={unfolded}
      byId={byId}
      changes={changes}
    />
  )
  let body: React.ReactNode
  if (width < 40 || height < 12) body = <text fg={t.dim}>The terminal is too small ({width}×{height}); it needs 40×12.</text>
  else if (view.kind === "home") body = <Home needs={needs} alerts={watcher.alerts} facts={facts} reason={reason} rows={rows} row={homeRow} width={width} height={Math.max(0, bodyH - homeOverlayH)} frame={frame} />
  else if (view.kind === "thread" && threadIssue)
    body = thread(threadIssue)
  else if (view.kind === "thread") body = <text fg={t.dim}>This issue is gone from the board.</text>
  else if (split && threadIssue) {
    const boardH = focusThread ? 1 : Math.floor(bodyH / 2)
    body = (
      <box flexDirection="column" flexGrow={1}>
        <box height={boardH} flexShrink={0}>
          {focusThread ? (
            <text fg={t.dim} selectable={false}>{fit(columns.map((c) => `${c.icon} ${c.name} ${c.count}`).join("   "), width - 2)}</text>
          ) : (
            <Board columns={columns} selected={selected} width={width} height={boardH} narrow={oneList} watcher={watcher} keyOf={store.keyOf.bind(store)} verdictOf={verdictOf} frame={frame} family={familyOf} open={open} />
          )}
        </box>
        <box height={1} flexShrink={0}>
          <text fg={focusThread ? t.accent : t.faint} selectable={false}>{"─".repeat(width)}</text>
        </box>
        {thread(threadIssue)}
      </box>
    )
  } else body = <Board columns={columns} selected={selected} width={width} height={bodyH} narrow={oneList} watcher={watcher} keyOf={store.keyOf.bind(store)} verdictOf={verdictOf} frame={frame} family={familyOf} open={open} empty={boardProject} filtered={!!(filt.query.trim() || filt.team || filt.repo)} />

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
        {mode === "filter" ? (() => {
          const f = FILTER_FIELDS[filtering.field]!
          return <FilterPicker field={f} values={fieldValues(f)} at={filtering.at} width={width} />
        })() : null}
        {mode === "search" ? <SearchField field={searchField} width={width} onQuery={() => setQuery(searchField.current?.plainText ?? "")} onSubmit={() => setMode("normal")} /> : null}
        {footer}
      </box>
      {mode === "help" ? <Help scroll={helpScroll} /> : null}
    </box>
  )
}

/** Where Jacob is, on the top line. Narrow, a project's view gives just its name, so the name isn't
 *  the part that's cut. */
function crumbs(view: View, projects: Project[], byId: Map<string, Issue>, width = 120): string {
  if (view.kind === "home") return "Home"
  if (view.kind === "board" && view.project) {
    const name = fit(projects.find((p) => p.slug === view.project)?.name ?? view.project, Math.max(12, width - 40))
    return width < 100 ? name : `Projects › ${name}`
  }
  if (view.kind === "board") return "All issues"
  const i = byId.get(view.id)
  return i ? `${i.key}  ${i.title}` : `#${view.id}`
}

function hints(view: View, mode: Mode, split: boolean, focusThread: boolean, changes = false): string {
  if (mode === "insert" && changes) return "write what to change · enter sends it (back to In Progress) · ctrl+g editor · esc cancel"
  if (mode === "insert") return "enter send · ↑ earlier · @ mention · / command · ctrl+g editor · esc stop typing"
  if (mode === "new") return "enter create · esc cancel"
  if (mode === "pick") return "j/k choose · enter assigns (it starts in Todo, once nothing blocks it) · esc cancel"
  if (mode === "blockers") return "type to search · ↑↓ choose · enter adds or removes · esc done"
  if (mode === "search") return "type to search by number or title · enter keeps it · esc drops it"
  if (mode === "filter") return "j/k choose · h/l team, project, repo · x all · enter done"
  if (view.kind === "home") return "j/k move · enter open · a approve · gd diff · b board · / search · c new issue · ? keys · q quit"
  if (view.kind === "thread" || (split && focusThread)) return "i write · j/k scroll · { } messages · y copy · [ ] prev/next · r sub-issues & blockers, enter opens · B blockers · C sub-issue · a approve · x request changes · gd diff · A assign · R review · < > move · gt agent's tab · esc back"
  const tabs = "[ ] tabs"
  if (view.kind === "board" && view.tab === "backlog") return `j/k move · enter open · za fold · / search · f filter · ${tabs} · ${split ? "tab thread · s zoom" : "s split"} · c new · C sub-issue · A assign · > to todo · ? keys`
  return `h/j/k/l move · enter open · za fold · / search · f filter · ${tabs} · ${split ? "tab thread · s zoom" : "s split"} · c new · C sub-issue · A assign · < > move · ? keys`
}
