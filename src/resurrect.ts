// An issue's agent whose tab was closed (DEV-96): resurrect it (the same conversation,
// from its resume record) or re-assign it (a new one, briefed with the thread, as `A` does).
//
// Rex keeps a pane's resume record (OSC 7577: `claude --resume <id>`, `pi --session <id>`) only
// while the pane is open, so the runner copies it onto the issue as it sees it (label `resume`, the
// command as JSON). What the agent was last sent is label `sent.upto` (the board ID of the last of
// Jacob's replies it has), so a resurrected agent is told what he wrote while it was down.
//
// Pure: test/resurrect.test.ts.

import {
  type Private,
  privateRule,
} from "./leak"
import {
  fromJacob,
  type Reply,
} from "./model"
import { labelFits } from "./labels"

/** The flags that carry a conversation's ID, by agent. */
const ID_FLAGS = ["--resume", "-r", "--session"]
/** The flags kept from a resume record besides the ID: the ones the board itself starts agents with
 *  (a profile's model and effort). Anything else (a prompt, permission flags, a token) is dropped. */
const KEEP_FLAGS = ["--model", "--effort", "--thinking"]

/** The command that resumes the conversation in a resume record, or null when it has none: a
 *  record without a conversation ID (a pane that never got one), or none at all. The program and
 *  its ID first, then the model and effort it ran with. */
export function resumeCommand(record: { command?: string[] } | null | undefined): string[] | null {
  const c = record?.command ?? []
  const program = c[0]?.split("/").pop()
  if (!program) return null
  const i = c.findIndex((a, k) => k > 0 && ID_FLAGS.includes(a))
  const id = i > 0 ? c[i + 1] : undefined
  if (!id || id.startsWith("-")) return null
  const out = [program, c[i]!, id]
  for (let k = 1; k < c.length - 1; k++) if (KEEP_FLAGS.includes(c[k]!)) out.push(c[k]!, c[k + 1]!)
  return out
}

/** The `resume` label for a command, as JSON, or null when even its shortest form won't fit a label
 *  (DEV-11367). Cutting it would break it, so a command too long for one keeps only the program and
 *  its conversation (it resumes without the model and effort flags it ran with). */
export function resumeLabel(command: string[]): string | null {
  for (const c of [command, command.slice(0, 3)]) {
    const label = JSON.stringify(c)
    if (labelFits(label)) return label
  }
  return null
}

/** The `resume` label's command, or null when it has none or it doesn't parse. */
export function parseResume(label: string | null): string[] | null {
  if (!label) return null
  try {
    const c = JSON.parse(label)
    return Array.isArray(c) && c.length >= 3 && c.every((a) => typeof a === "string") ? c : null
  } catch {
    return null
  }
}

const quote = (s: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`)

/** The line typed into the new tab's shell: the command, quoted, then the first message from a
 *  file (read by the shell, so it can be any length and hold anything; the file goes once read). */
export function resumeShell(command: string[], promptFile?: string | null): string {
  const line = command.map(quote).join(" ")
  if (!promptFile) return line
  const f = quote(promptFile)
  return `${line} "$(cat ${f} && rm -f ${f})"`
}

const SHELLS = new Set(["zsh", "bash", "fish", "sh", "dash", "ksh", "tcsh", "csh", "nu", "elvish", "xonsh"])

/** Whether what runs in front in a pane is a shell, so a resume line may be typed into it. Anything
 *  else (an agent Rex's list missed, vim, a server) or not knowing is no: the line would go to that
 *  program, so a new tab opens instead. */
export function isShell(fg: { name?: string; argv0?: string } | null | undefined): boolean {
  if (!fg) return false
  const names = [fg.name, fg.argv0].filter((n): n is string => !!n).map((n) => n.split("/").pop()!.replace(/^-/, ""))
  return names.length > 0 && names.every((n) => SHELLS.has(n))
}

/** What's typed into a pane that's open but back at its shell (the agent exited, or Rex restored the
 *  pane without it): the line cleared first (ctrl+u), then into the folder and the resume line. */
export const inPane = (dir: string, line: string) => `\x15cd ${quote(dir)} && ${line}\r`

/** Jacob's replies the agent never got: after `upto` (the last it has), else, for an agent started
 *  before the board kept that, after its own last reply. Only his own words (fromJacob: nothing from
 *  Linear reaches an agent without his go, DEV-13111), and not an unlabelled `Approved.` either: his
 *  approval isn't a message to it. */
export function unsent(replies: Reply[], upto: string | null): Reply[] {
  const mine = (r: Reply) => fromJacob(r) && r.text.trim() !== "Approved."
  if (upto !== null) return replies.filter((r) => mine(r) && Number(r.id) > Number(upto))
  const last = replies.findLastIndex((r) => r.agent)
  return replies.slice(last + 1).filter(mine)
}

/** The resurrected agent's first message: what Jacob wrote while its tab was closed. */
export function catchUp(messages: Reply[]): string | null {
  if (!messages.length) return null
  const one = messages.length === 1
  return [`While your tab was closed Jacob wrote ${one ? "this" : "these"} in the issue's thread:`, ...messages.map((m) => m.text.trim())].join("\n\n")
}

/** What a stopped agent's issue offers: resurrect it when there's a conversation to resume, and
 *  re-assign it always. */
