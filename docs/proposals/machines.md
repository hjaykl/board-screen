# Proposal: runners on more than one machine (DEV-14137)

Status: **proposed** (2026-12-15), not built. The [Decided](#decided) table holds the proposals for
Jacob to overrule. The build is filed as Backlog issues ([The build](#the-build)).

Jacob, 2026-12-15: "what about scaling the work across multiple devices? the mac mini is always on,
but I also have a personal macbook that is much more powerful (M5 Max) and 128GB memory, I'd like it
to be able to run a runner that'll start picking up jobs - with its own limit. what needs to change
to allow that?"

**In one paragraph.** Each machine runs its own runner, as now, against the one board (the lab's,
over Tailscale). Only one thing is new on an issue: **which machine it belongs to**. The runner
that starts an issue claims its board task for a moment, so when two try at once only one wins.
That runner labels the issue `machine=<name>` and lets the claim go. From then on, only that runner
works on the issue: its turns, messages, stuck checks, review, landing and clear-up. Every other
runner leaves it alone. Each machine has its own cap in its config (mini 4, MacBook 12), and a
project's `agents` limit still counts every machine, from the labels. The screen's requests (`a`,
a message, `R`…) go through the board rather than a folder on one machine, so they reach the
owning runner wherever it is, and wait for it while it sleeps. Each runner posts a heartbeat to the
board once a minute. So the screen can show where an agent runs, and show a quiet MacBook's issues
as **asleep**, not stuck. Repos that run on both machines take the remote as the truth: a landing
fetches, rebases onto `origin/main`, tests, pushes, and tries again when the other machine pushed
first. Jobs that must run once (the project keeper, the Linear look, the PR poll, the log's export)
run on the **primary**, the mini. Nothing changes on a single machine: its issues are its own and it
is the primary.

## Where the code assumes it is alone

Checked against the code at `ada1a72`, not taken from the outline. The pattern is everywhere: a
step goes through **every** issue on the board, reads its pane from the issue's `rex.block` label,
and looks it up in **this machine's** Rex listing (`c.rows`). A pane missing from that listing
means the tab is gone. With two runners, every agent on the other machine looks gone:

| Where | What it does to the other machine's issue today |
| --- | --- |
| `turns` (`src/runner/turns.ts`) | Its pane isn't listed, so it's `gone`. `judge` ends the turn, and `finished(…, "gone")` takes off `turn.at` (or, with `review=handoff`, starts a landing here). The other runner then sees the turn was closed under it. |
| `keepResume` (`turns.ts`) | Harmless: it only writes for listed panes. |
| `stuck` (`src/runner/stuck.ts`, `src/stuck.ts`) | After 2 minutes it marks every In Progress agent there `stuck=gone`: `✕ tab gone` on the card, and a Needs-you row. |
| `unstick` (`src/runner/landing.ts`) | Any issue with `merge=running` that this runner isn't landing counts as cut off by a restart. It takes `merge` and the approval off **while the other machine is landing it** and says "approve it again". |
| `settle` (`src/runner/done.ts`) | Both runners complete Done issues. `completeTask` claims first, so one gets `task_claimed` and tries again. That's noise, not harm. |
| `startWaiting`, `autostart` (`src/runner/reviews.ts`, `starts.ts`) | `hasAgent` is "listed here, or starting here", so the other machine's issue counts as having no agent. A Todo issue that both see as ready **starts twice**: two worktrees, two tabs, and the second `attach` overwrites `rex.block`. A review waiting for room starts here even though the worktree is there. Starting doesn't claim the task (`src/store.ts` claims only in `completeTask`). |
| `reviews` (`reviews.ts`) | A reviewer's pane that isn't listed counts as gone: the review ends with no verdict, and `review.block` comes off. Whether the worker is running (`next(…, running)`) is answered from this machine's listing too. |
| `keepers` (`src/runner/keeper.ts`) | A keeper running on the other machine counts as gone: "ended without an update", and `keeper.block` comes off. Both runners also start a keeper for the same project when it's due. |
| `catchUp`, `resurrect` (`src/runner/resurrect.ts`) | `resurrect` brings back a "gone" agent **here**, in a new tab, while it is still alive there. |
| `clearLeftover`, `clearUp` (`src/runner/clear-up.ts`) | Clears up a Done issue's tab and worktree, which are on the other machine. Closing a block Rex doesn't know fails, and the issue goes `leftover` for good. |
| the queue (`Runner.handle`, `src/runner.ts`) | Requests are files in this machine's state folder (`src/requests.ts`). `a` on the mini for a MacBook issue lands on the mini, where the branch isn't. A message to a running MacBook agent is refused with "agent isn't running". A message to a Done one **resurrects it on the mini**. |
| starting a sub-issue | It starts from its parent's local branch (`parentBranchOf`, `src/runner/worktree.ts`) and lands back on it (`land`'s `parent`). Both exist only on the parent's machine. |
| a repo the machine lacks | `refuseNoRepo` marks the start `start=failed` and tells Jacob, so a MacBook without `dotfiles` would turn down every dotfiles issue the mini could do. An issue with no `repo` runs in the config's `cwd`, which can differ between machines. |
| landing (`src/land.ts`) | Rebases onto **local** main and never fetches. Worktrees start from local main unless `prs=on` (`src/runner/worktree.ts`, DEV-12755). With the other machine pushing, local main falls behind, and `push=true` is refused as a non-fast-forward: the landing fails as `couldn't push`. |
| a blocker's commits in a brief (`blockerWork`, `starts.ts`) | Reads the landed commit from the local repo, where it isn't until a fetch. |
| self-update (`src/update.ts`) | Watches **local** main of the runner's repo, which moves only when this machine lands. The MacBook's runner would never update itself. |
| the screen (`src/watch.ts`, `src/agents.ts`, `src/actions.ts`) | Live state and steps come from this machine's Rex and session files. `gt` focuses a local block, and `gd` runs `hunk-open` on a local worktree. The diff size reads a local worktree. The runner's health is a file (`runner.json`). |
| the screen's checks before a request (`src/actions.ts`) | `Actions` decides from local Rex and local git before it calls `enqueue`, so for another machine's issue the request is never made. A message: the pane isn't listed, so `onWrite` gives `ask`, `write` returns "stopped", nothing is queued, and Jacob is offered a resurrect of a live agent. `R`: `worktrees.work` finds no local branch, so it's refused as "nothing to review yet". A command (`/model`): refused as "no running agent" (`watcher.running`). Move to Done: `unmerged` returns null for a missing branch, so the "commits not on main" question is skipped without a word. |

What already works across machines:

- **Rex block IDs are UUIDs**, so one machine never mistakes another's pane for its own.
- **A project's `agents` count is partly label-based.** `atWork` counts an In Progress issue with a
  `rex.block` until it's `stuck=gone`, and `reviewing` is the `review.block` label. What isn't on
  the board yet is a start in progress: a worker being set up stays in Todo and counts only through
  the in-memory `c.starts`, a reviewer through `c.reviewStarts`, for minutes while `npm ci` runs.
  Section 3 adds labels for both.
- **Replies are keyed by turn** (`replyKey(block, turnAt)`), and blocks differ, so two runners never
  post the same key with different text.
- **The agent's own requests** (`issue ready|thread|new|follow-up|log`) go to its own machine's
  queue. The agent runs where its runner does, and `ISSUE_CLI` is worked out per runner.
- **Test slots** (DEV-13285) are per machine, which is right: the MacBook gets its own `testSlots`.
- **The runner's lock, supervisor and self-update trial** are one per machine and stay that way.
- **The work laptop's board** (DEV-12709) is a separate board and isn't affected.
- **The dotfiles check** (DEV-10490) checks the dotfiles of the runner's own machine. It belongs on
  every machine, not only the primary (the outline listed it as a run-once job).
- **The log's export** already runs only where the config has `log.export`: leave that out of the
  MacBook's config.

## 1. An issue belongs to one machine

**The label.** `machine=<name>`, written by the runner that wins the claim, **before** it makes the
worktree (section 2), not later with `rex.block`: the label is what tells the other runner to keep
off during a setup that can take minutes. **It stays for good**, as `branch` and `resume` do: the
clear-up (`src/runner/clear-up.ts`) keeps those two so that writing on a Done issue brings its agent
back (DEV-828), and that conversation and branch are on this machine. Without `machine`, a cleared-up
MacBook issue would be the primary's (the next table), and the mini would run `claude --resume` for a
conversation it doesn't have, and move `sent.upto` past a message the agent never got. **A
re-assign (`A`) keeps it**: the branch and worktree are on that machine, unpushed, so another
machine would cut `issue-<n>` from main again without the commits, and the old one would never
close the tab or remove the worktree. A re-assign starts the new agent on the same machine. Moving
an issue to another machine is the hand-over that section 7 leaves for later. A review, a
resurrect and a landing happen where the label says.

**Who honours it.** Three cases, not two:

| The issue | Whose |
| --- | --- |
| labelled `machine=<name>` | that machine's |
| unlabelled, and started before this change: it has a `rex.block`, `branch`, `review.block`, `merge`, `leftover` or `resume` label | the primary's: its branch and worktree are there |
| unlabelled, never started, and a sub-issue of a parent that is some machine's (labelled, or unlabelled and started before this change, so the primary's) | the parent's machine (below) |
| unlabelled and never started otherwise (a new Todo issue, Backlog, a to-do) | **open**: any machine may claim it at a start (section 2). Nothing else is done to it until then |

`mine(issue)` is true in the first three cases for the machine named. `open(issue)` is the last.
`autostart` and an `assign` request take issues that are `open` or `mine`, claiming the open ones.
Every other per-issue step of the look (turns, keepResume, stuck, unstick, settle, startWaiting,
reviews, catchUp, resurrect, clearLeftover, clearUp) and every other request takes only `mine`.
`settle`, which completes Done issues, takes `mine`, and on the primary `open` as well: a to-do or an
issue moved to Done without ever starting still has its task completed.
The keeper is a project's, not an issue's, and is the primary's (section 8). That is most of the
change: two predicates, called in about a dozen places.

**The name.** `machine` in the config (`{ "name": "macbook", "agents": 12 }`). It defaults to
the host's short name, so a config without it keeps working. The name must be stable: renaming a
machine orphans its issues (they'd be nobody's), so the config says so and setup asks once.

**Sub-issues go with their parent.** A sub-issue's branch is cut from its parent's and lands back on
it, so a sub-issue belongs to whichever machine its parent is `mine` for, labelled or not. A parent
the mini started before this change has no label but is the primary's, and its branch is only on the
mini: a MacBook that took the sub-issue would find no parent branch, cut it from main, and land it on
main and push it. So no claim is needed, and such a sub-issue is never `open`.

**A follow-up goes with its agent.** `issue follow-up` (`followUp`, `src/runner/agent-requests.ts`)
makes a new issue already In Progress and moves the running agent onto it (`rex.block`, `branch`,
`resume`, the turn), without a start or a claim. It writes `machine=<me>` **in the post that
creates the issue**, not in the label write after it: the worktree's setup comes between the two, and
unlabelled with a `branch` the issue would meanwhile be the primary's, which would end its turn and
mark it `stuck=gone` while the agent runs here.

**A repo the machine doesn't have** isn't its business. When another machine's heartbeat lists that
repo, the runner skips the issue. Only when no machine has it is the start refused as today
(DEV-9967). An issue with no `repo` (the `cwd` case) goes to the primary.

## 2. The claim when two runners start the same issue

Starting does: the claim, then the label, then the worktree, setup and tab.

1. `tasks.claim(id, { lease: 60 })`. Of two claims that race, one lands; the other gets
   `task_claimed` and the runner skips the issue for this look.
2. The winner reads the issue again from the board (`thread(id, { limit: 1 })`, not the snapshot).
   A `machine` label for another machine means it lost an earlier race: it releases and skips.
3. It labels `machine=<me>` and `starting=<me>`, then **releases** the claim. The label is the
   ownership. The claim only decides who writes it first. `starting` tells every machine the start
   holds a place in its project (section 3) until `attach` swaps it for `rex.block`, or a failed
   start swaps it for `start=failed`.
4. Then the worktree, setup and tab, as today.

**Every start that ends takes its label off.** A worker's start takes `starting` off as `attach`
writes `rex.block`, or as a failed start writes `start=failed`. A reviewer's start takes
`review.starting` off as it writes `review.block`, when it fails (`reviewerDidntStart`,
`waitingDidntStart`), and when `openReview` gives up because the issue moved on. **A runner that
stopped mid-start** leaves one behind, so on each look the owner drops its own `starting` and
`review.starting` labels that have no start in memory (`c.starts`, `c.reviewStarts`), as `unstick`
does for `merge`. Without that, a stale `review.starting` would make `R` do nothing on that issue for
good (the request's guard skips it), and both labels would hold a place in the project on every
machine.

An issue that's already `mine` (a re-assign, a sub-issue whose parent is mine) skips the claim and
writes `starting` alone.

**Why not hold the claim for the whole run.** Tried on a scratch board (below):

- **A lease is short.** It's 5 minutes at most on Vercel's API and an hour on a local board, so the
  runner would renew every agent's claim all day. A runner that restarts loses the claim's token,
  which is held in memory, and its own agents' claims run out under it.
- **A held task refuses `needs` changes** (`task_claimed … what it needs changes once no one holds
  it`). `B` would fail on every running issue. `completeTask` would hit the runner's own claim when
  Jacob moves an issue to Done.
- **It can't say "asleep".** The MacBook's leases run out while it sleeps, which reads as given up,
  not as "on the MacBook, back later". Ownership has to outlive a sleep, so it's a label.

Labels, replies and `cancel` all go through while a claim is held, so a claim held for a few seconds
gets in the way of nothing.

**A keyed reply as the tie-breaker** was the other option. On the local board, two posts with one
idempotency key and different text both return the first one, so the loser learns who won. The
board's docs say the second fails with `duplicate_id`. Either way it works, but it leaves a reply
per start, and the two boards answer differently. The claim is the board's own tool for exactly
this race.

## 3. Limits

- **Per machine.** `machine.agents` in each machine's config is how many agents it runs at once,
  workers, reviewers and keepers together. The rest of the config's limits stay per project. A start
  needs room in both: under its project's `agents` and under this machine's cap. Counted from the
  issues labelled with this machine. Unset, there's no machine cap, as today.
- **Per project, across machines.** `agents=<n>` on the project root still means the whole
  project, wherever its agents run. `working()` counts from labels: `rex.block` and `review.block`
  as today, and two new ones for a start in progress, `starting=<machine>` for a worker (section 2)
  and `review.starting=<machine>` for a reviewer, written before its worktree and tab. A machine
  counts its own starts from memory as well, as today (`c.starts`, `c.reviewStarts`), and the
  other machines' from those labels. Only the owner judges `gone`. A waiting review's room
  (`review.due`) is counted by every machine, which it already is.
- **The overshoot that's accepted.** The claim is per issue, so two runners that look in the same
  moment can each fill a project's last place with a different issue, before either sees the
  other's `starting`. At most one extra agent per other machine, rarely. It corrects itself: no
  start happens while a project is over its limit. Preventing it would mean a claim on the project
  for every start, and the limit is a guide to load, not a hard rule.
- **A sleeping machine's agents don't count for the others.** A project's count includes every
  machine's `rex.block`, `review.block` and waiting reviews, and only the owner can judge an agent
  gone. If the MacBook's lid closes with three agents on a project whose limit is three, the mini
  would start nothing there until it wakes. Its agents use nothing while it sleeps, so a machine
  whose heartbeat is stale (section 6) is left out of the other machines' count. The trade-off:
  when it wakes, the project can be over its limit, by up to the agents it had. No start happens
  there until it's back under. (Decided row 14.)
- **Reviewers count where they run**, which is where the worker is: the reviewer needs the worktree.
  DEV-13287 already counts them against the project. The machine cap counts them too.
- **The keeper** counts against the primary's cap, not a project's (as now: it isn't an issue's
  agent).

## 4. Requests go through the board

Today the screen and Jacob's `issue` commands write `queue/*.json` on their own machine
(`enqueue`, `src/requests.ts`), and the runner there acts on it. A request for a MacBook issue made
on the mini has to reach the MacBook, and wait for it if it's asleep.

| | Through the board (proposed) | Through Rex (`rex -S <host>`) |
| --- | --- | --- |
| The MacBook asleep | The request waits on the board and is acted on when it wakes | Fails: the host doesn't answer. Something has to retry |
| Restart safety | A reply on the board is the record, as the design wants | A file on another machine, written over Rex |
| Setup | None beyond the board | The MacBook as a Rex host on the mini and the other way round |
| Latency | The live feed: well under a second | About the same |

**How.** Each screen request becomes a reply in the issue's thread: `kind=request`,
`request=<approve|send|…>`, its JSON as the text, keyed by the request's ID. It carries no `author`
label: it's neither an agent's reply nor Jacob's words. Then the screen labels the issue's root
`request.last=<that reply's ID>`. Most requests repeat a reply that's already there ("Approved.",
Jacob's message), so nothing Jacob reads changes.

- **Every reader of a thread skips them, in one place.** It's not only the thread view and `issue
  thread`. `unsent()` (`src/resurrect.ts`) decides what a resurrected agent is told, and
  `workerBrief` and `reviewBrief` quote the thread to a new agent. A request seen as an agent's reply
  would hide the message Jacob wrote before it from a resurrected agent (on an issue with no
  `sent.upto` yet, as when he writes to a Done issue, DEV-828). Seen as his words, it would hand the
  agent raw JSON as "Jacob wrote this". So the Store's `thread()` and `replies()` leave `kind=request`
  out, and the runner reads requests with a reader of their own (`requests(id, after)`). Tests:
  resurrect with and without `sent.upto` on a thread that holds a request.
- **`u` (a project's update) goes to the primary's own thread.** Its request names a project, not an
  issue, and a reply in the project's thread would be taken by `Store.keepReply` as the project's
  latest update (Home would show the JSON as news, and the keeper's "since" would move). So `keeper`
  requests are replies in the primary's heartbeat thread in the `machines` channel (section 6), with
  `request.last` on that root, and the primary finds them as it finds an issue's. `keepReply` and
  `loadMilestones` skip `kind=request` as well, so a request in a project's thread can't be read as
  news either.

- **The JSON carries no folder.** Today `assign`, `approve`, `review`, `resurrect` and `clearUp`
  carry `repo`, an absolute path from the screen's own config, and `Runner.handle` uses it as
  given. On the MacBook that would be the mini's path. The request names only the issue. The
  owner resolves the folder from its own config (`c.repoOf`).
- **Finding requests, after a restart too.** The Store drops an issue's replies from the feed unless
  its thread is open, and `load()` reads only roots, so a runner can't scan for replies. Roots'
  labels are in the snapshot and the feed, so `request.last` is how a request is found: when an
  issue that's `mine` (or, for `assign`, `open`) has `request.last` newer than its `request.upto`,
  the runner reads that thread and acts on the requests after `request.upto`, in order. A request
  made while the runner was down, or asleep, is found by its first look.
- **Who acts.** The owner. For an `open` issue only `assign` applies, and any runner with room
  takes it with the claim, as at a start. A request for an unlabelled issue started before this
  change is the primary's.
- **A crash between acting and moving `request.upto`.** Each kind is made safe by its own guard,
  or else is done at most once, with `request.upto` moved **before** acting:

  | Kind | Repeated, it would | So |
  | --- | --- | --- |
  | `send` | be delivered twice: `send()` writes `sent.upto` after delivering, but never checks it | `send()` skips a message whose reply ID is at or before `sent.upto` (new). Acted on, then `request.upto` |
  | `command` | type `/compact` twice. There's no guard | At most once: `request.upto` first. A lost command is cheap to send again |
  | `assign` | open a second agent: the claim is free again and the label is already mine | At most once: `request.upto` first. A lost start shows as no agent, and Jacob presses `A` again |
  | `approve` | land twice | Skipped when the issue is `merge=running`, Done, or its last landing is newer than the request |
  | `review` | start a second reviewer | Skipped while `review.block` or `review.starting` is set (`askedReview` already refuses a running one) |
  | `resurrect` | open a second tab | Skipped while its pane is listed (it's only brought into view, as today) |
  | `clearUp` | nothing | Already safe to repeat |

**The screen's checks for another machine's issue.** `Actions` decides from local Rex and git before
it queues anything (see the table at the top), so on the mini nothing would ever be sent for a
MacBook issue. For an issue that isn't this machine's, the screen judges from labels and the
owner's heartbeat instead, and leaves to the owner what only the owner can see:

- A message is sent when the owner is awake and the issue isn't `stuck=gone`. The resurrect or
  re-assign question comes only from the owner's `stuck=gone`. While the owner is asleep, the
  message waits on the board ("macbook is asleep: it gets this when it wakes").
- `R` and commands are sent without the local check. The owner refuses as today, and says why in
  the thread: the screen on another machine can't see its answer any other way.
- Done's "commits not on main" question reads the branch from `origin` when the project pushes,
  else asks "on macbook: can't check its branch from here. Done anyway?". It never skips the
  question without a word.

`keeper` (`u`) is the primary's, through its own thread (above). Agents' own requests stay in the local queue: the agent and its
runner are on the same machine, and `issue` waits on a local answer file.

One path for every screen request, not "local for my issues, the board for the others'". A single
path is tested once. The feed is fast enough that the mini's own issues don't need the shortcut.

## 5. Repos and landing

- **Each machine's config lists the repos it has.** A runner takes only issues whose repo it has
  (above).
- **A repo on two machines takes the remote as the truth.** That means `push=true`, or `prs=on`.
  Worktrees start from `origin/main` after a fetch, which DEV-12755 already does with `prs=on`. A
  landing:
  1. fetches;
  2. fast-forwards local main to `origin/main`, refusing if local main has commits the remote
     hasn't (said once, Jacob's to sort);
  3. rebases the branch onto it, runs the tests, and pushes main;
  4. on a refused push (the other machine landed first), fetches and goes round again, up to three
     times, then gives the issue to Jacob as a failed landing;
  5. moves local main last.

  With `prs=on` the branch goes to its PR instead (DEV-12682), and GitHub is the arbiter already.
- **A repo with no remote, or with `push` off, stays on one machine:** the primary, unless the
  project is pinned elsewhere (`runs.on`, below). Its issues are never claimed by the other machine.
- **Blockers' commits** are read after a fetch, so a brief on the MacBook names what the mini
  landed.
- **Self-update follows `origin/main`.** The update look fetches the runner's repo and moves
  local main forward when it's behind (fast-forward only), then does what it does today. Both
  machines end up on the same code within a minute or two of a landing. Until they do, each one
  ignores a label it doesn't know, which is already how the code behaves.

board-screen itself already pushes (`push=true`: `main` and `origin/main` agree on the mini), and
so does the dotfiles repo.

## 6. The screen sees every machine

**Each runner's heartbeat on the board.** It's a thread per machine in a channel of its own,
`machines` (not a team's), labelled `kind=machine` and `machine=<name>`. Its labels are refreshed
once a minute: `beat` (the time), `cap`, `running`, `repos`, `version` (its commit), `primary`, and
`error`. The local `runner.json` stays what it is, for the screen on the same machine.

**What the screen shows:**

- **Where an issue runs.** With more than one machine on the board, a card for an issue on another
  machine carries the machine's name in its mark (`● macbook`). With one machine, nothing changes.
- **Its state, from labels, not Rex.** Working since `turn.at`, waiting for Jacob, stuck (the
  owner's `stuck` label), in review. Live steps come from a session file on the agent's own
  machine, so for another machine's agent the thread shows "steps show on macbook" instead.
- **A sleeping machine.** When `beat` is older than 3 minutes, its issues show `◌ asleep on
  macbook` instead of their live state, and drop out of Needs you's stuck rows. The top line names
  each machine that has issues, with its count and cap (`mini 3/4 · macbook asleep 2/12`).
- **`gt`, `gd` on another machine's issue** say where it is (`on macbook: gt there`) in step one.
  Doing them over Rex (`rex -S macbook`) is [open](#open). The MacBook isn't a Rex host on the
  mini today (`rex hosts` lists none).

## 7. A MacBook that sleeps

- **Nothing takes its issues over.** They're the MacBook's (the label) until Jacob says otherwise.
  The mini doesn't judge them stuck, start their reviews, land them or resurrect them.
- **Requests wait** on the board (section 4) and run when it wakes.
- **Waking up.** The first look after a gap of more than 2 minutes writes `woke` on its heartbeat
  thread. The stuck clocks (working too long, blocked, stopped) count from no earlier than that, so
  an agent paused for eight hours isn't `⚠ working 480m` the moment the lid opens. A turn the sleep
  broke (Claude's connection dropped) ends as any errored turn does, and comes to Jacob.
- **Staying awake while it works.** While it has agents at work, the MacBook's runner holds
  `caffeinate -i` (idle sleep off; closing the lid on battery still sleeps). It lets go when the
  last agent finishes.
- **Moving work to another machine** (push the branch, resurrect the agent elsewhere) is later, as
  an explicit hand-over by Jacob. It isn't filed.

## 8. Jobs that must run once

| Job | Where | Why |
| --- | --- | --- |
| the project keeper (DEV-100) | primary | It's a project's, not an issue's. Today each runner would start its own, and judge the other's as gone |
| the Linear look (DEV-13125, not built) | primary | One reader of Linear, one rate limit |
| the PR poll (DEV-12691, not built) | primary polls and writes labels; the owner acts | One `gh` rate budget. Fixes go to the worker, on its machine |
| the log's export | wherever the config has `log.export` (the mini) | Already the case |
| completing Done issues (`settle`) | owner, else primary | Today both try |
| the dotfiles check, `gh`'s login check | every machine | They check that machine |

**The primary** is `machine.primary: true` in the config (the mini). A second runner that says it's
primary while another primary's heartbeat is fresh says so on its top line and runs none of these.
A lease on the board would hand the role over when the mini is down. The mini is always on, and a
lease is one more thing to renew, so not now.

## 9. Setup: joining a board

`bin/board-setup --join` (DEV-12709's script):

- **The board.** It checks that the lab's board answers from this machine, over Tailscale, at the
  `board_url` the settings give. It writes `~/.config/vb/settings` with that address and no
  `board_server` line, and asks for the `jacob` caller's secret (pasted, never echoed or printed),
  written to `callers.env` mode 600.
- **This machine.** Its name (default: the host's short name, refused when another machine's
  heartbeat already has it), its cap, and whether it's primary (default no when the board already
  has one).
- **Its repos.** For each repo another machine lists, it asks whether to clone it here and where, or
  to leave it out. Repos with no remote are left out.
- **Checks** what setup checks today (Rex, the dotfiles, `gh`, `claude`), then reads the board as
  the screen does and shows the machines it found.

## For Jacob

- **Who takes what.** First come, within each machine's cap and its project's limit. With both
  machines free, whoever's look comes first wins. It's random but fair, and the MacBook's bigger cap
  means it takes most of a burst. To steer work, **pin**: `runs.on=<machine>` on a project's root or
  an issue makes only that machine take it (heavy builds to the MacBook, `push`-off repos to the
  mini). An issue's pin beats its project's.
- **A project's `agents` limit still caps it everywhere.** A project at its limit on the mini
  gains nothing from the MacBook until the limit is raised: the limit counts every machine.
  Raise `agents` on the projects you want the MacBook to speed up, and let each machine's cap
  keep each machine within what it can run.
- **Claude's limits are per account.** Both machines run as the same Claude account, so a second
  machine adds CPU, memory and parallel test runs, not model quota. Twelve agents on the MacBook
  plus four on the mini draw on one account's usage.
- **Reviewers run where the worker is**, so the MacBook's reviews use the MacBook.
- **The MacBook's code is the same repo.** board-screen's own issues can run there, and then the
  MacBook's runner lands board-screen and the mini updates itself from `origin/main`.

## What the scratch board showed

A board server on port 4391, with its own folder, settings and callers file under the session's
scratch folder. It was stopped and deleted afterwards. Two clients played the two runners, both as
`jacob`, as two real runners would be.

| Tried | Result |
| --- | --- |
| Both claim one ready task at once | One `won`. The other got `task_claimed #4 is claimed until …` |
| The claim's lease | `claim.until` 60 s on, as asked. The local board takes 30 to 3600 s |
| The loser labels the task while it's held | ok |
| A reply, and a cancel, while it's held | ok, ok |
| Changing `needs` while it's held | `task_claimed … what it needs changes once no one holds it` |
| Releasing the claim | the task is `ready` again, and the label stays |
| Two replies with one idempotency key and different text | Both returned the first message (id 17, "started on mini"). The docs say `duplicate_id`; this board returns the first instead |

## Decided

Proposed here, for Jacob to overrule (none answered yet):

| # | Question | Proposed |
| --- | --- | --- |
| 1 | What says where an issue runs | The label `machine=<name>`, written by the runner that won the claim, before its worktree (a follow-up: in the post that creates it). Kept for good, as `branch` and `resume` are, so a Done issue's agent comes back on its own machine; a re-assign (`A`) keeps it, so the new agent starts on the same machine |
| 2 | The claim | Only the start's tie-breaker: claim for 60 s, label, release. Not held for the run |
| 3 | Issues with no `machine` label | Started before this change (an agent, branch, review, landing or leftover label): the primary's. Never started: open to any machine, by the claim. An issue with no `repo` is started only by the primary |
| 4 | Sub-issues | Their parent's machine |
| 5 | Limits | `machine.agents` per machine in its config, and the project's `agents` across all machines, reviewers included. Starts in progress count through `starting` and `review.starting` labels. An overshoot of one per other machine in a race is accepted |
| 6 | Requests | Through the board: a `kind=request` reply per screen request, with no folder in it, found through `request.last` on the root, acted on by the owner, each kind guarded against a repeat. For another machine's issue, the screen checks labels and the heartbeat, not local Rex and git. Agents' requests stay local |
| 7 | Repos on two machines | The remote is the truth: `push=true` or `prs=on`, fetch and rebase onto `origin/main`, retry a refused push up to three times. With no remote or `push` off, one machine |
| 8 | Self-update | Follows `origin/main` on every machine |
| 9 | Once-only jobs | On the primary, named in its config. No lease for now |
| 10 | Who takes what | First come, within caps. `runs.on=<machine>` pins a project or issue |
| 11 | A sleeping machine | Its issues show as asleep and aren't taken over. Stuck clocks restart when it wakes. Moving work is a later, explicit hand-over |
| 12 | Keeping the MacBook awake | `caffeinate -i` while it has agents at work |
| 13 | Heartbeats | A thread per machine in a `machines` channel, labels refreshed once a minute, asleep after 3 minutes quiet |
| 14 | A sleeping machine's agents and the project limit | Left out of the other machines' count while it sleeps, so a closed lid doesn't stop a project on the mini. On waking, the project may be over its limit until agents finish |

## Open

- **`gt` and `gd` on another machine.** Which machine Jacob uses the screen from matters here. On
  the MacBook, its own issues are local and the mini's are remote, and the other way round. Over
  Rex (`rex -S <host>`), `gt` would bring the tab into view on *that* machine's screen, which helps
  only if Jacob is at it, or if Rex can show a remote session's tab locally. `gd` would need the
  diff where Jacob is. That could be a fetch of the branch, if branches are pushed (they aren't
  today: `issue-<n>` stays local, and work repos must keep their branches private). Step one says
  where the issue is. Which machine do you open the screen from, mostly?
- **Starting work on battery.** Should the MacBook take new issues when it's on battery, or only on
  power? Proposed: on power only, as a config switch, off by default.

## The build

Filed as Backlog issues in board-screen, each small enough for one agent. What each waits on is in
the last column. Nothing here changes a single machine's behaviour: each step keeps one machine
working as now, and the tests say so.

| Issue | What | Waits on |
| --- | --- | --- |
| DEV-14490 | This machine's name and its issues: `machine` in the config, `mine()` and `open()` in every step and request; unlabelled started issues the primary's, unlabelled new ones open; `A` keeps the label | — |
| DEV-14505 | The claim at the start: claim, read again, label `machine` and `starting` before the worktree, release; sub-issues go with their parent; every ended start takes its label off, and each look drops its own stale ones | DEV-14490 |
| DEV-14508 | Each machine's heartbeat on the board: the `machines` thread, its labels once a minute, the second-primary warning; repos lacking here are skipped when another machine has them | DEV-14490 |
| DEV-14511 | Limits per machine: `machine.agents`, counted with the project's `agents` across machines, starts in progress through `starting` and `review.starting`; a sleeping machine's agents left out of the others' count | DEV-14490, DEV-14505, DEV-14508 |
| DEV-14514 | The screen's requests through the board: `kind=request` with no folder, `request.last` and `request.upto`, each kind's guard against a repeat, hidden from the thread; every thread reader skips them; `u` through the primary's thread | DEV-14490, DEV-14508 |
| DEV-14590 | The screen's checks for another machine's issue: from labels and the owner's heartbeat, not local Rex and git; the owner refuses in the thread | DEV-14514, DEV-14508 |
| DEV-14493 | Landing against the remote: fetch, fast-forward to `origin/main`, rebase, test, push, retry a refused push; worktrees from `origin/main` with `push=true` too; blockers' commits after a fetch | — |
| DEV-14496 | Self-update follows `origin/main` | — |
| DEV-14517 | Once-only jobs on the primary: the keeper, `settle` for unowned issues; the PR poll and Linear look noted for when they're built | DEV-14490, DEV-14508 |
| DEV-14520 | The screen's view of other machines: the machine on the card, state from labels, asleep, the top line, `gt`/`gd` say where | DEV-14508 |
| DEV-14523 | A sleeping machine: stuck clocks from `woke`, `caffeinate` while agents work | DEV-14508 |
| DEV-14526 | Pins: `runs.on=<machine>` on a project or issue | DEV-14505, DEV-14508 |
| DEV-14529 | `board-setup --join`: the board's address, the secret, the machine's name, cap and repos | DEV-14490, DEV-14508 |
| DEV-14532 | Try it: the MacBook joins, a checklist run there, with one project pinned to it first | DEV-14505, DEV-14508, DEV-14511, DEV-14514, DEV-14590, DEV-14493, DEV-14496, DEV-14517, DEV-14520, DEV-14523, DEV-14526, DEV-14529 |

Until DEV-14490, DEV-14505, DEV-14508, DEV-14514, DEV-14517, DEV-14590, DEV-14493, DEV-14526 and
DEV-14496 have landed, **don't start a runner on the MacBook against the lab's board**. Without them
it would start the mini's Todo issues a second time, mark the mini's agents gone, end the mini's
keepers and start its own, and mark issues in repos it lacks `start=failed`. Its screen couldn't
reach the mini's agents. It would take `push`-off repos and land on its own local main, and its
runner would never pick up what the mini lands.
