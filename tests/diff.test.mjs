import { test } from "node:test";
import assert from "node:assert/strict";
import { changeAt, changeTitle, diffFlows, mergeFlows, nodeFields, overlay, pinless, reasonFor } from "../mods/agent-flows/diff.js";
import { check } from "../mods/agent-flows/flow.js";

const agent = (id, x, extra = {}) => ({ id, kind: "agent", x, y: 80, template: "builder", runtime: "claude", model: "sonnet", effort: "high", permission: "", tools: [], instructions: "", start: "together", busy: "hold", ...extra });
const wire = (id, from, to, name, type, extra = {}) => ({ id, from, to, name, type, send: "", when: "", use: "", wait: true, ...extra });
const loop = (max) => ({ wait: false, loop: { mode: "variable", max } });
const quick = () => ({
  version: 2, name: "Quick fix", description: "",
  nodes: [
    { id: "request", kind: "request", x: 40, y: 80 },
    agent("builder", 300, { title: "Acme Builder" }),
    agent("verifier", 600, { template: "verifier", title: "Acme Verifier" }),
    { id: "ready", kind: "end", x: 900, y: 90 },
  ],
  wires: [
    wire("w1", "request", "builder", "request", "text"),
    wire("w2", "builder", "verifier", "pr", "pr"),
    wire("w3", "verifier", "ready", "approved", "pr", { when: "you approve" }),
    wire("w4", "verifier", "builder", "changes", "changes", { when: "you ask for changes", ...loop(2) }),
  ],
});
const speed = { id: "speed", kind: "agent", x: 600, y: 70, title: "Speed check", template: "custom", runtime: "claude", model: "sonnet", effort: "high", permission: "", tools: [], instructions: "Time it.", start: "together", busy: "hold" };
const withSpeed = () => {
  const d = quick();
  d.nodes.splice(2, 0, speed);
  d.nodes.find((n) => n.id === "verifier").x = 900;
  d.wires = d.wires.filter((w) => w.id !== "w2" && !w.loop);
  d.wires.push(wire("w5", "builder", "speed", "pr", "pr"), wire("w6", "speed", "verifier", "approved", "pr", { when: "it is fast" }), wire("w7", "speed", "builder", "changes", "changes", { when: "it is slow", ...loop(2) }));
  return d;
};

test("no changes when the draft is the saved workflow, and a move is not a change", () => {
  const d = quick();
  d.nodes[1].x = 320;
  assert.deepEqual(diffFlows(quick(), d), []);
});

test("an added node takes the wires that join it, and a removed wire and a loop are changes of their own", () => {
  const changes = diffFlows(quick(), withSpeed());
  assert.deepEqual(changes.map((c) => [c.id, c.kind]), [
    ["node:speed", "add-node"],
    ["wire:speed>builder:changes", "add-wire"],
    ["wire:builder>verifier:pr", "remove-wire"],
    ["wire:verifier>builder:changes", "remove-wire"],
  ]);
  assert.deepEqual(changes[0].wires, ["builder>speed:pr", "speed>verifier:approved"]);
  assert.equal(changes[1].loop, 2);
});

test("a changed node lists its fields, and a loop limit change is a wire change", () => {
  const d = quick();
  Object.assign(d.nodes.find((n) => n.id === "verifier"), { model: "opus", effort: "xhigh", tools: ["acme-logs"], instructions: "Time it." });
  d.wires[3].loop.max = 3;
  d.wires[1].use = "Check the tests first.";
  const changes = diffFlows(quick(), d);
  assert.deepEqual(changes.map((c) => c.kind), ["change-node", "change-wire", "change-wire"]);
  assert.deepEqual(changes[0].fields.map((f) => f.field), ["model", "effort", "tools", "instructions"]);
  assert.equal(changeTitle(changes[0], quick(), d), "Change Acme Verifier: model sonnet to opus, effort high to xhigh, tools none to acme-logs, new instructions");
  assert.equal(changeTitle(changes[1], quick(), d), 'Change the wire Acme Builder "pr" to Acme Verifier: how to use it');
  assert.equal(changeTitle(changes[2], quick(), d), 'Loop Acme Verifier "changes" to Acme Builder: 2 to 3 rounds');
});

