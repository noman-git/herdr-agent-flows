// The workflow editor. The canvas has the full width: drag nodes, drag a wire from a node's output point (right edge)
// onto another node, scroll to pan, cmd-scroll or pinch to zoom. A search box at the pointer adds nodes: double-click
// the canvas, press Space or cmd-k, right-click the canvas, or drop a wire in empty space to add a node wired to it.
// Each node has a gear that opens its settings dialog (settings.js), and an agent node a chat icon that opens its
// session in the chat dialog; a click on a node only selects it. Each wire shows its name; a selected wire shows a gear
// for its settings. A right-click on a node duplicates it, saves it to Your nodes or deletes it. A node of a run's
// section shows a gear on hover that opens the same node's settings in the workflow, with a note that a change applies
// to the next run. Edits go through editing.js.

import { PathBuilder, div } from "gpui-kit";
import { Input, InputState, Textarea, TextareaState, h_flex, v_flex } from "gpui-base";
import { home, panes, run as command, settings, shared, spaces, theme } from "herdr";
import { GROUP_COLORS, check, fileProblem, freeName, goesBack, parse, refOf, serialize, wiresFrom, wiresInto, workflowsOf } from "./flow.js";
import { wireKey } from "./diff.js";
import { FRAME, History, NODE_H, WIDTH, addNode, along, blank, connect, curve, duplicateNodes, mapCurve, groupBox, groupNodes, groupOf, laneTop, LANE_TOP, moveNode, moveNodes, newWire, nodeAt, nodeBox, nodesIn, portAt, portPoint, presetOf, removeGroup, removeNode, removeNodes, removeWire, subtitle, takes, ungroup, updateGroup, updateNode, wireAt, wireEnds } from "./editing.js";
import { listDir, readText, remove, writeOver, writeText } from "./files.js";
import { GONE, plain } from "./queue.js";
import { canvasTab, slugOf, spaceDir } from "./library.js";
import { chordOf } from "./platform.js";
import { RUNTIMES, adapterOf, badgeOf, runtimeOf } from "./runtimes.js";
import { TEMPLATES, outputsOf, titleOf } from "./templates.js";
import { PilotView } from "./pilotview.js";
import { WorkflowDelete } from "./deleteflow.js";
import { FileConflict } from "./conflict.js";
import { dialogOf } from "./sessionstate.js";
import { openSettings } from "./settings.js";
import { gitPlace } from "./runner.js";
import { notGitText, tildeOf } from "./fields.js";
import { drawInput, ifLive, isDead, setText, textIn } from "./textstate.js";
import { resumeSummary } from "./recover.js";
import { NOTICE, closeNotice } from "./startup.js";
import { ACTIVE, CARRY_ON, addressOf, agentLine, isWorking, reportAsk, sentence, stateOf, switchRestarts, workLine } from "./run.js";
import { TRY_AGAIN, isStop } from "./agentstate.js";
import { openAgentChat } from "./pane.js";
import { openNodeDialog } from "./nodedialog.js";
import { agentIcon, button, field, hintText, icon, iconButton, label, linesOf, lockedField, oneLine, optionRows, partAnswered, partAnswers, partReading, partTabs, pill, prCells, rowsHeight, shownOptions, tint } from "./ui.js";

const ZOOM = { min: 0.4, max: 1.6 };
/** Duration of a single border-trace highlight sweep on opened run sections, in ms. */
export const HIGHLIGHT_MS = 1200;
/** Pointer travel threshold, in screen pixels, below which a node press counts as a click rather than a drag. */
const CLICK_PX = 4;
/** Below this canvas width, in pixels, the top bar takes 2 rows. */
const NAME_W = 220;
/** A workflow box's padding around its nodes and the height of its title bar, in canvas units. */
const LANE = { pad: 34, title: 26 };
const STATE_MARK = { done: "✓", working: "◐", blocked: "●", muted: "■" };
/** A state (stateOf) on a node: an agent's text, another node's mark; "" for a node that did not start, and for the muted "done" or "failed" of a node with a mark only. */
const stateLabel = (st, words) => (st.ink === "muted" && !st.over && !st.rests ? "" : words ? st.text : st.over && !st.text.startsWith(STATE_MARK.muted) ? "" : STATE_MARK[st.ink] ?? "");
/** The tone of a run's status in its section's title: the same marks and colors as its nodes. */
const RUN_TONE = { running: "working", needs: "blocked", done: "done", stopped: "muted" };

/** True when active run `run` requires user attention at node `id` (waiting gate, question, reply, error, limit, or failed). */
export function nodeNeedsYou(run, id) {
  if (!run || !ACTIVE.includes(run.status)) return false;
  const def = run.flow?.nodes?.find((d) => d.id === id);
  const n = run.nodes?.[id];
  return Boolean(def && n) && waitsAt(def, n);
}
/** Whether node `def` of an active run, with run state `n`, waits for the person. */
const waitsAt = (def, n) => (def.kind === "gate" ? n.state === "waiting" : n.state === "needs" || n.state === "failed" || Boolean(n.asks));

/**
 * Aggregated state shown on a recipe node while its workflow is collapsed: highlights blocked state whenever any active
 * run needs attention on that node (with a count when 2+ runs wait there), otherwise falls back to `fallbackRun`.
 * `activeRuns` can also hold a stopped or done run you opened: an active one goes before it.
 * `needsYou` answers nodeNeedsYou for a run and a node.
 */
export function collapsedNodeState(node, activeRuns = [], fallbackRun = null, needsYou = nodeNeedsYou) {
  const needs = activeRuns.filter((r) => needsYou(r, node.id));
  if (needs.length > 1) {
    return { text: node.kind === "gate" ? `● ${needs.length} wait` : `● ${needs.length} need you`, ink: "blocked", count: needs.length };
  }
  const run = needs[0] ?? activeRuns.find((r) => ACTIVE.includes(r.status)) ?? activeRuns[0] ?? fallbackRun;
  if (!run) return null;
  const def = run.flow?.nodes?.find((d) => d.id === node.id);
  const state = run.nodes?.[node.id];
  if (!def || !state) return null;
  return { ...stateOf(def, state, run.status), count: needs.length };
}

/** Point on the clockwise perimeter of a rounded rectangle at normalized distance `u` in [0, 1). */
export function pointOnRoundedRect(x, y, w, h, r, u) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  const tw = Math.max(0, w - 2 * rad);
  const th = Math.max(0, h - 2 * rad);
  const arc = (Math.PI / 2) * rad;
  const total = 2 * tw + 2 * th + 4 * arc;
  if (total <= 0) return { x, y };
  let d = (((u % 1) + 1) % 1) * total;
  if (d <= tw) return { x: x + rad + d, y };
  d -= tw;
  if (d <= arc) {
    const a = -Math.PI / 2 + (arc ? (d / arc) * (Math.PI / 2) : 0);
    return { x: x + w - rad + Math.cos(a) * rad, y: y + rad + Math.sin(a) * rad };
  }
  d -= arc;
  if (d <= th) return { x: x + w, y: y + rad + d };
  d -= th;
  if (d <= arc) {
    const a = arc ? (d / arc) * (Math.PI / 2) : 0;
    return { x: x + w - rad + Math.cos(a) * rad, y: y + h - rad + Math.sin(a) * rad };
  }
  d -= arc;
  if (d <= tw) return { x: x + w - rad - d, y: y + h };
  d -= tw;
  if (d <= arc) {
    const a = Math.PI / 2 + (arc ? (d / arc) * (Math.PI / 2) : 0);
    return { x: x + rad + Math.cos(a) * rad, y: y + h - rad + Math.sin(a) * rad };
  }
  d -= arc;
  if (d <= th) return { x, y: y + h - rad - d };
  d -= th;
  const a = Math.PI + (arc ? (d / arc) * (Math.PI / 2) : 0);
  return { x: x + rad + Math.cos(a) * rad, y: y + rad + Math.sin(a) * rad };
}

/** Sampled polyline along a rounded rectangle's border starting at `startFrac` and spanning `spanFrac` of the perimeter. */
export function roundedRectPoints(x, y, w, h, r, startFrac, spanFrac = 0.28, steps = 40) {
  const pts = [];
  for (let i = 0; i <= steps; i += 1) {
    pts.push(pointOnRoundedRect(x, y, w, h, r, startFrac + (spanFrac * i) / steps));
  }
  return pts;
}

/** Hex alpha tint helper for dynamic opacity fade in [0, 1]. */
function fadeHex(color, alpha) {
  const a = Math.max(0, Math.min(255, Math.round(alpha * 255)));
  return tint(color, a.toString(16).padStart(2, "0"));
}

/** The card of a run node's open question, under the node: its width, the gap to the node, its padding, the most characters of the question it shows. */
const ASK = { w: 320, gap: 8, pad: 12, text: 180 };
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** What the card says when no click can answer its prompt; "" while one can, and while the next part is read. */
const askNote = (ask, adapter) => (ask.reading || shownOptions(ask, adapter).picks.length ? "" : adapter.askNote(ask));

/** The parts of a node's question with several parts (see withScreen in sessionstate.js); [] for one part. */
const askParts = (ask) => (ask.state === "asks" && !ask.several && ask.parts?.length ? ask.parts : []);

/** The header line of a node's question card: the part on the screen and how many parts, or the header. */
const askTitle = (ask, def) => {
  const parts = askParts(ask);
  if (!parts.length) return ask.header || `${titleOf(def)} asks`;
  if (ask.submit || ask.current >= parts.length) return `Submit · ${parts.filter((p) => p.answered).length} of ${parts.length} answered`;
  return ask.current >= 0 ? `${ask.header || "Part"} · part ${ask.current + 1} of ${parts.length}` : `${titleOf(def)} asks · ${parts.length} parts`;
};

/** How many rows of chips `labels` take in the card, each about `px` per character plus `pad`, with `gap` between. */
const chipRows = (labels, px, pad, gap) => {
  const inner = ASK.w - 2 * ASK.pad - 4;
  let rows = 1, x = 0;
  for (const label of labels) {
    const w = Math.min(inner, pad + px * label.length);
    if (x && x + w > inner) { rows += 1; x = 0; }
    x += w + gap;
  }
  return rows;
};

/**
 * About how tall the card of question `ask` (see nodeAsk) is, in canvas units: the header, the tab row of a question
 * with several parts, the question (at most ASK.text characters) or on the Submit tab each part's answer, the note,
 * and the options and Chat, as shownOptions and `adapter` give them. A run's section grows by what it needs.
 */
export function askHeight(ask, adapter = adapterOf()) {
  const inner = ASK.w - 2 * ASK.pad - 4;
  const { picks, send, rows } = shownOptions(ask, adapter);
  const chips = chipRows([...(rows ? [] : picks.map((p) => p.o.label)), ...(send ? [send.o.label] : []), "Chat"], 6.5, 26, 6);
  const parts = askParts(ask);
  const tabs = parts.length ? 8 + chipRows([...parts.map((p) => `${p.header} ✓`), ...(ask.submitTab === false ? [] : ["Submit"])], 6.5, 20, 4) * 26 : 0;
  if (ask.reading && parts.length) return 4 + 2 * ASK.pad + 18 + tabs + 8 + 18 + 8 + 26;
  const body = ask.submit && parts.length ? parts.length * 21 - 4 : linesOf(cut(String(ask.text ?? ""), ASK.text), 7.2, inner) * 18;
  const note = askNote(ask, adapter);
  return 4 + 2 * ASK.pad + 18 + tabs + 8 + body + (note ? 8 + linesOf(note, 6.6, inner) * 17 : 0) + (rows ? 8 + rowsHeight(picks, inner) : 0) + 8 + chips * 26 + (chips - 1) * 6;
}

/**
 * The height a card of question `ask` keeps, in canvas units: the largest askHeight of each part of the same question
 * seen in `seen` (`{dialog, h}`, which it updates), so the card and its section keep their size from part to part
 * until the question closes. A question with one part, or another question, starts again.
 */
export function steadyHeight(seen, ask, adapter = adapterOf()) {
  const h = askHeight(ask, adapter);
  const dialog = ask.parts?.length ? dialogOf(ask) : null;
  if (!dialog || seen.dialog !== dialog) Object.assign(seen, { dialog, h });
  else seen.h = Math.max(seen.h, h);
  return seen.h;
}

/** The open question of a run's node that the canvas shows as a card: while the node asks and the run is active. */
const openAsk = (run, id) => (ACTIVE.includes(run.status) && run.nodes[id]?.asks && run.nodes[id]?.ask) || null;
/** The hint in the search box, which with `wire` lists only the nodes that take that wire. */
const queryHint = (wire) => (wire ? "Add a node for this wire…" : "Add a node…");
/** The reply of a run's node that waits for your reply (see "report" in run.js), while the run is active; else null. */
const openReply = (run, id) => (ACTIVE.includes(run.status) && run.nodes[id]?.state === "needs" && !run.nodes[id].reply?.closed && run.nodes[id].reply) || null;
/** What a node with an open reply card does, for the card's title and the run's: "waits for your reply", or that Esc stopped it. */
const replyWords = (run, id) => (run.nodes[id].reply?.interrupted ? "was interrupted" : "waits for your reply");
/** The question of a node whose terminal is gone after a restart (`detached` in run.js): its card has a reply field and no options. */
const openDetached = (run, id) => ACTIVE.includes(run.status) && Boolean(run.nodes[id]?.asks && run.nodes[id].detached);
/** Whether the agent of node `id` was lost in a restart and not resumed: it gets a card with the reason and Continue. */
const openLost = (run, id) => ACTIVE.includes(run.status) && run.nodes[id]?.state === "needs" && run.nodes[id].recover?.state === "failed";
/** What the card of a detached question says under it: its options, and why they have no buttons. */
function detachedNote(ask) {
  const options = (ask?.questions?.[0]?.options ?? []).filter((o) => !o.send).map((o) => o.label);
  const last = options.pop();
  return `${last ? `${options.length ? `${options.join(", ")} or ` : ""}${last}. Herdr restarted, so the option buttons are gone.` : "Herdr restarted."} A reply or Chat opens its session again.`;
}
/** About how high the card of an agent that was not resumed is, in canvas units. */
const lostTall = (why) => 4 + 2 * ASK.pad + 18 + 8 + linesOf(sentence(why), 7.2, ASK.w - 2 * ASK.pad - 4) * 18 + 8 + 16 + 8 + 26;

/**
 * The agent's last message as the reply card shows it: one paragraph, at most ASK.text characters. A longer message
 * keeps its end, from a word start, after "…": an agent asks its question last.
 */
export const replyText = (reply) => {
  const raw = String(reply?.text ?? "");
  let text = "";
  // Only the end shows, so only the end is read: a message can have thousands of characters.
  for (let n = 4 * ASK.text; ; n *= 4) {
    text = raw.slice(-n).replace(/\s+/g, " ").trim();
    if (text.length > ASK.text || n >= raw.length) break;
  }
  if (text.length <= ASK.text) return text;
  const end = text.slice(text.length - (ASK.text - 1));
  const word = end.indexOf(" ");
  return `…${word > 0 && word < 30 ? end.slice(word + 1) : end}`;
};

/** The size of the round ✕ in the header of a reply card, which is the height of that header, in canvas units. */
const REPLY_CLOSE = 22;
/**
 * About how tall the card under a node that waits for your reply is, in canvas units: the header, the agent's last
 * message (replyText), the reply field with Send, and the row of Chat and "Ask for the report".
 */
export const replyHeight = (reply) => replyTall(replyText(reply));
/** replyHeight for the message `text` as the card shows it. */
function replyTall(text, note = "") {
  const inner = ASK.w - 2 * ASK.pad - 4;
  const under = note ? 8 + linesOf(note, 6.6, inner) * 17 : 0;
  const body = text ? 8 + Math.max(1, Math.ceil((text.length * 7.2) / inner)) * 18 : 0;
  return 4 + 2 * ASK.pad + REPLY_CLOSE + body + under + 8 + 28 + 8 + 26;
}
const NARROW = 640;
/** The most height of the row with the notes over the canvas, and how long "Saved." stays in it. */
const NOTES_MAX = 96, SAVED_MS = 4000;
/** Herdr's zoom, by which window pixels are larger than the pixels the mod draws with; 1 when it is no positive number. */
function herdrZoom() {
  const z = Number(settings()?.zoom);
  return Number.isFinite(z) && z > 0 ? z : 1;
}
/** The height a run's section grows by for the card under a node that stopped on an API error, in canvas units. */
const STOP_CARD_H = 112;
/** Whether node `id` of an active run stopped on an API error and needs you: it gets a card under it. */
const stoppedAt = (run, id) => ACTIVE.includes(run.status) && run.nodes[id]?.state === "needs" && isStop(run.nodes[id]?.agent);
const stoppedNodes = (run) => run.flow.nodes.filter((d) => stoppedAt(run, d.id));
/** How far outside the canvas's view, in screen pixels, a run's section is still drawn: a card can be taller than its estimate. */
const VIEW_PAD = 96;
/** The height of a pull request's line in a run's section, and the room under the last one, in canvas units. */
const PR_LINE = { h: 22, end: 6 };
/** How much a run's pull requests move its nodes down: 0 for none. */
const prRoom = (item) => (item.prs.length ? item.prs.length * PR_LINE.h + PR_LINE.end : 0);
/** The columns of a run's pull request lines: as wide as the longest status and repo of the run, up to a limit. */
const prCols = (rows, word, ref) => {
  const wide = (text, at) => Math.round(Math.min(at.max, Math.max(at.min, text * 6.4 + 14)));
  return { word: wide(Math.max(...rows.map((r) => r.word.length + 2)), word), ref: wide(Math.max(...rows.map((r) => r.ref.length)), ref) };
};
const MENU_RANK = { needs: 0, running: 1 };
/** How many runs there are, need you, and run now. */
export const runCounts = (runs) => ({ all: runs.length, needs: runs.filter((r) => r.status === "needs").length, running: runs.filter((r) => r.status === "running").length });
/**
 * The runs menu's rows, each {key, h, run} or {key, h, pr, cols}: the active runs first, each group newest first, and
 * under a done or stopped run its pull requests, as the canvas shows those of an active one.
 */
