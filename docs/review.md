# Review and landing

A hand-off goes to the reviewer, then to Jacob, then lands: the stages, and what each does.

## Agent review

When an agent hands off (`issue ready`), or on `R` on an issue (or `/review` in its thread), the
`reviewer` profile starts in a background tab (`DEV-182 review`) in the issue's worktree,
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

Those are rounds, which start again at 1 after Jacob's `x` or a landing that failed. The thread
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
tried again until the issue changes, holding no room meanwhile. Leaving review any other way (a move, a landing, Jacob's `x`)
takes `review.due` off, so a later wait starts at the back; a move out of review takes the waiting review's `review=agent` and `review.asked` with it, since no reviewer is behind them. A landing takes `review.due` off when it starts, however it ends.

Findings that can't reach the worker (its tab is gone), and a reviewer that can't start, leave it
with Jacob too. Moving the issue to done closes a reviewer still at work.

`R` reviews work that exists: the issue must be In Progress or In Review, and its branch must have
commits its base doesn't (uncommitted work alone doesn't count). Otherwise nothing starts or moves,
and the bottom line says why: `DEV-12 has nothing to review yet (no commits on issue-12)`, `DEV-12
is Done: its work is on main`. The rule is `cantReview` in `src/review.ts`; the screen checks it to
answer at once, and the runner again before it starts the reviewer.

## Stages

A hand-off goes through the project's review stages in order: **agent** (the reviewer, above),
then **you** (Jacob's review, below). Each is on or off per project (labels on its root,
[Project settings](board.md#project-settings); both on unless turned off). A stage that's off is
skipped, and past the last one that's on the issue lands. The card's mark says who has the issue
(`⠹ reviewing` or `◇ reviewer`, `● you`, `◇ PR`).

Where it lands is the project's other setting, **pull requests** on or off (`prs=on` on its root;
off when unset, DEV-12608). Off, it lands on main, below. On, approved work goes to a pull request
instead (`review=pr`, the mark `◇ PR`, out of Needs you); nothing opens the pull request yet
(DEV-188), so the issue waits there and its thread says so. With pull requests on, an issue's work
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

Until the PR flow is built, the names from before DEV-12608 read as the new: `review.team` on a
project's root as `prs`, and `review=team` on an issue as `review=pr`. Nothing in flight changes.

Landing without Jacob waits while the worker is still in a turn (the one it handed off in), so its
reply is posted before Done closes its tab and nothing is committed while the branch lands
(`review=handoff`, `◌ to merge`); it lands when that turn ends, or when its tab closes.
Going to a pull request doesn't wait: a worker that handed off mid-turn is at `review=pr` at
once, and when that turn ends its reply is posted and it stays there, not waiting for Jacob
(DEV-12775).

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
  tests there, fast-forwards main (and the main checkout with it), and pushes first when the project
  says so. Then the issue goes to Done, which clears up as usual. It runs in the background, one at a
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

  Where pull requests are on, `a` gives it to its pull request instead (`review=pr`, `◇ PR`, out
  of Needs you); opening the pull request is DEV-188's.

### An approval stands through a fix

Jacob approves once (DEV-10841, `src/approval.ts`). When landing fails at a step that is the
worker's to fix (conflicts, failing tests, uncommitted work), his approval stays on the issue
(`approved=jacob`, `approved.at`) while the worker fixes it. The fix is handed off and reviewed as
any hand-off is, from review 1, the reviewer told what failed and to check the fix above all. When it
approves, the branch lands straight away, never waiting in Jacob's review: `Your approval from 15 Dec
10:02 stands and the reviewer passed the fix: merged`. With pull requests on by then, it goes to
its pull request instead. The needs he said to drop when he approved are dropped when it lands.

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

`>` still moves an issue to Done without merging (asking first when its branch has unmerged
commits).
