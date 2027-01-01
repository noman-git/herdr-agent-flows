# Canvas files, reports, requests and the pilot

## A canvas file

A canvas is one JSON file in `workflows/`. The New canvas dialog and the editor write it; you can also write it by hand.

```json
{
  "version": 2,
  "name": "Quick fix",
  "description": "One Builder, no plan and no review loop, for a small change.",
  "folder": "/work/acme-api",
  "space": { "name": "api" },
  "nodes": [
    { "id": "request", "kind": "request", "x": 24, "y": 64 },
    { "id": "builder", "kind": "agent", "x": 228, "y": 64, "template": "builder", "runtime": "claude", "model": "", "effort": "", "permission": "", "tools": [], "instructions": "", "start": "together", "busy": "hold" },
    { "id": "ready", "kind": "end", "x": 482, "y": 76 }
  ],
  "wires": [
    { "id": "w1", "from": "request", "to": "builder", "name": "request", "type": "text", "send": "", "when": "", "use": "", "wait": true },
    { "id": "w2", "from": "builder", "to": "ready", "name": "pr", "type": "pr", "send": "The URL of the pull request.", "when": "", "use": "", "wait": true }
  ],
  "groups": [{ "id": "group", "title": "Build", "color": "amber", "nodes": ["builder"] }]
}
```

`folder` is where the canvas's agents work. An optional `base` is the branch a new run's worktree starts from, such as `origin/release`; without it a worktree starts from origin/develop, else origin/dev, else origin/HEAD, else HEAD. The canvas settings set it as **Runs start from**; while the field is empty, its hint shows the branch the mod finds, with origin/HEAD as the branch it names, such as "origin/main, the repo's default branch". A text that is not a branch name is not saved. When `folder` is not in a git repository, the canvas shows a strip under its top bar, and the canvas settings and the New canvas dialog show a block under Folder, with the git repositories one level below the folder as pills; the pilot's brief says it in "Your files". `space` is the Herdr space of the canvas's tab, `{name, id}`; the tab has the canvas's name. The id comes from Herdr and is optional: the canvas finds its space by id, then by name and folder, then by the name and the canvas's tab, and writes the id when it opens its tab. A file with no space is a template. An older file's `space.folder` becomes `folder`. An optional `pilot`, `{"runtime": "codex", "model": "", "effort": "", "permission": "", "instructions": ""}`, is the canvas's pilot: its runtime, model, effort and permission mode, checked as a node's, and instructions added to its brief. A version 1 file, whose wires join `"node.port"` ends, reads as version 2: each wire takes its port's name and type, a template output's text and condition, and "wait" from whether its input was required; the editor saves it as version 2.

Each `request` node starts a workflow: the Request and every node it reaches. A canvas can hold several workflows, and a run uses one of them. A node that no Request reaches, or that 2 Requests reach, is a problem.

`groups` are the editor's frames: an `id`, a `title`, a `color` (blue, amber, green, red, purple or teal) and the ids of the nodes in the frame. A node is in one frame at most. A run does not use them. The editor draws a lane around each workflow, and the lane grows up so its label sits above the title bar of every frame in the workflow. `tools/check.mjs` reports a frame that holds every node of one workflow, so a pilot frames only some nodes that belong together; `check()` and the editor do not report it, so a person can still draw one.

### Nodes

Each node has an `id` (up to 40 lower case letters, digits and dashes, starting with a letter), a `kind`, and its place `x`, `y` on the canvas. A `title` is optional.

| Kind | What it does |
|---|---|
| `request` | gives the run's request along each wire out of it. A workflow has one, and no wire goes into it. An optional `folder`, a folder of the canvas's repo such as a worktree, is where the workflow's runs in the canvas folder work. An optional `base` is the branch its new run worktrees start from, in place of the canvas's: **Runs start from** in its settings, with the hint "the canvas's: origin/develop" while it is empty. |
| `agent` | starts an agent in a tab and waits for its report |
| `gate` | Approval: waits for your approval, then passes on what came in along each wire out; or sends your changes back to the agent before it |
| `end` | marks the pull request ready for review (`gh pr ready`). It needs a wire that brings a `pr`, and no wire leaves it. |

An agent node also has `template`, `runtime`, `model`, `effort`, `permission`, `tools`, `instructions`, `start` and `busy`. A template gives the agent its job and the wires out of its node start as its outputs, in order:

| Template | Outputs | Needs |
|---|---|---|
| `planner` | `plan` (plan) | |
| `builder` | `pr` (pr) | |
| `verifier` | `approved` (pr, only when you approve), `changes` (changes, only when you ask for changes) | a wire that brings a `pr` |
| `custom` | none: its wires out are called `out`, `out 2` and on until you name them | |

A new node in the editor and in a pilot's draft starts with these settings. The examples use them too, except Full feature, whose Planner has `codex` and whose Verifier has `antigravity`:

| Template | `runtime` | `model` | `effort` | `permission` |
|---|---|---|---|---|
| `planner`, `builder`, `verifier`, `custom` | `claude` | `""` | `""` | `""` |

An empty `model`, `effort` or `permission` is the agent program's own default, as you set it there. The mod then starts the program without a flag for it.

A saved node's fields replace these settings, A field that the saved node's file leaves out keeps the template's value. The settings are only for new nodes: a field that is empty in a canvas file stays empty.

`runtime` is one of `claude`, `codex`, `antigravity`, `opencode`, `pi`, `amp`, `cursor`, `copilot` (empty is `claude`). Each CLI has its own adapter under `mods/agent-flows/runtimes/` (`claude.js`, `codex.js`, `antigravity.js`, and `generic.js` for the rest) that defines its launch flags, session handling, transcript parser, and error detection. `model` starts with a letter or a digit and has only letters, digits and `. _ : / @ + -`, up to 100 characters. `effort` is one of the levels the runtime takes with that model: the runtime adapters keep them from each program's docs, such as Claude Code's `low` to `max` (Opus 4.6 has no `xhigh`, older Claude models no effort), Codex's `low` to `persistent` (`gpt-6-luna` and `gpt-5.6-luna` have `low` to `max`), and Antigravity's `low` to `xhigh` (Gemini 4 Carbon has no `xhigh`, Orchestrator models no effort). `permission` is one of the runtime's permission modes, such as Claude Code's `manual`, `acceptEdits`, `plan`, `auto`, `dontAsk` and `bypassPermissions`, Codex's `auto`, `on-request`, `never`, `read-only` and `full`, or Antigravity's `accept-edits`, `auto`, `plan` and `bypassPermissions`; it replaces the permission flags of the command Herdr starts the agent with. Empty is the agent's own setting.

`start` is `together` (the default: the agent starts once each wire into it with `wait` has arrived) or `each` (it starts on any wire). After its first round, each wire that arrives starts a round. `busy` says what happens with a wire that arrives while the agent works: `hold` (the default) keeps it for the next round, `now` types it into the agent's chat.

### Wires

A wire joins two nodes by id: `{id, from, to, name, type, send, when, use, wait, loop}`. A node takes any number of wires in and out. `name` is the key the sender's report gives the wire, so two wires out of one node have different names: up to 40 lower case letters, digits, spaces and dashes. `type` is `text`, `plan`, `pr`, `changes` (a list of items) or `any`; a wire with the name of one of its sender template's outputs carries that output's type, and a wire out of a gate carries what goes into the gate. `send` goes into the sending agent's brief as what to put on the wire, `use` into the receiving agent's brief as what to do with it. `when` is the wire's condition in words; empty is always. `wait` says the receiver waits for this wire before its first round.

A wire that goes back to an earlier node is a loop: `"loop": {"mode": "variable", "max": n}` runs again while its condition holds, at most `n` times, then the run asks you; `"mode": "fixed"` runs exactly `n` times, and while a fixed loop has rounds left its sender sends only that loop. `n` is from 1 to 10.

The mod checks every file and lists each problem with its node or wire: unknown kinds, templates or runtimes, effort levels or permission modes the runtime does not take, names and types that do not fit, two wires out of a node with one name, nodes with no wire into them, a Verifier or an End with no `pr`, a wire back with no loop, and nodes the Request does not reach. A workflow with a problem does not start.

## Briefs

An agent's brief for a round lists its inputs in two sections. "## Input for this round" holds each input that no round of the node has handled: the work of this round. "## Earlier inputs" holds each input an earlier round handled, as "### plan, from the Approval, handled in round 1", and the node's own pull request as "### Your pull request". They are context only. An old `changes` list is left out, so a list the Builder fixed in round 2 does not become the work of round 3 again; the agent's own session keeps it.

