import { test } from "node:test";
import assert from "node:assert/strict";
import { host, reset } from "herdr";
import { findId, walk } from "gpui-kit";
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
  const { pilot } = ed;
  const mine = [ed.fields.name, ed.fields.description, ed.lastQuery, ed.lastTitle, pilot.name, pilot.input].filter(Boolean);
  assert.equal(mine.length, 6, "the editor and its pilot made their states");
  pilot.input.handlers.focus();
  assert.equal(pilot.typing, true);
  await view.close(cx);
  assert.ok(mine.every((s) => s.released), "each state is released");
  const { made } = states;
  assert.deepEqual([pilot.typing, pilot.mend(), states.made - made], [false, false, 0], "a closed canvas makes no box again");
  reset();
});

/** Opens a dialog view on `props`; `draw()` gives its texts and runs the tasks that the draw started. */
function openDialog(props) {
  reset();
  host.props = () => props;
  host.checking = () => true;
  const view = new AgentFlows(), tasks = [], notes = { count: 0 };
  view.init({}, cx);
  const drawCx = { ...cx, spawn: (body) => { tasks.push(body); }, notify() { notes.count += 1; } };
  const tree = () => view.render(drawCx);
  return {
    view, tasks, notes, tree,
    texts: () => walk(tree()).flatMap((e) => e.kids.filter((k) => typeof k === "string")),
    mend: async () => { for (const body of tasks.splice(0)) await body(drawCx); },
  };
}

const typeIn = (st, text) => { st.set_value(text); st.handlers.change(null, cx); };

/** Releases field `key` of `at` after `text` was typed in it, and checks that the dialog draws, shows `text`, and makes only that field again. */
async function releasedIn(d, at, key, text, { others = [], blocked = null } = {}) {
  const old = at[key], keep = others.map((k) => at[k]);
  typeIn(old, text);
  old.release();
  assert.ok(d.texts().includes(text), `${key}: the text shows in the field's place`);
  if (blocked) assert.equal(findId(d.tree(), blocked).handlers.on_click, undefined, `${key}: ${blocked} is off`);
  d.tree();
  assert.equal(d.tasks.length, 1, `${key}: the draws start one task for a new field`);
  d.notes.count = 0;
  await d.mend();
  assert.deepEqual([at[key] === old, at[key].value(), others.map((k) => at[k] === keep[others.indexOf(k)])], [false, text, others.map(() => true)]);
  assert.equal(d.notes.count, 1, `${key}: one redraw`);
  assert.ok(walk(d.tree()).some((e) => e.args[0] === at[key]));
  assert.equal(d.tasks.length, 0);
  at[key].release();
  assert.doesNotThrow(() => at[key].handlers.change(null, cx), `${key}: a late change of a released field`);
  d.tree();
  assert.equal(d.tasks.length, 1, `${key}: a second release gets its own task`);
  const { made } = states;
  await d.view.close(cx);
  await d.mend();
  assert.equal(states.made, made, `${key}: a closed dialog makes no field`);
  reset();
}

const settingsOf = (kind, values, more = {}) => ({ settings: { kind, id: "x", values, token: "t", inputs: [], outputs: [], ...more }, overlay: "o1" });
const SETTINGS = {
  canvas: [settingsOf("canvas", { name: "API", description: "", folder: "/w", base: "" }), ["name", "description", "folder", "base"]],
  node: [settingsOf("node", { title: "Builder", runtime: "claude", model: "", effort: "", permission: "", tools: [], instructions: "", folder: "", base: "" }, { agent: true }), ["title", "model", "instructions", "folder"]],
  wire: [settingsOf("wire", { name: "plan", type: "text", send: "", when: "it fails", use: "", loop: { max: 3 } }, { fromAgent: true, toAgent: true }), ["name", "send", "use"]],
  pilot: [settingsOf("pilot", { runtime: "claude", model: "", effort: "", permission: "", instructions: "" }), ["model", "instructions"]],
};
for (const [kind, [props, keys]] of Object.entries(SETTINGS)) {
  test(`a released field stops no draw of the ${kind} settings, and the dialog makes that field again`, async () => {
    for (const key of keys) {
      const d = openDialog(JSON.parse(JSON.stringify(props)));
      await releasedIn(d, d.view.settings.f, key, "acme text", { others: keys.filter((k) => k !== key) });
    }
  });
}

test("a released field stops no draw of the New canvas dialog, and Create is off until it is back", async () => {
  for (const [key, other] of [["name", "folder"], ["folder", "name"]]) {
    const d = openDialog({ overlay: "o2", space: "s1" });
    d.view.creating.loaded = true;
    await releasedIn(d, d.view.creating, key, "acme-api", { others: [other], blocked: "new-canvas-create" });
  }
  const d = openDialog({ overlay: "o2", space: "s1" });
  host.spaces = () => [{ id: "s1", name: "api", active: true, folder: "/w/acme-api", tabs: [] }];
  d.view.creating.name.release();
  await assert.rejects(d.view.creating.create(), /not ready/);
  reset();
});

test("a released field stops no draw of the node dialog, and sends nothing until it is back", async () => {
  for (const [key, node, send] of [["note", "ok", "node-send"], ["reply", "planner", "node-reply-send"]]) {
    const d = openDialog({ node: { run: "14", node, canvas: "api", runsDir: "/d/runs" }, overlay: "o3" });
    const dialog = d.view.nodeDialog, run = newRun({ id: "14", number: 14, flow, repo: "/src/acme-api", text: "Add limits.", worktree: "/wt/af-14", branch: "af/14" });
    const gate = flow.nodes.find((n) => n.kind === "gate").id, agent = flow.nodes.find((n) => n.kind === "agent").id;
    run.status = "running";
    Object.assign(run.nodes[gate], { state: "waiting", round: 1, held: { value: "The plan.", type: "text" } });
    Object.assign(run.nodes[agent], { state: "working", round: 1, bg: { count: 1, label: "" } });
    dialog.run = run;
    dialog.spec.node = key === "note" ? gate : agent;
    dialog.content = { text: "The plan." };
    let acts = 0;
    dialog.act = () => { acts += 1; };
    if (!findId(d.tree(), send)) throw new Error(`${node}: the dialog has no ${send}`);
    const old = dialog[key];
    typeIn(old, "Keep the 429 body.");
    old.release();
    dialog.sendChanges(cx);
    dialog.sendReply(cx);
    assert.equal(acts, 0);
    d.tree();
    await d.mend();
    await releasedIn(d, dialog, key, "Keep the 429 body.", { others: [key === "note" ? "reply" : "note"], blocked: send });
  }
});

test("a released field stops no draw of a chat whose session is gone, and Continue is off until it is back", async () => {
  const d = openDialog({ chat: { gone: "session", title: "Builder", number: 14, canvas: "api", run: "14", node: "builder", branch: "af/14" }, overlay: "o4" });
  await releasedIn(d, d.view.chat, "note", "Finish the tests.", { blocked: "chat-gone-continue" });
});

test("a repair of a dialog's field that fails lets the next draw try again", async () => {
  const d = openDialog({ overlay: "o2", space: "s1" }), { fields, name } = d.view.creating;
  const { mend } = fields;
  name.release();
  d.tree();
  fields.mend = () => { throw new Error("no new state"); };
  await assert.rejects(d.mend(), /no new state/);
  fields.mend = mend;
  d.tree();
  assert.equal(d.tasks.length, 1);
  await d.mend();
  assert.equal(d.view.creating.name.value(), "");
  reset();
});
