# The runner

Everything that should happen with the screen closed is the runner's (`src/runner.ts` and a module per concern in `src/runner/`; started and stopped by `src/start.ts`): noticing a
turn ended, posting the reply, `waiting=you`, judging agents stuck, starting agents, sending them messages and commands,
handing an issue to review when its agent runs `issue ready` (to the project's first stage that's on), running the reviewer, landing an
approved issue, and, at done, completing the issue's task and clearing up (again later, when something couldn't go: [agents.md](agents.md#a-clear-up-thats-refused)). The screen is only the view: once a second it lists
the agent panes for their live state and steps, and it writes its own board changes (Jacob's
messages, moves). What it asks of agents goes in a queue the runner works through, so nothing is
lost while the runner is busy or restarting.

**Always running.** The runner is up whenever Rex is, screen open or not. It runs in a background tab labelled `runner`
in the Rex session `board` (made when there is none; `$BOARD_RUNNER_SESSION` names another), which
never takes focus and shows what it posted and anything that failed. Three things start it, all
through `issue runner start` (`ensureRunner`), which does nothing when one already runs:

- **Rex.** The dotfiles' Rex config (`~/.config/rex/init.lua`) runs `issue runner start --wait`,
  detached, each time the server loads it: when Rex starts, and on `rex config reload`. It waits up
  to a minute for the server to answer, then starts one unless one runs. What it says goes to
  `<state>/start.log`. On a machine that keeps its own board (the work laptop: [setup.md](setup.md)),
  the runner's tab starts the board server first, through `bin/board-screen`, so the board is up too.
- **A runner whose tab is closed** gets SIGHUP, and Rex kills it within seconds, so it releases the
  lock and leaves a detached `issue runner start --wait` behind, which starts its replacement in a
  new tab of `board` (the session too, if that was closed). A runner that outlives its pane notices
  on its next look (DEV-449) and starts the replacement itself. Closing the tab is a restart, not a
  stop; `ctrl+c` in it (INT) and `issue runner restart` (TERM) stop it without one.
- **The screen**, when it finds none, as before; the top line says `◌ runner starting` or `down`
  until one runs, and the runner's errors show in the screen too. Home's header says
  `runner up 2h` while it runs. When the dotfiles lack something the runner calls, checked at its
  start (DEV-10490, [architecture.md](architecture.md#what-it-needs-from-the-dotfiles)), the top line
  says `◌ dotfiles lack …` on every view, even while that runner is failing, until a runner that
  finds it all starts (`gr`). It isn't the runner's error, so it never fails a new version's trial.
  In the same way, for each repo with pull requests on, what stops `gh` (not logged in to its host,
  an SSO 403, a rate limit) is on the top line with its fix (DEV-12611,
  [architecture.md](architecture.md#what-it-needs-from-github)), after what the dotfiles lack. It
  clears by itself once fixed (a missing login is looked at again every 5 minutes), or once no open
  issue with pull requests on names that repo.

**A second board.** `$BOARD_SCREEN_CONFIG`, `$BOARD_SCREEN_STATE`, `$BOARD_RUNNER_SESSION`, `$WT_ROOT`,
`$VB_SETTINGS` (the settings file naming the board's address and callers file) and `$BOARD_CALLER`
move a screen and its runner off the defaults (a test board, a second
machine's). Rex starts a tab's command in a login shell of its server's, without the caller's
environment, so every starter passes the ones it has to the runner's tab by name (`env K=V …`,
`runnerCommand`), and a runner with a state folder of its own puts them all in the command its
agents are told (`BOARD_SCREEN_STATE=<dir> VB_SETTINGS=… …/bin/issue ready`), since their panes
don't have them either: all, so an agent's `issue runner start` starts this board's runner, not one
on the default board in this board's folder (DEV-1258). `$BOARD_CALLER` goes only with
`$VB_SETTINGS`: a screen opened as another caller on the default board starts its runner as the
settings' `me`. `$BOARD_URL` doesn't move either: `bin/board-screen` sets it from the settings, so the
address and the caller's secret always come from the same place. `$BOARD_TOKEN` is never passed: a
secret doesn't go on a command line.

**A board it can't reach** (DEV-18137, `src/outage.ts`, `src/runner/outage.ts`) is waited for, for ever:
nobody listening, no answer in time, or a proxy's error in its place. Not a crash, so its supervisor
never gives up on it.

- *Down when it starts:* it keeps its lock, tab and heartbeat, tries the board again after 2 s, 5 s,
  10 s, 30 s, then every minute, and does nothing else until it has read it. After 30 s the top line
  says `runner failing: board unreachable since Thu 14:02, still trying`. A board that answers and
  refuses on the first try (a bad secret) still ends it, and so does any failure of
  a version on trial, whose old runner carries on.
- *Down while it runs:* its live feed reconnects by itself. If the board refuses the feed (a 4xx,
  as a lab coming back up may give) that feed is over for good, so the runner reads the board again, as
  when it starts, until it answers, which begins a new one. Requests (a hand-off, an approval) stay in
  the queue until it has, since one tried meanwhile would fail and be gone, and it doesn't move to a
  new version.
- *Said:* an outage of more than 3 minutes is on the screen's bottom line while it lasts, and once it's
  over there and as a note in the day's log (when the config has one): from when to when, and how long.
  When it began is in the heartbeat (`boardDown`), so a runner restarted meanwhile still knows. An
  outage not said yet when the machine slept counts from its waking; one said already keeps its start,
  and its end is always told.

On a machine that keeps its own board, a server that can't start is still exit 3 (below), not waited for.

**Restarted after a crash.** The tab runs the runner under a small supervisor (`src/supervise.ts`),
which starts it again when it exits with an error: after 2 s, then 10 s, then 60 s (the wait grows
along a run of crashes each within 5 minutes of the last, so one that crashes every few minutes waits
60 s from its third; 5 quiet minutes start it at 2 s again). Three crashes within 5 minutes and it
stops trying: the tab says why, Needs you says `runner failing: <error> · gr
restarts`, and nothing starts it again by itself (not the screen, not Rex's config) until `gr` or
`issue runner restart`, so a crash loop can't spam the board. The supervisor exits with 1 and its tab's
command keeps the tab open to show why (below); `gr` closes it. A clean exit (stopped by hand, a restart, its tab closed, another runner holding the lock)
ends the supervisor with it, and its tab closes. A SIGKILL is a crash (macOS kills a process that
way when memory runs out, DEV-10160), unless whoever sent it said so first in `runner.killed`: a
restart or a failed trial that TERM didn't stop.

There is one supervisor per state folder: it names itself in `runner.supervisor` while it lives,
waits included, and no starter starts a runner while that one is alive (DEV-10109). So a screen open
while it waits to restart a crashed runner doesn't start a second supervisor, and the three crashes
are its own. A supervisor started beside a live one stops at once; `gr` stops a waiting one and
closes its tab.

**A tab that fails before that** (DEV-11354): `bin/board-screen` finds no board or caller, or on a
machine that keeps its own board, its server doesn't start (exit 3: [setup.md](setup.md#the-board-server)), the
supervisor doesn't load in a broken checkout, or the supervisor itself throws. The tab's command is
wrapped (`runnerCommand` in `src/start.ts`) so any other non-zero exit keeps the tab open with the
error on it, and writes `runner.down.json` (unless the supervisor already did), so Needs you says
`runner failing: …` and the screen stops opening a new tab every 20 s until `gr`. A runner on trial
writes nothing: the old runner reports it and closes its tab.

**Its own checkout.** It runs from `<state>/runner-checkout`, a link to one of two detached git
worktrees of the repo (`<state>/runner/a`, `<state>/runner/b`), pinned to the last version known
good, never from the main checkout: a merge, or work in progress there, can't change what it runs.
The first start makes it at `main`. Each gets its packages from the repo's `.board/worktree-setup`
(the main checkout's `node_modules` linked when the lockfile is the same and that `node_modules` has
what it asks for, else `npm ci`), and a link is then made a copy of its own (cloned file by file on
APFS: a second or two, no space; DEV-14321). A landing's `landed` hook installs the main checkout's
packages again, and a runner still linked there would run its known-good code on the new ones: one
set up before that change is copied before the hook runs.

**Onto new code after a merge.** Every 30 s it looks at `main`. When `main` has moved past what it
runs and the change touches what the runner loads (`src/`, `bin/`, `rex/`, the package files; not
the screen alone: `src/ui/`, `src/main.tsx`; `src/update.ts` has the rule, and a test
walks the imports of the runner and of `issue`, which agents run from its checkout, to keep it true), it waits for an idle moment (no merge, start or reply in
flight, nothing queued), checks the new commit out in its other worktree and starts it beside itself
in a new tab, on trial:

1. the old one pauses, and the new one takes the lock over from it in one step, so there's never a
   moment with no runner for a starter to fill;
2. once the new one has held the lock with a clean heartbeat (no error, the agents listed) for 30 s,
   the link moves to its worktree, the old one exits, and the new one closes the old tab;
3. if it doesn't take the lock within a minute, crashes (its supervisor doesn't restart it on
   trial), reports an error, or its heartbeat stops, the old one takes the lock back, stops it,
   closes its tab and carries on. The merged issue's thread says `The runner didn't move to 3d0a45f:
   <why>` (the issue named by the newest commit's subject), so does Needs you, and that commit isn't
   tried again, nor a later one that changes nothing the runner loads from it (a docs-only merge on
   top): the next runner change on `main` is, and `issue runner restart` forgets the failure. Once
   `main` no longer differs from the running code in what the runner loads (the bad commit
   reverted), the failure leaves Needs you on its own.

If the old one dies after the new one took the lock, the new one is the runner: it writes `passed`
for itself, moves the link to its own worktree and closes the old tab. A new version always goes in
the worktree the runner isn't running from, whatever the link says, and a runner holding the lock
outside a hand-over moves a link that names the other worktree back to its own.

A runner started by hand from another checkout (`bin/board-screen src/runner-main.ts`) doesn't move
itself. `issue runner restart` (`gr`) restarts it from the pinned checkout, as it is, with one
exception: when `main` no longer has the commit that checkout is at (moved back on purpose, a
rollback: [work.md](work.md#rolling-back)), it checks `main` out in the other worktree and starts
that, and `issue runner restart` says so (DEV-16822). Only ever forward on its own, so `main` moved
back by hand is followed at a restart and not before.

It follows the local `main` as it stands, never `origin`'s: nothing fetches into the board-screen
repo itself. Where nothing lands into board-screen (the work laptop), `main` moves only when Jacob
moves it, which is how that machine stays on the version he chose ([work.md](work.md#the-version-it-runs)).

**The screen** doesn't restart itself: its top line says `new version: reopen to update` once
`main` has commits past the code it started on that change what it loads.

The lock decides: a second runner sees it and exits, so two never post the same reply; and a
starter that just started one leaves a short claim (`runner.starting`, 20 s, dropped once the runner holds the lock), so Rex and the screen
starting at once make one tab, not two. By hand: `bin/issue runner start`, or `bin/board-screen
src/runner-main.ts` in a terminal of your own; `gr` or `issue runner restart` restarts it.

Not launchd. Without Rex nothing the runner drives can happen: agents and reviewers are Rex tabs,
the screen is a Rex popup, and a turn ending is something Rex reports. A runner started by launchd
while Rex is down would only hold the lock, out of sight, and keep the visible one from starting
when Rex comes up. Rex starting it is enough, and keeps it where Jacob can watch it.

Done completes the issue's task (the board only completes a task someone holds, so the runner
claims it first, as Jacob). It does this for every issue in Done whose task isn't completed, however
it got there, so one moved while the runner was down is completed when it comes back. What stops a
claim is taken down first: a held task is unblocked and a failed one reopened. One still waiting
for another stays open, since only Jacob drops a need (by answering the screen's question): the
runner says so once in its thread, and completes it when what it waits on completes. What needs it
stays in its column: nothing leaves Backlog by itself, since moving an issue to Todo is what
commits to it. One in Todo and assigned starts once nothing it waits on is open ([Starting work](agents.md#starting-work)).
Just before completing it, the runner puts it in today's log as done, or as merged when it landed
([What the runner logs](log.md#what-the-runner-logs)); a hand-off goes there too.

A turn lives on the board (label `turn.at`) and its reply is posted with the turn as idempotency
key, so a restarted runner posts the replies of turns that ended while it was down, and never one
twice. A turn the agent started and finished on its own (typed into its tab) while the runner was
down is the one thing missed.

Posting a reply takes a while, and a new turn can open meanwhile (Jacob's message, a re-assign or
resurrect into a new block, a reviewer's findings or approval note). The reply is still posted, but
the turn closes, and the issue waits for Jacob, only if `turn.at` and `rex.block` are still the
turn that ended (DEV-11059).

The state folder's files are listed in [architecture.md](architecture.md#the-state-folder).
