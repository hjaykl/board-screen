# The daily log

What Jacob is working on, what got done and what was decided, including what never reaches an
issue ("we agreed to drop X", "Sam needs this by Friday"). It is the knowledge base's stream: the
`board-design` brief's "The daily log" says what it is for and what is planned on top of it.

## On the board

One thread a day in the log channel, which is the config's `log.channel` (`log` unless it says; never
a team's channel, since the log's threads aren't issues):

| Thing | Is |
| --- | --- |
| a day | a thread labelled `kind=log`, `day=2026-12-15`, its text `Log · Tuesday 15 December 2026`. Whoever logs the day's first entry starts it, posted with the key `log-<day>`, so two writers at once make one |
| an entry | a reply in its day's thread labelled `entry=note\|meeting\|decision\|done\|summary`, and `project=<slug>` when it belongs to one; `author=<profile>` when an agent wrote it |

A day is Jacob's local day, so a note at 00:30 goes in the new day's thread. His words are never
rewritten: nothing edits an entry.

The screen and the runner hold only the teams' channels, so the log is asked of the board when it is
needed (`Store.logDay`, `logEntry`, `logEntries`), never followed by the live feed.

## Config

```json
{ "log": { "channel": "log", "export": "~/Notes/log" } }
```

Both are optional: the channel is `log` unless it says.

## Not built yet

From the brief, still to come: `done` entries made from the day's board events, the lead's evening
`summary` (and Home showing its first line), agents posting their own entries, keepers promoting
decisions to their projects' threads.
