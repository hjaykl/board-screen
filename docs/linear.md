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
  branch). The table is in [board.md](board.md).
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

A Linear project, or an issue that is really a project here, is Jacob's to make by hand
([the proposal](proposals/linear.md#3-how-a-linear-issue-maps-to-a-board-level)).

## By hand

`issue edit DEV-n --linear ENG-482` ties an existing issue to a Linear issue: it reads it as an import
does, sets `linear`, `linear.id` and `linear.branch`, takes off `linear.gone`, and brings the
comments so far as an import's do (then `linear.at`). Tied to another Linear issue before, its
`linear.at` goes first, and the new one's comments come in under their own key (it names the Linear
UUID), not the first one's event. Refused when another open issue has that Linear issue already, and
when Linear says there's no such issue.

It is also the floor where Linear can't be read: no `linear` in the config, no key in the keychain (a
work laptop whose workspace doesn't let members make keys), one Linear refuses, its rate limit, or
Linear not answering. Then it sets `linear=ENG-482` alone, from the key, a link or a branch name (not
a UUID, which holds no key), takes off `linear.gone`, and says nothing else was read: no
`linear.id`, so nothing watches it in Linear, and its branch is named from the key and title
(`eng-482-<slug>`). That is all the PR flow needs. Tied to another Linear issue before, what was read
of that one goes. Run it again once Linear can be read, for the rest.

## The branch

With pull requests on, an issue's branch is named when its agent starts (DEV-12673, `branchName` in
`src/model.ts`): `linear.branch` as it is, when it has one (Linear's name already has the workspace's
prefix, so the config's `branchPrefix` isn't added), with `-2` when taken; else `eng-482-<slug>`
from `linear=`; else the slug. A sub-issue keeps the rule: its own branch, started from its parent's,
landing there. With pull requests off it is `issue-<n>` whatever the labels say.

## Not yet

The look, which follows each open import in Linear every 5 minutes and brings comments and changes in
as events (canceled, done and reassigned as questions in Needs you), is DEV-13125. The screen's `I`
is DEV-13114.
