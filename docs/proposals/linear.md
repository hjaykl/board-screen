# Proposal: Linear onto the board (DEV-12679)

Status: **proposed** (2026-12-15). Built so far: the reads (DEV-13108), importing one issue
(DEV-13111) and the look (DEV-13125), in [linear.md](../linear.md). An exploration Jacob asked for: "how issues get from
Linear onto the board hasn't been discussed; explore it, don't build it". It answers
[Open: Linear onto the board](pr-stage.md#open-linear-onto-the-board) in the PR proposal, and the
board-design brief's "Linear sync" and its Open 4 ("what flows to and from Linear, and when"). The
build is filed as Backlog issues ([The build](#the-build)).

**In one paragraph.** Linear issues come onto the board **one at a time, when Jacob says so**: a
command, `issue linear ENG-482` (or a pasted Linear link), and the same from a key in the screen.
The runner reads the issue from **Linear's GraphQL API** with a personal API key that can only read,
kept in the macOS keychain, and makes a board issue in **Backlog**: Linear's title, its description
(cut to fit, with the Linear link), and two labels, `linear=ENG-482` and `linear.branch=<Linear's
suggested branch name>`, which is all the PR flow needs. Importing the same key twice opens the
issue it already made. A Linear issue is a **board issue**; a Linear sub-issue whose parent is
already on the board becomes its board sub-issue; anything bigger (a board project, a board-only
breakdown) is Jacob's choice at import or after, since the board is his workspace, not a copy.
While an imported issue is open, the runner looks at it in Linear every 5 minutes: new comments and
changes made there (canceled, done, reassigned, renamed) come into its thread as events, and the
ones that change the work come to Needs you; **nothing moves by itself and nothing reaches the
agent without Jacob's go**, as with teammates' PR feedback. **The board writes nothing to Linear.**
The team's Linear moves through Linear's own GitHub integration, from the PR's title and branch,
exactly as for a teammate's PR. No sync of all issues, no webhooks, no agent with Linear access.

## What the PR flow needs from this

From [pr-stage.md](pr-stage.md#the-board-stays-private): an issue from Linear carries
`linear=ENG-482`; the branch is Linear's suggested name when a sync can read it (DEV-12673 makes
`eng-482-<slug>` itself until then); the PR's title starts with the key and its body ends
`Closes ENG-482`; a human's PR is linked by the key or the branch. Nothing else in the PR flow reads
Linear. So the smallest thing that works is a way to put two labels on an issue, and everything
past that is for Jacob's convenience and for seeing what the team does in Linear.

## 1. What Linear offers

Read 2026-12-15: [MCP server](https://linear.app/docs/mcp),
[API and webhooks](https://linear.app/docs/api-and-webhooks),
[Rate limiting](https://linear.app/developers/rate-limiting),
[GraphQL getting started](https://linear.app/developers/graphql).

| Way in | What it is | For the board |
| --- | --- | --- |
| **GraphQL API** (`api.linear.app/graphql`) | The API Linear's own apps use. A **personal API key** (`Authorization: <key>`) can be limited to **Read** (or Read plus "Create comments", "Create and update issues") and **to some teams**. An `Issue` has `identifier` (ENG-482), `title`, `description` (Markdown), `url`, **`branchName`** ("suggested branch name", in the workspace's format, user prefix included), `state { name type }`, `assignee`, `parent`, `children`, `project`, `team`, `updatedAt`, `comments`, `history` (each change, from and to). `issue(id:)` takes the identifier or the UUID; `issues(filter:)` lists by UUID. | **Recommended.** One `fetch` from the runner, no dependency. A key that can only read makes "the board writes nothing to Linear" a fact, not a promise. |
| **Linear's MCP server** (`mcp.linear.app/mcp`) | Hosted, OAuth 2.1 with dynamic client registration (any member can connect, no admin), or a bearer API key. Tools for agents: `get_issue` (its answer includes `gitBranchName`), `list_issues`, `list_my_issues`, `list_comments`, `create_comment`, `update_issue`, …; a read-only endpoint (`/mcp/readonly`), and a choice of teams at consent. OAuth tokens refresh within a 25-day window. | **The fallback** if the work workspace forbids members' API keys (below): the same reads through its tools, with its OAuth. Its answers are text shaped for a model, not a schema, so parsing them is more fragile, and the runner would need an MCP client and an OAuth refresh. |
| **An agent with the MCP** | An agent run (Claude Code with Linear's MCP) does the import: reads the issue and runs `issue new`. | **No.** Costs a model turn per import, isn't deterministic, and an agent holding a Linear connection that can write is one prompt away from commenting there in board language. Agents working on issues get no Linear access either: what they know of Linear is what reaches their thread. |
| **Vercel Board's own Linear sync** (`@vercel/board/sync-linear`) | Mirrors every issue of a mapped team into a channel, both ways: a thread per issue, comments as replies, state and properties as labels, and a root posted on the board opens a Linear issue. Runs on Linear's webhooks through a Vercel Connect connector (a Linear app). | **No.** It needs webhooks (a public address), a Linear app with write scopes, and it mirrors both ways: board threads and replies would reach Linear, which breaks "the board stays private", and every issue of the team would land on the board. Its thread-per-issue model is also another shape from the board's tasks and labels. |
| **Webhooks** | Linear calls an HTTPS address on each change to issues, comments, projects… | **No.** They need a public address on the work machine, and an admin to create them. |
| **Linear's agents** (an app an issue can be delegated to) | An OAuth app that receives agent sessions by webhook. | **No**, for the same reason, and it would put the board in the team's sight ("delegated to …"). |

**Limits.** A personal API key: 2,500 requests and 3,000,000 complexity points an hour, per user,
shared by every key of that user (more on Business and Enterprise plans). Linear asks integrations
not to poll; the board's look (below) is one small query every 5 minutes for the issues it has
imported, about 12 requests an hour: well inside, and it never pages through a team.

**API keys at work.** "Admins can choose whether or not Members can create their own API keys" (a
workspace setting). If the work workspace doesn't let him, the fallback is the MCP server's OAuth,
which any member can use; if that is blocked too, it is by hand: `vb label` today, or a `--linear ENG-482` flag on `issue edit` (DEV-13111), and
the branch is made from the key and title (DEV-12673); with no key, nothing watches the issue in Linear. **Jacob to check at work**; it belongs in the work machine's checklist (DEV-12732).

## 2. How issues come onto the board

| Option | How | Verdict |
| --- | --- | --- |
| **By hand** | Make the board issue, set `linear=ENG-482` with `vb label` (or a new `issue edit --linear`). | Always there, the floor. Tedious past a few issues, and no branch name or description. |
| **Import one** | `issue linear ENG-482` (or the issue's Linear URL, or its `branchName`: anything with the key in it), and the same from a key in the screen. Reads the issue, makes the board issue with its title, description and labels. | **Recommended first.** Jacob decides what reaches the board, as Backlog says ("we use backlog items to discuss and refine tickets"). One read per import. |
| **A sync** | The runner watches Linear (say, issues assigned to him, not done) and makes a board issue for each new one. | **Not now.** Every reassignment, triage pass and stale ticket would land on his board unasked ("little at once"), and deciding which Linear issues deserve a board issue is exactly his judgment. A later step, if importing by hand proves tedious: a **Linear tab** beside Board, Backlog and PRs listing his assigned Linear issues not yet on the board, `enter` to import. Still his key, not the runner's. |

**Importing (the command and the key).**
- `issue linear <ENG-482 | URL | branch name>`, with `--team`, `--project`, `--parent DEV-n` and
  `--status` as `issue new` has. In the screen, `I` on the board or backlog opens a one-line prompt
  for the key or link (a paste is the usual case), then the issue's thread.
- **Where it goes**: Backlog, unless `--status todo`. Its team: `--team`, else the config's map from
  Linear team to board team (below), else the default team. Its project: `--project`, else the map's
  project for that Linear team or Linear project, else none.
- **What it carries**: the title as Linear has it; the description, as Linear's Markdown, then a
  last line `From Linear: ENG-482 · <url>`, cut to fit the board's 10,000 characters with `…` before
  that line (the link is the way to the rest); labels `linear=ENG-482`, `linear.id=<Linear's UUID>`
  (the identifier changes when the issue moves team; the UUID doesn't, and the look asks by it),
  `linear.branch=<branchName>` (256 characters is far above Linear's names); `linear.at` comes last
  (below).
  Linear's own labels, priority, estimate and cycle are not copied: the board has no use for them
  yet, and copies go stale.
- **The discussion so far**: the import reads the issue's comments too, and posts them as one event,
  `◇ 4 comments in Linear before import`, folded (oldest first, cut to fit with `…` and the link),
  keyed `linear:<board issue ID>:<Linear UUID>:before` (as built: the UUID too, so an issue tied to another Linear issue by hand gets that one's comments). Only then is `linear.at` set, to the newest time the
  import read (the issue's `updatedAt`, the newest comment's `createdAt`), so the look starts from
  there and posts nothing the import already brought.
- **Every event key names the board issue** (`linear:<board issue ID>:…`), not only Linear's IDs:
  the board refuses a key already used in another thread (`duplicate_id`, final), and a follow-up of
  a closed import is another thread about the same Linear issue.
- **Twice**: an open issue already labelled `linear.id=<uuid>` is shown, not made again (the command
  prints its key; the screen opens it). A Done or canceled one: the import asks, and a yes makes a
  follow-up linked to it (`follows=`), since a board issue can't reopen.
- **Restart safety**: the board write is one `createIssue` with an idempotency key
  `linear:<uuid>`, so a crash between reading Linear and labelling can't make two. An issue with
  `linear.id` and no `linear.at` is an import that stopped before its comments: importing it again
  finishes it (the comments' event, keyed, then `linear.at`) as well as showing it, and the look
  does the same for any such issue it finds, so the earlier discussion isn't skipped. A follow-up's key is its own, `linear:<uuid>:after:<the old
  issue's ID>`: the board keeps a key for good and hands back the post that first used it, so
  reusing the first key would return the closed issue (or fail as `duplicate_id` in another team).
- **The branch**: DEV-13111 also makes branch naming (DEV-12673's rule) take `linear.branch` when an
  issue has it, ahead of making `eng-482-<slug>`: without that the label would be stored and never
  read. A sub-issue keeps DEV-12673's rule: its own branch, started from its parent's and landing
  there.
- **Who does the read**: the command runs from the runner's checkout, so it reads Linear itself with
  the keychain key, as `issue` already talks to the board for Jacob. It is one of Jacob's commands:
  agents' briefs don't name it, as they don't name `move`, and the key only reads, so an agent that
  ran it anyway could at worst make a Backlog issue.

## 3. How a Linear issue maps to a board level

The brief: "the structure maps cleanly, but levels can differ (a Linear issue may be a project
here)". What the PR flow makes settles most of it: **one PR per board issue that lands on main**,
and a board sub-issue lands on its parent's branch, so its work is in the parent's PR.

| In Linear | On the board | Why |
| --- | --- | --- |
| an issue | **an issue** (the default) | It gets one branch and one PR, titled with its key, which is what Linear expects of an issue |
| an issue Jacob breaks down on the board | that issue as a **parent**, with board-only sub-issues (`C`) that carry no `linear=` | Their work lands on the parent's branch and goes out in one PR that closes ENG-482: the team sees one issue done, the breakdown stays his |
| a sub-issue, whose parent is on the board (`linear=` matches) | **a sub-issue** of that board issue, by itself at import | It lands on the parent's branch; the parent's PR body already says `Closes` each sub-issue's key (pr-stage, "Several issues, one PR") |
| a sub-issue, parent not on the board | **an issue** | Imported alone, it is a unit of work like any other; its Linear parent is named in the description |
| an issue with sub-issues | **an issue**; the import lists its sub-issues and asks whether to bring them as board sub-issues (`--with-subs`) | He may want only his part of a big one |
| an issue that's really a project here | **by hand**: make the board project (`kind=project`), import the issue under it, or import its sub-issues into it | Rare, and needs his judgment. No `linear=` on a project root: a project has no branch that lands, so nothing could close the key. The project's description can name it |
| a Linear project | **not imported**. The config can map a Linear project to a board project, so its issues land there | Linear projects are the team's planning; his board projects may cut across them |
| a team | the config's map, Linear team key → board team (and optionally project) | So `ENG-482` lands in the `web` team without a flag |
| blocked by / blocks | `needs`, **only at import and only between issues both on the board**; said in the thread, not kept in step afterwards | `needs` can't change once an issue is claimed, and Linear's relations change freely |
| a comment | an event in the thread (section 4), never a reply as if someone wrote it on the board | It is the team's voice, shown as such |
| status | not copied; the board's column is his and the runner's | Section 4 |

## 4. Which way things flow

**From Linear to the board.** While an imported issue is open (not Done or canceled), the runner
looks at it every 5 minutes, in one request:

- `issues(filter: { id: { in: [<linear.id>…] } }, first: 50)`, paged to the end, a filtered list, not aliased `issue(id:)` calls:
  `issue` is non-null in Linear's schema, so one issue that can't be read (deleted, or the key lost
  its team) would null the whole answer, and every import would look unreachable. Each with its
  `identifier`, `state { type name }`, `assignee`, and its newest **history** entries
  (`history(first: 10)`): Linear's record of each change, with an ID, `updatedAt`, the actor, and
  from/to of the state, assignee, title and team, and `updatedDescription`; when all ten are newer
  than `linear.at`, the next page too. History says *what*
  changed and from what, which a timestamp can't: no copy of the old values is kept on the board.
- `comments(filter: { issue: { id: { in: […] } }, createdAt: { gt: <oldest linear.at> } }, first: 50)`,
  paged to the end,
  asked directly rather than inferred from the issue's `updatedAt`, which Linear defines only as
  "meaningfully updated". (The comment filter on the issue is read from the schema; untried.)

Both lists page on `pageInfo.hasNextPage`: Linear returns 50 by default, and an unpaged list would
make the 51st import look missing and skip comments past the 50th. Only an answer read to its last
page counts: an issue is missing only when every page came back without it, and `linear.at` moves
only after every page's events are posted. A look that fails part way moves nothing.

What's newer than the issue's `linear.at` (a history entry's `updatedAt`, a comment's `createdAt`) is
new. Each change is reported once, as an event in the thread (`kind=linear`), keyed by Linear's own
ID and what it says, under the board issue's: `linear:<issue>:comment:<id>`, and for history
`linear:<issue>:history:<entry id>:<field>:<new value>`, the new value being the `to` state's or
assignee's ID, a short hash of the new title or team, or, for the description (whose text the entry
doesn't hold), the entry's `updatedAt` (as built: `linear:<issue>:description:<a short hash of the
current description>`, which the look reads, once a look: a title change in the same entry moves its
`updatedAt`; review 4). History groups nearby changes into one entry and the entry
grows, so a second title, state or description change in the same entry has a key of its own and
posts, while a field already posted keeps its key and doesn't post again. Then `linear.at` moves to
the newest time read.

| Linear says | The board does |
| --- | --- |
| a new comment (not by Jacob) | `◇ sam commented in Linear`, the comment folded under it. **Not sent to the agent**: Jacob writes to the agent if it matters (the same rule as teammates' PR feedback, "only his go sends work"). Not a Needs-you row by itself: comments are frequent and mostly not for him. |
| a history entry moving it to a canceled state (or a duplicate) | the event, and a question for him (below): `ENG-482 was canceled in Linear (by sam): cancel DEV-31?`; yes cancels with that reason. Nothing moves by itself: an agent may be mid-work |
| one moving it to a completed state, while the board issue isn't Done (someone else's PR merged, or it was closed by hand) | the event and a question: `ENG-482 is done in Linear: Done here?`. A PR the board tracks finishing it is pr-stage's own path, not this |
| one moving the assignee from Jacob to someone else | the event and a question: `ENG-482 is now sam's: carry on?`; he decides whether his agent carries on. Moved back to him before he answered: the question goes |
| the title changed, or `updatedDescription` | an event (the new title, or the current description, folded); the board issue's own title isn't rewritten (he may have renamed it) |
| moved to another team | an event, and `linear=` follows the new identifier (ENG-482 becomes WEB-77), so a PR not yet opened names it; the look keeps asking by `linear.id`. A branch already named after the old key keeps it; whether Linear still links the old key isn't checked (untried) |
| moved to another project | nothing |
| the issue is **missing from the answer** (deleted, archived, or the key can't see its team any more) | one event, `ENG-482 can't be read in Linear any more`, keyed `linear:<issue>:missing`, and the label `linear.gone=yes`: the look stops asking for it. Removing the label (`issue edit --linear` again) starts it again. The other issues are read as usual |

**The questions are labels, so they survive a restart.** A change that needs his answer sets
`linear.ask=canceled|done|reassigned` and `linear.ask.at` on the issue, written after its event and
before `linear.at` moves past the entry, so a runner stopped in between asks again rather than not
at all (the event's key stops a second post). Needs you shows a row for every issue with
`linear.ask` in an open column, **Backlog included** (today `needsYou`, `src/model.ts`, skips
Backlog, and Backlog is where imports wait: a Linear issue canceled before work starts would
otherwise never show).

**Answering.** `y` is taken: on an issue, a Needs-you row included, it copies the key and title. So
`enter` on a Linear question's row opens the yes/no the screen already has (`y` yes, any other key
no) rather than the thread, which is a key further (`enter` again, or the issue's own keys from
there). Yes does what it asks (cancel with the reason, Done, or for reassigned simply keeps the
agent going) and clears the label; no clears it and nothing else. Either way the entry is behind
`linear.at`, so the question isn't asked again.

**A question that's no longer true goes.** Each look checks every open `linear.ask` against the
issue's current `state` and assignee, which it reads anyway: canceled, then reopened before he
answered; done, then reopened; reassigned, then back to him: the label is cleared, with an event
saying why (`ENG-482 is open again in Linear: question withdrawn`). A later change of the
same kind (canceled again after a reopen) is a new entry and asks anew. A board issue that is Done
or canceled has no question: the label is cleared with the rest at clear-up.

The look stops when the board issue is Done or canceled. A Linear that can't be reached (offline,
key revoked) is said once in the heartbeat (`Linear unreachable: key revoked?`) and the look
carries on without it, as GitHub's SSO lapse does: never a loop of retries.

**From the board to Linear: nothing.** Proposed, his to overrule:

- **Status**: Linear's GitHub integration already moves the team's issue from the PR (the key in its
  title and branch: draft opened, opened, merged → Done, by the team's own rules). That is "Linear
  sees only the team's meaning" from the brief, with no code here. The one gap: while the agent works
  and before the draft PR, Linear shows Todo. If that matters at work, a later, separate step can
  move it to the team's started state when the agent starts (a key with "Create and update issues",
  one write per issue). Not filed.
- **Comments**: never. A comment is the team reading the board's words; Jacob comments himself.
- **Sub-issues, new issues, labels**: never. Board-only breakdowns stay board-only.

**What stays private.** Everything of the board: its keys, its threads, its sub-issues that came
from no Linear issue, agents' replies, reviews, his to-dos. Since nothing is written to Linear, the
only way out is the PR, and pr-stage's leak check covers that. If writes are ever added, they get
the same check (no `DEV-…`, no board name or address) before every call. The other way round, the
board may hold anything from Linear: it is his machine and his board (the work board is local to
the work laptop, pr-stage section 6).

## 5. The data model

| Label / reply | Holds |
| --- | --- |
| `linear=ENG-482` | the Linear issue's identifier (as pr-stage has it): the branch, the PR's title, `Closes`, linking a human's PR. Follows a team move |
| `linear.id=<uuid>` | Linear's ID for it, which never changes: what the look and a second import ask by, and the idempotency keys |
| `linear.branch=<name>` | Linear's suggested branch name at import, which branch naming takes ahead of its own (DEV-13111); never refreshed (the branch is named once, when the agent starts) |
| `linear.at=<time>` | the newest history entry or comment the board has: what's newer is new. Set last at import (none: an import to finish); moved after the events it covers, every page read |
| `linear.ask=canceled\|done\|reassigned`, `linear.ask.at` | a question waiting for Jacob (a Needs-you row, in any open column, Backlog included); cleared by his answer, or by the look once Linear no longer says it |
| `linear.asked=<hashes>`, `linear.ask.key`, `linear.ask.next` | as built (review 4, DEV-13125 review 1): the questions the look has asked, a short hash of each one's event key, so an answered entry that grows isn't asked about again (a withdrawn one's is forgotten); the open one's; and those waiting behind it, canceled before done before reassigned |
| `linear.gone=yes` | the look couldn't find it; it stops asking until the label goes |
| reply `kind=linear` | an event: the comments before import, a comment, a state, assignee, title, description or team change, missing; keyed under the board issue's ID by Linear's ID, the field and its new value (`linear:<issue>:history:<id>:state:<state id>`), so a restart posts nothing twice and a follow-up's keys don't collide with its old issue's |

No file, no cache on disk, no copy of Linear's old values: a restarted runner reads `linear.at`,
Linear's history says what changed since, and the keys stop anything posting twice.

**Config** (`~/.config/board-screen/config.json`, per machine):

```json
"linear": {
  "teams": { "ENG": { "team": "web", "project": "checkout" } },
  "projects": { "Payments v2": "payments" }
}
```

No `linear` key, no Linear: the command says how to set it up, and the look doesn't run. The API
key isn't in the config: it is in the macOS keychain (`security add-generic-password -s
board-screen-linear -a <workspace> -w`), read when needed, as `gh` keeps its token there. Under
test, `test/preload.ts` points the keychain read at a variable and the API at nothing, so a stray
call fails (the test isolation rules).

## 6. Where it lives

- `src/linear.ts`: the API, behind deps the runner and `issue` take (`RunnerDeps.linear`, as
  `github`), faked in tests: `issue(key)` (with its comments), `look(ids, since)` (the filtered
  list with history, and the comments since), parsing Linear's JSON into the
  repo's own types. Reads only.
- a pure module (`src/linear-import.ts`): a Linear issue to a board issue's title, body and labels,
  the team and project from the config, sub-issue or not; and the look's changes to events and
  Needs-you rows. Tested with plain values.
- `Actions.importLinear` (`src/actions.ts`), which `issue linear` and the screen's `I` both call.
- `src/runner/linear.ts`: the look, every 5 minutes, posting events.
- `src/labels.ts`: `LINEAR`, `LINEAR_ID`, `LINEAR_BRANCH`, `LINEAR_AT`, `LINEAR_ASK`, `LINEAR_ASK_AT`,
  `LINEAR_GONE`, the `linear` kind; `needsYou` (`src/model.ts`) a row for `linear.ask`; `docs/board.md`'s
  table; a `docs/linear.md` once built.

## Decided

Nothing yet. Proposed here, Jacob's to overrule:

| # | Question | Proposed |
| --- | --- | --- |
| 1 | How issues come on | One at a time, by his command or key; no sync. A Linear tab of his assigned issues later, if importing proves tedious |
| 2 | Through what | Linear's GraphQL API, a read-only personal key in the keychain; the MCP server's OAuth if work forbids members' keys; by hand otherwise |
| 3 | Where they land | Backlog, the team and project from a config map |
| 4 | Levels | A Linear issue is a board issue; a sub-issue under an imported parent is a board sub-issue; projects and anything bigger by hand |
| 5 | Linear to the board | Comments and changes as events while the issue is open; canceled, done and reassigned as Needs-you rows; nothing moves and nothing reaches the agent without his go |
| 6 | The board to Linear | Nothing. Linear's GitHub integration moves the team's issue from the PR |

## The build

Filed as Backlog issues in board-screen, each small enough for one agent; what each waits on in
brackets.

| Issue | What | Waits on |
| --- | --- | --- |
| DEV-13108 | Linear access: `src/linear.ts` over the GraphQL API, the key from the keychain, the `linear` config, faked in tests | — |
| DEV-13111 | Import one Linear issue: `issue linear <key\|url>`, `Actions.importLinear`, the labels, the comments so far, Backlog, the team map, twice shows the old one, a follow-up's own key, sub-issue under an imported parent; branch naming takes `linear.branch` | DEV-13108, DEV-12673 |
| DEV-13114 | The screen's `I`: import from a key or pasted link | DEV-13111 |
| DEV-13125 | The look: the filtered list with history, and comments since; changes as events keyed by Linear's IDs; canceled, done, reassigned as `linear.ask` questions in Needs you, Backlog included; a missing issue | DEV-13111 |

DEV-12673 (branch names, in progress) builds `eng-482-<slug>`; reading `linear.branch` ahead of it
is DEV-13111's, which waits on DEV-12673 so it changes the naming that issue makes rather than
racing it.

Later, not filed: the Linear tab; moving the team's issue to started when the agent starts; the MCP
fallback, if work forbids API keys (filed once Jacob has checked).

The board-design brief, in the dotfiles, needs Jacob's decisions recorded once he makes them (its
"Linear sync", Open 4 and the model table); this repo doesn't edit it.
