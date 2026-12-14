// The screen: Home (needs you + projects) → a project's board → an issue's thread, with the
// stacked split as the other layout. One App holds where Jacob is; the board and the agents come
// from the Store and the Watcher, which tell it when they change.

import { TextAttributes, type Selection, type TextareaRenderable, type ScrollBoxRenderable } from "@opentui/core"
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { cwdFor as repoCwd, type Config } from "../config"
import type { History } from "../field"
import { COLUMNS, FILTER_FIELDS, ago, ancestorIs, blockedMark, family, foldRows, repoOf, subIssues, firstLine, blockerChoices, filterValues, matchesQuery, needsYou, nextStatus, passes, projectRows, reviewFacts, type Filter, type FilterField, type Issue, type NeedsYou, type Project, type Status } from "../model"
import { stoppedLine, stoppedQuestion, type Choice } from "../resurrect"
import { askedNote } from "../review"
import { stuckMark, stuckText } from "../stuck"
import { clock, threadItems, verdictMark, type ThreadItem, type Tone } from "../events"
import type { Store } from "../store"
import { hisReview, type Live, type RunnerAlert, type Watcher } from "../watch"
import { SPIN, fit, pad, t } from "./theme"
import { command, forAgent } from "../field"
import { Suggestions, useField, type Popup } from "./field"
import { Markdown } from "./markdown"
import { MSG, MSG_HEAD, TITLE, copiedNote, copyText, selectionText } from "./copy"

// A board view has tabs, [ and ] switch them: the kanban, and the backlog as a plain list.
type Tab = "board" | "backlog"
const TABS: { tab: Tab; name: string }[] = [
  { tab: "board", name: "Board" },
  { tab: "backlog", name: "Backlog" },
]
type BoardView = { kind: "board"; project: string | null; tab: Tab }
type View = { kind: "home" } | BoardView | { kind: "thread"; id: string }
type Mode = "normal" | "insert" | "new" | "pick" | "blockers" | "help" | "confirm" | "stopped" | "search" | "filter"
// A line under a thread's header: the issue it is a sub-issue of (parent), one of its own sub-issues
// (sub), an issue it waits on (blocked by), or one that waits on it (blocks).
type Relation = { kind: "parent" | "sub" | "by" | "blocks"; id: string }

