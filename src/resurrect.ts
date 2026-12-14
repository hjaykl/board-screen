// Bringing back an issue's agent whose tab was closed (DEV-96): resurrect it (the same conversation,
// from its resume record) or re-assign it (a new one, briefed with the thread, as `A` does).
//
// Rex keeps a pane's resume record (OSC 7577: `claude --resume <id>`, `pi --session <id>`) only
// while the pane is open, so the runner copies it onto the issue as it sees it (label `resume`, the
// command as JSON). What the agent was last sent is label `sent.upto` (the board ID of the last of
// Jacob's replies it has), so a resurrected agent is told what he wrote while it was down.
//
// Pure: test/resurrect.test.ts.

import type { Reply } from "./model"

export const RESUME = "resume"
export const SENT_UPTO = "sent.upto"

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
 *  before the board kept that, after its own last reply. His approval isn't a message to it. */
export function unsent(replies: Reply[], upto: string | null): Reply[] {
  const mine = (r: Reply) => !r.agent && r.kind !== "approval" && r.text.trim() !== "Approved."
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
