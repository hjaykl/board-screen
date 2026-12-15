// An issue's thread as an agent reads it (`issue thread`, DEV-1280): Markdown, each message under
// who wrote it, when, and its ID (for `--since`).

import type { Issue, Reply } from "./model"

/** What a reply is, besides its text: the agent's hand-off, a reviewer's verdict, a merge. */
function what(r: Reply): string {
  if (r.handOff) return "hand-off"
  if (r.verdict) return `review: ${r.verdict}`
  return r.kind ?? ""
}

const when = (iso: string) => iso.replace("T", " ").replace(/:\d\d(\.\d+)?Z$/, " UTC")

/** Whether reply `id` comes after `since` (board IDs count up). */
const after = (id: string, since: string) => (/^\d+$/.test(id) && /^\d+$/.test(since) ? Number(id) > Number(since) : id > since)

/** The thread: the issue first (its title and description), then each reply, oldest first. With
 *  `since` (a message's ID), only the replies after it, and no issue. */
export function threadMarkdown(issue: Pick<Issue, "key" | "title" | "body" | "status">, replies: Reply[], since?: string): string {
  const shown = since ? replies.filter((r) => after(r.id, since)) : replies
  const msgs = shown.map((r) => {
    const tag = what(r)
    return `## ${r.who}${tag ? ` (${tag})` : ""} · ${when(r.at)} · #${r.id}\n\n${r.text.trim()}`
  })
  if (since) return msgs.length ? msgs.join("\n\n") : `(nothing in ${issue.key}'s thread after #${since})`
  const head = `# ${issue.key}: ${issue.title}\n\nStatus: ${issue.status}${issue.body ? `\n\n${issue.body.trim()}` : ""}`
  return [head, ...(msgs.length ? msgs : ["(no replies yet)"])].join("\n\n")
}
