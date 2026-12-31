// Claude Code runtime adapter: CLI flags, session id and resume handling, ~/.claude/projects JSONL transcript
// discovery and parsing, Claude retry/limit/ask screen detection, and handoff history extraction.
// No Herdr imports: tests load this file as it is.

import { CHAT_NOTE, QUIET_MINUTES, bottomLines, clipText, defineAdapter, flagValue, perm, tailBlocks } from "./base.js";
import { endWork, runningWork, startWork } from "./background.js";
import { projectDir } from "../chat.js";
import { SEVERAL_NOTE, answerKey, answering, claudeInterrupt, entries, fromStatus, interruptMark, nodeAsk, sameDialogRead, sessionState as claudeSessionState, toolWords, typed, withScreen } from "../sessionstate.js";
import { agentState as claudeAgentState, isStop, transcriptSignals as claudeTranscriptSignals } from "../agentstate.js";

const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/** Keeps only the fields Claude transcript signal/state checks read, dropping bulky tool results. The entry of an Esc stays whole. */
export function slimClaudeEntry(e) {
  if (!e || typeof e !== "object") return e;
  if (e.type === "api-request") return { type: e.type, querySource: e.querySource };
  if (e.type === "system") return { type: e.type, subtype: e.subtype, content: e.content };
  if (e.type !== "user" && e.type !== "assistant") return { type: e.type };
  const c = e.message?.content, side = e.isSidechain ? { isSidechain: true } : {};
  if (interruptMark(e)) return { type: e.type, uuid: e.uuid, timestamp: e.timestamp, interruptedMessageId: e.interruptedMessageId, ...side, message: { content: [{ type: "text", text: c[0].text }] } };
  const content = typeof c === "string" ? (e.isApiErrorMessage ? c : c.slice(0, 1))
    : Array.isArray(c) ? c.map((b) => (b.type === "tool_use" ? { type: "tool_use", id: b.id, name: b.name, input: b.input }
      : b.type === "tool_result" ? { type: "tool_result", tool_use_id: b.tool_use_id }
      : b.type === "text" ? { type: "text", text: e.isApiErrorMessage ? b.text : b.text ? "x" : "" } : { type: b.type })) : null;
  return { type: e.type, ...side, isMeta: e.isMeta, isApiErrorMessage: e.isApiErrorMessage, error: e.error, apiErrorStatus: e.apiErrorStatus, message: { content } };
}

/**
 * Cleaned history from Claude Code JSONL transcript entries: keeps user text, assistant text, API errors, and
 * one-line tool labels, drops bulky tool results and metadata, and caps at `maxBytes` from the end.
 */
export function cleanClaudeTranscript(list, maxBytes = 16000) {
  const blocks = [];
  for (const e of list ?? []) {
    if (typed(e)) {
      const c = e.message?.content;
      const text = typeof c === "string" ? c.trim() : Array.isArray(c) ? c.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim() : "";
      if (text) blocks.push(`User: ${clipText(text, 1500)}`);
      continue;
    }
    if (e?.type !== "assistant") continue;
    const c = e.message?.content;
    if (e.isApiErrorMessage) {
      const text = typeof c === "string" ? c.trim() : Array.isArray(c) ? c.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim() : String(e.content ?? "").trim();
      if (text) blocks.push(`Error: ${clipText(text, 500)}`);
      continue;
    }
    if (typeof c === "string" && c.trim()) {
      blocks.push(`Assistant: ${clipText(c.trim(), 2000)}`);
      continue;
    }
    if (!Array.isArray(c)) continue;
    for (const b of c) {
      if (b?.type === "text" && String(b.text ?? "").trim()) blocks.push(`Assistant: ${clipText(String(b.text).trim(), 2000)}`);
      else if (b?.type === "tool_use") {
        const w = toolWords(b);
        if (w) blocks.push(`Tool: ${w}`);
      }
    }
  }
  return blocks.length ? tailBlocks(blocks, maxBytes, "(Earlier transcript turns omitted.)") : "";
}

/** The texts of a transcript entry that a person or Claude Code itself wrote, not the results of tools. */
function noticeTexts(e) {
  const c = e.type === "queue-operation" ? e.content : e.message?.content;
  if (typeof c === "string") return [c];
  return Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => String(b.text ?? "")) : [];
}

/**
 * Reads the background work of Claude Code transcript entries into `state` (background.js). Starts, from a tool's
 * result: `backgroundTaskId` of a Bash command, `isAsync` with `agentId` of an Agent, and `taskId` with `timeoutMs` of a
 * Monitor, but not of a persistent one, which runs as long as the session. Ends: a <task-notification> with a <status>
 * (an event of a Monitor has none), which wakes the agent, and the result of TaskStop, which does not.
 */