Each input in a node's `inputs` has `round`, the round of the node that gets it: the round that works now when the input goes into its chat (`busy` `now`), else the next round. That is also so for an input held while the node works, an input before the first round, and an input to a gate. When a round reports done, each input with `round` at or below that round and no `handled` gets `handled`, the number of that round. For the report of an earlier open round (see "Reports"), it is the number of that earlier round, so an input that only the failed newer round had stays new. A held input stays new when the round before it ends. A round that fails, starts again after its terminal was killed, or waits for your reply leaves its inputs new for the next round. An input saved before inputs had rounds has no `round`. It stays under "## Input for this round" until it arrives again.

The Verifier's job says: "When the plan has numbered steps, check that each approved step is done and checked in the plan. For each open step, send a change in place of an approval." A Verifier node with no plan input gets the run's plan under "## Earlier inputs" as "### The run's plan": the plan path an agent of the run got on a plan wire, else the one an Approval holds. The runner does not read the plan's steps. A plan can be a `- [ ] 1` file or an OpenSpec tasks.md, and a Builder does not always check its boxes, so the Verifier's agent does the check.

The Verifier also checks the security of the code and the design in the diff, and of each dependency the diff adds or updates and each library or framework it touches. It searches the latest published CVEs and advisories for those packages. What it finds goes here:

| What it finds | Where it goes | What it says |
| --- | --- | --- |
| A confirmed security issue in the code or the design, such as a missing tenant check, sensitive data in a log or an unbounded request | its own item on `changes` | the location, the risk and the fix, with no secret values or sensitive data |
| An affected package or an insecure version | its own item on `changes` | the package, the CVE or advisory ID, and the safe target version |
| A confirmed issue with no published fix | its own item on `changes` | the package, the advisory ID, "no fixed version published", and the mitigation or replacement the Builder must apply |
| An advisory search that failed | a comment on the pull request, never `changes` | the packages it did not check |

`approved` carries only the URL of the pull request.

## The Plan verifier

A workflow with both a Planner and a Builder has a Plan verifier: an agent that checks the plan against the original request before the Approval or the Builder gets it. The Full feature and Claude feature examples have one, and the pilot's brief tells the pilot to add one to each such workflow it drafts. It is a node with the id `plan-verifier`, the template `custom`, Claude Code, an empty model, effort and permission mode, `start` `together` and `busy` `hold`. The node, its instructions and its wires are `PLAN_VERIFIER` in `pilot.js`.

| From | To | Name | Type | Waits | When |
| --- | --- | --- | --- | --- | --- |
| `planner` | `plan-verifier` | `plan` | `plan` | yes | always |
| `request` | `plan-verifier` | `original request` | `text` | yes | always |
| `plan-verifier` | `ok`, or `builder` with no Approval | `plan` | `plan` | yes | the plan is ready for approval |
| `plan-verifier` | `planner` | `changes` | `changes` | no, a variable loop of at most 1 | you found at least one change the Planner must make |

The two routes differ only in the target of the verified plan:

- **With an Approval:** Planner, Plan verifier, Approval, Builder. **Send changes** at the Approval starts a new round of the Plan verifier with your text, as it is the agent before the Approval, and it sends the edits you ask for to the Planner on `changes`.
- **With no Approval:** Planner, Plan verifier, Builder.

The Planner gets `changes` once in a run, from the check or from your feedback. At the next `changes` the run stops and asks you to allow one more round.

When the pilot changes a saved workflow that has a Planner and a Builder but no Plan verifier, its draft adds the Plan verifier and replaces the Planner's direct plan wire, with a reason for each change. A saved canvas that nobody asks to change stays as it is.

## Reports

An agent's brief tells it where to write its report: `.agent-flows/<run>/<node>-<round>.json` in the run's worktree. The report is one JSON object with one key for each wire it sends, by the wire's name, such as `{"pr": "https://github.com/acme/api/pull/482"}` for a Builder, or `{"changes": ["Add a test for 429"]}` for a Verifier that asks for changes. A wire with no condition must be in the report; a wire with a condition is in it only when the condition holds, and a report may send none when each wire has one.

A `changes` value is a list of items, a `pr` value the URL of a pull request, and every other value a text. A report that does not fit its wires makes the run show the problem and wait for you.

A round that starts while the node's round before still works keeps that earlier round in the node's `open` list. When the new round fails, or ends with no report, the runner reads the report of each open round, and the first one that gives what the node's wires carry counts; a report that is not JSON or does not fit is skipped and changes nothing. When one counts, the node is done, its values go along the wires, and the run log says "Planner used its round 2 report; round 3 failed". A report of an open round that comes while the new round works waits; the new round's own report clears `open`.

## A run's file

`runs/<number>.json` holds the run's state, its flow, its log and each node's state. An agent node's `agent` is what its agent waits on when the API fails, or null:

- `{"kind": "retrying", "attempt": 3, "max": 10, "wait": 20, "text": "529 Overloaded"}`: Claude Code tries the API again; `wait` is the seconds to the next try. With no screen read, `max` and `wait` are null.
- `{"kind": "limit", "resets": "9:20am", "waits": true, "text": "You've hit your 5-hour limit · resets 9:20am (UTC)"}`: a usage limit; `waits` is false when Claude Code does not wait for the reset.
- `{"kind": "error", "text": "API Error: ...", "error": "server_error"}`: it stopped on an API error. `error` is Claude Code's (`server_error`, `rate_limit`, `authentication_failed`, `unknown`), or "" from Herdr alone.
- `{"kind": "quiet", "minutes": 14, "last": "Bash: npm test"}`: it works, but its transcript and its screen have not changed for 10 minutes or more.

An agent node also keeps `session`, its Claude Code session id, `ended`, the time the runner ended its agent (see "Ended agents"), and `bound`, the time it took its terminal address; the agent's next start clears `ended`. `sessionRound` is the first round of the session it has now: a start that does not continue the old session sets it to that round. A search for a session by its brief's path goes from the newest round down to `sessionRound`, so it never finds the session of an agent the node had before. A run saved without it counts from round 1.

An Approval node keeps what waits for you in `held`, `{"name", "type", "value", "from", "round"}`, and 2 more fields:

- `approval` is your last approval: `{"round", "at", "name", "type", "from", "value"}`, with `stamp` (`heldStamp` in run.js, the SHA-256 of the round, the value and the whole text), and `path` and `text`, the file's text as you approved it, or `"missing": true` for a plan file with no text. `reason` is then `outside` for a path that is not in the worktree and `unreadable` for a file that Herdr refuses, such as one over 1 MiB. The approvals of a run take at most 256 KB of its file, an equal share for each Approval node, as Herdr reads no file over 1 MiB. A longer text or value is cut there: `size` is then the bytes of the whole, `kept` the bytes of the part, and the dialog shows both before and after the approval. It stays when a new round comes, when the file changes, and when the worktree is gone. The wire out of the Approval still carries `value`, such as the path. A run approved before this field existed has none.
- `cleared` says why the last round no longer waits: `{"action", "agent", "round", "at"}`, with the action `send` (you sent changes) or `continue` (the run continued at the agent before the Approval), and the agent that has the work. The next input takes it away.

An Approval's value is read as a file only when it is one line of the type `plan`, `text` or `any` and is not a URL. A relative path starts at the worktree and stays in it: with `..` steps that leave it, with a NUL character, or in a run with no worktree, no file is read. An absolute path is read as it is, as a plan may be in your main checkout. When the read fails, a `plan` is a missing file, and a `text` or `any` is a plain value. A `pr` or `changes` value is never read as a file.

A stop (an error, or a limit with `waits` false) also has `at`, when the runner saw it, and `tries`, the last try of the retry before it. It makes the node `needs`, with the error in `problem`. A `retry` request (`{"action": "retry", "run": "14", "node": "builder"}`) is Try again: the runner reads the agent's state again, and only when it is still stopped types "Try again: the last API call failed. Carry on with this round." into its terminal; the node works again. When the node has no terminal now, as after a Stop ended its agent and the run went on at another node, the card's Try again sends a `continue` to the node with the same text, and the agent opens its session again in a new round.

**The state a stopped or done run shows.** `stop` changes only the run's `status`: its nodes keep `needs`, `waiting`, `asks`, `reply` and `agent` in the file, for a `continue`. The views and `now.md` read a node's state with the run's status (`shownState` in run.js). In a stopped run, a node that worked, asked or waited is "stopped"; in a done run, it is "done". A failed node is "failed" in the muted color, and a done node keeps its result. The canvas shows these words on an agent node, and only the ■ on an Approval that waited when its run stopped. An event that comes late for a stopped run gives no notification.

