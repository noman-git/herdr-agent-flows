// Antigravity CLI (agy) runtime adapter: flags, conversation discovery and resume, brain transcript.jsonl parsing,
// quota/error/prompt state detection, and structured handoff history extraction.
// No Herdr imports: tests load this file as it is.

import { QUIET_MINUTES, bottomLines, clipText, defineAdapter, flagValue, perm, tailBlocks, waitAsk } from "./base.js";
import { endWork, runningWork, startWork } from "./background.js";
import { dialogAnswering, dialogKeys, dialogStill, joined, lastLine, lineAbove, moves, openAsk, optionRows, withKeys } from "./dialog.js";
import { entries } from "../sessionstate.js";
import { isStop, resetsOf } from "../agentstate.js";

const AGY_LIMIT = /quota|rate limit|weekly limit|usage limit|exhausted|too many requests|429/i;
const AGY_RETRY = /retrying(?:\s+in\s+(\d+)s)?(?:\s*·?\s*attempt\s*(\d+)\/(\d+))?/i;
const AGY_TRUST = /Do you trust the contents of this project\?/i;

/** Strips Antigravity's <USER_REQUEST> and <ADDITIONAL_METADATA> wrappers from USER_INPUT content. */
export function unwrapUserRequest(raw) {
  const text = String(raw ?? "");
  const m = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(text);
  if (m) return m[1].trim();
  return text.replace(/<(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE)>[\s\S]*?<\/(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE)>/g, "").trim();
}

/** Unquotes JSON-stringified argument values that Antigravity logs inside tool_calls[].args. */
function unquoteArg(val) {
  if (typeof val !== "string") return val == null ? "" : String(val);
  const s = val.trim();
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      const parsed = JSON.parse(s);
      if (typeof parsed === "string") return parsed;
    } catch {}
  }
  return s;
}

/** Short one-line label for an Antigravity tool call entry `{name, args}`. */
export function agyToolWords(call) {
  const args = call?.args ?? {};
  const what = unquoteArg(args.toolSummary || args.Path || args.CommandLine || args.query || args.Description || args.Role || "");
  const name = String(call?.name ?? "").replace(/^default_api:/, "");
  const first = String(what).split("\n")[0].trim();
  return first ? `${name}: ${first.length > 80 ? `${first.slice(0, 79)}…` : first}` : name;
}

/** Keeps only the fields needed for Antigravity session state, signals, and handoffs, dropping bulky tool results. */
export function slimAntigravityEntry(e) {
  if (!e || typeof e !== "object") return e;
  if (e.type === "USER_INPUT") {
    return { type: e.type, source: e.source, status: e.status, created_at: e.created_at, content: unwrapUserRequest(e.content) };
  }
  if (e.type === "PLANNER_RESPONSE") {
    const tools = Array.isArray(e.tool_calls) ? e.tool_calls.map((c) => ({ name: c?.name ?? "", args: c?.args ?? {} })) : [];
    return { type: e.type, step_index: e.step_index, source: e.source, status: e.status, created_at: e.created_at, content: typeof e.content === "string" ? e.content : "", error: e.error ?? "", tool_calls: tools };
  }
  if (e.type === "GENERIC") {
    return { type: e.type, step_index: e.step_index, source: e.source, status: e.status, exit_code: e.exit_code, created_at: e.created_at };
  }
  return { type: e.type, status: e.status, created_at: e.created_at };
}

const AGY_FOOT = /↑\/↓ Navigate/;
const AGY_RULE = /^─{20,}$/;
const AGY_WRITE_IN = /^Write-in/;

/** The options of the trust prompt, which have no numbers: "> Yes, I trust this folder", "  No, exit"; or null. */
function trustRows(lines) {
  const at = lines.findIndex((l) => /^[>›]\s+\S/.test(l));
  if (at < 0) return null;
  let first = at;
  while (first > 0 && /^\s{2}\S/.test(lines[first - 1])) first -= 1;
  const rows = [];
  for (const l of lines.slice(first)) {
    const m = /^([>›]|\s)\s(\S.*)$/.exec(l);
    if (!m) break;
    rows.push({ label: m[2].trim(), description: "", cursor: m[1].trim() !== "", chosen: false });
  }
  return rows.length > 1 && rows.filter((r) => r.cursor).length === 1 ? rows : null;
}

/**
 * The prompt that Antigravity shows now, from its status and the end of its screen (see nodeAsk in base.js and
 * tests/fixtures/ask-screens). A question's status text is always part 1's, so the screen gives the part. With several
 * picks a number turns a box over, and a last option, Submit, sends them once one is picked. Antigravity does not show
 * which earlier parts have an answer: the parts before the one on the screen count as answered. A prompt with no
 * choices on the screen, such as "Approve plan", or an open text field, is a wait with Chat only. At start Antigravity is
 * blocked for a moment while it signs in by itself: that is no prompt.
 */