test("a removed node takes its wires with it", () => {
  const d = quick();
  d.nodes = d.nodes.filter((n) => n.id !== "verifier");
  d.wires = [wire("w1", "request", "builder", "request", "text"), wire("w9", "builder", "ready", "pr", "pr")];
  const changes = diffFlows(quick(), d);
  assert.deepEqual(changes.map((c) => [c.id, c.kind]), [["node:verifier", "remove-node"], ["wire:builder>ready:pr", "add-wire"], ["wire:verifier>builder:changes", "remove-wire"]]);
  assert.deepEqual(changes[0].wires.sort(), ["builder>verifier:pr", "verifier>ready:approved"]);
  assert.equal(changeTitle(changes[0], quick(), d), "Remove Acme Verifier");
});

test("a new workflow lists each node, marks reused saved nodes, and keeps the loop apart", () => {
  const d = withSpeed();
  d.name = "Slow endpoint";
  d.nodes = d.nodes.filter((n) => n.id !== "verifier");
  d.wires = [wire("w1", "request", "builder", "request", "text"), wire("w5", "builder", "speed", "pr", "pr"), wire("w6", "speed", "ready", "approved", "pr", { when: "it is fast" }), wire("w7", "speed", "builder", "changes", "changes", { when: "it is slow", ...loop(3) })];
  const presets = [{ name: "Acme Builder", template: "builder" }];
  const changes = diffFlows(null, d, presets);
  assert.deepEqual(changes.map((c) => c.id), ["node:builder", "node:speed", "node:ready", "wire:speed>builder:changes"]);
  assert.equal(changes[0].reuse, "Acme Builder");
  assert.equal(changeTitle(changes[0], null, d), "Reuse Acme Builder");
  assert.equal(changeTitle(changes[1], null, d), "New node Speed check");
  assert.equal(changeTitle(changes[3], null, d), 'Loop Speed check "changes" back to Acme Builder, 3 rounds at most');
  assert.deepEqual(mergeFlows(null, d, changes, new Set()).nodes.map((n) => n.id), ["request"], "the Request is always kept");
  const all = mergeFlows(null, d, changes, new Set(changes.map((c) => c.id)));
  assert.equal(all.name, "Slow endpoint");
  assert.deepEqual(check(all), []);
});

test("merging every change gives the draft, and merging none gives the saved workflow", () => {
  const saved = quick(), draft = withSpeed();
  const changes = diffFlows(saved, draft);
  const all = mergeFlows(saved, draft, changes, new Set(changes.map((c) => c.id)));
  assert.deepEqual(new Set(all.wires.map((w) => `${w.from}>${w.to}:${w.name}`)), new Set(draft.wires.map((w) => `${w.from}>${w.to}:${w.name}`)));
  assert.deepEqual(all.nodes.map((n) => n.id), draft.nodes.map((n) => n.id));
  assert.deepEqual(check(all), []);
  const none = mergeFlows(saved, draft, changes, new Set());
  assert.deepEqual(none.nodes.map((n) => n.id), saved.nodes.map((n) => n.id));
  assert.deepEqual(none.wires, saved.wires);
  assert.equal(none.nodes.find((n) => n.id === "verifier").x, 900, "nodes take the draft's place");
});

test("dropping one change leaves a workflow the check finds the problem in", () => {
  const saved = quick(), draft = withSpeed();
  const changes = diffFlows(saved, draft);
  const kept = new Set(changes.map((c) => c.id));
  kept.delete("wire:speed>builder:changes");
  const merged = mergeFlows(saved, draft, changes, kept);
  assert.equal(merged.wires.some((w) => w.from === "speed" && w.name === "changes"), false);
  assert.deepEqual(check(merged), []);
  kept.delete("node:speed");
  kept.add("wire:speed>builder:changes");
  const noNode = mergeFlows(saved, draft, changes, kept);
  assert.equal(noNode.nodes.some((n) => n.id === "speed"), false);
  assert.equal(noNode.wires.some((w) => w.from === "speed" || w.to === "speed"), false, "wires of a dropped node go");
  assert.ok(check(noNode).some((p) => p.text === "verifier has no wire into it."));
});

