# Config

`~/.config/board-screen/config.json` (or `$BOARD_SCREEN_CONFIG`):

```json
{
  "teams": [{ "channel": "dev", "key": "DEV", "name": "Dev" }],
  "profiles": { "claude": { "agent": "claude" }, "opus": { "agent": "claude", "model": "opus" }, "pi": { "agent": "pi" } },
  "defaultProfile": "claude",
  "reviewer": "pi",
  "repos": { "board-screen": "~/Dev/board-screen" },
  "cwd": "~/Dev",
  "log": { "channel": "log", "export": "~/Notes/log" }
}
```

`bin/board-setup` writes it from a template on a new machine, with no repos yet ([setup.md](setup.md)).

A repo's entry is its folder, or `{ "path": "~/Dev/x", "worktreeSetup": "uv sync" }` for a repo
that can't carry its own setup script (below).

`reviewer` is the profile that reviews (`R`); left out, a profile named `reviewer`, else
`defaultProfile`. Make it another model or harness than the workers', for a second opinion. `R`'s
note names what it runs (`asked reviewer (claude · opus) to review DEV-445`) and says when that is
the issue's worker's own harness and model (its own profile, or both name the same model or none).
When only one names a model, the other's is its harness's default, which the screen can't know, so it
doesn't say: `claude` and `claude · opus` aren't flagged, though with Claude Code defaulting to Opus
they're the same.

Only the channels named as teams are read or written, and the log's. Never name `work`: the
dispatcher acts on its tasks.

`log` is the daily log ([log.md](log.md)): `channel`, the channel its days are threads in (`log` unless
it says; never a team's), and `export`, the folder each day is written to as Markdown (none unless it
says).

## A new worktree's setup

Each issue's agent works in its own worktree, and a new worktree has no packages. A repo says how
to set one up in `.board/worktree-setup` (committed, so it travels with the repo): it runs in the
new worktree, with `BOARD_REPO` (the main checkout) and `BOARD_BRANCH` set and none of the runner's other
`BOARD_*` (its board secret and address, its state folder: an install script never sees them), after the worktree is
made and before the agent (or reviewer) starts. A repo without one can name a shell command as
`worktreeSetup` on its entry in `repos`; with neither, nothing runs. Its output goes to
`<state>/worktrees/<repo>/<branch>.log`. If it fails, the agent doesn't start and the issue's
thread says why, with the log's last lines; starting it again runs the setup again. board-screen's
own links the main checkout's `node_modules` (falling back to `npm ci`).

The same goes for git's own hooks: the runner runs git (making worktrees, rebasing, pushing) without
its `BOARD_*`, since a repo whose `core.hooksPath` is a committed folder (husky's `.husky/`) runs
hooks from the branch.