export function antigravityAsk(status, screen = "") {
  if (status?.state !== "blocked") return null;
  if (status.kind === "auth" && /Signing in\.\.\./.test(screen)) return null;
  const msg = String(status.msg ?? "").trim();
  const lines = String(screen ?? "").split("\n").map((l) => l.trimEnd());
  const wait = (note = "") => waitAsk(msg || (AGY_TRUST.test(screen) ? "Trust workspace folder in Antigravity" : "Antigravity waits for you"), note);
  if (/^Approve plan/.test(msg)) return wait("Review the plan and answer in the chat.");
  const end = lastLine(lines);
  const foot = lineAbove(lines, AGY_FOOT, end);
  if (foot < 0 || lines.slice(foot, end + 1).filter((l) => l.trim()).length > 4) return wait();
  const hints = joined(lines.slice(foot, end + 1));

  const trust = lineAbove(lines, AGY_TRUST, foot);
  if (trust >= 0 && /enter Confirm/.test(hints)) {
    const rows = trustRows(lines.slice(trust + 1, foot));
    const place = lineAbove(lines, /^Accessing workspace:/, trust);
    const folder = place < 0 ? "" : lines.slice(place + 1, trust).map((l) => l.trim()).join("");
    return rows && folder ? openAsk({ kind: "trust", header: "Trust this folder?", text: folder, options: withKeys(rows, "cursor") }) : wait();
  }

  const top = lineAbove(lines, AGY_RULE, foot);
  if (top < 0) return wait();
  const body = lines.slice(top + 1, foot);
  const found = optionRows(body);
  if (!found) return wait();
  const said = body.slice(0, found.first), { rows } = found;
  const q = said.findIndex((l) => /^Question \d+\/\d+: /.test(l));
  if (q >= 0) {
    if (!/enter (?:Select|Submit)/.test(hints)) return wait();
    const text = joined(said.slice(q)), m = /^Question (\d+)\/(\d+): (.*)$/.exec(text);
    const at = Number(m[1]) - 1, total = Number(m[2]), multi = rows.some((r) => r.box);
    const parts = Array.from({ length: total }, (_, i) => ({ header: `Part ${i + 1}`, answered: i < at, answer: "" }));
    const cursor = rows.findIndex((r) => r.cursor), free = rows.findIndex((r) => AGY_WRITE_IN.test(r.label));
    let options = withKeys(rows, "number");
    if (multi) {
      options = options.map((o, i) => (i < 9 ? o : { ...o, keys: [...moves(cursor, i), "space"] }));
      const picked = rows.some((r) => r.chosen);
      options.push({ label: "Submit", description: "Send the picked options", chosen: false, send: true, keys: picked ? [...(cursor === free ? ["up"] : []), "enter"] : null });
    }
    options = options.filter((o) => !AGY_WRITE_IN.test(o.label));
    return openAsk({ kind: "question", text: m[3], options, multi, parts, current: at });
  }
  const words = said.map((l) => l.trim()).filter(Boolean);
  const ends = words[words.length - 1] ?? "";
  if (!/\?$/.test(ends) || words.length < 2) return wait();
  if (/^Approve Bash\b/.test(msg) && !/^Requesting permission for/.test(words[0])) return wait();
  const target = /^Requesting permission for:?/.test(words[0]) ? words.slice(1, -1).join(" ") : words[0];
  return openAsk({ kind: "approval", header: ends, text: target, options: withKeys(rows, "number") });
}

/**
 * The Esc that stopped the turn the transcript ends with (see `interrupt` in base.js). A canceled planner's step is
 * one. A canceled tool alone can also be a tool that ended while its turn goes on, so it counts only while Herdr does
 * not say "working": after Esc, Herdr says idle at once. `at` is the end of the second in which the canceled step
 * started, as the transcript has no time for the Esc itself.
 */
export function antigravityInterrupt(list, status = null) {
  let stop = null, sure = false;
  for (const e of list ?? []) {
    const planner = e?.type === "PLANNER_RESPONSE", canceled = e?.status === "CANCELED";
    if (canceled && (planner || (e.type === "GENERIC" && !stop))) {
      stop = { id: `${e.step_index ?? ""}:${e.created_at ?? ""}`, at: Date.parse(e.created_at) + 999 };
      sure = planner;
    } else if (planner || e?.type === "USER_INPUT") stop = null;
  }
  const state = typeof status === "string" ? status : status?.state ?? null;
  return stop && (sure || state !== "working") ? stop : null;
}

