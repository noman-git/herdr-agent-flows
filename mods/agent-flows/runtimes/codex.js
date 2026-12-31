// OpenAI Codex CLI runtime adapter: flags, subcommand resume, rollout JSONL session discovery and parsing,
// quota/error/approval state detection, and structured handoff history extraction.
// No Herdr imports: tests load this file as it is.

import { QUIET_MINUTES, bottomLines, clipText, defineAdapter, perm, tailBlocks, waitAsk } from "./base.js";
import { dialogAnswering, dialogKeys, dialogStill, joined, lastLine, lineAbove, openAsk, optionRows, withKeys } from "./dialog.js";
import { endWork, runningWork, startWork } from "./background.js";
import { entries } from "../sessionstate.js";
import { isStop, resetsOf } from "../agentstate.js";

const CODEX_LIMIT = /usage limit|rate limit|quota|weekly limit|limit reached|too many requests|429|out of credits/i;
const CODEX_RETRY = /retrying(?:\s+in\s+(\d+)s)?(?:\s*\(?(\d+)\/(\d+)\)?)?|reconnecting\.\.\.\s*(\d+)\/(\d+)/i;
const CODEX_TRUST = /trust this (?:folder|directory)|do you trust the contents of this (?:folder|directory)|trust and continue|hooks need review/i;
const CODEX_BOOTSTRAP_USER = /^(?:# AGENTS\.md instructions|<environment_context>|<permissions instructions>|<INSTRUCTIONS>|<collaboration_mode>)/;
const CODEX_VALUED = new Set(["-m", "--model", "-c", "--config", "-a", "--ask-for-approval", "-s", "--sandbox", "-p", "--profile", "-C", "--cd", "--add-dir", "-i", "--image", "--enable", "--disable", "--remote", "--remote-auth-token-env", "--env", "--local-provider"]);

/** Extracts the Codex session UUID from a rollout path `.../rollout-<timestamp>-<uuid>.jsonl`. */
export function codexSessionIdFromPath(path) {
  const m = /rollout-\d{4}-\d{2}-\d{2}T[\d-]+-([0-9a-f-]{8,})\.jsonl$/i.exec(String(path ?? ""));
  if (m) return m[1];
  const base = String(path ?? "").split("/").pop() ?? "";
  return base.endsWith(".jsonl") ? base.slice(0, -6) : "";
}

/** Extracts the session ID from a `codex resume [OPTIONS] <SESSION_ID>` command line. */
export function extractCodexSessionId(argv) {
  const list = Array.isArray(argv) ? argv : [];
  const idx = list.indexOf("resume");
  if (idx < 0) return "";
  for (let i = idx + 1; i < list.length; i += 1) {
    const a = String(list[i] ?? "");
    if (!a) continue;
    if (a === "--") return String(list[i + 1] ?? "");
    if (a.startsWith("-")) {
      const flag = a.split("=")[0];
      if (!a.includes("=") && CODEX_VALUED.has(flag)) i += 1;
      continue;
    }
    return a;
  }
  return "";
}

/** Joins text blocks from a Codex `response_item` message content array or plain string. */
function messageContentText(content) {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .map((b) => (typeof b === "string" ? b : b?.text ?? b?.input_text ?? b?.output_text ?? ""))
    .map((s) => String(s ?? "").trim())
    .filter(Boolean)
    .join("\n")
    .trim();
}

/** Short one-line label for a Codex tool/function call payload. */
export function codexToolWords(payload) {
  const name = String(payload?.name ?? "tool").replace(/^mcp__[^_]+(?:_[^_]+)*__/, "");
  let args = payload?.arguments ?? payload?.input ?? {};
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      const first = args.split("\n")[0].trim();
      return first ? `${name}: ${clipText(first, 80)}` : name;
    }
  }
  const what = args?.cmd || args?.command || args?.path || args?.file_path || args?.query || args?.pattern || args?.url || "";
  const first = String(Array.isArray(what) ? what.join(" ") : what).split("\n")[0].trim();
  return first ? `${name}: ${clipText(first, 80)}` : name;
}

