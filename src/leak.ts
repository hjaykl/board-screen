// The board stays private (DEV-12676, docs/proposals/pr-stage.md "The board stays private"). Jacob:
// the board is internal only, his own organising tool. Where the repo is a team's (a project with pull
// requests on, prs=on, or a repo whose config entry says `private: true`, DEV-12806: a work repo
// before its PR stage) its keys (DEV-31), its name and its address must never reach what the team
// sees: commit messages, code, comments, branch names, PR titles and bodies. Agents are told the rule
// (privateRule, in the worker's and reviewer's briefs and the notes that ask for commits), and the
// leak check reads what would be pushed before it is: a branch's commit messages and the lines its
// diff adds, and a PR's text, before its pull request; every commit push=true's push of main would
// send, before it. Pure: src/land.ts reads git for it, src/runner/landing.ts acts on a hit.

/** What gives the board away: the config's team keys (DEV, OPS), its names, and its address. */
export type LeakRules = { keys: string[]; names: string[]; addresses: string[] }

/** What the board is called, in words or as this repo (its own folder and command paths say it). */
export const BOARD_NAMES = ["Vercel Board", "board-screen"]

/** Where a leak is (a commit, a file's line, a file's name, the PR's title or body), and what it says. */
export type Leak = { where: string; found: string; text: string }

/** The rules for a board at `url` (the runner's BOARD_URL) with these team keys. Its address is the
 *  host with its port, which the board's links all carry; a bare localhost or loopback address
 *  without a port says nothing about the board, and would be found in any code that serves
 *  something, so it isn't one. */
/** The names one machine's own address goes by. */
const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"]

export function leakRules(keys: string[], url: string | null | undefined): LeakRules {
  let host = ""
  try {
    host = url ? new URL(url).host : ""
  } catch {}
  const loop = host.match(/^(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d+))?$/i)
  // a loopback address is the board only with its port, and then by any of its names
  const addresses = !host ? [] : !loop ? [host] : loop[1] ? LOOPBACK.map((h) => `${h}:${loop[1]}`) : []
  return { keys: [...new Set(keys.filter(Boolean))], names: BOARD_NAMES, addresses }
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** The expressions for all of it. Keys are as the board writes them (`DEV-31`, not `DEVELOP-2` or
 *  `dev-31`); names and addresses in any case; none as part of a longer word (`ADEV-3`), nor an address as part of a
 *  longer host or port. */
function patterns(r: LeakRules): RegExp[] {
  const out: RegExp[] = []
  if (r.keys.length) out.push(new RegExp(`(?<!\\w)(?:${r.keys.map(esc).join("|")})-\\d+\\b`, "g"))
  const loose = [...r.names.map((n) => `(?<!\\w)${esc(n).replace(/ /g, "[\\s_-]?")}(?!\\w)`), ...r.addresses.map((a) => `(?<![\\w.-])${esc(a)}(?![\\w-])`)]
  if (loose.length) out.push(new RegExp(loose.join("|"), "gi"))
  return out
}

/** Everything in `text` that gives the board away, each once. */
export function leaksIn(text: string, r: LeakRules): string[] {
  return [...new Set(patterns(r).flatMap((re) => [...text.matchAll(re)].map((m) => m[0])))]
}

/** A commit's or line's text, short enough for a list. */
const short = (s: string, n = 120) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** The commits that name the board, by their messages. `commits`: each one's hash and message. */
export function commitLeaks(commits: { sha: string; message: string }[], r: LeakRules): Leak[] {
  return commits.flatMap((c) => {
    const found = leaksIn(c.message, r)
    return found.length ? [{ where: `the message of commit ${c.sha.slice(0, 7)}`, found: found.join(", "), text: short(c.message.trim().split("\n")[0] ?? "") }] : []
  })
}

/** A path as git writes it in a patch's header: quoted, with C escapes, when it has unusual
 *  characters (core.quotePath). */
