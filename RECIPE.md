# Agent Flows

A tab in a Herdr space becomes a canvas where you draw a workflow of coding agents as nodes and wires. You press Run, write a request, and the agents work one after the other in their own git worktree: a plan, a check of the plan, your approval, a build and a review that goes back until it is right. Each node shows the state of its agent, and the run asks you when it needs you. A pilot, an agent session under the canvas, draws and changes workflows from plain words.

![Agent Flows](preview.png)

## What you see

**The canvas tab**, top to bottom:

- **Top bar**, 48px high with a 1px line under it. Left: the space's name in the muted color, a slash, the canvas name in a text field 220px wide, and the runs menu ("1 running" with ◐, "1 needs you" with ●, or "Runs") as a pill. Right: icon buttons for Add node, Undo and settings, **Save** while edits are not saved, and **Run ▸** as a solid pill. Under 640px of canvas width the bar has 2 rows.
- **Notes row**, only while there is something to say: a problem of the workflow, what Save deletes, an error.
- **The grid**, which fills the rest. Each workflow has a light rounded lane with a dotted edge. The lane's title is "Workflow: Quick fix · 3 nodes" at the left. At the right are the count of its runs, or "No run yet", and the button **Show 1 run**.
- **Nodes** are one line and 40px high. An agent node is 210px wide with a 10px corner, the program's icon and its name. Request (130px, "IN"), Approval (140px, "OK") and Ready for review (120px, "PR") are pills with a short mark in place of an icon.
- **Wires** are smooth curves from a node's right edge to the next node's left edge. A loop is a dashed curve in the blocked color with a label such as "changes · 3 times (max)".
- **Prompt box**, centered at the bottom: one dim line, "Ask the pilot · / for commands", with the pilot's program icon.
- **Zoom control**, bottom right: −, the percent, +. The zoom goes from 40% to 160%.

**A run's section** opens inside its lane, under the recipe that you edit. It has the run's number, its request, its state and **Stop**, one line for each pull request, and a copy of the nodes with their states.

**The home tab**, "Agent Flows" with no canvas: the title and a solid **New canvas** button, then the canvases by space, every run, and the processes of runs. With no canvas it says "No canvas yet. A canvas is a tab where you draw a workflow of agents and run it. Press New canvas to make one."

**Dialogs**, centered on the window: New canvas (520 wide), node settings (760 wide), wire settings (680 wide), pilot settings (680 wide), canvas settings (680 wide), a run's node (760 wide), and a chat. All but the chat use 80% of the window height, and their title and buttons stay in view while the content between them scrolls. The chat is at 80% of the window with a 52px head over the agent's real terminal.

All colors are theme colors, so dark and light themes both work. Only frames have fixed colors: `#6ea8fe`, `#e5b440`, `#3fae6a`, `#f0787c`, `#b392f0` and `#2fb5a0`.

## How it behaves

**States of a node in a run:**

| State | What shows |
|---|---|
| not started | the name only |
| working | "◐ working" in the theme's working color, with "· round 2" from the second round |
| needs you | "●" and a border in the blocked color. An agent's question has a card under the node, 320px wide, with a button for each option |
| done | "✓ done" in the done color |
| stopped | "■ stopped" in the muted color |
| the API fails | "↻ retrying 3/10 · 20s", "◷ limit · resets 9:20am" or "◌ no output 14m"; the node still counts as working |

**The run.** The runner looks every 3 seconds. It starts a node when the wires it waits for have arrived. The agent gets one line, "Read and follow the brief in <path>". The brief has the job, the inputs, the output wires and the path of the report, a JSON file with one key for each wire. When the agent's turn ends and the report is there, the values go along the wires. When an agent stops with no report, the run needs you. When its terminal was closed, the agent starts again once in its own chat. A loop at its limit asks you for one more round.

**Clicks and keys on the canvas:**

- Double-click, right-click, Space or cmd-k opens a search box that adds a node. A drag from a node's right point to another node makes a wire; a drop in empty space offers the nodes that take the wire.
- A click selects a node, and its gear opens its settings. Hover shows the gear, the chat icon and the points.
- Scroll pans, cmd-scroll or pinch zooms, a drag on empty canvas selects several nodes.
- cmd-z and cmd-shift-z undo and redo. ctrl-d duplicates, ctrl-g makes a frame, cmd-a selects all, Delete removes.
- A click on a node in a run's section opens what it got and reported. On Approval it opens the plan as Markdown with **Send changes** and **Approve**.

**The pilot.** A request ends in a draft on the canvas: each change has a numbered pin and a row with the reason, **Keep** and **Drop**. Nothing is saved before Keep. For work on a run, it shows a card for each part and sends nothing before you press Send.

**Notifications.** Herdr shows a toast when a run needs you, fails or is ready for review. The canvas and the runner keep their state in files, so a reload of the mod or of Herdr continues the runs.

**What moves:** a run's section gets a highlight on its edge for 1.2 seconds when a click brings you to it. States and times change in place.

## Built from

