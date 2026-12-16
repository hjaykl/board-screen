# Proposal: pull requests on GitHub (DEV-12564)

Status: **proposed, with Jacob's answers** (2026-12-15, [Decided](#decided)), being built: the
setting, `gh`, branch names, the board kept private, the remote's main as the base and opening the
draft PR (DEV-12682, [docs/review.md](../review.md#opening-the-pull-request)), the PR poll's
draft, ready, merged and closed (DEV-12691, [docs/review.md](../review.md#following-the-pull-request)),
merged meaning the PR merged, not git's ancestry (DEV-12694), the card's marks, the Needs-you
rows and `a` marking a draft ready (DEV-12700, [docs/review.md](../review.md#the-draft-on-the-screen)),
a human's PR linked by its Linear key or branch, several PRs per issue (DEV-12726,
[docs/review.md](../review.md#prs-linked-by-their-linear-key-or-branch)), the PRs tab (DEV-12729,
[docs/screen.md](../screen.md#the-prs-tab)), failing checks, conflicts and fixes pushed to the
same PR (DEV-12697, [docs/review.md](../review.md#checks-conflicts-and-fixes)) and teammates' feedback
with the worker's view, sent on only with his go (DEV-12718,
[docs/review.md](../review.md#teammates-feedback)) are built; the rest isn't yet. It replaces the sketch in DEV-188, which waits on it. The build is filed as Backlog
issues ([The build](#the-build)).

Jacob, 2026-12-15: "'In review' also means in PR review, waiting for my team; this happens after my
approval. I approve the code changes → triggers a draft PR → I look at the draft and mark it as
ready → the ticket stays in review, but is now linked to a PR."

Jacob, later the same day: "instead of 'team stage' let's leave it as Pull Requests on / off as a
setting - it's more general". And, answering this proposal: the board is internal only, purely his
own organising tool, so nothing the team sees may carry its keys, its name or its links; teammates'
feedback stays on GitHub, and nothing acts on it without his go.

**In one paragraph.** With a project's pull requests on (`prs=on`), the board stays out of
sight: branches, commits, code and PR text never name it or its keys, and an agent's work is checked
for them before every push. Jacob's `a` no longer lands on local main: the runner rebases the branch
onto the remote's main, runs the tests, pushes the branch and opens a **draft** PR, titled with the
issue's Linear key when it has one. The draft is his (`● PR #14`, a Needs-you row) until he marks it
ready, from GitHub or with `a` again; then it is the team's (`◇ PR #14`). The runner polls GitHub
once a minute with `gh`. Failing checks and conflicts go to the worker as a failed landing does
today. Teammates' reviews and comments stay on GitHub: the worker reads them and gives its view (what
it would change, what it would push back on), that comes to Jacob, and only his go sends it work.
Fixes are pushed to the same PR; merged is Done, with the usual clear-up; closed without merging
comes to him. GitHub merges, never the runner, and no agent ever writes on GitHub. A PRs tab beside
Board and Backlog lists the open PRs, read by the screen from `gh` while it is open. The flow was
tried on `hjaykl/board-pr-sandbox` ([What the sandbox showed](#what-the-sandbox-showed)), except
reviews by someone else.

## The setting: pull requests on or off

Today the PR is a third review stage, `team`, after the reviewer and Jacob (`review.team` on the
project's root, `review=team` on the issue, the mark `◇ team`). Jacob wants it as one setting
instead: **pull requests on or off**. That is also what it is: not another reviewer in the chain,
but **where approved work goes**. Off, it lands on local main (and is pushed with `push=true`), as
today. On, it goes to a pull request, and GitHub merges.

| Today | Proposed |
| --- | --- |
| `review.team=<anything but off>` on the project's root | **`prs=on`** on the root (off when unset; `off`/`false` turn it off, as the other settings) |
| stages agent, you, team | stages **agent, you**; past the last stage that's on, the issue **lands**, and landing is local main or a PR, by `prs` |
| `review=team` on the issue (who has it) | **`review=pr`**: the PR has it. `pr.state` says whose move it is (draft: Jacob's; ready: the team's) |
| mark `◇ team` | `● PR #14` while it's a draft (his), `◇ PR #14` once ready |
| `toTeam` and its note "Its pull request is DEV-188's, not built yet" | `openPr` (the build); the note goes |

**Old labels.** Nothing opens a PR yet, so `review.team` is only a waiting room today. The rename
comes first and changes nothing else: the code reads `prs` and, for one release, `review.team` as
the same setting (and `review=team` as `review=pr`), the docs and the screen say "pull requests",
and the note says the issue waits for the PR flow. Once the PR flow lands, the fallback goes; a
project that still has `review.team` then gets one line in its thread asking for `prs=on`.

**With Jacob's review off.** `prs=on` and `review.you=off`: the reviewer's approval opens the PR as
a **draft**, so he still sees it before the team does (Jacob: yes).

## The board stays private

Jacob: the board is "internal only, purely my own organising tool". Its keys (`DEV-31`), its name
and its links must never appear in anything the team sees: PR titles and bodies, branch names,
commit messages, code comments. Today they would leak in three places: the branch is `issue-<n>`
(`branchOf` in `src/model.ts`, used at 13 call sites), the agent's brief opens with
`You're working on DEV-31: …`, and agents copy that into commits and comments (board-screen's own
convention, `DEV-n: …`, is the habit they learn).

**How a project is marked: it follows from `prs=on`** (recommended). A PR is what the team sees, so
a project with PRs on is a team's repo, and its agents, from their first commit, work under the rule.
No second setting to forget. If a repo ever needs the rule without PRs (a shared repo pushed
directly), a setting of its own (`private=on`) can come then; not now.

**What the rule changes, in a project with PRs on:**

| Where | Today | With PRs on |
| --- | --- | --- |
| the branch | `issue-<n>` | the issue's Linear branch name when it has a Linear key, else a slug of its title (below); kept in the issue's `branch` label from the start, as now, and read from there rather than worked out from the number |
| the agent's brief | `You're working on DEV-31: <title>` | the title, the Linear key if any, and a rule: **never write the board, its keys (`DEV-…`), its name or its links in commits, code, comments, branch names or anything pushed; use the Linear key, or nothing.** `issue ready`, `issue thread` and `issue new` stay as they are: they talk to the board, not the repo |
| the reviewer's brief | the board key | the same rule, and a finding when the diff or a commit message breaks it |
| the worker's notes (findings, failed landings, approval notes) | name the board key | still may (they reach only the agent), but say the rule again when they ask for commits |
| before every push | nothing | **the leak check**: the branch's commit messages (`git log origin/<base>..`) and the diff's added lines are searched for any team key of the config (`\b(DEV\|OPS)-\d+\b`), the board's name and its address. A hit pushes nothing: back to the worker, as a failed landing, naming the commit or line. The PR's title and body are checked the same way before they're sent. |

**The branch name.**
- With a Linear key (`linear=ENG-482` on the issue, below): `eng-482-<slug>`, the key lower case
  then a slug of the title, which is what Linear's "copy git branch name" makes without its optional
  user prefix, and which links the PR to the Linear issue by itself. A config value `branchPrefix`
  (`jacob/`) puts a prefix in front where the team's convention wants one; once a Linear sync can
  read Linear's own suggested name (its `branchName`), it uses that instead.
- Without one: `<slug>`, the title lower case, words joined by `-`, at most 40 characters cut at a
  word, with `branchPrefix` in front, and `-2`, `-3` when the name is taken locally or on the remote.
- Named once, when the agent starts, and kept in the `branch` label: renaming the issue later
  doesn't rename its branch. Sub-issues' branches stay local (they land on their parent's branch),
  but get the same kind of name, since their commits are pushed with the parent's.
- The worktree folder takes the branch's name (`/` becomes `-` in the folder); it is local, so it
  may still say anything.

**The PR's text.**
- **Title**: `ENG-482 <title>` with a Linear key (Linear links on the key in the title), else just
  the title.
- **Body**: written for the team, not the board, so it isn't the board's description or the worker's
  hand-off summary (both written for Jacob, both full of board talk). On approval, before pushing,
  the runner asks the worker for it in one turn (marked like the approval note's turn, so it isn't
  taken as more work): "write the PR's description for the team: what changed and why, how it was
  tested; no board keys or links; follow `.github/pull_request_template.md` if there is one", and
  for it to be written to a file the runner reads (`board-pr.md` in the worktree's git dir,
  `git rev-parse --git-dir`, since a worktree's `.git` is a file: never committed). With a Linear key the runner adds `Closes ENG-482` (and each sub-issue's Linear key
  that landed on the branch) at the end. The leak check reads it; Jacob reads it in the draft, which
  is the step he wanted anyway.
- Nothing says an agent wrote it: it is his PR, opened as him, after his approval.

**Linear keys.** An issue that comes from Linear carries its key as a label, `linear=ENG-482`, used
in the branch and the PR's title so the team's Linear moves. Without one there is no key at all.
How issues get from Linear onto the board, and so how that label gets there, isn't designed:
[Open: Linear onto the board](#open-linear-onto-the-board).

## 1. How Linear does it

From Linear's docs, read 2026-12-15: [GitHub](https://linear.app/docs/github) (the integration page,
nearly all of what follows), [Reviews](https://linear.app/docs/reviews) and
[Code & reviews settings](https://linear.app/docs/code-and-reviews).

| Question | Linear |
| --- | --- |
| Linking a PR to an issue | Any of: the issue ID in the **branch name** (its "copy git branch name", `cmd+shift+.`, in a format the workspace sets); the ID in the **PR title**; a **magic word** and the ID in the title or description (`Fixes ENG-123`, or the issue's URL). Magic words in PR comments don't link. A PR already open is linked by editing its title or description. Manual: remove a link from the issue's PR attachment; `skip ENG-123` / `ignore ENG-123` in the description stops a branch-name link coming back. |
| Kinds of link | **Closing** words (`fixes`, `closes`, `resolves`, `completes`, `implements`, …): the PR moves the issue through the workflow and to the merged status. **Non-closing** (`ref`, `part of`, `contributes to`, `towards`): moves it through the other statuses, but not to the merged status. **Relation** (`relates to`): linked, no status change. A branch name or title link acts as closing. |
| Which status a PR moves the issue to | A per-team setting (Team settings › Issues › Rules › Pull request and commit automations), with a status for each of: **draft PR opened**, **PR opened**, **review requested or activity**, **ready for merge**, **merged**. Default: In Progress when a PR opens, Done when it merges. Rules can differ by **target branch** (merged to `staging` → In QA, to `main` → Deployed; regex allowed; "no action" overrides). "Ready for merge" needs GitHub to call the PR mergeable and stable: any failing check, required or not, stops it, and without branch protection or required review it never fires. |
| Closed without merging | No automation for it: the list above has no "closed" event, so the issue stays where it was. The reverse exists: **cancelling** an issue (or marking it a duplicate) closes its open PRs linked by closing or contributing words, unless a PR also links another open issue. Completing an issue never closes a PR. |
| One PR, several issues | Several IDs after a magic word (`Fixes ENG-123, DES-5 and ENG-256`): each is linked and each moves. Squash-merging a branch that collected several PRs doesn't carry their links: the new PR must name the issues again. |
| Several PRs, one issue | Any linking method, any number. **The issue moves only when the last linked PR reaches the state**: with two PRs, both must merge before it goes to Done. |
| How a PR shows on the issue | An attachment per PR, listed in the issue's details: its state, and each reviewer's avatar with what they did (commented, asked for changes, approved), or "review requested" for a team review. Preview links from the description or a deploy bot's comment. A linkback comment on the PR with the issue's title and description. In Reviews (Linear's own PR inbox): checks, comments, the diff, merging, stacks with their order. Draft GitHub reviews (not yet submitted) don't show; check annotations aren't shown, only the overall status. |
| Commits | A magic word and the ID in a commit message links it: In Progress when pushed, Done when the commit reaches the default branch. Needs a webhook on the repo or org, and works for one GitHub org only. |
| Drafts | A draft PR has its own status rule. "Auto-convert draft PRs" (a personal setting) marks your own draft ready when a review is requested or it is approved. |
| Stacked PRs | Shown in Reviews (GitHub's own stacks, or chains inferred from branches); Linear doesn't make, reorder or restack them. |
| A PR with no issue | With "automatically link or create issues" on, Linear may match it to an issue (as a contributing link, so no Done on merge), and creates an issue for one still unlinked when it merges. `ENG-NEW` in a description creates an issue. |

What carries over: **links come from the PR itself** (branch, title, words), so a human's PR links
the same way as the runner's; **closing vs. referencing** decides whether a merge finishes the issue;
**the issue is done when its last closing PR merges**; **a PR closed unmerged does nothing by itself**.
What doesn't: Linear's per-team status table. The board has one In Review column and stages, so a
PR's state is a mark and a stage, not a column (the brief: "Linear sees only the team's meaning").

## 2. The flow on the board

Today `toTeam` (`src/runner/reviews.ts`) labels the issue `review=team` and says the PR "waits here".
This replaces it.

```
 a (PRs on) ──▶ PR text · leak check · rebase on origin/main · tests ──▶ push ──▶ draft PR ──▶ ● PR #14 (Jacob's)
                   │ fails: as a failed landing today                                      │ ready (GitHub, or a)
                   ▼                                                                       ▼
             worker, In Progress ◀──── checks fail · conflicts ──────────────────── ◇ PR #14 (the team's)
                   ▲                                                                       │ a review or comments
                   └──── Jacob's go (x) ◀── ● the worker's view of the feedback ◀──────────┤
             hand-off, reviewer passes, approval stands ──▶ push to the same PR            │ merged
                                                                                           ▼
                                                     closed unmerged ──▶ ● you     Done, cleared up
```

**The base is the remote's main, not local main.** Today a worktree starts from the main checkout's
branch, and the reviewer's diff, `gd`, the diff's size and the commit counts compare with it
(`worktrees.baseOf` and `work` in `src/worktrees.ts`; `ensure` makes the worktree from it). With PRs
on, local main moves only when one of the board's own PRs merges, and only if that checkout is clean
and on main. Once a teammate merges anything, `git diff main...HEAD` after a rebase onto
`origin/main` lists the teammate's commits as the issue's (the reviewer reproduced it in a scratch
repo), and new issues start from stale code. So, with PRs on, for an issue that isn't a sub-issue:
`git fetch` first, then **`origin/<base>`** is where a new worktree starts and what every review,
diff, size and count compares with. A sub-issue keeps its parent's branch, as now. A fetch that
fails (offline) is said once and falls back to the last `origin/<base>` fetched, never to local main.

**Opening it (on `a`, or the reviewer's approval where Jacob's review is off).**
- The worker writes the PR's description ([The PR's text](#the-board-stays-private)), in one turn.
- The runner does what a landing does up to the fast-forward, against the remote: fetch, rebase the
  branch onto `origin/<base>` in the worktree, run the project's tests, then the leak check. A
  conflict, failing tests, uncommitted work or a leak go back to the worker exactly as today, and his
  approval stands (`src/approval.ts`). So no PR is opened that can't merge, doesn't pass locally, or
  names the board.
- Then `git push --force-with-lease=<branch>:<pr.head> origin <branch>` (the lease names the commit
  it pushed last, explicitly: tried, see the sandbox), and `gh pr create --draft --base <base>
  --head <branch>`.
- **Before creating**, `gh pr list --head <branch> --state all`: a runner stopped between creating
  and labelling finds its PR rather than opening a second one (restart safety: the PR is on GitHub,
  so GitHub is where to look).
- It labels the issue `review=pr`, `pr=14`, `pr.state=draft`, `pr.head=<sha pushed>`, and posts
  the event `◇ draft PR #14 opened · 3 commits · 10:02` (`kind=pr`, key `pr:<issue>:14`), the URL
  folded under it, so `gx` opens it.

**The draft is Jacob's.** He said he looks at the draft before marking it ready. So while it is a
draft the issue is his: `● PR #14` on the card, a Needs-you row (`DEV-31 draft PR #14: mark it
ready`), and the thread's review line `a ready for review · gx open PR · gd diff · write to ask`.
- **Marking it ready: both** (Jacob: yes). In GitHub, the runner sees it on its next poll. On the
  screen, `a` again (`gh pr ready 14`): `a` already means "I'm happy, move it on", so no new key.
- **Writing** in the thread while it's a draft asks the worker, as in his review (DEV-830).
- **`x`** requests changes as today: the worker fixes, the fix is reviewed, and it is pushed to the
  same draft. The PR stays open.

**Ready: the team's.** `◇ PR #14`, out of Needs you, `pr.state=ready`. The runner watches it:

| GitHub says | The board does |
| --- | --- |
| a required check fails (on the PR's head, its latest run) | **straight to the worker** (recommended; the lead agrees), In Progress, as a failed landing: the failing check's name and the tail of its log (`gh run view --log-failed`), approval standing. Failing CI isn't the team's opinion, it's the same kind of fact as a failed landing's tests, and Jacob's go would only add a wait. Sent once all the head's checks have finished, so one message carries every failure, and once per head commit (key `ci:<issue>:<sha>`). A check that isn't required is shown, not sent; a repo with no required checks counts them all. |
| conflicts with main (`mergeable: CONFLICTING`), or behind it where branch protection requires an up-to-date branch (`mergeStateStatus: BEHIND`) | the runner updates the branch in the worktree, the team's way: the project's `pr.update` (on its root; `rebase`, the default, or `merge`) picks rebasing onto `origin/<base>` and pushing with the lease, or merging `origin/<base>` in and pushing plainly (a team that reviews commit by commit may want no force-push at all). Clean, it re-runs the tests and the leak check and pushes; conflicting, it goes to the worker as today's conflict, told to update the same way. Not on "behind but clean" without that protection: a push re-runs CI and may dismiss approvals, so only when GitHub needs it. Added by DEV-15260, which rebases at hand-off only until the PR is open, and never after ([review.md](../review.md#rebased-at-hand-off)). |
| a teammate's review (changes requested, approved with comments, or comments only), or comments on the PR | **stays on GitHub; comes to Jacob with the worker's view.** The runner gives the worker the feedback newer than `pr.seen.*`, kind by kind (the reviews' text and their line comments, the PR's comments), in a turn that only asks: "what would you change, and what would you push back on, and why? Don't edit, commit or reply." Its answer is posted as an event, `◇ sam asked for changes on PR #14 · claude would change 2, push back on 1`, the feedback and the view folded under it, and the issue is his: `● PR #14`, a Needs-you row. A review waits for nothing (it's one submission); loose comments wait until 5 minutes pass without another, so a burst is one view. Keyed by the three newest IDs, so a restart doesn't ask twice. |
| (Jacob, on that row) | **`x`** is his go: the message field opens with "Make the changes you proposed." for him to send or edit ("…but keep the old name"), and the worker goes to work: In Progress, fix, hand-off, reviewer, push. **Writing** asks the worker more, staying with him. **`a`** says no changes: back to `◇ PR #14`, the team's. Answering the teammate is his, on GitHub: no agent ever writes there. |
| approved, nothing to say | shown (`◇ PR #14 ✓`); nothing to do: the team merges. |
| merged | Done: completes the task, posts `✓ PR #14 merged by sam into main · 3 commits` (`kind=merged`, `into`, `by`, `pr`), clears up as Done does (the tab, the worktree, the local branch). "Merged" is the PR's state, not git's: a rebase or squash merge writes new commits (tried). Main checkout: `git fetch`, and fast-forward main when it is clean and on main; never forced. |
| closed without merging | a Needs-you row, and **nothing moves** (Jacob: yes): `PR #14 closed without merging (by sam)`. He can write to the worker (In Progress; once approved again the runner opens a new PR), `>` Done without landing, or cancel. |
| back to draft (by anyone) | Jacob's again: `● PR #14`, the row says who did it. |

The worker's fix after any of these is a hand-off like any other: the reviewer reads it from round
1, told what failed or what Jacob asked. When it passes and his approval stands, the runner pushes
to the same PR (with the lease, after the leak check) instead of landing, and the issue goes back to
`◇ PR #14`. The PR stays ready; asking the teammate to look again is Jacob's, on GitHub. If his
approval doesn't stand (the same rules as today: the reviewer won't pass it, agent review is off,
a fourth failure, he wrote meanwhile), it waits in his review, and his `a` pushes.

**The land-on-local-main step, with PRs on.** Off for that project: the runner never fast-forwards
or pushes main. What it keeps of landing is the first half (rebase, tests), now against the remote.
Sub-issues still land locally on their parent's branch, reviewed one by one, as today; it is the
parent's branch that gets the PR, when Jacob approves the parent. So one PR per parent is what the
model makes already, and `push=true` means nothing for a project with PRs on.

**Who finishes the issue.** Merged on GitHub → Done on the board. `>` on an issue with an open PR
asks first (`PR #14 is still open: Done anyway? it stays open on GitHub`).

## 3. The edge cases

**The data model, in short.** What the runner must remember is labels and keyed replies, as now.
GitHub is the truth about a PR; the board keeps only what the runner acts on and what a card shows.

| Label / reply | Holds |
| --- | --- |
| `pr=14` (or `pr=14,17`) | the issue's PRs that **close** it, by number, in the project's repo; `pr.repo=owner/name` when it isn't the repo's `origin` |
| `pr.ref=21` | PRs that only reference it (`part of`, `relates to`): shown, never finish it |
| `pr.state=draft\|ready\|merged\|closed` | the runner's PR's state, for the card's mark and Needs you; written only when it changes |
| `pr.head=<sha>` | the commit the runner last pushed: the lease for its next push, and how it notices someone else pushed |
| `pr.seen.review=<id>`, `pr.seen.comment=<id>`, `pr.seen.line=<id>` | the newest review, PR comment and line comment the worker has given its view on, **one ID per kind**: GitHub numbers reviews, PR comments and line comments separately (sandbox PR #1: review 6350958224 at 12:24:25, a comment one second later 7734819907), so one ID across kinds would take a later review for one already seen. IDs only grow within a kind. **As built** (DEV-12718, review 1): not for reviews, which GitHub numbers when started, not when submitted, so `pr.seen.review` holds the newest submission time and the reviews sent then; line comments come with their review, so there is no `pr.seen.line` |
| `linear=ENG-482` | the Linear issue it comes from: the branch, the PR's title, `Closes` in the body, and how a human's PR is linked |
| `branch=<name>` | as now, but named by the project's rule at start, and the only source of the name (no longer worked out from the number) |
| reply `kind=pr` | an event: opened, ready, back to draft, checks failed (sent), feedback and the worker's view, Jacob's go, conflict, closed, merged; each keyed by the PR and what happened (`pr:<issue>:14:merged`) |

Checks, review state, mergeable, authors and ages aren't copied to the board: they change all the
time, they are GitHub's, and only the PR view shows them.

| Case | Model | Screen |
| --- | --- | --- |
| **Several issues, one PR: sub-issues** | Already one PR per parent: the parent has `pr=14`; each sub-issue that landed on its branch gets `pr=14` too, and the body says `Closes` each sub-issue's Linear key (those that have one). Merge → each Done. | The parent's card `◇ PR #14`; sub-issues are folded under it, already In Review or Done. |
| **Several issues, one PR: unrelated** | The runner never makes one (one issue, one branch). A human's PR naming several Linear keys links each issue carrying one (below). | Each issue's thread shows the PR; the PR view shows its first key and `+2`. |
| **Several PRs, one issue: a follow-up** | The board's way is a follow-up issue, with its own branch and PR (Done is final). | Nothing new. |
| **…a split** | Split the issue into sub-issues before the PR, not the PR after. A human who splits a PR anyway: both PRs close it (`pr=14,17`); **Done when the last closing PR merges** (Linear's rule); a closed-unmerged one drops out of the list. | `◇ 2 PRs`; the thread lists both. |
| **…stacked PRs** | Out of scope (Jacob: yes). A human's stack links like any human PR. | — |
| **A PR opened by a human** | Linked **by the Linear key or the branch, never a board key** (none can appear). The poll reads each open PR's title, branch and body: a Linear key that an issue carries (`linear=`), with Linear's words (closing, or the key in the title or branch → `pr=`; `ref`, `part of`, `relates to` → `pr.ref=`; `skip ENG-482` → none), or a head branch equal to an issue's `branch` label (a teammate who opened the PR from the agent's pushed branch). It posts `◇ PR #21 by sam is linked (ENG-482)` once. **It doesn't move the issue** unless the issue is already at `review=pr`; merged → a Needs-you row `PR #21 merged and closes ENG-482: Done?` (enter on its row opens the yes/no: `y` alone already copies an issue's key and title, DEV-12726), since a stranger's PR finishing an issue an agent is still working on would surprise him. | The PR view lists it under "Not from the board" if nothing matched. |
| **A force-push by someone else** | `pr.head` ≠ the PR's head: the runner stops pushing to it (its lease would fail anyway), fetches the branch into the worktree when the worker is idle, and tells the worker on its next turn. A failed lease is a Needs-you row, never a forced push. | `● you`: "sam pushed to eng-482-add-a-retry: the worker has it now" |
| **Rebase onto a moved main** | Only when GitHub reports a conflict (above), or before the first push. Never merges main into the branch (history stays linear, as the board's landing). Reviews and diffs compare with `origin/<base>`, so teammates' commits never show as the issue's (above). | |
| **Merge conflicts on GitHub** | As a conflicted landing: to the worker, approval standing. | `◇ claude ✓ you`, as today |
| **Draft → ready → draft** | `pr.state` follows GitHub; draft is Jacob's, ready the team's. | `● PR #14` ⇄ `◇ PR #14` |
| **A PR on a fork** | The runner always pushes to the repo's `origin`. A human's fork PR links like any other; its CI may not run with secrets, and the runner can't push to it, so its failures and changes come to Jacob, not a worker. A work repo that requires forks (no push rights) is a config value, `pr.push=<remote>`, with `--head <owner>:<branch>`, not built until needed. | |

**Linear keys at work.** Board keys never reach GitHub, so they can't collide with a work Linear
team's key or link anything there by accident. The Linear key is the only key a PR carries, and with
Linear's integration on, it moves the team's Linear issue exactly as a teammate's PR would.

## 4. The PR view

**Where.** A third tab, **PRs**, beside Board and Backlog (`[ ]` switch them, as now), shown only
when a project in view has `prs=on`. Not a new top-level view: it is the same "one key from
the board" place, and the filter row (team, project, repo) narrows it as it narrows the board.

**What a row shows: Jacob's rule 1.** The ask lists nine columns; a row shows four and **one mark**,
and the rest is one step in (at 120 columns a detail pane that follows the selection).
Rows are grouped by **who has the PR**, as Home groups by who has an issue, so the first group is
always what needs him:

| Group | Holds | The row's mark (one, the first that applies) |
| --- | --- | --- |
| Yours | drafts; closed or back to draft; teammates' feedback with the worker's view, waiting for his go | `● draft`, `● closed`, `● feedback` |
| With the worker | checks failed, conflicts, or feedback he sent on | `⠹ claude` (or `◇ claude`, as the card) |
| With the team | ready, waiting on review | `◇ sam` (who it waits on), `◇ team` (a team review), `◌ checks` (pending), `✓ approved` |
| Not from the board | open PRs no issue names (Renovate, a teammate) | the same marks, by GitHub's state |

Merged and closed PRs drop out of the view (they are in the issue's thread).

**At 80 columns** (one pane; the title takes what's left):

```
 board-pr-sandbox                                             ● 2   runner up 2h
 Board  Backlog  PRs                                team: all · project: sandbox
────────────────────────────────────────────────────────────────────────────────
 Yours · 1
▌ #14  DEV-31  Add a retry to the fetcher                         ● draft     3h
 With the worker · 1
  #9   DEV-22  Rename the config keys                             ⠹ claude    4h
 With the team · 2
  #12  DEV-28  Parse dates in the importer                        ◇ sam       1d
  #11  DEV-27  Fix the flaky upload test                          ✓ approved  2d
 Not from the board · 1
  #15  —       Bump eslint to 9                                   ◌ checks    5m



 enter thread · gx open · a ready · gc re-run checks · [ ] tabs · ? keys
```

**At 120 columns**, the detail pane on the right (as the split's thread follows the board):

```
 board-pr-sandbox                                                                               ● 2   runner up 2h
 Board  Backlog  PRs                                                                team: all · project: sandbox
────────────────────────────────────────────────────────────────────────┬───────────────────────────────────────────
 Yours · 1                                                              │ #14 Add a retry to the fetcher
▌ #14  DEV-31  Add a retry to the fetcher          ● draft         3h   │ DEV-31 · In Review · claude
 With the worker · 1                                                    │ eng-482-add-a-retry → main · draft
  #9   DEV-22  Rename the config keys              ⠹ claude        4h   │
 With the team · 2                                                      │ Checks   ✓ 3 passed
  #12  DEV-28  Parse dates in the importer         ◇ sam           1d   │ Review   none asked yet
  #11  DEV-27  Fix the flaky upload test           ✓ approved      2d   │ Merge    clean · 3 commits · +40 −3
 Not from the board · 1                                                 │ By       jacob (the runner) · 3h ago
  #15  —       Bump eslint to 9                    ◌ checks        5m   │
                                                                        │ a marks it ready for review
                                                                        │
 enter thread · gx open · a ready · gc re-run checks · [ ] tabs · ? keys
```

With a PR that fails checks or waits on someone, the detail says it plainly: `Checks ✕ test failed
· sent to claude 10:40`, `Review ✕ sam asked for changes · sent to claude`, `Review ◇ waiting on sam,
lee (requested 1d)`, `Merge ✕ conflicts with main`. Below 80 columns the rows drop the age, then the
key. `NO_COLOR=1`: every mark has its shape and word already.

**Keys** (its own map; the board's movement keys):

| Key | Does |
| --- | --- |
| `j k`, `gg G` | move |
| `enter` | the linked issue's thread (the PR's first key; a PR with none opens the browser) |
| `gx` | the PR in the browser (`gh pr view --web`; `gx` is already "open a link") |
| `a` | mark a draft ready (`gh pr ready`); on a ready PR the bottom line says it's the team's to merge |
| `gc` | re-run the failed checks (`gh run rerun <id> --failed`) |
| `[ ]`, `f`, `/` | tabs, filter, search, as on the board |

No merge key: GitHub merges (Jacob: none).

**How it updates: polling, not webhooks.** A webhook needs an address GitHub can reach; the work
machine has none, and a relay (smee.io, a tunnel) sends work events through a third party, which a
work machine shouldn't. So:
- **The runner reads the PRs it tracks by number, every look, whatever their `updatedAt`.** A PR's
  `updatedAt` doesn't move when a check finishes (sandbox: PR #1's `slow` finished at 12:29:11, its
  `updatedAt` stayed 12:27:27), nor, probably, when main moving makes it conflict; and a page of the
  most recently updated PRs lets the runner's own PR drop off it in a busy repo (after the laptop
  sleeps overnight, say), so its merge would never be seen. So: one GraphQL query per repo with a
  `prs=on` project, every 60 s, naming each PR an open issue holds (`pr=`, `pr.ref=`) by number, as
  aliases (`p14: pullRequest(number: 14) { … }`), with `isDraft`, `state`, `headRefName`,
  `headRefOid`, `mergeable`, the latest reviews, the reviews' and comments' newest IDs, and each
  check's latest run. One point a query (up to 100 PRs). Faster (15 s) for a minute after it pushes
  or opens a PR. Nothing tracked, no query.
- **Finding PRs it doesn't track yet** (a human's, naming a Linear key or the branch: section 3) is a
  separate query, every 5 minutes: every **open** PR, **paged** to the end (`states: OPEN, first: 50,
  after: …`), with title, branch and body; plus merged PRs, newest update first, back to the last
  look, so a human PR opened and merged between two looks is still seen (merging does move
  `updatedAt`). A PR it links is tracked by number from then on.
- **The screen**, while the PRs tab is open, lists the open PRs with the same paged `OPEN` query and
  the detail fields, every 30 s (and at once on opening), in the background (`gh` is a process, so
  `Bun.spawn`, never blocking a frame). Closed tab, no polling. It reads; actions go to the runner
  (`a` on a PR is a request, like `a` today), except `gx`, which is the browser.
- **`gh event listen`** (new in `gh`, a preview) gets a PR's events within seconds with no public
  address, through GitHub's own stream (tried: [What the sandbox showed](#what-the-sandbox-showed)).
  Its subscriptions are per PR, last 24 hours, are limited in number and miss what happens while
  disconnected, and it is github.com only. So it can only make the runner look sooner, never replace
  the poll: later, and optional.
- The screen and runner don't share a cache: the screen is only a view, and a few queries a minute
  are nothing against the limit. A cache file would be a second copy of the truth.

## 5. GitHub access

**`gh`, not the API directly** (recommended). It is installed (2.107), already does auth for
github.com and Enterprise (`--hostname`, `GH_HOST`), keeps the token in the macOS keychain, and
`gh api graphql` covers the batched query. No new dependency, no token in the board-screen's config.
It runs with the user's own identity, so a PR is Jacob's, as if he opened it. Wrapped in one
module (`src/github.ts`) behind deps the runner takes, as Rex is (`RunnerDeps`), and faked under
test: `test/preload.ts` puts a `gh` that fails on the PATH, as it does `rex`, so a stray call fails.

**Auth on a work machine.**
- `gh auth login` (the browser flow). GitHub CLI is one of GitHub's **privileged OAuth apps**, so an
  org's OAuth app restrictions don't block it
  ([privileged OAuth apps](https://docs.github.com/en/apps/oauth-apps/using-oauth-apps/privileged-oauth-apps),
  [OAuth app access restrictions](https://docs.github.com/en/organizations/managing-oauth-access-to-your-organizations-data/about-oauth-app-access-restrictions)).
- **SAML SSO**: the token must be authorized for the org. The browser flow asks; a classic PAT is
  authorized after it is made, a fine-grained one when it is made, and may need an org owner's
  approval ([SSO and tokens](https://docs.github.com/en/authentication/authenticating-with-single-sign-on/authorizing-a-personal-access-token-for-use-with-single-sign-on)).
  An SSO session that lapses shows as a 403 naming SSO: the runner says so once (`gh can't reach
  acme: SSO needs you · gh auth refresh`) in its heartbeat and goes on without GitHub, never retrying
  in a loop.
- Scopes: `repo` (and `workflow` only if the runner ever pushes changes to `.github/workflows`, which
  agents' branches might: then a push without it is refused, and the thread says why).
- At start the runner checks `gh auth status` for each `prs=on` repo's host, as it checks the
  dotfiles (DEV-10490), and the top line says what's missing.

**Rate limits.** A user has 5,000 REST requests and 5,000 GraphQL points an hour, **shared with every
other tool acting as that user** (an IDE, Copilot, scripts), so the board must stay small in it
([REST limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api),
[GraphQL limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api)).
Per repo, the runner's tracked PRs once a minute (60 points an hour) and its search for new ones
every 5 minutes (12, more for a repo with over 50 open PRs), plus the screen's list every 30 s while
the tab is open (120): about 190 points an hour, so three repos with the tab open all hour cost about
600. Secondary limits: at most 80 content-creating requests a minute and 500 an
hour (PRs, comments, ready, re-runs), far above what the runner makes. REST `GET`s with an ETag that
come back `304` are free, which suits the per-PR reads (reviews, line comments) made only when a
look says something changed (a newer review or comment ID). On a 403/429 the runner backs off (honours `retry-after`), says so once,
and polls again later.

**What to cache, in memory only.** The runner keeps the last poll's result per repo, to see what
changed (a new review, a new state), and ETags for REST reads. A restart loses it and costs one
full poll: what it must not redo (a review sent, a merge acted on) is on the board as `pr.seen.*`,
`pr.state` and keyed replies. The screen keeps its rows while the tab is open. Nothing on disk.

## What the sandbox showed

Tried on `hjaykl/board-pr-sandbox` (private, a free account) on 2026-12-15 with `gh` 2.107, from a
scratch clone; PRs #1–3 are the probes, closed, and their branches deleted. Main wasn't touched:
the conflict and merge were made against a probe base branch.

| Tried | Found | So the design |
| --- | --- | --- |
| `gh pr create --draft`, `gh pr ready`, `gh pr ready --undo` | All work on a private repo on the free plan. `isDraft` follows at once. | as proposed |
| Branch protection | Refused: "Upgrade to GitHub Pro or make this repository public". So the sandbox has **no required checks and no required reviews**. | "Required" can't be the only test: a repo with no required checks counts every check (decided, 4a). |
| CI on a draft | Runs on drafts (the workflow's triggers decide, not GitHub). Marking ready and adding a label each started **another run on the same commit**: `statusCheckRollup` then held four `test`, four `lint`… with old passes and new failures mixed, and the rollup said `FAILURE`. | Read checks per name, **latest run only**; the rollup's own state isn't enough. |
| `fail-on-purpose` via the `ci-fail` label, then `gh run view --log-failed` | The log's tail names the cause ("the PR has the ci-fail label"): enough for the worker. | as proposed |
| `gh run rerun <id> --failed` after removing the label | **Failed again**: a re-run replays the original event, label and all. Removing the label had started a new run of its own. | `gc` re-runs a flaky check; it can't fix a failure that a label or the PR's state caused. Its hint says so. |
| `gh pr review --approve` / `--request-changes` on his own PR | Refused by GitHub: "Can not approve your own pull request". Comments work. | The runner opens PRs as Jacob, so **his own feedback can't be a GitHub review**: it goes through the board (`x`, writing). His own PR comments are feedback like a teammate's: they come back with the worker's view, and his go sends them. Approvals and requested changes need a second account to try; untried. |
| `reviewDecision` | `null` without required reviews; `latestReviews` lists submitted reviews (not comments). | Read `latestReviews` per reviewer, not `reviewDecision` alone. |
| A conflict with the base | `mergeable` was `UNKNOWN` for a few seconds after the base moved, then `CONFLICTING` / `DIRTY`. `gh pr update-branch --rebase` refused: "Cannot update PR branch due to conflicts". | Treat `UNKNOWN` as "ask again"; a conflict goes to the local rebase, then the worker. `update-branch --rebase` could rebase a clean PR without the worktree; not needed. |
| Someone else pushes to the branch, then `git push --force-with-lease=<branch>:<sha>` | Refused (`stale info`). A plain `--force-with-lease` would have passed had a fetch moved the remote-tracking ref first. | The lease names `pr.head` explicitly, always. |
| `gh pr close` (unmerged), `gh pr merge --rebase` | `state` `CLOSED` / `MERGED`, `mergedBy`. A rebase merge **writes new commits**: the branch's commits aren't ancestors of the base afterwards (`git cherry` sees one as equivalent; a squash of several wouldn't). | "Merged" comes from the PR's state, never from git: today's `worktrees.unmerged` (`base..branch`) would call a merged issue's work unmerged, and the clear-up, `>` and resurrect's "never reached main" read it. Built: DEV-12694 (`prMerged`). |
| The poll query (above) | Cost **1 point**. `isRequired` on a check needs the PR's number, so it can't be asked in a list of PRs. | One query a repo a minute, as proposed; required checks read once from the branch's rules and kept in memory. |
| `gh event listen --resource <pr> --follow` (new in `gh`, a preview) | Delivered ready, back to draft, a review and each check suite's end **within seconds**, with no public address: a thin event (`data.api_url`, a check suite's `conclusion`), read the PR after it. One subscription per PR, for 24 hours, a limited number per account, github.com only (not Enterprise Server or GHE.com), events missed while disconnected. | **Polling stays the truth**; a listener per open runner PR, where available, only makes the runner look sooner. Optional, and not first. |
| `gh`'s hints | Printed to stderr; `--json` output stays clean on stdout. | Parse stdout only. |

## 6. The work machine

| Differs from the lab | What must change | Kind |
| --- | --- | --- |
| **The board server.** vb-api.hjaykl.dev may be unreachable from work, and work content shouldn't sit on the lab's server (DEV-143). **Decided** (Jacob, 2026-12-15): a separate board server, running locally on the work laptop. | Run a Vercel Board server on the work machine; `~/.config/vb/settings` and `callers.env` point at it. The code reads the address from there already (nothing in `src/` names the lab). | setup |
| **Its own config.** Teams, repos, profiles, `cwd` all differ. | A `~/.config/board-screen/config.json` per machine. Teams with their own keys, which never leave the board. | setup |
| **Repos.** Work repos on GitHub, maybe several per project, PR templates, branch rules, required checks. | `repos` in that config, with `worktreeSetup` for installs: **never a committed `.board/worktree-setup`**, which would name the board in the team's repo. `branchPrefix` where the team wants one; the PR template is the repo's own (`.github/pull_request_template.md`). | code (branch names, `branchPrefix`) + config |
| **Pull requests are the norm there.** | `prs=on` on each work project's root; the PR flow itself is the build below. | code + config |
| **Agent profiles.** Which harnesses and models the employer allows; API keys or SSO for Claude Code there. | Profiles in that config; `reviewer` set to an allowed model. | config |
| **No lab Gitea, no lab CI.** Landing pushes to `origin` only when `push=true`; nothing assumes Gitea. | Nothing in code. Lab-only services (ntfy, Pocket ID) aren't used by board-screen. | none |
| **Rex and the dotfiles' agent library.** Assumed present (the runner checks them at start). | Install the dotfiles there (stow, `install.sh`), Rex, `hunk`, `gh`. The dotfiles are public, so nothing work-specific goes in them. | setup |
| **Worktrees.** `~/Dev/.worktrees/<repo>/<branch>`, the dotfiles' `wt` layout. | Fine if work repos live under `~/Dev`; check with the work repos' location. | setup |
| **Push.** At home `push=true` pushes main; at work main is protected and only GitHub merges. | Projects with PRs on never push main (above). `gh` logged in with SSO. | code (in the build) + setup |
| **The dispatcher's channel** ([config.md](../config.md): never named). | On a separate work board it may not exist. Still never named in the work config; the team channels are the config's own. | config |
| **Agents posting as Jacob.** The runner posts agents' replies as him with `author=`. On a work board he owns, fine; PRs are opened as him too. | Nothing: the PR is his, and says nothing of the board or of agents. | none |

## Open: Linear onto the board

How issues get from the work Linear onto the board hasn't been discussed (Jacob, 2026-12-15), and
this proposal doesn't design it. What it needs from that design is small: a board issue that comes
from Linear carries `linear=<key>` (and, if the sync can read it, Linear's suggested branch name).
Until then the label can be set by hand (`vb label`), and an issue without one simply has no key on
GitHub. Filed as its own exploration (below). The brief's "Linear sync" and "What flows to and from
Linear" (its Open, 4) are the same question. Explored in [linear.md](linear.md) (DEV-12679): one
issue at a time by Jacob's command or key, through Linear's API, setting `linear=` and
`linear.branch=` (Linear's suggested branch name); nothing written to Linear.

## Decided

Jacob, 2026-12-15, answering this proposal's questions:

| # | Question | Decided |
| --- | --- | --- |
| 0 | The setting's name | `prs=on` on the project's root; `review=pr` on the issue |
| 1 | Where the draft sits | Jacob's: `● PR #14`, a Needs-you row, until he marks it ready |
| 2 | Marking ready from the screen | `a` again, as well as in GitHub |
| 3 | Teammates' feedback | Stays on GitHub. The agent reads it and never responds there; it gives its view (what it would change, what it would push back on) to Jacob, and **only his go sends work to the worker**, requested changes included. Failing CI isn't team feedback: proposed here to go straight to the worker (the lead and I recommend it; say if not) |
| 4 | Non-required failing checks | Shown, not sent; a repo with no required checks counts them all |
| 5 | A PR closed unmerged | A Needs-you row; nothing moves |
| 6 | A human's PR | Linked by the Linear key or the branch, never a board key; merging it asks before Done |
| 7 | The PR's title and body | The Linear key (`linear=ENG-482`) in the title and branch when the issue has one, else no key at all. **Nothing the team sees names the board**: no board keys, name or links in PR text, branches, commits or code comments |
| 8 | The branch name | Not `issue-<n>`: the Linear branch name, else a slug of the title ([The board stays private](#the-board-stays-private)) |
| 9 | Rebasing an open PR | Only on conflicts |
| 10 | Stacked PRs | Out of scope |
| 11 | A merge key | None |
| 12 | PRs on with his review off | The reviewer's approval opens a draft |
| 13 | The work board | A separate board server, local on the work laptop |

Proposed here, his to overrule: the board-stays-private rule **follows from `prs=on`** rather than
a setting of its own; CI failures go straight to the worker; the PR's body is written by the worker
for the team, in one turn after his approval.

## The build

Filed as Backlog issues in board-screen, each small enough for one agent; what each waits on in
brackets.

| Issue | What | Waits on |
| --- | --- | --- |
| DEV-12608 | Pull requests as a project setting: `prs` replaces `review.team`, `review=pr` replaces `review=team`; the rename only | — |
| DEV-12611 | GitHub through `gh`: `src/github.ts` behind the runner's deps, faked in tests, `gh auth status` at start | — |
| DEV-12673 | Branch names by the project's rule: the `branch` label is the only source; Linear key or slug, `branchPrefix` | DEV-12608 |
| DEV-12676 | The board stays private with PRs on: the worker's and reviewer's briefs, the leak check before pushing | DEV-12608 |
| DEV-12682 | Open a draft PR on approval: the worker's PR text, rebase, tests, leak check, push with the lease, find or create | DEV-12611, DEV-12673, DEV-12676, DEV-12755 (the last to be set with `B`: filed after it) |
| DEV-12755 | The base is `origin/<base>` with PRs on: fetch, then worktrees start from it and reviews, `gd`, sizes and counts compare with it | DEV-12608 |
| DEV-12691 | The runner's PR poll: draft, ready, merged → Done, closed → Needs you | DEV-12682 |
| DEV-12694 | Merged means the PR merged, not git ancestry (the clear-up, `>`, resurrect) | DEV-12691 |
| DEV-12697 | Failing checks and conflicts (or behind a protected base) to the worker, the branch updated the project's way (`pr.update=rebase\|merge`); its fix pushed to the same PR | DEV-12691 |
| DEV-12700 | The card and thread: `● PR #14`, `◇ PR #14`, the Needs-you rows, `a` marks ready | DEV-12691 |
| DEV-12718 | Teammates' feedback: the worker's view to Jacob, his go (`x`) sends work, `a` no changes | DEV-12700 |
| DEV-12726 | Linking PRs by Linear key or branch; several PRs per issue; a parent's PR closes its sub-issues | DEV-12691 |
| DEV-12729 | The PRs tab | DEV-12611, DEV-12700 |
| DEV-12732 | The work machine: a setup checklist, tried there | DEV-12682 |
| DEV-12679 | Explore: Linear onto the board (where `linear=` comes from): [linear.md](linear.md), its build filed there | — |

Where an issue's body and this proposal differ, the proposal wins: the bodies of DEV-12691,
DEV-12697, DEV-12718, DEV-12726 and DEV-12729 were written before review 1, which changed the poll
(tracked PRs by number; new and open PRs paged on `OPEN`) and `pr.seen` (one ID per kind).

Later, not filed: a `gh event listen` per open runner PR, to look sooner (a preview; github.com only).

Each issue changes the docs it touches (`docs/review.md`, `docs/board.md`'s labels and kinds,
`docs/config.md`). The board-design brief, in the dotfiles, needs Jacob's decisions recorded too
(the team stage becoming `prs`, the board staying private); this repo doesn't edit it.
