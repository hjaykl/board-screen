// Home: what needs Jacob (failures of the runner first), then his projects. And the two lines the
// screen keeps around every view: the runner's state at the top, a note at the bottom.

import { ago, projectRows, type NeedsYou } from "../model"
import type { RunnerAlert } from "../watch"
import { BOLD, SPIN, fit, keyWidth, pad, t } from "./theme"
import { TITLE } from "./copy"

/** The runner's state on the top line: on every view when it's down, starting or failing; on Home
 *  also when it runs (`runner up 2h`, dim), so Home always says whether the board drives itself. */
export function runnerMark(w: { runner: string; runnerFailing: string | null; runnerSince: number | null }, home: boolean, now = Date.now()): Note | null {
  if (w.runner === "failing") return { text: `◌ runner failing: ${fit(w.runnerFailing ?? "", 50)} · gr restarts`, bad: true }
  if (w.runner !== "running") return { text: `◌ runner ${w.runner}`, bad: true }
  if (!home) return null
  return { text: w.runnerSince ? `runner up ${ago(new Date(w.runnerSince).toISOString(), now)}` : "runner up" }
}

export type ReviewRow = { summary: string | null; verdict: string | null; reviewer: string | null; diff: string | null }

/** The screen's bottom line when it has something to say: a failure (✕, red) or a progress note
 *  (what was just done, neutral). */
export type Note = { text: string; bad?: boolean }
export const noteLine = (n: Note) => (n.bad ? `✕ ${n.text}` : `› ${n.text}`)

/** A review row's "what": who reviewed it and how, and the diff's size. */
export function reviewWhat(f: ReviewRow): string {
  const v = f.verdict === "approve" ? `✓ ${f.reviewer ?? "agent"} approved` : f.verdict === "changes" ? `✕ ${f.reviewer ?? "agent"}: changes` : f.verdict ? `? ${f.reviewer ?? "agent"}: no verdict` : "no agent review"
  return ["review", v, f.diff].filter(Boolean).join(" · ")
}

export function Home({ needs, alerts = [], facts, reason, rows, row, width, frame }: { needs: NeedsYou[]; alerts?: RunnerAlert[]; facts: (n: NeedsYou) => ReviewRow | null; reason: (n: NeedsYou) => string; rows: ReturnType<typeof projectRows>; row: number; width: number; frame: number }) {
  const w = width - 4
  const rowFacts = needs.map(facts)
  // A review's "what" is longer (verdict, diff size): with one in the list, every row gives it room.
  const whatW = rowFacts.some(Boolean) ? Math.min(46, Math.max(24, Math.floor(w / 2) - 10)) : 24
  const keyW = keyWidth(needs.map((n) => n.issue.key))
  const titleW = w - 12 - keyW - whatW
  const besideAge = keyW + titleW + whatW + 1 // a row between its mark and its age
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
          <text fg={t.bad}>{pad(fit(a.text, besideAge - 2), besideAge)}</text>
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
            <text fg={t.dim}>{pad(n.issue.key, keyW)}</text>
            <text id={TITLE + n.issue.id} fg={t.text}>{pad(fit(n.issue.title, titleW - 2), titleW)}</text>
            <text fg={whatC}>{pad(fit(what, whatW), whatW + 1)}</text>
            <text fg={t.dim} selectable={false}>{ago(n.since)}</text>
          </box>
        )
        if (!f) return <box key={n.issue.id}>{line}</box>
        return (
          <box key={n.issue.id} flexDirection="column" backgroundColor={on ? t.selBg : undefined}>
            {line}
            <text fg={t.dim}>{" ".repeat(3 + keyW) + fit(f.summary ?? "(no summary: it reached review without issue ready)", w - 4 - keyW)}</text>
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
