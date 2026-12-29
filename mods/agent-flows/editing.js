// The editor's geometry and edits, as plain functions on a workflow: where each node and port sits, what the pointer is
// over, and the edits (add, move, connect, delete, frames) each giving a new workflow. Positions are in workflow units;
// the editor scales them by its zoom. No Herdr imports: tests load this file as it is.

import { GROUP_COLORS, check, freeName, freeWireId, goesBack, normalize, order, reach, VERSION } from "./flow.js";
import { TEMPLATES, outputsOf } from "./templates.js";

export const WIDTH = { request: 130, gate: 140, end: 120, agent: 210 };
/** A node's height: one row with its icon, name and state. A selected agent node shows its model under it. */
export const NODE_H = 40;
const GRID = 10;
export const LOOP_MAX = 3;

const copy = (flow) => JSON.parse(JSON.stringify(flow));
const snap = (v) => Math.round(v / GRID) * GRID;

/** A node's box: its top left corner, width and height. */
export function nodeBox(node) {
  return { x: node.x, y: node.y, w: WIDTH[node.kind] ?? 200, h: NODE_H };
}

/** Where a node's input point (left edge) or output point (right edge) sits, halfway down. */
export function portPoint(node, side) {
  const b = nodeBox(node);
  return { x: side === "in" ? b.x : b.x + b.w, y: b.y + b.h / 2 };
}

/** A wire's curve from one point to another, as its two control points: out to the right, in from the left. A wire
 *  back to the left within one row dips below its two ends, so it passes under the nodes and not behind them. */
export function curve(a, b) {
  if (b.x >= a.x || Math.abs(b.y - a.y) > 120) {
    const reach = b.x >= a.x ? Math.max(50, (b.x - a.x) / 2) : 150;
    return { a, c1: { x: a.x + reach, y: a.y }, c2: { x: b.x - reach, y: b.y }, b };
  }
  const drop = Math.max(a.y, b.y) + 110;
  return { a, c1: { x: a.x + 120, y: drop }, c2: { x: b.x - 120, y: drop }, b };
}

/** A curve with each of its 4 points moved by `f`, such as from canvas units to the screen. */
export const mapCurve = (k, f) => ({ a: f(k.a), c1: f(k.c1), c2: f(k.c2), b: f(k.b) });

/** Points along a curve, for hit tests and labels. */
export function along(c, steps = 24) {
  const out = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps, u = 1 - t;
    out.push({
      x: u * u * u * c.a.x + 3 * u * u * t * c.c1.x + 3 * u * t * t * c.c2.x + t * t * t * c.b.x,
      y: u * u * u * c.a.y + 3 * u * u * t * c.c1.y + 3 * u * t * t * c.c2.y + t * t * t * c.b.y,
    });
  }
  return out;
}

/** The two ends of a wire in workflow units, or null when a node is missing. */
export function wireEnds(flow, wire) {
  const from = flow.nodes.find((n) => n.id === wire.from), to = flow.nodes.find((n) => n.id === wire.to);
  return from && to ? { a: portPoint(from, "out"), b: portPoint(to, "in") } : null;
}

/** The topmost node under a point, or null. */
export function nodeAt(flow, p) {
  for (let i = flow.nodes.length - 1; i >= 0; i -= 1) {
    const b = nodeBox(flow.nodes[i]);
    if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) return flow.nodes[i].id;
  }
  return null;
}

/** The node whose input or output point (`side`) is nearest a point within `radius`, or null. */
export function portAt(flow, p, side, radius = 14) {
  let best = null, dist = radius;
  for (const n of flow.nodes) {
    if (side === "in" && n.kind === "request") continue;
    if (side === "out" && n.kind === "end") continue;
    const q = portPoint(n, side);
    const d = Math.hypot(q.x - p.x, q.y - p.y);
    if (d <= dist) {
      dist = d;
      best = n.id;
    }
  }
  return best;
}