/** Keeps only the fields needed for Codex session state, signals, and handoffs, dropping bulky tool outputs. */
export function slimCodexEntry(e) {
  if (!e || typeof e !== "object") return e;
  const p = e.payload && typeof e.payload === "object" ? e.payload : {};
  if (e.type === "session_meta") {
    return { type: e.type, timestamp: e.timestamp, payload: { id: p.id ?? "", cwd: p.cwd ?? "" } };
  }
  if (e.type === "response_item") {
    if (p.type === "message") {
      return { type: e.type, timestamp: e.timestamp, payload: { type: p.type, role: p.role ?? "", text: messageContentText(p.content) } };
    }
    if (p.type === "function_call" || p.type === "custom_tool_call") {
      return { type: e.type, timestamp: e.timestamp, payload: { type: p.type, call_id: p.call_id ?? "", name: p.name ?? "", label: codexToolWords(p), ...(p.name === "request_user_input" ? { questions: askedOf(p) } : {}) } };
    }
    if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
      return { type: e.type, timestamp: e.timestamp, payload: { type: p.type, call_id: p.call_id ?? "" } };
    }
    return { type: e.type, timestamp: e.timestamp, payload: { type: p.type ?? "" } };
  }
  if (e.type === "event_msg") {
    if (p.type === "user_message" || p.type === "agent_message") {
      return { type: e.type, timestamp: e.timestamp, payload: { type: p.type, message: String(p.message ?? p.text ?? "").trim() } };
    }
    if (p.type === "turn_aborted") {
      return { type: e.type, timestamp: e.timestamp, payload: { type: p.type, turn_id: p.turn_id ?? "", reason: String(p.reason ?? "").trim(), message: String(p.message ?? p.error ?? "").trim() } };
    }
    if (p.type === "error" || p.type === "stream_error") {
      return { type: e.type, timestamp: e.timestamp, payload: { type: p.type, message: String(p.message ?? p.error ?? "").trim() } };
    }
    if (p.type === "task_complete" || p.type === "turn_complete" || p.type === "task_started") {
      return { type: e.type, timestamp: e.timestamp, payload: { type: p.type, last_agent_message: String(p.last_agent_message ?? "").trim() } };
    }
    return { type: e.type, timestamp: e.timestamp, payload: { type: p.type ?? "" } };
  }
  return { type: e.type, timestamp: e.timestamp };
}

function isUserEntry(e) {
  if (e?.type === "event_msg" && e.payload?.type === "user_message") return true;
  if (e?.type === "response_item" && e.payload?.type === "message" && e.payload.role === "user") return true;
  return false;
}

function userTextOf(e) {
  const raw = e?.type === "event_msg"
    ? String(e.payload?.message ?? e.payload?.text ?? "").trim()
    : String(e?.payload?.text ?? messageContentText(e?.payload?.content)).trim();
  return CODEX_BOOTSTRAP_USER.test(raw) ? "" : raw;
}

function assistantTextOf(e) {
  if (e?.type === "event_msg" && e.payload?.type === "agent_message") return String(e.payload.message ?? e.payload.text ?? "").trim();
  if (e?.type === "event_msg" && (e.payload?.type === "task_complete" || e.payload?.type === "turn_complete")) return String(e.payload.last_agent_message ?? "").trim();
  if (e?.type === "response_item" && e.payload?.type === "message" && e.payload.role === "assistant") return String(e.payload.text ?? messageContentText(e.payload.content)).trim();
  return "";
}

/** The questions of a request_user_input call, `[{header, question}]`, from a rollout payload; [] for another call. */
function askedOf(p) {
  if (p?.name !== "request_user_input") return [];
  if (Array.isArray(p.questions)) return p.questions;
  try {
    return (JSON.parse(p.arguments ?? "{}").questions ?? []).map((q) => ({ header: String(q?.header ?? ""), question: String(q?.question ?? "") }));
  } catch {
    return [];
  }
}

/** The questions of the last request_user_input call with no output yet, from rollout entries; [] when none is open. */
function openQuestions(list) {
  let call = null;
  for (const e of list ?? []) {
    const p = e?.payload ?? {};
    if (e?.type !== "response_item") continue;
    if (p.type === "function_call" && p.name === "request_user_input") call = p;
    else if (p.type === "function_call_output" && (!p.call_id || p.call_id === call?.call_id)) call = null;
  }
  return call ? askedOf(call) : [];
}

