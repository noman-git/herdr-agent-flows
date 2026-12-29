// The changes between a saved workflow and the pilot's draft of it, and the workflow with only the changes the person
// keeps. A change is one node added, removed or changed, one wire added, removed or changed (its type, texts, wait or
// loop), one frame (group) added, removed or changed (its title, color or nodes), the name, the branch new runs start
// from (the canvas's base), or the space. A wire's key is "<from>><to>:<name>". A wire that joins an added or a removed node
// goes with that node's change, so dropping the node drops its wires too; a loop wire is always a change of its own.
// The same holds for a frame: a node the draft adds or removes takes its place in a frame along with it. A new
// workflow's Request is no change: it is always kept.
// No Herdr imports: tests load this file as it is.

import { normalize, VERSION } from "./flow.js";
import { titleOf } from "./templates.js";

const FIELDS = ["kind", "title", "template", "runtime", "model", "effort", "permission", "tools", "instructions", "start", "busy", "base", "folder"];
const LABEL = { kind: "kind", title: "title", template: "template", runtime: "runtime", model: "model", effort: "effort", permission: "permission mode", tools: "tools", instructions: "instructions", start: "start", busy: "input while it works", base: "runs start from", folder: "folder", frame: "frame" };
const WIRE_FIELDS = ["type", "send", "when", "use", "wait", "loop"];
const PINLESS = ["rename", "base", "space", "add-group", "remove-group", "change-group"];
const copy = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export const wireKey = (w) => `${w.from}>${w.to}:${w.name}`;
const ends = (key) => {
  const [from, rest = ""] = key.split(">");
  const i = rest.indexOf(":");
  return { from, to: i < 0 ? rest : rest.slice(0, i), name: i < 0 ? "" : rest.slice(i + 1) };
};

/** The fields of a node that differ between two versions, each `{field, from, to}`; position does not count. */
export function nodeFields(a, b) {
  const out = [];
  for (const f of FIELDS) {
    const x = a[f] ?? (f === "tools" ? [] : "");
    const y = b[f] ?? (f === "tools" ? [] : "");
    if (!same(x, y)) out.push({ field: f, from: x, to: y });
  }
  return out;
}

/** The saved node a workflow node copies: same title as its name and same template, or null. */
function reuseOf(node, presets) {
  return presets.find((p) => node.kind === "agent" && p.name === node.title && p.template === node.template) ?? null;
}

/** True when the draft changes the canvas's space: a different name, clearing or setting space, or two different ids. */
function spaceChanged(a, b) {
  const fromName = a?.name ?? "", toName = b?.name ?? "";
  if (fromName !== toName) return true;
  return Boolean(a?.id && b?.id && a.id !== b.id);
}

/**
 * Every change from `saved` (null for a new workflow) to `draft`, in the draft's order. Each change is
 * `{id, kind, node?, wire?, group?, wires?, fields?, reuse?, from?, to?}`: `id` is "node:<id>",
 * "wire:<from>><to>:<name>", "group:<id>", "flow:name", "flow:base" or "flow:space", the key the pilot gives its reason under. Frame
 * changes come after the node and wire changes, and only when there is a saved workflow.
 */
