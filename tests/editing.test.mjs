import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { check, parse } from "../mods/agent-flows/flow.js";
import { runtimeProblems } from "../mods/agent-flows/runtimes.js";
import { TEMPLATES } from "../mods/agent-flows/templates.js";
import { FRAME, History, LANE_TOP, addNode, blank, connect, duplicateNodes, freeId, groupBarAt, groupBox, groupNodes, laneTop, moveNode, moveNodes, newWire, nodeAt, nodesIn, removeGroup, removeNodes, takes, ungroup, updateGroup, nodeBox, portAt, portPoint, presetOf, removeNode, removeWire, setLoop, updateNode, wireAt, wireEnds } from "../mods/agent-flows/editing.js";

const full = () => parse(readFileSync(new URL("../mods/agent-flows/examples/full-feature.json", import.meta.url), "utf8")).flow;
const node = (flow, id) => flow.nodes.find((n) => n.id === id);

test("a node's input point sits on its left edge and its output point on its right, halfway down", () => {
  const b = node(full(), "builder");
  const box = nodeBox(b);
  assert.deepEqual(portPoint(b, "in"), { x: 60, y: 350 + box.h / 2 });
  assert.deepEqual(portPoint(b, "out"), { x: 60 + box.w, y: 350 + box.h / 2 });
});

test("the pointer finds a node, a point near it, and a wire along its curve", () => {
  const f = full();
  assert.equal(nodeAt(f, { x: 100, y: 380 }), "builder");
  assert.equal(nodeAt(f, { x: 5, y: 5 }), null);
  const p = portPoint(node(f, "verifier"), "in");
  assert.equal(portAt(f, { x: p.x + 5, y: p.y - 4 }, "in"), "verifier");
  assert.equal(portAt(f, { x: p.x + 40, y: p.y }, "in"), null);
  assert.equal(portAt(f, portPoint(node(f, "request"), "in"), "in"), null, "a Request takes no wire");
  const i = f.wires.findIndex((w) => w.from === "builder" && w.name === "pr");
  const ends = wireEnds(f, f.wires[i]);
  assert.equal(wireAt(f, { x: (ends.a.x + ends.b.x) / 2, y: (ends.a.y + ends.b.y) / 2 }), i);
});

test("a new node takes a free id and a place on the grid", () => {
  const { flow, id } = addNode(full(), { kind: "agent", template: "builder" }, { x: 101, y: 207 });
  assert.equal(id, "builder-2");
  assert.deepEqual([node(flow, id).x, node(flow, id).y], [100, 210]);
  assert.equal(node(flow, id).runtime, "claude");
  const v = addNode(blank(), { kind: "agent", template: "verifier" }, { x: 0, y: 0 });
  assert.equal(node(v.flow, v.id).runtime, "claude");
  assert.equal(addNode(blank(), { kind: "gate" }, { x: 0, y: 0 }).id, "ok");
});

const settingsOf = (n) => [n.runtime, n.model, n.effort, n.permission];

test("a new agent node of each template starts with Claude Code and its own model, effort and permission mode", () => {
  for (const template of Object.keys(TEMPLATES)) {
    const { flow, id } = addNode(blank(), { kind: "agent", template }, { x: 0, y: 0 });
    assert.deepEqual(settingsOf(node(flow, id)), ["claude", "", "", ""], template);
    assert.deepEqual(runtimeProblems(node(flow, id)), [], template);
  }
});

const EXAMPLES = ["claude-feature", "code-audit", "full-feature", "local-plan-and-build", "quick-fix"];
const exampleOf = (name) => parse(readFileSync(new URL(`../mods/agent-flows/examples/${name}.json`, import.meta.url), "utf8")).flow;
const agentsOf = (flow) => flow.nodes.filter((n) => n.kind === "agent");

test("the agents of each example have the model, effort and permission mode of new nodes; only Full feature names other runtimes", () => {
  assert.deepEqual(readdirSync(new URL("../mods/agent-flows/examples/", import.meta.url)).sort(), EXAMPLES.map((n) => `${n}.json`));
  for (const name of EXAMPLES) {
    for (const n of agentsOf(exampleOf(name))) {
      const out = addNode(blank(), { kind: "agent", template: n.template }, { x: 0, y: 0 });
      const [runtime, ...rest] = settingsOf(node(out.flow, out.id));
      assert.deepEqual(settingsOf(n).slice(1), rest, `${name}: ${n.id}`);
      if (name !== "full-feature") assert.equal(n.runtime, runtime, `${name}: ${n.id}`);
    }
  }
  assert.deepEqual(agentsOf(exampleOf("full-feature")).map((n) => [n.id, n.runtime]), [["planner", "codex"], ["plan-verifier", "claude"], ["builder", "claude"], ["verifier", "antigravity"]]);
  assert.match(exampleOf("full-feature").description, /3 agent programs: Codex .* Claude Code .* Antigravity/);
});

