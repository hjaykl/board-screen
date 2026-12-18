---
name: board-screen
description: How to work on the board-screen repo (Jacob's terminal screen over Vercel Board, and the runner that starts, reviews and lands coding agents' work). Its conventions, how to test and check a change, where each kind of code lives, how to hand work off, and what must not break (the tests' isolation, the state folder, the runner's lock, the live runner). Read it before changing anything in this repo. For what the screen should look like and do, read the board-design skill as well.
---

# Working on board-screen

You are probably an agent the board itself started: your issue is on Jacob's board, this folder is
your own git worktree on the branch `issue-<n>`, and the runner that started you is running code
from this repo right now. That last part is why this repo needs more care than most.

Read first, in this order: `README.md` (what it is), `docs/architecture.md` (the pieces and a
request's path), then the doc for the area you touch (`docs/agents.md`, `review.md`, `runner.md`,
`screen.md`, `board.md`, `config.md`). `docs/audit-2026-12.md` lists the known weak spots and the
refactors already filed, so you don't start one by accident.

## The loop

```sh
npm test                       # every test, then the frames again with NO_COLOR=1; no network
npm run check                  # tsc --noEmit
npm run tidy                   # after touching imports or keys: puts imports' names in order, writes docs/keys.md
node_modules/.bin/bun test --timeout 30000 test/land.test.ts   # one file
```

- Both must pass before every commit, not only the last one. `npm test` is `bun test` plus a second
  run of `test/frames/` under `NO_COLOR=1` (its own process: `src/ui/theme.ts` reads the
  variable once, on load), since some faults only show without colour.
- `npm test` gives every test 30 s, not bun's 5 s (`--timeout`, DEV-12225): the heavy ones (a file of
  frame renders, a landing in real git) pass 5 s when other agents load the machine. Bun starts each file
  at its own default again, so neither a preload nor bunfig.toml can set it; run one heavy file with
  `--timeout 30000` too. Don't give a test its own shorter timeout unless it is about one.
- Both go through `bin/test-slot`, the machine's queue for heavy runs (DEV-13285, `docs/config.md`):
  `waiting for a test slot (3 in use: …)` on stderr means it is queued behind those runs, not stuck.
  Let it wait, and don't raise `npm test`'s `--timeout` by hand. A one-file `bun test` queues too when
  the board started you (the test-slot hook, DEV-18129).
- Both are cached by Turborepo (`turbo.json`, `bin/cached`, DEV-14204): on code that already passed
  they replay that pass's output at once (`cache hit, replaying logs` … `FULL TURBO`). That is the same
  code passing, not a skipped run; `npm test -- --force` runs it for real. A replay can repeat the
  first run's `waiting for a test slot` line: that run queued, this one didn't. A test that reads a new repo
  file by name adds it to `test:run`'s inputs in `turbo.json` (`test/turbo.test.ts` says so).
- Commit to your branch as you go. Messages are `DEV-<n>: what is true now` (for a review round,
  `DEV-<n>: review 1: …`), with a body that says why. Don't push and don't merge: landing is the
  runner's, when Jacob approves.
