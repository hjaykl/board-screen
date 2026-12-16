# board-screen: for agents

Read `.agents/skills/board-screen/SKILL.md` before changing anything here: how to test, where
things live, how to hand off, and what must not break. The short version:

- **Check every commit:** `npm test` and `npm run check`. Both are cached: on code that already
  passed they replay that pass (`FULL TURBO`) rather than run; `npm test -- --force` for a real run.
- **You are in your own worktree** on `issue-<n>`. Commit there; don't push, don't merge. Hand off
  with the `issue ready "what changed"` command your brief names.
- **Never touch the live state folder** (`~/.local/state/board-screen`) or start a second runner or
  screen against it. The runner that started you is running from this repo.
- **Tests stay isolated:** no real Rex, board, git remote or home folder; new default paths go
  through `notUnderTest` and get a variable in `test/preload.ts`. No `mock.module` on shared modules.
- **The board is the state:** what the runner must remember is a label or a keyed reply, not a file.
- **Never name the `work` channel.**
- **Keep parallel work apart.** Other agents change this repo while you do. A list that grows has one
  entry a line, in name order; something new is a new file; run `npm run tidy` after touching imports
  or keys; a test your change didn't break isn't yours to fix. The rules: `docs/agents.md`, "Keeping
  parallel work apart".
- **No behaviour change inside a refactor**, and keep comments and `docs/` true in the same commit.

Docs: `README.md`, `docs/architecture.md`, then the doc for your area. The design brief is the
`board-design` skill.
