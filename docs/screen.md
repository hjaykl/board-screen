# The screen

The keys are in [keys.md](keys.md). This is what the views do beyond them.

## Reopening

Each `cmd+j` starts a new screen, and it opens on the view the last one closed on (DEV-18135): that
board, tab, thread or the lead's view, with the same card and Home row selected, the same filter row
and search, and `esc` going back through the same views. It opens at Home the first time, or when that
view's issue or project is no longer on the board. A card that has gone leaves the first one selected,
and a filter value that has gone shows all. The split, open folds (but those above the selected card),
the PRs tab's selected row and unsent text aren't kept.

It is saved as he moves, not on closing, since closing the popup just ends the process: `views.json`
in the state folder (`src/ui/view-prefs.ts`). With two screens open, the one he moved in last counts.

## Home

Home is one list: Needs you (the runner's own trouble first), Next ([Next](#next)), your other
to-dos, then the projects under it, under the lead's morning brief when there is one today
([The lead on Home](#the-lead-on-home)). When it is
taller than the screen it scrolls with the selected row, and nothing goes missing quietly: `↑ 5 more`
beside the heading and `↓ 14 more` under the list count the rows out of sight. The heading is always
that of the first row shown (`Projects ↑ 24 more` once every Needs-you row and to-do is above). A review's two
lines, and a project's, show together or not at all.

A project's row counts its top-level issues for its progress (`1/4`, a parent by the column its
sub-issues put it in), and all its issues for its mark (`● 2 you`, `⠹ 1`): a sub-issue with no
project of its own is its parent's, so one that waits for Jacob or has an agent at work shows on
the row (DEV-10063). After the mark comes its current milestone and how far it is, `◆ Work laptop ·
9/17`, when it has one ([Milestones](#milestones)).

Under the name, a project's row shows its update: the first line of its thread's latest reply, which
the keeper writes to stand alone there ([The project keeper](agents.md#the-project-keeper)), and its
age (`2h`). Once that update is over a day old and an issue of the project has landed since (its
`done.at`), the line is fainter and says so: `Reviews are in.  1d · stale`. A day old with nothing
landed since isn't stale: there was nothing new to say. `u` on the row asks the keeper for an update
now, as `u` does in the project's view (DEV-100).

Beside the Projects heading, faint, is what agents spent this month against the config's budgets
(DEV-16807): `this month ~$84 of $300 · $216 left · Copilot ~412 of 1,900 credits · 1,488 left`. Only
what is billed shows: a machine whose profiles are all a subscription has no line. It is counted
after the frame that asks, and again every 5 minutes ([work.md](work.md#spend-on-the-board)).

### The lead on Home

Each morning the lead writes a brief unasked ([The morning brief](agents.md#the-morning-brief), DEV-145).
Its first line is the first thing on Home, above Needs you, and stays there as the list scrolls:

```
Lead  Review DEV-12732 first: the dress rehearsal can't begin without it… · 2h · L
```

Cut to the width, with its age and `L` always shown. It goes when he opens the lead's view (`seen.at` on
the lead's root, so it goes from every screen, as an issue's `seen.at` does) or when the day ends. A brief
that said "Nothing to add." is in the lead's thread, never on Home. The screen reads the lead's thread at
its start only on a day a morning brief ran.

### What is in Needs you

Only what needs Jacob (`needsYou` in `src/model.ts`, DEV-14988):

- an agent stopped at a question in its tab, or stuck ([Stuck agents](agents.md#stuck-agents));
- an agent that didn't start, twice, with why ([Starting work](agents.md#starting-work), DEV-18131);
- an agent's turn that ended with his move (`waiting=you`): a reply to him, a question, a failed
  delivery, a landing that can't go on without him;
- a review that is his (In Review, with no reviewer agent, pull request or landing on it);
- a pull request that is his: a draft to mark ready (`a`), one made a draft again or closed without
  merging, naming who ([The draft on the screen](review.md#the-draft-on-the-screen));
- a Done issue's resurrected agent's answer until he has seen it, and a clear-up that was refused;
- a to-do of his that an open issue waits on;
- a suggestion to drop what an issue in Todo or later waits on, canceled ([Next](#next), DEV-1095).

And not:

- **an issue waiting on another issue.** A worker whose turn ends naming an unfinished issue it
  needs (`DEV-14824`, or `14824`), asking him nothing, is labelled `waiting=needs`: its card shows
  `⊘ DEV-14824` and its thread `⊘ waits on DEV-14824 · claude is told when it lands`. When its needs
  have all landed (one that lands while that turn is still running counts) the runner tells the agent so
  and notes it in the thread ([When what it waits on lands](agents.md#when-what-it-waits-on-lands)). Waiting only on his to-do, or on a canceled issue or one this board doesn't hold, it's
  his; so is a turn his own message started (he asked, so he reads the answer; the agent is told of the
  landing all the same), and one whose needs
  he dropped. Moved out of In Progress, it waits on nothing.
- **an answer to the lead.** A turn the lead opened (the message that opened it starts `[lead]`:
  the first one in the agent's transcript stamped from the turn's start on, a long paste included,
  waited for up to 3 seconds since Claude Code writes it a little after the agent starts; label
  `turn.lead`; a turn a background task's notice opened belongs to whoever started the task, the
  last message typed before it, so the report of a test run the lead asked for is the lead's)
  changes nothing of his: the reply is posted to the thread, an issue in his review stays
  there, and a question of the worker's he hasn't answered stays in Needs you. A `[lead]` message that
  arrives in a turn something else opened (the runner, his own message) doesn't make it the lead's:
  that turn ends as any other, and the answer to his own message is always his.
- **an agent at work.** Any other turn opening takes `waiting=you` away; its end says whose move it is.
- **a landing whose tests failed, with nothing changed.** When the turn its merge error opened ends
  without a hand-off and its branch is still the commit the tests failed on, the runner lands it
  again (once between hand-offs; [Landing](review.md#a-landing-that-failed-outside-the-code)).

Either way, a reply that starts its last paragraph with "Jacob:" ("For Jacob:" works too) is his.
The worker's brief says so.

A Needs-you row takes every issue key (`a`, `A`, `B`, `<` `>`…), acting on that row's issue, so a
review can be approved from its row; `a` on one that isn't in review says so. The list makes room
for what a key opens (a picker, a new issue's title), so the row it acts on stays in sight. The
selection stays on its issue or project when rows above it come or go; when its own row goes (an
approved review), the next one takes its place.

A question about a change in Linear (an imported issue canceled, done or reassigned there, DEV-13125)
is a Needs-you row in any open column, Backlog included: `◇ canceled in Linear · enter`. `enter` on
it opens the yes/no in place of the thread: `? ENG-482 was canceled in Linear: cancel DEV-31?`, `y`
does it (cancels it, moves it to Done, or keeps its agent going), any other key leaves it as it is;
either way the question goes ([linear.md](linear.md#the-look)).

So is the question whether a merged PR finishes an issue (one Jacob didn't open, linked by its Linear
key or branch, merging while the issue wasn't at `review=pr`, DEV-12726): `◇ PR #21 merged and closes
ENG-482: Done? · enter`, which gets its full width. `enter` opens `? PR #21 merged and closes ENG-482:
is DEV-31 Done?`: `y` moves it to Done (asking what a move to Done asks), any other key leaves it;
either way the question goes ([review.md](review.md#prs-linked-by-their-linear-key-or-branch)).

## To-dos

A to-do is something only Jacob can do ("ask Sam for the API key"), a task labelled `kind=todo`
([On the board](board.md)). Home shows the open ones in two places (DEV-160):

- **In Needs you**, one row per to-do an open issue waits on (its task needs the to-do): the waiting
  issue's key, the to-do's title, `waits on you · x done` (`+1` when two issues wait), and how old the
  to-do is. The count at the top counts these rows too. The issue's card says `⊘ DEV-160`, as for any
  blocker, and its thread's `Blocked by` line names the to-do (`DEV-160 Ask Sam… · your to-do`);
  `enter` on the row opens that thread.
- **Your to-dos**, under Needs you: the rest, those with a date first (soonest first), then the
  oldest. At most 5, the heading saying `5 of 8 · T all`; `T` shows them all, and again the first 5.
  A row is its title and its date (`due 20 Dec`, `due tomorrow`; `due today` and `overdue 2d` in
  Jacob's colour), and its age. There's no heading at all when there are none. `enter` opens the
  issue it came from, if any; else the bottom line gives its first line of why.

`t` makes one from anywhere: its title, ending in `due 2026-12-20` (or `due today`, `due tomorrow`)
for a date. In an issue's thread (zoomed, or the split's when it has the keys) it is in that issue's team and project and says it came from it
(`from=`); on a project's board, the project's; else the first team's. Making one doesn't make an
issue wait on it.

Only an issue in Todo, In Progress or In Review puts its to-do in Needs you: one in Backlog is still
being refined, and waits on nobody yet, so its to-do is in Your to-dos.

`x` on a to-do's row finishes it, with a note if he types one (enter alone finishes it without).
The note goes on the to-do's thread, and each issue waiting on it (any but a Done or canceled one)
is told in its own thread (`Done: <title>`, then the note): sent on to its agent when that runs,
only posted when it has none yet (it starts with the note in its brief). Then the to-do's task
completes, so those issues turn ready. Telling changes no label of the issue: an approval of his
that stands through a fix still stands, and a turn the message starts clears `waiting=you` as any
does. An agent whose tab has closed isn't resurrected: the bottom line says so (`DEV-4's agent is
stopped: it's in the thread, and writing there resurrects it`), and the issue stays in Needs you if
it was. If the board refuses the note, a waiting issue's message or the completion, the to-do stays
open (so no agent starts without the note), the bottom line says why and the field keeps the note:
`x` again tells no issue the same thing twice (`DEV-2 was told already`), and a corrected or added
note is posted on the to-do and told to each waiting issue as the first was. The form closes when the board
answers only if it is still open, so what he opened meanwhile stays open (the same for `t`, which
keeps what he typed on as the next one's title). A to-do's row takes no issue keys: on it the bottom line offers `x done`, `t to-do`
and `T all to-dos`.

### Next

Between Needs you and Your to-dos, what Jacob could do to keep things moving (DEV-1095, step 2 of
[the plan](proposals/lead.md); `src/next.ts`, `src/ui/next.tsx`): the open suggestions
([Suggestions](agents.md#suggestions)), at most three, the heading saying `Next  3 of 4` when there are
more. The runner's come first, then the lead's, then the keepers', oldest first in each, so accepting or
dropping one brings up the next. Reviews and questions aren't here: they are in Needs you.

A suggestion is two lines, as a review's row is: what it does, written from its changes (with the
issue's title after its key when it changes one issue and there's room), who suggested it and its age,
in Needs you's columns; then why, dim. One that changes several issues names every one of them, on as
many more lines as that takes, never "and 2 more".

- **`y`** does it, every change in it, through the method its own key calls, at once; a move to Done
  asks first what `>` asks. The bottom line then says what was done, in the words that key uses
  (`DEV-50: DEV-2: claude starts now`; of several started under a full limit, only those there is
  room for start now), and what was left out and why, on a second line rather than
  cut; or, with nothing done, why not (the board's refusal included). The suggestion stays when
  nothing could be done.
- **`x`** drops it, every change in it, and it isn't suggested again (for good, or 7 days for
  starting an issue).
- **`enter`** opens the issue it changes. One of several issues opens into a line a part: the issue,
  its title, what happens to it (`assign it to claude`), and `left out: …` or `made already` beside
  one that won't be made; `enter` on a part opens its issue, `enter` on the suggestion or `esc` closes
  it, and `y` and `x` on a part still mean all of it. A new issue or a to-do has no issue yet, so the
  bottom line gives its why.

On a suggestion's row `y` and `x` mean only that: elsewhere on Home `y` copies an issue's key and `x`
finishes a to-do, and the other keys of an issue do nothing there, as on a to-do's row. Its bottom line
is `j/k move · y do it · x drop · enter open · ? keys`. The selection stays on its row when others come
and go, and after `y` or `x` the one that comes into its place has it.

**The one exception** is a suggestion to drop what an issue in Todo or later waits on, canceled: it is
stuck until he acts, so it is a Needs-you row (`● DEV-2 Write the README  waits on canceled DEV-9 · y
drop it`), counted in the header, with the same `y` and `x`; `enter` opens the issue, whose other keys
work there. `issue list --waiting` lists it too.

**Next is never blank: it says where things stand** (`src/stand.ts`), as one dim line, from the issues,
what waits on what and the start facts, with no agent's turn and nothing filed. The first that is true:

1. Something in Todo waits on work in flight (In Progress, In Review, or in Todo with an agent and
   nothing it waits on but work in flight): `Wait for DEV-7 to land, then DEV-2 and DEV-8 start`; with
   nobody on DEV-2, or its start failed, `…, then start DEV-2`; with room then for only one, `…, then
   DEV-2 starts, and DEV-8 once there is room`. The wait that lets the most start comes first, then the
   runner's start order; one that waits on two names both. A wait on Backlog or a canceled issue
   doesn't help, so it isn't said.
2. What it waits on is his move, in Needs you above (an issue there, its suggestion to drop a canceled
   need included, or a to-do of his): `DEV-4 waits on you above; once it lands, DEV-2 starts` (a to-do:
   `once it is done`). Parked work (DEV-17906) is his move too but has no Needs-you row, so the line says
   it: `DEV-20 is parked: O opens its pull request; once it lands, DEV-30 starts`. It's never work in
   flight to wait for.
3. Something is ready but there's no room: `Wait for room (3 of 3 agents at work), then DEV-2 starts`,
   the next in the runner's order.
4. Nothing is running and nothing is ready, with a backlog: `Nothing is running: room for 3, 60 in
   Backlog · L asks the lead` ([The lead's view](#the-leads-view); the lead's brief has the line without
   it).
5. Anything else: `No suggested actions right now`, with `· 3 agents at work` when some are.

Under one or two suggestions a line about waiting (1 to 3) shows too; under three there's no room for
it. An issue the line says starts has an agent assigned, nothing else in its way and room once the wait
is over. A parent in Todo with open sub-issues and nobody on it isn't work to start (its sub-issues are,
DEV-16591), as `issue next` leaves it out.

## Cards

A card is a title, its key and one mark (the board-design brief's table). Every mark reads whole or
not at all (DEV-10158): with room it says it all (`⚠ trust this folder`, `⊘ DEV-1103`, `◌ to merge`);
in a narrow column it says its short form, made for the card (`⚠ prompt`, `⊘ 1103`, `◌ merge`,
`⠹ review`, `⚠ idle`, `⚠ working`, `⚠ reviewer`, `✕ gone`), and the long text is one step in, in
the thread. A blocker from another team keeps its prefix (`⊘ OPS-12`, DEV-11345). When even that
doesn't fit beside the key, the key loses its team's prefix first (`1109 ✕ stopped`), then an
unfolded sub-issue's key its status icon (`1118 ⊘ OPS-1201`, DEV-11729). If a sub-issue's mark is
still too long, every sub-issue in that column hangs one cell a level instead of two, so five-digit
keys fit too (`11180 ⊘ OPS-1201`). Past that the mark is its sign alone (`12172 ⊘`, `21122 ⚠`),
never part of a key or a word: at 80 columns, a sub-issue blocked by another team's five-digit key,
or a sub-issue's sub-issue with a five-digit key and one of the longest marks. The card keeps its
key and one cell a level to show where it hangs, and the thread says the rest. In review the
reviewer's verdict is the mark only when nothing else is: beside `● you`, `● PR #14` or `◌ to merge` it
was a second mark, so it is on the Home row and in the thread instead. The one exception is Jacob's
approval standing through a fix (DEV-10841): a dim `✓ you` after the mark, since it says the issue
will merge without asking him again once the reviewer passes it. It shows only when it fits whole.

In the grouped list (below 80 columns) the mark keeps to the cells after the title, so a long one
never takes the key's or the title's room. A Done or canceled card has no mark from its agent
(`◇ haiku`): a finished issue has nothing to say (DEV-10160), except where its work went when it
isn't shipped the usual way (DEV-17906): `◇ merged #14` (short `◇ #14`), its PR merged, or `● main (not
pushed)` (short `● not pushed`), landed on main in a project that doesn't push, which is his to push.
A parked issue ([review.md](review.md#parked-approved-its-pr-opened-later): approved with `pr.open=manual`,
its PR not opened) is drawn in Done, at its top, above those, newest parked first: `⏸ parked · branch · 3d`
(short `⏸ parked 3d`), where its work is and for how long. It isn't a Needs-you row; `O` opens its PR,
and its thread's state line says `⏸ parked 3d: approved, nothing pushed · O opens its pull request`,
its line of keys `O open PR · gd diff · i write · < > move · ? keys`.

At 40 columns a Needs-you row keeps its title and gives up its state text (`your turn`, `review · ✓ pi
approved`) first: the title says what the issue is.

## The thread and the split

A thread's top line is its key and title, the title cut with `…` to the room the right-hand side
(what needs Jacob, the runner) leaves; it keeps at least 24 cells, and a failing runner's error is
cut first (then `· gr restarts`). Under it, the state line is one line, cut to the pane: in his
review it says `● your review`, and the keys are on the bottom line. A state with something to read
(an agent's or the reviewer's question, why a Done issue isn't cleared up, Jacob's approval
standing) may take two. When it doesn't fit, the diff's size goes first, then the project; the state
and the approval are cut only after that. A Done issue's says what its agents spent beside its status,
`Done · ~$2.40 (review ~$0.60) · …`, which isn't cut before the state, and its landing's line ends with
the whole (`merged into main (3 commits) · ~$2.40`; DEV-16807, [work.md](work.md#spend-on-the-board)). That line offers the few keys
the issue's state calls for, then `? keys` for the rest (DEV-10160): in his review `a approve · x
request changes · gd diff`, with an agent at work `gt agent's tab · gd diff · R review`, in Backlog or
Todo (assigned or not) `A assign · B blockers · C sub-issue · < > move`, Done `y copy`; while `r` has a
relation line highlighted, `r next · enter opens it · esc lets go`. `gg` and `G` go to the thread's
top and bottom; `gx` opens a link of the focused message (`{` `}`), else of the newest message with
one, and again opens that message's next link.

The split (`s`) needs 12 rows of body, what the project's head, the filter row, search and the
filter picker leave: the board's column heads and a card, the rule, and the thread's state line, a
message and its field. With fewer, `s` says so. When the body gets shorter than that with the split
open (the terminal shrank, search opened), the pane with the keys takes it all: the board, with the
rule saying `tab shows its thread`, or the thread, whose draft stays either way. Its rule names the
lower pane's issue (`─ DEV-3  Its title ───`), so moving the selection says what the thread below is.
A thread's relation lines (Part of, Blocked by, Sub-issues, Blocks) come on top of those rows: the
board gives up rows for them, down to its heads and a card, and past that the thread drops the blank
lines between their groups and shows as many as leave a message and its field their rows, around
`r`'s highlight, with `+N more · r goes through them` for the rest (DEV-12262). At the split's fewest rows (12 of body, the keys on the board) there
is no row for even that line, so none shows until `r` highlights one. A zoomed thread caps them the
same way. A column with more cards than its rows says `↑ N more` under its head and `↓ N more` under
its last card, or both on the `↑` line when the board is too short for a line of its own.

A note on the bottom line (`› approved DEV-12: merging`) goes after 5 seconds, so it doesn't outlive
what it said; a failure (`✕ …`) stays until the next key, and one too long for the line takes two.

## The lead's view

`L`, from anywhere, opens the lead's view (DEV-16997, step 8 of [the plan](proposals/lead.md); `src/ui/lead.tsx`):
where Jacob reads what the lead says is next ([The lead](agents.md#the-lead)), and writes to it. `esc` goes back to where he
was, Home, a board, a thread or the split as he left it: the pane that had the keys has them again, and
what a thread's field held is back in it. Each `L` starts with no answer focused, so `y` copies the newest.

- **At the top, his focus note** and how old it is (`3d · e`), the age in his colour once it is over a week
  old. A long one keeps its line breaks and a few lines, the last cut. With none: `No focus note yet · e
  writes one`.
- **`e`** opens the note in `$EDITOR`, as `ctrl+g` does for a message. Saved changed, it is set as
  `issue focus` sets it (`Actions.setFocus`); saved as it was, nothing is written. One the board refuses
  (empty, over 500 characters) is said on the bottom line, and the next `e` opens what he wrote.
- **Under it, the lead's thread,** newest last, drawn as a thread's messages are: its answers, and what he
  wrote to it. Markdown, `{ }` to focus one, `y` copies it (else the newest), `gx` opens its link, `j k`
  and `ctrl+d/u` scroll. With none: `No answers yet · u asks the lead what's next · i writes to it`.
- **At the bottom, the message field** a thread has (DEV-149): `i` opens it, `enter` posts what he wrote
  in the lead's thread (`Actions.writeLead`, as `issue lead "…"` does), and the lead answers it there
  ([Writing to the lead](agents.md#writing-to-the-lead)). ↑ brings back what he sent, `@` an issue,
  `ctrl+g` writes it in `$EDITOR`; the `/` commands are an issue's, so there are none here, and its bottom
  line is `enter send · @ mention · ctrl+g editor · ↑ earlier · esc stop typing`. What the board refuses
  stays in the field, with why on the bottom line. Under what he wrote that has no answer:
  `◌ the lead answers once the runner starts it` until its run's tab has opened (then its working line),
  or, when the run for it opened and ended without one, `✕ the lead didn't answer you · u asks again, with what you wrote`, in
  place of the line below.
- **`u`** asks it for what's next now, as `issue lead` does, and as `u` asks the keeper; refused while it
  is at it. While it runs, its live steps and the working line (`⠹ the lead is working · 2m`) are under
  the answers, as an agent's are in a thread; stopped at a question in its tab, that question.
- **A run that posted nothing** leaves a line under the answers until one posts: `✕ its last run ended
  without an answer · u asks again` (with how many in a row, and at 3 that it runs again only when
  asked). Why is on the top line, as the runner says for any run of its own.

## Sub-issues

A sub-issue is an issue labelled `parent=<id>`. On the board its parent is one card, folded, whose
mark counts them: `1/3` done (canceled ones aside), or `● you` when the parent or any issue under it
waits for Jacob (a question in the parent's own tab, or something live on it, merging, working,
stopped, still says so). While an agent works under it (a worker, a reviewer or a landing), a
spinner comes before the count (`⠹ 1/3`), so a folded parent never hides work in flight. `▸`
before its title says it's folded, `▾` open.

A parent follows its sub-issues (DEV-10063): it is in Done when all of them are done, In Review
when all are done or in review, In Progress once any has started; until then in its own column. A
parent with work of its own in flight (its own status In Progress or In Review: its agent, its
review, its landing) stays in its own column whatever its sub-issues say, and a Done parent with an
open sub-issue goes where they put it (Todo when none has started), so neither hides work. This is
counted by the screen (`columnOf`), never written to the board: the parent's own status label, and
its board task, stay as they were. Its thread's header and the relation lines (`Part of`,
`Sub-issues`, `Blocked by`, `Blocks`) say the column it is shown in. `<` `>` step a parent from that
column, and refuse, saying why, a move its card wouldn't show, or Done while a sub-issue is open
(`parentCantMove`). A parent shown in Done because all its sub-issues are, its own task still open
(so anything waiting on it still waits), completes with `>` and steps back to In Review with `<`.
On a Done issue, a parent shown elsewhere included, both say a done issue can't reopen.

A parent label that names no issue, or whose chain leads back to the issue (`parent=111` on DEV-110
and `parent=110` on DEV-111), counts as none: each is a card of its own.

- `zo` opens the fold in place, as in vim: the sub-issues sit under the parent, indented, in the
  parent's column whatever their own status, which their key shows (`◐ DEV-12`). They are issues
  like any other: `enter`, `A`, `<` `>` all work on them. `zc` closes it (on a sub-issue, its
  parent's, and the selection goes back to the parent), `za` toggles, `zR` opens every parent and
  `zM` closes them all. The column's count is its own cards, not what open folds add.
- A sub-issue whose parent isn't on this view (in the other tab, or filtered out) is a card of its
  own, so nothing goes missing.
- A thread names its parent (`Part of DEV-10 …`) and lists its sub-issues with their status, above
  its blockers; `r` walks them all and `enter` opens one.
- `C` (on a card, a thread or a Needs-you row) makes a sub-issue: in the parent's team, labelled
  `parent=` and with the parent's `repo=` (its project comes from the parent), in the backlog when
  the parent is. The parent's fold opens to show it. A done or canceled issue takes none: more work is a
  follow-up issue.
- Folds are the screen's, not the board's: each starts folded.

The counting and folding are `src/model.ts` (`subIssues`, `columnOf`, `family`, `inLoop`, `foldRows`).

### Nested or flat

Folded under their parent, sub-issues hide where each one is, even unfolded (DEV-17928). So a board
view shows them one of two ways, and `zi` switches (vim's own key for folds on and off):

- **Nested**, the default: as above, the parent one card with its sub-issues folded under it.
- **Flat**: every sub-issue is a card in the column its own status puts it in, like any other issue.
  The tabs line says `· flat`; nested says nothing, being the default.

The choice is kept per board view, across restarts: the all-issues board, each project's board, and
each with a repo filter, so `all`, `screen` and `all repo=lab` are three choices. It is the screen's
own (`views.json` in the state folder, `src/ui/view-prefs.ts`), not the board's.

Flat, a card says more about where it belongs:

- **A sub-issue names its nearest parent** on its second line, after its key and mark: `DEV-13 ◇
  reviewer ↳ lead & keeper`. The chip is the parent's title cut short (its first line up to a colon,
  dash or bracket, without a leading article), then cut to the room left with `…`. It is the first
  thing a card drops: below 8 cells it goes, before the mark shortens or the key loses its prefix.
  In the one list (below 80 columns) it takes what the title leaves, so a long title has none.
- **The parent stays one card**, in the column its sub-issues put it in, with no `▸`. Its mark sums
  them up: `3/7 · 1 in review · 1 parked · 1 stuck` (a sub-issue with a stuck one under it counts as
  stuck; a parked one, DEV-17906, isn't done, its PR not merged), or `3/7 ◑1 ⏸1 ⚠1` in a narrower
  column, or `3/7`. Nested, the count says its parked ones too: `3/4 · 1 parked` (`3/4 ⏸1`). Its sub-issues' cards don't repeat it. Each of them
  shows its own `● you` and spinner, so the parent's are its own only.
- **The selected card's tree stands out**: select a parent or any issue under it and every card of
  that tree, from the top parent down, has a bar `│` beside it (the selected one `▌`) in every
  column, and the rest dims. The bar says it under `NO_COLOR`, where nothing dims.
- **`h` and `l`** land on the tree's nearest card in the next column, when it has one, so a piece of
  work can be walked across the board; else the card at the same height, as nested.
- **`zi` keeps the selection**: a parent stays selected either way, and a sub-issue selected while
  flat stays selected nested, its parents' folds opened to show it.
- The fold keys (`zo` `zc` `za` `zR` `zM`) say there is nothing to fold.

**Following one piece of work.** `P` on a parent or any issue under it sets the filter row's parent to
its top parent, so the board shows that tree alone (nested: the parent card, its sub-issues in its
fold); `P` again shows all. On a project's board it is the highest parent of that project, since one of
another project would show nothing there; with none, `P` says so and sets nothing. `f` reaches the
same field (below). `c` while following a parent makes an issue of its own, under no parent, so the
board lets go of the parent to show it, and says so; `C` makes a sub-issue.

The tree, the chip and the summary are `src/sub-issues.ts`.

## Blockers

An issue waits on others through its task's needs (the board's: it turns ready by itself once they
all complete, and refuses a cycle). A card waiting on one says `⊘ DEV-12`, on several `⊘ 2`; it
ranks below `● you` and an agent working. Under a thread's header, `⊘ Blocked by DEV-12 Message
field · In Progress` for each it still waits on, and `Blocks DEV-15 …` for each unfinished issue
waiting on it; `r` highlights them in turn and `enter` opens that issue's thread (`esc` back).

The relation lines are groups (DEV-15345, `src/ui/relations.ts`), so one never runs into the next:
`Part of`, then `⊘ Blocked by` (what stands in its way, bold, and never folded), then `Sub-issues`
(its own parts), then `Blocks` (what waits on it, the least urgent, dimmest). Each group's label is on
its first line with its count when it has more than one (`Blocks 6`), and a blank line separates two
groups when either takes more than one line. A Sub-issues or Blocks group of more than 3 folds to its
first 2 and `+4 more · 3 Todo, 1 Backlog · za shows them`; `zo` `zc` `za` in the thread show, fold or
toggle its long groups (as they do a parent's sub-issues on the board), and `r` stops on the `+N more`
line too, where `enter` shows the rest with the highlight on the first of them. The highlight stays
on its issue whatever opens or folds above it, and folding a row away moves it to its group's
`+N more`. When the lines scroll, the top one shown carries its group's label too. In the split
with the keys on the board, `za` and `enter` are the board's, so the line doesn't offer them until
`tab`. Each line keeps its status whole and cuts its title, so it fits at 60 columns.

`B` (on a card, a thread or a Needs-you row) opens the picker: its blockers first (`⊘`), then the
issues that match what's typed (a number, `DEV-12`, or words of the title), newest first, except
that typed digits put the issue with that number first, then numbers starting with them, then
title matches (`12` selects DEV-12, not a newer "Fix the 12 hour clock"); never a
canceled or done one. `enter` adds the highlighted issue or removes it, on the board at once;
`esc` closes it. The board takes the change only while no one holds the issue's task and it isn't
finished, so a done issue's can't change.

## Milestones

A milestone is a goal inside a project (DEV-13974, the board-design brief's "Milestones"): a name, a
"done when" line, its place among the project's milestones, and maybe a target date, which is only
shown. It is a reply in the project's thread ([On the board](board.md)); an issue serves at most
one, by its `milestone` label, and needs none. Jacob makes and changes them with `issue milestone`
([the `issue` command](agents.md#jacobs-commands-on-any-issue)); a project that is a Linear project
takes Linear's, at import or with `issue milestone linear` ([linear.md](linear.md#milestones-from-linear)).

- **Progress is counted, never written:** a milestone's issues done of all of them, canceled ones
  left out, Jacob's to-dos in it included (a parent counts as done when its column is). It is
  **finished** when it has some and all are done; an empty one isn't. The **current** one is the
  project's first by order that isn't finished. An issue counts by its own label only, so a parent
  and its sub-issues aren't counted twice; a sub-issue without a label of its own still starts with
  its parent's milestone ([Start order](agents.md#start-order)).
- **The project's view** lists its milestones in order under its latest update, one line:
  `✓ Setup · 5/5   ◆ Work laptop · 9/17   ◇ Release · 0/4`. The sign says what the colour does,
  so it reads under `NO_COLOR`: `◆` the current one (bold), `✓` finished, `◇` still to come. A
  milestone an issue names that the project doesn't define is shown last as `✕ typo (unknown) ·
  0/1`, not dropped. Too long for the line, the finished ones before the current one become their
  count (`✓ 2`), then the last one shown has its name cut (never its count) and those after it go.
  Home's row and the `M` picker likewise cut a long name, not its progress. A project with none has
  no such line.
- **Home's project row** shows the current one (above).
- **The thread's header** shows the issue's after its project: `In Progress · board-screen · ◆ Work
  laptop · …` (its parent's for a sub-issue without one; `✕ typo (unknown)` for one the project
  doesn't define). Narrow, it goes before the project does.
- **`M`** (on a card, a thread or a Needs-you row) opens the picker: the project's milestones in
  order with their progress, the one the issue is in marked `●`, then "no milestone"; `j/k`
  choose, `enter` puts it there, `esc` cancels. An issue with no project has none to be in, and a
  project with none yet says how to make one.
- **The filter row** narrows by milestone (below).

An agent's follow-up issue has no milestone ([agents.md](agents.md#the-issue-command)): Jacob pulls
one in. The counting is `src/model.ts` (`milestoneRows`, `currentMilestone`, `milestoneText`,
`milestoneRank`); the store reads each project's thread whole when it loads, since the board can't
find replies by label, and the feed keeps them current.

## Search and the filter row

A board view (all issues, or a project's) has one header row under the top line: `team all ·
project all · repo all · milestone all · parent all`, and the search when there is one, with how many it found (and how many the
other tab has: `2 found · 1 in the backlog`). Canceled issues are out of sight on both tabs, but the
count names those the search matches (`0 found · 1 canceled`), and while the search has text the
Backlog tab lists them under the backlog, dimmed, as `✕ Canceled 1` (DEV-11178): cleaning up (a
duplicate is canceled) has to reach them, and `j`/`k` and `enter` do. An empty search hides them again.
The count always shows whole: when the row is too
narrow for it, fields left at all go first, from the end (the one `f` is on stays), then the values shorten, then
the search's own text is cut (DEV-13974 review 1). Without a search the row fits the same way, so a
field that is set shows its value, cut with `…` (DEV-17928); a parent keeps at least its key
(`parent DEV-10…`). With every field set at 60 columns even that doesn't fit, so the first set fields
fold into a count at the row's start (`+2 set · repo … · parent DEV-10…`), the parent last.

- `/` searches, at the foot like vim's, filtering as it's typed: a number (`92`, `DEV-92`) matches
  keys from the start, and bare digits the title too (`404` finds `Fix 404 page`, DEV-10160); words
  match the title, each somewhere. `enter` keeps it, `esc` drops it, and
  `esc` on the board drops a kept one before it goes back. From Home it searches all issues; from a
  thread, the board it was opened from. `[` `]` in a thread walk only what's shown.
- `f` changes the row: `h/l` picks team, project, repo, milestone, parent or state, `j/k` walks its values
  (applied as it moves), `x` sets it back to all, `enter` or `esc` done. The project is the view's
  own (setting it is the project's board); team, repo and milestone stay set across board views, so
  the row always says what's hidden.
- The state (DEV-17906) has one value, `parked`: every parked issue, across projects when the project is
  all. It is in the row only while it's set or `f` is on it, so it takes no room otherwise; last, after
  the milestone.
- The milestone values (DEV-13974) are the project's milestones in order, then those its issues name
  that it doesn't define (`typo ✕ unknown`), then "no milestone"; on all issues, every project's,
  each with its project's name. A milestone of another project than the one on screen counts as
  all, since it would hide everything. Last in the row, so `f` `l` still reaches the repo.
- The parent values (DEV-17928) are the issues with sub-issues, the board's project's only when it
  has one, each named by its key and title: open ones first, oldest first, then those in Done,
  newest first; one shows that parent and every issue under
  it, at any depth ([Nested or flat](#nested-or-flat)). Like the milestone, a parent of another
  project than the one on screen counts as all. `P` on a card sets it.
- An issue's repo is its `repo` label; a sub-issue without one takes its nearest parent's that has one. The repo values
  are the config's, then any only issues name, marked `nope ✕ not in config` (the runner refuses to
  start, review or land those issues). `c` on a
  filtered board makes the issue in that team, repo and milestone (with the milestone's project), as it does the project (on Home, where
  the row isn't shown, it doesn't); a kept search the new title doesn't match is dropped, so the issue
  stays in sight.

The matching and the values are `src/model.ts` (`matchesQuery`, `passes`, `filterValues`; the B
picker searches the same way).

Below 80 columns the board is one list grouped by column. The Backlog tab is always a plain list
of the issues with `status=backlog`; a thread opened from it walks the backlog with `[` `]`.

## The PRs tab

A third tab, **PRs**, beside Board and Backlog (`[` `]`), there while a project in view has pull
requests on (`prs=on`; the board's own project, or on all issues any): the open pull requests of
the repos its issues work in (a project root's `repo` label too; an issue naming none works in the
config's `cwd`), each repo found from its folder's `origin` (DEV-12729; the proposal's section 4).
Merged PRs aren't here, nor closed ones but an issue's own closed while it waits on him: those
the open PRs' query can't find, so they are read by number (`GitHub.track`). When several issues
name one PR, its row is the issue whose own it is, then one it closes, then one that refers to it.
Two config repos with one origin are read once, and either's issues link its PRs.

Rows are grouped by who has the PR, as Home groups issues, so the first group is what needs Jacob:

| Group | Holds | Its row's mark |
| --- | --- | --- |
| Yours | an issue's own PR (the runner's: first in its `pr` label, while `pr.state` is set) while a draft (his to mark ready), closed without merging while the issue is in review (nothing moves until he says), or while the issue waits on him, teammates' feedback with the worker's view among it (`pr.feedback`, DEV-12718) | `● draft`, `● closed`, `● feedback` |
| With the worker | an issue's own PR, its issue back in progress (checks failed, conflicts, feedback he sent on) | `⠹ claude` while it works, else `◇ claude`, as its card |
| With the team | an issue's own PR once ready, and any PR an issue only links (the rest of `pr`, and `pr.ref`: a teammate's, DEV-12726) | by GitHub, below |
| Not from the board | an open PR no issue's `pr` or `pr.ref` names (Renovate, a teammate's) | by GitHub, below |

By GitHub, the first that applies: `◌ draft` (someone else's), `✕ conflicts`, `✕ checks` (a check's
latest run failed), `✕ sam` (asked for changes), `◌ checks` (running), `✓ approved`, then who it
waits on (`◇ sam`, `◇ sam +1`, `◇ team` with no one asked, or only a team: a team's name needs the
token's `read:org`, which nothing else asks of it). A row is the number, the board key (`—`
for none: the screen is internal, so the key is fine here), the title, the mark and the PR's age, the
newest first in each group; with several repos in view, the number names its repo (`app#14`). Below
80 columns a row drops its age, below 60 its key. At 120 a detail pane follows the selection: the PR
and its issue (key, column, agent), its branch onto its base, each failed and running check by name
and how many passed (the latest run per name), each reviewer's latest review and who is still asked,
whether it merges cleanly, who opened it and when, and what `a` or `gc` would do on it.

The keys are its own ([keys.md](keys.md#prs-tab)): `enter` opens the issue's thread (`esc` comes
back to the tab), or the PR in the browser when no issue names it; `gx` the PR in the browser; `a`
marks a draft of his ready, a request to the runner as `a` on its card is (`gh pr ready`, DEV-12700),
and says why not on a ready PR or one not from the board; `gc` re-runs the failed checks' workflow
runs with `gh run rerun --failed`, from the screen, and reads again. A re-run replays the old event,
so it only helps a flaky check, and the bottom line says so. The filter row and `/` narrow it: project
and repo pick the repos read, team and milestone narrow the board's PRs (one not from the board has
neither), and the search matches a number, or words of the key, title, branch or author.

**Its poll.** While the tab is open the screen reads the open PRs itself, with the query the runner
finds new PRs with (`GitHub.openPrs`, paged to the end), at once on opening and every 30 s, in the
background: `gh` is a process (`Bun.spawn`), so a frame never waits for it. None while the tab is
closed. The rows are kept in memory, never on disk: the screen and the runner don't share a cache. A
repo that can't be read says why above the rows (`✕ couldn't read acme/app: …`), its last rows kept.
The rows are `src/ui/pr-rows.ts` (pure), the poll `src/ui/use-prs.ts`, the drawing `src/ui/prs.tsx`.

## The message field

The message field keeps every message sent from the screen, shared by all threads like a shell's
history (`history.json` in the state folder, so a second screen with its own keeps its own); `↑` at its top line brings back the one
before, `↓` at its bottom line the next, then what was being written. `@DEV-12` mentions an issue:
the board keeps the words as written, and the agent's copy gets a line saying what the issue is.

`/agent [profile]`, `/move <status>`, `/edit`, `/review` and `/changes <what>` are the screen's
(`/MOVE d` is `/move done`: case doesn't matter, and a status's first letter will do). The `/` menu
offers `/review` only In Progress and In Review, and `/changes` only in Jacob's review; typed
anyway, `/changes` elsewhere says there's nothing to change rather than posting the words as a
message (DEV-10160). `enter` on a suggestion takes it, unless it is already typed in full and takes
nothing after it (`/review`, `@DEV-12`): then it sends. The agent's own
(`/model opus`, `/effort high`, `/compact`, and any other `/word` on its own) go to its pane and are
not put on the board. A `/word` the screen knows followed by words it doesn't take is a message:
`/review the README too` is posted. An unlisted `/word` followed by words could be either, one of your
skills with arguments (`/review-pr 123`) or a sentence (`/tmp is full, please clean it`), so while the
issue's agent is running the bottom line asks: `? Send /review-pr … to claude as a command, or post
it?`, `c` types it into the agent's pane, `p` posts it, and any other key leaves it in the field to
edit (DEV-10740). With no running agent it is posted without asking.

What is typed leaves the field only once it has arrived (DEV-10164). When the board doesn't take a
message, the text stays, the bottom line says why (`✕ not sent to DEV-12: …`), and nothing else
happens: the issue keeps its status and its `waiting`, and the agent is told nothing. `enter` sends it
again. A command with no running agent to take it stays too. The new issue form (`c`, `C`) does the
same with its title: it closes when the issue is made. A message is at most 10,000 characters, the
board's limit: from 9,000 the field counts them, and a longer one isn't sent.

A command leaves typing once it's taken (`/edit` aside), so the next key is the issue's again. One that
can't be read (`/move nonsense`) stays to be fixed, with a `✕` note that the next key clears.

## Today's log

`n`, from any view, opens a field over the bottom line for an entry in today's daily log
([log.md](log.md)): a note, a meeting, a decision. `enter` logs it, `shift+enter` is a new line,
`ctrl+g` writes it in `$EDITOR`, `esc` drops it. A first word `/meeting`, `/decision` or `/done` says
its kind (`/decision drop the peek line`); otherwise it's a note. It goes in the project on screen: a
thread's issue's (or its parent's), a project's board, Home's selected project row; elsewhere in none.
The field's heading names it (`In today's log · screen`). As with a message, it leaves the field only
once the board has it: refused, it stays, with the reason on the bottom line (`src/ui/use-log.ts`,
`test/log-frames.test.tsx`).

## Copying

Drag over text with the mouse and it is copied when you let go, as in Claude Code: no key to press.
The selection stays highlighted (until the next click or `esc`) and the bottom line says
`copied 3 lines` for a moment. `y` does the same from the keyboard: the issue on a board or a
Needs-you row (`DEV-12 Its title`), or in a thread the focused message (`{` `}`), else the newest.

What is copied is the text, not the screen (`src/ui/copy.ts`, `test/copy.test.tsx`):

- no padding to the pane's width, no trailing spaces, and none of the screen's chrome: gutters,
  card marks, column heads, the filter row, the state line, the top line's counts, the bottom line. These are drawn
  with `selectable={false}`, so a drag can't start on them either: it starts on text.
- a message that wrapped comes out as its own lines; a title cut to fit (`histo…`) comes out whole
  when all of it is selected.
- thread messages that the selection covers whole come out as their Markdown source, each under who
  wrote it, a blank line between them; part of a message copies the words as shown.
- the pieces come in the screen's order of things, not of rows: across the board's columns, one
  card after another.

The text goes to the clipboard twice over: OSC 52 to the terminal, and `pbcopy` on macOS, since Rex
doesn't pass OSC 52 on to the macOS clipboard.
