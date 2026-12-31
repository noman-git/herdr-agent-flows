// What a Claude Code session shows now, read from its transcript and from Herdr's status for its terminal: the question
// its dialog asks, a plan that waits for Start, a wait for you, the tool it runs, or its last answer. The prompt box
// draws this state outside the terminal, and its buttons type into the terminal what you would type there. No Herdr
// imports: tests load this file as it is.

import { agentState, isStop } from "./agentstate.js";

const PLAN_PLUGIN = "cc-plugin-plan";
const PLAN_FILE = /plan-for-review\.md$/;

/** The JSON entries of transcript text, one per line; a line that does not parse is left out. */
export function entries(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {}
  }
  return out;
}

const blocks = (e) => (Array.isArray(e?.message?.content) ? e.message.content : []);

/** The whole text of the user entry that Claude Code writes when Esc stops its turn. */
const INTERRUPT_MARK = /^\[Request interrupted by user(?: for tool use)?\]$/;

/** True for Claude Code's own entry about Esc: its one text block is the mark, so a message that quotes it is not one. */
export function interruptMark(e) {
  const c = e?.type === "user" ? e.message?.content : null;
  return Array.isArray(c) && c.length === 1 && c[0]?.type === "text" && INTERRUPT_MARK.test(String(c[0].text ?? ""));
}

/**
 * The Esc that stopped the turn the transcript `list` ends with, `{id, at}`: the entry's id, and its time in ms. Null
 * when a message, an answer or a tool call came after it, as when the end of background work starts a new turn. The
 * entries of subagents (`isSidechain`) do not count.
 */
export function claudeInterrupt(list) {
  let stop = null;
  for (const e of list ?? []) {
    if (e?.isSidechain) continue;
    if (interruptMark(e)) stop = { id: String(e.uuid ?? e.timestamp ?? ""), at: Date.parse(e.timestamp) };
    else if (typed(e) || e?.type === "assistant") stop = null;
  }
  return stop;
}

/** True for a message the person typed: a user entry with text, not a tool result and not a note from Claude Code. */
export function typed(e) {
  if (e?.type !== "user" || e.isMeta || interruptMark(e)) return false;
  const c = e.message?.content;
  if (typeof c === "string") return c.trim() !== "";
  return Array.isArray(c) && c.some((b) => b.type === "text") && !c.some((b) => b.type === "tool_result");
}

/** A short form of what a tool call does: its description, the file it touches or the start of its command. */
export function toolWords(use) {
  const i = use?.input ?? {};
  const what = i.description || i.file_path || i.path || i.pattern || i.command || i.url || i.query || "";
  const name = String(use?.name ?? "").replace(/^mcp__[^_]+(?:_[^_]+)*__/, "");
  const text = String(what).split("\n")[0];
  return text ? `${name}: ${text.length > 80 ? `${text.slice(0, 79)}…` : text}` : name;
}

/**
 * The state of a session from its transcript `list` (see entries) and Herdr's `status` for its terminal
 * ({state, kind, msg}, or null):
 * - "asks": its question dialog is open; `questions` holds each question with its options. From Herdr's status text
 *   alone, `screen`, the end of its terminal's screen, gives the part on the screen, its header and options, and the
 *   question's `parts`, `current` and `submit`, or `several` for several picks (see withScreen and askScreen).
 * - "plan": the plan sidebar waits for Start; `plan` is the plan file's path when the transcript names it.
 * - "waits": its terminal waits for you for another reason, such as a permission prompt; `text` says what Herdr saw.
 * - "error": it stopped on an API error, or on a usage limit it does not wait out; `agent` is that state (see
 *   agentState in agentstate.js). An error entry in the transcript, or Herdr's error state, gives it.
 * - "stuck": it waits on the API and goes on by itself: a usage limit it waits out; `agent` is that state.
 * - "stopped": Esc stopped its turn, and nothing came after it (see claudeInterrupt): `id` and `at` of that Esc, and
 *   `text`, the last text before it. It comes before a "working" status and an open tool call, which can be old.
 * - "working": it works; `text` names the tool it runs now.
 * - "answered": its turn is over; `text` is its last answer and `at` the time of that answer.
 * - "idle": nothing yet.
 */
