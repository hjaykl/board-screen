# Setting up a machine with its own board

The lab's board (`vb-api.hjaykl.dev`) and its Gitea are only reachable from Jacob's own machines. A
machine that can't reach them, the work laptop, keeps a board of its own: a server in this repo
(`bin/board-server`), listening on that machine only, with its data in one folder. The screen, the
runner and the agents work against it exactly as they do against the lab's (DEV-12709).

`bin/board-setup` does most of it. It's safe to run again whenever: it keeps what's there and says
what's still missing.

For the work laptop, follow [work.md](work.md): the whole sitting in order, with the config, costs,
Linear and privacy that are particular to it. To hand setting up a machine or a repo to an agent,
give it [onboarding.md](onboarding.md).

## What it needs first

Setup names what it can't find, but it can't install these:

| What | Why | How |
| --- | --- | --- |
| Node and npm (22.18 or later) | to install the repo's packages, its own Bun among them; `vb` runs on Node | nvm, or `brew install node` |
| git | worktrees, landing | Xcode's command line tools |
| Rex, with its `rex` CLI | every agent is a Rex tab | the Rex app |
| the dotfiles | the Rex agent library (`~/.config/rex/agents/`), `hunk-open` (`gd`), `vb-as`, and Rex's config, which starts the runner and the `cmd+j` popup | `github.com/hjaykl/dotfiles`, with its install script (the `dotfiles` skill) |
| `gh`, logged in | GitHub (the PR stage builds on it) | `brew install gh`, `gh auth login` |
| `claude`, logged in | the agents | Claude Code's installer, then `claude` once |

Rex's config runs the screen and the runner from `~/Dev/board-screen`, so clone the repo there.

## From a fresh machine to a working board

1. **Clone the repo** where Rex's config looks for it:

   ```sh
   git clone https://github.com/hjaykl/board-screen ~/Dev/board-screen
   ```

2. **Run setup:**

   ```sh
   ~/Dev/board-screen/bin/board-setup            # --port 4180 and --me jacob are the defaults
   ```

   It installs the repo's packages if they aren't (`npm ci`), then:

   - checks what's above and names what's missing (with a missing one it still does the rest, and
     exits 1 so you see it);
   - writes `~/.config/board-screen/config.json` from a template, unless there is one: the `dev`
     team, the profiles (`claude`, `opus`, and `reviewer` on another model, for a second opinion),
     and an empty `repos`;
   - writes the board's settings, `~/.config/vb/settings`, unless there are some (below);
   - makes a secret for each caller in `~/.config/vb/callers.env`, readable only by you, and never
     shows it;
   - starts the board server and waits until it answers;
   - puts a first project, **Setup**, in each team's channel that has none, which also makes the channel;
   - reads the board the way the screen does, and says what it found.

   ```text
   ✓ Node, Rex, the dotfiles' agent library, gh and claude are all here
   ✓ config written: ~/.config/board-screen/config.json (add your repos to `repos`)
   ✓ settings written: ~/.config/vb/settings
   ✓ secrets made for jacob, agent in ~/.config/vb/callers.env (not shown)
   ✓ the board answers at http://127.0.0.1:4180/api/board, kept in ~/.local/share/board-screen/board
   ✓ dev: made the channel's first project, Setup
   ✓ the screen reads the board: dev, 1 project(s), 0 issue(s)
   Done: bin/board-screen opens it.
   ```

   If the settings already name another board (no `board_server` line: the lab's, on Jacob's own
   machine), setup leaves them, and that board, alone, and makes none.

3. **Start the runner:** restart Rex, or `rex config reload`: its config runs `issue runner start
   --wait`, as on any machine. The runner's tab starts the board server first if it isn't running.
   (`~/Dev/board-screen/bin/issue runner start` does the same by hand.)

