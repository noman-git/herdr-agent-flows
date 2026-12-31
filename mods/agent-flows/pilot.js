// The pilot: one agent session that knows Agent Flows. It works in the mod's data folder, writes a draft of a workflow
// to its drafts folder, and reports its steps and the reason for each change in its status.json (see pilotPaths). The editor shows the draft
// as changes to keep or drop; only Keep writes to workflows/ and nodes/. This file has the brief the pilot reads, the
// status file's reader and the message the editor sends for each request. No Herdr imports: tests load this file.

import { AGENT_DEFAULTS } from "./editing.js";
import { FIELDS, notGitText } from "./fields.js";
import { GROUP_COLORS, LIMITS, LOOP_MODES, VERSION } from "./flow.js";
import { KINDS, PORT_TYPES, TEMPLATES, needsOf, titleOf } from "./templates.js";
import { ACTIVE, interrupted, replyClosed, shownState } from "./run.js";
import { MOD, copyCode } from "./modname.js";
import { DEFAULT_RUNTIME, MODEL_NAME, RUNTIMES, pilotRuntimeArgv, runtimeOf, startArgv } from "./runtimes.js";

/**
 * A pilot's files in the mod's data folder: pilot/<canvas>/ and drafts/<canvas>/ for a canvas's pilot, pilot/ and
 * drafts/ for the pilot of the tab with no canvas. `rel` names them from the data folder, as the brief and the
 * requests do.
 */
export function pilotPaths(dataDir, canvas = "") {
  const rel = canvas
    ? { dir: `pilot/${canvas}`, drafts: `drafts/${canvas}` }
    : { dir: "pilot", drafts: "drafts" };
  Object.assign(rel, { brief: `${rel.dir}/brief.md`, status: `${rel.dir}/status.json`, now: `${rel.dir}/now.md`, inbox: `${rel.dir}/inbox`, session: `${rel.dir}/session.json` });
  const abs = Object.fromEntries(Object.entries(rel).map(([k, v]) => [k, `${dataDir}/${v}`]));
  return { ...abs, rel };
}

export const STEP_STATES = ["done", "doing", "todo"];
export const STATUS_STATES = ["working", "done", "failed"];
const MAX = { steps: 12, step: 200, reason: 400, next: 3, chip: 80, text: 600, saveNodes: 10, sends: 20, send: 8000, drafts: 20, deletes: 50 };

/** The most characters a send's text keeps. */
export const SEND_MAX = MAX.send;

/** The runs to delete at Keep, `[{run, force}]`: run ids of digits only, each once, at most MAX.deletes. */
function deletesOf(raw) {
  const out = [];
  for (const x of Array.isArray(raw) ? raw : []) {
    const run = String(x?.run ?? "");
    if (!/^[0-9]{1,9}$/.test(run) || out.some((d) => d.run === run)) continue;
    out.push({ run, force: x?.force === true });
    if (out.length >= MAX.deletes) break;
  }
  return out;
}

