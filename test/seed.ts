// Fills the test/screen channel with a project and issues to look at. Writes only there.
import { board } from "@vercel/board"
const team = board()
const ch = "test/screen"
const have = await team.tasks.list({ channel: ch, state: "all", limit: 5 })
if (have.tasks.length) {
  console.log(`${ch} already has issues; leaving it`)
  process.exit(0)
}
const p = await team.post(ch, { text: "Demo project\nA project to try the screen on.", labels: { kind: "project", project: "demo" } })
await team.reply(p.id, "Two issues open, nothing blocked. Next: the review on the empty state.")
const mk = (text: string, labels: Record<string, string>) => team.tasks.create(ch, { text, labels: { project: "demo", ...labels } })
await mk("Show the empty state on the board\nWhen a project has no issues, say so and say how to add one.", { status: "review" })
await mk("Write the README\nHow to start it, the config, the keys.", { status: "todo" })
await mk("Pick colours that work in light terminals", { status: "todo" })
await mk("Board loads from the API", { status: "done" })
console.log("seeded", ch)
