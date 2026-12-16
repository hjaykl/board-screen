# Proposal: fewer conflicts between parallel issues (DEV-15312)

Status: **built**, 2026-12-16: all seven pieces, as sub-issues of DEV-15310 ([The build](#the-build)).
What turned out differently is in [As built](#as-built), and the conflicts counted since in
[Counted again](#counted-again). Whether it worked isn't known yet: DEV-15441 measures that. The rest
is the proposal as it was written on 2026-12-15, apart from the script at the end.

**In one paragraph.** 88 of the board's landings have failed on a rebase conflict, against 134 that
landed. I replayed 87 of them from git to see the lines that collided. The biggest cause isn't a big
file: it is **import lines**, which appear in 27 of the 46 failures since the runner was split. Next
come long table rows in the docs, and lists in the code where every feature adds to the same line or
the same end. So the first three pieces reshape imports, docs and lists, which is mechanical, and they
take away most of what can be taken away. Splitting `test/frames.test.tsx`, the landing code and the
overlays come after. `src/actions.ts` isn't split: its conflicts were nearly all on its imports. About
half of the failures would still happen, since two issues really did change the same code, but with
far fewer files to resolve.

## What was measured

Every `merge-failed` reply on the board that says "doesn't rebase cleanly": 88, on 63 issues, from
14 Dec 20:00 to 15 Dec 21:34. For each, the branch and main as they were at that minute (from their
reflogs) were merged again, whole branch against main. One branch is gone, so 87 were replayed. A
replay of the rebase itself, commit by commit, stopped in the same files the board named every time.

The board's message names only the files of the first commit that conflicts. The whole-branch merge
finds every file: 253 file conflicts (a file in conflict in one failure) in 429 places (hunks).

"Since the split" below means since DEV-10480 (the runner's split) landed, 15 Dec 11:04. The App's
split and key table (DEV-10482) had landed an hour before. That is the code as it is now, so it is
the better guide to what will conflict next.

| | All | Since the split |
| --- | --- | --- |
| landings | 134 | 68 |
| failed on a conflict | 88 (0.66 a landing) | 47 (0.69 a landing) |
| replayed | 87 | 46 |
| files in conflict, each | 2.9 | 3.5 |
| places in conflict | 429 | 266 |

**What one costs.** From the failure to the landing: 13 minutes at the median, 36 at the 90th
percentile, and always at least one more review (two or more for nearly half).

## Counted again

On 2026-12-16 at 12:41, after the sixth piece landed, with [the script](#the-count-to-run-again), which
now counts conflicts found at hand-off too (DEV-15260). The first two columns are the old figures, run
again up to 2026-12-15T21:35: they came out the same.

| | All, then | Since the split, then | All | Since the split | Since the first piece landed |
| --- | --- | --- | --- | --- | --- |
| landings | 134 | 68 | 143 | 77 | 5 |
| conflicts | 88 (0.66 a landing) | 47 (0.69 a landing) | 89 (0.62 a landing) | 48 (0.62 a landing) | 0 |
| found at hand-off | 0 | 0 | 0 | 0 | 0 |
| replayed | 87 | 46 | 88 | 47 | 0 |
| files in conflict, each | 2.9 | 3.5 | 2.9 | 3.5 | none |
| places in conflict | 429 | 266 | 433 | 270 | 0 |
| the same words changed by both | 113 | 74 | 114 | 75 | 0 |
| import lines | 83 | 59 | 84 | 60 | 0 |
| one long line, different parts of it | 83 | 48 | 84 | 49 | 0 |
| neighbouring lines, different words | 77 | 40 | 78 | 41 | 0 |
| both add at one spot | 73 | 45 | 73 | 45 | 0 |

**The last column isn't a result.** Everything else waited for DEV-15310, so the pieces landed one at a
time with nothing beside them to collide with: it would be 0 whatever they did. The drop from 0.69 to
0.62 is the same thing: nine more landings, six of them these pieces. The one new conflict is
DEV-15260's own landing, at 21:56, before the first piece. The real measure is DEV-15441's, once 40
issues have landed several at a time.

"Since the first piece landed" is the script from `2026-12-15T22:48`. DEV-15391, the first piece, landed at
22:47:43 and isn't in it.

**At hand-off.** None has been found there yet: rebasing at hand-off landed at 22:16 on 15 Dec, and only
the pieces have been handed off since. So that part of the script was tried on notes made by the code
that writes them (`conflictNote` in `src/handoff.ts`), for a conflict that had happened: it counted and
replayed them. The note names the branch and its base, and is posted once the rebase is undone, with the
branch as it was, so it can be replayed as a failed landing is. Two things it doesn't keep:

- **A kind.** The script knows the note by its words, so a change to them must be made in both.
- **The two commits.** They come from the reflogs, as for landings. Git drops a rebased branch's old
  commits from its reflog after 30 days unless told otherwise, so count within a month.

## What collides

| Kind of collision | All | Since the split | Example |
| --- | --- | --- | --- |
| the same words changed by both | 113 | 74 | two features in `landIt` |
| import lines | 83 | 59 | `import { AGENT, APPROVED_LABELS, … } from "./labels"`, 440 characters |
| one long line, different parts of it | 83 | 48 | a row of architecture.md's pieces table, 1,200 characters |
| neighbouring lines, different words | 77 | 40 | two rows of a table, one above the other |
| both add at one spot | 73 | 45 | a new test, label or row at the end of its list |

Only the first kind is two people disagreeing about the code. The other four, three quarters of the
places, are layout.

The files, since the split (and in all):

| File | Since | All | What collides there |
| --- | --- | --- | --- |
| docs/architecture.md | 14 | 18 | rows of 1,000 characters; new rows at one spot; lists of module names; a count of test files in a sentence (since removed) |
| docs/board.md | 9 | 10 | the same: one row says everything about a thing |
| src/actions.ts | 9 | 9 | imports in 8 of the 9; the code itself in 3 |
| src/runner/agent-requests.ts | 8 | 8 | mostly imports |
| src/runner/context.ts | 7 | 7 | `RunnerConfig`, one line each setting is added to; the work-in-flight maps |
| src/runner/landing.ts | 7 | 7 | imports; the calls to `land` and `notLandedForWorker`, each on one long line |
| src/notes.ts | 7 | 7 | imports; `notLandedForWorker`, which takes nine arguments in order |
| README.md | 6 | 15 | the Keys table: each view's keys are one line |
| src/runner/reviews.ts | 6 | 6 | imports; lists of labels to take off, each on one line |
| src/events.ts | 6 | 6 | imports; the `EVENTS` set; the last `case` |
| src/ui/app.tsx | 5 | 18 | imports; the places an overlay is wired in |
| src/labels.ts | 5 | 5 | new constants and kinds added at the end of their group |
| test/frames.test.tsx | 3 | 15 | new tests at the end of the file |

### What the earlier splits did

The lead's table counts everything since the first day, so it ranks files that have already been
fixed. Measured before and after:

- **The runner (DEV-10480).** `src/runner.ts` was in 10 of 41 failures before and 3 of 46 since. What
  is left there is one line, `idle()`, which names every kind of work in flight. But the conflicts
  didn't all go: `src/runner/*` is in 19 of the 46. A quarter of those are imports alone. The rest are
  features that cross `landing`, `reviews`, `turns` and `agent-requests` at once, on the long calls
  between them.
- **The App (DEV-10482).** `src/ui/app.tsx` was in 12 of the 39 failures before and 6 of 48 since.
  The key table took away the hints and help text, which were most of it.
- **What they did right:** a module per concern, so a new feature is often a new file. **What they
  left:** every new module needs its names imported, and the shared places (labels, context, notes,
  docs) still grow on one line or at one end. Splitting more without fixing that makes more import
  lines.

### Two causes that aren't a file's shape

- **Five branches fixed the same failing test.** Between 15:02 and 15:28 on 15 Dec, six landings
  failed on one 5-second test timeout in `test/approval.test.ts`. Each worker fixed it its own way on
  its own branch. DEV-12950's fix landed first, and the other five (DEV-11577, DEV-11729, DEV-12017,
  DEV-12775, DEV-12911) then conflicted with it. That is 5 of the 46 failures, and no refactor
  prevents it. A rule can.
- **A wide refactor landing among features.** DEV-10160 and DEV-10486 conflicted because they changed
  lines everywhere while others worked. These pieces run alone, one at a time, for that reason.

### Not conflicting yet, but the same shape

- `src/issue-cmd.ts`: `JACOB_COMMANDS`, 15 commands on one line, and docs/agents.md's table of them.
- `src/ui/view.ts`: `Mode`, 16 modes on one line. Five overlays were added in two days, each in the
  same eight places.
- `src/config.ts`: `Config` is one line of a dozen settings, and so is what `loadConfig` returns.
- `test/fakes.ts`: the `Pick` lists of what the fake board does.

## What each change would have removed

Two estimates. **At most** counts every collision a piece is aimed at as gone. **Replayed** is a
real test where one could be made: the change was applied to all three sides of the 46 merges since
the split, and they were merged again. It is lower because two issues can still add in the same gap.

| In this order | In failures | File conflicts gone, at most | Failures left, at most gone |
| --- | --- | --- | --- |
| today | 46 | 162 in all | 46 |
| 1. imports | 27 | 38 | 39 |
| 2. docs and the keys | 22 | 28 | 34 |
| 3. lists in the code | 16 | 20 | 29 |
| 4. frames tests by view | 3 (13 of all 87) | 3 (13) | 28 |
| 5. landing, reviews, notes | 11 | 11 | 26 |
| 6. overlays | 1 (9 of all 87) | 2 (7) | 26 |

Replayed, imports, docs and one-line lists together leave 37 of 46 failures and 116 of 162 file
conflicts. Adding entries in name order instead of at the end, and pieces 4 to 6, can't be replayed;
they are the difference between that and the last row.

**So expect** between 26 and 37 failures where there were 46, and between 58 and 116 files in
conflict where there were 162. What stays is two issues changing the same function. Rebasing at
hand-off (DEV-15260) makes those cheaper, and only starting them one after the other avoids them.

## The pieces

Each lands on main before the next starts. None changes behaviour. For all of them: `npm test --
--force` and `npm run check` pass, and no test's expectations change unless the piece says so.

### 1. Imports: one name a line, in name order, kept by a script

- **What moves.** Every `import { … }` and `export { … } from` of two or more names in `src/` and
  `test/` becomes one name a line, sorted by name (case and `type` ignored), with a trailing comma.
  Statements stay in the order they are in. `npm run tidy` (`bin/tidy`) does it; `test/tidy.test.ts`
  fails when a file isn't tidy, and says to run it.
- **Unlocks.** Every later piece adds modules, so imports. After a conflict in one: keep both sides,
  run `npm run tidy`.
- **Removes.** At most 38 of 162 file conflicts; 29 replayed. Leaving imports of three names or fewer
  on one line kept 7 more file conflicts and 3 more failures, so the rule has no such exception.
- **Cost.** About 2,900 more lines, all at the tops of files.
- **Risk: very low.** Order inside an import statement means nothing at run time.
- **Check.** Compile each file before and after with `Bun.Transpiler`, sort the names in its imports,
  and compare: the same for every file.

### 2. Docs: an entry is a block, and the keys are generated

- **What moves.**
  - The README's Keys table becomes `docs/keys.md`, written from `src/ui/keys.ts` by `npm run tidy`:
    a heading a view, a line a key. The README links to it. `test/keys.test.ts` checks the file.
  - In architecture.md, each row of "The pieces" becomes a block under its own heading, a sentence a
    line, in name order. Lists of module names that repeat what is in the folder go. The numbered
    list of the look uses `1.` for every item, so inserting one changes one line.
  - Architecture.md's table of tests goes: each test file's own first comment says what it covers
    (9 files have none yet).
  - In board.md, the table of things, the event lines and the project settings become blocks, and so
    does agents.md's table of Jacob's commands.
- **Unlocks.** A feature documents itself in a block of its own. A new test file or module needs no
  shared list.
- **Removes.** At most 28 of 162 file conflicts, in 22 failures (43 of 253 over all).
- **Risk: low.** Only text, apart from the function that writes the keys. `test/labels.test.ts`
  and `test/dotfiles.test.ts` read these docs, and `turbo.json` must list `docs/keys.md`.
- **Check.** The same words before and after, compared by script, with every word that went listed in
  the hand-off. Links to headings still resolve.

### 3. Lists in the code: one entry a line, in name order

- **What moves.** `Config` and what `loadConfig` returns, `RunnerConfig`, `Mode`, `JACOB_COMMANDS`,
  the label groups in `src/labels.ts`, the fakes' `Pick` lists: one entry a line. In `src/labels.ts`
  the constants of each section, and `KINDS`, go in name order. `idle()` becomes a list of the work
  in flight, one a line. In `src/events.ts` the `switch` becomes a map of kind to line, one function
  each, and `EVENTS` is its keys.
- **What keeps its order.** Where order means something (`STATUSES`, `STAGES`, the rows of `KEYS`), it
  stays, and a comment says so.
- **Unlocks.** A new label, setting, kind or command is one new line in a place its name decides.
- **Removes.** At most 20 of 162 file conflicts, in 16 failures.
- **Risk: low.** `idle()` decides when the runner may restart itself, so it gets a test that each
  kind of work in flight makes it false.
- **Check.** The same exported names and values from `labels.ts`; the same set in `EVENTS`; the same
  `issue help`.

### 4. `test/frames.test.tsx` by view

- **What moves.** Its 2,342 lines and 133 tests into `test/frames/`, a file a view or feature, with
  what they share (`config`, `filled`, `frame`, `acting`, `typed`, `withThread`…) in one helper. The
  `NO_COLOR` run in `package.json` runs the folder.
- **Unlocks.** DEV-12700, DEV-12718 and DEV-12729 all draw something new, so all add frames.
- **Removes.** 3 of 162 since the split, 13 of 253 over all. 20 of the 62 issues since the split
  edited this file.
- **Risk: low.** `test/turbo.test.ts` looks for the repo files tests read only at the top of `test/`,
  so it must look in folders too, or it passes without checking.
- **Check.** The same test names, in the same number, with and without colour. `git diff
  --color-moved` shows only moved lines and imports.

### 5. Landing, reviews and notes: long calls opened up

- **What moves.** `land()`'s options become a named type, one a line, and its call the same.
  `notLandedForWorker` takes one object instead of nine arguments, and each paragraph it writes is a
  function of its own. The label writes in `landing`, `reviews`, `turns` and `agent-requests` that
  name more than three labels have one a line, in name order. Doc comments that describe options move
  to the option they describe.
- **Unlocks.** The rest of the pull-request work (DEV-12694, DEV-12697) goes through these calls.
- **Removes.** At most 11 of 162 file conflicts, but the worst ones: 37 places in 11 failures.
- **Risk: medium.** This is the code that lands work. The label sets differ from each other on
  purpose, so none are merged or shared.
- **Check.** The landing, approval, review and pull-request tests pass with only the calls to
  `notLandedForWorker` changed, and the words it writes are the same for every combination of its
  options, compared before and after.

### 6. Overlays: one file each

- **What moves.** An overlay (new issue, log, to-do, finish, Linear, pick, blockers, milestone…) is
  wired in eight places: `Mode`, its keys, its hints, the list of modes in `hints()`, its actions, the
  focus effect, its height on Home and its drawing. Each becomes one object in a file of its own in
  `src/ui/overlays/`, and the App goes through the list of them.
- **Unlocks.** The next overlay is a new file and one line.
- **Removes.** 2 of 162 since the split, 7 of 253 over all.
- **Risk: medium.** Keys, focus and heights are easy to get subtly wrong, so it comes last of the
  code, once the frames tests are split.
- **Check.** Every frame is identical, with and without colour, and `docs/keys.md` is unchanged.

### 7. The rules, and the count again

- **What it does.** Puts the rules below in docs/agents.md, with one line in the repo's skill. Runs
  the count again (the script below) and writes the result here.
- **What it can't show yet.** Everything else waits for DEV-15310, so while the pieces land there is
  almost nothing to collide with them. The count then will be low whatever the pieces did. The real
  measure is after the waiting issues have landed, so it is filed apart, in Backlog, outside
  DEV-15310: inside it, the waiting issues would wait on their own measurement.
- **The count must include hand-offs.** Once DEV-15260 rebases at hand-off, most conflicts are found
  there, with a different reply. Counting only `merge-failed` would show a drop that isn't one.

## As built

Each piece did what it says above, with no change to what the screen shows or the runner does. How each
turned out, and what was different:

- **1. Imports** (DEV-15391). As proposed. An import it can't read safely is left alone and named.
- **2. Docs and the keys** (DEV-15396). As proposed. The code lists of "The pieces" had fallen behind the
  code and were moved as they were (DEV-15537).
- **3. Lists in the code** (DEV-15399). `test/labels.test.ts` also fails on a label or a kind out of name
  order, and says where it goes.
- **4. Frames tests by view** (DEV-15405). As proposed, in `test/frames/`; what the files share is
  `test/frames/screen.tsx`.
- **5. Landing, reviews and notes** (DEV-15409). Groups of labels (`...WAITING_LABELS`) go last in a
  write, after the names.
- **6. Overlays** (DEV-15412). Search and the filter fit too, so it is ten overlays. One with a hook is
  its file and its line in `list.ts`, and also a line each in `given` and its type, where the App hands
  its state over. The agent picker, the blocker picker and the new-issue form have no hook yet
  (DEV-15680).
- **7. The rules, and the count** (DEV-15417). The rules are in
  [agents.md](../agents.md#keeping-parallel-work-apart). An agent's brief is the same for every repo, so
  what leads there is AGENTS.md (CLAUDE.md), which its harness loads, and the repo's skill, whose table of
  where things go is now a block a thing.

Nothing but the pieces landed between the first and the last, so no list can have been brought back. But
piece 7 found some they hadn't reached, now one entry a line: the labels of a reply, and the label writes
of more than three that piece 5 left (DEV-15654); the props of the App, Home and the board, on lines that
5 to 7 issues had each changed, and of the filter row and a thread's parts; every type of six fields or
more, checked with TypeScript's parser; `turbo.json`'s inputs; and in
architecture.md the kinds of request, the state files and what is used of the dotfiles. Two lists keep
their order, since it shows: what the dotfiles lack, and the variables on the runner's command line.

Not only a list, so filed: what Home's Needs-you row says for each kind, two long conditions that three
issues have each added to (DEV-15721); and about 40 functions that still take five arguments or more in
order, the longest in the pull-request and landing code (DEV-15732).

## The rules for docs/agents.md

As proposed; [agents.md](../agents.md#keeping-parallel-work-apart) has them as they are now.

> **Keeping parallel work apart.** Several agents change this repo at once, and a conflict costs a
> rebase, a test run and another review.
>
> - A list that grows has one entry a line, in name order. Add yours where its name goes, not at the
>   end. Where order means something, a comment says so.
> - After touching imports or keys, run `npm run tidy`. Never sort or merge those by hand: after a
>   conflict keep both sides and run it.
> - Something new is a new file (a module, a test file, an overlay), and its first comment says what it
>   is for. Don't also list it in a doc.
> - In the docs, a thing has a block of its own, a sentence a line. Don't put a second thing in its
>   line, and don't write counts of files or tests.
> - More than three arguments is one object, a field a line. So is a write of more than three labels.
> - A test that fails for a reason your change didn't cause isn't yours to fix in your branch. Look for
>   an issue about it, file one if there is none, and say so in your hand-off.
> - A refactor that touches many files lands alone: file it with `--needs` on what is in progress.

## What I'd leave alone

- **Splitting `src/actions.ts`.** Nine failures, but eight had a collision in its imports and only
  three had one anywhere else, over 17 issues that edited it. A split would move 970 lines to save
  about one file conflict in fifty. Worth another look if the count after the waiting issues says so.
- **Splitting the App by view, or its table of actions.** Same reason: DEV-10482 did the part that
  mattered. Only the overlays still collide.
- **Prettier or another formatter.** Run before the first three pieces' changes it removed 7 more of the
  162 file conflicts and one more failure; run after them it added 8, since it joins short lists back
  onto one line. Either way it rewrites every file, which would conflict with everything in progress,
  for little.
- **One sentence a line in all the docs.** Beyond the blocks in piece 2 it removed two more file
  conflicts. Not worth rewrapping every paragraph.
- **`merge=union` for the docs** (git keeps both sides and never conflicts). Failures only went from 45
  to 42, and it leaves two versions of an edited row in the doc without telling anyone.
- **`import * as labels`.** It removes no more than sorted names do, and every use gets longer.
- **Splitting `src/labels.ts` by feature,** or the other long test files. A name in one place is what
  keeps the board's vocabulary single, and the test files rarely collide.
- **A syntax-aware merge driver** (Mergiraf). It might resolve imports and "both add" without any of
  this, but it is a new program on every machine that lands work, and I didn't run it. Filed in
  Backlog as a trial.

## The build

One sub-issue of DEV-15310 a piece, each waiting for the one before it, all assigned to `fable`:

| Piece | Issue | Waits on |
| --- | --- | --- |
| 1. Imports | DEV-15391 | DEV-15312, DEV-12691, DEV-14988, DEV-15260 |
| 2. Docs and the keys | DEV-15396 | DEV-15391 |
| 3. Lists in the code | DEV-15399 | DEV-15396 |
| 4. Frames tests by view | DEV-15405 | DEV-15399 |
| 5. Landing, reviews, notes | DEV-15409 | DEV-15405 |
| 6. Overlays | DEV-15412 | DEV-15409 |
| 7. The rules, and the count again | DEV-15417 | DEV-15412 |

In Backlog, outside DEV-15310: DEV-15441 counts again once 40 more issues have landed, and DEV-15444
tries Mergiraf.

## The count, to run again

Python, no packages. It reads the board and the repo's reflogs, and writes only in the scratch folder.
A conflict is a failed landing or a hand-off refused because its rebase conflicts (DEV-15260). Up to
`2026-12-15T21:35` it gives the proposal's figures: 88 conflicts and 134 landings, 87 replayed (one
branch is gone), and from `2026-12-15T11:04` to then, the "since the split" column.

```python
# Usage: python3 conflicts.py <repo> <scratch folder> [since, ISO time] [until]. Reads the board and the repo, writes only in the scratch folder.
import collections, datetime, difflib, json, os, re, subprocess, sys
repo, scratch, since, until = (*sys.argv[1:], "", "")[:4]
issue = os.path.expanduser("~/.local/state/board-screen/runner-checkout/bin/issue")
common = subprocess.run(["git", "-C", repo, "rev-parse", "--path-format=absolute", "--git-common-dir"], capture_output=True, text=True).stdout.strip()
os.makedirs(scratch + "/objects", exist_ok=True)  # the merges' objects go here, not in the repo
env = {**os.environ, "GIT_DIR": common, "GIT_OBJECT_DIRECTORY": scratch + "/objects", "GIT_ALTERNATE_OBJECT_DIRECTORIES": common + "/objects"}

def git(*a):
    return subprocess.run(["git", "-c", "merge.conflictStyle=diff3", *a], capture_output=True, text=True, errors="replace", env=env)
def board(*a):
    return json.loads(subprocess.run([issue, *a, "--json"], capture_output=True, text=True).stdout)
def head(ref, t):  # where a branch was at a time, from its reflog
    for l in git("reflog", "show", ref, "--format=%H %gd", "--date=unix").stdout.splitlines():
        if int(re.search(r"\{(\d+)", l)[1]) <= t:
            return l.split()[0]
def hunks(text):
    out, at = [], None
    for l in text.split("\n"):
        if l.startswith("<<<<<<< "): h, at = {"ours": [], "base": [], "theirs": []}, "ours"
        elif at == "ours" and l.startswith("||||||| "): at = "base"
        elif at == "base" and l.startswith("======="): at = "theirs"
        elif at == "theirs" and l.startswith(">>>>>>> "): out.append(h); at = None
        elif at: h[at].append(l)
    return out
words = lambda ls: re.findall(r"\w+|\s+|[^\w\s]", "\n".join(ls))
def apart(h):  # the two sides changed different words
    base = words(h["base"])
    a, b = ([(i, j) for tag, i, j, _, _ in difflib.SequenceMatcher(None, base, words(h[s]), autojunk=False).get_opcodes() if tag != "equal"] for s in ("ours", "theirs"))
    return all(j < k or l < i for i, j in a for k, l in b)
def kind(h):
    base, every = [l for l in h["base"] if l.strip()], [l for s in h.values() for l in s if l.strip()]
    if every and all(re.match(r"\s*(import|export) .* from |^import |^  (type )?\w+,$|^\} from ", l) for l in every): return "imports"
    if not base: return "both add at one spot"
    if not apart(h): return "same words changed"
    return "long line, different parts" if len(base) <= 3 and max(map(len, base)) >= 160 else "near lines, different words"

# Where a conflict is found, and the reply that says so: the branch and what it was rebased onto.
FOUND = {
    "hand-off": r"^↻ Not handed off: (?P<onto>\S+) moved, and (?P<branch>\S+) doesn't rebase onto it \(conflicts in ",  # src/handoff.ts's conflictNote (DEV-15260); it has no kind
    "landing": r"(?P<branch>\S+) doesn't rebase cleanly onto (?P<onto>[^\s:]+)",  # kind=merge-failed
}
landed, failed, where = 0, [], collections.Counter()
for i in board("list", "--all", "--project", "board-screen")["issues"]:
    for r in board("show", i["key"])["thread"]:
        if r["at"] <= since or (until and r["at"] > until): continue
        landed += r.get("kind") == "merged"
        at = "landing" if r.get("kind") == "merge-failed" else "hand-off" if not r.get("kind") else None
        m = at and re.search(FOUND[at], r["text"])
        if m: failed.append((r["at"], i["key"], m["onto"], m["branch"])); where[at] += 1
kinds, files, replayed, still = collections.Counter(), collections.Counter(), 0, 0
for at, key, onto, branch in sorted(failed):
    t = datetime.datetime.fromisoformat(at.replace("Z", "+00:00")).timestamp()
    ours, theirs = head(onto, t), head(branch, t)
    if not ours or not theirs: print("no reflog for", key); continue
    tree, *names = git("merge-tree", "--write-tree", "--name-only", "--no-messages", ours, theirs).stdout.splitlines()
    names = sorted({n for n in names if n})
    replayed += 1; still += bool(names); files.update(names)
    here = [k for n in names for k in map(kind, hunks(git("show", f"{tree}:{n}").stdout))]
    kinds.update(here)
    print(at[:16], key, names)
print(f"\n{landed} landings, {len(failed)} conflicted ({len(failed) / max(1, landed):.2f} a landing); {replayed} replayed: {sum(files.values())} files in conflict ({sum(files.values()) / max(1, replayed):.1f} each), {sum(kinds.values())} hunks")
for c in (where, kinds, files): print(*(f"  {n:4} {k}" for k, n in c.most_common(25)), sep="\n")
```