export function diffFlows(saved, draft, presets = []) {
  const before = saved ?? { name: "", nodes: [], wires: [] };
  const was = new Map(before.nodes.map((n) => [n.id, n]));
  const now = new Map(draft.nodes.map((n) => [n.id, n]));
  const out = [];
  if (saved && (before.name !== draft.name || (before.description ?? "") !== (draft.description ?? ""))) out.push({ id: "flow:name", kind: "rename", from: before.name, to: draft.name });
  if (saved && (before.base ?? "") !== (draft.base ?? "")) out.push({ id: "flow:base", kind: "base", from: before.base ?? "", to: draft.base ?? "" });
  if (saved && spaceChanged(before.space, draft.space)) out.push({ id: "flow:space", kind: "space", from: before.space?.name ?? "", to: draft.space?.name ?? "" });
  const added = new Set(draft.nodes.filter((n) => !was.has(n.id)).map((n) => n.id));
  const removed = new Set(before.nodes.filter((n) => !now.has(n.id)).map((n) => n.id));
  const nodeChange = new Map();
  for (const n of draft.nodes) {
    if (added.has(n.id) && !saved && n.kind === "request") continue;
    if (added.has(n.id)) {
      const reuse = reuseOf(n, presets);
      const c = { id: `node:${n.id}`, kind: "add-node", node: n.id, wires: [], ...(reuse ? { reuse: reuse.name } : {}) };
      nodeChange.set(n.id, c);
      out.push(c);
    } else {
      const fields = nodeFields(was.get(n.id), n);
      if (fields.length) out.push({ id: `node:${n.id}`, kind: "change-node", node: n.id, fields });
    }
  }
  for (const n of before.nodes) {
    if (!removed.has(n.id)) continue;
    const c = { id: `node:${n.id}`, kind: "remove-node", node: n.id, wires: [] };
    nodeChange.set(n.id, c);
    out.push(c);
  }
  const oldWires = new Map(before.wires.map((w) => [wireKey(w), w]));
  const newWires = new Map(draft.wires.map((w) => [wireKey(w), w]));
  const owner = (w, set) => {
    if (w.loop) return null;
    const b = w.to, a = w.from;
    return set.has(b) ? nodeChange.get(b) : set.has(a) ? nodeChange.get(a) : null;
  };
  for (const [k, w] of newWires) {
    const old = oldWires.get(k);
    if (old) {
      const fields = WIRE_FIELDS.filter((f) => !same(old[f], w[f]));
      if (fields.length) out.push({ id: `wire:${k}`, kind: "change-wire", wire: k, fields, from: old.loop?.max ?? null, to: w.loop?.max ?? null });
      continue;
    }
    const c = owner(w, added);
    if (c) c.wires.push(k);
    else out.push({ id: `wire:${k}`, kind: "add-wire", wire: k, loop: w.loop?.max ?? null });
  }
  for (const [k, w] of oldWires) {
    if (newWires.has(k)) continue;
    const c = owner(w, removed);
    if (c) c.wires.push(k);
    else out.push({ id: `wire:${k}`, kind: "remove-wire", wire: k, loop: w.loop?.max ?? null });
  }
  if (saved) out.push(...groupChanges(before, draft, added, removed));
  return out;
}

/** The frame changes: the nodes the draft adds or removes do not count, because their own change carries them. */
function groupChanges(saved, draft, added, removed) {
  const was = new Map((saved.groups ?? []).map((g) => [g.id, g]));
  const now = new Map((draft.groups ?? []).map((g) => [g.id, g]));
  const own = (g) => (g.nodes ?? []).filter((id) => !added.has(id) && !removed.has(id));
  const out = [];
  for (const g of draft.groups ?? []) {
    const old = was.get(g.id);
    if (!old) {
      if (own(g).length) out.push({ id: `group:${g.id}`, kind: "add-group", group: g.id });
      continue;
    }
    const fields = [];
    if ((old.title ?? "") !== (g.title ?? "")) fields.push("title");
    if ((old.color ?? "") !== (g.color ?? "")) fields.push("color");
    if (!same([...own(old)].sort(), [...own(g)].sort())) fields.push("nodes");
    if (fields.length) out.push({ id: `group:${g.id}`, kind: "change-group", group: g.id, fields });
  }
  for (const g of saved.groups ?? []) if (!now.has(g.id) && own(g).length) out.push({ id: `group:${g.id}`, kind: "remove-group", group: g.id });
  return out;
}

/** True for a change that has no node or wire on the canvas, so no pin: the name, the base, the space and the frames. */
export const pinless = (change) => PINLESS.includes(change.kind);

const frameTitle = (flow, id) => {
  const g = flow?.groups?.find((x) => x.id === id);
  return g?.title || id;
};

const titleIn = (flow, id) => {
  const n = flow?.nodes.find((x) => x.id === id);
  return n ? titleOf(n) : id;
};