export function sessionState(list, status = null, screen = "") {
  const pending = new Map();
  let question = null, waiting = false, plan = null, answer = null, at = null;
  for (const e of list) {
    const row = e?.pluginRow;
    if (row?.plugin === PLAN_PLUGIN && row.data?.key === "isWaiting") waiting = Boolean(row.data.value);
    if (typed(e)) {
      answer = null;
      at = null;
      waiting = false;
    }
    if (interruptMark(e) && !e.isSidechain) {
      pending.clear();
      question = null;
      waiting = false;
    }
    if (e?.type === "assistant") {
      for (const b of blocks(e)) {
        if (b.type === "tool_use") {
          pending.set(b.id, b);
          if (b.name === "AskUserQuestion") question = b;
          if (b.name === "Write" && PLAN_FILE.test(b.input?.file_path ?? "")) plan = b.input.file_path;
        }
        if (b.type === "text" && b.text?.trim()) {
          answer = b.text.trim();
          at = e.timestamp ?? null;
        }
      }
    }
    if (e?.type === "user") {
      for (const b of blocks(e)) {
        if (b.type !== "tool_result") continue;
        pending.delete(b.tool_use_id);
        if (question?.id === b.tool_use_id) question = null;
      }
    }
  }
  const busy = status?.state === "working";
  if (question && status?.state !== "working") {
    return { state: "asks", questions: (question.input?.questions ?? []).map(oneQuestion), id: question.id };
  }
  const told = status?.state === "blocked" && status.kind === "question" ? fromStatus(status.msg) : null;
  if (told) {
    const { questions, several, parts, current, submit, id } = withScreen(told, String(status.msg ?? "").trim(), screen);
    return { state: "asks", questions, id, several, parts, current, submit };
  }
  if (waiting && !busy) return { state: "plan", plan };
  if (status?.state === "blocked") return { state: "waits", text: String(status.msg ?? "").trim() };
  const api = agentState({ status, entries: list });
  if (api && api.kind !== "retrying") return { state: isStop(api) ? "error" : "stuck", agent: api };
  const stop = claudeInterrupt(list);
  if (stop) return { state: "stopped", ...stop, text: answer ?? "" };
  const running = [...pending.values()].pop();
  if (busy || running) return { state: "working", text: running ? toolWords(running) : "" };
  if (answer) return { state: "answered", text: answer, at };
  return { state: "idle" };
}

/**
 * The open question in Herdr's status text for a terminal, "answer: <question> (<option> · <option>)": Claude Code
 * writes a question to its transcript only once it is answered, so while it is open only Herdr has it. The option list
 * is the balanced group that ends at the last ")", so a label such as "Redis (Recommended)" and parentheses in the
 * question work. A label with " · " splits in 2: the text alone cannot tell it from 2 labels. Null when the text is not
 * in that form.
 */
export function fromStatus(msg) {
  const text = String(msg ?? "").trim();
  const head = /^answer:\s*/.exec(text);
  if (!head || !text.endsWith(")")) return null;
  let depth = 0, open = -1;
  for (let i = text.length - 1; i >= head[0].length; i--) {
    if (text[i] === ")") depth++;
    else if (text[i] === "(" && --depth === 0) {
      open = i;
      break;
    }
  }
  if (open < 0) return null;
  const options = text.slice(open + 1, -1).split(" · ").map((o) => o.trim()).filter(Boolean);
  const question = text.slice(head[0].length, open).trim();
  return options.length ? { question, header: "", multi: false, options: options.map((label) => ({ label, description: "" })) } : null;
}

/** What the canvas and the prompt box say for a question that one key cannot answer. */
export const SEVERAL_NOTE = "One click cannot answer a question with several picks, or a part the screen does not show. Answer in the chat.";

/** Options of Claude Code's dialog that take typed text, not a click: they are left out of the options read. */
const FREE_TEXT = /^(Type something( else)?\.?|Chat about this)$/i;

/**
 * What the end of a terminal's screen says about the open question of Claude Code's dialog, which Herdr's status text
 * does not (see tests/fixtures/ask-screens):
 * - `several`: it takes several picks ("space to toggle"), which one key cannot answer; or it has several parts
 *   ("←/→ to switch") and the screen gives no part to answer.
 * - `header`: the header of a question with one part, from the line "Ask · <header>".
 * - `parts`: each part of a question with several parts, from the tab row "Ask  <header> ✔   <header>   Submit":
 *   `{header, answered, answer}`. `answer` is only known on the Submit tab. [] for a question with one part.
 * - `submit`: true on the Submit tab, whose `options` are "Submit answers" and "Cancel".
 * - `current`: the index of the part on the screen: the first part with no answer, or -1 when the screen shows an
 *   answered part, which the text cannot tell apart (Claude Code marks the tab with color). parts.length on Submit.
 * - `question` and `options` (`{label, description, key, chosen}`): the question on the screen and its numbered
 *   options with their keys, without "Type something else" and "Chat about this". "" and [] when the screen has none.
 */
