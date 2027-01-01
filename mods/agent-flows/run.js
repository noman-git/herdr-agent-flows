// A run of a workflow, as plain data, and the rules that move it on. `apply(run, event)` gives the next run and the
// effects for the runner to carry out (start an agent, send it a brief, tell the person, mark a PR ready); the runner
// turns what it sees (agent statuses, report files, clicks) back into events. No Herdr imports: tests load this file.

import { createHash } from "crypto";
import { normalize, wireType, wiresFrom, wiresInto } from "./flow.js";
import { TEMPLATES, fireReport, reportOf, titleOf } from "./templates.js";
import { isStop, shortError } from "./agentstate.js";
import { firstLine } from "./sessionstate.js";
import { MOD } from "./modname.js";
import { DEFAULT_RUNTIME, runtimeOf } from "./runtimes.js";
import { handoffNote, runtimeLabel } from "./handoff.js";
import { addPrs, outputPrs, savedPrs, targetsOf } from "./prs.js";
import { isDefaultBranch } from "./library.js";

/** The statuses of a run the runner still watches. */
export const ACTIVE = ["running", "needs"];

/** How long a done run stays warm before its terminals, orphans, and temporary space are released. */
export const RELEASE_AFTER_MS = 15 * 60 * 1000;

/** How long an inactive done run keeps its saved record before automatic deletion. */
export const EXPIRE_AFTER_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * The folder in a run's worktree that holds its briefs and reports: .agent-flows, or .<folder> for a renamed copy, whose
 * run numbers start at 1 too. Kept out of git through info/exclude.
 */
export const RUN_DIR = `.${MOD}`;

const LOG_KEEP = 200;

/**
 * How long after Agent Flows gives a node input (a new round, or a reply from its card) an idle or done status from
 * Herdr still counts as the last turn's: until the agent is seen at work, or Herdr's turn count moves.
 */
export const WAKE_MS = 20000;

/**
 * A new run, before its Request fires. `worktree` is absolute; `space` is the name of the run's space. `prs` has the
 * pull requests that belong to it (see prs.js); a run saved before runs had it also gets `prsOld` with its next event.
 */
export function newRun({ id, number, flow, repo, text, worktree, branch, space, now }) {
  const nodes = {};
  for (const n of flow.nodes) nodes[n.id] = { state: "idle", round: 0, inputs: {}, outputs: {}, held: null, queue: [], tab: null, terminal: null, session: null, seen: null, asks: false, ask: null, problem: "" };
  return { id, number, name: flow.name, flow, repo, worktree, branch, space, text, status: "running", created: now, updated: now, activeAt: now, nodes, loops: {}, log: [], prs: targetsOf(text) };
}

/**
 * A saved run as this version reads it: a run saved before wires had names gets its flow in the new form, so its
 * wires have ids; its old loop counts, keyed by ports, no longer apply.
 */
export function upgradeRun(run) {
  if (!run?.flow || run.flow.version === 2) return run;
  for (const n of Object.values(run.nodes ?? {})) n.queue ??= [];
  return { ...run, flow: normalize(run.flow), loops: {} };
}

const defOf = (run, id) => run.flow.nodes.find((n) => n.id === id);

/** Paths of a node's brief, report and handoff for a round, from the worktree root. */
export function pathsOf(run, nodeId, round) {
  const base = `${RUN_DIR}/${run.number}/${nodeId}-${round}`;
  return { brief: `${base}.md`, report: `${base}.json`, handoff: `${RUN_DIR}/${run.number}/${nodeId}-handoff-${round}.md` };
}

const abs = (run, rel) => `${run.worktree}/${rel}`;

/** How an input reads in a brief, by the type that flows into it. */
function inputText(type, value) {
  if (type === "plan") return `The plan: ${value}. Read it before you start.`;
  if (type === "pr") return `The pull request: ${value}`;
  if (type === "changes") return `These changes:\n${(Array.isArray(value) ? value : [value]).map((v, i) => `${i + 1}. ${v}`).join("\n")}`;
  return String(value);
}

/** The loop count of a wire in a run, and the rounds a fixed loop has left. */
const loopCount = (run, w) => run.loops[w.id] ?? 0;
const fixedLeft = (run, w) => (w.loop?.mode === "fixed" ? Math.max(0, w.loop.max - loopCount(run, w)) : 0);

/**
 * The wires a node sends this round, each with its carried type: while a fixed loop out of it has rounds left, only
 * those loops, with no condition; else every wire but a fixed loop that ran all its rounds.
 */
export function sendsOf(run, id) {
  const out = wiresFrom(run.flow, id);
  const fixed = out.filter((w) => fixedLeft(run, w) > 0);
  const list = fixed.length ? fixed.map((w) => ({ ...w, when: "" })) : out.filter((w) => w.loop?.mode !== "fixed");
  return list.map((w) => ({ ...w, type: wireType(run.flow, w) }));
}

/**
 * What "Ask for the report" on the card of a node that waits for your reply types into its agent's terminal: write the
 * report of this round, with the wires it must send, as its brief's "When you finish" says.
 */
export function reportAsk(run, id) {
  const node = run.nodes[id];
  const path = abs(run, pathsOf(run, id, node?.round || 1).report);
  const names = [...new Set(sendsOf(run, id).map((w) => `"${w.name}"`))];
  const wires = names.length ? `, with ${names.length === 1 ? "the wire" : "the wires"} ${names.join(", ")}` : "";
  return `If your work is done, write your report now: the file ${path}${wires}, as the section "When you finish" of your brief says. If it is not done, say what is left.`;
}

/** Where a run's worktree started, and the branch its pull requests go to, for the brief; "" when it is not known. */
function baseText(run) {
  if (!run.base || /(^|\/)HEAD$/.test(run.base)) return "";
  return ` The branch starts from ${run.base}: open pull requests against ${run.base.replace(/^origin\//, "")}, and compare with ${run.base}, not with the default branch.`;
}

/**
 * The branch of a run in the canvas folder, for the brief, after the folder: the work branch the folder was on; else
 * `plannedBranch`, which the run's agents make, or continue when an old run made it already (`legacyBranch`). A folder
 * outside git (`createdBranch` null and no branch) gets no word on branches. An old run whose branch the runner could not
 * read yet gets no name.
 */
function folderText(run) {
  if (!isDefaultBranch(run.branch)) return `, on the branch ${run.branch}. Continue that branch: commit to it and push to it; do not make a new branch.`;
  const planned = run.plannedBranch, was = run.branch && run.branch !== "HEAD" ? `, on the branch ${run.branch} when the run started` : "";
  const never = "Never commit or push to the default branch.";
  if (planned && planned === run.legacyBranch) return `${was}. This run already has the branch ${planned}: switch to it before your first commit, commit to it and push to it; do not make a new branch. ${never}`;
  if (planned) return `${was}. Before your first commit, make the branch ${planned} and work on it. When it is there already, an earlier round made it: continue it. ${never}`;
  if (run.createdBranch === null) return ".";
  return `${was}. When this run made a branch already, continue it. Else make a new branch before your first commit, with a name for the work that ends in -${run.number}. ${never}`;
}

/** The plan path a node of the run got on a plan wire: one an agent got, else one an Approval holds; "" when none. */
export function runPlan(run) {
  const got = run.flow.wires.map((w) => ({ to: w.to, i: run.nodes[w.to]?.inputs?.[w.id] })).filter((x) => x.i?.type === "plan" && x.i.value);
  return (got.filter((x) => defOf(run, x.to)?.kind === "agent").at(-1) ?? got.at(-1))?.i.value ?? "";
}

/** Whether switching node `id` in `run` should start a new round immediately (active, stopped mid-round, or failed). */
export function switchRestarts(run, id) {
  const node = run?.nodes?.[id];
  return Boolean(node && run.status !== "stopped" && ["working", "needs", "failed"].includes(node.state));
}

/**
 * The brief a node's agent reads: its job, your instructions, its inputs, what it sends, and the report it writes.
 * Inputs no round handled yet are the work of this round; the rest are earlier context, except an old changes list.
 * A Verifier with no plan input gets the run's plan there, to check its steps.
 */
export function brief(run, nodeId, round, note = "") {
  const def = defOf(run, nodeId), node = run.nodes[nodeId], t = TEMPLATES[def.template];
  const title = titleOf(def);
  const parts = [
    `# ${title}: ${run.name}, run ${run.number}, round ${round}`,
    run.where !== "folder"
      ? `You are the ${title} in the workflow "${run.name}". You work in ${run.worktree}, on the branch ${run.branch}.${baseText(run)}`
      : `You are the ${title} in the workflow "${run.name}". You work in ${run.worktree}, the person's own folder, not a worktree${folderText(run)}`,
  ];
  if (t?.instructions) parts.push(`## Your job\n\n${t.instructions}`);
  if (def.instructions?.trim()) parts.push(`## Instructions from the person\n\n${def.instructions.trim()}`);
  if (def.tools?.length) parts.push(`## Tools\n\nUse these tools and MCP servers where they help: ${def.tools.join(", ")}.`);
  const into = wiresInto(run.flow, nodeId), ins = [], earlier = [];
  for (const w of into.filter((x) => node.inputs[x.id])) {
    const i = node.inputs[w.id], from = titleOf(defOf(run, w.from) ?? { kind: "agent" });
    if (i.handled == null) ins.push(`### ${w.name}, from the ${from}\n\n${inputText(i.type, i.value)}${w.use?.trim() ? `\n\nWhat to do with it: ${w.use.trim()}` : ""}`);
    else if (i.type !== "changes") earlier.push(`### ${w.name}, from the ${from}, handled in round ${i.handled}\n\n${inputText(i.type, i.value)}`);
  }
  const ownPr = wiresFrom(run.flow, nodeId).map((w) => (wireType(run.flow, w) === "pr" ? node.outputs[w.name] : null)).find(Boolean);
  if (ownPr && !into.some((w) => node.inputs[w.id]?.type === "pr")) earlier.push(`### Your pull request\n\n${inputText("pr", ownPr)}`);
  const plan = def.template === "verifier" && !into.some((w) => node.inputs[w.id]?.type === "plan") ? runPlan(run) : "";
  if (plan) earlier.push(`### The run's plan\n\n${inputText("plan", plan)}`);
  if (ins.length) parts.push(`## Input for this round\n\n${ins.join("\n\n")}`);
  if (earlier.length) parts.push(`## Earlier inputs\n\nEarlier rounds of the run handled these. They are context, not the work of this round.\n\n${earlier.join("\n\n")}`);
  if (note.trim()) parts.push(`## Note from the person\n\n${note.trim()}`);
  if (run.handoff && run.canvas) {
    parts.push(`## Work that is not for this round\n\nWhen the person, a note or this round asks for more than your job here, such as work that needs a plan, another workflow, or a change in another repo, do not do it yourself. Hand it to the pilot of this canvas: \`node ${run.handoff} ${run.canvas} "<the work in full sentences>" --from "run ${run.number} ${title}"\`. The pilot routes it to the right workflow. Say in your report what you handed off.`);
  }
  const sends = sendsOf(run, nodeId);
  if (sends.length) {
    const rows = sends.map((w) => {
      const to = titleOf(defOf(run, w.to) ?? { kind: "agent" });
      return `- "${w.name}", to the ${to} (${w.type}): ${w.send?.trim() || "what it needs from your work."} ${w.when ? `Send it only when ${w.when}.` : "Always send it."}`;
    });
    parts.push(`## What you send\n\n${rows.join("\n")}`);
  }
  parts.push(`## When you finish\n\nWrite the file ${abs(run, pathsOf(run, nodeId, round).report)} with this JSON and nothing else:\n\n${reportOf(sends)}\n\nWrite it last, when everything else is done. If you cannot finish, stop and say why, and do not write the file.`);
  return `${parts.join("\n\n")}\n`;
}

