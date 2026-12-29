import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { check, frameProblems, normalize, order, parse, serialize, wireType, workflowOf, workflowsOf } from "../mods/agent-flows/flow.js";
import { PLAN_VERIFIER } from "../mods/agent-flows/pilot.js";

const example = (name) => readFileSync(new URL(`../mods/agent-flows/examples/${name}.json`, import.meta.url), "utf8");
const full = () => parse(example("full-feature")).flow;
/** A wire by its sender and its name, which no 2 wires of one sender share. */
const wireOf = (flow, from, name) => flow.wires.find((w) => w.from === from && w.name === name);
const texts = (flow) => check(flow).map((p) => p.text);

test("the examples have no problems", () => {
  for (const name of ["claude-feature", "code-audit", "full-feature", "local-plan-and-build", "quick-fix"]) assert.deepEqual(parse(example(name)).problems, [], name);
});

test("the nodes run in wire order, and the loop back to the Builder does not count as a circle", () => {
  assert.deepEqual(order(full()), ["request", "planner", "plan-verifier", "ok", "builder", "verifier", "ready"]);
});

test("Full feature has the Plan verifier that the pilot's brief gives, between the Planner and the Approval", () => {
  const { flow, problems } = parse(example("full-feature"));
  assert.deepEqual(problems, []);
  assert.deepEqual(check(flow), []);
  const { x, y, ...node } = flow.nodes.find((n) => n.id === "plan-verifier");
  assert.deepEqual(node, PLAN_VERIFIER.node);
  const touching = flow.wires.filter((w) => w.from === "plan-verifier" || w.to === "plan-verifier").map(({ id, ...w }) => w);
  assert.deepEqual(touching, PLAN_VERIFIER.wires);
  assert.ok(!flow.wires.some((w) => w.from === "planner" && w.to !== "plan-verifier"), "the Planner sends its plan to the Plan verifier only");
  assert.deepEqual(flow.wires.filter((w) => !touching.some((t) => t.from === w.from && t.name === w.name)).map((w) => [w.from, w.to, w.name, w.type, w.loop?.max ?? 0]), [
    ["request", "planner", "request", "text", 0], ["ok", "builder", "plan", "any", 0], ["builder", "verifier", "pr", "pr", 0],
    ["verifier", "builder", "changes", "changes", 3], ["verifier", "ready", "approved", "pr", 0],
  ]);
  assert.equal(wireType(flow, wireOf(flow, "ok", "plan")), "plan", "the Approval passes on the verified plan");
});

test("a file that is not JSON, or of another version, says so", () => {
  assert.match(parse("{").problems[0].text, /not JSON/);
  assert.match(parse(example("quick-fix").replace('"version": 2', '"version": 3')).problems[0].text, /version is 3/);
});

test("a wire back without a loop mark must be a loop", () => {
  const f = full();
  delete wireOf(f, "verifier", "changes").loop;
  assert.ok(texts(f).includes('The wire "changes" from verifier to builder goes back to an earlier node, so it is a loop. Set how many times it runs.'));
});

test("a loop must go back to an earlier node and run 1 to 10 times", () => {
  const f = full();
  Object.assign(wireOf(f, "verifier", "changes").loop, { max: 0, mode: "sometimes" });
  f.wires.push({ id: "", from: "planner", to: "verifier", name: "notes", type: "text", send: "", when: "", use: "", wait: false, loop: { mode: "fixed", max: 2 } });
  const t = texts(f);
  assert.ok(t.includes('The wire "changes" from verifier to builder loops 1 to 10 times, not 0.'));
  assert.ok(t.includes('The wire "changes" from verifier to builder is a loop of the kind "sometimes": variable or fixed.'));
  assert.ok(t.includes('The wire "notes" from planner to verifier is a loop, and it does not go back to an earlier node.'));
});

test("wire problems name the wire: its ends, its name, its type, and two wires with one name", () => {
  const f = full();
  const wire = (from, to, name, type = "text") => ({ id: "", from, to, name, type, send: "", when: "", use: "", wait: true });
  const first = f.wires.length;
  f.wires.push(wire("ready", "planner", "back"), wire("planner", "ready", "plan", "plan"), wire("builder", "verifier", "Bad Name"), wire("builder", "verifier", "pr", "text"), wire("planner", "ok", "plan", "plan"), wire("nope", "ok", "x"));
  const p = check(f);
  const at = (i) => p.filter((x) => x.wire === i).map((x) => x.text);
  assert.ok(at(first).includes("ready is an End, so no wire leaves it."));
  assert.ok(at(first + 1).includes('The wire "plan" from planner to ready carries plan, and an End takes a pr.'));
  assert.ok(at(first + 2)[0].startsWith('"Bad Name" is not a wire name'));
  assert.ok(at(first + 3).includes('The wire "pr" from builder to verifier is the pr of a Builder, so it carries pr, not text.'));
  assert.ok(at(first + 4).includes('Two wires from planner are called "plan".'));
  assert.deepEqual(at(first + 5), ['A wire joins "nope" to "ok", and "nope" is not a node.']);
});

