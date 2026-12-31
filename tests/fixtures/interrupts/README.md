# Esc in a running agent

Recorded on 2026-12-29 in a Herdr sandbox on an acme repository: Claude Code 2.1.358 and Codex 0.179.0 on a local fake API, and Antigravity 1.6.5 with Gemini Helium. Each `<runtime>-<case>.jsonl` is the transcript without its bulky entries, `<runtime>-<case>.txt` the end of the screen after Esc, and `status.json` Herdr's status word and turn count around it.

| Case | What it is |
| --- | --- |
| `text` | Esc while the agent writes, then a new message |
| `tool` | Esc while a command runs in the foreground |
| `permission` | Esc in Claude Code's permission prompt |
| `background` | Esc while a background command runs |
| `subagent` | Esc while a subagent runs |
| `no-output` | Esc before the first output: Claude Code puts the prompt back in its field and writes no marker |
| `normal`, `normal-subagent` | a turn that ends by itself |

What they show:

- Claude Code writes a user entry with the marker text. Herdr keeps `working` and the old turn count while a subagent runs. The end of background work starts a new turn after Esc.
- Codex writes `turn_aborted` with the reason `interrupted`. Herdr says idle, also while a subagent runs. The rollout has `SubAgentActivity` with `started` and `completed`. The end of a subagent starts no turn. A background command starts with "Process running with session ID" in its output and ends with a `CommandExecution` item that has the same call id. A foreground command also runs on after Esc, but only its end is recorded. The rollout of a forked subagent (`codex-subagent-child.jsonl`) starts with a copied `turn_aborted`, before its own `task_started`.
- Antigravity sets `CANCELED` on the `PLANNER_RESPONSE`, or on the `GENERIC` entry of the tool that ran. `created_at` is the start of that step, not the time of Esc. Herdr says idle, also while a subagent runs. A background task that ends after Esc writes nothing to the transcript: its message waits in `messages/` next to the transcript's folder (`antigravity-background-message.json`), and no turn starts.
