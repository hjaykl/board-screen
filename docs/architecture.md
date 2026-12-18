# Architecture

board-screen is two programs over one board: a screen Jacob looks at, and a runner that acts while
he doesn't. They never call each other. Both read and write the board, and the screen leaves the
runner requests as files.

```
                    ┌──────────────────────── the board (Vercel Board) ───────────────────────┐
                    │   issues = tasks · state = labels · threads = replies · live feed       │
                    └───────▲──────────────────────────────────────────────▲──────────────────┘
                            │ Store (snapshot + feed, writes)              │ Store
                    ┌───────┴────────┐                             ┌───────┴────────┐
   Jacob ── keys ──▶│     screen     │                             │     runner     │
                    │ App · Watcher  │── queue/*.json ────────────▶│  one look / s  │
                    └───────┬────────┘                             └───┬───────▲────┘
                            │ lists panes, focuses a tab               │ Rex   │ queue/, answers/
                            ▼                                          ▼       │
                    ┌─────────────────────────── Rex ─────────────────────────┴───┐
                    │  a tab per agent, in its issue's worktree  ── bin/issue ──▶ │
                    └─────────────────────────────────────────────────────────────┘
```

Three rules hold the design together, and most bugs so far were one of them bending:

- **The board is the state.** Whatever must survive a restart is a label or a reply. A reply the
  runner posts carries an idempotency key (the turn it answers), so a restarted runner posts what it
  missed and never anything twice. No file in the state folder is a second copy of the truth.
- **The screen is only a view.** It writes Jacob's own changes (a message, a move, a label) and
  asks the runner for anything that touches an agent. Closing it stops nothing.
- **One runner, one writer to each agent.** A lock keeps a second runner from starting, and
  messages to an agent go through one queue per pane, each checked to have arrived.

## The pieces

Each piece is a block: its code, then what it does, a sentence a line (a long sentence goes on to a new
line after its semicolons). The blocks, and the code in each, are in name order.

Pure modules decide and impure ones do. A pure one's functions take facts and return answers or text:
they never touch the board, Rex, git, the network or a file, and are given what was read there. Pure
modules carry most of the tests. New rules belong there, with the runner only calling them.

### Agents

- `rex/*.lua`
- `src/agents.ts`
- `src/deliver.ts`
- `src/dotfiles.ts`
- `src/last-entry.ts`
- `src/runner/late.ts`
- `src/undelivered.ts`

