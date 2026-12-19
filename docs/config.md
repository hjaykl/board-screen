# Config

`~/.config/board-screen/config.json` (or `$BOARD_SCREEN_CONFIG`):

```json
{
  "teams": [{ "channel": "dev", "key": "DEV", "name": "Dev" }],
  "profiles": { "claude": { "agent": "claude" }, "opus": { "agent": "claude", "model": "opus" }, "pi": { "agent": "pi" } },
  "budgets": { "api": 300, "copilot": 1900 },
  "defaultProfile": "claude",
  "reviewer": "pi",
  "keeper": "pi",
  "lead": "opus",
  "repos": { "board-screen": "~/Dev/board-screen" },
  "cwd": "~/Dev",
  "log": { "channel": "log", "export": "~/Notes/log" },
  "testSlots": 3,
  "branchPrefix": "jacob/",
  "keepAwake": true,
  "morning": "08:00",
  "linear": {
    "teams": { "ENG": { "team": "DEV", "project": "checkout" } },
    "projects": { "Payments v2": "payments" }
  }
}
```

`bin/board-setup` writes it from a template on a new machine, with no repos yet ([setup.md](setup.md)).

A repo's entry is its folder, or `{ "path": "~/Dev/x", "worktreeSetup": "uv sync" }` for a repo
that can't carry its own setup script (below); `landed` likewise for its after-landing hook. It may
also carry `agents` and `settings` ([A repo's settings](#a-repos-settings)).

`"private": true` on a repo's entry says it is a team's (a work repo), where the board stays private
even with the project's pull requests off (DEV-12806): agents' briefs say the rule and don't open
with the board's key, the reviewer makes a break of it a finding, and `push=true` checks what it
would push first ([review.md](review.md#the-board-stays-private)). Off unless it says (Jacob's own
repos name their issues' keys, as board-screen's commits do); anything but `true` or `false` is
refused. It goes by the folder: an issue with no `repo` label working in that folder (the config's
`cwd`) is private too. A project with pull requests on gets all that whatever its repo says.

`reviewer` is the profile that reviews (`R`); left out, a profile named `reviewer`, else
`defaultProfile`. Make it another model or harness than the workers', for a second opinion. `R`'s
note names what it runs (`asked reviewer (claude · opus) to review DEV-445`) and says when that is
the issue's worker's own harness and model (its own profile, or both name the same model or none).
When only one names a model, the other's is its harness's default, which the screen can't know, so it
doesn't say: `claude` and `claude · opus` aren't flagged, though with Claude Code defaulting to Opus
they're the same.

A profile's `billing` says how its agent is paid for (DEV-16807): `api` (unless it says), by the
token, so what it spent shows as an estimate in dollars; or `subscription` (Claude Max), where nothing
is billed and only its tokens show. A turn through pi's `github-copilot` provider is Copilot's, in AI
credits, whatever the profile says. `budgets` (none unless it says) gives each allowance a month:
`api` in dollars, `copilot` in AI credits, each optional; Home says what's left of each. Where the
figures show and how they are counted: [work.md](work.md#spend-on-the-board).

`keeper` is the profile that writes projects' updates (DEV-100, [The project keeper](agents.md#the-project-keeper));
left out, a profile named `keeper`, else the reviewer's. A short turn that only reads, so a cheaper
model does; `issue keeper <project>` tries a new one at once.

`lead` is the profile that answers "what's next?" across the projects (DEV-135, [The lead](agents.md#the-lead));
left out, a profile named `lead`, else `defaultProfile`. A short turn now and then that takes judgment, so a
strong model is worth it. One the config doesn't have is refused.

`morning` (`"08:00"` unless it says) is when each project's keeper writes its morning update and reads
its backlog (DEV-14020), local time, so it stays at 08:00 when the clocks change (DEV-14017, [The project keeper](agents.md#the-project-keeper)).
After the keepers, the lead writes its morning brief (DEV-145, [The morning brief](agents.md#the-morning-brief)).
`false` turns it off; anything but a time from `"00:00"` to `"23:59"` or `false` is refused. It goes by
the runner's own clock: at the first look at or after it, so a machine asleep at 08:00 runs it when it
wakes, the same day.

Only the channels named as teams are read or written, and the log's. Never name `work`: the
dispatcher acts on its tasks.

`log` is the daily log ([log.md](log.md)): `channel`, the channel its days are threads in (`log` unless
it says; never a team's), and `export`, the folder each day is written to as Markdown (none unless it
says).

`branchPrefix` (none unless it says) goes in front of each new branch in a project with pull
requests on (`prs`), where the team's convention wants one: `jacob/add-a-retry`. Not in front of
an imported issue's Linear branch name, which has the workspace's own prefix already. Branches in a
project with them off stay `issue-<n>` ([board.md](board.md), the `branch` label).

`keepAwake` (off unless it says `true`; anything but `true` or `false` is refused) keeps the Mac
from idle sleep while the runner has agents or reviewers at work (DEV-16805): it holds `caffeinate -i`
and lets go once the last one finishes. At work is a pane Rex says is working, a worker's open turn,
or an agent being started. It's for a laptop's board, and does nothing for a shut lid:
[work.md](work.md#when-the-lid-closes).

`linear` turns Linear on (DEV-13108, `src/linear.ts`): without it nothing reads Linear. `teams` maps
a Linear team's key (ENG, as its issues' keys start) to the board team its issues land in, by the
team's key or channel, and optionally a project there; `projects` maps a Linear project's name to a
board project, which wins over the team's. Both may be empty (`"linear": {}`): Linear is on, and an
issue lands in the default team. The API key isn't here: it is in the macOS keychain
([setup.md](setup.md#linear)). `issue linear` imports one issue by it ([linear.md](linear.md));
the look that follows imports in Linear is DEV-13125 ([the proposal](proposals/linear.md)).

## A repo's settings

```json
"repos": {
  "app": { "path": "~/Dev/app", "agents": 2, "settings": { "test": "npm run test:unit", "prs": "on", "review.rounds": 2 } }
}
```

`settings` are project settings ([board.md](board.md#project-settings)) by their labels' names, as a
label would have them (a number or `true` may be written plainly): every project on the repo takes
them, and every issue working in it with no project, unless the project sets its own on its root
(DEV-16777). They are `approval`, `pr.open` (DEV-17906), `pr.update`, `prs`, `push`, `review.agent`, `review.rounds`,
`review.you`, `test` and `working.limit`; any other name is refused, so a typo (`tests`) isn't a
repo with no tests. Several projects on one repo (at work, one per Linear project) then share one
test command and one PR setting instead of each setting its own, free to drift apart, and an issue
in no project gets them too, where before it had none.

`agents` is the repo's own cap: how many agents may run at once in it, workers and reviewers, across
all its projects and the issues in none. It goes beside each project's `agents` label, not in place
of it: an agent starts only when both have room ([agents.md](agents.md#starting-work)), and the screen
and `issue next` say which one it waits on (`claude starts when one of the app repo's 2 agents
finishes`). Without it, only the projects' caps count, and they add up. A whole number from 1, else
refused, since a cap read as none would let through the spend it is there to stop.

Which repo is an issue's: the folder it works in (its `repo` label, its parent's, else `cwd`), as
`private` goes by. A project as a whole (whether the screen offers its PRs tab) takes its repo's by
its root's `repo` label, else `cwd`. So give a project's issues the same `repo` as its root, or point
`cwd` at the repo when there is one.

Neither: nothing changes. A project that sets its own labels behaves as before, and so does a repo
whose entry has no `settings`.

**Why the config and not the board.** The repo is already the config's: its folder, its setup, its
landing hook and whether it's a team's are all on its entry, and the board has no repo of its own to
hang labels on (`repo=` on an issue is a name from the config). The test command depends on the
machine as much as `worktreeSetup` does, and a work laptop has its own config (and its own board)
anyway. The cost: the runner reads the config when it starts, so a change needs `issue runner
restart`, where a project's label takes effect at once.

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

After a landing fast-forwards main where it is checked out (a sub-issue landing on its parent's
branch doesn't), the repo's `.board/landed` runs in that checkout (DEV-14321), else a `landed` command
on its `repos` entry: git moved the files there, but nothing they drive, such as `node_modules`. It
has `BOARD_REPO`, `BOARD_BRANCH` (the main branch) and `BOARD_FROM` and `BOARD_TO` (main's head before
and after), runs in the repo's landing queue, so the next landing waits for it, and its output goes
to `<state>/landed/<repo>.log`. One that fails is said on the screen's top line; the issue has landed
all the same. Before it runs, the runner's own checkouts are given packages of their own if they
still link that checkout's ([runner.md](runner.md)). board-screen's runs its worktree setup there,
which installs again when the lockfile asks for more than its `node_modules` has: until then every
new worktree ran `npm ci` of its own. It installs beside the old one (`.node_modules-next`) and swaps
it in with two renames, so the worktrees linked to it, and their tests and `tsc` under way, lose it
only for that moment, not for the install; a run that loads a package across the swap can still see
the two versions mixed. One that fails leaves the old one.

The same goes for git's own hooks: the runner runs git (making worktrees, rebasing, pushing) without
its `BOARD_*`, since a repo whose `core.hooksPath` is a committed folder (husky's `.husky/`) runs
hooks from the branch.

## Test slots

Heavy test runs share one queue on the machine (DEV-13285): at most `testSlots` run at once, about a
third of the cores unless the config says (3 on a 10-core mini), at least 1. With ten workers and
their reviewers each running the whole suite, the tests were the load (a load average of 32–36 on
10 cores), not the agents, and tests failed on their timeouts only because of it.

`bin/test-slot <command…>` waits for a slot, then runs the command, its output and exit code passed
through. board-screen's `npm test` and `npm run check` go through it, so every agent's and reviewer's
run queues without being told, and [the hook](#the-hook-any-repos-tests) puts the test commands of
the agents the board starts through it in every repo. The slots are files in the
state folder's `test-slots/`, so every checkout and worktree shares them. A run whose process is gone
(killed, crashed) loses its slot to the next one to look, so nothing waits for ever.

A slot counts everything its run starts, so a run that is stopped stops all of it (DEV-13679): the
command starts in a process group of its own, and a stop (`bin/test-slot` sent INT, TERM or HUP, or the
landing's tests at their timeout) goes to the whole group, not only the `sh -c` of a package.json
script, which would leave `bun test` under it running after the slot was given back.

A run that has to wait says so once, on stderr, with who holds the slots: the branch each run is on,
or `landing`:

```
waiting for a test slot (3 in use: issue-12333, issue-12676, landing)
```

It then waits its turn, oldest first. The runner's landing goes ahead of everyone waiting, so an
approval doesn't wait behind agents' runs; its tests run in one slot whatever the repo (its `test`
label, or what it finds), so a landing in another repo counts against the machine too. A test command
run inside a slot (`TEST_SLOT_HELD` is set for it) doesn't wait for a second one.

A run replayed from the test cache (DEV-14204, [architecture.md](architecture.md#tests)) takes no slot:
turbo looks first, and only a miss runs `bin/test-slot`. That goes for a landing too (DEV-14324): when
its test command queues itself (package.json's script that it runs is commands that each start with
`bin/test-slot` or name a script that does, as board-screen's `npm test` does through `bin/cached
test:run`; `bin/test-slot a; b` doesn't, since `b` runs outside the slot), the landing takes no slot of
its own. It runs the tests with `TEST_SLOT_LANDING` (the slots' folder) and `TEST_SLOTS` (how many)
set, and `bin/test-slot`, on a miss, waits in that queue as `landing`, ahead of everyone waiting. It
says in `TEST_SLOT_MARK` that it waits, then when it took the slot, so the landing's test timeout
counts from then, as it does when the landing waits itself. Any other command (another repo's tests, a `test` label typed by
hand) gets a slot from the landing before it starts, `TEST_SLOT_HELD` set.

`bin/test-slot --evidence <command…>` says the command is the project's tests: a pass is recorded in
the state folder by the code's fingerprint, as `npm test`, and a failure forgets any pass of that code
(DEV-14206, [review.md](review.md#test-results-as-evidence)). It records only when npm runs it as
package.json's test script, or a script that one names (board-screen's `test` is `bin/cached
test:run`, whose `test:run` passes it); run by hand, on one test file say, it says so and records
nothing. `npm run check` doesn't pass it, since a type check isn't the tests.

### The hook: any repo's tests

An agent the board starts (or brings back) has its test commands put in a slot for it, in any repo,
with nothing added to the repo (DEV-18129). Agents choose which tests to run; this keeps the machine
from paying for all of them at once. `cd web && npx jest src | tail` runs as

```
cd web && …/bin/test-slot npx jest --maxWorkers=3 src | tail
```

It knows these, run directly or through `npx`, `pnpm exec`, `yarn`, `node_modules/.bin/`, `uv run` and
the like (`src/hook.ts` has the table, one line a runner):

| Command | Cap added when it sets none |
| --- | --- |
| `jest` | `--maxWorkers=N` |
| `vitest` | `--maxWorkers=N`, with `--minWorkers=1` before version 4: 1 and 2 fail without it, 4 refuses it. None when the installed version can't be found |
| `playwright test` | `--workers=N` |
| `pytest`, `python -m pytest` | `-n auto` becomes `-n N`; nothing added without `-n` |
| `go test` | `-p N` |
| `cargo test` | `-j N` |
| `bun test`, `tsc`, `make test`, `turbo run test` | none, a slot only |
| `npm test`, `npm run test:*`, and pnpm's, yarn's and bun's | the script in package.json is read: the cap of the runner its last command is, else a slot only |

N is the cores divided by `testSlots`, at least 1: 3 on 10 cores with 3 slots, or 12 with 4.

It leaves alone anything else: `make test` and `turbo run test` with more after them (`make test deploy`
may run more than the tests), a command that watches, lists or prints its version, one in a slot already, a
script that queues itself (board-screen's own `npm test`), and one it can't read (a heredoc,
backticks). It doesn't know `pnpm --filter web test` or another flag before the script's name, so
those don't queue. Nor does a test run behind `env`, `cross-env`, `exec` or `gtimeout` typed on the command
line (in a package.json script they are fine), which Claude Code's rules don't look past. If the hook fails, the command runs as the agent wrote it.
Neither the hook nor `bin/test-slot` loads the repo's `.env` or `bunfig.toml`, so the tests see the
variables they would have seen without a slot. The wait counts toward
the agent's own time limit on the command, since it is part of it.

**Claude Code** is started with `--settings <state>/agent-settings.json`, which the runner writes on each
start: a PreToolUse hook on Bash (`bin/board-hook`), and permission rules. It judges a rewritten
command as rewritten, so without rules of its own one that was allowed would ask. The rules name each
wrapped form the hook makes (`…/bin/test-slot npx jest *`), never `…/bin/test-slot *`, which would
allow any command put behind it; and the test run is wrapped where it stands, so whatever else is on
the line is still judged as it was. The result is that an agent the board starts may run the test
commands above without being asked. A `Bash(…)` deny or ask rule in your settings, the project's or the
machine's still holds: the hook leaves a command that one names as it is. So it does one that an allow
rule of yours knows with a variable in front (`Bash(CI=1 npm test)`).
**pi** is started with `-e src/hook-main.ts`, the same rules as an extension. Any other harness has no
hook.

An agent already running when this version arrives gets the hook when it is next started or
resurrected.