- When the work is committed and tested, hand off with the command your brief names
  (`…/bin/issue ready "what changed"`). `issue thread` prints your issue's thread; `issue new
  "title" --body "…"` files a follow-up in Backlog. `issue` is your only way to the board: never a
  script against `@vercel/board`. `issue list|show|next` read any issue, and `issue move|needs|reply…`
  change one exactly as Jacob's keys do (`issue help`, DEV-334), but act on other issues only when
  asked to.
- A reviewer agent then reads your diff with a fresh context. Its findings come back to you, up to
  the project's `review.rounds` − 1 times (3 with the default of 4; `docs/review.md`); each time,
  fix them and run `issue ready` again. At the last round, changes go to Jacob instead.

## What must not break

**The tests' isolation.** `test/preload.ts` points state, config, history, worktrees and the
board's address at a temporary folder and fakes `rex` and `hunk-open`; `src/guard.ts` makes a
default path throw under test. A test once queued an `approve` into the real queue and the live
runner landed it.

- Any new path under `$HOME` or `$XDG_*` goes through `notUnderTest(…)` and has an environment
  variable that `test/preload.ts` sets.
- Never call `rex`, `git push`, the board or a real agent from a test. The runner takes its Rex
  calls as `RunnerDeps`: pass fakes there. Don't use `mock.module` on `src/agents.ts` or any other
  shared module: it replaces the module for every test file that runs after yours.
- A test that needs the board uses `FakeStore` and the builders in `test/fakes.ts`, never a store of its
  own behind a cast: it is the real `Store` over a board in memory, so it grows with `Store` and `Issue`.
  When `Store` calls something new of the board, add it to `FakeBoard` and a test to `test/store.test.ts`,
  which runs on the board's own code too.
- Tests that need git make their own repo in a temporary folder (see `test/land.test.ts`).
- No test may depend on the time of day or on how long something took. Two frame tests failed
  only in the hour after midnight.

**The live state folder** (`~/.local/state/board-screen`). The running runner owns it. Don't
write to it, don't delete from it, don't run `bin/board-screen` or `src/runner-main.ts` against it
to try something: a second runner would see the lock and exit, and a request you queue by hand is
acted on for real. To try the runner, set `BOARD_SCREEN_STATE`, `BOARD_SCREEN_CONFIG` and
`BOARD_RUNNER_SESSION` to scratch values, and know that it still talks to the real board unless
`VB_SETTINGS` names a settings file for another one (`bin/board-screen` sets `BOARD_URL` from it,
whatever `BOARD_URL` was).

**The runner's lock.** One runner at a time is what keeps a reply from being posted twice.
`src/requests.ts` owns `runner.lock` (`lock`, `takeLock`, `retakeLock`, `unlock`) and every other
`runner.*` file: go through its functions, never write those files by path. The start claim
(`runner.starting`) is what makes Rex and the screen starting at once produce one tab.

**Restart safety.** The runner can be stopped between any two lines. Anything it must remember is
a label or a reply on the board, written before the step that depends on it, and every reply it
posts has an idempotency key so posting it again is harmless. Don't add a file or an in-memory map
that is the only record of something.

**The self-update rule.** After your change lands, the runner moves itself onto it if it touches
what the runner loads (`src/`, `bin/`, `rex/`, the package files; not `src/ui/` or `src/main.tsx`;
`src/watch.ts` and `src/actions.ts` count, since `issue` loads them from the runner's checkout). A
module the runner or `issue` imports must not import from `src/ui/` or `src/main.tsx`;
`test/update.test.ts` walks the imports and fails if one does. A runner that crashes on your code
fails its trial and the old one carries on, but a runner that runs and misbehaves does not, so
changes to `src/runner.ts`, `src/runner/`, `src/start.ts`, `src/update.ts` and `src/supervise.ts` deserve a test
for the failure path, not only the happy one.

**The `work` channel.** Never read, write or name it in config, tests or scripts: another
dispatcher acts on its tasks. Only the channels the config names as teams are touched.

**The dotfiles' side.** `rex/*.lua`, `src/deliver.ts` and `src/agents.ts` call into
`~/.config/rex/agents/` by name (the table is in `docs/architecture.md`). That is Jacob's dotfiles
repo, public, with its own rules (the `dotfiles` skill): don't edit it from here. If your change
needs something there, say so in your hand-off. A new call into it goes in that table and in
`src/dotfiles.ts`, which the runner checks at start (DEV-10490).

## Where things go

What you are changing, where it belongs, and what tests it.

### A rule

When something starts, ends or counts as stuck, or where a verdict goes.
It belongs in a pure module (its first comment says it's pure), such as `src/starting.ts` or `src/review.ts`.
Tested by that module's own test, with plain values.

### Words the runner posts or tells an agent

A pure module too: `src/notes.ts` for a landing or a pull request, else the one with the rule they go with.
Tested the same way.

### How the runner acts on a rule

The concern's module in `src/runner/`, calling the pure module; `src/runner.ts` only for the look and the queue.
Tested by a runner test over `FakeStore` (`test/fakes.ts`) and `RunnerDeps`, driven by `runner.look(rows)`.

### A new request from the screen or `issue`

`Request` in `src/requests.ts` and `Runner.handle` (an agent's: `src/runner/agent-requests.ts`), then `src/actions.ts` or `src/issue-main.ts`.
Tested by `test/runner.test.ts` and `test/issue.test.ts`.

### Something Jacob does

A key, or an `issue` command: a method of `Actions` (`src/actions.ts`), which the key's handler in `src/ui/app.tsx` and the command in `src/issue-cmd.ts` both call, never a board write in either.
Tested by `test/issue-cmd.test.ts` and `test/watch.test.ts`.

### A new label or reply kind

A constant in `src/labels.ts`, where its name goes in its section (never the name typed out), and what it means in `docs/board.md`, beside what it's closest to.
`test/labels.test.ts` checks that the doc names it and that it's in name order.

### A state file

`src/requests.ts` (a reader and a writer), and a line in `docs/architecture.md`'s list, where its name goes.
Tested by `test/start.test.ts`.

### Git

`src/git.ts` (`git()`), `src/worktrees.ts`, `src/land.ts`.
Tested on real git in a temporary repo.

### What a view draws

`src/ui/home.tsx`, `board.tsx`, `thread.tsx` or `help.tsx`.
Tested by the view's or feature's file in `test/frames/` (text frames): a new feature gets its own, and what several files share is in `test/frames/screen.tsx`.

### An overlay

What opens to pick or type something: one object in a file of its own in `src/ui/overlays/` (`overlay.ts` says what it has: its keys, hints, lines, focus, actions and drawing), with its import and its line in `list.ts`, where its name goes.
Its state is a hook, `src/ui/use-<name>.ts`, which the App calls and hands over in `given`.
Tested by `test/frames/overlays.test.tsx`: each of its keys, at 80×24 and over a long Home.

### A key

A row in the table in `src/ui/keys.ts` (its map, label, help text, hint), beside what it belongs with, and its action in the App's `act` (`src/ui/app.tsx`); an overlay's key has both in the overlay's own file.
Help and the hints follow, and `npm run tidy` writes `docs/keys.md` from it (`test/keys.test.ts` checks it).
Tested by a frame test that presses it.

### A colour or a mark

`src/ui/theme.ts`; every mark also has a shape or a word, since `NO_COLOR` turns colour off.

## Conventions

- **Keep parallel work apart.** Other agents change this repo while you do: follow the rules in
  `docs/agents.md`, "Keeping parallel work apart" (lists one entry a line in name order, something new
  in a new file, whose failing test to fix, what a refactor waits for).
- **Comments say why, and which issue asked.** A function's doc comment gives the reason and the
  case it exists for (`DEV-96`), not a restatement of the code. When you change behaviour, change
  the comment and the doc in the same commit; the audit found most drift there.
- **Plain words, Jacob's.** The code and the screen say "hand-off", "resurrect", "landing",
  "Needs you", "your review". Use the word the area already uses; don't add a synonym.
- **Text the screen or a thread shows is written for Jacob**: short, says what happened and what he
  can do (`✕ didn't merge: the rebase onto main conflicts`), never a stack trace or a field name.
- **An error is said once, where he will see it.** The runner's `fail()` puts it in the heartbeat
  (the screen's top line) and its tab; a failure about one issue also goes in that issue's thread.
  Don't swallow one, and don't retry for ever something that can't succeed.
- **Small files with one job.** Something new is a new file, whose first comment says what it is for.
  `src/ui/app.tsx` is already too large (filed): add a hook, a view or an overlay beside it rather
  than another piece of state. The runner is a core and a module per concern (`src/runner/`,
  DEV-10480): a new concern is a new module of functions of the context, not a method on `Runner`;
  work in flight it must track goes on the context, where its name goes among the other maps, and in
  `idle()` (`src/runner.ts`) and `test/idle.test.ts` when a move to a new version must wait for it.
- **TypeScript, strict.** `any` only where someone else's JSON is parsed (a transcript line), never
  for the repo's own types. Exports are for other modules: don't export what only its own file uses.
- **Imports are one name a line, in name order, kept by `npm run tidy`** (`src/tidy.ts`, DEV-15391), so
  two features that import from one module don't conflict. After touching imports run it; after a
  conflict in an import keep both sides and run it. Never sort them by hand.
- **No new dependencies** without saying why in the hand-off. The repo runs on its own Bun
  (`node_modules/.bin/bun`); nothing is installed globally.
- **No behaviour change rides along with a refactor.** If a cleanup changes what the screen shows
  or what the runner does, it is a separate issue.

## When the screen is the change

Read the `board-design` skill (the brief: what is decided, Jacob's preferences), with `tui-design`
for craft and `opentui` for the framework. Check a view at 80 and 120 columns and with `NO_COLOR=1`.
Frame tests render the App to text (`test/frames/`, a file a view or feature; each one's first comment
says what belongs in it): add one for what you drew, asserting the lines that matter rather than a
whole frame.
