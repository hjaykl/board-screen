// What writing a milestone takes (DEV-13974; out of src/actions.ts for DEV-16779): its reply's text and
// the renumbering a new place takes. Actions' `issue milestone new|edit` and the milestones made from
// Linear's (src/linear-milestones.ts, which the runner's look calls too) write them the same way.

import type { Milestone } from "./model"
import type { Store } from "./store"
import { whyOf } from "./writes"
import { ORDER } from "./labels"

/** A milestone's reply text: its name, then what makes it finished. */
export const milestoneReply = (name: string, doneWhen: string) => (doneWhen ? `${name}\nDone when: ${doneWhen}` : name)

/** Writes the orders `orders` gives the milestones in `all` (by slug) that have a reply. */
export async function renumber(store: Store, all: Milestone[], orders: Map<string, number>): Promise<{ ok: true } | { refused: string }> {
  for (const m of all) {
    const n = orders.get(m.slug)
    if (n === undefined || !m.id || n === m.order) continue
    try {
      await store.changeMilestone(m, null, { [ORDER]: String(n) })
    } catch (err) {
      return { refused: `the milestones' order didn't change: ${whyOf(err)}` }
    }
  }
  return { ok: true }
}