An agent node whose agent ended its turn with no report while its terminal is alive is `needs` with `problem` "<node> waits for your reply" and `reply: {"id", "text", "asks"}`: `id` names this message, `text` is the agent's last answer from the end of its Claude Code transcript ("" for other runtimes), and `asks` says whether its last paragraph asks something (a question mark outside code and links, or words such as "Should I", "Want me to" or "Let me know"). The node reads "● waits for your reply", with no ✕. A `tell`, or new output in the agent's own tab, takes `reply` away and the node works again in the same round: Herdr's status turns to working, or, for a turn that starts and ends between two passes of the runner, Herdr's turn count for the terminal moves (see "The wait after input" below). Then the runner reads the round's report again; with none, the node waits for your reply with the agent's new message. When the terminal ends, the node gets the "terminal ended" problem and its ✕.

**A reply card you closed.** The card's ✕ sends `dismiss-reply` with the `id` of the message it shows. The node is then `working` again with no `problem`, and keeps `reply` with `closed: true`, `turn` (Herdr's turn count then, null when not known) and `at` (when you closed it). It counts as working for the run's `status`, but its agent rests: it reads "○ reply closed", a wire or a `continue` starts its next round at once, and a report of its round, or of an `open` one, still counts. A working status, or a turn count above `turn`, takes `reply` away; when that turn ends with no report, the node waits for your reply again with a new `id`. A turn count below `turn` is Herdr counting again from 0: it replaces `turn`. When the terminal ends, the node gives up its terminal address, keeps `session` and stays closed with no notification, and the runner looks for its report file at each pass. Chat opens the session again.

**Background work.** When a turn ends with no report, the message asks nothing, and the agent's transcript shows work that still runs in the background, the node stays `working` with `bg: {"count", "label"}`: how many tasks run, and what the newest one is. It reads "◐ in background" and sends no notification. `roundAt` is when the node's round started: only work that started after it, and after `bound`, counts. The runner reads the new part of the transcript at each pass. When the count is 0, or the transcript cannot be read whole in 2 seconds, `bg` goes, the runner reads the report, and with none the node waits for your reply.

- Claude Code: a Bash command in the background, an async Agent, and a Monitor with a time limit, each until its task notification has a status, or TaskStop. A persistent Monitor does not count.
- Antigravity: a command or timer that runs as a background task, until the system message that it finished or was canceled, or `manage_task` ends it. A daemon and a subagent do not count.
- Work that ended counts for 5 more seconds, as its end starts the agent's next turn. Work with no time limit counts until the transcript got nothing new for 30 minutes.
- Codex: a command that still runs when its call returns, until its transcript records the command's end, and a subagent, until its last activity ends.
- OpenCode, Pi, Amp, Cursor Agent and GitHub Copilot CLI record no such work.

**An agent that you interrupt.** Esc in the agent's terminal ends its turn. The runner finds it in the transcript of Claude Code, Codex and Antigravity (`interrupt` in the runtime's file), not in Herdr's status, which can go on to say "working". Only an Esc after `roundAt` and `bound` counts. Its key is the session and the event.

- The runner reads the round's report first, and a report that is there counts as usual.
- With no report and with background work, the node keeps `bg` with `stop`, the key, and reads "◐ in background". When the work ends and the agent starts no new turn, the node is interrupted.
- Else the node is `needs` with `problem` "<node> was interrupted", `interrupted`, the key, and `reply` with `interrupted: true`. It reads "● interrupted" and sends one notification, "<run> #<number>: <node> was interrupted". Its card always has Ask for the report.
- `interrupted` stays on the node after its card goes, so the same Esc opens no second card and sends no second notification, also after `dismiss-reply`, a new round or a reload of the mod.
- A working status from Herdr does not take the card away. A `tell`, or a new message in the agent's transcript after the Esc, does: the node works again in the same round.
- An Esc that reaches the transcript after the node already waits for your reply changes the words of that card and sends no second notification.
- Other runtimes show the usual reply card after Esc.

**The wait after input.** Right after a send, Herdr still shows the last turn's idle or done for a moment, and a new agent shows idle for about half a second before it takes its brief. When Agent Flows gives a node input (a new round, or a `tell` that takes `reply` away, as the card's Send and Ask for the report do), the node keeps `wake: {"at", "turn"}`: the time of the input, and Herdr's turn count for its terminal then (null when not known yet). While the node keeps `wake`, an idle or done status reads no report, and the node reads "◐ working" with no card. Any other status, such as working or blocked, ends the wait. Herdr's turn count above `wake.turn`, or 20 seconds since the input (`WAKE_MS` in run.js), also ends it, and that idle or done reads the report as before. At 20 seconds the runner sends the status again with no change, so the read happens. When the node takes a new terminal, such as an agent that starts again with `--resume`, it forgets its `turn`, and `wake.turn` is 0, as Herdr counts the new terminal's turns from 0. An agent that works and then ends its turn with no report still waits for your reply at once. One that ends a real turn with no report in under 20 seconds, with no working status and no turn change seen, shows its card up to 20 seconds late.

## A run's pull requests

`prs` in a run's file lists the pull requests that the run names, as `{owner, repo, number}`, or `{number}` for a short number such as "#42", which means the repo of the canvas folder's `origin`. A run's pull requests come from 3 places:

- An agent sends one along a wire of the type `pr`.
- The request, or a note you send to a node, names one as the target of the work, such as "update https://github.com/acme/api/pull/42" or "fix PR #42". A link that is only mentioned does not count.
- One is on one of the run's own branches. The mod looks for pull requests, in any state, whose head is exactly such a branch in the repo of `origin`, and for a fork also in its parent. A run in a worktree has the branch the runner made for it (`createdBranch` in its run file). A run in a canvas folder that was on a default branch or on none has the branch its agents make (`plannedBranch`), and, for a run from before branches named their work, also its `af/<workflow>-<number>` branch (`legacyBranch`). A run file with none of these fields has only its `af/` branch. Each of them ends with the run's number. A default branch, a branch the folder was on before the run, and a branch that 2 runs of a repo have do not count. These are kept in the cache, not in `prs`.

A run from before this field gets its list from the texts and values its file holds. For the full text of your notes, the mod reads the "Note from the person" sections of its briefs, once. It skips a brief that is gone. `prsOld` marks such a run once the runner changes it.

**Reads.** All canvas tabs share one cache, `pr-cache.json` in the data folder. A read runs `gh api graphql` with a query, never a mutation, in the background: no draw and no pass of the runner waits for it, and it changes no run file.

- One call at a time, for up to 10 pull requests and branches. A call has 30 seconds, and a read with all its calls 45. A later answer is dropped.
- Only a canvas tab that is in front in a visible window starts reads. The Agent Flows tab starts none.
- An open pull request is read once a minute. A merged or closed one is not read again, also after a reload, so one that is opened again keeps its old state.
- The search for a run's branch is done again only when a round of the run starts or ends, or the run ends.
- A failed read keeps the link and the title and sets the status to "unknown". The next one waits 1 minute, then 2, 4, 8 and at most 10, and asks for half as many pull requests. At the rate limit, the mod waits until the time GitHub gives.

**Checks.** The status uses all checks of the last commit, not GitHub's summary, which can keep a failure that a rerun fixed. Of the runs of one check in one workflow, only the newest counts. `FAILURE`, `ERROR`, `TIMED_OUT`, `CANCELLED` and `STARTUP_FAILURE` are failures. While GitHub still works out whether a pull request can merge, its line says "unknown" in place of "behind", "blocked by rules" or "ready to merge".

## Ended agents

Each pass, the runner ends the agents that no longer work for their run, so that done and stopped runs do not fill the memory: `hc kill` on the agent's terminal, then `hc rm`, and `ended` on the node. Its `session` stays. The agents it ends:

- In a stopped run: each agent node, also one that works, needs you or has an open question.
- In a done run: each agent node that does not need you and has no open question.
- In a running or needs run: each done agent node with no input held for its next round, when every node that can give it work again is done: each node with a path of wires to it, loops included, and an Approval for the agent before it, as the Approval's **Send changes** go there. So a Planner keeps its agent while its plan waits at the Approval, and a Builder keeps its agent while the Verifier works.

