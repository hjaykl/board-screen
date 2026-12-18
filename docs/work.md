# The work laptop

A checklist for setting the board up on the work laptop in one sitting, in order. Each step has the
command and how to tell it worked. Then: a starting config that keeps the API bill down, and what an
issue costs with it; Linear; several Linear projects on one repo; what keeps the board private; what a
closed lid does; a plan for the first day; and the version it runs: updating it and rolling it back.

How it differs from the lab ([the PR proposal](proposals/pr-stage.md#6-the-work-machine), section
6): the board is a server of its own on the laptop, not the lab's. The repos are the team's, on GitHub,
and approved work goes to a draft pull request (`prs=on`), never to main. The agents run on the work
API key and the work Copilot plan, not Claude Max. And nothing the team sees may name the board.

Written on Jacob's own machine (DEV-12732): no work code or data may reach it, so the steps haven't
been run on the laptop yet. Where a step doesn't do what it says, fix the doc.

**Two rules hold throughout.** Nothing work-specific goes in the dotfiles, which are public. And no
key goes in any file (Linear's, the API key, GitHub's): the keychain or the tool's own login keeps
each one.

## What to have to hand

- The work Anthropic account: either a Claude Console login in the work organization (Claude Code
  signs in with it) or an API key. Know which, and what the monthly limit is ($300).
- GitHub: an account in the org, which you can sign in to with SSO in a browser, and its Copilot
  seat. Ask the admin what the 50,000 credits are: your own user-level budget, which stops you
  there, or a share of the org's pool, past which paid usage goes on by default
  ([Where you see what you've spent](#where-you-see-what-youve-spent)).
- The team's repo's clone URL, and the command its CI runs for the unit tests.
- Linear: whether members may make API keys (workspace settings → API). If not, see
  [Linear at work](#linear-at-work).

## The checklist

### 1. The dotfiles

The laptop probably has them already (the `dotfiles` skill says they run there). Then bring them up to
date and run the install again, which is safe to repeat. First `git -C ~/.dotfiles status --short`
should print nothing: commit or put aside what it lists. Then:

```sh
git -C ~/.dotfiles pull
~/.dotfiles/install.sh
```

On a laptop without them:

```sh
git clone https://github.com/hjaykl/dotfiles ~/.dotfiles
~/.dotfiles/install.sh
```

The install covers Homebrew, the Brewfile, stow's links, Node (nvm), Claude Code, Hunk and pi. Don't set
`GITEA_MCP_URL` or `KAGI_API_KEY` here: the lab's Gitea isn't reachable from work, and Kagi is a
personal key.

**It worked when** `realpath ~/.config/rex/agents/lib.lua` prints a path in `~/.dotfiles` (stow links
the whole `~/.config/rex` folder, so `ls -l` on the file itself shows no link), `hunk --version`
answers, and `git -C ~/.dotfiles status --short` prints nothing. Check that last one again at the
end. Anything it lists is something on its way into the public repo.

### 2. Rex

If Rex is already there, skip to the check. Otherwise install the Rex app by hand, switch it to the snapshot channel (Settings → General → App Version),
then run **Install Rex for Agents** from its command palette (the `dotfiles` skill says why).

**It worked when** `rex whoami` answers in a Rex tab.

### 3. The agents' two accounts: Claude Code on the API key, pi on Copilot

Two budgets pay for the agents: the Claude API key ($300 a month) and Copilot's monthly credits
(about 50,000, roughly $500), which mostly go unused. Claude Code uses the first, pi the second
([The starting config](#the-starting-config-and-why) says who runs on which).

**Claude Code.** What stops a runaway agent at $300 is a spend limit on the workspace its key is
in, so the login has to put the spend where a limit applies. Run `claude` once, then `/login`, and
pick **Anthropic Console account**, in the work organization. Claude Code (2.1.242 and later) then asks
how to sign in:

- Pick **Create an API key** (labelled `(legacy)`). It makes a key of your own in the organization's
  **Claude Code** workspace, the one workspace with per-user monthly spend limits. Ask the admin for
  $300 on yours.
- Not **Sign in with your Console account** (labelled `(recommended)`). It keeps an OAuth login and
  makes no API key, and Anthropic's workspaces page warns that a limit may not count or stop Claude
  Code use by someone signed in with a Console account. So the $300 limit may not hold.

Check it in the Console (`platform.claude.com`): **API keys** lists your new key under the Claude
Code workspace, and once an agent has run, **Usage** filtered to that workspace shows its spend.

With an API key the admin gives you instead: the limit that applies is the monthly spend limit of the
workspace the key was made in, as well as the organization's. A key in the default workspace may
have no limit of its own, so ask for one in a workspace with a $300 monthly limit. Store the key in
the keychain and have Claude Code read it from there, in `~/.claude/settings.json` (on this machine
only, never in the dotfiles):

```sh
security add-generic-password -s anthropic-work -a work -w
```

It asks for the key, so the key isn't in the shell's history.

```json
"apiKeyHelper": "security find-generic-password -s anthropic-work -w"
```

Agents start from Rex, not your shell, so an `ANTHROPIC_API_KEY` in `.zshrc` may not reach them. The
helper always does.

**It worked when** `/status` in `claude` shows an API key (the one the login made, or the helper's)
in the work organization, not a Claude Max login and not a Console profile login. Leave `claude` with
`/exit`.

**pi, on Copilot.** The dotfiles' `install.sh` installed pi and its Rex extension. Run `pi` once, then
`/login`, pick **GitHub Copilot**, press Enter for github.com (or give the company's GitHub Enterprise
Server domain), and approve the device code in the browser as the work GitHub account. The token goes
in `~/.pi/agent/auth.json`, which stow never folds into the dotfiles (`.stow-local-ignore`).

```sh
pi --list-models github-copilot
```

**It worked when** that lists the models the work plan offers. Pick the worker's model from it (step
7). A model missing there, or `model not supported` later, is the org's Copilot policy, or a model you
have to enable once in VS Code's Copilot Chat model picker. Leave `pi` with `/quit`.

### 4. GitHub, logged in with SSO

```sh
gh auth login --hostname github.com --git-protocol https --web
```

Approve it in the browser. If the org enforces SAML SSO, the page offers to **Authorize** the token for
the org: do it. GitHub CLI is GitHub's own OAuth app, so the org's third-party app restrictions don't
block it.

**It worked when** `gh auth status` says logged in, and `gh repo view <org>/<repo> --json name` prints
the repo's name. If you see `Resource protected by organization SAML enforcement`, the token isn't
authorized: run `gh auth refresh -h github.com` and authorize the org on that page.

### 5. The board

```sh
git clone https://github.com/hjaykl/board-screen ~/Dev/board-screen
cd ~/Dev/board-screen
git reset --hard v1.0.0
git branch --unset-upstream
bin/board-setup
```

The laptop runs the version on its local `main`, and moves only when you move `main`. The `reset`
puts `main` at the release, not at whatever `main` holds today, and taking away its upstream makes a
`git pull` there do nothing. Both come before `board-setup`, which starts the first runner at `main`
([The version it runs](#the-version-it-runs)).

If `~/Dev/board-screen` is there already (a clone from before, at another commit), bring it to v1.0.0
instead of cloning again. First `git -C ~/Dev/board-screen status --short` should print nothing: the
reset below throws away what it lists. Then fetch the tags (a clone from before the tag hasn't got
it), and the rest as above:

```sh
cd ~/Dev/board-screen
git switch main
git fetch --tags origin
git reset --hard v1.0.0
git branch --unset-upstream
npm ci
```

If a runner runs here already, `bin/issue runner restart`; then `bin/board-setup` if it hasn't been
run on this laptop. A runner on a later commit than v1.0.0
moves back to it at the restart, which says `main no longer has the commit the runner ran, so it
runs main (…) now`; one on an earlier commit moves forward to it by itself within a minute. Either
way, the check below says when it's there.

That gives you a board server on `127.0.0.1:4180`, `~/.config/vb/settings` and `callers.env`
pointing at it, a config from the template, and a first project, **Setup**
([setup.md](setup.md#from-a-fresh-machine-to-a-working-board) has the details). It takes a few
seconds. On a first run its `npm ci` warns `EBADENGINE` (`@opentui/core` asks for a newer Node) and
lists vulnerabilities: neither matters, since the screen runs on the repo's own Bun.

Keep the port at 4180. If you pick another with `--port`, stay off the ports browsers refuse (4190,
6000, 6665 to 6669 and others): Node's `fetch` refuses them too, so `vb-as` says `Couldn't reach the
board` while the screen works.

The template's team is `dev`, so **Setup** is made in the `dev` channel. Step 7 replaces the team with
your own, and Setup stays behind in a channel the config no longer names, where nothing shows it.
Leave it there.

**It worked when** it ends `Done: bin/board-screen opens it.`, with a ✓ on every line, and `git -C
~/Dev/board-screen describe --tags` and `git -C ~/.local/state/board-screen/runner-checkout describe
--tags` both print `v1.0.0`. The settings have
a `board_server=` line, `bin/board-server status` says `running at …`, and `stat -f %Lp
~/.config/vb/callers.env` says `600`.

### 6. The work repo

```sh
gh repo clone <org>/<repo> ~/Dev/<repo>
```

Under `~/Dev`, so agents' worktrees go in `~/Dev/.worktrees/<repo>/<branch>`. The dotfiles also trust
`~/Dev` for Claude Code and pi (`~/.config/agents/trusted-roots`), so no agent stops at "trust this
folder". A repo cloned anywhere else does stop the Claude reviewer at that question.

The agents commit as whoever git says you are, and the PR shows it. The dotfiles leave your name and
email to `~/.gitconfig.local`, so on this laptop set the work ones for the repo (its worktrees share
them):

```sh
git -C ~/Dev/<repo> config user.name "<your name>"
git -C ~/Dev/<repo> config user.email <your work email>
```

**It worked when** `git -C ~/Dev/<repo> config user.email` prints the work address.

Find the setup a fresh checkout needs (`npm ci`, `pnpm install --frozen-lockfile`, `uv sync`, …) and
the fastest test command that needs no network or service. Then try both in a throwaway worktree, as
an agent will get one:

```sh
cd ~/Dev/<repo>
git worktree add /tmp/try-setup HEAD --detach
(cd /tmp/try-setup && <setup command> && <test command>)
git worktree remove --force /tmp/try-setup
```

**It worked when** both pass there with no hand-made files. If the tests need a `.env` or a service,
pick a command that doesn't (the unit tests), and note what's missing for later.

### 7. The config

Edit `~/.config/board-screen/config.json` ([config.md](config.md)) to this shape:

```json
{
  "teams": [{ "channel": "eng", "key": "JB", "name": "Eng" }],
  "profiles": {
    "copilot": { "agent": "pi", "model": "github-copilot/gpt-5.3-codex" },
    "copilot-small": { "agent": "pi", "model": "github-copilot/claude-haiku-4.5" },
    "opus": { "agent": "claude", "model": "opus" },
    "sonnet": { "agent": "claude", "model": "sonnet" }
  },
  "defaultProfile": "copilot",
  "reviewer": "sonnet",
  "keeper": "copilot-small",
  "budgets": { "api": 300, "copilot": 50000 },
  "repos": {
    "app": {
      "path": "~/Dev/app",
      "worktreeSetup": "npm ci",
      "private": true,
      "agents": 2,
      "settings": { "test": "npm run test:unit", "prs": "on", "review.rounds": 2 }
    }
  },
  "cwd": "~/Dev/app",
  "linear": {
    "teams": { "ENG": { "team": "JB", "project": "app-misc" } },
    "projects": { "New sign-up flow": "signup", "Discounts page": "discounts" }
  }
}
```

- **The team.** Its channel is a name of your own (`eng`). Never `work`: that channel belongs to
  another dispatcher ([config.md](config.md)). Its **key** must not appear anywhere in the team's
  world: the leak check refuses anything that carries `<key>-<number>`. So it can't be the Linear team's
  key (`ENG`), or every PR titled `ENG-482 …` would be refused. Check a candidate:
  `git -C ~/Dev/app log --all --format=%B | grep -cE '\bJB-[0-9]+'` should print `0`.
- **Profiles.** A pi profile names Copilot in its model, as `github-copilot/<model id>` from step 3's
  list. The board passes the model on as `pi --model <model>`, and `effort` as `pi --thinking <level>`
  (`off` to `xhigh`). The two models above are what Jacob's own Copilot lists. Use the work plan's,
  and prefer its strongest coding model for `copilot`. A Claude profile names a Claude Code model
  (`opus`, `sonnet`). No Fable. The template's `claude` and Fable `reviewer` go. See [The starting
  config](#the-starting-config-and-why).
- **`budgets`.** The month's two allowances, the API key's in dollars and Copilot's in AI credits:
  Home says what's left of each ([Spend on the board](#spend-on-the-board)). Every profile here is
  billed (`billing` is `api` unless it says), so none says `subscription`.
- **The repo.** `"private": true` and `worktreeSetup`: [Private by default](#private-by-default).
  `branchPrefix` (`"jacob/"`) only if the team names branches that way. An import's Linear branch
  name already has the workspace's prefix.
- **The repo's settings and cap.** `settings` holds what every project on the repo shares: the test
  command from step 6, `prs=on`, `review.rounds=2`. Every project on it, and every issue in it with no
  project, takes them unless the project sets its own. `agents: 2` caps the agents running in the
  repo at once, across all its projects, however many each project allows
  ([config.md](config.md#a-repos-settings)).
- **`cwd`.** With one work repo, point `cwd` at it. An issue with no `repo` label then still works in
  a worktree of it, and the leak check covers it, which matters for Linear imports today (DEV-16765).
  With `~/Dev` such an agent would work in `~/Dev` itself, with no worktree.
- **`linear`.** Each Linear project maps to a board project of its own (`projects`), and the Linear
  team to the repo's project for strays (`app-misc`), so no import lands with no project (DEV-16762):
  [Several Linear projects](#several-linear-projects-on-one-repo).

**It worked when** `~/Dev/board-screen/bin/issue list` answers without a config error.

### 8. The Linear key

As [setup.md](setup.md#linear) says: a personal key with **Read** only, for only the team's Linear
teams, in the keychain:

```sh
security add-generic-password -s board-screen-linear -a <workspace> -w
```

It asks for the key.

**It worked when** `security find-generic-password -s board-screen-linear >/dev/null && echo stored`
prints `stored`. Don't use `-w` to check: it prints the key.

### 9. The runner and the screen

The runner reads the config when it starts, so restart it after every change to the config:

```sh
~/Dev/board-screen/bin/issue runner restart
```

Open the screen with `cmd+j` (or `~/Dev/board-screen/bin/board-screen`).

**It worked when** the screen's top line has no `◌` mark: no `runner failing`, `dotfiles lack …`, or
`gh` complaint (the runner checks `gh auth status` at start). It doesn't check the Linear key yet: the
runner reads it only when an imported issue needs it, so a clear top line says nothing of the key.
Step 8's check does, and your first `I` (day one) tells you for sure: without a key it says `no
Linear key in the keychain`.

### 10. The projects

One board project for each Linear project you work on, and one for the repo's strays
([below](#several-linear-projects-on-one-repo)). A project is a thread in the team's channel.
Projects and their labels are posted as you, with the dotfiles' `vb-as`. For each one (here the
Linear project "New sign-up flow", slug `signup`, the same slug as in the config's `linear.projects`):

```sh
vb-as jacob post eng "$(printf 'New sign-up flow\n\nThe Linear project, in the app repo.')" --label kind=project --label project=signup --label repo=app
```

That's all a project needs: `test`, `prs=on` and `review.rounds=2` come from the repo's `settings`
(step 7), and the repo's `agents: 2` caps the agents across its projects. A label on the project
overrides the repo's for it alone (`vb-as jacob label <id> review.rounds=3`, `<id>` what `post`
printed), and `agents=1` on one keeps it to one of the repo's two.

Then the same for `app-misc` ("App: the rest"). If the Linear project
has milestones, bring them, so they're in Linear's order before the first import (an import makes a
missing one itself, but only that one; [linear.md](linear.md#milestones-from-linear)):

```sh
~/Dev/board-screen/bin/issue milestone linear signup
```

Don't make them by hand with `issue milestone new`: those aren't tied to Linear's (one of the same
name is taken as Linear's, but nothing else is).

**It worked when** `issue list --project signup` answers (`no issues`, not `no project`), the
projects are there on the board (`b` says `No issues yet` while they're empty, so look in its filter
row: `f`, `l` to `project`, `j` through them), and `issue milestone list --project signup` shows
Linear's milestones in Linear's order.

### 11. Before the first issue

- `git -C ~/.dotfiles status --short` prints nothing.
- `git -C ~/Dev/app status --short` prints nothing: no `.board/` folder, nothing untracked.
- `gh auth status` is logged in, and the screen's top line is clear.

## The starting config, and why

There are two budgets: the Claude API key, $300 a month, and Copilot's credits, about 50,000 a month
($500 at 1 credit = $0.01), mostly unused. Both charge by the token: since 1 June 2026 Copilot
prices each model's input, cached and output tokens, as the API does. So a long worker session uses
up credits just as it would the API key. The starting config puts **the workers on pi through Copilot
and the reviewer on Claude through the API key**:

- **The worker is most of the cost.** Here a worker was about $2 of a typical issue's $2.90 (below),
  and the long tail is long worker sessions. Most of that belongs on the bigger budget, the one that
  goes unused. It's still money: about 110 to 170 credits a typical issue, more for a long one
  ([What an issue costs](#what-an-issue-costs)).
- **The review wants another model anyway** ([config.md](config.md)): a Copilot model writing and a
  Claude model reviewing is a real second opinion, at about $0.50 a review on Sonnet.
- **The other way round** makes sense if the plan's Copilot models do worse at long agentic work than
  Claude: a weak worker costs more in rounds and your time than its tokens. Then make `opus` the
  default and the reviewer a Copilot profile. Day one tells you which.

Either way, how many turns and how many tokens a pricey model reads is what the rest of the table is
about.

| Setting | Start with | Why |
| --- | --- | --- |
| worker profile | `copilot` (pi, the plan's best coding model) | Off the API key, onto Copilot's credits. Its rates are on GitHub's models and pricing page: compare before you pick. Keep `opus` (Opus 5.5, named outright so Claude Code's default doesn't decide) for an issue Copilot's model gets wrong (`A`, then pick it): about $2 a worker here |
| reviewer | `sonnet` (Sonnet 5.5, on the API key) | Another model than the worker's, so a second opinion, at about a quarter of Fable's cost: about $0.50 a review, against $1.85 on Fable |
| Fable | not in the config | Twice Opus's price per token. Add a profile for one hard issue, by hand |
| `agents: 2` | on the repo's entry, **across all its projects** | Caps how much runs at once, so how fast money goes. Reviewers count toward it too. The repo's cap holds however many projects share the repo, beside each project's own (`agents=1` on a project keeps it to one of the two) |
| `review.rounds=2` | in the repo's `settings`, not the default 4 | One review, one fix, a second review, then yours. Here an issue had 1.7 reviews on average, and the long tail (7 rounds) is where the money goes |
| `review.you` | on (the default) | Nothing reaches a PR without your `a` |
| `pr.open` | `auto` (the default), unless the team wants PRs when you say | `manual` parks what you approve instead of opening its PR: committed, nothing pushed, at the top of Done (`⏸ parked · branch · 3d`), and its Linear issue stays put until the PR merges. `O` (or `issue pr DEV-n …`) opens it later, rebased onto the latest main, tested and checked first. Choose `manual` when the team takes PRs in batches or by release, when a change must wait for a teammate's, or while you'd rather review several finished issues before any of them reach the team. It costs a turn at `O` (the agent writes the description then) rather than at your approval ([Parked](review.md#parked-approved-its-pr-opened-later)) |
| keeper | `copilot-small` (pi, a small Copilot model) | It can't be turned off (DEV-16768). It runs at most once an hour after issues go Done, which with PRs is when their PR merges: about $1 a run on Fable here, about 12 credits on Copilot's Claude Haiku 4.5, and less on Haiku 5.5 if the plan has it. A short turn that only reads, so a small model will do |
| tests | `test=` the unit tests, quiet | However you set it, agents' test commands queue for the machine's [test slots](config.md#the-hook-any-repos-tests) with a worker cap, with nothing added to the repo. Work repos have no test cache, and shouldn't get one: board-screen's (Turborepo, and its evidence via `bin/test-slot`) would mean committing board files to the team's repo. So the reviewer and the PR's opening each run the tests again. What costs tokens is how much the output says, since agents read it: pick a reporter that prints failures, not every test |
| `effort` | unset | A profile's `"effort": "medium"` (pi: `--thinking`) is the next lever if a month runs hot |

### What an issue costs

Measured from the Claude Code transcripts of 178 of board-screen's own issues on Jacob's machine
(16 Dec 2026), each turn's tokens priced at the API's list prices. The worker ran on Opus 5.5 and the
reviewer on Fable 5.2, with 4 rounds:

| | median | mean | 1 in 10 over |
| --- | --- | --- | --- |
| as run here (Opus worker, Fable reviewer, up to 4 rounds) | $4.85 | $7.61 | $18.70 |
| the same tokens, Opus worker + Sonnet reviewer, at most 2 reviews | **$2.90** | **$4.40** | **$9.40** |
| the same tokens, all on Sonnet | about $1.50 | about $2.30 | |

With the worker on Copilot, the API key pays for the reviews: **about $0.50 to $1 an issue** (one or
two Sonnet reviews), so $300 covers a few hundred issues' reviews, less whatever you use `claude`
for yourself on the same account. If you go the other way round (Opus workers on the API key), **expect
about $3 to $5 an issue**, $10 or more for one in ten: 60 to 100 issues a month.

In Copilot credits, the same worker tokens re-priced at the rates on GitHub's
[models and pricing](https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing)
page (December 2026; 1 credit = $0.01):

| the worker on Copilot's | median | mean | 1 in 10 over |
| --- | --- | --- | --- |
| Claude Opus 5.5 | about 170 credits | about 315 | 750 |
| GPT-5.3-Codex | about 110 | about 225 | 550 |
| Claude Sonnet 5.5 | about 85 | about 160 | 375 |

So 50,000 credits is roughly 150 to 300 issues' workers a month, depending on the model. The Claude
rows are the closest to true, since the tokens were counted by a Claude model. A GPT model counts
tokens its own way and works differently, so its row is the roughest. Day one gives the first real
number (below). For the first week, a sensible pace is **two or three issues a day** either way.

Take it as rough:

- board-screen is heavy for an agent: long docs and briefs, and a big test suite. A small fix in a
  work repo may cost less, but an unfamiliar codebase means more reading.
- Nearly half of a worker's cost is cache reads: a long session re-reading its context. A fresh
  issue costs less than one that drags on.
- The re-priced rows assume another model would use the same tokens. Sonnet may take more turns.
- The PR stage adds turns these numbers barely have: the PR's description, failing checks sent to
  the worker, teammates' feedback you send on.

### Where you see what you've spent

- **The Claude Console**, Usage and Cost (`platform.claude.com`). Spend limits are there too, with
  an email when spending reaches an amount you choose. With a Console login, the Claude Code
  workspace shows your own key's spend.
- **Copilot's credits**: GitHub's usage page (your account's Settings → Billing and licensing →
  Usage, or the org's billing pages if the org pays), which shows AI credits by model.
- **What stops Copilot spending.** On Copilot Business and Enterprise each seat adds 1,900 or 3,900
  credits a month to a pool shared by the whole org, and **paid usage past the pool is on by
  default**. So check with the admin that the 50,000 is a **user-level budget** on you: GitHub says
  those always stop at their limit. If it's only your share of the pool, your agents can draw on
  your teammates' credits and then on paid usage.
- **One agent:** `/cost` in a Claude Code tab (its own count, for that session). pi shows its own
  token count in its footer.
- **The board**: what each issue's agents spent, and the month so far against the budgets
  ([Spend on the board](#spend-on-the-board)).

Look at both daily for the first week, and compare them with the issues done.

### Spend on the board

At work, agents spend two allowances: the Claude API's (dollars, a monthly budget) and GitHub
Copilot's (AI credits, through pi's `github-copilot` provider). The board counts what each issue's
agents spent from their transcripts on disk (DEV-16807) and shows it in four places:

- **A Done issue's thread**: its header says what its agents spent, with its review's part:
  `Done · ~$2.40 (review ~$0.60) · …`.
- **Its landing's line** in that thread ends with the whole: `✓ you approved · merged into main (3 commits) · ~$2.40`.
- **Home**, beside the Projects heading, says the month so far against the budgets:
  `this month ~$84 of $300 · $216 left · Copilot ~4,120 of 50,000 credits · 45,880 left`. Only what is
  billed shows, so a machine whose profiles are all a subscription has no line.
- **`issue cost [--project p] [--since 2026-12-01] [--by day|month]`**: a table, a row an issue (its
  worker, its review, the whole), a row a project's keeper, and the total; with `--by`, a row a day
  or a month. `--json` for the numbers.

Every figure is an estimate, and says so (`~`): tokens times list prices, no discounts.

#### Where the numbers come from

Each harness writes what each reply used into its transcript:

- **Claude Code** (`~/.claude/projects/<folder>/<id>.jsonl`): input, output, cache reads and cache
  writes (5-minute and hour apart), the model, fast mode, and web searches. A reply is written once per
  content block, so its message ID counts once. A subagent's transcript (`<id>/subagents/`) counts
  with its session.
- **pi** (`~/.pi/agent/sessions/<folder>/<time>_<id>.jsonl`): input, output, cacheRead, cacheWrite,
  the provider and model, and pi's own `cost`.

An issue's worker and its reviewers all run in its worktree, and both harnesses keep a folder of
transcripts per working folder, which stays after the worktree is removed. So an issue's transcripts
are that folder's (`src/spend.ts`): no label records a reviewer's session, and issues done before
this was built count too. A session whose brief starts `You're reviewing` is a review; any other there
is the worker's. A session Jacob opens by hand in an issue's worktree counts as its worker's. A
project's keeper runs in the repo itself, among Jacob's own sessions there, so its sessions are told
by their brief, which names the project.

A reply with no usage (a harness that doesn't record it) is said beside the figure (`~$1.80 + 12
replies unknown`), or is the figure (`unknown`) when nothing else was counted, on the day it was
written, so `--since` and Home's month keep it too. A model the price list doesn't have is counted
and said (`+ 3 replies unpriced`, `price unknown`). Neither is ever guessed.

What was read is kept in the state folder's `usage.json`, with how far each transcript was read, so
a look reads only what was written since. The first look on a machine reads every transcript once.

#### Prices

One place, `src/prices.ts`, with where each list was copied from and when:

- **The Claude API**: dollars a million tokens per model, a 5-minute cache write at 1.25× input and
  an hour's at 2×, Haiku 5.5's long-prompt prices over 100,000 tokens, fast mode at 2×, US-only
  inference at 1.1×, web searches at $10 a thousand. Another provider through pi (a gateway, a local
  model) is priced at what pi said it cost.
- **GitHub Copilot**: since June 2026 Copilot charges AI credits by the token (1 credit = $0.01),
  per model, against the plan's monthly credits, not
  premium requests. So a turn through pi's `github-copilot` provider is priced from its tokens with
  GitHub's own table, long-context tiers included; pi's own `cost` for it (the provider's list price)
  isn't used. A model GitHub's table doesn't have shows as turns: `Copilot: 12 turns`. Copilot
  Pro and Pro+ annual plans still on premium requests are counted the same way, in credits: pi marks
  only a request that follows a person's message as theirs (`X-Initiator: user`), which is what a
  premium request was, and `issue cost --json` gives that count (`prompts`), but the board doesn't
  price it.

When a price changes, change the table and the date in its first comment.

#### Billing and budgets

A profile says how it is paid for: `"billing": "api"` (the default) or `"subscription"` (Claude
Max: its tokens are shown, `1.2M tokens`, never a price, and it isn't in Home's line). Copilot is
told by the transcript's provider, whatever the profile says. `budgets` gives each allowance a
month: `{ "api": 300, "copilot": 50000 }`, dollars and credits ([config.md](config.md)). Days and
months are local time; Copilot's credits reset at 00:00 UTC on the 1st, so a few hours either side
of it can fall in the other month.

### What's different with a pi agent

The board treats pi as it does Claude Code, with these differences (pi was tried end to end against a
real pi in DEV-98, [agents.md](agents.md)):

- **Trust.** The dotfiles' `agent-trust` trusts `~/Dev` for both (`~/.pi/agent/trust.json` for pi),
  and their `lib.spawn` trusts each new worktree under it before its tab opens, so neither stops at a
  trust prompt. Outside `~/Dev` the Claude reviewer does ([step 6](#6-the-work-repo)).
- **Transcripts.** pi's session is `~/.pi/agent/sessions/<folder>/<time>_<id>.jsonl`, found from its
  `resume` label: the thread's live steps, its last reply and the stuck check's progress read it.
- **Messages.** A message to a pi agent counts as delivered when its prompt box empties, not when its
  transcript shows it, so a delivery called failed is never claimed late ("reached the agent after
  all" never comes for pi).
- **Resuming.** Rex resumes it with `pi --session <id>` (the dotfiles' `rex.ts` extension tells Rex
  how), and resurrecting does the same.
- **`issue ready`.** The same: the brief tells it the command, and pi runs it with its bash tool.
- **Errors.** A Copilot rate limit or overload shows as `error` while pi retries. The board ends the
  turn only once the error has lasted 30 s. A turn that ends there is posted, and the issue is yours:
  write to it to carry on, or `A` it to `opus`.
- **Instructions.** pi reads `AGENTS.md` or `CLAUDE.md` in the folders above where it starts, so the
  repo notes in `~/Dev/.worktrees/<repo>/CLAUDE.md` ([Private by default](#private-by-default))
  reach it too.
- **Test slots.** The same hook, as an extension the board starts it with (`pi -e`), where Claude Code
  gets a settings file (`--settings`): neither touches the repo.
- **No permission prompts.** pi runs any command without asking. The brief's rules (no push, the
  board stays private) and the leak check before every push are what hold it, as they hold a Claude
  agent.

## Linear at work

The board reads Linear and writes nothing to it ([linear.md](linear.md)).

- **The key**: Read only, in the keychain (step 8). Never in a file, an issue or a thread.
- **Where an import lands**: `linear.projects` maps each Linear project to its board project, and
  `linear.teams` the Linear team to the board team and the strays' project (step 7).
- **Bringing an issue in**: `I` on the board (paste its link or key), or
  `issue linear ENG-482` (in Backlog; `--status todo` only when you mean it to start). Its milestone
  comes with it, Linear's (made on the board if it isn't there yet). Then give it its repo, which the
  import doesn't set yet (DEV-16765):

  ```sh
  issue edit JB-12 --repo app
  ```

- **Assign it to yourself in Linear first.** The look asks whether to carry on only when an issue
  that was yours in Linear is reassigned to someone else (`src/linear-look.ts`). An issue that was
  never yours gets no question when someone else takes it, just a `◇ … is now sam's in Linear`
  event in its thread. Nothing warns you that you're working on someone else's issue.
- **What syncs back**: nothing from the board. The PR carries the Linear key: its title is `ENG-482
  <title>`, its branch is Linear's suggested name, and its body says `Closes ENG-482`. So the team's
  Linear GitHub integration moves the Linear issue (to in progress or review when the PR opens, Done
  when it merges, by the team's settings), as it would for any PR of yours.
- **What comes in**: every 5 minutes the runner looks at each open imported issue, and teammates'
  comments, state changes, renames and reassignments appear in its thread as `◇` events. A cancel,
  Done or reassignment is a question in Needs you. Nothing moves by itself, and nothing reaches the
  agent, with one exception: an issue moved to another milestone in Linear moves here too, unless you
  moved it here yourself. A milestone renamed or reordered in Linear isn't followed yet: `issue
  milestone linear <project>` again catches up.
- **If members can't make keys**: `issue new` by hand, then `issue edit JB-12 --linear ENG-482`, which
  sets the key from the text alone. The PR is still named by it.

## Several Linear projects on one repo

Often there are several Linear projects ("New sign-up flow", "Discounts page") on one repo, plus odd
issues in none. Use **one board project per Linear project**, even when several share a repo, mapped
in the config's `linear.projects`:

- **Board milestones are the Linear project's milestones.** `issue milestone linear <project>` brings
  them, an import brings its issue's, and the current one's issues start first
  ([agents.md](agents.md#start-order)).
- **To see everything in one codebase**, use the all-issues board (`b`) with the filter row's repo
  field: `f`, `h`/`l` to `repo`, `j`/`k` to the repo, `enter` ([screen.md](screen.md#search-and-the-filter-row)).
  It goes by each issue's `repo` label, so give imports theirs (DEV-16765).
- **The repo's settings are every project's**: `test`, `prs=on` and `review.rounds=2` in its entry's
  `settings` (step 7), so they're set once and can't drift apart. A project sets a label of its own
  only to differ.
- **The repo's `agents` cap counts across its projects** (step 7), beside each project's own: an
  agent starts only when both have room. With `agents: 2` on the repo, three projects can't run more
  than two agents in the same code at once. The screen's status line and `issue next` say which cap an
  issue waits on (`claude starts when one of the app repo's 2 agents finishes`).
- **Odd issues in no Linear project** go in a project per repo for the strays (`app-misc`, the Linear
  team's project in step 7), so they show together. One left with no project still gets the repo's
  settings, by the folder it works in (its `repo` label, else `cwd`).
- **Non-code things** ("ask Sam for the API key") are to-dos (`t`), not issues. An issue that waits
  on one says so (`issue needs`), and the to-do is in Needs you.

**An issue with no project gets its repo's settings** (DEV-16777): with `prs=on` in the repo's
`settings`, an approved one goes to a draft PR as any other, where before it got the defaults and
landed on your local main (DEV-16762). That holds only while its folder is the repo's: its `repo`
label, or `cwd` pointing at the repo, as step 7 has it. Still give every work issue a project
(`--project`, or `issue edit --project app-misc`), so it's seen with the rest.

## Private by default

The board is Jacob's own tool. Its keys (`JB-12`), its name and its address must never reach what the
team sees: commits, code, comments, branch names, files, PR titles and bodies
([setup.md](setup.md#the-internal-only-rule)). The team sees the Linear key or no key. Step by step:

| Where | What keeps it private |
| --- | --- |
| the repo's entry | `"private": true`: agents' briefs carry the rule and don't open with the board's key, the reviewer makes a breach a finding, and the leak check runs before anything is pushed. `prs=on` does the same anyway: set both |
| a new worktree | `worktreeSetup` in the config. **Never a committed `.board/` folder**, which names the tool in the team's repo |
| repo-specific notes for agents | never in the repo (no `AGENTS.md` or `CLAUDE.md` commit). Claude Code also reads `CLAUDE.md` in the folders above where it starts, so a `~/Dev/.worktrees/<repo>/CLAUDE.md` reaches every agent and reviewer there without touching the repo (`/memory` in an agent's tab lists it) |
| branches | Linear's branch name, else a slug of the title (`branchPrefix` before it), never `issue-<n>` once `prs=on` |
| commits | the briefs' rule; the leak check reads every commit message and added line before the PR, and again after the rebase |
| the PR | `ENG-482 <title>` or the title alone; the worker writes the body for the team, and it's checked too. It's opened as you, as a draft |
| the team key | unlike anything in the team's world (step 7), or the leak check flags Linear keys |
| the dotfiles | nothing work-specific: `git -C ~/.dotfiles status --short` stays empty |
| the board, tabs, worktrees, logs | on the laptop only, at `127.0.0.1` |

The leak check refuses a push and says why in the issue's thread: the worker is told to fix it, or the
description is asked for again. Read the diff (`gd`) before your `a` all the same.

## When the lid closes

macOS stops every process while it sleeps, and starts them again on waking. Nothing is lost:

- **The board server** carries on where it was, with its data in SQLite on disk.
- **The runner** carries on with its next look. It counts as alive by its process, not by its
  heartbeat's age, so it isn't restarted. A Linear look that fails while the network comes back is
  said once on the top line, and a GitHub poll once in the runner's tab (the top line only for an SSO
  or rate-limit refusal). Each is tried again at its next turn: GitHub's in a minute, Linear's in 5.
  Requests made while it slept (a message, an approval from the screen) wait in the queue and are
  acted on by its first look.
- **An agent mid-turn** pauses with the Mac, and its turn carries on when it wakes. A request to the
  model in flight when it slept may have dropped: Claude Code retries, and usually goes on by itself.
  If it gives up, its turn ends with an error in its tab. Then write to it (`enter`, then "carry on")
  and it starts a new turn. pi, which runs the workers here, is the same to you: an error that lasts
  30 s ends the turn, and it comes to you ([pi](#whats-different-with-a-pi-agent)).
- **A keeper run the lid cut off** is closed on waking as `<project>'s keeper ran past 30 minutes
  without an update`: its clock counts the sleep. It's one of the three failed runs in a row that stop
  the keeper until something new lands (or `u`), so one after a night is nothing to act on.
- **No false alarms on waking** (DEV-16805): the runner sees the sleep as a gap between its looks (it
  looks once a second; a gap of more than 2 minutes was a sleep) and keeps when it woke in its
  heartbeat. The stuck clocks count from no earlier than that ([agents.md](agents.md#stuck-agents)): an
  agent that was working when the lid shut isn't `⚠ working 600m` the moment it opens, and isn't
  marked unless it's still quiet 20 minutes after the waking and past its project's limit counted
  from it.

### Keeping it awake while agents work

With `"keepAwake": true` in the config ([config.md](config.md)), the runner holds `caffeinate -i`
while it has agents or reviewers at work, and lets go when the last one finishes, so a laptop left
open on the desk doesn't idle-sleep in the middle of a turn. It's off unless the config says: the mini
never sleeps, and doesn't need it.

**It does nothing for a shut lid.** `caffeinate -i` stops idle sleep only; closing the lid still
sleeps the Mac (unless it's on power with an external display, in clamshell mode). An agent mid-turn
when the lid shuts pauses with it, and carries on when the lid opens, as above.

What to do: close the lid when you like. To keep agents working through a meeting, keep it open on
power, with `keepAwake` on. On opening, look at Needs you.

## Day one: one small issue, end to end

Before anything bigger, take one small, low-risk Linear issue all the way: a copy change, a missing
test, a small bug with an obvious fix. Pick one where a mistake costs nothing.

1. **In**: assign it to yourself in Linear. `I` on the board and paste its link, then
   `issue edit <key> --repo app` (its milestone, if it has one in Linear, comes with it). Read its thread: Linear's text, and its
   comments folded under `◇`.
2. **Agent**: `A` (the `copilot` profile), then `>` to Todo. Watch it start: a worktree in
   `~/Dev/.worktrees/app/<Linear branch>`, the setup's log in
   `~/.local/state/board-screen/worktrees/app/<branch>.log`, a tab named after the issue.
3. **Review**: it hands off, the Sonnet reviewer reviews, and the issue comes to you. Read the diff
   with `gd` (Hunk): check the commit messages and comments carry no `JB-` key. A reviewer waiting at
   a question in its tab (a trust or permission prompt) shows only as `⚠ reviewer` on the issue's card
   in `b`, not in Needs you, so if a review seems to take long, look there and answer it in its tab
   (`JB-12 review`, in the Rex session named after the project).
4. **Approve**: `a`. The worker writes the PR's description, then the runner rebases onto
   `origin/main`, runs the tests, runs the leak check and pushes. Home shows `● PR #n` when it's
   yours. Open it on GitHub. Check the title (`ENG-482 …`), the branch, and the body.
5. **Ready**: when it reads well, `a` again (or "Ready for review" on GitHub). Teammates' comments
   come to the worker for its view, then to you. Only your go (`x`) sends it work.
6. **Count it**: look at the Console's spend and Copilot's usage page for the day, against the one
   issue, and at what the board counted for it (its thread's header, `issue cost --since <today>`). That's the first real number for the worker's credits, to set against the estimate above
   (about 110 to 170 for a typical issue). A long session burns credits as it would API money. Judge
   the Copilot worker too. If the review found much to fix, try the next issue on `opus`.

If it went well, take two or three more the next day. The repo's `agents: 2` holds across its
projects, however many have work in Todo.

## The version it runs

The laptop runs a tagged version, `v1.0.0` to start with, and moves only when you move it.
[CHANGELOG.md](../CHANGELOG.md) says what each version brings and what rolling back from it needs.

### Why it stays put

The runner moves itself to new code when the local `main` moves past what it runs
([runner.md](runner.md), "Onto new code after a merge"), and it reads the local `main` as it stands,
never `origin`'s. On the lab, `main` moves because the board lands work into board-screen. Here it
doesn't: no project here is on board-screen, and nothing the runner does fetches or merges into it
(a landing, a fetch and a merged PR's catch-up touch only the configured repos, the team's). So `main`
moves only when you move it, and:

- **Don't `git pull` in `~/Dev/board-screen`.** Step 5 took away `main`'s upstream, so a pull says
  `There is no tracking information for the current branch` and does nothing. If it ever does pull,
  the runner moves to `origin/main` within a minute: [roll back](#rolling-back).
- **Don't add board-screen to this laptop's `repos`**, or a landing there moves `main`.
- **Don't commit on `main` there.** A fix for the laptop goes in on the lab and comes as a tag.
- The screen and `bin/issue` run from `~/Dev/board-screen` as it's checked out, which is `main`, so
  they're the same version as the runner.

The dotfiles aren't pinned: `git -C ~/.dotfiles pull` brings their newest, and board-screen calls
into them by name. The runner checks those names when it starts (its tab, and the screen's top line,
say `dotfiles lack …`). A version's entry says when it needs a newer dotfiles.

### Updating to a newer tag

At a quiet moment: no issue landing, being reviewed or starting. Here v1.0.0 to v1.1.0. First
`git -C ~/Dev/board-screen status --short` should print nothing. Fetch the tags and read the new
version's entry, its **Updating** and **Rolling back** above all:

```sh
cd ~/Dev/board-screen
git fetch --tags origin
git show v1.1.0:CHANGELOG.md | less
```

Then back up the board, move `main` to the tag, and install the packages if they changed:

```sh
bin/board-server backup ~/board-backups/before-v1.1.0
git merge --ff-only v1.1.0
git diff --quiet v1.0.0 v1.1.0 -- package.json package-lock.json || npm ci
```

What restarts:

- **The runner, by itself.** Within about a minute (its next look at `main`, once nothing is in
  flight) it checks v1.1.0 out in its other checkout, starts it beside itself on trial, and hands over
  after 30 s of clean running. If the new one fails, the old one carries on, healthy, so the top line
  has no `◌` mark: what says so is a row at the top of Needs you, `the runner didn't move to
  <commit>: <why>`, and a `runner: …` error line under the top line. A version that changes nothing
  the runner loads (the screen or the docs alone) leaves it where it is.
- **The screen**: its top line says `new version: reopen to update`. `q` at Home, then `cmd+j`.
- **The board server**, only when the entry says so (its code or `@vercel/board` changed):
  `bin/board-server restart`.
- **Agents** at work carry on. Their `issue` command comes from the runner's checkout, so it's the new
  version once the runner has moved.

**It's healthy when**:

- `git -C ~/.local/state/board-screen/runner-checkout describe --tags` prints `v1.1.0` (still `v1.0.0`
  only when the entry says the runner didn't change);
- `bin/issue runner start` says `the runner is running (process …)`;
- the reopened screen's top line has no `◌` mark and no `new version`, and nothing in Needs you is
  about the runner (`the runner didn't move to …`, `runner failing: …`);
- the next issue goes through: it starts, its review comes, and approving pushes its PR.

If the move failed, or the new version misbehaves, roll back.

### Rolling back

To the previous tag, here from v1.1.0 to v1.0.0. Read v1.1.0's **Rolling back** first: it says what
v1.1.0 leaves that v1.0.0 wouldn't understand, and what to do about it before the old version starts.
`git -C ~/Dev/board-screen status --short` should print nothing: the reset throws away what it lists.
Then `main` goes back to the previous tag, and the runner with it:

```sh
cd ~/Dev/board-screen
git reset --hard v1.0.0
git diff --quiet v1.0.0 v1.1.0 -- package.json package-lock.json || npm ci
bin/issue runner restart
```

The runner never moves backwards by itself, so the restart does it: it says `main no longer has the
commit the runner ran, so it runs main (…) now`, checks v1.0.0 out in its other checkout and starts it
there. Then reopen the screen (`q`, `cmd+j`), and `bin/board-server restart` if the server changed. A
restart cuts off a landing in flight, which says so in the issue's thread: do it at a quiet moment.

**It worked when** `git -C ~/.local/state/board-screen/runner-checkout describe --tags` prints `v1.0.0`
and the screen's top line is clear.

**What a newer version can leave behind.** For v1.0.0 there is nothing: it's the first tag, and there
is no earlier version to roll back to. For later ones, each entry's **Rolling back** says, and these
are the places it can be:

- **The config.** An older version refuses a repo `settings` key it doesn't know: the runner won't
  start, and the top line says `… isn't a project setting`. Take the key out before the restart. Keys
  it doesn't know at the top of the config are ignored.
- **The board's database.** It's `@vercel/board`'s file. A version that moves to a newer
  `@vercel/board` may change it so the older can't read it. Then restore the backup you took before
  updating ([setup.md](setup.md#where-the-board-lives-and-backups)), losing what happened on the board
  since: say so in the entry before tagging such a version.
- **Labels and replies.** An older version ignores a label or reply kind it doesn't know (what it was
  for stops), but would misread one whose meaning changed: the entry says.
- **The state folder.** The cost cache is read again when its format differs. Any other format
  change: the entry says.

## Not built yet

- The import sets no repo (DEV-16765).
- An issue with no project and no `repo` label, with `cwd` pointing elsewhere than the repo, gets no
  repo's settings, so it lands on local main (DEV-16762).
- The keeper can't be turned off (DEV-16768).