/** Signals extracted from Antigravity transcript entries since the last explicit user input. */
export function antigravitySignals(list) {
  let error = null, last = "", pendingTools = 0;
  for (const e of list ?? []) {
    if (e?.type === "USER_INPUT" && e.source === "USER_EXPLICIT") {
      error = null;
      pendingTools = 0;
      last = "";
    }
    if (e?.type === "PLANNER_RESPONSE") {
      if (e.status === "ERROR" || e.error) {
        const text = String(e.error || e.content || "API error").trim();
        error = { text, error: String(e.error || "") };
      } else if (e.status === "CANCELED") {
        error = null;
      } else if (typeof e.content === "string" && e.content.trim()) {
        error = null;
      }
      if (e.status !== "CANCELED" && Array.isArray(e.tool_calls) && e.tool_calls.length) {
        pendingTools = e.tool_calls.length;
        last = agyToolWords(e.tool_calls[e.tool_calls.length - 1]);
      } else {
        pendingTools = 0;
      }
    }
    if (e?.type === "GENERIC" && pendingTools > 0) {
      pendingTools = Math.max(0, pendingTools - 1);
    }
  }
  return { error, waits: null, stopped: null, tries: 0, last: pendingTools > 0 ? last : "" };
}

/**
 * Antigravity session state from its transcript entries and Herdr terminal status:
 * asks, waits (including folder trust prompt), error, stuck, stopped, working, answered, or idle. The text of a
 * canceled step is no answer.
 */
export function antigravitySessionState(list, status = null, screen = "") {
  let answer = null, at = null, pendingTools = 0, lastTool = "";
  for (const e of list ?? []) {
    if (e?.type === "USER_INPUT" && e.source === "USER_EXPLICIT") {
      answer = null;
      at = null;
      pendingTools = 0;
      lastTool = "";
    }
    if (e?.type === "PLANNER_RESPONSE") {
      if (e.status !== "CANCELED" && Array.isArray(e.tool_calls) && e.tool_calls.length) {
        pendingTools = e.tool_calls.length;
        lastTool = agyToolWords(e.tool_calls[e.tool_calls.length - 1]);
      } else {
        pendingTools = 0;
      }
      if (e.status !== "ERROR" && e.status !== "CANCELED" && typeof e.content === "string" && e.content.trim()) {
        answer = e.content.trim();
        at = e.created_at ?? null;
      }
    }
    if (e?.type === "GENERIC" && pendingTools > 0) {
      pendingTools = Math.max(0, pendingTools - 1);
    }
  }
  const busy = status?.state === "working";
  const settled = status?.state === "idle" || status?.state === "done";
  const ask = antigravityAsk(status, screen);
  if (ask) return ask;
  const api = antigravityAgentState({ status, screen, entries: list });
  if (api && api.kind !== "retrying") return { state: isStop(api) ? "error" : "stuck", agent: api };
  const stop = antigravityInterrupt(list, status);
  if (stop) return { state: "stopped", ...stop, text: answer ?? "" };
  if (busy || (!settled && pendingTools > 0)) return { state: "working", text: pendingTools > 0 ? lastTool : "" };
  if (answer) return { state: "answered", text: answer, at };
  return { state: "idle" };
}

/** Antigravity agent API/quota/quiet state from Herdr status, screen tail, and transcript entries. */
export function antigravityAgentState({ status = null, screen = "", entries: list = [], quietFor = 0 } = {}) {
  const state = typeof status === "string" ? status : status?.state ?? null;
  const msg = typeof status === "object" && status ? String(status.msg ?? "").trim() : "";
  const sig = antigravitySignals(list);
  const toLimit = (text) => ({ kind: "limit", resets: resetsOf(text), waits: false, text });
  if (sig.error && state !== "working") {
    return AGY_LIMIT.test(sig.error.text) ? toLimit(sig.error.text) : { kind: "error", text: sig.error.text, error: sig.error.error };
  }
  for (const line of bottomLines(screen).reverse()) {
    const m = AGY_RETRY.exec(line);
    if (m && state !== "error") {
      return { kind: "retrying", attempt: m[2] ? Number(m[2]) : 1, max: m[3] ? Number(m[3]) : null, wait: m[1] ? Number(m[1]) : null, text: line };
    }
  }
  if (state === "error") {
    const text = msg || "API error";
    return AGY_LIMIT.test(text) ? toLimit(text) : { kind: "error", text, error: "" };
  }
  const minutes = Math.floor((quietFor ?? 0) / 60000);
  if (state === "working" && minutes >= QUIET_MINUTES) return { kind: "quiet", minutes, last: sig.last };
  return null;
}

