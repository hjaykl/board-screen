// The PRs tab's state (DEV-12729; DEV-12564's proposal, "How it updates"): the screen's own read of the
// open pull requests of the repos in view, and the selection. It reads only while the tab is open: at
// once on opening, then every 30 s, in the background (gh is a process, Bun.spawn in src/github.ts, so
// a frame never waits for it), and not at all once it closes. The rows are kept in memory while the
// screen runs, never on disk: the screen is only a view, and the runner keeps its own poll. What it
// does on a PR goes to the runner (a) or the browser (gx), or is gh's (gc).

import {
  useEffect,
  useRef,
  useState,
} from "react"
import {
  GhError,
  type GitHub,
  type Pr,
  type Repo,
  repoArg,
} from "../github"
import type { Issue } from "../model"
import {
  grouped,
  groupOf,
  markOf,
  type PrRow,
  repoKey,
} from "./pr-rows"
import { SPIN } from "./theme"

/** A repo the tab reads: its name as the config has it (or the folder's, for an issue with none), its
 *  folder, and why it can't be read when the config's entry is wrong (repoProblem). */
export type PrSource = { folder: string; name: string; problem: string | null }

/** What one source's last read gave: its GitHub repo (null: its origin isn't on GitHub), its open PRs,
 *  and why the last read failed (the PRs of the read before are kept). */
type Read = { error?: string; prs?: Pr[]; repo: Repo | null }

/** How often it reads again while the tab is open. */
export const PRS_EVERY = 30_000

/** A line above the rows: a repo still being read, one that can't be, one with none open. */
export type PrNote = { s: string; bad: boolean }

export function usePrs(p: {
  every?: number
  frame: number
  github: GitHub
  /** The issue that holds PR `n` of the repo in `folder`, if one does. */
  link: (folder: string, n: number) => Issue | null
  open: boolean
  /** The GitHub repo of a folder's origin, null when it has none. */
  origin: (folder: string) => Promise<Repo | null>
  /** Whether the filter and the search let a row through. */
  passes: (row: PrRow) => boolean
  sources: PrSource[]
  working: (i: Issue) => boolean
}) {
  const [reads, setReads] = useState<Map<string, Read>>(() => new Map())
  const [sel, setSel] = useState<string | null>(null)
  const origins = useRef(new Map<string, Repo>())
  const poll = useRef<() => Promise<void>>(async () => {})
  const key = p.sources.map((s) => `${s.name}\0${s.folder}\0${s.problem ?? ""}`).join("\n")

  useEffect(() => {
    if (!p.open) return
    let live = true
    let running = false
    const put = (folder: string, r: Read) => live && setReads((m) => new Map(m).set(folder, r))
    const readOne = async (s: PrSource) => {
      let repo = origins.current.get(s.folder) ?? null
      if (!repo) {
        repo = await p.origin(s.folder).catch(() => null)
        if (repo) origins.current.set(s.folder, repo)
      }
      if (!repo) return put(s.folder, { repo: null })
      try {
        put(s.folder, { repo, prs: await p.github.openPrs(repo) })
      } catch (err) {
        const why = err instanceof GhError ? err.message : (err as Error).message
        if (live) setReads((m) => new Map(m).set(s.folder, { repo, prs: m.get(s.folder)?.prs ?? [], error: why }))
      }
    }
    poll.current = async () => {
      if (running) return
      running = true
      try {
        await Promise.all(p.sources.filter((s) => !s.problem).map(readOne))
      } finally {
        running = false
      }
    }
    void poll.current()
    const h = setInterval(() => void poll.current(), p.every ?? PRS_EVERY)
    return () => {
      live = false
      clearInterval(h)
      poll.current = async () => {}
    }
  }, [p.open, key])

  // The rows, a repo read twice (two names for one remote) once.
  const spin = SPIN[p.frame % SPIN.length]!
  const seen = new Set<string>()
  const all: PrRow[] = []
  const notes: PrNote[] = []
  for (const s of p.sources) {
    const r = reads.get(s.folder)
    if (s.problem) notes.push({ s: `✕ ${s.name}: ${s.problem}`, bad: true })
    else if (!r) notes.push({ s: `◌ reading ${s.name}'s pull requests`, bad: false })
    else if (!r.repo) notes.push({ s: `${s.name} has no GitHub origin, so no pull requests`, bad: false })
    else if (r.error) notes.push({ s: `✕ couldn't read ${repoArg(r.repo)}: ${r.error}`, bad: true })
    if (!r?.repo || seen.has(repoKey(r.repo))) continue
    seen.add(repoKey(r.repo))
    const key = repoKey(r.repo)
    for (const pr of r.prs ?? []) {
      const issue = p.link(s.folder, pr.number)
      const group = groupOf(pr, issue)
      all.push({ group, id: `${key}#${pr.number}`, issue, key, mark: markOf(group, pr, issue, !!issue && p.working(issue), spin), name: s.name, pr, repo: r.repo })
    }
  }
  const groups = grouped(all.filter(p.passes))
  const rows = groups.flatMap((g) => g.rows)
  const read = p.sources.some((s) => reads.get(s.folder)?.prs && !reads.get(s.folder)?.error)
  if (read && !rows.length) notes.push({ s: all.length ? "No open pull request here matches. esc drops the search · f changes the filter." : "No open pull requests.", bad: false })
  const selected = rows.find((r) => r.id === sel) ?? rows[0] ?? null

  const move = (dy: number) => {
    if (!rows.length) return
    const k = Math.max(0, rows.indexOf(selected!))
    setSel(rows[Math.max(0, Math.min(rows.length - 1, dy === Infinity ? rows.length - 1 : dy === -Infinity ? 0 : k + dy))]!.id)
  }

  return {
    groups,
    rows,
    notes,
    selected,
    move,
    /** Reads again now (after gc), while the tab is open. */
    refresh: () => void poll.current(),
    /** Whether several repos are in view: then a row names its repo. */
    repos: seen.size,
  }
}