**The process tree.** `hc kill` ends the terminal's own process (the login shell Herdr starts) and its process group. A child started with `nohup`, or in its own session (`setsid`, as a dev server or a background command may do), stays with ppid 1, and so do the 2 small zsh processes the login shell leaves. So before `hc kill`, the runner reads the terminal's tree: one `ps -axo pid=,ppid=,pgid=,uid=,tty=,rss=,lstart=,command=`, the terminal's own pid from `hc get`, and every process under it, never above it, with each process with ppid 1 on the terminal's tty that started after it. After `hc rm`, it sends SIGTERM to each process of that tree that is still there, reads `ps` every 500 ms for up to 2 seconds, then sends SIGKILL to what stays. Right before each signal it reads `ps` again, and signals a pid only when its start time and command are the same, so a pid that a new process took is never ended. A child that forked twice into its own session has no link to the tree; **End processes** finds it by its folder.

**End processes**, in the Agent Flows tab, for a done or stopped run: ends each terminal of the run, each node's own and its chat terminal `af-<run>-<node>`, as above, with `ended` on each node whose own terminal ended. It leaves a terminal that is no longer the run's (see "Whose terminal it is") and goes on with the others. It also ends an agent that waits for you, with or without `bound`. Then it ends what the run left behind: each process of yours with ppid 1, not an app's or the system's, whose tty no process with a living parent uses, and whose folder (one `lsof -a -d cwd -Fpn` for all of them) is in the run's worktree, with its own tree, with the same checks. A run in the canvas folder gets none, as that folder is also yours. It refuses a run that works.

**Stop chat**, in the same tab, for a run in any state: ends one chat terminal `af-<run>-<node>` that nothing shows: no chat dialog, no pane, not in front. It asks first. Right before the end, the runner checks that the terminal at that address is live and still has that name, as Herdr gives addresses again; else it ends nothing and says why. The tab lists a chat terminal also when `hc get` gives no pid for it.

**The start of a round.** When a node gets a new round, the run file first gets `start`, the pending start, before the runner does anything else: `{"round", "no", "tries", "at", "attempts", "brief", "note", "task", "resume"}`, with `session` once a try chose it, `sending` when the runner began to type the task into an agent that runs, and `texts` for messages that came meanwhile. `no` counts the node's starts (`starts`). The runner then writes the brief and opens a tab for the agent, or types the task into the node's agent. When the node has its agent, `start` goes and the log says "Builder started round 2".

- One event of a run, from its first save to its last step, may take 60 seconds, also a click on the canvas. Then the queue goes on with the other runs, and what that event still waits on changes nothing when it answers.
- A start that did not go on is tried again in the same round with the same brief, 3 tries in all, also over a reload. The runner tries again when Herdr lists the run's space, and for 2 passes in a row the node has no terminal and no tab of the start still opens. A tab gets 60 seconds to start its agent; then the next try opens a new tab.
- Each try has a tab of its own name, such as "#14 Builder 0a1b". Its command first makes the claim file `starts/<run>/<node>-<round>-<no>` in one step. The tab that made it runs the agent. Any other tab ends with code 0, and the runner closes it, also when it opens late. It never closes the last tab of a space.
- When an agent has the claim, the node gets that agent's terminal. When that tab is gone before the node got the terminal, it counts as ended (see "A terminal that is gone").
- A stop, a new round, a switch or the third try cancels the claim, so a tab that opens later starts nothing. A cancel that failed stays in the node's `cancels`, and the runner does it again. The node's next start waits for it. When it is done late, it changes neither the tab nor the session of a newer start. An agent of the old start closes then.
- A message you send to the node meanwhile waits in `texts`, and the runner types it after the agent has the round.
- When a claim cannot be read, no agent starts, and the try counts.
- The task is typed into an agent that runs once. When Herdr does not answer that send, the runner does not type it again: the agent works, or the node needs you with "Builder may not have its brief for round 2".

After the third try the node is `needs`, `problem` starts with "Builder did not start", the last operation and the reason, and `unstarted` is `{"round", "operation", "reason", "at"}`. The log and the notification say the same. The notes that no agent read go in the brief of the next round. A valid report of an earlier open round still counts then. `unstarted` goes when the node gets a new round, or when its agent starts after all.

**`runner-problems.json`** has the newest 50 entries of what the runner waited on when it did not go on: `{"at", "operation", "reason"}`, with `tick`, `run`, `node`, `round` and `attempt` when they apply. An operation of an event with no answer after 5 seconds gets an entry with `pending: true`, which goes when the answer comes. After a reload, such an entry says that Agent Flows stopped before the answer came.

**A terminal that is gone.** A working agent node whose terminal ends counts as ended after 2 passes, as above. Two more cases count as ended, not killed, so the node needs you with "Continue the run at <node> to start it again": a working agent node with no `start`, no terminal and no tab of its `tab` name in the run's space, for 2 passes in a row, as in a run that a version before `start` saved (a tab the space lists still opens, and a space that Herdr does not list yet counts as nothing); and a node whose terminal address now names a terminal made after the node took that address. Herdr gives short addresses (t15) again after a restart. The node keeps `bound`, the time it took its address; the runner reads the terminal's `created_ms` with `hc get` once for each node and address, then at most every minute. Such a node loses the address at once, so no send, status or end reaches the other terminal. A node that needs you loses it too, and keeps its state.

### Agents that a restart ended

`hc` keeps the terminals in a process called the holder. A crash of Herdr's window or core leaves the holder and the agents alone, and the runner starts nothing. When the holder ends, the agents end too.

**What a node saves.** `term` is `{"address", "created", "pid", "holder"}`: the address of the agent's terminal, its `created_ms`, the pid of its first process, and the `instance` of the holder from `hc server status --json`. The runner compares them before it changes a node, so a shell or another terminal at the same address is never taken for the agent. An agent that Herdr itself started again in its tab is kept, with its new pid.

**`runner-pass.json`** is `{"holder", "at", "since", "before"}`. The runner writes it in each pass while a run is active, and reads the last one before the first write. `at` is the time of the pass in milliseconds and `since` the time when the runner first saw this holder after another one. `before` has the last pass, `{"holder", "at"}`, of each earlier holder until each of its agents, and each start that was under way, is decided.

**What counts as lost.** The runner decides after 2 passes in a row, and a report on disk comes first: such a round is done.

| What `hc get` says | What happens |
|---|---|
| `server_stop`, `holder_lost`, `stopped_by_restart`, or `signaled` with `keep` | lost |
| `exited`, the holder is gone, and the exit is at most 10 seconds from the last pass with that holder or from the loss of another terminal of it | lost |
| `exited` outside these 10 seconds, or no record of the terminal, and the holder is gone | not known: nothing starts, the node needs you |
| a live terminal with a shell and a new pid | lost: Herdr opened the tab again |
| `killed`, or `exited` while the holder runs | ended: nothing starts, the node needs you |

**The queue.** A lost node gets `recover`: `{"state", "round", "at", "batch"}`, with `queued`, `starting` or `failed` as state and `why` for a failed one. The runner starts one agent at a time over all runs, and goes on when that agent runs, or after 2 minutes. Right before a start it looks again at the run's status, `autoResume`, the terminal, the report, the worktree, the space and the session file. The agent opens its session in the same round and gets one message to carry on. A message for a queued node, also a `tell`, waits and goes in after that one, in the same round. The runner reads nothing from the terminal of a lost node until its agent runs again, as Herdr can give its address to another terminal. A failed node drops its terminal and its tab, and a shell that Herdr opened again in that tab closes, unless it is the last tab of the space. A report that its chat writes still ends the round. A start that no tab had claimed goes on with its own brief and claim. A brief that was on its way into a running agent is not typed again: the node needs you. Stop takes the nodes out of the queue.

**A node that waits for you** gets `detached`: `{"at", "term"}`. No agent starts, and `asks`, `ask`, `reply` and a closed reply stay. A `tell` for that node opens its session again with the text, and Chat opens it with no text. An `answer` request is refused, as the question is no longer on a screen.

`resumes` of a run is `{"batch", "done"}`, the resumed nodes of the last restart, for the line at the top of the canvas. The request `{"action": "resumes-seen", "run": "<id>"}` removes it.

**Startup.** The runner starts when a view of the mod shows: a canvas, the Agent Flows tab, or a view with the props `{"runner": true}`, which draws nothing. `startup.js` opens such a view as a window with `openOverlay`, and Herdr keeps it:

