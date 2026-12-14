// What the test channel holds: each issue's labels and its replies. Reads only.
import { board } from "@vercel/board"
const team = board()
const { tasks } = await team.tasks.list({ channel: "test/screen", state: "all", limit: 50 })
for (const s of tasks) {
  const m = s.message
  const th = await team.thread(m.id)
  console.log(`#${m.id} ${m.task?.state} ${JSON.stringify(m.labels)} ${m.text.split("\n")[0]}`)
  for (const r of th.replies) console.log(`   ↳ ${r.labels?.author ?? r.author?.handle}: ${r.text.slice(0, 80).replace(/\n/g, " ")}`)
}
