# Proposal: the lead, the keeper and suggestions (DEV-16593)

Status: **agreed** (2026-12-16, [Jacob's answers](#jacobs-answers)), not built. What he didn't decide is
decided here for him to overrule ([Decided](#decided)). The build is the sub-issues of DEV-16591
([The steps](#the-steps)), after v1's tag.
Built since, and then suggestions, Next, the counted rules and the keeper's look at the backlog were taken
out again (DEV-18141, [v2.md](v2.md)), the lead after them (DEV-18143), the keeper and its morning next
(DEV-18145), and to-dos and the daily log last (DEV-18147). Nothing below runs: it is history.

**In one paragraph.** A suggestion becomes one thing on the board, whoever makes it: a small task, like
a to-do, that names one change, or a few that belong together, and why. Home shows at most three under
**Next**, which also says so when there is nothing to do, or what to wait for. `y` makes the change,
through the same code as Jacob's own key; `x` drops it, and the board itself keeps a dropped one from
coming back. The keeper and the lead can only file suggestions, and the runner checks each one.
What can be counted is counted by the runner, with no model. The keeper gets a morning look at the
backlog, where the real mess turned out to be. The lead is a short, fresh run that weighs everything
against a focus note Jacob writes. It answers when asked, and once each morning. The morning goes by the
runner's own clock, not `vb schedule`, which stops for good when a local board restarts.

## What I read and measured

### The keeper's runs so far

Every keeper transcript on this machine: 18 runs, from 15 Dec 17:33 to 16 Dec 19:35 UTC, all for
board-screen.

| A run | Average |
| --- | --- |
| calls to the model | 4 |
| tokens written to the cache | 52,900 |
| tokens read from the cache | 178,800 |
| tokens written by the model | 2,300 |
| time | 18 to 44 seconds |

- **It runs on Fable.** The config names no `keeper`, so it falls back to the reviewer's profile.
  `docs/work.md` (DEV-12732) puts a run at about $1 at list price. Claude Max doesn't bill that, but it
  counts towards its limits.
- **The brief isn't the cost.** The first call already holds about 43,000 tokens, and the keeper's brief
  is about 7,400 characters of that, roughly 2,000 tokens. The rest is Claude Code starting up: its
  tools, the skills, the MCP servers, the instructions. So **the number of runs and the model decide the
  cost**, and a few thousand more tokens of brief hardly show.
- **A busy day is about 12 runs.** 16 Dec had 12 by 19:35.
- **Its lines are good.** At 18:35 it wrote "the project is idle until you move something from Backlog to
  Todo". That is the gap the lead fills: 60 issues in Backlog and nothing to say which one.

### `vb schedule` doesn't survive a restart

DEV-14017 left open what happens to a send that was due while the server was down. I tried it on a
scratch board (`local()`, the pieces the lab's board and `bin/board-server` are made of):

| Tried | Result |
| --- | --- |
| A send every minute, the process left up | Sent on time, twice in 75 seconds |
| One send once and one every minute, the process stopped before either was due and started again after it | **Neither was sent**, in the 90 seconds I watched after the restart. Both still said `pending`, with a `next` in the past |

The board's docs agree: on `local()` "a restart drops the sends that were pending"
(`docs/01-board/07-schedules.md`). So a morning run on a schedule would stop for good, silently, the
first time the board restarted, and the work laptop's board restarts with the laptop. Two more faults:

- A scheduled reply in a project's thread becomes its latest reply, which is what Home shows as the
  project's update.
- It repeats every 24 hours, not at 08:00, so it moves by an hour when the clocks change.

The runner has a better pattern already. The log's export runs at the first look of each day, so a night
it was down is made up for (`src/runner/log-export.ts`).

### What counting can find, and what it can't

The board as it was at 20:30 UTC on 16 Dec: 278 issues, 60 in Backlog, 16 in Todo, In Progress or In
Review.

| Check | Found | Who shows it today |
| --- | --- | --- |
| In Progress with no agent, or stopped | 0 | Needs you already (DEV-624) |
| A question or review that has waited long | 0 | Needs you already: oldest first, with its age |
| A pull request waiting | 0 | Needs you, or the PRs tab (DEV-12691, DEV-12729) |
| Waits on a canceled issue | 0 | nobody; it would wait for ever |
| In Todo, nothing in its way, nobody on it | 1, and wrong: DEV-16591 is a parent with no agent of its own | only `issue next` |
| A parent whose sub-issues are all done but is open itself | 0 | nobody; what waits on it stays blocked |
| No project, or no repo | 0 | nobody |
| A parent label on a done issue | 0 | nobody |
| **In Backlog, but already built or filed twice** | **at least 4 of 60** | nobody |

The four, found by reading titles and then the ones I suspected:

- **DEV-137:** the log's `done` entries, built by DEV-12637.
- **DEV-170:** finishing a to-do tells the waiting agent, built in DEV-160.
- **DEV-16771:** what an issue costs, which is DEV-16807.
- **DEV-16762:** an approved issue with no project, which DEV-16777 covers.

Three things follow:

1. **Most of the hygiene the brief planned is counted already.** It was written before stuck agents, the
   PR poll and DEV-14988. What is left to count is three rules.
2. **The real mess is in the backlog, and only reading finds it.** That is worth a model's turn, once a
   day, not every hour.
3. **There is no bookkeeping to fix.** `issue new` copies the project and repo, so nothing lacks them.

### What in the code matters here

- **A project's latest reply is its update** (`Store.keepReply`, `toProject`). Only milestones are left
  out. Anything else posted in a project's thread takes the update's place on Home, so suggestions can't
  live there. The same goes for DEV-139's decisions.
- **A key hands back what it first made, for good, even when it was canceled or deleted**
  (`Store.createIssue`). That is what can keep a dropped suggestion dropped.
- **The keeper's limits are only words.** Any agent's pane can run `issue move`, `assign` or `cancel` as
  Jacob, because `bin/issue` finds his credentials. Nothing stops the keeper but its brief.
- **`Actions` already has each change as a method** that the key and the `issue` command share. Accepting
  a suggestion can be a third caller.
- **There is a "lead" already:** the Claude Code session in Jacob's Rex tab that messages workers with
  `[lead]`. The board's lead is a different thing and never messages a worker. Nothing here changes the
  `[lead]` rules.

## A suggestion

**A suggestion is a task in a team's channel, labelled `kind=suggestion`**, as a to-do is one labelled
`kind=todo`. The store already holds every task and follows it live, so nothing new is loaded.

| Label | Holds |
| --- | --- |
| `by` | who made it: `runner`, `keeper` or `lead` |
| `part.1`, `part.2`, … | the changes it makes, one a label: the act, the issue and the value (`move 14490 todo opus`) |
| `project` | the project it is about; none when its parts are in more than one |
| `ended` | how it ended: `accepted`, `dropped` or `withdrawn`; none while it is open |

A part has a label of its own because a label holds at most 256 characters. Accepted, the suggestion's
task completes. Dropped or withdrawn, it is canceled.

**Code writes the first line, from the parts; the agent writes only why.** So the line Jacob says yes to
can't say one thing while `y` does another.

**The acts are a closed list, each one a method `Actions` has today:**

| Act | What `y` does | The key it equals |
| --- | --- | --- |
| `assign` | assigns the profile; in Todo the runner then starts it | `A` |
| `cancel` | cancels the issue, with the reason | `issue cancel` |
| `milestone` | puts it in the milestone | `M` |
| `move` | moves it, and assigns a profile when it goes to Todo with nobody on it | `<` `>`, with `A` |
| `needs` | adds or drops what it waits on | `B` |
| `new` | files an issue in Backlog | `c` |
| `todo` | makes a to-do for Jacob (DEV-172) | `t` |

### Several changes in one

A suggestion has one to eight parts: "start DEV-a, DEV-b and DEV-c together (they touch different code)",
or "assign these four to opus and move them to Todo". It is one row, with one `y` and one `x`. `new` and
`todo` stand alone.

**Every part is checked as a suggestion of its own would be,** by one pure rule, used when it is filed,
on each look, when it is drawn and again when Jacob presses `y`. For each part the rule says: do it,
already done, or refused and why. Then:

- **All fine:** all of it.
- **One refused, the rest safe without it:** the rest, and it says which was left out and why.
- **One refused, the rest not safe without it:** none of it, and it says why.

**Safe means that no part still to do is tied to the refused one.** Two parts are tied when:

- they change the same issue (assign it, then move it to Todo)
- one's issue waits on the other's, or would by a `needs` part
- one names the other's issue as the reason it is canceled
- whoever filed it said all or none (`issue suggest --together`)

A part that is already done is not a refusal.

**`y` checks every part before it changes anything.** Then it goes issue by issue, and within one issue
in this order: needs, milestone, assign, move. A move to Todo is last because the runner may start the
issue the next second. If the board refuses one halfway, the same rule decides whether the rest goes on.
What was already changed isn't undone: the bottom line and a reply on the suggestion say what was done
and what wasn't. If the screen stops halfway, the suggestion stays open with the parts that are left.

**A judgment to wait is one of these too.** When the lead thinks DEV-y should follow DEV-x because they
change the same code, it suggests "Start DEV-y once DEV-x lands": add the need, then move it to Todo.
Jacob says yes now, and the runner starts it at the right time.

### `y`, `x` and staying dropped

- **`y` does it at once**, as `a` merges at once. Where the key would ask first (a move to Done with
  commits not on main), `y` asks the same.
- **The change comes first, then the suggestion ends.** If the screen stops in between, the runner sees
  that every part is already done and ends it as accepted. So it does when Jacob made the change with his
  own key. `new` and `todo` carry the suggestion's ID as their key, so they are made once.
- **`x` drops it, every part of it.** A part counts as dropped wherever it turns up next, alone or with
  others, so a dropped one can't come back inside a bundle. The runner tells the agent "Jacob dropped this
  on 17 Dec". The key is a hash of the parts, sorted (the board takes 200 characters at most), so the same
  one is never filed twice.
- **How long a drop holds:** for good, except `assign` and `move` to Todo, where it holds for 7 days. "Not
  this one now" isn't "never". Those two count as one thing, starting that issue, whatever the profile:
  "assign opus" dropped today doesn't come back tomorrow as "assign claude".
- **One limit.** A `new` or `todo` has no issue to key on, so a reworded one could come back. The brief
  lists what he dropped lately and says not to ask again in other words. That part is trust.
- **It goes by itself when it stops being true.** On each look the runner checks each open suggestion with
  the rule that let it in: still in Backlog, still waits on that issue. One with a part refused and nothing
  left that may be done is withdrawn, which isn't a drop: it may come back if it is true again.

### Where it shows: Next

Home gets a block of its own between Needs you and Your to-dos (DEV-1095): at most three suggestions,
and always where things stand. Drawn with real issues and made-up reasons:

```
Needs you
 ● DEV-12732 The work machine: a setup checklist      review · ✓ reviewer    2h
     docs/work.md: the laptop in one sitting, each step with its command

Next  3 of 4
▌◇ Move DEV-100 The project keeper to Done                         runner    3m
     its sub-issues are all done
 ◇ Start DEV-14490, DEV-16768 and DEV-172 together                   lead    1h
     they touch different code, and there is room for three
 ◇ Cancel DEV-16771 What an issue's agents cost                    keeper    9h
     DEV-16807 is the same work and is in progress

j/k move · y do it · x drop · enter open · ? keys
```

- **A row for several changes names every issue in it,** on a second line when it must, never "and 2
  more". `enter` opens it into a line a part: the issue, its title and what happens to it, with any part
  that would be left out and why. `enter` on one of those opens the issue. `y` and `x` there still mean
  all of it.
- **Not in Needs you.** Needs you is what is stuck until he acts (DEV-14988 took out everything else),
  and its count is in the header of every view. Next is what he could do.
- **One exception.** An issue in Todo or later that waits on a canceled one is stuck, so that suggestion
  is a Needs-you row, with the same `y` and `x`.
- **Order:** the runner's, then the lead's, then the keeper's, oldest first in each. Accepting or
  dropping one brings up the next.

### Where things stand

**Next is never blank.** With no suggestions it has one dim line, the first of these that is true. They
are worked out from what the board already holds, with no agent's turn and nothing filed. The rule is a
module the screen and the runner share, since the lead's brief has the same line:

| When | The line |
| --- | --- |
| Something in Todo waits on work in flight | `Wait for DEV-x to land, then DEV-y and DEV-z start` |
| The same, and nobody is on DEV-y | `Wait for DEV-x to land, then start DEV-y` |
| What it waits on is Jacob's move | `DEV-x waits on you above; once it lands, DEV-y starts` |
| Something is ready, but there is no room | `Wait for room (3 of 3 agents at work), then DEV-y starts` |
| Nothing is running and nothing is ready, with a backlog | `Nothing is running: room for 3, 60 in Backlog · L asks the lead` |
| Anything else | `No suggested actions right now`, with `· 3 agents at work` when some are |

- With several to wait for, the one that lets the most start comes first, then the runner's start order.
  An issue that waits on two names both.
- **With one or two suggestions,** a line about waiting is shown under them too. With three there is no
  room for it.
- **What the rules can't see** is a reason to wait that isn't on the board, such as two issues that
  change the same code. That is the lead's, as a suggestion to start one after the other (above).

### Who may do what, and what enforces it

| | Writes | Enforced by |
| --- | --- | --- |
| The runner | a suggestion from a counted rule; withdraws any | code |
| The keeper | its project's update; suggestions about its own project | `issue suggest`, checked by the runner |
| The lead | its answer; suggestions about any project | the same |
| Jacob | everything else, `y` included | the screen or his shell |

- **`issue suggest` is a request to the runner**, as `issue new` is. The runner knows who asks from the
  pane (`keeper.block`, `lead.block`). It refuses an act not on the list, an issue that isn't there or is
  in another keeper's project, a change that is already true, one he dropped, one Needs you shows, and a
  fourth open suggestion from the same keeper or lead. The refusal goes back to the agent, which can
  correct it. With several parts, the answer says which were left out, or why none was filed. Several
  parts count as one of the three.
- **Jacob's own writing commands are refused from a keeper's or the lead's pane.** `issue` looks up
  `$REX_BLOCK` and says "you're the keeper: use `issue suggest`".
- **What this is worth.** It stops a mistake, not an attacker: these agents run as Jacob on his machine,
  and one that set out to could read his credentials. A real wall needs agents with a board login of
  their own (DEV-141).

## Counted, with no model

The runner files these itself, on its look, as `by=runner`:

1. **Ready, with nobody on it.** In Todo, nothing in its way, no assignee, and not a parent with open
   sub-issues. In start order, and only as many as there is room for. `y` assigns the default profile.
   All that are ready at one look are one suggestion, so they don't fill Next.
2. **Waits on a canceled issue.** One for each, as it is a Needs-you row. `y` drops that need. In Backlog
   it can wait, so only Todo and later.
3. **A parent whose sub-issues are all done but is open itself.** `y` moves it to Done. Not one whose own
   branch has commits that aren't on main: it still has to land.

Rule 3 doesn't settle DEV-12184, which asks Jacob whether a parent gets a branch of its own and lands, or
the runner moves it to Done by itself. It helps until he has chosen: with the second, the runner does it
and the rule goes; with the first, it is only for a parent whose branch has landed.

Not counted again, because Home has them: reviews, questions, stuck agents, pull requests, and how long
each has waited.

## The keeper

**After landings:** as it is.

**In the morning** (DEV-14017, DEV-14020): one run a project, whose brief also has the backlog (each
issue's key, title, age, where it came from and its first 200 characters, about 4,000 tokens for today's
60). It looks for what counting can't find: already built, filed twice, overtaken by something decided
since. It checks a suspect with `issue show` before suggesting, and files at most three. Several parts
are one suggestion only when they have one reason, such as three issues that one landing overtook. **A project
where nothing changed since its last morning run is skipped**, so a quiet project costs nothing.

**Its own writes: the update, and nothing else for now.** The brief lets it fix labels and links on its
own, and DEV-14026 is the narrow way to do that. There is nothing to fix today, so I'd leave it in
Backlog with its design:

- `issue fix DEV-n project=<slug>` or `repo=<name>`, through the runner, only where the label is
  **missing**, never to change one.
- Only a project the board has and a repo the config has, at most ten a run, each noted in the issue's
  thread.

## The lead

**One thread**, labelled `kind=lead`, in the first team's channel.

**Jacob's focus note is the text of that thread's first message.** It is on the board, so it is the same
from any machine and the web app could edit it later. `issue focus "board screen this week; lab only if
something breaks"` sets it, `issue focus` prints it, and `e` in the lead's view opens it in `$EDITOR`. At
most 500 characters. No agent's command can write it. `focus.at` holds when he last did, and after a week
the lead's view shows the age in his colour.

**`L`, from anywhere, opens the lead's view:** the focus note, the lead's answers, and the field.

```
Lead                                                         runner up 2h

Focus  board screen this week; lab only if something breaks         3d · e

lead · today 08:04
Start the machines work: it is the only thing your focus names that nobody
is on, and eleven issues wait on its first step.
v1's dress rehearsal can't begin until you review DEV-12732.

you · today 11:20
why not the to-dos first?

u what's next · i write · e focus · esc back
```

**A run is one short turn with a fresh context.** There is no session that slowly forgets. The runner
briefs it with:

- the focus note and its age
- for each project, the counts, the current milestone and the keeper's latest first line
- what Home shows now: Needs you and Next, so it doesn't repeat them
- backlog titles (4,500 characters today) and what is ready
- the last two days of the log: notes, meetings and decisions, not the `done` entries
- its own last three answers, and what he accepted or dropped in the last two weeks

That is about 6,000 tokens. It may read more with `issue show`. It runs when he presses `u`, when he
writes in the thread, and each morning.

**It must earn each message.** Its brief says: at most three suggestions and a few lines; nothing Home
already shows; what can run side by side goes in one suggestion, with why it can; what should wait is
suggested behind what it waits for; if you have nothing to add, say exactly "Nothing to add." The runner
then posts that to the thread and puts nothing on Home. How often he accepts its suggestions is the real
test, which is why `ended` is kept ([Did it work](#did-it-work)).

**Writing to it** (DEV-149) starts a run that has the thread's last messages. It answers there.

**The morning brief** (DEV-145) is the same run, started by the clock. Its first line is on Home, above
Needs you, until he opens the lead's view or the day ends: `Lead  Start the machines work: … · 2h · L`.

## The morning

**One schedule, on the runner's clock:**

1. At `morning` (config, default `08:00`, local time), or the first look after it, each project's keeper
   that has something new runs.
2. When every one of those has ended or been skipped, or 20 minutes after step 1 began, the lead runs, so
   it reads fresh updates. The 20 minutes count from that first look, not from 08:00, so a machine that
   wakes at 09:30 still lets the keepers go first. When it began is a label (`morning.at`).

- **Missed** because the machine slept or the runner was down: it runs at the first look after, the same
  day. A day that passed entirely is skipped, never made up.
- **Once a day:** the day is a label (`keeper.day`, `lead.day`), written before the run starts, so a
  restart doesn't run it twice. A project that is skipped gets its `keeper.day` too, so the lead can tell
  skipped from not yet.
- **A quiet day:** if nothing changed since the lead's last answer, it doesn't run. So weekends need no
  rule of their own.
- `"morning": false` turns it off.

## Cost

| Runs a day | Today | With this |
| --- | --- | --- |
| keeper, after landings | about 12 on a busy day, 0 on a quiet one | the same |
| keeper, morning | 0 | 1 for each project with something new (1 or 2) |
| lead, morning | 0 | 1 |
| lead, when asked | 0 | as often as he asks |

So **two or three more turns a day**, plus what he asks for. The model matters more than that:

- **Keeper on Sonnet** (the `keeper` profile, in the config since 2026-12-16). `docs/work.md` prices a
  review on Sonnet at about a quarter of Fable's, so the same 12 runs should cost about what 3 do now.
- **Lead on Opus** (the `lead` profile, the same). It makes the judgment calls, and runs a few times a day.

With both, a busy day should cost under half of today's. That is an estimate from list prices.
DEV-16807 will show the real figure.

## The steps

Each is a sub-issue of DEV-16591 and lands on its own. The first two to start, 1 and 4, wait on v1's tag
(DEV-16822), and the rest wait on those.

| # | Issue | What | Waits on |
| --- | --- | --- | --- |
| 1 | DEV-147, rewritten | Suggestions on the board: the task and its parts, `issue suggest`, accept and drop, staying dropped, the limits | DEV-16822 |
| 2 | DEV-1095, rewritten | Next on Home: `y`, `x`, `enter`, and where things stand | 1 |
| 3 | DEV-14023, rewritten | The three counted rules | 1 |
| 4 | DEV-16994, new | The keeper's run becomes a short run the lead can share; nothing changes | DEV-16822 |
| 5 | DEV-14017, rewritten | The morning, on the runner's clock: the keeper's run | 4 |
| 6 | DEV-14020, rewritten | The keeper's morning look at the backlog | 1, 5 |
| 7 | DEV-135, rewritten | The lead: its thread, the focus note, a run on demand, from the shell | 2, 4 |
| 8 | DEV-16997, new | `L`: the lead's view | 7 |
| 9 | DEV-145, rewritten | The morning brief, and its line on Home | 5, 8 |
| 10 | DEV-149, rewritten | Writing to the lead | 9 |

1 and 4 can run side by side, then 2, 3 and 5. The lead (7) comes after Next (2): its brief has what Next
shows, and its test is whether it says something Next doesn't. From step 2 Next says where things stand,
and from step 3 it has the runner's suggestions.

**Outside DEV-16591**, so it can finish:

- **DEV-14026** (the keeper's own fixes) stays in Backlog with the design above, for when there is
  something to fix.
- **DEV-17000, new, in Backlog:** count what he accepted, two weeks after step 9.
- **DEV-137** is canceled: DEV-12637 built it.
- **DEV-166** is canceled: its canceled-blocker row is counted rule 2 (DEV-14023), drawn by DEV-1095, and
  its "DEV-15 is ready" line isn't needed, since an assigned issue starts by itself and rule 1 covers the
  rest.
- **DEV-12184** (a parent's own branch and landing) stays in Backlog, for Jacob to choose. Its text now
  says what rule 3 does meanwhile.
- **DEV-139** (decisions promoted to the project's thread) stays in Backlog. It doesn't belong here,
  since the lead reads decisions straight from the log. It now says that a decision posted there would
  take the update's place on Home.

### Did it work

Two weeks after step 9: for each of the runner, the keeper and the lead, how many suggestions were
accepted, dropped and withdrawn, with several parts counted as one. One he accepts less than a third of the
time gets a narrower brief, or goes.

## What I'd leave out

- **`vb schedule` and the board's watchers,** for the reasons above.
- **A priority field on issues** (DEV-1095's open question). Milestones order the work and the focus note
  weighs it. A third ranking would need keeping true.
- **The lead's evening summary** in the log, with its line on Home. The morning brief covers the same day
  with one run, when he reads it.
- **`agent_status`** (branches, PRs, CI) in the lead's brief. The board knows its pull requests now
  (DEV-12691).
- **Suggestions drawn in an issue's thread or on its card.** A card has one mark.
- **`y` for all three rows at once.** Changes that belong together come as one row; the rest he should
  read one by one.
- **A smaller start for Claude Code** (fewer tools and MCP servers for the keeper and the lead). It is
  most of the 43,000 tokens, but the flags would go through the dotfiles' `agent_spawn`. Worth a look if
  DEV-16807 says these runs cost too much.

## Jacob's answers

2026-12-16, yes to all three:

1. **Suggestions show in Next,** a block of its own under Needs you, at most three rows. Needs you stays
   only what is stuck on him, with the one exception of a queued issue that waits on a canceled one. He
   added two things:
   - one suggestion can hold several changes ([Several changes in one](#several-changes-in-one))
   - the block always says where things stand ([Where things stand](#where-things-stand))
2. **Sonnet for the keeper, Opus for the lead.** Both profiles are in his config.
3. **After the v1 tag.** Steps 1 and 4 wait on DEV-16822.

## Decided

Mine, for Jacob to overrule:

| | Decision |
| --- | --- |
| 1 | A suggestion is a task of its own, not a label on the issue or a reply in a thread |
| 2 | A drop holds for good, but 7 days for starting work |
| 3 | At most three open suggestions from each keeper and from the lead |
| 4 | `L` opens the lead's view, and `u` there asks for what's next, as `u` asks the keeper |
| 5 | The focus note is the lead thread's first message |
| 6 | 08:00 local time, every day, skipping whatever has nothing new |
| 7 | No evening summary |
| 8 | At most eight parts in a suggestion; `new` and `todo` stand alone |
| 9 | Dropping several at once drops each of them |
| 10 | A part that is refused takes the rest with it only when they are tied |

## Changes to the board-design brief

Not made here: the brief is in the dotfiles.

- **The table of what is built:** the keeper (step 1), to-dos, the daily log, milestones and opening
  pull requests are built. All are listed as not built.
- **The project keeper:** "not built" goes. The schedule is the runner's clock. Hygiene is the morning's
  backlog look. Suggestions show in Next, not in Needs you. Fixing labels waits until there is something to
  fix.
- **The lead:** `agent_status` and the evening summary go. The steps become the ones above. A line says
  it isn't the `[lead]` session.
- **Home:** Needs you, Next (never blank), Your to-dos, Projects.
- **Blockers:** the canceled blocker's Needs-you row is a suggestion with `y`.
- **Milestones, To-dos, The daily log:** "not built" goes from what is.
- **Open, item 5** (which proposal comes first) is settled.