test("a dropped node change keeps the saved fields", () => {
  const saved = quick(), draft = quick();
  draft.nodes[2].model = "opus";
  const changes = diffFlows(saved, draft);
  assert.equal(mergeFlows(saved, draft, changes, new Set()).nodes[2].model, "sonnet");
  assert.equal(mergeFlows(saved, draft, changes, new Set(["node:verifier"])).nodes[2].model, "opus");
});

test("a rename is a change, and changeAt finds the change of a node or a wire", () => {
  const draft = withSpeed();
  draft.name = "Quick fix with speed";
  const changes = diffFlows(quick(), draft);
  assert.equal(changes[0].id, "flow:name");
  assert.equal(changeTitle(changes[0], quick(), draft), "Rename the workflow to Quick fix with speed");
  assert.equal(mergeFlows(quick(), draft, changes, new Set()).name, "Quick fix");
  assert.equal(changeAt(changes, { node: "speed" }).id, "node:speed");
  assert.equal(changeAt(changes, { wire: "builder>speed:pr" }).id, "node:speed");
  assert.equal(changeAt(changes, { wire: "request>builder:request" }), null);
});

test("nodeFields counts missing tools as none and ignores the place", () => {
  assert.deepEqual(nodeFields({ kind: "end", x: 1 }, { kind: "end", x: 9, tools: [] }), []);
});

test("a change's reason comes from its own key, else from a wire it takes along", () => {
  const changes = diffFlows(quick(), withSpeed());
  const reasons = { "wire:builder>speed:pr": "Speed check sits after the Builder.", "wire:speed>builder": "Slow code goes back." };
  assert.equal(reasonFor(changes[0], reasons), "Speed check sits after the Builder.");
  assert.equal(reasonFor(changes[0], { ...reasons, "node:speed": "No node measures speed." }), "No node measures speed.");
  assert.equal(reasonFor(changes[1], reasons), "Slow code goes back.");
  assert.equal(reasonFor(changes[2], reasons), "");
});

test("the overlay draws the draft with removed wires, marks each change and numbers its pins", () => {
  const saved = quick(), draft = withSpeed();
  const changes = diffFlows(saved, draft);
  const all = new Set(changes.map((c) => c.id));
  const o = overlay(saved, draft, changes, all);
  assert.equal(o.flow.wires.length, draft.wires.length + 2);
  assert.deepEqual(o.nodes.get("speed"), { mark: "new", pin: 1, change: "node:speed" });
  assert.equal(o.wires.get("builder>speed:pr").mark, "new");
  assert.deepEqual(o.wires.get("builder>verifier:pr"), { mark: "removed", pin: 3, change: "wire:builder>verifier:pr" });
  const none = overlay(saved, draft, changes, new Set());
  assert.equal(none.nodes.get("speed").mark, "dropped");
  assert.equal(none.wires.get("builder>verifier:pr").mark, null);
});

test("the overlay shows a dropped node change with the saved fields", () => {
  const saved = quick(), draft = quick();
  draft.nodes[2].model = "opus";
  const changes = diffFlows(saved, draft);
  assert.equal(overlay(saved, draft, changes, new Set()).flow.nodes[2].model, "sonnet");
  assert.equal(overlay(saved, draft, changes, new Set(["node:verifier"])).nodes.get("verifier").mark, "changed");
});