test("a gate passes on the type wired into it", () => {
  const f = full();
  wireOf(f, "ok", "plan").to = "ready";
  wireOf(f, "verifier", "approved").to = "builder";
  assert.ok(texts(f).includes('The wire "plan" from ok to ready carries plan, and an End takes a pr.'));
});

test("a Verifier needs a wire that brings a pull request", () => {
  const f = full();
  Object.assign(wireOf(f, "builder", "pr"), { type: "text", name: "notes" });
  assert.ok(texts(f).includes("verifier needs a wire that brings a pr."));
});

test("node problems name the node: bad ids, kinds, templates, runtimes, tools, inputs and reach", () => {
  const f = full();
  f.nodes.push(
    { id: "Bad id", kind: "gate", x: 0, y: 0 },
    { id: "stray", kind: "agent", template: "custom", runtime: "opencode", model: "", effort: "high", tools: ["acme-logs", "-x"], instructions: "", x: 0, y: 0 },
    { id: "odd", kind: "robot", x: 0, y: 0 },
  );
  f.nodes[1].template = "poet";
  const p = check(f);
  const at = (node) => p.filter((x) => x.node === node).map((x) => x.text);
  assert.ok(at("Bad id")[0].startsWith('"Bad id" is not a node id'));
  assert.ok(at("planner").includes('"poet" is not a template: planner, builder, verifier, custom.'));
  assert.deepEqual(at("stray"), ["OpenCode takes no effort level.", '"-x" is not a tool name.', "stray has no wire into it.", "Nothing from a Request reaches stray."]);
  assert.ok(at("odd").includes('"robot" is not a node kind: request, agent, gate or end.'));
});

test("a canvas needs a Request and a name", () => {
  const f = full();
  f.name = " ";
  f.nodes = f.nodes.filter((n) => n.kind !== "request");
  f.wires = f.wires.slice(1);
  const t = texts(f);
  assert.ok(t.includes("The canvas has no name."));
  assert.ok(t.includes("The canvas has no Request node."));
});

test("a saved workflow keeps only the fields this version knows", () => {
  const raw = JSON.parse(example("quick-fix"));
  raw.nodes[1].secret = "x";
  raw.nodes[0].template = "builder";
  raw.extra = true;
  const saved = JSON.parse(serialize(raw));
  assert.equal(saved.extra, undefined);
  assert.equal(saved.nodes[1].secret, undefined);
  assert.equal(saved.nodes[0].template, undefined);
  assert.deepEqual(normalize(saved), saved);
});

test("a version 1 file reads as version 2: each port wire becomes a named wire with its type, condition and wait", () => {
  const v1 = { version: 1, name: "Old", nodes: [
    { id: "request", kind: "request" }, { id: "ok", kind: "gate" },
    { id: "check", kind: "agent", template: "custom", runtime: "claude", inputs: [{ name: "task", type: "any" }, { name: "fixes", type: "changes", required: false }], outputs: [{ name: "done", type: "text" }, { name: "issues", type: "changes" }] },
    { id: "verifier", kind: "agent", template: "verifier", runtime: "claude" },
  ], wires: [
    { from: "request.text", to: "ok.in" }, { from: "ok.out", to: "check.task" },
    { from: "check.done", to: "verifier.pr" }, { from: "check.issues", to: "check.fixes", loop: { max: 2 } },
    { from: "verifier.changes", to: "check.fixes", loop: { max: 3 } },
  ] };
  const f = normalize(v1);
  assert.equal(f.version, 2);
  assert.equal(f.nodes[2].inputs, undefined);
  const w = (id) => { const x = f.wires.find((y) => y.id === id); return [x.from, x.to, x.name, x.type, x.when, x.wait, x.loop?.mode ?? "", x.loop?.max ?? 0]; };
  assert.deepEqual(w("w1"), ["request", "ok", "request", "text", "", true, "", 0]);
  assert.deepEqual(w("w2"), ["ok", "check", "request", "any", "", true, "", 0]);
  assert.deepEqual(w("w3"), ["check", "verifier", "done", "text", "the done output applies", true, "", 0]);
  assert.deepEqual(w("w4"), ["check", "check", "issues", "changes", "the issues output applies", false, "variable", 2]);
  assert.deepEqual(w("w5"), ["verifier", "check", "changes", "changes", "you ask for changes", false, "variable", 3]);
  assert.equal(f.wires[4].send, "Each change: what, where, why, and how you found it.");
  assert.deepEqual(normalize(JSON.parse(serialize(f))), f);
});

