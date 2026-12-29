# Claude Code question screens

Recorded on 2026-12-20 with Claude Code 2.1.353 (Haiku) in a herdr-core session of the sandbox, 200 columns. Each
`.txt` file is the end of `hc read` from the last rule line down. `status.json` is Herdr's status (`hc get`) for the
same moments.

- `recommended.txt`: a question with one part, whose first option is "Redis (Recommended)". The header line is
  "Ask · Store".
- `parts-1.txt`, `parts-2.txt`, `parts-3.txt`: a question with 3 parts (Store, Limit, Tests), on part 1, then after
  key 1, then after key 2.
- `parts-submit.txt`: the Submit tab after key 1 on part 3.
- `parts-back.txt`: key 2 on part 1, then the left arrow back to part 1.
- `parts-submit-partial.txt`: from there, the right arrow 3 times, to the Submit tab with 2 parts not answered.

What the screens show:

- The tab row is "Ask  <header>   <header>   Submit". A part that has an answer has " ✔" after its header. Text alone
  does not show the current tab: Claude Code marks it with color.
- Only the current part's question and options are on the screen, each option with its number and its description
  on the next line. The last option is "Type something else". An option that is the part's answer has " ✔" after its
  label.
- Herdr's status text does not change per tab: it always has part 1's question and options.
- A number key answers the current part and moves to the next tab. After the last part it moves to Submit.
- The Submit tab lists "<header>:  <answer>" or "<header>:  Not answered" for each part, then "1. Submit answers" and
  "2. Cancel". Key 1 there sends the answers.
- The AskUserQuestion entry is not in the transcript while the question is open.

# Codex and Antigravity prompt screens

Recorded on 2026-12-22 in a herdr-core session of the sandbox, 200 columns, or 60 columns for the names that end in
`-60`. Each `.txt` file is `hc read` from the last message down, with runs of more than 3 blank lines cut to 3 and the
folders changed to `/work/...`. `prompts.json` has `status` and `records` of `hc get` for the same moments.

- `codex-*`: Codex 0.179.0, with its own `CODEX_HOME` and a local fake model server, so the screens are Codex's own and
  the questions are ours.
- `agy-*`: Antigravity 1.6.2 with Gemini Helium (Low).

What `hc get` gives:

- Codex at start (`codex-trust`, `codex-hooks`): `status` is null, and `records` has `startup/trust` or `startup/hooks`
  with `blocked`. A question, a command, an edit and an MCP tool give `blocked` with a kind and no `msg`. The plan prompt
  (`codex-plan`) gives `done`, then `idle` after a key. It was on the screen when the status turned to `done`.
  "Review hooks" opens Codex's list of hooks (`codex-hooks-list`, `codex-hooks-event`), and the status is then `idle`.
- Herdr's `terminals()` lists a start prompt in the same way: `status` null, with the record in `records`.
- `hc send` types into a terminal at Codex's start prompt: with no status it does not count as blocked, and Enter
  answers the prompt.
- Antigravity gives `blocked` with a kind and a `msg` for each prompt. The `msg` of a question with several parts is
  always part 1's question. For a moment at start the kind is `auth`.

The keys, each tested in the terminal:

| Prompt | Keys |
|---|---|
| Codex question, command, edit, MCP tool, plan | The number answers at once. In a question with several parts it moves to the next part, and the last part sends all. |
| Codex trust, hooks, "Submit with unanswered questions?" | A number does not confirm. Up or Down to the option, then Enter. |
| Codex notes field (`codex-notes`) | A number is typed as text. |
| Antigravity question, command, edit | The number answers at once, as in Codex. |
| Antigravity several picks | The number toggles a box and moves the cursor there. Enter submits. Enter with no box picked sends an empty answer. |
| Antigravity trust | No numbers. Up or Down, then Enter. |
| Antigravity Write-in (`agy-write-in`) | A number is typed as text. Enter on the "Write-in..." row opens it. |

What the CLIs did not give:

- Codex adds a countdown to the question line of a question that stays open, "· auto-resolves in 45s"
  (`codex-one-timer`), and answers by itself at 0.
- Codex has no question with several picks. Its `request_user_input_async` tool (`codex-async`) shows the question as
  text and ends the turn: there is no dialog, and the reply is a normal message.
- Antigravity's plan wait (`agy-plan`, "Approve plan") shows no options. `/artifact` opens the review (`agy-plan-review`),
  where `n` rejects. `y` was not tested.
