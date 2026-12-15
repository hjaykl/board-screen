// Jacob's approval stands through a fix (DEV-10841). He approves once (`a`); when landing then fails
// at a step that is the worker's to fix (the rebase conflicts, the tests fail, uncommitted work), the
// approval stays on the issue while the worker fixes it and the reviewer reads the fix, and the
// reviewer's approval lands it without asking him again. Pure: the runner (src/runner.ts) acts on it.
//
// On the issue, from his `a` until it lands or stops standing:
//   approved        jacob
//   approved.at     when he approved
//   approved.fails  how many landings have failed since
//   approved.drop   the needs he said to drop when it lands (a JSON list of task IDs)
//
// It stops standing, and the issue is his again, when the reviewer doesn't approve the fix, when
// nobody would check it (the project's agent review is off), when landing keeps failing (RETRIES), and
// when a landing fails for a reason that isn't the worker's. Whatever Jacob does meanwhile (a
// message, a move, R) takes it back too: src/actions.ts unsets APPROVED. A project's label
// approval=each-time turns it all off: every landing needs his `a`.

export const APPROVED = ["approved", "approved.at", "approved.fails", "approved.drop"]

/** How many times a landing may fail again, after the first failure, before it's Jacob's. */
export const RETRIES = 2

/** Whether a project keeps Jacob's approval through a fix: on unless its root says
 *  approval=each-time. */
export const keepsApproval = (setting: string | null) => setting?.trim().toLowerCase() !== "each-time"

/** The labels of Jacob's approval, given at `at`. `drop`: the needs he said to drop. */
export function approvedLabels(at: string, drop: string[]): Record<string, string> {
  return { approved: "jacob", "approved.at": at, ...(drop.length ? { "approved.drop": JSON.stringify(drop) } : {}) }
}

/** The needs to drop as a standing approval lands: the ones he said yes to that are still open.
 *  None when the issue waits on something he wasn't asked about (dropping drops them all). */
export function dropsOf(saved: string | null, open: string[]): string[] {
  if (!saved) return []
  try {
    const said: unknown = JSON.parse(saved)
    return Array.isArray(said) && open.every((n) => said.includes(n)) ? open : []
  } catch {
    return []
  }
}

/** What a landing that failed at the worker's step does to the approval: it stands, it ends
 *  because landing failed too often (`fails`, this one included), or it doesn't stand (there was
 *  none, or nobody would check the fix). */
export function afterFailure(o: { approved: boolean; agentReview: boolean; fails: number }): "stands" | "too-often" | "none" {
  if (!o.approved) return "none"
  if (o.fails > 1 + RETRIES) return "too-often"
  return o.agentReview ? "stands" : "none"
}