test("an agent node keeps its permission mode and how it takes its wires; a wire keeps its own fields", () => {
  const f = normalize({ version: 2, nodes: [
    { id: "a", kind: "agent", template: "builder", runtime: "claude", permission: "auto", start: "each", busy: "now" },
    { id: "b", kind: "agent", template: "builder", start: "sometimes" },
  ], wires: [{ id: "x1", from: "a", to: "b", name: "pr", type: "pr", send: "S", when: "W", use: "U", wait: false, junk: 1 }, { from: "b", to: "a", name: "back", type: "text", loop: { mode: "fixed", max: 2 } }] });
  assert.deepEqual([f.nodes[0].permission, f.nodes[0].start, f.nodes[0].busy], ["auto", "each", "now"]);
  assert.deepEqual([f.nodes[1].start, f.nodes[1].busy], ["together", "hold"]);
  assert.deepEqual(f.wires[0], { id: "x1", from: "a", to: "b", name: "pr", type: "pr", send: "S", when: "W", use: "U", wait: false });
  assert.deepEqual([f.wires[1].id, f.wires[1].wait, f.wires[1].loop], ["w1", true, { mode: "fixed", max: 2 }]);
  assert.match(texts({ ...f, name: "x" }).join("\n"), /Claude Code takes the permission modes|has no wire into it/);
});

test("a canvas keeps its folder and its space name; an old space folder becomes the folder", () => {
  assert.deepEqual(normalize({ folder: "/w/acme-api", space: { name: "api", extra: 1 } }).space, { name: "api" });
  assert.equal(normalize({ folder: "/w/acme-api" }).folder, "/w/acme-api");
  assert.equal(normalize({ space: { name: "api", folder: "/w/old" } }).folder, "/w/old");
  assert.equal(normalize({ space: { name: "  ", folder: "/w" } }).space, undefined);
  assert.deepEqual(normalize({ space: { name: "api", id: "sp1" } }).space, { name: "api", id: "sp1" });
  assert.equal(normalize({ nodes: [{ id: "request", kind: "request", folder: " /w/acme-api-wt " }] }).nodes[0].folder, "/w/acme-api-wt");
  assert.equal(normalize({ nodes: [{ id: "request", kind: "request", folder: "" }, { id: "b", kind: "gate", folder: "/x" }] }).nodes.some((n) => "folder" in n), false);
  assert.equal(normalize({}).folder, undefined);
});

test("each Request starts a workflow of its own", () => {
  const f = normalize({ name: "Checkout work", nodes: [
    { id: "a", kind: "request", title: "Feature" }, { id: "ok", kind: "gate" },
    { id: "b", kind: "request", title: "Small fix" }, { id: "ok-2", kind: "gate" },
  ], wires: [{ from: "a", to: "ok", name: "request", type: "text" }, { from: "b", to: "ok-2", name: "request", type: "text" }] });
  assert.equal(check(f).length, 0);
  assert.deepEqual(workflowsOf(f).map((w) => [w.request, w.title, w.nodes, w.wires]), [["a", "Feature", ["a", "ok"], [0]], ["b", "Small fix", ["b", "ok-2"], [1]]]);
  const one = workflowOf(f, "b");
  assert.equal(one.name, "Checkout work · Small fix");
  assert.deepEqual(one.nodes.map((n) => n.id), ["b", "ok-2"]);
  assert.deepEqual(one.wires.map((w) => [w.from, w.to, w.name]), [["b", "ok-2", "request"]]);
  assert.equal(workflowOf(f), null, "with several Requests a run names one");
  assert.equal(workflowOf(f, "zz"), null);
});