/** The folder paths a request names: words that start with "~/" or "/", without a closing period or comma. */
export function pathsIn(text) {
  return [...new Set((String(text).match(/(^|\s)(~\/|\/)[^\s"'`]+/g) ?? []).map((p) => p.trim().replace(/[.,;:)]+$/, "")))];
}

/**
 * A send in the status file, `{run, node, text}` to a run's node or `{request, text}` for a new run, or null. A cut
 * send also has `cut`, the count of characters over SEND_MAX; `n` names it in `cuts`.
 */
function sendOf(raw, n, cuts) {
  if (!str(raw?.text, 1)) return null;
  const over = raw.text.trim().length - MAX.send;
  const text = () => ({ text: clip(raw.text, MAX.send, `Send ${n}`, cuts), ...(over > 0 ? { cut: over } : {}) });
  if (/^[0-9]{1,9}$/.test(String(raw?.run ?? ""))) return { run: String(raw.run), node: /^[a-z][a-z0-9-]{0,39}$/.test(raw?.node ?? "") ? raw.node : "", ...text() };
  if (/^[a-z][a-z0-9-]{0,39}$/.test(raw?.request ?? "")) return { request: raw.request, ...text() };
  return null;
}

const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/**
 * A text field of at most `max` UTF-16 code units. A longer one ends with "…" and adds a line to `cuts` that names
 * `name` and the count over the limit. The cut does not split a surrogate pair.
 */
export function clip(v, max, name, cuts) {
  const t = typeof v === "string" ? v.trim() : "";
  if (t.length <= max) return t;
  let end = max - 1;
  const c = t.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end -= 1;
  const over = t.length - max;
  cuts.push(`${name} is cut: ${over} character${over === 1 ? "" : "s"} over the ${max} limit.`);
  return `${t.slice(0, end)}…`;
}

/** The sends of a status file that parseStatus keeps, and the start of the text of each one it drops. */
function sendsOf(raw, cuts) {
  const list = Array.isArray(raw) ? raw : [], kept = [], dropped = [];
  for (const x of list) {
    const s = kept.length < MAX.sends ? sendOf(x, kept.length + 1, cuts) : null;
    if (s) kept.push(s);
    else dropped.push(str(x?.text, 80) || "(no text)");
  }
  return { sends: kept, dropped };
}

/** The status file's text as a status with only known fields, each of its type; null when it is not a JSON object. */
export function parseStatus(text) {
  let raw;
  try {
    raw = JSON.parse(text ?? "");
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const cuts = [], steps = [], next = [];
  for (const s of (Array.isArray(raw.steps) ? raw.steps : []).slice(0, MAX.steps)) {
    const text = clip(s?.text, MAX.step, `Step ${steps.length + 1}`, cuts);
    if (text) steps.push({ text, state: STEP_STATES.includes(s?.state) ? s.state : "todo" });
  }
  const reasons = {};
  if (raw.reasons && typeof raw.reasons === "object") {
    for (const [k, v] of Object.entries(raw.reasons).slice(0, LIMITS.nodes + LIMITS.wires + LIMITS.groups)) {
      const key = k.slice(0, 200);
      if (/^(node|wire|group):|^flow:(name|base|space)$/.test(k) && str(v, 1)) reasons[key] = clip(v, MAX.reason, `The reason for ${key}`, cuts);
    }
  }
  const leftOut = clip(raw.leftOut, MAX.text, "Left out", cuts);
  const summary = clip(raw.summary, MAX.text, "The summary", cuts);
  const problem = clip(raw.problem, MAX.text, "The problem", cuts);
  for (const n of Array.isArray(raw.next) ? raw.next : []) {
    if (next.length < MAX.next && str(n, 1)) next.push(clip(n, MAX.chip, `Next ${next.length + 1}`, cuts));
  }
  const sends = sendsOf(raw.sends, cuts);
  return {
    turn: Number.isInteger(raw.turn) ? raw.turn : 0,
    state: STATUS_STATES.includes(raw.state) ? raw.state : "working",
    workflow: /^[a-z0-9][a-z0-9-]{0,39}$/.test(raw.workflow ?? "") ? raw.workflow : "",
    steps,
    reasons,
    leftOut,
    summary,
    problem,
    next,
    saveNodes: (Array.isArray(raw.saveNodes) ? raw.saveNodes : []).filter((n) => typeof n === "string" && /^[a-z][a-z0-9-]{0,39}$/.test(n)).slice(0, MAX.saveNodes),
    ...sends,
    drafts: [...new Set((Array.isArray(raw.drafts) ? raw.drafts : []).filter((d) => typeof d === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(d)))].slice(0, MAX.drafts),
    cuts,
    deletes: deletesOf(raw.deletes),
  };
}

const spaceText = (s) => `"${s.name}" in ${s.folder || "the home folder"}`;

/**
 * The first message of a request: its number, the canvas its tab shows, the space that shows now and the open spaces
 * `{here, open}`, with `now` a pointer to the pilot's now.md (see nowText), and the person's words. Paths are from the
 * data folder (`rel` of pilotPaths).
 */
export function requestMessage(turn, open, text, revise = false, spaces = null, now = false, rel = pilotPaths("").rel) {
  let where = revise ? `the canvas tab shows your draft ${rel.drafts}/${open}.json for review: change the draft` : open ? `the canvas tab shows workflows/${open}.json` : "the tab shows no canvas";
  if (now) where += `; its workflows and runs now are in ${rel.now}`;
  if (spaces) {
    where += spaces.here ? `; the space that shows now is ${spaceText(spaces.here)}` : "; no space shows";
    if (spaces.open?.length) where += `; open spaces: ${spaces.open.map(spaceText).join(", ")}`;
  }
  return `Request ${turn} (${where}): ${String(text).replace(/\s+/g, " ").trim()}`;
}

const line = (s) => String(s ?? "").split("\n")[0].slice(0, 160).replace(/[.\s]+$/, "");

/** A local date as yyyy-mm-dd. */
const dateOf = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Where a run works, for now.md: " Worktree <path>.", " Folder <path>, the canvas folder.", or "". */
const whereOf = (r) => (r.where === "folder" ? (r.folder ? ` Folder ${r.folder}, the canvas folder.` : "") : r.worktree ? ` Worktree ${r.worktree}.` : "");

/** A node's state for now.md: an agent that rests with no report, was interrupted, or waits for its background work, says so. */
function stateWords(n, status) {
  if (ACTIVE.includes(status) && replyClosed(n)) return "reply closed";
  if (ACTIVE.includes(status) && n.state === "working" && n.bg) return "working in background";
  if (ACTIVE.includes(status) && interrupted(n)) return "interrupted";
  return shownState(n, status);
}

/**
 * now.md, in the pilot's folder: the workflows of the canvas its tab shows, each Request with the nodes it reaches, each run of the
 * canvas with its request, state, branch, PR, node states and the folder it works in (past the newest 20, a short line
 * with its request, state and folder, so that the pilot can list every run of a workflow it removes), and the canvas's deleted runs
 * (`deleted`, from deleted-runs.json). What each agent said is not in it; the pilot needs the request and the state to
 * know where new instructions go.
 */
export function nowText(flow, slug, runs, workflows, deleted = []) {
  const out = [`# ${flow.name}`, "", `Canvas file: workflows/${slug}.json. Folder: ${flow.folder ?? "none"}.`, "", "## Workflows", ""];
  const title = (id) => titleOf(flow.nodes.find((n) => n.id === id) ?? { kind: "agent" });
  for (const w of workflows) out.push(`- Request \`${w.request}\` "${w.title}": ${w.nodes.filter((id) => id !== w.request).map((id) => `\`${id}\` ${title(id)}`).join(", ") || "no nodes"}.`);
  out.push("", "## Runs", "");
  const mine = runs.filter((r) => r.canvas === slug);
  if (!mine.length) out.push("None yet.");
  for (const r of mine.slice(0, 20)) {
    const pr = Object.values(r.nodes).flatMap((n) => [...Object.values(n.outputs ?? {}), ...Object.values(n.inputs ?? {}).map((i) => i?.value)]).find((v) => typeof v === "string" && /^https?:\/\/\S+\/pull\/\d+/.test(v));
    const states = r.flow.nodes.filter((d) => d.kind === "agent" || d.kind === "gate").map((d) => `\`${d.id}\` ${stateWords(r.nodes[d.id], r.status)}${r.nodes[d.id].round ? ` round ${r.nodes[d.id].round}` : ""}`);
    const where = whereOf(r);
    out.push(`- Run ${r.id} (#${r.number}) of request \`${r.request ?? "request"}\`: "${line(r.text)}". State ${r.status}. Branch ${r.branch || "none"}${pr ? `, PR ${pr}` : ""}. Nodes: ${states.join(", ") || "none"}.${where}`);
  }
  if (mine.length > 20) out.push("", `### Older runs (${mine.length - 20})`, "");
  for (const r of mine.slice(20)) out.push(`- Run ${r.id} (#${r.number}) of request \`${r.request ?? "request"}\`. State ${r.status}.${whereOf(r)}`);
  const gone = (deleted ?? []).filter((d) => d.canvas === slug).slice(-20).reverse();
  if (gone.length) out.push("", "## Deleted runs", "");
  for (const d of gone) {
    const branch = d.branch ? ` Branch ${d.branch} deleted locally; the remote branch stays.` : "";
    out.push(`- Run ${d.id} (#${d.number}) of request \`${d.request ?? "request"}\`: "${line(d.text)}". Deleted ${dateOf(d.at)}.${branch}`);
  }
  return `${out.join("\n")}\n`;
}

function outputsText(id, tp) {
  const outs = tp.outputs.map((o) => `"${o.name}" (${o.type}${o.when ? `, only when ${o.when}` : ""})`).join(", ");
  return `${outs ? `its wires out start as ${outs}` : "its own wires out"}${tp.needs ? `; it needs a wire that brings a ${tp.needs}` : ""}`;
}

/** Where the person finds each thing in the editor, so that you can tell them. */
const EDITOR = `## The editor

The person can also change a canvas by hand. When they ask how, tell them where:
- Each node has a gear at its top right that opens its settings, and an agent node a chat icon that opens its agent's session in a dialog over the canvas, from the newest run. A click on the node only selects it.
- Each node has one input point on its left edge and one output point on its right edge. A drag from an output point onto another node adds a wire.
- Each wire shows its name on the canvas. A click on the name selects the wire and shows its gear, which opens its settings.
- The gear next to the canvas's name opens the canvas settings, and the gear next to "Pilot" in the prompt box opens yours.
- Every settings dialog opens in the middle of the window with all its settings on one page. Save applies them as one edit that Undo takes back; Cancel or Esc closes it with no change.
- **+ Add node**, a double-click or a right-click on the canvas opens a search box: Agent (a one-off agent), the person's saved nodes, the Planner, Builder and Verifier, then Approval, Request and Ready for review.

The settings each dialog has are in "The workflow file", below.`;

function formatSection() {
  const kinds = Object.entries(KINDS).filter(([, k]) => k).map(([id, k]) => `- \`${id}\` (${k.title})${needsOf({ kind: id }) ? `: needs a wire that brings a ${needsOf({ kind: id })}` : ""}`);
  const templates = Object.entries(TEMPLATES).map(([id, tp]) => `- \`${id}\` (${tp.title}): ${outputsText(id, tp)}`);
  const runtimes = RUNTIMES.map(runtimeLine);
  return `## The workflow file

One JSON object:

\`\`\`json
{
  "version": ${VERSION},
  "name": "Slow endpoint",
  "description": "Find a slow query, fix it, and prove that it is faster.",
  "folder": "/work/acme-api",
  "space": { "name": "api" },
  "nodes": [
    { "id": "request", "kind": "request", "x": 40, "y": 80 },
    { "id": "builder", "kind": "agent", "x": 300, "y": 80, "title": "Acme Builder", "template": "builder", "runtime": "claude", "model": "opus", "effort": "xhigh", "permission": "", "tools": ["acme-logs"], "instructions": "...", "start": "together", "busy": "hold" },
    { "id": "speed", "kind": "agent", "x": 580, "y": 80, "title": "Speed check", "template": "custom", "runtime": "claude", "model": "sonnet", "effort": "high", "permission": "", "tools": [], "instructions": "...", "start": "together", "busy": "hold" },
    { "id": "ready", "kind": "end", "x": 860, "y": 90 }
  ],
  "wires": [
    { "id": "w1", "from": "request", "to": "builder", "name": "request", "type": "text", "send": "", "when": "", "use": "", "wait": true },
    { "id": "w2", "from": "builder", "to": "speed", "name": "pr", "type": "pr", "send": "The URL of the pull request.", "when": "", "use": "Measure the endpoints the pull request changes.", "wait": true },
    { "id": "w3", "from": "speed", "to": "ready", "name": "approved", "type": "pr", "send": "The URL of the pull request.", "when": "every endpoint is as fast as before or faster", "use": "", "wait": true },
    { "id": "w4", "from": "speed", "to": "builder", "name": "slow endpoints", "type": "changes", "send": "Each endpoint that got slower, with the numbers.", "when": "an endpoint got slower", "use": "Make each endpoint as fast as before, push, and report again.", "wait": false, "loop": { "mode": "variable", "max": 3 } }
  ],
  "groups": [{ "id": "fix", "title": "Fix and check", "color": "amber", "nodes": ["builder", "speed"] }]
}
\`\`\`

This file is a canvas: a tab in a Herdr space where the person draws workflows. \`folder\` is where its agents work, a folder that is in a git repository when runs use worktrees. \`space\` is the Herdr space of its tab. Each \`request\` node starts a workflow: the Request and every node it reaches. A canvas can hold several workflows, and each runs on its own; never wire one workflow into another. All work in one repo goes in one canvas: add a workflow for a new job in a repo that has a canvas. A Request can have a "folder", a worktree of the canvas's repo, where that workflow's runs in the canvas folder work. A file with no space is a template.

\`groups\` are frames the person draws around nodes to keep the canvas tidy. A run does not use them. Keep the frames of a workflow you change; a node you remove leaves its frame. Add a frame only around some nodes of one workflow that belong together, never around a whole workflow: the editor draws its own frame around each workflow. The check tool reports a frame that holds every node of a workflow. Colors: ${GROUP_COLORS.join(", ")}.

Node kinds:
${kinds.join("\n")}
- \`agent\`: an agent from a template; it starts in a tab of the run and writes a report

Agent templates:
${templates.join("\n")}

A wire joins two nodes by id, and a node takes any number of wires in and out. Wire types: ${PORT_TYPES.join(", ")}; a \`changes\` wire carries a list of items, a \`pr\` wire the URL of a pull request.

${settingsText()}

Runtimes (\`runtime\`, empty is \`claude\`):
${runtimes.join("\n")}

Rules the check enforces:
- A node \`id\` has up to 40 lower case letters, digits and dashes, and starts with a letter. A \`title\` has up to ${LIMITS.title} characters.
- A model matches \`${MODEL_NAME.source}\`. Leave \`model\` empty for the runtime's default.
- A canvas has at least one \`request\` node, and exactly one Request reaches each node. Each other node has a wire into it.
- A wire name has up to 40 lower case letters, digits, spaces and dashes, and starts with a letter.
- A wire that goes back to an earlier node is a loop with a mode of ${LOOP_MODES.join(" or ")} and a max from 1 to ${LIMITS.loop}. A circle with no loop is a problem.
- At most ${LIMITS.nodes} nodes and ${LIMITS.wires} wires.`;
}

function workflowsSection(workflows) {
  if (!workflows.length) return "## Saved workflows now\n\nNone yet.";
  const rows = workflows.map((w) => {
    const nodes = (w.flow?.nodes ?? []).map((n) => titleOf(n)).join(", ");
    const where = [w.flow?.folder ? `folder ${w.flow.folder}` : "", w.flow?.space?.name ? `space ${w.flow.space.name}` : ""].filter(Boolean).join(", ");
    return `- \`${w.slug}\`: ${w.name}${where ? ` (${where})` : ""}${w.description ? `. ${line(w.description)}` : ""}${nodes ? `. Nodes: ${nodes}` : ""}`;
  });
  return `## Saved workflows now\n\n${rows.join("\n")}`;
}

const PLAN_VERIFIER_JOB = `You check a plan before the Builder gets it. You do not change the plan or the code.
1. Read the original request and the plan. When this brief has a note from the person, it is their feedback on the plan from the Approval: read it too.
2. Compare the plan with the request, that feedback and the code: what is missing, what nobody asked for, and which files or assumptions are wrong.
3. Send exactly one output. When the plan is ready, send "plan" with the plan's path from the worktree root, unchanged, and leave out "changes". Else send "changes" with a list of the changes the Planner must make, and leave out "plan". Feedback that asks for an edit the plan does not have goes to the Planner on "changes".`;

/**
 * The Plan verifier of a workflow with a Planner and a Builder: its node, and its wires with the ids of the Full
 * feature example. The brief gives both to the pilot, and examples/full-feature.json has the same.
 */
export const PLAN_VERIFIER = {
  node: {
    id: "plan-verifier", kind: "agent", title: "Plan verifier", template: "custom", ...AGENT_DEFAULTS.custom,
    tools: [], instructions: PLAN_VERIFIER_JOB, start: "together", busy: "hold",
  },
  wires: [
    { from: "planner", to: "plan-verifier", name: "plan", type: "plan", send: "The path of the plan file, from the worktree root.", when: "", use: "", wait: true },
    { from: "request", to: "plan-verifier", name: "original request", type: "text", send: "", when: "", use: "Check the plan against this request.", wait: true },
    { from: "plan-verifier", to: "ok", name: "plan", type: "plan", send: "The path of the verified plan file, from the worktree root.", when: "the plan is ready for approval", use: "", wait: true },
    { from: "plan-verifier", to: "planner", name: "changes", type: "changes", send: "Each change the Planner must make to the plan, one item each, with the file or assumption that is wrong.", when: "you found at least one change the Planner must make", use: "", wait: false, loop: { mode: "variable", max: 1 } },
  ],
};

function planVerifierSection() {
  return `## The Plan verifier

Every workflow with both a Planner and a Builder has a Plan verifier, which checks the plan against the request before the Approval or the Builder gets it. Add this node, with an \`x\` and a \`y\`:

\`\`\`json
${JSON.stringify(PLAN_VERIFIER.node, null, 2)}
\`\`\`

And these wires, each with a free \`id\`:

\`\`\`json
[
${PLAN_VERIFIER.wires.map((w) => `  ${JSON.stringify(w)}`).join(",\n")}
]
\`\`\`

- \`request\`, \`planner\`, \`ok\` and \`builder\` stand for the workflow's own Request, Planner, Approval and Builder: use their ids. When the canvas has another node with the id \`plan-verifier\`, use the next free id, such as \`plan-verifier-2\`.
- With an Approval, the verified plan goes to the Approval, and the Approval's wire to the Builder stays.
- With no Approval, the wire "plan" from \`plan-verifier\` goes to \`builder\` in place of \`ok\`. Change only its "to": keep its name, type, "when", "wait" and "send".
- No plan wire goes from the Planner direct to the Approval or the Builder. The Request keeps its wire to the Planner.
- When you change a saved workflow that has a Planner and a Builder but no Plan verifier, add the Plan verifier to the draft and replace the Planner's direct plan wire with these wires. Give a reason in "reasons" for each node and wire the draft adds, changes or removes. Keep every other field and workflow as it is. Do not change a saved canvas only to add a Plan verifier: the person must ask for a change to that workflow first.`;
}

/** The settings of a new node of each built-in template, as the brief's step 7 names them; templates with the same settings go together. */
function defaultsText() {
  const value = (v) => (v ? `\`${v}\`` : '`""` (the runtime\'s default)');
  const say = (d) => `runtime \`${d.runtime}\`, model ${value(d.model)}, effort ${value(d.effort)}, permission ${value(d.permission)}`;
  const same = new Map();
  for (const [id, d] of Object.entries(AGENT_DEFAULTS)) same.set(say(d), [...(same.get(say(d)) ?? []), id === "custom" ? "custom" : TEMPLATES[id].title]);
  return [...same].map(([text, names]) => `${names.join(", ").replace(/, ([^,]*)$/, " and $1")}: ${text}`).join("; ");
}

function nodesSection(presets) {
  if (!presets.length) return "## Saved nodes now\n\nNone yet.";
  const rows = presets.map((p) => {
    const parts = [TEMPLATES[p.template]?.title ?? p.template, p.runtime || "claude", p.model || "default model", p.effort, p.permission ? `permission ${p.permission}` : ""].filter(Boolean).join(", ");
    const tools = p.tools?.length ? `; tools ${p.tools.join(", ")}` : "";
    const what = line(p.instructions);
    return `- "${p.name}" (\`nodes/${p.file}\`): ${parts}${tools}.${what ? ` ${what}.` : ""}`;
  });
  return `## Saved nodes now\n\n${rows.join("\n")}`;
}

/**
 * The brief's paragraph for a canvas folder that is not in a git repository, from gitPlace's answer `git`: empty for a
 * folder in a repository, or one not checked.
 */
export function notGitNote(folder, git) {
  if (!folder || !git || git.root) return "";
  return `\n\n${notGitText(folder, git)} Only runs in the canvas folder work there. Before you write a send that starts a new run (\`{"request": ...}\`), tell the person that a new run in a worktree fails in this folder, and ask which git repository to use. They change the canvas folder in the canvas settings, or ask you for a draft with the new folder.`;
}

/** The pilot's brief: what it is for, its files, how it works through a request, the formats, and what exists now. */
export function pilotBrief({ dataDir, modDir, workflows = [], presets = [], canvas = "", folder = "", instructions = "", git = null }) {
  const rel = pilotPaths(dataDir, canvas).rel;
  const here = canvas
    ? `You are the pilot of the canvas \`${canvas}\` (workflows/${canvas}.json). Your working folder is its repo, ${folder}.${notGitNote(folder, git)}`
    : `You are the pilot of the Agent Flows tab with no canvas. Your working folder is ${dataDir}.`;
  return `# Agent Flows pilot

You are the pilot of Agent Flows, a Herdr mod that runs workflows of agents. Each workflow lives on a canvas: a tab in a Herdr space. The person opens your terminal in a dialog over the canvas and types to you there. They ask you in plain words to make a workflow or to change one. You write a draft. The editor shows each change on the canvas, and the person keeps or drops each one. You are also a full Claude Code session, with all your tools, MCP servers and skills: the person can ask you questions and ask you to look into something.

## Your files

${here}

Agent Flows' data folder is ${dataDir}. Every path in this brief and in a request that does not start with / or ~ is in that folder: use its full path, such as ${dataDir}/${rel.status}.
- \`workflows/<slug>.json\`: the saved canvases. Read them. Never write them.
- \`nodes/<slug>.json\`: the person's saved nodes. Read them. Never write them.
- \`${rel.drafts}/<slug>.json\`: your drafts, one whole canvas file each. Write here.
- \`${rel.status}\`: your status. The editor reads it each second.
- To check a file: \`node ${modDir}/tools/check.mjs <file>\`. It prints each problem, or "0 problems".

Use every tool you have, as in any session: read and search the repo, run commands, use MCP servers and skills. A change to a canvas goes only to a draft, never to the saved file. Work on the repo goes to a workflow through "sends" (see below), so that it runs with its checks; do a job yourself only when the person asks you to do it yourself.

## Each request

A request is a message that asks you to make or change a workflow or a canvas, to send work to a workflow, or for work on the repo. Most come from the person, typed in your terminal: then n is one more than the "turn" in \`${rel.status}\`, the canvas is the one this brief names, and ${rel.now} lists its workflows and runs. Agent Flows sends others as "Request <n> (the canvas tab shows workflows/<slug>.json; the space that shows now is ...; open spaces: ...): <words>", or "From <who>: <words>" for a hand-off. When a request says the canvas tab shows your draft for review, or the person asks you to change the draft that waits on the canvas, change that draft: start from \`${rel.drafts}/<slug>.json\`, not from the saved file, and give reasons for every change from the saved file, old and new. Read this brief again at the start of each request: it changes.

1. Write \`${rel.status}\` at once with "turn": n, "state": "working", and your steps as you plan them. Update it as each step is done.
2. Read \`workflows/\` and \`nodes/\` again. They change between requests.
3. Work on the canvas the tab shows: change one of its workflows, or add a workflow to it with a Request of its own, placed below the others with no overlap, and a "title" on that Request. Make a new canvas only when the person asks for one: pick a new slug from its name. The slug of a change is the saved file's name.
4. When the person asks to remove a workflow, read every run of its Request in ${rel.now}: the newest 20 runs in full, and each older one under "Older runs". When one of them is running or needs you, ask first with AskUserQuestion, such as: "Runs #12 "Fix the login redirect" and #14 "Add a 429 test" are active. Delete the workflow and its runs anyway?", with the options "Delete it and its runs" and "Keep it". After "Keep it", write no draft: write "state": "done" with an empty "workflow" and a "summary" that says you kept it. After a yes, or when no run is active, write the draft without the workflow: its Request, the nodes it reaches, their wires and their frames. Then run \`git -C <worktree> status --porcelain\` for each run of the workflow that has a worktree in ${rel.now}. When one or more have changes, name each worktree and its changed files, and ask once more with AskUserQuestion whether to delete those changes too. Set "force": true only for a worktree the person says yes to. List every run of the workflow in "deletes", done, stopped and active: \`"deletes": [{"run": "12", "force": false}]\`, run ids of digits only, at most ${MAX.deletes}. Keep runs the deletes after it writes the canvas: each run stops, its terminals end, its worktree and the local branch the run made go, and its run file goes. Its remote branch and its pull request stay. A run with uncommitted changes and no "force" is not deleted. Discard deletes nothing. Never write a delete request file yourself (\`{"action": "delete", "run": "12", "force": false}\` in \`requests/\`): only Keep sends them. A hand-off "From Agent Flows" that says a run is not deleted tells you what happened: tell the person in your terminal, and change nothing.
5. Keep the canvas's space and folder for a change unless the person asks to move the canvas. To move an existing canvas to another open space, set \`space\` to that space's name (copied from the open spaces in the request) and omit the old \`space.id\`. To move an existing canvas to a new space, set \`space\` to \`{ "name": "<new space>" }\` with the old \`space.id\` omitted and keep \`folder\` set; when neither the canvas nor the request gives a folder, write "state": "failed" and ask for it in "problem". To clear the canvas's space so it saves as a template, omit \`space\`. Give your reason for any space change under \`"flow:space"\`. A new canvas goes in the space the person names, else the space that shows now; copy the name exactly from the open spaces in the request. Its folder is the one the person names, else that space's folder. When the person asks for a new space, give it the name and folder they want; when they name no folder, write "state": "failed" and ask for it in "problem". The editor makes a space that is not open, and opens or moves the canvas's tab there, when the person keeps the draft.
6. Use the smallest workflow that does the job. When a small job does not need a Planner, an Approval or a Verifier, leave them out and say so in "leftOut". A workflow with both a Planner and a Builder always has a Plan verifier, also with no Approval: see "The Plan verifier".
7. Reuse a saved node when it fits: copy its fields into the workflow node, and set "title" to the saved node's name. Use a built-in template next, with its default settings unless the person asks for others: ${defaultsText()}. Make a custom agent only when nothing fits, and put its id in "saveNodes" when the person would use it again.
8. Write the whole workflow to \`${rel.drafts}/<slug>.json\`. For a change, start from the saved file, and keep the ids, positions and fields of the nodes you do not change, so that the editor shows only real changes. Place new nodes left to right about 280 apart, with no overlap.
9. Run the check on the draft and fix every problem. The check also reports a draft with no change from its saved file: there is nothing for the person to keep, so make the change, or write "state": "failed" with the reason in "problem".
10. Write the status with "state": "done", a reason for each change, "leftOut", a one-line "summary", and up to 3 short follow-up requests in "next".
11. In your terminal, say in a few lines what you did. The canvas shows the changes.

When you cannot do a request, write "state": "failed" with the reason in "problem".

A message whose result changes a workflow or a canvas, starts a run, or is work on the repo is a request, also when it first asks you to check or analyze something: "check the doc and the PRs, see what is left, and plan the rest" is a request. Read what it names, then end in sends (or a draft), and put what you found in "summary" and "reasons". A request never ends in a plan for the person to start in your terminal. The person's plan-first rules and plan hooks (in CLAUDE.md, a note from Claude Code about a plan sidebar, or a hook that asks for a plan file) do not apply to a request: the plan of the work is each run's own Planner's job.

When you need the person's choice to go on, ask with your question tool (AskUserQuestion), with short options: the canvas shows the question and its options under the canvas, and the person answers there or in your terminal. Do not ask in plain text and wait.

Any other message is a chat turn: a question, or a job the person asks you to do yourself. Answer it or do it in your terminal as in any session, and leave the status file as it is. A message that asks a question and also asks for work is a request, not a chat turn: answer the question in your terminal and in "summary", and handle the work as a request. The canvas shows your last answer from your session.

## Several canvases from a folder of files

A request can name a folder of files, such as handoffs from other sessions: "make canvases from ~/handoffs/2026-12-17". Read its files. Each file can describe one or more canvases. For each canvas, write one whole canvas file to \`${rel.drafts}/<slug>.json\`, with its name, description, folder, space name and its workflows: a Request for each job, with a "title", and the nodes each job needs. Use the space and folder the file gives; a space that is not open is made when the person keeps the canvas. Skip a part that gives no folder, and say so in "summary". List the slugs in "drafts", leave "workflow" empty, and write "state": "done". Run the check on each draft. The person ticks the canvases to make.

## Work for another canvas

Each canvas has its own pilot, in its own space and repo; the saved canvases below list each one's folder. When a request, or a part of it, is about another canvas's repo, do not draft or send it here. Hand it to that canvas's pilot: \`node ${modDir}/tools/handoff.mjs <canvas slug> "<the request in full sentences>" --from "${canvas ? `the pilot of ${canvas}` : "the Agent Flows pilot"}"\`. Say in "summary" which part went where, and do the rest here. When a request comes "From" another pilot or a node, it is a request like the person's: the person sees what you do on your canvas's tab and keeps or sends it.

## Sending instructions to workflows

A request can ask for work, not for a change to the canvas: "add a 429 test to the burst limits work, and fix the typo on the pricing page". Then read ${rel.now}, which lists the canvas's workflows and its runs with their requests, states and branches, and write no draft. Split the request into parts, and give each part one place in "sends":
- \`{"run": "13", "node": "builder", "text": "..."}\`: new instructions for a run that works on the same thing, at the node that should do them. Leave out "node" for the run's Builder.
- \`{"request": "request-2", "text": "..."}\`: a new run of the workflow that starts at that Request, for work no run does yet.
Write at most ${MAX.sends} sends; the canvas shows no more than that. Each "text" is the instruction for the agent, in full sentences, with what it needs from the person's words. Start the "text" of each new run with one short line that names the work, such as "Fix the login redirect": Agent Flows makes the name of the run's branch from it. A label before it, "fix:", "chore:" or "feature:", sets the start of that name; leave it out when the words say it. Put no private names or data in that line, such as a customer, a person or a key, because the branch can go to GitHub. Each "text" holds at most ${MAX.send} characters: Agent Flows cuts a longer one and shows the cut to the person. For a longer request, write it to a file and name the file in the text. Then write "state": "done", an empty "workflow", and a "summary" that says where each part goes. The person sees each send and can change it before it goes. Do not read the agents' chats or their worktrees for this.

## The status file

\`\`\`json
{
  "turn": 3,
  "state": "working",
  "workflow": "slow-endpoint",
  "steps": [
    { "text": "Read your 3 workflows and 4 saved nodes", "state": "done" },
    { "text": "No saved node measures speed, so I write Speed check", "state": "doing" },
    { "text": "Run the check", "state": "todo" }
  ],
  "reasons": {
    "node:builder": "Your saved node Acme Builder already finds and fixes slow queries.",
    "node:speed": "No saved node measures speed. It times the endpoint before and after.",
    "wire:speed>builder:slow endpoints": "Slow code goes back to the Builder, 3 rounds at most."
  },
  "leftOut": "Planner and Approval: one query does not need a plan.",
  "summary": "New workflow Slow endpoint: 4 nodes, 1 of them new.",
  "next": ["Add a Planner and an Approval", "Use sonnet for all agents"],
  "saveNodes": ["speed"],
  "sends": [],
  "drafts": [],
  "deletes": []
}
\`\`\`

- "state" is "working", "done" or "failed". A step's "state" is "done", "doing" or "todo".
- "workflow" is the draft's slug, empty when you only send instructions.
- "sends" is the list from "Sending instructions to workflows", empty when you write a draft.
- "drafts" is the list from "Several canvases from a folder of files", empty otherwise.
- "deletes" lists the runs of a workflow you remove, \`[{"run": "12", "force": false}]\` (see step 4 of "Each request"), empty otherwise.
- A reason's key is "node:<id>" for a node you added, changed or removed, "wire:<from>><to>:<name>" for a wire you added, changed or removed, "group:<id>" for a frame (a group) you added, removed or changed (its title, color or nodes), "flow:name" for a new name or description, "flow:base" for a new canvas \`base\`, and "flow:space" for a space change.

## Writing

Write short sentences in plain English. Name the fact and its number. No dashes as punctuation.

${EDITOR}

${formatSection()}

${planVerifierSection()}

${workflowsSection(workflows)}

${nodesSection(presets)}

These lists are from when this brief was written. Read the folders for the current files.
${instructions.trim() ? `\n\n## Instructions from the person for this canvas\n\n${instructions.trim()}` : ""}`;
}

/** The name of the pilot's terminal, unique among live terminals. */
export const PILOT_NAME = "agent-flows-pilot";

/** hc takes a terminal name of at most this many characters. */
export const NAME_MAX = 32;

/** The 32-bit FNV-1a hash of a text, in base 36 with 7 characters. */
function fnv(text) {
  let h = 0x811c9dc5;
  for (const c of String(text)) {
    h ^= c.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36).padStart(7, "0");
}

/**
 * The terminal name of a canvas's pilot: agent-flows-pilot-<canvas> when it fits in NAME_MAX characters (a slug of 14
 * or fewer), the name pilots have always had. A longer one is af-pilot-<first 15 of the slug>-<hash of the whole
 * slug>, so 2 slugs with the same start get 2 names. The other prefix keeps a short name from ever being an old one.
 * A copy of the mod in another folder has its own names: af<code>-pilot-<canvas>, or for a slug over 17 characters
 * af<code>-pl-<first 12 of the slug>-<hash>.
 */
export function pilotName(canvas = "", mod = MOD) {
  const code = copyCode(mod);
  if (code) {
    const name = `${code}-pilot${canvas ? `-${canvas}` : ""}`;
    return name.length <= NAME_MAX ? name : `${code}-pl-${String(canvas).slice(0, 12).replace(/-+$/, "")}-${fnv(canvas)}`;
  }
  if (!canvas) return PILOT_NAME;
  const old = `${PILOT_NAME}-${canvas}`;
  if (old.length <= NAME_MAX) return old;
  return `af-pilot-${String(canvas).slice(0, 15).replace(/-+$/, "")}-${fnv(canvas)}`;
}

/**
 * The pilot's command line: the runtime's program with the model, effort and permission mode, through startArgv, which
 * maps the mode to the runtime's flags and removes the permission flags of the base command. For Claude Code: its own
 * session, the data folder added, and "auto" when no mode is named, the mode of a normal session. Nothing limits the
 * tools: the person's settings decide, as in a tab they open themselves; the check and hand-off commands are allowed in
 * advance. Another runtime gets its mode only when it takes it. Throws on a model, effort or mode the check rejects.
 */
export function pilotArgv({ runtime = DEFAULT_RUNTIME, model = "", effort = "", permissionMode = "" } = {}, opts = {}) {
  return pilotRuntimeArgv({ runtime, model, effort, permissionMode }, opts);
}

/** One runtime's line in the brief: its models, the effort levels it takes with each, and its permission modes. */
function runtimeLine(r) {
  const efforts = (list) => (list.length ? list.join(", ") : "none");
  const own = (r.modelEfforts ?? []).map((x) => `; with ${x.about}: ${efforts(x.efforts)}`).join("");
  const effort = r.efforts.length || own ? `effort ${efforts(r.efforts)}${own}` : "no effort level";
  const models = r.models.length ? `; models such as ${r.models.join(", ")}` : "";
  const modes = r.permissions.length ? `; permission modes ${r.permissions.map((p) => `${p.id} (${p.name})`).join(", ")}` : "; no permission mode from Agent Flows";
  return `- \`${r.id}\` ${r.name}: ${effort}${models}${modes}`;
}

/** The settings of a canvas, a node, a wire and the pilot, from fields.js: each key, its label in the dialog, and what it does. */
function settingsText() {
  const list = (kind) => FIELDS[kind].map((f) => `- \`${f.key}\` ("${f.label}"): ${f.about}.`).join("\n");
  return `Canvas settings (the gear next to the canvas's name):
${list("canvas")}

Node settings (an agent node's gear; a Request's for its folder):
${list("node")}

Wire settings (click a wire's name on the canvas, then its gear):
${list("wire")}

Your own settings, in the canvas file's \`pilot\` (the gear next to "Pilot" in the prompt box, which also has "Start a new chat"). A change starts a new pilot with the person's next message:
${list("pilot")}`;
}

/** The first message after the pilot starts. */
/**
 * The text added to the pilot's system prompt. Claude Code records it with the first message and keeps it on resume,
 * so it holds only what does not change: who the pilot is and where its brief is. The brief, which changes, stays a
 * file; a request says when to read it again.
 */
export function pilotPrompt(dataDir, canvas = "") {
  const who = canvas ? `the pilot of the Agent Flows canvas \`${canvas}\`` : "the pilot of the Agent Flows tab with no canvas";
  return `You are ${who}, a Herdr mod that runs workflows of agents. The person types to you in this terminal, which a dialog over the canvas shows. A message is a request when it asks to make or change a workflow or a canvas, to send work to a workflow, or for work on the repo, also when it first asks a question or asks you to check something. For a request, read the brief at ${pilotPaths(dataDir, canvas).brief} first, each time, and handle it as the brief says. Work on the repo goes to a workflow: do a job yourself only when the person asks you to do it yourself. When a message asks a question and also asks for work, answer the question and handle the work as a request. The person's plan-first rules and plan hooks (in CLAUDE.md, or a hook that asks for a plan file) do not apply to a request, because each run's Planner makes the plan; the person set this rule for this terminal. Messages that start with "Request <n> (" or "From " come from Agent Flows and are requests too. Handle any other message as a normal Claude Code session would.`;
}

/** A first message that asks the pilot to read its brief; for runtimes that take no system prompt text. */
export function startMessage(dataDir, canvas = "") {
  return `Read and follow the brief in ${pilotPaths(dataDir, canvas).brief}. Then answer "Ready." and wait for a request.`;
}