export type Choice = { resurrect: boolean; reassign: true }
export const choiceFor = (resume: string[] | null): Choice => ({ resurrect: resume !== null, reassign: true })

/** The thread's state line for a stopped agent: writing to it asks whether to resurrect it. */
export function stoppedLine(agent: string, c: Choice): string {
  return c.resurrect ? `✕ ${agent} stopped · write to bring it back · A re-assign` : `✕ ${agent} stopped · A re-assign (no conversation to resume)`
}

/** The question when Jacob writes to a stopped agent: his message is on the board already, and goes
 *  to whichever he picks. */
export function stoppedQuestion(key: string, agent: string, c: Choice): string {
  return `${key}'s ${agent} isn't running (its tab was closed); your message is on the board. ${c.resurrect ? "r resurrect it · " : ""}A re-assign · any other key leaves it`
}

// ---- DEV-828: writing in a Done issue's thread resurrects its agent. Done's clear-up closes the
// agent's tab and drops its rex.block, but keeps its resume label, so the same conversation comes
// back, told the issue is Done, with Jacob's message. The issue stays Done: work that needs another
// landing goes on a follow-up issue (`issue follow-up`), since the board can't reopen a completed task.

/** What writing to an issue does once Jacob's message is on the board: send it to its running
 *  agent, ask whether to resurrect one whose tab closed, resurrect a Done or parked issue's agent (no
 *  question: the state line said so before he wrote; parking closed its tab, DEV-17906), or nothing
 *  more (no agent, or a Done one with no conversation to resume). */
export type OnWrite = "send" | "ask" | "resurrect" | "post"
export function onWrite(o: { status: string; block: string | null; running: boolean; resume: boolean; parked?: boolean }): OnWrite {
  if (o.block && o.running) return "send"
  if (o.status === "done" || o.parked) return o.resume ? "resurrect" : "post"
  return o.block ? "ask" : "post"
}

/** The thread's state line for a Done issue whose agent isn't running: what writing to it will do.
 *  `followed`: its agent moved onto that follow-up issue, so it doesn't come back here. */
export function doneLine(agent: string, resume: boolean, followed: string | null = null): string {
  if (followed) return `✓ done · ${agent} carries on in ${followed}: write there`
  return resume ? `✓ done · writing brings ${agent} back (it stays Done)` : `✓ done · writing only posts: ${agent} has no conversation to resume`
}

/** The status line while Jacob writes in a Done issue's thread, before he sends. */
export function doneHint(agent: string, resume: boolean, followed: string | null = null): string {
  if (followed) return `enter posts it (${agent} carries on in ${followed}: write there to reach it) · esc stop typing`
  return resume ? `enter sends it and brings ${agent} back (the issue stays Done) · ctrl+g editor · esc stop typing` : `enter posts it (no agent comes back: ${agent} has no conversation to resume) · esc stop typing`
}

/** Where a Done issue's agent comes back: in a worktree on its branch while the branch is there
 *  (made again when the clear-up removed it), else, the branch merged and gone, the repo's main
 *  checkout. */
export const doneWhere = (branchExists: boolean): "worktree" | "main" => (branchExists ? "worktree" : "main")

export type DoneFacts = {
  key: string
  branch: string | null
  where: "worktree" | "main"
  dir: string
  unmerged: number // the branch's commits not on main: 0 once it landed (or it's gone)
  messages: Reply[] // what Jacob wrote that it never got
  cli: string // the board's issue command
  private?: Private | null // the repo is a team's: the board stays private (DEV-12676, DEV-12806)
}

/** A Done issue's resurrected agent's first message: the issue is Done (and merged), where it is
 *  now, what Jacob wrote, and how work that needs another landing goes (a follow-up issue). With
 *  the repo a team's, the rule again, since it may commit (DEV-12676, DEV-12806). */
export function doneBrief(f: DoneFacts): string {
  const merged = f.unmerged ? `Done, but ${f.branch} has ${f.unmerged} commit${f.unmerged === 1 ? "" : "s"} that never reached main` : "Done and merged"
  const where =
    f.where === "worktree"
      ? `Its worktree was cleared up at Done; you're back in one on ${f.branch}, at ${f.dir}.`
      : `${f.branch ? `Its branch ${f.branch} is gone, so you're` : "You're"} in the repo's main checkout, ${f.dir}: don't commit there.`
  const one = f.messages.length === 1
  return [
    `${f.key} is ${merged}. ${where}`,
    `Jacob wrote ${one ? "this" : "these"} in its thread after that:`,
    ...f.messages.map((m) => m.text.trim()),
    `If it needs no change that lands, just answer: the issue stays Done. If your work needs another landing, first run \`${f.cli} follow-up "what's left"\`: it opens a follow-up issue linked to ${f.key} (a Done issue can't reopen), moves you onto it and says where to work. Commit there and hand off with \`${f.cli} ready "what changed"\` as usual: it goes through review.`,
    f.private ? privateRule(f.private.keys, f.private.linear) : "",
  ]
    .filter(Boolean)
    .join("\n\n")
}

/** The follow-up issue's text: its title, that it follows the Done one, and what else was said. */
export function followUpText(title: string, body: string, key: string): string {
  return [title, `Follows ${key}, which is Done.`, body].filter(Boolean).join("\n\n")
}
