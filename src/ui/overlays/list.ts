// Every overlay (overlay.ts says what one is). A new one is its file, an import and a line here.

import type {
  ActionsOf,
  KeyEvent,
} from "../keys"
import { blockers } from "./blockers"
import { filter } from "./filter"
import { finish } from "./finish"
import { linear } from "./linear"
import { log } from "./log"
import { milestone } from "./milestone"
import { newIssue } from "./new"
import type { Given } from "./overlay"
import { pick } from "./pick"
import { search } from "./search"
import { todo } from "./todo"

/** In name order. */
export const OVERLAYS = [
  blockers,
  filter,
  finish,
  linear,
  log,
  milestone,
  newIssue,
  pick,
  search,
  todo,
] as const

type Each = (typeof OVERLAYS)[number]
export type OverlayMode = Each["mode"]
type OverlayAction = ActionsOf<Each["rows"][number]>

/** The overlay `mode` is, or null: one of the views, or a question on the bottom line. */
export const overlayOf = (mode: string): Each | null => OVERLAYS.find((o) => o.mode === mode) ?? null

/** What every overlay's keys do. Each names its actions apart from the others' (test/keys.test.ts). */
export const overlayActions = (g: Given): Record<OverlayAction, (key: KeyEvent) => void> => Object.assign({}, ...OVERLAYS.map((o) => o.act(g)))
