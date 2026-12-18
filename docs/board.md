# On the board

The board is the state: everything the screen shows and the runner needs after a restart is a
label on an issue's task or a reply in its thread. This is the whole vocabulary.

Each thing, event line and project setting below is a block, a sentence a line (a long sentence goes on
to a new line after its semicolons). Where the order tells the story of an issue, it is kept: a new one
goes beside what it's closest to, never at the end by default.

A label's value is at most 256 characters on one line: the board refuses a longer one, or one with a
line break or other control character. Text the runner takes from elsewhere is made to fit
(`labelText` in `src/labels.ts`): `start.why`, `stuck.msg`, `why` on a failed landing and `leftover` are one line,
cut with `…` (the last two at 200). `resume` can't be cut, so a command too long for it loses its
model and effort flags, and one too long even then isn't kept: the issue's thread says it can only
be re-assigned (DEV-11367).

## Things

### A team

A channel in the config.

### An issue

A task in a team's channel; its first line is the title, the rest the description.

### Its column

Label `status`: backlog, todo, progress, review, done (a canceled task is canceled, a completed one done).

### What it waits for

Its task's needs (`vb tasks needs`): the card's `⊘ DEV-12` (or `⊘ 2`, how many) while any hasn't completed; `B` changes them.

### When it was done

Label `done.at`: when the runner completed its task (DEV-100).
The project keeper's runs and Home's stale update count landings by it; issues done before it have none.

### Done

Its task completed, so what needs it turns ready.
Final: the board can't reopen a completed task, so more work is a follow-up issue, and In Review is the last column an issue moves back out of.

### A project

A thread labelled `kind=project` and `project=<slug>`; first line its name, the rest its description; its latest reply is the update Home and its view show; label `branch=<name>` its branch.

### A project's update