test("a merged canvas takes the draft's folder and applies space only when flow:space is kept", () => {
  const saved = { ...quick(), folder: "/w/acme-api", space: { name: "api", id: "s1" } };
  const moved = { ...quick(), folder: "/w/acme-web", space: { name: "web" } };
  const changes = diffFlows(saved, moved);
  assert.deepEqual(changes, [{ id: "flow:space", kind: "space", from: "api", to: "web" }]);
  const kept = mergeFlows(saved, moved, changes, new Set(["flow:space"]));
  assert.deepEqual([kept.folder, kept.space], ["/w/acme-web", { name: "web" }]);
  const dropped = mergeFlows(saved, moved, changes, new Set());
  assert.deepEqual([dropped.folder, dropped.space], ["/w/acme-web", { name: "api", id: "s1" }]);
  const none = quick();
  const clearChanges = diffFlows(saved, none);
  assert.deepEqual(clearChanges, [{ id: "flow:space", kind: "space", from: "api", to: "" }]);
  const keptClear = mergeFlows(saved, none, clearChanges, new Set(["flow:space"]));
  assert.deepEqual([keptClear.folder, keptClear.space], ["/w/acme-api", undefined]);
  const droppedClear = mergeFlows(saved, none, clearChanges, new Set());
  assert.deepEqual([droppedClear.folder, droppedClear.space], ["/w/acme-api", { name: "api", id: "s1" }]);
});

test("diffFlows, pinless, changeTitle, and mergeFlows handle open space, new space, template, omitted id, different id, and stale id", () => {
  const saved = { ...quick(), folder: "/w/acme-api", space: { name: "api", id: "s1" } };

  const toOpen = { ...saved, space: { name: "web", id: "s2" } };
  const openChanges = diffFlows(saved, toOpen);
  assert.deepEqual(openChanges, [{ id: "flow:space", kind: "space", from: "api", to: "web" }]);
  assert.equal(pinless(openChanges[0]), true);
  assert.equal(changeTitle(openChanges[0], saved, toOpen), "Move the canvas to space web");
  assert.deepEqual(mergeFlows(saved, toOpen, openChanges, new Set(["flow:space"])).space, { name: "web", id: "s2" });

  const toNew = { ...saved, space: { name: "docs" } };
  const newChanges = diffFlows(saved, toNew);
  assert.deepEqual(newChanges, [{ id: "flow:space", kind: "space", from: "api", to: "docs" }]);
  assert.deepEqual(mergeFlows(saved, toNew, newChanges, new Set(["flow:space"])).space, { name: "docs" });

  const staleId = { ...saved, space: { name: "docs", id: "s1" } };
  const staleChanges = diffFlows(saved, staleId);
  assert.deepEqual(staleChanges, [{ id: "flow:space", kind: "space", from: "api", to: "docs" }]);
  assert.deepEqual(mergeFlows(saved, staleId, staleChanges, new Set(["flow:space"])).space, { name: "docs" }, "stale saved space.id is stripped when space.name changes");

  const cleared = { ...quick(), folder: "/w/acme-api" };
  const clearChanges = diffFlows(saved, cleared);
  assert.deepEqual(clearChanges, [{ id: "flow:space", kind: "space", from: "api", to: "" }]);
  assert.equal(changeTitle(clearChanges[0], saved, cleared), "Remove the space and save as a template");
  assert.equal(mergeFlows(saved, cleared, clearChanges, new Set(["flow:space"])).space, undefined);

  const fromTemplate = { ...quick(), folder: "/w/acme-api" };
  const setSpace = { ...fromTemplate, space: { name: "api" } };
  const setChanges = diffFlows(fromTemplate, setSpace);
  assert.deepEqual(setChanges, [{ id: "flow:space", kind: "space", from: "", to: "api" }]);
  assert.equal(changeTitle(setChanges[0], fromTemplate, setSpace), "Move the canvas to space api");
  assert.deepEqual(mergeFlows(fromTemplate, setSpace, setChanges, new Set(["flow:space"])).space, { name: "api" });

  const omittedId = { ...saved, space: { name: "api" } };
  assert.deepEqual(diffFlows(saved, omittedId), [], "omitted space.id with same space.name is no change");
  assert.deepEqual(mergeFlows(saved, omittedId, [], new Set()).space, { name: "api", id: "s1" }, "saved space.id is preserved when there is no flow:space change");

  const sameNameOtherId = { ...saved, space: { name: "api", id: "s2" } };
  const idChanges = diffFlows(saved, sameNameOtherId);
  assert.deepEqual(idChanges, [{ id: "flow:space", kind: "space", from: "api", to: "api" }]);
  assert.deepEqual(mergeFlows(saved, sameNameOtherId, idChanges, new Set(["flow:space"])).space, { name: "api", id: "s2" });
  assert.deepEqual(mergeFlows(saved, sameNameOtherId, idChanges, new Set()).space, { name: "api", id: "s1" });
});