function wireText(saved, draft, key) {
  const e = ends(key);
  const t = (id) => titleIn(draft?.nodes.some((n) => n.id === id) ? draft : saved, id);
  return { from: e.name ? `${t(e.from)} "${e.name}"` : t(e.from), to: t(e.to) };
}

const show = (v) => (Array.isArray(v) ? v.join(", ") || "none" : v === "" || v === undefined || v === null ? "default" : String(v));

/** A change as one short line for the change list, with the workflow's titles. */
export function changeTitle(change, saved, draft) {
  switch (change.kind) {
    case "rename":
      return change.from === change.to ? "New description" : `Rename the workflow to ${change.to}`;
    case "base":
      return `New runs start from ${change.to || "the repo's work branch"}`;
    case "space":
      return change.to ? `Move the canvas to space ${change.to}` : "Remove the space and save as a template";
    case "add-group":
      return `New frame ${frameTitle(draft, change.group)}`;
    case "remove-group":
      return `Remove the frame ${frameTitle(saved, change.group)}`;
    case "change-group":
      return `Change the frame ${frameTitle(draft, change.group)}: ${change.fields.join(", ")}`;
    case "add-node":
      return change.reuse ? `Reuse ${change.reuse}` : `New node ${titleIn(draft, change.node)}`;
    case "remove-node":
      return `Remove ${titleIn(saved, change.node)}`;
    case "change-node": {
      const short = change.fields.filter((f) => f.field !== "instructions").map((f) => `${LABEL[f.field]} ${show(f.from)} to ${show(f.to)}`);
      const long = change.fields.filter((f) => f.field === "instructions").map((f) => `new ${LABEL[f.field]}`);
      return `Change ${titleIn(draft, change.node)}: ${[...short, ...long].join(", ")}`;
    }
    case "add-wire": {
      const w = wireText(saved, draft, change.wire);
      return change.loop ? `Loop ${w.from} back to ${w.to}, ${change.loop} rounds at most` : `Wire ${w.from} to ${w.to}`;
    }
    case "remove-wire": {
      const w = wireText(saved, draft, change.wire);
      return `Remove the wire ${w.from} to ${w.to}`;
    }
    case "change-wire": {
      const w = wireText(saved, draft, change.wire);
      if (change.fields && !change.fields.includes("loop")) return `Change the wire ${w.from} to ${w.to}: ${change.fields.map((f) => ({ when: "condition", send: "what to send", use: "how to use it" })[f] ?? f).join(", ")}`;
      if (change.to === null) return `${w.from} to ${w.to} is no longer a loop`;
      return change.from === null ? `Loop ${w.from} back to ${w.to}, ${change.to} rounds at most` : `Loop ${w.from} to ${w.to}: ${change.from} to ${change.to} rounds`;
    }
    default:
      return change.id;
  }
}

/**
 * The edits from `a` to `b`, 2 versions of a canvas, in words for a warning: the changes of diffFlows, and those that it
 * leaves out, such as moved nodes. Empty only when both are the same canvas.
 */
export function editsBetween(a, b, presets = []) {
  const out = diffFlows(a, b, presets).map((c) => changeTitle(c, a, b));
  if ((a.folder ?? "") !== (b.folder ?? "")) out.push(b.folder ? `Change the folder to ${b.folder}` : "Remove the folder");
  if (!same(a.pilot ?? null, b.pilot ?? null)) out.push("Change the pilot settings");
  const at = new Map(a.nodes.map((n) => [n.id, n]));
  const moved = b.nodes.filter((n) => at.has(n.id) && (at.get(n.id).x !== n.x || at.get(n.id).y !== n.y)).length;
  if (moved) out.push(`Move ${moved} node${moved === 1 ? "" : "s"}`);
  if (!out.length && !same(a, b)) out.push("Other canvas settings");
  return out;
}

/** The change a node or a wire key belongs to, for marks and pins on the canvas. */
export function changeAt(changes, { node, wire }) {
  if (node) return changes.find((c) => c.node === node) ?? null;
  return changes.find((c) => c.wire === wire || c.wires?.includes(wire)) ?? null;
}

