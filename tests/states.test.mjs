import { test } from "node:test";
import assert from "node:assert/strict";
import { host, reset } from "herdr";
import { states } from "gpui-base";
import { readFileSync } from "node:fs";
import { Editor } from "../mods/agent-flows/editor.js";
import { parse } from "../mods/agent-flows/flow.js";
import { newRun } from "../mods/agent-flows/run.js";
import AgentFlows from "../mods/agent-flows/main.js";

const cx = { spawn() {}, notify() {}, sleep: async () => {}, focus_handle: () => ({}), stop_propagation() {} };
const flow = parse(readFileSync(new URL("../mods/agent-flows/examples/full-feature.json", import.meta.url), "utf8")).flow;

test("the editor makes its text fields once: selections and undo fill them, and make no new state", () => {
  reset();
  const ed = new Editor({ dir: "/d/workflows", nodesDir: "/d/nodes", examples: "/m/examples", canvas: "api", pilot: () => null });
  ed.history.push(flow);
  ed.bind();
  const made = states.made;
  for (let i = 0; i < 10; i += 1) ed.select(i % 2 ? { node: "planner" } : null);
  assert.equal(states.made, made);
  assert.equal(ed.fields.name.value(), flow.name);
  ed.history.push({ ...flow, name: "Other" });
  ed.bind();
  assert.equal(ed.fields.name.value(), "Other");
  assert.equal(states.made, made);
});

test("closing a settings dialog or the New canvas dialog releases its text states", async () => {
  for (const props of [{ settings: { kind: "canvas", values: { name: "API", description: "", folder: "/w" }, token: "t" }, overlay: "o1" }, { overlay: "o2", space: "s1" }]) {
    reset();
    host.props = () => props;
    host.checking = () => true;
    const before = new Set(states.live);
    const view = new AgentFlows();
    view.init({}, cx);
    const mine = [...states.live].filter((s) => !before.has(s));
    assert.ok(mine.length >= 2, "the dialog made its states");
    await view.close(cx);
    assert.ok(mine.every((s) => s.released), "each state is released");
  }
  reset();
});

test("closing a canvas tab releases the editor's own text states", async () => {
  reset();
  host.props = () => ({ canvas: "api" });
  host.checking = () => true;
  const view = new AgentFlows();
  view.init({}, cx);
  const ed = view.editor;
  ed.history.push(flow);
  ed.openPicker({ x: 10, y: 10 });
  ed.edit({ ...ed.history.now, groups: [{ id: "g1", title: "Build", color: "amber", nodes: ["builder"] }] });
  ed.frameRight("g1", { position: { x: 0, y: 0 } }, cx);
  const mine = [ed.fields.name, ed.fields.description, ed.lastQuery, ed.lastTitle].filter(Boolean);
  assert.equal(mine.length, 4, "the editor made its states");
  await view.close(cx);
  assert.ok(mine.every((s) => s.released), "each editor state is released");
  reset();
});