- **The window.** Its key is `<mod folder>.runner.<layout>`, its width and height are 0, and `keep` is true, so Herdr opens it at each start and when its layout shows. Herdr saves it in `windows.json`, not in the layout file. Herdr moves a window that is outside its own window back into view, and reads a width of 1 as the whole width, so the size is 0.
- **When it opens.** One second after a canvas or the Agent Flows tab opens, and when a layout switch closes the runner view of the old layout: that view looks for the new layout each 50 ms for 1 second. A quit and a reload do not change the layout, so they open nothing.
- **When it does not open.** When the layout has a runner view, a window that was asked for in the last 10 seconds, or a block `{"runner": true}` of this copy of the mod, when `autoResume` is false, and in `herdr-app check`.
- **When it closes.** Each runner window reads `config.json` before it starts the runner and then each second. It closes when `autoResume` is false or when its layout has the block. The block itself stays and keeps the runner going.
- **The notice.** The shared key `agent-flows.startup` has `{"layout", "open"}` after the first window. The line on the canvas shows while `open` is true, and never again after that.

A failure to open the window goes to the runner's problems, and the next canvas that opens tries again. See "After a restart of Herdr or the computer" in the README.

In a run that is not stopped, it never ends a node that needs you or has an open question, or a terminal whose agent works. In no run does it end a terminal that is in front or in an open chat dialog, or an agent with no `session` or whose runtime cannot open a session again. A later pass ends the agent once nothing shows it. For a stopped run's agent with no `session` whose runtime has a transcript, such as Antigravity, the runner first looks for the session by the brief's path, at most every minute, and saves it. The pilots are not run nodes, so their terminals stay.

**Whose terminal it is.** Herdr gives short addresses again, so a run's file can name a terminal of other work. The end of agents, **End processes** and the automatic release check each terminal before they read its process tree, and again right before `hc kill`. A terminal that is not the run's stays open, gets no signal, and does not mark the node `ended`. The delete of a run and the expiry after 3 days do not check this: they end each terminal that the run's file names.

For an agent of a done, running or needs run, and in **End processes** and the automatic release, these are the rules:

- The address saved in the node must still be the node's, and a new `hc get` must answer. The terminal must not be made after the node's `bound`. With no `bound`, the agent's session in the terminal's command line (Claude Code) or the terminal's folder (other runtimes) must be the node's. When `hc get` does not give the value to compare, the terminal counts as the node's. A tab that shows the same address changes nothing.
- **End processes** and the release also end a terminal that the node's tab shows at another address, as for an agent the runner has not seen yet. That address has no `bound`, so the tab must still show it right before `hc kill`.
- They end a chat terminal only while it still has the name `af-<run>-<node>`.
- The run must still be done, or for **End processes** done or stopped. For the release, the terminal must also still rest, not be in front, and not be in an open chat dialog.

Before the runner ends a stopped run's agent in a pass or at Stop, it checks these things, also twice:

- The run is still stopped, and the node still has that address and no `ended`.
- No active run has the terminal: as a node's own, in a node's tab, or as a node's chat.
- For an agent that waits for you, `hc get` gives a `created_ms` that is not later than the node's `bound`. When either one is missing, the agent stays open. So an agent that waits in a run from before the runner kept `bound` stays open; **End processes** ends it.
- For any other agent, the terminal was not made after `bound`. With no `bound`, the agent's session in the terminal's command line (Claude Code) or the terminal's folder (other runtimes) must be the node's.

The node gets `ended` only when its terminal ended. From then on its old address counts for nothing: `tell`, `retry`, `answer`, a chat, `switch` and **End processes** do not use it. The same goes for an address that now names another terminal: a `tell` then starts a new round, and `retry` and `answer` fail. In a stopped or done run they also type nothing into an agent that is still open: a `tell` continues the run with a new round, and `retry` and `answer` fail with "Run #12 is stopped. Continue it first."

**Automatic release (15 minutes) and record expiry (3 days) for done runs.** Done runs stay warm for 15 minutes after they finish. Once a done run has been inactive for 15 minutes (configured via `cleanup.releaseAfterMinutes` in `config.json`), the runner captures any missing agent session IDs (such as Antigravity conversation IDs), ends the live terminals that are still the run's and their process trees, ends worktree orphan processes, closes any temporary Herdr space that the run created, and marks the run `released`. A terminal that is no longer the run's stays open (see "Whose terminal it is"), also when it works, and does not hold the release. The temporary space then stays open while one of its tabs shows such a terminal. While one of the run's own terminals works, is in front or is in an open chat, or the temporary space is in front, the run is not released, and the runner checks again a minute later. The run record (`runs/<id>.json`), its clean worktree, its branch, and all agent session IDs stay on disk so clicking a node's Chat, clicking **Reopen**, or sending a `continue` respawns the same sessions and resets both timers. Once a done run has been inactive for 3 days (configured via `cleanup.expireAfterDays` in `config.json`; `0` disables expiry), the runner deletes the run record, its clean worktree, and the local branch the runner made for it, recording the run number in `deleted-runs.json`. The local branch stays when it has commits that no other branch, remote branch or tag has and the run has no pull request, such as the work of a workflow that never pushes. Remote branches and PRs stay untouched, and a worktree with uncommitted changes is never force-deleted: the run is marked with `uncommitted changes` and left intact for review. Stopped runs are not auto-released or auto-expired.

The chat of an ended agent opens its session again: `claude --resume <session>` in the run's folder, in a terminal named `af-<run>-<node>` with no pane. Herdr's names have at most 32 characters: a longer one is cut and gets a short code made from the run and the node, so two nodes never share a name. Its header says "■ ended 2 h ago · opened again from its session". Once its dialog is closed and the agent rests, the runner ends that terminal too. It does so also while that agent works, or is blocked, when the node's agent runs in another live terminal or the run stopped. New work for the node (`continue`, `tell`, a wire) and `switch` start its agent in a new tab. Before that tab opens, the runner cancels a chat that opens for the node, closes its chat dialogs and ends its chat terminal, so two Claude Code processes never use one session. A Chat click while the new agent starts opens no old session: it waits up to 8 seconds for the node's own terminal, and several clicks open one dialog. When the session file is gone, the agent starts a new session, and the node keeps the new id. A brief line for a node whose tab is open while its agent still starts there waits for the tab's terminal: the runner looks for it every 250 ms, for at most 10 seconds, and types the line once an agent is in front in it. When none comes, the node fails with "its terminal is not found yet". A node that worked when its run stopped starts again once with a note to carry on when the run continues. A terminal that a person closed or killed while its agent worked starts nothing: the node needs you, and a `continue` at that node starts it again. When the session file is gone (Claude Code deletes sessions after `cleanupPeriodDays`, 30 days by default), the chat says so and takes new instructions for a `continue` at that node; when the run's worktree is gone, it offers to make the worktree again from the run's branch, then opens the session.

## Requests

A JSON file dropped in `requests/` starts a run or acts on one. The runner takes it within a few seconds and deletes it.

```json
{ "canvas": "checkout-work", "request": "request-2", "text": "Fix the login redirect.", "where": "worktree" }
```

`canvas` is a file name in `workflows/` without `.json`, else one of the examples the mod ships. `request` is the Request node of the workflow to run; leave it out when the canvas has one. `where` is `"worktree"` (the default) or `"folder"`, the canvas folder, which one run at a time can use. The run's tabs go in the canvas's space. `{"workflow": "<file>", "text": ...}` still works and names the canvas. A template has no space, so its request names the repository, `"repo": "/path/to/acme-api"`, and the run gets a new space.

```json
{ "action": "approve", "run": "14", "node": "ok" }
{ "action": "send", "run": "14", "node": "planner", "text": "Keep the 429 body as it is." }
{ "action": "continue", "run": "14", "node": "builder", "text": "Resolve the conflict with main." }
{ "action": "tell", "run": "14", "node": "builder", "text": "Use the window size from main." }
{ "action": "more", "run": "14", "node": "verifier" }
{ "action": "retry", "run": "14", "node": "builder" }
{ "action": "switch", "run": "14", "node": "builder", "runtime": "antigravity", "model": "gemini-4-neon", "effort": "high", "permission": "auto" }
{ "action": "answer", "run": "14", "node": "builder", "option": 1 }
{ "action": "dismiss-reply", "run": "14", "node": "builder", "reply": "1:1766224800000:3" }
{ "action": "stop", "run": "14" }
{ "action": "delete", "run": "14", "force": false }
```

