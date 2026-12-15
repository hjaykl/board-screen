# board-screen

A terminal screen over Jacob's Vercel Board, and the runner behind it. He plans work Linear-style
(projects, issues, sub-issues, a kanban, threads) and coding agents (Claude Code, pi) do it: an
issue moved to Todo with an agent assigned is started in its own git worktree, reviewed by another
agent, shown to him, and landed on `main` when he approves.

- **The screen** is a view: Home (what needs him, his to-dos, then his projects), a board, an issue's thread.
- **The runner** does everything that must happen with the screen closed: it starts agents, posts
  their replies, runs reviews, lands approved branches and clears up.
- **The board is the state.** Both read and write it; neither keeps a copy of the truth elsewhere.

The design is the `board-design` skill in the dotfiles. Agents working on this repo: read
[.agents/skills/board-screen/SKILL.md](.agents/skills/board-screen/SKILL.md) first.

## Running it

```sh
bin/board-screen          # the screen, as the settings' `me` (jacob)
bin/issue runner start    # the runner, in a background Rex tab (Rex's config and the screen start it too)
bin/log "what happened"   # an entry in today's daily log, from any shell (docs/log.md)
bin/issue list --waiting  # the board from a shell: list, show, next, new, move, needs, reply, milestone… (bin/issue help)
bin/board-setup           # a new machine with a board of its own (the work laptop): docs/setup.md
bin/board-server status   # that machine's board server: start, stop, restart, status, backup
npm test                  # every test, then the frames again with NO_COLOR=1; no network
npm run check             # types
npm run tidy              # after touching imports: one name a line, in name order (after a conflict in one, keep both sides first)
```

`bin/board-screen` finds the board as `vb-as` does: the address in `~/.config/vb/settings`, the
caller's secret in `~/.config/vb/callers.env` (`BOARD_CALLER=<name>` picks another caller). On a
machine that keeps its own board (`board_server` in the settings) it starts that board's server first. It runs
the project's own Bun (`node_modules/.bin/bun`), so nothing is installed globally. It needs Rex
(agents are Rex tabs) and the dotfiles' agent tooling ([what exactly](docs/architecture.md#what-it-needs-from-the-dotfiles)).
`bin/issue`'s commands for Jacob find the board the same way; each is the same change as the
screen's key ([the `issue` command](docs/agents.md#jacobs-commands-on-any-issue)).

`npm test` and `npm run check` are cached (Turborepo, `turbo.json`, DEV-14204): a repeat run on code
that hasn't changed (the same `src/`, `test/`, `bin/`, `rex/`, package files and the docs the tests
read, under the same `NO_COLOR` and terminal) prints the passing run's output again at once, ending
`FULL TURBO`, instead of running it. Only passes are kept, in `~/.cache/board-screen/turbo`, which every
worktree shares. For a real run whatever the cache holds: `npm test -- --force` (or `TURBO_FORCE=1`).

`bun test` never reaches your own state, config, history, worktrees, board or Rex: `test/preload.ts`
points them all at a temporary folder (and fakes `rex` and `hunk-open` so a stray call fails), and
under test a default folder throws (`src/guard.ts`) rather than reaching the runner's queue.

## Config

`~/.config/board-screen/config.json` (or `$BOARD_SCREEN_CONFIG`):

```json
{
  "teams": [{ "channel": "dev", "key": "DEV", "name": "Dev" }],
  "profiles": { "claude": { "agent": "claude" }, "opus": { "agent": "claude", "model": "opus" }, "pi": { "agent": "pi" } },
  "defaultProfile": "claude",
  "reviewer": "pi",
  "repos": { "board-screen": "~/Dev/board-screen" },
  "cwd": "~/Dev"
}
```