const unquote = (p: string) => (p.startsWith('"') && p.endsWith('"') ? p.slice(1, -1).replace(/\\(["\\])/g, "$1") : p)

/** One commit's patch (`git show -p -U0`, or `git diff -U0`): the lines it adds that name the board,
 *  by file and line, and the files it adds, renames or copies to a name that does (an empty or
 *  binary file has no lines, but its name is pushed; git shows no lines of a binary file, one with
 *  a NUL in its first 8 KB, so its contents aren't searched). Removed lines don't count, nor the name of a
 *  file it only edits: neither is something it brings. Lines are counted by the hunk's header, so an
 *  added line that starts with `++` isn't taken for a header. `of`: the commit, for where. */
export function diffLeaks(diff: string, r: LeakRules, of = ""): Leak[] {
  const out: Leak[] = []
  const at = (w: string) => (of ? `${w} in commit ${of.slice(0, 7)}` : w)
  let file = ""
  let header = "" // the diff --git line's paths, until the header says which is the file's
  let line = 0
  let left = { old: 0, new: 0 } // lines still to come in the current hunk
  const named = (path: string) => {
    const found = leaksIn(path, r)
    if (found.length) out.push({ where: at(`the file name ${path}`), found: found.join(", "), text: path })
  }
  for (const l of diff.split("\n")) {
    if (left.old > 0 || left.new > 0) {
      if (l.startsWith("+")) {
        const found = leaksIn(l.slice(1), r)
        if (found.length) out.push({ where: at(`${file}:${line}`), found: found.join(", "), text: short(l.slice(1).trim()) })
        line++
        left.new--
      } else if (l.startsWith("-")) left.old--
      else if (l.startsWith(" ")) {
        line++
        left = { old: left.old - 1, new: left.new - 1 }
      }
      continue
    }
    const hunk = l.match(/^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/)
    if (hunk) {
      left = { old: hunk[1] === undefined ? 1 : Number(hunk[1]), new: hunk[3] === undefined ? 1 : Number(hunk[3]) }
      line = Number(hunk[2])
      continue
    }
    if (l.startsWith("diff --git ")) {
      // `a/P b/P`: the same path twice, unless renamed (then `rename to` says the new one)
      header = l.slice("diff --git ".length)
      const half = (header.length - 1) / 2
      file = Number.isInteger(half) ? unquote(header.slice(half + 1)).replace(/^"?b\//, "") : ""
      continue
    }
    if (l.startsWith("new file mode")) named(file)
    const moved = l.match(/^(?:rename|copy) to (.*)$/)
    if (moved) named((file = unquote(moved[1]!)))
    const to = l.match(/^\+\+\+ (.*)$/)
    // git ends the name with a tab when it has a space in it
    if (to && to[1] !== "/dev/null") file = unquote(to[1]!.replace(/\t$/, "")).replace(/^b\//, "")
  }
  return out
}

/** One commit as `git show --format=%B%x00 -p` prints it: its message, the lines it adds and the
 *  files it names. The message ends at the first NUL, which git doesn't allow in one, so nothing a
 *  patch holds can be taken for the next part. Each commit on its own, not the branch's diff as a
 *  whole: a push sends them all, so a key one commit adds and a later one removes is still pushed. */
export function shownLeaks(sha: string, shown: string, r: LeakRules): Leak[] {
  const cut = shown.indexOf("\x00")
  const message = cut < 0 ? shown : shown.slice(0, cut)
  const patch = cut < 0 ? "" : shown.slice(cut + 1)
  return [...commitLeaks([{ sha, message }], r), ...diffLeaks(patch, r, sha)]
}

/** A PR's title and body that name the board (the PR flow checks them before they're sent). */
export function prLeaks(pr: { title: string; body: string }, r: LeakRules): Leak[] {
  const t = leaksIn(pr.title, r)
  const b = pr.body.split("\n").flatMap((l, n) => {
    const found = leaksIn(l, r)
    return found.length ? [{ where: `the PR's body, line ${n + 1}`, found: found.join(", "), text: short(l.trim()) }] : []
  })
  return [...(t.length ? [{ where: "the PR's title", found: t.join(", "), text: short(pr.title) }] : []), ...b]
}

/** The check's verdict in a sentence, for the thread's note and the worker (the list follows it). */
export function leakSummary(leaks: Leak[]): string {
  const [first] = leaks
  if (!first) return "nothing names the board"
  const more = leaks.length - 1
  return `it names the board: ${first.found} in ${first.where}${more ? `, and ${more} more` : ""}`
}

/** Each leak on a line: where, what, and the text it's in. */
export const leakList = (leaks: Leak[]) => leaks.map((l) => `${l.where}: ${l.found} (${l.text})`).join("\n")

/** Where the repo is a team's, the board stays private: the board's team keys and the issue's
 *  Linear key (label `linear`), if it has one, for what tells an agent the rule. */
export type Private = { keys: string[]; linear: string | null }

/** The rule as agents are told it, where the repo is a team's. `keys`: the board's team keys;
 *  `linear`: the issue's Linear key, the only one it may use. */
export function privateRule(keys: string[], linear: string | null): string {
  const k = keys.length ? keys.map((x) => `${x}-…`).join(", ") : "DEV-…"
  return `This repo is shared with a team, and the board is private. Never write the board, its keys (${k}), its name or its links in commits, code, comments, branch names or anything pushed. ${linear ? `Where a reference helps, use the Linear key, ${linear}, or nothing.` : "Where a reference would help, write nothing: this issue has no Linear key."} The \`issue\` command is fine to use: it talks to the board, not the repo. Whatever goes to the team is checked first, and work that names the board is refused.`
}