test("a frame around every node of one workflow is a frame problem, and check() does not report it", () => {
  const whole = { ...full(), groups: [{ id: "all", title: "Everything", color: "blue", nodes: full().nodes.map((n) => n.id) }] };
  const f = normalize(whole);
  assert.deepEqual(frameProblems(f), [{ text: `The frame "Everything" holds every node of the workflow "${f.name}". The editor frames each workflow: frame only some of its nodes that belong together, or take the frame out.`, group: "all" }]);
  assert.equal(check(f).length, 0, "the editor shows no problem for a frame a person drew");
  assert.deepEqual(frameProblems(normalize({ ...full(), groups: [{ id: "two", title: "Plan", color: "amber", nodes: ["request", "planner"] }] })), [], "a frame around 2 nodes");
  assert.deepEqual(frameProblems(full()), []);
  const two = normalize({ name: "Checkout work", nodes: [
    { id: "a", kind: "request", title: "Feature" }, { id: "ok", kind: "gate" }, { id: "ok-3", kind: "gate" },
    { id: "b", kind: "request", title: "Small fix" }, { id: "ok-2", kind: "gate" },
  ], wires: [{ from: "a", to: "ok", name: "request", type: "text" }, { from: "ok", to: "ok-3", name: "go", type: "any" }, { from: "b", to: "ok-2", name: "request", type: "text" }],
  groups: [{ id: "fix", title: "Fix", color: "teal", nodes: ["b", "ok-2"] }, { id: "part", title: "Part", color: "red", nodes: ["a", "ok"] }] });
  assert.deepEqual(frameProblems(two).map((p) => [p.group, /workflow "Small fix"/.test(p.text)]), [["fix", true]], "on a canvas with 2 workflows only the frame around a whole one");
});

test("a node 2 Requests reach is a problem, and the only Request needs no title", () => {
  const agent = { id: "c", kind: "agent", template: "custom", runtime: "claude" };
  const f = normalize({ name: "Fix", nodes: [{ id: "a", kind: "request" }, { id: "b", kind: "request" }, agent],
    wires: [{ from: "a", to: "c", name: "request", type: "text" }, { from: "b", to: "c", name: "request", type: "text" }] });
  assert.ok(check(f).some((p) => p.node === "c" && /c is in 2 workflows/.test(p.text)));
  assert.equal(workflowOf(normalize({ name: "Fix", nodes: [{ id: "a", kind: "request" }], wires: [] })).name, "Fix");
});

test("a saved frame keeps only live nodes, each in one frame, and a frame with none goes", () => {
  const f = normalize({ nodes: [{ id: "a", kind: "request" }, { id: "b", kind: "gate" }], groups: [
    { id: "g1", title: "One", color: "red", nodes: ["a", "zz"] },
    { id: "g2", title: "Two", color: "nope", nodes: ["a", "b"] },
    { id: "g3", title: "Gone", nodes: ["zz"] },
  ] });
  assert.deepEqual(f.groups, [{ id: "g1", title: "One", color: "red", nodes: ["a"] }, { id: "g2", title: "Two", color: "blue", nodes: ["b"] }]);
  assert.equal(normalize({ nodes: [] }).groups, undefined);
});

test("a canvas keeps its pilot's runtime, model and effort, and checks them as a node's", () => {
  const base = { version: 1, name: "Acme", nodes: [{ id: "request", kind: "request", x: 0, y: 0 }], wires: [] };
  const { flow, problems } = parse(JSON.stringify({ ...base, pilot: { runtime: "codex", model: "gpt-5", effort: "high" } }));
  assert.deepEqual(flow.pilot, { runtime: "codex", model: "gpt-5", effort: "high" });
  assert.deepEqual(problems, []);
  assert.equal(parse(JSON.stringify(base)).flow.pilot, undefined);
  const bad = parse(JSON.stringify({ ...base, pilot: { runtime: "opencode", effort: "high" } })).problems.map((p) => p.text);
  assert.deepEqual(bad, ["The pilot: OpenCode takes no effort level."]);
  assert.match(parse(JSON.stringify({ ...base, pilot: { runtime: "nope" } })).problems[0].text, /^The pilot: "nope" is not a runtime/);
});

test("a canvas's pilot keeps its permission mode and its instructions, and checks the mode", () => {
  const f = normalize({ version: 2, name: "Acme", nodes: [], wires: [], pilot: { runtime: "claude", model: "", effort: "", permission: "plan", instructions: "Ask first." } });
  assert.deepEqual(f.pilot, { runtime: "claude", model: "", effort: "", permission: "plan", instructions: "Ask first." });
  assert.deepEqual(normalize({ pilot: { runtime: "claude", instructions: "  " } }).pilot, { runtime: "claude", model: "", effort: "" });
  assert.ok(check({ ...f, pilot: { ...f.pilot, permission: "yolo" } }).some((p) => p.text.startsWith("The pilot: Claude Code takes the permission modes")));
});