const same = (a, b) => String(a).replace(/\s+/g, " ").trim() === String(b).replace(/\s+/g, " ").trim();

/**
 * Codex's dialogs (see tests/fixtures/ask-screens): `head`, the line that starts one, `foot`, the key hints under it,
 * and `how` its options are chosen: a number answers at once, or only Enter on the cursor's row does.
 */
const CODEX_DIALOGS = [
  { kind: "question", head: /^\s*Question (\d+)\/(\d+)(?: \((\d+) unanswered\))?(?: · auto-resolves in [\dhms ]+)?\s*$/, foot: /tab to add notes \| enter to submit (?:answer|all)/, how: "number" },
  { kind: "unanswered", head: /^\s*Submit with unanswered questions\?\s*$/, foot: /Press enter to confirm or esc to go back/, how: "cursor" },
  { kind: "approval", head: /^\s*Would you like to .+/, foot: /Press enter to confirm or esc to cancel/, how: "number" },
  { kind: "tool", head: /^\s*Field 1\/1\s*$/, foot: /enter to submit \| esc to cancel/, how: "number" },
  { kind: "plan", head: /^\s*Implement this plan\?\s*$/, foot: /enter select · esc back/, how: "number" },
  { kind: "hooks", head: /^\s*Hooks need review\s*$/, foot: /enter confirm · esc skip/, how: "cursor" },
  { kind: "trust", head: /^\s*Folder access\s*$/, foot: /enter continue · esc back/, how: "cursor" },
];

/** The dialog at the end of Codex's screen, `{d, m, body, rows}`: its CODEX_DIALOGS row, its text lines and its options; or null. */
function codexDialog(screen) {
  const lines = String(screen ?? "").split("\n").map((l) => l.trimEnd());
  const end = lastLine(lines);
  if (end < 0) return null;
  const foot = joined(lines.slice(Math.max(0, end - 2), end + 1));
  const d = CODEX_DIALOGS.find((x) => x.foot.test(foot));
  if (!d) return null;
  const top = lineAbove(lines, d.head, end);
  if (top < 0) return null;
  const hints = lines.findIndex((l, i) => i > top && i >= end - 2 && /^\s*(?:tab to add notes|press enter|enter)\b/i.test(l));
  const found = optionRows(lines.slice(top + 1, hints < 0 ? end + 1 : hints));
  if (!found) return null;
  return { d, m: d.head.exec(lines[top]), title: lines[top].trim(), body: lines.slice(top + 1, top + 1 + found.first), rows: found.rows };
}

/** True while Codex shows its list of hooks, or the hooks of one event, which "Review hooks" opens at a rest. */
function hooksOpen(screen) {
  const lines = String(screen ?? "").split("\n").map((l) => l.trimEnd());
  const end = lastLine(lines);
  return end >= 0 && /· esc (?:back|close)$/.test(lines[end]) && lineAbove(lines.slice(Math.max(0, end - 40), end), /^\s*(?:[A-Z]\w+ hooks|Hooks)$/) >= 0 && !codexDialog(screen);
}

/**
 * What a command or edit approval is for: the command or the file first, then Codex's reason. The command comes last on
 * the screen, so every line from its "$" on is a part of it, also one such as "Environment: prod".
 */
function approvalText(title, body) {
  const said = [];
  for (const l of body) {
    if (!l.trim()) continue;
    const m = !said.some((x) => x.startsWith("$ ")) && /^\s*(\$ |[A-Z][A-Za-z ]*: )/.exec(l);
    if (m || !said.length) said.push(l.trim());
    else said[said.length - 1] += ` ${l.trim()}`;
  }
  const target = said.filter((l) => /^(\$|Destination:)/.test(l)).map((l) => l.replace(/^\$ /, "").replace(/^Destination: /, ""));
  const rest = said.filter((l) => !/^(\$|Destination:|Environment:|Description:)/.test(l));
  return target.length ? [...target, ...rest].join("\n") : [title, ...said].join("\n");
}

