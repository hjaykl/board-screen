// What `issue thread` and `issue new` are given (src/issue-main.ts), read into a request's fields.
// A string is the usage error to print.

export type NewArgs = { title: string; body?: string; status: "backlog" | "todo"; needs: string[] }

/** `issue new "title" [--body <text>|-] [--status backlog|todo] [--needs DEV-a[,DEV-b]]...`: the
 *  title may be several words unquoted; `--body -` reads the body from `stdin()`. */
export async function parseNew(args: string[], stdin: () => Promise<string> = () => Bun.stdin.text()): Promise<NewArgs | string> {
  const words: string[] = []
  let body: string | undefined
  let status: string = "backlog"
  const needs: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    const flag = a.match(/^--(body|status|needs)(?:=(.*))?$/)
    if (!flag) {
      if (a.startsWith("--")) return `no option ${a}`
      words.push(a)
      continue
    }
    const v = flag[2] ?? args[++i]
    if (v === undefined) return `--${flag[1]} needs a value`
    if (flag[1] === "body") body = v === "-" ? await stdin() : v
    else if (flag[1] === "status") status = v.toLowerCase()
    else needs.push(...v.split(/[,\s]+/).filter(Boolean))
  }
  const title = words.join(" ").trim()
  if (!title) return "new needs a title"
  if (status !== "backlog" && status !== "todo") return `--status is backlog or todo, not ${status}`
  for (const n of needs) if (!/^(#?\d+|[A-Za-z]+-\d+)$/.test(n)) return `--needs takes issue keys like DEV-12, not ${n}`
  return { title, ...(body?.trim() ? { body: body.trim() } : {}), status, needs }
}

/** `issue thread [--since <id>]`: the message ID (`#123` or `123`) to show what came after. */
export function parseThread(args: string[]): { since?: string } | string {
  if (!args.length) return {}
  const m = args.join(" ").match(/^--since(?:=|\s+)#?(\d+)$/)
  return m ? { since: m[1]! } : `thread takes only --since <message id>`
}
