// Whose panes may only read the board through Jacob's `issue` commands (DEV-147): a project's keeper
// while it runs (its root's keeper.block), and the lead (its root's lead.block). Both write one answer
// and change nothing, so a command of Jacob's that changes the board is refused there
// (src/issue-cmd.ts, refusedInPane).
//
// Pure: it reads the labels the runner wrote when it opened the pane.

import {
  KEEPER_BLOCK,
  LEAD_BLOCK,
} from "./labels"
import type { Store } from "./store"

/** Who runs in a pane that only reads: a project's keeper, or the lead. */
export type Reader = { by: "keeper"; project: string } | { by: "lead" }

/** Who runs in `block`, of those who only read; null for anyone else. */
export function readerIn(store: Pick<Store, "projects" | "labelOf" | "lead">, block: string | null | undefined): Reader | null {
  if (!block) return null
  const project = store.projects().find((p) => store.labelOf(p.id, KEEPER_BLOCK) === block)
  if (project) return { by: "keeper", project: project.slug }
  const lead = store.lead()
  return lead && store.labelOf(lead.id, LEAD_BLOCK) === block ? { by: "lead" } : null
}