/**
 * The prompt that Codex shows now, from the end of its screen (see nodeAsk in base.js). Codex's status has no text, so
 * the screen gives all of it. While its status is not blocked, only the plan prompt counts, which Codex shows after the
 * turn ends, and its list of hooks, which has Chat only. The rollout's open request_user_input call gives the headers of a question's parts.
 */
export function codexAsk(status, screen = "", list = []) {
  const state = status?.state ?? null;
  if (state === "working") return null;
  if (hooksOpen(screen)) return waitAsk("Codex shows its list of hooks", "Review the hooks in the chat, then press Esc until the list closes.");
  const found = codexDialog(screen);
  if (state !== "blocked" && found?.d.kind !== "plan") return null;
  if (!found) {
    const msg = String(status.msg ?? "").trim();
    const text = CODEX_TRUST.test(screen) ? "Trust workspace directory in Codex" : status.kind === "question" ? "Codex asks a question" : status.kind === "permission" ? "Codex asks for your approval" : "Codex waits for you";
    return waitAsk(msg || text);
  }
  const { d, m, title, body, rows } = found;
  if (/run the following command\?/.test(title) && !body.some((l) => /^\s*\$ /.test(l))) return waitAsk("Codex asks for your approval");
  const options = withKeys(rows, d.how).map((o) => ({ ...o, label: o.label.replace(/\s\((?:[a-z]|esc)\)$/, ""), description: /^Optionally, add details in notes/.test(o.description) ? "" : o.description }));
  const text = joined(body);
  if (d.kind === "question") {
    const at = Number(m[1]) - 1, total = Number(m[2]), open = m[3] === undefined ? null : Number(m[3]);
    const asked = openQuestions(list);
    const known = asked.length === total && same(asked[at]?.question, text) ? asked : [];
    const parts = Array.from({ length: total }, (_, i) => ({ header: known[i]?.header || `Part ${i + 1}`, answered: open !== null && total - open === at && i < at, answer: "" }));
    return { ...openAsk({ kind: d.kind, header: known[at]?.header ?? "", text, options, parts, current: at }), open };
  }
  if (d.kind === "approval") return openAsk({ kind: d.kind, header: /command/.test(title) ? "Run this command?" : /edit/.test(title) ? "Make this edit?" : title, text: approvalText(title, body), options });
  if (d.kind === "tool") return openAsk({ kind: d.kind, header: "Run this tool?", text: body.map((l) => l.trim()).filter(Boolean).join("\n"), options });
  if (d.kind === "trust") {
    const folder = body.map((l) => l.trim()).findIndex((l) => /^Trust this folder\?/.test(l));
    if (folder < 1) return waitAsk("Trust workspace directory in Codex");
    return openAsk({ kind: d.kind, header: "Trust this folder?", text: body.slice(0, folder).map((l) => l.trim()).join(""), options });
  }
  if (d.kind === "plan") return openAsk({ kind: d.kind, header: "Plan ready", text: title, options });
  return openAsk({ kind: d.kind, header: title, text: text || title, options });
}

/** True for the entry of a turn that Esc stopped. Another reason, such as "replaced", is no stop and no API error. */
const codexStop = (e) => e?.type === "event_msg" && e.payload?.type === "turn_aborted" && e.payload.reason === "interrupted";

/**
 * The Esc that stopped the turn the rollout ends with (see `interrupt` in base.js). The rollout of a forked subagent
 * starts with a copy of its parent's turn, which ends in a turn_aborted: the subagent's own task_started comes after it.
 */
export function codexInterrupt(list) {
  let stop = null;
  for (const e of list ?? []) {
    const p = e?.payload ?? {};
    if (codexStop(e)) stop = { id: String(p.turn_id || e.timestamp || ""), at: Date.parse(e.timestamp) };
    else if (isUserEntry(e) ? userTextOf(e) : p.type === "task_started" || /_call$/.test(p.type ?? "") || assistantTextOf(e)) stop = null;
  }
  return stop;
}

/** Where a tool's output says that its command runs on: after exec_command's own first lines, not in the command's text. */
const RUNS_ON = /^(?:Chunk ID: .*\n)?Wall time: .*\nProcess running with session ID (\d+)(?:\n|$)/;