Rex: list panes, open a tab, close it, focus it, read a pane's last reply and live steps.
`deliver.ts` sends one message at a time per pane and checks it arrived;
a message called undelivered that arrives after all, or whose agent starts working, takes the failure back (`undelivered.ts`, `src/runner/late.ts`, DEV-13936).
`last-entry.ts` is when a transcript was last written to: its last entry's `timestamp`, not the file's time; the stuck rule goes by it (DEV-15691).
`dotfiles.ts` checks at the runner's start that what these call in Jacob's dotfiles is there, and names what is missing ([What it needs from the dotfiles](#what-it-needs-from-the-dotfiles), DEV-10490).

### Config

- `src/config.ts`
- `src/settings.ts`

The screen's settings, which the runner reads too: `~/.config/board-screen/config.json`, or `$BOARD_SCREEN_CONFIG` ([config.md](config.md)).
`settings.ts`: the project settings a repo's entry gives its projects and the issues in none, and which wins (pure, DEV-16777); the Store and the runner's `setting` read every project setting through it.

### Events

- `src/events.ts`
- `src/thread.ts`

A thread's event lines (approval, verdict, landing, hand-off) for the screen, and the thread as Markdown for `issue thread` (pure).

### GitHub

- `src/github.ts`
- `src/parked.ts`
- `src/pr-feedback.ts`
- `src/pr-fix.ts`
- `src/pr-link.ts`
- `src/pr-state.ts`
- `src/runner/github.ts`
- `src/runner/parked.ts`
- `src/runner/pr-feedback.ts`
- `src/runner/pr-fix.ts`
- `src/runner/pr-links.ts`
- `src/runner/pr-poll.ts`
- `src/runner/pr-ready.ts`
- `src/runner/pr.ts`

Pull requests through the `gh` CLI (DEV-12611): list by branch, open a draft, ready and back, view, the tracked PRs by number (one GraphQL query for up to 100), a PR's feedback (its reviews with their line comments, and its comments: DEV-12718), the open PRs paged and the recently merged (to find new ones), re-run failed checks, a run's failed log;
the required checks, read once a repo;
the back-off from an SSO 403 (per org) or a rate limit (per host).
Taken through `RunnerDeps.github`.
The start check of `gh`'s login (below), opening a draft PR on approval (`src/runner/pr.ts`, DEV-12682), the PR poll (`src/runner/pr-poll.ts`, by the rule in `src/pr-state.ts`, DEV-12691), `a` marking a draft ready (`src/runner/pr-ready.ts`, `gh pr ready`, DEV-12700), teammates' feedback going to the worker for its view (`src/runner/pr-feedback.ts`, by the rule in `src/pr-feedback.ts`, DEV-12718: reads only), the PRs it links by their Linear key or branch (`src/runner/pr-links.ts`, by the rule in `src/pr-link.ts`, DEV-12726) an open PR's failing checks, conflicts and pushes (`src/runner/pr-fix.ts`, by the rule in `src/pr-fix.ts`, DEV-12697) and a parked issue's opening when Jacob asks (`src/runner/parked.ts`, by the rule in `src/parked.ts`, DEV-17906: `pr.open=manual` parks an approval instead of opening its PR) call it, and so does the screen's PRs tab (`src/ui/use-prs.ts`, DEV-12729: its own read of the open PRs while the tab is open, and `gc`'s re-run);
the rest of the pull-request flow (DEV-12564) builds on it.

### Hooks

- `.board/landed`
- `.board/worktree-setup`
- `src/hooks.ts`
- `src/runner/landed.ts`

A repo's own setup, run in a new worktree before the agent starts, and its `landed` hook, run in the
main checkout after a landing fast-forwards it (DEV-14321).

### `issue`

- `bin/board-env`
- `bin/issue`
- `src/issue-args.ts`
- `src/issue-cmd.ts`
- `src/issue-main.ts`

The board from a shell.
An agent's own commands about its issue ([agents.md](agents.md#the-issue-command)) queue a request and wait for the answer; neither they nor `runner start|restart` hold a board secret.
Jacob's ([agents.md](agents.md#jacobs-commands-on-any-issue), `src/issue-cmd.ts`, DEV-334) read and write the board with the screen's credentials, through the screen's `Actions`, so each is the same change as its key.

### Keeper

- `src/keeper-backlog.ts`
- `src/keeper-morning.ts`
- `src/keeper.ts`
- `src/morning.ts`
- `src/runner/keeper.ts`
- `src/runner/short-run.ts`
- `src/short-run.ts`

The project keeper ([agents.md](agents.md#the-project-keeper)): when a project's update is due, the facts and brief it's given (pure);
its morning run: when the morning is due on the runner's own clock (`morning.ts`, which the lead's morning brief uses too, DEV-145) and whether a project runs or is skipped (`keeper-morning.ts`), both pure;
the morning run's look at the backlog, which only its brief has, and what it may suggest (`keeper-backlog.ts`, DEV-14020, pure);
starting it, following its turn, posting its update in the project's thread.
Those last three are a short run's (`short-run.ts`, DEV-16994), which the lead shares: a turn in a tab of its own, labels on a thread's root, its last reply posted once, its tab closed, its failures counted.
The keeper gives it what is its own: the root and the `keeper.*` labels, the brief, the folder and session, how the update is posted, and its words.

### Landing

- `src/approval.ts`
- `src/evidence.ts`
- `src/handoff.ts`
- `src/land.ts`
- `src/leak.ts`
- `src/notes.ts`
- `src/rebase.ts`
- `src/runner/evidence.ts`
- `src/runner/handoff.ts`
- `src/runner/pr.ts`
- `src/runner/pushed.ts`
- `src/runner/rebase.ts`

An approved branch: rebase, tests, fast-forward `main`, push.
One at a time per repo.
`notes.ts` is what the thread says about it; `approval.ts` is when Jacob's approval stands through a fix (pure).
After its rebase conflicted, `rebase.ts` says which review the worker's rebase gets: none, a rebase review or a full one (pure; `rebaseFacts` in `land.ts` reads git for it, DEV-14231).
At hand-off the branch is rebased onto its base before review, so a conflict goes back to the worker then, not at the landing (`src/handoff.ts`, pure; `rebaseAtHandOff` in `land.ts`; `src/runner/handoff.ts`, DEV-15260).
With pull requests on, approval opens a draft pull request instead (`src/runner/pr.ts`: the worker's description, then rebase onto `origin/main`, tests, the leak check, the push with its lease, `gh`).
A landing on main labels `landed` and `landed.sha`, and `landed.pushed` when it pushed; `src/runner/pushed.ts` labels it later, once origin's main has that commit (pushed by hand, or by a later landing), so the Done card's `● main (not pushed)` goes (DEV-17906).
In a team's repo (pull requests on, or `private` in the config), `leak.ts` is the leak check before anything is pushed, to its pull request or `push=true`'s push of main: nothing that names the board (pure).
`src/evidence.ts` keeps the passes of the project's tests the board saw, by the code's fingerprint: a landing on code that passed doesn't run them again, and `src/runner/evidence.ts` labels the issue and tells its reviewer (DEV-14206, [review.md](review.md#test-results-as-evidence)).

### Lead

- `src/lead-asked.ts`
- `src/lead-morning.ts`
- `src/lead-read.ts`
- `src/lead-run.ts`
- `src/lead-thread.ts`
- `src/lead.ts`
- `src/runner/lead.ts`

The lead ([agents.md](agents.md#the-lead), DEV-135): what's next across the projects, when Jacob asks or writes to it, and each morning.
`lead-thread.ts` is its one thread and the focus note its first message holds (pure; the Store makes it when first needed, `leadThread`);
`lead.ts` is the facts counted from the board and the brief (pure);
`lead-read.ts` reads the board for them, for the runner's run and for `issue lead --brief`, which prints the brief and runs nothing;
`runner/lead.ts` starts and follows the run, a short run as the keeper's is, and starts the morning brief;
`lead-asked.ts` is what Jacob wrote to it that has no answer yet, and when a run is due for it (pure, DEV-149);
`lead-morning.ts` is when the morning brief runs, after the keepers, whether nothing changed since the last answer, and its line on Home (pure, DEV-145);
`lead-run.ts` is what the lead's view says of the run and the note: at it, failed, a note over a week old, and under what he wrote, the run coming or ended without an answer (pure; the view is `src/ui/lead.tsx`, DEV-16997).

### Linear

- `src/linear-finish.ts`
- `src/linear-import.ts`
- `src/linear-look.ts`
- `src/linear-milestones.ts`
- `src/linear.ts`
- `src/runner/linear.ts`

Linear's GraphQL API, read only, with `fetch` (DEV-13108): one issue by key, link or UUID with every comment, child and blocking relation, and the look (the issues asked for as one filtered list, each with its history since a time, and the comments since);
every list paged to the end, a missing issue as missing;
the key from the keychain;
the back-off from a missing or refused key and a rate limit.
Taken through `RunnerDeps.linear`, and only when the config has a `linear` entry ([What it needs from Linear](#what-it-needs-from-linear)).
`src/linear-import.ts` makes a Linear issue a board issue's text, labels and place, and the event of its comments so far (pure);
`Actions.importLinear` does the import, which `issue linear` calls ([linear.md](linear.md)), finishing it in `src/linear-finish.ts`.
The look (DEV-13125): `src/runner/linear.ts` every 5 minutes, by the rule in `src/linear-look.ts` (pure): changes as keyed events, canceled, done and reassigned as `linear.ask` questions, which `Actions.answerLinear` answers ([linear.md](linear.md#the-look)).
`src/linear-milestones.ts` makes and finds the board milestone for a Linear project milestone, for an import, `issue milestone linear` and the look, and says what a move between them means (DEV-16779, [linear.md](linear.md#milestones-from-linear)).

### Local board

- `bin/board-server`
- `src/server-main.ts`
- `src/server/`

A machine that can't reach the lab's board keeps its own: @vercel/board over SQLite, on 127.0.0.1, its callers' secrets from the callers file.
`bin/board-screen` starts it ([setup.md](setup.md)).

### Log

- `bin/log`
- `src/log-export.ts`
- `src/log-main.ts`
- `src/log.ts`
- `src/runner/log-entries.ts`
- `src/runner/log-export.ts`
- `src/ui/use-log.ts`
- `Store.log*`

The daily log ([log.md](log.md)): a thread a day in the log channel, its entries, a day as Markdown (pure);
the export of a day to a git repo, nightly by the runner;
the runner's `done` entries from an issue done or handed off, and an agent's own (`issue log`);
`log`, Jacob's command for it, which posts to the board as him;
`n` in the screen.

### Outages

- `src/outage.ts`
- `src/runner/outage.ts`

A board that can't be reached (DEV-18137): what counts as one, how long between tries and the words (pure); the runner waits for it, keeps its queue, and says a long one ([runner.md](runner.md)).

### Queue

- `src/requests.ts`

Files in the state folder: `queue/` (what the screen and agents ask), `answers/` (what the runner tells an agent's `issue`), the lock, the heartbeat.

### Review

- `src/review.ts`

The reviewer's brief, reading its verdict, the stages (agent, you), the `prs` setting (pull requests on or off: where approved work goes) and where a verdict sends the issue (pure).

### Runner

- `src/awake.ts`
- `src/runner-main.ts`
- `src/runner.ts`
- `src/runner/`

Looks once a second: lists the panes, ends turns and posts replies, judges agents stuck, completes Done issues, starts waiting agents, moves reviews on, then works through the queue.
`runner.ts` is the core (the look, the queue);
each concern is a module of `src/runner/`, functions of the context they share (`context.ts`: the store, Rex, the agents listed, the work in flight).
`awake.ts` holds `caffeinate -i` for `src/runner/awake.ts` while agents work, with the config's `keepAwake` ([work.md](work.md), DEV-16805).

### Screen

- `bin/board-env`
- `bin/board-screen`
- `src/actions.ts`
- `src/field.ts`
- `src/main.tsx`
- `src/milestone-writes.ts`
- `src/sub-issues.ts`
- `src/ui/`
- `src/watch.ts`

The App holds where Jacob is and what each key does;
which key does what, where, is the table in `keys.ts`, which Help, the hints and [keys.md](keys.md) come from;
an overlay (what opens above the bottom line to pick or type something) is one object in its own file in `overlays/`, with its keys, hints, lines, focus and drawing, its state in a hook of its own (`use-*.ts`), and `overlays/list.ts` is the list the App and the table go through;
`home.tsx`, `board.tsx`, `thread.tsx`, `lead.tsx` and `help.tsx` draw the views, `next.tsx` Home's Next block, whose state and `y` and `x` are `use-next.ts`'s; the lead's view's state, `u` and `e` are `use-lead.ts`'s, and it draws its answers with the thread's `Message`.
The Watcher (`watch.ts`) observes: it lists agent panes once a second for their live state and steps, shows the runner's health, and notices a new version.
`Actions` (`actions.ts`) turns Jacob's actions into board writes and requests.
`milestone-writes.ts` is what writing a milestone takes (its reply's text, renumbering), shared by `Actions` and the milestones made from Linear's (DEV-16779).
`bin/board-screen` starts it, and the runner's tab, as one caller: the board's address and the caller's secret from `bin/board-env` (which `bin/issue` sources too for Jacob's commands), a machine's own board started first.
`field.ts` is the message field without a terminal: the history up and down, what an `@` or a `/` could become, what a sent `/command` means.
`sub-issues.ts` is what the board's flat mode shows beyond folds: the tree a selection marks, a sub-issue's parent chip, a parent's summary, and which board view a choice of nested or flat is kept for (pure, DEV-17928).

### Self-update

- `src/checkout.ts`
- `src/update.ts`

The runner runs from its own pinned checkout and moves itself to new code after a merge, on trial.

### Setup

- `bin/board-setup`
- `src/setup-main.ts`
- `src/setup.ts`

A new machine's config, settings, secrets, board and first project; again, harmlessly, whenever.

### Spend

- `src/cost-cmd.ts`
- `src/cost.ts`
- `src/prices.ts`
- `src/spend.ts`
- `src/usage.ts`
- `src/ui/use-spend.ts`

What each issue's agents spent (DEV-16807, [work.md](work.md#spend-on-the-board)): `usage.ts` reads a transcript's tokens by day and model, Claude Code's and pi's, read on from where it got to and kept in the state folder's `usage.json`;
`prices.ts` is the one price list, the Claude API's in dollars and Copilot's in AI credits (pure);
`cost.ts` sums them, each allowance apart, and says it (pure);
`spend.ts` finds an issue's transcripts by its worktree's folder, a review by its brief, and a keeper's in the repo by its;
`use-spend.ts` counts them for a Done issue's thread and Home's month, after the frame;
`cost-cmd.ts` is `issue cost`.
Neither the runner nor `issue`'s agents' commands read them.

### Starting

- `src/starting.ts`

When an issue's agent may start (Todo, assigned, unblocked, under the project's limit and its repo's), what the status line says, and the brief (pure).

### Store

- `src/labels.ts`
- `src/model.ts`
- `src/store.ts`
- `src/todos.ts`
- `src/writes.ts`

The board as a process holds it: a snapshot of every team's tasks and projects, kept current by the live feed, and the writes (`label`, `reply`, `createIssue`, `createTodo`, `createSuggestion`, `endSuggestion`, `setNeeds`, `completeTask`).
`model.ts` turns messages into issues, projects and Needs-you rows, `todos.ts` into Jacob's to-dos and the order Home shows them in, `suggestions.ts` into suggestions (pure); a to-do's task and a suggestion's are never issues.
`labels.ts` names every label and reply kind once ([board.md](board.md));
a write that fails throws its own `WriteError` (`writes.ts`), said once when it never will work, tried again when it might ([A write the board doesn't take](#a-write-the-board-doesnt-take)).

### Suggestions

- `src/counted.ts`
- `src/next.ts`
- `src/runner/counted.ts`
- `src/runner/suggestions.ts`
- `src/stand.ts`
- `src/suggestions.ts`

A change put to Jacob to accept or drop, a task labelled `kind=suggestion` ([agents.md](agents.md#suggestions), DEV-147): what one is, its first line, whether each part stands, what may be done of one with several parts, whether one may be filed, its key, and what a drop counts for (pure);
the runner files the keeper's or the lead's (`issue suggest`) and, on each look, ends those that are made and withdraws those that no longer stand;
`counted.ts` is the runner's own three rules (pure, DEV-14023: ready with nobody on it, waiting on a canceled issue, a parent whose sub-issues are done), which `runner/counted.ts` files as `by=runner` on each look ([Suggestions](agents.md#suggestions));
accepting and dropping are `Actions.acceptSuggestion` and `dropSuggestion`.
Home's Next ([screen.md](screen.md#next), DEV-1095): `next.ts` picks the open ones it shows and the canceled need's that is a Needs-you row instead, a line a part of an opened one, and what the bottom line says after `y` (pure);
`stand.ts` is where things stand, the line Next shows when it has room, from the issues, what waits on what and the start facts, with no agent's turn (pure; in `src/`, not `src/ui/`, because the lead's brief has the same line, DEV-135).

### Supervisor

- `src/start.ts`
- `src/supervise.ts`

`start.ts` opens the runner's tab, stops and restarts it; the tab runs the runner under `supervise.ts`, which starts it again after a crash, with back-off, and gives up after three.

### Test runs

- `bin/board-hook`
- `bin/cached`
- `bin/test-slot`
- `src/guard.ts`
- `src/hook-main.ts`
- `src/hook.ts`
- `src/slots.ts`
- `src/stopped-main.ts`
- `src/test-slot-main.ts`

What keeps `npm test` and `npm run check` off Jacob's folders, off a busy machine, and from running twice on the same code ([Tests](#tests)).
`guard.ts`: a default path asked for under test throws.
`slots.ts`: the machine's test slots, which `bin/test-slot` (`test-slot-main.ts`) waits for (DEV-13285).
`hook.ts` finds the test runs in an agent's command and puts each in a slot with a worker cap, in any repo (pure, DEV-18129); `hook-main.ts` is Claude Code's hook (`bin/board-hook`) and pi's extension, and `hookFlags` in `agents.ts` starts agents with it ([config.md](config.md#the-hook-any-repos-tests)).
`bin/cached` replays a pass on the same code through Turborepo, which it runs under `stopped-main.ts` so a stopped run fails (DEV-14204).

### Tidy

- `bin/tidy`
- `src/tidy-main.ts`
- `src/tidy.ts`

`npm run tidy` (DEV-15391): imports one name a line in name order, and `docs/keys.md` written from the keys' table;
`tidy.ts` is a file's text to its tidied text (pure), `tidy-main.ts` writes what changed.
Only for working on the repo: nothing the runner or `issue` loads imports it.

### Turns, stuck, resurrect, leftover

- `src/leftover.ts`
- `src/resurrect.ts`
- `src/stuck.ts`
- `src/turns.ts`

When a turn starts and ends; when an agent counts as stuck; how a stopped agent's conversation is resumed; when what a Done issue left behind may go (all pure).

### Worktrees

- `src/git.ts`
- `src/worktrees.ts`

An issue's git worktree on its branch (its `branch` label); the branch names a new branch may not take: made, reused, removed; its diff's size.

## A request's path

An issue from Todo to Done, and which piece moves it:

| Step | Who | What happens | On the board |
| --- | --- | --- | --- |
| 1 | Jacob, screen | `A` picks a profile, `>` moves it to Todo. | `agent=claude`, `status=todo` |
| 2 | runner (`autostart`, `starting.ts`) | Sees it may start. Makes the worktree (`worktrees.ts`), runs the setup (`hooks.ts`), opens the tab (`agents.spawn`) with the brief. | `rex.block`, `branch`, `turn.at`, `status=progress` |
| 3 | agent | Works. The screen shows its steps live, read from its session file; nothing is stored. | |
| 4 | runner (`turns`) | The pane goes idle: the turn ended. Posts the agent's last reply, keyed by the turn. Not Jacob's move when the turn answered the lead (`[lead]`) or ends waiting on an issue it needs (DEV-14988). | a reply `author=claude`; `waiting=you` (or `needs`, or none), `asked` |
| 5 | Jacob, screen | Writes in the thread. The screen posts it and queues `send`. | a reply; `queue/…json` |
| 6 | runner (`deliver.ts`) | Pastes it into the agent's prompt once nobody is typing, checks the transcript. | `turn.at`, `sent.upto`; `undelivered` when it wasn't seen in time (taken back if it arrives late) |
| 7 | agent | Runs `bin/issue ready "what changed"`, which queues `ready`. | |
| 8 | runner (`ready`, `review.ts`) | Rebases the branch onto its base (a conflict refuses the hand-off, back to the agent: `src/runner/handoff.ts`), posts the summary, moves it to In Review, starts the reviewer in the same worktree (or, with the project's agents all running, leaves it waiting for room). | a reply `kind=summary`; `review=agent`, `review.block` (`review.due` while it waits) |
| 9 | runner (`reviews`) | The reviewer's turn ends: posts its verdict, closes its tab. Changes go back to the worker until the project's last round (`review.rounds`, 4 unless set); otherwise it is Jacob's. | a reply `kind=review`; `review=you`, `waiting=you` |
| 10 | Jacob, screen | `gd` the diff, then `a`. The screen posts `Approved.` and queues `approve`. | a reply `kind=approval` |
| 11 | runner (`land.ts`) | Rebases, runs the tests, fast-forwards `main`, pushes if asked. | `merge=running`, then a reply `kind=merged` |
| 12 | runner (`settle`, `clearUp`) | Completes the task, closes the agent's tab, removes the worktree. The branch stays. What can't go is tried again (`clearLeftover`). | `status=done`, the task completed; `leftover` while something stays |

Every label and reply kind is in [board.md](board.md), and named once for the code in `src/labels.ts`
(`test/labels.test.ts` checks the two agree; the tests' label objects are typed against it, so a
misspelt one doesn't compile). The branches off this path (a stopped
agent, a failed landing, a stage turned off) are in [agents.md](agents.md) and [review.md](review.md).

### The runner's look

Once a second (`Runner.tick`), in this order, each step reading the board and the list of panes (each
step is a function of `src/runner/<module>`, named here):

1. `noticeWaking` (`waking.ts`), before the agents are listed: a gap of more than 2 minutes since the last look was a sleep, and the stuck clocks count from no earlier than the waking (DEV-16805).
1. `followBoard` (`outage.ts`), before the agents are listed too: while the board couldn't be read at the start, try it again and stop there; say an outage of more than 3 minutes, and its end ([runner.md](runner.md), DEV-18137).
1. `keepResume` (`turns.ts`): copy each agent's resume record onto its issue, since Rex forgets it when the pane closes.
1. `turns` (`turns.ts`): start and end turns; post the replies of ended ones.
1. `stuck` (`stuck.ts`): judge agents stuck, and clear the mark when they move on; `keepAwake` (`awake.ts`): with the config's `keepAwake`, hold `caffeinate -i` while agents or reviewers are at work ([work.md](work.md)); `unstick` (`landing.ts`): free a landing (or a pull request's opening) a restart cut off.
1. `settle` (`done.ts`): complete the task of every issue in Done, labelling it `done.at` first.
1. `startWaiting` (`reviews.ts`): start the reviews that waited for room in their project and have it now (DEV-13287); then `autostart` (`starts.ts`): start the agents that may start, in the room left. The limit counts workers and reviewers together.
1. `reviews` (`reviews.ts`): read finished reviewers' verdicts and move their issues on.
1. `keepers` (`keeper.ts`): post the update of a project keeper that has finished; start each project's morning run at the first look after the config's `morning`, or mark it skipped (`keeper-morning.ts`, DEV-14017); and start one where issues landed since the last update (a burst gone quiet, an hour since its last run).
1. `followLead` (`lead.ts`): post the lead's answer once its turn has ended, and close its tab (DEV-135); then `leadsMorning`: begin the morning (`morning.at`) at its first look, and once the keepers are done or 20 minutes have passed, start the lead's morning brief or mark it skipped (`lead-morning.ts`, DEV-145); then `answerLead`: start a run for what Jacob wrote in its thread that has no answer, when none is at it (`lead-asked.ts`, DEV-149).
1. `keepSuggestions` (`suggestions.ts`): end as accepted each open suggestion whose every part is made, withdraw each with a part refused and nothing left that may be done, and finish the task of one ended whose task is still open ([Suggestions](agents.md#suggestions)); then `countSuggestions` (`counted.ts`): file what the counted rules find that no open suggestion makes and Jacob hasn't dropped, git asked only about a done parent's branch ([The runner's own](agents.md#the-runners-own-counted-rules)).
1. `catchUp` (`resurrect.ts`): send a resurrected agent what Jacob wrote while it came back.
1. the queue: each request in order (`Runner.handle`), deleted once handled; left alone while the board can't be reached.
1. `clearLeftover` (`clear-up.ts`): clear up after one Done issue that still holds a tab or whose clear-up was refused, if it may go (`leftover.ts`).
1. `exportLog` (`log-export.ts`): on the first look of a day, export the last week of the daily log to Markdown, in the background ([log.md](log.md#the-export)).
1. `checkGitHub` (`github.ts`): look, in the background, at `gh`'s login for each repo with pull requests on not looked at yet ([What it needs from GitHub](#what-it-needs-from-github)); then `pollPrs` (`pr-poll.ts`): read, in the background, each such repo's PRs that open issues hold, once a minute (15 s after a new one), and follow them: ready, a draft again, merged (Done), closed ([review.md](review.md#following-the-pull-request), DEV-12691); while open, failing checks to the worker, a conflict updated in the background, someone else's push fetched (`pr-fix.ts`, [review.md](review.md#checks-conflicts-and-fixes), DEV-12697); and every 5 minutes, in the same job, look through the repo's open and newly merged PRs for ones that name an issue's Linear key or branch, and link them ([review.md](review.md#prs-linked-by-their-linear-key-or-branch), DEV-12726), and teammates' feedback to the worker for its view, then to Jacob (`pr-feedback.ts`, [review.md](review.md#teammates-feedback), DEV-12718).
1. `lookInLinear` (`linear.ts`): every 5 minutes, with Linear on, look in the background at each open imported issue in Linear and bring its comments and changes in as events, and canceled, done and reassigned as questions ([linear.md](linear.md#the-look)).

Then it writes its heartbeat (`runner.json`) with its latest error, which the screen shows. Slow
work (a start, a landing, a delivery) runs in the background and is tracked in the runner's maps,
so a look never waits for it. Each step has its own catch: one that fails is named in the error, and
the steps after it still run (none do when the agents can't be listed). `store.issues()` is made once
and kept until something on the board changes, so a look passes over the board once, not once a step.

### A write the board doesn't take

Every write of the Store's throws its own `WriteError` (`src/writes.ts`) to whoever asked for it, and a
label the board refuses goes back to what it was. `forGood` tells the two kinds apart:

- **Refused** (a 4xx: a reply over 10,000 characters, a label it won't take): said once in the issue's
  thread (a reply `kind=refused`) and not tried again while that runner runs. Only while it runs: the
  runner keeps refusals in memory, so after a restart each is tried once more, and the note's keyed
  reply keeps the thread from saying it twice. A refusal covers what was tried, no more: a turn's
  start refused is that turn's only, so the agent's next turn in the pane still opens. That turn is
  known by Rex's `since` when this runner first saw it working (Rex moves `since` while the agent
  works; the turn goes on while it's blocked and is over at done, an error that lasts 30 s, or its pane gone), which is in
  memory too: a runner restarted mid-turn sees a later `since`, tries that start once more, and if
  it's refused again says so a second time.
- **Not just then** (no answer, a 5xx, a 429, a task someone holds): tried again, by the next look when
  it would do it anyway, else twice more within a few seconds (`persist`).

### Requests

`queue/<time>-<n>-<id>.json`, one request each (`Request` in `src/requests.ts`), its kinds in name order.

From the screen, and Jacob's `issue` commands:

- `approve` (`a`)
- `assign`: start an agent now
- `clearUp` (Done)
- `command`: a `/command` for the agent
- `keeper` (`u`): a project's update now
- `lead` (`issue lead`): what's next, from the lead
- `prReady` (`a` on a draft pull request): `gh pr ready`
- `resurrect`
- `review` (`R`)
- `send`: a message

From an agent's `issue`:

- `file` (`issue new`)
- `followUp`
- `log`
- `ready`
- `suggest` (`issue suggest`, the keeper's or the lead's, known by its pane)
- `thread`

An agent's requests are each answered in `answers/<id>.json` (what was done, or why not), which
`issue` prints and deletes. The screen's that act on an issue's worktree carry `repo`, the issue's repo
folder (`cwd` until DEV-10486; DEV-12243 dropped the old name).

## The state folder

`$XDG_STATE_HOME/board-screen` (`$BOARD_SCREEN_STATE` moves it). Nothing here is the truth about an
issue; all of it can be deleted with the runner stopped. In name order:

```
agent-settings.json       the settings the runner starts Claude Code with: the test-slot hook and its permission rules, written again at each start (src/agents.ts)
answers/*.json            the runner's answer to `issue ready|thread|new|follow-up|log`; `issue` prints and deletes it
evidence/<repo>/<tree>.json   a pass of a repo's tests the board saw, by the code's fingerprint, for a day: by bin/test-slot --evidence, as package.json's test script (src/evidence.ts)
history.json              the message field's history ($BOARD_SCREEN_HISTORY moves it elsewhere)
landed/<repo>.log         the repo's landed hook's output, from the last landing that ran it
prompts/                  a resurrected agent's first message, as a file its resume line reads
queue/*.json              requests, oldest first; deleted once handled
runner-checkout           a link to the runner's own checkout: one of runner/a, runner/b
runner.down.json          its supervisor gave up after three crashes, or its tab failed before that: the error (Needs you; gr clears it)
runner.json               its heartbeat and latest error, when the machine last woke from sleep, and since when the board can't be reached
runner.killed             the process id about to get a SIGKILL on purpose, so its supervisor doesn't restart it
runner.lock               the running runner's process id: one runner at a time
runner.lock.break         held for a moment while a starter takes over a stale lock
runner.starting           when a starter last started one (a 20 s claim, so two starters make one tab)
runner.supervisor         the live supervisor's process id and tab: no starter starts a runner while it lives
runner.trial-error.json   why a new version on trial crashed, for the old one to report
runner.update.json        its move to a new version: trying, passed, or failed and why (Needs you)
runner/setup-<a|b>.log    that checkout's setup
start.log                 what `issue runner start --wait` said, started by Rex's config or a closed tab
test-slots/               the machine's test slots: held-*.json and wait-*.json, by every checkout's bin/test-slot and the landing, and landing-*.json, a landing's tests saying when they took theirs (src/slots.ts)
usage.json                what agents' transcripts used, by file, and how far each was read: a cache, read again from the transcripts when gone (src/usage.ts)
views.json                the board views Jacob set to show sub-issues flat, and the view the screen was last on, where the next one opens; the screen's own ($BOARD_SCREEN_VIEWS moves it elsewhere; src/ui/view-prefs.ts)
worktrees/<repo>/<branch>.log   a worktree's setup output (.unfinished beside it while it runs)
```

`src/requests.ts` owns the queue, the answers and the `runner.*` files: other modules go through
its readers and writers rather than naming the files.

**The lock.** `lock()` takes `runner.lock` when no live process holds it; a second runner sees it
and exits, so two never post the same reply. A process holds it only while it is Bun and started before
the file was written: a runner killed without releasing it leaves its pid behind, and that pid may
later name any process, which is then neither shown as the runner nor signalled by `gr` (DEV-1359).
Telling that takes `ps`; the screen, which looks every second, asks it without blocking
(`runnerPidAsync`, DEV-11109). A
stale lock is taken over under `runner.lock.break`, made atomically, so two starters can't both win. A new version takes it over from the old one in one
step (`takeLock`), and the old one takes it back if the trial fails (`retakeLock`). The runner
checks on every look that it still holds the lock, and stops if it doesn't.

## What it needs from the dotfiles

Rex is the only way to an agent, and the tooling around it lives in Jacob's dotfiles, not here.
These are used by path or name, unversioned, so a rename there breaks the runner at run time:

| What | Where | Used by |
| --- | --- | --- |
| `lib.agents` | `~/.config/rex/agents/lib.lua` | `rex/agents.lua` (`dofile`, as the scripts below) |
| `lib.find_session` | the same | `rex/resume.lua` |
| `lib.foreground` | the same | `rex/foreground.lua` |
| `lib.last_answer` | the same | `rex/answer.lua` |
| `lib.session_of` | the same | `rex/answer.lua`, `rex/foreground.lua` |
| `lib.spawn` (with `command`) | the same | `rex/resume.lua` |
| `lib.spawn_command` | the same | `rex/resume.lua` |
| `cmd=draft` | `~/.config/rex/agents/cli.lua` | `src/deliver.ts` |
| `cmd=send` | the same | `src/deliver.ts` |
| the `agent_spawn` action | `~/.config/rex/agents/init.lua` | `src/agents.ts`, for an agent with no test-slot hook (neither Claude Code nor pi) |
| `hunk-open`, honouring `HUNK_AGENT` and `REX_SESSION` | `~/.bin/hunk-open` | `src/actions.ts` (`gd`) |
| the popup (`cmd+j`) and `issue runner start --wait` at Rex's start | `~/.config/rex/init.lua` | starts the screen and the runner |
| `vb-as`'s settings and callers file | `~/.config/vb/` | `bin/board-env`, for `bin/board-screen` (the screen and the runner) and `bin/issue`'s commands for Jacob (an agent's own need neither); `bin/board-server` and `bin/board-setup` on a machine with its own board ([setup.md](setup.md)), which also write them |

**Checked when the runner starts** (DEV-10490, `src/dotfiles.ts`): the rows down to `hunk-open`, by name (lib.lua
loads and has those functions, through `rex/needs.lua`; cli.lua has those commands; Rex offers the
action; a `hunk-open` on the PATH mentions `HUNK_AGENT`). Only that each is there, not that it works.
What is missing is said in the runner's tab and kept in its heartbeat (`missing`), which the screen's
top line shows (`◌ dotfiles lack lib.spawn · gr checks again`) while that runner runs, failing or
not: a lib.lua without `agents` fails every look, and the name is still what the line says. It is
not the runner's error, since a trial fails a new version on any error and this fault isn't the new
version's. A check Rex can't answer is asked again 30 s later. A new call into the dotfiles goes in
this table and in `src/dotfiles.ts`: `test/dotfiles.test.ts` fails when this table's `lib.*`
functions, `cmd=` commands and action differ from what the check looks for, or when a script in
`rex/` calls a `lib.*` function it doesn't check.

`rex/resume.lua` passes its resume line to `lib.spawn` as `command`. A `lib.lua` from before that option
ignores it, so the script then replaces its own copy of `lib.spawn_command`, as it used to: the
dotfiles and board-screen land separately. That fallback goes once the dotfiles have the option.

## What it needs from GitHub

Pull requests go through the `gh` CLI (`src/github.ts`), logged in as Jacob: no token in our config,
no new dependency. For each repo that an open issue of a project with pull requests on names (`prs=on`),
the runner reads the repo's `origin` once and asks
`gh auth status --active --hostname <its host>` (the active account only: gh fails a host if any
account on it has a problem), in the background (`src/runner/github.ts`). What's missing
(a login, the token's `repo` scope, a GitHub origin) is said in its tab and kept in its heartbeat
(`github`), each with its fix, which the screen's top line shows after what the dotfiles lack and a
failing runner's error (`◌ gh isn't logged in to github.com · gh auth login`), for as long as an
open issue of such a project still names that repo or host: one done, or its project's pull requests
turned off, drops out at the next look. It isn't the runner's error. What's missing is looked at again every 5 minutes, so a login made meanwhile clears the line
by itself; once all is well it isn't asked again. A host `gh` can't reach (the network down at
start: `gh auth status` then calls the token invalid; or a `gh` killed by its 60 s timeout, 143 with
nothing said) is called nothing, and asked again 30 s later,
as the dotfiles' check does when Rex can't answer.

An SSO 403 (the org wants the token authorised again) backs `gh` off for that org (host and owner),
a rate limit for the whole host: calls in the meantime throw at once without running it, the one call
that set the block has `first` set so its caller says it once, and the heartbeat lists it (`gh can't
reach acme: SSO needs you · gh auth refresh`): an SSO block until a call to that org works again, a
rate limit while it lasts, and either only while a repo the start check covers is in that org or on
that host (nothing else would call it again to clear it). A rate limit waits for its reset (asked of `rate_limit`, which costs
nothing); an SSO block 5 min, doubling to an hour while it's met again. Never a loop of retries.

The PRs the runner tracks are read by number (`track`: aliases, `p14: pullRequest(number: 14)`, in
one query for up to 100, with the newest review, PR comment and line comment IDs, one per kind),
never as a page of the most recently updated, which a busy repo would push its PR off. New PRs are
found apart: `openPrs` (every open PR, paged to the end) and `mergedSince` (merged, newest update
first, back to a time). A number with no PR is left out (`gh` exits 1 then, with the rest on stdout).

What is read is stdout only (`gh` prints hints on stderr); checks per name, the latest run only
(one commit holds a run per event: opened, ready, labeled); reviews per reviewer from
`latestReviews` (`reviewDecision` is null without required reviews); `mergeable` UNKNOWN as "ask
again"; `gh`'s unset time (`0001-01-01T00:00:00Z`) as none. The required checks are read once per
repo and branch from its rules and protection, and kept in memory; a repo with none counts every
check. Only an answer is kept (a 404, or a 403 for the plan or a permission): GitHub out of reach or
a 5xx throws, and they're read again next time. Under test, `test/preload.ts` puts a `gh` that
fails on the PATH; tests pass a `GitHub` over a fake `GhRun`.

## What the runner loads, and why it matters

The runner restarts itself onto new code only when a merge changes something it loads:
`src/`, `bin/`, `rex/` and the package files, but not the screen's own (`src/ui/`, `src/main.tsx`).
`src/watch.ts` and `src/actions.ts` count since DEV-334: `issue`, which agents run from the runner's
checkout, loads them. `touchesRunner` in `src/update.ts` has the rule and `test/update.test.ts` walks the
imports of the runner and of `issue` to keep it true. So:

- a module the runner or `issue` imports must not import from `src/ui/` or `src/main.tsx`;
- a new top-level folder the runner loads must be added to the rule.

## Tests

`npm test` runs `bun test`, then the files in `test/frames/` again with `NO_COLOR=1`, in a
process of its own because `src/ui/theme.ts` reads the variable once, on load. Both run with no
network, no Rex and none of your folders: `test/preload.ts` (loaded by `bunfig.toml`) points state, config, history, worktrees and the board's address at a
temporary folder and puts fake `rex`, `hunk-open` and `gh` on the PATH that fail loudly. `src/guard.ts`
makes a default path throw under test, so a test that forgets to pass a folder fails rather than
writing to the live queue. No test run can start another (DEV-14824): the preload sets
`TESTS_RUNNING_BOARD_SCREEN` for every process a test starts (not a `BOARD_*` name, which
`withoutBoard` strips from git's, hooks' and a landing's environment), and refuses to start when it
is set already. Two fork bombs on 2026-12-15 were `test/turbo.test.ts`'s dry runs turned into real
suite runs inside its copies of the repo, each starting the next.

Both give each test 30 s (`--timeout 30000`), not bun's 5 s default: the heavy ones (a file of frame
renders, a landing in real git) took past 5 s when other agents loaded the machine, and failed only for that
(DEV-12225). Bun starts each file at its own default again, so a preload or `bunfig.toml` can't set it.

Both `npm test` and `npm run check` run in one of the machine's test slots (`bin/test-slot`, `src/slots.ts`,
[config.md](config.md#test-slots)), waiting for one when `testSlots` runs are going already, so a busy
machine queues runs rather than slowing every one of them past that 30 s (DEV-13285).

Both are cached by Turborepo (DEV-14204). `npm test` is `bin/cached test:run` and `npm run check` is
`bin/cached check:run`; `test:run` and `check:run` are the commands above, through `bin/test-slot`, so a
hit is replayed without waiting for a slot and a miss queues as before, a landing's included (DEV-14324:
the landing leaves the slot to `bin/test-slot`, first in line). `turbo.json` lists what each
result depends on: `src/`, `test/`, `bin/`, `rex/`, the package files, `tsconfig.json`, and for the tests
`bunfig.toml`, the docs a test reads (`docs/board.md`, `docs/architecture.md`, `docs/keys.md`) and `.board/`, with
`NO_COLOR`, `TERM`, the locale and the list of executable files in the key (turbo hashes contents,
not modes, so `bin/cached` passes that list as `BOARD_EXECUTABLES`: a lost `chmod +x` is a miss). Both
bun runs set `CI=1` themselves, as the landing's environment does: bun fails `test.only` and new
snapshots under CI, and a pass made without it, replayed at the landing, would let through what the
landing used to refuse. `CI` from outside isn't in the key, so the landing shares the worker's pass. A test that reads a new repo file by name must add it
there: `test/turbo.test.ts` fails until it does, and checks with turbo's own dry run that a change to
code or tests is a miss, one to another doc a hit, that `NO_COLOR` counts, and that the key doesn't
include the folder. Only passes are kept, with their output, in one folder outside the repo
(`$BOARD_TURBO_CACHE`, else `~/.cache/board-screen/turbo`) that every worktree, the runner's checkouts
and the landing share. No daemon, telemetry or remote cache. `npm test -- --force` or `TURBO_FORCE=1`
runs for real. Before each run, `bin/cached` runs `.board/worktree-setup`, which keeps `node_modules`
only while it has what this checkout's lockfile asks for, and otherwise links the main checkout's
(when that has it) or installs: a worktree still linked to the main checkout's from before a landing
changed the lockfile, or the landing's own rebased worktree, sets itself right (DEV-14824; not under the tests, whose copies of the repo share the real `node_modules`). It
looks for each package on disk, not only npm's record of them, so an install that failed halfway is
replaced, a stale install of its own is made beside it and swapped in (DEV-14321), and it runs one at a time per checkout (a lock outside it, in `$TMPDIR`): `npm test` and
`npm run check` started together would otherwise both run `npm ci` in one folder and break it. A checkout
still without turbo runs a plain `bin/cached <task>` uncached, saying so, but refuses one given turbo
flags (exit 2): the fallback once dropped `--dry=json` and ran the whole suite. The main checkout's
own is set right after each landing by `.board/landed` (DEV-14321), which runs the same setup there, so
new worktrees link it again rather than each running `npm ci`. Turbo
exits 0 when it is stopped, so `bin/cached` runs it through `src/stopped-main.ts`, which passes the
signal on and exits 128+n: an interrupted `npm test` fails, and `npm test && …` stops. The landing
counts tests stopped at their timeout as failed whatever they exit with (`src/land.ts`).

A test that needs the board uses `test/fakes.ts`: `FakeStore` is the real `Store` over a board kept in
memory (`FakeBoard`), so `toIssue` and every read and write run for real; it records the writes and can
refuse one. The store keeps its own copy of the messages, apart from the board's, so a write whose
answer `Store` forgets to take fails on the fake as it would on the real board. Its builders (`task`, `project`, `message`; `issue`, `reply`) make the board's messages and
the model's issues and replies. `store.test.ts` runs the same tests on `@vercel/board`'s own in-memory
backend and on the fake, so a rule the fake gets wrong fails there.

What each test file covers is in its first comment.

`test/seed.ts` and `test/peek.ts` are scripts, not tests: they fill and read the `test/screen`
channel of a real board, by hand.

## What it needs from Linear

Linear is read through its GraphQL API (`src/linear.ts`, [the proposal](proposals/linear.md)) with
`fetch`, no new dependency, and only read: the key is a personal API key made with Read only
([setup.md](setup.md#linear)), in the macOS keychain (service `board-screen-linear`), read once and
kept in memory, never in the config. The config's `linear` entry turns it on; without it nothing calls
Linear (`linearOn`, `src/runner/context.ts`).

`issue(ref)` takes ENG-482, a Linear link or the UUID, and reads every page of its comments (oldest
first), children and relations (the `blocks` ones, each way), the later pages by its UUID. `look(ids, since)` asks for the issues as one
filtered list, `issues(filter: { id: { in } }, first: 50)`, never as aliased `issue(id:)` calls:
`issue` is non-null in Linear's schema, so one issue that can't be read would null the whole answer.
Each comes with its state, assignee, title, description and history, newest first by `updatedAt` (an entry grows),
paged on while a whole page of 10 is newer than `since`; the comments since are their own list,
filtered by issue and `createdAt`. Every list pages on `pageInfo.hasNextPage` to the end, and an
answer is returned only once every page is read: a page that fails fails the call. An issue missing
from a complete answer is in `missing`. `viewer()` says whose key it is (Jacob's), read once and kept.
An issue comes with its project milestone, in `issue` and in `look`; `milestones(project)` reads a
project's milestones (by its UUID, every page, in Linear's `sortOrder`), and `projects(name)` finds a
project by the name the config's `linear.projects` gives it (DEV-16779, [linear.md](linear.md#milestones-from-linear)).

A key that's missing or refused (401, `AUTHENTICATION_ERROR`) backs Linear off for 5 minutes,
doubling to an hour, and a rate limit (429, `RATELIMITED`) until its `Retry-After` or the window's
reset, else a minute, doubling: calls in the meantime throw at once without reaching Linear, the call
that found it has `first` set so its caller says it once, and the heartbeat lists it (`linear`),
which the screen's top line shows after gh's (with why the runner's last look in Linear couldn't read it, never as its error: [linear.md](linear.md#the-look)): a key's trouble until Linear answers a call with anything but a refusal (data, or an issue not found:
the key was taken; not a 5xx; the keychain is read again after the wait), a rate limit while it lasts,
and any answer that isn't the same trouble ends the block, so the next one is a first again. Never a loop of retries. A Linear that
can't be reached (offline, a 5xx) isn't backed off from: the call throws and the next one asks again.

Every query was checked against Linear's live API, which validates a query before it asks for a key;
what the queries answer with a key (the comment filter on the issue above all) is untried. Under
test, `test/preload.ts` points the key at `$BOARD_LINEAR_KEY` and the API at `$BOARD_LINEAR_API`, an
address nothing listens on; tests pass a `Linear` over the fake in `test/fake-linear.ts`, which pages
as Linear does.