A reply in its thread labelled `kind=update`: the keeper's (`author=keeper`, keyed `update:<slug>:<keeper.at>`, so a retry doesn't post it twice), or one written by hand (`author=lead`).
Its first line stands alone on Home; then Built, In flight, Next and Waiting on you ([The project keeper](agents.md#the-project-keeper)).

### The keeper at work on a project

Labels on its root: `keeper.block`, its pane while it writes the update;
`keeper.opened`, when `keeper.block` was written, what Rex's grace for listing a new pane counts from (DEV-14132);
`keeper.at`, when its last run started, written before its tab opens and kept after it (runs that weren't asked for, and starts that failed, are an hour apart);
`keeper.day`, the last day (YYYY-MM-DD) its morning run ran or was skipped, written with `keeper.at` before its tab opens, so a restart never runs it twice; every project gets it each morning, skipped or not, so the lead's morning brief (DEV-145) can tell skipped from not yet (DEV-14017);
`keeper.facts`, a hash of the facts the last morning run was briefed with, and of how many of the project's issues are done and its latest `done.at`: a morning where it is the same, and the keeper's last run posted its update, is skipped ([The project keeper](agents.md#the-project-keeper));
`keeper.failed`, how many runs in a row ended without an update: at 3 it runs unasked only once an issue lands after its last run (DEV-14132), and an update removes it;
`keeper.posted`, when the last run whose update was posted started: the next run counts landings from it, so a run that posted nothing covers nothing.

### The lead's thread

One thread, labelled `kind=lead`, in the first team's channel (DEV-135, `src/lead-thread.ts`): made when it is first needed (`issue focus "…"` or `issue lead`), keyed `lead-<channel>`, so two that need it at once make one.
Never read as a project or an issue.
Its first message is Jacob's focus note, what he is on this week in his own words, at most 500 characters; `(no focus note yet)` until he sets one.
`focus.at`: when he last set it.
Its replies labelled `author=lead` are the lead's answers, keyed `lead:<the thread>:<lead.at>`, so a retry doesn't post one twice ([The lead](agents.md#the-lead)); its morning brief's is also `kind=morning`, whose first line Home shows (DEV-145).
Its replies without an author are what Jacob wrote to the lead (`i` in its view, `issue lead "…"`, DEV-149).
An answer to an asked run also has `answers`, the ID of his newest message its brief had (its `lead.asked`): what he wrote after the newest `answers` has no answer yet, and is what the next run is for ([Writing to the lead](agents.md#writing-to-the-lead)). IDs, not times, since his message has the board's clock and a run's start the runner's.

### The lead at work

Labels on its thread's root, as a project's keeper's are on its: `lead.block`, its pane while it runs, what `issue suggest` knows it by;
`lead.opened`, when `lead.block` was written;
`lead.at`, when its last run started, written before its tab opens;
`lead.asked`, the ID of Jacob's newest message in the thread that the last asked run's brief had, written with its pane once its tab has opened, when there is one, so a start that never got a tab leaves the message due: a message of his newer than it, and than every answer's `answers`, starts a run (DEV-149);
`lead.failed`, how many runs in a row ended without an answer;
`lead.posted`, when the last run whose answer was posted started;
`lead.facts`, a hash of what the last run's brief was counted from (not its own open suggestions, the log or what was ended), written with its start, asked or not: a morning where it is the same, after a run that posted its answer and with nothing logged, accepted or dropped since `lead.at`, is skipped (DEV-145);
`lead.day`, the last day (YYYY-MM-DD) its morning brief ran or was skipped, written with `lead.at` before its tab opens;
`lead.morning`, the start of its last morning run, so its answer is posted as `kind=morning`;
`morning.at`, when this morning's run began: the first look at or after the config's `morning`, which the brief waits 20 minutes from at most ([The morning brief](agents.md#the-morning-brief));
`seen.at`, when Jacob last opened the lead's view with a morning brief on Home, as an issue's `seen.at` is.

### An issue's project

Label `project=<slug>`.

### A sub-issue

Label `parent=<id>` (`DEV-90` works too); it takes its parent's project, repo (where its agent works, lands and is diffed) and Rex session when it has none of its own.
A parent label that loops (110 and 111 naming each other, or an issue itself) counts as none: each is a card of its own and starts from, is diffed against and lands on main (DEV-10063, DEV-12532).

### Where its agent works

Label `repo=<name>`, a folder from `repos`; else `cwd`.
A name the config hasn't, or whose folder is gone, isn't sent to `cwd`: its start is refused (`start=failed`), and a landing or a hand-off's reviewer comes to Jacob, each with a reply labelled `author=runner`, `kind=repo-missing` saying why ([Where an agent runs](agents.md#where-an-agent-runs)).

### Its assignee

Label `agent=<profile>` (`A`); its agent once started, `rex.block=<pane>`; `start=failed` when its last start failed, twice, with `start.at` (since when) and `start.why` (why, in words, one line): gone once it's assigned again, moved to Todo, started or resurrected ([Starting work](agents.md#starting-work)).

### Its agent's conversation

Label `resume`: the command that resumes it (`["claude","--resume","<id>"]`, plus the model and effort it ran with, when they fit), copied from Rex's resume record while its pane is open;
`sent.upto`: the board ID of the last of Jacob's replies it was sent.

### Its branch

Label `branch=<name>`, checked out in the agent's worktree: written when its agent starts, by its project's rule, and from then the only source of the name (a sub-issue's parent branch is its parent's label).
Pull requests off: `issue-<n>`.
On (`prs`), never the board's key: `linear.branch` as it is when it has one (imported from Linear, DEV-13111), else `eng-482-<slug of the title>` with a Linear key, else the slug alone (lower case, words joined by `-`, at most 40 characters cut at a word), after the config's `branchPrefix`, with `-2`, `-3` when the name is taken here or on the remote.
Named once: renaming the issue doesn't rename it.
An issue started before DEV-12673 with no label is on `issue-<n>`.

### The Linear issue it comes from

Label `linear=ENG-482`: with pull requests on, its branch starts with it, and its agent's brief names it as the only key it may write in commits, code or anything pushed ([The board stays private](review.md#the-board-stays-private)).
An import (`issue linear`, [linear.md](linear.md)) or `issue edit --linear` also sets `linear.id=<Linear's UUID>`, which never changes (what a second import asks by, and the import's idempotency keys: `linear:<uuid>`, a follow-up's `linear:<uuid>:after:<the closed issue's ID>`, the same after an issue the key hands back that is tied to another Linear issue now; one whose issue was deleted, `<key>-after-<its ID>`; one first used in another team's channel, `<key>:in:<channel>`).
With Linear unreadable, `issue edit --linear` sets `linear=` alone, and `linear.branch=<Linear's suggested branch name>`, which branch naming takes ahead of its own;
`linear.at=<time>` last, the newest time read from Linear (the issue's `updatedAt` or its newest comment's): an issue with `linear.id` and no `linear.at` is an import that stopped, which the next import finishes.
`linear.gone=yes`: Linear can't be read for it any more (the look found it missing, and stops asking); `issue edit --linear` takes it off.
The look ([linear.md](linear.md#the-look), DEV-13125) moves `linear.at` after the events it covers, and `linear=` after a team move.

### A question about a change in Linear

Labels `linear.ask=canceled|done|reassigned` and `linear.ask.at` (the change's time), set by the look: a Needs-you row in any open column, Backlog included, whose `enter` is the yes/no.
`linear.ask.key`: its event key's short hash.
Gone at his answer (to that question: one the look changed while he was asked is refused), when Linear no longer says it (withdrawn), when the issue is tied to another Linear issue (with `linear.ask.next`), at a move to Done and at clear-up.
`linear.ask.next`: the questions waiting behind it (canceled outranks done, done outranks reassigned), `<kind>@<hash>@<time>` each, asked by the look once the open one is answered.
`linear.asked`: a short hash of each question's event key the look has asked, space-separated, the newest that fit, so none is asked twice;
a withdrawn one's goes, so the same change made again asks anew.

### What happened in Linear

A reply labelled `kind=linear`, an event: the comments before import (`◇ 4 comments in Linear before import`, keyed `linear:<board issue ID>:<Linear's UUID>:before`), and the look's (a comment, a state, assignee, title, description, team or milestone change, a question withdrawn, missing; keyed `linear:<board issue ID>:comment:<id>`, `…:history:<entry id>:<field>:<new value>`, `…:description:<hash of its text>`, `…:milestone:<Linear milestone's UUID, or none>:<linear.at before>`, `…:withdrawn:<kind>:<at>`, `…:asked:<hash>`, `…:missing`), what it brings folded under its first line.
Its keys name the board issue, since the board refuses a key used in another thread.
The team's words, not Jacob's: never sent to an agent as his (a resurrect's catch-up leaves them out) and said as Linear's in a worker's or reviewer's brief.

### Jacob's move

Labels `waiting=you` and `waiting.at` (set when an agent's turn ends; cleared when he writes, moves it to done, or, on a Done issue, opens its thread, and when a turn opens).
A turn the lead started (its prompt starts `[lead]`) neither takes it away nor sets it: it changes nothing of his.
`waiting=needs` instead when the turn ends naming an unfinished issue it needs and asking him nothing, unless his own message started it (label `turn.jacob`, that turn's `turn.at`, while it's open; such a turn always ends his).
Whether the lead opened a turn is label `turn.lead`, its `turn.at`, written when it opens, judged by the message stamped from its start on.
`needs.owed`: the unfinished issues it needs that the runner has seen while its agent had it, by ID, space-separated. However its last turn ended, the agent is told when they have all landed, which takes the label off, with a reply labelled `author=runner`, `kind=need-landed` ([When what it waits on lands](agents.md#when-what-it-waits-on-lands), DEV-18133).
A reply whose last paragraph starts "Jacob:" is his either way ([What is in Needs you](screen.md#what-is-in-needs-you), DEV-14988).

### A Done issue's agent was resurrected

Label `back=yes` (Jacob wrote to it), so its answers come to Needs you; `seen.at`: when he last saw one or wrote.
All gone once it's cleared up ([Writing to a Done issue](agents.md#writing-to-a-done-issue)).

### A Done (or canceled) issue isn't cleared up

Labels `leftover=<why>` and `leftover.at`, gone when its tab and worktree are;
its thread's note is a reply labelled `author=runner`, `kind=leftover` ([A clear-up that's refused](agents.md#a-clear-up-thats-refused)).

### Its agent's open turn

Label `turn.at`: when it started (a message, a start, or, for the agent working on its own, when Rex saw it start); gone once its reply is posted.
`turn.note`, the same time, when the turn is the worker's answer to a reviewer's approval note: that answer doesn't wait for Jacob afresh.

### A delivery called failed

Label `undelivered=<what>@<turn>@<failed>[@<reply>]`, set with what the failure did (the issue to Jacob, a turn given back): what the runner pasted into its agent's prompt and didn't see arrive in time (`findings|note|merge-error|message`), the turn its delivery opened, when it was called failed (what the 10 minutes it may still arrive in count from), and for Jacob's message his reply's ID (for `sent.upto`);
`undelivered=unpasted` when it was never pasted.
If a pasted one shows up in the agent's transcript later, or the agent starts working, the failure is taken back;
an unpasted one (or one whose agent starts work over 10 minutes after it failed) only loses `waiting=you` when a turn opens.
Jacob's message whose agent starts work is `message-started` until its transcript shows it: its turn opens and `waiting=you` goes, but `sent.upto` and the thread's "reached the agent after all" wait for that proof.
`undelivered.kept`: what failed findings took off that success keeps (`review.asked`, his standing approval), as JSON, put back with the worker's round.
Gone then, or once a new round, message, start or resurrect starts ([Where an agent runs](agents.md#where-an-agent-runs)).

### Whether that turn asked Jacob something

Label `asked=yes|no`, written when the turn ends (a question mark in the reply's last paragraph).

### Its agent is stuck

Labels `stuck=working|blocked|stopped|gone`, `stuck.at` (when the runner judged it so), `stuck.msg` (a question waiting in its tab); gone once it moves on ([Stuck agents](agents.md#stuck-agents)).

### An agent's reply

A reply labelled `author=<profile>` (posted by the runner as Jacob: the `agent` caller may only post in `work`), with the turn as its idempotency key.

### Its agent's hand-off

A reply labelled `author=<profile>` and `kind=summary` (`issue ready`), keyed by the request, and labelled `turn=<turn.at>` when a turn is open: the same request replayed, or the same text handed off again in that turn, isn't posted twice;
shown as the event `◑ claude: ready for review` (Events in the thread, below).
`rebased=<commit>` and `rebased.onto=<base>` when its branch was rebased onto its base first (that base's commit, and the base as named: `main`, `origin/main`, a parent's branch), or `rebased=no`, `rebased.onto` and `why` when uncommitted work kept it from that (a rebase or merge under way refuses the hand-off) ([Rebased at hand-off](review.md#rebased-at-hand-off), DEV-15260).
A hand-off refused because the rebase conflicts posts no summary, only a note from the runner (`author=runner`, keyed `handoff-conflict:<request>`).

### Its review

Labels `review=agent|you|pr` (who has it, the card's mark; `pr`: approved, with pull requests on, `team` before DEV-12608; `handoff` while it waits to land or, with pull requests on, for its worker's turn to end, `review.by=agent|none|jacob|you` saying who cleared it, `you` for Jacob's own `a` while its PR's description is written), `reviewer=<profile>`, `review.round`;
while the reviewer works `review.block` and `review.at`;
`review.head`, the branch's commit it read (`+dirty` with uncommitted changes), so a second hand-off of the same work stays in Jacob's review;
`review.fix` while the worker answers findings;
`review.asked` when Jacob asked for it (`R`);
`review.due`, since when its review waits for room in its project (`agents`, with `review=agent`), gone once the reviewer starts (DEV-13287);
`review.rebase=1` while a rebase review is under way, and `review.skip=<commit>` on one cleared to land without a review, its hand-off only rebasing the approved commits (DEV-14231): the branch's commit that check compared, which it must still be at when it lands, or it is checked again (DEV-14604);
`tests.passed=<tree>` and `tests.at`, set at hand-off and when its reviewer starts when the project's tests passed on exactly the branch's code, run by the board (the code's fingerprint and when; gone when there was no such pass, DEV-14206: [review.md](review.md#test-results-as-evidence)).

### A review's verdict

A reply labelled `author=<reviewer profile>`, `kind=review`, `verdict=approve|changes|unclear`, `round` (its place in the run of fix rounds), `number` (its place among the issue's reviews, which the thread shows: rounds start again after `x` or a failed landing), `to=worker|you` (where it sent the issue);
`scope=rebase` on a rebase review's (DEV-14231).

### A rebase check

After an approved landing's rebase failed, the worker's next hand-off gets a reply labelled `author=runner`, `kind=rebase-check`, `scope=identical|rebase|full` (no review, a rebase review, a full one) and `why` ([After a rebase](review.md#after-a-rebase)).

### What the board refused

A reply labelled `author=runner`, `kind=refused`: a write of the runner's for this issue that will never work, and why; said once.

### The runner's other notes

Replies labelled `author=runner` and `kind=setup-failed` (the repo's worktree setup hook failed), `kind=update-failed` (the runner didn't move onto what this issue's merge brought), `kind=undelivered` (Jacob's message didn't reach its agent).

### Jacob asked for changes

His reply labelled `kind=changes` (`x`, in his review).

### Filed by an agent

Label `from=<key>`, the issue it was filed from (`issue new`); that issue's thread notes it in a reply labelled `author=<profile>`, `kind=filed`, `filed=<id>`.

### A follow-up

Label `follows=<id>`, the Done issue it follows, and `follows.req`, the request that made it (`issue follow-up`);
on the Done issue, `followed=<id>` and a reply labelled `author=runner`, `kind=follow-up`.

### Its approval

Jacob's reply `Approved.` labelled `kind=approval`, `by=jacob`;
while the runner lands it, labels `merge=running` and `merge.at`;
then a reply labelled `author=runner`, `kind=merged`, `by=jacob|<reviewer profile>|none`, `into`, `commits`, `already=yes`, `pushed=yes` (or `kind=merge-failed`, `why=<the error>`);
`stands=<when he approved>` on a landing his approval from before a fix let through;
`scope=identical` on one that landed with no review, its fix only a rebase with the same patches;
`tests.at=<when>` on one whose tests weren't run again, since they had passed on exactly the rebased code then (DEV-14206).

### Its pull request

With pull requests on (DEV-12682): `pr.text`, the turn (its `turn.at`) in which its worker writes the PR's description, whose end opens the PR;
`pr.sent`, that turn's `turn.at` once its message has reached the worker (without it, a restarted runner gives the issue back);
`pr.tries`, how many times it was asked again because the description named the board;
then `pr=<number>`, `pr.state=draft|ready|merged|closed`, `pr.head=<sha>` (the commit the runner last pushed to the branch: the lease for its next push, written as soon as it is pushed), `pr.push=<sha>` (the commit it is about to push, written just before, gone with `pr.head`'s write, so a stop between them doesn't block the next push), and a reply labelled `author=runner`, `kind=pr`, `event=opened`, `pr`, `url`, `commits`, keyed `pr:<issue>:<number>` ([Opening the pull request](review.md#opening-the-pull-request)).
After that the PR poll (DEV-12691) writes `pr.state` when GitHub's changes (a draft or closed is a Needs-you row), with `pr.at`, when it changed (as GitHub's timeline says; the opening writes it too), which is how old that row is, and `pr.by`, who made it a draft again or closed it, which that row names (DEV-12700; gone with any other move); `pr.ready=<request id>` while Jacob's `a` on a draft is being done (`gh pr ready`, DEV-12700), so a restarted runner does it again; with a reply `kind=pr`, `event=ready|draft|closed|reopened`, `pr`, `url`, `by`, keyed `pr:<issue>:<number>:<event>:<the timeline event's ID>`;
merged is `kind=merged` with `into`, `by` (who merged it), `pr`, `url`, `commits`, keyed `pr:<issue>:<number>:merged`, and Done ([Following the pull request](review.md#following-the-pull-request)).
A PR linked by the Linear key or branch (DEV-12726) goes on `pr` after the runner's own (`pr=14,21`: those that close it) or on `pr.ref=<numbers>` (those that only refer to it), with a reply `kind=pr`, `event=linked`, `pr`, `url`, `by` (its author), `link=close|ref`, `via` (the Linear key or branch that named it), keyed `pr:<issue>:<number>:linked`;
`pr.branch=<number>`, the linked PR whose head is its own branch (a teammate's PR from the agent's pushed branch): its merge counts as the agent's work merged, and the hand-off no longer rebases the branch, gone when it's unlinked;
`pr.merged=<numbers>`, those of either list that have merged (a closing one's merge is `kind=merged` as above, keyed the same, its text saying what it waits for or that Done is his; a referring one's is `kind=pr`, `event=merged`);
one closed without merging leaves its list, with `kind=pr`, `event=unlinked`, keyed `pr:<issue>:<number>:unlinked`;
and `pr.ask=<number>`, `pr.ask.at`, when the last PR that closes it merged while it wasn't at `review=pr`: a Needs-you row asking whether it's Done, gone with his answer ([PRs linked by their Linear key or branch](review.md#prs-linked-by-their-linear-key-or-branch)).
While it's open (DEV-12697, [Checks, conflicts and fixes](review.md#checks-conflicts-and-fixes)): its failing checks sent to the worker are a reply `kind=pr`, `event=checks`, `pr`, `url`, `why`, keyed `ci:<issue>:<head commit>`, with `pr.ci=<head commit>` so that commit's failures go once;
its branch brought up to date is `event=updated`, `into` (its base), `scope=rebase|merge`, keyed `pr:<issue>:<number>:updated:<sha>`;
a fix pushed to it is `event=pushed`, `commits`, keyed `pr:<issue>:<number>:pushed:<sha>`;
an update or push that failed is `event=failed`, `why`;
`pr.updating=<the PR's head>` while its branch is being brought up to date, `<the PR's head> <the commit it made>` once rebased or merged (found after a stop, that update is undone only when the branch is exactly that commit, else the issue is Jacob's);
a fix or Jacob's `a` with nothing new to push, back with its PR, is `event=back`;
someone else's push to its branch is `event=theirs`, `by`, keyed `pr:<issue>:<number>:theirs:<sha>`, with `pr.theirs=<who>` (Jacob's Needs-you row while he's waited for; gone with the runner's next push) and `pr.head` their commit, the next push's lease.
Teammates' feedback on a ready PR (DEV-12718, [Teammates' feedback](review.md#teammates-feedback)): `pr.seen.comment`, the newest PR comment its worker has given its view on (GitHub's number), and `pr.seen.review=<when>/<id>,<id>`, the newest review by when it was submitted, with the reviews submitted then (never by number: GitHub numbers a review when it is started, so one sent after another may have the lower number; its line comments come with it);
`pr.view`, the turn (its `turn.at`) in which the worker gives its view, `pr.view.sent`, the same once the message has reached it (without it, a restarted runner drops the turn and asks again; another turn replacing it drops it too), and `pr.view.upto=<comment>;<review>`, what it covers, each as its `pr.seen` label has it, which become `pr.seen.*` when the view comes;
`pr.feedback`, when the view came: Jacob's go is awaited (`● PR #14`, a Needs-you row, while the PR is ready: closed or a draft again says so first) until his `x` or `a`, and `pr.feedback.what`, what the feedback was (`sam asked for changes on PR #14`);
with a reply `kind=pr`, `event=feedback`, `pr`, `url`, `what` (the event's line), `change` and `push.back` (how many changes the worker would make and push back on, when its answer says), keyed `pr:<issue>:<number>:feedback:<pr.view.upto>`, and his `a` on it a reply `kind=pr`, `event=kept`, `pr`, `by=jacob`, keyed `pr-kept:<issue>:<number>:<pr.feedback>`.

### Parked

With `pr.open=manual` (DEV-17906): `parked=<when>` from his approval until its PR's opening starts, a fact rather than a status: the issue stays In Review with no `review` label, its task open, so nothing that needs it starts and Linear (which follows the PR) doesn't move; the screen draws it at the top of Done.
The approval is a reply `author=runner`, `kind=parked`, keyed `parked:<issue>:<when>`.
`parked.head=<sha>`, the commit its branch was at when approved (a branch that has moved since goes back to his review at `O`, not to a PR), and `parked.block`, the tab parking closes (a stop before the close is finished by the next look, and only that tab), both gone when the opening starts.
`parked.open=<when>` once he asks to open its PR (`O`, `issue pr`): kept through any fix the opening sends to the worker, so the next approval opens the PR rather than parking it again; gone when the PR opens ([review.md](review.md#parked-approved-its-pr-opened-later)).

### Where it landed

Labels `landed=<main branch>`, the main a landing fast-forwarded (never a parent's branch), `landed.sha=<commit>`, what it put there, and `landed.pushed=yes` once origin has it: that landing pushed it, or the runner saw `origin/<main>` (as git last knew it: a push by hand moves it) contain that commit later (DEV-17906, `src/runner/pushed.ts`, every 5 minutes). A Done card with `landed` and no `landed.pushed` shows `● main (not pushed)`.
Issues landed before these have neither.

### A landing whose tests failed, back with its worker

Labels `merge.head`, the branch's commit they failed on, `merge.by` (jacob, agent, none) and `merge.turn`, the turn the merge error opened: that turn (moved to the turn a late-arriving merge error opens) ending with the branch still on that commit lands it again, with a reply labelled `author=runner`, `kind=land-again`, and any other turn's end takes them off;
`merge.again=1` once it has, kept until the next hand-off or landing, so it's landed again once between hand-offs.
Gone at a hand-off or a message from Jacob ([review.md](review.md#a-landing-that-failed-outside-the-code), DEV-14988).

### His approval, while it stands

Labels `approved=jacob` and `approved.at` from his `a` until it lands or stops standing ([Review](review.md#an-approval-stands-through-a-fix));
`approved.fails`, how many landings failed since;
`approved.drop`, the needs he said to drop;
`approved.head` and `approved.base`, the branch's commit and the commit of main it was cut from, kept when a landing's rebase conflicted, for his standing approval or the reviewer's with his review off, so the worker's rebase is compared with them ([After a rebase](review.md#after-a-rebase), DEV-14231).

### A to-do for Jacob

A task in a team's channel labelled `kind=todo` and `assignee=jacob` (DEV-160): something only he can do, not an issue, so it has no `status`, column or agent.
Its first line is what to do, the rest why; `project=<slug>` when it belongs to one, `due=<2026-12-20>` when it has a date, `from=<key>` the issue it came from (`t` in that issue's thread).
An issue in Todo, In Progress or In Review whose task needs it waits on him: the to-do is in Needs you ([To-dos](screen.md#to-dos)).
Done (`x`): Jacob's note, if he wrote one, is a reply on it;
each unfinished issue that waits is told in its thread by a reply labelled `todo=<the to-do's ID>` (`Done: <title>` and the note, sent on to its agent when that runs; once per note, so `x` again after a refusal tells a changed note and not the same one twice);
only then its task completes, so what needs it turns ready with the note already in its thread.

### A suggestion

A task in a team's channel labelled `kind=suggestion` (DEV-147, `src/suggestions.ts`): a change, or up to eight that belong together, that the runner, a project's keeper or the lead puts to Jacob, who accepts or drops all of it at once.
Not an issue, so it has no `status`, column or agent, and nothing reads it as one.
Its first line is what accepting does, written by code from its parts, never by the agent; the rest is why, the agent's words.
`by=runner|keeper|lead`, who made it (the runner's from its counted rules, [agents.md](agents.md#the-runners-own-counted-rules));
`part.1`, `part.2`… (`part` and its number) one change each, `<act> <issue's ID> <value>` (`move 14490 todo opus`), or `<act> <title>` for `new` and `todo`, which stand alone; the acts are `assign`, `cancel`, `milestone`, `move`, `needs` (`+<id>` or `-<id>`), `new` (an issue, in Backlog) and `todo` (a to-do for Jacob);
`project=<slug>` when its parts are in one project;
`together=yes` when it was filed as all or none (`issue suggest --together`);
`ended=accepted|dropped|withdrawn` and `ended.at` once it ends, none while it is open.
Accepted, its task completes; dropped or withdrawn, it is canceled.
Filed once per idempotency key, `suggestion-<hash of its parts, sorted, and for a new or todo its project>-<how many earlier ones of the same parts no longer count>` (accepted, withdrawn, or dropped with the drop lapsed): the board hands back what a key first made, even canceled, so a dropped one stays dropped.
A drop holds for good, but 7 days for starting an issue (`assign`, a `move` to Todo, whatever the profile), and counts for each of its parts wherever one turns up next ([Suggestions](agents.md#suggestions)).
An issue or to-do a `new` or `todo` part made carries `from=<the suggestion's key>` and was created with the key `suggested:<its ID>`, so it is made once.
Accepting or a withdrawal posts what happened as a reply on it.

### A milestone

A reply in its project's thread labelled `kind=milestone`, `milestone=<slug>` (made from its name when it's made, `work-laptop`, and kept when it's renamed), `order=<n>` (its place among the project's milestones, lowest first) and maybe `target=<YYYY-MM-DD>` (shown, nothing enforced).
Its text is its name, then `Done when: …`.
One made from a Linear project's milestone also has `linear.milestone=<Linear's UUID>`, what an import finds it by, so a rename in Linear doesn't make a second ([Milestones from Linear](linear.md#milestones-from-linear), DEV-16779).
Never the project's update: Home and its view show the latest reply that isn't one.
Its progress, whether it's finished and which is current are counted from its issues, never written ([Milestones](screen.md#milestones), DEV-13974).

### An issue's milestone

Label `milestone=<slug>`, one of its project's (a sub-issue's project is its parent's); at most one, and none is fine.
On a to-do of Jacob's too, which then counts toward it.
One its project doesn't define is shown as unknown.
An agent's follow-up gets none.
An issue imported from Linear also has `linear.milestone=<UUID>` when its Linear issue is in a milestone its board project takes: the one its milestone here last followed, so the look tells a move in Linear from one made here ([linear.md](linear.md#milestones-from-linear)).
`linear.milestone.away=<UUID>`: a Linear milestone it is in that its board project doesn't take (no project, or its Linear project goes to another), said once in its thread; gone once it follows Linear again.

### A project's settings

Labels on its root, each a block under [Project settings](#project-settings);
the keeper's `keeper.block`, `keeper.opened`, `keeper.at`, `keeper.day`, `keeper.facts`, `keeper.failed` and `keeper.posted` are there too, but aren't settings.

### A day of the log

A thread in the log channel (the config's `log.channel`, `log` unless it says), labelled `kind=log` and `day=<YYYY-MM-DD>`, posted with the idempotency key `log-<day>` by whoever logs the day's first entry ([The daily log](log.md)).

### An entry in the log

A reply in its day's thread labelled `entry=note|meeting|decision|done|summary`, and `project=<slug>` when it belongs to one;
`author=<profile>` when an agent wrote it (`issue log`, keyed `log:<request>`: [What agents log](log.md#what-agents-log)), `author=runner` for a `done` entry made from a board event ([What the runner logs](log.md#what-the-runner-logs)), none when Jacob did.

## Events in the thread

Jacob's approval, a reviewer's verdict, a landing (or a failed one) and a hand-off (`issue ready`)
are events, not messages: one line each in its own colour, rendered by the reply's `kind`, not by who
posted it (`src/events.ts`). Their longer text is folded under the line (`▸ findings: …`); `{ }`
focus one and `enter` opens or folds it; an opened one scrolls its line to the top of the thread, so
long findings read from the start (DEV-10407).

- `✓ you approved · merged into main (3 commits) · 20:05`
  - Kind: an approval followed by its landing: one line
  - Colour: success

- `✓ your approval (14 Dec 20:01) stands · merged into main (3 commits) · 21:10`
  - Kind: a landing after a fix the reviewer passed
  - Colour: success

- `✓ you approved · 20:01`
  - Kind: an approval on its own (still landing, or it didn't)
  - Colour: success

- `✓ claude approved (review 2) · 20:01`, findings folded
  - Kind: `review`, `verdict=approve`
  - Colour: success

- `✕ claude asked for changes (review 1) · sent to the worker`, findings folded
  - Kind: `review`, `verdict=changes`
  - Colour: warning

- `◑ claude: ready for review`, the summary folded; `· rebased onto main (1a2b3c4)` or `· not rebased onto main: its worktree has uncommitted changes` after it
  - Kind: `summary`, with `rebased`, `rebased.onto`, `why` (DEV-15260)
  - Colour: accent

- `✕ didn't merge: <why>`, the details folded
  - Kind: `merge-failed`
  - Colour: error

- `↻ a rebase review: the same commits, changed only in their conflicts (src/a.ts)` (or `↻ a full review: <why>`, `↻ rebase only, identical patches: no review`)
  - Kind: `rebase-check`, `scope=identical|rebase|full`, `why` (DEV-14231)
  - Colour: accent

- `✓ claude: the rebase keeps both sides (rebase review 3)`; `✕ claude asked for changes to the rebase (rebase review 3)`
  - Kind: `review` with `scope=rebase`
  - Colour: success, warning

- `✓ rebase only, identical patches: landed without review · merged into main (2 commits)`
  - Kind: `merged` with `scope=identical`
  - Colour: success

- `◇ draft PR #14 opened · 3 commits`, its address and the details folded
  - Kind: `pr`, `event=opened`
  - Colour: accent

- `✓ you approved · merged into main (3 commits) · tests: passed on this code at 16:42`
  - Kind: `merged` with `tests.at`: its tests had passed on exactly this code, so they weren't run again
  - Colour: success

- `◇ PR #14 marked ready for review by sam: the team's`; `◇ PR #14 reopened by sam`
  - Kind: `pr`, `event=ready|reopened`, `by`
  - Colour: info

- `● PR #14 is a draft again (lee): yours`
  - Kind: `pr`, `event=draft`
  - Colour: warning

- `✕ PR #14 closed without merging by sam`
  - Kind: `pr`, `event=closed`
  - Colour: error

- `◇ sam asked for changes on PR #14 · claude would change 2, push back on 1`, the feedback and the view folded
  - Kind: `pr`, `event=feedback`, `what`, `change`, `push.back`
  - Colour: warning

- `◇ no changes: PR #14 is the team's again`
  - Kind: `pr`, `event=kept`
  - Colour: info

- `✓ PR #14 merged by sam into main · 3 commits`, the address folded
  - Kind: `merged` with `pr`
  - Colour: success

Replies from before the labels: an unlabelled `Approved.` stays a message; `kind=merge` is a landing
(its name before `merged`); a landing without `into` shows its first line; a failed one without `why`
takes it from its text.

A card in In Review shows the reviewer's latest verdict (`✓ claude`, or on a later round
`✕ claude 2/4`, out of its project's `review.rounds`) as its mark only when nothing else is: beside
`● you`, a PR's mark (`◇ PR #14`), `◌ to merge`, `◇ reviewer` or a blocker it would be a second mark,
so it is on the Home row and in the thread instead. Not once the worker has handed off again (a new
review is due), and never over something live (a question in a tab, merging, stuck, a review
running). The one exception to one mark is Jacob's approval standing through a fix: a dim `✓ you`
comes last, when it fits whole (`◇ claude ✓ you`, `⠹ reviewing ✓ you`).

## Project settings

Labels on a project's root (`vb label <root> prs=on` and so on).
A setting the project doesn't set comes from its repo's entry in the config (`settings`, DEV-16777, [config.md](config.md#a-repos-settings)), by the folder its issue works in; an issue with no project takes its repo's alone.
Every one below but `agents` and `branch` can come from there; a project's own label always wins.

### `review.agent`

Agent review (the reviewer after each hand-off): `off`/`false` turns it off (on when unset).

### `review.you`

Jacob's review: `off`/`false` turns it off (on when unset), so the reviewer's approval goes on without him.

### `review.rounds=<n>`

How many agent reviews run before changes requested go to Jacob: a whole number, at least 1 (default 4; anything else is ignored for the default, and said in the runner's tab).
Before the last, changes go back to the worker ([Agent review](review.md#agent-review)).

### `prs`

Pull requests: `on` (anything but `off`/`false`) sends approved work to a draft pull request rather than landing it on main (off when unset): the runner never moves or pushes main, and only a sub-issue lands, on its parent's branch ([Opening the pull request](review.md#opening-the-pull-request)).
`review.team`, its name before DEV-12608, still reads as `prs`.

### `pr.open`

When approving opens the pull request, with pull requests on (DEV-17906): `auto` (the default) at once, as above; `manual` parks it: its branch is kept, committed, with its worktree, nothing is pushed and no PR opens, its agent's tab closes, and it waits at the top of Done (`⏸ parked · branch · 3d`) until Jacob opens it (`O`, `issue pr`) ([Parked: approved, its PR opened later](review.md#parked-approved-its-pr-opened-later)).

### `pr.update`

How an open pull request's branch is brought up to date when it conflicts with its base, or is behind a base that must be up to date to merge: `rebase` (the default: rebased onto `origin/<base>` and pushed with the lease) or `merge` (`origin/<base>` merged in and pushed, nothing rewritten, for a team that reads commit by commit) ([Checks, conflicts and fixes](review.md#checks-conflicts-and-fixes)).

### `branch=<name>`

The project's branch, shown in its view (unset: `main`).
Only shown so far: issues still land on their repo's main branch.

### `approval`

`each-time`: every landing needs Jacob's `a`.
Unset, his approval stands through a fix the reviewer passes ([Review](review.md#an-approval-stands-through-a-fix)).

### `push=true`

A landing on main pushes it to `origin` first (so a refused push lands nothing);
a sub-issue lands on its parent's branch when the parent has one (only an agent that worked on the parent itself makes it), which stays local;
else on main like any other.

### `agents=<n>`

How many agents may run in the project at once, workers and reviewers together (default 3).
A start waits in Todo, the current milestone's first, then oldest first ([Start order](agents.md#start-order));
a review that's due waits In Review (`review.due`) and goes before any start when one finishes.
A worker answering a review's findings is already running and needs no room.
The keeper doesn't count: it isn't an issue's agent, and runs one short turn at a time.
A repo's `agents` (on its entry in the config, not here) is a cap of its own beside this one, counted across all its projects ([config.md](config.md#a-repos-settings)): it never stands in for a project's unset `agents`.

### `working.limit=<minutes>`

How long an agent's turn may run before it counts as stuck (default 60), once it has also gone quiet for 20 minutes ([Stuck agents](agents.md#stuck-agents)).

### `test=<command>`

The tests a landing runs (`sh -c`, in the worktree); `none` for none.
Unset: the repo's `package.json` test script (installing its packages first in a fresh worktree), else `make test`, else no tests, which the thread says.
It runs in one of the machine's test slots, ahead of agents' runs waiting, unless it replays a pass from board-screen's test cache, which needs none ([config.md](config.md#test-slots)).