/**
 * Reads the background work of Codex rollout entries into `state` (background.js): commands that run on after their tool
 * call ended, by process id, and subagents, by thread id. The end of neither starts a new turn, so it ends the work at once.
 */
export function applyCodexBackground(state, list) {
  for (const e of list ?? []) {
    const p = e?.payload ?? {}, item = p.item ?? {}, at = Date.parse(e?.timestamp);
    if (e?.type === "response_item" && /^(function|custom_tool)_call_output$/.test(p.type ?? "")) {
      const out = Array.isArray(p.output) ? p.output[0]?.text : p.output, id = RUNS_ON.exec(String(out ?? ""))?.[1];
      if (id && !state.tasks.has(`command ${id}`)) startWork(state, `command ${id}`, at, { label: "command" });
    } else if (e?.type === "event_msg" && p.type === "item_completed") {
      if (item.type === "CommandExecution") endWork(state, `command ${item.process_id}`);
      else if (item.type === "SubAgentActivity" && ["started", "interacted"].includes(item.kind)) startWork(state, item.agent_thread_id, at, { label: String(item.agent_path ?? "").split("/").pop() || "agent" });
      else if (item.type === "SubAgentActivity") endWork(state, item.agent_thread_id);
    }
  }
  return state;
}

/** Signals extracted from Codex rollout JSONL entries since the last user input, or since an Esc that stopped the turn. */
export function codexSignals(list) {
  let error = null, last = "", tries = 0;
  const pending = new Map();
  for (const e of list ?? []) {
    if (isUserEntry(e) && userTextOf(e)) {
      error = null;
      tries = 0;
      last = "";
      pending.clear();
      continue;
    }
    const p = e?.payload ?? {};
    if (codexStop(e)) {
      error = null;
      tries = 0;
      pending.clear();
      last = "";
    } else if (e?.type === "response_item") {
      if (p.type === "function_call" || p.type === "custom_tool_call") {
        const label = p.label || codexToolWords(p);
        pending.set(p.call_id || `${pending.size}`, label);
        last = label;
      } else if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
        if (p.call_id) pending.delete(p.call_id);
        else pending.clear();
      } else if (p.type === "message" && p.role === "assistant" && assistantTextOf(e)) {
        error = null;
      }
    } else if (e?.type === "event_msg") {
      if (p.type === "stream_error") {
        tries += 1;
        const text = String(p.message || "Stream error").trim();
        error = { text, error: "stream_error" };
      } else if (p.type === "error" || (p.type === "turn_aborted" && p.message && !/interrupt|cancel/i.test(p.message))) {
        const text = String(p.message || "API error").trim();
        error = { text, error: String(p.type) };
      } else if (p.type === "agent_message" && assistantTextOf(e)) {
        error = null;
      } else if (p.type === "task_complete" || p.type === "turn_complete") {
        pending.clear();
      }
    }
  }
  const active = [...pending.values()].pop() ?? "";
  return { error, waits: null, stopped: null, tries, last: active || last };
}

/**
 * Codex session state from rollout JSONL entries and Herdr terminal status:
 * asks, waits (including directory trust prompt), error, stuck, stopped, working, answered, or idle.
 */
