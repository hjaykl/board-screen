# board-screen

A terminal screen over Jacob's Vercel Board, and the runner behind it. He plans work Linear-style
(projects, issues, sub-issues, a kanban, threads) and coding agents (Claude Code, pi) do it: an
issue moved to Todo with an agent assigned is started in its own git worktree, reviewed by another
agent, shown to him, and landed on `main` when he approves.

- **The screen** is a view: Home (what needs him, his to-dos, then his projects), a board, an issue's thread,
  and where pull requests are on, the open PRs ([the PRs tab](docs/screen.md#the-prs-tab)).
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
npm run tidy              # after touching imports or keys: imports one name a line, in name order, and docs/keys.md (after a conflict in one, keep both sides first)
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

The keys of each view are in [docs/keys.md](docs/keys.md), written from the table in `src/ui/keys.ts`.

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

The versions the work laptop runs, and when to tag a new one: [CHANGELOG.md](CHANGELOG.md).

## Docs

| | |
| --- | --- |
| [docs/agents.md](docs/agents.md) | the rules that keep parallel work apart, when work starts, worktrees, stopped, resurrected and stuck agents, the `issue` command |
| [docs/architecture.md](docs/architecture.md) | the pieces, a request's path, the state folder, where the code lives |
| [docs/audit-2026-12.md](docs/audit-2026-12.md) | the December 2026 code audit: what was cleaned up, what is filed |
| [docs/board.md](docs/board.md) | every label and reply kind, the thread's event lines, project settings |
| [docs/config.md](docs/config.md) | the config file, the reviewer, a new worktree's setup |
| [docs/linear.md](docs/linear.md) | importing an issue from Linear (`issue linear`), its labels, twice, sub-issues, the branch |
| [docs/log.md](docs/log.md) | the daily log: a thread a day in the log channel |
| [docs/onboarding.md](docs/onboarding.md) | for an agent: setting the board up on a machine and onboarding a repo, with its hard rules |
| [docs/review.md](docs/review.md) | agent review, the stages, Jacob's review, landing |
| [docs/runner.md](docs/runner.md) | how the runner starts, restarts after a crash, and moves itself to new code |
| [docs/screen.md](docs/screen.md) | sub-issues (nested or flat), blockers, search and filter, the message field, copying |
| [docs/setup.md](docs/setup.md) | a new machine with a board of its own (the work laptop): setup, the board server, adding a work repo, the internal-only rule |
| [docs/work.md](docs/work.md) | the work laptop: a checklist in order, a config that keeps the API bill down, Linear, privacy, sleep and keeping it awake, the first day, where to see what agents spent, the version it runs and how to update or roll it back |