- `approve`: a gate that waits passes on what it holds, and keeps it as `approval` (see "A run's file"). A request file and the palette command have no text to compare: the runner reads the plan's file when it takes them, and that text is the approved one. **Approve** in the node dialog also sends a stamp of the round, the value and the text on the screen (`heldStamp` in run.js), under the key `seen`. When the gate now holds another round, value or text, or the run is stopped, the runner rejects the click and the run stays as it was: the dialog stays open, shows the new text and says "The plan changed. Read it again before you approve."
- `send`: a note to an agent starts its next round with the note in its brief; to a gate, it goes to the agent before the gate.
- `continue`: new instructions for a run in any state, a done or stopped one too: the node (else the run's Builder) starts a new round with them in its brief, on the run's branch. A worktree that is gone is made again from the branch, and a closed space opens again. When the node's round still starts or works and the run is not stopped, no round starts: with `busy` `hold` the node keeps the text in its `notes` for the brief of its next round, which starts after its report or with a `continue` at a node that needs you; with `busy` `now` the runner types it into the node's chat. A waiting Approval stays as it is, with its held plan. A `continue` at a node that a waiting Approval reaches along the wires, loops included, starts no round: the node keeps the text in its `notes`, the run log says "Builder holds your note until you approve at Approval", and the round that the approval starts has the note in its brief. A `continue` at the agent whose wire goes into a waiting Approval makes that Approval stop waiting, as the agent's new round sends it a new plan; the run log and a notification say so first, for example "Approval no longer waits: Planner starts round 3, and its new plan comes to Approval".
- `tell`: typed into the node's terminal at once while it works, or while it waits for your reply (its agent ended its turn with no report and its terminal is alive); the node then works again in the same round. When it does neither, its terminal is not known yet, or the run is stopped or done, the same as `continue`, with the same rules for a waiting Approval. The card under a node that waits for your reply sends its reply field, and **Ask for the report**, as a `tell`.
- `pilot` (`{"action": "pilot", "canvas": "<slug>", "text": "...", "from": "..."}`): a hand-off to that canvas's pilot, which `tools/handoff.mjs` writes. The runner gives it to the pilot as "From <from>: <text>" when the pilot is not in a turn. A delivery that makes no step for 60 seconds, as when a reload of Herdr's mods stopped it, is tried again, up to 3 tries. When the message may already have reached the pilot, the runner does not send it again: a notification and the list of problems say so.
- `more`: one more round for a loop that reached its limit.
- `retry`: Try again for a node that stopped on an API error and whose terminal is live, in a run that is not stopped or done (see "A run's file").
- `switch`: switches an agent node of a run to another runtime, model, effort, or permission mode. For a node that is working, stopped on a usage limit or API error, waiting for a reply, or failed, the runner collects local git state (branch, commits, status, diff stat) and cleaned history from the previous session (Claude JSONL transcript when available, else `hc read` terminal scrollback for any CLI), writes `.agent-flows/<run>/<node>-handoff-<round>.md` with zero LLM calls, ends the old terminal, and starts the new agent on the same worktree and branch. For an idle or done node, updates the run's node copy without starting a round.
- `answer`: presses the keys of option `option` (from 0) of the node's open prompt in its terminal, as the adapter of the node's runtime gives them, in a run that is not stopped or done. `ask` is optional: the `id` of the prompt that the click was on, and the runner refuses the request when the node's `ask` has another one. The runner reads the prompt again first, and presses only when it is the node's `ask` in the run file, with the same part, options and picks on the screen, and its keys are known.
- `dismiss-reply`: closes the card of a node that waits for your reply, for the message with the `id` in `reply` (see "A run's file"). With another `id`, as when the agent sent a new message meanwhile, it changes nothing.
- `stop`: the run stops, and the runner ends its agents (see "Ended agents"); their chats open again from their sessions.
- `delete`: deletes the run. For a run in a worktree, the runner first runs `git status --porcelain` there; untracked files count, and `.agent-flows/` is excluded. When the worktree has changes and `force` is not true, it changes nothing: it hands the same text to the canvas's pilot, and fails with an error that names the worktree and its first 10 changed files. Else it stops an active run and ends every terminal of the run: each node's own terminal and its chat terminal `af-<run>-<node>`, also a node that needs you, one with a question and an agent of another runtime. Then `git worktree remove` (with `--force` when `force` is true; `git worktree prune` when the folder is gone already), `git branch -D` for the branch the runner made for the run, and `space.close` for a space the run made (`ownSpace` in its run file; a canvas's space stays). The runner deletes a branch only when `createdBranch` in the run file is the run's `branch`, starts with `fix/`, `chore/` or `feature/`, and ends with the run's number; for a run file from before that field, only an `af/` branch with the run's number. It removes `runs/<number>.json` and adds the run to `deleted-runs.json`. A run in the canvas folder gets no git work and no space close, and its `.agent-flows/<number>/` stays. The runner never pushes and never deletes a remote branch. When a git step fails, the error says so and the run file stays.

## A node's question

While an agent node waits for you, the runner reads Herdr's full status for its terminal (`hc get`) and the end of its screen (`hc read`). It reads them when the status turns blocked, and again every 5 seconds while it stays blocked. The adapter of the node's runtime (`runtimes/claude.js`, `codex.js`, `antigravity.js`) says what they mean. It keeps what it found in the run file, `runs/<number>.json`, as the node's `ask`, until the agent works again, reports or ends:

```json
{ "state": "asks", "text": "Which limit (per key) comes first?", "header": "Limit", "several": false, "partial": false,
  "parts": [{ "header": "Store", "answered": true, "answer": "" }, { "header": "Limit", "answered": false, "answer": "" },
            { "header": "Tests", "answered": false, "answer": "" }],
  "current": 1, "submit": false,
  "questions": [{ "question": "Which limit (per key) comes first?", "header": "Limit", "multi": false,
                  "options": [{ "label": "Burst", "description": "Short spikes", "key": "1", "chosen": false }] }],
  "id": "asks\nanswer: Which store should the quota API use? (Redis (Recommended) · Memory)\n1\n100\nWhich limit (per key) comes first?",
  "dialog": "asks\nanswer: Which store should the quota API use? (Redis (Recommended) · Memory)" }
```

The list below is for Claude Code; Codex and Antigravity follow after it.

- `state` is `asks` when Herdr's status text has the form "answer: <question> (<option> · <option>)", else `waits`, with Herdr's text in `text`, no questions and `partial` true. The option list is the balanced group in parentheses that ends the text, so a label such as "Redis (Recommended)" works. A label with " · " in it splits in 2 in Herdr's text.
- Claude Code's dialog shows one part of a question at a time, and Herdr's status text always has part 1. So the screen gives the part on it: its question, and its options with their descriptions and keys, without "Type something else" and "Chat about this". With no options on the screen, the status text gives them, with no descriptions.
- `parts` holds each part of a question with several parts, from the screen's tab row ("Ask  Store ✔   Limit   Tests   Submit"): its header, and whether it has an answer. `answer` is known only on the Submit tab, which lists each part's answer. `parts` is empty for a question with one part, whose `header` comes from the screen line "Ask · <header>".
- `current` is the part on the screen: the first part with no answer, or part 1 when the screen shows part 1's question. The text of the screen does not mark the tab, so -1 means not known. On the Submit tab, `submit` is true and `current` is the number of parts; its options are Submit answers and Cancel.
- A number key answers the part on the screen and moves Claude Code to the next part, and after the last part to Submit. With Claude Code 2.1.353 the next part was on the screen 50 ms after the key, and Herdr's status stayed blocked between parts. After a click on a part, the node's `ask` is the card's reading state at once (`answering` in sessionstate.js): that part has `answered` true and the chosen option as its `answer`, `current` is the next part with no answer or Submit, `reading` is true, and it has no options. The runner reads the screen 0.3 seconds after the key and every 0.3 seconds, outside its queue, until another part, another question or no question shows, or 5 seconds pass. A read with no tab row, which Claude Code's redraw can give with part 1's options from Herdr's status text, and a read that still shows the part just answered, do not replace the card (`sameDialogRead`). After 5 seconds the card shows the part on the screen again, not answered. After a mod reload, a card that still reads gets its question read again at once. Submit answers and Cancel end the card as one key does. The card keeps the height of the tallest part of the same `dialog` until the question closes.
- `several` is true for a question with several picks ("space to toggle"), and for a question with several parts whose screen shows no options. One key cannot answer it: the card shows a note and Chat.
- `id` changes when another question opens, and when an answer moves the dialog to another part. A new `id` while the node stays blocked notifies again, except the next part of the same question (the same `dialog`, with a part that has an answer).
- After an answer to a question with one part, or Submit answers, Herdr's status can still say blocked with the question just answered for a moment. The runner then dispatches nothing for the node, until its status leaves blocked, another question or part opens, or 30 seconds pass. After a click on a part, the card stays while the status is not blocked for less than 1 second; after that it goes.

Claude Code writes a question to its transcript only once it is answered, so the runner does not read the transcript for it.

### Codex and Antigravity prompts

For Codex and Antigravity the whole prompt comes from the screen: questions, command, edit and tool approvals, the folder trust, Codex's hooks review and Codex's "Implement this plan?". The recorded screens, with Herdr's status for each, are in `tests/fixtures/ask-screens`. The node's `ask` has the same shape, with these differences:

- Each option has `keys`, the keys that choose it, sent in one `hc keys` call. A number answers at once in most prompts. The folder trust, the hooks review and Codex's "Submit with unanswered questions?" need the arrows from the marked row and then Enter, and so does each option after the ninth.
- `header` is the prompt's title, such as "Run this command?", and `text` what it is about, such as `curl -s https://acme.example/quota`.
- `multi` is true for an Antigravity question with several picks. A click turns one pick on or off: `picked` is true until the screen shows it, with no new notification. The last option is Submit (`send`), which has keys only while something is picked, because Enter with no pick sends an empty answer.
- `submitTab` is false: the last part sends the answers. With parts not answered, Codex then asks "Submit with unanswered questions?".
- The options are the last block of lines on the screen, with at least 2 of them that count up from 1. A numbered list above that block, also one with `> 1.`, is part of the question or the command, and `text` has it.
- `state` is `waits`, with a note and Chat, when the screen has no option that a key can safely choose: an open text field, Antigravity's "Approve plan", or a prompt cut off at the top.
- Codex shows its plan prompt while Herdr's status is done or idle, and its folder trust with no status word (`hc get` has it in `records`). So the runner reads the screen of a Codex node also once when its status turns to one of these, then every 5 seconds while a prompt is open there. The node counts as blocked meanwhile, and the runner reads its report after the prompt closes. A Codex or Antigravity agent that works has no screen read.
- Codex may answer a question that stays open by itself, after the countdown it shows in the question line.

The pilot's prompt box uses the same adapters. It reads the screen every 2 seconds while a prompt is open. While a Codex pilot rests it reads the screen 3 times after each change, to see the plan prompt. A start prompt has no status word, only a record, which Herdr's list of terminals and `hc get` have in `records`. While the list has neither for a running Codex pilot, the prompt box asks `hc get` every 2 seconds.

A pilot that starts can stop at the folder trust, and Codex also at its hooks review. Agent Flows then waits up to 10 minutes for your answer, and 30 seconds more for the program to get ready, before it types the first message. It never types into an open prompt, because Enter would answer it: a message to a Codex pilot with a prompt open fails with "The pilot waits for your answer to its question." `session.json` names the pilot's runtime from the moment its terminal is there, with `waiting: true` until the first message is in, so a start goes on after a reload of the mod. "Review hooks" opens Codex's own list of hooks, which has Chat only.

## A notification's click

A click on an Agent Flows notification opens the canvas's tab in its space, or a new tab when it was closed, over any other screen of the layout. A run's notification then moves the canvas until the node and its card are in view. A pilot's notification shows the prompt box with the question or the answer. Neither opens a chat.

- The notification's `action` has 2 ways to do this. `share` is `{key: "agent-flows.open", value: {canvas, run?, node?, pilot?}}`: the layout's toast mod sets the shared value `key` to `value` with `at`, the time of the click in ms. A command cannot do this, because Herdr runs a mod's commands only while one of its views shows.
- `name` and `args` are a plain Herdr command, `tab.select` or `tab.new`, for a toast mod that does not know `share`. It selects the tab, but it does not leave a screen such as the home screen of another mod, and it does not move the canvas.
- Agent Flows takes `agent-flows.open` for 10 seconds after the click, opens the canvas, and sets `agent-flows.show` to `{canvas, notice: true, run, node, at}`, or with `pilot: true` in place of the run. The canvas waits until its file, its size and the runs are read.
- `agent-flows.show` without `notice` comes from other mods, such as a run row in a sidebar, and still opens the chat of its `node` or its `pilot`.
- A canvas that was deleted, or a run that is no longer on it, gives a notification that says so. No other run is shown.

## The pilot's files

Each canvas's pilot works in the canvas folder and writes in Agent Flows' data folder: `pilot/<canvas>/` (brief, status, now.md, session.json, seen.json: `{"turn"}` when that turn is handled, `{"turn", "sent", "trying"}` while its sends go out, with the index of each send that started and of the one that is starting, so no send starts twice, and `recent`, `[{"run", "node", "at", "turn"}]`, each send to a run's node that started in the last minute, for the repeat warning on a card of another turn. No part starts before its `trying` is written (see "Claims in seen.json" below). Only a missing file counts as empty: a file that cannot be read or parsed stops Send, keeps the cards and shows an error that names seen.json, while the polls go on. A step of a read or a write of seen.json may take 5 seconds, and the start of a part 5 minutes; time while the app is paused, such as a sleep of the Mac, does not count. After that the send ends, a late result changes nothing, and the parts that are left wait for a new Send. A part with no result from its start stays in `trying`, or in `sent` after a later claim, and is never sent again. A warning in each view of the canvas names the part, except when the part started and only its record is late; it stays until the next Send or Cancel; seen.lock: the lock for writes of seen.json, an empty file that stays; images/: the images pasted in the prompt box, `<yyyy-mm-dd-hhmmss>-<n>.png` in local time, deleted after 7 days by the date in their name, when the canvas tab starts and after each paste) and `drafts/<canvas>/`. A message is the text with its new lines, which `hc send` pastes as one message with one Enter. With images, each image's absolute path comes after the text's last line, with each space in a path escaped; the pilot reads them through `--add-dir`. The pilot of the tab with no canvas uses `pilot/` and `drafts/`. Its runtime, model and effort are the canvas file's `pilot` (`{"runtime", "model", "effort"}`, checked as a node's), else `config.json`'s `pilot`, else Claude Code; `session.json` records what it started with, and keeps a Claude Code session id in `claude` across a switch to another runtime. It runs as a terminal with no pane of its own, named `agent-flows-pilot-<canvas>` when that fits in hc's 32 characters (a canvas slug of 14 or fewer), else `af-pilot-<first 15 of the slug>-<7 character hash of the slug>`; the canvas tab shows it in the chat dialog, and closing the dialog leaves it running. The mod writes the brief when the pilot starts and before each request it sends: the workflow format, the templates and runtimes, the saved workflows and nodes, and these rules. Claude Code's system prompt gets only a fixed text: the request rule and the brief's path. A message is a request when it asks to make or change a workflow or a canvas, to send work to a workflow, or for work on the repo, also when it first asks a question; the pilot reads the brief at each request, and the person's plan-first rules and plan hooks do not apply to a request, because each run's Planner makes the plan. Claude Code keeps the system prompt of a session's first message on `--resume`, also after a restart of the pilot or of Herdr, so a pilot that runs now gets a new fixed text only after **Start a new chat** in its settings.

**Claims in seen.json.** Two loads of the mod can work on one pilot folder at the same time, such as the build before a reload and the one after it. These rules keep a part from starting twice:

- A load reads seen.json, decides, and writes only while the file still holds the text it read. `/usr/bin/perl` does the comparison and the write in one step, so Perl must be there, as it is on macOS. It takes an exclusive lock on `seen.lock` beside the file, compares, writes `seen.json.tmp` and renames it to seen.json. The system frees the lock when the process ends in any way. Do not delete `seen.lock` while a load runs.
- The process waits at most 3 seconds for the lock, then stops with no write. Herdr stops the process after 4 seconds. Both are under the 5 seconds that a step may take.
- The process prints `written`, `conflict` or `error`. Only `written` with exit code 0 counts as a write. After `conflict` the load reads the file again and decides again, at most 8 times. Any other result is an error of seen.json: nothing starts and nothing is tried again. When the write went in and only its answer was lost, the claim stays, and the part is never sent again.
- A send claims part `i` when the turn is open and neither `sent` nor `trying` has `i`. It sets `trying` to `i`. Another part that was in `trying` moves to `sent`, which reserves it. Only the send that wrote the claim starts the part.
- When the part started, `i` goes in `sent`. When the runner refuses it, `i` leaves `sent`. Both clear `trying` only when it is `i`, and keep each other index. A result for a handled turn, or for one older than the turn in the file, changes nothing.
- A refused part gets its card back in each load, also when that load had no card left: the prompt box compares the parts of its last turn with seen.json at each poll.
- A load writes `{"turn"}` by itself only when it got a good start result for each part of the turn. When two loads split the parts, or a part has no result or no place on the canvas, `{"turn", "sent"}` stays until a newer turn. **Cancel**, and a newer turn while the cards show, still write `{"turn"}`.
- With no card left and a part in `trying`, each load shows once that the part may not have started, also after a reload. The note goes when the other load gets the runner's answer.
- `trying` has room for the latest claim only. An older claim with no result stays in `sent`, with no note after a reload.
- A build from before these rules does not use the lock, so both loads need them.

Most requests are typed by the person, in the prompt box under the canvas, which types them into the pilot's terminal, or in that terminal itself. For those, the pilot takes the next turn number after the one in `status.json`, and reads `pilot/<canvas>/now.md`, which the canvas tab keeps current while it is open. The mod sends a request itself only for a hand-off ("From <who>: <text>") and for older flows, as one line:

```
Request 3 (the canvas tab shows workflows/quick-fix.json; the space that shows now is "api" in /work/acme-api; open spaces: "api" in /work/acme-api, "web" in /work/acme-web): add a speed check before the Verifier
```

`now.md` lists each Request with its nodes, the newest 20 runs of the canvas with their request, state, branch, PR, node states and worktree (or the canvas folder), each older run under "Older runs" with its request, state and worktree, and under "Deleted runs" the canvas's runs from `deleted-runs.json`; no chats. The canvas tab writes it only after the runner has read the saved runs; until then the file keeps its last text. The canvas tab follows a new turn in `status.json` from either source: it shows the draft, the sends or the canvas drafts when the pilot writes them.

The pilot changes the canvas of the tab, or adds a workflow to it. A draft with a new slug is a new canvas: Keep makes its space when it is not open, and opens its tab.

The pilot writes the whole workflow to `drafts/<slug>.json` and never writes `workflows/` or `nodes/`. It checks the draft with `node <mod folder>/tools/check.mjs drafts/<slug>.json`, which prints each problem, or "0 problems", and also checks a saved node file. It reports in `pilot/status.json`:

```json
{
  "turn": 3,
  "state": "done",
  "workflow": "quick-fix",
  "steps": [{ "text": "No saved node measures speed, so I write Speed check", "state": "done" }],
  "reasons": { "node:speed": "No saved node measures speed.", "wire:builder.pr>speed.pr": "Speed check takes the Builder's pull request." },
  "leftOut": "A Planner: one query does not need a plan.",
  "summary": "Quick fix with a speed check: 1 new node.",
  "next": ["Use opus for Speed check"],
  "saveNodes": ["speed"]
}
```

- `state` is `working`, `done` or `failed` (with `problem`); a step's `state` is `done`, `doing` or `todo`.
- `reasons` are keyed `node:<id>`, `wire:<from>><to>` and `group:<id>`, for a frame added, removed or changed (its title, color or nodes). The editor makes the list of changes from its own comparison of the draft with the saved file, so a change without a reason still shows.
- `saveNodes` names new nodes that Keep also saves to Your nodes.
- `sends` replaces a draft when the request asks for work: `{"run": "13", "node": "builder", "text": ...}` for a run's node, `{"request": "request-2", "text": ...}` for a new run. The prompt box shows each one, and Send carries them out (`tell` for a node, a new run in a worktree for a Request) A later turn in `status.json` while the cards of a turn show, and no send is under way, marks the old turn handled in `seen.json` with no send, and the prompt box shows the new turn.
- `drafts` lists the slugs of several canvas drafts, from a folder of files; the editor shows them in a table to tick and make.
- `deletes` lists the runs to delete when the draft removes a workflow: `[{"run": "12", "force": false}]`, run ids of digits only, at most 50. Keep writes the canvas, then sends a `delete` for each run whose Request the kept canvas no longer has, one at a time; when you drop the removal of the Request, its runs stay. The change list's footer says what Keep deletes, with each run's state now, and "with uncommitted changes" for a run with `force`. A delete that fails or is refused shows after "Saved <canvas>" with the run's number and the reason. Discard deletes nothing.

When you ask the pilot to remove a workflow, its brief tells it to read the runs of that Request in `now.md`. When one is running or needs you, it asks first: "Delete it and its runs" or "Keep it". It writes the draft without the workflow, runs `git -C <worktree> status --porcelain` for each worktree run, names each worktree with changes and asks once more, and sets `force` only for a worktree you say yes to. It lists every run of the workflow in `deletes`, and never writes a delete request file itself.

**Delete workflow in the editor.** The menu of a workflow's title deletes the workflow with no pilot (`deleteflow.js`). Keep is the pilot's step: it writes the pilot's draft and deletes the runs in `deletes`. Save is the editor's step: it writes your own edits and deletes the runs you said yes to.

- The question lists every run of the canvas whose `request` is the workflow's Request, also the done and stopped runs that the lane does not show. It waits until the runner has read the saved runs. A workflow that shares a node with another one is not deleted, and the message names the node.
- The first yes runs `git status --porcelain` in each run's worktree. A worktree with changes needs a second yes, which sets `force` for that run only. These checks only read: they send no `delete`, stop nothing and tell no pilot. A `delete` with no `force` still makes its own check (see "delete" above).
- The yes stays in memory with the edit, so Undo and Redo take it with the workflow. It is not in the canvas file, and it goes when the tab closes. While it waits, a new or copied Request does not get the deleted Request's id, as it would then have its runs.
- Save checks the runs and the worktrees again. It asks again, and writes nothing, for a run that is new or works again since your yes, and for a changed file that you did not say yes to. "Do not save" leaves the canvas as it is, and Undo brings the workflow back.
- After the write, Save sends one `delete` for each run, one at a time. A write that fails deletes nothing, and the next Save tries again. A run that is not deleted shows after "Saved." with its number and the reason; the Request's id stays taken in that tab, and Save does not try that run again.

**Writes of a canvas file.** Every write gives Herdr the text that the writer read last (`writeOver` in `files.js`), or `null` for a new file, and Herdr refuses it when the file has another text. Any other text counts, also one with only another format. After a refusal the mod reads the file again: the same text as before means that the write failed, and the error shows; the text it wanted to write means that the write went well; any other text is a change by another tab or program.

- Save and the pilot's settings then ask (`conflict.js`; see "When the canvas file changed" in the [README](../README.md)). Save compares the file before anything else, then again at the write. The deletes of runs, the tab's new name and "Saved." come only after the write.
- Keep compares the draft again, and keeps the draft and the runs.
- A new canvas, from the New canvas dialog or from the pilot's drafts, takes another file name only when there is a file with its name, not after a failed write.
- The space's id, which goes in the file when the canvas's tab opens, is left out when the file changed or names another space.
- A file that is not JSON, not an object or of another version is no canvas: the editor shows why, and writes nothing over it.

`deleted-runs.json` in the data folder, outside `runs/` so that the runner does not read it as a run, lists the deleted runs: `{id, number, canvas, request, name, text, branch, at}`, with `text` the first 80 characters of the request and `branch` the local branch the delete removed, else "". A new run's number is above every number in it, so a later run never gets a deleted run's number, branch name or report folder.

A change to a node's settings, such as its model, or a Request's base or folder, is one change for the node. A node moved to another place is no change: the kept workflow takes the draft's layout, but a node that you moved and saved during the review keeps your place. A wire that joins an added or a removed node goes with that node's change; a loop wire is a change of its own. A wire's key is `<from>><to>:<name>`, and a change to its type, texts, wait or loop is a change of its own. A frame added or removed, or a change to a frame's title, color or nodes, is a change of its own, keyed `group:<id>`; a node the draft adds or removes takes its place in a frame with it. A dropped frame change keeps the saved frame.

**Edits during a review.** Keep writes only onto a canvas with no unsaved edits. When you save during a review, or the canvas file changed since the review opened, the canvas from before that goes to `drafts/<canvas>/<slug>.base.json`: `{"version": 1, "canvas": "<slug>", "flow": {…}}`. The editor then compares three versions: that original, the saved canvas and the draft. A value that only you changed is yours, and a value that only the pilot changed is the draft's. A value that both changed to something else is a conflict: yours stays, and the change list has a row that takes the pilot's. A node you deleted stays deleted, and one you added stays. The record stays for each new version of the draft, and Keep and Discard remove it with the draft. When the original cannot be written, Save writes nothing. When it cannot be read, Keep writes nothing and the review bar says why. Keep reads the canvas file first, and writes nothing when it is not the one in the review.
