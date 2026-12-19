# The daily log

What Jacob is working on, what got done and what was decided, including what never reaches an
issue ("we agreed to drop X", "Sam needs this by Friday"). It is the knowledge base's stream: the
`board-design` brief's "The daily log" says what it is for and what is planned on top of it.

## On the board

One thread a day in the log channel, which is the config's `log.channel` (`log` unless it says; never
a team's channel, since the log's threads aren't issues):

| Thing | Is |
| --- | --- |
| a day | a thread labelled `kind=log`, `day=2026-12-15`, its text `Log · Tuesday 15 December 2026`. Whoever logs the day's first entry starts it, posted with the key `log-<day>`, so two writers at once make one. If that thread was deleted, the next entry starts a fresh one, keyed `log-<day>-after-<deleted id>` (DEV-12668) |
| an entry | a reply in its day's thread labelled `entry=note\|meeting\|decision\|done\|summary`, and `project=<slug>` when it belongs to one; `author=<profile>` when an agent wrote it |

A day is Jacob's local day, so a note at 00:30 goes in the new day's thread. His words are never
rewritten: nothing edits an entry.

The screen and the runner hold only the teams' channels, so the log is asked of the board when it is
needed (`Store.logDay`, `logEntry`, `logEntries`), never followed by the live feed.

## What the runner logs

`done` entries are made from the day's board events, so no agent reports in the log what the board
already knows (`src/runner/log-entries.ts`, DEV-12637). The runner posts them, labelled `entry=done`,
`author=runner` and the issue's project:

| Event | Entry |
| --- | --- |
| an issue done: moved to Done by anyone, or landed | `DEV-12 Message field: done`, or for a landing `DEV-12 Message field: merged into main (3 commits)` (from the thread's note of it). Logged as the runner completes its task, once an issue |
| a hand-off (`issue ready`) | `DEV-12 Message field: ready for review: <the summary's first line>`. Not when it stays in Jacob's review with nothing new since he read it |

Each is posted with a key of its event (`log-done:<issue>`, `log-ready:<issue>:<turn>`), so a runner
that does the step again after a restart posts nothing twice. An entry only tells: one the board
doesn't take is the runner's error, and completing the task or the hand-off goes on. A runner whose
config has no `log` logs nothing (tests).

## What agents log

`issue log "…"` (DEV-12640) is an agent's way into the log: it has no board secret, so, like
`issue new`, it asks the runner, which posts the entry in today's thread. The brief tells every agent
about it, for what the board doesn't already say:

```sh
issue log "the old key stays: the board refuses a new one"     # a note
issue log --decision "dropped the peek line: nobody reads it"   # a decision, with its reason
issue log - < note.md                                           # from stdin
```

The entry is under its issue, as the runner's are (`DEV-12 Message field: <its text>`), labelled
`entry=note|decision`, `author=<the agent's profile>` (the reviewer's, from the reviewer's pane) and
the issue's `project`. Only those two kinds: `done` is the runner's, from the board's events,
`meeting` is Jacob's, and nothing writes a `summary` yet. An entry is at most 2,000 characters (the detail goes
in the issue's thread). It is posted with the key `log:<request>`, so a request replayed after a
restart is logged once. Agents only ever post: Jacob's entries are never edited. Asked outside an
agent's pane or worktree, it can't tell the issue and says so (`log` is Jacob's).

## `n`, in the screen

`n` from any view opens a field for an entry in today's log; the project on screen goes with it
([screen.md](screen.md#todays-log)).

## `log`, from any shell

```sh
log "started on the export"                 # a note in today's log
log --decision -p board-screen "drop the peek line"
log "/meeting with Sam: he needs it Friday"  # a first word /meeting, /decision, /done… says the kind
log --done - < summary.md                    # from stdin
log                                          # write it in $EDITOR (left empty, nothing is logged)
log --show [2026-12-14]                      # a day's log as Markdown
log --export [2026-12-14]                    # write a day's Markdown to the export folder now
```

`bin/log` (`src/log-main.ts`) posts as Jacob, straight to the board: it runs through `bin/board-screen`,
which finds the board and his secret as `vb-as` does, so it needs no runner. It is Jacob's command,
not the agents' (they have no board secret; `issue log` is theirs). To have it in every shell, link it
onto the PATH (`ln -s ~/Dev/board-screen/bin/log ~/.bin/log`, in the dotfiles).

## The export

A day of the log as Markdown, one file a day in the config's `log.export` folder (e.g.
`~/Notes/log/2026-12-15.md`), committed in its git repo: the board has no text search and a message
holds 10,000 characters, so the export gives `grep` and a copy off the board.

```markdown
# Tuesday 15 December 2026

- 09:12 note: started on the export
- 11:40 meeting: with Sam: he needs it Friday
- 14:05 decision (board-screen): drop the peek line
```

One line per entry, so `grep decision ~/Notes/log/*` finds it with its day in the file's name; a long
entry's further lines are indented under it. Deleted entries are left out, and a day with nothing
logged has no file: when a day's entries were all deleted, its file is removed and that committed.

**Nightly**, the runner exports it (`src/runner/log-export.ts`): its first look of each day writes the
week before (yesterday back to seven days ago), so an entry added to a past day late, or a night the
runner was down, still reaches the files. Today's day waits for tomorrow; `log --export` writes it
now. A failed export is the runner's error (the screen's top line) and is tried again an hour later.
A runner doesn't export in its first three minutes, so a new version's trial, which fails on any
error, never fails for a fault of the machine's (a folder it can't write, no git identity).

It is one way: the file is written again from the board whenever its day changed there, so an edit
to the file is overwritten. The folder is made, and made a git repo (`git init`) when it isn't in one;
only the day's own file is committed (`log: 2026-12-15`), whatever else is staged there.

## Config

```json
{ "log": { "channel": "log", "export": "~/Notes/log" } }
```

Both are optional: the channel is `log` unless it says, and with no `export` nothing is exported.

## Not built yet

From the brief, still to come: an evening
`summary` (and Home showing its first line), keepers promoting
decisions to their projects' threads.
