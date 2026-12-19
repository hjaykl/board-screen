# Changelog

The versions the work laptop runs. `main` moves many times a day. A tag is a version Jacob chose,
and the laptop moves to one only when he moves it ([docs/work.md](docs/work.md#the-version-it-runs)).

## Unreleased

**A failed start is tried again, then says why.** An agent that doesn't start is tried once more by
itself. When that fails too, its card, its thread and a row in Needs you say why, in words (`✕ no
start: npm error …`, the last line of the setup's log). `A` on it, or a move to Todo,
starts it again. An agent whose process has exited is in Needs you as soon as its card says it
stopped: for up to two minutes Home said "nothing needs you · 1 agent at work".

**Sub-issues nested or flat.** `zi` on a board shows sub-issues flat: each one a card in the column
its own status puts it in, naming its parent (`↳ lead & keeper`), the parent one card that sums them
up (`3/7 · 1 in review · 1 stuck`). Selecting any card of a tree marks the whole tree in every column
and dims the rest. `P` follows one parent's work across the board (the filter row has a parent field
too). Nested stays the default, and each board view keeps its own choice across restarts.

**Approve now, open the PR later.** A project (or a repo's `settings`) with `pr.open=manual` parks an
approved issue instead of opening its pull request: its branch is kept, committed, with its worktree,
nothing is pushed, and its agent's tab closes. It waits at the top of Done (`⏸ parked · branch · 3d`),
out of Needs you, and its Linear issue stays where it is, since Linear follows the PR. `O` on it (or
`issue pr DEV-n …` for several) opens the PR: its agent comes back to write the description, then
the branch is rebased onto the latest main, tested and checked for the board before the draft opens;
a conflict goes to the agent first. `pr.open=auto`, the default, opens it at once as before. Done
cards now say where their work went: `◇ merged #14`, or `● main (not pushed)` in a project that
doesn't push. The filter has a `state` field whose `parked` lists every parked issue.

**The screen reopens where you left it.** `cmd+j` opens on the view the screen closed on (the
project's board, the thread), with the same issue selected and the same filter and
search. Home only the first time, or when that view no longer exists.

**An agent is told when what it waits on lands.** Once every issue an In Progress issue needs has landed,
its agent gets a short message to rebase and carry on, once, however its last turn ended: before, one that
said it was waiting in answer to you was never told. If something is typed in the agent's input box, the
message waits for that to clear, and after 5 minutes the issue's row in Needs you says so.

**The runner rides out a board outage.** When the board can't be reached, the runner keeps trying, up
to a minute apart, for ever, and carries on by itself when it answers; it used to crash three times and
stay down until `gr`. Hand-offs and approvals asked for meanwhile wait instead of failing. An outage of
more than 3 minutes is on the screen while it lasts, and once it's over there too.

**Test runs queue in every repo.** A test command an agent runs (jest, vitest, playwright, pytest, go
test, cargo test, bun test, tsc, `npm test` and its like) waits for one of the machine's test slots, and
gets a worker cap when it sets none: the cores divided by the slots. Nothing is added to the repo: the
board starts Claude Code with a settings file of its own (`--settings`) and pi with an extension (`-e`).
Agents may run these test commands without being asked; your deny and ask rules still hold
([docs/config.md](docs/config.md#the-hook-any-repos-tests)). Agents already running get it when they
are next started or resurrected.

**Suggestions and Next are gone.** Home is Needs you and the projects: the Next block, with
its suggestions and its line about where things stand, is out, and so are `y` and `x` on a suggestion (`y`
copies an issue's key, as before) and `issue suggest`, `accept`, `drop` and
`suggestions`. The runner no longer suggests assigning ready issues, dropping a canceled need or closing a
finished parent. An issue that waits on a canceled one is no longer a row in Needs you. Suggestions already on the
board stay there, ignored
([the plan](docs/proposals/v2.md)).

**The lead is gone.** `L` and its view, `issue lead`, `issue focus` and the focus note, and the lead's
morning brief with its line at the top of Home are out. A `lead` setting in the config is
ignored: take it out when you like. The lead's thread stays on the board, unread
([the plan](docs/proposals/v2.md)).

**The keeper and the morning are gone.** Nothing writes a project's update any more, after its issues land or
each morning; `u` on a project and `issue keeper` are out. Home and a project's view still show the latest
reply in the project's thread, so the keeper's last update stays there until another reply is posted, and
says `stale` once it is a day old and issues have landed since. `keeper` and `morning` in the config are
ignored: take them out when you like. What past keeper runs cost is no longer counted in Home's month or
`issue cost` ([the plan](docs/proposals/v2.md)).

**To-dos are gone.** `t`, `T`, `x` on Home and the "Your to-dos" list are out, and so are a to-do's date
and the note that finishing one sent to the agents. A thing only you can do is an issue with no agent:
nothing starts it, an issue that waits on it says so (`B`, `issue needs`), and moving it to Done frees what
waits. Your old to-dos are now such issues: an open one is in Todo on the board. Needs you no longer says
that an issue waits on something only you can do; v2's Needs you will ([the plan](docs/proposals/v2.md)).

**The daily log is gone.** `n`, `bin/log`, `issue log`, the runner's entries for hand-offs and landings and
the nightly export to Markdown are out, and agents are no longer told to log. The days already logged stay
in the log channel and in the export's folder. `log` in the config is ignored: take it out when you like
([the plan](docs/proposals/v2.md)).

**Updating:** nothing; add `"pr.open": "manual"` to a repo's `settings`, or `pr.open=manual` to a
project's root, to use it.

**Rolling back:** take `pr.open` out of any repo's `settings` first: an older version refuses a config
with a key it doesn't know. Parked issues (label `parked`) then show as In Review, waiting for your
review: approve each again to open its PR.

## v1.0.0: 2026-12-16

The first version for work.

**The board.** You plan work as in Linear: projects in each team's channel, issues and sub-issues,
blockers, a kanban, and a thread for each issue. Home shows what needs you, your to-dos and your
projects. Everything is on the screen (`cmd+j`) and in `bin/issue` from any shell. The board is the
only state: the screen and the runner read and write it, and keep no copy of their own.

**Agents and reviews.** Assign a profile (Claude Code or pi, any model) and move the issue to Todo.
The runner starts an agent in its own worktree and Rex tab, briefed with the thread, and posts its
replies there. When it hands off, a second agent reviews the diff and sends findings back for up to
the project's `review.rounds`. Then the issue comes to you: read it in Hunk (`gd`), ask (`i`), send it
back (`x`) or approve (`a`). A stuck or stopped agent is flagged, a Done issue's agent comes back when
you write to it, the keeper writes each project's update, and the daily log keeps what was decided.
The runner survives a crash, a restart and a laptop lid: after a sleep, the stuck clocks start again
from the waking, and `keepAwake` holds the Mac awake while agents work.

**The pull-request stage.** With `prs=on`, approving doesn't land on `main`. The worker writes the
description, the runner rebases onto `origin/main`, runs the tests and the leak check, and pushes a
draft PR. Approve again to mark it ready. Teammates' comments go to the worker for its view, then to
you, and only your go sends it work. Open PRs have their own tab.

**Linear.** `I` (or `issue linear <link>`) brings a Linear issue in, with its text, comments,
sub-issues and branch name. The runner then follows it: a change in Linear shows in the thread, and an
issue that Linear takes from you asks what to do.

**Milestones.** A project's milestones come in order with their progress, and the runner starts the
current one's issues first. `issue milestone linear <project>` brings a Linear project's milestones,
and an imported issue sits in its Linear milestone and follows when Linear moves it.

**Per-repo settings.** A repo's entry in the config gives every project on it the repo's settings
(`test`, `prs`, `review.rounds`, …) and caps the agents across them. An issue with no project gets its
repo's settings. A label on a project overrides the repo's for that project.

**Cost.** What each issue's agents spent, in tokens and an estimated price from their transcripts, is
in its thread's header and its landing's line, the month's total is on Home, and `issue cost` gives
it per issue, day or month. Replies with no usage recorded are shown beside the figure, not guessed.

**The work setup.** `bin/board-setup` gives the laptop a board server of its own. docs/work.md is the
checklist, tried in a dress rehearsal: the API key with its $300 limit, Copilot for pi, GitHub SSO,
the config that keeps the bill down, and the first day. Nothing the team sees names the board.

Updating to it: it is the first tag, so install it as docs/work.md says. Rolling back: there is no
earlier version.

## Later versions

Tag by hand, on `main`, when there is something the work laptop should have: a fix for a fault
you've seen there, or something new you'll use at work. A landing alone is no reason to tag. Tag
after the tests pass on that commit (`npm test -- --force`, `npm run check`), then push the tag:

```sh
git tag -a v1.1.0 -m "v1.1.0" main
git push origin v1.1.0
```

The number: the last part (v1.0.1) for fixes alone; the middle (v1.1.0) when there's something new
to do; the first (v2.0.0) when moving to it needs more than docs/work.md's update steps (a config
change, the board's data changed). Then add the entry to the top of this file, in the same commit
as nothing else, before tagging, so the tag carries its own notes. An entry has:

- what you can do now that you couldn't, or what's fixed, in a few short paragraphs, by what you do,
  not by issue;
- **Updating:** anything beyond docs/work.md's steps: a config key to add, a dotfiles change it
  needs, the board server's restart;
- **Rolling back:** what this version leaves that the previous one wouldn't understand, and what to
  do about it. The places to look, from `git diff <previous tag> <this tag>`: a repo `settings` key
  (an older version refuses a config with a key it doesn't know, so the runner won't start until
  it's taken out); a new `@vercel/board` version in `package.json` (it may change the board's
  database, which an older one may not read: restore the backup); a label or reply kind whose
  meaning changed (one that's only new is ignored by an older version); a state file whose format
  changed. If there's none, say "nothing".