function menuRows(items) {
  const rows = [];
  for (const { run, active, prs } of [...items].sort((a, b) => (MENU_RANK[a.status] ?? 2) - (MENU_RANK[b.status] ?? 2) || b.number - a.number)) {
    rows.push({ key: `run-${run.id}`, h: 48, run });
    if (active || !prs.length) continue;
    const cols = prCols(prs, { min: 104, max: 130 }, { min: 88, max: 140 });
    prs.forEach((pr, i) => rows.push({ key: `pr-${run.id}-${pr.key}`, h: i === prs.length - 1 ? 28 : 22, pr, cols }));
  }
  return rows;
}
/** The local time of a moment, "10:42". */
const clockOf = (ms) => {
  const d = new Date(ms);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const PICKER_W = 320;
/** A folder with the home folder as "~". */
const shortPath = (p) => tildeOf(p, home());
const FRAME_INK = { blue: "#6ea8fe", amber: "#e5b440", green: "#3fae6a", red: "#f0787c", purple: "#b392f0", teal: "#2fb5a0" };

export class Editor {
  constructor({ dir, nodesDir, examples, canvas = null, onRun, runsDir = "", pilot = () => null, runner = () => null, prs = () => null, runsLoaded = () => true, route = async () => {}, sharePilot = () => {} }) {
    this.runsDir = runsDir;
    this.pinned = new Set();
    /** gitPlace's answer for each canvas folder checked, undefined while it checks; and the folder the canvas has now. */
    this.gitPlaces = new Map();
    this.gitFolder = undefined;
    this.canvasSlug = canvas;
    this.side = { runs: new Map() };
    /** The runner now, or null; what the canvas shows of its runs is in `index` (see prepare) and `placed` (see layout). */
    this.runner = runner;
    /** The pull requests of the runs (see prcache.js), or null. */
    this.prs = prs;
    this.index = { runner: undefined, version: undefined, prs: undefined, all: [], items: new Map(), last: new Map(), requests: new Map(), counts: runCounts([]), menu: [], resumes: null };
    this.placed = null;
    this.runsLoaded = runsLoaded;
    this.route = route;
    /** Shares the pilot's state with the other mods at once (shareCanvas in main.js). */
    this.sharePilot = sharePilot;
    this.missing = false;
    this.dir = dir;
    this.nodesDir = nodesDir;
    this.examples = examples;
    this.onRun = onRun;
    this.list = [];
    this.presets = [];
    this.slug = null;
    this.source = "yours";
    this.saved = "";
    /** The canvas file's text as this tab last read or wrote it, null for no file: a write replaces only this text. */
    this.disk = null;
    /** Why the canvas file cannot be read as a canvas (see fileProblem), or "": then no Save writes over it. */
    this.broken = "";
    this.history = new History(blank());
    this.live = null;
    this.sel = null;
    this.picked = new Set();
    this.pan = { x: 20, y: 20 };
    this.zoom = 1;
    this.size = { width: 800, height: 600 };
    /** The height of the note row and the grid together, in window pixels, or 0 before Herdr reports it. */
    this.areaHeight = 0;
    this.hover = null;
    this.drag = null;
    this.picker = null;
    this.menu = null;
    this.laneMenu = null;
    this.flash = "";
    this.fields = {};
    this.typed = new Set();
    this.confirmLeave = null;
    /** How many Saves are under way, with the deletes of their runs (see saveAndSay). */
    this.saves = 0;
    this.pilot = new PilotView({ editor: this, session: pilot });
    /** Delete workflow: its question, and the runs that Save deletes (see deleteflow.js). */
    this.deletes = new WorkflowDelete(this);
    /** The question of a write that found another version of the canvas file (see conflict.js). */
    this.conflict = new FileConflict(this);
    /** The reply field of each card of a node that waits for your reply, by "<run>/<node>" (see syncReplies). */
    this.replies = new Map();
    /** The message each of those cards shows, and the text typed as its reply, by the same key: a released field gets it back. */
    this.replyTo = new Map();
    this.drafts = new Map();
    /** The height each run node's question card keeps from part to part (see steadyHeight), by "<run>/<node>". */
    this.askTall = new Map();
    /** The nodes whose Try again is under way, by "<run>/<node>". */
    this.retrying = new Set();
    this.bind();
  }

  /**
   * The flow the canvas draws and the pointer acts on: the saved one, or the one being dragged, with the nodes under
   * an open workflow box moved down by the room its runs take. The file keeps the places without that move.
   */
  get flow() { return this.layout().flow; }

  /** The runner's runs, newest first, as prepare() last read them. */
  runs() { return this.index.all; }

  /** The runs of this canvas, newest first, as prepare() last read them. */
  canvasRuns() { return [...this.index.items.values()].map((x) => x.run); }

  /**
   * Reads the runs for the canvas when the runner, its version or that of the pull requests is a new one, each run of this
   * canvas once with the rows of its pull requests, and places their sections; true when it read them. A draw reads only what this keeps, so its work does not grow with the runs
   * out of the view. Not for render: the view's pass calls it, and each action that looks a run up or changes one.
   */
  prepare() {
    const runner = this.runner() ?? null, version = runner?.version, cache = this.prs(), prs = cache?.version;
    if (runner === this.index.runner && version === this.index.version && prs === this.index.prs) return false;
    const all = runner?.list() ?? [], items = new Map(), last = new Map(), requests = new Map();
    for (const run of all) {
      if (run.canvas !== this.canvasSlug) continue;
      const item = this.readRun(run);
      items.set(item.id, item);
      for (const id of item.nodes) if (!last.has(id)) last.set(id, item.run);
      for (const id of item.requests) {
        if (!requests.has(id)) requests.set(id, []);
        requests.get(id).push(item);
      }
    }
    for (const list of requests.values()) list.sort((a, b) => b.number - a.number);
    for (const [key, { run, node }] of this.askTall) if (!items.get(run)?.asks.has(node)) this.askTall.delete(key);
    const mine = [...items.values()], rows = cache?.rows(mine.map((x) => x.run), all);
    for (const item of mine) {
      item.prs = rows?.get(item.id) ?? [];
      if (item.prs.length) item.prCols = prCols(item.prs, { min: 112, max: 190 }, { min: 104, max: 240 });
    }
    this.index = { runner, version, prs, all, items, last, requests, counts: runCounts(mine), menu: menuRows(mine), resumes: resumeSummary(mine.map((x) => x.run)) };
    this.layout();
    return true;
  }

  /**
   * What the canvas needs of `run`: its nodes and Requests, the nodes that need you, and the cards under them. `asks`
   * has each open question with the height its card keeps (see steadyHeight), and `stops` the nodes that stopped on an
   * API error. `replies` has each message that waits for your reply, in full and cut for its card, with `report` when
   * the card shows "Ask for the report": Esc stopped the agent, or the message has text and asks nothing. A question
   * whose terminal is gone after a restart is in `replies` too, with `title` and `note`. `lost` has the reason of each
   * agent that was not resumed.
   */
  readRun(run) {
    const { id, number, status, flow, nodes } = run, active = ACTIVE.includes(status);
    const item = { run, id, number, status, active, flow, nodes: [], requests: [], needs: new Set(), asks: new Map(), replies: new Map(), lost: new Map(), stops: new Set(), prs: [], box: null };
    for (const def of flow.nodes) {
      const n = nodes[def.id];
      if (def.kind === "request") item.requests.push(def.id);
      if (!n) continue;
      item.nodes.push(def.id);
      if (!active) continue;
      if (waitsAt(def, n)) item.needs.add(def.id);
      if (openLost(run, def.id)) {
        item.lost.set(def.id, { why: n.recover.why, h: lostTall(n.recover.why) });
      } else if (openDetached(run, def.id)) {
        const full = String(n.ask?.text ?? "").trim(), text = replyText({ text: full }), note = detachedNote(n.ask);
        item.replies.set(def.id, { def, message: n.ask?.id ?? "detached", raw: full, full, text, note, title: n.ask ? askTitle(n.ask, def) : `${titleOf(def)} asks`, h: replyTall(text, note), report: false });
      } else if (n.asks && n.ask) {
        const key = `${id}/${def.id}`, adapter = adapterOf(def.runtime);
        if (!this.askTall.has(key)) this.askTall.set(key, { run: id, node: def.id, dialog: null, h: 0 });
        item.asks.set(def.id, { ask: n.ask, h: steadyHeight(this.askTall.get(key), n.ask, adapter) });
      } else if (openReply(run, def.id)) {
        const raw = String(n.reply.text ?? ""), was = this.index.items.get(id)?.replies.get(def.id);
        const full = was?.raw === raw ? was.full : raw.trim(), text = was?.raw === raw ? was.text : replyText({ text: full });
        item.replies.set(def.id, { def, message: n.reply.id ?? raw, raw, full, text, h: replyTall(text), report: Boolean(n.reply.interrupted) || (Boolean(full) && !n.reply.asks) });
      }
      if (n.state === "needs" && isStop(n.agent)) item.stops.add(def.id);
    }
    return item;
  }

  /**
   * Where everything on the canvas is, for the runs that prepare() read (see measure). Kept until the flow, the runs, the
   * open boxes, the done runs you opened or the pilot's draft change; the actions that change them call it, so that a
   * draw finds it ready.
   */
  layout() {
    const f = this.live ?? this.history.now, draft = this.pilot.drafting;
    const key = JSON.stringify([draft, [...(this.openFlows ?? [])], [...this.pinned]]);
    const was = this.placed;
    if (was && was.saved === f && was.index === this.index && was.key === key) return was;
    this.placed = { ...this.measure(f, draft), saved: f, index: this.index, key };
    return this.placed;
  }

  /**
   * The places in flow `f`, all in canvas units: `flow` with the nodes under an open box moved down by the room its runs
   * take, and in `flows` each workflow with its active runs and those you opened, newest first, its box and, while the
   * box is open, a section for each run. `sections` has the sections by run id, and `states` the state each recipe node
   * shows while its box is closed. While a draft of the pilot shows, no box is open.
   */
  measure(f, draft) {
    const flows = workflowsOf(f).map((w) => ({ w, runs: (this.index.requests.get(w.request) ?? []).filter((x) => x.active || this.pinned.has(x.id)), open: false, extra: 0, sections: [] }));
    for (const o of flows) {
      if (draft || !o.runs.length || !this.openFlows?.has(o.w.request)) continue;
      const part = this.partOf(f, o.w), { top, bottom } = this.extent(part.nodes, part.wires);
      const step = bottom - top + LANE.pad * 2 + LANE.title;
      Object.assign(o, { open: true, bottom });
      for (const item of o.runs) {
        const h = step + prRoom(item) + this.sectionGrow(item, step);
        o.sections.push({ item, run: item.run, below: o.extra, h });
        o.extra += h;
      }
    }
    const open = flows.filter((o) => o.open);
    const flow = open.length ? { ...f, nodes: f.nodes.map((n) => { const d = this.shiftOf(n, open); return d ? { ...n, y: n.y + d } : n; }) } : f;
    const sections = new Map();
    for (const o of flows) {
      const part = this.partOf(flow, o.w), boxes = part.nodes.map(nodeBox), left = Math.min(...boxes.map((b) => b.x));
      const bottom = this.extent(part.nodes, part.wires).bottom + LANE.pad + LANE.title;
      Object.assign(o, { x: left - LANE.pad, r: Math.max(...boxes.map((b) => b.x + b.w)) + LANE.pad, top: laneTop(flow, o.w.nodes), recipe: bottom });
      o.needs = o.runs.filter((x) => x.status === "needs").length;
      o.running = o.runs.filter((x) => x.status === "running").length;
      for (const s of o.sections) {
        const box = this.boxOf(s.item), top = bottom + s.below;
        Object.assign(s, { x: o.x, r: o.r, top, dx: left - box.x, dy: top + LANE.title + prRoom(s.item) + LANE.pad - box.y });
        sections.set(s.item.id, s);
      }
    }
    const states = new Map(), needsYou = (run, id) => this.index.items.get(run.id).needs.has(id);
    for (const n of f.nodes) {
      if (open.some((o) => o.w.nodes.includes(n.id))) { states.set(n.id, { open: true }); continue; }
      const o = flows.find((x) => x.w.nodes.includes(n.id));
      states.set(n.id, { open: false, state: collapsedNodeState(n, o ? o.runs.map((x) => x.run) : [], this.lastRunOf(n.id), needsYou) });
    }
    return { flow, flows, sections, states };
  }

  /**
   * The left and the top edge of a run's own nodes in their saved places, and in `need` how far under that top the
   * lowest card under its nodes ends, 0 for no card.
   */
  boxOf(item) {
    if (item.box) return item.box;
    const boxes = item.flow.nodes.map(nodeBox), y = Math.min(...boxes.map((b) => b.y));
    let need = 0;
    item.flow.nodes.forEach((d, i) => {
      const card = item.asks.get(d.id) ?? item.replies.get(d.id) ?? item.lost.get(d.id);
      if (card) need = Math.max(need, boxes[i].y - y + boxes[i].h + ASK.gap + card.h);
    });
    item.box = { x: Math.min(...boxes.map((b) => b.x)), y, need };
    return item.box;
  }

  /** The section of run `id` while its workflow's box is open: its run, edges, top and height in canvas units; else null. */
  sectionOf(id) { return this.layout().sections.get(String(id)) ?? null; }

  /** Whether any part of section `s` shows in the canvas's view, or is VIEW_PAD from it. */
  inView(s) {
    const a = this.toScreen({ x: s.x, y: s.top }), b = this.toScreen({ x: s.r, y: s.top + s.h }), { width, height } = this.size;
    return b.x > -VIEW_PAD && b.y > -VIEW_PAD && a.x < width + VIEW_PAD && a.y < height + VIEW_PAD;
  }

  /** Does `x` through the runner (see `route`), then reads the runs again, so that the draw after it shows the change. */
  async act(x) {
    try {
      return await this.route(x);
    } finally {
      this.prepare();
    }
  }

  /**
   * Opens run `id` in its workflow's box, as the runs menu and another mod's sidebar ask: the box shows its runs, a done or stopped
   * run stays as a section until you close it, the canvas scrolls to the run's section, and the section's border traces
   * once for a moment. With `node`, as a notification asks, the canvas also moves until that node and the card under it
   * are in view, and the node lights up. While a draft of the pilot shows, the runs show once you keep or discard it.
   */
  focusRun(id, cx = null, node = null) {
    this.prepare();
    const item = this.index.items.get(String(id)), request = item?.requests[0];
    if (!item || !request) return;
    const { run } = item;
    if (!item.active) this.pinned.add(item.id);
    this.openFlows ??= new Set();
    this.openFlows.add(request);
    const now = Date.now();
    const target = node && item.nodes.includes(node) ? node : null;
    this.highlight = { runs: new Set([item.id]), node: target, tone: target && item.needs.has(target) ? "blocked" : "accent", started: now, until: now + HIGHLIGHT_MS };
    if (node && this.pilot.drafting) this.flash = `Run #${run.number} shows here when you keep or discard the pilot's draft.`;
    const s = this.sectionOf(item.id);
    if (s) {
      this.autoFit = false;
      this.pan = { ...this.pan, y: 90 / this.zoom - s.top };
      if (target) this.reveal(this.targetBox(s, target));
    }
    this.animateHighlight(cx);
  }

  /** Whether the canvas has its file and its size, so that a pan now stays: the first fit is done. */
  get ready() { return Boolean(this.slug && this.sized && !this.needFit); }

  /** The part of the canvas that no bar covers, in screen pixels: under the top bar and over the prompt box. */
  clearView() {
    const { width, height } = this.size;
    return { left: 16, top: 60, right: width - 16, bottom: height - this.pilot.boxHeight() - 30 };
  }

  /**
   * Pans, with no zoom, the least that brings `box` `{x, y, w, h}` in canvas units into the clear view. A box larger
   * than the view shows its top left corner.
   */
  reveal(box) {
    const v = this.clearView(), z = this.zoom, s = this.toScreen(box);
    const move = (at, size, low, high) => (at < low || size > high - low ? low - at : Math.min(0, high - at - size));
    this.pan = { x: this.pan.x + move(s.x, box.w * z, v.left, v.right) / z, y: this.pan.y + move(s.y, box.h * z, v.top, v.bottom) / z };
  }

  /** The box around node `id` of section `s` and the card under it, where runSection draws them, in canvas units. */
  targetBox(s, id) {
    const { item, r } = s, n = nodeBox(item.flow.nodes.find((d) => d.id === id));
    const b = { ...n, x: n.x + s.dx, y: n.y + s.dy };
    const card = item.asks.get(id) ?? item.replies.get(id) ?? item.lost.get(id), stop = !card && item.stops.has(id);
    if (!card && !stop) return b;
    const w2 = stop ? Math.max(b.w, 320) : ASK.w, h2 = stop ? STOP_CARD_H : card.h;
    const x = stop ? b.x : Math.min(b.x, r - 8 - 10 - ASK.w);
    return { x, y: b.y, w: Math.max(b.x + b.w, x + w2) - x, h: b.h + ASK.gap + h2 };
  }

  /**
   * Opens the runs of a collapsed workflow when one of its recipe nodes is clicked. If one or more active runs need
   * attention on `id`, highlights every matching run section (and that node) with a short 1.2 s border sweep;
   * otherwise opens all runs with no highlight.
   */
  openRunsForNode(id, cx = null) {
    if (this.pilot.drafting) return false;
    this.prepare();
    const o = this.layout().flows.find((x) => x.w.nodes.includes(id));
    if (!o?.runs.length || this.openFlows?.has(o.w.request)) return false;
    this.openFlows ??= new Set();
    this.openFlows.add(o.w.request);
    this.autoFit = false;
    const matches = o.runs.filter((x) => x.needs.has(id));
    const s = this.sectionOf(matches[0]?.id);
    if (matches.length) {
      const now = Date.now();
      this.highlight = { runs: new Set(matches.map((x) => x.id)), node: id, tone: "blocked", started: now, until: now + HIGHLIGHT_MS };
      if (s) {
        const screenY = this.toScreen({ x: 0, y: s.top }).y;
        if (screenY < 60 || screenY > (this.size?.height ?? 600) - 160) this.pan = { ...this.pan, y: 90 / this.zoom - s.top };
      }
      this.animateHighlight(cx);
    } else {
      this.highlight = null;
    }
    return true;
  }

  /** Drives the short single-lap border highlight animation and stops automatically when `until` passes. */
  animateHighlight(cx) {
    if (!cx?.spawn || !this.highlight) return;
    const gen = (this.highlightGen = (this.highlightGen ?? 0) + 1);
    const until = this.highlight.until;
    cx.spawn(async (cx) => {
      while (this.highlightGen === gen && Date.now() < until) {
        if (!cx.sleep) break;
        await cx.sleep(33);
        if (this.highlightGen !== gen) return;
        cx.notify();
      }
      if (this.highlightGen === gen) {
        this.highlight = null;
        cx.notify();
      }
    });
  }

  /** The top and the bottom of `nodes` and of the curves of `wires` between them, in canvas units. */
  extent(nodes, wires) {
    const boxes = nodes.map(nodeBox);
    let bottom = Math.max(...boxes.map((b) => b.y + b.h));
    const f = { nodes, wires };
    for (const wire of wires) {
      const e = wireEnds(f, wire);
      if (e) for (const p of along(curve(e.a, e.b), 12)) bottom = Math.max(bottom, p.y + 14);
    }
    return { top: Math.min(...boxes.map((b) => b.y)), bottom };
  }

  /** The nodes and wires of workflow `w` in `f`. */
  partOf(f, w) {
    return { nodes: f.nodes.filter((n) => w.nodes.includes(n.id)), wires: w.wires.map((i) => f.wires[i]).filter(Boolean) };
  }

  /** How far node `n` moves down on screen: the room of each open box in `open` (see measure) whose nodes end above it, but not its own. */
  shiftOf(n, open) {
    let d = 0;
    for (const o of open) if (!o.w.nodes.includes(n.id) && n.y >= o.bottom) d += o.extra;
    return d;
  }

  /** Shows or hides the runs of the workflow that starts at Request `request` inside its box. */
  toggleRuns(request) {
    this.prepare();
    this.openFlows ??= new Set();
    if (this.openFlows.has(request)) this.openFlows.delete(request);
    else this.openFlows.add(request);
    this.layout();
  }
  /** The open spaces on this computer. */
  /** The open spaces on this machine, each with the folder it works in (see spaceDir). */
  get spaces() {
    const all = panes() ?? [];
    return (spaces() ?? []).filter((x) => !x.machine).map((x) => ({ ...x, folder: spaceDir(x, all, home()) }));
  }
  /** The space that shows now. */
  get here() { return this.spaces.find((x) => x.active) ?? null; }
  get locked() { return this.pilot.busy; }
  /**
   * Whether the canvas has edits that are not saved. Kept for the flow and the saved text it was made from: each edit
   * makes a new flow object, so a draw with no edit serializes nothing.
   */
  get dirty() {
    const f = this.history.now;
    if (this.dirtyMemo?.flow !== f || this.dirtyMemo.saved !== this.saved) this.dirtyMemo = { flow: f, saved: this.saved, value: serialize(f) !== this.saved };
    return this.dirtyMemo.value;
  }

  /** check() of the canvas, kept for the flow it was made from; places do not count in a check, so a drag reuses it. */
  problems() {
    const f = this.history.now;
    if (this.checked?.flow !== f) this.checked = { flow: f, list: check(f) };
    return this.checked.list;
  }

  // ---- files --------------------------------------------------------------------------------------------------------

  /** Whether this tab still waits for its canvas file: no file is open and there is no edit that an open would lose. */
  get waiting() { return !this.slug && !this.history.past.length; }

  /**
   * Reads the canvases and Your nodes, and opens this tab's canvas the first time. `on` waits for each call (see
   * queue.js): a load that newer work replaced changes nothing more.
   */
  async load(on = plain) {
    const out = [];
    for (const [dir, source] of [[this.dir, "yours"], [this.examples, "example"]]) {
      for (const name of (await on(listDir(dir))).filter((n) => n.endsWith(".json")).sort()) {
        const slug = name.slice(0, -5);
        if (out.some((w) => w.slug === slug)) continue;
        const { flow } = parse((await on(readText(`${dir}/${name}`))) ?? "");
        out.push({ slug, source, dir, name: flow?.name || slug, space: source === "yours" ? flow?.space ?? null : null });
      }
    }
    this.list = out;
    await this.loadPresets(on);
    if (!this.waiting || !this.canvasSlug) return;
    const mine = this.list.find((w) => w.slug === this.canvasSlug && w.source === "yours");
    if (mine) await this.open(mine, on, () => this.waiting);
    else this.missing = true;
  }

  async loadPresets(on = plain) {
    const out = [];
    for (const name of (await on(listDir(this.nodesDir))).filter((n) => n.endsWith(".json")).sort()) {
      try {
        const p = JSON.parse((await on(readText(`${this.nodesDir}/${name}`))) ?? "");
        if (p?.name && TEMPLATES[p.template]) out.push({ ...p, file: name });
      } catch (e) {
        if (e === GONE) throw e;
      }
    }
    this.presets = out;
  }

  async savePreset(preset) {
    const file = `${slugOf(preset.name, "workflow")}.json`;
    const { file: _, ...body } = preset;
    await writeText(`${this.nodesDir}/${file}`, `${JSON.stringify(body, null, 2)}\n`);
    await this.loadPresets();
    this.flash = `Saved "${preset.name}" to Your nodes.`;
  }

  /** Opens the canvas file of `item` in place of what shows; nothing when `wanted()` is false once the file is read. */
  async open(item, on = plain, wanted = () => true) {
    const text = await on(readText(`${item.dir}/${item.slug}.json`));
    if (wanted()) this.show(item, text);
  }

  /** Shows `text`, the canvas file of `item`, with no edits and no Undo history; null when the file is gone. */
  show(item, text) {
    this.missing = text === null;
    if (this.missing) return;
    this.slug = item.slug;
    this.source = item.source;
    this.broken = fileProblem(text);
    this.disk = text;
    this.history = new History(parse(text).flow ?? blank(item.name));
    this.saved = serialize(this.history.now);
    this.sel = null;
    this.picked = new Set();
    this.flash = this.broken ? this.brokenWords() : "";
    this.needFit = true;
    this.autoFit = true;
    this.bind();
  }

  /** What the note row and a refused Save say about a canvas file that cannot be read as a canvas; `start` as the pilot's settings say it. */
  brokenWords(why = this.broken, start = "Save is off") { return `${start}: ${this.slug}.json cannot be read as a canvas, because ${why}. The file stays as it is.`; }

  /** A new, empty workflow in `space` `{name, folder}`, else in the space that shows now. */
  newFlow(space = undefined) {
    const at = space === undefined ? this.here : space;
    this.slug = null;
    this.source = "yours";
    this.disk = null;
    this.broken = "";
    this.history = new History({ ...blank(), ...(at ? { space: { name: at.name, folder: at.folder ?? "" } } : {}) });
    this.saved = serialize(this.history.now);
    this.sel = null;
    this.picked = new Set();
    this.needFit = true;
    this.autoFit = true;
    this.bind();
  }

  /** The path of this tab's canvas file. */
  get path() { return `${this.dir}/${this.slug}.json`; }

  /**
   * Whether this tab's canvas file still is `expected`, the version that Save may replace, or already has the edits of
   * this tab. When it does not, this asks what to do (see conflict.js), or throws when the file is no canvas.
   */
  async unchanged(expected) {
    const now = await readText(this.path).catch((e) => { throw new Error(`Not saved: ${this.slug}.json could not be read: ${e.message}`); });
    if (!this.broken && (now === expected || now === serialize(this.history.now))) return true;
    this.conflict.ask(now);
    return false;
  }

  /**
   * Writes the canvas to its file, then deletes the runs of each workflow you deleted since the last Save, one at a
   * time. It replaces only the version of the file that this tab read, or `over` `{text}`, the version the person said
   * to replace (null for none). Before the write it checks that version, those runs and their worktrees again. Returns
   * what to say after it: "" when it asked and wrote nothing, or when another Save is under way.
   */
  async save(cx = null, over = null) {
    if (this.saving || this.conflict.open) return "";
    this.saving = true;
    let runs;
    try {
      const own = this.source === "yours" && Boolean(this.slug);
      const expected = !own ? null : over ? over.text : this.disk;
      if (own && !(await this.unchanged(expected))) return "";
      if (this.broken) throw new Error(this.brokenWords());
      await this.pilot.beforeSave();
      let flow, found;
      do {
        flow = this.history.now;
        found = await this.deletes.recheck(cx, over);
        if (!found) return "";
      } while (this.history.now !== flow);
      const slug = own ? this.slug : slugOf(flow.name, "workflow");
      const taken = () => new Error(`You have a workflow file called ${slug}.json. Give this one another name.`);
      if (!own && this.list.some((w) => w.slug === slug && w.source === "yours")) throw taken();
      const text = serialize(flow);
      const { wrote, now } = await writeOver(`${this.dir}/${slug}.json`, text, expected).catch((e) => { throw new Error(`Not saved: ${e.message}`); });
      if (!wrote) {
        if (!own) throw taken();
        this.conflict.ask(now);
        return "";
      }
      const before = over?.text ?? this.saved;
      const was = before ? parse(before).flow?.name : null;
      Object.assign(this, { slug, source: "yours", saved: text, disk: text });
      const tab = was && was !== flow.name ? canvasTab(this.spaces, { ...flow, name: was }) : null;
      if (tab) command("tab.rename", { id: tab.id, name: flow.name });
      await this.load();
      runs = this.deletes.take(found);
    } finally {
      this.saving = false;
    }
    if (!runs.length) return "Saved.";
    this.flash = `Saved. Deleting run${runs.length === 1 ? "" : "s"} ${runs.map((x) => `#${x.run.number}`).join(", ")}…`;
    cx?.notify?.();
    return ["Saved.", ...(await this.deletes.send(runs))].join(" ");
  }

  /**
   * Saves, and shows what save() says or why it failed, also on the bar of a draft's review; `over` as in save(). `saves`
   * counts the calls until their runs are deleted, so that the review waits for them. Only a text from save() says that
   * the canvas is saved: with none it asked, and the review stays as it is. A call while another one is under way, or
   * while a question about the file is open, does nothing.
   */
  async saveAndSay(cx, over = null) {
    if (this.saving || this.saves || this.conflict.open) return;
    this.saves += 1;
    this.flash = "";
    cx?.notify?.();
    try {
      this.flash = await this.save(cx, over);
      this.clearSaved(cx);
      if (this.flash) await this.pilot.afterSave(this.flash, this.deletes.unsent > 0);
    } catch (err) {
      this.say(err.message, true);
    } finally {
      this.saves -= 1;
    }
  }

  /** Takes the message "Saved." away SAVED_MS after this Save, unless a newer Save or message took its place. */
  clearSaved(cx) {
    const mine = this.savedMark = {};
    if (this.flash !== "Saved.") return;
    cx?.spawn?.(async (cx) => {
      await cx.sleep(SAVED_MS);
      if (this.savedMark !== mine || this.flash !== "Saved.") return;
      this.flash = "";
      cx.notify();
    });
  }

  /** Shows `text` in the canvas's note row, and in a draft's review, which hides that row, on the review bar. */
  say(text, bad = false) {
    this.flash = text;
    if (this.pilot.phase === "review") this.pilot.reviewNote = { text, bad };
  }

  /** Makes `flow` the canvas as one edit; `deletes` are the workflow deletes that wait for Save after it, when they change. */
  edit(flow, deletes) {
    this.history.push(flow, deletes);
    this.live = null;
    this.layout();
  }

  /**
   * Puts the canvas back as it was saved, with no workflow delete that waits for Save, as one edit: an Undo brings the
   * edits back. A step by step Undo cannot always get there: a Save keeps the steps before it, and only 100 are kept.
   */
  restoreSaved() {
    const { flow } = parse(this.saved);
    if (!flow) throw new Error("the saved canvas could not be read");
    this.edit(flow, []);
    this.bind();
  }

  /** Takes the last edit back, or with `again` does the last one taken back once more. */
  undo(again = false) {
    if (again) this.history.redo();
    else this.history.undo();
    this.layout();
  }

  // ---- fields bound to the selection ------------------------------------------------------------------------------

  /**
   * Fills the text fields with the workflow's values; typing edits the workflow. The fields are made once, the first
   * time, because a text state lives until it is released: one per selection would leak. One that Herdr released is
   * made again.
   */
  bind() {
    const f = this.history.now;
    const make = (key, placeholder, read, apply) => {
      if (this.fields[key] && !isDead(this.fields[key])) return;
      const s = InputState.new({ placeholder });
      s.on("change", (_e, cx) => {
        const text = this.fields[key] === s ? textIn(s, null) : null, now = read(this.history.now) ?? "";
        if (text === null || text === now) return;
        if (this.nameLocked) setText(s, now);
        else apply(text);
        cx.notify();
      });
      this.fields[key] = s;
    };
    make("name", "Workflow name", (x) => x.name, (v) => this.edit({ ...this.history.now, name: v }));
    make("description", "What it is for", (x) => x.description, (v) => this.edit({ ...this.history.now, description: v }));
    for (const [key, value] of [["name", f.name], ["description", f.description]]) {
      if (this.fields[key].value() !== (value ?? "")) this.fields[key].set_value(value ?? "");
    }
  }

  /** Whether the canvas name takes no typing: a draft shows, also while the pilot still works, and Keep needs a canvas with no new edits. */
  get nameLocked() { return this.pilot.phase === "review" || this.pilot.drafting; }

  /**
   * Frees the canvas's text states, when its view goes: the name and description fields, the search box, the frame name,
   * the reply fields and the pilot's boxes.
   */
  release() {
    this.pilot.release();
    for (const st of [...Object.values(this.fields), this.lastQuery, this.lastTitle, ...this.replies.values()]) st?.release();
    this.typed.clear();
    for (const kept of [this.replies, this.replyTo, this.drafts]) kept.clear();
    this.fields = {};
    this.lastQuery = this.lastTitle = null;
  }

  /** Keeps text state `st` in `typed` while it has focus, so key() leaves its keys to the field. */
  watchFocus(st) {
    st.on("focus", () => { this.typed.add(st); });
    st.on("blur", () => { this.typed.delete(st); });
    return st;
  }

  /** Releases text state `st` and takes it out of `typed`: Herdr may send no blur for a field that goes. */
  drop(st) {
    if (!st) return;
    this.typed.delete(st);
    st.release();
  }

  /**
   * True while a text field takes the keys: the pilot's prompt box, or a field on the canvas that has focus and still
   * shows (a reply field, the search box while it is open, the frame name while its menu is open).
   */
  typing() {
    if (this.pilot.typing) return true;
    for (const st of this.typed) {
      if (st === this.picker?.query || st === this.frameMenu?.title || [...this.replies.values()].includes(st)) return true;
    }
    return false;
  }

  /**
   * Gives the keys back to the canvas, after a press that stops the canvas's own focus call or a popup that closes with
   * its focused field. The focused canvas field gets a blur from Herdr and leaves `typed`.
   */
  focusCanvas() {
    this.keys?.focus?.();
  }

  /**
   * focusCanvas() from a task, for work that starts from render, where Herdr refuses a focus() call. A canvas text field
   * that has focus when the task runs, such as one clicked after a dialog closed, keeps the keys.
   */
  focusLater(cx) {
    cx?.spawn?.(async (cx) => {
      await cx.sleep?.(0);
      if (!this.typing()) this.focusCanvas();
    });
  }

  /** Keeps a press on a canvas element from the canvas, and gives the keys to the canvas, as a press on the canvas does. */
  grab(cx) {
    cx.stop_propagation();
    this.focusCanvas();
  }

  select(sel) {
    this.sel = sel;
    this.bind();
  }



  /** The selected nodes: the picked ones when there are several, else the one selected node. */
  selectedIds() {
    const live = new Set(this.history.now.nodes.map((n) => n.id));
    if (this.picked.size) return [...this.picked].filter((id) => live.has(id));
    return this.sel?.node && live.has(this.sel.node) ? [this.sel.node] : [];
  }

  /** Selects these nodes: one shows in the node panel, several show the selection bar. */
  selectNodes(ids) {
    const list = [...new Set(ids)];
    this.frameSel = null;
    this.picked = list.length > 1 ? new Set(list) : new Set();
    this.select(list.length === 1 ? { node: list[0] } : null);
  }

  // ---- pointer ----------------------------------------------------------------------------------------------------

  /**
   * The canvas's size in the pixels the mod draws with. Herdr reports it in window pixels, which `set size` keeps as
   * they are: each read divides them by Herdr's zoom of that moment, because a new zoom can come with no size event.
   */
  get size() {
    const z = herdrZoom();
    return { width: this.windowSize.width / z, height: this.windowSize.height / z };
  }

  set size(size) { this.windowSize = size; }

  /**
   * A pointer event's place in the canvas, in the pixels the mod draws with. A press on a node or a port reports
   * positions against that element, so every event is placed from its window position and the canvas's corner, which the
   * canvas's own events carry in `bounds`. Both are window pixels.
   */
  local(e) {
    const z = herdrZoom();
    const o = this.origin ?? { x: 0, y: 0 };
    return { x: (e.position.x - o.x) / z, y: (e.position.y - o.y) / z };
  }

  /** Keeps the canvas's corner in window pixels, from an event the canvas itself got. */
  place(e) {
    if (e.bounds) this.origin = { x: e.bounds.x, y: e.bounds.y };
  }

  toWorld(p) { return { x: p.x / this.zoom - this.pan.x, y: p.y / this.zoom - this.pan.y }; }
  toScreen(p) { return { x: (p.x + this.pan.x) * this.zoom, y: (p.y + this.pan.y) * this.zoom }; }

  closePopups() {
    const open = Boolean(this.picker || this.menu || this.frameMenu || this.laneMenu);
    this.picker = null;
    this.menu = null;
    this.laneMenu = null;
    this.frameMenu = null;
    return open;
  }

  // ---- frames -----------------------------------------------------------------------------------------------------

  /** Puts a frame around the selected nodes. */
  groupPicked() {
    const ids = this.selectedIds();
    if (!ids.length) return;
    const out = groupNodes(this.history.now, ids);
    this.edit(out.flow);
    this.selectNodes([]);
    this.frameSel = out.id;
  }

  /** Takes away the selected frame, else the frame of the selected nodes; the nodes stay. */
  ungroupSelected() {
    const id = this.frameSel ?? groupOf(this.history.now, this.selectedIds()[0])?.id;
    if (!id) return;
    this.edit(ungroup(this.history.now, id));
    this.frameSel = null;
  }

  /** Pressing a frame's title bar selects the frame and its nodes, ready to drag them together. */
  frameDown(id, e, cx) {
    this.grab(cx);
    if (this.locked) return this.canvasDown(e, cx);
    this.closePopups();
    const g = (this.history.now.groups ?? []).find((x) => x.id === id);
    if (!g) return;
    this.holdNodes(g.nodes, e);
    this.frameSel = id;
    cx.notify();
  }

  /** Selects the nodes `ids` and starts a drag of them from their saved places, for a press on a title that holds them. */
  holdNodes(ids, e) {
    this.selectNodes(ids);
    const from = new Map(this.history.now.nodes.filter((n) => ids.includes(n.id)).map((n) => [n.id, { x: n.x, y: n.y }]));
    this.drag = { kind: "nodes", start: this.toWorld(this.local(e)), from, moved: false };
  }

  // ---- workflows --------------------------------------------------------------------------------------------------

  /** The workflow that starts at Request `request` in the canvas now, as workflowsOf gives it, or undefined. */
  workflowAt(request) { return workflowsOf(this.history.now).find((w) => w.request === request); }

  /** Pressing a workflow's title selects its nodes, ready to drag them and the frames around them together. */
  laneDown(request, e, cx) {
    this.grab(cx);
    if (this.locked) return this.canvasDown(e, cx);
    this.closePopups();
    const w = this.workflowAt(request);
    if (!w) return;
    this.holdNodes(w.nodes, e);
    cx.notify();
  }

  laneRight(request, e, cx) {
    this.grab(cx);
    if (this.locked) return;
    this.closePopups();
    if (this.workflowAt(request)) this.laneMenu = { request, at: this.local(e) };
    cx.notify();
  }

  /** The menu on a workflow's title: Select its nodes, and Delete workflow. */
  laneMenuBox(t) {
    const { request, at } = this.laneMenu, w = this.workflowAt(request);
    if (!w) return div();
    const item = (id, text, run, ink = t.foreground) => h_flex().id(id).h(30).px(10).items_center().rounded(6).cursor_pointer().text_size(13).text_color(ink).hover((x) => x.bg(t.hover))
      .child(text).on_click((_e, cx) => { this.laneMenu = null; run(cx); this.focusCanvas(); cx.notify(); });
    return this.popup(t, "lane-menu", at, 210, 74)
      .child(item("lane-select", "Select its nodes", () => this.selectNodes(w.nodes)))
      .child(item("lane-delete", "Delete workflow", (cx) => cx.spawn(async (cx) => { await this.deletes.start(request, cx); cx.notify(); }), t.blocked));
  }

  frameRight(id, e, cx) {
    this.grab(cx);
    if (this.locked) return;
    this.closePopups();
    const g = (this.history.now.groups ?? []).find((x) => x.id === id);
    if (!g) return;
    this.frameSel = id;
    this.frameMenu = { id, at: this.local(e), title: this.newTitle(g) };
    cx.notify();
  }

  /** The text state of frame `g`'s name, in the place of the last one. */
  newTitle(g) {
    this.drop(this.lastTitle);
    const title = this.lastTitle = this.watchFocus(InputState.new({ placeholder: "Frame name" }));
    title.set_value(g.title);
    title.on("change", (_e, cx) => {
      const text = this.lastTitle === title ? textIn(title, null) : null;
      if (text === null) return;
      this.edit(updateGroup(this.history.now, g.id, { title: text }));
      cx.notify();
    });
    return title;
  }

  /** A frame: a colored title bar with its name and node count, and a light fill in the same color. */
  frameCard(t, f, g) {
    const b = groupBox(f, g);
    if (!b) return null;
    const z = this.zoom, s = this.toScreen(b), ink = FRAME_INK[g.color] ?? FRAME_INK.blue;
    const on = !this.locked && this.frameSel === g.id;
    return v_flex().id(`frame-${g.id}`).absolute().left(s.x).top(s.y).w(b.w * z).h(b.h * z).rounded(12 * z)
      .bg(tint(ink, "14")).border(on ? 2 : 1).border_color(on ? t.accent : tint(ink, "66"))
      .child(h_flex().id(`frame-bar-${g.id}`).h(FRAME.bar * z).flex_none().px(12 * z).gap(8 * z).items_center().rounded_t(12 * z).bg(tint(ink, "2e")).cursor_move()
        .on_mouse_down("left", (e, cx) => this.frameDown(g.id, e, cx))
        .on_mouse_down("right", (e, cx) => this.frameRight(g.id, e, cx))
        .child(div().flex_1().min_w(0).text_size(12.5 * z).font_weight(600).text_color(ink).whitespace_nowrap().overflow_hidden().text_ellipsis().child(g.title || "Group"))
        .child(div().text_size(11.5 * z).text_color(t.muted).child(`${g.nodes.length} node${g.nodes.length === 1 ? "" : "s"}`)));
  }

  /** The menu on a frame: its name, its color, Select its nodes, Ungroup, and Delete frame and nodes. */
  frameMenuBox(t) {
    const m = this.frameMenu;
    const g = (this.history.now.groups ?? []).find((x) => x.id === m.id);
    if (!g) return div();
    const item = (id, text, keys, run, ink = t.foreground) => h_flex().id(id).h(30).px(10).items_center().rounded(6).cursor_pointer().text_size(13).text_color(ink).hover((x) => x.bg(t.hover))
      .child(div().flex_1().child(text)).child(div().text_size(11).text_color(t.muted).child(keys))
      .on_click((_e, cx) => { this.frameMenu = null; run(); this.focusCanvas(); cx.notify(); });
    const box = this.popup(t, "frame-menu", m.at, 230, 230);
    box.child(div().px(4).pb(4).child(field("frame-title", m.title, { height: 30, hint: g.title })));
    box.child(h_flex().px(10).h(30).gap(8).items_center()
      .child(div().flex_1().text_size(13).child("Color"))
      .children(GROUP_COLORS.map((c) => div().id(`frame-color-${c}`).w(14).h(14).rounded(7).bg(FRAME_INK[c]).cursor_pointer()
        .border(2).border_color(g.color === c ? t.foreground : FRAME_INK[c])
        .on_click((_e, cx) => { this.edit(updateGroup(this.history.now, g.id, { color: c })); this.focusCanvas(); cx.notify(); }))));
    box.child(item("frame-select", "Select its nodes", "", () => this.selectNodes(g.nodes)));
    box.child(item("frame-ungroup", "Ungroup", "⌃⇧G", () => { this.edit(ungroup(this.history.now, g.id)); this.frameSel = null; }));
    box.child(item("frame-delete", "Delete frame and nodes", "", () => { this.edit(removeGroup(this.history.now, g.id)); this.frameSel = null; this.selectNodes([]); }, t.blocked));
    return box;
  }

  /**
   * Notes the node and the wire under the pointer at `p`, which show their tools and name; true when either changed. A
   * node counts as hovered a little past its edges, so that its input and output points stay while you reach for them.
   */
  hovered(p) {
    const f = this.flow, pad = 16 / this.zoom;
    let node = null;
    for (let i = f.nodes.length - 1; i >= 0 && !node; i -= 1) {
      const b = nodeBox(f.nodes[i]);
      if (p.x >= b.x - pad && p.x <= b.x + b.w + pad && p.y >= b.y - 4 && p.y <= b.y + b.h + 4) node = f.nodes[i].id;
    }
    const at = node ? -1 : wireAt(f, p, 8 / this.zoom);
    const wire = at >= 0 ? f.wires[at]?.id ?? null : null;
    if (node === this.hoverNode && wire === this.hoverWire) return false;
    this.hoverNode = node;
    this.hoverWire = wire;
    return true;
  }

  canvasDown(e, cx) {
    if (this.closePopups()) return cx.notify();
    const l = this.local(e), p = this.toWorld(l);
    if (this.locked) {
      this.drag = { kind: "pan", start: l, from: { ...this.pan } };
      return cx.notify();
    }
    if (e.click_count === 2) {
      this.openPicker(l);
      return cx.notify();
    }
    const w = wireAt(this.flow, p, 6 / this.zoom);
    if (w >= 0) {
      this.picked = new Set();
      this.select({ wire: w });
    } else if (e.modifiers?.alt) this.drag = { kind: "pan", start: l, from: { ...this.pan } };
    else {
      const add = Boolean(e.modifiers?.shift);
      this.drag = { kind: "box", start: p, at: p, before: add ? this.selectedIds() : [] };
      if (!add) this.selectNodes([]);
    }
    cx.notify();
  }

  /** The middle button drags the view. */
  panDown(e, cx) {
    this.closePopups();
    const l = this.local(e);
    this.drag = { kind: "pan", start: l, from: { ...this.pan } };
    cx.notify();
  }

  canvasRight(e, cx) {
    this.closePopups();
    if (this.locked) return cx.notify();
    this.openPicker(this.local(e));
    cx.notify();
  }

  nodeDown(id, e, cx) {
    this.grab(cx);
    if (this.locked) return this.canvasDown(e, cx);
    this.closePopups();
    const n = this.flow.nodes.find((x) => x.id === id);
    const p = this.toWorld(this.local(e));
    if (e.modifiers?.shift) {
      const ids = this.selectedIds();
      this.selectNodes(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
      return cx.notify();
    }
    if (this.picked.size > 1 && this.picked.has(id)) {
      const from = new Map(this.history.now.nodes.filter((x) => this.picked.has(x.id)).map((x) => [x.id, { x: x.x, y: x.y }]));
      this.drag = { kind: "nodes", start: p, from, moved: false };
      return cx.notify();
    }
    this.picked = new Set();
    if (this.sel?.node !== id) this.select({ node: id });
    const saved = this.history.now.nodes.find((x) => x.id === id);
    this.drag = { kind: "node", id, dx: p.x - n.x, dy: p.y - n.y, shift: n.y - (saved?.y ?? n.y), down: this.local(e), moved: false };
    cx.notify();
  }

  nodeRight(id, e, cx) {
    this.grab(cx);
    if (this.locked) return;
    this.closePopups();
    this.menu = { node: id, at: this.local(e) };
    cx.notify();
  }

  outDown(from, e, cx) {
    this.grab(cx);
    if (this.locked) return this.canvasDown(e, cx);
    this.closePopups();
    this.drag = { kind: "wire", from, at: this.toWorld(this.local(e)) };
    cx.notify();
  }

  move(e, cx) {
    const l = this.local(e);
    this.hover = l;
    const d = this.drag;
    const p = this.toWorld(l);
    if (this.hovered(p) && !d) return cx.notify();
    if (!d) return;
    this.autoFit = false;
    if (d.kind === "pan") this.pan = { x: d.from.x + (l.x - d.start.x) / this.zoom, y: d.from.y + (l.y - d.start.y) / this.zoom };
    else if (d.kind === "node") {
      if (!d.moved && d.down && Math.hypot(l.x - d.down.x, l.y - d.down.y) < CLICK_PX) return;
      d.moved = true;
      this.live = moveNode(this.history.now, d.id, { x: p.x - d.dx, y: p.y - d.dy - (d.shift ?? 0) });
    } else if (d.kind === "nodes") {
      d.moved = true;
      this.live = moveNodes(this.history.now, d.from, p.x - d.start.x, p.y - d.start.y);
    } else if (d.kind === "box" || d.kind === "wire") d.at = p;
    this.layout();
    cx.notify();
  }

  up(e, cx) {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    if ((d.kind === "node" || d.kind === "nodes") && d.moved && this.live) this.edit(this.live);
    this.live = null;
    this.layout();
    if (d.kind === "node" && !d.moved) this.openRunsForNode(d.id, cx);
    if (d.kind === "box") {
      const far = Math.hypot(d.at.x - d.start.x, d.at.y - d.start.y) * this.zoom > 4;
      if (far) this.selectNodes([...d.before, ...nodesIn(this.history.now, d.start, d.at)]);
    }
    if (d.kind === "wire") {
      const l = this.local(e), at = this.toWorld(l);
      const to = portAt(this.flow, at, "in", 16 / this.zoom) ?? nodeAt(this.flow, at);
      if (to && to !== d.from) {
        const out = connect(this.history.now, d.from, to);
        this.flash = out.problem ?? "";
        if (!out.problem) this.edit(out.flow);
      } else if (l.x >= 0 && l.y >= 0 && l.x <= this.size.width && l.y <= this.size.height) {
        this.openPicker(l, d.from);
      }
    }
    cx.notify();
  }

  wheel(e, cx) {
    if (this.picker) return;
    const l = this.local(e);
    this.autoFit = false;
    if (e.modifiers.platform || e.modifiers.control) this.zoomAt(l, Math.exp(-e.delta.y / 300));
    else this.pan = { x: this.pan.x + e.delta.x / this.zoom, y: this.pan.y + e.delta.y / this.zoom };
    cx.notify();
  }

  zoomAt(l, factor) {
    this.autoFit = false;
    const world = this.toWorld(l);
    this.zoom = Math.min(ZOOM.max, Math.max(ZOOM.min, this.zoom * factor));
    this.pan = { x: l.x / this.zoom - world.x, y: l.y / this.zoom - world.y };
  }

  /** Zoom and pan so every node shows. */
  fit() {
    const at = this.layout(), shown = this.pilot.display()?.flow ?? at.flow;
    const boxes = shown.nodes.map(nodeBox);
    if (!boxes.length) return;
    const lanes = workflowsOf(shown).map((w) => laneTop(shown, w.nodes) + LANE_TOP.node).filter((y) => Number.isFinite(y));
    const minX = Math.min(...boxes.map((b) => b.x)), minY = Math.min(...boxes.map((b) => b.y), ...lanes);
    const open = at.flows.filter((o) => o.open);
    const below = open.length ? Math.max(...open.map((o) => o.bottom)) + open.reduce((a, o) => a + o.extra, 0) + LANE.pad : 0;
    const maxX = Math.max(...boxes.map((b) => b.x + b.w)), maxY = Math.max(Math.max(...boxes.map((b) => b.y + b.h)) + 110, below);
    const pad = 60, top = this.pilot.barBottom(), bottom = this.pilot.boxHeight() + 30;
    const width = this.size.width - (this.pilot.hasList ? 400 : 0);
    this.zoom = Math.min(1.2, Math.max(ZOOM.min, Math.min(width / (maxX - minX + 2 * pad), (this.size.height - top - bottom) / (maxY - minY))));
    this.pan = { x: (width / this.zoom - (maxX - minX)) / 2 - minX, y: top / this.zoom - minY };
  }

  /**
   * What ⌘↵ does while the pilot's draft, cards or batch are open: Keep the draft, send the route cards, or make the
   * batch's canvases. True when it did one. The prompt box's Textarea calls it too, because the key does not reach the
   * canvas from there.
   */
  commandEnter(cx) {
    if (!this.locked || this.conflict.open) return false;
    const p = this.pilot;
    if (p.phase === "review" && p.hasKeep) p.doKeep(cx);
    else if (p.phase === "route") cx.spawn(async (cx) => { await p.sendAll(cx).catch((e) => { p.error = e.message; }); cx.notify(); });
    else if (p.phase === "batch" && p.batch.some((i) => i.keep)) cx.spawn(async (cx) => { await p.makeCanvases(cx).catch((e) => { p.error = e.message; }); cx.notify(); });
    else return false;
    cx.notify();
    return true;
  }

  key(e, cx) {
    const k = chordOf(e.keystroke);
    if (this.conflict.open) {
      if (k === "escape" || k === "enter") this.conflict.no();
      cx.stop_propagation();
      return cx.notify();
    }
    if (this.deletes.open) {
      if (k === "escape") this.deletes.no();
      cx.stop_propagation();
      return cx.notify();
    }
    if (this.typing() && k !== "escape" && k !== "cmd-enter") return;
    if (k === "escape" && this.pilot.closePlaces()) {
      cx.stop_propagation();
      return cx.notify();
    }
    if (this.locked) {
      if (k === "cmd-enter") { if (!this.commandEnter(cx)) return; }
      else if (k === "escape" && this.pilot.phase === "working") this.pilot.stop(cx);
      else if (k === "escape" && this.pilot.phase === "review" && !this.pilot.typing) this.pilot.doDiscard(cx);
      else if (k === "escape" && this.pilot.phase === "route" && !this.pilot.typing) this.pilot.cancelRoutes();
      else if (k === "escape" && this.pilot.phase === "batch-view") Object.assign(this.pilot, { phase: "batch", draft: null });
      else return;
      cx.stop_propagation();
      return cx.notify();
    }
    if (k === "cmd-z") this.undo();
    else if (k === "cmd-shift-z") this.undo(true);
    else if (k === "space") this.openPicker(this.hover ?? { x: this.size.width / 2, y: this.size.height / 2 });
    else if (k === "cmd-k") this.openPicker({ x: this.size.width / 2 - PICKER_W / 2, y: 80 });
    else if (k === "escape" && this.closePopups()) this.focusCanvas();
    else if (k === "ctrl-g") this.groupPicked();
    else if (k === "ctrl-shift-g") this.ungroupSelected();
    else if (k === "escape" && this.picked.size) this.selectNodes([]);
    else if (k === "cmd-a") this.selectNodes(this.history.now.nodes.map((n) => n.id));
    else if ((k === "backspace" || k === "delete") && this.picked.size) this.removePicked();
    else if (k === "ctrl-d" && this.picked.size) this.duplicatePicked();
    else if ((k === "backspace" || k === "delete") && this.sel) this.removeSelected();
    else if (k === "ctrl-d" && this.sel?.node) this.duplicate(this.sel.node);
    else return;
    if (!this.picker) this.bind();
    cx.stop_propagation();
    cx.notify();
  }

  removePicked() {
    this.edit(removeNodes(this.history.now, this.selectedIds()));
    this.selectNodes([]);
  }

  duplicatePicked() {
    const out = duplicateNodes(this.history.now, this.selectedIds(), this.deletes.reserved);
    this.edit(out.flow);
    this.selectNodes(out.ids);
  }

  removeSelected() {
    if (this.sel?.node) this.edit(removeNode(this.history.now, this.sel.node));
    else if (this.sel?.wire !== undefined) this.edit(removeWire(this.history.now, this.sel.wire));
    this.sel = null;
  }

  duplicate(id) {
    const n = this.history.now.nodes.find((x) => x.id === id);
    if (!n) return;
    const spec = n.kind === "agent" ? { kind: "agent", preset: presetOf(n, titleOf(n)) } : { kind: n.kind };
    const out = addNode(this.history.now, spec, { x: n.x + 30, y: n.y + 30 }, this.deletes.reserved);
    this.edit(out.flow);
    this.select({ node: out.id });
  }

  async saveAsMine(id) {
    const n = this.history.now.nodes.find((x) => x.id === id);
    if (n?.kind === "agent") await this.savePreset(presetOf(n, titleOf(n)));
  }

  // ---- the search box ---------------------------------------------------------------------------------------------

  /** Opens the search box at a canvas point; with `wire`, it lists only the nodes that take that wire and wires the pick. */
  openPicker(at, wire = null) {
    const query = this.newQuery(wire);
    const type = wire ? newWire(this.history.now, wire).type : null;
    this.picker = { at, world: this.toWorld(at), wire, type: type === "any" ? null : type, index: 0, mode: "list", query };
    query.focus();
  }

  /** The text state of the search box, with `text`, in the place of the last one. */
  newQuery(wire, text = "") {
    this.drop(this.lastQuery);
    const query = this.lastQuery = this.watchFocus(InputState.new({ placeholder: queryHint(wire) }));
    if (text) query.set_value(text);
    query.on("change", (_e, cx) => {
      const text = this.lastQuery === query ? textIn(query, null) : null;
      if (text === null) return;
      if (this.picker) Object.assign(this.picker, { index: 0, text });
      cx.notify();
    });
    query.on("submit", (_e, cx) => {
      if (this.lastQuery !== query) return;
      const list = this.entries();
      if (list[this.picker?.index ?? 0]) this.pick(list[this.picker.index ?? 0]);
      cx.notify();
    });
    return query;
  }

  /** What the search box lists: Custom agent, Your nodes, the built-in agents, then the flow nodes; filtered. */
  entries() {
    const p = this.picker;
    const q = textIn(p.query).trim().toLowerCase();
    const out = [{ group: "Custom", label: "Agent…", note: "set it up in its settings", setup: true, spec: { kind: "agent", template: "custom" }, node: { kind: "agent", template: "custom" } }];
    for (const preset of this.presets) out.push({ group: "Your nodes", label: preset.name, note: runtimeOf(preset.runtime || "claude")?.name ?? "", spec: { kind: "agent", preset }, node: { kind: "agent", ...preset } });
    for (const id of ["planner", "builder", "verifier"]) out.push({ group: "Built in", label: TEMPLATES[id].title, note: TEMPLATES[id].outputs.map((x) => x.name).join(", "), spec: { kind: "agent", template: id }, node: { kind: "agent", template: id } });
    out.push({ group: "Flow", label: "Approval", note: "waits for your approval", spec: { kind: "gate" }, node: { kind: "gate" } });
    out.push({ group: "Flow", label: "Request", note: "starts a workflow", spec: { kind: "request" }, node: { kind: "request" } });
    out.push({ group: "Flow", label: "Ready for review", note: "takes a PR", spec: { kind: "end" }, node: { kind: "end" } });
    return out.filter((x) => (!q || x.label.toLowerCase().includes(q)) && (!p.wire || takes(x.node, p.type ?? "any")));
  }

  /** Adds the search box's pick; the keys go back to the canvas, unless Custom agent opens its settings dialog. */
  pick(entry) {
    const id = this.addAt(entry.spec);
    if (entry.setup && id) this.openNodeSettings(id);
    else this.focusCanvas();
  }

  /** Adds a node where the search box opened, its input on the dropped wire's end, and wires it when a wire opened it. */
  addAt(spec) {
    const p = this.picker;
    const at = p.wire ? { x: p.world.x + 12, y: p.world.y - NODE_H / 2 } : { x: p.world.x, y: p.world.y };
    let { flow, id } = addNode(this.history.now, spec, at, this.deletes.reserved);
    if (p.wire) {
      const out = connect(flow, p.wire, id);
      if (out.problem) this.flash = out.problem;
      else flow = out.flow;
    }
    this.edit(flow);
    this.picker = null;
    this.select({ node: id });
    return id;
  }

  // ---- drawing ----------------------------------------------------------------------------------------------------

  /** Draws the canvas and its top bar with `modes` in it. It reads the runs as prepare() last read them. */
  render(t, focus, modes, cx = null) {
    if (this.missing) {
      return v_flex().size_full().items_center().justify_center().gap(8).text_color(t.muted)
        .child(div().text_size(15).text_color(t.foreground).child("This canvas is gone"))
        .child(div().text_size(12.5).child(`There is no ${this.canvasSlug}.json in Agent Flows' canvases. Close this tab.`));
    }
    const notGit = this.notGit();
    return v_flex().size_full().min_h(0).relative()
      .child(this.topBar(t, focus, modes))
      .when(Boolean(notGit), (x) => x.child(this.gitStrip(t, notGit)))
      .child(v_flex().id("canvas-area").flex_1().min_h(0)
        .on_size_change((size, cx) => { this.areaHeight = size.height; cx.notify(); })
        .children(this.startRow(t))
        .children(this.resumeRow(t))
        .children(this.noteRow(t))
        .child(h_flex().flex_1().min_h(0).child(this.canvas(t, focus, cx))))
      .when(Boolean(this.deletes.open), (x) => x.child(this.deletes.dialog(t)))
      .when(Boolean(this.conflict.open), (x) => x.child(this.conflict.dialog(t)));
  }

  /**
   * The notes over the canvas as `{text, ink}`, `ink` a color of the theme: a line for each workflow delete that waits
   * for Save, then the message, else the first problem, else the hint of an empty canvas. The problem and the hint need
   * a canvas over 480 wide. None while the canvas is locked: a review says it on its bar.
   */
  notes() {
    if (this.locked) return [];
    const out = this.deletes.lines().map((text) => ({ text, ink: "foreground" }));
    if (this.flash) return [...out, { text: this.flash, ink: "foreground" }];
    if (this.size.width <= 480) return out;
    const problems = this.pilot.display() ? [] : this.problems();
    if (problems.length) out.push({ text: `${problems.length} problem${problems.length === 1 ? "" : "s"}: ${problems[0].text}`, ink: "blocked" });
    else if (!this.flow.nodes.length) out.push({ text: "Double-click, right-click or press Space to add a node · drag from a node's right edge onto another node, or into empty space", ink: "muted" });
    return out;
  }

  /**
   * The row between the top bar and the grid with the notes, in a list of one, or an empty list with no notes, so that
   * it takes no room. It has its own place, so no workflow title goes under it, and it scrolls above NOTES_MAX pixels, or
   * above a quarter of the height that the row and the grid share when that is less.
   */
  noteRow(t) {
    const notes = this.notes();
    if (!notes.length) return [];
    const room = this.areaHeight ? this.areaHeight / herdrZoom() / 4 : NOTES_MAX;
    return [v_flex().id("canvas-notes").flex_none().max_h(Math.min(NOTES_MAX, room)).overflow_y_scroll().px(14).py(6).gap(4).text_size(12)
      .bg(t.background).border_b(1).border_color(t.border)
      .children(notes.map((n) => div().flex_none().text_color(t[n.ink]).child(n.text)))];
  }

  /**
   * Opens the chat of node `id`'s agent: its terminal in the run picked for it, else in the newest run. An
   * agent whose terminal ended opens its session again (see agentChat in pane.js).
   */
  showAgent(id, cx) {
    const n = this.history.now.nodes.find((x) => x.id === id);
    if (n?.kind !== "agent") return;
    this.prepare();
    const runs = this.runsOf(id);
    const run = runs.find((r) => r.id === this.side.runs.get(id)) ?? runs[0];
    if (!run) {
      this.flash = `${titleOf(n)} has not run yet. Its chat opens once a run starts it.`;
      return;
    }
    cx.spawn(async (cx) => {
      try {
        await openAgentChat(run, id, this.canvasSlug, cx);
      } catch (e) {
        this.flash = e.message;
      }
      cx.notify();
    });
  }

  /** This canvas's runs that started the agent `id`, newest first. */
  runsOf(id) {
    return this.runs().filter((r) => r.canvas === this.canvasSlug && r.nodes[id]?.round && r.flow.nodes.some((d) => d.id === id));
  }



  /**
   * The bar over the canvas: the space and the canvas name, which you change here, the runs menu, then icon buttons for
   * Add node, Undo and the canvas settings, Save while there are unsaved edits, and Run. Below NARROW pixels it takes 2
   * rows, so that no button is cut off. The folder is in the canvas settings and in the space name's tooltip.
   */
  topBar(t, focus, runs) {
    const f = this.history.now;
    const problems = this.problems().length;
    const narrow = this.size.width < NARROW;
    const names = [
      div().id("space-name").text_color(t.muted).whitespace_nowrap().child(f.space?.name ?? "Template").tooltip(f.folder ? shortPath(f.folder) : "No folder"),
      div().text_color(t.dim ?? t.muted).child("/"),
      div().w(narrow ? 180 : NAME_W).flex_shrink(narrow ? 1 : 0).min_w(100).font_weight(600).child(this.nameLocked ? lockedField(t, "canvas-name", f.name) : field("canvas-name", this.fields.name, { height: 30, hint: f.name })),
    ];
    if (runs) names.push(runs);
    const save = button("save", "Save", (_e, cx) => {
      this.focusCanvas();
      cx.spawn(async (cx) => {
        await this.saveAndSay(cx);
        cx.notify();
      });
    }, { tooltip: "Save the canvas: it has edits that are not saved" });
    const tools = [
      iconButton("add-node", "plus", "Add node: Space at the pointer, cmd-k, double-click or right-click the canvas", (_e, cx) => {
        if (this.locked) return;
        this.closePopups();
        this.openPicker({ x: this.size.width / 2 - PICKER_W / 2, y: 60 });
        cx.notify();
      }),
      iconButton("undo", "undo", this.history.past.length ? "Undo (cmd-z)" : "Nothing to undo", (_e, cx) => {
        this.focusCanvas();
        if (this.locked || !this.history.past.length) return;
        this.undo();
        this.bind();
        cx.notify();
      }),
      iconButton("canvas-gear", "gear", "Canvas settings: name, description, folder", () => this.openCanvasSettings()),
    ];
    if ((this.dirty || this.deletes.pending.length) && !this.locked) tools.push(save);
    const run = button("run", "Run ▸", (_e, cx) => { const all = workflowsOf(f); this.onRun(this.slug, all.length === 1 ? all[0].request : null); cx.notify(); }, { solid: true, disabled: this.locked || this.dirty || !this.slug || problems > 0, tooltip: this.dirty ? "Save first" : problems ? "Fix the problems first" : "" });
    if (narrow) {
      return v_flex().flex_none().px(10).py(8).gap(6).border_b(1).border_color(t.border)
        .child(h_flex().gap(8).items_center().children(names))
        .child(h_flex().gap(6).items_center().children(tools).child(div().flex_1()).child(run));
    }
    return h_flex().h(48).flex_none().px(14).gap(10).items_center().border_b(1).border_color(t.border)
      .children(names).child(div().flex_1()).children(tools).child(run);
  }

  /**
   * Checks the canvas folder with gitPlace, once per folder: when the canvas opens and when its folder changes, such as
   * after the canvas settings or a pilot draft. Runs from render, so the check goes to a task. A template or a canvas
   * with no folder has no check.
   */
  followGit(cx) {
    const f = this.history?.now;
    const folder = f?.space && f.folder ? f.folder : "";
    if (folder === this.gitFolder) return;
    this.gitFolder = folder;
    if (!folder || this.gitPlaces.has(folder)) return;
    this.gitPlaces.set(folder, undefined);
    cx.spawn(async (cx) => {
      this.gitPlaces.set(folder, await gitPlace(folder).catch(() => null));
      cx.notify();
    });
  }

  /** gitPlace's answer for the canvas folder when the folder is not in a git repository, else null. */
  notGit() {
    const place = this.gitFolder ? this.gitPlaces.get(this.gitFolder) : null;
    return place && !place.root ? place : null;
  }

  /**
   * The strip under the top bar for a canvas folder that is not in a git repository: the warning, a pill for each git
   * repository one level below it, which opens the canvas settings with that folder in the box, and Canvas settings.
   */
  gitStrip(t, place) {
    const h = home(), red = t.blocked;
    const more = place.more ? [div().text_size(12).text_color(t.muted).child(`${place.more} more`)] : [];
    return h_flex().id("git-strip").flex_none().flex_wrap().px(14).py(6).gap(8).items_center().text_size(12.5)
      .bg(tint(red, "1a")).border_b(1).border_color(tint(red, "55"))
      .child(div().flex_none().text_color(red).font_weight(700).child("!"))
      .child(div().min_w(0).child(notGitText(this.history.now.folder, place, { home: h, list: false })))
      .children(place.below.map((p, i) => pill(`git-repo-${i}`, p.slice(p.lastIndexOf("/") + 1), false, () => this.openCanvasSettings({ folder: tildeOf(p, h) }), { small: true })))
      .children(more)
      .child(div().flex_1())
      .child(button("git-settings", "Canvas settings", () => this.openCanvasSettings(), { small: true }));
  }

  /** The left edge of the runs menu's button in the top bar, for the menu under it. */
  namesWidth() {
    const space = this.history.now.space?.name ?? "Template";
    const narrow = this.size.width < NARROW;
    return (narrow ? 10 : 14) + Math.round(space.length * 7.4) + 10 + 7 + 10 + (narrow ? 180 : NAME_W) + 10;
  }

  badge(t, node, size) {
    const text = node.kind === "agent" ? badgeOf(node.runtime) : { request: "IN", gate: "OK", end: "PR" }[node.kind];
    const ink = node.kind === "gate" ? t.blocked : node.kind === "end" ? t.done : t.foreground;
    return div().w(size).h(size).flex_none().rounded(size / 4).bg(t.hover).text_color(ink).text_size(size * 0.43).font_weight(600)
      .flex().items_center().justify_center().child(text);
  }

  canvas(t, focus, cx = null) {
    if (this.needFit && this.sized) {
      this.needFit = false;
      this.fit();
    }
    const shown = this.pilot.display();
    const at = this.layout(), f = shown?.flow ?? at.flow, z = this.zoom;
    const problems = shown ? [] : this.problems();
    const bad = new Set(problems.map((p) => p.node).filter(Boolean));
    const badWires = new Set(problems.map((p) => p.wire).filter((w) => w !== undefined));
    const pins = [];
    this.keys = focus;
    const c = div().id("canvas").relative().flex_1().min_w(0).h_full().overflow_hidden().bg(t.canvas ?? t.surface ?? t.background)
      .track_focus(focus).on_key_down((e, cx) => this.key(e, cx))
      .on_size_change((size, cx) => {
        this.size = size;
        this.sized = true;
        if (this.needFit || this.autoFit) {
          this.needFit = false;
          this.fit();
        }
        cx.notify();
      })
      .on_mouse_down("left", (e, cx) => { this.place(e); focus.focus?.(); this.canvasDown(e, cx); })
      .on_mouse_down("right", (e, cx) => { this.place(e); focus.focus?.(); this.canvasRight(e, cx); })
      .on_window_mouse_move((e, cx) => { this.place(e); this.move(e, cx); })
      .on_mouse_down("middle", (e, cx) => { this.place(e); this.panDown(e, cx); })
      .on_window_mouse_up("left", (e, cx) => this.up(e, cx))
      .on_window_mouse_up("middle", (e, cx) => this.up(e, cx))
      .on_scroll_wheel((e, cx) => { this.place(e); this.wheel(e, cx); })
      .on_pinch((e, cx) => { this.place(e); this.zoomAt(this.local(e), 1 + e.delta); cx.notify(); });

    let grid = PathBuilder.stroke(1);
    const step = 40 * z, ox = ((this.pan.x * z) % step + step) % step, oy = ((this.pan.y * z) % step + step) % step;
    const { width, height } = this.size;
    for (let x = ox; x < width; x += step) grid = grid.move_to(x, 0).line_to(x, height);
    for (let y = oy; y < height; y += step) grid = grid.move_to(0, y).line_to(width, y);
    c.child(window.paint_path(grid.build(), t.hover).absolute().inset_0());
    const flows = shown ? [] : at.flows, fields = new Set();
    flows.forEach((o, i) => {
      c.child(this.laneCard(t, o, i));
      for (const s of o.sections) {
        if (!this.inView(s)) continue;
        c.child(this.runSection(t, s));
        for (const id of s.item.replies.keys()) fields.add(`${s.item.id}/${id}`);
      }
    });
    this.leaveFields(fields, cx);
    for (const g of f.groups ?? []) {
      const card = this.frameCard(t, f, g);
      if (card) c.child(card);
    }

    const pairs = new Map();
    for (const w of f.wires) pairs.set(`${w.from}>${w.to}`, (pairs.get(`${w.from}>${w.to}`) ?? 0) + 1);
    const seen = new Map();
    f.wires.forEach((w, i) => {
      const ends = wireEnds(f, w);
      if (!ends) return;
      const k = mapCurve(curve(ends.a, ends.b), (p) => this.toScreen(p));
      const sel = !shown && this.sel?.wire === i;
      const m = shown?.wires.get(wireKey(w));
      const ms = PilotView.markStyle(t, m?.mark);
      let p = PathBuilder.stroke((sel ? 2.4 : 1.6) * Math.max(z, 0.7));
      if (w.loop || ms?.dashed) p = p.dash_array([6 * z, 5 * z]);
      p = p.move_to(k.a.x, k.a.y).cubic_bezier_to(k.b.x, k.b.y, k.c1.x, k.c1.y, k.c2.x, k.c2.y);
      const over = this.hoverWire === w.id;
      const ink = ms?.ink ?? (sel ? t.accent : badWires.has(i) ? t.blocked : w.loop ? t.blocked : over ? t.foreground : t.muted);
      c.child(window.paint_path(p.build(), ink).absolute().inset_0());
      const key = `${w.from}>${w.to}`, nth = seen.get(key) ?? 0, of = pairs.get(key);
      seen.set(key, nth + 1);
      const pts = along(k, 20);
      const room = Math.hypot(k.b.x - k.a.x, k.b.y - k.a.y);
      const wide = (text) => (text.length * 6.4 + 22) * z;
      const mid = pts[Math.max(2, Math.min(18, Math.round(10 + (nth - (of - 1) / 2) * 4)))];
      const text = w.loop ? `${w.name} · ${w.loop.max} time${w.loop.max === 1 ? "" : "s"}${w.loop.mode === "fixed" ? "" : " (max)"}` : w.name;
      const pillInk = sel ? t.accent : w.loop || badWires.has(i) ? t.blocked : t.muted;
      const label = h_flex().id(`wire-${w.id}`).px(8 * z).h(20 * z).gap(6 * z).rounded(10 * z).bg(t.canvas ?? t.background).border(1).border_color(pillInk)
        .text_size(11 * z).text_color(sel ? t.foreground : pillInk).items_center().whitespace_nowrap().cursor_pointer()
        .on_mouse_down("left", (_e, cx) => { this.grab(cx); if (shown || this.locked) return; this.closePopups(); this.select({ wire: i }); cx.notify(); })
        .child(text);
      const gear = sel && !this.locked ? h_flex().id(`wire-gear-${w.id}`).w(22 * z).h(22 * z).rounded(11 * z).items_center().justify_center().bg(tint(t.accent, "29")).border(1).border_color(t.accent)
        .text_color(t.foreground).cursor_pointer().tooltip("Wire settings").child(icon("gear", 13 * z))
        .on_mouse_down("left", (_e, cx) => { this.grab(cx); this.openWireSettings(w.id); }) : null;
      const named = sel || over || w.loop || ms || badWires.has(i);
      if (named && (sel || over || w.loop || room > wide(text) + 24 * z)) {
        c.child(h_flex().absolute().left(mid.x - 120 * z).top(mid.y - 11 * z).w(240 * z).h(22 * z).gap(6 * z).items_center().justify_center()
          .child(label).when(Boolean(gear), (x) => x.child(gear)));
      }
      if (m?.pin && this.pilot.phase === "review") pins.push({ x: mid.x - 70 * z - 22, y: mid.y - 11, n: m.pin, ink });
    });
    const pending = this.drag?.kind === "wire" ? { from: this.drag.from, at: this.drag.at } : this.picker?.wire ? { from: this.picker.wire, at: this.picker.world } : null;
    if (pending) {
      const a = this.flow.nodes.find((n) => n.id === pending.from);
      const start = a && portPoint(a, "out");
      if (start) {
        const k = mapCurve(curve(start, pending.at), (p) => this.toScreen(p));
        const p = PathBuilder.stroke(1.8).dash_array([6, 5]).move_to(k.a.x, k.a.y).cubic_bezier_to(k.b.x, k.b.y, k.c1.x, k.c1.y, k.c2.x, k.c2.y);
        c.child(window.paint_path(p.build(), t.accent).absolute().inset_0());
      }
    }

    const tags = [];
    for (const n of f.nodes) {
      const m = shown?.nodes.get(n.id);
      c.child(this.nodeCard(t, n, bad.has(n.id), m));
      const tag = this.markTag(t, n, m);
      if (tag) tags.push(tag);
      if (m?.pin && this.pilot.phase === "review") {
        const s = this.toScreen({ x: n.x, y: n.y });
        pins.push({ x: s.x - 11, y: s.y - 11, n: m.pin, ink: PilotView.markStyle(t, m.mark)?.ink ?? t.muted });
      }
    }
    for (const tag of tags) c.child(tag);
    const wiring = this.drag?.kind === "wire";
    for (const n of f.nodes) {
      const near = n.id === this.hoverNode || (!this.locked && this.sel?.node === n.id) || (wiring && this.drag.from === n.id);
      if (!near || shown) continue;
      for (const side of ["in", "out"]) {
        if ((side === "in" && n.kind === "request") || (side === "out" && n.kind === "end")) continue;
        if (wiring && side === "out" && this.drag.from !== n.id) continue;
        const s = this.toScreen(portPoint(n, side));
        const r = 6 * Math.max(z, 0.7);
        const wired = side === "in" ? f.wires.some((w) => w.to === n.id) : f.wires.some((w) => w.from === n.id);
        let dot = div().id(`port-${side}-${n.id}`).absolute().left(s.x - r - 6).top(s.y - r - 6).w(2 * r + 12).h(2 * r + 12).flex().items_center().justify_center()
          .child(div().w(2 * r).h(2 * r).rounded(r).bg(side === "out" || wired ? t.muted : t.canvas ?? t.background).border(2).border_color(t.muted));
        if (side === "out") dot = dot.cursor_crosshair().on_mouse_down("left", (e, cx) => this.outDown(n.id, e, cx));
        c.child(dot);
      }
    }

    const lift = (this.size.width - this.pilot.boxWidth(this.size)) / 2 < 180 ? this.pilot.boxHeight() + 8 : 0;
    const zoomStep = (id, text, k, tip) => div().id(id).w(28).h(28).rounded(14).flex().items_center().justify_center().cursor_pointer().text_color(t.muted)
      .hover((x) => x.bg(t.hover).text_color(t.foreground)).tooltip(tip).child(text)
      .on_mouse_down("left", (_e, cx) => { this.grab(cx); this.zoomAt({ x: this.size.width / 2, y: this.size.height / 2 }, k); cx.notify(); });
    c.child(h_flex().absolute().right(14).bottom(14 + lift).h(32).px(1).rounded(16).bg(t.background).border(1).border_color(t.border).items_center().text_size(12)
      .on_mouse_down("left", (_e, cx) => this.grab(cx))
      .child(zoomStep("zoom-out", "−", 1 / 1.2, "Zoom out"))
      .child(div().id("fit").px(4).text_color(t.muted).cursor_pointer().hover((x) => x.text_color(t.foreground)).tooltip("Fit the canvas").child(`${Math.round(z * 100)}%`)
        .on_mouse_down("left", (_e, cx) => { this.grab(cx); this.fit(); cx.notify(); }))
      .child(zoomStep("zoom-in", "+", 1.2, "Zoom in")));
    for (const p of pins) {
      c.child(div().absolute().left(p.x).top(p.y).w(22).h(22).rounded(11).bg(p.ink).text_color(t.background).text_size(11.5).font_weight(700)
        .flex().items_center().justify_center().child(String(p.n)));
    }
    if (this.menu) c.child(this.nodeMenu(t));
    if (this.drag?.kind === "box") {
      const a = this.toScreen({ x: Math.min(this.drag.start.x, this.drag.at.x), y: Math.min(this.drag.start.y, this.drag.at.y) });
      const w = Math.abs(this.drag.at.x - this.drag.start.x) * z, h = Math.abs(this.drag.at.y - this.drag.start.y) * z;
      c.child(div().absolute().left(a.x).top(a.y).w(w).h(h).rounded(3).border(1).border_color(t.accent).bg(tint(t.accent, "1f")));
    }
    if (!this.locked && this.picked.size > 1) c.child(this.selectionBar(t));
    if (this.frameMenu) c.child(this.frameMenuBox(t));
    if (this.laneMenu) c.child(this.laneMenuBox(t));
    if (this.picker) c.child(this.pickerBox(t));
    for (const o of this.pilot.overlays(t, this.size)) c.child(o);
    return c;
  }

  /**
   * Gives the keys back to the canvas when a reply field that has focus is not drawn now, as after a scroll: only the
   * fields in `drawn` are, by "<run>/<node>". Herdr sends no blur for such a field. It keeps its text for when it shows again.
   */
  leaveFields(drawn, cx) {
    const gone = [...this.replies].filter(([key, st]) => this.typed.has(st) && !drawn.has(key));
    for (const [, st] of gone) this.typed.delete(st);
    if (gone.length) this.focusLater(cx);
  }

  /**
   * The light box around workflow `o` of the layout (see measure), in its own color, with its name, its size and its
   * runs. The name is the title that moves the workflow; its grip shows while the pointer is on it.
   */
  laneCard(t, o, i) {
    const { w, runs, open, x, r, top: y, recipe, extra, needs, running } = o, z = this.zoom, ink = Object.values(FRAME_INK)[(i * 2) % 6];
    const s = this.toScreen({ x, y });
    const chip = (id, text, ink2, act = null, solid = false) => h_flex().id(id).h(20 * z).px(8 * z).flex_none().items_center().rounded(10 * z).text_size(11 * z)
      .border(1).border_color(solid ? t.solid : t.border).bg(solid ? t.solid : t.background).text_color(solid ? t.solid_foreground : ink2)
      .when(Boolean(act), (el) => el.cursor_pointer().on_mouse_down("left", (_e, cx) => { this.grab(cx); act(); this.autoFit = false; cx.notify(); }))
      .child(text);
    const over = this.laneHover === w.request;
    const title = h_flex().id(`lane-title-${w.request}`).h(22 * z).pl(3 * z).pr(8 * z).gap(3 * z).flex_none().items_center().rounded(6 * z).cursor_move()
      .text_size(11.5 * z).text_color(ink).whitespace_nowrap().when(over, (el) => el.bg(tint(ink, "24")))
      .on_hover((on, cx) => { this.laneHover = on ? w.request : this.laneHover === w.request ? null : this.laneHover; cx.notify(); })
      .on_mouse_down("left", (e, cx) => this.laneDown(w.request, e, cx))
      .on_mouse_down("right", (e, cx) => this.laneRight(w.request, e, cx))
      .child(h_flex().w(8 * z).flex_none().justify_center().child(over ? icon("grip", 13 * z) : ""))
      .child(`Workflow: ${w.title} · ${w.nodes.length} node${w.nodes.length === 1 ? "" : "s"}`);
    const head = h_flex().absolute().left(0).right(10 * z).top(5 * z).h(22 * z).gap(6 * z).items_center()
      .child(title)
      .child(div().flex_1());
    if (running) head.child(chip(`lane-running-${w.request}`, `◐ ${running} running`, t.working ?? t.muted));
    if (needs) head.child(chip(`lane-needs-${w.request}`, `● ${needs} need${needs === 1 ? "s" : ""} you`, t.blocked));
    if (runs.length) head.child(chip(`lane-runs-${w.request}`, open ? "Hide runs ▴" : `Show ${runs.length} run${runs.length === 1 ? "" : "s"} ▾`, t.foreground, () => this.toggleRuns(w.request), open));
    else head.child(chip(`lane-none-${w.request}`, this.index.requests.get(w.request)?.length ? "No active run" : "No run yet", t.muted));
    let card = div().absolute().left(s.x).top(s.y).w((r - x) * z).h((recipe + extra - y) * z).rounded(14 * z).bg(tint(ink, "0d")).border(1).border_dashed().border_color(tint(ink, "55"));
    if (open) {
      card = card.child(div().absolute().left(8 * z).right(8 * z).top(30 * z).h((recipe - y - 38) * z).rounded(10 * z).border(1).border_color(tint(t.accent, "44")).bg(tint(t.accent, "10"))
        .child(div().absolute().left(12 * z).bottom(6 * z).text_size(11 * z).whitespace_nowrap().text_color(t.accent).child("Recipe · edit the nodes here; each run is a copy")));
    }
    return card.child(head);
  }

  /**
   * Section `at` of the layout (see measure), a run inside its workflow's open box: its title (run, request, state, Stop, or Close for a done run you opened) and the run's own nodes and wires with its state. Read
   * only: a click on a node opens its node dialog, and an agent's chat icon opens its chat. A node that stopped on an
   * API error has a red border and a card under it with the error, Try again and Chat; the section grows taller.
   */
  runSection(t, at) {
    const z = this.zoom, { item, run, x, r, top, dx, dy } = at;
    const s = this.toScreen({ x: x + 8, y: top });
    const rests = run.status === "running" && Boolean(workLine(run)?.rests);
    const tone = rests ? "muted" : RUN_TONE[run.status] ?? "muted", ink = t[tone] ?? t.muted;
    const now = Date.now();
    const hl = this.highlight && now < this.highlight.until && this.highlight.runs?.has(run.id) ? this.highlight : null;
    const hlInk = hl ? (t[hl.tone] ?? t.accent) : null;
    const hlProg = hl ? Math.max(0, Math.min(1, (now - hl.started) / Math.max(1, hl.until - hl.started))) : 0;
    const hlFade = hl ? (hlProg <= 0.75 ? 1 : Math.max(0, (1 - hlProg) / 0.25)) : 0;
    const bx = s.x, by = s.y, bw = (r - x - 16) * z, bh = (at.h - 10) * z, br = 10 * z;
    const box = div().absolute().left(bx).top(by).w(bw).h(bh).rounded(br)
      .border(hl ? 2 : 1)
      .border_color(hl ? fadeHex(hlInk, 0.5 * hlFade) : t.border)
      .bg(hl ? fadeHex(hlInk, 0.08 * hlFade) : tint(t.foreground, "06"))
      .on_mouse_down("left", (_e, cx) => this.grab(cx));
    const btn = (id, text, act, danger = false) => h_flex().id(id).h(20 * z).px(8 * z).flex_none().items_center().rounded(10 * z).text_size(11 * z).border(1)
      .border_color(danger ? tint(t.blocked, "66") : t.border).text_color(danger ? t.blocked : t.foreground).cursor_pointer().hover((el) => el.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => { this.grab(cx); act(cx); }).child(text);
    const out = [box.child(h_flex().absolute().left(12 * z).right(10 * z).top(5 * z).h(22 * z).gap(8 * z).items_center().text_size(11.5 * z)
      .child(div().flex_none().font_weight(600).child(`Run #${run.number}`))
      .child(div().min_w(0).flex_shrink(1).text_color(t.muted).whitespace_nowrap().overflow_hidden().text_ellipsis().child(oneLine(run.text)))
      .child(div().flex_none().text_color(ink).whitespace_nowrap().child(`${rests ? "○" : STATE_MARK[tone]} ${this.runWords(run)}`))
      .child(div().flex_1())
      .child(ACTIVE.includes(run.status)
        ? btn(`section-stop-${run.id}`, "Stop", (cx) => { this.act({ action: "stop", run: run.id }).catch((e) => { this.flash = e.message; }).then(() => cx.notify()); }, true)
        : btn(`section-close-${run.id}`, "Close ✕", (cx) => { this.pinned.delete(run.id); this.layout(); cx.notify(); })))];
    item.prs.forEach((pr, i) => out.push(this.prLine(t, item, pr, { x: s.x + 6 * z, y: s.y + (27 + i * PR_LINE.h) * z, w: bw - 12 * z })));
    if (hl && hlFade > 0.02) {
      const eased = 1 - (1 - hlProg) * (1 - hlProg);
      const pts = roundedRectPoints(bx + 1, by + 1, Math.max(0, bw - 2), Math.max(0, bh - 2), Math.max(0, br - 1), eased, 0.26, 44);
      if (pts.length > 1) {
        const buildPath = (width) => {
          let p = PathBuilder.stroke(width).move_to(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length; i += 1) p = p.line_to(pts[i].x, pts[i].y);
          return p.build();
        };
        out.push(window.paint_path(buildPath(5 * Math.max(z, 0.7)), fadeHex(hlInk, 0.3 * hlFade)).absolute().inset_0());
        out.push(window.paint_path(buildPath(2.4 * Math.max(z, 0.7)), fadeHex(hlInk, hlFade)).absolute().inset_0());
      }
    }
    const rf = { ...run.flow, nodes: run.flow.nodes.map((n) => ({ ...n, x: n.x + dx, y: n.y + dy })) };
    for (const wire of rf.wires) {
      const ends = wireEnds(rf, wire);
      if (!ends) continue;
      const k2 = mapCurve(curve(ends.a, ends.b), (p) => this.toScreen(p));
      let p = PathBuilder.stroke(1.4 * Math.max(z, 0.7));
      if (wire.loop) p = p.dash_array([6 * z, 5 * z]);
      p = p.move_to(k2.a.x, k2.a.y).cubic_bezier_to(k2.b.x, k2.b.y, k2.c1.x, k2.c1.y, k2.c2.x, k2.c2.y);
      out.push(window.paint_path(p.build(), wire.loop ? t.blocked : t.muted).absolute().inset_0());
    }
    for (const def of rf.nodes) out.push(this.runNodeCard(t, def, run));
    for (const def of rf.nodes) if (item.stops.has(def.id)) out.push(this.stopCard(t, def, run, btn));
    for (const def of rf.nodes) if (item.asks.has(def.id)) out.push(...this.askCard(t, def, run, r - 8, item.asks.get(def.id)));
    for (const def of rf.nodes) if (item.replies.has(def.id)) out.push(...this.replyCard(t, def, run, r - 8, item.replies.get(def.id)));
    for (const def of rf.nodes) if (item.lost.has(def.id)) out.push(...this.lostCard(t, def, run, r - 8, item.lost.get(def.id)));
    return div().absolute().inset_0().children(out);
  }

  /**
   * The card under a node of a run that stopped on an API error: "Stopped on an API error" (or on a usage limit), after
   * how many tries and when, the error, Try again, which types a message into the agent's terminal, and Chat. When the
   * node has no terminal now (addressOf), as after a Stop before the run went on, Try again continues the run at the
   * node with the same message, which opens its session again. A click while one is under way does nothing.
   */
  stopCard(t, def, run, btn) {
    const z = this.zoom, b = nodeBox(def), a = run.nodes[def.id].agent;
    const s = this.toScreen({ x: b.x, y: b.y + b.h + 8 });
    const limit = a.kind === "limit";
    const when = [a.tries > 1 ? `after ${a.tries} tries` : "", a.at ? clockOf(a.at) : ""].filter(Boolean).join(" · ");
    const inner = v_flex().size_full().gap(4 * z).p(10 * z).rounded(10 * z).bg(tint(t.blocked, "12")).border(1).border_color(tint(t.blocked, "66"))
      .child(h_flex().gap(6 * z).items_center()
        .child(div().flex_none().font_weight(600).text_color(t.blocked).child(limit ? "Stopped on a usage limit" : "Stopped on an API error"))
        .child(div().min_w(0).text_color(t.muted).whitespace_nowrap().overflow_hidden().text_ellipsis().child(when)))
      .child(div().max_h(36 * z).overflow_hidden().text_color(t.foreground).child(a.text.length > 160 ? `${a.text.slice(0, 159)}…` : a.text))
      .child(h_flex().gap(6 * z).pt(2 * z)
        .child(btn(`stop-retry-${run.id}-${def.id}`, "Try again", (cx) => this.tryAgain(run, def.id, cx), true))
        .child(btn(`stop-switch-${run.id}-${def.id}`, "Switch agent", (cx) => { this.openNodeSettings(def.id, { run }); cx.notify(); }))
        .child(btn(`stop-chat-${run.id}-${def.id}`, "Chat", (cx) => this.showRunAgent(run, def.id, cx))));
    return div().id(`stop-${run.id}-${def.id}`).absolute().left(s.x).top(s.y).w(Math.max(b.w, 320) * z).rounded(10 * z).bg(t.raised ?? t.surface ?? t.background)
      .text_size(11.5 * z).on_mouse_down("left", (_e, cx) => this.grab(cx)).child(inner);
  }

  /** One pull request's line under the title of its run's section, at screen place `at`: a click opens it in the browser. */
  prLine(t, item, pr, at) {
    const z = this.zoom, id = `section-pr-${item.id}-${pr.key}`;
    return h_flex().id(id).absolute().left(at.x).top(at.y).w(at.w).h(PR_LINE.h * z).px(6 * z).gap(8 * z).items_center().rounded(6 * z).text_size(11.5 * z).overflow_hidden()
      .cursor_pointer().hover((el) => el.bg(t.hover)).tooltip(pr.tip)
      .on_hover((on, cx) => { this.prHover = on ? id : this.prHover === id ? null : this.prHover; cx.notify(); })
      .on_mouse_down("left", (_e, cx) => { this.grab(cx); cx.open_url(pr.url); })
      .children(prCells(t, pr, z, item.prCols))
      .when(this.prHover === id && at.w > 560 * z, (el) => el.child(div().flex_none().text_color(t.muted).whitespace_nowrap().child("opens in the browser ↗")));
  }

  /** Try again on a stopped node's card, see stopCard; one at a time for each node. */
  tryAgain(run, id, cx) {
    const key = `${run.id}/${id}`;
    if (this.retrying.has(key)) return;
    this.retrying.add(key);
    this.act(addressOf(run.nodes[id]) ? { action: "retry", run: run.id, node: id } : { action: "continue", run: run.id, node: id, text: TRY_AGAIN })
      .catch((e) => { this.flash = e.message; }).then(() => { this.retrying.delete(key); cx.notify(); });
  }

  /**
   * How much taller than `step` the section of a run is, in canvas units, for the cards under its nodes: STOP_CARD_H for
   * a node that stopped on an API error, and room for the card of each open question, and of each node that waits for
   * your reply, under its node; 0 for none. `item` is the run as readRun gives it.
   */
  sectionGrow(item, step) {
    const { need } = this.boxOf(item);
    return Math.max(item.stops.size ? STOP_CARD_H : 0, need ? LANE.title + LANE.pad + need + 16 - (step - 10) : 0);
  }

  /**
   * The card of a run node's open question, under node `def` (in its section's place) and joined to it by a short
   * line: the question's header and text, a button for each option, which presses that option's number in the agent's
   * terminal, and Chat. A question with several parts has a tab row over the part on the screen; on its Submit tab the
   * card lists each answer, with Submit answers and Cancel. Right after a click on a part, while the next part is
   * read, the card shows the part just answered with the chosen option and "◐ Reading part <n>" in place of the
   * options. A question that one key cannot answer, or a wait with no options, shows a note and Chat only. A min
   * height keeps the card as tall as the tallest part of the same question so far (see steadyHeight).
   * `right` is the section's right edge, which the card keeps inside, and `h` the height it keeps.
   */
  askCard(t, def, run, right, { ask, h: tall }) {
    const z = this.zoom, b = nodeBox(def);
    const left = Math.min(b.x, right - 10 - ASK.w);
    const s = this.toScreen({ x: left, y: b.y + b.h + ASK.gap });
    const joint = this.toScreen({ x: b.x + 40, y: b.y + b.h });
    const chip = (id, text, act, tip = "", solid = false) => h_flex().id(id).h(26 * z).px(12 * z).flex_none().items_center().rounded(13 * z).border(1)
      .border_color(solid ? t.solid : t.border).bg(solid ? t.solid : t.background).when(solid, (el) => el.text_color(t.solid_foreground))
      .text_size(12 * z).font_weight(solid ? 600 : 500).whitespace_nowrap().cursor_pointer().hover((el) => el.bg(solid ? t.solid : t.hover))
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .on_mouse_down("left", (_e, cx) => { this.grab(cx); act(cx); }).child(text);
    const parts = askParts(ask);
    const reading = Boolean(ask.reading) && parts.length > 0;
    const buttons = h_flex().flex_wrap().gap(6 * z).when(reading, (el) => el.justify_between().items_center().child(partReading(t, `ask-reading-${run.id}-${def.id}`, ask, z)));
    const adapter = adapterOf(def.runtime);
    const { picks, send, rows } = shownOptions(ask, adapter);
    const idOf = (i) => `ask-opt-${run.id}-${def.id}-${i}`;
    const act = (i, cx) => { this.grab(cx); this.answer(run, def.id, i, cx); };
    if (!reading && !rows) for (const { o, i } of picks) buttons.child(chip(idOf(i), o.label, (cx) => this.answer(run, def.id, i, cx), o.description || o.label, ask.submit && i === 0));
    if (send) buttons.child(send.off ? chip(idOf(send.i), send.o.label, () => {}, "Pick one or more first", true).opacity(0.5) : chip(idOf(send.i), send.o.label, (cx) => this.answer(run, def.id, send.i, cx), send.o.description, true));
    buttons.child(chip(`ask-chat-${run.id}-${def.id}`, "Chat", (cx) => this.showRunAgent(run, def.id, cx)));
    const text = String(ask.text ?? "");
    const note = askNote(ask, adapter);
    const card = v_flex().id(`ask-${run.id}-${def.id}`).absolute().left(s.x).top(s.y).w(ASK.w * z).p(ASK.pad * z).gap(8 * z).rounded(10 * z)
      .bg(t.raised ?? t.surface ?? t.background).border(2).border_color(t.blocked).shadow_lg()
      .on_mouse_down("left", (_e, cx) => this.grab(cx))
      .child(h_flex().gap(8 * z).items_center()
        .child(div().flex_none().w(8 * z).h(8 * z).rounded(4 * z).bg(t.blocked))
        .child(div().min_w(0).text_size(12.5 * z).font_weight(600).whitespace_nowrap().overflow_hidden().text_ellipsis().child(askTitle(ask, def))))
      .when(parts.length > 0, (el) => el.child(partTabs(t, `ask-tabs-${run.id}-${def.id}`, ask, z)))
      .when(Boolean(ask.submit) && parts.length > 0, (el) => el.child(partAnswers(t, `ask-answers-${run.id}-${def.id}`, ask, z)))
      .when(reading, (el) => el.child(partAnswered(t, `ask-answered-${run.id}-${def.id}`, ask, z)))
      .when(!(ask.submit && parts.length) && !reading, (el) => el.child(div().text_size(13 * z).when(text.length > ASK.text, (x) => x.tooltip(text)).child(cut(text, ASK.text))))
      .when(Boolean(note), (el) => el.child(div().text_size(12 * z).text_color(t.muted).child(note)))
      .when(rows, (el) => el.child(optionRows(t, picks, idOf, act, z)))
      .child(buttons)
      .when(tall > askHeight(ask, adapter), (el) => el.min_h(tall * z));
    return [div().absolute().left(joint.x).top(joint.y).w(2 * z).h(ASK.gap * z).bg(t.blocked), card];
  }

  /**
   * The card under a node whose agent ended its turn with no report and waits for your reply, in the question card's
   * look: "<node> waits for your reply", or "<node> was interrupted" after Esc, the agent's last message cut to a few lines (the full text in its tooltip), a
   * reply field with Send, Chat, and "Ask for the report" when the message asks nothing. Send and Ask for the report
   * tell the node through the runner, which types the text into the agent's terminal. The ✕ in its header closes it for
   * this message: the run stays active and still takes the report. Other runtimes give no message.
   * `full`, `text` and `report` are from readRun. For a question whose terminal is gone after a restart, `title` is the
   * question's header and `note` its options; that card has no ✕.
   */
  replyCard(t, def, run, right, { full, text, report, title = "", note = "" }) {
    const z = this.zoom, b = nodeBox(def), key = `${run.id}/${def.id}`;
    const left = Math.min(b.x, right - 10 - ASK.w);
    const s = this.toScreen({ x: left, y: b.y + b.h + ASK.gap });
    const joint = this.toScreen({ x: b.x + 40, y: b.y + b.h });
    const field = this.replies.get(key), message = run.nodes[def.id].reply?.id;
    const input = field ? ifLive(() => Input.new(field)) : null;
    const chip = (id, text, act, solid = false) => h_flex().id(id).h(26 * z).px(12 * z).flex_none().items_center().rounded(13 * z).border(1)
      .border_color(solid ? t.solid : t.border).bg(solid ? t.solid : t.background).when(solid, (el) => el.text_color(t.solid_foreground))
      .text_size(12 * z).font_weight(solid ? 600 : 500).whitespace_nowrap().cursor_pointer().hover((el) => el.bg(solid ? t.solid : t.hover))
      .on_mouse_down("left", (_e, cx) => { this.grab(cx); act(cx); }).child(text);
    const buttons = h_flex().flex_wrap().gap(6 * z).child(chip(`reply-chat-${run.id}-${def.id}`, "Chat", (cx) => this.showRunAgent(run, def.id, cx)));
    if (report) buttons.child(chip(`reply-report-${run.id}-${def.id}`, "Ask for the report", (cx) => this.reply(run.id, def.id, reportAsk(run, def.id), cx)));
    const card = v_flex().id(`reply-${run.id}-${def.id}`).absolute().left(s.x).top(s.y).w(ASK.w * z).p(ASK.pad * z).gap(8 * z).rounded(10 * z)
      .bg(t.raised ?? t.surface ?? t.background).border(2).border_color(t.blocked).shadow_lg()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(h_flex().gap(8 * z).items_center()
        .child(div().flex_none().w(8 * z).h(8 * z).rounded(4 * z).bg(t.blocked))
        .child(div().min_w(0).text_size(12.5 * z).font_weight(600).whitespace_nowrap().overflow_hidden().text_ellipsis().child(title || `${titleOf(def)} ${replyWords(run, def.id)}`))
        .child(div().flex_1())
        .when(!title, (el) => el.child(h_flex().id(`reply-close-${run.id}-${def.id}`).w(REPLY_CLOSE * z).h(REPLY_CLOSE * z).flex_none().rounded(REPLY_CLOSE * z / 2).items_center().justify_center()
          .bg(t.hover).text_color(t.foreground).cursor_pointer().hover((el) => el.bg(t.selected ?? t.border)).tooltip("Close. The run stays active and still takes the report.").child(icon("close", 12 * z))
          .on_mouse_down("left", (_e, cx) => { this.grab(cx); this.dismissReply(run.id, def.id, message, cx); }))))
      .when(Boolean(text), (el) => el.child(div().text_size(13 * z).when(full !== text, (x) => x.tooltip(full)).child(text)))
      .when(Boolean(note), (el) => el.child(div().text_size(12 * z).text_color(t.muted).child(note)))
      .child(h_flex().gap(6 * z).items_center()
        .child(h_flex().id(`reply-field-${run.id}-${def.id}`).flex_1().min_w(0).h(28 * z).px(10 * z).items_center().rounded(8 * z).border(1).border_color(t.border)
          .bg(t.canvas ?? t.background).text_size(12.5 * z).overflow_hidden().child(input ?? div().text_color(t.muted).child(`Reply to ${titleOf(def)}`)))
        .child(chip(`reply-send-${run.id}-${def.id}`, "Send", (cx) => input && this.reply(run.id, def.id, textIn(field), cx, true), true)))
      .child(buttons);
    return [div().absolute().left(joint.x).top(joint.y).w(2 * z).h(ASK.gap * z).bg(t.blocked), card];
  }

  /**
   * The card under a node whose agent a restart ended and that was not resumed: the reason, Continue, which starts it
   * again in a new round of this run, and Chat.
   */
  lostCard(t, def, run, right, { why }) {
    const z = this.zoom, b = nodeBox(def);
    const s = this.toScreen({ x: Math.min(b.x, right - 10 - ASK.w), y: b.y + b.h + ASK.gap });
    const joint = this.toScreen({ x: b.x + 40, y: b.y + b.h });
    const chip = (id, text, act, solid = false) => h_flex().id(id).h(26 * z).px(12 * z).flex_none().items_center().rounded(13 * z).border(1)
      .border_color(solid ? t.solid : t.border).bg(solid ? t.solid : t.background).when(solid, (el) => el.text_color(t.solid_foreground))
      .text_size(12 * z).font_weight(solid ? 600 : 500).whitespace_nowrap().cursor_pointer().hover((el) => el.bg(solid ? t.solid : t.hover))
      .on_mouse_down("left", (_e, cx) => { this.grab(cx); act(cx); }).child(text);
    const card = v_flex().id(`lost-${run.id}-${def.id}`).absolute().left(s.x).top(s.y).w(ASK.w * z).p(ASK.pad * z).gap(8 * z).rounded(10 * z)
      .bg(t.raised ?? t.surface ?? t.background).border(2).border_color(t.blocked).shadow_lg()
      .on_mouse_down("left", (_e, cx) => this.grab(cx))
      .child(h_flex().gap(8 * z).items_center()
        .child(div().flex_none().w(8 * z).h(8 * z).rounded(4 * z).bg(t.blocked))
        .child(div().min_w(0).text_size(12.5 * z).font_weight(600).whitespace_nowrap().overflow_hidden().text_ellipsis().child(`${titleOf(def)} was not resumed`)))
      .child(div().text_size(13 * z).child(sentence(why)))
      .child(div().text_size(12 * z).text_color(t.muted).child("Continue starts it again in this run."))
      .child(h_flex().gap(6 * z)
        .child(chip(`lost-continue-${run.id}-${def.id}`, "Continue", (cx) => this.goOn(run, def.id, cx), true))
        .child(chip(`lost-chat-${run.id}-${def.id}`, "Chat", (cx) => this.showRunAgent(run, def.id, cx))));
    return [div().absolute().left(joint.x).top(joint.y).w(2 * z).h(ASK.gap * z).bg(t.blocked), card];
  }

  /** Continue on the card of an agent that was not resumed, see lostCard; one at a time for each node. */
  goOn(run, id, cx) {
    const key = `${run.id}/${id}`;
    if (this.retrying.has(key)) return;
    this.retrying.add(key);
    this.act({ action: "continue", run: run.id, node: id, text: CARRY_ON })
      .catch((e) => { this.flash = e.message; }).then(() => { this.retrying.delete(key); cx.notify(); });
  }

  /**
   * The line over the canvas that says once that Agent Flows starts with Herdr now (startup.js), in a list of one. Its ✕
   * closes it on every canvas, for good.
   */
  startRow(t) {
    const notice = this.locked ? null : shared(NOTICE);
    if (!notice?.open) return [];
    return [h_flex().id("canvas-startup").flex_none().px(14).py(4).gap(12).items_center().text_size(12.5).bg(t.background).border_b(1).border_color(t.border)
      .child(h_flex().flex_1().min_w(0).flex_wrap().gap_x(16).gap_y(2)
        .child(div().font_weight(600).child("Agent Flows now starts with Herdr"))
        .child(div().min_w(0).text_color(t.muted).child(`In the layout ${notice.layout}, and in each other layout that you use. Agents that a restart stopped then go on by themselves. To turn it off, set "autoResume": false in config.json.`)))
      .child(iconButton("canvas-startup-close", "close", "Close", (_e, cx) => { closeNotice(); cx.notify(); }, { small: true }))];
  }

  /**
   * The line over the canvas after a restart of Herdr, in a list of one: which agents of this canvas's runs were resumed
   * and which were not (resumeSummary in recover.js). The ✕ closes it for all runs. Empty with nothing to say.
   */
  resumeRow(t) {
    const sum = this.locked ? null : this.index.resumes;
    if (!sum) return [];
    const names = (list) => list.slice(0, 8).map((x) => `#${x.run} ${x.title}`).join(", ") + (list.length > 8 ? ` and ${list.length - 8} more` : "");
    const parts = h_flex().flex_1().min_w(0).flex_wrap().gap_x(16).gap_y(2).child(div().font_weight(600).child("Herdr restarted"));
    const none = !sum.ok.length, waits = sum.total > sum.ok.length + sum.bad.length;
    if (!none || waits) parts.child(div().text_color(none ? t.muted : t.done ?? t.foreground).child(`${none ? "" : "✓ "}Resumed ${sum.ok.length} of ${sum.total} agent${sum.total === 1 ? "" : "s"}${none ? "" : `: ${names(sum.ok)}`}`));
    if (sum.bad.length) parts.child(div().text_color(t.blocked).child(`● Not resumed: ${names(sum.bad)}`));
    return [h_flex().id("canvas-resumes").flex_none().px(14).py(4).gap(12).items_center().text_size(12.5).bg(t.background).border_b(1).border_color(t.border)
      .child(parts)
      .child(iconButton("canvas-resumes-close", "close", "Close", (_e, cx) => {
        Promise.all(this.canvasRuns().filter((run) => run.resumes).map((run) => this.act({ action: "resumes-seen", run: run.id }))).catch((e) => { this.flash = e.message; }).then(() => cx.notify());
      }, { small: true }))];
  }

  /**
   * Makes the reply field of each card under a node of this canvas's runs that waits for your reply, releases the field
   * of each card that went, and makes a field that Herdr released again with its text. Only tendFields calls it. True
   * when a field came or went.
   */
  syncReplies() {
    this.prepare();
    const want = new Map();
    for (const { id, replies } of this.index.items.values()) for (const [node, { def, message }] of replies) want.set(`${id}/${node}`, [id, def, message]);
    let changed = false;
    for (const [key, st] of [...this.replies]) {
      if (want.has(key) && !isDead(st)) continue;
      this.replies.delete(key);
      this.drop(st);
      changed = true;
    }
    for (const [key, message] of [...this.replyTo]) {
      if (want.get(key)?.[2] === message) continue;
      this.replyTo.delete(key);
      this.drafts.delete(key);
    }
    for (const [key, [runId, d, message]] of want) {
      this.replyTo.set(key, message);
      if (this.replies.has(key)) continue;
      const field = this.watchFocus(InputState.new({ placeholder: `Reply to ${titleOf(d)}` }));
      const mine = () => this.replies.get(key) === field;
      if (this.drafts.has(key)) field.set_value(this.drafts.get(key));
      field.on("change", () => {
        const text = mine() ? textIn(field, null) : null;
        if (text !== null) this.drafts.set(key, text);
      });
      field.on("submit", (_e, cx) => { if (mine()) this.reply(runId, d.id, textIn(field), cx, true); });
      this.replies.set(key, field);
      changed = true;
    }
    return changed;
  }

  /**
   * Makes the reply fields (see syncReplies), and makes each other text state of the canvas that Herdr released again.
   * True when one changed. The view's watchRunner calls it, never render or a pass: see textstate.js.
   */
  tendFields() {
    let changed = this.canvasSlug ? this.syncReplies() : false;
    if (Object.values(this.fields).some(isDead)) {
      this.bind();
      changed = true;
    }
    if (this.picker && isDead(this.picker.query)) {
      this.picker.query = this.newQuery(this.picker.wire, this.picker.text);
      changed = true;
    }
    const g = this.frameMenu && (this.history.now.groups ?? []).find((x) => x.id === this.frameMenu.id);
    if (g && isDead(this.frameMenu.title)) {
      this.frameMenu.title = this.newTitle(g);
      changed = true;
    }
    return this.pilot.mend() || changed;
  }

  /**
   * Tells node `id` of run `runId` the text through the runner, else the canvas shows why. `typed` says that the text is
   * from the card's field, which a success empties.
   */
  reply(runId, id, text, cx, typed = false) {
    const said = String(text ?? "").trim();
    if (!said) return;
    const key = `${runId}/${id}`, message = this.replyTo.get(key);
    this.act({ action: "tell", run: runId, node: id, text: said }).then(() => { this.flash = ""; if (typed) this.replySent(key, message, said); }, (e) => { this.flash = e.message; }).then(() => cx.notify());
  }

  /** Empties the reply field `key` after its text `said` went out, unless you typed other text since or the card shows a newer message. */
  replySent(key, message, said) {
    if (this.replyTo.get(key) !== message) return;
    const field = this.replies.get(key), draft = this.drafts.get(key) ?? said;
    if ((field ? textIn(field, draft) : draft).trim() !== said) return;
    this.drafts.delete(key);
    if (field) setText(field, "");
  }

  /** Closes the reply card of node `id` of run `runId` through the runner, for the message `reply` that the card shows. */
  dismissReply(runId, id, reply, cx) {
    this.act({ action: "dismiss-reply", run: runId, node: id, reply }).then(() => { this.flash = ""; this.drafts.delete(`${runId}/${id}`); }, (e) => { this.flash = e.message; }).then(() => cx.notify());
  }

  /** Answers a run node's open question with option `i` through the runner; a question that closed shows its reason. */
  answer(run, id, i, cx) {
    this.act({ action: "answer", run: run.id, node: id, option: i, ask: run.nodes[id]?.ask?.id }).then(() => { this.flash = ""; }, (e) => { this.flash = e.message; }).then(() => cx.notify());
  }

  /**
   * A node of a run's section: one line with its icon, name and its state in that run. With the pointer on it, an
   * agent's chat icon and a gear take the state's place, as on the recipe's nodes. The gear opens the same node's
   * settings in the saved workflow, which apply to the next run; a node that the workflow no longer has gets no gear.
   */
  runNodeCard(t, def, run) {
    const z = this.zoom, b = nodeBox(def), s = this.toScreen(b), agent = def.kind === "agent", key = `${run.id}/${def.id}`;
    const st = stateOf(def, run.nodes[def.id], run.status);
    const tool = (id, name, tip, act) => h_flex().id(id).w(24 * z).h(24 * z).flex_none().rounded(12 * z).items_center().justify_center().text_color(t.muted)
      .cursor_pointer().hover((x) => x.bg(t.hover).text_color(t.foreground)).tooltip(tip).child(icon(name, 14 * z))
      .on_mouse_down("left", (_e, cx) => { this.grab(cx); act(cx); });
    const tools = [];
    if (this.hoverRun === key) {
      if (agent && run.nodes[def.id]?.round) tools.push(tool(`run-chat-${run.id}-${def.id}`, "chat", `Open its chat in run #${run.number}`, (cx) => this.showRunAgent(run, def.id, cx)));
      if (!this.locked && this.history.now.nodes.some((n) => n.id === def.id)) {
        tools.push(tool(`run-gear-${run.id}-${def.id}`, "gear", "Settings of the workflow's node", (cx) => { this.openNodeSettings(def.id, { run }); cx.notify(); }));
      }
    }
    const nodeLit = Boolean(this.highlight && Date.now() < this.highlight.until && this.highlight.runs?.has(run.id) && this.highlight.node === def.id);
    const litInk = nodeLit ? t[this.highlight.tone] ?? t.accent : null;
    let card = h_flex().id(`run-${run.id}-${def.id}`).absolute().left(s.x).top(s.y).w(b.w * z).h(b.h * z).rounded((agent ? 10 : b.h / 2) * z).pl(12 * z).pr((tools.length ? 5 : 12) * z).gap(8 * z)
      .items_center().bg(nodeLit ? tint(litInk, "1c") : (t.raised ?? t.surface ?? t.background)).border(nodeLit || stoppedAt(run, def.id) || openAsk(run, def.id) || openReply(run, def.id) ? 2 : 1).border_color(nodeLit ? litInk : (st.ink === "working" || st.ink === "blocked" ? t[st.ink] : t.border))
      .tooltip(agent ? `${subtitle(def)} · ${st.text}` : st.text).cursor_pointer()
      .on_hover((h, cx) => {
        const next = h ? key : this.hoverRun === key ? null : this.hoverRun;
        if (next === this.hoverRun) return;
        this.hoverRun = next;
        cx.notify();
      })
      .on_mouse_down("left", (_e, cx) => { this.grab(cx); openNodeDialog({ run: run.id, node: def.id, canvas: this.canvasSlug, runsDir: this.runsDir }); })
      .child(agent ? this.logo(t, def, 16 * z) : this.pillMark(t, def, z))
      .child(div().flex_1().min_w(0).text_size(12.5 * z).font_weight(agent ? 600 : 500).whitespace_nowrap().overflow_hidden().text_ellipsis().child(titleOf(def)));
    if (tools.length) card = card.child(h_flex().gap(1).flex_none().children(tools));
    else if (stateLabel(st, agent)) card = card.child(div().flex_none().text_size(11.5 * z).text_color(t[st.ink] ?? t.muted).whitespace_nowrap().child(stateLabel(st, agent)));
    return card;
  }

  /** What a run waits on or does now, in a few words; a done or stopped run gives its status. */
  runWords(run) {
    if (!ACTIVE.includes(run.status)) return run.status;
    const by = (pred) => run.flow.nodes.filter((d) => pred(run.nodes[d.id] ?? {}, d)).map((d) => titleOf(d));
    const waits = by((n, d) => n.state === "needs" || n.asks || (d.kind === "gate" && n.state === "waiting"));
    const lost = run.flow.nodes.find((d) => openLost(run, d.id));
    if (lost && titleOf(lost) === waits[0]) return `${waits[0]} was not resumed`;
    const stopped = stoppedNodes(run).map((d) => titleOf(d));
    const replies = run.flow.nodes.filter((d) => openReply(run, d.id) && !run.nodes[d.id].asks);
    if (waits.length) return stopped[0] === waits[0] ? `${waits[0]} needs you` : replies[0] && titleOf(replies[0]) === waits[0] ? `${waits[0]} ${replyWords(run, replies[0].id)}` : `${waits[0]} waits for you`;
    const stuck = run.flow.nodes.find((d) => isWorking(run, run.nodes[d.id]) && run.nodes[d.id].agent);
    if (stuck) return agentLine(titleOf(stuck), run.nodes[stuck.id].agent);
    return workLine(run)?.text ?? run.status;
  }

  /** Opens the chat of node `id`'s agent in `run`. An agent whose terminal ended opens its session again. */
  showRunAgent(run, id, cx) {
    cx.spawn(async (cx) => {
      try {
        await openAgentChat(run, id, this.canvasSlug, cx);
        if (run.status === "done") this.onAction?.({ action: "touch", run: run.id });
      } catch (e) {
        this.flash = e.message;
      }
      cx.notify();
    });
  }


  /** The bar over the canvas while several nodes are selected. */
  selectionBar(t) {
    const n = this.selectedIds().length;
    return h_flex().absolute().top(12).left(0).right(0).justify_center()
      .child(h_flex().id("selection-bar").gap(4).p(4).items_center().rounded(9).bg(t.popover ?? t.background).border(1).border_color(t.border).shadow_lg()
        .on_mouse_down("left", (_e, cx) => this.grab(cx))
        .child(div().px(10).text_size(12.5).text_color(t.muted).child(`${n} nodes selected`))
        .child(button("sel-group", "Group  ⌃G", (_e, cx) => { this.groupPicked(); cx.notify(); }))
        .child(button("sel-duplicate", "Duplicate  ⌃D", (_e, cx) => { this.duplicatePicked(); cx.notify(); }))
        .child(button("sel-delete", "Delete", (_e, cx) => { this.removePicked(); cx.notify(); }, { danger: true })));
  }

  /** An agent's icon: Herdr's own for its runtime, else its 2 letters. */
  logo(t, n, size) {
    return agentIcon(t, n.runtime, size);
  }

  /** The terminal of node `id`'s agent in its newest run, or null: what the chat icon shows. */
  agentAddress(id) {
    return this.lastRunOf(id)?.nodes[id]?.terminal ?? null;
  }

  /** The newest run of this canvas that has node `id`, or null. */
  lastRunOf(id) { return this.index.last.get(id) ?? null; }

  /**
   * A node on the canvas: its icon, title, and at the top right a chat icon (agents) and a gear; under them its model
   * and effort, and its state in the newest run. A press on the body selects it or starts a drag. In a pilot review a
   * marked node gets a colored border, and markTag draws its tag, so the tag does not take the title's room.
   */
  nodeCard(t, n, bad, mark = null) {
    const z = this.zoom, b = nodeBox(n), s = this.toScreen(b);
    const sel = !this.locked && (this.sel?.node === n.id || this.picked.has(n.id));
    const near = !this.locked && !mark && (sel || this.hoverNode === n.id);
    const agent = n.kind === "agent";
    const ms = PilotView.markStyle(t, mark?.mark);
    const at = this.layout().states.get(n.id), inOpen = Boolean(at?.open);
    const st = inOpen ? null : at ? at.state : collapsedNodeState(n, [], this.lastRunOf(n.id));
    let card = v_flex().id(`node-${n.id}`).absolute().left(s.x).top(s.y).w(b.w * z).min_h(b.h * z).rounded((agent ? 10 : b.h / 2) * z)
      .bg(t.raised ?? t.surface ?? t.background).border(sel || ms || (!inOpen && st?.ink === "blocked") ? 2 : 1).border_color(ms?.ink ?? (sel ? t.accent : bad || (!inOpen && st?.ink === "blocked") ? t.blocked : t.border)).cursor_move()
      .on_mouse_down("left", (e, cx) => this.nodeDown(n.id, e, cx))
      .on_mouse_down("right", (e, cx) => this.nodeRight(n.id, e, cx));
    if (ms?.dashed) card = card.border_dashed();
    if (mark?.mark === "dropped") card = card.opacity(0.55);
    const tool = (name, tip, act, on = false) => h_flex().id(`node-${name}-${n.id}`).w(24 * z).h(24 * z).flex_none().rounded(12 * z).items_center().justify_center()
      .text_color(on ? t.foreground : t.muted).when(on, (x) => x.bg(tint(t.accent, "38"))).cursor_pointer().hover((x) => x.bg(t.hover).text_color(t.foreground)).tooltip(tip)
      .child(icon(name, 14 * z))
      .on_mouse_down("left", (e, cx) => { this.grab(cx); act(e, cx); });
    const lead = agent ? this.logo(t, n, 16 * z) : this.pillMark(t, n, z);
    const head = h_flex().h((b.h - 2) * z).pl((agent ? 12 : 12) * z).pr((near ? 5 : 12) * z).gap(8 * z).items_center()
      .child(lead)
      .child(div().flex_1().min_w(0).text_size(12.5 * z).font_weight(agent ? 600 : 500).whitespace_nowrap().overflow_hidden().text_ellipsis().child(titleOf(n)));
    if (near) {
      const icons = h_flex().gap(1).flex_none();
      if (agent) icons.child(tool("chat", "Open its chat", (_e, cx) => { this.select({ node: n.id }); this.showAgent(n.id, cx); cx.notify(); }));
      icons.child(tool("gear", "Settings", () => { this.select({ node: n.id }); this.openNodeSettings(n.id); }));
      head.child(icons);
    } else if (st && !ms && stateLabel(st, agent || (st.count ?? 0) > 1)) {
      const short = stateLabel(st, agent || (st.count ?? 0) > 1);
      head.child(div().flex_none().text_size(11.5 * z).text_color(t[st.ink] ?? t.muted).whitespace_nowrap().child(short));
    }
    card = card.child(head);
    if (sel && agent && this.sel?.node === n.id) {
      card = card.child(div().pl(36 * z).pr(12 * z).pb(8 * z).mt(-6 * z).text_size(11.5 * z).text_color(t.muted).whitespace_nowrap().overflow_hidden().text_ellipsis()
        .child([subtitle(n), st ? stateLabel(st, true) : ""].filter(Boolean).join(" · ")));
    }
    return card;
  }

  /**
   * A marked node's tag in a pilot review, on the node's top edge at the right, over the canvas color. The canvas draws
   * it after every node, as it draws the pins, so the node's border does not cover it. The node keeps its size.
   */
  markTag(t, n, mark) {
    const ms = PilotView.markStyle(t, mark?.mark);
    if (!ms) return null;
    const z = this.zoom, b = nodeBox(n), s = this.toScreen(b);
    const tag = div().px(7 * z).h(18 * z).rounded(9 * z).bg(t.canvas ?? t.background).border(1).border_color(ms.ink)
      .text_size(10.5 * z).text_color(ms.ink).whitespace_nowrap().flex().items_center().child(ms.tag);
    return h_flex().absolute().left(s.x).top(s.y - 9 * z).w(b.w * z).h(18 * z).pr(14 * z).justify_end()
      .when(mark.mark === "dropped", (x) => x.opacity(0.55)).child(tag);
  }

  /** The short colored mark at the start of a Request, an Approval or a Ready for review pill. */
  pillMark(t, n, z) {
    const text = { request: "IN", gate: "OK", end: "PR" }[n.kind] ?? "··";
    const ink = n.kind === "gate" ? t.blocked : n.kind === "end" ? t.done : t.muted;
    return div().flex_none().text_size(10.5 * z).font_weight(700).text_color(ink).child(text);
  }

  /** A box drawn over the canvas at a point, kept inside the canvas. */
  popup(t, id, at, w, h) {
    const x = Math.max(8, Math.min(at.x, this.size.width - w - 8)), y = Math.max(8, Math.min(at.y, this.size.height - h - 8));
    return v_flex().id(id).absolute().left(x).top(y).w(w).p(6).rounded(10).bg(t.popover ?? t.background).border(1).border_color(t.border).shadow_lg()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_mouse_down("right", (_e, cx) => cx.stop_propagation()).on_scroll_wheel((_e, cx) => cx.stop_propagation());
  }

  nodeMenu(t) {
    const n = this.history.now.nodes.find((x) => x.id === this.menu.node);
    if (!n) return div();
    const item = (id, text, run, ink = t.foreground) => h_flex().id(id).h(30).px(10).items_center().rounded(6).cursor_pointer().text_size(13).text_color(ink).hover((x) => x.bg(t.hover))
      .child(text).on_click((_e, cx) => { this.menu = null; run(cx); this.focusCanvas(); cx.notify(); });
    const box = this.popup(t, "node-menu", this.menu.at, 210, 130);
    box.child(item("menu-duplicate", "Duplicate  ⌃D", () => this.duplicate(n.id)));
    if (n.kind === "agent") box.child(item("menu-save", "Save as my node", (cx) => cx.spawn(async (cx) => { await this.saveAsMine(n.id).catch((e) => { this.flash = e.message; }); cx.notify(); })));
    box.child(item("menu-delete", "Delete  ⌫", () => {
      this.edit(removeNode(this.history.now, n.id));
      if (this.sel?.node === n.id) this.select(null);
    }, t.blocked));
    return box;
  }

  pickerBox(t) {
    const list = this.entries();
    const p = this.picker;
    p.index = Math.min(p.index, Math.max(0, list.length - 1));
    const box = this.popup(t, "picker", p.at, PICKER_W, 60 + list.length * 34 + 90)
      .on_key_down((e, cx) => {
        if (e.keystroke === "down") p.index = Math.min(list.length - 1, p.index + 1);
        else if (e.keystroke === "up") p.index = Math.max(0, p.index - 1);
        else if (e.keystroke === "escape") { this.picker = null; this.focusCanvas(); }
        else return;
        cx.stop_propagation();
        cx.notify();
      });
    box.child(h_flex().h(36).px(10).gap(8).items_center().rounded(7).bg(t.canvas ?? t.background).border(1).border_color(t.accent)
      .child(div().text_color(t.muted).child("⌕"))
      .child(div().flex_1().min_w(0).text_size(13).child(drawInput(p.query, () => hintText(queryHint(p.wire)))))
      .child(div().text_size(11).text_color(t.muted).child(p.wire ? `takes ${p.type ?? "any"}` : "")));
    let group = null;
    list.forEach((x, i) => {
      if (x.group !== group) {
        group = x.group;
        box.child(div().px(10).pt(8).pb(3).text_size(11).text_color(t.dim ?? t.muted).child(group));
      }
      const row = h_flex().id(`pick-${i}`).h(34).px(10).gap(9).items_center().rounded(6).cursor_pointer()
        .bg(i === p.index ? t.selection ?? t.hover : t.popover ?? t.background).hover((y) => y.bg(t.hover))
        .child(this.badge(t, x.node, 20))
        .child(div().flex_1().min_w(0).text_size(13).child(x.label))
        .child(div().text_size(11.5).text_color(t.muted).child(x.note ?? ""))
        .on_click((_e, cx) => { this.pick(x); cx.notify(); });
      if (x.spec?.preset) {
        row.child(div().id(`unsave-${i}`).w(20).h(20).rounded(4).flex().items_center().justify_center().text_size(11).text_color(t.muted).hover((y) => y.bg(t.border)).tooltip("Remove from Your nodes").child("✕")
          .on_mouse_down("left", (_e, cx) => {
            cx.stop_propagation();
            cx.spawn(async (cx) => { await remove(`${this.nodesDir}/${x.spec.preset.file}`).catch(() => {}); await this.loadPresets(); cx.notify(); });
          }));
      }
      box.child(row);
    });
    if (!list.length) box.child(div().px(10).py(8).text_size(12.5).text_color(t.muted).child("No node takes this."));
    box.child(h_flex().gap(12).px(10).pt(8).pb(2).text_size(11.5).text_color(t.dim ?? t.muted).child("↵ add").child("↑↓ move").child("esc close"));
    return box;
  }

  // ---- the settings dialog ---------------------------------------------------------------------------------------

  /**
   * Opens the settings dialog of node `id`: its fields, and the wires into and out of it. From a run's agent node,
   * `run` opens the dialog with that run's current runtime, model, effort and permission mode and a scope toggle to
   * switch the run's node, update both the run and the workflow, or edit the workflow only.
   */
  openNodeSettings(id, { run = null, defaultScope = "run" } = {}) {
    const f = this.history.now, wfNode = f.nodes.find((x) => x.id === id);
    const copy = run?.flow?.nodes.find((x) => x.id === id) ?? null;
    const n = wfNode ?? (copy?.kind === "agent" ? copy : null);
    if (!n || (this.locked && !copy)) return;
    const title = (nid) => titleOf(f.nodes.find((x) => x.id === nid) ?? { kind: "agent" });
    const values = { title: n.title ?? "", waits: {} };
    if (n.kind === "request") Object.assign(values, { folder: n.folder ?? "", base: n.base ?? "" });
    const runAgent = Boolean(copy && copy.kind === "agent");
    if (n.kind === "agent") {
      const src = runAgent ? copy : n;
      Object.assign(values, {
        template: n.template, runtime: src.runtime || "claude", model: src.model ?? "", effort: src.effort ?? "", permission: src.permission ?? "",
        tools: [...(n.tools ?? [])], instructions: n.instructions ?? "", start: n.start ?? "together", busy: n.busy ?? "hold",
      });
    }
    const wf = workflowsOf(f).find((w) => w.nodes.includes(id));
    const kindName = n.kind === "agent" ? (n.template === "custom" ? "Agent node" : `${TEMPLATES[n.template]?.title ?? "Agent"} node`) : titleOf({ ...n, title: "" });
    const runScope = runAgent ? { run: run.id, number: run.number, active: switchRestarts(run, id), defaultScope: wfNode ? defaultScope : "run", hasWorkflow: Boolean(wfNode) } : null;
    const note = !runScope && copy ? [
      `You change the ${titleOf(n)} of ${wf ? `the workflow ${wf.title}` : "this canvas"}. A change applies to the next run.`,
      `Run #${run.number} keeps the copy it started with: ${copy.kind === "agent" ? `${runtimeOf(copy.runtime || "claude")?.name ?? copy.runtime} · ${subtitle(copy)}` : titleOf(copy)}.`,
    ] : null;
    this.settingsToken = openSettings({
      kind: "node", canvas: this.canvasSlug, id, agent: n.kind === "agent", badge: { request: "IN", gate: "OK", end: "PR" }[n.kind] ?? null,
      defaultTitle: titleOf({ ...n, title: "" }), subtitle: `${kindName} · ${runScope ? `run #${run.number}` : wf ? `workflow ${wf.title}` : "in no workflow"}`, values, ...(runScope ? { runScope } : {}), ...(note ? { note } : {}),
      ...(n.kind === "request" ? { baseFolder: f.folder ?? "", canvasBase: f.base ?? "" } : {}),
      inputs: wfNode ? wiresInto(f, id).map((w) => ({ id: w.id, name: w.name, fromTitle: title(w.from), loop: Boolean(w.loop), wait: w.wait })) : [],
      outputs: wfNode ? wiresFrom(f, id).map((w) => ({ id: w.id, name: w.name, toTitle: title(w.to), when: w.when })) : [],
      problems: wfNode ? this.problems().filter((p) => p.node === id).map((p) => p.text) : [],
    });
  }

  /** Opens the settings dialog of the wire with id `wid`. */
  openWireSettings(wid) {
    const f = this.history.now, w = f.wires.find((x) => x.id === wid);
    if (!w || this.locked) return;
    const from = f.nodes.find((x) => x.id === w.from), to = f.nodes.find((x) => x.id === w.to);
    const back = goesBack({ ...f, wires: f.wires.filter((x) => x.id !== wid) }, w.from, w.to);
    const preset = outputsOf(from).find((o) => o.name === w.name);
    this.settingsToken = openSettings({
      kind: "wire", canvas: this.canvasSlug, id: wid, loop: back, lockedType: Boolean(preset),
      fromTitle: titleOf(from ?? { kind: "agent" }), toTitle: titleOf(to ?? { kind: "agent" }), fromAgent: from?.kind === "agent", toAgent: to?.kind === "agent",
      values: { name: w.name, type: w.type, send: w.send, when: w.when, use: w.use, loop: w.loop ?? (back ? { mode: "variable", max: 3 } : null) },
      problems: this.problems().filter((p) => p.wire === f.wires.indexOf(w)).map((p) => p.text),
    });
  }

  /** Opens the settings dialog of this canvas's pilot, with the values `p` in it. */
  openPilotSettings(p = this.history.now.pilot ?? {}) {
    const st = this.pilot.stateWords?.(theme())?.text ?? "";
    this.settingsToken = openSettings({
      kind: "pilot", canvas: this.canvasSlug, id: "pilot", subtitle: `This canvas's pilot${st ? ` · ${st}` : ""}`,
      chat: "One chat that carries on until you start a new one",
      values: { runtime: p.runtime || "claude", model: p.model ?? "", effort: p.effort ?? "", permission: p.permission ?? "", instructions: p.instructions ?? "" },
      problems: this.problems().filter((x) => x.text.startsWith("The pilot:")).map((x) => x.text),
    });
  }

  /** Opens the settings dialog of the canvas: its name, description and folder; `folder` puts another in the box. */
  openCanvasSettings({ folder } = {}) {
    const f = this.history.now;
    if (this.locked) return;
    const now = folder ?? f.folder ?? "";
    const flows = workflowsOf(f);
    this.settingsToken = openSettings({
      kind: "canvas", canvas: this.canvasSlug, id: "canvas", space: f.space?.name ?? null,
      subtitle: `Canvas · ${flows.length} workflow${flows.length === 1 ? "" : "s"} · ${f.nodes.length} node${f.nodes.length === 1 ? "" : "s"}`,
      values: { name: f.name, description: f.description ?? "", folder: now, base: f.base ?? "" }, baseFolder: now,
    });
  }

  /**
   * Applies what a settings dialog this editor opened saved, as one edit; true when it took one. A node's Delete,
   * Duplicate and Save as my node act on the node; its gear on an output opens that wire's settings next.
   */
  applySettings(r, cx) {
    if (!r || r.token !== this.settingsToken) return false;
    this.settingsToken = null;
    const f = this.history.now, v = r.values ?? {};
    if (r.kind === "node") {
      const { waits = {}, openWire, scope, ...patch } = v;
      if (r.run && r.action === "save" && (scope === "run" || scope === "both")) {
        this.act({ action: "switch", run: r.run, node: r.id, runtime: patch.runtime, model: patch.model ?? "", effort: patch.effort ?? "", permission: patch.permission ?? "" })
          .catch((e) => { this.flash = e.message; }).then(() => cx.notify());
        if (scope === "run") return true;
      }
      const n = f.nodes.find((x) => x.id === r.id);
      if (!n) return Boolean(r.run);
      if (r.action === "delete") { this.edit(removeNode(f, r.id)); this.select(null); this.bind(); return true; }
      if (r.action === "duplicate") { this.duplicate(r.id); return true; }
      if (patch.title !== undefined && !patch.title.trim()) patch.title = "";
      if (patch.base !== undefined) patch.base = refOf(patch.base);
      let next = updateNode(f, r.id, patch);
      next = { ...next, wires: next.wires.map((w) => (waits[w.id] === undefined ? w : { ...w, wait: Boolean(waits[w.id]) })) };
      this.edit(next);
      this.bind();
      if (r.action === "save-mine") cx.spawn(async (cx) => { await this.saveAsMine(r.id).catch((e) => { this.flash = e.message; }); cx.notify(); });
      if (r.action === "open-wire" && openWire) this.openWireSettings(openWire);
      return true;
    }
    if (r.kind === "wire") {
      const i = f.wires.findIndex((x) => x.id === r.id);
      if (i < 0) return false;
      if (r.action === "delete") { this.edit(removeWire(f, i)); this.select(null); return true; }
      const w = f.wires[i];
      const name = freeName(f, w.from, String(v.name ?? w.name).trim().toLowerCase() || w.name, w.id);
      const wire = { ...w, name, type: v.type ?? w.type, send: v.send ?? "", when: String(v.when ?? "").trim(), use: v.use ?? "", ...(v.loop ? { loop: { mode: v.loop.mode, max: v.loop.max } } : {}) };
      if (!v.loop) delete wire.loop;
      this.edit({ ...f, wires: f.wires.map((x, k) => (k === i ? wire : x)) });
      return true;
    }
    if (r.kind === "pilot") {
      if (r.action === "new-chat") {
        const s = this.pilot.session();
        if (s) cx.spawn(async (cx) => { await s.newChat(cx).catch((e) => { this.flash = e.message; }); this.flash = "The pilot starts a new chat with your next message."; cx.notify(); });
        return true;
      }
      this.pilot.pick({ runtime: v.runtime, model: v.model ?? "", effort: v.effort ?? "", permission: v.permission ?? "", instructions: v.instructions ?? "" }, cx);
      return true;
    }
    if (r.kind === "canvas") {
      const next = { ...f, name: String(v.name ?? f.name), description: String(v.description ?? ""), folder: String(v.folder ?? "").trim() || undefined, base: refOf(v.base) || undefined };
      if (!next.folder) delete next.folder;
      if (!next.base) delete next.base;
      this.edit(next);
      this.bind();
      return true;
    }
    return false;
  }

}
