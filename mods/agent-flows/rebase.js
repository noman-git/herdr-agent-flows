// The pilot's draft with your saved edits in it, for a review in which you saved. Three versions of the canvas count:
// `origin`, the one the pilot's draft started from, `saved`, the canvas file now, and `draft`. Each value that only you
// changed comes from `saved`, and each value that only the pilot changed comes from `draft`, so diffFlows() then gives
// only the pilot's changes. A value that both changed to something else is a conflict: yours stays unless you take the
// pilot's. A node's place is no conflict: a place you saved stays, and the draft gives the others.
// No Herdr imports: tests load this file as it is.

import { nodeFields, wireKey } from "./diff.js";
import { normalize, VERSION } from "./flow.js";

const PLACE = ["id", "x", "y"];
const WIRE_FIELDS = ["type", "send", "when", "use", "wait", "loop"];
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const copy = (v) => JSON.parse(JSON.stringify(v));
const without = (x, keys) => Object.fromEntries(Object.entries(x).filter(([k]) => !keys.includes(k)));
const sameNode = (a, b) => !nodeFields(a, b).length;
const sameWire = (a, b) => WIRE_FIELDS.every((f) => same(a[f], b[f]));
const sameFrame = (a, b) => same(a.title, b.title) && same(a.color, b.color);
/** The same space, also when only one side has its id, which Keep writes in the file. */
const sameSpace = (a, b) => a?.name === b?.name && (!a?.id || !b?.id || a.id === b.id);

/**
 * `{flow, conflicts}`: `draft` with the edits between `origin` and `saved`, and each conflict as `{id, target, change}`.
 * `change` has the form of a change of diffFlows(), from your value to the pilot's, for changeTitle(). `target` is the
 * id of the diffFlows() change that carries the pilot's value once `taken`, a set of conflict ids, has the conflict.
 * With no saved edits, `flow` is `draft` itself.
 */