export function applyClaudeBackground(state, list) {
  for (const e of list ?? []) {
    if ((e?.type !== "user" && e?.type !== "queue-operation") || e.isSidechain) continue;
    const at = Date.parse(e.timestamp), r = e.toolUseResult;
    if (r && typeof r === "object" && !Array.isArray(r)) {
      if (r.backgroundTaskId) startWork(state, r.backgroundTaskId, at, { label: "command" });
      else if (r.isAsync === true && r.agentId) startWork(state, r.agentId, at, { label: r.description || "agent" });
      else if (r.taskId && Number.isFinite(r.timeoutMs) && r.persistent !== true) startWork(state, r.taskId, at, { until: at + r.timeoutMs, label: "monitor" });
      else if (r.task_id) endWork(state, r.task_id);
    }
    if (e.type === "queue-operation" && e.operation !== "enqueue") continue;
    for (const text of noticeTexts(e)) {
      for (const [, note] of text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
        const id = /<task-id>\s*([^<\s]+)\s*<\/task-id>/.exec(note)?.[1];
        if (id && /<status>\s*(?:completed|failed|killed|stopped)\s*<\/status>/.test(note)) endWork(state, id, at);
      }
    }
  }
  return state;
}

/** Finds a Claude Code JSONL transcript under ~/.claude/projects/<projectDir>/<sessionId>.jsonl. */
async function findClaudeTranscript({ home, folders = [], sessionId = "", exec, isFile }) {
  if (!sessionId || !home) return null;
  const root = `${home}/.claude/projects`;
  for (const dir of folders.filter(Boolean).flatMap((f) => [f, `/private${f}`])) {
    const p = `${root}/${projectDir(dir)}/${sessionId}.jsonl`;
    if (await isFile(p)) return { path: p, sessionId };
  }
  if (!exec) return null;
  const r = await exec("/usr/bin/find", [root, "-maxdepth", "2", "-name", `${sessionId}.jsonl`], { timeout: 5000 });
  const path = r.stdout.trim().split("\n")[0] || null;
  return path ? { path, sessionId } : null;
}

export const claudeAdapter = defineAdapter({
  id: "claude",
  name: "Claude Code",
  bin: "claude",
  aliases: ["claude-code"],
  badge: "CC",
  model: (m) => ["--model", m],
  models: ["opus", "sonnet", "haiku", "fable"],
  effort: (e) => ["--effort", e],
  efforts: CLAUDE_EFFORTS,
  modelEfforts: [
    { match: /(opus|sonnet)-4[-.]6/, about: "Opus 4.6 and Sonnet 4.6, such as claude-opus-4-6", efforts: ["low", "medium", "high", "max"] },
    { match: /(^|-)(3[-.]|instant|opus-4([-.][015])?($|-\d{8})|sonnet-4([-.][05])?($|-\d{8})|haiku-4)/, about: "Claude 3 models, Opus 4 to 4.5, Sonnet 4 and 4.5, and Haiku 4 and 4.5", efforts: [] },
  ],
  permissions: [
    perm("manual", "Ask each time", ["--permission-mode", "default"]),
    perm("acceptEdits", "Accept edits", ["--permission-mode", "acceptEdits"]),
    perm("plan", "Plan only", ["--permission-mode", "plan"]),
    perm("auto", "Auto mode", ["--permission-mode", "auto"]),
    perm("dontAsk", "Don't ask", ["--permission-mode", "dontAsk"]),
    perm("bypassPermissions", "Skip all checks", ["--permission-mode", "bypassPermissions"]),
  ],
  permissionFlags: ["--permission-mode", "--dangerously-skip-permissions", "--allow-dangerously-skip-permissions"],
  defaultPilotPermission: "auto",
  pilotPromptMode: "system",
  preallocateSession: true,
  hasTranscript: true,
  session: (id) => ["--session-id", id],
  resume: (id) => ["--resume", id],
  extractSessionId: (argv) => flagValue(argv, ["--session-id", "--resume"]),
  agentExtraArgs: ({ handoff = "" } = {}) => (handoff ? ["--allowedTools", `Bash(node ${handoff}:*)`, "--"] : []),
  pilotExtraArgs: ({ resume = false, modDir = "", session = "", dataDir = "", prompt = "" } = {}) => [
    ...(resume && !session ? ["--continue"] : []),
    ...(dataDir ? ["--add-dir", dataDir] : []),
    ...(prompt ? ["--append-system-prompt", prompt] : []),
    "--allowedTools",
    `Bash(node ${modDir}/tools/check.mjs:*)`,
    `Bash(node ${modDir}/tools/handoff.mjs:*)`,
  ],
  findTranscript: findClaudeTranscript,
  parseEntries: entries,
  slimEntry: slimClaudeEntry,
  transcriptSignals: claudeTranscriptSignals,
  sessionState: claudeSessionState,
  interrupt: claudeInterrupt,
  agentState: claudeAgentState,
  nodeAsk,
  answerKeys: (ask, i) => {
    const key = answerKey(ask, i);
    return key ? [key] : null;
  },
  answering,
  sameDialogRead,
  planKeys: (live) => (live?.state === "plan" ? ["enter"] : null),
  askNote: (ask) => (ask?.state === "asks" ? SEVERAL_NOTE : CHAT_NOTE),
  cleanTranscript: cleanClaudeTranscript,
  backgroundLines: {
    types: '"type": ?"(user|queue-operation)"',
    keys: '"backgroundTaskId": ?"|"isAsync": ?true|"timeoutMs": ?[0-9]|"task_id": ?"|<task-notification>',
  },
  applyBackgroundEntries: applyClaudeBackground,
  backgroundWork: runningWork,
});

export { QUIET_MINUTES, bottomLines, fromStatus, isStop, withScreen };