export function askScreen(screen = "") {
  const all = String(screen ?? "").split("\n");
  let foot = -1;
  for (let i = all.length - 1; i >= 0 && foot < 0; i--) if (/to navigate|enter to select|esc to cancel/.test(all[i])) foot = i;
  const lines = all.slice(0, foot < 0 ? all.length : foot + 1);
  let top = -1;
  for (let i = lines.length - 1; i >= 0 && top < 0; i--) if (/^\s*Ask(\s·\s|\s{2,}\S)/.test(lines[i])) top = i;
  const tail = lines.map((l) => l.trim()).filter(Boolean);
  const picks = /space to toggle/.test(tail.slice(-4).join("\n"));
  const switches = /←\/→ to switch/.test(tail.slice(-4).join("\n"));
  const none = { several: picks || switches, header: "", parts: [], submit: false, current: -1, question: "", options: [] };
  if (top < 0) return none;
  const row = lines[top].trim();
  const one = /^Ask · (.+)$/.exec(row);
  const tabs = one ? [] : row.split(/\s{2,}/).slice(1);
  if (!one && tabs.pop() !== "Submit") return none;
  const parts = tabs.map((t) => ({ header: t.replace(/\s*✔$/, "").trim(), answered: /✔$/.test(t), answer: "" }));
  const body = lines.slice(top + 1, foot < 0 ? lines.length : foot);
  const options = [], words = [], said = [];
  for (const raw of body) {
    const l = raw.trim().replace(/^│\s*/, "");
    if (!l || /^─+$/.test(l)) continue;
    const m = /^(?:❯\s*)?(\d+)\.\s+(.*)$/.exec(l);
    if (m) {
      const label = m[2].replace(/\s*✔$/, "").trim();
      options.push({ label, description: "", key: m[1], chosen: /✔$/.test(m[2]) });
    } else if (options.length) {
      const o = options[options.length - 1];
      o.description = o.description ? `${o.description} ${l}` : l;
    } else {
      const a = /^(.+?):\s{2,}(.+)$/.exec(l);
      if (a && parts.some((p) => p.header === a[1].trim())) said.push([a[1].trim(), a[2].trim()]);
      else words.push(l);
    }
  }
  const submit = !one && options.some((o) => o.label === "Submit answers");
  if (submit) {
    for (const [h, a] of said) {
      const p = parts.find((x) => x.header === h);
      if (p) Object.assign(p, { answer: a === "Not answered" ? "" : a, answered: a !== "Not answered" });
    }
  }
  const shown = options.filter((o) => !FREE_TEXT.test(o.label));
  const current = submit ? parts.length : shown.some((o) => o.chosen) ? -1 : parts.findIndex((p) => !p.answered);
  return {
    several: picks || (switches && !one && !shown.length),
    header: one ? one[1].trim() : "",
    parts, submit, current,
    question: submit ? "" : words.join(" "),
    options: shown,
  };
}

/**
 * The open question from Herdr's status text, `told` (see fromStatus) and `text`, with what the end of the terminal's
 * `screen` says (askScreen). Claude Code's dialog shows one part of a question at a time, and Herdr's status text
 * always has part 1, so the screen gives the question and the options of the part on it, each with its key; with no
 * options on the screen, the status text gives them. `parts` ([] for a question with one part), `current` (the part on
 * the screen, parts.length on the Submit tab, -1 when the screen cannot tell) and `submit` come from askScreen.
 * `several` says one key cannot answer it: several picks, or parts with no options on the screen. `id` is the same
 * for the same part of the same question, and changes when an answer moves the dialog to another part.
 */
export function withScreen(told, text, screen = "") {
  const a = askScreen(screen);
  const parts = a.several ? [] : a.parts;
  let current = a.current;
  if (current < 0 && parts.length && a.question === told.question) current = 0;
  const shown = !a.several && a.options.length > 0;
  const header = a.submit ? "Submit" : parts[current]?.header ?? a.header;
  const question = { ...told, header, ...(shown ? { question: a.submit ? "" : a.question || told.question, options: a.options } : {}) };
  const where = parts.length ? `\n${a.submit ? "submit" : current}\n${parts.map((p) => (p.answered ? "1" : "0")).join("")}\n${question.question}` : "";
  return { questions: [question], several: a.several, parts, current: parts.length ? current : -1, submit: a.submit, id: `asks\n${text}${where}` };
}

/**
 * The open question of a run's agent, from Herdr's status for its terminal ({state, kind, msg}) and the end of its
 * screen (hc read), or null when it does not wait for you. The transcript has no part in it: Claude Code writes a
 * question there only once it is answered.
 * - A status text in the "answer:" form gives `{state: "asks", questions: [one], header, several, parts, current,
 *   submit, id, text}`, with the part on the screen (see withScreen). `text` is that part's question.
 * - Any other wait gives `{state: "waits", questions: [], text, partial: true}`: Herdr's text, with no options.
 * `id` is the same for the same question and part, and changes when another question or part opens. `dialog` is the
 * same for every part of one question.
 */