export function codexSessionState(list, status = null, screen = "") {
  let answer = null, at = null;
  const pending = new Map();
  for (const e of list ?? []) {
    if (isUserEntry(e) && userTextOf(e)) {
      answer = null;
      at = null;
      pending.clear();
      continue;
    }
    const p = e?.payload ?? {};
    if (codexStop(e)) pending.clear();
    if (e?.type === "response_item") {
      if (p.type === "function_call" || p.type === "custom_tool_call") {
        pending.set(p.call_id || `${pending.size}`, p.label || codexToolWords(p));
      } else if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
        if (p.call_id) pending.delete(p.call_id);
        else pending.clear();
      } else if (p.type === "message" && p.role === "assistant") {
        const text = assistantTextOf(e);
        if (text) { answer = text; at = e.timestamp ?? null; }
      }
    } else if (e?.type === "event_msg") {
      if (p.type === "agent_message" || p.type === "task_complete" || p.type === "turn_complete") {
        const text = assistantTextOf(e);
        if (text) { answer = text; at = e.timestamp ?? null; }
        if (p.type === "task_complete" || p.type === "turn_complete") pending.clear();
      }
    }
  }
  const busy = status?.state === "working";
  const settled = status?.state === "idle" || status?.state === "done";
  const ask = codexAsk(status, screen, list);
  if (ask) return ask;
  const api = codexAgentState({ status, screen, entries: list });
  if (api && api.kind !== "retrying") return { state: isStop(api) ? "error" : "stuck", agent: api };
  const stop = codexInterrupt(list);
  if (stop) return { state: "stopped", ...stop, text: answer ?? "" };
  const running = [...pending.values()].pop() ?? "";
  if (busy || (!settled && running)) return { state: "working", text: running };
  if (answer) return { state: "answered", text: answer, at };
  return { state: "idle" };
}

/** Codex agent API/quota/retry/quiet state from Herdr status, screen tail, and rollout entries. */
export function codexAgentState({ status = null, screen = "", entries: list = [], quietFor = 0 } = {}) {
  const state = typeof status === "string" ? status : status?.state ?? null;
  const msg = typeof status === "object" && status ? String(status.msg ?? "").trim() : "";
  const sig = codexSignals(list);
  const toLimit = (text) => ({ kind: "limit", resets: resetsOf(text), waits: false, text });
  if (sig.error && state !== "working") {
    return CODEX_LIMIT.test(sig.error.text) ? toLimit(sig.error.text) : { kind: "error", text: sig.error.text, error: sig.error.error };
  }
  for (const line of bottomLines(screen).reverse()) {
    const m = CODEX_RETRY.exec(line);
    if (m && state !== "error") {
      const attempt = m[2] ? Number(m[2]) : m[4] ? Number(m[4]) : 1;
      const max = m[3] ? Number(m[3]) : m[5] ? Number(m[5]) : null;
      const wait = m[1] ? Number(m[1]) : null;
      return { kind: "retrying", attempt, max, wait, text: line };
    }
  }
  if (state === "error") {
    const text = msg || "API error";
    return CODEX_LIMIT.test(text) ? toLimit(text) : { kind: "error", text, error: "" };
  }
  const minutes = Math.floor((quietFor ?? 0) / 60000);
  if (state === "working" && minutes >= QUIET_MINUTES) return { kind: "quiet", minutes, last: sig.last };
  return null;
}

/** Cleaned handoff history from Codex rollout JSONL entries. */
export function cleanCodexTranscript(list, maxBytes = 16000) {
  const blocks = [];
  let lastAssistant = "";
  for (const e of list ?? []) {
    if (isUserEntry(e)) {
      const text = userTextOf(e);
      if (text) {
        const line = `User: ${clipText(text, 1500)}`;
        if (blocks.at(-1) !== line) blocks.push(line);
      }
      continue;
    }
    const p = e?.payload ?? {};
    if (e?.type === "response_item") {
      if (p.type === "function_call" || p.type === "custom_tool_call") {
        const label = p.label || codexToolWords(p);
        if (label) blocks.push(`Tool: ${label}`);
      } else if (p.type === "message" && p.role === "assistant") {
        const text = assistantTextOf(e);
        if (text && text !== lastAssistant) {
          lastAssistant = text;
          blocks.push(`Assistant: ${clipText(text, 2000)}`);
        }
      }
    } else if (e?.type === "event_msg") {
      if (p.type === "agent_message" || p.type === "task_complete" || p.type === "turn_complete") {
        const text = assistantTextOf(e);
        if (text && text !== lastAssistant) {
          lastAssistant = text;
          blocks.push(`Assistant: ${clipText(text, 2000)}`);
        }
      } else if (p.type === "error" || p.type === "stream_error" || p.type === "turn_aborted") {
        const text = codexStop(e) ? "" : String(p.message || p.reason || "").trim();
        if (text) blocks.push(`Error: ${clipText(text, 500)}`);
      }
    }
  }
  return blocks.length ? tailBlocks(blocks, maxBytes, "(Earlier transcript turns omitted.)") : "";
}