/**
 * The frames after the merge, saved ones first. A kept change takes the draft's frame (none when the draft removed
 * it) and a dropped change the saved one (none when the draft added it); a frame with no change keeps the saved one.
 * The nodes the draft adds or removes keep their place in the frame each side gives them: a saved frame takes the
 * draft's added nodes, and a draft frame the saved frame's removed nodes. A node whose change is dropped is left out
 * later, and a node is in the first frame that lists it.
 */
function framesOf(saved, draft, changes, kept) {
  const was = new Map((saved.groups ?? []).map((g) => [g.id, g]));
  const now = new Map((draft.groups ?? []).map((g) => [g.id, g]));
  const savedIds = new Set(saved.nodes.map((n) => n.id)), draftIds = new Set(draft.nodes.map((n) => n.id));
  const change = new Map(changes.map((c) => [c.id, c]));
  const out = [];
  for (const id of [...was.keys(), ...[...now.keys()].filter((k) => !was.has(k))]) {
    const c = change.get(`group:${id}`);
    const fromDraft = c ? kept.has(c.id) : !was.has(id);
    const g = (fromDraft ? now : was).get(id);
    if (!g) continue;
    const other = (fromDraft ? was : now).get(id)?.nodes ?? [];
    const extra = other.filter((n) => (fromDraft ? !draftIds.has(n) : !savedIds.has(n)) && !g.nodes.includes(n));
    out.push({ ...copy(g), nodes: [...g.nodes, ...extra] });
  }
  return out;
}

/**
 * The space after the merge: a new canvas takes the draft's space; a saved canvas takes the draft's space only when
 * `flow:space` is kept (stripping a stale saved `space.id` when `space.name` changed), else keeps the saved space.
 */
function mergedSpace(saved, base, draft, spaceChange, keep) {
  if (!saved) return draft.space;
  if (!spaceChange || !keep(spaceChange)) return base.space;
  if (!draft.space) return undefined;
  if (draft.space.name !== base.space?.name && draft.space.id && draft.space.id === base.space?.id) return { name: draft.space.name };
  return draft.space;
}

/**
 * The workflow with only the kept changes applied to `saved` (null for a new workflow). Nodes take the draft's
 * positions, so the layout follows the draft; a wire whose node or port is gone after the merge is left out.
 */
export function mergeFlows(saved, draft, changes, kept) {
  const keep = (c) => kept.has(c.id);
  const base = saved ? copy(saved) : { version: VERSION, name: draft.name, description: draft.description ?? "", nodes: [], wires: [] };
  const byId = (list) => new Map(list.map((x) => [x.id ?? wireKey(x), x]));
  const was = byId(base.nodes), now = byId(draft.nodes);
  const change = byId(changes);
  const rename = change.get("flow:name");
  const meta = !saved || (rename && keep(rename)) ? draft : base;
  const out = { version: VERSION, name: meta.name, description: meta.description ?? "", folder: draft.folder ?? base.folder, base: !saved || (change.get("flow:base") && keep(change.get("flow:base"))) ? draft.base : base.base, space: mergedSpace(saved, base, draft, change.get("flow:space"), keep), pilot: draft.pilot ?? base.pilot, groups: saved ? framesOf(saved, draft, changes, kept) : draft.groups ?? [], nodes: [], wires: [] };
  for (const n of draft.nodes) {
    const c = change.get(`node:${n.id}`);
    if (!was.has(n.id)) {
      if ((c && keep(c)) || (!saved && n.kind === "request")) out.nodes.push(copy(n));
      continue;
    }
    if (c && c.kind === "change-node" && !keep(c)) out.nodes.push({ ...copy(was.get(n.id)), x: n.x, y: n.y });
    else out.nodes.push(copy(n));
  }
  for (const n of base.nodes) {
    if (now.has(n.id)) continue;
    const c = change.get(`node:${n.id}`);
    if (!c || !keep(c)) out.nodes.push(copy(n));
  }
  const newWires = new Map(draft.wires.map((w) => [wireKey(w), w]));
  const wires = new Map(base.wires.map((w) => [wireKey(w), copy(w)]));
  for (const c of changes) {
    if (!keep(c)) continue;
    if (c.kind === "remove-wire") wires.delete(c.wire);
    if (c.kind === "add-wire" || c.kind === "change-wire") wires.set(c.wire, copy(newWires.get(c.wire)));
    for (const k of c.wires ?? []) {
      if (c.kind === "remove-node") wires.delete(k);
      else wires.set(k, copy(newWires.get(k)));
    }
  }
  const nodes = new Set(out.nodes.map((n) => n.id));
  out.wires = [...wires.values()].filter((w) => nodes.has(w.from) && nodes.has(w.to));
  return normalize(out);
}