4. **Open the screen:** `cmd+j` (the dotfiles' popup), or `~/Dev/board-screen/bin/board-screen`.
   An empty project isn't on Home (projects with nothing open drop out); `b` shows the board.

5. **Add a work repo** (below), then an issue: `c` on the board, `A` to assign an agent, `>` to Todo.
   The first agent in a repo stops at Claude Code's "trust this folder"; Needs you shows
   `⚠ trust this folder · gt`, and `gt` takes you to its tab to answer it. It trusts the whole repo,
   so it asks once.

## Adding a work repo

1. **Clone it**, anywhere (`~/Dev/<repo>`), and check `git pull` works there.

2. **Name it in `repos`** in `~/.config/board-screen/config.json`. An issue labelled `repo=<name>`
   works there:

   ```json
   "repos": { "app": { "path": "~/Dev/app", "worktreeSetup": "npm ci", "private": true } }
   ```

   `"private": true` says it is a team's repo, where the board stays private (below). Jacob's own
   repos leave it out, and their entry can be the folder alone (`"app": "~/Dev/app"`) when a new
   worktree needs nothing.

3. **Say how a new worktree is set up.** Each issue's agent works in a new worktree, which has no
   packages. In Jacob's own repos that's `.board/worktree-setup`, an executable script committed to
   the repo ([config.md](config.md#a-new-worktrees-setup)). **In a work repo, don't commit it**: a
   `.board/` folder names the tool in the team's repo. Use `worktreeSetup` on its `repos` entry, as
   above. (An untracked `.board/` doesn't help: a worktree is a fresh checkout of the branch.)

4. **Make its project**, or use Setup. A project is a thread in the team's channel labelled
   `kind=project` and `project=<slug>`; its first line is its name. With the dotfiles' `vb-as`
   (setup's settings point it at this repo's own `vb`):

   ```sh
   vb-as jacob post dev "$(printf 'App\n\nThe app repo at work.')" --label kind=project --label project=app
   ```

5. **Set the project's labels** on that root message (its ID is what `post` printed): what landing
   does there ([board.md](board.md#project-settings)). For a work repo before the PR stage, the
   usual ones:

   ```sh
   vb-as jacob label <id> test="npm test"     # what a landing runs; `none` for none
   vb-as jacob label <id> agents=2            # how many agents at once
   ```

   With `push=true` a landing pushes main, with the agents' commits, to the team's remote; in a
   repo the config calls private, only once the leak check finds nothing that names the board
   (below). Leave it unset to push by hand.

## Linear

Only where the team's issues are in Linear (DEV-13108). The board reads Linear, never writes to it,
with a personal API key that can only read, kept in the keychain.

1. **Check you may make one.** A workspace's admins choose whether members can make API keys
   (in the workspace's API settings). If they can't, there is no Linear on this machine yet: the
   `linear` label goes on by hand.

2. **Make the key** in Linear: Settings → Account → Security & access → Personal API keys → New
   key. Give it **Read** only (none of "Create comments", "Create and update issues", "Admin"), and,
   if it offers, only the teams the board needs. Copy it: Linear shows it once.

3. **Store it in the keychain**, under the service `board-screen-linear`, the account your
   workspace's name (any name: it is only read by service). `-w` last, with no value, asks for the key,
   so it isn't left in your shell's history:

   ```sh
   security add-generic-password -s board-screen-linear -a <workspace> -w
   ```

   `security find-generic-password -s board-screen-linear -w` prints it back, which is how the runner
   reads it. A new key replaces the old with the same command and `-U`.

4. **Turn Linear on** with a `linear` entry in the config, mapping Linear's team keys to board teams
   ([config.md](config.md)).

A key that's missing, or that Linear refuses (revoked, expired), is said once on the screen's top line
(`◌ no Linear key in the keychain`, `◌ Linear refused its key: revoked?`), and Linear is left alone for 5
minutes, then longer, before the keychain is read again: storing a new key clears it within the
wait, with no restart. Linear's rate limit is said the same way, with when it ends.

## The internal-only rule

The board is Jacob's own tool. Its keys (`DEV-31`), its name and its links must never reach anything
his team sees: PR titles and bodies, branch names, commit messages, code comments, files in the repo.

What keeps to it today, without pull requests:

- Branches are `issue-<n>` (in a project with pull requests on, a name from the title or the Linear
  key, never the board's: the `branch` label in [board.md](board.md)) and stay local: landing fast-forwards local `main`, and only `push=true`
  pushes, and only `main`.
- Agents have no board secret, and their worktree setup runs without the runner's `BOARD_*`.
- Agents' tabs, worktrees, logs and the board itself are on this machine only.
- In a repo whose config entry says `"private": true` (DEV-12806), or a project with PRs on
  (`prs=on`, DEV-12676), the worker's and reviewer's briefs carry the rule and don't open with the
  board's key, and the leak check runs before the work goes to its pull request or `push=true`
  pushes main ([The board stays private](review.md#the-board-stays-private)); with PRs on, branches
  are named by Linear key or title (DEV-12673).

What doesn't, yet:

- **A work repo without `"private": true`** is treated as Jacob's own: the worker's brief opens
  `You're working on DEV-31: <title>` and says nothing about commits, and `push=true` pushes
  unchecked. Set it on every work repo.
- **Without `push=true` nothing checks local main**: the rule in the briefs is what keeps a key out
  of it. Read the diff (`gd`) before approving if in doubt, and before pushing by hand.
- **Board-screen's own convention** (`DEV-n: …` commits, comments naming the issue) is this repo's,
  in its `CLAUDE.md` and skill: a work repo doesn't have them, so agents there don't learn it.
- **A committed `.board/worktree-setup`** would name the tool: use `worktreeSetup` instead (above).

## The board server

`bin/board-server` (`src/server-main.ts`, `src/server/`) is @vercel/board's own pieces, as the
lab's vb is: `board()` over `local()`, which keeps the board in one SQLite file, with a verifier
that knows the callers file's secrets. It leaves out what the lab's adds for Gitea.

- **On this machine only.** It listens on `127.0.0.1`, at the port in `board_url`.
- **Callers.** A request sends a caller's secret as its bearer token; none, or one the board doesn't
  know, is refused (401). Each caller is the principal `callers:user:<name>`. The settings' `me`
  (`jacob`: the screen and the runner, which posts agents' replies as him) may do everything; any
  other caller (`agent`, vb-as's worker) may only read. The board's wide-open starting grants
  (every person, project or app) go on its first start. A grant added or changed with
  `vb-as jacob grants …` outlives a restart, a wide-open one too: only the board's own, untouched,
  are revoked. Agents need no secret: they go
  through `issue`.
- **Started** by `bin/board-screen` when the settings have a `board_server` line, before the screen
  or the runner: so when Rex loads (its config starts the runner, whose tab goes through
  `bin/board-screen`) and whenever the screen opens. It runs detached, under a small supervisor
  that starts it again after a crash (at once, then waiting longer, up to a minute), so closing a tab
  doesn't take the board away from the runner. The port is the lock: a second server can't listen
  on it, so two starts at once make one server. If it doesn't start, the runner's tab stays open
  saying so (exit 3) and Needs you shows `runner failing`.
- **New code.** The server keeps running the code it started with when the runner moves itself onto
  new code. `bin/board-server restart` after pulling a change to `src/server/`.

| Command | Does |
| --- | --- |
| `bin/board-server start` | starts it unless it answers; waits until it does, up to 15 s (`BOARD_SERVER_WAIT` seconds), then fails with the end of `server.log` |
| `bin/board-server stop` | stops it and its supervisor, or a server whose supervisor was killed (found by its process group, or on its port when it keeps this folder's board); another folder's board on the port is left alone |
| `bin/board-server restart` | both, onto the code checked out |
| `bin/board-server status` | whether it answers, where it keeps the board |
| `bin/board-server backup <folder>` | a consistent copy, while it runs |

Why not a line of its own in Rex's config: the screen and the runner, which must have the board, both
go through `bin/board-screen`, so this needs no change to the dotfiles, and a board kept in a Rex tab
could be closed under the runner.

What doesn't start it: your own `bin/issue` commands (`list`, `show`, `move`, …) and `vb-as` talk to
the board at its address and nothing more. With the server down, `bin/issue` fails with
`ECONNREFUSED`, and `vb-as` says `Couldn't reach the board. the board didn't answer: fetch failed`.
`bin/board-server start` is the fix. Setup, the runner's tab, the screen and `bin/log` start it, and
nothing else does: it's down after `bin/board-server stop` until one of them runs, and after a reboot
until Rex loads, or longer if the runner had given up (`runner.down.json`), since Rex then opens no
runner tab.
It's down too while its supervisor waits to start it again after a crash (up to a minute), or when it
can't start at all: `bin/board-server status` and `server.log` say why.

## Where the board lives, and backups

`board_server` in the settings: `~/.local/share/board-screen/board/` by default.

```
local.db      the board: every message, label, task and grant (SQLite)
local/        attachments, once there are any
server.pid    the supervisor's process id
server.log    what it said: started, crashed, started again
```

- **Backups.** Time Machine copies the folder (it's not a cache). For a copy of your own while it
  runs, `bin/board-server backup ~/board-backups/$(date +%F)`: SQLite's `VACUUM INTO`, then
  `local/`. Copying `local.db` by hand is safe only with the server stopped.
- **Restoring, or moving to another machine:** stop the server, put `local.db` (and `local/`) in
  the folder, copy `~/.config/vb/settings` and `callers.env` across (the secrets are the board's
  callers), start it.

## The files setup writes

| File | What | Kept when there |
| --- | --- | --- |
| `~/.config/board-screen/config.json` | teams, profiles, `repos` ([config.md](config.md)) | yes, whole |
| `~/.config/vb/settings` | `board_url=http://127.0.0.1:4180/api/board`, `me=jacob`, `worker=agent`, `vb=` (this repo's `vb`, for vb-as), `callers_file=`, `board_server=` | yes, whole |
| `~/.config/vb/callers.env` | `name=secret`, one line a caller, mode 600 | yes; a caller it lacks is added |

`BOARD_SCREEN_CONFIG`, `VB_SETTINGS` and `BOARD_SERVER_DIR` move them, for trying setup against a
scratch board beside a real one (with `BOARD_SCREEN_STATE`, `BOARD_RUNNER_SESSION` and `WT_ROOT` for
the runner, and `--port` for one not in use).

Opening the screen on a scratch board starts a runner for it by itself ([runner.md](runner.md)), and
that leaves things outside the scratch folders: its pinned checkout is two git worktrees of this repo
(`<state>/runner/a` and `b`), so the real repo gains worktree entries, and its tab is in Rex (the
`BOARD_RUNNER_SESSION` session, made if there is none). If the scratch settings have a `board_server`
line, setup and the screen also start that board's server, detached, which outlives the screen and
the runner and keeps its port. While the screen is open it starts another runner when that one
stops. To clear up, in this order:

1. close the screen;
2. stop the runner: its supervisor first (the `pid` in `<state>/runner.supervisor`), then the runner
   (the pid in `<state>/runner.lock`), so nothing starts it again;
3. close its tab if it's still open (or the session, if it was made for this);
4. stop the scratch server, `VB_SETTINGS=<scratch settings> bin/board-server stop`, before deleting
   anything: it finds the server through those settings and its folder's `server.pid`. Without
   `VB_SETTINGS` it stops the real board's server;
5. delete the scratch folders, then `git worktree prune` in this repo (it drops only the entries
   whose folder is gone).
