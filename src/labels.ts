// The board's vocabulary (DEV-10486). The board is the state: what the screen shows and the runner
// needs after a restart is a label on an issue's task or a reply in its thread, so a label's name is
// part of the on-disk format. A name typed out at each use made a typo a silent bug; every one is
// named here instead, and test/labels.test.ts checks docs/board.md names each of them.
//
// Each name is `as const`, so an array of them stays an array of Labels: the store's writes take
// only Labels to unset, so a group spelt as one label (`...APPROVED` for `...APPROVED_LABELS`, which
// unsets labels `a`, `p`, …) doesn't compile.
//
// What a value may hold is here too (labelText, labelFits): the board refuses one over 256 characters
// or with a line break, so text from elsewhere is made to fit where it becomes a label (DEV-11367).
//
// Every feature adds to this file, so a new name goes where its name puts it, not at the end
// (DEV-15399): in each section the constants are in name order, each under a comment of its own (those
// that share one stay together, placed by the first), and a list has one entry a line, in name order.
// Case doesn't count, as in the imports. Where an order means something, its comment says so.
// test/labels.test.ts checks the constants and KINDS, and says where one that's out of place goes.
//
// Pure, and imported by the runner and the screen alike, so it imports nothing.

// ---- an issue's labels

/** Its assignee, a profile. */
export const AGENT = "agent" as const
/** Jacob's approval while it stands through a fix (src/approval.ts): `jacob`, when (APPROVED_AT), the
 *  needs he said to drop (APPROVED_DROP), how many landings failed since (APPROVED_FAILS). */
export const APPROVED = "approved" as const
export const APPROVED_AT = "approved.at" as const
export const APPROVED_DROP = "approved.drop" as const
export const APPROVED_FAILS = "approved.fails" as const
/** What was approved, kept when its landing's rebase onto main conflicted (DEV-14231, src/rebase.ts):
 *  the commit of main the branch was cut from (APPROVED_BASE), and the branch's commit then
 *  (APPROVED_HEAD). The worker's next hand-off is compared with them, so a rebase alone gets a rebase
 *  review, or none. Kept for Jacob's standing approval and for the reviewer's with his review off. */
export const APPROVED_BASE = "approved.base" as const
export const APPROVED_HEAD = "approved.head" as const
/** Whether its agent's last turn ended asking Jacob something: yes or no, written when it ended. */
export const ASKED = "asked" as const
/** A Done issue's agent was resurrected (Jacob wrote to it); SEEN when he last saw its answer. */
export const BACK = "back" as const
export const SEEN = "seen.at" as const
/** Its branch, checked out in its agent's worktree; on a project's root, the project's branch. */
export const BRANCH = "branch" as const
/** When the runner saw it Done and completed its task (DEV-100): what the keeper's runs and Home's
 *  stale update count landings by. Issues done before it have none. */
export const DONE_AT = "done.at" as const
/** On a Done issue: its follow-up, which its agent moved onto. */
export const FOLLOWED = "followed" as const
/** A follow-up (`issue follow-up`): the Done issue it follows, and the request that made it. */
export const FOLLOWS = "follows" as const
export const FOLLOWS_REQ = "follows.req" as const
/** Filed by an agent (`issue new`): the key of the issue it was filed from. */
export const FROM = "from" as const
/** Where it landed, as a fact for its Done card (DEV-17906): the main branch a landing fast-forwarded
 *  (LANDED; not a parent's branch), and `yes` once origin has it (LANDED_PUSHED): that landing pushed
 *  it, or the runner saw origin's main reach it later.
 *  Issues landed before these have neither. */
export const LANDED = "landed" as const
export const LANDED_PUSHED = "landed.pushed" as const
/** The commit that landing put on main (DEV-17906): once origin's main has it (pushed by hand, or by a
 *  later push=true landing), the runner writes LANDED_PUSHED (src/runner/pushed.ts). */
export const LANDED_SHA = "landed.sha" as const
/** A Done or canceled issue isn't cleared up, and why (src/leftover.ts). */
export const LEFTOVER = "leftover" as const
export const LEFTOVER_AT = "leftover.at" as const
/** The Linear issue it comes from (`ENG-482`): a project with pull requests on names its branch by
 *  it, and it is the only key its agent may write in what it pushes (src/leak.ts, DEV-12676). */
export const LINEAR = "linear" as const
/** A question the look asks Jacob about a change in Linear (DEV-13125): `canceled`, `done` or
 *  `reassigned` (LINEAR_ASKS), and since when. A Needs-you row in any open column, Backlog included;
 *  cleared by his answer, by the look once Linear no longer says it, or at clear-up. */
export const LINEAR_ASK = "linear.ask" as const
export const LINEAR_ASK_AT = "linear.ask.at" as const
/** The open question's key, as LINEAR_ASKED holds it: what a withdrawal takes out of LINEAR_ASKED, so
 *  the same change made again asks anew. */