const BOLD = TextAttributes.BOLD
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
  const [homeRow, setHomeRow] = useState(0)
  const [pick, setPick] = useState(0)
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
  const failure = store.error ?? watcher.error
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
    if (store.error) store.clearError()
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
    const q = s === "done" && i.status !== "done" ? await watcher.beforeDone(i, cwdFor(i)) : null
    if (!q) return void watcher.move(i, s, cwdFor(i)).then(() => {
      if (s === "todo" || s === "backlog") setNote({ text: watcher.startNote({ ...i, status: s }, true) })
    })
    field.current?.blur()
    setAsk({ text: q.question, yes: () => void watcher.move(i, s, cwdFor(i), q.drop) })
    setMode("confirm")
  }
  const cwdFor = (i: Issue) => repoCwd(config, store.labelOf(i.id, "repo") ?? repoOf(i, byId)) // a sub-issue's, its parent's
  // Approving merges (the runner lands it); it asks first when the issue still waits on others.
  const approve = (i: Issue) => {
    if (i.merging) return setNote({ text: `${i.key} is already being merged`, bad: true })
    const q = watcher.beforeApprove(i)
    if (!q) return void watcher.approve(i, cwdFor(i)).then(() => setNote({ text: `approved ${i.key}: merging` }))
    field.current?.blur()
    setAsk({ text: q.question, yes: () => void watcher.approve(i, cwdFor(i), q.drop).then(() => setNote({ text: `approved ${i.key}: merging` })) })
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
  const review = (i: Issue) => {
    if (watcher.review(i, cwdFor(i))) setNote({ text: askedNote(i.key, { name: config.reviewer, profile: config.profiles[config.reviewer]! }, i.agent ? (config.profiles[i.agent] ?? null) : null) })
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
  const startPick = () => {
    setPick(Math.max(0, profiles.indexOf(config.defaultProfile)))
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
  const sendField = () => {
    const text = field.current?.plainText.trim() ?? ""
    if (!text || !threadIssue) return
    const cmd = command(text, { profiles })
    if (cmd?.kind === "bad") return setNote({ text: cmd.why, bad: true }) // the text stays, to be fixed
    msg.history.add(text)
    field.current?.setText("")
    const asked = changes
    setChanges(false)
    if (!cmd && !asked) {
      const i = threadIssue
      return void watcher.message(i, text, forAgent(text, issues), cwdFor(i)).then((r) => (r === "stopped" ? askStopped(i) : r === "revived" && revived(i)))
    }
    if (!cmd) return void requestChanges(threadIssue, text)
    if (cmd.kind === "agent") {
      return void watcher.command(threadIssue, text).then((ok) => ok && setNote({ text: `sent ${text.split(" ")[0]} to ${threadIssue.agent}` }))
    }
    if (cmd.name === "changes") return void requestChanges(threadIssue, cmd.text)
    if (cmd.name === "edit") return void editField()
    if (cmd.name === "move") return void moveTo(threadIssue, cmd.status)
    if (cmd.name === "review") return review(threadIssue)
    field.current?.blur()
    setMode("normal")
    if (cmd.profile) return void watcher.assign(threadIssue, cmd.profile, cwdFor(threadIssue)).then((text) => setNote({ text }))
    startPick()
  }
  // x, or /changes: Jacob's words go to the same agent, and an issue in his review goes back to In
  // Progress. Writing alone is a question and leaves it in his review (DEV-830).
  const requestChanges = async (i: Issue, text: string) => {
    field.current?.blur()
    setMode("normal")
    const was = hisReview(i)
    const r = await watcher.requestChanges(i, text, forAgent(text, issues), cwdFor(i))
    if (r === "stopped") return askStopped(i)
    if (r === "revived") return revived(i)
    if (was) setNote({ text: `asked for changes on ${i.key}: back to In Progress${r === "sent" ? `, with ${i.agent ?? "its agent"}` : ""}` })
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
  // over: more is a follow-up issue).
  const startNew = (of: Issue | null = null) => {
    if (of && (of.status === "done" || of.status === "canceled")) return setNote({ text: `${of.key} is ${of.status === "done" ? "done" : "canceled"}: more work is a follow-up issue, not a sub-issue`, bad: true })
    field.current?.blur()
    setSubOf(of?.id ?? null)
    setMode("new")
  }
  const createIssue = async () => {
    const title = newField.current?.plainText.trim() ?? ""
    setMode("normal")
    if (!title) return
    const parent = subOf ? (byId.get(subOf) ?? null) : null
    setSubOf(null)
    if (subOf) {
      // A sub-issue: in its parent's team, labelled parent=<id> and with its parent's repo (so its
      // agent works where the parent's branch is); its project comes from the parent. It waits in
      // the backlog with a backlog parent.
      if (!parent) return setNote({ text: "its parent is gone from the board", bad: true })
      const repo = repoOf(parent, byId)
      const made = await store.createIssue(parent.team, title, { parent: parent.id, ...(repo ? { repo } : {}), ...(parent.status === "backlog" ? { status: "backlog" } : {}) })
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
    const made = await store.createIssue(team, title, labels)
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
    if (key.ctrl && key.name === "c") return quit()
    if (mode === "search") {
      // The search field has the keys; enter (its submit) keeps the search, esc drops it.
      if (key.name === "escape") return (setQuery(""), setMode("normal"))
      return
    }
    if (mode === "filter") return filterKey(key)
    if (mode === "insert") {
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
    if (mode === "help") return setMode("normal")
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
      if (k0(key) === "A") return startPick()
      return setNote({ text: `your message is on the board; ${revive!.resurrect ? "r resurrects" : "A re-assigns"} ${i.key}'s agent` })
    }
    if (mode === "pick") {
      if (key.name === "escape") setMode("normal")
      else if (key.name === "j" || key.name === "down") setPick((p) => Math.min(profiles.length - 1, p + 1))
      else if (key.name === "k" || key.name === "up") setPick((p) => Math.max(0, p - 1))
      else if (key.name === "return") {
        setMode("normal")
        const i = threadIssue ?? selected
        if (i) void watcher.assign(i, profiles[pick]!, cwdFor(i)).then((text) => setNote({ text }))
      }
      return
    }

    if (status) clearErr()
    const k = k0(key)
    const seq = pending.current + k
    pending.current = ""
    const onThread = view.kind === "thread" || (split && focusThread)
    const target = onThread ? threadIssue : view.kind === "board" ? selected : view.kind === "home" ? needs[homeRow]?.issue : null

    // keys anywhere
    if (k === "g" && !seq.startsWith("gg")) {
      if (seq === "g") return void (pending.current = "g")
    }
    if (seq === "gh") return setStack([{ kind: "home" }])
    if (seq === "gb" || k === "b") return setStack((s) => [...s.filter((v) => v.kind === "home"), { kind: "board", project: null, tab: "board" }])
    if (seq === "gt") return target ? void watcher.goTo(target) : undefined
    if (seq === "gd") return target ? void watcher.openDiff(target, cwdFor(target)) : undefined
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
      const count = needs.length + rows.length
      if (k === "j" || k === "down") setHomeRow((r) => Math.min(count - 1, r + 1))
      else if (k === "k" || k === "up") setHomeRow((r) => Math.max(0, r - 1))
      else if (seq === "gg") setHomeRow(0)
      else if (k === "G") setHomeRow(count - 1)
      else if (k === "return") {
        if (homeRow < needs.length) go({ kind: "thread", id: needs[homeRow]!.issue.id })
        else if (rows[homeRow - needs.length]) go({ kind: "board", project: rows[homeRow - needs.length]!.project.slug, tab: "board" })
      } else if (k === "c") startNew()
      else if (k === "y" && target) copy(issueText(target)) // a Needs-you row; a project row has no issue
      else if (k === "C" && target) startNew(target) // a sub-issue of a Needs-you row's issue
      return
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
        return setUnfolded((s) => {
          const n = new Set(s)
          if (!n.delete(id)) n.add(id)
          return n
        })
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
    if (k === "A") return startPick()
    if (k === "R") return review(target)
    if (k === "B") return startBlockers(target)
    if (k === "C") return startNew(target)
    if (k === ">" || (key.shift && k === ".")) return move(target, 1)
    if (k === "<" || (key.shift && k === ",")) return move(target, -1)
    if (k === "a" && target.status === "review") return approve(target)
  })

  useEffect(() => {
    if (mode === "insert") field.current?.focus()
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
  const bodyH = height - 2 - (head ? PROJECT_HEAD : 0) - (row ? 1 : 0) - overlayH
  let body: React.ReactNode
  if (width < 40 || height < 12) body = <text fg={t.dim}>The terminal is too small ({width}×{height}); it needs 40×12.</text>
  else if (view.kind === "home") body = <Home needs={needs} alerts={watcher.alerts} facts={facts} reason={reason} rows={rows} row={homeRow} width={width} frame={frame} />
  else if (view.kind === "thread" && threadIssue)
    body = <Thread issue={threadIssue} diff={threadIssue.status === "review" ? watcher.diffSize(threadIssue, cwdFor(threadIssue)) : null} store={store} live={watcher.live(threadIssue)} stopped={watcher.stopped(threadIssue)} afterDone={watcher.afterDone(threadIssue)?.line ?? null} reviewing={watcher.reviewing(threadIssue)} frame={frame} width={width} mode={mode} field={field} scroll={scroll} onSend={sendField} popup={msg.popup} onField={msg.sync} relations={relations} relAt={relAt} msgAt={msgFocus} unfolded={unfolded} byId={byId} changes={changes} />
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
        <Thread issue={threadIssue} diff={threadIssue.status === "review" ? watcher.diffSize(threadIssue, cwdFor(threadIssue)) : null} store={store} live={watcher.live(threadIssue)} stopped={watcher.stopped(threadIssue)} afterDone={watcher.afterDone(threadIssue)?.line ?? null} reviewing={watcher.reviewing(threadIssue)} frame={frame} width={width} mode={mode} field={field} scroll={scroll} onSend={sendField} popup={msg.popup} onField={msg.sync} relations={relations} relAt={relAt} msgAt={msgFocus} unfolded={unfolded} byId={byId} changes={changes} />
      </box>
    )
  } else body = <Board columns={columns} selected={selected} width={width} height={bodyH} narrow={oneList} watcher={watcher} keyOf={store.keyOf.bind(store)} verdictOf={verdictOf} frame={frame} family={familyOf} open={open} empty={boardProject} filtered={!!(filt.query.trim() || filt.team || filt.repo)} />

  return (
    <box flexDirection="column" width={width} height={height}>
      {header}
      <box flexGrow={1} flexDirection="column" paddingLeft={1} paddingRight={1}>
        {head}
        {row}
        {body}
      </box>
      {mode === "new" ? (
        <NewIssue field={newField} team={(selected?.team ?? config.teams[0]!).key} project={boardProject} parent={subOf ? (byId.get(subOf) ?? null) : null} onSubmit={() => void createIssue()} />
      ) : null}
      {mode === "pick" ? <Picker profiles={profiles} config={config} at={pick} /> : null}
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
      {mode === "help" ? <Help /> : null}
      {footer}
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

// ---- Home

/** The runner's state on the top line: on every view when it's down, starting or failing; on Home
 *  also when it runs (`runner up 2h`, dim), so Home always says whether the board drives itself. */
export function runnerMark(w: { runner: string; runnerFailing: string | null; runnerSince: number | null }, home: boolean, now = Date.now()): Note | null {
  if (w.runner === "failing") return { text: `◌ runner failing: ${fit(w.runnerFailing ?? "", 50)} · gr restarts`, bad: true }
  if (w.runner !== "running") return { text: `◌ runner ${w.runner}`, bad: true }
  if (!home) return null
  return { text: w.runnerSince ? `runner up ${ago(new Date(w.runnerSince).toISOString(), now)}` : "runner up" }
}

type ReviewRow = { summary: string | null; verdict: string | null; reviewer: string | null; diff: string | null }

/** The screen's bottom line when it has something to say: a failure (✕, red) or a progress note
 *  (what was just done, neutral). */
export type Note = { text: string; bad?: boolean }
export const noteLine = (n: Note) => (n.bad ? `✕ ${n.text}` : `› ${n.text}`)

/** A review row's "what": who reviewed it and how, and the diff's size. */
export function reviewWhat(f: ReviewRow): string {
  const v = f.verdict === "approve" ? `✓ ${f.reviewer ?? "agent"} approved` : f.verdict === "changes" ? `✕ ${f.reviewer ?? "agent"}: changes` : f.verdict ? `? ${f.reviewer ?? "agent"}: no verdict` : "no agent review"
  return ["review", v, f.diff].filter(Boolean).join(" · ")
}

function Home({ needs, alerts = [], facts, reason, rows, row, width, frame }: { needs: NeedsYou[]; alerts?: RunnerAlert[]; facts: (n: NeedsYou) => ReviewRow | null; reason: (n: NeedsYou) => string; rows: ReturnType<typeof projectRows>; row: number; width: number; frame: number }) {
  const w = width - 4
  const rowFacts = needs.map(facts)
  // A review's "what" is longer (verdict, diff size): with one in the list, every row gives it room.
  const whatW = rowFacts.some(Boolean) ? Math.min(46, Math.max(24, Math.floor(w / 2) - 10)) : 24
  const titleW = w - 20 - whatW
  return (
    <box flexDirection="column">
      <box height={1} />
      <text fg={t.you} attributes={BOLD}>
        Needs you
      </text>
      {needs.length + alerts.length === 0 ? <text fg={t.dim}>  Nothing. Agents are working or idle.</text> : null}
      {/* The runner's own trouble (DEV-1071): first, and not a row to open (it has no issue). */}
      {alerts.map((a) => (
        <box key={a.text} flexDirection="row" height={1}>
          <text fg={t.bad} selectable={false}>{" ✕ "}</text>
          <text fg={t.bad}>{pad(fit(a.text, 8 + titleW + whatW - 1), 8 + titleW + whatW + 1)}</text>
          <text fg={t.dim} selectable={false}>{ago(a.since)}</text>
        </box>
      ))}
      {needs.map((n, k) => {
        const on = row === k
        const f = rowFacts[k]
        const what = n.kind === "question" ? `⚠ ${n.msg} · gt` : n.kind === "stuck" ? reason(n) : f ? reviewWhat(f) : "your turn"
        const whatC = n.kind === "question" || n.kind === "stuck" ? (n.issue.stuck?.kind === "gone" ? t.bad : t.you) : t.dim
        const line = (
          <box flexDirection="row" height={1} backgroundColor={on ? t.selBg : undefined}>
            <text selectable={false}>
              <span fg={on ? t.accent : t.faint}>{on ? "▌" : " "}</span>
              <span fg={t.you}>● </span>
            </text>
            <text fg={t.dim}>{pad(n.issue.key, 8)}</text>
            <text id={TITLE + n.issue.id} fg={t.text}>{pad(fit(n.issue.title, titleW - 2), titleW)}</text>
            <text fg={whatC}>{pad(fit(what, whatW), whatW + 1)}</text>
            <text fg={t.dim} selectable={false}>{ago(n.since)}</text>
          </box>
        )
        if (!f) return <box key={n.issue.id}>{line}</box>
        return (
          <box key={n.issue.id} flexDirection="column" backgroundColor={on ? t.selBg : undefined}>
            {line}
            <text fg={t.dim}>{"           " + fit(f.summary ?? "(no summary: it reached review without issue ready)", w - 12)}</text>
          </box>
        )
      })}
      <box height={1} />
      <text fg={t.text} attributes={BOLD}>
        Projects
      </text>
      {rows.length === 0 ? <text fg={t.dim}>  No open projects. A project is a thread labelled kind=project.</text> : null}
      {rows.map((r, k) => {
        const on = row === needs.length + k
        const mark = r.youCount ? { s: `● ${r.youCount} you`, c: t.you } : r.working ? { s: `${SPIN[frame % SPIN.length]} ${r.working}`, c: t.working } : { s: "", c: t.dim }
        return (
          <box key={r.project.id} flexDirection="column" backgroundColor={on ? t.selBg : undefined}>
            <box flexDirection="row" height={1}>
              <text fg={on ? t.accent : t.faint} selectable={false}>{on ? "▌" : " "}</text>
              <text fg={t.text} attributes={BOLD}>
                {pad(fit(r.project.name, 28), 30)}
              </text>
              <text selectable={false}>
                <span fg={t.dim}>{pad(`${r.done}/${r.total}`, 8)}</span>
                <span fg={mark.c}>{mark.s}</span>
              </text>
            </box>
            <text fg={t.dim}>{"  " + fit(r.project.update ?? r.project.about ?? "", w - 10) + (r.project.updateAt ? `  ${ago(r.project.updateAt)}` : "")}</text>
          </box>
        )
      })}
    </box>
  )
}

// ---- A project's head

const PROJECT_HEAD = 3 // its lines, the gap under them included

/** Above a project's board: its description and branch, then its latest update (the keeper's) and
 *  its age. Two lines and a gap, whatever the width; the name is in the header already. */
export function ProjectHead({ project, width }: { project: Project; width: number }) {
  const branch = `⎇ ${project.branch ?? "main"}`
  const bw = Bun.stringWidth(branch)
  const about = fit(firstLine(project.about), width - bw - 2)
  const age = project.updateAt ? `  ${ago(project.updateAt)}` : ""
  const update = project.update ? firstLine(project.update) : null
  return (
    <box flexDirection="column" height={PROJECT_HEAD} flexShrink={0}>
      <text>
        <span fg={t.dim}>{pad(about, width - bw)}</span>
        <span fg={project.branch ? t.text : t.dim}>{branch}</span>
      </text>
      {update ? (
        <text>
          <span fg={t.text}>{fit(update, width - Bun.stringWidth(age))}</span>
          <span fg={t.dim}>{age}</span>
        </text>
      ) : (
        <text fg={t.faint}>No update yet.</text>
      )}
    </box>
  )
}

// ---- Board

const BACKLOG: (typeof COLUMNS)[number] = { status: "backlog", name: "Backlog", icon: "◌" }

function Tabs({ at }: { at: Tab }) {
  return (
    <text flexShrink={0} selectable={false}>
      {"  "}
      {TABS.map((x) => (
        <span key={x.tab} fg={x.tab === at ? t.accent : t.dim} attributes={x.tab === at ? BOLD : 0}>
          {`${x.tab === at ? "▸" : " "} ${x.name} `}
        </span>
      ))}
    </text>
  )
}

// issues: the rows shown, an open parent's sub-issues under it; count: the column's own cards;
// depth: how far under its parent each row hangs (0 for the column's own).
type Column = (typeof COLUMNS)[number] & { issues: Issue[]; count: number; depth: Map<string, number> }
type Family = { done: number; total: number; you: boolean }

/** A parent's card has one mark too: its sub-issues done of all (`1/4`), or `● you` when it or any
 *  of them waits for Jacob. A question in its own tab, or something live on the parent itself
 *  (merging, working, stopped, stuck), still says so. */
export function familyMark(own: ReturnType<typeof mark>, f: Family): ReturnType<typeof mark> {
  if (own.s.startsWith("⚠")) return own
  if (f.you) return { s: "● you", c: t.you }
  if (own.c === t.working || own.c === t.bad || own.c === t.you) return own
  return { s: `${f.done}/${f.total}`, c: f.done === f.total ? t.text : t.dim }
}

const statusIcon = (s: Status) => COLUMNS.find((c) => c.status === s)?.icon ?? (s === "backlog" ? "◌" : "✕")
const INDENT = 2 // columns per level a sub-issue hangs under its parent

/** A card's mark: one, by rank (the board-design brief's table). In Review it may carry the
 *  reviewer's latest verdict as `v`, shown after it (`● you ✓ claude`), unless something live
 *  (a question, merging, stuck, a new review running) outranks it. */
export function mark(
  i: Issue,
  live: Live | null,
  frame: number,
  reviewing: Live | null = null,
  keyOf: (id: string) => string = (id) => `#${id}`,
  verdict: { s: string; verdict: string } | null = null,
): { s: string; c: string | undefined; v?: { s: string; c: string | undefined } } {
  const v = i.status === "review" && verdict ? { v: { s: verdict.s, c: verdict.verdict === "approve" ? t.working : t.you } } : {}
  if (live?.state === "blocked") return { s: `⚠ ${live.msg ?? "asks"}`, c: t.you }
  if (reviewing?.state === "blocked") return { s: `⚠ reviewer: ${reviewing.msg ?? "asks"}`, c: t.you }
  if (i.merging) return { s: `${SPIN[frame % SPIN.length]} merging`, c: t.working }
  // Stuck (the runner's judgement, src/stuck.ts): the reason is its mark.
  if (i.stuck && i.status !== "done" && i.status !== "canceled") return { s: stuckMark(i.stuck, { turnAt: i.turnAt }), c: i.stuck.kind === "gone" ? t.bad : t.you }
  if (i.waitingYou) return { s: "● you", c: t.you, ...v }
  if (i.status === "review" && i.review === "team") return { s: "◇ team", c: t.dim, ...v }
  if (i.status === "review" && i.review === "handoff") return { s: "◌ to merge", c: t.dim, ...v }
  if (reviewing) return { s: `${SPIN[frame % SPIN.length]} reviewing`, c: t.working }
  // Who has its review, when nothing live says more.
  if (i.status === "review" && i.review === "you") return { s: "● you", c: t.you, ...v }
  if (i.status === "review" && i.review === "agent") return { s: "◇ reviewer", c: t.dim }
  if (live?.state === "working") return { s: `${SPIN[frame % SPIN.length]} ${i.agent ?? "agent"}`, c: t.working }
  if (live && (live.state === "error" || live.state === "gone") && i.status !== "done") return { s: "✕ stopped", c: t.bad }
  const blocked = blockedMark(i, keyOf)
  if (blocked) return { s: blocked, c: t.dim }
  if ("v" in v) return { s: "", c: t.dim, ...v } // in review, nothing else to say: the verdict alone
  if (i.agent) return { s: `◇ ${i.agent}`, c: t.dim }
  return { s: "", c: t.dim }
}

function Board(p: { columns: Column[]; selected: Issue | null; width: number; height: number; narrow: boolean; watcher: Watcher; keyOf: (id: string) => string; verdictOf: (i: Issue) => { s: string; verdict: string } | null; frame: number; family: (i: Issue) => Family | null; open: Set<string>; empty?: string | null; filtered?: boolean }) {
  // A card's mark, a parent's fold (▸ closed, ▾ open), and how far in it sits.
  const cardOf = (c: Column, i: Issue) => {
    const own = mark(i, p.watcher.live(i), p.frame, p.watcher.reviewing(i), p.keyOf, p.verdictOf(i))
    const f = p.family(i)
    const depth = c.depth.get(i.id) ?? 0
    // A sub-issue under its parent may be in another column: its key says which (◐ DEV-91).
    return { m: f ? familyMark(own, f) : own, fold: f ? (p.open.has(i.id) ? "▾ " : "▸ ") : "", ind: Math.min(depth, 3) * INDENT, key: depth ? `${statusIcon(i.status)} ${i.key}` : i.key }
  }
  const total = p.columns.reduce((n, c) => n + c.issues.length, 0)
  const backlog = p.columns.length === 1 && p.columns[0]!.status === "backlog"
  if (!total && p.filtered) return <text fg={t.dim}>Nothing here matches. esc drops the search · f changes the filter.</text>
  if (!total) {
    const where = p.empty ? ` in ${p.empty}` : ""
    return <text fg={t.dim}>{backlog ? `Nothing in the backlog${where}. c adds one.` : `No issues${where} yet. c makes one.`}</text>
  }
  if (p.narrow) {
    // One list grouped by column, scrolled so the selection stays in view.
    const lines: ({ head: Column } | { issue: Issue; col: Column })[] = p.columns.flatMap((c) => [{ head: c }, ...c.issues.map((issue) => ({ issue, col: c }))])
    const at = Math.max(0, lines.findIndex((l) => "issue" in l && l.issue.id === p.selected?.id))
    const fits = Math.max(1, p.height)
    const from = Math.max(0, Math.min(at - fits + 1, lines.length - fits))
    const keyW = p.width >= 60 ? 9 : 0
    return (
      <box flexDirection="column">
        {lines.slice(from, from + fits).map((l) => {
          if ("head" in l) return <text key={`h-${l.head.status}`} fg={t.dim} selectable={false}>{`${l.head.icon} ${l.head.name} ${l.head.count}`}</text>
          const i = l.issue
          const on = p.selected?.id === i.id
          const { m, fold, ind, key } = cardOf(l.col, i)
          const kw = keyW && key !== i.key ? keyW + 2 : keyW
          const titleW = p.width - 20 - kw - ind - Bun.stringWidth(fold)
          return (
            <box key={i.id} flexDirection="row" height={1} backgroundColor={on ? t.selBg : undefined}>
              <text fg={on ? t.accent : t.faint} selectable={false}>{(on ? "▌" : " ") + " ".repeat(ind)}</text>
              {kw ? <text fg={t.dim}>{pad(key, kw)}</text> : null}
              {fold ? <text fg={t.dim} selectable={false}>{fold}</text> : null}
              <text id={TITLE + i.id} fg={t.text}>{pad(fit(i.title, titleW - 2), titleW)}</text>
              <MarkText m={m} w={p.width} />
            </box>
          )
        })}
      </box>
    )
  }
  const colW = Math.floor((p.width - 2) / p.columns.length)
  const fits = Math.max(1, Math.floor((p.height - 2) / 3))
  return (
    <box flexDirection="row">
      {p.columns.map((c) => {
        const at = Math.max(0, c.issues.findIndex((i) => i.id === p.selected?.id))
        const from = Math.max(0, Math.min(at - fits + 1, c.issues.length - fits))
        const shown = c.issues.slice(from, from + fits)
        return (
          <box key={c.status} width={colW} flexDirection="column" paddingRight={1}>
            <text fg={t.dim} selectable={false}>{`${c.icon} ${c.name}  ${c.count}`}</text>
            <text fg={t.faint} selectable={false}>{from > 0 ? `  ↑ ${from} more` : ""}</text>
            {shown.map((i) => {
              const on = p.selected?.id === i.id
              const { m, fold, ind, key } = cardOf(c, i)
              const w = colW - ind // a sub-issue's card is narrower by its indent
              const fw = Bun.stringWidth(fold)
              const kw = key === i.key ? 9 : 11
              return (
                <box key={i.id} flexDirection="row" height={3} paddingLeft={ind}>
                  <box flexDirection="column" height={2} backgroundColor={on ? t.selBg : undefined}>
                    <text fg={on ? t.accent : t.faint} selectable={false}>{on ? "▌\n▌" : " \n "}</text>
                  </box>
                  <box flexDirection="column" flexGrow={1} height={2} backgroundColor={on ? t.selBg : undefined}>
                    <box flexDirection="row" height={1}>
                      {fold ? <text fg={t.dim} selectable={false}>{fold}</text> : null}
                      <text id={TITLE + i.id} fg={t.text}>{pad(fit(i.title, w - 3 - fw), w - 2 - fw)}</text>
                    </box>
                    <box flexDirection="row" height={1}>
                      <text fg={t.dim}>{pad(key, kw)}</text>
                      <MarkText m={m} w={w - kw - 2} />
                    </box>
                  </box>
                </box>
              )
            })}
            {from + fits < c.issues.length ? <text fg={t.faint} selectable={false}>{`  ↓ ${c.issues.length - from - fits} more`}</text> : null}
          </box>
        )
      })}
    </box>
  )
}

/** A card's mark and, after it, the verdict it carries: `● you ✓ claude`, cut to `w` cells. */
function MarkText({ m, w }: { m: ReturnType<typeof mark>; w: number }) {
  const s = fit(m.s, w)
  const gap = m.s && m.v ? " " : ""
  const v = m.v ? fit(m.v.s, w - Bun.stringWidth(s) - gap.length) : ""
  return (
    <text selectable={false}>
      <span fg={m.c}>{s}</span>
      {v ? <span fg={m.v!.c}>{gap + v}</span> : null}
    </text>
  )
}

// ---- An issue's thread

/** An agent's steps in its current turn, live under the thread; never kept. */
function Steps(p: { live: Live; frame: number; width: number; what: string }) {
  return (
    <box flexDirection="column" paddingLeft={2} paddingBottom={1}>
      {p.live.steps.length === 0 ? <text fg={t.dim}>Thinking…</text> : null}
      {p.live.steps.map((s, k) => (
        <text key={k} fg={t.dim}>
          {`✓ ${fit(s.text, p.width - 10)}`}
        </text>
      ))}
      <text fg={t.working} selectable={false}>{`${SPIN[p.frame % SPIN.length]} ${p.what}`}</text>
    </box>
  )
}

function Thread(p: {
  issue: Issue
  diff: string | null
  store: Store
  live: Live | null
  stopped?: Choice | null // its agent's tab closed: what bringing it back offers
  afterDone?: string | null // a Done issue whose agent isn't running: what writing to it does (DEV-828)
  reviewing: Live | null
  frame: number
  width: number
  mode: Mode
  field: React.RefObject<TextareaRenderable | null>
  scroll: React.RefObject<ScrollBoxRenderable | null>
  onSend: () => void
  popup: Popup | null
  onField: () => void
  relations: Relation[]
  relAt: number | null
  msgAt: number | null
  unfolded: Set<string>
  byId: Map<string, Issue>
  changes?: boolean // the field is open for what to change (x)
}) {
  const { issue, live, reviewing } = p
  const replies = p.store.replies(issue.id)
  const reviewer = p.store.labelOf(issue.id, "reviewer") ?? "reviewer"
  const round = p.store.labelOf(issue.id, "review.round")
  const state = issue.merging
    ? { s: `${SPIN[p.frame % SPIN.length]} merging: rebase onto main, tests, fast-forward`, c: t.working }
    : live?.state === "blocked"
      ? { s: `⚠ ${issue.agent} waits in its tab: ${live.msg ?? "a question"} · gt to answer`, c: t.you }
      : reviewing?.state === "blocked"
      ? { s: `⚠ ${reviewer} waits in its tab (${issue.key} review): ${reviewing.msg ?? "a question"}`, c: t.you }
      : reviewing
      ? { s: `${SPIN[p.frame % SPIN.length]} ${reviewer} reviewing${round ? ` (review ${round})` : ""} · ${ago(new Date(reviewing.since).toISOString())}`, c: t.working }
      : live?.state === "working"
      ? { s: `${SPIN[p.frame % SPIN.length]} ${issue.agent} working · ${ago(new Date(live.since).toISOString())}`, c: t.working }
      : issue.status === "review" && issue.review === "team"
        ? { s: "◇ approved: the team has it", c: t.dim }
      : issue.status === "review" && issue.review === "handoff"
        ? { s: `◌ cleared to merge: merges when ${issue.agent ?? "its agent"}'s turn ends`, c: t.dim }
      : p.afterDone
        ? { s: p.afterDone, c: t.dim }
      : p.stopped && issue.status !== "review"
        ? { s: stoppedLine(issue.agent ?? "agent", p.stopped), c: t.bad }
      : issue.stuck?.kind === "stopped"
        ? { s: `● ${issue.agent ?? "its agent"} stopped without handing off · write to it`, c: t.you }
      : issue.waitingYou || (issue.status === "review" && issue.review !== "agent")
        ? { s: issue.status === "review" ? "● your review · a approve · x request changes · gd diff · write to ask" : "● your turn", c: t.you }
        : live && live.state !== "gone"
          ? { s: `◇ ${issue.agent} · ${live.state}`, c: t.dim }
          : issue.agent
            ? { s: `◇ ${issue.agent} · not running`, c: t.dim }
            : { s: "no agent · A assigns one", c: t.dim }
  const typing = p.mode === "insert"
  return (
    <box flexDirection="column" flexGrow={1}>
      <text flexShrink={0} selectable={false}>
        <span fg={t.dim}>{`${statusName(issue.status)} · ${issue.project ?? (issue.parent ? p.byId.get(issue.parent)?.project : null) ?? "no project"} · ${p.diff ? `${p.diff} · ` : ""}`}</span>
        <span fg={state.c}>{state.s}</span>
      </text>
      <Relations relations={p.relations} at={p.relAt} byId={p.byId} store={p.store} width={p.width} />
      <box height={1} flexShrink={0} />
      <scrollbox ref={p.scroll} flexGrow={1} stickyScroll stickyStart="bottom">
        <Message id={issue.id} who="jacob" agent={false} at={issue.createdAt} text={issue.body || issue.title} on={p.msgAt === 0} />
        {replies === null ? <text fg={t.dim}>Reading the thread…</text> : null}
        {threadItems(replies ?? []).map((it, k) =>
          it.type === "event" ? (
            <Event key={it.reply.id} item={it} open={p.unfolded.has(it.reply.id)} on={p.msgAt === k + 1} width={p.width} />
          ) : (
            <Message key={it.reply.id} id={it.reply.id} who={it.reply.who} agent={it.reply.agent} at={it.reply.at} text={it.reply.text} on={p.msgAt === k + 1} />
          ),
        )}
        {live?.state === "working" ? <Steps live={live} frame={p.frame} width={p.width} what="working" /> : null}
        {reviewing ? <Steps live={reviewing} frame={p.frame} width={p.width} what={`${reviewer} reviewing`} /> : null}
      </scrollbox>
      {typing && p.popup ? <Suggestions popup={p.popup} width={p.width} /> : null}
      <box flexDirection="row" height={4} flexShrink={0} backgroundColor={typing ? t.field : undefined}>
        <text fg={typing ? t.accent : t.faint} selectable={false}>{"▌\n▌\n▌\n▌"}</text>
        <textarea
          ref={p.field}
          flexGrow={1}
          height={4}
          placeholder={p.changes ? `What should ${issue.agent ?? "it"} change?` : issue.agent ? `Message ${issue.agent}…  (i)` : "Write in the thread…  (i)"}
          placeholderColor={t.dim}
          textColor={t.text}
          focusedBackgroundColor={t.field}
          keyBindings={[
            { name: "return", action: "submit" },
            { name: "return", shift: true, action: "newline" },
            { name: "return", meta: true, action: "newline" },
            { name: "linefeed", action: "newline" },
            { name: "j", ctrl: true, action: "newline" },
          ]}
          onSubmit={p.onSend}
          onContentChange={p.onField}
          onCursorChange={p.onField}
        />
      </box>
    </box>
  )
}

const RELATION: Record<Relation["kind"], string> = { parent: "  Part of", sub: "  Sub-issues", by: "⊘ Blocked by", blocks: "  Blocks" }

/** Under a thread's header: the issue it is part of, its sub-issues, what it waits on ("Blocked by") and what waits on it ("Blocks"), one
 *  line each; r highlights one, enter opens it. Nothing when there are none. */
function Relations(p: { relations: Relation[]; at: number | null; byId: Map<string, Issue>; store: Store; width: number }) {
  if (!p.relations.length) return null
  return (
    <box flexDirection="column" flexShrink={0}>
      {p.relations.map((r, k) => {
        const on = p.at === k
        const first = k === 0 || p.relations[k - 1]!.kind !== r.kind
        const label = first ? RELATION[r.kind] : ""
        const i = p.byId.get(r.id)
        const what = i ? `${i.title} · ${statusName(i.status)}` : "not on this board"
        return (
          <box key={`${r.kind}-${r.id}`} flexDirection="row" height={1} backgroundColor={on ? t.selBg : undefined}>
            <text selectable={false}>
              <span fg={on ? t.accent : t.faint}>{on ? "▌" : " "}</span>
              <span fg={r.kind === "blocks" ? t.dim : t.text}>{pad(label, 14)}</span>
            </text>
            <text fg={t.dim}>{pad(i?.key ?? p.store.keyOf(r.id), 9) + fit(what, p.width - 28)}</text>
          </box>
        )
      })}
    </box>
  )
}

const statusName = (s: Status) => COLUMNS.find((c) => c.status === s)?.name ?? s[0]!.toUpperCase() + s.slice(1)

/** A message in a thread: who wrote it and when, then its Markdown. The ids are what copying
 *  looks for (`copy.ts`): a selection over all of its body copies its source. `on` when { } has
 *  focused it (y copies it). */
function Message({ id, who, agent, at, text, on }: { id: string; who: string; agent: boolean; at: string; text: string; on?: boolean }) {
  return (
    <box id={MSG + id} flexDirection="row" paddingBottom={1}>
      <text fg={t.accent} selectable={false} width={1} flexShrink={0}>{on ? "▌" : ""}</text>
      <box flexDirection="column" flexGrow={1}>
        <box id={MSG_HEAD + id} flexDirection="row" height={1}>
          <text fg={agent ? t.agent : t.accent} attributes={BOLD}>
            {who}
          </text>
          <text selectable={false}>
            <span fg={t.faint}>{`  ${ago(at)}`}</span>
          </text>
        </box>
        <Markdown text={text} />
      </box>
    </box>
  )
}

const TONE: Record<Tone, string | undefined> = { good: t.working, bad: t.bad, warn: t.you, handoff: t.accent }

/** An event in a thread (src/events.ts): one line in its own colour, `✓ you approved · merged into
 *  main (3 commits) · 20:05`, with its longer text folded under it: `▸ findings: …`, enter (once
 *  { } has focused it) opens it. */
export function Event({ item, open, on, width }: { item: Extract<ThreadItem, { type: "event" }>; open: boolean; on?: boolean; width: number }) {
  const { reply: r, fold } = item
  const c = TONE[item.tone]
  const preview = fold ? `: ${fold.text.split("\n").find((l) => l.trim())?.replace(/^[#>*\s-]+/, "").replace(/\*\*/g, "") ?? ""}` : ""
  return (
    <box id={MSG + r.id} flexDirection="row" paddingBottom={1}>
      <text fg={t.accent} selectable={false} width={1} flexShrink={0}>{on ? "▌" : ""}</text>
      <box flexDirection="column" flexGrow={1}>
        <box id={MSG_HEAD + r.id} flexDirection="row" height={1}>
          <text fg={c}>{fit(`${item.icon} ${item.line}`, width - 12)}</text>
          <text fg={t.faint} selectable={false}>{` · ${clock(r.at)}`}</text>
        </box>
        {fold && !open ? (
          <text fg={t.dim} selectable={false} paddingLeft={2}>{fit(`▸ ${fold.label}${preview}`, width - (on ? 19 : 5)) + (on ? "  enter opens" : "")}</text>
        ) : null}
        {fold && open ? (
          <box flexDirection="column" paddingLeft={2}>
            <text fg={t.dim} selectable={false}>{`▾ ${fold.label}${on ? "  enter folds" : ""}`}</text>
            <Markdown text={fold.text} />
          </box>
        ) : null}
      </box>
    </box>
  )
}

// ---- small overlays, drawn above the footer

function NewIssue({ field, team, project, parent, onSubmit }: { field: React.RefObject<TextareaRenderable | null>; team: string; project: string | null; parent?: Issue | null; onSubmit: () => void }) {
  return (
    <box flexDirection="column" height={2} paddingLeft={1} backgroundColor={t.field}>
      <text fg={t.dim}>{parent ? `New sub-issue of ${parent.key} ${parent.title}: its title` : `New issue in ${team}${project ? ` · ${project}` : ""}: its title (the description can follow in the thread)`}</text>
      <textarea ref={field} height={1} textColor={t.text} focusedBackgroundColor={t.field} keyBindings={[{ name: "return", action: "submit" }]} onSubmit={onSubmit} />
    </box>
  )
}

function Picker({ profiles, config, at }: { profiles: string[]; config: Config; at: number }) {
  return (
    <box flexDirection="column" paddingLeft={1} backgroundColor={t.field}>
      <text fg={t.dim}>Start which agent?</text>
      {profiles.map((name, k) => {
        const p = config.profiles[name]!
        const about = [p.agent, p.model, p.effort].filter(Boolean).join(" · ")
        return (
          <text key={name}>
            <span fg={k === at ? t.accent : t.faint}>{k === at ? "▌ " : "  "}</span>
            <span fg={t.text}>{pad(name, 12)}</span>
            <span fg={t.dim}>{about + (name === config.defaultProfile ? "  (default)" : "")}</span>
          </text>
        )
      })}
    </box>
  )
}

/** B: what an issue waits on. Its blockers first (⊘), then the issues the search matches; enter
 *  adds the highlighted one or removes it. */
function BlockerPicker(p: { field: React.RefObject<TextareaRenderable | null>; issue: Issue; choices: Issue[]; at: number; width: number; onQuery: () => void; onSubmit: () => void }) {
  return (
    <box flexDirection="column" paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.dim}>{fit(`What ${p.issue.key} waits on: search by number or title · enter adds or removes · ↑↓ choose · esc done`, p.width - 2)}</text>
      <box flexDirection="row" height={1}>
        <text fg={t.accent}>{"› "}</text>
        <textarea ref={p.field} flexGrow={1} height={1} placeholder="DEV-12, or words of a title" placeholderColor={t.dim} textColor={t.text} focusedBackgroundColor={t.field} keyBindings={[{ name: "return", action: "submit" }]} onSubmit={p.onSubmit} onContentChange={p.onQuery} />
      </box>
      {p.choices.length === 0 ? <text fg={t.dim}>  No issue matches.</text> : null}
      {p.choices.map((i, k) => {
        const has = p.issue.needs.includes(i.id)
        return (
          <text key={i.id} bg={k === p.at ? t.selBg : undefined}>
            <span fg={k === p.at ? t.accent : t.faint}>{k === p.at ? "▌" : " "}</span>
            <span fg={t.you}>{has ? "⊘ " : "  "}</span>
            <span fg={t.dim}>{pad(i.key, 9)}</span>
            <span fg={t.text}>{pad(fit(i.title, p.width - 32), p.width - 30)}</span>
            <span fg={t.dim}>{statusName(i.status)}</span>
          </text>
        )
      })}
    </box>
  )
}

/** The board view's one header row: team, project and repo (each "all" unless set), and the search
 *  with how many it found. `focus`: the field f is changing. */
function FilterRow(p: { filter: Filter; names: (f: FilterField) => string; focus: FilterField | null; searching: boolean; found: number; elsewhere: number; tab: Tab; width: number }) {
  const q = p.filter.query.trim()
  const other = p.tab === "backlog" ? "on the board" : "in the backlog"
  const right = q || p.searching ? `/ ${q}${q ? `  ${p.found} found${p.elsewhere ? ` · ${p.elsewhere} ${other}` : ""}` : ""}` : ""
  const leftW = FILTER_FIELDS.reduce((n, f, k) => n + (k ? 3 : 0) + f.length + 1 + Bun.stringWidth(fit(p.names(f), 24)), 0)
  return (
    <box height={1} flexDirection="row" flexShrink={0}>
      <text flexShrink={0} selectable={false}>
        {FILTER_FIELDS.map((f, k) => {
          const set = p.filter[f] !== null
          const on = p.focus === f
          return (
            <span key={f}>
              <span fg={t.faint}>{k ? " · " : ""}</span>
              <span fg={on ? t.accent : t.dim}>{`${f} `}</span>
              <span fg={on ? t.accent : set ? t.text : t.dim} bg={on ? t.selBg : undefined} attributes={set || on ? BOLD : 0}>
                {fit(p.names(f), 24)}
              </span>
            </span>
          )
        })}
      </text>
      <box flexGrow={1} />
      <text fg={p.searching ? t.accent : t.text} flexShrink={0} selectable={false}>{fit(right, Math.max(0, p.width - leftW - 2))}</text>
    </box>
  )
}

/** f: the values of one filter field, "all" first; j/k sets it as it moves. */
const FILTER_ROWS = 8
function FilterPicker(p: { field: FilterField; values: { value: string | null; name: string }[]; at: number; width: number }) {
  const fits = FILTER_ROWS
  const from = Math.max(0, Math.min(p.at - fits + 1, p.values.length - fits))
  return (
    <box flexDirection="column" paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.dim}>{fit(`Show which ${p.field}?`, p.width - 2)}</text>
      {p.values.slice(from, from + fits).map((v, k) => {
        const on = from + k === p.at
        return (
          <text key={v.value ?? ""} bg={on ? t.selBg : undefined}>
            <span fg={on ? t.accent : t.faint}>{on ? "▌ " : "  "}</span>
            <span fg={v.value === null ? t.dim : t.text}>{fit(v.name, p.width - 6)}</span>
          </text>
        )
      })}
    </box>
  )
}

/** /: the search, at the foot like vim's. It filters as it's typed. */
function SearchField(p: { field: React.RefObject<TextareaRenderable | null>; width: number; onQuery: () => void; onSubmit: () => void }) {
  return (
    <box flexDirection="row" height={1} paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.accent}>{"/ "}</text>
      <textarea ref={p.field} flexGrow={1} height={1} placeholder="DEV-12, or words of a title" placeholderColor={t.dim} textColor={t.text} focusedBackgroundColor={t.field} keyBindings={[{ name: "return", action: "submit" }]} onSubmit={p.onSubmit} onContentChange={p.onQuery} />
    </box>
  )
}

function Help() {
  const keys = [
    ["anywhere", "b board · gh home · / search · gr restart the runner · ? keys · esc back · q back/quit · ctrl+c quit · drag over text to copy it"],
    ["home", "j/k move · enter open · c new issue · a, gd, gt on a needs-you row"],
    ["board", "h/j/k/l move · gg/G · enter thread · [ ] board/backlog · / search, esc drops it · f filter by team, project, repo · s split · tab switch pane · c new issue · zo/zc/za open, close, toggle a parent's sub-issues · zR all open · zM all closed"],
    ["an issue", "y copy its key and title · A assign an agent (it starts in Todo, once nothing blocks it) · R ask the reviewer · B what it waits on · C new sub-issue · < > move between columns · a approve (merges) · gd diff in Hunk · gt agent's tab"],
    ["thread", "i write (in your review: a question, it stays there) · x request changes (back to In Progress) · enter send · shift+enter or ctrl+j new line · ctrl+g $EDITOR · [ ] prev/next · r walks Part of/Sub-issues/Blocked by/Blocks, enter opens one · { } focus a message, y copies it (else the newest)"],
    ["writing", "↑↓ earlier messages · @ an issue or agent · / commands: /agent /move /edit /review /changes, others go to the agent · tab takes a suggestion"],
  ]
  return (
    <box flexDirection="column" paddingLeft={1} backgroundColor={t.field}>
      {keys.map(([a, b]) => (
        <text key={a}>
          <span fg={t.accent}>{pad(a!, 10)}</span>
          <span fg={t.text}>{b}</span>
        </text>
      ))}
      <text fg={t.dim}>any key closes this</text>
    </box>
  )
}