/** Cleaned handoff history from Antigravity transcript.jsonl entries. */
export function cleanAntigravityTranscript(list, maxBytes = 16000) {
  const blocks = [];
  for (const e of list ?? []) {
    if (e?.type === "USER_INPUT" && e.source === "USER_EXPLICIT") {
      const text = unwrapUserRequest(e.content);
      if (text) blocks.push(`User: ${clipText(text, 1500)}`);
      continue;
    }
    if (e?.type !== "PLANNER_RESPONSE") continue;
    if (e.status === "ERROR" || e.error) {
      const text = String(e.error || e.content || "API error").trim();
      if (text) blocks.push(`Error: ${clipText(text, 500)}`);
      continue;
    }
    if (typeof e.content === "string" && e.content.trim()) {
      blocks.push(`Assistant: ${clipText(e.content.trim(), 2000)}`);
    }
    for (const c of Array.isArray(e.tool_calls) ? e.tool_calls : []) {
      const w = agyToolWords(c);
      if (w) blocks.push(`Tool: ${w}`);
    }
  }
  return blocks.length ? tailBlocks(blocks, maxBytes, "(Earlier transcript turns omitted.)") : "";
}

/** The milliseconds of a timer's task description, such as "Timer: 1m 30s, Prompt: Check the build"; null for others. */
function timerMs(words) {
  const m = /^Timer: ((?:\d+(?:\.\d+)?[hms]\s*)+)/.exec(words);
  if (!m) return null;
  return [...m[1].matchAll(/([\d.]+)([hms])/g)].reduce((ms, [, n, unit]) => ms + Number(n) * { h: 3600000, m: 60000, s: 1000 }[unit], 0);
}

/**
 * Reads the background work of Antigravity transcript entries into `state` (background.js): commands and timers that
 * run on as a task. A task starts with a GENERIC entry with status RUNNING that names its id, and ends with a system
 * message that names it too: "finished" wakes the agent, "canceled", manage_task's kill and a restart of its server do
 * not. A timer ends with a message that it sends, and at the latest when its time is over: one that was canceled has no
 * record of that. A command or timer with IsDaemon runs without an end, so it does not count: the result of call i of a planner's
 * step n is step n + 1 + i. Subagents have no record of their end, so they do not count.
 */
export function applyAntigravityBackground(state, list) {
  for (const e of list ?? []) {
    const at = Date.parse(e?.created_at), text = String(e?.content ?? "");
    if (e?.type === "PLANNER_RESPONSE") {
      const calls = Array.isArray(e.tool_calls) ? e.tool_calls : [];
      state.daemonsLeft = 0;
      calls.forEach((c, i) => {
        if (unquoteArg(c?.args?.IsDaemon) === "true") {
          if (Number.isFinite(e.step_index)) state.daemons.add(e.step_index + 1 + i);
          else state.daemonsLeft += 1;
        }
        if (/(^|:)manage_task$/.test(c?.name ?? "") && unquoteArg(c.args?.Action) === "kill") endWork(state, unquoteArg(c.args?.TaskId));
      });
    } else if (e?.type === "GENERIC" && e.status === "RUNNING") {
      const id = /Tool is running as a background task with task id: (\S+)/.exec(text)?.[1];
      if (!id) continue;
      if (state.daemons.delete(e.step_index)) continue;
      if (!Number.isFinite(e.step_index) && state.daemonsLeft > 0) {
        state.daemonsLeft -= 1;
        continue;
      }
      const words = /^Task Description: (.*)$/m.exec(text)?.[1] ?? "command", timer = timerMs(words);
      startWork(state, id, at, { until: timer === null ? null : at + timer, label: words });
    } else if (e?.type === "SYSTEM_MESSAGE" && e.source === "SYSTEM") {
      const [, id, how] = /(?:^|content=)Task id "([^"]+)" (finished|was canceled) with result:/m.exec(text) ?? [];
      const from = /\bsender=(\S+)/.exec(text)?.[1];
      if (id) endWork(state, id, how === "finished" ? at : null);
      else if (state.tasks.get(from)?.until) endWork(state, from, at);
      else if (/\[Notice\] All your subagents and background tasks have been stopped/.test(text)) state.tasks.clear();
    }
  }
  return state;
}

/**
 * The messages of background tasks that ended after Esc: Antigravity keeps them in a folder and starts no turn for them,
 * so its transcript does not have them. Each line gives the entry that the transcript would have.
 */
