// The three-way comparison of a draft with a canvas you saved during the review: rebase.js.

import { test } from "node:test";
import assert from "node:assert/strict";
import { changeTitle, diffFlows, mergeFlows } from "../mods/agent-flows/diff.js";
import { parse } from "../mods/agent-flows/flow.js";
import { rebaseFlow } from "../mods/agent-flows/rebase.js";

const agent = (id, more = {}) => ({ id, kind: "agent", template: "builder", runtime: "claude", model: "sonnet", x: 100, y: 100, title: id, ...more });
const wire = (from, to, more = {}) => ({ id: `${from}-${to}`, from, to, name: "out", type: "text", ...more });
const make = (more = {}) => parse(JSON.stringify({
  version: 2, name: "Acme API", folder: "/w/acme-api", space: { name: "api" },
  nodes: [{ id: "request", kind: "request", x: 0, y: 0 }, agent("a"), agent("b"), agent("c")],
  wires: [wire("request", "a"), wire("a", "b"), wire("b", "c")],
  groups: [{ id: "g1", title: "Code", color: "blue", nodes: ["a", "b"] }], ...more,
})).flow;
const edit = (f, how) => { const next = structuredClone(f); how(next); return parse(JSON.stringify(next)).flow; };
const node = (f, id) => f.nodes.find((n) => n.id === id);
const drop = (f, id) => { f.nodes = f.nodes.filter((n) => n.id !== id); f.wires = f.wires.filter((w) => w.from !== id && w.to !== id); };
/** The result of Keep with every change kept, with the conflicts and the changes that the review shows. */
function keep(origin, saved, draft, taken = []) {
  const { flow, conflicts } = rebaseFlow(origin, saved, draft, new Set(taken));
  const changes = diffFlows(saved, flow);
  return { conflicts, changes, ids: changes.map((c) => c.id), out: mergeFlows(saved, flow, changes, new Set(changes.map((c) => c.id))) };
}
const o = make();

test("with no saved edits the draft is used as it is, and its layout counts", () => {
  const d = edit(o, (f) => { node(f, "a").x = 500; });
  assert.equal(rebaseFlow(o, make(), d).flow, d);
  assert.equal(rebaseFlow(null, null, d).flow, d);
});

test("a saved place stays, and the draft places the other nodes and its new ones", () => {
  const r = keep(o, edit(o, (f) => { node(f, "a").x = 900; }), edit(o, (f) => { node(f, "a").x = 300; node(f, "b").x = 400; f.nodes.push(agent("d", { x: 700 })); }));
  assert.deepEqual(["a", "b", "d"].map((id) => node(r.out, id).x), [900, 400, 700]);
  assert.deepEqual([r.ids, r.conflicts], [["node:d"], []]);
});

test("different fields of one node go together, and the same field changed twice is a conflict with yours as the default", () => {
  const s = edit(o, (f) => { Object.assign(node(f, "a"), { model: "opus", effort: "high" }); });
  const d = edit(o, (f) => { Object.assign(node(f, "a"), { model: "haiku", instructions: "Test it" }); });
  const r = keep(o, s, d);
  assert.deepEqual([node(r.out, "a").model, node(r.out, "a").effort, node(r.out, "a").instructions], ["opus", "high", "Test it"]);
  assert.deepEqual(r.conflicts.map((c) => [c.id, c.target, changeTitle(c.change, s, d)]), [["node:a:model", "node:a", "Change a: model opus to haiku"]]);
  assert.equal(node(keep(o, s, d, ["node:a:model"]).out, "a").model, "haiku");
  assert.deepEqual(keep(o, s, edit(o, (f) => { node(f, "a").model = "opus"; })).conflicts, [], "the same value is no conflict");
});

test("a node you deleted stays deleted, one you added stays, and a removal of a node you changed is a conflict", () => {
  const gone = keep(o, edit(o, (f) => drop(f, "c")), edit(o, (f) => { node(f, "a").model = "haiku"; }));
  assert.deepEqual([gone.out.nodes.map((n) => n.id), gone.ids], [["request", "a", "b"], ["node:a"]]);
  const added = keep(o, edit(o, (f) => { f.nodes.push(agent("d")); f.wires.push(wire("c", "d")); }), edit(o, (f) => { node(f, "a").model = "haiku"; }));
  assert.ok(node(added.out, "d") && added.out.wires.some((w) => w.to === "d"));
  assert.deepEqual(added.ids, ["node:a"]);

  const s = edit(o, (f) => { node(f, "c").model = "opus"; }), d = edit(o, (f) => drop(f, "c"));
  const stays = keep(o, s, d);
  assert.deepEqual(stays.conflicts.map((c) => [c.id, changeTitle(c.change, s, d)]), [["node:c", "Remove c"]]);
  assert.equal(node(stays.out, "c").model, "opus");
  assert.ok(stays.out.wires.some((w) => w.to === "c"), "with its wire");
  assert.deepEqual(stays.ids, []);
  assert.equal(node(keep(o, s, d, ["node:c"]).out, "c"), undefined);
  const movedOnly = keep(o, edit(o, (f) => { node(f, "c").x = 900; }), d);
  assert.deepEqual([movedOnly.ids, movedOnly.conflicts], [["node:c"], []], "a move alone does not stop the pilot's removal");

  const back = [edit(o, (f) => drop(f, "c")), edit(o, (f) => { node(f, "c").model = "haiku"; })];
  assert.equal(node(keep(o, ...back).out, "c"), undefined);
  const taken = keep(o, ...back, ["node:c"]);
  assert.ok(node(taken.out, "c") && taken.out.wires.some((w) => w.to === "c"), "the pilot's version comes back with its wire");
});