test("the examples that need no GitHub have no pull request wire and no End node, and tell no agent to push", () => {
  for (const name of ["local-plan-and-build", "code-audit"]) {
    const flow = exampleOf(name);
    assert.ok(!flow.nodes.some((n) => n.kind === "end" || ["builder", "verifier"].includes(n.template)), name);
    assert.ok(!flow.wires.some((w) => w.type === "pr"), name);
    for (const n of agentsOf(flow).filter((x) => x.template === "custom")) assert.match(n.instructions, /do not push|there is no pull request/, `${name}: ${n.id}`);
  }
  const { wires, nodes } = exampleOf("code-audit");
  assert.deepEqual(wires.filter((w) => w.from === "request").map((w) => w.name), ["security request", "quality request"]);
  assert.equal(nodes.find((n) => n.id === "summary").start, "together");
  assert.deepEqual(wires.filter((w) => w.to === "summary").map((w) => w.wait), [true, true], "the report waits for both audits");
  assert.deepEqual(exampleOf("local-plan-and-build").wires.filter((w) => w.loop).map((w) => [w.from, w.to, w.loop.max]), [["reviewer", "builder", 2]]);
});

test("a saved node's settings replace the template's: an empty permission clears it, and an omitted field keeps it", () => {
  const add = (preset) => {
    const { flow, id } = addNode(blank(), { kind: "agent", preset }, { x: 0, y: 0 });
    return settingsOf(node(flow, id));
  };
  assert.deepEqual(add({ name: "Acme plan", template: "planner", runtime: "claude", model: "sonnet", effort: "medium", permission: "plan" }), ["claude", "sonnet", "medium", "plan"]);
  assert.deepEqual(add({ name: "Acme review", template: "verifier", runtime: "antigravity", model: "", effort: "", permission: "" }), ["antigravity", "", "", ""]);
  assert.deepEqual(add({ name: "Acme plan", template: "planner", permission: "" }), ["claude", "", "", ""]);
  assert.deepEqual(add({ name: "Acme plan", template: "planner", runtime: "codex", model: "gpt-6-sol", effort: "high" }), ["codex", "gpt-6-sol", "high", ""]);
  assert.deepEqual(add({ name: "Acme review", template: "verifier", effort: "low" }), ["claude", "", "low", ""]);
  const src = node(addNode(blank(), { kind: "agent", template: "verifier" }, { x: 0, y: 0 }).flow, "verifier");
  assert.deepEqual(add(presetOf({ ...src, runtime: "antigravity", model: "gemini-4-neon", permission: "bypassPermissions" }, "Acme review")), ["antigravity", "gemini-4-neon", "", "bypassPermissions"], "a saved node keeps its own settings");
});

test("a wire back to an earlier node becomes a loop, and a node takes more than one wire", () => {
  let f = full();
  f.wires = f.wires.filter((w) => !w.loop);
  let out = connect(f, "verifier", "builder");
  assert.equal(out.problem, undefined);
  const w = out.flow.wires.find((x) => x.id === out.id);
  assert.deepEqual([w.from, w.to, w.name, w.type, w.when, w.wait, w.loop], ["verifier", "builder", "changes", "changes", "you ask for changes", false, { mode: "variable", max: 3 }]);
  out = connect(out.flow, "request", "builder");
  assert.equal(out.flow.wires.filter((x) => x.to === "builder").length, 3);
  assert.equal(out.flow.wires.find((x) => x.id === out.id).name, "request 2", "two wires out of one node have different names");
});

test("a wire that does not fit, or that a node cannot take, is refused with the reason", () => {
  const out = connect(full(), "planner", "ready");
  assert.equal(out.problem, 'The wire "plan 2" from planner to ready carries plan, and an End takes a pr.');
  assert.deepEqual(out.flow, full());
  assert.equal(connect(full(), "ready", "planner").problem, "No wire leaves an End.");
  assert.equal(connect(full(), "planner", "request").problem, "No wire goes into a Request.");
  assert.equal(connect(full(), "planner", "planner").problem, "A wire joins two different nodes.");
});

