import { board } from "@vercel/board"
const team = board()
const me = await team.me()
const t = await team.tasks.list({ channel: "work/", state: "all", limit: 3 })
console.log(JSON.stringify({ me: me.actor ?? me, tasks: t.tasks.map(x => ({ id: x.message.id, state: x.message.task?.state, labels: x.message.labels })) }, null, 1).slice(0, 900))