/** What the run waits on: you when a node does; running while an agent works; else done, as nothing can move on. */
function statusOf(run) {
  if (run.status === "stopped") return "stopped";
  const nodes = Object.values(run.nodes);
  if (nodes.some((n) => n.state === "needs" || n.state === "failed" || n.state === "waiting" || n.asks)) return "needs";
  return nodes.some((n) => n.state === "working") ? "running" : "done";
}

function log(run, now, text) {
  run.log.push({ at: now, text });
  if (run.log.length > LOG_KEEP) run.log.splice(0, run.log.length - LOG_KEEP);
}

/** The note in the brief of an agent that the runner ended with its run, when the run goes on (see "report" in apply). */
export const REVIVE = "Your terminal was closed while you worked on the last round, before you wrote its report. Carry on with that work where you left it, then write this round's report.";

/** What Continue on the card of an agent that was not resumed tells the agent. */
export const CARRY_ON = "Herdr or the computer stopped while you worked. Carry on with the work where you left it, then write this round's report.";

/**
 * What a node keeps when it gets input, as `node.wake`: when, and Herdr's turn count then (null when not known yet). See
 * the status case of apply.
 */
const wakeOf = (node, now) => ({ at: now, turn: node.turn ?? null });

/**
 * Whether you closed the card of a node that waits for your reply (`reply.closed`): the node counts as working, with no
 * card, no red and no notification, while its agent rests. A new turn of the agent ends that.
 */
export const replyClosed = (node) => node?.state === "working" && Boolean(node.reply?.closed);

/** When the reply card of `reply` opened, from its id (see "report"). */
export const replyAt = (reply) => Number(String(reply?.id ?? "").split(":")[1]) || 0;

/** Whether a node waits for you since Esc stopped its agent's turn, with its card open. */
export const interrupted = (node) => node?.state === "needs" && Boolean(node.reply?.interrupted);

/** Why a start did not go on, `{operation, reason}`: "writing its brief: no answer in 60 s". */
const startReason = ({ operation, reason }) => `${operation}: ${reason}`;

/**
 * Starts a new round of an agent node: writes its brief, then starts its agent or sends the brief to it. Until an agent
 * has the round, the node keeps the pending start in `start`, saved before any effect runs, so that the runner can try
 * again in the same round, also after a reload:
 * - `round`, and `no`, which counts the node's starts: with them each start has its own claim (see starts.js).
 * - `brief` and `task`: the exact text of the brief, null when there is none to write, and what the agent gets. `note`
 *   is the note in the brief.
 * - `resume`: whether the agent opens its last session again. `session`, once a try chose it: `{id, resume}`.
 * - `tries`: how many tries began, and `attempts`: `{id, tab, at}` of each one that got as far as its tab.
 * - `sending`: when the runner began to type the task into an agent that runs. That is never typed twice.
 * - `texts`: what came for the agent meanwhile.
 * `cancels` of the node has the starts before this one whose claims are not canceled yet, as cancel-start effects.
 */
function activate(run, id, fx, now, note = "") {
  const node = run.nodes[id], resume = node.start ? node.start.resume : Boolean(node.terminal || node.tab);
  const waiting = dropStart(run, id, fx, { keep: true });
  node.open = node.state === "working" && node.round > 0 ? [...(node.open ?? []), node.round] : [];
  node.round += 1;
  node.queue = [];
  const held = [...(node.recover?.texts ?? []), ...(node.detached?.texts ?? [])];
  delete node.recover;
  delete node.detached;
  note = [...waiting, ...held, ...(node.unread ?? []), ...(node.notes ?? []), note].filter((t) => String(t ?? "").trim()).join("\n\n");
  node.notes = [];
  delete node.unread;
  Object.assign(node, { state: "working", problem: "", asks: false, agent: null, ask: null, wake: wakeOf(node, now), roundAt: now });
  delete node.reply;
  delete node.bg;
  delete node.unstarted;
  begin(run, id, fx, now, { brief: brief(run, id, node.round, note), note, task: `Read and follow the brief in ${abs(run, pathsOf(run, id, node.round).brief)}.`, resume });
}

/** Gives a node a pending start with those fields, and the effects of its first try. */
function begin(run, id, fx, now, fields) {
  const node = run.nodes[id];
  node.starts = (node.starts ?? 0) + 1;
  node.start = { round: node.round, no: node.starts, tries: 1, at: now, attempts: [], ...fields };
  startEffects(run, id, fx);
}

/**
 * The effects of one try of a node's pending start: first each cancel of an earlier start that is not done, as the runner
 * goes on with this one only after them, then the brief, then the send to the node's agent or the start of a new one.
 * Once a try had a tab, each later one opens a tab too: `tab` is then the tab of the try before.
 */
function startEffects(run, id, fx) {
  const node = run.nodes[id], def = defOf(run, id), s = node.start, start = { node: id, round: s.round, no: s.no };
  fx.push(...(node.cancels ?? []).filter((c) => !fx.includes(c)));
  if (s.brief !== null) fx.push({ kind: "write", path: abs(run, pathsOf(run, id, s.round).brief), text: s.brief, start });
  if (!s.attempts.length && (node.terminal || node.tab)) fx.push({ kind: "send", node: id, text: s.task, start });
  else {
    if (!s.resume) node.sessionRound = s.round;
    fx.push({ kind: "start-agent", node: id, title: titleOf(def), def, task: s.task, resume: s.resume, ...(s.recover ? { recover: true } : {}), start });
  }
}

/**
 * Takes the pending start from a node, when an agent has not taken it as far as the run knows: cancels its claim, so
 * that a tab that comes late starts nothing. When an agent took it after all, `keep` says whether the node keeps that
 * agent, else its tab closes. With `was`, a cancel that no agent beat gives the node its session of before the start
 * again. Gives the notes and messages that no agent read, for the next brief.
 */
function dropStart(run, id, fx, { keep = false, was = true } = {}) {
  const node = run.nodes[id], s = node.start;
  if (!s) return [];
  delete node.start;
  const cancel = { kind: "cancel-start", node: id, start: { node: id, round: s.round, no: s.no }, keep, tab: s.attempts.at(-1)?.tab ?? null, ...(was && s.was ? { was: s.was } : {}) };
  node.cancels = [...(node.cancels ?? []), cancel];
  fx.push(cancel);
  return [s.note, ...(s.brief === null && !s.recover ? [s.task] : []), ...(s.texts ?? [])].filter((t) => String(t ?? "").trim());
}

/**
 * Whether a node can still take the agent of its canceled start `no`: it has no terminal, no later start got a tab, and
 * no later start is over. Else that agent would take the place of a newer one, so the runner closes its tab.
 */
export const takesStart = (node, no) => !node.terminal && (node.start ? !node.start.attempts.length : (node.starts ?? 0) === no);

/** The claim of the node's start `no` is canceled, or its agent has it. */
function canceled(node, no) {
  node.cancels = (node.cancels ?? []).filter((c) => c.start.no !== no);
  if (!node.cancels.length) delete node.cancels;
}

/** Keeps the notes of a brief that no agent read, for the brief of the node's next round. They start no round. */
function unread(node, notes) {
  if (notes.length) node.unread = [...(node.unread ?? []), ...notes];
}

/** An agent has the node's round: ends the pending start, says so in the log, and sends what came meanwhile. */
function confirmStart(run, id, fx, now) {
  const node = run.nodes[id], s = node.start;
  if (!s) return;
  delete node.start;
  if (s.brief !== null) log(run, now, `${titleOf(defOf(run, id))} started round ${s.round}`);
  if (node.wake) node.wake = { ...node.wake, at: now };
  for (const text of s.texts ?? []) fx.push({ kind: "send", node: id, text });
}

/**
 * The recovery of a node's lost agent, as `node.recover`: `{state, round, at, batch, term, ...}`. "queued" waits for its
 * turn, "starting" opens its session again, and "failed", with `why`, needs you. `term` is the identity of the terminal
 * that was lost and `batch` the restart of Herdr. `pending`: no agent had the round yet, so its start goes on as it was.
 * `texts` came for the agent meanwhile. `run.resumes`, `{batch, done}`, has the agents that the last restart's recovery
 * resumed, until you close the canvas's line about it. A node that waits for you when its agent is lost gets `detached`
 * instead, `{at, term, texts?}`: its card stays, and only you start its agent again.
 */
