# Agents

When work starts, where an agent runs, what happens when it stops, is resurrected or gets stuck,
and the `issue` command it uses to reach the board. First, the rules for an agent changing this repo
while others do too.

## Keeping parallel work apart

Several agents change this repo at once, and a conflict costs a rebase, a test run and often another
review. Three quarters of the places that collided before 16 Dec 2026 were only layout: two features
adding to one long line, or at the end of one list ([the count](proposals/hotspots.md), DEV-15310).

- **A list that grows has one entry a line, in name order.**
  Add yours where its name goes, not at the end.
  That goes for a type's fields, a component's props, the labels of a write and a list in a JSON file as much as for an array.
  Where order means something (`KEYS`, `STAGES`), a comment says so: a new entry goes beside what it belongs with.
- **After touching imports or keys, run `npm run tidy`.**
  It puts each import's names one a line, in name order, and writes [keys.md](keys.md) from `src/ui/keys.ts` and the overlays.
  Never sort or merge those by hand: after a conflict keep both sides and run it.
- **Something new is a new file**, and its first comment says what it is for: a module, a concern of the runner's (`src/runner/`), an overlay (`src/ui/overlays/`, and its line in `list.ts`), a feature's test file (its frames in `test/frames/`).
  A module's path goes in its piece's block in [architecture.md](architecture.md#the-pieces), where its name goes:
  `test/pieces.test.ts` fails for a file at the top of `src/` or in `bin/` that no block lists.
  A test file or an overlay isn't listed in any doc.
- **In the docs, a thing has a block of its own, a sentence a line**, or a short row of its own in a table.
  Don't put a second thing in its line, don't repeat a list another doc or the code keeps (link to it), and don't write counts of files or tests.
- **More than three arguments is one object**, with a type of its own, a field a line in name order (`LandOptions` in `src/land.ts`).
  So is a write of more than three labels: one a line in name order, groups (`...WAITING_LABELS`) last.
- **A test that fails for a reason your change didn't cause isn't yours to fix in your branch.**
  Look for an issue about it (`issue list`), file one if there is none (`issue new`), and say so in your hand-off.
  On 15 Dec 2026 six branches each fixed the same test their own way, and five then conflicted with the first to land.
- **A refactor that touches many files lands alone.**
  File it with `--needs` on what is in progress, and keep it out of a feature's branch.

`test/tidy.test.ts`, `test/labels.test.ts` and `test/keys.test.ts` fail on an import, a label or an
overlay out of place. Nothing checks the rest.

## Starting work

Backlog is for discussing and refining: nothing in it starts or moves by itself. Todo is committed.

- **`A` assigns, it doesn't start.** It sets the issue's profile (`agent=claude`, `opus`, `pi`). In
  Backlog that's a plan; in Todo the runner starts the agent once nothing blocks it. Moving an
  assigned issue into Todo does the same. (On an issue further on, In Progress or In Review, `A`
  starts its agent at once, as before: for one whose tab is gone, or another harness.)
- **The runner starts** an issue that is in Todo, assigned, has no agent yet (none whose pane is
  open) and nothing open it waits on, on every look, so it starts as soon as its last blocker
  completes. It moves it to In Progress.
- **A few at a time:** at most `agents` (a project setting, default 3) agents running per project,
  workers and reviewers together (DEV-13287). A worker counts while In Progress with a live pane, or
  still starting (it stays in Todo until its worktree is set up and its tab open); a reviewer while
  its tab is open (`review.block`) or it is starting. A sub-issue counts with its parent's project,
  an issue with none with its team.
- **And a few per repo**, when the repo's entry in the config says `agents` (DEV-16777,
  [config.md](config.md#a-repos-settings)): counted across all its projects and the issues in none, by
  the folder each works in, beside each project's own. An agent starts only when both have room, so
  two projects on one repo at `agents=2` don't run four agents in the same code. The rest wait in Todo and start as others hand off: those
  in the project's current milestone first, then the next milestone's, then those in none, each
  oldest first ([Start order](#start-order)). A review that's due when the project is full waits In Review (`review.due`): its card says
  `◌ reviewer waits`, its thread `reviewer starts when one of board-screen's 6 agents finishes`, and
  it goes before any start when an agent finishes, so finished work moves on rather than piling up
  in review. Findings sent back to a worker need no room: its agent is running already. An In Progress
  issue whose pane Rex doesn't list counts too until it's judged gone (2 minutes): Rex lists a pane
  only once it sees the agent running in it, and a runner that has just updated itself or restarted
  has seen none of the last one's panes (DEV-10532).
- **The status line says** what happens when an issue is moved or assigned: `→ Todo: claude starts
  now`, `→ Todo: ⊘ waits for DEV-106; then claude starts`, `claude starts when one of
  board-screen's 3 agents finishes` (counting its reviewers, and the reviews waiting for room), or
  `claude is assigned; it starts once DEV-12 is in Todo`. `issue assign` answers the same. When it's
  the repo's cap that's full, they say so: `claude starts when one of the app repo's 2 agents
  finishes`, and a review waiting for room `reviewer starts when one of the app repo's 2 agents
  finishes`. `issue next` adds `waits for one of …'s 2 agents to finish` to each ready issue that
  waits for room, naming the cap.
- **A canceled blocker never completes**, so what waits on it never starts; the status line names
  it (`B` removes it).
- **Tabs open one at a time,** however many agents start in one look; reviewers and resurrected
  agents wait in the same line. Opening a tab first trusts its folder in `~/.claude.json` (the
  dotfiles' `agent-trust`), which has no lock: opened together, all but one could lose that and sit
  at Claude Code's "trust this folder". Worktrees are still made and set up side by side.
- **A start that fails** (its worktree's setup, Rex) is tried once more at once (DEV-18131). When that
  fails too it is marked `start=failed`, with why in words (`start.why`: the last line of the setup's
  log, else the error), and it's a Needs-you row (`✕ no start: npm error …`), its card's mark
  and its thread's state line. `A` or moving it to Todo clears that and starts it. Only the second
  failure is noted in the thread. Some failures aren't tried again by themselves: a profile or a repo
  the config hasn't, a write the board refused (it has its own tries), and Rex giving no answer, since its tab may have opened and a second agent would
  work in the same worktree. Nor is one whose issue Jacob moved or re-assigned meanwhile.
- **The brief carries what its blockers did**, since the code changed after the issue was written:
  each completed blocker's final summary (its hand-off, else its agent's last reply) and its
  commits (what its landing put on main, else what its branch has that main hasn't).

- **Where the repo is a team's** (pull requests on, `prs=on`, or `"private": true` on its config
  entry, DEV-12806), the brief doesn't name the board's key: it opens with the title and the
  issue's Linear key (`linear=ENG-482`), if any, and tells the rule that the board stays private
  ([review.md](review.md#the-board-stays-private), DEV-12676).

The rule, the status line's words and the brief are `src/starting.ts` (`test/starting.test.ts`).

### Start order

Ready issues start in the order of their project's milestones (DEV-13974, [the screen's
Milestones](screen.md#milestones)), so the issue the current goal needs starts before older small
fixes, without Jacob moving issues around. Among a project's ready issues:

1. those in its **current milestone** (the first by order that isn't finished), then those in the
   next unfinished one, and so on;
2. then those in **no milestone**, a finished one, or one the project doesn't define;
3. each group **oldest first**, as before. A sub-issue with no milestone of its own goes by its
   parent's.

The project's agent limit is unchanged: this only says which waiting issue takes a free place, and
a review waiting for room still takes one before any start (DEV-13287).
When one starts while an older one of its project waits, the runner's note of the start says why:
`starting claude on DEV-13285: it's in Todo, assigned, and nothing blocks it; it goes before older
DEV-12801, since it's in the current milestone, Work laptop`. When there was room for all of them it
says nothing more, since the order didn't matter. `issue next` lists Todo in the same order. The
rank is model's `milestoneRank` (`src/model.ts`), counted from the board on every look.

## Where an agent runs

The runner starts one ([Starting work](#starting-work)) through the dotfiles' Rex tooling (Claude Code and pi by their whole command, with the [test-slot hook](config.md#the-hook-any-repos-tests), through `rex/resume.lua`; another harness with `rex do agent_spawn`), briefed with
the issue and its thread. It is a background tab named after the issue (`DEV-221`) in a Rex session named after
the issue's project (`board-screen`; a sub-issue with no project of its own takes its parent's), or
its team (`dev`) when it has none; the screen finds that session or makes it, and keeps its own.

When the issue's folder is a git repo, the agent gets its own worktree on its own branch
(`src/worktrees.ts`, plain `git worktree`), so several agents can work on one repo at once. The branch
is named when the agent starts and kept in the issue's `branch` label, the only place it is read from
afterwards: `issue-<n>`, or with pull requests on a name from the title that never says the board's key
([board.md](board.md), the `branch` label; DEV-12673). It goes
in `~/Dev/.worktrees/<repo>/<branch>` (a `/` in the branch is `-` in the folder) (`$WT_ROOT` moves it), the dotfiles' `wt` layout, so `wt open`
still opens one by hand; the screen never calls `wt`. A sub-issue's branch starts from its parent's
when that exists, any other from the repo checkout's HEAD; starting again reuses the worktree, and
so does a branch already checked out elsewhere. In a project with pull requests on, an issue that
doesn't start from its parent's branch starts from `origin/main` instead, fetched first (DEV-12755): local main moves
only when one of the board's own PRs merges, so it's stale once a teammate merges anything. A fetch
that fails (offline) is said once and the last `origin/main` fetched is used, never local main.

An issue that names a repo works there or nowhere: `cwd` is only for an issue with no `repo` label
(nor a parent's). When the config has no repo of that name, or its folder is gone (moved, renamed,
a config from another machine), the agent doesn't start: the issue is marked `start=failed`, its
thread says why (`the config has no repo nope: it has alpha and beta`, `repo ghost is
~/Dev/x/ghost in the config, and that folder doesn't exist`), and it's Jacob's. Before, a typo
started the agent in `~/Dev` and a missing folder started it in the home folder, at Claude Code's
"trust this folder" (DEV-9967). `A` assigns it all the same and says on the status line that it
won't start, and why; `R`, `a` and `gd` are refused on the screen with the reason, so nothing reaches
the runner; the Done question says its branch can't be checked rather than skip it. The runner
refuses them too (a resurrect; a landing the reviewer cleared; and a hand-off's reviewer, when the
folder went while the agent worked. The last two also say why in the thread, `kind=repo-missing`,
and come to Jacob's review, DEV-11154).

Moving an issue to done clears up after its agent: that one tab closes (never the session) and the
worktree is removed; the branch stays. A worktree with uncommitted changes stays, with its tab, and
the screen says so. The screen asks first when the issue still waits on others (`DEV-15 still
waits on DEV-12: Done anyway?`) or its branch has commits that aren't on main (`issue-176 has 2
commits not on main: Done anyway?`), so nothing is dropped silently and work isn't left on a branch
nobody looks at. Only `y` moves it: it drops what the issue waits on, says which in its thread, and
clears up. Merging is approval's ([review.md](review.md#your-review)).

Messages written in the thread go to the board, and then to the agent, one at a time per agent
along with the runner's own (review findings, a merge error, /commands): pasted into its prompt once
nobody is typing there (the dotfiles' `cli.lua send`, up to 10 minutes), then looked for in its
transcript (Claude Code) or its emptied prompt box (pi), for 30 s, or a second for each unit of the
machine's load average up to 2 minutes (DEV-13936: at a load of 30 the 8 s it used to look for were too
short); one that arrives ends the look at once. One that doesn't arrive gives its turn
back: a turn open before it is open again, so the next look closes it (it may have ended meanwhile,
and its close closed nothing while the message's turn was newer), and with none the issue waits for
Jacob again, unless a reviewer has it. A message sent over one still on its way takes over what that
one gives back, so after two that fail it's the turn before both (DEV-12333). The thread says "Couldn't deliver your message: <why>"; nothing left in the
prompt is pressed or cleared, since it may be Jacob's own typing (DEV-832).

Findings the worker didn't get go to Jacob's review instead (`review=you`); an approval's note loses
its turn; a merge error the worker didn't get waits for Jacob. A message called undelivered once
pasted can still arrive late: on DEV-12676 (2026-12-15) the findings reached the transcript just
after the look, and the issue showed `● you` while its agent fixed them. So the failure marks the
issue in the same write (`undelivered=<what>@<turn>@<failed>`: what, the turn its delivery opened, and
when it was called failed), the transcript is watched for 10 more minutes, and if the message shows
up, or the agent starts working (a turn opens; usually first, as the runner looks every second and
the watch every 5 s; and the mark is what survives a restart), the failure is taken back as success
would have written it: findings back to In Progress with `review.fix`, the turn and what success keeps
(`review.asked` from `R`, his standing approval: kept meanwhile as `undelivered.kept`), a merge error its
turn, Jacob's message its own turn (over one open before it, which the failure gave back) and
`sent.upto` (never lowered), a note its turn as the note's; `waiting=you` goes (a note's answer keeps
it, as in time), so the issue never waits for Jacob with a turn open. A late arrival's turn is the
delivery's own, so one the agent has already finished closes at the next look. An agent working on
Jacob's message or a reviewer's note in his review isn't him asking for changes: the issue stays his
review, as when it arrived in time. A start more than 10 minutes after the failure (not the turn: a
send can wait 10 minutes behind a draft before it's pasted) is taken to be on something else (his Hunk
notes, say): the mark is stale, and the start only takes `waiting=you` away. Only while what the
failure did stands: once Jacob has moved the issue on (written to it, approved), its agent is gone,
or a later send took the mark (a resend of the same words included: its turn differs), only the mark
goes or nothing changes. A message never pasted (a draft that stayed) is marked `undelivered=unpasted`
and not watched: a turn opening then only takes `waiting=you` away. A take-back is logged, by either
path. For Jacob's message the agent starting work isn't proof (it may be on his own typing, or a
background task): its turn opens and `waiting=you` goes, but the mark stays as `message-started` until
the transcript shows the message; only then does `sent.upto` move and the thread get "Your message
reached the agent after all", once, since it told him to send it again. With no transcript (pi), or
after a restart, it's never claimed. A message Jacob sends takes `waiting=you` off with the turn it
opens, as an earlier one that failed meanwhile may have put it back. Nothing is pasted twice (`src/undelivered.ts`, `src/runner/late.ts`).
While an agent works, its steps show under the thread (read from its session file, never stored);
when its turn ends, its last reply (`rex/answer.lua`) is posted to the thread and the issue waits for Jacob,
unless the turn answered the lead or ends waiting on an issue it needs ([What is in Needs
you](screen.md#what-is-in-needs-you), DEV-14988). Any turn opening takes `waiting=you` away, but one the lead
started, which changes nothing of Jacob's. A message of
Jacob's called undelivered after the turn before it had already ended (closing the message's turn as its
own) has nothing to give back, but is still marked, so arriving late moves `sent.upto` and tells him
(DEV-14988, was DEV-14285).
`gt` brings the agent's tab into view: its full TUI is always there.

pi was checked end to end against a real pi (DEV-98): its steps, its last reply, and a message's
delivery all work as for Claude Code. Rex shows a working pi as `working` once the dotfiles' pi
extension (`rex.ts`) has DEV-11712's fix: pi marks each message on its screen as a shell prompt
(OSC 133), and Rex drops a `working` status at every new prompt, so the extension says `working`
again after each one. A pi started before that fix (until a `/reload`) is still listed with no
state while it works: the runner then sees it as idle, so work typed into its tab opens no turn, it
isn't judged stuck `working`, and a Done one brought back could be cleared up under it. A turn the
runner opened still ends at its done.

A turn ends at an error only once the error has lasted 30 seconds (DEV-11777). pi says `error` at a
provider's overloaded or rate-limit reply even when it will retry, then `working` again a few
seconds later for the retry; ended at once, the error was posted as the reply, the retry's answer
came as a second turn, and a reviewer's tab was closed under its retry.

## Test runs

Agents' test runs share the machine's test slots ([config.md](config.md#test-slots)): board-screen's
`npm test` and `npm run check` wait for one of `testSlots` (3 on the mini) before they start, and say
so on stderr while they wait:

```
waiting for a test slot (3 in use: issue-12333, issue-12676, landing)
```

That is three runs ahead of it, by branch, or the runner's landing: the run is queued, not stuck,
and starts when one of them ends. The brief says so, and not to pass `--timeout` by hand: with the
queue the machine isn't loaded past what `npm test`'s own timeout (30 s a test, DEV-12225) allows for, and a test that still
times out is worth knowing about. An agent's `bun test test/x.test.ts` queues as well, and so does any
test command it runs in any repo, by the hook it is started with (DEV-18129,
[config.md](config.md#the-hook-any-repos-tests)).

Both are cached (DEV-14204, [architecture.md](architecture.md#tests)): a run on code that already
passed, a worker's last run again, its reviewer's of the same commit, or a landing where main hasn't
moved, prints that pass's output again at once (`cache hit, replaying logs`, then `FULL TURBO`), without
waiting for a slot. That is the same code passing, not a skipped run. The replay is the first run's
output as it was, so it can include that run's `waiting for a test slot (…)` line: it says the first
run queued then, not that this one is. Any change to `src/`, `test/`,
`bin/`, `rex/`, the package files or the docs a test reads runs them for real; a failure is
never kept. `npm test -- --force` (or `TURBO_FORCE=1`) runs them for real anyway. Measured in December,
test runs were a third of agents' time, much of it on code that hadn't changed.

A pass the board saw is also evidence for the reviewer (DEV-14206, [review.md](review.md#test-results-as-evidence)):
board-screen's `npm test` goes through `bin/test-slot --evidence`, which records a real run's pass by
the code's fingerprint (a replay records nothing, nor does `bin/test-slot --evidence` run by hand on
part of the suite). When the worker hands off with its worktree exactly
as it was when the tests passed, uncommitted and untracked files included, the issue is labelled
`tests.passed` and the reviewer isn't told to run the suite again. So the last `npm test` is best run
on the code as it is handed off: a change after it, even to a doc the tests don't read, is code the
board didn't see pass.

## A stopped agent

When an issue's agent isn't running (its tab closed, Rex restarted without it, its session
closed), its card says `✕ stopped` and its thread `✕ claude stopped · write to bring it back · A
re-assign`. Writing to it asks whether to resurrect it (`r`) or re-assign it (`A`); any other key
leaves it, with the message on the board. The message goes to the one picked. `r` is only that
answer, never a key of its own (in a thread it walks the relation lines).

- **Resurrect (`r`, in the question)** resumes the same conversation. Rex forgets a pane's resume record when the
  pane closes, so the runner keeps it on the issue (label `resume`) while the agent runs, keeping
  only the conversation's ID and the model and effort flags. It opens that command as the issue's
  tab, in the project's session and the issue's worktree (made again, and set up, when it's gone),
  sets `rex.block` to the new pane, and passes what Jacob wrote while it was down (his replies after
  `sent.upto`, else after the agent's last reply) as its first message, which opens a turn.
  A pane its agent still runs in is only brought into view; one left at a shell (the agent exited,
  or Rex restored the pane without it) gets the resume line typed in. Only a shell: anything else in
  front there (an agent Rex's list missed, vim, a server), or Rex not saying, gets a new tab, and the
  old pane is left as it is.
- **Re-assign (`A`, in the question or on the issue)** starts a new conversation, briefed with the
  issue and the thread so far, as `A` always does: for when the old one is lost, too long or went
  wrong.

With no conversation to resume (a pane that never reported one), only re-assign is offered.

## Writing to a Done issue

Done's clear-up closes the agent's tab and removes its worktree, but keeps its conversation
(label `resume`). Writing in a Done issue's thread resurrects that agent, with no question: its
state line says so before Jacob writes (`✓ done · writing brings claude back (it stays Done)`), and
so does the status line while he types. It comes back as a resurrect does, in a worktree on the
issue's branch (made again; the branch stays after Done), or in the repo's main checkout when the
branch is gone, and its first message says the issue is Done and merged (or how many commits never
reached main), where it is, and what Jacob wrote. A Done issue with no conversation to resume only
takes the reply. What he writes while it's coming back (its worktree's setup can take minutes) opens
no second tab: the runner sends it to the agent once its pane is listed. The issue is labelled
`back`, so when the agent answers, the issue comes to Home's Needs you (`answered`), though it stays
Done. That is something to read, not a turn to take: opening its thread takes the row away (in the
split, focusing it; an answer that comes while the thread is already open is seen at the next key).

The issue stays Done. When the agent's work needs another landing it runs `issue follow-up "what's
left"`: the board can't reopen a completed task, so the runner opens a follow-up issue In Progress
(label `follows=<id>`, its text saying which issue it follows), on the Done issue's branch while
that's there, else its own in a new worktree, and moves the agent onto it (its `rex.block`, `resume`
and open turn). The command tells the agent where to work; it hands off from there with `issue
ready`, through review as usual. The Done issue's thread says `Follow-up: DEV-n`, and it's labelled
`followed=<id>`, so writing to it again posts only (`claude carries on in DEV-n: write there`).

A Done issue has one follow-up: once it's labelled `followed`, `issue follow-up` from it is refused
and names the follow-up, also when asked by branch from a pane the runner doesn't know (DEV-10407).

The resurrected agent's tab (and a worktree made again for it) stays until Jacob has seen the answer
and 10 minutes have gone by without him writing again (label `seen.at`), then the runner clears them
up as Done does; a follow-up's Done clears up what moved onto it. Closing the tab by hand is fine:
writing resurrects it again, and so does writing after the clear-up.

## A clear-up that's refused

Done doesn't remove a worktree with uncommitted changes, and then its tab stays too. The issue keeps
why (labels `leftover`, `leftover.at`): a Needs-you row (`worktree has uncommitted changes`), its
card's mark (`⚠ not cleared up`), its thread's state line, and one note in the thread with the
worktree's path. Commit or discard the changes, or write to the agent to; the runner tries again
every minute, and the row goes when the tab and the worktree do. The same holds for a tab that
wouldn't close or a worktree git wouldn't remove.

The runner looks for such issues itself, so it also clears up a Done issue that still holds its
agent's tab for any other reason (moved to Done outside the screen, or a runner stopped half-way). Never
under an agent at work or at a prompt, nor while an open issue has the same pane or branch. The rule
is `src/leftover.ts` (`test/leftover.test.ts`).

## Canceled

Canceling an issue (on the board; a duplicate is canceled with "duplicate of DEV-x") stops its agent
and clears up as Done does, without completing or landing anything (DEV-10407): on the runner's next
look its agent's tab and its reviewer's close, whatever they're doing, its live labels go
(`rex.block`, the turn, `waiting`, the review's), and a clean worktree is removed; the branch and the
conversation stay. Only the runner being at it (starting its agent, posting its reply, landing it)
or an open issue with the same pane or branch holds it up. A worktree with uncommitted changes stays,
said as above (`DEV-12 is Canceled, but not cleared up`), and is the one way a canceled issue shows
in Needs you.

## Stuck agents

An agent that stops making progress comes to Jacob by itself, with the reason, rather than him
noticing by looking. The runner judges it on every look, so it happens with the screen closed, and
keeps the reason on the issue (`stuck`, `stuck.at`), so it survives restarts:

| Reason | When | Needs-you row · card |
| --- | --- | --- |
| `working` | its turn has run longer than the project's `working.limit` (default 60 min) and has gone quiet: no progress for 20 min (below); a turn the runner opened on seeing the agent already at work counts from when Rex saw it start, which can be before the runner looked (after a restart) | `working 75 min` · `⚠ working 75m` (narrow: `⚠ working`) |
| `blocked` | it has waited at a prompt in its tab (Rex's blocked state) for over 5 min, or a draft in its input box has kept a landing from it that long ([below](#when-what-it-waits-on-lands)) | `waits in its tab: trust this folder` · `⚠ trust this folder` |
| `stopped` | In Progress, its turn ended over 30 min ago without `issue ready` and without asking anything | `stopped without handing off` · `⚠ no hand-off` |
| `gone` | In Progress and its tab has been gone for over 2 min | `tab gone · write to resurrect · A re-assign` · `✕ tab gone` |

The screen doesn't wait for the runner's `gone` (DEV-18131): once an In Progress issue's pane is gone
with no turn open, which is when its card says `✕ stopped`, Home has the same row, and it isn't
counted as an agent at work. Before, Home said "nothing needs you" for up to those 2 minutes.

Each is a Needs-you row on Home (`enter` opens the thread), and the reason is the card's mark. It
clears when the agent moves on: its turn ends, Jacob writes to it (a new turn), it's answered in
its tab, it's resurrected, it hands off, or the issue leaves In Progress. A turn that ended before
the runner kept `asked` isn't judged `stopped`. The rules are `src/stuck.ts` (`test/stuck.test.ts`).

A long turn isn't stuck while it is still getting somewhere (DEV-15691): a big refactor, or work
that runs the tests twice a commit, passes an hour as a matter of course. Past the limit the runner
asks for progress: its transcript written (the Claude or pi session in its `resume` label), or a
test run for its branch queued or running in a test slot ([config.md](config.md#test-slots)), whose
label is the branch. The slots cover a long test run, during which the transcript is still. The
transcript's time is its last entry's own `timestamp`, not the file's: something touches an open
Claude session's file about once an hour without writing to it, which cleared a hung agent's mark.
Both are a read of a file's end or of a small folder; a new commit isn't asked for, since it costs a git process
an issue a look and making one writes the transcript anyway. A `working` mark clears once progress
shows again.

After a sleep (DEV-16805) the clocks of `working`, `blocked`, `stopped` and the quiet window count
from no earlier than the waking: a laptop shut overnight paused its agents with it, and every turn
open then was hours long with no progress since. The runner looks once a second, so a gap of more
than 2 minutes between two looks was a sleep; it keeps the waking in its heartbeat (`woke` in
`runner.json`), so a runner restarted after it counts from it too. A `working` mark from before the
sleep clears on waking, and comes back if the agent is still quiet 20 minutes past the waking and
past the limit counted from it. The minutes the row shows are still the turn's own. `gone` keeps its
own clock: the runner's, which a sleep doesn't stretch past 2 minutes of the pane really missing.
Keeping the Mac awake while agents work, and what a shut lid does: [work.md](work.md#when-the-lid-closes).

## When what it waits on lands

Once every issue an In Progress issue needs has landed, the runner tells its agent, once: `DEV-8
landed: rebase onto your base branch if you need it, then carry on.` (`src/runner/needs.ts`, DEV-14988).
It goes by the issue's needs alone, not by how the agent's last turn ended (DEV-18133): DEV-18001's agent
said it was waiting in answer to a message of Jacob's, so the turn was his to read and nothing told it.

- **Once:** each look writes the open needs it sees on the issue (`needs.owed`), and telling the agent
  takes them off. So a landing during a turn, or with the runner stopped, is told when the turn is over or
  the runner back.
- **Jacob's move stays his:** the message adds that anything waiting for his answer or his go still
  stands, to be left alone and asked again. His row goes while that turn runs and is back when it ends.
- **After a message of his that didn't arrive,** which comes first, and not while its tab waits at a prompt.
- **Never over a draft:** with something typed in its input box the message waits until that clears, for
  as long as it takes. After 5 minutes the row says `waits in its tab: a draft is in its input box
  (DEV-8 landed)`. Between tries (10 minutes each) nothing is in flight for 10 seconds, so the runner can still move to a new version.
- One that was pasted and never arrived is Jacob's, said in the thread.

## The project keeper

Home's line for a project is its thread's latest reply, and nobody wrote one: board-screen's said
"First slice works…" for a day and about 120 issues. The keeper is an agent that keeps it current
(DEV-100, step 1 of the brief's keeper; `src/keeper.ts`, `src/runner/keeper.ts`).

- **Who:** the config's `keeper` profile, chosen as the reviewer's is: a profile named `keeper`, else
  the reviewer's ([config.md](config.md)).
- **When:** after issues of a project land or move to Done (the runner labels each `done.at` as it
  completes its task), once that burst has gone quiet for 10 minutes (or, in a busy stretch that
  never goes quiet, once the oldest landing it hasn't covered is an hour old: DEV-14988), and at most
  once an hour: one run after a burst, not one per landing. And whenever Jacob asks: `u` on the project's row on Home
  or in its view, or `issue keeper <project>` (refused while one is writing it).
- **Each morning** (DEV-14017, `src/morning.ts`, `src/keeper-morning.ts`): at the config's `morning`
  (08:00 local time unless it says; `false` turns it off), each project's keeper runs once, so the day
  starts with a fresh update. It goes by the runner's own clock, not `vb schedule`, whose pending sends
  a restarted local board never sends: at the first look at or after the time, so a machine that slept
  through it, or a runner that was down, runs it at its next look that day; a day that passed entirely
  isn't made up. It goes beside the runs after landings, not through their hour (a landing at 07:50
  doesn't cost it), but one keeper a project at a time: while one writes, the morning waits. The day
  is `keeper.day` on the project's root, written with the run's start before its tab opens, so a
  restart never runs it twice. Skipped, with the day written all the same so the lead (DEV-145) can
  tell skipped from not yet: a project with no open issues; a keeper stopped after failing (below);
  and a project where nothing changed since its last morning run. Nothing changed is told by a hash of
  the facts it would be briefed with (`keeper.facts`): they are what the update is written from,
  counted with no model, so the same facts make the same update, and a label holds a hash where it
  couldn't hold them. What landed since the last update is left out of it, since the morning's own
  update moves that, and so is the thread, whose latest reply is that update; in their place go how
  many of the project's issues are done at every level and the latest `done.at`, so a sub-issue that
  landed overnight counts. It is skipped as nothing new only when the keeper's last run posted its
  update: a morning run whose start failed, that a restart cut off before its tab opened, or that
  posted nothing runs again the next day on the same facts. A quiet project or weekend costs nothing.
- **What it's told:** the project as the runner counts it from the issues: progress as Home counts
  it, what landed since the last run that posted an update (or the project's last reply, before one
  ever did), what's in flight and with whom (a review waiting for room is "its reviewer waits for
  room", not an agent review), what waits on Jacob (agents at a question in their tab
  included, as Home counts them) and his open to-dos in the project, what starts next (in the runner's [start order](#start-order)), the backlog's
  size; the thread's last update and its recent replies. It may read more (`issue show`, `issue list`, `git log`); the counts are the
  runner's, and it's told never to make up its own.
- **Its morning look at the backlog** (DEV-14020, `src/keeper-backlog.ts`): the morning run's brief,
  and only that one's, also has the project's backlog: each issue's key, title, age, the issue it came
  from (its `from`, or the Done issue it follows) or is under, and the first 200 characters of its
  text, oldest first; about 4,000 tokens for 60 issues. With more than 80, the 40 oldest and the 40
  newest, and the brief says how many in between are left out. Beside it: what landed in the last 14
  days (the newest 150), the project's open suggestions, and what Jacob dropped in the last 30 days
  (the newest 20), which it's told not to suggest again in other words (a reworded `new` has new parts,
  so the drop can't catch it). A list cut to its cap says how many are left out and how to list them.
  It looks for three things: already built, the same as another issue, overtaken by something decided
  or built since; not style, size, priority or what to do next, which are the lead's. It must check
  first: both issues with `issue show`, and the code or `git log` for "already built", since a wrong
  one costs Jacob more than a missed one, and nothing found is a fine answer. What it finds it files
  with `issue suggest` ([Suggestions](#suggestions)), at most three open at a time, each with a reason
  that names the other issue: mostly `cancel`, `needs` or `milestone` where that is plainly what's
  wrong, and several changes in one only when they have one reason (three issues one landing
  overtook). The runs after landings and on `u` get no backlog and are told not to suggest.
- **What it writes:** its final message, which the runner posts in the project's thread, labelled
  `author=keeper`, `kind=update` and keyed `update:<slug>:<run>`, so a retry doesn't post it twice. A
  first line that stands alone on Home, then **Built**, **In flight**, **Next** and **Waiting on
  you**, short. And on its morning run, suggestions (above). Nothing else: it starts no work, moves
  nothing and edits no issue (agreed 2026-12-14), and its brief says so. It has no board secret of its own beyond what any agent's pane
  has, so the limit is mostly its brief's, like the reviewer's "never edit"; but from its pane
  Jacob's writing commands are refused ([Suggestions](#suggestions)).
- **How it runs:** a short turn in a background tab of its own (`<project> keeper`, in the project's
  Rex session), in the repo most of the project's issues name, with no worktree: it reads main as it
  is and changes nothing there. When its turn ends done, its last reply is posted and its tab
  closes. Ended any other way (its tab gone, an error, past 30 minutes) nothing is posted, since its
  last words may be a half-done turn or an error message, and the runner says why; what landed before
  that run counts for the next. A finished update whose transcript can't be read just then (a Rex
  timeout) is read again by the next look, until the run is past its 30 minutes. Its pane and when
  that opened, when its run started, how many runs in a row posted nothing and when the last run that
  posted started are labels on the project's root (`keeper.block`, `keeper.opened`, `keeper.at`,
  `keeper.failed`, `keeper.posted`), so a restarted runner follows it. Its run's start is written
  before its tab opens, so a start that fails waits the hour too (five minutes when the board refused
  even that), never a try a second. A keeper whose tab opened in the last 15 seconds counts as writing
  though Rex doesn't list it yet, so two quick `u`s start one; counted from the tab opening, not the
  run's start, since the start (the thread read, the wait for other tabs, the spawn) can take longer
  than that (DEV-14132).
  How a run starts, is followed, posts and counts its failures is a short run's
  (`src/runner/short-run.ts`, DEV-16994), which the lead shares; the keeper gives it its labels,
  brief and words.
- **When it keeps failing:** after 3 runs in a row that posted nothing (a broken profile, an agent
  that errors), it no longer runs unasked on the same landings every hour: only once an issue lands
  after its last run, or when Jacob presses `u`. An update posted clears the count (DEV-14132).
- **The agents limit:** it doesn't count against a project's `agents`. It isn't an issue's agent, there
  is at most one per project and it runs a few minutes at most once an hour, and once each morning. DEV-13287 makes the limit
  count reviewers, not every agent, so that doesn't change it.

A later step ([the plan](proposals/lead.md#the-steps)): label and link fixes (DEV-14026).

## The lead

The answer to "what's next?" across every project (DEV-135, step 7 of [the plan](proposals/lead.md);
`src/lead.ts`, `src/runner/lead.ts`). What is true now, Home shows; which thing to do first, what can run
side by side and what should wait takes judgment, and that is the lead's: one short turn with a fresh
context, weighed against what Jacob says he is on. It isn't the `[lead]` Claude Code session that
messages workers (DEV-14988), and it never messages one.

- **Its thread** ([board.md](board.md#the-leads-thread)): one, whose first message is Jacob's focus note
  and whose replies are its answers, and what he writes to it ([below](#writing-to-the-lead)).
- **The focus note:** `issue focus "…"` sets it, `issue focus` prints it with its age, at most 500
  characters, through `Actions.setFocus`. Only Jacob writes it: `issue focus "…"` is refused from a pane
  Rex lists an agent in, from an issue's agent's or reviewer's pane, and, inside Rex, when Rex can't be
  asked. Reading it is anyone's.
- **When:** when he asks, `issue lead` or `u` in its view, refused while one runs; when he writes to it
  ([below](#writing-to-the-lead)); and each morning, unasked ([below](#the-morning-brief)).
- **Who and where:** the config's `lead` profile, else the default one ([config.md](config.md)), in a tab
  `lead` in the runner's Rex session and the config's `cwd`, with no worktree. A short run as the keeper's
  is: its last reply is posted and its tab closes; past 30 minutes, or ended any other way, nothing is
  posted and the runner says why. It is no issue's agent, so it counts against no project's `agents`.
- **What it's told,** about 6,000 tokens at most, counted by the runner: the focus note and its age; each
  project's counts, current milestone and the keeper's first line; the room for agents under each cap;
  what Home shows (Needs you, Next with where things stand, his to-dos), to leave out; what is in
  flight, ready and waiting in Todo; the backlog's titles (at most 100, a place each project in turn, a
  current milestone's first, then the newest); the log's notes, meetings and decisions of today and
  yesterday (the newest 40, not `done`); its last three answers, or once he has written to it, its thread
  with him ([below](#writing-to-the-lead)); what Jacob accepted and dropped in
  two weeks. A list cut to its cap says how many are left out, and the `issue` command that lists
  them where there is one (not his to-dos or the log). It may read more with
  `issue show` and `issue list`.
- **What it's told to do:** weigh everything against the focus note, and with none go by the current
  milestones and say so once; never repeat what Home shows; say why this before the others; read an issue
  before naming it; make up no number, tallies of its own included. Issues that can run side by side are
  one suggestion, for no more than there is room for. What already waits on what, Next says; the lead's
  part is what the board can't see, two issues that change the same code: it suggests the second behind
  the first (the need, then the move to Todo), so Jacob says yes now and it starts when the first lands.
- **What it may do:** answer in a few lines, the first standing alone, and file suggestions, three open at
  most, for any project ([Suggestions](#suggestions)). With nothing Home doesn't say, its answer is exactly
  "Nothing to add." From its pane Jacob's writing commands are refused, as from a keeper's. "Start it" from
  him is a suggestion too, which he accepts with `y`, and its brief says so.
- **Trying a change to the brief:** `issue lead --brief` prints what it would be told now and runs
  nothing; `--focus "…"` puts another focus note in place of his. Give that to an agent with a line to file
  nothing, and read what it says.

- **Where he reads it:** `L`, from anywhere, opens its view: the focus note, its answers, and its run
  while it is at it ([The lead's view](screen.md#the-leads-view), DEV-16997).

### The morning brief

Once a day the lead speaks without being asked (DEV-145, step 9 of [the plan](proposals/lead.md);
`src/lead-morning.ts`, `src/runner/lead.ts`). It is the same run as `u`, with the same limits, told it is the
morning's: what changed since yesterday that matters, what to do first today, and why.

- **When:** in the morning the keepers have (the config's `morning`, [config.md](config.md)), after them,
  so it reads their fresh updates. The first look at or after the time begins it, and when that was is a
  label on the lead's root (`morning.at`), so a machine that wakes at 09:30 for 08:00 begins at 09:30, and
  a restart doesn't begin it again. It runs once every project has today's `keeper.day` (its keeper's run
  started or was skipped) and no keeper writes there, or 20 minutes after it began, whichever is first: so
  a keeper that never ends, or a project the board wouldn't mark, holds it 20 minutes at most. "No keeper
  is writing" isn't enough by itself: at the first look none has started yet. While a run he asked for is
  at it, the morning waits for it.
- **Once a day:** the day is `lead.day` on its root, written before its tab opens. Missed (the machine
  asleep, the runner down) it runs at the next look the same day; a day that passed is skipped.
- **Not when nothing changed** since its last answer, whoever asked for it: every run's start writes
  `lead.facts`, a hash of what its brief is counted from, leaving out what moves by itself: the time,
  ages, and its own answers and open suggestions, which it makes in that run. A morning with the same
  hash, after a run that posted its answer, and with no log entry and no accept or drop newer than that
  run's start, writes only `lead.day`. The log and what Jacob ended are asked that rather than hashed,
  since their windows lose entries as the days pass. So a quiet weekend costs nothing.
- **Its answer** is posted in its thread as `kind=morning`, and its first line is on Home, above Needs you,
  until he opens the lead's view or the day ends ([Home](screen.md#the-lead-on-home)). "Nothing to add." is
  posted and never shown on Home.

### Writing to the lead

Jacob argues a point or asks something: "why not the to-dos first?" (DEV-149, step 10 of [the
plan](proposals/lead.md); `src/lead-asked.ts`, `src/runner/lead.ts`).

- **He writes** with `i` in the lead's view, in the message field a thread has (↑ for what he sent, `@` an
  issue, `ctrl+g` for `$EDITOR`; not the `/` commands, which are an issue's), or `issue lead "…"` (`-` reads
  stdin). `Actions.writeLead` posts it in the lead's thread as his, and nothing is queued. Only Jacob
  writes to it: `issue lead "…"` is refused from an agent's pane, as `issue focus "…"` is, and from a
  keeper's or the lead's own, as every writing command is.
- **A run answers it there.** The runner's look starts it (`answerLead`): a message of his newer than the
  last asked run's `lead.asked`, and than the newest answer's `answers`, with no run at it or being
  started, is due. The run is the same as `u`'s, a fresh one each time: its pane, once its tab has opened,
  is written with `lead.asked`, the ID of his newest message (not its start: a runner that stops, or a
  spawn that fails, before the tab opens leaves the message due), and its brief has the thread's last ten messages, his and its own (more, to
  hold all he wrote that has no answer), his newer than its ask left out, with each of his that has no
  answer marked "answer this" and given whole (older messages are cut to 1,200 characters). It answers that, straight, in its first line, and never with only
  "Nothing to add."; its answer carries `answers`. `u` is the same run, so it answers what he wrote too.
- **He writes while it answers:** the message is posted, and once that run ends one more follows, with
  everything he wrote since. Never two at once. Told from the thread and the root's labels alone, so a
  runner that restarts between his message and the run, or while it is starting, starts it at its first look.
- **A run that opened and ended without an answer** isn't run again by itself: the view says so under
  what he wrote, and `u`, or his next message, starts one that has it. One that never got a tab (no such
  profile, the spawn failed) is still due: the look tries it again five minutes after, each failure said
  on the top line, and the view keeps saying it is coming.
- **It still changes nothing.** "Start it" is a suggestion it files and he accepts with `y`; its brief
  says to file it and say it is there, never that it did it.
- **A morning brief answers none of it** and carries no `answers`: the run for what he wrote follows it.

## Suggestions

The keeper's checks, the lead's picks and Home's Next all end the same way: Jacob accepts or drops a
change with one key (DEV-147, step 1 of [the plan](proposals/lead.md); `src/suggestions.ts`,
`src/runner/suggestions.ts`). Home shows them in Next ([screen.md](screen.md#next), DEV-1095). The runner files its own by counting
([below](#the-runners-own-counted-rules), DEV-14023); the keeper's morning look files its own
([The project keeper](#the-project-keeper), DEV-14020).

- **What one is:** a task labelled `kind=suggestion` ([board.md](board.md#a-suggestion)), holding one
  to eight changes, one a `part.<n>` label: `assign`, `cancel`, `milestone`, `move` (with a profile when
  it goes to Todo with nobody on it), `needs` (add or drop one), `new` (an issue, in Backlog) and `todo`
  (a to-do for Jacob). `new` and `todo` stand alone. Each is the method of `Actions` its key calls.
  Its first line is written from the parts, so it can't say one thing while accepting does another;
  the rest is why, the agent's words.
- **What may be done of one,** by one rule (`judge`) when it is filed, on each look, when it is drawn
  and on `y`: each part is done already, to do, or refused and why (its issue isn't where the act needs
  it, or Jacob dropped it). Then all of it; or the rest without the refused parts, when no part still to
  do is tied to one; or none, saying why. Tied: they change the same issue; one's issue waits on the
  other's, or would by a `needs` part; one names the other's issue as the reason it is canceled; or it
  was filed `--together`. Done already is never refused, whatever column the issue is in now. A move to
  Todo is starting the issue: made once it is in Todo with someone on it or has gone on since, so
  accepting never pulls a running issue back. It goes by the profile the same suggestion's `assign` of
  that issue gives (filled in from it when left out, refused when they differ), else it is refused while
  someone else is on the issue, since it would start them instead.
- **Filing,** `issue suggest`, an agent's own command: the runner knows who asks from the pane (a
  project root's `keeper.block` is that project's keeper, the lead's thread's `lead.block` the lead:
  `suggesterPanes`). It refuses, with a reason the agent can act on: a pane that is neither, an act not
  on the list, an issue that isn't there or is in another keeper's project, a change already made, one
  Jacob dropped (with the date), an issue in Needs you already, and a fourth open suggestion from the
  same keeper (or the lead); with several parts the answer says which were left out and why, and one
  with several counts once. The same one filed again is the open one.
- **Accepting** (`issue accept`, `Actions.acceptSuggestion`) checks every part before it changes
  anything, then goes issue by issue: what it waits on, its milestone, who has it, where it goes, a move
  to Todo last (the runner may start it the next second). A move to Done asks first what `>` asks. A
  part the board refuses halfway takes with it the parts tied to it, and the rest go on; nothing
  already changed is undone. What was done and what wasn't is the answer and a reply on the suggestion.
  With everything made, it ends as accepted (its task completes); stopped halfway it stays open with
  what is left, and accepting it again makes only that. A `new` or `todo` is made with the suggestion's
  ID as its key, so once.
- **Dropping** (`issue drop`) cancels it and drops each part: one turns up refused wherever it comes
  next, alone or in another bundle. For good, but 7 days for starting an issue (`assign`, or a `move` to
  Todo, whatever the profile: dropping "assign opus" refuses "assign claude" too). `cancel` counts for
  the issue whatever the reason; `milestone`, `needs` and any other `move` for the issue and the value;
  `new` and `todo` for the title as written in that project, so a reworded one isn't caught: the briefs ask for that not
  to be tried. Its key, a hash of the parts with how many earlier ones of them no longer count, makes
  the board hand back the dropped one if the same is filed again.
- **The runner's look** ends as accepted an open one whose parts are all made (by Jacob's own keys, or
  an accept stopped before the ending), and withdraws one with a part refused and nothing left that may
  be done, saying why on it. A withdrawn one isn't a drop: it may be filed again once it stands.
- **The runner isn't held to three open,** as a keeper or the lead is: a canceled need is one suggestion an
  issue.
- **The keeper's pane, and the lead's, run only reading.** From a pane that is a project's `keeper.block`,
  or the lead's (DEV-135), Jacob's commands that change the board are refused, saying to use `issue
  suggest`; `list`, `next`, `show`, `suggestions`, `milestone list`, `focus` with nothing to set and `lead
  --brief` run. This stops a mistake, not an agent set on getting round it: both run as Jacob on his
  machine and could reach his credentials. A real wall needs agents with a board login of their own
  (DEV-141).

### The runner's own: counted rules

Three rules need no model, so the runner files them itself on each look, as `by=runner` (DEV-14023, step 3
of [the plan](proposals/lead.md#counted-with-no-model); `src/counted.ts`, `src/runner/counted.ts`):

1. **Ready, with nobody on it:** in Todo, nothing open in its way, nobody assigned and no agent, and not a
   parent with open sub-issues (they are the work, DEV-16591), nor one rule 3 suggests moving to Done. One
   whose sub-issues are done but whose branch hasn't landed, or whose Done Jacob dropped, has work of its
   own left, so it may be. In the runner's start order, and only as many as its project and repo have room
   for once the agents at work, the reviews waiting for room, the assigned issues about to start and the
   ready ones already suggested have theirs (so a reorder never suggests past the room). Accepting assigns
   the default profile. All that are new at one look are one suggestion, a part each (eight at most:
   more make another), so they don't fill Next; one that becomes ready later is a suggestion of its own.
   One whose start Jacob dropped holds no room while the drop holds (7 days).
2. **Waits on a canceled issue,** in Todo, In Progress or In Review (in Backlog it can wait): accepting
   stops it waiting on that one. One suggestion an issue, a part for each canceled need: Home draws it
   in Needs you (DEV-1095).
3. **A parent whose sub-issues are all done but is open itself** (Todo or Backlog, no agent or reviewer
   on it, not landing): accepting moves it to Done, which asks what `>` asks. Not when its own branch
   (`branchOf`: its `branch` label, else `issue-<n>`) has commits not on main, since sub-issues land on
   a parent's branch when it has one and that parent still has to land, nor when git can't tell. Git is
   asked only about such a parent, and again only when it or a sub-issue changes, or after 5 minutes; an
   open one whose branch has gained commits is withdrawn then (accepting asks only about a `branch`
   label's branch, DEV-17617). Until Jacob settles DEV-12184.

A change an open suggestion already makes, anyone's, isn't filed again, nor one Jacob dropped while the
drop holds. Each part of a `by=runner` suggestion is refused once its rule no longer holds (`heldNoLonger`,
asked by `judge`): back out of Todo, someone else assigned, waiting on something open or given open
sub-issues for rule 1; in Backlog
for rule 2; its own work in flight, or a sub-issue open again (as for any move to Done), for rule 3 (its
branch, above, is the runner's). So the
next look withdraws it and `y` doesn't make it; room isn't asked again, since it only limits how many are
filed.

## The `issue` command

Finishing is said on purpose. The brief teaches the agent `bin/issue ready "what changed"` (by
its full path, through the link to the runner's own checkout, `<state>/runner-checkout/bin/issue`,
after the runner's overrides, `BOARD_SCREEN_STATE=<dir> …`, when it has a state folder of its own): its summary is posted to the thread and the issue moves to
In Review, where the reviewer takes it ([review.md](review.md)). First its branch is rebased onto
its base: a rebase that conflicts is undone and the hand-off refused, its answer naming the files
to resolve before handing off again, with no review started and no round counted ([Rebased at
hand-off](review.md#rebased-at-hand-off), DEV-15260). After an approved landing's rebase
conflicted, the worker is told to hand off only the rebase: a hand-off with the approved commits'
commits exactly as git would rebase them lands without a review, one that differs in the conflicts
and at most a few small edits beyond them, which main's changes made necessary, gets a rebase review
of everything that differs, and anything more a full review ([After a rebase](review.md#after-a-rebase),
DEV-14231, DEV-15075). Once it is In Review it is handed off: when
what comes next fails (a landing is refused, the board doesn't take its next stage), the answer says so and that it
needn't hand off again, and Jacob is told (DEV-11390). A turn that ends without it is only a turn, and the
issue stays In Progress. `issue` needs no board secret: it finds its issue from the pane it runs in
(`$REX_BLOCK`, the issue's `rex.block`), else from its branch: `issue-<n>` names it, and any other name
(with pull requests on, one from the title) is sent along for the runner to find the issue whose `branch`
label it is, the open one when a Done one shares it (DEV-13335). It asks the runner
through the queue, then waits a few seconds to say whether the runner did it (or that it is queued,
when no runner runs).

Those are an agent's own, about its issue (DEV-1280), and the brief teaches three more (a resurrected Done issue's agent also learns `issue follow-up`, above):

- **`issue thread [--since <id>]`** prints the issue's thread as Markdown: the issue, then each
  message under who wrote it (with `hand-off` or `review: approve` where it is one), when, and its
  ID; `--since` shows only what came after that message. So an agent reads Jacob's earlier messages
  and the reviewer's verdicts, which it otherwise never sees whole.
- **`issue new "title" [--body …|--body -] [--status backlog|todo] [--needs DEV-a]`** files an
  issue in the agent's issue's team and project (and repo), labelled `from=DEV-n`, waiting on what
  `--needs` names, and noted in the original thread (`filed DEV-x: title`, labelled `kind=filed`).
  It goes to Backlog unless `--status todo`: agents propose, Jacob commits. Refused from an issue
  that's done or canceled. **A follow-up doesn't inherit its issue's milestone** (DEV-13974), and
  there is no option to give it one: whatever an agent finds would otherwise join the current
  milestone, which would never finish. Jacob pulls one in (`M`, `issue milestone set`).

- **`issue log "…" [--decision]`** adds an entry to today's daily log (DEV-12640): a note, or a
  decision with its reason, under the issue, labelled with the agent as its author and the issue's
  project. For what the board doesn't already say: hand-offs and landings are logged by the runner
  ([log.md](log.md#what-agents-log)).

- **`issue suggest <act> [DEV-n] [value…] [--and <act> …]… --why "…" [--together] [--project p]`** is
  the keeper's and the lead's, from their own pane only ([Suggestions](#suggestions)): `assign DEV-n
  [profile]`, `cancel DEV-n [reason]`, `milestone DEV-n <slug>|none`, `move DEV-n <column> [profile]`,
  `needs DEV-n +DEV-a -DEV-b`, `new "title"`, `todo "title"`; several changes joined by `--and`, at
  most eight. A profile left out is the config's default. `--project` says where the lead's `new` or
  `todo` goes, a project the board has; the keeper's go in its own project, and no other. Queued with no runner, like `log`.

All three work from the reviewer's pane too (as the reviewer). The runner answers each (and `follow-up`) in
`<state>/answers/<id>.json`, which `issue` prints and deletes; it waits up to 30 s. With no runner,
`thread` fails and `new` and `log` are queued (done when it starts).

### Jacob's commands, on any issue

`issue` also does what Jacob does on the board (DEV-334), for the lead, a Claude Code session helping
him, or an agent: hand-written calls to `@vercel/board` got the details wrong (an issue moved to Done
by its label alone, its task never completed, so what waited on it stayed blocked). Each change goes
through the screen's own `Actions` (`src/actions.ts`), so it is the same change as the key.

Each command has a block below, in name order: how it's written, then what of the screen's it is, a
sentence a line (a long sentence goes on to a new line after its semicolons).

Each takes `--json` (`{"ok": true, "text": …}`, with the issues where it reads them, or `{"ok":
false, "error": …}`). A refusal goes to stderr with exit 1, a usage error exit 2. What touches an
agent (a message, a start, Done's clear-up) waits in the queue for the runner, which `issue` says
when none runs. `accept`, `answer`, `move`, `reply`, `send`, `assign`, `resurrect` and `list --waiting` list the agents' panes first, as
the screen does every second, and refuse rather than guess when Rex doesn't answer.

These read and write the board as Jacob, with the screen's credentials: `bin/issue` finds them as
`bin/board-screen` does (`bin/board-env`: `~/.config/vb/settings`, or `VB_SETTINGS`, and its callers
file), unless `BOARD_URL` and `BOARD_TOKEN` are set. The agents' commands above need neither. `issue
new` is the agent's in an issue's agent's or reviewer's pane, or in an issue's worktree on
`issue-<n>` or a branch that is an issue's `branch` label (DEV-13335), and Jacob's anywhere else, such as
a feature branch of his own checkout.

#### `issue accept`

`issue accept DEV-n [--yes]`

`y` on a suggestion in Home's Next (DEV-1095): its changes, each as its own key makes it ([Suggestions](#suggestions));
a move to Done in it asks what `issue move` asks first, and `--yes` answers that yes; stopped halfway, exit 1 and what was done and what wasn't.

#### `issue answer`

`issue answer DEV-n yes|no [--yes]`

`enter` on a question about Linear in Needs you (DEV-14909): yes does what it asks, no only clears it ([linear.md](linear.md#the-look));
a yes to Done asks what `issue move` into Done asks (a repo the config doesn't have included), and `--yes` answers that yes too, dropping those needs; without yes or no it says the question.

#### `issue assign`

`issue assign DEV-n [--profile p]`

`A` (the config's default profile when none is named).

#### `issue cancel`

`issue cancel DEV-n [--reason …]`

(no key yet): its task is canceled; what waits on it keeps waiting; the runner closes its tab.
Refused for a parent with open sub-issues, as Done is: they'd still start, and land on its kept branch.

#### `issue cost`

`issue cost [--project p] [--since 2026-12-01] [--by day|month]`

(no key: what the thread's header, its landing's line and Home show, as a table): a row an issue, its worker's, its review's and the whole, a row a project's keeper, and the total, each allowance apart; with `--by`, a row a day or a month (DEV-16807, [work.md](work.md#spend-on-the-board)).
Only reads, the transcripts on disk, not the board's: an estimate, and it says so.

#### `issue drop`

`issue drop DEV-n`

`x` on a suggestion in Home's Next (DEV-1095): it ends as dropped, and none of its changes is suggested again: for good, or 7 days for starting an issue.

#### `issue edit`

`issue edit DEV-n [--title …] [--body …|-] [--project p|none] [--repo r|none] [--parent DEV-n|none] [--linear ENG-482]`

(no key yet); a done or canceled parent is refused, as `C` refuses one; `--linear` ties it to a Linear issue by hand, as an import would ([linear.md](linear.md#by-hand)).

#### `issue focus`

`issue focus ["what you're on"|-]`

`e` in the lead's view (DEV-16997): Jacob's focus note, which the lead weighs everything against ([The lead](#the-lead)), at most 500 characters; with nothing after it, prints it and its age.
Jacob's only: refused from any agent's pane.

#### `issue keeper`

`issue keeper <project>`

`u`: the keeper writes the project's update now ([The project keeper](#the-project-keeper)).

#### `issue lead`

`issue lead ["what you ask" | -] [--brief [--focus "…"]]`

`u` in the lead's view (DEV-16997): the lead says what's next across the projects, in its own thread ([The lead](#the-lead));
with words, `i` there (DEV-149): posts them in that thread, where the lead answers them ([Writing to the lead](#writing-to-the-lead)), from a shell of his, never an agent's pane;
`--brief` prints what it would be told now and runs nothing, with `--focus` as the focus note in place of his.

#### `issue linear`

`issue linear ENG-482|<link>|<branch> [--team DEV] [--project p] [--parent DEV-n] [--status backlog|todo] [--with-subs] [--yes]`

`I` (DEV-13114): imports one Linear issue into Backlog, or shows the one it made already; `--yes` makes a follow-up of a Done or canceled import ([linear.md](linear.md)).
Jacob's only: agents' briefs don't name it.

#### `issue list`

`issue list [--status todo,review] [--project p] [--milestone slug|none] [--team DEV] [--waiting] [--all]`

The board and its filter row (open issues unless `--status` or `--all`);
`--waiting` is Home's Needs you: a Done issue's unread answer, a refused clear-up, an agent's question in its tab (it says so when Rex can't be asked), a to-do of Jacob's an issue waits on (the issue's row, `← your to-do DEV-n: …`) and a suggestion to drop a canceled need (`← waits on canceled DEV-n: issue accept DEV-m drops it`, DEV-1095) included.

#### `issue milestone edit`

`issue milestone edit <slug> [--project p] [--name "…"] [--done-when "…"] [--target date|none] [--after <slug>|first]`

(no key): renaming keeps the slug, so its issues keep it; `--project` when two projects have the slug.

#### `issue milestone linear`

`issue milestone linear <project>`

(no key): the milestones of the Linear projects the config's `linear.projects` maps to the project, without their issues: each made where it's missing, in Linear's order; again, Linear's names, "done when" lines, dates and order ([Milestones from Linear](linear.md#milestones-from-linear)).

#### `issue milestone list`

`issue milestone list [--project p]`

The project view's milestone line: each project's milestones in order, with progress, the current one marked, and what makes each finished.

#### `issue milestone new`

`issue milestone new <project> "name" [--done-when "…"] [--target 2026-12-20] [--after <slug>|first]`

(no key): a milestone in the project's thread, its slug made from the name (`work-laptop`), last unless `--after` places it ([Milestones](screen.md#milestones)).

#### `issue milestone set`

`issue milestone set DEV-n <slug>|none`

`M`; a to-do of Jacob's too (by its key), which then counts toward the milestone.

#### `issue move`

`issue move DEV-n <status> [--yes]`

`< >` and `/move`: into Done it asks what the screen asks (it still waits on others, its branch has commits not on main) and `--yes` answers yes, dropping those needs;
then the runner completes its task and clears up.

#### `issue needs`

`issue needs DEV-n +DEV-a -DEV-b`

`B`; a canceled blocker is refused, as B never offers one.

#### `issue new`

`issue new "title" [--body …|-] [--status backlog|todo] [--project p] [--milestone slug] [--team DEV] [--parent DEV-n] [--repo r] [--needs DEV-a,DEV-b]`

`c` (`C` with `--parent`); Backlog unless `--status todo`; `--milestone` names one of its project's (or its parent's project's).

#### `issue next`

`issue next [--project p]`

Todo with nothing open it waits on and no agent yet, in the order the runner starts them: the current milestone's first, then oldest first ([Start order](#start-order)). A parent with open sub-issues and nobody on it is left out: they are the work (DEV-14023).

#### `issue pr`

`issue pr DEV-n [DEV-m …]`

`O` on a parked issue (`pr.open=manual`, DEV-17906), several at once: its agent comes back to write the description, then it's rebased onto the latest main, tested and checked before its draft opens ([Parked](review.md#parked-approved-its-pr-opened-later)). One that isn't parked is said and left.

#### `issue reply`

`issue reply DEV-n "text"|- [--changes]`

Writing in its thread, as Jacob: posted, then sent to its agent if it runs (what its @mentions name, and "Jacob writes:" before a leading `/`, as the screen sends it), or bringing back a Done issue's;
`--changes` is `x`.

#### `issue resurrect`

`issue resurrect DEV-n`

`r` on a stopped agent; one that runs is left as it is (the screen would bring its tab into view).

#### `issue send`

`issue send DEV-n "/model opus"`

An agent's own `/command`: typed into its pane by the runner, never posted.
Only a `/command`: words are `issue reply`, which is posted and checked to arrive.

#### `issue show`

`issue show DEV-n`

The thread, with where it is, what it waits on and blocks, its sub-issues and labels.

#### `issue suggestions`

`issue suggestions [--project p] [--ended]`

Home's Next, whole (DEV-1095): the open suggestions, the runner's first, then the lead's, then the keepers', oldest first in each, with what accepting would leave out or why it can't be done;
`--ended` the ended ones, with how and when.