export const LINEAR_ASK_KEY = "linear.ask.key" as const
/** Questions waiting behind the open one, `<kind>@<key's hash>@<time>` each, space-separated: a
 *  cancellation outranks done, which outranks reassigned, and the one that loses is asked by the look
 *  after the open one is answered, if Linear still says it (DEV-13125 review 1). */
export const LINEAR_ASK_NEXT = "linear.ask.next" as const
/** The questions the look has asked, a short hash of each one's event key, space-separated, newest
 *  last (DEV-13125 review 1 of DEV-12679): a history entry that grows after Jacob answered gets a newer
 *  updatedAt, so the look reads it again, and this stops it asking again. */
export const LINEAR_ASKED = "linear.asked" as const
/** The newest time the board has read of it in Linear (the issue's updatedAt, a comment's createdAt):
 *  written last at import, so an issue with LINEAR_ID and none is an import to finish (DEV-13111). */
export const LINEAR_AT = "linear.at" as const
/** Linear's suggested branch name at import, which branch naming takes ahead of its own (DEV-13111). */
export const LINEAR_BRANCH = "linear.branch" as const
/** `yes`: Linear can't be read for it any more, so the look stops asking (DEV-12679); `issue edit
 *  --linear` takes it off. */
export const LINEAR_GONE = "linear.gone" as const
/** Linear's own ID (UUID) for it, which doesn't change when the issue moves team: what a second import
 *  and the look ask by, and what the import's idempotency keys name (DEV-13111). */
export const LINEAR_ID = "linear.id" as const
/** Linear's project milestone (its UUID, DEV-16779). On a milestone's reply (KINDS.milestone): the one
 *  it was made from, what an import finds it by, so a rename in Linear doesn't make a second. On an
 *  issue: the one it was in when last read, so the look tells a move in Linear from one made here. */
export const LINEAR_MILESTONE = "linear.milestone" as const
/** On an issue: a Linear milestone it is in that its board project doesn't take (no project here, or
 *  its Linear project goes to another), said once in its thread; LINEAR_MILESTONE stays the one its
 *  milestone here came from (DEV-16779 review 2). */
export const LINEAR_MILESTONE_AWAY = "linear.milestone.away" as const
/** The runner is landing it, since when. */
export const MERGE = "merge" as const
export const MERGE_AT = "merge.at" as const
/** A landing's tests failed and its worker has it (DEV-14988): MERGE_HEAD the branch's commit they
 *  failed on, MERGE_BY who approved it (jacob, agent, none), MERGE_TURN the turn the merge error
 *  opened. That turn ending with the branch still there lands it again; MERGE_AGAIN once it has, so
 *  it's done once between hand-offs. */
export const MERGE_AGAIN = "merge.again" as const
export const MERGE_BY = "merge.by" as const
export const MERGE_HEAD = "merge.head" as const
export const MERGE_TURN = "merge.turn" as const
/** The milestone it serves (DEV-13974): a slug its project's thread defines, on an issue or a to-do;
 *  on a milestone's own reply (KINDS.milestone), that milestone's slug. */
export const MILESTONE = "milestone" as const
/** The unfinished issues it needed that the runner has seen while its agent had it, by ID,
 *  space-separated: what its agent is still to be told of once they have all landed, gone when it has
 *  been (DEV-18133, src/runner/needs.ts). */
export const NEEDS_OWED = "needs.owed" as const
/** Its parent issue: a sub-issue takes its parent's project, repo and Rex session. */
export const PARENT = "parent" as const
/** Approved and parked, since when (DEV-17906, src/parked.ts): with `pr.open=manual` its approval
 *  keeps its branch (committed, its worktree kept, nothing pushed) and opens no pull request until
 *  Jacob asks (`O`, `issue pr`). A fact, not a status: the issue stays In Review with no review stage,
 *  and the screen shows it at the top of Done. PARKED_OPEN: when he asked to open its PR, kept through
 *  any fix the opening needs until the PR is open, so the next approval opens it rather than parking
 *  again. */
export const PARKED = "parked" as const
export const PARKED_OPEN = "parked.open" as const
/** At parking (DEV-17906): the tab it closed (PARKED_BLOCK, so a stop before the close is finished by
 *  the next look, and only that tab: one brought back since, by Jacob writing, stays), and the commit
 *  its branch was at (PARKED_HEAD, what was approved: a branch moved since goes back to his review
 *  rather than opening a PR on the old approval). */
export const PARKED_BLOCK = "parked.block" as const
export const PARKED_HEAD = "parked.head" as const
/** What parking leaves on an issue, which anything that ends it takes off: a hand-off, changes asked
 *  for, a move. PARKED_OPEN isn't one: it's the opening asked for, kept through a fix. */
export const PARKED_LABELS = [
  PARKED,
  PARKED_BLOCK,
  PARKED_HEAD,
] as const
/** Its pull requests (DEV-12682), with pull requests on: the numbers of those that close it (`14` or
 *  `14,21`: the runner's own first, then any linked by their Linear key or branch, DEV-12726), the
 *  commit the runner last pushed to its own (PR_HEAD: the lease for its next push), and its own's state
 *  (PR_STATE: draft, ready, merged, closed; a linked PR has none). */