test("removing a node removes its wires; a loop can be set or taken off", () => {
  let f = removeNode(full(), "verifier");
  assert.ok(!f.wires.some((w) => w.from === "verifier" || w.to === "verifier"));
  f = setLoop(full(), 4, { mode: "fixed", max: 5 });
  assert.deepEqual(f.wires[4].loop, { mode: "fixed", max: 5 });
  assert.ok(check(setLoop(full(), 4, null)).some((p) => p.text.includes("so it is a loop")));
});

test("a new template keeps the node's wires", () => {
  const f = updateNode(full(), "verifier", { template: "custom" });
  assert.equal(f.wires.length, full().wires.length);
  assert.deepEqual(check(f), []);
});

test("undo and redo walk back and forth over the edits", () => {
  const h = new History(full());
  h.push(moveNode(h.now, "planner", { x: 300, y: 64 }));
  h.push(moveNode(h.now, "planner", { x: 400, y: 64 }));
  assert.equal(node(h.undo(), "planner").x, 300);
  assert.equal(node(h.undo(), "planner").x, 228);
  assert.equal(node(h.redo(), "planner").x, 300);
  h.push(moveNode(h.now, "planner", { x: 500, y: 64 }));
  assert.equal(node(h.redo(), "planner").x, 500);
});

test("a loop is a plain wire again once the path that made it a loop is gone", () => {
  let f = blank();
  f = addNode(f, { kind: "agent", template: "builder" }, { x: 300, y: 80 }).flow;
  f = addNode(f, { kind: "agent", template: "verifier" }, { x: 600, y: 80 }).flow;
  f = connect(f, "builder", "verifier").flow;
  f = connect(f, "verifier", "builder").flow;
  assert.deepEqual(f.wires.at(-1).loop, { mode: "variable", max: 3 });
  f = removeWire(f, f.wires.findIndex((w) => w.from === "builder"));
  assert.equal(f.wires.find((w) => w.from === "verifier").loop, undefined);
  f = connect(f, "builder", "verifier").flow;
  assert.deepEqual(f.wires.find((w) => w.from === "verifier").loop, { mode: "variable", max: 3 }, "the wire that goes back is the loop, not the new one");
  assert.equal(f.wires.find((w) => w.from === "builder").loop, undefined);
});

test("a new wire out of an Agent node is called out, and the next out 2; one out of a template takes its outputs in order", () => {
  let { flow: f, id } = addNode(blank(), { kind: "agent", template: "custom" }, { x: 300, y: 80 });
  f = connect(f, "request", id).flow;
  assert.deepEqual(newWire(f, id), { name: "out", type: "text", send: "", when: "" });
  const b = addNode(f, { kind: "agent", template: "builder" }, { x: 600, y: 80 });
  f = connect(b.flow, id, b.id).flow;
  assert.equal(newWire(f, id).name, "out 2");
  assert.deepEqual(newWire(full(), "verifier").name, "approved 2");
  assert.equal(newWire(full(), "ok").name, "plan 2", "a gate's wire is named after what goes into it");
});

test("a saved node adds a copy of its fields under its name, and takes tells what a node takes", () => {
  const src = { ...addNode(blank(), { kind: "agent", template: "custom" }, { x: 0, y: 0 }).flow.nodes[1], runtime: "codex", effort: "high", permission: "never", instructions: "Check the acme-gateway sample." };
  const preset = presetOf(src, "Data check");
  const { flow, id } = addNode(blank(), { kind: "agent", preset }, { x: 100, y: 100 });
  assert.equal(id, "data-check");
  assert.deepEqual([node(flow, id).title, node(flow, id).runtime, node(flow, id).permission, node(flow, id).instructions], ["Data check", "codex", "never", "Check the acme-gateway sample."]);
  assert.equal(takes({ kind: "end" }, "pr"), true);
  assert.equal(takes({ kind: "end" }, "plan"), false);
  assert.equal(takes({ kind: "request" }, "text"), false);
  assert.equal(takes({ kind: "agent", template: "builder" }, "changes"), true);
});

