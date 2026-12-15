# On the board

The board is the state: everything the screen shows and the runner needs after a restart is a
label on an issue's task or a reply in its thread. This is the whole vocabulary.

A label's value is at most 256 characters on one line: the board refuses a longer one, or one with a
line break or other control character. Text the runner takes from elsewhere is made to fit
(`labelText` in `src/labels.ts`): `stuck.msg`, `why` on a failed landing and `leftover` are one line,
cut with `…` (the last two at 200). `resume` can't be cut, so a command too long for it loses its
model and effort flags, and one too long even then isn't kept: the issue's thread says it can only
be re-assigned (DEV-11367).

| Thing | Is |
| --- | --- |
| a team | a channel in the config |
| an issue | a task in a team's channel; its first line is the title, the rest the description |
| its column | label `status`: backlog, todo, progress, review, done (a canceled task is canceled, a completed one done) |
| what it waits for | its task's needs (`vb tasks needs`): the card's `⊘ DEV-12` (or `⊘ 2`, how many) while any hasn't completed; `B` changes them |
| when it was done | label `done.at`: when the runner completed its task (DEV-100). The project keeper's runs and Home's stale update count landings by it; issues done before it have none |
| done | its task completed, so what needs it turns ready. Final: the board can't reopen a completed task, so more work is a follow-up issue, and In Review is the last column an issue moves back out of |
| a project | a thread labelled `kind=project` and `project=<slug>`; first line its name, the rest its description; its latest reply is the update Home and its view show; label `branch=<name>` its branch |
| a project's update | a reply in its thread labelled `kind=update`: the keeper's (`author=keeper`, keyed `update:<slug>:<keeper.at>`, so a retry doesn't post it twice), or one written by hand (`author=lead`). Its first line stands alone on Home; then Built, In flight, Next and Waiting on you ([The project keeper](agents.md#the-project-keeper)) |
| the keeper at work on a project | labels on its root: `keeper.block`, its pane while it writes the update; `keeper.at`, when its last run started, written before its tab opens and kept after it (runs that weren't asked for, and starts that failed, are an hour apart); `keeper.posted`, when the last run whose update was posted started: the next run counts landings from it, so a run that posted nothing covers nothing |
| an issue's project | label `project=<slug>` |
| a sub-issue | label `parent=<id>` (`DEV-90` works too); it takes its parent's project, repo (where its agent works, lands and is diffed) and Rex session when it has none of its own. A parent label that loops (110 and 111 naming each other, or an issue itself) counts as none: each is a card of its own and starts from, is diffed against and lands on main (DEV-10063, DEV-12532) |
| where its agent works | label `repo=<name>`, a folder from `repos`; else `cwd`. A name the config hasn't, or whose folder is gone, isn't sent to `cwd`: its start is refused (`start=failed`), and a landing or a hand-off's reviewer comes to Jacob, each with a reply labelled `author=runner`, `kind=repo-missing` saying why ([Where an agent runs](agents.md#where-an-agent-runs)) |
| its assignee | label `agent=<profile>` (`A`); its agent once started, `rex.block=<pane>`; `start=failed` when its last start failed |
| its agent's conversation | label `resume`: the command that resumes it (`["claude","--resume","<id>"]`, plus the model and effort it ran with, when they fit), copied from Rex's resume record while its pane is open; `sent.upto`: the board ID of the last of Jacob's replies it was sent |
| its branch | label `branch=<name>`, checked out in the agent's worktree: written when its agent starts, by its project's rule, and from then the only source of the name (a sub-issue's parent branch is its parent's label). Pull requests off: `issue-<n>`. On (`prs`), never the board's key: `linear.branch` as it is when it has one (imported from Linear, DEV-13111), else `eng-482-<slug of the title>` with a Linear key, else the slug alone (lower case, words joined by `-`, at most 40 characters cut at a word), after the config's `branchPrefix`, with `-2`, `-3` when the name is taken here or on the remote. Named once: renaming the issue doesn't rename it. An issue started before DEV-12673 with no label is on `issue-<n>` |
| the Linear issue it comes from | label `linear=ENG-482`: with pull requests on, its branch starts with it, and its agent's brief names it as the only key it may write in commits, code or anything pushed ([The board stays private](review.md#the-board-stays-private)). An import (`issue linear`, [linear.md](linear.md)) or `issue edit --linear` also sets `linear.id=<Linear's UUID>`, which never changes (what a second import asks by, and the import's idempotency keys: `linear:<uuid>`, a follow-up's `linear:<uuid>:after:<the closed issue's ID>`, the same after an issue the key hands back that is tied to another Linear issue now; one whose issue was deleted, `<key>-after-<its ID>`; one first used in another team's channel, `<key>:in:<channel>`). With Linear unreadable, `issue edit --linear` sets `linear=` alone, and `linear.branch=<Linear's suggested branch name>`, which branch naming takes ahead of its own; `linear.at=<time>` last, the newest time read from Linear (the issue's `updatedAt` or its newest comment's): an issue with `linear.id` and no `linear.at` is an import that stopped, which the next import finishes. `linear.gone=yes`: Linear can't be read for it any more; `issue edit --linear` takes it off |
| what happened in Linear | a reply labelled `kind=linear`, an event: the comments before import (`◇ 4 comments in Linear before import`, keyed `linear:<board issue ID>:<Linear's UUID>:before`, each comment folded under it). Its keys name the board issue, since the board refuses a key used in another thread. The team's words, not Jacob's: never sent to an agent as his (a resurrect's catch-up leaves them out) and said as Linear's in a worker's or reviewer's brief |
| Jacob's move | labels `waiting=you` and `waiting.at` (set when an agent's turn ends; cleared when he writes, moves it to done, or, on a Done issue, opens its thread) |
| a Done issue's agent was resurrected | label `back=yes` (Jacob wrote to it), so its answers come to Needs you; `seen.at`: when he last saw one or wrote. All gone once it's cleared up ([Writing to a Done issue](agents.md#writing-to-a-done-issue)) |
| a Done (or canceled) issue isn't cleared up | labels `leftover=<why>` and `leftover.at`, gone when its tab and worktree are; its thread's note is a reply labelled `author=runner`, `kind=leftover` ([A clear-up that's refused](agents.md#a-clear-up-thats-refused)) |
| its agent's open turn | label `turn.at`: when it started (a message, a start, or, for the agent working on its own, when Rex saw it start); gone once its reply is posted. `turn.note`, the same time, when the turn is the worker's answer to a reviewer's approval note: that answer doesn't wait for Jacob afresh |
| a delivery called failed | label `undelivered=<what>@<turn>@<failed>[@<reply>]`, set with what the failure did (the issue to Jacob, a turn given back): what the runner pasted into its agent's prompt and didn't see arrive in time (`findings\|note\|merge-error\|message`), the turn its delivery opened, when it was called failed (what the 10 minutes it may still arrive in count from), and for Jacob's message his reply's ID (for `sent.upto`); `undelivered=unpasted` when it was never pasted. If a pasted one shows up in the agent's transcript later, or the agent starts working, the failure is taken back; an unpasted one (or one whose agent starts work over 10 minutes after it failed) only loses `waiting=you` when a turn opens. Jacob's message whose agent starts work is `message-started` until its transcript shows it: its turn opens and `waiting=you` goes, but `sent.upto` and the thread's "reached the agent after all" wait for that proof. `undelivered.kept`: what failed findings took off that success keeps (`review.asked`, his standing approval), as JSON, put back with the worker's round. Gone then, or once a new round, message, start or resurrect starts ([Where an agent runs](agents.md#where-an-agent-runs)) |
| whether that turn asked Jacob something | label `asked=yes\|no`, written when the turn ends (a question mark in the reply's last paragraph) |
| its agent is stuck | labels `stuck=working\|blocked\|stopped\|gone`, `stuck.at` (when the runner judged it so), `stuck.msg` (a question waiting in its tab); gone once it moves on ([Stuck agents](agents.md#stuck-agents)) |
| an agent's reply | a reply labelled `author=<profile>` (posted by the runner as Jacob: the `agent` caller may only post in `work`), with the turn as its idempotency key |
| its agent's hand-off | a reply labelled `author=<profile>` and `kind=summary` (`issue ready`), keyed by the request, and labelled `turn=<turn.at>` when a turn is open: the same request replayed, or the same text handed off again in that turn, isn't posted twice; shown as the event `◑ claude: ready for review` (Events in the thread, below) |
| its review | labels `review=agent\|you\|pr` (who has it, the card's mark; `pr`: approved, with pull requests on, `team` before DEV-12608; `handoff` while it waits to land, `review.by=agent\|none\|jacob` saying who cleared it), `reviewer=<profile>`, `review.round`; while the reviewer works `review.block` and `review.at`; `review.head`, the branch's commit it read (`+dirty` with uncommitted changes), so a second hand-off of the same work stays in Jacob's review; `review.fix` while the worker answers findings; `review.asked` when Jacob asked for it (`R`); `review.due`, since when its review waits for room in its project (`agents`, with `review=agent`), gone once the reviewer starts (DEV-13287); `review.rebase=1` while a rebase review is under way, and `review.skip=identical` on one cleared to land without a review, its hand-off only rebasing the approved commits (DEV-14231) |
| a review's verdict | a reply labelled `author=<reviewer profile>`, `kind=review`, `verdict=approve\|changes\|unclear`, `round` (its place in the run of fix rounds), `number` (its place among the issue's reviews, which the thread shows: rounds start again after `x` or a failed landing), `to=worker\|you` (where it sent the issue); `scope=rebase` on a rebase review's (DEV-14231) |
| a rebase check | after an approved landing's rebase failed, the worker's next hand-off gets a reply labelled `author=runner`, `kind=rebase-check`, `scope=identical\|rebase\|full` (no review, a rebase review, a full one) and `why` ([After a rebase](review.md#after-a-rebase)) |
| what the board refused | a reply labelled `author=runner`, `kind=refused`: a write of the runner's for this issue that will never work, and why; said once |
| the runner's other notes | replies labelled `author=runner` and `kind=setup-failed` (the repo's worktree setup hook failed), `kind=update-failed` (the runner didn't move onto what this issue's merge brought), `kind=undelivered` (Jacob's message didn't reach its agent) |
| Jacob asked for changes | his reply labelled `kind=changes` (`x`, in his review) |
| filed by an agent | label `from=<key>`, the issue it was filed from (`issue new`); that issue's thread notes it in a reply labelled `author=<profile>`, `kind=filed`, `filed=<id>` |
| a follow-up | label `follows=<id>`, the Done issue it follows, and `follows.req`, the request that made it (`issue follow-up`); on the Done issue, `followed=<id>` and a reply labelled `author=runner`, `kind=follow-up` |
| its approval | Jacob's reply `Approved.` labelled `kind=approval`, `by=jacob`; while the runner lands it, labels `merge=running` and `merge.at`; then a reply labelled `author=runner`, `kind=merged`, `by=jacob\|<reviewer profile>\|none`, `into`, `commits`, `already=yes`, `pushed=yes` (or `kind=merge-failed`, `why=<the error>`); `stands=<when he approved>` on a landing his approval from before a fix let through; `scope=identical` on one that landed with no review, its fix only a rebase with the same patches |
| his approval, while it stands | labels `approved=jacob` and `approved.at` from his `a` until it lands or stops standing ([Review](review.md#an-approval-stands-through-a-fix)); `approved.fails`, how many landings failed since; `approved.drop`, the needs he said to drop; `approved.head` and `approved.base`, the branch's commit and the commit of main it was cut from, kept when a landing's rebase conflicted, for his standing approval or the reviewer's with his review off, so the worker's rebase is compared with them ([After a rebase](review.md#after-a-rebase), DEV-14231) |
| a to-do for Jacob | a task in a team's channel labelled `kind=todo` and `assignee=jacob` (DEV-160): something only he can do, not an issue, so it has no `status`, column or agent. Its first line is what to do, the rest why; `project=<slug>` when it belongs to one, `due=<2026-12-20>` when it has a date, `from=<key>` the issue it came from (`t` in that issue's thread). An issue in Todo, In Progress or In Review whose task needs it waits on him: the to-do is in Needs you ([To-dos](screen.md#to-dos)). Done (`x`): Jacob's note, if he wrote one, is a reply on it; each unfinished issue that waits is told in its thread by a reply labelled `todo=<the to-do's ID>` (`Done: <title>` and the note, sent on to its agent when that runs; once per note, so `x` again after a refusal tells a changed note and not the same one twice); only then its task completes, so what needs it turns ready with the note already in its thread |
| a milestone | a reply in its project's thread labelled `kind=milestone`, `milestone=<slug>` (made from its name when it's made, `work-laptop`, and kept when it's renamed), `order=<n>` (its place among the project's milestones, lowest first) and maybe `target=<YYYY-MM-DD>` (shown, nothing enforced). Its text is its name, then `Done when: …`. Never the project's update: Home and its view show the latest reply that isn't one. Its progress, whether it's finished and which is current are counted from its issues, never written ([Milestones](screen.md#milestones), DEV-13974) |
| an issue's milestone | label `milestone=<slug>`, one of its project's (a sub-issue's project is its parent's); at most one, and none is fine. On a to-do of Jacob's too, which then counts toward it. One its project doesn't define is shown as unknown. An agent's follow-up gets none |
| a project's settings | labels on its root: `review.agent`, `review.you`, `prs`, `approval`, `branch`, `push`, `test`, `agents`, `working.limit` (Project settings, below); the keeper's `keeper.block`, `keeper.at` and `keeper.posted` are there too, but aren't settings |
| a day of the log | a thread in the log channel (the config's `log.channel`, `log` unless it says), labelled `kind=log` and `day=<YYYY-MM-DD>`, posted with the idempotency key `log-<day>` by whoever logs the day's first entry ([The daily log](log.md)) |
| an entry in the log | a reply in its day's thread labelled `entry=note\|meeting\|decision\|done\|summary`, and `project=<slug>` when it belongs to one; `author=<profile>` when an agent wrote it (`issue log`, keyed `log:<request>`: [What agents log](log.md#what-agents-log)), `author=runner` for a `done` entry made from a board event ([What the runner logs](log.md#what-the-runner-logs)), none when Jacob did |

## Events in the thread

Jacob's approval, a reviewer's verdict, a landing (or a failed one) and a hand-off (`issue ready`)
are events, not messages: one line each in its own colour, rendered by the reply's `kind`, not by who
posted it (`src/events.ts`). Their longer text is folded under the line (`▸ findings: …`); `{ }`
focus one and `enter` opens or folds it; an opened one scrolls its line to the top of the thread, so
long findings read from the start (DEV-10407).

| Line | Kind | Colour |
|---|---|---|
| `✓ you approved · merged into main (3 commits) · 20:05` | an approval followed by its landing: one line | success |
| `✓ your approval (14 Dec 20:01) stands · merged into main (3 commits) · 21:10` | a landing after a fix the reviewer passed | success |
| `✓ you approved · 20:01` | an approval on its own (still landing, or it didn't) | success |
| `✓ claude approved (review 2) · 20:01`, findings folded | `review`, `verdict=approve` | success |
| `✕ claude asked for changes (review 1) · sent to the worker`, findings folded | `review`, `verdict=changes` | warning |
| `◑ claude: ready for review`, the summary folded | `summary` | accent |
| `✕ didn't merge: <why>`, the details folded | `merge-failed` | error |
| `↻ a rebase review: the same commits, changed only in their conflicts (src/a.ts)` (or `↻ a full review: <why>`, `↻ rebase only, identical patches: no review`) | `rebase-check`, `scope=identical\|rebase\|full`, `why` (DEV-14231) | accent |
| `✓ claude: the rebase keeps both sides (rebase review 3)`; `✕ claude asked for changes to the rebase (rebase review 3)` | `review` with `scope=rebase` | success, warning |
| `✓ rebase only, identical patches: landed without review · merged into main (2 commits)` | `merged` with `scope=identical` | success |

Replies from before the labels: an unlabelled `Approved.` stays a message; `kind=merge` is a landing
(its name before `merged`); a landing without `into` shows its first line; a failed one without `why`
takes it from its text.

A card in In Review shows the reviewer's latest verdict beside its mark: `● you ✓ claude`, or on a
later round `● you ✕ claude 2/2`. Not once the worker has handed off again (a new review is due), and
never over something live (a question in a tab, merging, stuck, a review running). While Jacob's
approval stands through a fix, a dim `✓ you` comes last, when it fits (`◇ claude ✓ you`, `⠹ reviewing ✓ you`).

## Project settings

Labels on a project's root (`vb label <root> prs=on` and so on):

| Label | Means |
| --- | --- |
| `review.agent` | agent review (the reviewer after each hand-off): `off`/`false` turns it off (on when unset) |
| `review.you` | Jacob's review: `off`/`false` turns it off (on when unset), so the reviewer's approval goes on without him |
| `prs` | pull requests: `on` (anything but `off`/`false`) sends approved work to a pull request rather than landing it on main (off when unset). Nothing opens the pull request yet (DEV-188): the issue waits, `review=pr`. Until that's built, `review.team`, its name before DEV-12608, reads as `prs` |
| `branch=<name>` | the project's branch, shown in its view (unset: `main`). Only shown so far: issues still land on their repo's main branch |
| `approval` | `each-time`: every landing needs Jacob's `a`. Unset, his approval stands through a fix the reviewer passes ([Review](review.md#an-approval-stands-through-a-fix)) |
| `push=true` | a landing on main pushes it to `origin` first (so a refused push lands nothing); a sub-issue lands on its parent's branch when the parent has one (only an agent that worked on the parent itself makes it), which stays local; else on main like any other |
| `agents=<n>` | how many agents may run in the project at once, workers and reviewers together (default 3). A start waits in Todo, the current milestone's first, then oldest first ([Start order](agents.md#start-order)); a review that's due waits In Review (`review.due`) and goes before any start when one finishes. A worker answering a review's findings is already running and needs no room. The keeper doesn't count: it isn't an issue's agent, and runs one short turn at a time |
| `working.limit=<minutes>` | how long an agent's turn may run before it counts as stuck (default 60) |
| `test=<command>` | the tests a landing runs (`sh -c`, in the worktree); `none` for none. Unset: the repo's `package.json` test script (installing its packages first in a fresh worktree), else `make test`, else no tests, which the thread says. It runs in one of the machine's test slots, ahead of agents' runs waiting ([config.md](config.md#test-slots)) |
