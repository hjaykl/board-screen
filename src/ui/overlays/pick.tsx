// A: which agent an issue is assigned to. A on a stopped agent's question, and /agent, open it too.

import type { Config } from "../../config"
import { profileText } from "../../model"
import {
  pad,
  t,
} from "../theme"
import type {
  Overlay,
  OverlayRow,
} from "./overlay"

const rows = [
  { id: "pick.choose", label: "j k", does: "choose", hint: "j/k choose", keys: { j: "pickDown", down: "pickDown", k: "pickUp", up: "pickUp" } },
  { id: "pick.assign", label: "enter", does: "assign", hint: "enter assigns (it starts in Todo, once nothing blocks it)", keys: { return: "pickAssign" } },
  { id: "pick.cancel", label: "esc", does: "cancel", hint: "esc cancel", keys: { escape: "closePick" } },
] as const satisfies readonly OverlayRow[]

export const pick: Overlay<"pick", typeof rows> = {
  mode: "pick",
  by: "name",
  rows,
  hints: ["pick.choose", "pick.assign", "pick.cancel"],
  homeLines: ({ pick }) => 1 + pick.profiles.length,
  act: ({ byId, pick, setMode }) => ({
    pickDown: () => pick.set((p) => p && { ...p, at: Math.min(pick.profiles.length - 1, p.at + 1) }),
    pickUp: () => pick.set((p) => p && { ...p, at: Math.max(0, p.at - 1) }),
    pickAssign: () => {
      setMode("normal")
      const i = pick.now && byId.get(pick.now.id)
      if (i) pick.assign(i, pick.profiles[pick.now!.at]!)
    },
    closePick: () => setMode("normal"),
  }),
  draw: ({ config, pick }) => (pick.now ? <Picker profiles={pick.profiles} config={config} at={pick.now.at} /> : null),
}

function Picker({ profiles, config, at }: { profiles: string[]; config: Config; at: number }) {
  return (
    <box flexDirection="column" paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.dim}>Assign to which agent?</text>
      {profiles.map((name, k) => {
        const about = profileText(config.profiles[name]!)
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
