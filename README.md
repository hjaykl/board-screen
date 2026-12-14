# board-screen

A terminal screen over Jacob's Vercel Board: projects, issues, their threads, and the coding agents
working on them. The design is the `board-design` skill in the dotfiles; this is its first working
slice.

```sh
bin/board-screen          # the screen, as the settings' `me` (jacob)
bun test                  # the model and the frames, no network
npm run check             # types
```

`bun test` never reaches your own state, config, history, worktrees, board or Rex: test/preload.ts
points them all at a temporary folder (and fakes `rex` and `hunk-open` so a stray call fails), and
under test a default folder throws (src/guard.ts) rather than reaching the runner's queue.

`bin/board-screen` finds the board as `vb-as` does: the address in `~/.config/vb/settings`, the
caller's secret in `~/.config/vb/callers.env` (`BOARD_CALLER=<name>` picks another caller). It runs
the project's own Bun (`node_modules/.bin/bun`), so nothing is installed globally.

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

A repo's entry is its folder, or `{ "path": "~/Dev/x", "worktreeSetup": "uv sync" }` for a repo
that can't carry its own setup script (below).

`reviewer` is the profile that reviews (`R`); left out, a profile named `reviewer`, else
`defaultProfile`. Make it another model or harness than the workers', for a second opinion. `R`'s
note names what it runs (`asked reviewer (claude · opus) to review DEV-445`) and says when that is
the issue's worker's own harness and model (its own profile, or both name the same model or none).
When only one names a model, the other's is its harness's default, which the screen can't know, so it
doesn't say: `claude` and `claude · opus` aren't flagged, though with Claude Code defaulting to Opus
they're the same.

Only the channels named as teams are read or written. Never name `work`: the dispatcher acts on
its tasks.

### A new worktree's setup

Each issue's agent works in its own worktree, and a new worktree has no packages. A repo says how
to set one up in `.board/worktree-setup` (committed, so it travels with the repo): it runs in the
new worktree, with `BOARD_REPO` (the main checkout) and `BOARD_BRANCH` set, after the worktree is
made and before the agent (or reviewer) starts. A repo without one can name a shell command as
`worktreeSetup` on its entry in `repos`; with neither, nothing runs. Its output goes to
`<state>/worktrees/<repo>/<branch>.log`. If it fails, the agent doesn't start and the issue's
thread says why, with the log's last lines; starting it again runs the setup again. board-screen's
own links the main checkout's `node_modules` (falling back to `npm ci`).

## On the board