export const PR = "pr" as const
export const PR_HEAD = "pr.head" as const
export const PR_STATE = "pr.state" as const
/** Asks Jacob whether it's Done (DEV-12726): the PR whose merge left none of the PRs that close it
 *  open, while the issue wasn't its PR's (review=pr): a PR he didn't open shouldn't finish what an
 *  agent may still be doing. Since when (PR_ASK_AT). A Needs-you row; gone with his answer. */
export const PR_ASK = "pr.ask" as const
export const PR_ASK_AT = "pr.ask.at" as const
/** When pr.state last changed (the PR opened, or the poll saw it move, DEV-12691): how long its
 *  Needs-you row has waited. */
export const PR_AT = "pr.at" as const
/** The linked PR whose head is its own branch (DEV-12726: a teammate's PR from the agent's pushed
 *  branch): its merge merges the agent's work, and its branch is no longer only the runner's to
 *  rebase. Gone when that PR is unlinked. */
export const PR_BRANCH = "pr.branch" as const
/** Who last made its PR a draft again or closed it (DEV-12700), as GitHub's timeline names them: its
 *  Needs-you row says who. Gone with any other move. */
export const PR_BY = "pr.by" as const
/** The head commit of its open PR whose failing checks went to its worker (DEV-12697): sent once per
 *  commit, so a check run again that fails the same way isn't sent again. */
export const PR_CI = "pr.ci" as const
/** Teammates' feedback on its PR waits for Jacob's go (DEV-12718): when its worker's view of it came
 *  (PR_FEEDBACK), a Needs-you row from then; and what the feedback was (PR_FEEDBACK_WHAT: `sam asked for
 *  changes on PR #14`), written when the worker is asked, for the row and the view's event. `x` (his go)
 *  or `a` (no changes) takes both off. */
export const PR_FEEDBACK = "pr.feedback" as const
export const PR_FEEDBACK_WHAT = "pr.feedback.what" as const
/** The PRs of its PR and PR_REF lists that have merged (DEV-12726): not read again, and Done once
 *  every PR that closes it is among them. */
export const PR_MERGED = "pr.merged" as const
/** The commit it is about to push, written just before the push and gone with pr.head's write after
 *  it: a runner stopped between them knows that commit on origin as its own push. */
export const PR_PUSH = "pr.push" as const
/** Jacob's `a` on its draft PR (DEV-12700), its request's id, from before gh pr ready runs until gh
 *  has answered: a restarted runner finds it and runs it again. */
export const PR_READY = "pr.ready" as const
/** PRs that only refer to it (`part of ENG-482`, DEV-12726): linked and shown, never finishing it.
 *  PR is those that close it: the runner's own first (the one PR_STATE describes), then any linked. */
export const PR_REF = "pr.ref" as const
/** What feedback on its PR its worker has given its view on (DEV-12718): the newest PR comment, by
 *  GitHub's number (PR_SEEN_COMMENT), and the newest review by when it was submitted, with the reviews
 *  submitted then (PR_SEEN_REVIEW: `<when>/<id>,<id>`). Not a review's number: GitHub numbers a review
 *  when its author starts it, so one sent after another may have the lower number. Its line comments
 *  come with it. Unset: none yet. */
export const PR_SEEN_COMMENT = "pr.seen.comment" as const
export const PR_SEEN_REVIEW = "pr.seen.review" as const
/** The description's turn (its PR_TEXT) whose message has reached the worker: until then the
 *  message is only in the runner's memory, so a restarted runner gives the issue back (unstick). */
export const PR_SENT = "pr.sent" as const
/** While the worker writes the PR's description, that turn's TURN (so its end opens the PR). */
export const PR_TEXT = "pr.text" as const
/** Who pushed to its PR's branch when the runner didn't (DEV-12697): their push is fetched into the
 *  worktree, its worker told, and Jacob's Needs-you row says who. Gone with the runner's next push. */
export const PR_THEIRS = "pr.theirs" as const
/** How many times the worker has been asked to write the PR's description again since the approval,
 *  because the last one named the board. */
export const PR_TRIES = "pr.tries" as const
/** While the runner brings its open PR's branch up to date (DEV-12697 review 1): the commit the PR had
 *  then. Found after a stop, with its branch elsewhere, that update was the runner's own, and is undone. */
export const PR_UPDATING = "pr.updating" as const
/** While its worker gives its view of teammates' feedback on its PR (DEV-12718): that turn's TURN
 *  (PR_VIEW), so its answer is the view's event and not a hand-off or more work; the same once the
 *  message has reached the worker (PR_VIEW_SENT: until then it's only in the runner's memory, and a
 *  restarted runner asks again); and the newest comment and review it covers (PR_VIEW_UPTO:
 *  `<comment>;<review>`, each as its pr.seen label has it, or empty), which become pr.seen.* when the
 *  view comes. */
