// The board's vocabulary (DEV-10486). The board is the state: what the screen shows and the runner
// needs after a restart is a label on an issue's task or a reply in its thread, so a label's name is
// part of the on-disk format. A name typed out at each use made a typo a silent bug; every one is
// named here instead, and test/labels.test.ts checks docs/board.md names each of them.
//
// Pure, and imported by the runner and the screen alike, so it imports nothing.

// ---- an issue's labels

/** Its column (STATUSES). A canceled task is canceled, a completed one done, whatever this says. */
export const STATUS = "status"
/** Its project's slug; on a project's root, the project's own. */
export const PROJECT = "project"
/** Its parent issue: a sub-issue takes its parent's project, repo and Rex session. */
export const PARENT = "parent"
/** Where its agent works: a folder from the config's `repos`. */
export const REPO = "repo"
/** Its assignee, a profile. */
export const AGENT = "agent"
/** Its agent's Rex pane, once started. */
export const REX_BLOCK = "rex.block"
/** `failed` when its last start failed. */
export const START = "start"
/** The command that resumes its agent's conversation (src/resurrect.ts). */
export const RESUME = "resume"
/** The board ID of the last of Jacob's replies its agent was sent. */
export const SENT_UPTO = "sent.upto"
/** Its branch, checked out in its agent's worktree; on a project's root, the project's branch. */
export const BRANCH = "branch"
/** `you` while it waits for Jacob's move; WAITING_AT since when. */
export const WAITING = "waiting"
export const WAITING_AT = "waiting.at"
/** A Done issue's agent was resurrected (Jacob wrote to it); SEEN when he last saw its answer. */
export const BACK = "back"
export const SEEN = "seen.at"
/** A Done or canceled issue isn't cleared up, and why (src/leftover.ts). */
export const LEFTOVER = "leftover"
export const LEFTOVER_AT = "leftover.at"
/** When its agent's open turn started (src/turns.ts). */
export const TURN = "turn.at"
/** The same time, when that turn is the worker's answer to a reviewer's approval note. */
export const TURN_NOTE = "turn.note"
/** Whether its agent's last turn ended asking Jacob something: yes or no, written when it ended. */
export const ASKED = "asked"
/** Its agent is stuck (STUCK_KINDS), since when, and the question waiting in its tab (src/stuck.ts). */
export const STUCK = "stuck"
export const STUCK_AT = "stuck.at"
export const STUCK_MSG = "stuck.msg"
/** Its review (src/review.ts): who has it (REVIEWS), who cleared it to land (REVIEW_BYS), the
 *  reviewer's profile, which round, the reviewer's pane and when it started, the commit it read,
 *  the worker answering findings, Jacob asking for it (`R`). */
export const REVIEW = "review"
export const REVIEW_BY = "review.by"
export const REVIEWER = "reviewer"
export const REVIEW_ROUND = "review.round"
export const REVIEW_BLOCK = "review.block"
export const REVIEW_AT = "review.at"
export const REVIEW_HEAD = "review.head"
export const REVIEW_FIX = "review.fix"
export const REVIEW_ASKED = "review.asked"
/** The runner is landing it, since when. */
export const MERGE = "merge"
export const MERGE_AT = "merge.at"
/** Jacob's approval while it stands through a fix (src/approval.ts): `jacob`, when, how many
 *  landings failed since, the needs he said to drop. */
export const APPROVED = "approved"
export const APPROVED_AT = "approved.at"
export const APPROVED_FAILS = "approved.fails"
export const APPROVED_DROP = "approved.drop"
/** Filed by an agent (`issue new`): the key of the issue it was filed from. */
export const FROM = "from"
/** A follow-up (`issue follow-up`): the Done issue it follows, and the request that made it. */
export const FOLLOWS = "follows"
export const FOLLOWS_REQ = "follows.req"
/** On a Done issue: its follow-up, which its agent moved onto. */
export const FOLLOWED = "followed"