test("Keep on a pilot draft keeps the canvas's pilot settings, and takes the draft's when it has its own", () => {
  const pilot = { runtime: "claude", model: "opus", effort: "high", permission: "acceptEdits", instructions: "Ask before a run on main." };
  const saved = { ...quick(), pilot };
  const d = withSpeed();
  const changes = diffFlows(saved, d);
  const kept = mergeFlows(saved, d, changes, new Set(changes.map((c) => c.id)));
  assert.deepEqual(kept.pilot, pilot);
  const own = { runtime: "codex", model: "", effort: "" };
  assert.deepEqual(mergeFlows(saved, { ...d, pilot: own }, changes, new Set()).pilot, own);
});

test("a change of the canvas's base or a Request's base shows in the review, and a drop keeps the saved one", async () => {
  const { diffFlows, mergeFlows, changeTitle } = await import("../mods/agent-flows/diff.js");
  const saved = {
    name: "API", folder: "/w/acme-api", nodes: [{ id: "request", kind: "request", x: 0, y: 0 }, { id: "b", kind: "agent", template: "builder", x: 1, y: 0 }],
    wires: [{ id: "w1", from: "request", to: "b", name: "request", type: "text" }],
  };
  const draft = { ...saved, base: "origin/develop", nodes: [{ ...saved.nodes[0], base: "origin/release" }, saved.nodes[1]] };
  const changes = diffFlows(saved, draft);
  assert.deepEqual(changes.map((c) => c.id).sort(), ["flow:base", "node:request"]);
  const flowBase = changes.find((c) => c.id === "flow:base");
  assert.equal(changeTitle(flowBase, saved, draft), "New runs start from origin/develop");
  assert.equal(changeTitle(changes.find((c) => c.id === "node:request"), saved, draft), "Change Request: runs start from default to origin/release");
  assert.equal(changeTitle({ ...flowBase, from: "origin/develop", to: "" }, saved, draft), "New runs start from the repo's work branch");
  const all = mergeFlows(saved, draft, changes, new Set(changes.map((c) => c.id)));
  assert.equal(all.base, "origin/develop");
  assert.equal(all.nodes.find((n) => n.id === "request").base, "origin/release");
  const none = mergeFlows({ ...saved, base: "origin/main" }, draft, diffFlows({ ...saved, base: "origin/main" }, draft), new Set());
  assert.equal(none.base, "origin/main");
  assert.equal(none.nodes.find((n) => n.id === "request").base, undefined);
});

const framed = (groups) => ({ ...quick(), groups });
const fixAndCheck = (nodes = ["builder", "verifier"], extra = {}) => ({ id: "fix", title: "Fix and check", color: "amber", nodes, ...extra });

test("a draft that removes a frame gives one change, and Keep removes the frame", () => {
  const saved = framed([fixAndCheck()]), draft = quick();
  const changes = diffFlows(saved, draft);
  assert.deepEqual(changes.map((c) => [c.id, c.kind]), [["group:fix", "remove-group"]]);
  assert.equal(changeTitle(changes[0], saved, draft), "Remove the frame Fix and check");
  assert.equal(mergeFlows(saved, draft, changes, new Set(["group:fix"])).groups, undefined);
  assert.deepEqual(mergeFlows(saved, draft, changes, new Set()).groups, saved.groups, "a dropped removal keeps the saved frame");
  const o = overlay(saved, draft, changes, new Set());
  assert.deepEqual(o.flow.groups, saved.groups, "the overlay shows the frame the merge keeps");
  assert.equal(o.pins.size, 0, "a frame change has no pin");
  assert.equal(overlay(saved, draft, changes, new Set(["group:fix"])).flow.groups, undefined);
});