export const PR_VIEW = "pr.view" as const
export const PR_VIEW_SENT = "pr.view.sent" as const
export const PR_VIEW_UPTO = "pr.view.upto" as const
/** Its project's slug; on a project's root, the project's own. */
export const PROJECT = "project" as const
/** Where its agent works: a folder from the config's `repos`. */
export const REPO = "repo" as const
/** The command that resumes its agent's conversation (src/resurrect.ts). */
export const RESUME = "resume" as const
/** Its review (src/review.ts): who has it (REVIEWS), Jacob asking for it (REVIEW_ASKED, `R`), when the
 *  reviewer started (REVIEW_AT) and its pane (REVIEW_BLOCK), who cleared it to land (REVIEW_BY:
 *  REVIEW_BYS), the worker answering findings (REVIEW_FIX), the commit the reviewer read (REVIEW_HEAD),
 *  which round (REVIEW_ROUND), the reviewer's profile (REVIEWER). */
export const REVIEW = "review" as const
export const REVIEW_ASKED = "review.asked" as const
export const REVIEW_AT = "review.at" as const
export const REVIEW_BLOCK = "review.block" as const
export const REVIEW_BY = "review.by" as const
export const REVIEW_FIX = "review.fix" as const
export const REVIEW_HEAD = "review.head" as const
export const REVIEW_ROUND = "review.round" as const
export const REVIEWER = "reviewer" as const
/** Its review is due but waits for one of its project's agents to finish (DEV-13287): since when.
 *  Set with review=agent; the reviewer's start takes it off. */
export const REVIEW_DUE = "review.due" as const
/** The review under way is a rebase review: it reads what the rebase changed (DEV-14231). */
export const REVIEW_REBASE = "review.rebase" as const
/** Cleared to land without a review because the hand-off only rebased the approved commits, with
 *  identical patches (DEV-14231): the branch's commit that was compared, until it lands or doesn't.
 *  A branch that moved from it by then is checked again (DEV-14604, src/runner/rebase.ts skipHolds). */
export const REVIEW_SKIP = "review.skip" as const
/** Its agent's Rex pane, once started. */
export const REX_BLOCK = "rex.block" as const
/** The board ID of the last of Jacob's replies its agent was sent. */
export const SENT_UPTO = "sent.upto" as const
/** `failed` when its last start failed, twice (DEV-18131); since when, and why in words. */
export const START = "start" as const
export const START_AT = "start.at" as const
export const START_WHY = "start.why" as const
/** Its column (STATUSES). A canceled task is canceled, a completed one done, whatever this says. */
export const STATUS = "status" as const
/** Its agent is stuck (STUCK_KINDS), since when, and the question waiting in its tab (src/stuck.ts). */
export const STUCK = "stuck" as const
export const STUCK_AT = "stuck.at" as const
export const STUCK_MSG = "stuck.msg" as const
/** The project's tests passed on the branch's code as it was at hand-off or review start, run by the
 *  board (DEV-14206, src/evidence.ts): when (TESTS_AT) and the code's fingerprint, a tree
 *  (TESTS_PASSED). Gone when there was no such pass. On a landing's reply, tests.at says its tests
 *  weren't run again: that pass counted. */
export const TESTS_AT = "tests.at" as const
export const TESTS_PASSED = "tests.passed" as const
/** When its agent's open turn started (src/turns.ts). */
export const TURN = "turn.at" as const
/** The turn Jacob's message from the board opened (its turn.at), while it's open: its answer is his
 *  to read, never put aside as waiting on another issue (DEV-14988). */
export const TURN_JACOB = "turn.jacob" as const
/** The turn the lead opened (its turn.at), while it's open: judged when it opens, by its prompt
 *  ([lead]), so a [lead] message arriving in a turn something else opened doesn't make it the lead's
 *  (DEV-14988, review 2). */
export const TURN_LEAD = "turn.lead" as const
/** TURN's time, when that turn is the worker's answer to a reviewer's approval note. */
export const TURN_NOTE = "turn.note" as const
/** A delivery to its agent the runner last called failed, while what that failure did stands:
 *  `<what>@<turn>@<failed>[@<reply>]` once pasted (UNDELIVEREDS; src/undelivered.ts, Mark), else `unpasted`.
 *  A late arrival or its agent starting work takes it back (DEV-13936). */
export const UNDELIVERED = "undelivered" as const
/** What a failed delivery of findings took off the issue that success keeps (`review.asked`, Jacob's
 *  standing approval), as JSON, so a take-back puts it back (DEV-13936, review 5). */
export const UNDELIVERED_KEPT = "undelivered.kept" as const
/** WAITINGS: `you` while it waits for Jacob's move; `needs` while its agent's turn ended waiting on
 *  an unfinished issue it needs, told when that lands (DEV-14988). WAITING_AT since when. */
export const WAITING = "waiting" as const
export const WAITING_AT = "waiting.at" as const

// ---- a to-do's root (KINDS.todo, DEV-160); PROJECT and FROM too

/** Who it is for: `jacob` (src/todos.ts). */
export const ASSIGNEE = "assignee" as const
/** When it is due, a date (2026-12-20). */
export const DUE = "due" as const

