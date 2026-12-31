# Agent Flows

A mod for the [Herdr](https://herdr.dev) desktop app that runs workflows of coding agents. You draw a workflow as nodes and wires on a canvas, a tab in a Herdr space, and run it on a git repository. Each agent works in its own terminal with the program, model and instructions you gave it. The mod gives each agent's result to the next one, and stops where you want to approve.

[![Two recordings of the Agent Flows canvas, one above the other. Above, one message to the pilot makes a workflow with a Planner, a Plan verifier, an Approval, a Local Builder and a Local Reviewer. Below, the same workflow is made by hand. Both end with an approved plan.](docs/pilot-demo.gif)](docs/pilot-demo.mp4)

The same workflow, made with the pilot in 12 inputs and by hand in 119. Each took about 2 minutes. The pilot is real and the node agents are simulated. The input is scripted, long instructions are pasted, and the recording plays at 2.7 times its real speed. The [MP4](docs/pilot-demo.mp4) has twice the resolution.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/preview-light.png">
  <img alt="The Full feature example on a canvas: a request, a Planner, a Plan verifier, an approval, a Builder, a Verifier and a pull request" src="preview.png">
</picture>

- **Runs do not touch each other.** Each run gets its own git worktree and branch. You can also run in your own folder.
- **You approve the plan.** An Approval node stops the run, shows the plan, and takes your changes or your approval.
- **Reviews go back.** A wire back to an earlier node is a loop with a limit. At the limit the run asks you.
- **The pilot** is an agent session for each canvas. Ask it in plain words for a workflow, or for work on a run. It shows its draft on the canvas, and you keep or drop each change.
- **Agent programs:** Claude Code, Codex, Antigravity, OpenCode, Pi, Amp, Cursor Agent and GitHub Copilot CLI. One workflow can use several.

[docs/guide.md](docs/guide.md) describes every part in detail, and [docs/workflows.md](docs/workflows.md) the file formats. [RECIPE.md](RECIPE.md) is the brief to build the mod from an empty folder.

## Requirements

- The Herdr desktop app. The mod is tested with Herdr 0.1.21 on macOS. On Linux (Ubuntu, Herdr 0.1.21) the tests pass, and with Claude Code a whole run (plan, approval, build, review), an agent's question, the process list, the automatic clean-up and deleting a run work; pasting an image needs macOS. Windows is not tested.
- `git`, and a git repository for runs in worktrees.
- At least one agent program, installed and signed in. New nodes and 4 of the 5 examples use Claude Code. The pilot also uses Claude Code until you pick another program in its settings.
- Node 22.24.0 or later as `node` in your PATH, for the 2 command-line tools in the mod's `tools/` folder that the pilot and the agents run, and for the tests. With Node 24, use 24.24.0 or later: these 2 are the versions with the security fixes of December 2026.
- Optional: `gh`, the GitHub CLI, signed in. The Ready for review node and the status of pull requests need it. The examples Local plan and build and Code audit do not.

## Install

From the gallery, when the mod is there: open its page on [herdr.dev/mods](https://herdr.dev/mods) and give its address to a coding agent in Herdr, such as "add this mod: herdr.dev/mods/&lt;owner&gt;/&lt;name&gt;". The agent reads the files, tells you what the mod runs and reads, and copies the mod's folder.

From a clone of this repository:

```sh
scripts/install.sh
```

The script copies `mods/agent-flows` to `~/.config/herdr-app/mods/agent-flows`, or to `$HERDR_APP_HOME/mods/agent-flows`. Run it again to update. It stops and changes nothing when that folder has another mod. Herdr loads the mod at once.

Check the result with `herdr-app check ~/.config/herdr-app/mods/agent-flows`.

## First run

1. Open a Herdr space on a git repository.
2. Open the palette (cmd-shift-p) and pick **Agent Flows: New canvas**.
3. Give the canvas a name, pick **Local plan and build**, and press **Create canvas**. This example needs only Claude Code, and nothing in it goes to GitHub.
4. Press **Run ▸** in the canvas tab, write what you want, such as "fix: The quota page shows yesterday's number", and press **Start run**.
5. Watch the nodes. A click on a node of a run opens what it got and reported, and its chat icon opens its terminal. When an agent asks for a permission, its node gets a red border and a card with the question.
6. When Approval waits for you, click it, read the plan, and press **Approve** or send changes.
7. When the run is done, the work is on a local branch. Merge it yourself.

The first time an agent works in a folder, its program may ask if you trust the folder.

![A run of Full feature that waits for your approval, after its plan went back to the Planner once](docs/run.png)

## Examples

The New canvas dialog has these 5 workflows. An example names no model, effort or permission mode, so each agent uses your own settings of its program. Change any node in its settings.

### Local plan and build

A plan, your approval, a build and a review on a local branch, with Claude Code only. Nothing goes to GitHub. The reviewer's changes go back at most 2 times.

![Local plan and build](docs/examples/local-plan-and-build.png)

### Code audit

2 Claude Code agents read the repository at the same time, one for security and one for quality. A third writes one report on a local branch. It needs no GitHub.

![Code audit](docs/examples/code-audit.png)

### Quick fix

One Builder that opens a pull request, with no plan and no review, for a small change. It needs `gh` and a GitHub repository.

![Quick fix](docs/examples/quick-fix.png)

### Claude feature

The steps of Full feature with Claude Code only. A Planner writes a plan, a Plan verifier checks it against your request, and you approve it. A Builder opens a draft pull request, and a Verifier reviews it up to 3 rounds. Then the pull request is marked ready for review. It needs `gh` and a GitHub repository.

![Claude feature](docs/examples/claude-feature.png)

### Full feature

The same steps with 3 agent programs: Codex plans, Claude Code checks the plan and builds, and Antigravity reviews. It needs all 3 programs, `gh` and a GitHub repository.

![Full feature](docs/examples/full-feature.png)

## What the mod runs, reads and writes

Read this part before you install. The mod starts agents that can change your code. An agent has the rights that its program and your settings give it, and a Builder that opens a pull request pushes your branch to GitHub.

### Programs it runs

| Program | What for |
|---|---|
| Your agent programs (`claude`, `codex`, `agy` and the others) | the nodes and the pilot, in Herdr terminals. The pilot starts Claude Code with `--permission-mode auto`; its settings name another mode |
| `hc` | Herdr's own terminal tool: starts, reads, answers and ends the agents' terminals |
| `git` | worktrees, branches, status and diff, and `git fetch origin` before a run starts |
| `gh` | `gh api graphql` reads the status of pull requests; `gh pr ready` marks a pull request ready |
| `node` | `tools/check.mjs` checks a draft of the pilot, and `tools/handoff.mjs` gives work to a pilot. The agents run them |
| `/bin/sh` | starts one agent for each round, reads session files, and pastes images |
| `/bin/ps`, `/usr/bin/top`, `/usr/sbin/lsof`, `/usr/bin/id` | the list of processes that a run left. On Linux `/bin/ps` and `/proc` do it, with no `top` or `lsof` |
| `/bin/kill` | ends the processes of an agent whose work is done, or that you end in the list |
| `/usr/bin/perl` | writes a file only when nobody changed it in between |
| `/usr/bin/find`, `/usr/bin/stat`, `/usr/bin/tail` | find and read the session files of the agents |
| `/bin/ls`, `/bin/test`, `/bin/mkdir`, `/bin/mv`, `/bin/rm` | the mod's own files |
| `/usr/bin/defaults` | sets the folder where the macOS folder picker opens |
| `zenity`, `kdialog`, `powershell` | the folder picker on Linux and Windows, not tested |
| `osascript`, `sips` | save an image from the clipboard when you paste it in the pilot's prompt box |

### Network

The mod itself uses the network only through `git fetch origin`, `gh api graphql` and `gh pr ready`. It has no telemetry. The agents use the network as their programs do. The instructions of the Builder in Quick fix, Claude feature and Full feature tell it to push its branch and open a draft pull request.

### Files outside the mod's folder

| Path | What the mod does |
|---|---|
| `~/.config/herdr-app/agent-flows/` | keeps the canvases, runs, drafts and settings. [docs/guide.md](docs/guide.md) lists each file |
| `<folder of the repo>/worktrees/<repo>/af-<workflow>-<number>` | makes a worktree for each run, on a new local branch. `worktrees` in the data folder's `config.json`, or Herdr's `worktrees.directory` setting, names another place |
| `.agent-flows/` in the worktree, or in the canvas folder | writes the brief and the report of each round |
| `.git/info/exclude` of the repository | adds the line `.agent-flows/`, so git ignores that folder |
| `.claude/settings.local.json` and `CLAUDE.local.md` | copies them from the main checkout into a new worktree when they exist |
| `~/.claude/projects/<worktree>/memory` | makes a link to the memory folder of the main checkout, so Claude Code has the same memory in the worktree |
| `~/.claude/projects/`, `~/.codex/sessions/`, `~/.gemini/antigravity-cli/brain/` | reads the session files of its agents, to show their state and questions |

## Watch out

- **A new Planner or Verifier can stop for a permission.** With empty settings, an agent asks as your own settings say. Pick a permission mode in the node's settings to change that. The modes that skip checks let the agent run any command.
- **Done runs are removed after 3 days.** The mod deletes the run's record, its clean worktree and its local branch. It keeps a branch with commits that exist nowhere else when the run has no pull request, and a worktree with changes that are not committed. `"cleanup": {"expireAfterDays": 0}` in `config.json` turns this off.
- **Delete removes the branch.** When you delete a run or a workflow yourself, its worktree and its local branch go, also when the commits are not on GitHub.
- **Runs move on only while Herdr is open.** The agents keep working when you close the window, and the runs catch up when you open it again.
- **Request files start work.** Any program that can write in `~/.config/herdr-app/agent-flows/requests/` can start and approve runs.
- **Keep one copy of the mod, or rename the second.** See the next part.

## Rename the mod

The mod works in a folder with another name, also next to another copy, for example `mods/flows-two`. The copy has its own data folder `~/.config/herdr-app/flows-two/`, its own terminals, and `.flows-two/` in place of `.agent-flows/`.

Herdr reads `mod.json` as it is, so change `agent-flows` to the new name in these 5 places of the copy's `mod.json`:

| Line | Entry |
|---|---|
| 11 | `"mod": "agent-flows"` |
| 19 | `"name": "agent-flows"` |
| 25 | `"command": "agent-flows.pilot"` |
| 30 | `"command": "agent-flows.approve"` |
| 35 | `"command": "agent-flows.stop"` |

Change the titles too, so that you can tell the 2 copies apart in the palette. The mod's folder must stay directly in `mods/`. `scripts/install.sh` updates only `mods/agent-flows`.

## Keys

The mod needs no key bindings and has no `keys.json`. To open it with keys, add free ones to `~/.config/herdr-app/keys.json`, for example:

```json
{
  "global": {
    "cmd-alt-n": { "command": "mod.open", "args": { "name": "agent-flows" } },
    "cmd-alt-p": "agent-flows.pilot"
  }
}
```

In a canvas tab, Space or cmd-k adds a node, cmd-z takes an edit back (on Linux also ctrl-k and ctrl-z), ctrl-d duplicates, ctrl-g makes a frame, and Delete removes what you selected.

## Remove the mod

1. Stop the runs that work, and delete the runs whose worktrees and branches you do not need, in the **Agent Flows** tab.
2. Delete `~/.config/herdr-app/mods/agent-flows`.
3. Delete what is left, if you do not need it:
   - the data folder `~/.config/herdr-app/agent-flows/`
   - the worktrees of runs: `git worktree list` in each repository shows them, and `git worktree remove <path>` removes one
   - their local branches, which start with `feature/`, `fix/` or `chore/` and end with the run's number
   - `.agent-flows/` in each folder that you used as a canvas folder
   - the line `.agent-flows/` in `.git/info/exclude` of each repository
   - the `memory` links in `~/.claude/projects/` whose folder name has `worktrees` and `af-`. Remove only the link, not the folder it points to
   - keys that you added to `keys.json`

Pull requests and branches on GitHub stay.

## Tests

```sh
npm test
```

The tests need Node 22.24.0 or later and no packages. `node mods/agent-flows/tools/check.mjs <file>` checks a workflow file, and `herdr-app check mods/agent-flows` loads the mod once.

## License

[MIT](LICENSE)