test("a draft that adds a frame gives one change", () => {
  const saved = quick(), draft = framed([fixAndCheck()]);
  const changes = diffFlows(saved, draft);
  assert.deepEqual(changes.map((c) => [c.id, c.kind]), [["group:fix", "add-group"]]);
  assert.equal(changeTitle(changes[0], saved, draft), "New frame Fix and check");
  assert.deepEqual(mergeFlows(saved, draft, changes, new Set(["group:fix"])).groups, draft.groups);
  assert.equal(mergeFlows(saved, draft, changes, new Set()).groups, undefined);
});

test("a frame change that the person drops keeps the saved frame, and frame changes come after node and wire changes", () => {
  const saved = framed([fixAndCheck()]);
  const draft = framed([fixAndCheck(["builder"], { title: "Fix", color: "teal" })]);
  draft.nodes[1].model = "opus";
  const changes = diffFlows(saved, draft);
  assert.deepEqual(changes.map((c) => c.id), ["node:builder", "group:fix"]);
  assert.deepEqual(changes[1].fields, ["title", "color", "nodes"]);
  assert.equal(changeTitle(changes[1], saved, draft), "Change the frame Fix: title, color, nodes");
  const dropped = mergeFlows(saved, draft, changes, new Set(["node:builder"]));
  assert.deepEqual(dropped.groups, saved.groups);
  assert.equal(dropped.nodes[1].model, "opus");
  assert.deepEqual(mergeFlows(saved, draft, changes, new Set(changes.map((c) => c.id))).groups, draft.groups);
  assert.deepEqual(mergeFlows(saved, draft, changes, new Set()).groups, saved.groups, "every change dropped gives the saved frames");
});

test("a removed node in a frame gives a node change and no frame change", () => {
  const saved = framed([fixAndCheck()]);
  const draft = withSpeed();
  draft.nodes = draft.nodes.filter((n) => n.id !== "verifier");
  draft.wires = draft.wires.filter((w) => w.from !== "verifier" && w.to !== "verifier");
  draft.groups = [fixAndCheck(["builder", "speed"])];
  const changes = diffFlows(saved, draft);
  assert.ok(!changes.some((c) => c.group), "the added and the removed node carry their place in the frame");
  assert.ok(changes.some((c) => c.id === "node:verifier" && c.kind === "remove-node"));
  const all = mergeFlows(saved, draft, changes, new Set(changes.map((c) => c.id)));
  assert.deepEqual(all.groups, [fixAndCheck(["builder", "speed"])]);
  const none = mergeFlows(saved, draft, changes, new Set());
  assert.deepEqual(none.groups, saved.groups, "a dropped removal puts the node back in its frame");
  const shown = overlay(saved, draft, changes, new Set(changes.map((c) => c.id)));
  assert.deepEqual(shown.flow.groups[0].nodes, ["builder", "verifier", "speed"], "the overlay frame holds the removed node it still shows");
});

test("a frame that only holds an added node is no change of its own, and goes with that node", () => {
  const saved = quick(), draft = withSpeed();
  draft.groups = [{ id: "speed", title: "Speed", color: "teal", nodes: ["speed"] }];
  const changes = diffFlows(saved, draft);
  assert.ok(!changes.some((c) => c.group));
  assert.deepEqual(mergeFlows(saved, draft, changes, new Set(changes.map((c) => c.id))).groups, draft.groups);
  assert.equal(mergeFlows(saved, draft, changes, new Set()).groups, undefined);
});

test("a node moved from one frame to another gives two frame changes, and keeping one passes the check", () => {
  const saved = framed([fixAndCheck(["builder"]), { id: "check", title: "Check", color: "blue", nodes: ["verifier"] }]);
  const draft = framed([fixAndCheck(["builder", "verifier"]), { id: "check", title: "Check", color: "blue", nodes: ["ready"] }]);
  const changes = diffFlows(saved, draft);
  assert.deepEqual(changes.map((c) => c.id), ["group:fix", "group:check"]);
  const one = mergeFlows(saved, draft, changes, new Set(["group:fix"]));
  assert.deepEqual(one.groups.map((g) => [g.id, g.nodes]), [["fix", ["builder", "verifier"]]], "the node stays in the first frame that lists it");
  assert.deepEqual(check(one), []);
});