// ---- a suggestion's root (KINDS.suggestion, DEV-147, src/suggestions.ts); BY and PROJECT too

/** How it ended (ENDEDS), none while it is open, and when (ENDED_AT): what a drop's 7 days count from. */
export const ENDED = "ended" as const
export const ENDED_AT = "ended.at" as const
/** Its changes, one a label: `part.1`, `part.2`… (PARTS_MAX at most), each `<act> <issue's ID> <value>`
 *  (`move 14490 todo opus`), or `<act> <title>` for `new` and `todo`. */
export const PART = "part" as const
/** `yes`: filed with `issue suggest --together`, all of it or none. */
export const TOGETHER = "together" as const

// ---- a project's root (Project settings in docs/board.md); PROJECT and BRANCH too

/** How many of its agents may run at once, workers and reviewers together (src/starting.ts). */
export const AGENTS = "agents" as const
/** `each-time`: every landing needs Jacob's `a`, so his approval doesn't stand through a fix. */
export const APPROVAL = "approval" as const
/** The keeper writing the project's update (DEV-100, src/keeper.ts): when its last run started
 *  (KEEPER_AT, written before its tab opens and kept after it, for the hour between runs); its pane
 *  while it writes (KEEPER_BLOCK) and when that was written (KEEPER_OPENED, what Rex not listing it
 *  yet is counted from, DEV-14132); how many runs in a row ended without an update (KEEPER_FAILED,
 *  DEV-14132); and when the last run whose update was posted started (KEEPER_POSTED, what the next
 *  one counts landings from). */
export const KEEPER_AT = "keeper.at" as const
export const KEEPER_BLOCK = "keeper.block" as const
/** The keeper's morning run (DEV-14017, src/keeper-morning.ts): the last day it ran or was skipped
 *  (KEEPER_DAY, YYYY-MM-DD, written before its tab opens), and a hash of the facts the last morning run
 *  was briefed with (KEEPER_FACTS), so a project where nothing changed since is skipped. */
export const KEEPER_DAY = "keeper.day" as const
export const KEEPER_FACTS = "keeper.facts" as const
export const KEEPER_FAILED = "keeper.failed" as const
export const KEEPER_OPENED = "keeper.opened" as const
export const KEEPER_POSTED = "keeper.posted" as const
/** `project` on a project's root (KINDS.project), `todo` on a to-do's; on a reply, what kind of event
 *  it is (KINDS). */
export const KIND = "kind" as const
/** When an approval opens its pull request (DEV-17906): `auto` (the default) at once, `manual` only when
 *  Jacob asks (`O`, `issue pr`): approving parks it (PARKED). */
export const PR_OPEN = "pr.open" as const
/** How an open pull request's branch is brought up to date when it conflicts with its base, or is
 *  behind one that must be up to date (DEV-12697): `rebase` (the default) or `merge`. */
export const PR_UPDATE = "pr.update" as const
/** Pull requests on or off (DEV-12608): where approved work goes, local main or a pull request. */
export const PRS = "prs" as const
/** `prs`'s name before DEV-12608 (the team stage), read as `prs` for one release so nothing in flight
 *  changes; goes once the PR flow lands. */
export const PRS_OLD = "review.team" as const
/** `true`: a landing on main pushes it to origin. */
export const PUSH = "push" as const
/** Agent review, on or off (on when unset). */
export const REVIEW_AGENT = "review.agent" as const
/** How many agent reviews run before changes requested go to Jacob (DEV-15154, src/review.ts
 *  roundsOf): a whole number, at least 1; 4 when unset or not one. */
export const REVIEW_ROUNDS = "review.rounds" as const
/** Jacob's review, on or off (on when unset). */
export const REVIEW_YOU = "review.you" as const
/** The command that tests a landing, or `none`. */
export const TEST = "test" as const
/** How many minutes a turn may run before its agent counts as stuck (src/stuck.ts). */
export const WORKING_LIMIT = "working.limit" as const

// ---- the lead's root (KINDS.lead, DEV-135, src/lead-thread.ts): its first message is Jacob's focus note; SEEN too

/** When Jacob last set his focus note (`issue focus`): the note is the root's own text. */
export const FOCUS_AT = "focus.at" as const
/** The id of Jacob's newest message in the lead's thread that its last asked run's brief had (DEV-149,
 *  src/lead-asked.ts), written with its pane once its tab opened: a message of his newer than it is what the next run is
 *  for. Its answer carries it as ANSWERS. */
export const LEAD_ASKED = "lead.asked" as const
/** The lead's run, as a project's keeper's labels are its (src/runner/short-run.ts): when its last run
 *  started (LEAD_AT), its pane while it writes (LEAD_BLOCK: what `issue suggest` knows it by) and when
 *  that was written (LEAD_OPENED), how many runs in a row ended without an answer (LEAD_FAILED), and
 *  when the last run whose answer was posted started (LEAD_POSTED). */