test("a box selects the nodes it touches", () => {
  const f = full();
  assert.deepEqual(nodesIn(f, { x: 0, y: 300 }, { x: 500, y: 400 }).sort(), ["builder", "verifier"]);
  assert.deepEqual(nodesIn(f, { x: 500, y: 400 }, { x: 0, y: 300 }).sort(), ["builder", "verifier"], "either corner first");
  assert.deepEqual(nodesIn(f, { x: 2000, y: 2000 }, { x: 2100, y: 2100 }), []);
});

test("several nodes move together from where the drag began", () => {
  const f = full();
  const from = new Map([["builder", { x: 60, y: 350 }], ["verifier", { x: 384, y: 350 }]]);
  const moved = moveNodes(f, from, 100, -50);
  assert.deepEqual(moved.nodes.filter((n) => from.has(n.id)).map((n) => [n.x, n.y]), [[160, 300], [480, 300]]);
  assert.equal(moved.nodes.find((n) => n.id === "ready").x, 680, "the others stay");
});

test("removing several nodes takes their wires and drops a loop that no longer goes back", () => {
  const out = removeNodes(full(), ["builder", "verifier"]);
  assert.deepEqual(out.nodes.map((n) => n.id), ["request", "planner", "plan-verifier", "ok", "ready"]);
  assert.ok(out.wires.every((w) => !["builder", "verifier"].includes(w.from) && !["builder", "verifier"].includes(w.to)));
});

test("duplicating several nodes copies them and the wires between them; a copied Request starts a workflow", () => {
  const { flow, ids } = duplicateNodes(full(), ["builder", "verifier"]);
  assert.deepEqual(ids, ["builder-2", "verifier-2"]);
  const copy = flow.nodes.find((n) => n.id === "builder-2");
  assert.deepEqual([copy.x, copy.y], [90, 380]);
  assert.ok(flow.wires.some((w) => w.from === "builder-2" && w.to === "verifier-2" && w.name === "pr"));
  assert.ok(flow.wires.some((w) => w.from === "verifier-2" && w.to === "builder-2" && w.loop));
  assert.equal(new Set(flow.wires.map((w) => w.id)).size, flow.wires.length, "each copied wire has its own id");
  const all = duplicateNodes(full(), full().nodes.map((n) => n.id));
  assert.equal(all.flow.nodes.filter((n) => n.kind === "request").length, 2);
  assert.equal(check(all.flow).length, 0, "a copy of a whole workflow is a second workflow");
});

test("a frame goes around nodes, takes them from their old frame, and gets a free color", () => {
  const a = groupNodes(full(), ["builder", "verifier"]);
  assert.equal(a.id, "group");
  assert.deepEqual(a.flow.groups, [{ id: "group", title: "Group", color: "blue", nodes: ["builder", "verifier"] }]);
  const b = groupNodes(a.flow, ["verifier", "ready"], "Check");
  assert.deepEqual(b.flow.groups.map((g) => [g.id, g.color, g.nodes]), [["group", "blue", ["builder"]], ["group-2", "amber", ["verifier", "ready"]]]);
  assert.equal(check(b.flow).length, 0, "a frame is no problem");
});

test("a frame's box holds its nodes with a padding and a title bar", () => {
  const { flow } = groupNodes(full(), ["builder", "verifier"]);
  const box = groupBox(flow, flow.groups[0]);
  assert.deepEqual([box.x, box.y], [60 - FRAME.pad, 350 - FRAME.pad - FRAME.bar]);
  assert.equal(groupBarAt(flow, { x: box.x + 5, y: box.y + 5 }).id, "group");
  assert.equal(groupBarAt(flow, { x: box.x + 5, y: box.y + FRAME.bar + 10 }), null, "the body is not the bar");
});

test("a workflow frame's top sits 48 units above its top node, or above the title bar of a frame on its top row", () => {
  const f = full();
  const ids = f.nodes.map((n) => n.id);
  const label = 27;
  const top = node(f, "planner").y;
  assert.equal(laneTop(f, ids), top - LANE_TOP.node, "no frame");
  const two = groupNodes(f, ["request", "planner"]).flow;
  const bar = groupBox(two, two.groups[0]).y;
  assert.equal(laneTop(two, ids), bar - LANE_TOP.frame, "a frame around 2 nodes on the top row");
  assert.ok(laneTop(two, ids) + label < bar, "the label row ends above the frame's title bar");
  const whole = groupNodes(f, ids).flow;
  assert.equal(laneTop(whole, ids), groupBox(whole, whole.groups[0]).y - LANE_TOP.frame, "a frame around the whole workflow");
  assert.equal(laneTop(groupNodes(f, ["builder", "verifier"]).flow, ids), top - LANE_TOP.node, "a frame lower down leaves the top");
  assert.equal(laneTop(two, ["builder", "verifier", "ready"]), 350 - LANE_TOP.node, "a frame of other nodes leaves the top");
  assert.equal(laneTop(f, []), null);
});