/**
 * Finds a Codex rollout JSONL file under ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl.
 * Uses `sessionId` directly when known; otherwise checks only the first 20 lines (session metadata and opening prompt)
 * against `matchText` so unrelated Codex sessions mentioning that path later never cross-match.
 */
async function findCodexTranscript({ home, sessionId = "", matchText = "", exec }) {
  if (!home || !exec) return null;
  const root = `${home}/.codex/sessions`;
  if (sessionId) {
    const script = 'root="$1"; id="$2"; /usr/bin/find "$root" -type f -name "rollout-*-${id}.jsonl" 2>/dev/null | /usr/bin/head -n 1';
    const r = await exec("/bin/sh", ["-c", script, "sh", root, sessionId], { timeout: 5000 });
    const path = r.stdout.trim().split("\n")[0] || "";
    if (path) return { path, sessionId };
  }
  if (!matchText) return null;
  const script = 'root="$1"; needle="$2"; for f in $(/bin/ls -t "$root"/*/*/*/rollout-*.jsonl 2>/dev/null | /usr/bin/head -n 100); do if /usr/bin/head -n 30 "$f" 2>/dev/null | /usr/bin/grep -q -F "$needle"; then printf "%s\\n" "$f"; exit 0; fi; done';
  const r = await exec("/bin/sh", ["-c", script, "sh", root, matchText], { timeout: 5000 });
  const path = r.stdout.trim().split("\n")[0] || "";
  if (!path) return null;
  return { path, sessionId: codexSessionIdFromPath(path) || sessionId };
}

export const codexAdapter = defineAdapter({
  id: "codex",
  name: "Codex",
  bin: "codex",
  aliases: ["codex-cli"],
  badge: "CX",
  model: (m) => ["--model", m],
  models: ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-luna"],
  effort: (e) => ["-c", `model_reasoning_effort="${e}"`],
  efforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
  modelEfforts: [
    { match: /6\.3-astra/, about: "gpt-6.3-astra", efforts: ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"] },
    { match: /luna/, about: "gpt-6-luna", efforts: ["low", "medium", "high", "xhigh", "max"] },
  ],
  permissions: [
    perm("auto", "Auto review", ["--approve-for-me"]),
    perm("on-request", "Ask when needed", ["-a", "on-request", "-s", "workspace-write"]),
    perm("never", "Never ask, in the worktree", ["-a", "never", "-s", "workspace-write"]),
    perm("read-only", "Read only", ["-s", "read-only"]),
    perm("full", "Full access, no sandbox", ["--dangerously-bypass-approvals-and-sandbox"]),
  ],
  permissionFlags: ["--approve-for-me", "-a", "--ask-for-approval", "-s", "--sandbox", "--dangerously-bypass-approvals-and-sandbox", "--yolo", "--full-auto"],
  defaultPilotPermission: "auto",
  pilotPromptMode: "message",
  preallocateSession: false,
  hasTranscript: true,
  session: null,
  resumeSubcommand: "resume",
  resume: (id) => [id],
  extractSessionId: extractCodexSessionId,
  agentExtraArgs: () => [],
  pilotExtraArgs: ({ dataDir = "" } = {}) => (dataDir ? ["--add-dir", dataDir] : []),
  findTranscript: findCodexTranscript,
  parseEntries: entries,
  slimEntry: slimCodexEntry,
  transcriptSignals: codexSignals,
  sessionState: codexSessionState,
  interrupt: codexInterrupt,
  backgroundLines: {
    types: '"type": ?"(event_msg|response_item)"',
    keys: 'Process running with session ID [0-9]|"type": ?"(CommandExecution|SubAgentActivity)"',
  },
  applyBackgroundEntries: applyCodexBackground,
  backgroundWork: runningWork,
  agentState: codexAgentState,
  mayAsk: (state) => state !== "working" && state !== "error",
  nodeAsk: codexAsk,
  answerKeys: dialogKeys,
  answering: (ask, i) => dialogAnswering(ask, i, (ask?.open ?? 1) > 1),
  sameDialogRead: dialogStill,
  cleanTranscript: cleanCodexTranscript,
});