export const LEAD_AT = "lead.at" as const
export const LEAD_BLOCK = "lead.block" as const
/** The lead's morning brief (DEV-145, src/lead-morning.ts): the last day it ran or was skipped (LEAD_DAY,
 *  YYYY-MM-DD, written before its tab opens); a hash of what each run's brief was counted from
 *  (LEAD_FACTS, written with its start, asked or not), so a morning where nothing changed since its last
 *  answer is skipped; and the start of the last morning run (LEAD_MORNING), whose answer is posted as
 *  KINDS.morning. SEEN: when Jacob last opened the lead's view with a morning brief on Home. */
export const LEAD_DAY = "lead.day" as const
export const LEAD_FACTS = "lead.facts" as const
export const LEAD_FAILED = "lead.failed" as const
export const LEAD_MORNING = "lead.morning" as const
export const LEAD_OPENED = "lead.opened" as const
export const LEAD_POSTED = "lead.posted" as const
/** When this morning's run began (DEV-145): the first look at or after the config's `morning`, which the
 *  lead's brief waits LEAD_WAIT from at most, so a restart doesn't start the wait again. */
export const MORNING_AT = "morning.at" as const

// ---- a reply's labels; KIND too

/** A landing: already there (ALREADY), how many commits, the branch it went into (INTO), pushed, and
 *  when Jacob's standing approval was given (STANDS); a failed one, why. */
export const ALREADY = "already" as const
export const COMMITS = "commits" as const
export const INTO = "into" as const
export const PUSHED = "pushed" as const
export const STANDS = "stands" as const
export const WHY = "why" as const
/** On the lead's answer (DEV-149, src/lead-asked.ts): the id of Jacob's newest message in its thread that
 *  its run's brief had (its LEAD_ASKED), so what he wrote after has no answer yet. */
export const ANSWERS = "answers" as const
/** Who wrote it: an agent's profile, a reviewer's, `runner`, `keeper` (a project's update) or `lead` (its
 *  answer, in its own thread). */
export const AUTHOR = "author" as const
/** Who approved: jacob, a reviewer's profile, or none. On a suggestion's root, who made it
 *  (SUGGESTERS). */
export const BY = "by" as const
/** The issue an agent filed (`issue new`). */
export const FILED = "filed" as const
/** On a pull request linked to an issue (KINDS.pr, event linked, unlinked or merged; DEV-12726): how
 *  (LINK: LINKS), and what named it (VIA: its Linear key, or its branch). */
export const LINK = "link" as const
export const VIA = "via" as const
/** Which review this is through the issue's life (ROUND starts again after Jacob's changes). */
export const NUMBER = "number" as const
/** On a milestone's reply (KINDS.milestone, DEV-13974): its place among its project's milestones (ORDER),
 *  and the date it aims for (TARGET: YYYY-MM-DD, shown, nothing enforced). MILESTONE too. */
export const ORDER = "order" as const
export const TARGET = "target" as const
/** A pull request's event (KINDS.pr): what happened (opened, ready, draft, closed, reopened, feedback, kept), and its address; PR, COMMITS too. */
export const PR_EVENT = "event" as const
export const PR_URL = "url" as const
/** On a hand-off, its rebase onto its base before review (DEV-15260, src/handoff.ts): the base's
 *  commit it was rebased onto, or `no` (WHY says why), and the base as named (main, origin/main, a
 *  parent's branch). None when there was nothing to rebase. */
export const REBASED = "rebased" as const
export const REBASED_ONTO = "rebased.onto" as const
/** On a hand-off, the turn it was posted in (its TURN), so the same one isn't posted twice in it. */
export const REPLY_TURN = "turn" as const
/** A review's round, and its verdict (VERDICTS). */
export const ROUND = "round" as const
export const VERDICT = "verdict" as const
/** On a verdict, `rebase` for a rebase review; on a landing, `identical` when it landed without one
 *  (DEV-14231). On a rebase check (KINDS.rebaseCheck), which review the hand-off got (CHECKS). */
export const SCOPE = "scope" as const
/** Where a verdict sent the issue: worker or you. */
export const TO = "to" as const
/** On the reply telling an issue a to-do it waited on is done: the to-do's ID (DEV-160). */
export const TODO_DONE = "todo" as const
/** On the event of a worker's view of teammates' feedback (KINDS.pr, event=feedback, DEV-12718): how
 *  many changes it would make (VIEW_CHANGE) and push back on (VIEW_PUSH), absent when its answer didn't
 *  say in the shape it was asked for, and the event's line (VIEW_WHAT: `sam asked for changes on PR #14
 *  · claude would change 2, push back on 1`). */
export const VIEW_CHANGE = "change" as const
export const VIEW_PUSH = "push.back" as const
export const VIEW_WHAT = "what" as const

// ---- the daily log (DEV-133, src/log.ts): a thread a day in the log channel; PROJECT and AUTHOR too

/** On a day's root (KINDS.log): its day, YYYY-MM-DD. */
export const DAY = "day" as const
/** On an entry, a reply in a day's thread: what kind it is (ENTRIES). */
export const ENTRY = "entry" as const