test("wires: your removal, your text and the pilot's loop each stay, and one text changed twice is a conflict", () => {
  const s = edit(o, (f) => { f.wires = f.wires.filter((w) => w.to !== "c"); f.wires[0].send = "Yours"; });
  const d = edit(o, (f) => { f.wires[0].when = "It passes"; f.wires[1].loop = { mode: "fixed", max: 3 }; });
  const r = keep(o, s, d);
  assert.deepEqual(r.out.wires.map((w) => [w.to, w.send, w.when, w.loop?.max ?? null]), [["a", "Yours", "It passes", null], ["b", "", "", 3]]);
  const twice = keep(o, s, edit(o, (f) => { f.wires[0].send = "Pilot's"; }));
  assert.deepEqual(twice.conflicts.map((c) => c.id), ["wire:request>a:out:send"]);
  assert.equal(twice.out.wires[0].send, "Yours");
});

test("frames: a node goes where only one side put it, yours stays when both moved it, and a frame you renamed is a conflict when the pilot takes it away", () => {
  const two = make({ groups: [{ id: "g1", title: "Code", color: "blue", nodes: ["a", "b"] }, { id: "g2", title: "Checks", color: "green", nodes: ["c"] }] });
  const put = (f, id, to) => { for (const g of f.groups) g.nodes = g.nodes.filter((n) => n !== id); f.groups.find((g) => g.id === to)?.nodes.push(id); };
  const frames = (f) => f.groups.map((g) => [g.id, g.title, g.nodes]);
  const r = keep(two, edit(two, (f) => { put(f, "a", "g2"); f.groups[0].title = "Yours"; }), edit(two, (f) => { put(f, "a", "none"); put(f, "b", "g2"); }));
  assert.deepEqual(r.conflicts.map((c) => c.id), ["group:g1", "node:a:frame"]);
  assert.deepEqual(frames(r.out), [["g2", "Checks", ["a", "b", "c"]]]);
});

test("the canvas's own fields: yours stay, the pilot's go in, and a space id alone is no edit", () => {
  const s = edit(o, (f) => { f.name = "Acme core"; f.pilot = { runtime: "codex", model: "", effort: "" }; f.space = { name: "api", id: "s1" }; });
  const d = edit(o, (f) => { f.name = "Acme two"; f.description = "All acme work"; f.space = { name: "docs" }; });
  const r = keep(o, s, d);
  assert.deepEqual([r.out.name, r.out.description, r.out.pilot.runtime, r.out.space.name], ["Acme core", "All acme work", "codex", "docs"]);
  assert.deepEqual(r.conflicts.map((c) => [c.id, changeTitle(c.change, s, d)]), [["flow:name", "Rename the workflow to Acme two"]]);
});

test("a Request folder that both changed: the taken folder is a change of the node, and Keep writes it", () => {
  const s = edit(o, (f) => { node(f, "request").folder = "/w/yours"; }), d = edit(o, (f) => { node(f, "request").folder = "/w/pilots"; });
  const yours = keep(o, s, d);
  assert.deepEqual([yours.conflicts.map((c) => c.id), yours.ids, node(yours.out, "request").folder], [["node:request:folder"], [], "/w/yours"]);
  const taken = keep(o, s, d, ["node:request:folder"]);
  assert.deepEqual(taken.changes, [{ id: "node:request", kind: "change-node", node: "request", fields: [{ field: "folder", from: "/w/yours", to: "/w/pilots" }] }]);
  assert.equal(changeTitle(taken.changes[0], s, d), "Change Request: folder /w/yours to /w/pilots");
  assert.equal(node(taken.out, "request").folder, "/w/pilots");
  const { flow } = rebaseFlow(o, s, d, new Set(["node:request:folder"]));
  assert.equal(node(mergeFlows(s, flow, taken.changes, new Set()), "request").folder, "/w/yours", "a Drop of the change keeps yours");
});