export function nodeAsk(status, screen = "") {
  if (status?.state !== "blocked") return null;
  const text = String(status.msg ?? "").trim();
  const q = fromStatus(text);
  if (!q) return { state: "waits", questions: [], header: "", several: false, partial: true, parts: [], current: -1, submit: false, id: `waits\n${text}`, dialog: `waits\n${text}`, text };
  const { questions, several, parts, current, submit, id } = withScreen(q, text, screen);
  return { state: "asks", questions, header: questions[0].header, several, parts, current, submit, partial: false, id, dialog: `asks\n${text}`, text: questions[0].question };
}

/**
 * The state of the card of question `ask` (see nodeAsk and sessionState) right after a click on option `option` of the
 * part on the screen, before the screen is read again: that part is answered with the option's label, `current` moves
 * to the next part with no answer after it, or to the Submit tab, and `reading` is true. The part's question and
 * options are not known yet, so `questions[0]` has none. `answered` is `{part, header, label}` of the click, `was` the
 * id of the part that was clicked, and `id` that id plus "reading". Null for a question with one part, the Submit tab,
 * or a part the screen does not name: those keep the card's old way.
 */
export function answering(ask, option) {
  const parts = ask?.state === "asks" && !ask.several ? ask.parts ?? [] : [];
  const at = ask?.current ?? -1;
  const label = ask?.questions?.[0]?.options?.[option]?.label;
  if (!parts.length || ask.submit || at < 0 || at >= parts.length || label == null) return null;
  const nextParts = parts.map((p, i) => (i === at ? { ...p, answered: true, answer: label } : p));
  let next = nextParts.findIndex((p, i) => i > at && !p.answered);
  if (next < 0) next = parts.length;
  const header = next === parts.length ? "Submit" : nextParts[next].header;
  const q = ask.questions[0];
  return {
    ...ask,
    questions: [{ ...q, header, question: "", options: [] }],
    header,
    parts: nextParts,
    current: next,
    submit: false,
    reading: true,
    answered: { part: at, header: parts[at].header, label },
    was: ask.id,
    id: `${ask.id}\nreading`,
    text: "",
  };
}

/** The part of an ask's id that is the same for every part of one question (nodeAsk's `dialog`). */
export const dialogOf = (a) => a?.dialog ?? String(a?.id ?? "").split("\n").slice(0, 2).join("\n");

/**
 * True when screen read `next` (see nodeAsk and sessionState) should not take the place of `prev`, the card's state
 * while it reads the next part (see answering): a read of the same question with no tab row, which Claude Code's
 * redraw can give with part 1's options from Herdr's status text, or a read that still shows the part just answered.
 * False when `prev` does not read, and for another question, a read with no question, or the next part.
 */
export function sameDialogRead(prev, next) {
  if (!prev?.reading || next?.state !== "asks" || next.reading) return false;
  if (dialogOf(next) !== dialogOf(prev)) return false;
  if (!next.parts?.length) return true;
  if (next.id === prev.was) return true;
  const at = prev.answered?.part ?? -1;
  if (at >= 0 && !next.parts[at]?.answered) return true;
  return !next.submit && next.current === at;
}

const oneQuestion = (q) => ({
  question: String(q?.question ?? ""),
  header: String(q?.header ?? ""),
  multi: Boolean(q?.multiSelect),
  options: (q?.options ?? []).map((o) => ({ label: String(o?.label ?? ""), description: String(o?.description ?? "") })),
});

/**
 * The key that picks option `i` of the open question in the terminal, as a person presses it: the number the screen
 * gives the option, else its place. On the Submit tab, option 0 is "Submit answers". Null when one key cannot answer
 * it: several questions, or a question that takes several options (`several` from nodeAsk says one of these). Those
 * are answered in the chat.
 */
export function answerKey(state, i) {
  if (state?.state !== "asks" || state.several || state.questions.length !== 1) return null;
  const q = state.questions[0];
  if (q.multi || i < 0 || i >= q.options.length || i > 8) return null;
  return q.options[i].key ?? String(i + 1);
}

/** The first line of an answer, for one line in the prompt box, with markdown links and code spans unwrapped. */
export function firstLine(text, max = 120) {
  const raw = String(text ?? "").split("\n").map((l) => l.replace(/^[#>*\-\s]+/, "").trim()).find(Boolean) ?? "";
  const line = raw.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/`([^`]+)`/g, "$1");
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

const ASKS = /\b(should i|shall i|want me to|do you want|would you like|which (one|option|do you)|let me know|tell me (if|whether|which)|can you confirm|please confirm|your call|up to you|or should)\b/i;

/**
 * Whether an agent's last message asks the person something: its last paragraph has a question mark, or words such as
 * "Should I", "Want me to" or "Let me know". A guess from the text; it only shows or hides "Ask for the report".
 */
export function asksSomething(text) {
  const last = String(text ?? "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).pop() ?? "";
  return /\?/.test(last.replace(/`[^`]*`/g, "").replace(/https?:\/\/\S+/g, "")) || ASKS.test(last);
}
