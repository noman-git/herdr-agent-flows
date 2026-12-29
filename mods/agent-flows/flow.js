// A canvas file: `{version, name, description, folder, space, pilot, nodes, wires, groups}` in JSON. `folder` is where
// the canvas's agents work, `space` `{name}` is the Herdr space of its tab; a file with no space is a template.
// `pilot` `{runtime, model, effort, permission?, instructions?}` is the canvas's pilot: its runtime and how it starts,
// and instructions added to its brief; with none, config.json's pilot or Claude Code. A node is
// a request, an agent, a gate (Approval) or an end. A wire `{id, from, to, name, type, send, when, use, wait, loop}` joins
// two nodes: `send` goes into the sending agent's brief, `use` into the receiving one's, `when` is its condition in
// words (empty: always), `wait` says the receiver waits for it before its first round. A wire that goes back to an
// earlier node is a loop, `{mode, max}`: "variable" runs while its condition holds, at most `max` times; "fixed" runs
// `max` times. Each Request starts a workflow: the nodes it reaches. `groups` are frames drawn around nodes,
// `{id, title, color, nodes}`: a node is in one frame at most, and a run does not use them. Version 1 files, whose wires
// join "node.port" ends, read as version 2. `check` lists every problem so the editor can show them all at once. No
// Herdr imports: tests load this file as it is.

import { KINDS, PORT_TYPES, TEMPLATES, legacyPorts, needsOf, outputsOf } from "./templates.js";
import { runtimeProblems } from "./runtimes.js";

export const VERSION = 2;
export const NODE_ID = /^[a-z][a-z0-9-]{0,39}$/;
export const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,79}$/;
export const LIMITS = { nodes: 50, wires: 100, groups: 20, name: 80, title: 60, description: 400, instructions: 20000, tools: 30, loop: 10, wireText: 2000 };
/** A wire's name: the key its sender's report gives it. Lower case words, digits and dashes. */
export const WIRE_NAME = /^[a-z][a-z0-9 -]{0,39}$/;
/** The colors a frame can have. */
export const GROUP_COLORS = ["blue", "amber", "green", "red", "purple", "teal"];
export const LOOP_MODES = ["variable", "fixed"];
/** When an agent starts: once the wires it waits for arrive, together, or as each wire arrives. */
export const STARTS = ["together", "each"];
/** What an agent does with a wire that arrives while it works: holds it for its next round, or gets it now. */
export const BUSY = ["hold", "now"];

const text = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v) => (Number.isFinite(v) ? Math.round(v) : 0);

/** "planner.plan" as `{node, port}`, or null: a version 1 wire end. */
export function end(s) {
  const m = /^([a-z][a-z0-9-]{0,39})\.([a-z][a-z0-9-]{0,39})$/.exec(String(s ?? ""));
  return m ? { node: m[1], port: m[2] } : null;
}

/** A version 1 wire as a version 2 wire, from its ends' ports. Null when an end is not "node.port". */
function fromLegacy(w, byId, outsOf, list) {
  const a = end(w?.from), b = end(w?.to);
  if (!a || !b) return null;
  const intoGate = byId.get(a.node)?.kind === "gate" && list.find((x) => !x?.loop && end(x?.to)?.node === a.node);
  const before = intoGate && end(intoGate.from);
  const name = byId.get(a.node)?.kind === "request" ? "request" : before ? (byId.get(before.node)?.kind === "request" ? "request" : before.port) : a.port;
  const from = byId.get(a.node), to = byId.get(b.node);
  const pa = legacyPorts(from), pb = legacyPorts(to);
  const o = pa?.outputs.find((x) => x.name === a.port), inp = pb?.inputs.find((x) => x.name === b.port);
  const preset = outputsOf(from).find((x) => x.name === a.port);
  const several = (outsOf.get(a.node)?.size ?? 0) > 1;
  return {
    from: a.node, to: b.node, name, type: o?.type ?? "any",
    send: preset?.send ?? "", when: preset?.when ?? (several && from?.kind === "agent" ? `the ${a.port} output applies` : ""), use: "",
    wait: w?.loop ? false : inp?.required !== false,
    ...(w?.loop ? { loop: { mode: "variable", max: Number.isInteger(w.loop.max) ? w.loop.max : 0 } } : {}),
  };
}