| Thing | Is |
| --- | --- |
| a team | a channel in the config |
| an issue | a task in a team's channel; its first line is the title, the rest the description |
| its column | label `status`: backlog, todo, progress, review, done (a canceled task is canceled, a completed one done) |
| what it waits for | its task's needs (`vb tasks needs`): the card's `⊘ DEV-12` (or `⊘ 2`, how many) while any hasn't completed; `B` changes them |
| done | its task completed, so what needs it turns ready. Final: the board can't reopen a completed task, so more work is a follow-up issue, and In Review is the last column an issue moves back out of |
| a project | a thread labelled `kind=project` and `project=<slug>`; first line its name, the rest its description; its latest reply is the update Home and its view show; label `branch=<name>` its branch |
| an issue's project | label `project=<slug>` |
| a sub-issue | label `parent=<id>` (`DEV-90` works too); it takes its parent's project, repo (where its agent works, lands and is diffed) and Rex session when it has none of its own |
| where its agent works | label `repo=<name>`, a folder from `repos`; else `cwd` |
| its assignee | label `agent=<profile>` (`A`); its agent once started, `rex.block=<pane>`; `start=failed` when its last start failed |
| its agent's conversation | label `resume`: the command that resumes it (`["claude","--resume","<id>"]`, plus the model and effort it ran with), copied from Rex's resume record while its pane is open; `sent.upto`: the board ID of the last of Jacob's replies it was sent |
| its branch | label `branch=issue-<n>`, checked out in the agent's worktree |
| Jacob's move | labels `waiting=you` and `waiting.at` (set when an agent's turn ends; cleared when he writes or moves it to done) |
| its agent's open turn | label `turn.at`: when it started (a message, a start, or the agent working on its own); gone once its reply is posted |
| whether that turn asked Jacob something | label `asked=yes\|no`, written when the turn ends (a question mark in the reply's last paragraph) |
| its agent is stuck | labels `stuck=working\|blocked\|stopped\|gone`, `stuck.at` (when the runner judged it so), `stuck.msg` (a question waiting in its tab); gone once it moves on (Stuck agents) |
| an agent's reply | a reply labelled `author=<profile>` (posted by the runner as Jacob: the `agent` caller may only post in `work`), with the turn as its idempotency key |
| its agent's handoff | a reply labelled `author=<profile>` and `kind=summary` (`issue ready`), shown as the event `◑ claude: ready for review` (Events in the thread) |
| its review | labels `review=agent\|you\|team` (who has it, the card's mark; `handoff` while it waits to land, every stage off), `reviewer=<profile>`, `review.round`; while the reviewer works `review.block` and `review.at`; `review.fix` while the worker answers findings; `review.asked` when Jacob asked for it (`R`) |
| a review's verdict | a reply labelled `author=<reviewer profile>`, `kind=review`, `verdict=approve\|changes\|unclear`, `round`, `to=worker\|you` (where it sent the issue) |
| its approval | Jacob's reply `Approved.` labelled `kind=approval`, `by=jacob`; while the runner lands it, labels `merge=running` and `merge.at`; then a reply labelled `author=runner`, `kind=merged`, `by=jacob\|<reviewer profile>\|none`, `into`, `commits`, `already=yes`, `pushed=yes` (or `kind=merge-failed`, `why=<the error>`) |
| a project's settings | labels on its root: `review.agent`, `review.you`, `review.team`, `push`, `test`, `agents` (Project settings) |

## Events in the thread

Jacob's approval, a reviewer's verdict, a landing (or a failed one) and a hand-off (`issue ready`)
are events, not messages: one line each in its own colour, rendered by the reply's `kind`, not by who
posted it (`src/events.ts`). Their longer text is folded under the line (`▸ findings: …`); `{ }`
focus one and `enter` opens or folds it.

| Line | Kind | Colour |
|---|---|---|
| `✓ you approved · merged into main (3 commits) · 20:05` | an approval followed by its landing: one line | success |
| `✓ you approved · 20:01` | an approval on its own (still landing, or it didn't) | success |
| `✓ claude approved (review 2) · 20:01`, findings folded | `review`, `verdict=approve` | success |
| `✕ claude asked for changes (review 1) · sent to the worker`, findings folded | `review`, `verdict=changes` | warning |
| `◑ claude: ready for review`, the summary folded | `summary` | accent |
| `✕ didn't merge: <why>`, the details folded | `merge-failed` | error |

Replies from before the labels: an unlabelled `Approved.` stays a message; a landing without `into`
shows its first line; a failed one without `why` takes it from its text.

A card in In Review shows the reviewer's latest verdict beside its mark: `● you ✓ claude`, or on a
later round `● you ✕ claude 2/2`. Not once the worker has handed off again (a new review is due), and
never over something live (a question in a tab, merging, stuck, a review running).

## Starting work

Backlog is for discussing and refining: nothing in it starts or moves by itself. Todo is committed.

- **`A` assigns, it doesn't start.** It sets the issue's profile (`agent=claude`, `opus`, `pi`). In
  Backlog that's a plan; in Todo the runner starts the agent once nothing blocks it. Moving an
  assigned issue into Todo does the same. (On an issue further on, In Progress or In Review, `A`
  starts its agent at once, as before: for one whose tab is gone, or another harness.)
- **The runner starts** an issue that is in Todo, assigned, has no agent yet (none whose pane is
  open) and nothing open it waits on, on every look, so it starts as soon as its last blocker
  completes. It moves it to In Progress.
- **A few at a time:** at most `agents` (a project setting, default 3) agents at work per project
  (In Progress with a live pane, or still starting: it stays in Todo until its worktree is set up
  and its tab open; a sub-issue counts with its parent's project, an issue with none
  with its team). The rest wait in Todo, oldest first, and start as others hand off.
- **The status line says** what happens when an issue is moved or assigned: `→ Todo: claude starts
  now`, `→ Todo: ⊘ waits for DEV-106; then claude starts`, `claude starts when one of
  board-screen's 3 agents finishes`, or `claude is assigned; it starts once DEV-12 is in Todo`.
- **A canceled blocker never completes**, so what waits on it never starts; the status line names
  it (`B` removes it).
- **A start that fails** (its worktree's setup, a missing profile) is marked `start=failed` and not
  tried again by itself: `A` or moving it to Todo again clears that.
- **The brief carries what its blockers did**, since the code changed after the issue was written:
  each completed blocker's final summary (its hand-off, else its agent's last reply) and its
  commits (what its landing put on main, else what its branch has that main hasn't).

The rule, the status line's words and the brief are `src/starting.ts` (`test/starting.test.ts`).

## Agents

The runner starts one (above) through the dotfiles' Rex tooling (`rex do agent_spawn`), briefed with
the issue and its thread. It is a background tab named after the issue (`DEV-221`) in a Rex session named after
the issue's project (`board-screen`; a sub-issue with no project of its own takes its parent's), or
its team (`dev`) when it has none; the screen finds that session or makes it, and keeps its own.

When the issue's folder is a git repo, the agent gets its own worktree on the branch `issue-<n>`
(`src/worktrees.ts`, plain `git worktree`), so several agents can work on one repo at once. It goes
in `~/Dev/.worktrees/<repo>/<branch>` (`$WT_ROOT` moves it), the dotfiles' `wt` layout, so `wt open`
still opens one by hand; the screen never calls `wt`. A sub-issue's branch starts from its parent's
when that exists, any other from the repo checkout's HEAD; starting again reuses the worktree, and
so does a branch already checked out elsewhere.

Moving an issue to done clears up after its agent: that one tab closes (never the session) and the
worktree is removed; the branch stays. A worktree with uncommitted changes stays, with its tab, and
the screen says so. The screen asks first when the issue still waits on others (`DEV-15 still
waits on DEV-12: Done anyway?`) or its branch has commits that aren't on main (`issue-176 has 2
commits not on main: Done anyway?`), so nothing is dropped silently and work isn't left on a branch
nobody looks at. Only `y` moves it: it drops what the issue waits on, says which in its thread, and
clears up. Merging is approval's (below).

Messages written in the thread go to the board, and then to the agent, one at a time per agent
along with the runner's own (review findings, a merge error, /commands): pasted into its prompt once
nobody is typing there (the dotfiles' `cli.lua send`, up to 10 minutes), then looked for in its
transcript (Claude Code) or its emptied prompt box (pi). One that doesn't arrive closes its turn
again, and the thread says "Couldn't deliver your message: <why>"; nothing left in the prompt is
pressed or cleared, since it may be Jacob's own typing (DEV-832).
While an agent works, its steps show under the thread (read from its session file, never stored);
when its turn ends, its last reply (`rex/answer.lua`) is posted to the thread and the issue waits for Jacob.
`gt` brings the agent's tab into view: its full TUI is always there.

### A stopped agent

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

### Writing to a Done issue

Done's clear-up closes the agent's tab and removes its worktree, but keeps its conversation
(label `resume`). Writing in a Done issue's thread brings that agent back, with no question: its
state line says so before Jacob writes (`✓ done · writing brings claude back (it stays Done)`), and
so does the status line while he types. It comes back as a resurrect does, in a worktree on the
issue's branch (made again; the branch stays after Done), or in the repo's main checkout when the
branch is gone, and its first message says the issue is Done and merged (or how many commits never
reached main), where it is, and what Jacob wrote. A Done issue with no conversation to resume only
takes the reply. What he writes while it's coming back (its worktree's setup can take minutes) opens
no second tab: the runner sends it to the agent once its pane is listed. The issue is labelled
`back`, so when the agent answers, the issue comes to Home's Needs you, though it stays Done.

The issue stays Done. When the agent's work needs another landing it runs `issue follow-up "what's
left"`: the board can't reopen a completed task, so the runner opens a follow-up issue In Progress
(label `follows=<id>`, its text saying which issue it follows), on the Done issue's branch while
that's there, else its own in a new worktree, and moves the agent onto it (its `rex.block`, `resume`
and open turn). The command tells the agent where to work; it hands off from there with `issue
ready`, through review as usual. The Done issue's thread says `Follow-up: DEV-n`, and it's labelled
`followed=<id>`, so writing to it again posts only (`claude carries on in DEV-n: write there`).

The brought-back agent's tab (and a worktree made again for it) stays after it answers, since Jacob
may write again; a follow-up's Done clears them up. Closing the tab by hand is fine: writing brings
it back again.

### Stuck agents

An agent that stops making progress comes to Jacob by itself, with the reason, rather than him
noticing by looking. The runner judges it on every look, so it happens with the screen closed, and
keeps the reason on the issue (`stuck`, `stuck.at`), so it survives restarts:

| Reason | When | Needs-you row · card |
| --- | --- | --- |
| `working` | its turn has run longer than the project's `working.limit` (default 60 min) | `working 75 min` · `⚠ working 75m` |
| `blocked` | it has waited at a prompt in its tab (Rex's blocked state) for over 5 min | `waits in its tab: trust this folder` · `⚠ trust this folder` |
| `stopped` | In Progress, its turn ended over 30 min ago without `issue ready` and without asking anything | `stopped without handing off` · `⚠ no hand-off` |
| `gone` | In Progress and its tab has been gone for over 2 min | `tab gone · write to resurrect · A re-assign` · `✕ tab gone` |

Each is a Needs-you row on Home (`enter` opens the thread), and the reason is the card's mark. It
clears when the agent moves on: its turn ends, Jacob writes to it (a new turn), it's answered in
its tab, it's resurrected, it hands off, or the issue leaves In Progress. A turn that ended before
the runner kept `asked` isn't judged `stopped`. The rules are `src/stuck.ts` (`test/stuck.test.ts`).

Finishing is said on purpose. The brief teaches the agent `bin/issue ready "what changed"` (by
its full path, through the link to the runner's own checkout, `<state>/runner-checkout/bin/issue`): its summary is posted to the thread and the issue moves to
In Review, where the reviewer takes it (below). A turn that ends without it is only a turn, and the
issue stays In Progress. `issue` needs no board secret: it finds its issue from the pane it runs in
(`$REX_BLOCK`, the issue's `rex.block`), else from its branch `issue-<n>`, and asks the runner
through the queue, then waits a few seconds to say whether the runner did it (or that it is queued,
when no runner runs).

That command is an agent's only way to the board (DEV-1280), and the brief teaches two more:

- **`issue thread [--since <id>]`** prints the issue's thread as Markdown: the issue, then each
  message under who wrote it (with `hand-off` or `review: approve` where it is one), when, and its
  ID; `--since` shows only what came after that message. So an agent reads Jacob's earlier messages
  and the reviewer's verdicts, which it otherwise never sees whole.
- **`issue new "title" [--body …|--body -] [--status backlog|todo] [--needs DEV-a]`** files an
  issue in the agent's issue's team and project (and repo), labelled `from=DEV-n`, waiting on what
  `--needs` names, and noted in the original thread (`filed DEV-x: title`, labelled `kind=filed`).
  It goes to Backlog unless `--status todo`: agents propose, Jacob commits. Refused from an issue
  that's done or canceled.

Both work from the reviewer's pane too (as the reviewer). The runner answers each in
`<state>/answers/<id>.json`, which `issue` prints and deletes; it waits up to 30 s. With no runner,
`thread` fails and `new` is queued (filed when it starts).

## Agent review

When an agent hands off (`issue ready`), or on `R` on an issue (or `/review` in its thread) at any
time, the `reviewer` profile starts in a background tab (`DEV-182 review`) in the issue's worktree,
with a fresh context: the issue, what Jacob said in its thread (not the worker's replies or
summary), the branch and its base for `git diff`, and an ask to run the tests. It gives findings
only, never edits, and ends with `VERDICT: approve` or `VERDICT: changes` and its findings. The
issue sits in In Review, marked `reviewing`, with the reviewer's steps live under the thread; the
end of the worker's turn doesn't make it Jacob's while the reviewer has it.

When its turn ends the runner posts the verdict (its steps aren't kept), closes the reviewer's tab,
and then:

- **changes, review 1:** the findings go to the worker and the issue goes back to In Progress; the
  worker fixes them and hands off again with `issue ready`, which is review 2, told the last
  findings and the worker's summary;
- **approved, changes at review 2, or no clear verdict:** it comes to Jacob (`● you`, In Review,
  `review=you`): his review, below.

An approval with anything under its verdict line (what the reviewer checked, a non-blocking
finding) also goes to the worker, as information: "approved, with a note", told not to commit and
to file what deserves its own work with `issue new`. The runner opens the worker's turn for it, so
its answer isn't taken for Jacob asking for changes, and a landing waits for that turn to end.

Findings that can't reach the worker (its tab is gone), and a reviewer that can't start, leave it
with Jacob too. Moving the issue to done closes a reviewer still at work.

## Stages

A hand-off goes through the project's review stages in order: **agent** (the reviewer, above),
**you** (Jacob's review, below), **team** (the pull request, DEV-188). Each is on or off per project
(labels on its root, below; agent and you are on unless turned off, team is off unless turned on).
A stage that's off is skipped, and the card's mark says who has the issue (`⠹ reviewing` or
`◇ reviewer`, `● you`, `◇ team`):

- agent review off: a hand-off is Jacob's review straight away;
- your review off: the reviewer's approval goes on to the team, or, with no team stage, lands it
  (the thread says `Approved by the reviewer (your review is off) and merged`);
- all off: a hand-off lands and goes straight to Done (`Not reviewed … and merged`); with only the
  team on, it goes straight to the team.

Landing without Jacob waits while the worker is still in a turn (the one it handed off in), so its
reply is posted before Done closes its tab and nothing is committed while the branch lands
(`review=handoff`, `◌ to merge`); it lands when that turn ends, or when its tab closes.

Only an approval moves past the reviewer: changes after its last round, no clear verdict, or a
reviewer that can't start still come to Jacob, as does a landing that fails for reasons that aren't
the worker's. So does a review he asked for with `R`, whatever its verdict, its fix round included (the
worker's next hand-off goes back to the reviewer even where agent review is off). `R` works whether agent
review is on or not.

## Your review

An issue in Jacob's review is a Needs-you row on Home: the reviewer's verdict (`✓ pi approved`,
`✕ pi: changes`), the diff's size (`+120 −3 · 4 files`, `git diff --shortstat` from where its branch
started) and, under it, the first line of the worker's summary. Then:

- `gd` opens the diff in Hunk (`hunk-open diff <base>...<branch>`, the "hunk" tab of the screen's
  Rex session). Its notes go to the issue's agent: the screen sets `HUNK_AGENT` to its pane, and the
  dotfiles' `hunk-open` and agent-send send to it (the dotfiles' `issue-184` branch until it's
  merged; with an older `hunk-open`, or no running agent, they go to the session's listener and the
  screen says so). When the agent starts on them the runner moves the issue back to In Progress, as it does
  for anything typed in the agent's tab while Jacob has the review.
- Writing in the thread asks the worker something: the message goes to it (told it's a question, not
  a request for changes) and its answer comes back to the thread, while the issue stays In Review,
  waiting for Jacob (DEV-830).
- `x` requests changes: it opens the message field for what to change (or `/changes <what>`), and
  sending it moves the issue back to In Progress, the message to the same agent, its context intact.
  Its next `issue ready` goes through agent review again. Hunk notes (`gd`) count as asking for
  changes too.

The thread's review line says so: `a approve · x request changes · gd diff · write to ask`.
- `a` approves (the thread shows `✓ you approved`, and once it lands `✓ you approved · merged into
  main (3 commits)`). Where the project has no team stage, approving is
  the merge: the runner rebases the branch onto main (a sub-issue's onto its parent's branch, the base
  its review and diff used, so the parent's unreviewed work never rides along) in the issue's worktree, runs the project's
  tests there, fast-forwards main (and the main checkout with it), and pushes first when the project
  says so. Then the issue goes to Done, which clears up as usual. It runs in the background, one at a
  time per repo, with the issue marked `⠹ merging`. If anything fails, nothing lands:
  - the rebase conflicts (undone), the tests fail (the branch stays rebased), or the worktree has
    uncommitted changes: back to In Progress, the error and the output's tail to the same agent and
    in the thread;
  - anything else (main moved during the tests, the main checkout has changes to files that land, a
    refused push): it stays in Jacob's review with the error in the thread; approve again once sorted.

  Where the team stage is on, `a` hands it to the team instead (`review=team`, `◇ team`, out of
  Needs you); the pull request is DEV-188's.

`>` still moves an issue to Done without merging (asking first when its branch has unmerged
commits).

### Project settings

Labels on a project's root (`vb label <root> review.team=pr` and so on):

| Label | Means |
| --- | --- |
| `review.agent` | agent review (the reviewer after each hand-off): `off`/`false` turns it off (on when unset) |
| `review.you` | Jacob's review: `off`/`false` turns it off (on when unset), so the reviewer's approval goes on without him |
| `review.team` | the team stage: anything but `off`/`false` turns it on, so approving goes to the team rather than merging (off when unset) |
| `branch=<name>` | the project's branch, shown in its view (unset: `main`). Only shown so far: issues still land on their repo's main branch |
| `push=true` | a landing on main pushes it to `origin` first (so a refused push lands nothing); a sub-issue lands on its parent's branch, which stays local |
| `agents=<n>` | how many agents may be at work in the project at once (default 3); the rest wait in Todo, oldest first |
| `working.limit=<minutes>` | how long an agent's turn may run before it counts as stuck (default 60) |
| `test=<command>` | the tests a landing runs (`sh -c`, in the worktree); `none` for none. Unset: the repo's `package.json` test script (installing its packages first in a fresh worktree), else `make test`, else no tests, which the thread says |

## The runner

Everything that should happen with the screen closed is the runner's (`src/runner.ts`): noticing a
turn ended, posting the reply, `waiting=you`, judging agents stuck, starting agents, sending them messages and commands,
handing an issue to review when its agent runs `issue ready` (to the project's first stage that's on), running the reviewer, landing an
approved issue, and, at done, completing the issue's task and clearing up. The screen is only the view: once a second it lists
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
  `<state>/start.log`.
- **A runner whose tab is closed** gets SIGHUP, and Rex kills it within seconds, so it releases the
  lock and leaves a detached `issue runner start --wait` behind, which starts its replacement in a
  new tab of `board` (the session too, if that was closed). A runner that outlives its pane notices
  on its next look (DEV-449) and starts the replacement itself. Closing the tab is a restart, not a
  stop; `ctrl+c` in it (INT) and `issue runner restart` (TERM) stop it without one.
- **The screen**, when it finds none, as before; the top line says `◌ runner starting` or `down`
  until one runs, and the runner's errors show in the screen too. Home's header says
  `runner up 2h` while it runs.

**Restarted after a crash.** The tab runs the runner under a small supervisor (`src/supervise.ts`),
which starts it again when it exits with an error: after 2 s, then 10 s, then 60 s (the wait grows
along a run of crashes each within 5 minutes of the last, so one that crashes every few minutes waits
60 s from its third; 5 quiet minutes start it at 2 s again). Three crashes within 5 minutes and it
stops trying: the tab says why, Needs you says `runner failing: <error> · gr
restarts`, and nothing starts it again by itself (not the screen, not Rex's config) until `gr` or
`issue runner restart`, so a crash loop can't spam the board. A clean exit (stopped by hand, a
restart, its tab closed, another runner holding the lock) ends the supervisor with it.

**Its own checkout.** It runs from `<state>/runner-checkout`, a link to one of two detached git
worktrees of the repo (`<state>/runner/a`, `<state>/runner/b`), pinned to the last version known
good, never from the main checkout: a merge, or work in progress there, can't change what it runs.
The first start makes it at `main`. Each gets its packages from the repo's `.board/worktree-setup`
(the main checkout's `node_modules` linked when the lockfile is the same, else `npm ci`).

**Onto new code after a merge.** Every 30 s it looks at `main`. When `main` has moved past what it
runs and the change touches what the runner loads (`src/`, `bin/`, `rex/`, the package files; not
the screen alone: `src/ui/`, `src/main.tsx`, `src/watch.ts`; `src/update.ts` has the rule, and a test
walks the runner's imports to keep it true), it waits for an idle moment (no merge, start or reply in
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
   tried again: the next one on `main` is, and `issue runner restart` forgets the failure.

A runner started by hand from another checkout (`bin/board-screen src/runner-main.ts`) doesn't move
itself. `issue runner restart` (`gr`) restarts it from the pinned checkout, as it is.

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
commits to it. One in Todo and assigned starts once nothing it waits on is open (Starting work).

A turn lives on the board (label `turn.at`) and its reply is posted with the turn as idempotency
key, so a restarted runner posts the replies of turns that ended while it was down, and never one
twice. A turn the agent started and finished on its own (typed into its tab) while the runner was
down is the one thing missed.

State, in `$XDG_STATE_HOME/board-screen` (`$BOARD_SCREEN_STATE` moves it):

```
queue/*.json     what the screen (or an agent's `issue ready|thread|new`) asked, oldest first; deleted once done
answers/*.json   the runner's answer to an agent's `issue thread` or `issue new`; `issue` prints and deletes it
runner.lock      the running runner's process id
runner.json      its heartbeat and latest error
runner.starting  when a starter last started one (a 20 s claim)
runner.down.json its supervisor gave up after three crashes: the last error (Needs you; gr clears it)
runner.update.json  its move to a new version: trying, passed, or failed and why (Needs you)
runner.trial-error.json  why a new version on trial crashed, for the old one to report
runner-checkout  the link to the runner's own checkout; runner/a, runner/b the two worktrees
start.log        what `issue runner start --wait` said, started by Rex's config or a closed tab
```

## Keys

| Where | Keys |
| --- | --- |
| anywhere | `b` board · `gh` home · `/` search · `?` keys · `esc` back · `q` back, or quit at Home · `ctrl+c` quit |
| home | `j/k` · `enter` open · `c` new issue · on a Needs-you row, the issue keys (`a`, `gd`, `gt`) |
| a project | its view: its description and branch, its latest update (the keeper's) and its age, then its board with the board's keys |
| board | `h/j/k/l` · `gg/G` · `enter` the thread · `[` `]` its tabs: Board, Backlog · `/` search, `esc` drops it · `f` filter by team, project, repo · `s` the stacked split · `tab` between its panes · `c` new issue (in the backlog tab, a backlog issue) · `zo` `zc` `za` open, close or toggle a parent's sub-issues · `zR` all open · `zM` all closed |
| an issue | `y` copy its key and title · `A` assign an agent (it starts in Todo, once nothing blocks it) · `R` ask the reviewer · `B` what it waits on · `C` a new sub-issue of it · `<` `>` move a column (never out of Done) · `a` approve a review (merges) · `gd` its diff in Hunk · `gt` the agent's tab |
| thread | `i` write (in your review, a question: it stays there) · `x` request changes (back to In Progress) · `enter` send · `shift+enter`, `alt+enter` or `ctrl+j` a new line · `ctrl+g` `$EDITOR` · `[` `]` previous or next issue · `r` walks its Part of / Sub-issues / Blocked by / Blocks lines, `enter` opens one · `{` `}` focus the previous or next message, `y` copies it (the newest when none is focused) |
| writing | `↑` `↓` earlier messages · `@` an issue or agent · `/` a command · `tab` or `enter` takes a suggestion · `esc` closes the list |

## Copying

Drag over text with the mouse and it is copied when you let go, as in Claude Code: no key to press.
The selection stays highlighted (until the next click or `esc`) and the bottom line says
`copied 3 lines` for a moment. `y` does the same from the keyboard: the issue on a board or a
Needs-you row (`DEV-12 Its title`), or in a thread the focused message (`{` `}`), else the newest.

What is copied is the text, not the screen (`src/ui/copy.ts`, `test/copy.test.tsx`):

- no padding to the pane's width, no trailing spaces, and none of the screen's chrome: gutters,
  card marks, column heads, the filter row, the state line, the top line's counts, the bottom line. These are drawn
  with `selectable={false}`, so a drag can't start on them either: it starts on text.
- a message that wrapped comes out as its own lines; a title cut to fit (`histo…`) comes out whole
  when all of it is selected.
- thread messages that the selection covers whole come out as their Markdown source, each under who
  wrote it, a blank line between them; part of a message copies the words as shown.
- the pieces come in the screen's order of things, not of rows: across the board's columns, one
  card after another.

The text goes to the clipboard twice over: OSC 52 to the terminal, and `pbcopy` on macOS, since Rex
doesn't pass OSC 52 on to the macOS clipboard.

## Sub-issues

A sub-issue is an issue labelled `parent=<id>`. On the board its parent is one card, folded, whose
mark counts them: `1/3` done (canceled ones aside), or `● you` when the parent or any sub-issue waits
for Jacob (a question in the parent's own tab, or something live on it, merging, working, stopped,
still says so). `▸` before its title says it's folded, `▾` open.

- `zo` opens the fold in place, as in vim: the sub-issues sit under the parent, indented, in the
  parent's column whatever their own status, which their key shows (`◐ DEV-12`). They are issues
  like any other: `enter`, `A`, `<` `>` all work on them. `zc` closes it (on a sub-issue, its
  parent's, and the selection goes back to the parent), `za` toggles, `zR` opens every parent and
  `zM` closes them all. The column's count is its own cards, not what open folds add.
- A sub-issue whose parent isn't on this view (in the other tab, or filtered out) is a card of its
  own, so nothing goes missing.
- A thread names its parent (`Part of DEV-10 …`) and lists its sub-issues with their status, above
  its blockers; `r` walks them all and `enter` opens one.
- `C` (on a card, a thread or a Needs-you row) makes a sub-issue: in the parent's team, labelled
  `parent=` and with the parent's `repo=` (its project comes from the parent), in the backlog when
  the parent is. The parent's fold opens to show it. A done or canceled issue takes none: more work is a
  follow-up issue.
- Folds are the screen's, not the board's: each starts folded.

The counting and folding are `src/model.ts` (`subIssues`, `family`, `foldRows`).

## Blockers

An issue waits on others through its task's needs (the board's: it turns ready by itself once they
all complete, and refuses a cycle). A card waiting on one says `⊘ DEV-12`, on several `⊘ 2`; it
ranks below `● you` and an agent working. Under a thread's header, `⊘ Blocked by DEV-12 Message
field · In Progress` for each it still waits on, and `Blocks DEV-15 …` for each unfinished issue
waiting on it; `r` highlights them in turn and `enter` opens that issue's thread (`esc` back).

`B` (on a card, a thread or a Needs-you row) opens the picker: its blockers first (`⊘`), then the
issues that match what's typed (a number, `DEV-12`, or words of the title), newest first; never a
canceled or done one. `enter` adds the highlighted issue or removes it, on the board at once;
`esc` closes it. The board takes the change only while no one holds the issue's task and it isn't
finished, so a done issue's can't change.

## Search and the filter row

A board view (all issues, or a project's) has one header row under the top line: `team all ·
project all · repo all`, and the search when there is one, with how many it found (and how many the
other tab has: `2 found · 1 in the backlog`).

- `/` searches, at the foot like vim's, filtering as it's typed: a number (`92`, `DEV-92`) matches
  keys from the start, words match the title, each somewhere. `enter` keeps it, `esc` drops it, and
  `esc` on the board drops a kept one before it goes back. From Home it searches all issues; from a
  thread, the board it was opened from. `[` `]` in a thread walk only what's shown.
- `f` changes the row: `h/l` picks team, project or repo, `j/k` walks its values (applied as it
  moves), `x` sets it back to all, `enter` or `esc` done. The project is the view's own (setting it
  is the project's board); team and repo stay set across board views, so the row always says what's
  hidden.
- An issue's repo is its `repo` label; a sub-issue without one takes its parent's. `c` on a
  filtered board makes the issue in that team and repo, as it does the project (on Home, where
  the row isn't shown, it doesn't); a kept search the new title doesn't match is dropped, so the issue
  stays in sight.

The matching and the values are `src/model.ts` (`matchesQuery`, `passes`, `filterValues`; the B
picker searches the same way).

Below 80 columns the board is one list grouped by column. The Backlog tab is always a plain list
of the issues with `status=backlog`; a thread opened from it walks the backlog with `[` `]`.

The message field keeps every message sent from the screen, shared by all threads like a shell's
history (`$XDG_STATE_HOME/board-screen/history.json`); `↑` at its top line brings back the one
before, `↓` at its bottom line the next, then what was being written. `@DEV-12` mentions an issue:
the board keeps the words as written, and the agent's copy gets a line saying what the issue is.
`/agent [profile]`, `/move <status>`, `/edit`, `/review` and `/changes <what>` are the screen's; any other `/command` (`/model
opus`, `/compact`) goes to the issue's agent as typed and is not put on the board.

## Layout

```
src/model.ts     messages → issues, projects, needs-you (pure; test/model.test.ts)
src/field.ts     the message field: history, @ and / suggestions, /commands (pure; test/field.test.ts)
src/store.ts     the board snapshot + live feed, and the writes
src/agents.ts    Rex: list, start (in the project's session), message, focus agents, close a tab; live steps
src/worktrees.ts an issue's git worktree: made, reused, removed; its diff's size (test/worktrees.test.ts)
src/land.ts      landing an approved branch: rebase, tests, fast-forward, push (test/land.test.ts)
src/watch.ts     the screen's view of agents: live state and steps; asks the runner, and starts it when none runs
src/runner.ts    the runner: turns, replies, waiting=you, starting, resurrecting and messaging agents, reviews, clearing up
src/resurrect.ts a stopped agent: its resume command, what it missed, whether its pane is at a shell, what the screen offers; a Done issue's agent brought back by writing to it (pure; test/resurrect.test.ts)
src/events.ts    a thread's event lines (approval, verdict, landing, hand-off) and the card's verdict mark (pure; test/events.test.ts)
src/review.ts    agent review: the verdict, where it sends the issue, the reviewer's brief (pure; test/review.test.ts)
src/starting.ts  when work starts: the start rule, the per-project limit, the status line's note, the brief (pure; test/starting.test.ts)
src/turns.ts     when a turn starts and ends (pure; test/runner.test.ts)
src/stuck.ts     when an agent is stuck, and what its row and card say (pure; test/stuck.test.ts)
src/requests.ts  the screen↔runner queue, the runner's lock and heartbeat, starting it (test/start.test.ts)
src/supervise.ts the runner's supervisor: restarts after a crash, with backoff, and gives up (test/supervise.test.ts)
src/checkout.ts  the runner's own pinned checkouts (test/update.test.ts)
src/update.ts    the runner moving itself to new code after a merge: the check, the trial, the hand-over (test/update.test.ts)
src/issue-main.ts  bin/issue, the agents' side: `issue ready` hands an issue to review via the queue; `issue thread|new` (src/issue-args.ts); `issue runner start|restart`
src/thread.ts    an issue's thread as Markdown, for `issue thread` (pure; test/issue.test.ts)
src/ui/          the screen (OpenTUI React)
rex/             the Lua scripts rex do runs
test/            bun tests; seed.ts and peek.ts fill and read the test/screen channel
test/preload.ts  loaded before every test (bunfig.toml): temporary folders, no board, no Rex
src/guard.ts     a default folder of yours asked for under `bun test` throws
```