// ---- values, where a label has few

/** SCOPE's values on a rebase check (DEV-14231): a full review, none (`identical`: the same patches),
 *  or a rebase review. */
export const CHECKS = [
  "full",
  "identical",
  "rebase",
] as const
/** ENDED's values (DEV-147): Jacob accepted it (its task completes), dropped it, or the runner withdrew
 *  it because it no longer stands (its task is canceled). */
export const ENDEDS = [
  "accepted",
  "dropped",
  "withdrawn",
] as const
/** ENTRY's values, in the order `log --kind`'s usage error names them (src/log.ts): Jacob's note, meeting
 *  and decision; done, what got done; the day's summary. */
export const ENTRIES = [
  "note",
  "meeting",
  "decision",
  "done",
  "summary",
] as const

/** KIND's values: a project's root, a day of the log, and the kinds of reply the screen and the runner tell apart. */
export const KINDS = {
  approval: "approval", // Jacob's `Approved.`
  changes: "changes", // Jacob asked for changes
  filed: "filed",
  followUp: "follow-up",
  handOff: "summary", // an agent's hand-off (`issue ready`)
  landAgain: "land-again", // a branch unchanged since its landing's tests failed, landed again (DEV-14988)
  lead: "lead", // the lead's one thread, its root (DEV-135)
  leftover: "leftover",
  linear: "linear", // what happened in Linear: the comments before import (DEV-13111), and the look's events
  log: "log", // a day's root in the log channel (DEV-133)
  merged: "merged",
  mergedOld: "merge", // a landing, before it was called merged
  mergeFailed: "merge-failed",
  milestone: "milestone", // a goal inside a project: a reply in its thread (DEV-13974)
  morning: "morning", // the lead's morning brief, an answer in its thread (author=lead, DEV-145)
  needLanded: "need-landed", // what an issue waited on landed, and its agent was told (DEV-14988)
  parked: "parked", // approved and parked, its PR not opened (pr.open=manual, DEV-17906)
  pr: "pr", // something about its pull request: opened (DEV-12682)
  project: "project",
  rebaseCheck: "rebase-check", // which review a hand-off after a rebase gets (DEV-14231)
  refused: "refused", // a write of the runner's that will never work
  repoMissing: "repo-missing",
  review: "review", // a reviewer's verdict
  setupFailed: "setup-failed",
  suggestion: "suggestion", // a change for Jacob to accept or drop, a task's root (src/suggestions.ts, DEV-147)
  todo: "todo", // a to-do for Jacob (src/todos.ts)
  undelivered: "undelivered",
  update: "update", // a project's update, in its thread: the keeper's (author=keeper), or one written by hand
  updateFailed: "update-failed",
} as const
/** LINEAR_ASK's values: what Linear says that may change the work (DEV-13125). */
export const LINEAR_ASKS = [
  "canceled",
  "done",
  "reassigned",
] as const
/** LINK's values (DEV-12726, src/pr-link.ts): the PR closes the issue (it is in its pr list), or only
 *  refers to it (pr.ref). */
export const LINKS = [
  "close",
  "ref",
] as const
/** REVIEW_BY's values: the reviewer approved with Jacob's review off, his approval from before a fix
 *  stood, or no stage was on. */
export const REVIEW_BYS = [
  "agent",
  "jacob",
  "none",
] as const
/** The review stages, in the order a hand-off goes through them (src/review.ts). Above REVIEWS, which
 *  is made of it. */
export const STAGES = [
  "agent",
  "you",
] as const
/** REVIEW's values, the stages first, in their order: a stage; `pr`, approved in a project with pull
 *  requests on, so its pull request has it (DEV-12608; `team` before, read as `pr` for one release); or
 *  `handoff`, cleared to land once the worker's turn ends. */
export const REVIEWS = [
  ...STAGES,
  "pr",
  "handoff",
] as const
/** REVIEW's old values, read as the new for one release (DEV-12608: `team` is `pr`). */
export const REVIEWS_OLD: Readonly<Record<string, (typeof REVIEWS)[number]>> = { team: "pr" }
/** STATUS's values, in the order an issue goes through them; `canceled` is the task's state, never the
 *  label's. */
export const STATUSES = [
  "backlog",
  "todo",
  "progress",
  "review",
  "done",
  "canceled",
] as const
/** STUCK's values (src/stuck.ts). */
export const STUCK_KINDS = [
  "blocked",
  "gone",
  "stopped",
  "working",
] as const
/** BY's values on a suggestion (DEV-147): who made it. */
export const SUGGESTERS = [
  "keeper",
  "lead",
  "runner",
] as const
/** UNDELIVERED's values: a reviewer's findings, a merge error, Jacob's message; `message-started`, his
 *  message whose agent started work since, not yet seen in its transcript; an approval's note. */
export const UNDELIVEREDS = [
  "findings",
  "merge-error",
  "message",
  "message-started",
  "note",
] as const
/** VERDICT's values (src/review.ts). */
export const VERDICTS = [
  "approve",
  "changes",
  "unclear",
] as const
/** WAITING's values. */
export const WAITINGS = {
  needs: "needs",
  you: "you",
} as const