/** A git ref a run's worktree can start from, such as origin/develop, or "" when `v` is not one. */
export const refOf = (v) => {
  const s = typeof v === "string" ? v.trim() : "";
  return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(s) && !s.includes("..") && !s.endsWith(".lock") && !s.endsWith("/") ? s : "";
};

/** The workflow with only the fields this version knows, each of its type, so a saved file never carries junk. */
export function normalize(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const rawNodes = (Array.isArray(r.nodes) ? r.nodes : []).slice(0, LIMITS.nodes);
  const nodes = rawNodes.map((n) => {
    const out = { id: text(n?.id, 40), kind: text(n?.kind, 20), x: num(n?.x), y: num(n?.y) };
    if (n?.title) out.title = text(n.title, LIMITS.title);
    if (out.kind === "request" && typeof n?.folder === "string" && n.folder.trim()) out.folder = text(n.folder.trim(), 1000);
    if (out.kind === "request" && refOf(n?.base)) out.base = refOf(n.base);
    if (out.kind === "agent") {
      Object.assign(out, {
        template: text(n?.template, 40), runtime: text(n?.runtime, 40), model: text(n?.model, 100), effort: text(n?.effort, 20),
        permission: text(n?.permission, 40),
        tools: (Array.isArray(n?.tools) ? n.tools : []).slice(0, LIMITS.tools).map((t) => text(t, 80)),
        instructions: text(n?.instructions, LIMITS.instructions),
        start: STARTS.includes(n?.start) ? n.start : STARTS[0], busy: BUSY.includes(n?.busy) ? n.busy : BUSY[0],
      });
    }
    return out;
  });
  const list = (Array.isArray(r.wires) ? r.wires : []).slice(0, LIMITS.wires);
  const legacy = r.version === 1 || list.some((w) => end(w?.from) && end(w?.to));
  let wires;
  if (legacy) {
    const byId = new Map(rawNodes.map((n) => [n?.id, n]));
    const outsOf = new Map();
    for (const w of list) { const a = end(w?.from); if (a) outsOf.set(a.node, (outsOf.get(a.node) ?? new Set()).add(a.port)); }
    wires = list.map((w) => fromLegacy(w, byId, outsOf, list) ?? { from: text(w?.from, 81), to: text(w?.to, 81), name: "", type: "any", send: "", when: "", use: "", wait: true });
  } else {
    wires = list.map((w) => ({
      from: text(w?.from, 40), to: text(w?.to, 40), name: text(w?.name, 40), type: text(w?.type, 20) || "any",
      send: text(w?.send, LIMITS.wireText), when: text(w?.when, LIMITS.wireText), use: text(w?.use, LIMITS.wireText),
      wait: w?.wait !== false, id: text(w?.id, 40),
      ...(w?.loop ? { loop: { mode: LOOP_MODES.includes(w.loop.mode) ? w.loop.mode : "variable", max: Number.isInteger(w.loop.max) ? w.loop.max : 0 } } : {}),
    }));
  }
  const used = new Set();
  wires = wires.map((w) => {
    let id = /^[a-z0-9-]{1,40}$/.test(w.id ?? "") && !used.has(w.id) ? w.id : "";
    for (let k = 1; !id; k++) if (!used.has(`w${k}`) && !wires.some((x) => x.id === `w${k}`)) id = `w${k}`;
    used.add(id);
    const { loop, id: _old, ...rest } = w;
    return { id, ...rest, ...(loop ? { loop } : {}) };
  });
  const out = { version: VERSION, name: text(r.name, LIMITS.name), description: text(r.description, LIMITS.description) };
  const folder = text(r.folder, 1000) || text(r.space?.folder, 1000);
  if (folder) out.folder = folder;
  if (refOf(r.base)) out.base = refOf(r.base);
  const space = text(r.space?.name, LIMITS.name).trim();
  const spaceId = text(r.space?.id, 100).trim();
  if (space) out.space = spaceId ? { name: space, id: spaceId } : { name: space };
  if (r.pilot && typeof r.pilot === "object" && text(r.pilot.runtime, 40)) {
    out.pilot = { runtime: text(r.pilot.runtime, 40), model: text(r.pilot.model, 100), effort: text(r.pilot.effort, 20) };
    if (text(r.pilot.permission, 40)) out.pilot.permission = text(r.pilot.permission, 40);
    if (text(r.pilot.instructions, LIMITS.instructions).trim()) out.pilot.instructions = text(r.pilot.instructions, LIMITS.instructions);
  }
  const ids = new Set(nodes.map((n) => n.id));
  const taken = new Set();
  const groups = (Array.isArray(r.groups) ? r.groups : []).slice(0, LIMITS.groups).map((g) => {
    const members = (Array.isArray(g?.nodes) ? g.nodes : []).filter((id) => typeof id === "string" && ids.has(id) && !taken.has(id));
    members.forEach((id) => taken.add(id));
    return { id: text(g?.id, 40), title: text(g?.title, LIMITS.title), color: GROUP_COLORS.includes(g?.color) ? g.color : GROUP_COLORS[0], nodes: members };
  }).filter((g) => g.id && g.nodes.length);
  return { ...out, nodes, wires, ...(groups.length ? { groups } : {}) };
}

