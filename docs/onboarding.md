# Onboarding: for an agent setting up the board, or a repo on it

You're a coding agent. Jacob has handed you this file to do one or both of these: set up his board on
this machine, and onboard one or more repos onto it so that board issues can be worked there. His
brief to you names the machine, the repos and anything particular. Where it and this file differ, his
brief wins, except on the [hard rules](#hard-rules), which hold whatever a brief says.

You prepare and check. Jacob decides. You end with a hand-off saying what you did, what you couldn't
do, and what he has to decide ([below](#the-hand-off)).

## What the board is

Jacob's planning and agent system. Projects and issues, Linear-style, are kept on a Vercel Board
server. Each issue gets a coding agent in a Rex tab, working in its own git worktree. When the agent
hands off, a reviewer agent reviews the work, then Jacob does. Approved work is then landed on main
or, in a project with pull requests on, opened as a draft PR, by **the runner**, a background process
in Rex. **The screen** is his terminal view of it all.

The code is `~/Dev/board-screen`. Its docs are the reference: read them rather than guessing, in
this order:

1. `README.md`: what it is, and the table of docs.
2. `docs/setup.md`: a machine with a board of its own, and "Adding a work repo", which applies to
   any repo.
3. `docs/work.md`, if this is the work laptop: the checklist, the starting config, Linear,
   privacy.
4. `docs/config.md`: the `repos` entry, "A new worktree's setup", test slots.
5. `docs/board.md`, "Project settings": `test`, `agents`, `review.you`, `review.rounds`, `prs`,
   `push`, `approval`.
6. `docs/agents.md`: how issue agents work, and the `issue` command.

`~/Dev/board-screen/bin/issue` is your way to the board (`issue help` lists its commands): `list`,
`show`, `new`, `edit`, `milestone …`. It can't make a project.

## Hard rules

- **Jacob decides what starts.** File issues in **Backlog**, never Todo. Don't assign agents, move
  issues, approve, or start the runner on work of your own. A trial run happens with his go, on the
  issue he picks.
- **Nothing reaches the team's repo, GitHub or Linear.** On a team's repo (the work laptop's): no
  commit, no branch, no push, no PR, no comment, no file left in the checkout. Read the repo, and try
  things in a throwaway worktree you remove. Nothing is written to Linear: the board only reads it.
  On Jacob's own repos, commit only what his brief allows, on the main checkout, and never push.
- **No secrets are read or copied.** Don't print or copy the keychain (`security … -w`),
  `~/.config/vb/callers.env`, `.env` files, tokens or API keys. Don't put one in the config, an
  issue, a thread, a commit or your hand-off. To check that one exists, check that it's there, not
  what it says (`security find-generic-password -s <service> >/dev/null && echo stored`).
- **The board-internal rule holds everywhere.** The board's keys (`JB-12`), its name and its address
  never reach anything a team sees: commits, code, comments, branch names, files, PR text. The team
  sees the Linear key or no key ([setup.md](setup.md#the-internal-only-rule)).
- **Work code never leaves the work laptop.** No pasting it into web searches, other services,
  published pages, other machines or the public dotfiles. Your hand-off names files and commands, and
  quotes no work code.
- **Agents never post as Jacob.** `vb-as jacob …` and `bin/board-setup`'s project post as him: run
  them only when his brief says you may. Otherwise write the exact commands for him.
- **Leave the rest alone.** Don't change board-screen's code, the runner, the live state folder
  (`~/.local/state/board-screen`) or other projects. Don't stop Rex or its server, and close only
  the tabs you opened.

## Setting up the board on a fresh machine

Follow [setup.md](setup.md), and on the work laptop [work.md](work.md)'s checklist, in order. Some
steps are Jacob's, at a browser or a dialog. Do what you can, and list the rest for him with the
exact command:

- **His**: installing the Rex app and "Install Rex for Agents"; `claude`'s `/login` and any spend
  limit; `gh auth login --web` and authorizing the org's SSO; making the Linear key and storing it
  (`security add-generic-password … -w` asks for it, so it never passes through you).
- **Yours, if his brief says so**: the dotfiles' `install.sh`, cloning board-screen,
  `bin/board-setup`, the config.
- **Check each step** the way the doc says it worked. Report what each check said.

Before changing `~/.config/board-screen/config.json`, copy it aside
(`cp config.json config.json.bak-$(date +%F)`). Keep it valid JSON, and change only what you came
to change. The runner reads it only when it starts, so a change needs `issue runner restart` (`gr`),
which is Jacob's to run unless his brief says yours.

## Onboarding one repo

1. **The clone.** Find where the repo lives and check that `git pull` works in its checkout,
   normally `~/Dev/<repo>`. If there's no clone on this machine, say where you'd clone it from and
   ask. A team's repo is cloned with `gh repo clone`.
2. **Read it.** README, its agents' instructions, the CI config, the package manifest, how it's
   built and deployed. Know what a change there can break, and what can't be run here: hardware,
   production, services that need credentials. Say so in the hand-off.
3. **Its tests.** Find the command CI runs, then the fastest one that runs **offline**, with no
   service, secret or `.env`. Agents and landings run it many times, and its output is read by the
   agents, so a quiet reporter saves money. If nothing runs without a service, the label can be
   `test=none` for now, and a first issue can add tests against fakes.
4. **Its worktree setup.** Each issue's agent gets a fresh worktree with no packages. Find the
   install (`npm ci`, `uv sync`, …) and try the setup and the tests in a throwaway worktree:

   ```sh
   git -C ~/Dev/<repo> worktree add /tmp/try-<repo> HEAD --detach
   (cd /tmp/try-<repo> && <setup> && <tests>)
   git -C ~/Dev/<repo> worktree remove --force /tmp/try-<repo>
   ```

   - **A team's repo**: the setup is `worktreeSetup` on its config entry. **Never a committed
     `.board/` folder**, which names the board in the team's repo.
   - **Jacob's own repo**: `.board/worktree-setup`, an executable script committed to it, if his
     brief allows the commit, else `worktreeSetup` too.
5. **Its entry in `repos`** ([setup.md](setup.md#adding-a-work-repo)):

   ```json
   "app": { "path": "~/Dev/app", "worktreeSetup": "npm ci", "private": true }
   ```

   `"private": true` on every team's repo. Leave it out on Jacob's own. Where the repo has, or will
   have, more than one project (at work), the settings they share go on this entry too, not on each
   project: `settings` (`test`, `prs`, `review.rounds`, …) and `agents`, the cap across all its
   projects ([config.md](config.md#a-repos-settings)).
6. **Its agents' instructions.** If the repo needs rules of its own for agents (it drives hardware;
   a push to main deploys), put them where every issue agent sees them. In Jacob's own repo that's
   its `AGENTS.md` or `CLAUDE.md`, with his go. In a team's repo, never a file in the repo: write
   `~/Dev/.worktrees/<repo>/CLAUDE.md`, which Claude Code reads in every worktree under it. Board
   words are fine there, since the team never sees it.
7. **The board project, and its labels.** One project per repo, or at work one per Linear project
   ([work.md](work.md#several-linear-projects-on-one-repo)). You can't make one with `issue`, and
   `vb-as jacob` posts as him, so unless his brief says you may, give him the commands: the name, the
   slug, a two-line description, and each label, with why:

   ```sh
   vb-as jacob post <channel> "$(printf '<Name>\n\n<two lines>')" --label kind=project --label project=<slug>
   vb-as jacob label <id> test="<command>"
   vb-as jacob label <id> agents=<n>
   ```

   | Label | What to weigh |
   | --- | --- |
   | `test` | the command from step 3, or `none` |
   | `agents` | how many agents at once, reviewers included. 1 or 2 to start. At work, `agents` on the repo's entry caps them across its projects |
   | `review.rounds` | 2 at work (cost), else the default 4 |
   | `review.you` | on (the default): Jacob reviews every change |
   | `approval=each-time` | where code Jacob hasn't seen mustn't land (hardware, deploys): without it his approval stands through a fix only the reviewer passed |
   | `prs=on` | a team's repo on GitHub: approved work goes to a draft PR, never main |
   | `push` | unset at first: landings stay local until Jacob trusts it. Never with `prs=on` |

   A label the repo's `settings` already gives is left off the project. Say which labels you left
   unset, and why.
8. **Its first issues**, once the project exists: `issue new "<title>" --project <slug> --repo <repo>
   --status backlog --body -`. **Backlog only.** Include one tiny, safe one for a trial run (a doc
   fix, a missing test), and say it's that one. Each body says what and why, in plain words: no
   secrets, and at work no work code quoted beyond what the issue needs. If the project doesn't exist
   yet, put the issues' titles and bodies in your hand-off instead. So too if you are yourself a board
   issue's agent (Jacob started you from the board): there `issue new` files in your own issue's project
   and takes no `--project` or `--repo` (`issue: no option --project`), wherever you run it.
9. **The trial**, with Jacob's go: he moves the tiny issue to Todo. An agent should start in a
   worktree of the repo, and its setup's log is `~/.local/state/board-screen/worktrees/<repo>/<branch>.log`.

## On the work laptop

Everything above, and:

- **Follow [work.md](work.md)** for the config: the team key unlike any key in the team's world, the
  profiles (workers and the keeper on pi through Copilot, the reviewer on Claude through the API key,
  no Fable), `cwd`, `linear`.
- **One board project per Linear project**, even on a shared repo, mapped in `linear.projects`. Its
  milestones are the Linear project's (`issue milestone linear <project>` brings them). Plus one project per repo for issues in no Linear project
  (`<repo>-misc`). What they share (`test`, `prs=on`, `review.rounds=2`) goes in the repo's
  `settings`, and the repo's `agents` caps them all together (2 at work), not on each project.
- **No issue without a project**, all the same: one with none still gets the repo's `settings` (so a
  draft PR with `prs` there, DEV-16777) only while it works in the repo, by its `repo` label or `cwd`
  pointing at it. With neither it gets the defaults and lands on local main, unchecked (DEV-16762).
- **The git identity.** The agents commit as the repo's `user.name` and `user.email`, which the team
  sees on the PR: check `git -C ~/Dev/<repo> config user.email` is the work address
  ([work.md](work.md#6-the-work-repo)), and if it isn't, give Jacob the command.
- **Cost.** Every turn you take is paid for, by his work API key or his Copilot credits. Read what
  you need and no more, and don't run the full test suite more than the onboarding needs.
- **Nothing in the team's repo.** Its `git status --short` is empty when you're done, and so is
  `git -C ~/.dotfiles status --short`.

## The hand-off

Write it to `~/.local/share/board-screen/onboarding/<repo>-handoff.md` (one per repo, or one for the
machine), then end your turn with a short summary that points to it. Nothing in it is posted for you:
it's for Jacob to act on.

1. **What you did**, with how you checked each step: the config entry (and where the backup is),
   the worktree setup, the test command and how long it took in a fresh worktree, files you wrote and
   where.
2. **What you couldn't do**, and why: steps that are his, things that need a service or a secret,
   anything that failed.
3. **What he has to decide**, each a plain question with your recommendation: the labels, whether to
   restart the runner now, which issue to try first, anything you found risky.
4. **The commands for him to run**, in order and ready to paste: the runner's restart, the project and
   its labels, the milestones, the issues if you couldn't file them.
5. **How work moves here**: where landings or PRs go, what pushes and what deploys, so he knows what
   an approval does in this repo.