const recovers = (node, ...states) => states.includes(node?.recover?.state);

/** The agent of a started recovery is there: it counts as resumed. */
function resumed(run, id, now) {
  const node = run.nodes[id], { batch, round } = node.recover;
  delete node.recover;
  if (run.resumes?.batch !== batch) run.resumes = { batch, done: [] };
  run.resumes.done.push({ node: id, round, at: now });
  log(run, now, `${titleOf(defOf(run, id))} was resumed in round ${round}`);
}

/** A reason as a sentence of its own, with one full stop; "" for none. */
export function sentence(text) {
  const s = String(text ?? "").trim();
  return s && `${s[0].toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? "" : "."}`;
}

/**
 * The agent of a lost node does not go on by itself: the node needs you, with the reason. It drops its terminal and its
 * tab, which are gone or show a shell, so a report that its chat writes is read; `recover.term` keeps the identity.
 */
function notResumed(run, id, reason, fx, now) {
  const why = String(reason ?? "").trim().replace(/\.+$/, "") || "Agent Flows does not know the reason";
  const node = run.nodes[id], title = titleOf(defOf(run, id)), was = node.recover ?? {}, s = node.start;
  const notes = [...dropStart(run, id, fx, { keep: true }), ...(was.texts ?? [])];
  unread(node, notes);
  if (s) node.unstarted = { round: s.round, operation: "resuming its agent", reason: why, at: now };
  node.recover = { state: "failed", round: node.round, at: now, batch: was.batch ?? null, term: was.term ?? null, why };
  Object.assign(node, { state: "needs", asks: false, ask: null, agent: null, problem: `${title} was not resumed: ${why}. Continue the run at ${title}, or stop the run.` });
  forgetTerminal(node);
  node.tab = null;
  delete node.wake;
  delete node.bg;
  fx.push({ kind: "notify", level: "warning", sound: "blocked", text: `${run.name} #${run.number}: ${title} was not resumed`, body: sentence(why), run: run.id, node: id });
  log(run, now, `${title} was not resumed: ${why}`);
}

/** You said something to a node's agent: the log has it, and the run the pull requests it names. */
function told(run, title, text, now) {
  run.prs = addPrs(run.prs, targetsOf(text));
  log(run, now, `You told ${title}: ${String(text ?? "").trim().slice(0, 80)}`);
}

/** Drops what a node keeps of a terminal it no longer has. */
function forgetTerminal(node) {
  node.terminal = null;
  delete node.bound;
  delete node.term;
  delete node.ended;
}

/**
 * Gives a node what came along a wire. A gate holds it for you, an End marks the PR ready, and an agent starts as its
 * settings say: before its first round "together" waits for each wire it waits for, "each" starts on any wire; after
 * that each wire starts a round. A wire that arrives while the agent works waits for its next round ("hold"), or goes
 * into its chat now ("now"). A node whose reply card you closed rests, so a wire starts its next round at once. The input
 * keeps `round`, the round of the node that gets it: the round that works now for one that goes into its chat, else the
 * next round.
 */
function deliver(run, w, value, fx, now) {
  const id = w.to, node = run.nodes[id], def = defOf(run, id);
  if (!node || !def) return;
  node.queue ??= [];
  const works = node.state === "working" && !replyClosed(node);
  const chat = def.kind === "agent" && works && def.busy === "now";
  const input = { name: w.name, type: wireType(run.flow, w), value, from: w.from, round: (node.round ?? 0) + (chat ? 0 : 1) };
  node.inputs[w.id] = input;
  if (def.kind === "gate") {
    Object.assign(node, { state: "waiting", held: input, round: (node.round ?? 0) + 1 });
    delete node.cleared;
    fx.push({ kind: "notify", level: "warning", sound: "blocked", text: `${run.name} #${run.number}: ${titleOf(def)} waits for you.`, run: run.id, node: id });
    log(run, now, `${titleOf(def)} waits for you`);
  } else if (def.kind === "end") {
    node.state = "done";
    fx.push({ kind: "pr-ready", node: id, pr: value });
    fx.push({ kind: "notify", level: "success", sound: "done", text: `${run.name} #${run.number}: ready for review.`, run: run.id, node: id });
    log(run, now, `${titleOf(def)}: ${value}`);
  } else if (def.kind === "agent") {
    if (works) {
      if (chat) {
        fx.push({ kind: "send", node: id, text: `New input "${w.name}" from the ${titleOf(defOf(run, w.from) ?? {})}: ${inputText(input.type, value).replace(/\n+/g, " ")}${w.use?.trim() ? ` What to do with it: ${w.use.trim()}` : ""}` });
        log(run, now, `${titleOf(def)} got "${w.name}" while it works`);
      } else {
        if (!node.queue.includes(w.id)) node.queue.push(w.id);
        log(run, now, `${titleOf(def)} holds "${w.name}" for its next round`);
      }
      return;
    }
    const waits = wiresInto(run.flow, id).filter((x) => x.wait && !x.loop);
    if (def.start === "each" || node.round > 0 || waits.every((x) => node.inputs[x.id])) activate(run, id, fx, now);
  }
}

/** Sends what a node gave along its wires with those names, counting loops and stopping a variable one at its limit. */
function fire(run, id, fired, fx, now) {
  const node = run.nodes[id];
  for (const { name, value } of fired) {
    node.outputs[name] = value;
    if (wiresFrom(run.flow, id).some((w) => w.name === name && wireType(run.flow, w) === "pr")) run.prs = addPrs(run.prs, outputPrs(value));
    for (const w of wiresFrom(run.flow, id)) {
      if (w.name !== name) continue;
      if (w.loop) {
        const count = loopCount(run, w);
        if (count >= w.loop.max) {
          if (w.loop.mode === "fixed") continue;
          Object.assign(node, { state: "needs", problem: `The loop back to ${titleOf(defOf(run, w.to))} ran ${w.loop.max} time${w.loop.max === 1 ? "" : "s"}. Allow one more round, or stop the run.` });
          fx.push({ kind: "notify", level: "warning", sound: "blocked", text: `${run.name} #${run.number}: the loop reached its limit.`, run: run.id, node: id });
          log(run, now, `Loop to ${w.to} reached its limit of ${w.loop.max}`);
          continue;
        }
        run.loops[w.id] = count + 1;
        log(run, now, `Loop to ${w.to}, round ${count + 2}`);
      }
      deliver(run, w, value, fx, now);
    }
  }
}

/** The variable loop wire from a node that stopped at its limit, with its name; null when none did. */
export function loopAtLimit(run, id) {
  const node = run.nodes[id];
  if (node?.state !== "needs" || !node.problem.startsWith("The loop")) return null;
  for (const w of wiresFrom(run.flow, id)) {
    if (w.loop?.mode === "variable" && loopCount(run, w) >= w.loop.max && node.outputs[w.name] !== undefined) return { wire: w, name: w.name };
  }
  return null;
}

/**
 * The agent node new instructions for a run go to when the person names none: the Builder, else the agent that ran
 * last, else the first agent.
 */
export function continueTarget(run) {
  const agents = run.flow.nodes.filter((d) => d.kind === "agent");
  const builder = agents.find((d) => d.template === "builder");
  if (builder) return builder.id;
  const ran = agents.filter((d) => run.nodes[d.id].round > 0).sort((a, b) => run.nodes[b.id].round - run.nodes[a.id].round);
  return (ran[0] ?? agents[0])?.id ?? null;
}

/** The type of what an Approval holds: the input's own, else its wire's for an input saved with no type, else "any". */
function heldType(run, gateId) {
  const held = run.nodes[gateId]?.held;
  if (held?.type) return held.type;
  const into = wiresInto(run.flow, gateId);
  return wireType(run.flow, into.find((w) => w.name === held?.name && (!held?.from || w.from === held.from)) ?? into.find((w) => !w.loop));
}

/** Path `path` inside folder `root`, with `.` and `..` worked out; null when it leaves the folder, is the folder, or there is no folder. */
function inside(root, path) {
  if (typeof root !== "string" || !root.startsWith("/")) return null;
  const parts = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") parts.push(part);
    else if (parts.pop() === undefined) return null;
  }
  return parts.length ? `${root.replace(/\/+$/, "")}/${parts.join("/")}` : null;
}

/**
 * The file that an Approval's input names, as `{path, type}`, with `path` absolute, or null when the input is not a
 * file: only a single line of type plan, text or any that is no URL names one. A relative path starts at the worktree
 * and stays in it: `path` is null for one that leaves it, for a run with no worktree, and for a path with a NUL.
 */
