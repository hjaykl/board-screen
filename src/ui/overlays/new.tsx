// c: a new issue; C: a new sub-issue. Which of the two, and making it, are src/ui/use-new-issue.ts's.

import type { TextareaRenderable } from "@opentui/core"
import type { Issue } from "../../model"
import { t } from "../theme"
import type {
  Overlay,
  OverlayRow,
} from "./overlay"

const rows = [
  { id: "new.create", label: "enter", does: "create", hint: "enter create" },
  { id: "new.cancel", label: "esc", does: "cancel", hint: "esc cancel", keys: { escape: "closeNew" } },
] as const satisfies readonly OverlayRow[]

export const newIssue: Overlay<"new", typeof rows> = {
  mode: "new",
  rows,
  hints: ["new.create", "new.cancel"],
  homeLines: () => NEW_ISSUE,
  focus: ({ newIssue }) => newIssue.field.current?.focus(),
  act: ({ setMode }) => ({ closeNew: () => setMode("normal") }),
  draw: ({ boardProject, config, newIssue, selected }) => <NewIssue field={newIssue.field} team={(selected?.team ?? config.teams[0]!).key} project={boardProject} parent={newIssue.parent} onSubmit={() => void newIssue.create()} />,
}

export const NEW_ISSUE = 2 // its lines
function NewIssue({ field, team, project, parent, onSubmit }: { field: React.RefObject<TextareaRenderable | null>; team: string; project: string | null; parent?: Issue | null; onSubmit: () => void }) {
  return (
    <box flexDirection="column" height={NEW_ISSUE} paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.dim}>{parent ? `New sub-issue of ${parent.key} ${parent.title}: its title` : `New issue in ${team}${project ? ` · ${project}` : ""}: its title (the description can follow in the thread)`}</text>
      <textarea ref={field} height={1} textColor={t.text} focusedBackgroundColor={t.field} keyBindings={[{ name: "return", action: "submit" }]} onSubmit={onSubmit} />
    </box>
  )
}
