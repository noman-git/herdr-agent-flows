// Handoff documents for switching an agent node to another CLI or model mid-run: extracts cleaned history from a
// Claude Code JSONL transcript or any CLI's terminal scrollback (hc read), combined with local worktree git state,
// the previous brief and the plan path. Zero LLM calls. No Herdr imports: tests load this file as it is.

import { DEFAULT_RUNTIME, adapterOf, runtimeOf } from "./runtimes.js";
import { titleOf } from "./templates.js";

const ANSI_CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const ANSI_OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const ANSI_ESC = /\x1b[@-Z\\-_]/g;
const SPINNER_ONLY = /^[\s⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏✻✶✳✢·•◐◑◒◓|/\\-]+(?:\d+\s*[ms])?$/;

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function tailBlocks(blocks, maxBytes, note) {
  const joined = blocks.join("\n\n");
  if (joined.length <= maxBytes) return joined;
  const kept = [];
  let len = note.length + 2;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const b = blocks[i];
    const add = b.length + (kept.length ? 2 : 0);
    if (kept.length && len + add > maxBytes) break;
    if (!kept.length && len + b.length > maxBytes) {
      kept.push(b.slice(Math.max(0, b.length - (maxBytes - len))));
      break;
    }
    kept.push(b);
    len += add;
  }
  return `${note}\n\n${kept.reverse().join("\n\n")}`;
}

/** Human-readable label for a runtime, model and effort, such as "Antigravity (gemini-4-neon, high)". */
export function runtimeLabel({ runtime = DEFAULT_RUNTIME, model = "", effort = "" } = {}) {
  const name = runtimeOf(runtime || DEFAULT_RUNTIME)?.name ?? (runtime || "Claude Code");
  const detail = [model, effort].filter(Boolean).join(", ");
  return detail ? `${name} (${detail})` : name;
}

/**
 * Cleaned history from a runtime's parsed transcript `list`: delegates to the runtime's adapter (Claude Code,
 * Antigravity, etc.), keeping user text, assistant text, API errors and one-line tool labels capped at `maxBytes`.
 */
export function cleanTranscript(list, maxBytes = 16000, runtime = DEFAULT_RUNTIME) {
  return adapterOf(runtime).cleanTranscript(list, maxBytes);
}

/**
 * Cleaned terminal scrollback from `hc read` for any CLI: strips ANSI codes and carriage returns, removes repeated
 * spinner and blank lines, and keeps the last `maxLines` lines capped at `maxBytes`.
 */
export function cleanScrollback(screen, { maxLines = 200, maxBytes = 16000 } = {}) {
  const raw = String(screen ?? "").replace(ANSI_OSC, "").replace(ANSI_CSI, "").replace(ANSI_ESC, "").replace(/\r\n?/g, "\n");
  const lines = [];
  for (const line of raw.split("\n")) {
    const clean = line.replace(/[ \t]+$/, "");
    if (SPINNER_ONLY.test(clean) && clean.trim()) continue;
    if (!clean.trim()) {
      if (lines.length && lines.at(-1) !== "") lines.push("");
      continue;
    }
    if (lines.at(-1) === clean) continue;
    lines.push(clean);
  }
  while (lines.length && lines.at(-1) === "") lines.pop();
  if (!lines.length) return "";
  const clipped = lines.slice(-maxLines);
  const omitted = lines.length > maxLines;
  let text = clipped.join("\n");
  if (text.length > maxBytes) {
    const cut = text.slice(text.length - maxBytes);
    const nl = cut.indexOf("\n");
    text = `(Earlier terminal output omitted.)\n${nl >= 0 ? cut.slice(nl + 1) : cut}`;
  } else if (omitted) {
    text = `(Earlier terminal output omitted.)\n${text}`;
  }
  return text.trim();
}

/** The short handoff instruction placed in the new round's brief when a node switches CLI or model mid-run. */
export function handoffNote(path, from, to) {
  return `You are taking over mid-run from ${runtimeLabel(from)} as ${runtimeLabel(to)}. Read the handoff file ${path} first, check the current git state and plan file, and carry on from where the previous agent stopped without redoing finished work.`;
}

/**
 * Formats `.agent-flows/<run>/<node>-handoff-<round>.md`: previous and new runtime, worktree git state, pointers to
 * the previous brief, plan and transcript, and the cleaned session history.
 */
export function handoffDoc({ run, nodeId, round, from, to, git = {}, plan = "", prevBrief = "", transcriptPath = "", history = "", historyKind = "scrollback", reason = "" }) {
  const def = run.flow.nodes.find((n) => n.id === nodeId) ?? { id: nodeId, kind: "agent" };
  const title = titleOf(def);
  const parts = [
    `# Handoff for ${title}: ${run.name}, run ${run.number}, round ${round}`,
    `Switched from ${runtimeLabel(from)} to ${runtimeLabel(to)}.${reason ? ` Reason: ${reason}.` : ""}`,
  ];
  const gitLines = [];
  if (run.branch) gitLines.push(`- Branch: \`${run.branch}\``);
  if (run.worktree) gitLines.push(`- Worktree: \`${run.worktree}\``);
  if (git.log?.trim()) gitLines.push(`- Commits on this branch:\n\`\`\`\n${git.log.trim()}\n\`\`\``);
  if (git.status?.trim()) gitLines.push(`- Uncommitted files:\n\`\`\`\n${git.status.trim()}\n\`\`\``);
  else if (git.checked) gitLines.push("- Uncommitted files: none.");
  if (git.diffStat?.trim()) gitLines.push(`- Diff stat:\n\`\`\`\n${git.diffStat.trim()}\n\`\`\``);
  if (gitLines.length) parts.push(`## Worktree state\n\n${gitLines.join("\n")}`);

  const refs = [];
  if (prevBrief) refs.push(`- Previous round brief: \`${prevBrief}\``);
  if (plan) refs.push(`- Plan file: \`${plan}\``);
  if (transcriptPath) refs.push(`- Full previous transcript: \`${transcriptPath}\``);
  if (refs.length) parts.push(`## Files from earlier work\n\n${refs.join("\n")}`);

  const heading = historyKind === "transcript" ? "Previous session transcript (cleaned)" : "Previous terminal output (cleaned)";
  if (history?.trim()) {
    const body = historyKind === "transcript" ? history.trim() : `\`\`\`\n${history.trim()}\n\`\`\``;
    parts.push(`## ${heading}\n\n${body}`);
  } else {
    parts.push("## Previous session history\n\nNo previous transcript or terminal scrollback was available. Use the git state, plan file, and previous brief above to see what is done.");
  }

  parts.push("## How to continue\n\n1. Read the git log, uncommitted diff, and plan file to verify what is already complete.\n2. Continue from the first unfinished item without redoing finished commits.\n3. Write this round's report file when finished.");
  return `${parts.join("\n\n")}\n`;
}
