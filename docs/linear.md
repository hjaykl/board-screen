# Linear

Issues come from Linear onto the board **one at a time, when Jacob says so** (DEV-12679's
[proposal](proposals/linear.md), sections 2, 3 and 5; built in DEV-13111). The board reads Linear
and writes nothing to it: the team's Linear moves through Linear's own GitHub integration, from the
PR's title and branch.

Linear is on where the config has a `linear` entry ([config.md](config.md)) and the keychain holds a
read-only key ([setup.md](setup.md#linear)). The reads are `src/linear.ts`
([architecture.md](architecture.md#what-it-needs-from-linear)).

## Importing one

```sh
issue linear ENG-482            # or its Linear link, or its branch's name (jacob/eng-482-fix-checkout)
issue linear ENG-482 --status todo --project checkout
issue linear ENG-482 --with-subs
```

`issue linear <key | link | branch> [--team DEV] [--project p] [--parent DEV-n] [--status
backlog|todo] [--with-subs] [--yes]` (`src/issue-cmd.ts`), through `Actions.importLinear`
(`src/actions.ts`), which the screen's key calls too (DEV-13114) with whatever was pasted: a Linear
link, a UUID, a key, or anything with a key in it (`jacob/eng-482-fix-checkout`, `eng-482/fix`), the
first key found (`linearKeyOf`). It reads the issue first, so a Linear that can't be read (no key, no
such issue, a key that can't see its team) changes nothing.

**In the screen**, `I` on the board or the backlog (`src/ui/use-linear.ts`, DEV-13114) opens a
one-line field for the key or link, a paste being the usual case; enter imports it into Backlog
(`issue linear`'s defaults: the team and project come from the config's map, not from the board on
screen) and opens its thread, with what the import said on the bottom line. An issue imported already
opens the same way. A closed import's question is asked on the bottom line, `y` making the follow-up.
When Linear refuses, the bottom line says why and the field keeps what was typed. After esc, or after
`y` once he has moved on, an answer still on its way is a note, and the screen stays where Jacob went.
While Linear is read he can send and create elsewhere (the import has its own in-flight flag, not the
screen's); a second import then waits, and says so. With no `linear` in the config, `I`
says so and opens nothing. The screen reads Linear itself, with the keychain key, read on the first `I`
(`src/main.tsx`). `--with-subs`, `--parent` and `--status todo` are the command's only.

It makes a board issue (`src/linear-import.ts`):

- **Where**: Backlog, unless `--status todo`. Its team: `--team`, else the config's map for the
  Linear team (`ENG` → `DEV`), else the first team. Its project: `--project`, else the config's for
  the Linear project, else the Linear team's, else none.
- **Its text**: Linear's title; its description, as Linear's Markdown; then a last line `From Linear:
  ENG-482 · <url>`. A description too long for the board's 10,000 characters is cut with `…` before
  that line: the link is the way to the rest. Linear's labels, priority, estimate and cycle aren't
  copied.
- **Its labels**: `linear=ENG-482`, `linear.id=<UUID>` (which never changes, even when the issue moves
  team), `linear.branch=<Linear's suggested branch name>` (left off when git wouldn't take it as a
  branch). The whole list is in [board.md](board.md).
- **Its milestone**: in a Linear project milestone, `milestone=<slug>` for the board milestone made
  from it in its board project, made first when there is none, and `linear.milestone` (below,
  [Milestones from Linear](#milestones-from-linear)), in the same `createIssue`.
- **One write**: a single `createIssue` with the idempotency key `linear:<uuid>`, so a crash between
  reading Linear and the board can't make two. The board hands back what a key first made for good:
  an issue deleted since is made afresh under `linear:<uuid>-after-<its ID>`, and one tied to another
  Linear issue since (`issue edit --linear`) under `linear:<uuid>:after:<its ID>`. A key first used in
  another team's channel is refused there for good (`duplicate_id`), so an import brought into
  another team (`--team`, or a changed map) takes `<key>:in:<channel>`.
- **What it blocks**: then the issues it blocks on the board wait on it (below).
- **The discussion so far**: then the issue's comments, as one event in its thread, `◇ 4 comments in
  Linear before import`, each comment (oldest first, who and when) folded under it, cut to fit with
  `…` and the link; keyed `linear:<board issue ID>:<uuid>:before`. None with no comments. They are
  the team's words, not Jacob's: a resurrected agent's catch-up leaves them out, and a worker's or
  reviewer's brief and `issue thread` say them as Linear's, so nothing from Linear reaches an agent as
  his.
- **Then `linear.at`**, last: the newest time the import read (the issue's `updatedAt`, or its newest
  comment's `createdAt`). The look (DEV-13125) takes what's newer as new.

Every event key names the board issue (`linear:<board issue ID>:…`), not only Linear's: the board
refuses a key already used in another thread (`duplicate_id`, final), and a follow-up is another
thread about the same Linear issue.

### Twice

- **An open board issue labelled `linear.id=<uuid>`** is shown, not made again: `ENG-482 is DEV-40
  already`. If it has no `linear.at` (an import that stopped before its comments), the import finishes
  it first: what it blocks waits on it, the comments' event, keyed, then `linear.at` (each harmless
  twice). Its text is Linear's as it was when the issue was made, so it is finished as of then: the
  comments up to then, and `linear.at` then, so an edit, a state change or a comment since is the
  look's to bring rather than passed over. `--with-subs` again does the same for a sub-issue whose
  import stopped, and names one on the board already that isn't under this issue. When that key hands back an event posted
  before the stop, `linear.at` is that event's time at most, so comments made since come with the look.
- **A Done or canceled one** is a question: `ENG-482 was imported as DEV-40, which is done: make a
  follow-up of it?`; `--yes` answers yes. A board issue can't reopen, so it is a new issue labelled
  `follows=<the closed one's ID>`, with its own key `linear:<uuid>:after:<the closed one's ID>`: the
  board keeps a key for good and hands back the post it first made, which would be the closed issue.

### Levels

- **A Linear sub-issue whose parent is on the board** (an open issue with the parent's `linear.id`)
  becomes its board sub-issue: its parent's team, project and repo, landing on its parent's branch.
  `--parent DEV-n` puts it under a board issue of Jacob's choosing instead.
- **One whose parent isn't** is an issue of its own, its description naming the parent (`A sub-issue
  of ENG-480 in Linear: …`).
- **An issue with sub-issues** lists them (and which are on the board already); `--with-subs` imports
  those that aren't as its board sub-issues, but not one done or canceled in Linear, which it names.
  One level: theirs are listed in turn.
- **Blocked by**: a Linear `blocks` relation between issues both on the board becomes `needs`, at
  import only: the new issue waits on its blockers there, and what it blocks there waits on it (when
  the board takes it: a claimed task's needs can't change, and the output says so). Never between an
  issue and one above it on the board (its parent, its parent's): a parent can't be Done while its
  sub-issue is open, so a sub-issue waiting on it would wait for ever; the output says it's left out.
  Linear's relations change freely afterwards and aren't followed.

## Milestones from Linear

At work a board project is one Linear project, whose milestones are the team's, so the board's are
made from Linear's (DEV-16779, `src/linear-milestones.ts`), never written back. Projects with no Linear
project, and milestones made by hand, are as they were.

- **One for each of Linear's**: a board milestone made from a Linear one has
  `linear.milestone=<its UUID>` on its reply and is found by it, so a rename in Linear doesn't make a
  second. Made from Linear's: its name, its description on one line as the "done when" line (none
  when it has none; both cut with `…` to fit the board, the name at 200 characters, the line at
  2,000), its target date, and a place that keeps Linear's order among the milestones from
  Linear (after the nearest one before it in Linear that's on the board, else before the nearest after
  it, else last); hand-made ones keep their places. A hand-made milestone of the same name with no
  Linear milestone is taken as Linear's (labelled, nothing else changed) rather than doubled. Its reply
  is keyed `milestone-<project>-linear-<UUID>`, so a retry after a crash makes one.
- **Only in its own board project**: a Linear milestone is made or taken in a board project only when
  the config's `linear.projects` sends its Linear project there, or one made from it is there
  already. Not in the team's strays project for a Linear project the map doesn't name, and not in
  an issue's board project after the issue moves to another Linear project: nothing here deletes a
  milestone, so a stray one would stay and count in that project's order.
- **At import**, an issue in a Linear milestone gets `milestone=<slug>` for that milestone in its board
  project (its own, or its parent's for a sub-issue), and `linear.milestone=<UUID>`, the one Linear had,
  which the look follows a move by. A sub-issue whose board parent is in the same milestone takes it
  from its parent instead of a label of its own, so progress counts it once. With no board project,
  or a Linear project that isn't its board project's (above), the import says so and sets neither
  label, so once the issue has the right project (`issue edit --project`) the look gives it Linear's.
  A milestone that can't be made is said, and the issue comes in without one: the look tries again.
- **Without the issues**: `issue milestone linear <project>` brings the milestones of the Linear
  project the config's `linear.projects` maps to it (each such project, by its exact name), so the
  order and progress are right from the first import. Run again, it makes any new one, gives those it
  made Linear's name, "done when" line and date as they are now, and moves one out of Linear's order
  after the one before it in Linear. The command, not a flag on `issue linear`: that one takes an
  issue, this a project, and it is the way to catch up with Linear's renames until the look does it.
- **A move in Linear**: the look reads each issue's milestone now (not its history), and when it isn't
  the issue's `linear.milestone`, the board follows: `◇ ENG-482 moved to the milestone Beta in Linear`,
  `DEV-31 is in Beta here too`, its `milestone=` changed and `linear.milestone` moved in its look's one
  label write, the board milestone made first when it's new. Unless its milestone here was set here:
  its own label isn't the milestone Linear last gave, whatever its parent is in now; or, with no label,
  it takes none from a parent either and the one Linear gave was taken off here. A sub-issue with no
  label of its own, taking its parent's, set nothing. A label from before a project change (naming no
  milestone of the project, or with the milestone Linear last gave not in this project at all, so a
  `beta` that both projects have is no exception) is a stray, not a choice. Set here, it stays,
  and the event says so (`DEV-31 stays in Later here, as it was set here`). The issue is read again just before, so a milestone set
  while Linear was read counts as set here. Out of every milestone in Linear, it leaves the one Linear
  gave (a sub-issue still in its parent's says it stays there through its parent). A parent that moves
  first gives its sub-issues that took the old milestone from it (by their `linear.milestone`) a label
  of their own, so they don't move with it; one that can't be labelled holds the parent's move to the
  next look. Its event names only those this look still found there: one Linear moved too goes from
  there at its own turn, its label being Linear's, so a parent and sub-issue moved together, or to
  different milestones, each end where Linear has them. A milestone of another
  board project's (above), or any with no project here, isn't made: the event says the issue stays
  where it is, once (`linear.milestone.away` holds it), and `linear.milestone` stays the one its
  milestone here came from, so once it has the project that takes it (`issue edit --project`), or
  moves back, the look follows it from there. An issue imported before milestones came has no `linear.milestone`: the first look gives it
  Linear's when it's in none here. Keyed `linear:<board issue ID>:milestone:<UUID or none>:<its
  linear.at before>`.
- **Not followed yet** (DEV-17103): a milestone renamed, redated, described anew or reordered in Linear, or one
  deleted there. `issue milestone linear` again brings the first four; nothing here deletes a
  milestone.

A Linear project, or an issue that is really a project here, is Jacob's to make by hand
([the proposal](proposals/linear.md#3-how-a-linear-issue-maps-to-a-board-level)).

## By hand

`issue edit DEV-n --linear ENG-482` ties an existing issue to a Linear issue: it reads it as an import
does, sets `linear`, `linear.id` and `linear.branch`, takes off `linear.gone`, and brings the
comments so far as an import's do (then `linear.at`). Tied to another Linear issue before, its
`linear.at` goes first, and so do its questions about the first one's changes (`linear.ask*`,
`linear.ask.next`: nothing would ask the new one's), and the new one's comments come in under their own
key (it names the Linear UUID), not the first one's event. Refused when another open issue has that Linear issue already, and
when Linear says there's no such issue.

It is also the floor where Linear can't be read: no `linear` in the config, no key in the keychain (a
work laptop whose workspace doesn't let members make keys), one Linear refuses, its rate limit, or
Linear not answering. Then it sets `linear=ENG-482` alone, from the key, a link or a branch name (not
a UUID, which holds no key), takes off `linear.gone`, and says nothing else was read: no
`linear.id`, so nothing watches it in Linear, and its branch is named from the key and title
(`eng-482-<slug>`). That is all the PR flow needs. Tied to another Linear issue before, what was read
of that one goes, and its questions with it (with no `linear.id`, nothing would withdraw them). Run it again once Linear can be read, for the rest.

## The branch

With pull requests on, an issue's branch is named when its agent starts (DEV-12673, `branchName` in
`src/model.ts`): `linear.branch` as it is, when it has one (Linear's name already has the workspace's
prefix, so the config's `branchPrefix` isn't added), with `-2` when taken; else `eng-482-<slug>`
from `linear=`; else the slug. A sub-issue keeps the rule: its own branch, started from its parent's,
landing there. With pull requests off it is `issue-<n>` whatever the labels say.

## The look

While an imported issue is open (any column but Done and canceled, Backlog included), the runner looks
at it in Linear every 5 minutes (DEV-13125, `src/runner/linear.ts`; the rule is `src/linear-look.ts`,
pure). Every issue with `linear.id` and no `linear.gone` is in one look; it starts at the runner's
first look and runs beside the others, so a slow Linear holds nothing up.

1. **A stopped import first**: an issue with no `linear.at` gets what the import would have given it
   (`src/linear-finish.ts`, the same code: the comments' event, keyed, then `linear.at`).
2. **One look** (`Linear.look`, from the oldest `linear.at`): every page read, or nothing moves. For
   each issue, what is newer than its own `linear.at` (a history entry's `updatedAt`, a comment's
   `createdAt`) is new, and each change is an event in its thread (`◇ …`, `kind=linear`), in order.
3. **Then one label write** per issue: its `linear.at` moves to the newest time read, with any
   question (below) and a new `linear=` in the same write, after every event it covers is posted. A
   runner stopped between the two reads the same again: the events' keys stop a second post, and the
   question is asked then. `linear.at` never passes the time the look is whole as of (`asOf`,
   DEV-14179): Linear's clock (its `Date` header) at the look's first answer, less a minute. The
   histories are read before the comments, so a comment read later doesn't mean an entry made between
   the two reads was read; what's read past `asOf` is read again next look, under the same keys.

| Linear says | The thread says | And |
| --- | --- | --- |
| a comment, not Jacob's | `◇ sam commented in Linear`, the comment folded (by its author, someone outside the workspace through an integration, or else the integration) | not sent to the agent, not a Needs-you row. His own comments aren't brought (he wrote them) |
| a move to a canceled state (or a duplicate) | `◇ ENG-482 was canceled in Linear (by sam): cancel DEV-31?` | a question |
| a move to a completed state | `◇ ENG-482 is done in Linear (by sam): Done here?` | a question |
| the assignee from Jacob to someone else | `◇ ENG-482 is now sam's in Linear (by sam): carry on?` | a question |
| another state, or another assignee | `◇ ENG-482 moved to In Review in Linear`, `◇ ENG-482 is unassigned in Linear` | |
| a new title | `◇ ENG-482 was renamed in Linear`, the new title folded | the title here stays as it is: he may have renamed it |
| `updatedDescription` | `◇ ENG-482's description changed in Linear`, the description now folded | once a look, however many entries changed it |
| a move to another team | `◇ WEB-77 moved to the team Web in Linear` | `linear=` takes the new key (`linear.id` doesn't change, and the look asks by it) |
| another project milestone (or none) | `◇ ENG-482 moved to the milestone Beta in Linear`, what it did here folded | its milestone here follows, unless changed here ([Milestones from Linear](#milestones-from-linear)) |
| the issue missing from a complete answer (deleted, archived, out of the key's teams) | `◇ ENG-482 can't be read in Linear any more` | `linear.gone=yes`: the look skips it until `issue edit --linear` takes the label off |

**Each event is keyed** under the board issue (`linear:<board issue ID>:…`), by Linear's ID and what it
says: `comment:<id>`, `history:<entry id>:<field>:<new value>`, the new value the `to` state's or
assignee's ID, or a short hash of the new title or the new team. The description is `description:<a
short hash of its text now>` (an entry only flags that it changed): keyed by the issue and its text,
not by an entry, so a title change in the same entry, two edits read in one look, or an older entry
that grows after a later edit never post the same text again. Linear groups nearby changes into one history entry
that grows, so the look reads a grown entry again: a change new to it has a key of its own and posts;
one already posted keeps its key and doesn't. `missing`, `withdrawn:<kind>:<asked at>` and
`asked:<hash>` (a question asked after the one before it) are the rest. A follow-up's keys name the follow-up, so they never meet its closed issue's.

**The questions** are labels: `linear.ask=canceled|done|reassigned` and `linear.ask.at`, the time of
the change. Needs you shows a row for one in any open column, Backlog included (`◇ canceled in Linear
· enter`), and `enter` on that row opens the screen's yes/no rather than the thread (`y` is taken:
it copies the key and title):

- **yes** does what it asks: canceled cancels the issue, the reason `canceled in Linear (ENG-482)`;
  done moves it to Done, which asks first what a move to Done asks (what it still waits on, work not
  on main); reassigned keeps its agent going. Then the question goes. Refused (a parent with open
  sub-issues can't be canceled), it stays.
- **no** (any other key) clears it, and nothing else.

`issue answer DEV-n yes|no` answers it from a shell, through the same `Actions.answerLinear`; a yes to
Done that asks first is answered by `--yes` (DEV-14909, [agents.md](agents.md#issue-answer)).

The answer is to the question he was shown: if the look replaced it while the yes/no was open (a
cancellation outranking a reassignment) or withdrew it, the answer is refused and the question there
now stays, to be answered from its row (DEV-14985).

**One at a time, the weightiest first**: canceled, then done, then reassigned (a yes to "carry on?"
on an issue canceled in Linear would keep its agent at work on it). A question that loses, in the
same entry or a later one, or an open one a weightier change pushes back, waits in
`linear.ask.next` and its event says so (`Asked in Needs you once the question there now is
answered`); once he answers the open one, the next look asks it (`◇ ENG-482 is someone else's in
Linear now: carry on with DEV-31?`) if Linear still says it, and drops it unasked if not. Only the
question asked now says `Answer from its row in Needs you`.

A question is asked once. The key of each one asked is remembered, a short hash each, in
`linear.asked` (the newest that fit 256 characters), written with `linear.ask` (and `linear.ask.key`,
the open one's): an answered entry that grows (a title change in the same entry) is read again, and
isn't asked about again. Nor is a change Linear no longer says by the time the look reads it
(canceled, then reopened, in one look).

**A question that's no longer true goes**: each look checks the open one against the issue's state
and assignee now. No longer canceled, no longer completed, or assigned back to Jacob: the label goes,
with an event (`◇ ENG-482 isn't canceled in Linear any more (In Progress): question withdrawn`, `◇
ENG-482 is yours again in Linear: question withdrawn`), and its key is forgotten (out of
`linear.asked`): canceled again after that asks anew, even in the same grouped entry. A board issue that is Done or canceled has none: a move to Done takes it off, and so does
clear-up.

**Nothing moves by itself**, nothing reaches an agent (the events are Linear's words, `kind=linear`,
never Jacob's), and nothing is written to Linear. A Linear that can't be read (not reached, or a query
it refuses) is said once, in the runner's tab and the heartbeat's `linear` (`Linear unreachable: …`),
which the screen's top line shows, until a look works again; the next try is the next look, 5 minutes
on, never a loop. Never as the runner's error: a trial fails a new version on any error, and Linear
offline isn't the new version's fault. A key missing or refused, or the rate limit, is in `linear`
already ([architecture.md](architecture.md#what-it-needs-from-linear)).

The look needs whose key it is (`viewer`, read once): Jacob's comments and his assignment are told
apart by it.

## Not yet

The screen's `I` is DEV-13114.