const messageNotes = {
  folder: (path) => String(path).replace(/logs\/transcript\.jsonl$/, "messages"),
  keys: '"sender": ?"[^"]+/task-[0-9]',
  entries: (text) => entries(text).map((m) => ({ type: "SYSTEM_MESSAGE", source: "SYSTEM", created_at: m.timestamp, content: `[Message] sender=${m.sender} content=${m.content}` })),
};

/** Extracts the Antigravity conversation UUID from a brain transcript path. */
export function conversationIdFromPath(path) {
  const m = /\/brain\/([^/]+)\/\.system_generated\/logs\/transcript\.jsonl$/.exec(String(path ?? ""));
  return m ? m[1] : "";
}

/**
 * Finds an Antigravity transcript file under ~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl.
 * Uses `sessionId` directly when known; otherwise checks only line 1 (the opening user prompt) against `matchText`
 * (such as a run brief path or pilot brief path) so unrelated conversations mentioning that path later never match.
 */
async function findAntigravityTranscript({ home, sessionId = "", matchText = "", exec, isFile }) {
  if (!home) return null;
  const root = `${home}/.gemini/antigravity-cli/brain`;
  if (sessionId) {
    const p = `${root}/${sessionId}/.system_generated/logs/transcript.jsonl`;
    if (await isFile(p)) return { path: p, sessionId };
  }
  if (!matchText || !exec) return null;
  const script = 'root="$1"; needle="$2"; for f in $(/bin/ls -t "$root"/*/.system_generated/logs/transcript.jsonl 2>/dev/null | /usr/bin/head -n 100); do if /usr/bin/head -n 1 "$f" 2>/dev/null | /usr/bin/grep -q -F "$needle"; then printf "%s\\n" "$f"; exit 0; fi; done';
  const r = await exec("/bin/sh", ["-c", script, "sh", root, matchText], { timeout: 5000 });
  const path = r.stdout.trim().split("\n")[0] || "";
  if (!path) return null;
  return { path, sessionId: conversationIdFromPath(path) || sessionId };
}

export const antigravityAdapter = defineAdapter({
  id: "antigravity",
  name: "Antigravity",
  bin: "agy",
  aliases: ["agy", "antigravity-cli"],
  badge: "AG",
  model: (m) => ["--model", m],
  models: ["gemini-4-neon", "gemini-4-carbon", "gemini-helium", "gemini-4-hydrogen", "gemini-pro-orchestrator-neon", "gemini-pro-orchestrator"],
  effort: (e) => ["--effort", e],
  efforts: ["low", "medium", "high", "xhigh"],
  modelEfforts: [
    { match: /carbon/, about: "Gemini 4 Carbon", efforts: ["low", "medium", "high"] },
    { match: /orchestrator/, about: "Orchestrator models", efforts: [] },
  ],
  permissions: [
    perm("accept-edits", "Accept edits", ["--mode", "accept-edits"]),
    perm("auto", "Auto mode", ["--mode", "auto"]),
    perm("plan", "Plan only", ["--mode", "plan"]),
    perm("bypassPermissions", "Skip all checks", ["--dangerously-skip-permissions"]),
  ],
  permissionFlags: ["--mode", "--dangerously-skip-permissions"],
  taskFlag: "-i",
  defaultPilotPermission: "auto",
  pilotPromptMode: "message",
  preallocateSession: false,
  hasTranscript: true,
  session: null,
  resume: (id) => ["--resume", id],
  extractSessionId: (argv) => flagValue(argv, ["--resume", "--conversation", "-r"]),
  agentExtraArgs: () => [],
  pilotExtraArgs: ({ dataDir = "" } = {}) => (dataDir ? ["--add-dir", dataDir] : []),
  findTranscript: findAntigravityTranscript,
  parseEntries: entries,
  slimEntry: slimAntigravityEntry,
  transcriptSignals: antigravitySignals,
  sessionState: antigravitySessionState,
  interrupt: antigravityInterrupt,
  agentState: antigravityAgentState,
  nodeAsk: antigravityAsk,
  answerKeys: dialogKeys,
  answering: dialogAnswering,
  sameDialogRead: dialogStill,
  cleanTranscript: cleanAntigravityTranscript,
  backgroundLines: {
    types: '"type": ?"(GENERIC|SYSTEM_MESSAGE|PLANNER_RESPONSE)"',
    keys: 'background task with task id|finished with result:|was canceled with result:|manage_task|IsDaemon|sender=[^ ]+/task-|background tasks have been stopped',
  },
  applyBackgroundEntries: applyAntigravityBackground,
  workNotes: messageNotes,
  backgroundWork: runningWork,
});
