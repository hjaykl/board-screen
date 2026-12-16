// What has the focus in a thread (DEV-10482: out of the App, which held it beside everything else).

import type { ScrollBoxRenderable } from "@opentui/core"
import {
  useRef,
  useState,
} from "react"
import { threadItems } from "../events"
import {
  inLoop,
  type Issue,
} from "../model"
import type { Store } from "../store"
import { MSG } from "./copy"
import type { Note } from "./home"
import {
  folds,
  relationAt,
  relationLines,
  relationStops,
  sortRelations,
  stopOf,
} from "./relations"
import type { Relation } from "./view"

/** The open thread's focus: its scroll; the highlighted relation line (r), whose issue enter opens
 *  (or, on a folded group's `+N more`, whose group it shows); whether its long relation groups are
 *  open (za); the focused message ({ }), which y copies; and the event lines opened (enter). A
 *  relation, an open group or a message is kept with the issue it was on, so another thread starts
 *  with none. */
export function useThreadFocus(p: { issue: Issue | null; store: Store; kids: Map<string, Issue[]>; setNote: (n: Note) => void }) {
  const { issue, store } = p
  const [rel, setRel] = useState<{ id: string; at: number } | null>(null)
  const [openFor, setOpenFor] = useState<string | null>(null) // the issue whose long relation groups are open
  const [msgAt, setMsgAt] = useState<{ id: string; at: number } | null>(null)
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set()) // reply IDs
  const scroll = useRef<ScrollBoxRenderable>(null)

  const relations: Relation[] = issue
    ? sortRelations([
        // A parent label that loops counts as none (DEV-10063).
        ...(issue.parent && !inLoop(issue, { get: (id) => store.find(id) ?? undefined }) ? [{ kind: "parent" as const, id: issue.parent }] : []),
        ...(p.kids.get(issue.id) ?? []).map((k) => ({ kind: "sub" as const, id: k.id })),
        ...issue.blockedBy.map((id) => ({ kind: "by" as const, id })),
        ...store.dependents(issue.id).map((id) => ({ kind: "blocks" as const, id })),
      ])
    : []
  const relOpen = !!issue && openFor === issue.id
  const relLines = relationLines(relations, relOpen)
  // What r walks and relAt counts: the lines shown, a folded group's `+N more` among them (DEV-15345).
  const stops = relationStops(relLines)
  const relAt = rel && issue && rel.id === issue.id && rel.at < stops.length ? rel.at : null
  const foldRelations = (how: "o" | "c" | "a") => {
    if (!issue) return
    if (!folds(relations)) return p.setNote({ text: `${issue.key} has no long relation groups to fold` })
    const open = how === "o" || (how === "a" && !relOpen)
    setOpenFor(open ? issue.id : null)
    // The highlight stays on its relation (on `+N more`, the first it hid), wherever opening or
    // folding the groups puts it: its line, or the `+N more` that now stands for it.
    if (relAt !== null) setRel({ id: issue.id, at: stopOf(relationStops(relationLines(relations, open)), relationAt(stops[relAt]!)) })
  }
  // The thread's messages, oldest first: the issue's own text, then its replies as the thread shows
  // them (an approval and its landing are one line).
  const messages: { id: string; text: string; fold?: boolean }[] = issue
    ? [{ id: issue.id, text: issue.body || issue.title }, ...threadItems(store.replies(issue.id) ?? []).map((it) => ({ id: it.reply.id, text: it.reply.text, fold: it.type === "event" && it.fold !== null }))]
    : []
  const msgFocus = msgAt && issue && msgAt.id === issue.id && msgAt.at < messages.length ? msgAt.at : null

  return {
    scroll,
    relations,
    relLines,
    relAt,
    /** The highlighted line: a relation, or a folded group's `+N more`. */
    relStop: relAt === null ? null : stops[relAt]!,
    messages,
    msgFocus,
    unfolded,
    /** r: the next relation line, then none. */
    nextRelation: () => {
      if (!issue || !relations.length) return p.setNote({ text: `${issue?.key ?? "it"} has no sub-issues or blockers · C makes a sub-issue · B adds a blocker` })
      const at = relAt === null ? 0 : relAt + 1
      setRel(at < stops.length ? { id: issue.id, at } : null)
    },
    dropRelation: () => setRel(null),
    /** zo zc za: show a long group's every row, fold it again, or toggle. The highlight keeps its
     *  relation: enter on `+N more` shows them with the highlight on the first row the fold hid, and
     *  folding moves a hidden row's highlight to its group's `+N more`. */
    foldRelations,
    /** { }: the previous or next message, scrolled into view. */
    stepMessage: (dir: 1 | -1) => {
      if (!issue || !messages.length) return
      const at = Math.max(0, Math.min(messages.length - 1, msgFocus === null ? (dir < 0 ? messages.length - 1 : 0) : msgFocus + dir))
      setMsgAt({ id: issue.id, at })
      scroll.current?.scrollChildIntoView(MSG + messages[at]!.id)
    },
    dropMessage: () => setMsgAt(null),
    /** Opens a folded event line, or folds it again. */
    toggleFold: (id: string) => {
      const opening = !unfolded.has(id)
      setUnfolded((s) => {
        const n = new Set(s)
        if (!n.delete(id)) n.add(id)
        return n
      })
      // An opened fold reads from its event line down: at the end of the thread, the bottom
      // stuck to the view and showed only its last findings (DEV-10407).
      if (opening) scroll.current?.scrollChildIntoView(MSG + id, { align: "start" })
    },
  }
}