function segmentDistance(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** The index of the wire nearest a point within `tolerance`, or -1. */
export function wireAt(flow, p, tolerance = 6) {
  let best = -1, dist = tolerance;
  flow.wires.forEach((w, i) => {
    const ends = wireEnds(flow, w);
    if (!ends) return;
    const pts = along(curve(ends.a, ends.b));
    for (let k = 1; k < pts.length; k += 1) {
      const d = segmentDistance(p, pts[k - 1], pts[k]);
      if (d <= dist) {
        dist = d;
        best = i;
      }
    }
  });
  return best;
}

/** A node id not yet taken, and not in `reserved`: the base, else the base with a number. */
export function freeId(flow, base, reserved = []) {
  const taken = new Set([...flow.nodes.map((n) => n.id), ...reserved]);
  if (!taken.has(base)) return base;
  for (let i = 2; ; i += 1) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

/** A new workflow with only its Request. */
export function blank(name = "New workflow") {
  return { version: VERSION, name, description: "", nodes: [{ id: "request", kind: "request", x: 40, y: 80 }], wires: [] };
}

const PRESET_FIELDS = ["template", "runtime", "model", "effort", "permission", "tools", "instructions", "start", "busy"];

const CLAUDE_AGENT = { runtime: "claude", model: "", effort: "", permission: "" };

/**
 * The agent settings a new node of each template starts with: Claude Code with the model, the effort and the permission
 * mode of the person's own setup, so that a new workflow needs one agent program and names no model that can go away.
 */
export const AGENT_DEFAULTS = {
  planner: CLAUDE_AGENT,
  builder: CLAUDE_AGENT,
  verifier: CLAUDE_AGENT,
  custom: CLAUDE_AGENT,
};

/**
 * The workflow with a new node at a point: `kind` request, gate or end, or an agent from `template` with its
 * AGENT_DEFAULTS. A saved node's fields, `preset`, replace the defaults, also when a field is an empty string. The node
 * takes no id in `reserved`.
 */
export function addNode(flow, { kind, template, preset = null }, at, reserved = []) {
  const next = copy(flow);
  const tpl = preset?.template ?? template;
  const base = preset?.name ? slugId(preset.name) : kind === "agent" ? tpl : kind === "gate" ? "ok" : kind === "end" ? "ready" : kind;
  const id = freeId(next, base, reserved);
  const node = { id, kind, x: snap(at.x), y: snap(at.y) };
  if (kind === "agent") {
    Object.assign(node, { template: tpl, ...(AGENT_DEFAULTS[tpl] ?? CLAUDE_AGENT), tools: [], instructions: "", start: "together", busy: "hold" });
    if (preset) {
      for (const k of PRESET_FIELDS) if (preset[k] !== undefined) node[k] = copy(preset[k]);
      node.title = preset.name;
    }
  }
  next.nodes.push(node);
  return { flow: normalize(next), id };
}

const slugId = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/^([^a-z])/, "n-$1").slice(0, 32) || "agent";

/** A saved node: an agent node's fields under a name, to add to any workflow. */
export function presetOf(node, name) {
  const out = { name: String(name || node.title || node.id).slice(0, 60) };
  for (const k of PRESET_FIELDS) if (node[k] !== undefined) out[k] = copy(node[k]);
  return out;
}

/** True when a node (or a node a spec would add) takes a wire that carries `type`: an End takes a pr, a Request none. */
export function takes(node, type) {
  if (node?.kind === "request") return false;
  if (node?.kind === "end") return type === "pr" || type === "any";
  return true;
}

export function moveNode(flow, id, at) {
  const next = copy(flow);
  const n = next.nodes.find((x) => x.id === id);
  if (n) Object.assign(n, { x: snap(at.x), y: snap(at.y) });
  return next;
}

/** The workflow with some of a node's fields changed. */
export function updateNode(flow, id, patch) {
  const next = copy(flow);
  const n = next.nodes.find((x) => x.id === id);
  if (!n) return flow;
  Object.assign(n, copy(patch));
  return settleLoops(normalize(next));
}

/**
 * The workflow with its loop marks true to its wires: a wire stays a loop only while it goes back to a node that
 * reaches it, and a circle with no loop gets one on its wire that goes furthest back to the left.
 */
export function settleLoops(flow) {
  const next = copy(flow);
  for (const w of next.wires) {
    if (w.loop && !goesBack({ ...next, wires: next.wires.filter((x) => x !== w) }, w.from, w.to)) {
      delete w.loop;
      w.wait = true;
    }
  }
  const at = (id) => next.nodes.find((n) => n.id === id);
  for (let guard = 0; guard < next.wires.length && order(next) === null; guard += 1) {
    const circle = next.wires.filter((w) => !w.loop && at(w.from) && at(w.to) && reach(next, w.to).has(w.from));
    if (!circle.length) break;
    const back = (w) => at(w.from).x - at(w.to).x;
    const w = circle.sort((p, q) => back(q) - back(p))[0];
    w.loop = { mode: "variable", max: LOOP_MAX };
    w.wait = false;
  }
  return next;
}

export function removeNode(flow, id) {
  return removeNodes(flow, [id]);
}

export function removeWire(flow, index) {
  const next = copy(flow);
  next.wires.splice(index, 1);
  return settleLoops(next);
}

/** The workflow with a wire's loop set, `{mode, max}`, or taken off with null. */
export function setLoop(flow, index, loop) {
  const next = copy(flow);
  const w = next.wires[index];
  if (!w) return flow;
  if (loop === null) delete w.loop;
  else w.loop = { mode: loop.mode ?? "variable", max: loop.max ?? LOOP_MAX };
  return next;
}

/**
 * The wire a new wire from node `from` starts as: the first output of its template no wire takes yet (its name, type,
 * what to send and when), else for a Request "request", for a gate the name of what goes into it, else "out".
 */
export function newWire(flow, from) {
  const n = flow.nodes.find((x) => x.id === from);
  const taken = new Set(flow.wires.filter((w) => w.from === from).map((w) => w.name));
  const preset = outputsOf(n).find((o) => !taken.has(o.name));
  if (preset) return { name: preset.name, type: preset.type, send: preset.send, when: preset.when };
  const into = n?.kind === "gate" ? flow.wires.find((w) => w.to === from && !w.loop) : null;
  const base = n?.kind === "request" ? "request" : into ? into.name : outputsOf(n)[0]?.name ?? "out";
  const type = n?.kind === "request" ? "text" : n?.kind === "gate" ? "any" : outputsOf(n).find((o) => o.name === base)?.type ?? "text";
  return { name: freeName(flow, from, base), type, send: "", when: "" };
}

/**
 * The workflow with a new wire from node `from` to node `to`, or the problem that stops it. Its name, type and texts
 * come from newWire; a circle it makes gets a loop of up to LOOP_MAX rounds on its wire that goes furthest back to the
 * left (settleLoops), and a loop does not hold its receiver back. Returns `{flow, id}` with the wire's id.
 */
export function connect(flow, from, to) {
  const a = flow.nodes.find((n) => n.id === from), b = flow.nodes.find((n) => n.id === to);
  if (!a || !b) return { flow, problem: "A wire joins two nodes." };
  if (from === to) return { flow, problem: "A wire joins two different nodes." };
  if (a.kind === "end") return { flow, problem: "No wire leaves an End." };
  if (b.kind === "request") return { flow, problem: "No wire goes into a Request." };
  const next = copy(flow);
  const id = freeWireId(next);
  next.wires.push({ id, from, to, ...newWire(next, from), use: "", wait: true });
  const settled = settleLoops(normalize(next));
  const i = settled.wires.findIndex((w) => w.id === id);
  const problem = check(settled).find((p) => p.wire === i);
  return problem ? { flow, problem: problem.text } : { flow: settled, id };
}

/** What a node says under its title: an agent's model and effort, or what the other kinds do. */
export function subtitle(node) {
  if (node.kind === "agent") return [node.model || "default model", node.effort].filter(Boolean).join(" · ");
  return { request: "Your text", gate: "Waits for you", end: "Marks the PR ready" }[node.kind] ?? "";
}

/**
 * Undo and redo over whole workflows. Each edit also keeps `deletes`, the workflow deletes that wait for Save after it
 * (see deleteflow.js); the next edit has the same ones unless it gives others, so an Undo or a Redo changes both.
 */
export class History {
  constructor(flow) {
    this.past = [];
    this.future = [];
    this.now = flow;
    this.waits = new WeakMap();
  }

  /** The workflow deletes of the edit that shows now. */
  get deletes() { return this.waits.get(this.now) ?? []; }

  /** Makes `flow` the edit that shows now. An edit that changes neither the workflow nor `deletes` is none. */
  push(flow, deletes = this.deletes) {
    const was = this.deletes, waits = deletes.length === was.length && deletes.every((d, i) => d === was[i]);
    if (waits && JSON.stringify(flow) === JSON.stringify(this.now)) return;
    if (flow === this.now) flow = { ...flow };
    this.waits.set(flow, deletes);
    this.past.push(this.now);
    if (this.past.length > 100) this.past.shift();
    this.future = [];
    this.now = flow;
  }

  undo() {
    if (this.past.length) {
      this.future.push(this.now);
      this.now = this.past.pop();
    }
    return this.now;
  }

  redo() {
    if (this.future.length) {
      this.past.push(this.now);
      this.now = this.future.pop();
    }
    return this.now;
  }
}


/** The ids of the nodes whose box meets the rectangle between 2 corners, in workflow units. */
export function nodesIn(flow, a, b) {
  const x1 = Math.min(a.x, b.x), x2 = Math.max(a.x, b.x), y1 = Math.min(a.y, b.y), y2 = Math.max(a.y, b.y);
  return flow.nodes.filter((n) => {
    const box = nodeBox(n);
    return box.x <= x2 && box.x + box.w >= x1 && box.y <= y2 && box.y + box.h >= y1;
  }).map((n) => n.id);
}

/** The workflow with each node in `from` (id to its place when the drag began) moved by `dx`, `dy`. */
export function moveNodes(flow, from, dx, dy) {
  const next = copy(flow);
  for (const n of next.nodes) {
    const at = from.get(n.id);
    if (at) Object.assign(n, { x: snap(at.x + dx), y: snap(at.y + dy) });
  }
  return next;
}

/** The workflow without the nodes `ids` and their wires. */
export function removeNodes(flow, ids) {
  const gone = new Set(ids);
  const next = copy(flow);
  next.nodes = next.nodes.filter((n) => !gone.has(n.id));
  next.wires = next.wires.filter((w) => !gone.has(w.from) && !gone.has(w.to));
  if (next.groups) next.groups = next.groups.map((g) => ({ ...g, nodes: g.nodes.filter((id) => !gone.has(id)) })).filter((g) => g.nodes.length);
  return settleLoops(next);
}

/**
 * The canvas with a copy of each node in `ids`, 30 units down and right, and a copy of each wire between them. A
 * copied Request starts a workflow of its own. Returns `{flow, ids}` with the copies' ids, none of them in `reserved`.
 */
export function duplicateNodes(flow, ids, reserved = []) {
  const next = copy(flow);
  const map = new Map();
  for (const n of flow.nodes) {
    if (!ids.includes(n.id)) continue;
    const id = freeId(next, n.id.replace(/-\d+$/, ""), reserved);
    next.nodes.push({ ...copy(n), id, x: n.x + 30, y: n.y + 30 });
    map.set(n.id, id);
  }
  for (const w of flow.wires) {
    if (!map.has(w.from) || !map.has(w.to)) continue;
    next.wires.push({ ...copy(w), id: freeWireId(next), from: map.get(w.from), to: map.get(w.to) });
  }
  return { flow: next, ids: [...map.values()] };
}

// ---- frames ---------------------------------------------------------------------------------------------------------

/** How far a frame reaches past its nodes, and the height of its title bar, in workflow units. */
export const FRAME = { pad: 20, bar: 30 };

/** A frame's box around its nodes: the title bar on top, then the nodes with a padding. */
export function groupBox(flow, group) {
  const boxes = flow.nodes.filter((n) => group.nodes.includes(n.id)).map(nodeBox);
  if (!boxes.length) return null;
  const x = Math.min(...boxes.map((b) => b.x)) - FRAME.pad, y = Math.min(...boxes.map((b) => b.y)) - FRAME.pad - FRAME.bar;
  const w = Math.max(...boxes.map((b) => b.x + b.w)) + FRAME.pad - x, h = Math.max(...boxes.map((b) => b.y + b.h)) + FRAME.pad - y;
  return { x, y, w, h };
}

/** How far a workflow frame's top edge sits above its top node, and above the top of the highest frame in it. */
export const LANE_TOP = { node: 48, frame: 34 };

/**
 * The top edge of the workflow frame around the nodes `ids`: 48 units above the top node, or higher so that its label
 * row sits above the title bar of every frame with a node in the workflow.
 */
export function laneTop(flow, ids) {
  const tops = flow.nodes.filter((n) => ids.includes(n.id)).map((n) => nodeBox(n).y);
  if (!tops.length) return null;
  let top = Math.min(...tops) - LANE_TOP.node;
  for (const g of flow.groups ?? []) {
    if (!g.nodes.some((id) => ids.includes(id))) continue;
    const b = groupBox(flow, g);
    if (b) top = Math.min(top, b.y - LANE_TOP.frame);
  }
  return top;
}

/** The frame of a node, or null. */
export const groupOf = (flow, id) => (flow.groups ?? []).find((g) => g.nodes.includes(id)) ?? null;

/**
 * The workflow with a new frame around the nodes `ids`, which leave the frames they were in. Its color is the first
 * one no frame has yet. Returns `{flow, id}`.
 */
export function groupNodes(flow, ids, title = "Group") {
  const next = copy(flow);
  const live = new Set(next.nodes.map((n) => n.id));
  const members = [...new Set(ids)].filter((id) => live.has(id));
  if (!members.length) return { flow: next, id: null };
  const groups = (next.groups ?? []).map((g) => ({ ...g, nodes: g.nodes.filter((id) => !members.includes(id)) })).filter((g) => g.nodes.length);
  const taken = new Set(groups.map((g) => g.id));
  let id = "group";
  for (let i = 2; taken.has(id); i += 1) id = `group-${i}`;
  const used = groups.map((g) => g.color);
  const color = GROUP_COLORS.find((c) => !used.includes(c)) ?? GROUP_COLORS[groups.length % GROUP_COLORS.length];
  next.groups = [...groups, { id, title, color, nodes: members }];
  return { flow: next, id };
}

/** The workflow without the frame `id`; its nodes stay. */
export function ungroup(flow, id) {
  const next = copy(flow);
  next.groups = (next.groups ?? []).filter((g) => g.id !== id);
  if (!next.groups.length) delete next.groups;
  return next;
}

/** The workflow with some of a frame's fields changed: `title`, `color`. */
export function updateGroup(flow, id, patch) {
  const next = copy(flow);
  const g = (next.groups ?? []).find((x) => x.id === id);
  if (g) {
    if (typeof patch.title === "string") g.title = patch.title;
    if (GROUP_COLORS.includes(patch.color)) g.color = patch.color;
  }
  return next;
}

/** The workflow without the frame `id` and its nodes. */
export function removeGroup(flow, id) {
  const g = (flow.groups ?? []).find((x) => x.id === id);
  return g ? removeNodes(ungroup(flow, id), g.nodes) : copy(flow);
}

/** The frame whose title bar is at point `p`, the last drawn first, or null. */
export function groupBarAt(flow, p) {
  for (const g of [...(flow.groups ?? [])].reverse()) {
    const b = groupBox(flow, g);
    if (b && p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + FRAME.bar) return g;
  }
  return null;
}