Only the channels named as teams are read or written. Never name `work`: the dispatcher acts on
its tasks. The reviewer, a repo's worktree setup and the rest: [docs/config.md](docs/config.md).
What a project can set (its review stages, tests, push, how many agents): [docs/board.md](docs/board.md#project-settings).

## Keys

| Where | Keys |
| --- | --- |
| Anywhere | `b` the board: all issues · `gh` Home · `/` search issues (esc drops the search) · `?` these keys · `esc` back · `q` back, or quit at Home · `ctrl+c` quit · `gr` restart the runner · `n` write in today's log: a note, a meeting, a decision (the project on screen goes with it) · `t` a to-do for you (in a thread, it says it came from that issue) · `drag` copy the text you drag over |
| Home | `j k` move · `gg G` first, last row · `enter` open the issue or project (on a to-do, the issue it waits for or came from; on a question about Linear, its yes/no) · `c` new issue · `x` on a to-do: finish it, with a note if you like (an issue waiting on it is told) · `T` all your to-dos, or only the first 5 · `u` on a project: the keeper writes its update now (it's posted in the project's thread) · `a A B gd …` on a Needs-you row: every key of an issue, below |
| Board | `h j k l` move · `gg G` first, last card of the column · `enter` open the thread · `[ ]` switch tabs: Board, Backlog · `f` filter by team, project, repo, milestone · `s` the stacked split: board above, thread below · `tab` switch between the split's panes · `c` new issue (in the Backlog tab, a backlog issue) · `I` import a Linear issue from its key or link, into Backlog, and open its thread (one imported already opens) · `zo zc za` open, close, toggle a parent's sub-issues · `zR zM` open all, close all · `u` in a project's view: the keeper writes its update now |
| An issue | `y` copy its key and title (in a thread: a message) · `A` assign an agent (it starts in Todo, once nothing blocks it) · `R` ask the reviewer (In Progress or In Review, with commits) · `B` what it waits on · `M` its milestone: one of its project's goals, or none (the runner starts the current one's issues first) · `C` new sub-issue · `< >` move a column (never out of Done) · `a` approve a review (merges) · `gd` its diff in Hunk · `gt` its agent's tab |
| Thread | `i` write (in your review: a question, it stays there) · `x` request changes (back to In Progress) · `j k` scroll · `ctrl+d/u` scroll half a page down, up · `gg G` the top, the bottom · `[ ]` previous, next issue · `{ }` focus the previous, next message · `y` copy the focused message (else the newest) · `r` walk its Part of, Sub-issues, Blocked by and Blocks lines · `enter` open the highlighted line's issue, or unfold the focused event; else write · `gx` open the focused message's link (else the newest one's); again for its next |
| Writing | `enter` send · `shift+enter` new line (also alt+enter, ctrl+j) · `ctrl+g` write in $EDITOR · `↑ ↓` earlier, later messages · `@` mention an issue or agent · `/` a command: the screen's, below, or the agent's own · `/agent` assign an agent (it starts in Todo, once nothing blocks it) · `/move` move the issue: backlog, todo, progress, review, done · `/edit` write the message in $EDITOR · `/review` ask the reviewer agent to review this issue now · `/changes` request changes: back to In Progress, to the same agent · `/…` the agent's own (model, compact…) and any other on its own go to the agent as typed; a known one with words it doesn't take is a message; an unknown one with words asks which you meant, or is posted when no agent runs · `tab` take a suggestion (enter does too) · `esc` close the suggestions, or stop typing |

A project's view is its board under the project's head: its description and branch, its latest update (the keeper's) and its age, and its milestones in order with their progress (`issue milestone` makes them; the runner starts the current one's issues first).

`?` shows these in the screen, one per line over the whole of it: `j/k` scroll, any other key closes. More on each view: [docs/screen.md](docs/screen.md).

## How it works

```
 Jacob ── keys ──▶ screen ── writes ──▶ board ◀── reads, writes ── runner ── Rex ──▶ agents
                     │                                               ▲                  │
                     └────── queue/ (start, send, approve…) ─────────┘◀── bin/issue ────┘
```

1. Jacob moves an issue to Todo and assigns a profile (`A`). The screen writes labels to the board.
2. The runner, looking once a second, sees an assigned Todo issue with nothing blocking it, makes
   its worktree (on `issue-<n>`, or with pull requests on a branch named from the title), runs the repo's setup, and opens the agent in a background Rex tab,
   briefed with the issue and its thread.
3. When the agent's turn ends, the runner posts its last reply to the thread and the issue waits
   for Jacob. What he writes in the thread goes to the board, and the runner delivers it to the
   agent.
4. The agent finishes with `bin/issue ready "what changed"`. The runner rebases its branch onto
   main (a conflict goes straight back to the agent), moves the issue to In Review and starts the
   reviewer, which sends findings back to the worker for up to the project's `review.rounds`
   reviews (4 unless set), then hands the issue to Jacob.
5. Jacob reads the diff (`gd`), asks (`i`), requests changes (`x`) or approves (`a`). Approving
   lands it: rebase, tests, fast-forward `main`, push if the project says so, then Done, which
   closes the agent's tab and removes its worktree.

The pieces and how a request moves through them: [docs/architecture.md](docs/architecture.md).

## Docs

| | |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | the pieces, a request's path, the state folder, where the code lives |
| [docs/board.md](docs/board.md) | every label and reply kind, the thread's event lines, project settings |
| [docs/agents.md](docs/agents.md) | when work starts, worktrees, stopped, resurrected and stuck agents, the `issue` command |
| [docs/review.md](docs/review.md) | agent review, the stages, Jacob's review, landing |
| [docs/runner.md](docs/runner.md) | how the runner starts, restarts after a crash, and moves itself to new code |
| [docs/screen.md](docs/screen.md) | sub-issues, blockers, search and filter, the message field, copying |
| [docs/log.md](docs/log.md) | the daily log: a thread a day in the log channel |
| [docs/linear.md](docs/linear.md) | importing an issue from Linear (`issue linear`), its labels, twice, sub-issues, the branch |
| [docs/config.md](docs/config.md) | the config file, the reviewer, a new worktree's setup |
| [docs/setup.md](docs/setup.md) | a new machine with a board of its own (the work laptop): setup, the board server, adding a work repo, the internal-only rule |
| [docs/audit-2026-12.md](docs/audit-2026-12.md) | the December 2026 code audit: what was cleaned up, what is filed |