// ---- groups that come and go together

/** A Done issue's afterlife, gone once it's cleared up (src/leftover.ts). */
export const AFTER_DONE = [
  BACK,
  LEFTOVER,
  LEFTOVER_AT,
  SEEN,
] as const
/** Jacob's standing approval, and what was approved: gone when it's taken back or used. */
export const APPROVED_LABELS = [
  APPROVED,
  APPROVED_AT,
  APPROVED_BASE,
  APPROVED_DROP,
  APPROVED_FAILS,
  APPROVED_HEAD,
] as const
/** The question about Linear open for Jacob: gone once answered or withdrawn. */
export const LINEAR_ASK_LABELS = [
  LINEAR_ASK,
  LINEAR_ASK_AT,
  LINEAR_ASK_KEY,
] as const
/** What ties an issue to a Linear issue, as an import or `issue edit --linear` writes it at once. */
export const LINEAR_LABELS = [
  LINEAR,
  LINEAR_BRANCH,
  LINEAR_ID,
] as const
/** Every question about Linear, the open one and those behind it: gone at Done and at clear-up. */
export const LINEAR_QUESTION_LABELS = [
  ...LINEAR_ASK_LABELS,
  LINEAR_ASK_NEXT,
] as const
/** A landing whose tests failed, while its worker has it. */
export const MERGE_RETRY_LABELS = [
  MERGE_BY,
  MERGE_HEAD,
  MERGE_TURN,
] as const
/** The question whether a merged PR finishes it (DEV-12726): gone with his answer. */
export const PR_ASK_LABELS = [
  PR_ASK,
  PR_ASK_AT,
] as const
/** Teammates' feedback waiting for Jacob's go (DEV-12718). */
export const PR_FEEDBACK_LABELS = [
  PR_FEEDBACK,
  PR_FEEDBACK_WHAT,
] as const
/** A pull request's opening while the worker writes its description (src/runner/pr.ts). */
export const PR_OPENING = [
  PARKED,
  PARKED_BLOCK,
  PARKED_HEAD,
  PR_SENT,
  PR_TEXT,
  PR_TRIES,
] as const
/** The worker's view of teammates' feedback, under way (DEV-12718, src/runner/pr-feedback.ts). */
export const PR_VIEWING = [
  PR_VIEW,
  PR_VIEW_SENT,
  PR_VIEW_UPTO,
] as const
/** What a failed rebase keeps of the approval, for the hand-off after it (DEV-14231). */
export const REBASE_LABELS = [
  APPROVED_BASE,
  APPROVED_HEAD,
] as const
/** An agent review, under way or due: gone at clear-up. */
export const REVIEW_LABELS = [
  REVIEW,
  REVIEW_ASKED,
  REVIEW_AT,
  REVIEW_BLOCK,
  REVIEW_BY,
  REVIEW_DUE,
  REVIEW_FIX,
  REVIEW_HEAD,
  REVIEW_ROUND,
  REVIEWER,
] as const
/** What says its agent didn't start. */
export const START_LABELS = [
  START,
  START_AT,
  START_WHY,
] as const
/** What says its agent is stuck. */
export const STUCK_LABELS = [
  STUCK,
  STUCK_AT,
  STUCK_MSG,
] as const
/** The tests' pass on the branch's code (src/runner/evidence.ts). */
export const TESTS_LABELS = [
  TESTS_AT,
  TESTS_PASSED,
] as const
/** A delivery that failed: gone once it's known to have arrived, or is told afresh. */
export const UNDELIVERED_LABELS = [
  UNDELIVERED,
  UNDELIVERED_KEPT,
] as const
/** What says whose move it waits for, and since when. */
export const WAITING_LABELS = [
  WAITING,
  WAITING_AT,
] as const

/** A label's name, as the store's writes take it to unset. */
export type Label = typeof import("./labels") extends infer M ? Extract<M[keyof M], string> : never

// ---- a label's value

/** The most characters a label's value holds: the board refuses a longer one (DEV-11367). */
export const LABEL_MAX = 256

/** Whether the board takes `value` as a label's value: at most LABEL_MAX characters, and no control
 *  character (a line break among them) or lone surrogate. */
export const labelFits = (value: string) => value.length <= LABEL_MAX && !/[\p{Cc}\p{Cs}]/u.test(value)

/** Text from elsewhere (a question Rex saw in a tab, an error) as a label's value the board takes
 *  (DEV-11367): one line, each run of spaces, line breaks and other control characters one space, cut
 *  to `max` characters with "…" (never through a character's surrogate pair). Empty when nothing is
 *  left. For text that would break if cut (a command), check labelFits instead. */
export function labelText(text: string, max = LABEL_MAX): string {
  const line = text.replace(/[\p{Cc}\s]+/gu, " ").replace(/\p{Cs}/gu, "").trim()
  if (line.length <= max) return line
  const cut = line.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "")
  return `${cut.trimEnd()}…`
}