/** A workflow file's text as `{flow, problems}`: the normalized workflow (null when the text is not JSON) and what is wrong. */
export function parse(source) {
  let raw;
  try {
    raw = JSON.parse(source);
  } catch (e) {
    return { flow: null, problems: [{ text: `The file is not JSON: ${e.message}` }] };
  }
  const problems = [];
  if (raw?.version !== VERSION && raw?.version !== 1) problems.push({ text: `The file's version is ${JSON.stringify(raw?.version)}; this mod reads versions 1 and ${VERSION}.` });
  const flow = normalize(raw);
  return { flow, problems: [...problems, ...check(flow)] };
}

/** Why `source`, a canvas file's text, cannot be read as a canvas, or "". Nothing may be saved over such a file. */
export function fileProblem(source) {
  let raw;
  try {
    raw = JSON.parse(source);
  } catch (e) {
    return `it is not JSON (${e.message})`;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "it is not a canvas";
  return raw.version === VERSION || raw.version === 1 ? "" : `its version is ${JSON.stringify(raw.version) ?? "missing"}, and this mod reads versions 1 and ${VERSION}`;
}

/** The type a wire carries: its own, and for a wire out of a gate, the type of what goes into the gate. */
export function wireType(flow, wire, seen = new Set()) {
  if (!wire) return "any";
  const from = flow.nodes.find((n) => n.id === wire.from);
  if (from?.kind !== "gate" || wire.type !== "any" || seen.has(from.id)) return wire.type;
  seen.add(from.id);
  return wireType(flow, flow.wires.find((w) => w.to === from.id && !w.loop), seen);
}

/** The wires out of a node, and into it. */
export const wiresFrom = (flow, id) => flow.wires.filter((w) => w.from === id);
export const wiresInto = (flow, id) => flow.wires.filter((w) => w.to === id);

/** A wire's name, made free among the wires out of its node: "plan", else "plan 2" and on. */
export function freeName(flow, from, name, except = null) {
  const taken = new Set(flow.wires.filter((w) => w.from === from && w.id !== except).map((w) => w.name));
  if (!taken.has(name)) return name;
  for (let k = 2; ; k++) if (!taken.has(`${name} ${k}`)) return `${name} ${k}`;
}

/** A free wire id. */
export function freeWireId(flow) {
  const taken = new Set(flow.wires.map((w) => w.id));
  for (let k = 1; ; k++) if (!taken.has(`w${k}`)) return `w${k}`;
}

/** The nodes in run order, following the wires that are not loops; null when those wires make a cycle. */
export function order(flow) {
  const ids = flow.nodes.map((n) => n.id);
  const ins = new Map(ids.map((id) => [id, 0]));
  const next = new Map(ids.map((id) => [id, []]));
  for (const w of flow.wires) {
    if (w.loop || !next.has(w.from) || !ins.has(w.to)) continue;
    next.get(w.from).push(w.to);
    ins.set(w.to, ins.get(w.to) + 1);
  }
  const ready = ids.filter((id) => ins.get(id) === 0), out = [];
  while (ready.length) {
    const id = ready.shift();
    out.push(id);
    for (const b of next.get(id)) {
      ins.set(b, ins.get(b) - 1);
      if (ins.get(b) === 0) ready.push(b);
    }
  }
  return out.length === ids.length ? out : null;
}

/** The nodes a node reaches along the wires that are not loops, itself included. */
export function reach(flow, from) {
  const seen = new Set([from]), todo = [from];
  while (todo.length) {
    const id = todo.pop();
    for (const w of flow.wires) {
      if (!w.loop && w.from === id && !seen.has(w.to)) {
        seen.add(w.to);
        todo.push(w.to);
      }
    }
  }
  return seen;
}

/** True when a wire from `from` to `to` goes back to an earlier node: `to` reaches `from`, so it must be a loop. */
export const goesBack = (flow, from, to) => from === to || reach(flow, to).has(from);

/** What is wrong with one node's own fields, as sentences: its kind, template, runtime and tools. */
export function nodeProblems(n) {
  const out = [];
  if (!(n.kind in KINDS)) out.push(`"${n.kind}" is not a node kind: request, agent, gate or end.`);
  if (n.kind !== "agent") return out;
  if (!TEMPLATES[n.template]) out.push(`"${n.template}" is not a template: ${Object.keys(TEMPLATES).join(", ")}.`);
  out.push(...runtimeProblems(n));
  for (const t of n.tools ?? []) if (!TOOL_NAME.test(t)) out.push(`"${t}" is not a tool name.`);
  return out;
}

/** What is wrong with a saved node file (Your nodes): its name, then its fields as an agent node's. */
export function presetProblems(raw) {
  const p = raw && typeof raw === "object" ? raw : {};
  const out = [];
  if (typeof p.name !== "string" || !p.name.trim()) out.push("The node has no name.");
  else if (p.name.length > LIMITS.title) out.push(`The name is longer than ${LIMITS.title} characters.`);
  const { nodes } = normalize({ version: VERSION, nodes: [{ ...p, id: "node", kind: "agent", x: 0, y: 0 }] });
  return [...out, ...nodeProblems(nodes[0])];
}

/** What is wrong with one wire, as sentences, in a canvas whose nodes are `byId`. */
function wireProblems(flow, byId, w) {
  const out = [];
  const from = byId.get(w.from), to = byId.get(w.to);
  if (!from || !to) return [`A wire joins "${w.from}" to "${w.to}", and ${from ? `"${w.to}"` : `"${w.from}"`} is not a node.`];
  const label = `The wire "${w.name}" from ${w.from} to ${w.to}`;
  if (from.kind === "end") out.push(`${w.from} is an End, so no wire leaves it.`);
  if (to.kind === "request") out.push(`${w.to} is a Request, so no wire goes into it.`);
  if (!WIRE_NAME.test(w.name)) out.push(`"${w.name}" is not a wire name: lower case words, digits and dashes, starting with a letter.`);
  if (!PORT_TYPES.includes(w.type)) out.push(`${label} has the type "${w.type}": ${PORT_TYPES.join(", ")}.`);
  const preset = outputsOf(from).find((o) => o.name === w.name);
  if (preset && w.type !== preset.type) out.push(`${label} is the ${preset.name} of a ${TEMPLATES[from.template].title}, so it carries ${preset.type}, not ${w.type}.`);
  const need = needsOf(to), type = wireType(flow, w);
  if (to.kind === "end" && type !== "any" && type !== "pr") out.push(`${label} carries ${type}, and an End takes a pr.`);
  if (w.loop) {
    if (!LOOP_MODES.includes(w.loop.mode)) out.push(`${label} is a loop of the kind "${w.loop.mode}": variable or fixed.`);
    if (!Number.isInteger(w.loop.max) || w.loop.max < 1 || w.loop.max > LIMITS.loop) out.push(`${label} loops 1 to ${LIMITS.loop} times, not ${w.loop.max}.`);
    if (!goesBack(flow, w.from, w.to)) out.push(`${label} is a loop, and it does not go back to an earlier node.`);
  } else if (goesBack(flow, w.from, w.to)) {
    out.push(`${label} goes back to an earlier node, so it is a loop. Set how many times it runs.`);
  }
  return out;
}

/** Every problem in a normalized workflow, each `{text, node?, wire?}` so the editor can mark where it is. */
export function check(flow) {
  const problems = [];
  const say = (text, at = {}) => problems.push({ text, ...at });
  if (!flow.name.trim()) say("The canvas has no name.");
  if (flow.pilot) for (const p of runtimeProblems(flow.pilot)) say(`The pilot: ${p}`);
  const byId = new Map();
  for (const n of flow.nodes) {
    if (!NODE_ID.test(n.id)) say(`"${n.id}" is not a node id: lower case letters, digits and dashes, starting with a letter.`, { node: n.id });
    else if (byId.has(n.id)) say(`Two nodes are called "${n.id}".`, { node: n.id });
    else byId.set(n.id, n);
    for (const p of nodeProblems(n)) say(p, { node: n.id });
  }
  const requests = flow.nodes.filter((n) => n.kind === "request");
  if (!requests.length) say("The canvas has no Request node.");

  const names = new Set();
  flow.wires.forEach((w, i) => {
    for (const p of wireProblems(flow, byId, w)) say(p, { wire: i });
    const key = `${w.from}\n${w.name}`;
    if (names.has(key)) say(`Two wires from ${w.from} are called "${w.name}".`, { wire: i });
    names.add(key);
  });
  if (!problems.some((p) => p.wire !== undefined) && byId.size === flow.nodes.length && order(flow) === null) say("The wires make a circle. Mark the wire that goes back as a loop.");

  for (const n of byId.values()) {
    if (n.kind === "request") continue;
    const into = flow.wires.filter((w) => w.to === n.id && !w.loop);
    if (!into.length) { say(`${n.id} has no wire into it.`, { node: n.id }); continue; }
    const need = needsOf(n);
    if (need && n.kind === "agent" && !into.some((w) => [need, "any"].includes(wireType(flow, w)))) say(`${n.id} needs a wire that brings a ${need}.`, { node: n.id });
  }
  if (requests.length) {
    const from = new Map();
    for (const r of requests) for (const id of reach(flow, r.id)) from.set(id, [...(from.get(id) ?? []), r.id]);
    for (const n of byId.values()) {
      const rs = from.get(n.id) ?? [];
      if (!rs.length) say(`Nothing from a Request reaches ${n.id}.`, { node: n.id });
      else if (rs.length > 1) say(`${n.id} is in 2 workflows: the Requests ${rs.join(" and ")} both reach it. Give each workflow its own nodes.`, { node: n.id });
    }
  }
  return problems;
}

/**
 * The workflows of a canvas: each Request with the nodes it reaches and the wires between them, in canvas order.
 * `{request, title, nodes: [ids], wires: [indexes]}`.
 */
export function workflowsOf(flow) {
  return flow.nodes.filter((n) => n.kind === "request").map((r) => {
    const ids = reach(flow, r.id);
    const wires = [];
    flow.wires.forEach((w, i) => { if (ids.has(w.from) && ids.has(w.to)) wires.push(i); });
    return { request: r.id, title: r.title || (flow.nodes.filter((n) => n.kind === "request").length > 1 ? r.id : flow.name), nodes: flow.nodes.filter((n) => ids.has(n.id)).map((n) => n.id), wires };
  });
}

/**
 * The frames that hold every node of one workflow, each `{text, group}`. The editor draws a frame around each
 * workflow, so the check tool reports these for a pilot's draft; check() leaves them out, so a frame a person draws in
 * the editor shows no problem.
 */
export function frameProblems(flow) {
  const problems = [];
  const flows = workflowsOf(flow);
  for (const g of flow.groups ?? []) {
    const w = flows.find((x) => x.nodes.length && x.nodes.every((id) => g.nodes.includes(id)));
    if (w) problems.push({ text: `The frame "${g.title || "Group"}" holds every node of the workflow "${w.title}". The editor frames each workflow: frame only some of its nodes that belong together, or take the frame out.`, group: g.id });
  }
  return problems;
}

/**
 * One workflow of a canvas as a run uses it: the canvas with only that Request's nodes and wires, named after the
 * Request's title when the canvas has several. Null when there is no such Request; with no `request`, the only one.
 */
export function workflowOf(flow, request = null) {
  const all = workflowsOf(flow);
  const w = request ? all.find((x) => x.request === request) : all.length === 1 ? all[0] : null;
  if (!w) return null;
  const ids = new Set(w.nodes);
  const name = all.length > 1 ? `${flow.name} · ${w.title}` : flow.name;
  return normalize({ ...flow, name, nodes: flow.nodes.filter((n) => ids.has(n.id)), wires: w.wires.map((i) => flow.wires[i]), groups: [] });
}

/** The workflow as the text of its file. */
export function serialize(flow) {
  return `${JSON.stringify(normalize(flow), null, 2)}\n`;
}

export { PORT_TYPES };
