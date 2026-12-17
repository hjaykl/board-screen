// Home's Next block (DEV-1095), out of the App: the open suggestions, the one opened into a line a part,
// where things stand, and what `y` and `x` on one do. The rules are src/next.ts's and src/stand.ts's;
// accepting and dropping are Actions' (src/actions.ts), as `issue accept` and `issue drop` call them.

import {
  useRef,
  useState,
} from "react"
import type { Actions } from "../actions"
import type { Config } from "../config"
import type { Issue } from "../model"
import {
  acceptedNote,
  afterParts,
  fullsInTurn,
  nextRows,
  type PartLine,
  partLines,
} from "../next"
import { whereThingsStand } from "../stand"
import type { Store } from "../store"
import {
  judge,
  type Suggestion,
  worldOf,
} from "../suggestions"
import type { Watcher } from "../watch"
import type { Note } from "./home"
import type { NextData } from "./next"

/** A row of Home that is a suggestion's: the suggestion, and the part when it is one of an opened one's lines. */
export type SuggestionRow = { s: Suggestion; part: PartLine | null }

/** Next's state and keys. `yours`: what is Jacob's move (Needs you's issues, the to-dos issues wait
 *  on), which where things stand points to; `noRepo`: why an issue's repo can't be worked in, which a
 *  move to Done's question needs (DEV-9967); `ask`: a yes/no question on the bottom line. */
export function useNext(o: {
  actions: Actions
  ask: (text: string, yes: () => void) => void
  config: Config
  issues: Issue[]
  noRepo: (i: Issue) => string | null
  setNote: (n: Note | null) => void
  store: Store
  watcher: Watcher
  yours: Set<string>
}) {
  const { actions, store, watcher, setNote } = o
  const [open, setOpen] = useState<string | null>(null)
  const busy = useRef(false) // a y on its way: a second one would accept it twice
  const profiles = Object.keys(o.config.profiles)
  const w = worldOf(store, profiles)
  const rows = nextRows(store.suggestions(), w)
  const opened = open ? (rows.shown.find((s) => s.id === open) ?? null) : null
  const parts = opened ? partLines(opened, judge(opened, w), w) : null
  // A Needs-you suggestion's issue is his move too: it can't start until he drops its canceled need.
  const stuck = new Set(rows.needsYou.map((x) => x.issue.id))
  const stand = whereThingsStand(o.issues, { ...watcher.startFacts(), issue: w.issue, keyOf: w.keyOf, yours: (id) => o.yours.has(id) || stuck.has(id) })
  const data: NextData = { shown: rows.shown, total: rows.total, open: opened?.id ?? null, parts, stand, issue: w.issue }
  // Home's rows, by a name of their own: each suggestion, and an opened one's lines under it.
  const nextIds: string[] = []
  const nextAt: SuggestionRow[] = []
  for (const s of rows.shown) {
    nextIds.push(`sug:${s.id}`)
    nextAt.push({ s, part: null })
    if (opened?.id !== s.id) continue
    for (const [n, part] of parts!.lines.entries()) {
      nextIds.push(`sug:${s.id}:${n}`)
      nextAt.push({ s, part })
    }
  }

  /** `y`: every part made, as their keys make them; a move to Done asks first what `>` asks, and a yes
   *  makes it all the same. The bottom line says what was done, in the words A and `>` use, and what
   *  was left out; or why nothing was. */
  const accept = (s: Suggestion, yes = false) => {
    if (busy.current) return
    busy.current = true
    setNote({ text: `doing ${s.key}` })
    void actions
      .acceptSuggestion(s, { profiles, noRepo: o.noRepo, yes })
      .then((r) => {
        if ("question" in r) return o.ask(r.question, () => accept(s, true))
        if ("refused" in r) return setNote({ text: r.refused, bad: true })
        // Each issue started as the parts leave it, the room counted in turn: three started under a
        // limit of one aren't all "starts now".
        const after = new Map(store.issues().map((i) => [i.id, afterParts(i, r.did)]))
        const full = fullsInTurn([...after.values()], watcher.startFacts())
        const startWords = (id: string) => ((i) => (i ? watcher.startNote(i, false, full.get(id) ?? null) : null))(after.get(id))
        setNote({ long: true, ...acceptedNote(s, r, { keyOf: (id) => store.keyOf(id), startWords }) })
      })
      .catch((err: Error) => setNote({ text: `${s.key} not done: ${err.message}`, bad: true }))
      .finally(() => (busy.current = false))
  }
  /** `x`: it ends as dropped, every part of it, and isn't suggested again. */
  const drop = (s: Suggestion) =>
    void actions.dropSuggestion(s).then(
      (r) => setNote("refused" in r ? { text: r.refused, bad: true } : { text: r.text }),
      (err: Error) => setNote({ text: `${s.key} isn't dropped: ${err.message}`, bad: true }),
    )

  return {
    accept,
    close: () => setOpen(null),
    data,
    drop,
    needsYou: rows.needsYou,
    nextAt,
    nextIds,
    open: opened?.id ?? null,
    /** `enter` on a row of several issues: its lines a part, or closed again. */
    toggle: (s: Suggestion) => setOpen((x) => (x === s.id ? null : s.id)),
    keyOf: w.keyOf,
  }
}
