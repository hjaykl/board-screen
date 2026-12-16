// M: an issue's milestone (DEV-13974). Its state is src/ui/use-milestone.ts.

import {
  type Issue,
  milestoneText,
} from "../../model"
import {
  fit,
  t,
} from "../theme"
import type { MilestoneChoice } from "../use-milestone"
import type {
  Overlay,
  OverlayRow,
} from "./overlay"

const rows = [
  { id: "milestone.choose", label: "j k", does: "choose", hint: "j/k choose", keys: { j: "milestoneDown", down: "milestoneDown", k: "milestoneUp", up: "milestoneUp" } },
  { id: "milestone.set", label: "enter", does: "put it there", hint: "enter puts it there", keys: { return: "milestoneSet" } },
  { id: "milestone.cancel", label: "esc", does: "cancel", hint: "esc cancel", keys: { escape: "closeMilestone" } },
] as const satisfies readonly OverlayRow[]

export const milestone: Overlay<"milestone", typeof rows> = {
  mode: "milestone",
  by: "name",
  rows,
  hints: ["milestone.choose", "milestone.set", "milestone.cancel"],
  homeLines: ({ mpick }) => 1 + mpick.choices.length,
  act: ({ mpick }) => ({
    milestoneDown: () => mpick.move(1),
    milestoneUp: () => mpick.move(-1),
    milestoneSet: () => void mpick.choose(),
    closeMilestone: mpick.close,
  }),
  draw: ({ mpick, projects, width }) => (mpick.issue && mpick.project ? <MilestonePicker issue={mpick.issue} project={projects.find((x) => x.slug === mpick.project)?.name ?? mpick.project} choices={mpick.choices} at={mpick.at} width={width} /> : null),
}

/** M: which of its project's milestones an issue serves (DEV-13974): each in order with its
 *  progress, the one it is in marked `●`, then "no milestone". Its lines: the question and a row each. */
function MilestonePicker(p: { issue: Issue; project: string; choices: MilestoneChoice[]; at: number; width: number }) {
  return (
    <box flexDirection="column" paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.dim}>{fit(`Which of ${p.project}'s milestones is ${p.issue.key} for?`, p.width - 2)}</text>
      {p.choices.map((c, k) => {
        const on = k === p.at
        const mine = c.slug === p.issue.milestone
        return (
          <text key={c.slug ?? ""} bg={on ? t.selBg : undefined}>
            <span fg={on ? t.accent : t.faint}>{on ? "▌" : " "}</span>
            <span fg={t.accent}>{mine ? "● " : "  "}</span>
            <span fg={c.row ? t.text : t.dim}>{c.row ? milestoneText(c.row, { width: p.width - 6 }) : "no milestone"}</span>
          </text>
        )
      })}
    </box>
  )
}