// ---- a project's root (Project settings in docs/board.md); PROJECT and BRANCH too

/** `project` on a project's root (KINDS.project); on a reply, what kind of event it is (KINDS). */
export const KIND = "kind"
export const REVIEW_AGENT = "review.agent"
export const REVIEW_YOU = "review.you"
export const REVIEW_TEAM = "review.team"
export const APPROVAL = "approval"
export const PUSH = "push"
export const TEST = "test"
export const AGENTS = "agents"
export const WORKING_LIMIT = "working.limit"

// ---- a reply's labels; KIND too

/** Who wrote it: an agent's profile, a reviewer's, or `runner`. */
export const AUTHOR = "author"
/** A verdict (VERDICTS), its round, and where it sent the issue: worker or you. */
export const VERDICT = "verdict"
export const ROUND = "round"
/** Which review this is through the issue's life (ROUND starts again after Jacob's changes). */
export const NUMBER = "number"
export const TO = "to"
/** Who approved: jacob, a reviewer's profile, or none. */
export const BY = "by"
/** A landing: the branch it went into, how many commits, already there, pushed, and when Jacob's
 *  standing approval was given; a failed one, why. */
export const INTO = "into"
export const COMMITS = "commits"
export const ALREADY = "already"
export const PUSHED = "pushed"
export const STANDS = "stands"
export const WHY = "why"
/** The issue an agent filed (`issue new`). */
export const FILED = "filed"
/** On a hand-off, the turn it was posted in (its TURN), so the same one isn't posted twice in it. */
export const REPLY_TURN = "turn"

// ---- values, where a label has few

/** STATUS's values; `canceled` is the task's state, never the label's. */
export const STATUSES = ["backlog", "todo", "progress", "review", "done", "canceled"] as const
/** The review stages, in order (src/review.ts). */
export const STAGES = ["agent", "you", "team"] as const
/** REVIEW's values: a stage, or `handoff`, cleared to land once the worker's turn ends. */
export const REVIEWS = [...STAGES, "handoff"] as const
/** REVIEW_BY's values: the reviewer approved with Jacob's review off, no stage was on, or his
 *  approval from before a fix stood. */
export const REVIEW_BYS = ["agent", "none", "jacob"] as const
export const STUCK_KINDS = ["working", "blocked", "stopped", "gone"] as const
export const VERDICTS = ["approve", "changes", "unclear"] as const

/** KIND's values: a project's root, and the kinds of reply the screen and the runner tell apart. */
export const KINDS = {
  project: "project",
  approval: "approval", // Jacob's `Approved.`
  changes: "changes", // Jacob asked for changes
  handOff: "summary", // an agent's hand-off (`issue ready`)
  review: "review", // a reviewer's verdict
  merged: "merged",
  mergedOld: "merge", // a landing, before it was called merged
  mergeFailed: "merge-failed",
  refused: "refused", // a write of the runner's that will never work
  repoMissing: "repo-missing",
  leftover: "leftover",
  setupFailed: "setup-failed",
  updateFailed: "update-failed",
  undelivered: "undelivered",
  filed: "filed",
  followUp: "follow-up",
} as const

// ---- groups that come and go together

export const WAITING_LABELS = [WAITING, WAITING_AT]
export const STUCK_LABELS = [STUCK, STUCK_AT, STUCK_MSG]
export const REVIEW_LABELS = [REVIEW, REVIEW_BLOCK, REVIEW_AT, REVIEW_ROUND, REVIEW_FIX, REVIEW_ASKED, REVIEW_BY, REVIEW_HEAD, REVIEWER]
export const APPROVED_LABELS = [APPROVED, APPROVED_AT, APPROVED_FAILS, APPROVED_DROP]
/** A Done issue's afterlife, gone once it's cleared up (src/leftover.ts). */
export const AFTER_DONE = [BACK, SEEN, LEFTOVER, LEFTOVER_AT]