export function rebaseFlow(origin, saved, draft, taken = new Set()) {
  if (!origin || !saved || same(origin, saved)) return { flow: draft, conflicts: [] };
  const conflicts = [];
  /** Records a conflict, and gives whether the pilot's side is taken. */
  const clash = (id, target, change) => {
    conflicts.push({ id, target, change });
    return taken.has(id);
  };
  /** The value of the three; `conflict` gives the arguments of clash(), and with none your value stays. */
  const pick = (was, yours, pilots, conflict = null) => {
    if (same(was, yours)) return pilots;
    if (same(was, pilots) || same(yours, pilots)) return yours;
    return conflict && clash(...conflict()) ? pilots : yours;
  };
  const byKey = (list, key) => new Map((list ?? []).map((x) => [key(x), x]));
  const idOf = (x) => x.id;

  const nodes = [], back = new Set();
  const nodesWas = byKey(origin.nodes, idOf), nodesNow = byKey(saved.nodes, idOf), nodesDraft = byKey(draft.nodes, idOf);
  for (const n of draft.nodes) {
    const id = `node:${n.id}`, was = nodesWas.get(n.id), yours = nodesNow.get(n.id);
    if (!yours) {
      if (!was) nodes.push(copy(n));
      else if (!sameNode(was, n) && clash(id, id, { id, kind: "add-node", node: n.id, wires: [] })) {
        nodes.push(copy(n));
        back.add(n.id);
      }
      continue;
    }
    const at = was && same([was.x, was.y], [yours.x, yours.y]) ? n : yours;
    const next = { id: n.id, x: at.x, y: at.y };
    for (const k of new Set([yours, n].flatMap((x) => Object.keys(without(x, PLACE))))) {
      next[k] = pick(was?.[k], yours[k], n[k], () => [`${id}:${k}`, id, { id, kind: "change-node", node: n.id, fields: [{ field: k, from: yours[k], to: n[k] }] }]);
    }
    nodes.push(next);
  }
  for (const n of saved.nodes) {
    if (nodesDraft.has(n.id)) continue;
    const id = `node:${n.id}`, was = nodesWas.get(n.id);
    if (was && (sameNode(was, n) || clash(id, id, { id, kind: "remove-node", node: n.id, wires: [] }))) continue;
    nodes.push(copy(n));
    if (was) back.add(n.id);
  }
  const there = new Set(nodes.map(idOf));

  const joins = (w) => there.has(w.from) && there.has(w.to);
  const wires = [], wiresWas = byKey(origin.wires, wireKey), wiresNow = byKey(saved.wires, wireKey), wiresDraft = byKey(draft.wires, wireKey);
  /** Whether a wire that one side took away stays, because its node came back with a conflict. */
  const kept = (w) => back.has(w.from) || back.has(w.to);
  for (const w of draft.wires.filter(joins)) {
    const key = wireKey(w), id = `wire:${key}`, was = wiresWas.get(key), yours = wiresNow.get(key);
    if (!yours) {
      if (!was || kept(w) || (!sameWire(was, w) && clash(id, id, { id, kind: "add-wire", wire: key, loop: w.loop?.max ?? null }))) wires.push(copy(w));
      continue;
    }
    const next = copy(yours);
    for (const f of WIRE_FIELDS) {
      const value = pick(was?.[f], yours[f], w[f], () => [`${id}:${f}`, id, { id, kind: "change-wire", wire: key, fields: [f], from: yours.loop?.max ?? null, to: w.loop?.max ?? null }]);
      if (value === undefined) delete next[f];
      else next[f] = copy(value);
    }
    wires.push(next);
  }
  for (const w of saved.wires.filter(joins)) {
    const key = wireKey(w), id = `wire:${key}`, was = wiresWas.get(key);
    if (wiresDraft.has(key)) continue;
    if (!was || kept(w) || !(sameWire(was, w) || clash(id, id, { id, kind: "remove-wire", wire: key, loop: w.loop?.max ?? null }))) wires.push(copy(w));
  }

  const framesWas = byKey(origin.groups, idOf), framesNow = byKey(saved.groups, idOf), framesDraft = byKey(draft.groups, idOf);
  const frames = [];
  for (const g of draft.groups ?? []) {
    const id = `group:${g.id}`, was = framesWas.get(g.id), yours = framesNow.get(g.id);
    if (!yours) {
      if (!was || (!sameFrame(was, g) && clash(id, id, { id, kind: "add-group", group: g.id }))) frames.push(copy(g));
      continue;
    }
    const part = (f) => pick(was?.[f], yours[f], g[f], () => [`${id}:${f}`, id, { id, kind: "change-group", group: g.id, fields: [f] }]);
    frames.push({ ...copy(yours), title: part("title"), color: part("color") });
  }
  for (const g of saved.groups ?? []) {
    const id = `group:${g.id}`, was = framesWas.get(g.id);
    if (framesDraft.has(g.id)) continue;
    if (!was || !(sameFrame(was, g) || clash(id, id, { id, kind: "remove-group", group: g.id }))) frames.push(copy(g));
  }
  const frameOf = (flow) => new Map((flow.groups ?? []).flatMap((g) => g.nodes.map((n) => [n, g])));
  const inWas = frameOf(origin), inNow = frameOf(saved), inDraft = frameOf(draft);
  const members = new Map(frames.map((g) => [g.id, []]));
  for (const n of nodes) {
    const yours = inNow.get(n.id), pilots = inDraft.get(n.id);
    const at = pick(inWas.get(n.id)?.id, yours?.id, pilots?.id, () => [`node:${n.id}:frame`, `group:${(pilots ?? yours).id}`,
      { id: `node:${n.id}`, kind: "change-node", node: n.id, fields: [{ field: "frame", from: yours?.title || yours?.id || "none", to: pilots?.title || pilots?.id || "none" }] }]);
    members.get(at)?.push(n.id);
  }

  const rename = (id, to) => [id, "flow:name", { id: "flow:name", kind: "rename", from: saved.name, to }];
  const flow = {
    version: VERSION,
    name: pick(origin.name, saved.name, draft.name, () => rename("flow:name", draft.name)),
    description: pick(origin.description, saved.description, draft.description, () => rename("flow:description", saved.name)),
    folder: pick(origin.folder, saved.folder, draft.folder),
    base: pick(origin.base, saved.base, draft.base, () => ["flow:base", "flow:base", { id: "flow:base", kind: "base", from: saved.base ?? "", to: draft.base ?? "" }]),
    space: pick(sameSpace(origin.space, saved.space) ? saved.space : origin.space, saved.space, draft.space, () => ["flow:space", "flow:space", { id: "flow:space", kind: "space", from: saved.space?.name ?? "", to: draft.space?.name ?? "" }]),
    pilot: pick(origin.pilot, saved.pilot, draft.pilot),
    nodes,
    wires,
    groups: frames.map((g) => ({ ...g, nodes: members.get(g.id) })),
  };
  return { flow: normalize(flow), conflicts };
}