- **One mod**, `mods/agent-flows/`, with `"place": "none"`. It is a tab (`tab.new` with `"mod": "agent-flows"`) and a dialog (`mod.open`). `main.js` draws a view by its `props`: `canvas` for a canvas tab, `settings`, `node` or `chat` in a dialog, the New canvas form in the plain dialog, and the home list with no props.
- **5 palette entries** in `mod.json`: Agent Flows, New canvas, Show or park the pilot, Approve the plan, Stop this run. The last 3 are the mod's own commands, which a view takes with `nextCommand()`.
- **Parts:** `editor.js` (the canvas), `editing.js` (edits with undo), `flow.js` (the file format and its check), `run.js` (a pure state machine: a run, an event, and what to do next), `runner.js` (does it with Herdr, `hc` and `git`), `pilot.js` and `pilotview.js` (the pilot), `settings.js`, `nodedialog.js` and `chatdialog.js` (dialogs), `prcache.js` and `prgithub.js` (pull requests), `procs.js` (processes), `modname.js` (the folder's name), and `runtimes/` with one adapter for each agent program.
- **5 examples** in `examples/`: `local-plan-and-build`, `code-audit`, `quick-fix`, `claude-feature` and `full-feature`. **7 icons** in `icons/`, one-color SVGs. The program icons come from Herdr's `knownAgents()`.
- **`herdr` functions:** `appHome`, `checking`, `closeOverlay`, `command`, `exec`, `focused`, `hc`, `home`, `knownAgents`, `layout`, `nextCommand`, `notify`, `openOverlay`, `panes`, `pickFolder`, `playSound`, `props`, `readTextFile`, `run`, `setShared`, `settings`, `shared`, `spaces`, `terminals`, `theme`, `window`, `writeTextFile`.
- **Herdr commands:** `tab.new`, `tab.select`, `tab.rename`, `tab.close`, `space.new`, `space.select`, `space.close`, `mod.open`, `layout.select`, `layout.show`, `terminal.park`, `terminal.kill`.
- **Programs:** the agent programs, `git`, `gh` (optional), `node` for the 2 files in `tools/`, `/bin/sh`, `/bin/ps`, `/bin/kill`, `/bin/ls`, `/bin/test`, `/bin/mkdir`, `/bin/mv`, `/bin/rm`, `/usr/bin/perl`, `/usr/bin/find`, `/usr/bin/stat`, `/usr/bin/tail`, `/usr/bin/top`, `/usr/bin/id`, `/usr/sbin/lsof`, `/usr/bin/defaults`, `osascript` and `sips`.
- **Network:** `git fetch origin`, `gh api graphql` and `gh pr ready`. The agents push and open pull requests themselves.
- **Data:** `~/.config/herdr-app/agent-flows/`. `docs/guide.md` lists the files, and `docs/workflows.md` has the formats.

## Watch out

- **The folder's name.** A mod cannot ask Herdr for its own folder. `modname.js` reads it from a stack trace, so the folder must be directly in `mods/`. For another name, also change `agent-flows` in `mod.json` at lines 11, 19, 25, 30 and 35. Those entries are read before any code runs.
- **Agent programs decide about permissions.** The examples name no model, effort or permission mode. An agent can then stop at a permission prompt, and its node asks you.
- **Start each round once.** A call to Herdr can fail to answer after it did its work. Each start therefore makes a file in `starts/` first, and only the terminal that made the file runs the agent.
- **A shell is not an agent.** Herdr leaves a shell open after an agent ends. The runner must not take that shell for a working agent.
- **Files change under you.** The canvas file has several writers: a tab, the pilot and you. Save compares the file with the version that the tab read, and asks when they differ.
- **`hc` takes terminal names up to 32 characters.** Longer canvas names get a short hash.
- **A draw must be short.** Herdr stops a draw of more than about 50 ms and keeps the old picture. Read files and run programs in tasks, never in a draw.
- **`hc kill` ends the terminal's process group only.** Children that an agent started in their own session need a separate look at the process list.
- **Runs that are done go away.** The agents of a done run end after 15 minutes, and the run, its clean worktree and its local branch go after 3 days. A branch with commits that are nowhere else stays when the run has no pull request.
- **Limits:** a loop runs from 1 to 10 times, a wire's name has at most 40 characters, one run at a time can use the canvas folder itself, and a run moves on only while Herdr is open.
- **A click on a toast** selects the canvas's tab. To move the canvas to the run's node, the layout's toast mod must know the `share` action. `docs/workflows.md` has its format, under "A notification's click".
- **Tested** with Herdr 0.1.21 on macOS only. The mod needs no key bindings.

## Done when

- `herdr-app check mods/agent-flows` passes, and `npm test` passes.
- **Agent Flows: New canvas** in the palette opens a dialog with Blank and the 5 examples, and Create opens a tab with the workflow.
- `node mods/agent-flows/tools/check.mjs mods/agent-flows/examples/*.json` finds no problem.
- In a new git repository with no remote, a run of Local plan and build makes a worktree and a branch, stops at Approval, continues after **Approve**, sends the reviewer's changes back to the builder, and ends as done.
- Quick fix without `gh` stops at Ready for review with a message that names `gh` and the pull request.
- A node with a program that is not installed fails with a message that names the program, and **Switch agent** continues the run.
- A copy in `mods/flows-two` with the 5 changed entries works beside the first one, and its data is in `flows-two/`.
- The canvas is readable in a dark and in a light theme.