function heldFile(run, gateId) {
  const type = heldType(run, gateId), value = run.nodes[gateId]?.held?.value;
  if (!["plan", "text", "any"].includes(type) || typeof value !== "string") return null;
  const path = value.trim();
  if (!path || /[\r\n]/.test(path) || /^[a-z][a-z0-9+.-]*:\/\//i.test(path)) return null;
  if (path.includes("\0")) return { type, path: null };
  return { type, path: path.startsWith("/") ? path : inside(run.worktree, path) };
}

/**
 * What an Approval's input is now, read with `read(path)`: `{path, text}` for a file, `{path, missing: true}` for a plan
 * file that is not there, and `{}` for a plain value, also a text that names no file. A plan file that
 * gives no text for another cause has a `reason` too: "outside" for a path that is not in the worktree, which is never read, and
 * "unreadable" for one that Herdr refuses, such as a file over 1 MiB. The dialog shows it, and the approve event saves
 * it as `content`.
 */
export async function readHeld(run, gateId, read) {
  const file = heldFile(run, gateId);
  if (!file) return {};
  const none = (more) => (file.type === "plan" ? { ...(file.path ? { path: file.path } : {}), missing: true, ...more } : {});
  if (!file.path) return none({ reason: "outside" });
  try {
    const text = await read(file.path);
    return typeof text === "string" ? { path: file.path, text } : none();
  } catch {
    return none({ reason: "unreadable" });
  }
}

/**
 * The SHA-256 stamp of a round, its value and the content that readHeld gave: it differs when the round, the value or
 * the file's text does. The dialog sends the stamp of what it shows with Approve, as Herdr writes shared values to disk.
 */
export function heldStamp(round, value, { text, missing, reason } = {}) {
  const all = JSON.stringify([round ?? 0, value ?? null, text ?? null, Boolean(missing), reason ?? null]);
  return createHash("sha256").update(all).digest("hex");
}

/**
 * How many bytes of a run's file the approvals of all its gates may take together. Herdr reads no file over 1 MiB, so a
 * run with more text than that could not be read again.
 */
export const APPROVED_MAX = 256 * 1024;

/**
 * The part of `text` that an approval in `run` keeps: `{text, kept, size}`, with the UTF-8 bytes of that part and of the
 * whole. Each gate has an equal share of APPROVED_MAX, counted as the bytes the text takes in the run's JSON file.
 */
export function keptText(run, text) {
  const max = Math.floor(APPROVED_MAX / Math.max(1, run.flow.nodes.filter((d) => d.kind === "gate").length));
  let size = 0, json = 0, kept = 0, end = 0;
  for (let i = 0; i < text.length; ) {
    const c = text.codePointAt(i), units = c > 0xffff ? 2 : 1, bytes = c < 0x80 ? 1 : c < 0x800 ? 2 : c > 0xffff ? 4 : 3;
    size += bytes;
    json += c < 0x20 || (c >= 0xd800 && c <= 0xdfff) ? (c === 10 || c === 9 || c === 13 || c === 8 || c === 12 ? 2 : 6) : c === 34 || c === 92 ? 2 : bytes;
    i += units;
    if (json <= max) {
      kept = size;
      end = i;
    }
  }
  return { text: end === text.length ? text : text.slice(0, end), kept, size };
}

/**
 * What gate `gateId` keeps of the input you approve, with the file as readHeld gave it in `content`. A text or a value
 * over the gate's share is cut, with `kept` and `size`, the bytes of the part and of the whole. `stamp` is of the whole.
 */
function approvalOf(run, gateId, content, now) {
  const { round, held } = run.nodes[gateId], file = typeof content?.text === "string";
  const approval = { round, at: now, name: held.name, type: heldType(run, gateId), from: held.from, value: held.value, ...(content ?? {}), stamp: heldStamp(round, held.value, content ?? {}) };
  const { text, kept, size } = keptText(run, file ? content.text : asText(held.value));
  return kept < size ? { ...approval, [file ? "text" : "value"]: text, kept, size } : approval;
}

/** An input's value as one text: a text as it is, else its JSON. */
export const asText = (value) => (typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? "");

/** Takes a gate's input away, and keeps as `cleared` which action did it, the agent that works on it, the round and the time. */
function clearGate(node, action, agent, now) {
  Object.assign(node, { state: "idle", held: null, cleared: { action, agent, round: node.round ?? 0, at: now } });
}

/**
 * When you approved the input that a done gate holds, for a run saved before approvals had a time: from the run's log,
 * when no other gate has this gate's title. Null when the log does not have it.
 */
export function approvedAt(run, gateId) {
  const title = titleOf(defOf(run, gateId));
  if (run.flow.nodes.filter((d) => d.kind === "gate" && titleOf(d) === title).length > 1) return null;
  return run.log?.findLast((x) => x.text === `You approved at ${title}`)?.at ?? null;
}

/** The agent node a gate's input comes from, where the person's changes go. */
export function upstreamAgent(run, gateId) {
  const w = run.flow.wires.find((x) => !x.loop && x.to === gateId);
  return w && defOf(run, w.from)?.kind === "agent" ? w.from : null;
}

/**
 * The waiting Approvals of a run that a continue at agent node `target` touches, as ids: `fed`, those whose input comes
 * from the target, and `before`, the rest from which the target can be reached along the flow's wires, loops included.
 */
function waitingAround(run, target) {
  const gates = run.flow.nodes.filter((d) => d.kind === "gate" && run.nodes[d.id]?.state === "waiting").map((d) => d.id);
  const fed = gates.filter((g) => upstreamAgent(run, g) === target);
  const reaches = (from) => {
    const seen = new Set(), todo = [from];
    while (todo.length) {
      for (const w of wiresFrom(run.flow, todo.pop())) {
        if (seen.has(w.to)) continue;
        seen.add(w.to);
        todo.push(w.to);
      }
    }
    return seen.has(target);
  };
  return { fed, before: gates.filter((g) => !fed.includes(g) && reaches(g)) };
}

/**
 * Keeps what a working node's agent waits on as `node.agent` (null clears it). A stop, an API error or a usage limit
 * that Claude Code does not wait out, makes the node need you, with one notification for each stop; a retry, a limit
 * it waits out and no output keep it working. `tries` keeps the last retry's attempt, for the card of a stop.
 */
function stuck(run, id, agent, fx, now) {
  const node = run.nodes[id], title = titleOf(defOf(run, id));
  const was = node.agent ?? null;
  if (!agent) {
    node.agent = null;
    return;
  }
  if (node.state !== "working" && !(node.state === "needs" && isStop(was))) return;
  const tries = agent.kind === "retrying" ? agent.attempt : was?.tries ?? (was?.kind === "retrying" ? was.attempt : null);
  node.agent = { ...agent, ...(tries ? { tries } : {}), at: isStop(was) && was.text === agent.text ? was.at : now };
  if (!isStop(agent) || node.state !== "working") return;
  const limit = agent.kind === "limit";
  delete node.reply;
  delete node.bg;
  Object.assign(node, { state: "needs", asks: false, ask: null, problem: `${title} stopped on ${limit ? "a usage limit" : "an API error"}: ${limit ? agent.text : shortError(agent.text)}. Try again, or answer it in its chat.` });
  fx.push({ kind: "notify", level: "error", sound: "blocked", text: `${run.name} #${run.number}: ${title} stopped on ${limit ? "a usage limit" : "an API error"}`, body: agent.text, run: run.id, node: id });
  log(run, now, `${title} stopped on ${limit ? "a usage limit" : "an API error"}: ${agent.text.slice(0, 120)}`);
}

/**
 * The body of the notification for a node's question (see nodeAsk in sessionstate.js): the question and its options on
 * a line of their own, or Herdr's text for any other wait.
 */
export function askBody(ask) {
  if (!ask) return "";
  const options = ask.questions?.[0]?.options?.map((o) => o.label).join(" · ") ?? "";
  return options ? `${ask.text}\n${options}` : String(ask.text ?? "");
}

/** The problems of a round that ended with no report, from the report event, in runs saved before `unstarted`. */
const NO_REPORT = /(stopped with no report|terminal ended before it wrote a report)\./;

/**
 * Whether a node takes the report of an earlier round that was still open (`node.open`) when its last round started:
 * only when that last round failed, or needs you because no agent started it (`unstarted`) or it ended with no report
 * (it waits for your reply, or its terminal ended), or its agent rests with no report: you closed its reply card, or it
 * has background work (`bg`).
 */
export const lateFits = (node) => Boolean(node?.open?.length) && (node.state === "failed" || (node.state === "working" && (replyClosed(node) || Boolean(node.bg))) || (node.state === "needs" && (Boolean(node.reply) || Boolean(node.unstarted) || recovers(node, "failed") || NO_REPORT.test(node.problem ?? ""))));

/**
 * Whether a report of an earlier round is one that apply takes as the node's late report: the node takes one now
 * (lateFits), the round is open, and the report gives what the node's wires carry.
 */
export function lateReportFits(run, id, round, report) {
  const node = run.nodes[id];
  return lateFits(node) && node.open.includes(round) && !fireReport(report, sendsOf(run, id)).problem;
}

/**
 * Marks each input of a node that round `round` had, and that no earlier round handled, as handled in that round. An
 * input saved with no round stays new.
 */
function handled(node, round) {
  for (const i of Object.values(node.inputs)) if (i.round != null && i.round <= round && i.handled == null) i.handled = round;
}

/** Each wire out of a node, with one value: what a Request or a gate passes on. */
const allOut = (run, id, value) => [...new Set(wiresFrom(run.flow, id).map((w) => w.name))].map((name) => ({ name, value }));

/**
 * The run after an event, and the effects it asks for. Events: start; started {node, tab, terminal, session?, fresh?}, where a new terminal address sets `bound`, when the node took it, and fresh says that the agent has a new session, whose first round goes into `sessionRound`; status {node,
 * status, agent?, ask?, turn?}, where turn is Herdr's turn count for the terminal (a turn that started and ended
 * between two passes moves it with no other status word, and counts as a status change), agent is what the agent waits on, from agentState in agentstate.js, and ask is the open question from nodeAsk in sessionstate.js (a later part of the same question does not notify again); retried {node}; report {node, report, problem?, round?, ended?, reply?, background?}, where round names an earlier round of `node.open`, taken only as lateFits says, and reply is {text, asks}: the agent's last message when its turn ended with no report, and whether it asks something, and background is {count, label} of the work that still runs in the background: with a message that asks nothing the node then keeps `bg` and works, with no card and no notification; background {node, count, label?} for what runs now, where 0 ends `bg` and reads the report; dismiss-reply {node, reply}, when you close the reply card with that id: an id that is not the one of the node's reply changes nothing; approve {node}; send {node, text}; told {node, text}; continue {node?, text}; more {node}; answering {node, ask},
 * where ask is the card's state right after a click on one part of a question with several parts, or on one of several
 * picks (the adapter's answering): the node keeps its question, its card and its status, with no notification; a status
 * with input, after an answer to a prompt before the agent's first turn, waits for that turn as after a send (wake);
 * failed {node, problem}; the steps of a pending start (see activate): attempt {node, id, tab, session, resume}, before a try opens its tab; start-again {node, operation, reason, of, hold?} for the next try, with no effects for hold; unstarted {node, operation, reason, sent?} when no agent started, or when it is not known whether an agent got its brief (sent); sending and sent {node} around the send to an agent that runs; start-text {node, text, told?} for a message that comes meanwhile, `told` when you sent it; restart {node, text} when a message comes for an agent that ended; taken {node, no, tab, gone?} and untaken {node, no, tab, was?} for what the claim said; stop; agent-ended {node}, when the runner ended its agent (see endable); and the steps after a restart of Herdr (see recovers): bound {node, term} saves the identity of its terminal; lost {node, why, batch, term?, pending?, taken?, fail?} queues its recovery, or with fail needs you; detached {node} for a node that waits for you; resume-said and resume-start {node}; restart with recover; resumed, still-alive and not-resumed {node, why} end it; resumes-seen when you close the canvas's line. Continue takes new instructions for a run in any state, a done or stopped one too:
 * the node (continueTarget when none is named) starts a new round with the instructions in its brief, and what it
 * reports moves on along its wires as in the first round. A continue to a node that works in a run that is not stopped
 * starts no round: with busy "hold" the node keeps the text in `notes` for the brief of its next round, and with busy
 * "now" a send types it into the running chat. A continue leaves a waiting Approval as it is, with two rules. A continue
 * at a node that a waiting Approval reaches along the wires starts no round: the node keeps the text in `notes`, and the
 * round that the approval starts has it. A continue at the agent whose wire goes into a waiting Approval makes that
 * Approval idle, as the agent's new round sends it a new input, and the log and a notification say so first. An event
 * that leaves the run stopped, such as a question read late, gives no notification. approve {node, content?} saves what
 * you approved as the gate's `approval`: the round, the time, the value, and the file as readHeld gave it in `content`.
 */
export function apply(prev, event, now = Date.now()) {
  const run = JSON.parse(JSON.stringify(prev));
  let fx = [];
  const node = event.node ? run.nodes[event.node] : null, def = event.node ? defOf(run, event.node) : null;
  if (event.node && (!node || !def)) return { run: prev, effects: [] };
  const title = def ? titleOf(def) : "";
  if (!run.prs) Object.assign(run, { prs: savedPrs(run), prsOld: true });
  switch (event.type) {
    case "start": {
      const req = run.flow.nodes.find((n) => n.kind === "request");
      run.nodes[req.id].state = "done";
      log(run, now, "Run started");
      fire(run, req.id, allOut(run, req.id, run.text), fx, now);
      break;
    }
    case "started": {
      const terminal = "terminal" in event ? event.terminal : node.terminal;
      if (terminal !== node.terminal) {
        if (terminal) node.bound = now;
        else delete node.bound;
        delete node.term;
        if (terminal) {
          delete node.turn;
          if (node.wake) node.wake.turn = 0;
          if (node.reply) node.reply.turn = null;
        }
      }
      Object.assign(node, { tab: event.tab ?? node.tab, terminal, session: event.session ?? (event.fresh ? null : node.session) });
      if (event.fresh) node.sessionRound = node.round;
      if (event.session) {
        const rt = def.runtime || DEFAULT_RUNTIME;
        node.sessions = { ...(node.sessions ?? {}), [rt]: event.session };
      }
      delete node.ended;
      if (terminal) confirmStart(run, event.node, fx, now);
      break;
    }
    case "attempt": {
      const s = node.start;
      if (!s) break;
      s.was ??= { session: node.session ?? null, sessionRound: node.sessionRound ?? null };
      s.session = { id: event.session, resume: Boolean(event.resume) };
      s.attempts.push({ id: event.id, tab: event.tab, at: now, ...(event.holder ? { holder: event.holder } : {}) });
      forgetTerminal(node);
      node.tab = event.tab;
      node.session = event.session || null;
      if (event.session) node.sessions = { ...(node.sessions ?? {}), [def.runtime || DEFAULT_RUNTIME]: event.session };
      if (!event.resume) node.sessionRound = node.round;
      node.wake = wakeOf(node, now);
      break;
    }
    case "start-again": {
      const s = node.start;
      if (!s) break;
      s.tries += 1;
      s.at = now;
      node.wake = wakeOf(node, now);
      log(run, now, `${title} did not start yet: ${startReason(event)}. Try ${s.tries} of ${event.of}`);
      if (event.hold) break;
      startEffects(run, event.node, fx);
      break;
    }
    case "unstarted": {
      const s = node.start;
      if (!s) break;
      if (recovers(node, "starting")) {
        notResumed(run, event.node, startReason(event), fx, now);
        break;
      }
      unread(node, dropStart(run, event.node, fx, { keep: true }));
      const why = startReason(event);
      node.unstarted = { round: s.round, operation: event.operation, reason: event.reason, at: now };
      delete node.wake;
      Object.assign(node, { state: "needs", asks: false, ask: null, problem: event.sent ? `${title} may not have its brief for round ${s.round}: ${why}. Look in its chat, or continue the run at ${title}.` : `${title} did not start: ${why}. Continue the run at ${title} to start it again, or stop the run.` });
      const said = event.sent ? `${title} may not have its brief` : `${title} did not start`;
      fx.push({ kind: "notify", level: "error", sound: "blocked", text: `${run.name} #${run.number}: ${said}`, body: why, run: run.id, node: event.node });
      log(run, now, `${said}: ${why}`);
      break;
    }
    case "taken": {
      canceled(node, event.no);
      if (event.gone ? node.start?.no !== event.no : !takesStart(node, event.no)) break;
      if (event.tab) node.tab = event.tab;
      if (node.start && !event.gone) node.start.resume = true;
      if (event.gone) confirmStart(run, event.node, fx, now);
      if (node.unstarted && !event.gone) {
        delete node.unstarted;
        delete node.recover;
        Object.assign(node, { state: "working", problem: "", wake: wakeOf(node, now) });
      }
      break;
    }
    case "untaken":
      canceled(node, event.no);
      // Only while the node still has the tab of that start: a newer start, agent or switch gave it other values.
      if (!event.tab || node.tab !== event.tab || node.terminal) break;
      node.tab = null;
      if (event.was) Object.assign(node, event.was);
      break;
    case "sending":
      if (node.start) Object.assign(node.start, { sending: now, turn: event.turn });
      break;
    case "sent":
      confirmStart(run, event.node, fx, now);
      break;
    case "start-text": {
      const holds = node.start ?? node.recover ?? node.detached;
      if (!holds) break;
      holds.texts = [...(holds.texts ?? []), String(event.text ?? "")];
      if (event.told) told(run, title, event.text, now);
      break;
    }
    case "restart": {
      if (event.recover && !recovers(node, "queued")) return { run: prev, effects: [] };
      const texts = [...(node.recover?.texts ?? []), ...(node.detached?.texts ?? [])];
      if (node.recover || node.detached) {
        forgetTerminal(node);
        Object.assign(node, { tab: null, state: "working", problem: "", agent: null, asks: false, ask: null, dialog: null });
        delete node.reply;
        delete node.bg;
        delete node.detached;
      }
      begin(run, event.node, fx, now, { brief: null, note: "", task: String(event.text ?? ""), resume: true, ...(event.recover ? { recover: true } : {}), ...(texts.length ? { texts } : {}) });
      if (event.recover) {
        Object.assign(node.recover, { state: "starting", at: now, no: node.start.no });
        delete node.recover.texts;
      }
      if (event.told) told(run, title, event.text, now);
      break;
    }
    case "bound":
      node.term = event.term;
      break;
    case "lost": {
      if (def.kind !== "agent" || node.state !== "working" || !ACTIVE.includes(run.status)) return { run: prev, effects: [] };
      const texts = [...(node.recover?.texts ?? []), ...(event.taken ? node.start?.texts ?? [] : [])];
      const batch = event.batch ?? null;
      if (run.resumes?.batch !== batch) run.resumes = { batch, done: [] };
      // An agent took the start and is gone: its claim stays, so no cancel may bring its tab back.
      if (event.taken) delete node.start;
      node.recover = { state: "queued", round: node.round, at: now, batch, term: event.term ?? node.term ?? null, ...(event.pending ? { pending: true } : {}), ...(texts.length ? { texts } : {}) };
      Object.assign(node, { seen: "ended", agent: null });
      delete node.wake;
      delete node.bg;
      log(run, now, `${title}'s agent was lost: ${event.why}`);
      if (event.fail) notResumed(run, event.node, event.fail, fx, now);
      break;
    }
    case "detached":
      if (def.kind !== "agent" || !ACTIVE.includes(run.status)) return { run: prev, effects: [] };
      node.detached = { at: now, term: node.term ?? null };
      forgetTerminal(node);
      Object.assign(node, { tab: null, seen: "ended" });
      delete node.wake;
      delete node.bg;
      log(run, now, `${title}'s terminal is gone after a restart; it still waits for you`);
      break;
    case "resume-said":
      if (node.recover) node.recover.said = true;
      break;
    case "resume-start":
      if (!recovers(node, "queued") || !node.start) return { run: prev, effects: [] };
      Object.assign(node.recover, { state: "starting", at: now });
      node.start.at = now;
      break;
    case "resumed":
      if (!recovers(node, "starting")) return { run: prev, effects: [] };
      resumed(run, event.node, now);
      break;
    case "still-alive":
      delete node.recover;
      break;
    case "not-resumed":
      if (!recovers(node, "queued", "starting")) return { run: prev, effects: [] };
      notResumed(run, event.node, event.why, fx, now);
      break;
    case "resumes-seen":
      delete run.resumes;
      break;
    case "session-found": {
      const id = String(event.session ?? "").trim();
      if (!id) break;
      const rt = event.runtime || def.runtime || DEFAULT_RUNTIME;
      node.session = id;
      node.sessions = { ...(node.sessions ?? {}), [rt]: id };
      break;
    }
    case "agent-ended":
      node.ended = now;
      log(run, now, `${title}'s agent ended; its chat opens its session again`);
      break;
    case "released":
      run.releasedAt = now;
      log(run, now, "Released run resources after inactivity; agent sessions kept");
      break;
    case "reopened":
      delete run.releasedAt;
      delete run.expireBlockedAt;
      delete run.expireProblem;
      log(run, now, "Reopened run from saved record");
      break;
    case "touched":
      delete run.releasedAt;
      delete run.expireBlockedAt;
      delete run.expireProblem;
      break;
    case "expire-blocked":
      run.expireBlockedAt = now;
      run.expireProblem = String(event.problem ?? "");
      log(run, now, `Auto-delete skipped: ${run.expireProblem || "worktree has uncommitted changes"}`);
      break;
    case "told":
      told(run, title, event.text, now);
      node.toldAt = now;
      if (node.reply || node.bg) Object.assign(node, { state: "working", problem: "", wake: wakeOf(node, now) });
      delete node.reply;
      delete node.bg;
      break;
    case "dismiss-reply":
      if (!ACTIVE.includes(run.status) || node.state !== "needs" || !node.reply || (event.reply ?? null) !== (node.reply.id ?? null)) return { run: prev, effects: [] };
      Object.assign(node, { state: "working", problem: "", asks: false, ask: null, reply: { ...node.reply, closed: true, turn: node.turn ?? null, at: now } });
      delete node.wake;
      log(run, now, `You closed ${title}'s reply card; the run stays active and still takes its report`);
      break;
    case "background": {
      if (def.kind !== "agent" || node.state !== "working" || !node.bg) return { run: prev, effects: [] };
      if (event.count > 0) {
        node.bg = { ...node.bg, count: event.count, label: event.label ?? "" };
        break;
      }
      delete node.bg;
      log(run, now, `${title}'s background work ended`);
      fx.push({ kind: "read-report", node: event.node, path: abs(run, pathsOf(run, event.node, node.round).report) });
      break;
    }
    case "switch": {
      if (def.kind !== "agent") break;
      const from = { runtime: def.runtime || "claude", model: def.model ?? "", effort: def.effort ?? "", permission: def.permission ?? "" };
      const to = {
        runtime: event.runtime ?? from.runtime,
        model: event.model ?? "",
        effort: event.effort ?? "",
        permission: event.permission ?? "",
      };
      const restart = event.restart !== undefined ? Boolean(event.restart) : switchRestarts(run, event.node);
      Object.assign(def, to);
      const waiting = restart ? dropStart(run, event.node, fx, { was: false }) : [];
      // No cancel that is still to do may bring back an agent or a session of before the switch.
      if (restart || to.runtime !== from.runtime) {
        for (const c of node.cancels ?? []) {
          c.keep = false;
          delete c.was;
        }
      }
      if (restart) {
        Object.assign(node, { terminal: null, tab: null, session: null, seen: null, asks: false, ask: null, agent: null, problem: "", open: [] });
        delete node.bound;
        delete node.ended;
        delete node.dialog;
        delete node.reply;
        delete node.bg;
        delete node.turn;
        delete node.wake;
        delete node.unstarted;
        unread(node, waiting);
      } else if (to.runtime !== from.runtime) {
        node.session = null;
      }
      log(run, now, `Switched ${title} from ${runtimeLabel(from)} to ${runtimeLabel(to)}`);
      if (restart) {
        if (run.status === "stopped") run.status = "running";
        const note = event.handoff ? handoffNote(event.handoff, from, to) : `You are taking over mid-run from ${runtimeLabel(from)} as ${runtimeLabel(to)}. Carry on where the previous agent stopped and write this round's report.`;
        activate(run, event.node, fx, now, note);
      }
      break;
    }
    case "continue": {
      const text = String(event.text ?? "").trim();
      if (!text) break;
      const target = event.node && defOf(run, event.node)?.kind === "agent" ? event.node : continueTarget(run);
      if (!target) break;
      run.prs = addPrs(run.prs, targetsOf(text));
      const wasRunning = run.status !== "stopped";
      if (run.status === "stopped") run.status = "running";
      const into = titleOf(defOf(run, target)), busy = wasRunning && run.nodes[target].state === "working" && !replyClosed(run.nodes[target]) && !run.nodes[target].detached;
      log(run, now, `You continued the run at ${into}: ${text.length > 80 ? `${text.slice(0, 79)}…` : text}`);
      if (!busy) {
        const { fed, before } = waitingAround(run, target);
        if (!fed.length && before.length) {
          run.nodes[target].notes = [...(run.nodes[target].notes ?? []), text];
          log(run, now, `${into} holds your note until you approve at ${titleOf(defOf(run, before[0]))}`);
          break;
        }
        for (const g of fed) {
          const gate = titleOf(defOf(run, g)), what = run.nodes[g].held?.name || "input";
          const why = `${gate} no longer waits: ${into} starts round ${run.nodes[target].round + 1}, and its new ${what} comes to ${gate}`;
          clearGate(run.nodes[g], "continue", target, now);
          log(run, now, why);
          fx.push({ kind: "notify", level: "warning", text: `${run.name} #${run.number}: ${why}`, run: run.id, node: g });
        }
        activate(run, target, fx, now, text);
      } else if (defOf(run, target).busy === "now") {
        fx.push({ kind: "send", node: target, text });
        log(run, now, `You told ${into}: ${text.slice(0, 80)}`);
      } else {
        run.nodes[target].notes = [...(run.nodes[target].notes ?? []), text];
        log(run, now, `${into} holds your note for its next round`);
      }
      break;
    }
    case "status": {
      const was = node.seen;
      const turned = event.turn != null && node.turn != null && event.turn !== node.turn;
      node.seen = event.status;
      if (event.turn != null) node.turn = event.turn;
      if (def.kind !== "agent") break;
      if (event.status === "working") confirmStart(run, event.node, fx, now);
      if (recovers(node, "starting") && !node.start) resumed(run, event.node, now);
      // While a working node keeps `wake`, idle or done is still the last turn's status and reads no report. Any other
      // status ends the wait; a turn count above wake.turn, or WAKE_MS since the input, ends it and reads the report.
      const rest = event.status === "done" || event.status === "idle";
      let woke = false;
      if (node.wake && !rest) delete node.wake;
      else if (node.wake && node.state === "working") {
        if (node.wake.turn == null && event.turn != null) node.wake.turn = event.turn;
        else if (event.turn != null && event.turn > node.wake.turn) woke = true;
        if (now - node.wake.at >= WAKE_MS) woke = true;
        if (woke) delete node.wake;
      }
      if (event.status !== "blocked") node.ask = null;
      if (event.status !== "blocked" && event.status !== "working") node.dialog = null;
      const agent = "agent" in event ? event.agent ?? null : event.status === "error" ? { kind: "error", text: "API error", error: "" } : event.status === "working" ? null : undefined;
      if (agent !== undefined) stuck(run, event.node, agent, fx, now);
      if (isStop(node.agent)) break;
      if (event.status === "working" && node.reply?.interrupted && !event.resumed) break;
      if (event.status === "working") {
        if (event.input) node.wake = { at: now, turn: node.turn ?? 0 };
        node.asks = false;
        delete node.reply;
        delete node.bg;
        delete node.unstarted;
        if (node.state === "needs" && !node.problem.startsWith("The loop")) Object.assign(node, { state: "working", problem: "" });
      } else if (event.status === "blocked" && node.state === "working") {
        delete node.reply;
        delete node.bg;
        const ask = event.ask ?? null;
        const changed = ask && node.ask && ask.id !== node.ask.id;
        const picks = Boolean(ask?.multi && node.asks) && ask.dialog === node.dialog;
        const nextPart = picks || Boolean(ask?.dialog) && ask.dialog === node.dialog && (Boolean(ask.parts?.some((p) => p.answered)) || Boolean(node.ask?.reading));
        if ((!node.asks || changed) && !nextPart) fx.push({ kind: "notify", level: "warning", sound: "blocked", text: `${run.name} #${run.number}: ${title} asks`, body: askBody(ask), run: run.id, node: event.node });
        node.asks = true;
        if (ask) Object.assign(node, { ask, dialog: ask.dialog ?? null });
      } else if (rest && replyClosed(node)) {
        // Herdr's turn count tells a new short turn from the closed one. A lower count is one that started again.
        if (event.turn == null || event.turn === node.reply.turn) break;
        if (node.reply.turn == null || event.turn < node.reply.turn) node.reply.turn = event.turn;
        else {
          if (node.reply.interrupted) node.reply.turn = event.turn;
          else delete node.reply;
          fx.push({ kind: "read-report", node: event.node, path: abs(run, pathsOf(run, event.node, node.round).report) });
        }
      } else if ((event.status === "done" || event.status === "idle") && node.state === "needs" && interrupted(node) && turned) {
        fx.push({ kind: "read-report", node: event.node, path: abs(run, pathsOf(run, event.node, node.round).report) });
      } else if ((event.status === "done" || event.status === "idle") && node.state === "needs" && (node.reply || node.unstarted) && turned) {
        delete node.reply;
        delete node.unstarted;
        Object.assign(node, { state: "working", problem: "" });
        fx.push({ kind: "read-report", node: event.node, path: abs(run, pathsOf(run, event.node, node.round).report) });
      } else if (rest && node.state === "working" && !node.wake && (was !== event.status || turned || woke)) {
        fx.push({ kind: "read-report", node: event.node, path: abs(run, pathsOf(run, event.node, node.round).report) });
      }
      break;
    }
    case "answering": {
      if (def.kind !== "agent" || node.state !== "working" || !node.asks || !(event.ask?.reading || event.ask?.picked)) break;
      if (node.ask?.dialog && event.ask.dialog !== node.ask.dialog) break;
      node.ask = event.ask;
      break;
    }
    case "ended": {
      if (def.kind !== "agent" || (node.state !== "working" && !isStop(node.agent) && !(node.state === "needs" && node.reply))) break;
      Object.assign(node, { seen: "ended", agent: null, asks: false, ask: null });
      if (!replyClosed(node)) delete node.reply;
      delete node.bg;
      if (node.state === "needs") Object.assign(node, { state: "working", problem: "" });
      fx.push({ kind: "read-report", node: event.node, path: abs(run, pathsOf(run, event.node, node.round).report), ended: true });
      break;
    }
    case "report": {
      if (event.round != null && event.round !== node.round) {
        if (!lateFits(node) || !node.open?.includes(event.round) || !event.report) break;
        const late = fireReport(event.report, sendsOf(run, event.node));
        if (late.problem) break;
        const why = node.state === "failed" ? "failed" : "has no report";
        Object.assign(node, { state: "done", asks: false, ask: null, problem: "", agent: null, open: [] });
        delete node.reply;
        delete node.bg;
        delete node.unstarted;
        delete node.recover;
        delete node.detached;
        handled(node, event.round);
        log(run, now, `${title} used its round ${event.round} report; round ${node.round} ${why}`);
        const held = node.queue.length + (node.notes?.length ?? 0);
        fire(run, event.node, late.fired, fx, now);
        if (held && node.state === "done") activate(run, event.node, fx, now);
        break;
      }
      if (node.state !== "working" && node.state !== "needs") break;
      // The Esc of this card, open or closed, read again, as when Herdr's idle comes after it. Only new entries in the
      // transcript (a status with `resumed`), a new Esc or a report change such a card.
      if (node.reply?.interrupted && !event.stop && !event.ended && !event.report && !event.problem) return { run: prev, effects: [] };
      delete node.wake;
      const res = event.problem ? { problem: event.problem } : event.report ? fireReport(event.report, sendsOf(run, event.node)) : null;
      // An Esc that comes after the card was closed, or after another message, gives a card of its own.
      if (!res && event.stop && replyClosed(node)) delete node.reply;
      if (!res && !event.ended && interrupted(node)) {
        delete node.reply;
        Object.assign(node, { state: "working", problem: "" });
      }
      if (!res && replyClosed(node)) {
        // Its terminal is gone, as after a Herdr restart: the close holds, and Chat opens its session again.
        if (!event.ended) break;
        forgetTerminal(node);
        log(run, now, `${title}'s terminal ended with no report; its reply card stays closed`);
      } else if (!res) {
        const bg = !event.ended && (event.stop || !event.reply?.asks) && event.background?.count > 0 ? event.background : null;
        delete node.bg;
        if (node.state === "working" && event.ended && recovers(node, "starting")) {
          notResumed(run, event.node, "its agent ended before it went on", fx, now);
        } else if (node.state === "working" && event.ended && node.ended && node.revived !== node.round) {
          node.revived = node.round + 1;
          log(run, now, `${title}'s agent ended with the run before it wrote a report; it starts again in its own chat`);
          activate(run, event.node, fx, now, REVIVE);
        } else if (node.state === "working" && event.ended) {
          Object.assign(node, { state: "needs", problem: `${title}'s terminal ended before it wrote a report. Continue the run at ${title} to start it again in its own chat, or stop the run.` });
          fx.push({ kind: "notify", level: "warning", sound: "blocked", text: `${run.name} #${run.number}: ${title}'s terminal ended with no report.`, run: run.id, node: event.node });
          log(run, now, `${title}'s terminal ended with no report`);
        } else if (node.state === "working" && bg) {
          node.bg = { count: bg.count, label: bg.label ?? "", ...(event.stop ? { stop: event.stop } : {}) };
          log(run, now, event.stop ? `${title} was interrupted while its background work runs` : `${title} ended its turn with no report while its background work runs`);
        } else if (node.state === "working") {
          const text = String(event.reply?.text ?? "").trim();
          if (event.stop) Object.assign(node, { interrupted: event.stop, agent: null });
          const what = event.stop ? "was interrupted" : "waits for your reply";
          Object.assign(node, { state: "needs", asks: false, ask: null, problem: `${title} ${what}`, reply: { id: `${node.round}:${now}:${node.turn ?? ""}`, text, asks: Boolean(event.reply?.asks), ...(event.stop ? { interrupted: true } : {}) } });
          fx.push({ kind: "notify", level: "warning", sound: "blocked", text: `${run.name} #${run.number}: ${title} ${what}`, body: firstLine(text, 160), run: run.id, node: event.node });
          log(run, now, event.stop ? `${title} was interrupted before it wrote its report` : `${title} ended its turn with no report and waits for your reply`);
        } else if (event.stop && node.reply) {
          // Herdr's status can be faster than the transcript: the card of this turn's end becomes the card of its Esc.
          node.interrupted = event.stop;
          Object.assign(node, { problem: `${title} was interrupted`, reply: { ...node.reply, interrupted: true } });
        }
      } else if (res.problem) {
        Object.assign(node, { state: "needs", problem: `${title}: ${res.problem}` });
        delete node.reply;
        delete node.bg;
        fx.push({ kind: "notify", level: "warning", sound: "blocked", text: `${run.name} #${run.number}: ${title}'s report has a problem.`, run: run.id, node: event.node });
        log(run, now, `${title}: ${res.problem}`);
      } else {
        dropStart(run, event.node, fx, { keep: true });
        if (recovers(node, "starting")) resumed(run, event.node, now);
        delete node.recover;
        delete node.detached;
        Object.assign(node, { state: "done", asks: false, ask: null, problem: "", agent: null, open: [] });
        delete node.reply;
        delete node.bg;
        delete node.unstarted;
        handled(node, node.round);
        log(run, now, `${title} finished round ${node.round}`);
        const held = node.queue.length + (node.notes?.length ?? 0);
        fire(run, event.node, res.fired, fx, now);
        if (held && node.state === "done") activate(run, event.node, fx, now);
      }
      break;
    }
    case "approve":
      if (def.kind === "gate" && node.state === "waiting") {
        node.state = "done";
        node.approval = approvalOf(run, event.node, event.content, now);
        log(run, now, `You approved at ${title}`);
        fire(run, event.node, allOut(run, event.node, node.held.value), fx, now);
      }
      break;
    case "send": {
      const target = def.kind === "gate" ? upstreamAgent(run, event.node) : def.kind === "agent" ? event.node : null;
      if (!target || !String(event.text ?? "").trim()) break;
      if (def.kind === "gate") clearGate(node, "send", target, now);
      run.prs = addPrs(run.prs, targetsOf(event.text));
      log(run, now, `You sent a note to ${titleOf(defOf(run, target))}`);
      activate(run, target, fx, now, event.text);
      break;
    }
    case "more": {
      const loop = loopAtLimit(run, event.node);
      if (!loop) break;
      run.loops[loop.wire.id] = loop.wire.loop.max - 1;
      Object.assign(node, { state: "done", problem: "" });
      log(run, now, `You allowed one more round`);
      fire(run, event.node, [{ name: loop.name, value: node.outputs[loop.name] }], fx, now);
      break;
    }
    case "retried":
      if (def.kind !== "agent" || !isStop(node.agent)) break;
      Object.assign(node, { state: "working", problem: "", agent: null, seen: "working" });
      log(run, now, `You asked ${title} to try again`);
      break;
    case "failed":
      if (recovers(node, "starting")) {
        notResumed(run, event.node, event.problem, fx, now);
        break;
      }
      unread(node, dropStart(run, event.node, fx, { keep: true }));
      if (replyClosed(node)) delete node.reply;
      delete node.bg;
      Object.assign(node, { state: "failed", problem: `${title}: ${event.problem}` });
      fx.push({ kind: "notify", level: "error", sound: "blocked", text: `${run.name} #${run.number}: ${title} failed.`, run: run.id, node: event.node });
      log(run, now, `${title} failed: ${event.problem}`);
      break;
    case "stop":
      run.status = "stopped";
      delete run.resumes;
      for (const [id, n] of Object.entries(run.nodes)) {
        const s = n.start;
        // A lost agent counts as one that the runner ended: a Continue at another node starts it again once.
        if (recovers(n, "queued", "starting")) {
          if (!s) n.ended = now;
          delete n.recover;
        }
        if (!s) continue;
        dropStart(run, id, fx);
        n.starts = (n.starts ?? 0) + 1;
        n.start = { round: s.round, no: n.starts, tries: 0, at: now, attempts: [], brief: s.brief, note: s.note, task: s.task, resume: s.resume, ...(s.texts ? { texts: s.texts } : {}) };
      }
      log(run, now, "You stopped the run");
      break;
    default:
      return { run: prev, effects: [] };
  }
  if (prev.status === "stopped" && run.status === "stopped") fx = fx.filter((f) => f.kind !== "notify");
  const housekeeping = ["session-found", "agent-ended", "released", "expire-blocked", "taken", "untaken", "bound", "resumes-seen"].includes(event.type);
  run.status = statusOf(run);
  if (run.status === "done") {
    if (prev.status !== "done") run.doneAt = now;
    else if (run.doneAt == null) run.doneAt = prev.updated ?? prev.created ?? now;
  } else {
    delete run.doneAt;
    delete run.releasedAt;
    delete run.expireBlockedAt;
    delete run.expireProblem;
  }
  if (!housekeeping) run.activeAt = now;
  run.updated = now;
  return { run, effects: fx };
}

/** When a done run was last active, without counting background housekeeping saves. */
export function idleSince(run) {
  return Math.max(run?.activeAt ?? 0, run?.doneAt ?? 0) || run?.updated || run?.created || 0;
}

/** True when a done run has been inactive long enough to release its memory, terminals, orphans, and temporary space. */
export function needsRelease(run, now = Date.now(), releaseMs = RELEASE_AFTER_MS) {
  const since = idleSince(run);
  return run?.status === "done" && !run.releasedAt && since > 0 && releaseMs >= 0 && now - since >= releaseMs;
}

/** True when a done run has been inactive long enough to expire and delete its saved record. */
export function needsExpiry(run, now = Date.now(), expireMs = EXPIRE_AFTER_MS) {
  const since = idleSince(run);
  return run?.status === "done" && !run.expireBlockedAt && since > 0 && expireMs > 0 && now - since >= expireMs;
}

/**
 * The nodes that can give work to node `id` again: each node with a path of wires to it, loops included, and an
 * Approval for the agent before it, as its Send changes go there. `id` itself is in it only through a loop.
 */
export function feeders(run, id) {
  const into = new Map();
  const add = (to, from) => into.set(to, [...(into.get(to) ?? []), from]);
  for (const w of run.flow.wires) add(w.to, w.from);
  for (const d of run.flow.nodes) {
    const up = d.kind === "gate" ? upstreamAgent(run, d.id) : null;
    if (up) add(up, d.id);
  }
  const seen = new Set(), todo = [id];
  while (todo.length) {
    for (const from of into.get(todo.pop()) ?? []) {
      if (seen.has(from)) continue;
      seen.add(from);
      todo.push(from);
    }
  }
  return seen;
}

/**
 * The agent nodes of a run whose agent may end, as ids, so that done and stopped runs do not keep agents in memory.
 * In a stopped run: each resumable agent node immediately, also one that needs you or has an open question, as the run
 * waits for nobody. In a done run: each resumable agent node once the run has
 * rested for `releaseMs` (default 0 for direct calls, RELEASE_AFTER_MS for periodic sweeps). In a running or needs run:
 * each done agent node with no input held for its next round, when each node that can give it work again (feeders) is
 * done. Outside a stopped run never a node that needs you or has an open question, and in no run one whose runtime
 * keeps no session to open again or that has none yet.
 */
export function endable(run, now = Date.now(), releaseMs = 0) {
  const stopped = run.status === "stopped";
  const doneReady = run.status === "done" && (releaseMs <= 0 || now - idleSince(run) >= releaseMs);
  return run.flow.nodes.filter((d) => {
    const n = run.nodes[d.id];
    if (d.kind !== "agent" || !n?.session || !runtimeOf(d.runtime || DEFAULT_RUNTIME)?.resume) return false;
    if (stopped) return true;
    if (waitsForYou(n)) return false;
    if (doneReady) return true;
    if (run.status === "done") return false;
    if (n.state !== "done" || n.queue?.length || n.notes?.length) return false;
    return [...feeders(run, d.id)].every((id) => run.nodes[id]?.state === "done");
  }).map((d) => d.id);
}

/** Whether an agent node keeps a wait for the person: it needs you, or its agent has an open question. */
export const waitsForYou = (n) => n?.state === "needs" || Boolean(n?.asks || n?.ask);

/**
 * The terminal address a node's agent has now, or null. None once the runner ended that agent (`ended`): the node keeps
 * the old address, and Herdr gives short addresses again, so a terminal there is another one.
 */
export const addressOf = (n) => (n?.ended ? null : n?.terminal ?? null);

/** Whether a node's agent works for its run now: a stopped run's agents no longer work for it, and the runner ends them. */
export const isWorking = (run, n) => n?.state === "working" && run.status !== "stopped";

/**
 * A node's state as the views and now.md show it, for a run with `status`. A stopped or done run waits for nobody, but
 * its nodes keep the state they had for Continue: one that worked, asked or waited there gives "stopped" or "done".
 */
export function shownState(n, status) {
  if (ACTIVE.includes(status) || ["idle", "done", "failed"].includes(n.state)) return n.state;
  return status === "stopped" ? "stopped" : "done";
}

/**
 * How a node's state reads on the graph, and the theme color it takes; `status` is the run's. `over` marks the state of
 * a node whose run is over, and `rests` that of a node whose reply card you closed.
 */
export function stateOf(def, n, status = "running") {
  if (def.kind === "request") return { text: "✓ sent", ink: "done" };
  const active = ACTIVE.includes(status), shown = shownState(n, status);
  if (!active && shown === "failed") return { text: "failed", ink: "muted", over: true };
  if (shown !== n.state) return { text: shown === "stopped" ? "■ stopped" : "done", ink: "muted", over: true };
  if (def.kind === "gate") return n.state === "waiting" ? { text: "● waits for you", ink: "blocked" } : n.state === "done" ? { text: "✓ approved", ink: "done" } : { text: "not yet", ink: "muted" };
  if (def.kind === "end") return n.state === "done" ? { text: "✓ PR marked ready", ink: "done" } : n.state === "failed" ? { text: "✕ failed", ink: "blocked" } : { text: "not yet", ink: "muted" };
  const round = n.round > 1 ? ` · round ${n.round}` : "";
  if (active && n.asks) return { text: `● asks you${round}`, ink: "blocked" };
  if (recovers(n, "starting")) return { text: `◐ resuming${round}`, ink: "working" };
  if (recovers(n, "queued")) return { text: `○ resumes next${round}`, ink: "muted" };
  if (recovers(n, "failed") && n.state === "needs") return { text: `● not resumed${round}`, ink: "blocked" };
  const a = agentWords(n.agent);
  if (a && (n.state === "working" || (n.state === "needs" && isStop(n.agent)))) return a;
  if (replyClosed(n)) return { text: `○ reply closed${round}`, ink: "muted", rests: true };
  if (n.state === "working" && n.bg) return { text: `◐ in background${round}`, ink: "working" };
  if (n.state === "working") return { text: `◐ working${round}`, ink: "working" };
  if (n.state === "done") return { text: `✓ done${round}`, ink: "done" };
  if (interrupted(n)) return { text: `● interrupted${round}`, ink: "blocked" };
  if (n.state === "needs" && n.reply) return { text: `● waits for your reply${round}`, ink: "blocked" };
  if (n.state === "needs") return { text: `✕ needs you${round}`, ink: "blocked" };
  if (n.state === "failed") return { text: "✕ failed", ink: "blocked" };
  return { text: "not started", ink: "muted" };
}

/**
 * What the working nodes of an active run do, for its title: "Builder working", else "Builder works in the background:
 * 2 tasks", else "Builder rests, no report yet" with `rests` true when you closed the reply card of each one. `all`
 * names every node that works. Null when none works.
 */
export function workLine(run, { all = false } = {}) {
  const works = run.flow.nodes.filter((d) => isWorking(run, run.nodes[d.id]) && !run.nodes[d.id].asks);
  const back = works.find((d) => recovers(run.nodes[d.id], "starting")) ?? works.find((d) => recovers(run.nodes[d.id], "queued"));
  if (back && !all) return { text: `${titleOf(back)} resumes`, rests: false };
  const busy = works.filter((d) => !replyClosed(run.nodes[d.id]) && !run.nodes[d.id].bg).map((d) => titleOf(d));
  if (busy.length) return { text: `${all ? busy.join(", ") : busy[0]} working`, rests: false };
  const waits = works.find((d) => run.nodes[d.id].bg);
  if (waits) {
    const { count } = run.nodes[waits.id].bg;
    return { text: `${titleOf(waits)} works in the background: ${count} task${count === 1 ? "" : "s"}`, rests: false };
  }
  return works.length ? { text: `${titleOf(works[0])} rests, no report yet`, rests: true } : null;
}

/**
 * How a node's agent state reads on the node: "↻ retrying 3/10 · 20s", "◷ limit · resets 9:20am", "✕ API error",
 * "✕ limit · resets Dec 3 at 5pm", "◌ no output 14m"; null for none. A stop takes the blocked color, the rest the working one.
 */
export function agentWords(a) {
  if (!a) return null;
  if (a.kind === "retrying") return { text: `↻ retrying ${a.attempt}${a.max ? `/${a.max}` : ""}${a.wait != null ? ` · ${a.wait}s` : ""}`, ink: "working" };
  if (a.kind === "limit") return { text: `${a.waits ? "◷" : "✕"} limit${a.resets ? ` · resets ${a.resets}` : ""}`, ink: a.waits ? "working" : "blocked" };
  if (a.kind === "error") return { text: "✕ API error", ink: "blocked" };
  if (a.kind === "quiet") return { text: `◌ no output ${a.minutes}m`, ink: "working" };
  return null;
}

/**
 * What a run section's title line says about a node whose agent waits on the API, or null: "Builder retries: API Error
 * 529 Overloaded", "Planner waits for the limit to reset at 9:20am", "Verifier stopped on an API error",
 * "Builder has shown nothing new for 14 min".
 */
export function agentLine(title, a) {
  if (!a) return null;
  if (a.kind === "retrying") return `${title} retries: ${/^api/i.test(a.text) ? a.text : `API Error ${a.text}`}`;
  if (a.kind === "limit") return a.waits ? `${title} waits for the limit to reset${a.resets ? ` at ${a.resets}` : ""}` : `${title} stopped on a usage limit`;
  if (a.kind === "error") return `${title} stopped on an API error`;
  if (a.kind === "quiet") return `${title} has shown nothing new for ${a.minutes} min${a.last ? ` (last: ${a.last})` : ""}`;
  return null;
}

/**
 * The rounds of node `id` whose briefs its session can hold, newest first: from its round down to `sessionRound`, the
 * first round of the session it has now. A search for the session by its briefs stops there, so it never finds the
 * session of an earlier agent. A node saved before runs kept `sessionRound` gives every round.
 */
export function sessionRounds(run, id) {
  const node = run?.nodes?.[id], out = [];
  for (let r = node?.round ?? 0; r >= Math.max(1, node?.sessionRound ?? 1); r -= 1) out.push(r);
  return out;
}

/** The node a run's screen selects first: one that needs you, else one at work, else the first agent. */
export function focusOf(run) {
  const nodes = run.flow.nodes;
  const by = (test) => nodes.find((d) => test(run.nodes[d.id], d));
  return (by((n, d) => (d.kind === "gate" && n.state === "waiting") || n.state === "needs" || n.state === "failed" || n.asks)
    ?? by((n) => n.state === "working") ?? by((_n, d) => d.kind === "agent") ?? nodes[0])?.id ?? null;
}

/** The Approval node of a run that waits for the person, or null. */
export function waitingGate(run) {
  return run.flow.nodes.find((d) => d.kind === "gate" && run.nodes[d.id]?.state === "waiting") ?? null;
}

/** A palette command as the mod gets it: `approve` or `stop`, and the run it names after a colon, else null. */
export function commandOf(name) {
  const [verb, ...rest] = String(name ?? "").split(":");
  const run = rest.join(":").trim();
  return { verb, run: run || null };
}
