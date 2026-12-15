# Proposal: pull requests on GitHub (DEV-12564)

Status: **proposed**, not built. It replaces the sketch in DEV-188, which waits on it. What Jacob
still has to choose is in [Decide](#decide); the build is filed as Backlog issues once he has.

Jacob, 2026-12-15: "'In review' also means in PR review, waiting for my team; this happens after my
approval. I approve the code changes → triggers a draft PR → I look at the draft and mark it as
ready → the ticket stays in review, but is now linked to a PR."

Jacob, later the same day: "instead of 'team stage' let's leave it as Pull Requests on / off as a
setting - it's more general".

**In one paragraph.** With a project's pull requests on (`prs=on`), Jacob's `a` no longer lands
on local main: the runner rebases the branch onto the remote's main, runs the tests, pushes the
branch and opens a **draft** PR. The draft is his (`● PR #14`, a Needs-you row) until he marks it
ready, from GitHub or with `a` again; then it is the team's (`◇ PR #14`). The runner polls GitHub
once a minute with `gh`: failing checks, conflicts and requested changes go to the worker as a
failed landing does today, and its fix, once the reviewer passes it, is pushed to the same PR;
merged is Done, with the usual clear-up; closed without merging comes to Jacob. GitHub merges,
never the runner. A PRs tab beside Board and Backlog lists the open PRs, read by the screen from
`gh` while it is open. Everything here was tried on `hjaykl/board-pr-sandbox` (see
[What the sandbox showed](#what-the-sandbox-showed)), except reviews by someone else.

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

**With Jacob's review off.** `prs=on` and `review.you=off`: the reviewer's approval opens the PR. As
a draft, so he still sees it first (`● PR #14`), or ready, straight to the team? See Decide.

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
 a (PRs on) ────────▶ rebase on origin/main, tests ─▶ push issue-<n> ─▶ draft PR ─▶ ● PR #14 (Jacob's)
                          │ fails: as a failed landing today                          │ ready (GitHub, or a)
                          ▼                                                           ▼
                    worker, In Progress ◀── checks fail · conflicts · changes ── ◇ PR #14 (the team's)
                          │ hand-off, reviewer passes, approval stands                │ merged
                          └──────▶ push to the same PR ─────────────────────────────▶ Done, cleared up
                                                                   closed unmerged ─▶ ● you: what now?
```

**Opening it (on `a`, or the reviewer's approval where Jacob's review is off).**
- The runner does what a landing does up to the fast-forward, against the remote: fetch, rebase the
  branch onto `origin/<base>` in the worktree, run the project's tests. A conflict, failing tests or
  uncommitted work go back to the worker exactly as today, and his approval stands
  (`src/approval.ts`). So no PR is opened that can't merge or doesn't pass locally.
- Then `git push --force-with-lease origin issue-<n>` (a lease on what it pushed last, so it never
  overwrites someone else's push), and `gh pr create --draft --base <base> --head issue-<n>`.
- **Before creating**, `gh pr list --head issue-<n> --state all`: a runner stopped between creating
  and labelling finds its PR rather than opening a second one (restart safety: the PR is on GitHub,
  so GitHub is where to look).
- **Title**: `<key>: <issue title>` (`DEV-31: Add a retry to the fetcher`). **Body**: the issue's
  description, then the worker's last hand-off summary, then `Closes DEV-31` (and each sub-issue
  that landed on this branch, `Closes DEV-32, DEV-33`), and a line saying it came from the board.
  Where the repo has a PR template (`.github/pull_request_template.md`), its headings come first
  and the rest goes under them (see Decide: the work repo may want its own shape).
- **Branch**: `issue-<n>` today, which holds the number and not the key. At work the team's own
  branch convention, and Linear's link from branch names, argue for a configurable format
  (`{key}-{slug}`, lower case: `dev-31-add-a-retry`). A code change; the default stays `issue-<n>`.
- It labels the issue `review=pr`, `pr=14`, `pr.state=draft`, `pr.head=<sha pushed>`, and posts
  the event `◇ draft PR #14 opened · 3 commits · 10:02` (`kind=pr`, key `pr:<issue>:14`), the URL
  folded under it, so `gx` opens it.

**The draft is Jacob's.** He said he looks at the draft before marking it ready. So while it is a
draft the issue is his: `● PR #14` on the card, a Needs-you row (`DEV-31 draft PR #14: mark it
ready`), and the thread's review line `a ready for review · gx open PR · gd diff · write to ask`.
- **Marking it ready: both** (recommended). In GitHub, the runner sees it on its next poll. On the
  screen, `a` again (`gh pr ready 14`): `a` already means "I'm happy, move it on", so no new key.
- **Writing** in the thread while it's a draft asks the worker, as in his review (DEV-830).
- **`x`** requests changes as today: the worker fixes, the fix is reviewed, and it is pushed to the
  same draft. The PR stays open.

**Ready: the team's.** `◇ PR #14`, out of Needs you, `pr.state=ready`. The runner watches it:

| GitHub says | The board does |
| --- | --- |
| a required check fails (on the PR's head, its latest run) | to the worker, In Progress, as a failed landing: the failing check's name and the tail of its log (`gh run view --log-failed`), approval standing. Once per head commit (key `ci:<issue>:<sha>`), so a re-run that fails again isn't sent twice. A check that isn't required: shown, not sent; a repo with no required checks counts them all (see Decide). |
| conflicts with main (`mergeable: CONFLICTING`) | the runner rebases onto `origin/<base>` in the worktree: clean, it re-runs the tests and pushes with the lease; conflicting, it goes to the worker as today's conflict. Not on "behind but clean": a push re-runs CI and may dismiss approvals, so only when GitHub can't merge it. |
| a review **requesting changes** (from `latestReviews`) | to the worker, In Progress: the review's text and its line comments (`gh api …/pulls/14/reviews/<id>/comments`), told to fix and hand off, not to push or reply on GitHub. Keyed by the review's ID, so a restart doesn't send it twice. |
| a review that only comments, or comments on the PR | a Needs-you row (`PR #14: 2 comments from sam`), not sent by itself; `enter` shows them, and a key sends them to the worker (see Decide). |
| approved | shown (`◇ PR #14 ✓`); nothing to do: the team merges. |
| merged | Done: completes the task, posts `✓ PR #14 merged by sam into main · 3 commits` (`kind=merged`, `into`, `by`, `pr`), clears up as Done does (the tab, the worktree, the local branch). Main checkout: `git fetch`, and fast-forward main when it is clean and on main; never forced. |
| closed without merging | a Needs-you row: `PR #14 closed without merging (by sam)`, with what he can do: write to the worker (In Progress, a new push reopens nothing: the runner opens a new PR once it's approved again), `>` Done without landing, or cancel. Nothing moves by itself, as in Linear. |
| back to draft (by anyone) | Jacob's again: `● PR #14`, the row says who did it. |

The worker's fix after any of these is a hand-off like any other: the reviewer reads it from round
1, told what failed. When it passes and his approval stands, the runner pushes to the same PR (with
the lease) instead of landing, and the issue goes back to `◇ PR #14`. The PR stays ready; the
runner re-requests review from whoever asked for changes (`gh pr edit --add-reviewer`). If his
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
| `pr.seen=<review id>` | the last GitHub review it sent the worker or showed Jacob |
| reply `kind=pr` | an event: opened, ready, back to draft, checks failed (sent), changes requested (sent), conflict, closed, merged; each keyed by the PR and what happened (`pr:<issue>:14:merged`) |

Checks, review state, mergeable, authors and ages aren't copied to the board: they change all the
time, they are GitHub's, and only the PR view shows them.

| Case | Model | Screen |
| --- | --- | --- |
| **Several issues, one PR: sub-issues** | Already one PR per parent: the parent has `pr=14`; each sub-issue that landed on its branch gets `pr=14` too, and the body says `Closes` each. Merge → each Done. | The parent's card `◇ PR #14`; sub-issues are folded under it, already In Review or Done. |
| **Several issues, one PR: unrelated** | The runner never makes one (one issue, one branch). A human's PR naming several keys links each (below). | Each issue's thread shows the PR; the PR view shows its first key and `+2`. |
| **Several PRs, one issue: a follow-up** | The board's way is a follow-up issue, with its own branch and PR (Done is final). | Nothing new. |
| **…a split** | Split the issue into sub-issues before the PR, not the PR after. A human who splits a PR anyway: both PRs close it (`pr=14,17`); **Done when the last closing PR merges** (Linear's rule); a closed-unmerged one drops out of the list. | `◇ 2 PRs`; the thread lists both. |
| **…stacked PRs** | Not made by the runner (see Decide). A human's stack links like any human PR. | — |
| **A PR opened by a human that names an issue key** | The runner's poll reads every open PR's title, branch and body in the project's repos for keys of the config's teams, with Linear's words: closing (or key in title/branch) → `pr=`, `ref`/`part of`/`relates to` → `pr.ref=`, `skip DEV-31` → none. It posts `◇ PR #21 by sam names this issue` once. **It doesn't move the issue** unless the issue is already at `review=pr`; merged → a Needs-you row `PR #21 merged and closes DEV-31: Done?` (`y`), since a stranger's PR finishing an issue an agent is still working on would surprise him. | The PR view lists it under "Not from the board" if no key matched. |
| **A force-push by someone else** | `pr.head` ≠ the PR's head: the runner stops pushing to it (its lease would fail anyway), fetches the branch into the worktree when the worker is idle, and tells the worker on its next turn. A failed lease is a Needs-you row, never a forced push. | `● you`: "someone pushed to issue-31: the worker has it now" |
| **Rebase onto a moved main** | Only when GitHub reports a conflict (above), or before the first push. Never merges main into the branch (history stays linear, as the board's landing). | |
| **Merge conflicts on GitHub** | As a conflicted landing: to the worker, approval standing. | `◇ claude ✓ you`, as today |
| **Draft → ready → draft** | `pr.state` follows GitHub; draft is Jacob's, ready the team's. | `● PR #14` ⇄ `◇ PR #14` |
| **A PR on a fork** | The runner always pushes to the repo's `origin`. A human's fork PR links like any other; its CI may not run with secrets, and the runner can't push to it, so its failures and changes come to Jacob, not a worker. A work repo that requires forks (no push rights) is a config value, `pr.push=<remote>`, with `--head <owner>:<branch>`, not built until needed. | |

**Linear keys at work.** If the work GitHub org has Linear's integration, Linear links any PR whose
title or branch holds one of its team keys. A board team key equal to a work Linear key (`ENG`)
would link the board's PRs to the wrong Linear issues: the work board's team keys must not be any
Linear team key. And the PR probably should name the work Linear issue the board issue came from
("from Linear ENG-482"), so the team's Linear moves too (see Decide).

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
| Yours | drafts; closed or back to draft; comments waiting for him | `● draft`, `● closed`, `● 2 comments` |
| With the worker | changes requested, checks failed, conflicts, sent to the worker | `⠹ claude` (or `◇ claude`, as the card) |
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
 With the worker · 1                                                    │ issue-31 → main · draft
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

No merge key: GitHub merges (Jacob: the team reviews after him). See Decide if he wants one.

**How it updates: polling, not webhooks.** A webhook needs an address GitHub can reach; the work
machine has none, and a relay (smee.io, a tunnel) sends work events through a third party, which a
work machine shouldn't. So:
- **The runner** polls for what it acts on: one GraphQL query per repo with a `prs=on` project, every
  60 s, for PRs updated since its last look (`pullRequests(first: 30, orderBy: UPDATED_AT DESC,
  states: [OPEN, MERGED, CLOSED])` with `isDraft`, `headRefName`, `headRefOid`, `mergeable`,
  `reviewDecision`, the latest reviews, `statusCheckRollup`, title and body for keys). One point a
  query: 60 an hour a repo. Faster (15 s) for a minute after it pushes or opens a PR.
- **The screen**, while the PRs tab is open, runs the same query for its rows every 30 s (and at
  once on opening), in the background (`gh` is a process, so `Bun.spawn`, never blocking a frame).
  Closed tab, no polling. It reads; actions go to the runner (`a` on a PR is a request, like `a`
  today), except `gx`, which is the browser.
- **`gh event listen`** (new in `gh`, a preview) gets a PR's events within seconds with no public
  address, through GitHub's own stream (tried: [What the sandbox showed](#what-the-sandbox-showed)).
  Its subscriptions are per PR, last 24 hours, are limited in number and miss what happens while
  disconnected, and it is github.com only. So it can only make the runner look sooner, never replace
  the poll: later, and optional.
- The screen and runner don't share a cache: the screen is only a view, and two queries a minute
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
At one query a minute per repo, plus the screen's every 30 s while the tab is open, three repos cost
about 300 points an hour. Secondary limits: at most 80 content-creating requests a minute and 500 an
hour (PRs, comments, ready, re-runs), far above what the runner makes. REST `GET`s with an ETag that
come back `304` are free, which suits the per-PR reads (reviews, line comments) made only when a
poll says something changed. On a 403/429 the runner backs off (honours `retry-after`), says so once,
and polls again later.

**What to cache, in memory only.** The runner keeps the last poll's result per repo, to see what
changed (a new review, a new state), and ETags for REST reads. A restart loses it and costs one
full poll: what it must not redo (a review sent, a merge acted on) is on the board as `pr.seen`,
`pr.state` and keyed replies. The screen keeps its rows while the tab is open. Nothing on disk.

## What the sandbox showed

Tried on `hjaykl/board-pr-sandbox` (private, a free account) on 2026-12-15 with `gh` 2.107, from a
scratch clone; PRs #1–3 are the probes, closed, and their branches deleted. Main wasn't touched:
the conflict and merge were made against a probe base branch.

| Tried | Found | So the design |
| --- | --- | --- |
| `gh pr create --draft`, `gh pr ready`, `gh pr ready --undo` | All work on a private repo on the free plan. `isDraft` follows at once. | as proposed |
| Branch protection | Refused: "Upgrade to GitHub Pro or make this repository public". So the sandbox has **no required checks and no required reviews**. | "Required" can't be the only test: a repo with no required checks counts every check (Decide 4). |
| CI on a draft | Runs on drafts (the workflow's triggers decide, not GitHub). Marking ready and adding a label each started **another run on the same commit**: `statusCheckRollup` then held four `test`, four `lint`… with old passes and new failures mixed, and the rollup said `FAILURE`. | Read checks per name, **latest run only**; the rollup's own state isn't enough. |
| `fail-on-purpose` via the `ci-fail` label, then `gh run view --log-failed` | The log's tail names the cause ("the PR has the ci-fail label"): enough for the worker. | as proposed |
| `gh run rerun <id> --failed` after removing the label | **Failed again**: a re-run replays the original event, label and all. Removing the label had started a new run of its own. | `gc` re-runs a flaky check; it can't fix a failure that a label or the PR's state caused. Its hint says so. |
| `gh pr review --approve` / `--request-changes` on his own PR | Refused by GitHub: "Can not approve your own pull request". Comments work. | The runner opens PRs as Jacob, so **his own feedback can't be a GitHub review**: it goes through the board (`x`, writing), and his own PR comments are his messages (Decide 3). Approvals and requested changes need a second account to try; untried. |
| `reviewDecision` | `null` without required reviews; `latestReviews` lists submitted reviews (not comments). | Read `latestReviews` per reviewer, not `reviewDecision` alone. |
| A conflict with the base | `mergeable` was `UNKNOWN` for a few seconds after the base moved, then `CONFLICTING` / `DIRTY`. `gh pr update-branch --rebase` refused: "Cannot update PR branch due to conflicts". | Treat `UNKNOWN` as "ask again"; a conflict goes to the local rebase, then the worker. `update-branch --rebase` could rebase a clean PR without the worktree; not needed. |
| Someone else pushes to the branch, then `git push --force-with-lease=<branch>:<sha>` | Refused (`stale info`). A plain `--force-with-lease` would have passed had a fetch moved the remote-tracking ref first. | The lease names `pr.head` explicitly, always. |
| `gh pr close` (unmerged), `gh pr merge --rebase` | `state` `CLOSED` / `MERGED`, `mergedBy`. A rebase merge **writes new commits**: the branch's commits aren't ancestors of the base afterwards (`git cherry` sees one as equivalent; a squash of several wouldn't). | "Merged" comes from the PR's state, never from git: today's `worktrees.unmerged` (`base..branch`) would call a merged issue's work unmerged, and the clear-up, `>` and resurrect's "never reached main" read it. A build issue. |
| The poll query (above) | Cost **1 point**. `isRequired` on a check needs the PR's number, so it can't be asked in a list of PRs. | One query a repo a minute, as proposed; required checks read once from the branch's rules and kept in memory. |
| `gh event listen --resource <pr> --follow` (new in `gh`, a preview) | Delivered ready, back to draft, a review and each check suite's end **within seconds**, with no public address: a thin event (`data.api_url`, a check suite's `conclusion`), read the PR after it. One subscription per PR, for 24 hours, a limited number per account, github.com only (not Enterprise Server or GHE.com), events missed while disconnected. | **Polling stays the truth**; a listener per open runner PR, where available, only makes the runner look sooner. Optional, and not first. |
| `gh`'s hints | Printed to stderr; `--json` output stays clean on stdout. | Parse stdout only. |

## 6. The work machine

| Differs from the lab | What must change | Kind |
| --- | --- | --- |
| **The board server.** vb-api.hjaykl.dev may be unreachable from work, and work content shouldn't sit on the lab's server (DEV-143). The brief already says "a local one on the work laptop". | Run a Vercel Board server on the work machine; `~/.config/vb/settings` and `callers.env` point at it. The code reads the address from there already (nothing in `src/` names the lab). | setup |
| **Its own config.** Teams, repos, profiles, `cwd` all differ. | A `~/.config/board-screen/config.json` per machine. Teams with their own keys (not a work Linear key, above). | setup |
| **Repos.** Work repos on GitHub, maybe several per project, PR templates, branch rules, required checks. | `repos` in that config; a repo's `.board/worktree-setup` or `worktreeSetup` for installs; the branch format and PR body template per repo (`branchFormat`, `prTemplate`). | code (format, template) + config |
| **Pull requests are the norm there.** | `prs=on` on each work project's root; the PR flow itself is the build below. | code + config |
| **Agent profiles.** Which harnesses and models the employer allows; API keys or SSO for Claude Code there. | Profiles in that config; `reviewer` set to an allowed model. | config |
| **No lab Gitea, no lab CI.** Landing pushes to `origin` only when `push=true`; nothing assumes Gitea. | Nothing in code. Lab-only services (ntfy, Pocket ID) aren't used by board-screen. | none |
| **Rex and the dotfiles' agent library.** Assumed present (the runner checks them at start). | Install the dotfiles there (stow, `install.sh`), Rex, `hunk`, `gh`. The dotfiles are public, so nothing work-specific goes in them. | setup |
| **Worktrees.** `~/Dev/.worktrees/<repo>/<branch>`, the dotfiles' `wt` layout. | Fine if work repos live under `~/Dev`; check with the work repos' location. | setup |
| **Push.** At home `push=true` pushes main; at work main is protected and only GitHub merges. | Projects with PRs on never push main (above). `gh` logged in with SSO. | code (in the build) + setup |
| **The dispatcher's channel** ([config.md](../config.md): never named). | On a separate work board it may not exist. Still never named in the work config; the team channels are the config's own. | config |
| **Agents posting as Jacob.** The runner posts agents' replies as him with `author=`. On a work board he owns, fine; PRs are opened as him too. | Nothing; say in the PR body that an agent wrote it (see Decide). | none |

## Decide

Jacob's to choose; each has a recommendation.

0. **The setting's name.** `prs=on` (recommended: short, and reads as "pull requests: on"), or
   `pr=on`, or `pull-requests=on`. The issue's `review=pr` follows whichever.
1. **Where the draft sits.** (a) Jacob's: `● PR #14`, a Needs-you row, until he marks it ready
   (recommended: he said he looks at the draft first). (b) The team's from the start (`◇`), and he
   marks it ready from GitHub when he gets round to it.
2. **Marking ready from the screen.** (a) `a` again, in the thread and the PR view (recommended: one
   key for "move it on"). (b) Only in GitHub. (c) A new key.
3. **Comments that don't request changes.** (a) To Jacob, a Needs-you row and a key to send them
   to the worker (recommended: teammates comment for many reasons, and an agent acting on every one
   is noisy). (b) Straight to the worker, like requested changes. His own comments on a PR (GitHub
   won't let him approve or request changes on a PR the runner opened as him): (a) sent to the
   worker as his messages (recommended), (b) treated like anyone's.
4. **Non-required checks that fail.** (a) Shown, not sent, and where a repo requires none (as on a
   free private repo), every check counts (recommended). (b) Every failing check is sent.
5. **A PR closed unmerged.** (a) A Needs-you row, nothing moves (recommended; Linear does nothing
   either). (b) Back to In Progress. (c) Canceled.
6. **A human's PR that names an issue.** (a) Linked and shown; merging it asks before Done
   (recommended). (b) As Linear: closing words finish it. (c) Ignored: only the runner's PRs count.
7. **The PR's title and body at work.** (a) `<board key>: <title>`, the board's summary, `Closes
   <board key>`. (b) Also the work Linear issue's key (`ENG-482`), so the team's Linear moves (needs
   the board issue to carry it: a `linear=ENG-482` label). (c) Only the Linear key. Say whether the
   body should say an agent wrote it.
8. **The branch name.** (a) Keep `issue-<n>` (recommended until a work repo's rule says otherwise).
   (b) A per-repo format with the key (`dev-31-add-a-retry`), Linear-style.
9. **Rebasing an open PR.** (a) Only on conflicts (recommended). (b) Whenever main moves.
   (c) Never: conflicts go to the worker to merge main in.
10. **Stacked PRs.** Out of scope for now (recommended); revisit once the plain flow is in use.
11. **A merge key.** None (recommended: the team merges). Or `M` in the PR view, for repos where he
    may merge his own approved PRs.
12. **PRs on with his review off.** The reviewer's approval opens (a) a draft, so he still sees it
    first (recommended while it's new), or (b) a ready PR, straight to the team.
13. **The work board.** A Vercel Board server on the work laptop (recommended, per the brief), or a
    hosted one the employer allows. DEV-143 has the history.

## The build (1 and 2 filed; the rest once Decide is answered)

Each small enough for one agent; `needs` in brackets.

1. **Pull requests as a setting (the rename)**: `prs` on the project's root replaces `review.team`,
   `review=pr` replaces `review=team`, stages are agent and you; the old labels read as the new for one
   release; the screen, notes and docs say "pull requests". No PR behaviour. [] Filed: DEV-12608.
2. **`src/github.ts`**: `gh` behind deps (`pr list/create/ready/view`, the GraphQL poll, `run rerun`,
   `run view --log-failed`), stdout only; checks per name, latest run; reviews from `latestReviews`; a
   failing fake `gh` in `test/preload.ts`; `gh auth status` in the runner's start check. [] Filed: DEV-12611.
3. **Open the draft PR on approval**: rebase onto the remote, tests, push with the lease (`pr.head`),
   find or create the PR, labels and the `kind=pr` event; projects with PRs on never land on main. [1, 2]
4. **The runner's PR poll and its outcomes**: draft/ready, merged → Done and clear-up, closed → Needs
   you, back to draft; restart-safe through `pr.state` and keyed replies. [3]
5. **"Merged" from the PR, not from git**: `worktrees.unmerged` and what reads it (the clear-up, `>`,
   resurrect's "never reached main") take a merged PR as merged, since a rebase or squash merge on
   GitHub writes new commits. [4]
6. **Back to the worker**: failed checks, conflicts (rebase or the worker), requested changes; the fix
   pushed to the same PR when the reviewer passes it and the approval stands. [4]
7. **The card and thread**: `● PR #14` / `◇ PR #14`, the Needs-you rows, the thread's review line, `a`
   marks ready. [4]
8. **Linking PRs that name an issue**: keys and words from title, branch and body; `pr=`, `pr.ref=`;
   several PRs per issue (Done on the last merge); the sub-issues of a parent's PR. [4]
9. **The PRs tab**: the grouped rows, the detail pane at 120, `enter`, `gx`, `a`, `gc`, the screen's
   own poll while it's open; frame tests at 80 and 120 and `NO_COLOR`. [2, 7]
10. **Per-repo PR settings**: branch format, PR body template, `pr.repo`. [3]
11. **The work machine's setup**: a checklist in `docs/` (board server, config, `gh` and SSO, dotfiles,
    profiles), tried on the machine. [3]

Later, not filed: a `gh event listen` per open runner PR to look sooner (a preview; github.com only).

`docs/review.md`, `docs/board.md` (the new labels and kinds) and the brief change with the issues
that change them.
