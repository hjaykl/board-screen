# Review and landing

A hand-off goes to the reviewer, then to Jacob, then lands: the stages, and what each does.

## Rebased at hand-off

Conflicts used to be found when a branch landed: after hours of work and sometimes many review
rounds, with the approval spent, the worker on to something else and main far ahead (four of six
failed landings on 15 Dec 2026 were conflicts; DEV-12682's was in 12 files after 7 rounds). So a
hand-off is rebased onto its base before anyone reviews it, while the work is still the worker's
(DEV-15260, `src/handoff.ts`, `src/runner/handoff.ts`).

When an agent runs `issue ready`, the runner rebases its branch, in its worktree, onto the base its
review diffs against and its landing lands on: main (or master: never whatever branch the main
checkout happens to have, which would ride onto main unreviewed); with pull requests on, `origin/main` after a fetch (one that fails is
said once, and `origin/main` as last fetched is used); a sub-issue's parent's branch when that
exists. It does so inside the hand-off, while the worker waits for `issue ready`'s answer with its
work handed off, so no agent is ever rebased under mid-work, and the answer carries what happened
(`issue ready` waits up to 90s for it, under the agents' two-minute limit on a command).

- **Clean:** the hand-off goes on as before and the reviewer reads the rebased code. Nobody is told,
  beyond the hand-off's line (`◑ claude: ready for review · rebased onto main (1a2b3c4)`, labels
  `rebased` and `rebased.onto` on the summary) and a sentence in the worker's answer, since its branch
  moved under it. A base that hasn't moved since the branch left it changes nothing and says nothing.
  The landing after approval is then usually a fast-forward, and the [rebase check](#after-a-rebase)
  rarely has anything to compare.
- **Conflict:** the rebase is undone (`git rebase --abort`: the branch as the worker left it) and the
  hand-off refused: `issue ready` fails with `main moved since issue-9 left it: rebase onto main
  (1a2b3c4), resolving the conflicts in src/a.ts, then hand off again`. Nothing is posted but a note
  for Jacob (`↻ Not handed off: main moved, and issue-9 doesn't rebase onto it (conflicts in
  src/a.ts). Back to claude to rebase; no review started.`); the issue stays In Progress with its
  labels as they were, so no review starts and no round is counted: the next hand-off is the same
  round the refused one would have been.
- **Uncommitted work:** not rebased; the hand-off goes on, its line saying `· not rebased onto main:
  its worktree has uncommitted changes` (`rebased=no` and `why`), and so does the worker's answer.
- **A rebase, merge, cherry-pick or revert of the worker's under way:** never aborted, and the
  hand-off refused (`not handed off: a rebase is under way in its worktree. Finish it … or abort it,
  then hand off again`), since no reviewer could start in a worktree in that state. The runner's
  own rebase is named in the reflog (`board-handoff`), so one a restart cut off between its conflict
  and its abort is known as the runner's when the replayed `issue ready` finds it: undone, and the
  rebase tried again, never left for the worker or Jacob.

It isn't tried when no review follows (handed off again in Jacob's review with nothing new), while a
reviewer reads the worktree or is starting, or once the issue is approved and on its way (landing,
`review=handoff`, `review=pr`, its PR's description being written). Git that can't say (no such
base) is the runner's error, and the hand-off goes on unrebased. The tests aren't run here: the
reviewer runs them on what it reviews, and a rebase that changed nothing keeps the worker's pass
([below](#test-results-as-evidence)).

**With pull requests on**, before the PR exists the rule is the same, onto `origin/main`: the
branch is only on this machine, so rebasing it costs nobody anything, and the approval step's own
fetch, rebase and tests stay ([Opening the pull request](#opening-the-pull-request)). Once its PR is
open (label `pr`), never at hand-off: a force-push makes teammates' review comments outdated and
breaks GitHub's changes since the last review. The PR's branch is updated only when GitHub needs it
(a conflict, or branch protection requiring an up-to-date branch), the team's way
([Checks, conflicts and fixes](#checks-conflicts-and-fixes), DEV-12697).

## Agent review

When an agent hands off (`issue ready`), or on `R` on an issue (or `/review` in its thread), the
`reviewer` profile starts in a background tab (`DEV-182 review`) in the issue's worktree,
with a fresh context: the issue, what Jacob said in its thread (not the worker's replies or
summary), the branch and its base for `git diff`, and an ask to run the tests (or, when the board saw
them pass on exactly this code, not to run the whole suite again: [below](#test-results-as-evidence)). It gives findings
only, never edits, and ends with `VERDICT: approve` or `VERDICT: changes` and its findings. The
issue sits in In Review, marked `reviewing`, with the reviewer's steps live under the thread; the
end of the worker's turn doesn't make it Jacob's while the reviewer has it.

When its turn ends the runner posts the verdict (its steps aren't kept), closes the reviewer's tab,
and then:

- **changes, before the last round:** the findings go to the worker ("review 1 of 4") and the issue
  goes back to In Progress; the worker fixes them and hands off again with `issue ready`, which is
  the next review, told the last findings and the worker's summary ("This is review 2 of 4");
- **approved, changes at the last round, or no clear verdict:** it comes to Jacob (`● you`, In Review,
  `review=you`): his review, below. Changes at the last round say so: "no agreement after 4 reviews,
  so it's yours".

Those are rounds, which start again at 1 after Jacob's `x` or a landing that failed. How many there
are is the project's `review.rounds` label, a whole number of at least 1 (DEV-15154): 4 when it's
unset; a value that isn't one is ignored for the 4 and said once in the runner's tab, never an
error. A sub-issue goes by its parent's project, as for `agents` and `review.you`. `review.rounds=1`
brings the first changes straight to Jacob; 2 is the rule before DEV-15154. The thread
numbers reviews through the issue's life instead (`✓ claude approved (review 3)`, label `number`),
so a third review doesn't read "review 1" again (DEV-10160).

An approval with anything under its verdict line (what the reviewer checked, a non-blocking
finding) also goes to the worker, as information: "approved, with a note", told no action is
needed, not to commit, and not to file remarks marked not blocking; only a real problem the note
finds, that no open issue covers, deserves `issue new`. The note lists the open issues agents filed
in the project (label `from`), since workers used to file one near-duplicate after another for the
same remark (DEV-10407). The runner opens the worker's turn for it (marked `turn.note`), so its
answer isn't taken for Jacob asking for changes, a landing waits for that turn to end, and the
answer goes in the thread without waiting for Jacob afresh (no new `waiting.at`, no `asked`).

A reviewer counts against its project's `agents` limit like a worker (DEV-13287). When the project
is full, the review waits In Review (`review=agent`, `review.due`; the card says `◌ reviewer
waits`, and the thread `reviewer starts when one of board-screen's 6 agents finishes`), and the
runner starts it on the first look with room, longest waiting first and before any new agent. That
holds for a hand-off, a fix's next round and `R`. Findings going back to the worker need no room:
its agent is running already. While a waiting review's reviewer starts, a second hand-off leaves it
starting (as does a hand-off while it waits: the waiting review stands, and one Jacob asked for stays his), an approval waits for it, and an issue moved to Done meanwhile has the new tab closed. One
that doesn't start is Jacob's review (`review=you`); if the board won't take that either, the error says so and it isn't
tried again until the issue changes, holding no room meanwhile. Any reviewer's start, waiting or
not, closes its new tab when the issue left review while it opened (DEV-13867, `leftReview` in
`src/review.ts`): Jacob's `x` or a move to In Progress puts it back with its worker, not In Review. An
`R` may start from In Progress, so the test is a status that is neither the one the start saw nor In
Review: a hand-off meanwhile is still its review. Leaving review any other way (a move, a landing, Jacob's `x`)
takes `review.due` off, so a later wait starts at the back; a move out of review takes the waiting review's `review=agent` with it, since no reviewer is behind it, and `review.asked` unless `review.fix` stays: a fix round's next hand-off is still the review Jacob asked for, its verdict his (DEV-14082). A landing takes `review.due` off when it starts, however it ends, and a refusal for a missing repo does too; one a restart cut
off is Jacob's review again (`review=you`, no `review.due`), unless a reviewer is at work on it, or he moved it
out of review meanwhile: it keeps his status, losing only `review=agent` and `review.due` (DEV-13870).

Findings that can't reach the worker (its tab is gone), and a reviewer that can't start, leave it
with Jacob too. Moving the issue to done closes a reviewer still at work.

`R` reviews work that exists: the issue must be In Progress or In Review, and its branch must have
commits its base doesn't (uncommitted work alone doesn't count). Otherwise nothing starts or moves,
and the bottom line says why: `DEV-12 has nothing to review yet (no commits on issue-12)`, `DEV-12
is Done: its work is on main`. The rule is `cantReview` in `src/review.ts`; the screen checks it to
answer at once, and the runner again before it starts the reviewer.

## Test results as evidence

The board used to run the same suite on the same code three times: the worker before `issue ready`,
the reviewer at every review (213 reviews for 100 issues, measured 15 Dec 2026), and the landing.
Caching inside a repo is the repo's own business (board-screen's is Turborepo, DEV-14204); the
board's part is narrower, and works for any repo without changing it: a run the board itself saw pass
counts as evidence (DEV-14206, `src/evidence.ts`).

- **Where it comes from.** Only a run that went through something the board controls, never an
  agent's word: `bin/test-slot --evidence` run by npm as package.json's test script (board-screen's
  `npm test`, [config.md](config.md#test-slots)), recorded as `npm test`. Run any other way (by hand,
  on one test file) it records nothing and says so. A pass is recorded by the code's **fingerprint**: the
  tree git would write for the worktree as it is, untracked files included and ignored ones not,
  built with a temporary index (`GIT_INDEX_FILE`, `git add -A`, `git write-tree`), so the worktree's
  own index is never touched. The copy keeps the index's own times, or git would trust a same-size
  edit made in the second the index was written. bin/test-slot takes it before and after the run, and records only when
  the two agree. With it go the command, `NO_COLOR` and when. The records are in the state folder's
  `evidence/`, by repo (its git common folder, so every worktree of it shares them) and tree, and
  count for a day.
- **The same tests.** A pass counts only for the tests that would otherwise run, with the same
  `NO_COLOR`: the project's `test` label, else what the landing finds (`npm test`), the install the
  landing puts first aside. A project whose tests are `npm test && npm run check`, or a pass made
  under `NO_COLOR=1` (which skips a frame test), runs its tests as before.
- **Never on a failure.** Only passes are recorded; a failure forgets any pass of that code. A run
  that is stopped records nothing either way.
- **On the issue.** At hand-off and when its reviewer starts, the runner fingerprints the issue's
  worktree and looks for a pass of that code. With one, the issue is labelled `tests.passed=<tree>`
  and `tests.at`, and the reviewer's brief says: "The project's tests passed on exactly this code at
  15 Dec 16:42 (run by the board). Don't run the full suite again unless you change something or have
  a reason to doubt it; run the tests that bear on your findings." Its checks (types, lint) aren't
  covered, so it is still asked to run those. Without one, the labels go and the brief is as before.
- **The landing.** If the rebased code has a pass (main didn't move since the worker's run, so the
  rebase changed nothing), its tests aren't run again, and the merged reply says so: `tests.at` on it,
  the event line `✓ you approved · merged into main (3 commits) · tests: passed on this code at 16:42`,
  and the note `the tests had passed on exactly this code at 15 Dec 16:42 (run by the board), so they
  weren't run again`. Otherwise they run as before, and a failure forgets any pass of that code. A
  landing's own pass isn't recorded: board-screen's `npm test` may only replay its cache's pass, which
  would restart the day without a run (its real runs record themselves, through `bin/test-slot`).

Only board-screen gets evidence as its agents work for now, since only its tests run through
`bin/test-slot`. Elsewhere the board records none, and the reviewer and the landing run the tests as
before. The runner running a project's `test` label itself at hand-off was considered and left
out: it would only move the reviewer's run into the runner, holding up every review by a suite's
length and needing a restart-safe step of its own, and what it saves is the landing's run where main
didn't move. A pass replayed from board-screen's Turborepo cache isn't recorded either:
that is the repo's judgment of what the result depends on, not a run the board saw.

## Stages

A hand-off goes through the project's review stages in order: **agent** (the reviewer, above),
then **you** (Jacob's review, below). Each is on or off per project (labels on its root,
[Project settings](board.md#project-settings); both on unless turned off). A stage that's off is
skipped, and past the last one that's on the issue lands. The card's mark says who has the issue
(`⠹ reviewing` or `◇ reviewer`, `● you`, `◇ PR`).

Where it lands is the project's other setting, **pull requests** on or off (`prs=on` on its root;
off when unset, DEV-12608). Off, it lands on main, below. On, approved work goes to a draft pull
request instead (`review=pr`, the mark `◇ PR`, out of Needs you): [Opening the pull
request](#opening-the-pull-request). With `pr.open=manual` the approval parks it, and Jacob opens the PR
later ([Parked](#parked-approved-its-pr-opened-later)). With pull requests on, an issue's work
is compared with `origin/main` (the remote's main as last fetched), not local main, which only
moves when one of the board's own PRs merges (DEV-12755): the reviewer's diff, `gd`, the diff's
size, its commit count, the commits Done asks about and a finished blocker's commits in the next
agent's brief. The runner fetches before it makes a worktree or starts a review (a fetch that fails
is said once, until one works again; fetches of one repo at once share one), `gd` before it opens
the diff and Done before it asks (each saying so when it fails); either way the last fetch is used.
A fetch never prompts for a password and gives up after 30s. A sub-issue still compares with its
parent's branch, or with `origin/main`, fetched first, when its parent has no branch.

- agent review off: a hand-off is Jacob's review straight away;
- your review off: the reviewer's approval lands it (the thread says `Approved by the reviewer
  (your review is off) and merged`), or, with pull requests on, goes to its pull request;
- both off: a hand-off lands and goes straight to Done (`Not reviewed … and merged`), or, with pull
  requests on, straight to its pull request.

The names from before DEV-12608 still read as the new: `review.team` on a project's root as `prs`,
and `review=team` on an issue as `review=pr`.

Landing without Jacob waits while the worker is still in a turn (the one it handed off in), so its
reply is posted before Done closes its tab and nothing is committed while the branch lands
(`review=handoff`, `◌ to merge`); it lands when that turn ends, or when its tab closes.
Going to a pull request waits the same way (`review=handoff`, `review.by`), since its worker then
writes the PR's description in a turn of its own; it never waits for Jacob meanwhile (DEV-12775).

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
  Rex session). A branch with no changes says `nothing to show: …` instead, since Hunk would close
  at once on an empty diff. Rex gives a pane only `REX_BLOCK`, so the screen finds its session from
  its pane and passes it as `REX_SESSION` (without one `hunk-open` would run hunk inline, into a
  pipe, which the screen sees as output on hunk-open's stdout); it then checks the "hunk" tab is
  there, and says `Hunk closed straight away: …` when it isn't. Its notes go to the issue's agent: the screen sets `HUNK_AGENT` to its pane, and the
  dotfiles' `hunk-open` and agent-send send to it (with an older `hunk-open`, or no running agent, they go to the
  session's listener and the screen says so). When the agent starts on them the runner moves the issue back to In Progress, as it does
  for anything typed in the agent's tab while Jacob has the review.
- Writing in the thread asks the worker something: the message goes to it (told it's a question, not
  a request for changes) and its answer comes back to the thread, while the issue stays In Review,
  waiting for Jacob (DEV-830). An agent that runs `issue ready` again after answering, with its
  branch as the reviewer read it (label `review.head`: the commit, and nothing uncommitted), only
  posts its summary: it stays in his review, with no second reviewer (DEV-10407). A new commit or
  uncommitted changes go through agent review again.
- `x` requests changes: it opens the message field for what to change (or `/changes <what>`), and
  sending it moves the issue back to In Progress, the message to the same agent, its context intact.
  Its next `issue ready` goes through agent review again. Hunk notes (`gd`) count as asking for
  changes too.

The thread's review line says so: `a approve · x request changes · gd diff · write to ask`.
- `a` approves (the thread shows `✓ you approved`, and once it lands `✓ you approved · merged into
  main (3 commits)`). Where the project has pull requests off, approving is
  the merge: the runner rebases the branch onto main (a sub-issue's onto its parent's branch when that branch exists, the base
  its review and diff used, so the parent's unreviewed work never rides along) in the issue's worktree, runs the project's
  tests there (unless the board saw them pass on exactly the rebased code: [above](#test-results-as-evidence)), fast-forwards main (and the main checkout with it), and pushes first when the project
  says so. Then the issue goes to Done, which clears up as usual, and the repo's `landed` hook runs in
  the main checkout (board-screen's installs its packages again when the lockfile changed:
  [config.md](config.md#a-new-worktrees-setup), DEV-14321). It runs in the background, one at a
  time per repo, with the issue marked `⠹ merging`. If anything fails, nothing lands:
  - the rebase conflicts (undone), the tests fail (the branch stays rebased), or the worktree has
    uncommitted changes: back to In Progress, the error and the output's tail to the same agent and
    in the thread;
  - anything else (main moved during the tests, the main checkout has changes to files that land, a
    refused push): it stays in Jacob's review with the error in the thread; approve again once sorted.

  His approval stands through the worker's fix ([below](#an-approval-stands-through-a-fix)).

  It asks first (`y`) when the issue still waits on others, and when there is nothing to land and the
  reviewer's last verdict was changes (`nothing to land, and the reviewer asked for changes: Done
  anyway?`), since Done can't be taken back. Work already on main that no reviewer objected to goes
  to Done without asking.

  Where pull requests are on, `a` opens a draft pull request instead
  ([below](#opening-the-pull-request)).

### An approval stands through a fix

Jacob approves once (DEV-10841, `src/approval.ts`). When landing fails at a step that is the
worker's to fix (conflicts, failing tests, uncommitted work, a leak), his approval stays on the issue
(`approved=jacob`, `approved.at`) while the worker fixes it. The fix is handed off and reviewed as
any hand-off is, from review 1, the reviewer told what failed and to check the fix above all. A fix
that only rebases the approved commits after a conflict gets a lighter review, or none
([below](#after-a-rebase)). When it
approves, the branch lands straight away, never waiting in Jacob's review: `Your approval from 15 Dec
10:02 stands and the reviewer passed the fix: merged`. With pull requests on by then, its pull
request is opened instead, the worker writing its description first. The needs he said to drop when he approved are dropped when it lands.

The thread's state line says `✓ your approval stands (10:02)` and the card carries a dim `✓ you`
for as long as it does. It ends, and the issue waits in his review for another `a`, when:

- the reviewer still asks for changes at its last round, gives no clear verdict, or can't start;
- the project's agent review is off, since nobody would check the fix;
- landing fails again more than twice (the fourth failure since his `a`), so it can't loop: that one
  comes to him, not the worker;
- landing fails for a reason that isn't the worker's, or a runner restart cuts it off;
- he does anything to the issue meanwhile: a message, a move, or `R` (a refused one too: the note says so).

Assigning its agent again (`A`) doesn't end it, nor does what he types in the agent's own tab: the
runner can't tell that from the agent carrying on by itself.

`approval=each-time` on the project's root turns this off: every landing needs his `a`.

### A landing that failed outside the code

Tests can fail for a reason that isn't the code's: on DEV-14137 the machine hit its process limit
(EAGAIN) during the landing's test run. The worker reran them, they passed, and with nothing to
change it ended its turn without handing off, so the issue sat In Progress, where `a` can't act
(DEV-14988). Now, when a landing's tests fail and its running worker gets the error, the runner keeps
the branch's commit they failed on, who approved it and the turn the error opened (`merge.head`,
`merge.by`, `merge.turn`), and the worker's note says what to do: if the tests pass with nothing
changed, leave the branch and end the turn. When that turn, and only that one, ends asking Jacob
nothing, with the merge error still its latest message in the agent's transcript (nothing typed in
its tab since: "don't land this yet", or the lead's; with no transcript to read, as for pi, it
isn't landed again) and the branch still on that commit, the runner lands it again (its tests run again in
the landing), as the same approver: the reviewer, or Jacob while his approval stands; when it no
longer stands it goes to his review to approve again. The thread says which (`kind=land-again`).
Any other turn ending (one he started by typing in its tab, the lead's, a re-assigned agent's) ends
the chance, since what came after may have said not to land it; so does a hand-off or a message
from him. Once between hand-offs (`merge.again`): a landing leaves the branch rebased, so with main
moving each failure is on a new commit, and only the count stops a test that always fails from
looping. A second failure is the worker's to fix and hand off. A merge error called undelivered that
arrives late moves `merge.turn` to the turn it opens, whichever sees it first: the agent starting on
it, or the transcript watch. With pull requests on, only a landing is offered this: a sub-issue's,
on its parent's branch. A pull request's opening whose tests fail isn't (the runner would have to
land it, and a top-level issue with pull requests on never lands): its worker fixes or reruns them
and hands off again, as before.

### After a rebase

Most failed landings are a rebase onto main that conflicts, and most of those conflicts are
trivial: both sides added an import, a table row, a test (64 of 100 issues measured on 15 Dec 2026).
The approved change hasn't changed, only where it sits, so the worker's fix is reviewed for what
differs from the approved commits, not the whole diff again (DEV-14231, widened by DEV-15075,
`src/rebase.ts`).

It applies when the work was approved, by Jacob with his approval standing ([above](#an-approval-stands-through-a-fix))
or by the reviewer with his review off, and the landing failed at the rebase. The runner keeps what
was approved: `approved.head`, the branch's commit, and `approved.base`, the commit of main it was
cut from. The worker is told to hand off only the rebase, with no new work: the same commits, the
conflicts resolved, and beyond them only what main's changes make necessary (a name, a call, a test
expectation), each said in its hand-off. At its next hand-off the
runner compares the branch with the approved commits, commit by commit: git replays each approved
commit onto the commit before the worker's in its place (`git merge-tree`, as a rebase would), and
the worker's commit is compared with that replay exactly, whitespace included:

- **Identical** (every commit is git's replay, which conflicted nowhere: the rebase the runner could
  have done itself): no review. It lands as the reviewer's approval would land it, the approval
  standing, and the thread says so: `↻ rebase only, identical patches: no review`, then `✓ rebase
  only, identical patches: landed without review · merged into main (2 commits)`. Landing still runs
  the tests on the rebased code. A hand-off made mid-turn lands only once that turn ends, so the
  commit it compared is kept (`review.skip`) and checked first (DEV-14604): a branch that moved since
  (a commit made after `issue ready`, or uncommitted work) is compared again, and lands only if it is
  still identical; anything else gets its review now, or with agent review off, Jacob's, the thread
  saying `the branch moved after the check`.
- **The same commits, changed in their conflicts and at most a little beyond them**: a **rebase
  review**. The same reviewer profile, with a brief that hands it `git range-diff` of the approved
  commits against the new ones: per commit, the change to the change, which shows every difference,
  the conflicts' resolutions and any edit beyond them, in files that conflicted or not. It reads all
  of that and judges whether the branch still does what was approved, on top of the new main; main's
  own changes, which the branch now sits on, are context, not something to review again. It checks
  that each conflict was resolved keeping both sides' intent, that nothing from the approved commits
  or from main was lost or added twice, and that the tests pass on the merged code. The brief names
  each edit beyond the conflicts by file (lines, commits), and the reviewer says for each whether it
  changes what the branch does beyond what was approved and what main requires; one that brings new
  work is a finding. Its verdicts are a full review's: approve lands it (the approval standing),
  changes go to the worker. The thread says `↻ a rebase review: …`, with the edits by file folded
  under it when there are any, then `✓ claude: the rebase keeps both sides (rebase review 3)`.
- **Anything else** (a commit added, dropped, moved, replaced, split or squashed, a merge; edits beyond the
  conflicts past the limits below; a binary file changed; uncommitted changes; or git can't tell): a
  full review, as any hand-off, and `approved.head` goes. The thread says why: `↻ a full review: a
  commit was added since the approval, 1a2b3c4 Retry the fetch`.

An edit beyond the conflicts is what the worker's commit changes against git's replay outside the
conflict hunks: all of a file that didn't conflict, and in a conflicted file what lies outside its
`<<<<<<<`…`>>>>>>>` hunks. It is counted as `git diff --stat` counts lines, added and removed, so a
changed line is two; a file that differs with no lines changed (its mode, an empty file) is an edit
of no lines, still named, and never identical. Where one hunk of git's diff both resolves a conflict
and changes a line beside it, the lines it adds beyond what it removes from the conflict count too.
A changed subject is a reword when its commit changed nothing beyond its conflicts; with edits too,
it is another commit in the approved one's place, and a full review. A rebase review takes at most **50 lines in 6 files** of them, across all the
commits (`EDIT_LINES`, `EDIT_FILES`); past either, it is more than a rebase needs. Measured on the
rebases of 15 Dec 2026:

| Rebase | What it was | Then | Now |
| --- | --- | --- | --- |
| DEV-13111, first | 2 approved commits, 3 handed off (a commit counting the test files) | (before DEV-14231) | full: a commit was added |
| DEV-13111, second | 4 and 4, but that commit dropped and another added at the end | full | full: an approved commit was dropped or moved |
| DEV-13125 | 3 commits, conflicts in 3 files, nothing beyond them | rebase review | rebase review, unchanged |
| DEV-12682 | 7 commits, conflicts in 13 files; 43 lines in 6 files beyond them, all fitting main (labels main added, cleared in four more writes in `src/runner/pr.ts`; a helper passing main's new argument; a test count; two test expectations) | full | rebase review, naming the 6 files |

The issue named three DEV-13111 rebases, but its branch's reflog holds two: its third failed landing
was the tests (fixed outside the branch), not a rebase. DEV-13111's second rebase reads as 259 lines in 11 files when its commits are compared by place, so
a commit whose place holds another approved commit (by subject) is now a full review by itself; a
reworded subject is the same commit. New work is mostly bigger than the limit: of the 69 fix-round
commits made on 15 Dec, 57 were past 50 lines or 6 files. A smaller one would get a rebase review,
where the reviewer is named it and judges it; the limits only bound what it is asked to read.

A rebase review that approves is still followed by the landing's own full test run on the rebased
tree.

Patch-ids would be the obvious test, but `git patch-id --stable` ignores whitespace, so a conflict
resolved one indent level out (in Python, YAML, a Makefile) would have counted as identical and
landed unread.

A rebase review is the round it falls on, as any review after a failed landing is (round 1; its fix
round 2), so it never brings an issue to Jacob sooner. Its fix is compared again. `RETRIES` still caps
the landings: the fourth failure since his `a` is his, and for the reviewer's approval the fourth gets
a full review instead (`approved.fails` counts both). What ends his standing approval ends this too
(a message, a move, `R`); a landing that fails at another step (the tests) drops `approved.head`, so
its fix is reviewed in full.

`>` still moves an issue to Done without merging (asking first when its branch has unmerged
commits).

## Opening the pull request

With pull requests on (`prs=on`), Jacob's `a`, or the reviewer's approval where his review is off,
opens a **draft** pull request on GitHub rather than landing (DEV-12682, `src/runner/pr.ts`;
`docs/proposals/pr-stage.md`, "Opening it"). The runner never fast-forwards or pushes main in such a
project. A sub-issue still lands locally on its parent's branch when that exists, as with pull
requests off; it reaches the PR with its parent. One whose parent has no branch is opened as any
issue is.

1. **The leak check of its commits**, before anything is asked of the worker: a hit goes back to it
   ([below](#the-board-stays-private)).
2. **The description.** The worker is asked, in a turn of its own, to write the PR's description for
   the team: what changed and why, how it was tested, following the repo's
   `.github/pull_request_template.md` (or wherever GitHub would find one) if there is one, without
   the board's keys or links, to `board-pr.md` in its worktree's git folder (`git rev-parse
   --absolute-git-dir`: never committed). The message goes in the background, as Jacob's own do, so
   one held up by text in the worker's prompt never holds up the runner's looks; one that doesn't
   arrive leaves it his review. Until it arrives (`pr.sent`, written then) it is only in the
   runner's memory: a restarted runner that finds `pr.text` without it gives the issue back to his
   review, saying so, since the worker was never asked and its turn would never end. The message
   (its `Closes`, which reads the sub-issues' threads) is put together before anything is written,
   so a board read that fails then leaves the issue as it was, the error his. That turn is marked (`pr.text`, its `turn.at`), so its
   answer is posted but isn't a hand-off, more work, or a reply waiting for Jacob; the issue is
   `review=pr` meanwhile. `issue ready` in that turn is refused (it isn't a hand-off: no review
   starts); in a turn Jacob's message opened since, it is a hand-off like any other, and ends the
   opening. A worker mid-turn (the turn it handed off in, a reviewer's approval note) is waited for
   first (`review=handoff`), a sub-issue's landing too, so its tab isn't closed mid-turn. His own `a`
   given then keeps its `approved` label until the turn ends, even with `approval=each-time`, so a
   message or `x` meanwhile, which take it off, make it his review again rather than opening a PR
   with work nobody reviewed; the needs he said to drop go on with it. The turn closes in the same write as what follows it, so a runner
   stopped in between finds the turn still open and starts again. With no worker running nobody can
   write the description: it's Jacob's review, saying so. A second `a` meanwhile is the same
   approval; a message from him meanwhile opens a turn of its own, and the PR isn't opened: it's his
   review again, and an `a` given after that message is a new approval, waiting for that turn
   (`review=handoff`). Every way an opening ends without a PR drops `review=pr`: in review, it's his
   review again; moved elsewhere (back to work), it keeps the status he gave it, so its worker's next
   turns reach him as any other's do. With its PR open already, an approval is a fix for that PR, pushed to it
   ([Checks, conflicts and fixes](#checks-conflicts-and-fixes)); his own `a` with nothing new to push
   gives it back to its PR, and is refused when its PR has it already.
3. **As a landing, up to the fast-forward, against the remote**, once that turn ends, under
   `merge=running` (one at a time per repo): fetch origin, rebase the branch onto `origin/main` in its
   worktree, the project's tests, then the leak check again (the rebased commits) and of the PR's
   title and body. Before it starts, and again once the rebase, tests and commits' leak check are over (however they
   ended, before a failure goes to the worker, the description is asked for again, or anything is
   pushed), it reads the issue afresh: moved
   out of review (Done, back to work) or with the approval it runs on taken back, it pushes nothing,
   and an issue he moved keeps the status he gave it. A conflict, failing tests or uncommitted work go back to the worker as a failed
   landing does, his approval standing; a description that names the board is asked for again with
   what named it, at most twice, then it's his; a title that does (the issue's own) is his to rename.
4. **The push**: `git push --force-with-lease=refs/heads/<branch>:<pr.head> origin <sha>:refs/heads/<branch>`,
   the lease naming what the runner pushed last (none the first time: the branch mustn't be there),
   never a plain lease, which a fetch fools. A branch already at that commit isn't pushed again (a
   runner stopped after pushing); one origin hasn't (deleted on GitHub when its PR closed) is pushed
   with an empty lease, as the first time. Refused (someone else pushed) is Jacob's, never a forced push.
   The commit it is about to push is written first (`pr.push`), and `pr.head` as soon as it's
   pushed: a runner stopped between them finds that commit on origin and takes it as the lease, so
   the next push isn't refused as someone else's even once a new rebase makes a new commit. Found
   there, it becomes `pr.head` before the new commit is written to `pr.push`, so a second failure in
   a row still knows it.
5. **Find or open**: `gh pr list --head <branch> --state all` first, so a runner stopped between
   opening and labelling finds its open PR rather than opening a second (only one whose head is a
   commit the runner pushed: a fork's PR from a branch of the same name isn't its own); else `gh pr create --draft
   --base main`. Title: `ENG-482 <title>` with a `linear` label, else the title; body: the worker's
   text, then `Closes ENG-482` and the Linear key of each Done sub-issue that landed on the branch (a
   landing in its thread: one moved to Done with `>` isn't there), when there are any. gh failing
   is Jacob's (the branch is pushed; `a` again finds what's there).
6. **Event and labels**, the event first, so a stop between them keeps the PR's address: `review=pr`
   (only while it's still in review: a status he changed meanwhile stays), `pr=<n>`, `pr.state=draft`, `pr.at=<now>`, `pr.head=<sha>`, his approval's
   labels gone; the event `◇ draft PR #14 opened · 3 commits`, the address folded under it
   (`kind=pr`, keyed `pr:<issue>:<n>`).

A failure's note says `**Approved, but it can't go to a pull request**: …`; a sub-issue's landing
on its parent's branch says it didn't merge, and its worker is told the rule all the same. A restart that cuts off
step 3–6 is Jacob's review again (`a` again: the push and the PR already made are found, not made
twice). What follows the draft is the PR poll's ([below](#following-the-pull-request)).

## Parked: approved, its PR opened later

With `pr.open=manual` on the project's root (or in its repo's `settings`; `auto`, the default, opens
at once as above), approving **parks** the issue instead of opening its pull request (DEV-17906,
`src/runner/parked.ts`, the rule and words in `src/parked.ts`). It's for work that is finished but
shouldn't go to the team yet: a change to hold until a release, or until a teammate's lands, or a
batch to open together.

- **Parking.** What comes before step 1 above (a worker mid-turn waited for) and step 1 itself (the
  leak check of its commits) run as for any approval, then: its worktree must be clean (uncommitted work
  goes back to the worker, as an opening's would), `parked=<when>` goes on the issue with what was
  approved (`parked.head`, its branch's commit) and the tab it closes (`parked.block`), the thread's event `**Approved, and parked**`
  says what was kept, and its agent's tab closes. Nothing is pushed, no description is asked for, and
  the approval is used up. Its branch and worktree stay, so a small change later is cheap; they go
  only when the issue ends (Done, canceled), as any issue's do.
- **A fact, not a status.** The issue stays In Review with no `review` label and its task open, so
  what needs it keeps waiting (its code isn't on main) and nothing completes. The screen draws it at
  the top of Done, above the merged ones: finished, not shipped. Its card says `⏸ parked · branch ·
  3d` (narrow: `⏸ parked 3d`); there is no Needs-you row and no reminder, the age is enough. Done is
  only where it's drawn: every count takes it as In Review (`countsAs` in `src/model.ts`, beside
  `columnOf`, which draws it), since its PR hasn't merged. A milestone whose last open issue is parked
  isn't finished (so its issues still start first), a project with only parked work left is still on
  Home, the keeper's and the lead's counts leave it out of done, and a parent whose last open
  sub-issue is parked isn't done (it can't be moved to Done) and says so: `3/4 · 1 parked`. A thread
  says what an issue is, not where it's drawn (a parked one In Review, a parent with only parked work
  left by its sub-issues as they count), and lists a parked sub-issue or blocker as `Parked`. A parked
  parent (with pull requests on its PR is the family's) keeps its own `⏸ parked` mark, never its
  sub-issues' count, and `<` takes it back to In Progress as any parked issue. The
  filter's `state` field, `parked`, lists every parked issue across projects. `a` on it is refused
  (it's approved already). Writing to it brings its agent back in its conversation with what you wrote,
  as writing to a Done issue's does, for a small change; it stays parked, its answer comes to Needs you,
  and that tab stays open. `<` sends it back to In Progress and `>` to Done, either one dropping `parked`.
  Anything that ends parking takes `parked`, `parked.head` and `parked.block` off in the same write: a
  hand-off (the agent ran `issue ready` after a change you asked for, so it's reviewed afresh), changes
  asked for (`x`), and any move, into review included. `parked.open` goes only on a move out of review.
  Left on an In Review issue with no stage, `parked` would read it as approved and parked again.
  Home's Next line names a parked issue something waits on as parked, `O` opening its pull request
  ([screen.md](screen.md#home)), never as work in flight to wait for.
- **Linear follows the merge, not the board.** The board writes nothing to Linear, and Linear's own
  GitHub integration moves its issue on the PR: with no PR and its task open, a parked issue's Linear
  issue stays at In Progress (or In Review) until its PR merges.
- **Opening it.** `O` on its card or in its thread (`issue pr DEV-n DEV-m …` for several at once)
  writes `parked.open=<when>` and the event `**Opening its pull request**`. Its agent is brought back
  in its conversation (it was closed at parking; one still running is asked at once), and once its pane
  is listed with no turn open it's asked for the description, as an approval asks
  ([above](#opening-the-pull-request), step 2), which unparks it (`review=pr`, `◇ PR`). The description
  is written then, against the latest main, rather than at parking: work that's never opened costs no
  turn, and one written days before would describe a main that has moved. From there it's an `auto`
  opening: fetch, rebase onto `origin/main`, the project's tests, the leak check of the rebased commits
  and the PR's text, the push, the draft. Before the agent is asked, its branch is compared with what
  was approved (`parked.head`): commits made since (a change you asked for while it was parked, or one
  its agent made in the turn it came back with at `O`) were never reviewed, so it goes back to your
  review instead, saying so, nothing pushed, and your `a` there opens it. A conflict, failing tests or a later commit that names the
  board go back to the worker with his approval standing, and no PR opens; `parked.open` stays until the
  PR is open, so the approval of the fix opens it rather than parking it again.
- **Restarts.** A runner stopped after `parked` but before the tab closed closes that tab
  (`parked.block`) on its next look, never one brought back since.
  One stopped after `parked.open` brings the agent back on its next look. An agent that doesn't come
  back (its resurrection failed, or its pane was never listed) gives `O` up, saying so in the thread:
  it's still parked, and `O` tries again.

The multi-selection the brief asks for (`v`, then `O` on several cards) waits for `v`, which isn't
built: `issue pr` takes several issues meanwhile.

## Following the pull request

Once open, the issue's PR is followed on GitHub by the runner's poll (DEV-12691,
`src/runner/pr-poll.ts`, the rule in `src/pr-state.ts`; `docs/proposals/pr-stage.md`, "Ready: the
team's"). One GraphQL query per repo (`GitHub.track`: every PR an open issue of a `prs=on` project
holds, by number, whatever its age, never a page of the latest updated), once a minute, every 15 s for
a minute after the runner opened one there. Nothing is read while an issue is being opened or landed,
once it's Done or canceled, or once its PR merged. The last read of each PR is kept in memory only;
the board (`pr.state`, keyed events) is what it compares with, so a restart only reads again.

| GitHub says | The board does |
| --- | --- |
| a draft | `pr.state=draft`: Jacob's, a Needs-you row (`draft PR #14: mark it ready`) |
| ready for review | `pr.state=ready`: the team's, out of Needs you. Event `◇ PR #14 marked ready for review by sam: the team's` |
| back to a draft (by anyone) | his again, a Needs-you row naming who (`pr.by`: `lee made PR #14 a draft: mark it ready`); event `● PR #14 is a draft again (lee): yours` |
| merged (the PR's state, never git's; also when the board had no `pr.state` for it: a rebase or squash merge writes new commits) | event `✓ PR #14 merged by sam into main · 3 commits` (`kind=merged`, `into`, `by`, `pr`, `url`), then Done as a landing's (`pr.state=merged` in the same write): the task completes on the next look, its tab and worktree are cleared up (the branch stays). Then `git fetch` and the main checkout's main fast-forwarded to origin's, only when it's on main with no uncommitted changes, never forced or merged; otherwise left alone, said in the runner's tab |
| closed without merging | `pr.state=closed`, a Needs-you row (`PR #14 closed without merging (by sam)`, `pr.by`); **nothing moves** (Jacob, 2026-12-15): its worker, worktree and status stay. He can write to the worker (once approved again, a new PR opens: that approval drops `pr`, `pr.state` and `pr.at`, so the row goes and the old PR is no longer followed; a branch GitHub deleted with the PR is pushed again with an empty lease), `>` it to Done, or cancel it. Event `✕ PR #14 closed without merging by sam` |
| reopened | `pr.state` follows (draft or ready); event `◇ PR #14 reopened by sam` |
| `mergeable` UNKNOWN | not a conflict: the repo is read again 15 s later |

`pr.state` is written only when it changes, with `pr.at` (when it changed, from the PR's timeline;
the opening writes it too), which dates a draft's or closed PR's Needs-you row. Each event names who did it (from the PR's timeline) and
is keyed `pr:<issue>:<n>:<what>`, with the timeline event's ID for what can happen again (ready, a
draft again, closed, reopened): it is posted before the label, so a runner stopped between them posts
it again harmlessly and then labels, and a PR marked ready a second time is a new event.

GitHub not answering is said once: an SSO 403 or a rate limit by gh's back-off (`src/github.ts`: the
call that met it says it in the runner's tab, the top line keeps it while it lasts, the calls in the
meantime fail at once without running gh), anything else in the runner's tab until a read works again.
Neither is the runner's error, and nothing is retried in a loop: the next read is at its usual time.

`>` on an issue whose PR is still open (a draft or ready) asks first: `PR #14 is still open (it stays
open on GitHub): Done anyway?`, in place of the question about its commits. Done doesn't close it.

**Merged means the PR merged** (DEV-12694). A rebase merge on GitHub writes new commits, and a squash
merge one commit for many, so the branch's commits are never ancestors of main afterwards, and git
(`worktrees.unmerged`, `base..branch`) calls the work unmerged. So in a `prs=on` project an issue whose
PR merged (`pr.state=merged`, or its merged event in the thread, which is posted before that label)
counts as merged whatever git says (`prMerged`, `src/pr-state.ts`): `>` asks nothing about its commits
(nor about the PR being open), and its resurrected agent is told it's "Done and merged", not that its
commits never reached main. One with no merged PR is checked by git, as before. The clear-up of a Done
issue never read git's ancestry: its worktree goes and its branch stays either way.

### The draft on the screen

While its PR is the board's, the card says whose move it is (DEV-12700, `prMark` in
`src/ui/board.tsx`): `● PR #14` while it's a draft (Jacob's), `◇ PR #14` once ready (the team's),
`● PR #14 closed` (short `● closed`) when closed without merging, `◇ 2 PRs` (or `● 2 PRs`) with
several in `pr`, and `◇ PR` while its description is written, before it has a number. Under
`NO_COLOR` the shape says whose it is (`●` his, `◇` someone else's). The thread's state line says
the same as the Needs-you row (`● draft PR #14: mark it ready`), or `◇ PR #14 is the team's: they
review and merge it on GitHub`.

A draft is his review (`prDraft`, `hisReview` in `src/model.ts`), and its thread's bottom line is
`a ready for review · gx open PR · gd diff · i write to ask · ? keys`:

- **`a`** marks it ready: a request (`prReady`) the runner does with `gh pr ready <n>`
  (`src/runner/pr-ready.ts`), in the background (a look doesn't wait for gh), then reads the repo at
  once. Meanwhile the issue holds `pr.ready=<the request's id>`: a restarted runner finds it with
  nothing on it and runs it again, and gh, finding the PR ready already, succeeds. On success it posts
  nothing itself: the poll sees the PR ready and says so (`◇ PR #14 marked ready for review by hjaykl:
  the team's`), as for one marked ready on GitHub. A failure (gh, no GitHub origin) goes in the
  thread, keyed by the request so each `a` that fails says its own reason, and the runner's tab; the
  PR stays his draft.
- **Writing** asks the worker, as in his review (DEV-830): it stays his draft. Its answer handed off
  again with nothing new on the branch (as the reviewer read it, or as it was pushed to the PR,
  `pr.head`) posts the summary and changes nothing, as in his review (DEV-10407).
- **`x`** asks for changes as in his review: back to In Progress, the PR left open. Its approved
  fix is pushed to the same PR ([Checks, conflicts and fixes](#checks-conflicts-and-fixes)).
- **`gx`**, with no message focused, opens the PR (its newest `kind=pr` event's `url`), whatever
  came after it in the thread.

### PRs linked by their Linear key or branch

A PR the runner didn't open is linked to an issue the way Linear links one (DEV-12726,
`src/runner/pr-links.ts`, the rule in `src/pr-link.ts`; `docs/proposals/pr-stage.md`, section 3):
**by the Linear key an issue carries (`linear=`) or by its branch, never by a board key** (Jacob,
2026-12-15). The board's keys never reach GitHub, and a PR that names one anyway links nothing: only
the open issues' Linear keys are looked for. Every 5 minutes, in the poll's own job for the repo (so the
two never write an issue's PR lists at once), the runner reads every open PR, paged to the end, and
those merged since its last look (a day back on its first look after a start, so a PR opened and
merged while it was stopped is still seen), and reads each one's title, branch and body:

| The PR says | Link |
| --- | --- |
| a closing word and the key (`Fixes ENG-482`, `Closes ENG-1, ENG-2 and ENG-3`, a `linear.app/…/issue/ENG-482/…` link, either as a Markdown link's text, `[ENG-482](…)`), or the key in its title or branch | closes it: `pr=` |
| `ref`, `refs`, `references`, `part of`, `contributes to`, `relates to`, `related to`, `towards` and the key | only refers to it: `pr.ref=`, shown, never finishing it |
| `skip ENG-482` or `ignore ENG-482` | nothing, whatever else names it |
| a head branch equal to an issue's `branch` label (a teammate's PR from the agent's pushed branch) | closes it, and `pr.branch=` names it |

A closing word outranks a referring one, and either outranks the key in the title or branch. The key
alone in the body, without a word, links nothing (Linear's rule). A link is the event `◇ PR #21 by sam
is linked (ENG-482)` (`, without closing it` for a reference), keyed `pr:<issue>:<n>:linked`, then the
number on the list; **nothing else moves**. The issue's own PR on its way (its description being
written or pushed) isn't linked: the opening labels it. From then on the poll reads a linked PR by
number with the runner's own, until it merges.

Several PRs can close one issue: `pr=14,21`, the runner's own first (the one `pr.state` describes,
when it has one), then those linked, and `pr.merged` lists those of either list that have merged. The
runner's opening keeps the linked ones after its own, and approving again after its own closed keeps
them too.

| GitHub says of a linked PR | The board does |
| --- | --- |
| a closing one merged, others that close it still open | event `✓ PR #21 merged by sam into main` saying what it waits for; `pr.merged`. **Done when the last merges** (Linear's rule), the runner's own included |
| the last closing one merged, the issue at `review=pr` with its own PR open or merged (or the last was the runner's own) | Done as the runner's own merging is: the task, the tab, the worktree, main caught up |
| the last closing one merged, the issue anywhere else (In Progress, Todo, Jacob's review, Backlog), or at `review=pr` while its own PR is being opened (its description written or pushed: its approved work isn't on GitHub yet) or after its own closed unmerged | it doesn't move: `pr.ask=<n>`, a Needs-you row `PR #21 merged and closes ENG-482: Done?`. **enter** on it opens the yes/no (`y` already copies an issue's key and title, so it isn't the key, as the Linear question's isn't): yes moves it to Done (what a move to Done asks first is asked), no leaves it; either way the question goes, and isn't asked again |
| closed without merging | it drops out of its list: event `✕ PR #21 closed without merging: no longer linked`. If every PR left that closes it has merged, that finishes it, as above, in the same label write as the list (DEV-15918): the poll reads nothing more of an issue with no PR left to read, so a stop between two writes would leave it with neither Done nor a row |
| one that only refers to it merged | event `◇ PR #22 merged by lee: it only referred to this`; `pr.merged`, nothing moves |

The runner's own PR closed without merging stays first on `pr` (his row says so, as before), but it is
no longer waited for: a teammate may have replaced it with a PR of their own. So once the linked ones
that close the issue have merged, in either order, he's asked whether it's Done (when it closes last, in
the same write as `pr.state=closed`).

Merged means the agent's work merged only for a PR from its branch ([above](#following-the-pull-request),
DEV-12694): its own, or `pr.branch`. A linked PR from another branch merging doesn't, so `>`, and a yes
to the question, still ask about the branch's commits not on main. Likewise the hand-off's rebase
(DEV-15260) is off only once its own PR or `pr.branch` is there: a PR that only names its key doesn't
make the branch anyone else's.

A sub-issue that landed on its parent's branch gets the parent's PR on its own `pr` when the PR opens:
it is already Done, so nothing follows it, and the PR's `Closes` line names its Linear key.

## Checks, conflicts and fixes

While its PR is open, the poll also looks at what it needs (DEV-12697, `src/runner/pr-fix.ts`, the rule
in `src/pr-fix.ts`; `docs/proposals/pr-stage.md`, "Ready: the team's"), in this order:

1. **Its own push, unlabelled.** The PR's head is what the runner was about to push (`pr.push`) when
   it stopped: it becomes `pr.head`, as an opening cut off finds it.
2. **Someone else pushed to its branch** (its head is neither `pr.head` nor `pr.push`, and origin agrees:
   a read answered from before the runner's own push, or GitHub not caught up with it yet, names the
   old head, so `git ls-remote` is asked first). The runner never pushes over it. Once the worker is idle (no turn open), their commits are fetched
   (`origin/<branch>`), and its branch fast-forwarded to them in the worktree when nothing would be
   lost (its own commits all in theirs, nothing uncommitted, nothing under way); otherwise the branch
   is left as it was. Their commit becomes `pr.head`, the next push's lease, and `pr.theirs` says who;
   the event `● sam pushed to PR #14: its agent has it` (`event=theirs`); Jacob has a Needs-you row
   (`waiting=you`) until he writes or the runner pushes again; and the worker is told in a turn of its
   own (rebase onto `origin/<branch>` if its branch wasn't moved; don't push). A fix that doesn't have
   their commits isn't pushed: it goes back to the worker to rebase.
3. **A conflict with its base** (`mergeable: CONFLICTING`), **or behind a base that must be up to date**
   (`mergeStateStatus: BEHIND`, which GitHub reports only where the branch's protection requires it).
   Only while the PR has it (`review=pr`, in review, its worker not in a turn: a rebase never runs
   under it) and its branch here is what the PR has (work not pushed hasn't been reviewed); checked
   again once its turn in the queue comes. In the background, one at a time per repo with landings,
   `pr.updating` (the PR's head, then also the commit the update made) written first: fetch, then
   the project's `pr.update` way, `rebase` onto `origin/<base>` (the default) or `merge` it in; clean,
   the tests and the leak check, then a push with the lease: `◇ PR #14 rebased onto main and pushed`
   (`event=updated`). A conflict (undone), failing tests, uncommitted work or a leak go to the worker
   as a failed landing, told to update the same way; origin unreachable waits for the next read (the
   branch put back); anything else (the lease refused) is Jacob's review. Behind but clean without
   that protection isn't touched: a push runs the checks again and may dismiss the team's approvals.
   An update that isn't pushed (the issue moved on meanwhile, its worker began a turn, origin
   unreachable) or that a stop cut off (`pr.updating` still naming the PR's head) is undone, and the
   branch put back at the PR's head (`git reset --keep`; the runner's own rebase still under way,
   named in the reflog, aborted), only when nothing else is on it: the branch exactly at the commit
   the update made, and never under a turn (looked at again once it's over). Anything else (a commit
   of the worker's on top, a rebase of its own) is never undone: the branch is left as it is and, while
   the PR still has the issue (in review at `review=pr`), it's Jacob's review, saying so
   (`event=failed`), where `a` pushes it as it is; moved on (handed off, canceled, In Progress), its
   status and review are left alone too. An update that fails once the issue has moved on is settled
   the same way: no approval written, nothing moved, nobody told. An undo that
   uncommitted changes refuse waits, said once in the runner's tab.
4. **Its checks failed** on its head: each check's latest run only (a commit carries a run per event),
   the required ones (read once from the base's rules), or every check in a repo with none. Sent once
   every check that counts has finished, so one message carries every failure, and once per head
   commit (`pr.ci`, written as the issue goes to the worker, and the note keyed `ci:<issue>:<sha>`), so
   a re-run that fails the same way isn't sent again. Only while the PR has it: a failure while the
   worker or Jacob has the issue, or its worker is in a turn, waits until it's back. It goes as a failed landing does (`✕ PR #14:
   checks failed on abc1234: test: to its agent`, `event=checks`): In Progress, the failing checks'
   names and addresses and the tail of each failed run's log (`gh run view --log-failed`), the worker
   asked for new commits on top and not to push. A check that isn't required is named, not sent.

What goes to the worker carries Jacob's approval, standing, where his review is on and the project keeps
approvals (`approved=jacob` is written again then: the opening took it off); else it is the
reviewer's, or no one's. The worker's fix is then a hand-off like any other. When the reviewer passes
it with his approval standing (or with his review off), or he approves it himself (`a`), it is pushed
to the same PR, in the background under `merge=running`: uncommitted work or a leak go back to the
worker, then the push with the lease (`pr.push`, then `pr.head`), and the issue is its PR's again
(`review=pr`): `◇ fix pushed to PR #14 · 2 commits` (`event=pushed`). Nothing new to push (a check that
failed on its own, say) is said, and it's back with the PR all the same. A push refused (someone else
pushed meanwhile) is never forced: his review, `event=failed`. So is a push a stop cut off (its
`merge=running` found after a restart): his review again, with a note saying so, not left at
`review=pr` unpushed, whether the PR is a draft or ready; `a` pushes it. In his review (anything his, or checks
failing too often), his `a` with nothing new to push gives it back to its PR (`◇ back with PR #14:
nothing new to push`, `event=back`): a new approval, so the count of failures and `pr.ci` go, and
checks still failing on that commit go to the worker again, a conflict is updated again. Nothing is rebased: an open PR's branch
moves onto its base only when GitHub needs it (3). The count of failures since his approval
(`approved.fails`) carries over the push, so a fix that keeps failing its checks is his after
`RETRIES`.

## Teammates' feedback

Jacob, 2026-12-15: teammates' comments and reviews stay on GitHub. The agent reads them but never
answers there, and nothing acts on them without his go, requested changes included (DEV-12718,
`src/runner/pr-feedback.ts`, the rule in `src/pr-feedback.ts`; the proposal's "Ready: the team's").

- **What counts.** Once its PR is ready (the team's), each poll compares GitHub's newest submitted
  review and PR comment with `pr.seen.*`, and reads anything newer (`GitHub.feedback`): submitted
  reviews of any kind with their line comments, and the PR's comments, his own included. A review is
  new by when it was submitted, never by its number: GitHub numbers a review, and its line comments,
  when its author starts it, so with two reviewers the one started first and sent last has the lower
  number (review 1). Its line comments come with it (a reply to one is a review of its own). PR
  comments aren't drafted, so their numbers do grow as they come. A bot's (GitHub calls its author one), a dismissed review and an
  approval with nothing written aren't a teammate's say: `pr.seen.*` move past them quietly.
- **When.** A review at once (one submission, its say complete); loose comments once the newest has
  had five minutes with no other, so a burst is one view. Feedback that comes while the worker is at
  work (a turn open, a landing, an update or a push to its PR), while the PR is a draft, or while a
  view waits for him, waits too, unseen, until the issue is back at `◇ PR #14`. Failing checks and
  conflicts aren't feedback: while a view waits for him they go to the worker as before, and the view
  is his again once the fix is back with its PR.
- **The worker's view.** It is asked, in a turn of its own (`pr.view`), only for its view: what it
  would change, what it would push back on, and why, headed **Would change** and **Would push back
  on**, a bullet a point. It is told not to edit, commit, push, hand off, or reply, resolve or react on
  GitHub; `issue ready` in that turn is refused. The message goes in the background as Jacob's do;
  until it arrives (`pr.view.sent`) it is only in the runner's memory, and a restarted runner drops
  the turn so the next poll asks again (`pr.seen.*` never moved). A turn that replaces the view's
  before it ends (Jacob writes meanwhile, a re-assign, a resurrect) drops it the same way: that
  turn's answer is a reply as any other, and the feedback is asked about again once the worker is
  free. A resurrect with nothing unsent from him opens no turn but takes the view's off, so no turn
  ends: a view with no turn open, and no message of his waiting to go, is dropped at the next look
  and asked again (DEV-16010). A request called undelivered that arrives late, and that the worker starts on, isn't taken
  as his go for changes (as the worker starting on its own in his review is): the feedback stays his.
- **Its answer** is posted as an event in place of its reply, the feedback (read again from GitHub)
  and the view folded under it: `◇ sam asked for changes on PR #14 · claude would change 2, push back
  on 1` (keyed by the newest IDs it covers, so a restart posts it once). Then `pr.seen.*` move to
  those IDs and the issue is his (`pr.feedback`): `● PR #14` on its card, a Needs-you row (`sam asked
  for changes on PR #14: x to make changes, a for none`), his review. With no worker running, or a
  message that doesn't arrive, the feedback comes to him all the same, `· no view`, saying why. An
  event over the board's 10,000 characters is cut to fit, the feedback and the view each keeping an
  even share and saying where the rest is (the PR, `gx`; the worker's tab, `gt`); the counts are taken
  from the whole answer. While the PR is closed or a draft again, that is what his row and card say;
  the feedback waits for his go again only once it is ready.
- **His keys there** (bottom line `x make changes · a no changes · i write to ask · gx open PR`):
  **`x`** opens the message field with `Make the changes you proposed.`, to send or edit; sending is
  his go, as `x` in his review: back to In Progress with the worker, then a hand-off and the reviewer
  as for any change, and the approved fix is pushed to the same PR ([Checks, conflicts and
  fixes](#checks-conflicts-and-fixes)). **Writing** asks the worker more and leaves it his. **`a`**
  means no changes: the event `◇ no changes: PR #14 is the team's again`, and it's `◇ PR #14` again.
  Moving the issue out of review, or its worker starting on its own (his words typed in its tab: back
  to In Progress, as in his review), ends the wait the same way as `x`.
- **Nothing is written to GitHub**: no replies, no resolved threads, no re-requested reviews.
  Answering the team is his, on GitHub.

## The board stays private

Jacob: the board is internal only, his own organising tool (DEV-12676, from
`docs/proposals/pr-stage.md`). Where the repo is a team's, its keys (`DEV-31`), its name and its
address must never reach what the team sees: commit messages, code, comments, branch names, PR
titles and bodies. A repo is a team's in a project with pull requests on (`prs=on`), or when its
entry in the config says `"private": true` ([config.md](config.md), DEV-12806): a work repo before
its PR stage, whose agents commit all the same and where `push=true` pushes main to the team.

- **The briefs.** The worker's opens `You're working on: <title> (Linear ENG-482)` rather than with
  the board's key, the Linear key from the issue's `linear` label when it has one, and says the rule:
  never write the board, its keys, its name or its links in commits, code, comments, branch names or
  anything pushed; the Linear key or nothing. The `issue` command stays as it is: it talks to the
  board, not the repo. The reviewer's brief says the same, and makes a commit message or an added
  line that breaks it a finding. The notes that ask the worker for commits (the reviewer's findings,
  a failed landing, a resurrected Done issue's brief) say it again; they may still name the key,
  since they reach only the agent.
- **The leak check** (`src/leak.ts`, pure; `leakCheck` in `src/land.ts` reads git for it): every
  commit a push would send, each on its own (a key one commit adds and a later one removes is
  still pushed): its message, the lines it adds, and the names of the files it adds, renames or
  copies (an empty or binary file included; a binary file's contents aren't searched, as git shows
  no lines of one: a file is binary when git finds a NUL in its first 8 KB, never because the
  repo's `.gitattributes` marks it `binary` or `-diff`, so a lockfile marked so is searched), and for a merge, what its resolution changed (`--remerge-diff`; what it merges
  in is checked as the commits that brought it). Each is searched for any team key of the config
  (`\b(DEV|OPS)-\d+\b`, so not `DEVELOP-2` or `dev-31`), the board's names (`Vercel Board`,
  `board-screen`) and its address (the host and port of the runner's `BOARD_URL`; a loopback address
  without a port isn't one, and with one it is by any of its names: `127.0.0.1`, `localhost`,
  `[::1]`). Lines it removes don't count, nor the name of a file it only edits.
  `prLeaks` checks a PR's title and body the same way, for the PR flow.
- **Whose commits.** The worker's own are the branch's that neither the remote's main
  (`origin/<main>`) nor local main has; a sub-issue's, those its parent's branch hasn't (the
  parent's are checked when the parent's work goes). What local main has that the remote hasn't
  would be pushed with the branch, but isn't the worker's to fix: a leak there is Jacob's, in his
  review.
- **When it runs**: before approved work goes to its pull request, from `a` or the reviewer's
  approval, and again before the push, on the rebased commits and the PR's title and body
  (`src/runner/pr.ts`, [Opening the pull request](#opening-the-pull-request)). With pull requests off, in a repo the config calls private, before `push=true`'s
  push of main (`pushLeaks` in `src/land.ts`, DEV-12806): after the rebase and before the tests,
  every commit the push would send that the remote's main hasn't, the rebased branch's the worker's,
  the rest of local main's Jacob's (as below); a branch its agent already merged into main is all
  local main's. With no `origin/<main>` here (a remote with no main yet, or never fetched) all of
  main's history is checked, since the push may send it all. Without `push=true` nothing is pushed, so nothing is checked: the briefs' rule is
  what keeps a key out of local main. A hit pushes nothing: it is a failed landing that is the worker's to fix, back
  to In Progress (`**Approved, but it can't go to a pull request**: it names the board: DEV-31 in
  src/a.ts:3 in commit 1a2b3c4, and 2 more. Nothing was pushed.`, or `but it can't be pushed to the
  team` before a push of main, `kind=merge-failed`), the note to the worker naming
  each commit and line, and saying to fix each in the commit that brought it (a commit on top that
  removes it isn't enough). Jacob's approval stands through the fix, as for any failed landing
  ([above](#an-approval-stands-through-a-fix)); a fresh `a` starts its count again. A repo the
  config hasn't, or whose folder is gone, is refused as a landing is (`kind=repo-missing`), and a
  check git can't make (no such branch, or a commit with more than 32 MB of text) is his, in his
  review.
