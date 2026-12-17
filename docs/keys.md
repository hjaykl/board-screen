# Keys

Written from the table in `src/ui/keys.ts` by `npm run tidy`: change a key there, never here.

## Anywhere

- `b` the board: all issues
- `gh` Home
- `/` search issues (esc drops the search)
- `?` these keys
- `esc` back
- `q` back, or quit at Home
- `ctrl+c` quit
- `gr` restart the runner
- `n` write in today's log: a note, a meeting, a decision (the project on screen goes with it)
- `t` a to-do for you (in a thread, it says it came from that issue)
- `L` the lead's view: your focus note and the lead's answers (esc goes back to where you were)
- `drag` copy the text you drag over

## Home

- `j k` move
- `gg G` first, last row
- `enter` open the issue or project (on a to-do, the issue it waits for or came from; on a question about Linear or a merged PR, its yes/no; on a suggestion of several issues, a line a part, each opening its issue)
- `c` new issue
- `y` on a suggestion (in Next, or in Needs you): do it, every change in it, as their own keys do (a move to Done asks first, as > does); elsewhere, an issue's y
- `x` on a suggestion: drop it, every change in it, and it isn't suggested again; on a to-do: finish it, with a note if you like (an issue waiting on it is told)
- `T` all your to-dos, or only the first 5
- `u` on a project: the keeper writes its update now (it's posted in the project's thread)
- `a A B gd …` on a Needs-you row: every key of an issue, below

## Board

- `h j k l` move
- `gg G` first, last card of the column
- `enter` open the thread
- `[ ]` switch tabs: Board, Backlog, PRs (with pull requests on)
- `f` filter by team, project, repo, milestone, parent, state (parked: approved work whose PR is opened later)
- `s` the stacked split: board above, thread below
- `tab` switch between the split's panes
- `c` new issue (in the Backlog tab, a backlog issue)
- `I` import a Linear issue from its key or link, into Backlog, and open its thread (one imported already opens)
- `zo zc za` open, close, toggle a parent's sub-issues
- `zR zM` open all, close all
- `zi` sub-issues nested under their parent, or flat: each a card in its own status's column, its parent named on it (kept for this board view)
- `P` follow a piece of work: filter to this parent and everything under it (on a sub-issue, its top parent); again to show all
- `u` in a project's view: the keeper writes its update now

## PRs tab

- `j k` move
- `gg G` first, last pull request
- `enter` its issue's thread (the browser, for one not from the board)
- `gx` the pull request in the browser
- `a` mark a draft of yours ready for review
- `gc` re-run its failed checks (a replay: it only fixes a flaky one)
- `[ ]` switch tabs, as on the board
- `f` filter, as on the board

## An issue

- `y` copy its key and title (in a thread: a message)
- `A` assign an agent (it starts in Todo, once nothing blocks it)
- `R` ask the reviewer (In Progress or In Review, with commits)
- `B` what it waits on
- `M` its milestone: one of its project's goals, or none (the runner starts the current one's issues first)
- `C` new sub-issue
- `< >` move a column (never out of Done)
- `a` approve a review (merges); on a draft pull request, mark it ready for review; on PR feedback, no changes
- `O` open a parked issue's pull request: its agent writes the description, then it's rebased onto the latest main, tested and checked first (pr.open=manual)
- `gd` its diff in Hunk
- `gt` its agent's tab

## Thread

- `i` write (in your review: a question, it stays there)
- `x` request changes (back to In Progress); on PR feedback, your go
- `j k` scroll
- `ctrl+d/u` scroll half a page down, up
- `gg G` the top, the bottom
- `[ ]` previous, next issue
- `{ }` focus the previous, next message
- `y` copy the focused message (else the newest)
- `r` walk its Part of, Blocked by, Sub-issues and Blocks lines (a folded group's +N more too)
- `zo zc za` show a long Sub-issues or Blocks group's every line, fold it to +N more, toggle
- `enter` open the highlighted line's issue (on +N more, show the rest), or unfold the focused event; else write
- `gx` open the focused message's link (else its pull request, or the newest message's link); again for its next

## The lead

- `i` write to the lead: it answers here, one run at a time
- `u` ask the lead what's next now (its answer comes here)
- `e` write your focus note in $EDITOR: what the lead weighs everything against
- `j k` scroll
- `ctrl+d/u` scroll half a page down, up
- `gg G` the top, the bottom
- `{ }` focus the previous, next message
- `y` copy the focused message (else the newest)
- `gx` open the focused message's link (else the newest one's); again for its next

## Writing

- `enter` send
- `shift+enter` new line (also alt+enter, ctrl+j)
- `ctrl+g` write in $EDITOR
- `↑ ↓` earlier, later messages
- `@` mention an issue or agent
- `/` a command: the screen's, below, or the agent's own
- `/agent` assign an agent (it starts in Todo, once nothing blocks it)
- `/move` move the issue: backlog, todo, progress, review, done
- `/edit` write the message in $EDITOR
- `/review` ask the reviewer agent to review this issue now
- `/changes` request changes: back to In Progress, to the same agent
- `/…` the agent's own (model, compact…) and any other on its own go to the agent as typed; a known one with words it doesn't take is a message; an unknown one with words asks which you meant, or is posted when no agent runs
- `tab` take a suggestion (enter does too)
- `esc` close the suggestions, or stop typing
