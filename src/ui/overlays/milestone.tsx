// M: an issue's milestone.

import {
  type Issue,
  milestoneText,
} from "../../model"
import {
  fit,
  t,
} from "../theme"
import type { MilestoneChoice } from "../use-milestone"

/** M: which of its project's milestones an issue serves (DEV-13974): each in order with its
 *  progress, the one it is in marked `●`, then "no milestone". Its lines: the question and a row each. */
export function MilestonePicker(p: { issue: Issue; project: string; choices: MilestoneChoice[]; at: number; width: number }) {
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