/** The pilot's reason for a change: under the change's own key, else under one of the wires it takes along. */
export function reasonFor(change, reasons = {}) {
  if (reasons[change.id]) return reasons[change.id];
  if (change.wire && reasons[`wire:${change.wire.replace(/:[^>]*$/, "")}`]) return reasons[`wire:${change.wire.replace(/:[^>]*$/, "")}`];
  for (const k of change.wires ?? []) if (reasons[`wire:${k}`]) return reasons[`wire:${k}`];
  return "";
}

/**
 * What the canvas draws for a draft: the draft's nodes and wires plus the removed ones, and a mark and a pin number
 * for each node and wire a change touches. Marks: "reuse", "new", "changed", "removed", or "dropped" for an added
 * node or wire the person dropped. A dropped change to a saved node or wire shows it as saved, with no mark. The
 * frames are the merge's, around the shown nodes; a frame change has no mark and no pin.
 */
export function overlay(saved, draft, changes, kept) {
  const nodes = new Map(), wires = new Map();
  const base = new Map((saved?.nodes ?? []).map((n) => [n.id, n]));
  const shown = { ...draft, nodes: [], wires: [] };
  let pin = 0;
  const pins = new Map();
  for (const c of changes) if (!pinless(c)) pins.set(c.id, (pin += 1));
  const byNode = new Map(changes.filter((c) => c.node).map((c) => [c.node, c]));
  for (const n of draft.nodes) {
    const c = byNode.get(n.id);
    shown.nodes.push(c?.kind === "change-node" && !kept.has(c.id) ? { ...copy(base.get(n.id)), x: n.x, y: n.y } : copy(n));
  }
  for (const n of saved?.nodes ?? []) if (!draft.nodes.some((d) => d.id === n.id)) shown.nodes.push(copy(n));
  const draftKeys = new Set(draft.wires.map(wireKey));
  shown.wires = [...draft.wires.map(copy), ...(saved?.wires ?? []).filter((w) => !draftKeys.has(wireKey(w))).map(copy)];
  const ids = new Set(shown.nodes.map((n) => n.id)), taken = new Set();
  const frames = (saved ? framesOf(saved, draft, changes, kept) : copy(draft.groups ?? [])).map((g) => {
    const nodes = g.nodes.filter((id) => ids.has(id) && !taken.has(id));
    nodes.forEach((id) => taken.add(id));
    return { ...g, nodes };
  }).filter((g) => g.nodes.length);
  if (frames.length) shown.groups = frames;
  else delete shown.groups;
  for (const c of changes) {
    const on = kept.has(c.id);
    const mark = {
      "add-node": on ? (c.reuse ? "reuse" : "new") : "dropped",
      "remove-node": on ? "removed" : null,
      "change-node": on ? "changed" : null,
      "add-wire": on ? "new" : "dropped",
      "remove-wire": on ? "removed" : null,
      "change-wire": on ? "changed" : null,
    }[c.kind];
    const entry = { mark, pin: pins.get(c.id), change: c.id };
    if (c.node) nodes.set(c.node, entry);
    if (c.wire) wires.set(c.wire, entry);
    for (const k of c.wires ?? []) wires.set(k, { mark: c.kind === "add-node" ? (on ? "new" : "dropped") : on ? "removed" : null, change: c.id });
  }
  return { flow: shown, nodes, wires, pins };
}