test("ungroup keeps the nodes, delete takes them, and removing every node of a frame drops it", () => {
  const { flow } = groupNodes(full(), ["builder", "verifier"]);
  assert.equal(ungroup(flow, "group").groups, undefined);
  assert.equal(ungroup(flow, "group").nodes.length, full().nodes.length);
  assert.deepEqual(removeGroup(flow, "group").nodes.map((n) => n.id), ["request", "planner", "plan-verifier", "ok", "ready"]);
  assert.deepEqual(removeNodes(flow, ["builder"]).groups[0].nodes, ["verifier"]);
  assert.equal(removeNodes(flow, ["builder", "verifier"]).groups.length, 0);
  assert.deepEqual(updateGroup(flow, "group", { title: "Build", color: "teal" }).groups[0], { id: "group", title: "Build", color: "teal", nodes: ["builder", "verifier"] });
  assert.equal(updateGroup(flow, "group", { color: "pink" }).groups[0].color, "blue");
});

test("a loop wire's curve keeps its shape at any zoom: made in canvas units, then each point goes to the screen", async () => {
  const { curve, mapCurve } = await import("../mods/agent-flows/editing.js");
  const world = curve({ x: 600, y: 100 }, { x: 200, y: 120 });
  for (const z of [0.5, 2]) {
    const screen = mapCurve(world, (p) => ({ x: (p.x + 10) * z, y: (p.y + 20) * z }));
    assert.equal(screen.c1.y - screen.a.y, (world.c1.y - world.a.y) * z);
    assert.equal(screen.c2.x - screen.b.x, (world.c2.x - world.b.x) * z);
  }
});

test("a new node and a copy take no reserved id, and with none reserved they take the first free one", () => {
  const f = { ...blank("Acme"), nodes: [{ id: "request", kind: "request", x: 0, y: 0 }, { id: "request-2", kind: "request", x: 0, y: 100 }] };
  assert.equal(freeId(f, "request"), "request-3");
  assert.equal(freeId(f, "request", new Set(["request-3", "request-4"])), "request-5");
  assert.equal(addNode(f, { kind: "request" }, { x: 0, y: 200 }, ["request-3"]).id, "request-4");
  assert.deepEqual(duplicateNodes(f, ["request", "request-2"], ["request-4"]).ids, ["request-3", "request-5"]);
});

test("History keeps the deletes that wait with each edit: a later edit has them too, and Undo and Redo change them", () => {
  const a = blank("A"), b = { ...a, name: "B" }, c = { ...a, name: "C" }, gone = { request: "request" };
  const h = new History(a);
  assert.deepEqual(h.deletes, []);
  h.push(b, [gone]);
  h.push(c);
  assert.deepEqual(h.deletes, [gone]);
  h.undo();
  h.undo();
  assert.deepEqual(h.deletes, []);
  h.redo();
  assert.deepEqual(h.deletes, [gone]);
});

test("an edit that changes only the workflow deletes that wait for Save is an edit, and one that changes nothing is none", async () => {
  const { History } = await import("../mods/agent-flows/editing.js");
  const flow = { name: "Acme API", nodes: [], wires: [] };
  const h = new History(flow), wait = [{ request: "request", runs: new Map(), sent: false }];
  h.push(flow, wait);
  assert.deepEqual([h.past.length, h.deletes], [1, wait]);
  h.push({ ...h.now });
  h.push({ ...h.now }, [...wait]);
  assert.equal(h.past.length, 1, "the same workflow with the same deletes");
  h.push({ ...h.now }, []);
  assert.deepEqual([h.past.length, h.deletes], [2, []]);
  h.undo();
  assert.deepEqual(h.deletes, wait);
  h.undo();
  assert.equal(h.now, flow);
  assert.deepEqual(h.deletes, []);
});
