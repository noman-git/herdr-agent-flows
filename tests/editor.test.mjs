import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { calls, callsOf, host, reset } from "herdr";
import { parse, serialize } from "../mods/agent-flows/flow.js";
import { Editor } from "../mods/agent-flows/editor.js";
import { diffFlows } from "../mods/agent-flows/diff.js";
import { History, nodeBox } from "../mods/agent-flows/editing.js";
import { runnerOf, sectionFor } from "./support/runs.mjs";
import { walk } from "gpui-kit";
import { fakeFiles } from "./support/fs.mjs";
import { blankDraft, draftWorld, largeDraft } from "./support/newdraft.mjs";
import { pilotPaths } from "../mods/agent-flows/pilot.js";
import { basePath, keepBase, readBase, removeDraft } from "../mods/agent-flows/draftbase.js";

const flow = parse(readFileSync(new URL("../mods/agent-flows/examples/full-feature.json", import.meta.url), "utf8")).flow;
const t = new Proxy({}, { get: () => "#000" });
const focus = { focus() {}, is_focused: () => false };

test("check() and dirty run once per edit, not once per draw", () => {
  reset();
  const ed = new Editor({ dir: "/d/workflows", nodesDir: "/d/nodes", examples: "/m/examples", canvas: "full-feature", pilot: () => null });
  ed.history.push(flow);
  ed.slug = "full-feature";
  ed.render(t, focus, null);
  const list = ed.problems(), dirty = ed.dirtyMemo;
  for (let i = 0; i < 10; i += 1) ed.render(t, focus, null);
  assert.equal(ed.problems(), list, "10 draws with no edit reuse the check's list");
  assert.equal(ed.dirtyMemo, dirty, "10 draws with no edit reuse the dirty result");
  ed.edit({ ...ed.history.now, name: "Other" });
  ed.render(t, focus, null);
  assert.notEqual(ed.problems(), list, "an edit checks again");
  assert.equal(ed.dirty, true);
  const after = ed.problems();
  ed.render(t, focus, null);
  assert.equal(ed.problems(), after);
  reset();
});

const texts = (e) => walk(e).flatMap((x) => x.kids.filter((k) => typeof k === "string"));
const call = (e, key) => e.calls.find((c) => c[0] === key)?.slice(1);
const nodes = {
  request: { id: "billing", kind: "request", x: 24, y: 64, title: "Billing export" },
  long: { id: "retries", kind: "request", x: 24, y: 164, title: "Webhook retries" },
  gate: { id: "ok", kind: "gate", x: 294, y: 64, title: "Approval" },
  end: { id: "ready", kind: "end", x: 564, y: 64, title: "Ready for review" },
  agent: { id: "speed", kind: "agent", x: 294, y: 164, title: "Speed check", template: "custom", runtime: "claude" },
};
const widths = { request: 130, long: 130, gate: 140, end: 120, agent: 210 };
const tags = { changed: "changed", new: "new", reuse: "saved node", removed: "removed", dropped: "dropped" };

test("a change tag sits on the node's top edge, so the title keeps the head row and the node keeps its size", () => {
  reset();
  const ed = new Editor({ dir: "/d/workflows", nodesDir: "/d/nodes", examples: "/m/examples", canvas: "full-feature", pilot: () => null });
  ed.history.push(flow);
  for (const z of [0.71, 1]) {
    ed.zoom = z;
    for (const [key, n] of Object.entries(nodes)) {
      const s = ed.toScreen(n);
      for (const [mark, tag] of Object.entries(tags)) {
        const card = ed.nodeCard(t, n, false, { mark, pin: 1 });
        const where = `${mark} on ${n.title} at ${z}`;
        assert.deepEqual(call(card, "w"), [widths[key] * z], `${where}: the node keeps its width`);
        assert.ok(texts(card.kids[0]).includes(n.title), `${where}: the title is in the head row`);
        assert.ok(!texts(card).includes(tag), `${where}: the tag is not in the node, where it takes the title's room`);
        const box = ed.markTag(t, n, { mark, pin: 1 });
        assert.ok(texts(box).includes(tag), `${where}: markTag gives the tag`);
        assert.ok(call(box, "absolute"), `${where}: the tag is placed on the canvas`);
        assert.deepEqual(call(box, "left"), [s.x], `${where}: the tag's row starts at the node's left edge`);
        assert.deepEqual(call(box, "w"), [widths[key] * z], `${where}: the tag's row is as wide as the node`);
        assert.deepEqual(call(box, "top"), [s.y - 9 * z], `${where}: the tag sits on the top edge`);
        assert.deepEqual(call(box, "pr"), [14 * z], `${where}: the tag sits 14 from the right edge`);
        assert.ok(call(box, "justify_end"), `${where}: the tag sits at the right`);
        assert.ok(call(box.kids[0], "bg"), `${where}: the tag has the canvas color behind it`);
        assert.equal(Boolean(call(box, "opacity")), mark === "dropped", `${where}: only a dropped node's tag fades`);
      }
      assert.equal(ed.markTag(t, n, null), null, `${n.title} with no mark has no tag`);
    }
  }
  reset();
});

/** An editor on a canvas in `folder` with `base`, whose Request has `requestBase`; it records the settings it opens. */
function baseEditor({ base = "", requestBase = "" } = {}) {
  reset();
  const ed = new Editor({ dir: "/d/workflows", nodesDir: "/d/nodes", examples: "/m/examples", canvas: "api", pilot: () => null });
  const canvas = { ...flow, folder: "/w/acme-api", ...(base ? { base } : {}) };
  canvas.nodes = canvas.nodes.map((n) => (n.kind === "request" && requestBase ? { ...n, base: requestBase } : n));
  ed.history.push(canvas);
  ed.slug = "api";
  return ed;
}

const opened = () => callsOf("openOverlay").at(-1)[0].props.settings;
const saved = (ed, kind, id, values) => ed.applySettings({ token: ed.settingsToken, kind, id, values, action: "save" }, { spawn() {}, notify() {} });

test("Canvas settings open with the canvas's base and its folder, and Save writes a branch or removes the key", () => {
  const ed = baseEditor({ base: "origin/develop" });
  ed.openCanvasSettings();
  assert.equal(opened().values.base, "origin/develop");
  assert.equal(opened().baseFolder, "/w/acme-api");
  saved(ed, "canvas", "canvas", { ...opened().values, base: " origin/release " });
  assert.equal(ed.history.now.base, "origin/release");
  ed.openCanvasSettings();
  saved(ed, "canvas", "canvas", { ...opened().values, base: "" });
  assert.equal("base" in ed.history.now, false);
  ed.openCanvasSettings();
  assert.equal(opened().values.base, "");
  saved(ed, "canvas", "canvas", { ...opened().values, base: "origin/my branch" });
  assert.equal("base" in ed.history.now, false, "a text that is not a branch name is not kept");
  reset();
});

test("Request settings open with the Request's base, the canvas folder and the canvas's base, and Save writes or removes it", () => {
  const ed = baseEditor({ base: "origin/develop" });
  const id = ed.history.now.nodes.find((n) => n.kind === "request").id;
  ed.openNodeSettings(id);
  assert.equal(opened().values.base, "");
  assert.equal(opened().baseFolder, "/w/acme-api");
  assert.equal(opened().canvasBase, "origin/develop");
  saved(ed, "node", id, { ...opened().values, base: "origin/release" });
  assert.equal(ed.history.now.nodes.find((n) => n.id === id).base, "origin/release");
  ed.openNodeSettings(id);
  assert.equal(opened().values.base, "origin/release");
  saved(ed, "node", id, { ...opened().values, base: "" });
  assert.equal("base" in ed.history.now.nodes.find((n) => n.id === id), false);
  const agent = ed.history.now.nodes.find((n) => n.kind === "agent").id;
  ed.openNodeSettings(agent);
  assert.equal("base" in opened().values, false, "only a Request has the field");
  assert.equal(opened().baseFolder, undefined);
  reset();
});

/** Run #14 of the Full feature example: its Builder works in round 1, its Verifier is done, its Approval waits. */
function gearRun() {
  const copy = { ...flow, nodes: flow.nodes.map((n) => (n.id === "builder" ? { ...n, model: "sonnet", effort: "high" } : n)) };
  return {
    id: "r14", number: 14, status: "running", text: "Add a CSV export to acme-billing", flow: copy,
    nodes: { request: { state: "done" }, planner: { state: "done", round: 1 }, ok: { state: "waiting" }, builder: { state: "working", round: 1 }, verifier: { state: "done", round: 1 } },
  };
}

function gearEditor(recipe = flow) {
  reset();
  const ed = new Editor({ dir: "/d/workflows", nodesDir: "/d/nodes", examples: "/m/examples", canvas: "full-feature", pilot: () => null });
  ed.history.push(recipe);
  ed.slug = "full-feature";
  return ed;
}

const ids = (e) => walk(e).map((x) => x.$id).filter(Boolean);
const cxOf = () => { const cx = { stopped: false, notified: 0, stop_propagation() { cx.stopped = true; }, notify() { cx.notified += 1; }, spawn() {} }; return cx; };
const hover = (ed, run, id, on = true) => { const cx = cxOf(); ed.runNodeCard(t, run.flow.nodes.find((d) => d.id === id), run).handlers.on_hover(on, cx); return cx; };
const card = (ed, run, id) => ed.runNodeCard(t, run.flow.nodes.find((d) => d.id === id), run);

test("a run's node shows its state at rest, and its chat icon and a gear with the pointer on it", () => {
  const ed = gearEditor(), run = gearRun();
  for (const id of ["builder", "verifier", "ok"]) {
    const rest = card(ed, run, id);
    assert.ok(!ids(rest).includes(`run-gear-r14-${id}`), `${id} at rest has no gear`);
    assert.ok(!ids(rest).includes(`run-chat-r14-${id}`), `${id} at rest has no chat icon`);
    assert.equal(hover(ed, run, id).notified, 1, "the pointer on a node draws again");
    assert.equal(hover(ed, run, id).notified, 0, "the same node again draws nothing");
    const near = card(ed, run, id);
    assert.ok(ids(near).includes(`run-gear-r14-${id}`), `${id} with the pointer on it has a gear`);
    assert.equal(ids(near).includes(`run-chat-r14-${id}`), id !== "ok", `${id}: only an agent with a round has a chat icon`);
    assert.ok(!texts(near).some((x) => /working|done|waits/.test(x)), `${id}: the tools take the state's place`);
  }
  assert.ok(texts(card(ed, run, "builder")).includes("Builder"));
  assert.ok(!ids(card(ed, run, "builder")).includes("run-gear-r14-builder"), "the pointer on the Approval takes it off the Builder");
  assert.ok(texts(card(ed, run, "builder")).includes("◐ working"));
  assert.equal(hover(ed, run, "builder", false).notified, 0, "leaving a node that is not hovered changes nothing");
  assert.equal(hover(ed, run, "ok", false).notified, 1);
  assert.equal(ed.hoverRun, null);
  reset();
});

test("the gear on a run's agent node opens settings with runScope to switch the run, both, or workflow only; non-agent nodes keep the note", () => {
  const routed = [];
  const ed = gearEditor(), run = gearRun();
  ed.route = async (x) => { routed.push(x); };
  hover(ed, run, "builder");
  const gear = walk(card(ed, run, "builder")).find((x) => x.$id === "run-gear-r14-builder");
  const cx = cxOf();
  gear.handlers.on_mouse_down(null, cx);
  assert.ok(cx.stopped, "the press does not reach the card, which opens the node dialog");
  const overlays = callsOf("openOverlay");
  assert.equal(overlays.length, 1);
  const spec = overlays[0][0].props.settings;
  assert.equal(spec.kind, "node");
  assert.equal(spec.id, "builder");
  assert.equal(spec.values.model, "sonnet", "the dialog starts with the run's own copy");
  assert.deepEqual(spec.runScope, { run: "r14", number: 14, active: true, defaultScope: "run", hasWorkflow: true });

  // Run-only scope routes a switch and leaves the workflow untouched.
  assert.equal(ed.applySettings({ token: ed.settingsToken, kind: "node", id: "builder", run: "r14", values: { ...spec.values, scope: "run", runtime: "antigravity", model: "gemini-4-neon", effort: "high" }, action: "save" }, cxOf()), true);
  assert.deepEqual(routed.at(-1), { action: "switch", run: "r14", node: "builder", runtime: "antigravity", model: "gemini-4-neon", effort: "high", permission: "" });
  assert.equal(ed.history.now.nodes.find((n) => n.id === "builder").model, "", "run-only leaves the workflow untouched");

  // Workflow-only scope updates the workflow and routes no switch.
  ed.openNodeSettings("builder", { run });
  assert.equal(ed.applySettings({ token: ed.settingsToken, kind: "node", id: "builder", run: "r14", values: { ...spec.values, scope: "workflow", model: "haiku" }, action: "save" }, cxOf()), true);
  assert.equal(routed.length, 1, "workflow-only routes no switch");
  assert.equal(ed.history.now.nodes.find((n) => n.id === "builder").model, "haiku", "workflow-only updates the workflow");

  // Both scope routes a switch AND updates the workflow.
  ed.openNodeSettings("builder", { run });
  assert.equal(ed.applySettings({ token: ed.settingsToken, kind: "node", id: "builder", run: "r14", values: { ...spec.values, scope: "both", runtime: "antigravity", model: "gemini-4-neon", effort: "high" }, action: "save" }, cxOf()), true);
  assert.equal(routed.length, 2);
  assert.equal(ed.history.now.nodes.find((n) => n.id === "builder").runtime, "antigravity");

  hover(ed, run, "ok");
  walk(card(ed, run, "ok")).find((x) => x.$id === "run-gear-r14-ok").handlers.on_mouse_down(null, cxOf());
  assert.equal(callsOf("openOverlay").at(-1)[0].props.settings.note[1], "Run #14 keeps the copy it started with: Approval.");
  ed.openNodeSettings("builder");
  assert.equal("note" in callsOf("openOverlay").at(-1)[0].props.settings, false, "the recipe's own gear has no note");
  assert.equal("runScope" in callsOf("openOverlay").at(-1)[0].props.settings, false, "the recipe's own gear has no runScope");
  reset();
});

test("a run's node has no gear while the canvas is locked, or when the workflow no longer has the node", () => {
  let ed = gearEditor();
  const run = gearRun();
  ed.pilot.phase = "review";
  assert.ok(ed.locked);
  hover(ed, run, "builder");
  let near = card(ed, run, "builder");
  assert.ok(!ids(near).includes("run-gear-r14-builder"), "no gear while the pilot's review locks the canvas");
  assert.ok(ids(near).includes("run-chat-r14-builder"), "the chat icon stays");
  hover(ed, run, "ok");
  near = card(ed, run, "ok");
  assert.ok(!ids(near).includes("run-gear-r14-ok"));
  assert.ok(texts(near).includes("●"), "with no tool to show, the Approval keeps its state");
  ed = gearEditor({ ...flow, nodes: flow.nodes.filter((n) => n.id !== "verifier"), wires: flow.wires.filter((w) => w.from !== "verifier" && w.to !== "verifier") });
  hover(ed, run, "verifier");
  near = card(ed, run, "verifier");
  assert.ok(!ids(near).includes("run-gear-r14-verifier"), "no gear for a node the workflow no longer has");
  assert.ok(ids(near).includes("run-chat-r14-verifier"));
  reset();
});

test("a run's section title shows the run's status with the mark and color its nodes use", () => {
  const ed = gearEditor();
  const tones = new Proxy({}, { get: (_t, k) => (typeof k === "string" ? `#${k}` : undefined) });
  const cases = [
    ["running", { builder: { state: "working", round: 1 } }, "◐ Builder working", "#working"],
    ["needs", { ok: { state: "waiting" } }, "● Approval waits for you", "#blocked"],
    ["done", { ok: { state: "done" }, builder: { state: "done", round: 1 }, verifier: { state: "done", round: 1 } }, "✓ done", "#done"],
    ["stopped", { ok: { state: "waiting" }, builder: { state: "working", round: 1 } }, "■ stopped", "#muted"],
  ];
  for (const [status, nodes, words, ink] of cases) {
    const idle = Object.fromEntries(flow.nodes.map((n) => [n.id, { state: "idle", round: 0 }]));
    const run = { ...gearRun(), status, nodes: { ...idle, request: { state: "done" }, planner: { state: "done", round: 1 }, ...nodes } };
    const title = walk(ed.runSection(tones, sectionFor(ed, run))).find((x) => x.kids.includes(words));
    assert.ok(title, `${status}: the title says "${words}"`);
    assert.deepEqual(call(title, "text_color"), [ink], `${status}: the title has the ${ink.slice(1)} color`);
  }
  reset();
});

/** Run #14 with its Builder in API state `agent`; a stop makes the Builder need you, as run.js does. */
function apiRun(agent) {
  const run = gearRun();
  const stop = agent.kind === "error" || (agent.kind === "limit" && !agent.waits);
  run.status = stop ? "needs" : "running";
  run.nodes = { ...Object.fromEntries(flow.nodes.map((n) => [n.id, { state: "idle", round: 0 }])), ...run.nodes, ok: { state: "done" }, builder: { state: stop ? "needs" : "working", round: 1, terminal: "t14", agent, problem: stop ? "Builder stopped on an API error" : "" } };
  return run;
}
const STOPPED = { kind: "error", text: "API Error: The response stopped arriving. The response above may be incomplete.", error: "server_error", tries: 10, at: new Date(2026, 11, 19, 10, 42).getTime() };

test("a run's node shows what its agent waits on, and the section's title says it", () => {
  const ed = gearEditor();
  const cases = [
    [{ kind: "retrying", attempt: 3, max: 10, wait: 20, text: "529 Overloaded" }, "↻ retrying 3/10 · 20s", "◐ Builder retries: API Error 529 Overloaded"],
    [{ kind: "limit", resets: "9:20am", waits: true, text: "You've hit your 5-hour limit · resets 9:20am (UTC)" }, "◷ limit · resets 9:20am", "◐ Builder waits for the limit to reset at 9:20am"],
    [STOPPED, "✕ API error", "● Builder needs you"],
    [{ kind: "quiet", minutes: 14, last: "" }, "◌ no output 14m", "◐ Builder has shown nothing new for 14 min"],
  ];
  for (const [agent, word, line] of cases) {
    const run = apiRun(agent);
    assert.ok(texts(card(ed, run, "builder")).includes(word), `${agent.kind}: the node says "${word}"`);
    assert.ok(texts(ed.runSection(t, sectionFor(ed, run))).includes(line), `${agent.kind}: the title says "${line}"`);
  }
  reset();
});

test("a stopped node has a red border and a card with the error, Try again and Chat, and its section grows taller", async () => {
  const routed = [];
  const ed = gearEditor();
  ed.route = async (x) => { routed.push(x); };
  const run = apiRun(STOPPED);
  assert.deepEqual(call(card(ed, run, "builder"), "border"), [2]);
  const section = ed.runSection(t, sectionFor(ed, run));
  const all = texts(section);
  assert.ok(all.includes("Stopped on an API error"));
  assert.ok(all.includes("after 10 tries · 10:42"));
  assert.ok(all.includes(STOPPED.text));
  assert.ok(ids(section).includes("stop-chat-r14-builder"));
  walk(section).find((x) => x.$id === "stop-retry-r14-builder").handlers.on_mouse_down(null, cxOf());
  await new Promise((r) => setTimeout(r, 1));
  assert.deepEqual(routed, [{ action: "retry", run: "r14", node: "builder" }]);
  const plain = gearRun();
  assert.equal(sectionFor(ed, run).h - sectionFor(ed, plain).h, 112, "the section with the card is taller");
  assert.deepEqual(call(card(ed, plain, "builder"), "border"), [1]);
  assert.ok(!ids(ed.runSection(t, sectionFor(ed, apiRun({ kind: "retrying", attempt: 3, max: 10, wait: 20, text: "529 Overloaded" })))).includes("stop-retry-r14-builder"), "a retry has no card");
  reset();
});

const { newRun } = await import("../mods/agent-flows/run.js");
const { answering, nodeAsk } = await import("../mods/agent-flows/sessionstate.js");
const { askHeight, steadyHeight } = await import("../mods/agent-flows/editor.js");

/** Run `number` of Full feature on the canvas full-feature, whose node `id` works and asks `msg`, with `screen`. */
function askingRun(number, id, msg, screen = "") {
  const run = newRun({ id: String(number), number, flow: { ...flow, nodes: flow.nodes.map((n) => (n.id === id ? { ...n, runtime: "claude" } : n)) }, repo: "/w/acme-api", text: `Request ${number}`, worktree: `/wt/af-${number}`, branch: `af/full-feature-${number}`, space: "api", now: 0 });
  run.canvas = "full-feature";
  run.status = "needs";
  Object.assign(run.nodes[id], { state: "working", round: 1, terminal: `t${number}`, seen: "blocked", asks: true, ask: nodeAsk({ state: "blocked", kind: "question", msg }, screen) });
  return run;
}

/** An editor whose view has room for all of `runs`, in an open box, with what its clicks sent in `routed`. */
function askingEditor(runs) {
  const routed = [], runner = runnerOf(runs);
  const ed = new Editor({ dir: "/d/workflows", nodesDir: "/d/nodes", examples: "/m/examples", canvas: "full-feature", pilot: () => null, runner: () => runner, route: async (x) => { routed.push(x); } });
  ed.history.push(flow);
  ed.slug = "full-feature";
  ed.openFlows = new Set([flow.nodes.find((n) => n.kind === "request").id]);
  ed.size = { width: 6000, height: 6000 };
  ed.prepare();
  return { ed, routed };
}

test("2 nodes that ask in 2 runs show 2 question cards under their nodes, with a button for each option and Chat", async () => {
  reset();
  const r14 = askingRun(14, "builder", "answer: Where should the 429 test go? (tests/limits.test.ts · tests/burst.test.ts · A new file)", "  Ask · Test file\n  ↑/↓ to navigate · enter to select · esc to cancel\n");
  const r15 = askingRun(15, "planner", "answer: Keep the typo fix to the pricing page only? (Only the page · The whole site)");
  const { ed, routed } = askingEditor([r15, r14]);
  const root = ed.render(t, focus, null);
  const all = walk(root);
  const card14 = all.find((e) => e.$id === "ask-14-builder"), card15 = all.find((e) => e.$id === "ask-15-planner");
  assert.ok(card14 && card15, "both cards show");
  assert.ok(texts(card14).includes("Where should the 429 test go?"));
  assert.ok(texts(card14).includes("Test file"));
  assert.ok(texts(card15).includes("Planner asks"), "a question with no header names the node");
  assert.deepEqual(walk(card14).filter((e) => /^ask-opt-/.test(e.$id ?? "")).map((e) => e.kids[0]), ["tests/limits.test.ts", "tests/burst.test.ts", "A new file"]);
  assert.deepEqual(walk(card15).filter((e) => /^ask-opt-/.test(e.$id ?? "")).map((e) => e.kids[0]), ["Only the page", "The whole site"]);
  assert.ok(walk(card14).some((e) => e.$id === "ask-chat-14-builder") && walk(card15).some((e) => e.$id === "ask-chat-15-planner"));
  const cx = { stop_propagation() {}, notify() {}, spawn() {} };
  walk(card14).find((e) => e.$id === "ask-opt-14-builder-1").handlers.on_mouse_down({}, cx);
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(routed, [{ action: "answer", run: "14", node: "builder", option: 1, ask: r14.nodes.builder.ask.id }]);
  reset();
});

test("a run's section grows by its question card, and the box and the next section move down with it", () => {
  reset();
  const plain = askingRun(15, "planner", "answer: Keep it? (yes · no)");
  Object.assign(plain.nodes.planner, { asks: false, ask: null });
  const asking = askingRun(14, "builder", "answer: Where should the 429 test go? (tests/limits.test.ts · tests/burst.test.ts · A new file)");
  const { ed } = askingEditor([plain, asking]);
  const [o] = ed.layout().flows, first = ed.sectionOf("15"), second = ed.sectionOf("14");
  const boxes = flow.nodes.map(nodeBox), step = first.h;
  assert.ok(step > Math.max(...boxes.map((b) => b.y + b.h)) - Math.min(...boxes.map((b) => b.y)), "a plain section has room for the run's nodes");
  assert.ok(second.h > step, "the asking run's section is taller");
  assert.equal(second.top, first.top + step, "the section under the plain run starts one plain section lower");
  assert.equal(o.extra, step + second.h, "the box has room for both");
  assert.ok(askHeight(asking.nodes.builder.ask) >= 130);
  reset();
});

test("a node's question with 3 parts shows the tab row and the part on the screen, and the Submit tab lists each answer", async () => {
  reset();
  const fx = (name) => readFileSync(new URL(`./fixtures/ask-screens/${name}.txt`, import.meta.url), "utf8");
  const status = JSON.parse(readFileSync(new URL("./fixtures/ask-screens/status.json", import.meta.url), "utf8"));
  const part = askingRun(14, "builder", status["parts-2"].msg, fx("parts-2"));
  const sub = askingRun(15, "planner", status["parts-submit"].msg, fx("parts-submit"));
  const { ed, routed } = askingEditor([sub, part]);
  const all = walk(ed.render(t, focus, null));
  const card = all.find((e) => e.$id === "ask-14-builder");
  assert.ok(texts(card).includes("Limit · part 2 of 3"));
  assert.ok(walk(card).some((e) => e.$id === "ask-tabs-14-builder"));
  assert.ok(texts(card).includes("Which limit (per key) comes first?"));
  assert.deepEqual(walk(card).filter((e) => /^ask-opt-/.test(e.$id ?? "")).map((e) => e.kids[0]), ["Burst", "Daily", "Both"]);
  assert.ok(!texts(card).some((x) => /Answer in the chat\.$/.test(x)), "no note");
  const done = all.find((e) => e.$id === "ask-15-planner");
  assert.ok(texts(done).includes("Submit · 3 of 3 answered"));
  assert.ok(texts(done).includes("test/limits.test.js (Recommended)"));
  assert.deepEqual(walk(done).filter((e) => /^ask-opt-/.test(e.$id ?? "")).map((e) => e.kids[0]), ["Submit answers", "Cancel"]);
  const cx = { stop_propagation() {}, notify() {}, spawn() {} };
  walk(done).find((e) => e.$id === "ask-opt-15-planner-0").handlers.on_mouse_down({}, cx);
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(routed, [{ action: "answer", run: "15", node: "planner", option: 0, ask: sub.nodes.planner.ask.id }]);
  const one = askingRun(16, "builder", status.recommended.msg, fx("recommended"));
  assert.ok(askHeight(part.nodes.builder.ask) > askHeight(one.nodes.builder.ask), "the tab row makes the card taller");
  assert.ok(askHeight(sub.nodes.planner.ask) >= 150);
  reset();
});

test("right after a click on a part, the node's card shows the part answered with the chosen option and Reading part 2, with Chat only", () => {
  reset();
  const fx = (name) => readFileSync(new URL(`./fixtures/ask-screens/${name}.txt`, import.meta.url), "utf8");
  const status = JSON.parse(readFileSync(new URL("./fixtures/ask-screens/status.json", import.meta.url), "utf8"));
  const run = askingRun(14, "builder", status["parts-1"].msg, fx("parts-1"));
  run.nodes.builder.ask = answering(run.nodes.builder.ask, 0);
  const last = askingRun(15, "planner", status["parts-3"].msg, fx("parts-3"));
  last.nodes.planner.ask = answering(last.nodes.planner.ask, 0);
  const { ed } = askingEditor([last, run]);
  const all = walk(ed.render(t, focus, null));
  const card = all.find((e) => e.$id === "ask-14-builder");
  assert.ok(texts(card).includes("Limit · part 2 of 3"));
  assert.ok(walk(card).some((e) => e.$id === "ask-tabs-14-builder"));
  const answered = walk(card).find((e) => e.$id === "ask-answered-14-builder");
  assert.ok(texts(answered).includes("Store") && texts(answered).includes("Redis (Recommended)") && texts(answered).includes("✓"));
  assert.ok(texts(walk(card).find((e) => e.$id === "ask-reading-14-builder")).includes("Reading part 2"));
  assert.equal(walk(card).filter((e) => /^ask-opt-/.test(e.$id ?? "")).length, 0, "no option buttons while it reads");
  assert.ok(walk(card).some((e) => e.$id === "ask-chat-14-builder"));
  assert.ok(!texts(card).some((x) => /Answer in the chat\.$/.test(x)), "no note");
  const sub = all.find((e) => e.$id === "ask-15-planner");
  assert.ok(texts(sub).includes("Submit · 3 of 3 answered"));
  assert.ok(texts(sub).includes("Reading the Submit tab"));
  reset();
});

test("the card of a question with several parts keeps the height of its tallest part, from part 1 to Submit", () => {
  reset();
  const fx = (name) => readFileSync(new URL(`./fixtures/ask-screens/${name}.txt`, import.meta.url), "utf8");
  const status = JSON.parse(readFileSync(new URL("./fixtures/ask-screens/status.json", import.meta.url), "utf8"));
  const one = nodeAsk(status["parts-1"], fx("parts-1")), two = nodeAsk(status["parts-2"], fx("parts-2"));
  const three = nodeAsk(status["parts-3"], fx("parts-3")), sub = nodeAsk(status["parts-submit"], fx("parts-submit"));
  const seq = [one, answering(one, 0), two, answering(two, 1), three, answering(three, 0), sub];
  const seen = {};
  const heights = seq.map((a) => steadyHeight(seen, a));
  const largest = Math.max(...seq.map((a) => askHeight(a)));
  assert.equal(askHeight(answering(one, 0)), askHeight(one), "reading after a one-row part keeps its height");
  assert.ok(new Set(seq.map((a) => askHeight(a))).size > 1, "the parts differ in height");
  heights.forEach((h, i) => assert.equal(h, Math.max(...seq.slice(0, i + 1).map((a) => askHeight(a))), `step ${i}`));
  assert.equal(heights.at(-1), largest);
  assert.equal(steadyHeight(seen, nodeAsk({ state: "blocked", kind: "question", msg: "answer: Which port? (8080 · 9090)" })), askHeight(nodeAsk({ state: "blocked", kind: "question", msg: "answer: Which port? (8080 · 9090)" })), "another question starts again");
  const run = askingRun(14, "builder", status["parts-3"].msg, fx("parts-3"));
  const { ed } = askingEditor([run]);
  const minH = (card) => card.calls.find((c) => c[0] === "min_h")?.[1];
  const first = walk(ed.render(t, focus, null)).find((e) => e.$id === "ask-14-builder");
  assert.equal(minH(first), undefined, "no min height on the tallest part");
  const tall = ed.sectionOf("14").h;
  run.nodes.builder.ask = answering(three, 0);
  ed.prepare();
  assert.ok(askHeight(run.nodes.builder.ask) < askHeight(three));
  const card = walk(ed.render(t, focus, null)).find((e) => e.$id === "ask-14-builder");
  assert.equal(minH(card), askHeight(three), "while it reads, the card keeps part 3's height");
  assert.equal(ed.sectionOf("14").h, tall, "and the section keeps its size");
  reset();
});

test("a question with several parts, and a wait with no options, show their text, a note and Chat, with no option buttons", () => {
  reset();
  const parts = askingRun(14, "builder", "answer: In which order should acme-billing migrate? (invoices first · customers first)", "  Ask  Order   Suites   Submit\n  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel\n");
  const waits = askingRun(16, "verifier", "Approve the patch to src/limits.ts?");
  const { ed } = askingEditor([waits, parts]);
  const all = walk(ed.render(t, focus, null));
  for (const [id, text] of [["ask-14-builder", "In which order should acme-billing migrate?"], ["ask-16-verifier", "Approve the patch to src/limits.ts?"]]) {
    const card = all.find((e) => e.$id === id);
    assert.ok(texts(card).includes(text), id);
    assert.equal(walk(card).filter((e) => /^ask-opt-/.test(e.$id ?? "")).length, 0, `${id}: no option buttons`);
    assert.ok(walk(card).some((e) => /^ask-chat-/.test(e.$id ?? "")), `${id}: Chat`);
    assert.ok(texts(card).some((x) => /Answer in the chat\.$/.test(x)), `${id}: the note`);
  }
  reset();
});

const { collapsedNodeState, nodeNeedsYou, replyHeight, replyText } = await import("../mods/agent-flows/editor.js");
const { states } = await import("gpui-base");
const REPLY_ASKS = "I added the per-key limiter in src/limits.js and npm test passes (12 tests). Before I wire it into the gateway, one choice is yours: should the daily limit reset at midnight UTC, or at each key's own midnight in its time zone? UTC is simpler.";
const REPLY_DONE = "Done. The limiter is in src/limits.js, with 12 tests in test/limits.test.js.\nnpm test passes and the branch is pushed.";

/** Run `number` of Full feature, whose node `id` ended its turn with no report and waits for your reply with `text`. */
function replyRun(number, id, text, asks) {
  const run = askingRun(number, id, "x");
  Object.assign(run.nodes[id], { state: "needs", seen: "idle", asks: false, ask: null, problem: "waits", reply: { id: `${number}:1:1`, text, asks } });
  return run;
}

test("the card of an interrupted node says so and always has Ask for the report, with no last message and with a question", async () => {
  reset();
  for (const [text, asks] of [["", false], [REPLY_ASKS, true]]) {
    const run = replyRun(14, "builder", text, asks);
    run.nodes.builder.reply.interrupted = true;
    const { ed, routed } = askingEditor([run]);
    ed.syncReplies();
    const all = walk(ed.render(t, focus, null)), card = all.find((e) => e.$id === "reply-14-builder");
    assert.ok(texts(card).includes("Builder was interrupted"));
    assert.ok(texts(all.find((e) => e.$id === "run-14-builder")).includes("● interrupted"));
    assert.equal(ed.runWords(run), "Builder was interrupted");
    walk(card).find((e) => e.$id === "reply-report-14-builder").handlers.on_mouse_down({}, { stop_propagation() {}, notify() {}, spawn() {} });
    await new Promise((ok) => setImmediate(ok));
    assert.equal(routed[0].action, "tell");
  }
});

const CX = { stop_propagation() {}, notify() {}, spawn() {} };

test("an agent that was not resumed shows a card with the reason, Continue and Chat, and the canvas a line about the restart", async () => {
  reset();
  const lost = askingRun(14, "builder", "x"), back = askingRun(12, "builder", "x");
  Object.assign(lost.nodes.builder, { state: "needs", asks: false, ask: null, problem: "x", recover: { state: "failed", why: "its session file is gone", round: 1 } });
  Object.assign(back.nodes.builder, { state: "working", asks: false, ask: null });
  lost.resumes = { batch: 1, done: [] };
  back.resumes = { batch: 1, done: [{ node: "builder", round: 1, at: 1 }] };
  const { ed, routed } = askingEditor([lost, back]);
  const all = walk(ed.render(t, focus, null)), card = all.find((e) => e.$id === "lost-14-builder"), line = all.find((e) => e.$id === "canvas-resumes");
  for (const text of ["Builder was not resumed", "Its session file is gone."]) assert.ok(texts(card).includes(text), text);
  assert.ok(texts(all.find((e) => e.$id === "run-14-builder")).includes("● not resumed"));
  assert.equal(ed.runWords(lost), "Builder was not resumed");
  assert.deepEqual(texts(line).filter((x) => /esum|restarted/.test(x)), ["Herdr restarted", "✓ Resumed 1 of 2 agents: #12 Builder", "● Not resumed: #14 Builder"]);
  walk(card).find((e) => e.$id === "lost-continue-14-builder").handlers.on_mouse_down({}, CX);
  walk(line).find((e) => e.$id === "canvas-resumes-close").handlers.on_mouse_down({}, CX);
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(routed.map((x) => [x.action, x.run]).sort(), [["continue", "14"], ["resumes-seen", "12"], ["resumes-seen", "14"]]);
  assert.match(routed.find((x) => x.action === "continue").text, /Carry on with the work/);
});

test("the question of a node whose terminal is gone after a restart shows its options as text, with a reply field and Chat", async () => {
  reset();
  const run = askingRun(14, "builder", "x");
  Object.assign(run.nodes.builder, { terminal: null, detached: { at: 1, term: null }, ask: { id: "q", state: "asks", header: "Currency", text: "Which currency does the acme invoice use?", questions: [{ header: "Currency", options: [{ label: "Euro" }, { label: "Dollar" }] }] } });
  const { ed, routed } = askingEditor([run]);
  ed.syncReplies();
  const all = walk(ed.render(t, focus, null)), card = all.find((e) => e.$id === "reply-14-builder");
  assert.ok(!all.some((e) => String(e.$id).startsWith("ask-")), "no option buttons");
  for (const text of ["Currency", "Which currency does the acme invoice use?", "Euro or Dollar. Herdr restarted, so the option buttons are gone. A reply or Chat opens its session again."]) assert.ok(texts(card).includes(text), text);
  assert.deepEqual(walk(card).map((e) => e.$id).filter((x) => /^reply-(send|chat|report|close)-/.test(x ?? "")), ["reply-send-14-builder", "reply-chat-14-builder"]);
  ed.replies.get("14/builder").set_value("Euro");
  walk(card).find((e) => e.$id === "reply-send-14-builder").handlers.on_mouse_down({}, CX);
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(routed, [{ action: "tell", run: "14", node: "builder", text: "Euro" }]);
});

test("a node that waits for your reply shows a card with the last message, a reply field, Send and Chat; Ask for the report only when it asks nothing", async () => {
  reset();
  const asks = replyRun(14, "builder", REPLY_ASKS, true), done = replyRun(15, "builder", REPLY_DONE, false);
  const { ed, routed } = askingEditor([done, asks]);
  assert.equal(ed.syncReplies(), true, "the view's pass makes the reply fields");
  const all = walk(ed.render(t, focus, null));
  const card = all.find((e) => e.$id === "reply-14-builder"), card2 = all.find((e) => e.$id === "reply-15-builder");
  assert.ok(card && card2, "both cards show");
  assert.ok(texts(card).includes("Builder waits for your reply"));
  const shown = texts(card).find((x) => x.startsWith("…"));
  assert.ok(shown.length <= 180, "the message is cut to a few lines");
  assert.ok(shown.endsWith("UTC is simpler."), "a long message keeps its end, where the agent asks");
  assert.ok(REPLY_ASKS.includes(` ${shown.slice(1)}`), "it starts at a word");
  assert.ok(walk(card).some((e) => call(e, "tooltip")?.[0] === REPLY_ASKS), "the full text is in the tooltip");
  assert.ok(texts(card2).includes("Done. The limiter is in src/limits.js, with 12 tests in test/limits.test.js. npm test passes and the branch is pushed."), "one paragraph");
  const ids = (c) => walk(c).map((e) => e.$id).filter((x) => /^reply-(send|chat|report)-/.test(x ?? ""));
  assert.deepEqual(ids(card), ["reply-send-14-builder", "reply-chat-14-builder"]);
  assert.deepEqual(ids(card2), ["reply-send-15-builder", "reply-chat-15-builder", "reply-report-15-builder"]);
  const run = all.find((e) => e.$id === "run-14-builder");
  assert.ok(texts(run).includes("● waits for your reply"));
  assert.equal(ed.runWords(asks), "Builder waits for your reply");
  const cx = { stop_propagation() {}, notify() {}, spawn() {} };
  const field = ed.replies.get("14/builder");
  field.set_value("  UTC, please.  ");
  walk(card).find((e) => e.$id === "reply-send-14-builder").handlers.on_mouse_down({}, cx);
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(routed, [{ action: "tell", run: "14", node: "builder", text: "UTC, please." }]);
  assert.equal(field.value(), "", "Send empties the field");
  field.handlers.submit({}, cx);
  await new Promise((ok) => setImmediate(ok));
  assert.equal(routed.length, 1, "an empty field sends nothing");
  walk(card2).find((e) => e.$id === "reply-report-15-builder").handlers.on_mouse_down({}, cx);
  await new Promise((ok) => setImmediate(ok));
  assert.equal(routed[1].action, "tell");
  assert.match(routed[1].text, /^If your work is done, write your report now: the file \/wt\/af-15\/\.agent-flows\/15\/builder-1\.json, with the wire "pr"/);
  reset();
});

test("a run's section grows by the reply card; each card has one reply field, made outside render and released when the card goes", () => {
  reset();
  const asks = replyRun(14, "builder", REPLY_ASKS, true);
  const { ed } = askingEditor([asks]);
  const { h } = ed.sectionOf("14");
  assert.ok(replyHeight(asks.nodes.builder.reply) > replyHeight({ text: "", asks: false }), "a message makes the card taller");
  let before = states.made;
  const card = walk(ed.render(t, focus, null)).find((e) => e.$id === "reply-14-builder");
  assert.equal(states.made, before, "render makes no text state: Herdr refuses one there");
  assert.ok(texts(card).includes("Reply to Builder"), "before the pass, the card shows the field's hint");
  before = states.made;
  for (let i = 0; i < 5; i += 1) { ed.syncReplies(); ed.render(t, focus, null); }
  assert.equal(states.made - before, 1, "5 passes make one field");
  const field = ed.replies.get("14/builder");
  Object.assign(asks.nodes.builder, { state: "working", problem: "" });
  delete asks.nodes.builder.reply;
  assert.equal(ed.syncReplies(), true);
  assert.equal(field.released, true, "the field goes with its card");
  assert.equal(ed.replies.size, 0);
  assert.ok(ed.sectionOf("14").h < h, "the section is as tall as one with no card again");
  reset();
});

/**
 * The canvas's focus handle, as Herdr gives it: it counts focus() calls, and a focus() sends blur to each canvas field
 * that has focus.
 */
function canvasKeys(ed) {
  return {
    count: 0,
    focus() {
      this.count += 1;
      for (const st of [...ed.typed]) st.handlers.blur?.();
    },
    is_focused: () => false,
  };
}

/**
 * An editor with two runs whose Builder waits for your reply, so the canvas has 2 reply fields, a cx that counts
 * stops, and the canvas's focus handle `keys`.
 */
function typingEditor() {
  const { ed, routed } = askingEditor([replyRun(14, "builder", REPLY_ASKS, true), replyRun(15, "builder", REPLY_DONE, false)]);
  ed.syncReplies();
  const keys = canvasKeys(ed);
  ed.render(t, keys, null);
  const cx = { stops: 0, stop_propagation() { this.stops += 1; }, notify() {}, spawn: (f) => f(cx) };
  const press = (keystroke, mods = {}) => ed.key({ keystroke, ...mods }, cx);
  return { ed, routed, cx, press, keys, a: ed.replies.get("14/builder"), b: ed.replies.get("15/builder") };
}

test("while a reply field has focus, the canvas keys do not act; Escape and ⌘↵ still do, and after blur Space opens the search box", async () => {
  reset();
  const { ed, cx, press, a } = typingEditor();
  const ids = ed.history.now.nodes.map((n) => n.id);
  ed.select({ node: ids[0] });
  ed.selectNodes([ids[1]]);
  ed.select({ node: ids[0] });
  ed.edit({ ...ed.history.now, name: "Edited" });
  const now = ed.history.now, past = ed.history.past.length;
  a.handlers.focus();
  assert.equal(ed.typing(), true);
  for (const k of ["space", "backspace", "delete", "cmd-z", "cmd-shift-z", "cmd-a", "cmd-k", "ctrl-g", "ctrl-shift-g", "ctrl-d"]) press(k);
  assert.equal(ed.picker, null, "Space and ⌘K open no search box");
  assert.equal(ed.history.now, now, "no node goes, and ⌘Z and ⇧⌘Z leave the canvas as it is");
  assert.equal(ed.history.past.length, past);
  assert.equal(ed.history.now.nodes.length, ids.length);
  assert.equal(ed.sel?.node, ids[0], "the selected node stays selected");
  assert.equal(cx.stops, 0, "the keys go on to the field");
  ed.menu = { at: { x: 10, y: 10 } };
  press("escape");
  assert.equal(ed.menu, null, "Escape still closes a popup");
  const done = [];
  ed.pilot.sendAll = async () => { done.push("cards"); };
  ed.pilot.phase = "route";
  press("cmd-enter");
  await new Promise((r) => setTimeout(r, 1));
  assert.deepEqual(done, ["cards"], "⌘↵ still sends the pilot's cards");
  ed.pilot.phase = "idle";
  a.handlers.blur();
  assert.equal(ed.typing(), false);
  press("space");
  assert.ok(ed.picker, "after blur, Space opens the search box");
  reset();
});

test("with two reply fields, a focus on the second before the blur of the first keeps the canvas keys off", () => {
  reset();
  const { ed, press, a, b } = typingEditor();
  a.handlers.focus();
  b.handlers.focus();
  a.handlers.blur();
  press("space");
  assert.equal(ed.picker, null, "the second field still has focus");
  b.handlers.blur();
  press("space");
  assert.ok(ed.picker);
  reset();
});

test("a reply field that Herdr released stops no draw: its card shows the hint, and the other card keeps its draft", async () => {
  reset();
  const { ed, cx, routed, keys, a, b } = typingEditor();
  b.set_value("Looks good.");
  a.handlers.focus();
  a.release();
  const cards = () => { const all = walk(ed.render(t, keys, null)); return ["reply-14-builder", "reply-15-builder"].map((id) => all.find((e) => e.$id === id)); };
  const [card, other] = cards();
  assert.ok(texts(card).includes("Reply to Builder"), "the hint is in the field's place");
  assert.ok(walk(other).some((e) => e.kind === "input" && e.args[0] === b), "the other card has its field");
  walk(card).find((e) => e.$id === "reply-send-14-builder").handlers.on_mouse_down({}, cx);
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(routed, [], "Send does nothing");

  assert.equal(ed.syncReplies(), true, "the next look at the fields makes a new one");
  const next = ed.replies.get("14/builder");
  assert.deepEqual([next === a, next.released, ed.replies.get("15/builder") === b, b.value()], [false, false, true, "Looks good."], "only the released field is new");
  assert.deepEqual([ed.typed.size, ed.typing()], [0, false], "the released field does not keep the canvas keys off");
  assert.ok(walk(cards()[0]).some((e) => e.kind === "input" && e.args[0] === next));
  next.handlers.focus();
  assert.equal(ed.typing(), true);
  assert.equal(ed.syncReplies(), false);
  reset();
});

/** Types `text` in reply field `st`, as Herdr reports it. */
const typeIn = (st, text) => { st.set_value(text); st.handlers.change?.(null, { notify() {} }); };

test("a released reply field gets its text back for the same message, and not for a newer one, after a dismissal or after the card went", async () => {
  reset();
  const { ed, cx, routed, a } = typingEditor(), at = () => ed.replies.get("14/builder");
  const node = ed.runs().find((r) => r.id === "14").nodes.builder;
  typeIn(a, "UTC, please.");
  a.release();
  assert.doesNotThrow(() => a.handlers.change(null, cx), "a change between the release and the repair");
  ed.syncReplies();
  assert.equal(at().value(), "UTC, please.");
  a.handlers.submit({}, cx);
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(routed, [], "the released field sends nothing");

  node.reply = { ...node.reply, id: "14:2:2", text: "Another question?" };
  at().release();
  ed.syncReplies();
  assert.equal(at().value(), "", "a newer message starts with no text");

  typeIn(at(), "Not this one.");
  ed.dismissReply("14", "builder", "14:2:2", cx);
  await new Promise((ok) => setImmediate(ok));
  at().release();
  ed.syncReplies();
  assert.equal(at().value(), "", "a dismissal drops the text");

  typeIn(at(), "Gone with its card.");
  const { reply } = node;
  Object.assign(node, { state: "working" });
  delete node.reply;
  ed.syncReplies();
  assert.equal(ed.replies.has("14/builder"), false);
  Object.assign(node, { state: "needs", reply });
  ed.syncReplies();
  assert.equal(at().value(), "");
  typeIn(at(), "x");
  ed.release();
  assert.deepEqual([ed.replies.size, ed.drafts.size, ed.replyTo.size], [0, 0, 0]);
  reset();
});

test("Send empties the reply field that shows when the answer comes, and leaves text you typed since", async () => {
  reset();
  const { ed, cx, a } = typingEditor(), at = () => ed.replies.get("14/builder"), node = ed.runs().find((r) => r.id === "14").nodes.builder;
  const answers = [];
  ed.act = () => new Promise((ok) => answers.push(ok));
  const answer = async () => { answers.shift()(); await new Promise((ok) => setImmediate(ok)); };
  typeIn(a, "First.");
  a.handlers.submit({}, cx);
  a.release();
  ed.syncReplies();
  assert.equal(at().value(), "First.", "until the answer comes, the text stays");
  await answer();
  assert.equal(at().value(), "", "the new field is emptied");
  at().release();
  ed.syncReplies();
  assert.equal(at().value(), "", "a sent text does not come back");

  typeIn(at(), "Second.");
  at().handlers.submit({}, cx);
  typeIn(at(), "Third.");
  await answer();
  assert.equal(at().value(), "Third.");
  at().handlers.submit({}, cx);
  node.reply = { ...node.reply, id: "14:3:3" };
  ed.syncReplies();
  await answer();
  assert.equal(at().value(), "Third.", "an answer for an older message changes nothing");
  reset();
});

test("a focused reply field that is released when its card goes does not keep the canvas keys off", () => {
  reset();
  const asks = replyRun(14, "builder", REPLY_ASKS, true);
  const { ed } = askingEditor([asks]);
  ed.syncReplies();
  const field = ed.replies.get("14/builder");
  field.handlers.focus();
  assert.equal(ed.typing(), true);
  Object.assign(asks.nodes.builder, { state: "working", problem: "" });
  delete asks.nodes.builder.reply;
  ed.syncReplies();
  assert.equal(field.released, true);
  assert.equal(ed.typed.size, 0, "the released field leaves the set");
  assert.equal(ed.typing(), false);
  const cx = { stop_propagation() {}, notify() {} };
  ed.key({ keystroke: "space" }, cx);
  assert.ok(ed.picker, "Space opens the search box");
  ed.picker.query.handlers.focus();
  ed.release();
  assert.equal(ed.typed.size, 0, "release() empties the set");
  reset();
});

test("with the search box focused, Space makes no new search box; a closed search box or frame menu does not keep the keys off", () => {
  reset();
  const { ed, press } = typingEditor();
  press("space");
  const query = ed.picker.query;
  query.handlers.focus();
  const made = states.made;
  press("space");
  assert.equal(ed.picker.query, query, "the same search box stays");
  assert.equal(states.made, made, "no new search box is made");
  assert.equal(query.released, false);
  press("escape");
  assert.equal(ed.picker, null, "Escape closes the search box");
  assert.equal(ed.typing(), false, "the closed search box takes no keys, also with no blur");
  press("space");
  assert.notEqual(ed.picker.query, query, "Space opens a new search box");
  assert.equal(query.released, true);
  assert.equal(ed.typed.has(query), false, "the old search box leaves the set");
  reset();
});

test("with the frame name focused, Backspace removes no picked node", () => {
  reset();
  const { ed, press } = typingEditor();
  const ids = ed.history.now.nodes.slice(0, 2).map((n) => n.id);
  ed.edit({ ...ed.history.now, groups: [{ id: "g1", title: "Build", color: "blue", nodes: ids }] });
  ed.frameRight("g1", { position: { x: 40, y: 40 } }, { stop_propagation() {}, notify() {} });
  const title = ed.frameMenu.title;
  title.handlers.focus();
  ed.selectNodes(ids);
  const now = ed.history.now;
  press("backspace");
  press("delete");
  assert.equal(ed.history.now, now, "the picked nodes stay");
  assert.equal(ed.picked.size, 2);
  press("escape");
  assert.equal(ed.frameMenu, null);
  press("backspace");
  assert.notEqual(ed.history.now, now, "with the menu closed, Backspace removes the picked nodes");
  reset();
});

test("Escape in the search box gives the keys back to the canvas, so Space opens the search box again", () => {
  reset();
  const { ed, cx, press, keys } = typingEditor();
  press("space");
  const query = ed.picker.query;
  query.handlers.focus();
  assert.equal(ed.typing(), true);
  const box = walk(ed.render(t, keys, null)).find((e) => e.$id === "picker");
  const before = keys.count;
  box.handlers.on_key_down({ keystroke: "escape" }, cx);
  assert.equal(ed.picker, null, "Escape closes the search box");
  assert.equal(keys.count, before + 1, "the canvas takes the focus");
  assert.equal(ed.typing(), false);
  assert.equal(ed.typed.has(query), false, "the search box got its blur");
  press("space");
  assert.ok(ed.picker, "Space opens the search box");
  assert.notEqual(ed.picker.query, query);
  reset();
});

test("Escape in the frame menu gives the keys back to the canvas, so Space opens the search box", () => {
  reset();
  const { ed, cx, press, keys } = typingEditor();
  const ids = ed.history.now.nodes.slice(0, 2).map((n) => n.id);
  ed.edit({ ...ed.history.now, groups: [{ id: "g1", title: "Build", color: "blue", nodes: ids }] });
  ed.frameRight("g1", { position: { x: 40, y: 40 } }, cx);
  ed.frameMenu.title.handlers.focus();
  assert.equal(ed.typing(), true);
  const before = keys.count;
  press("escape");
  assert.equal(ed.frameMenu, null, "Escape closes the frame menu");
  assert.equal(keys.count, before + 1, "the canvas takes the focus");
  assert.equal(ed.typing(), false);
  assert.equal(ed.typed.size, 0, "the frame name got its blur");
  press("space");
  assert.ok(ed.picker, "Space opens the search box");
  reset();
});

test("a node added from the search box gives the keys back to the canvas, so Backspace removes it; Custom agent leaves them to its dialog", () => {
  reset();
  const { ed, cx, press, keys } = typingEditor();
  const count = ed.history.now.nodes.length;
  press("space");
  const query = ed.picker.query;
  query.handlers.focus();
  query.set_value("Approval");
  query.handlers.change({}, cx);
  const before = keys.count;
  query.handlers.submit({}, cx);
  assert.equal(ed.picker, null, "Enter adds the node and closes the search box");
  assert.equal(ed.history.now.nodes.length, count + 1);
  const added = ed.sel?.node;
  assert.equal(ed.history.now.nodes.find((n) => n.id === added)?.kind, "gate");
  assert.equal(keys.count, before + 1, "the canvas takes the focus");
  assert.equal(ed.typing(), false);
  press("backspace");
  assert.equal(ed.history.now.nodes.length, count, "Backspace removes the new node");
  assert.ok(!ed.history.now.nodes.some((n) => n.id === added));
  press("space");
  ed.picker.query.handlers.focus();
  const rows = walk(ed.render(t, keys, null)).filter((e) => /^pick-/.test(e.$id ?? ""));
  const at = keys.count;
  rows[0].handlers.on_click({}, cx);
  assert.equal(ed.history.now.nodes.length, count + 1, "a click on Custom agent adds it");
  assert.equal(keys.count, at, "Custom agent opens its settings dialog and leaves the focus to it");
  press("space");
  ed.picker.query.handlers.focus();
  const rows2 = walk(ed.render(t, keys, null)).filter((e) => /^pick-/.test(e.$id ?? ""));
  rows2.at(-1).handlers.on_click({}, cx);
  assert.equal(keys.count, at + 1, "a click on another row gives the canvas the focus");
  reset();
});

test("with a reply field focused, a press on a node gives the keys back to the canvas, so Backspace removes the node and the field keeps its text", () => {
  reset();
  const { ed, cx, press, keys, a } = typingEditor();
  a.set_value("UTC, please.");
  a.handlers.focus();
  const id = ed.history.now.nodes.find((n) => n.kind === "gate").id;
  const count = ed.history.now.nodes.length;
  const before = keys.count;
  ed.nodeDown(id, { position: { x: 0, y: 0 } }, cx);
  ed.up({ position: { x: 0, y: 0 } }, cx);
  assert.equal(keys.count, before + 1, "the canvas takes the focus");
  assert.equal(ed.typing(), false);
  assert.equal(ed.sel?.node, id);
  press("backspace");
  assert.equal(ed.history.now.nodes.length, count - 1, "Backspace removes the node");
  assert.ok(!ed.history.now.nodes.some((n) => n.id === id));
  assert.equal(a.value(), "UTC, please.", "the field keeps its text");
  reset();
});

test("a press on a frame's title bar gives the keys back to the canvas, also on a locked canvas, and so does a press on a node there", () => {
  reset();
  const { ed, cx, keys, a } = typingEditor();
  const ids = ed.history.now.nodes.slice(0, 2).map((n) => n.id);
  ed.edit({ ...ed.history.now, groups: [{ id: "g1", title: "Build", color: "blue", nodes: ids }] });
  a.handlers.focus();
  let before = keys.count;
  ed.frameDown("g1", { position: { x: 0, y: 0 } }, cx);
  ed.up({ position: { x: 0, y: 0 } }, cx);
  assert.equal(keys.count, before + 1, "a press on the frame gives the canvas the focus");
  assert.equal(ed.typing(), false);
  assert.equal(ed.frameSel, "g1");
  ed.pilot.phase = "route";
  assert.equal(ed.locked, true);
  for (const press of [() => ed.frameDown("g1", { position: { x: 0, y: 0 } }, cx), () => ed.nodeDown(ids[0], { position: { x: 0, y: 0 } }, cx)]) {
    a.handlers.focus();
    before = keys.count;
    press();
    ed.up({ position: { x: 0, y: 0 } }, cx);
    assert.equal(keys.count, before + 1, "the locked canvas takes the focus");
    assert.equal(ed.typing(), false);
  }
  ed.pilot.phase = "idle";
  reset();
});

/** Calls `act` with reply field `a` focused, and returns how many times the canvas took the focus. */
function focusesOn(ed, keys, a, act) {
  a.handlers.focus();
  const before = keys.count;
  act();
  return keys.count - before;
}

const down = (el, cx) => el.handlers.on_mouse_down({ position: { x: 0, y: 0 } }, cx);
const byId = (root, id) => walk(root).find((e) => e.$id === id);

test("a right click on a node or a frame, and a drag from an output point, give the keys back to the canvas", () => {
  reset();
  const { ed, cx, keys, a } = typingEditor();
  const ids = ed.history.now.nodes.slice(0, 2).map((n) => n.id);
  ed.edit({ ...ed.history.now, groups: [{ id: "g1", title: "Build", color: "blue", nodes: ids }] });
  const at = { position: { x: 40, y: 40 } };
  assert.equal(focusesOn(ed, keys, a, () => ed.nodeRight(ids[0], at, cx)), 1, "right click on a node");
  assert.ok(ed.menu);
  assert.equal(focusesOn(ed, keys, a, () => ed.frameRight("g1", at, cx)), 1, "right click on a frame");
  assert.ok(ed.frameMenu);
  ed.closePopups();
  assert.equal(focusesOn(ed, keys, a, () => { ed.outDown(ids[0], at, cx); ed.up(at, cx); }), 1, "a drag from an output point");
  assert.equal(ed.typing(), false);
  reset();
});

test("a press on a wire's label or its gear gives the keys back to the canvas", () => {
  reset();
  const { ed, cx, keys, a } = typingEditor();
  const i = ed.history.now.wires.findIndex((w) => w.loop);
  const wid = ed.history.now.wires[i].id;
  const label = byId(ed.render(t, keys, null), `wire-${wid}`);
  assert.equal(focusesOn(ed, keys, a, () => down(label, cx)), 1, "a press on the label");
  assert.equal(ed.sel?.wire, i, "the label selects the wire");
  const gear = byId(ed.render(t, keys, null), `wire-gear-${wid}`);
  assert.equal(focusesOn(ed, keys, a, () => down(gear, cx)), 1, "a press on the gear");
  reset();
});

test("a press on the zoom and fit buttons gives the keys back to the canvas", () => {
  reset();
  const { ed, cx, keys, a } = typingEditor();
  for (const id of ["zoom-in", "zoom-out", "fit"]) {
    const el = byId(ed.render(t, keys, null), id);
    assert.equal(focusesOn(ed, keys, a, () => down(el, cx)), 1, id);
  }
  reset();
});

test("Undo and Save in the top bar give the keys back to the canvas", () => {
  reset();
  const { ed, keys, a } = typingEditor();
  const cx = { stop_propagation() {}, notify() {}, spawn() {} };
  ed.edit({ ...ed.history.now, name: "Edited" });
  const root = ed.render(t, keys, null);
  assert.equal(focusesOn(ed, keys, a, () => down(byId(root, "undo"), cx)), 1, "Undo");
  ed.edit({ ...ed.history.now, name: "Edited again" });
  const save = byId(ed.render(t, keys, null), "save");
  assert.equal(focusesOn(ed, keys, a, () => save.handlers.on_click({}, cx)), 1, "Save");
  reset();
});

test("a click on an item of the node menu or the frame menu gives the keys back to the canvas", () => {
  reset();
  const { ed, cx, keys, a } = typingEditor();
  const ids = ed.history.now.nodes.slice(0, 2).map((n) => n.id);
  ed.edit({ ...ed.history.now, groups: [{ id: "g1", title: "Build", color: "blue", nodes: ids }] });
  const at = { position: { x: 40, y: 40 } };
  ed.nodeRight(ids[0], at, cx);
  const dup = byId(ed.render(t, keys, null), "menu-duplicate");
  assert.equal(focusesOn(ed, keys, a, () => dup.handlers.on_click({}, cx)), 1, "Duplicate");
  assert.equal(ed.menu, null);
  ed.frameRight("g1", at, cx);
  const color = byId(ed.render(t, keys, null), "frame-color-red");
  assert.equal(focusesOn(ed, keys, a, () => color.handlers.on_click({}, cx)), 1, "a frame color");
  const select = byId(ed.render(t, keys, null), "frame-select");
  assert.equal(focusesOn(ed, keys, a, () => select.handlers.on_click({}, cx)), 1, "Select its nodes");
  assert.equal(ed.frameMenu, null);
  reset();
});

test("a press on a question card's option or Chat, or on a reply card's Send or Chat, gives the keys back to the canvas; a press on the reply field does not", async () => {
  reset();
  const asking = askingRun(14, "builder", "answer: Where should the 429 test go? (tests/limits.test.ts · tests/burst.test.ts · A new file)", "  Ask · Test file\n  ↑/↓ to navigate · enter to select · esc to cancel\n");
  const { ed } = askingEditor([asking, replyRun(15, "builder", REPLY_ASKS, true)]);
  ed.syncReplies();
  const keys = canvasKeys(ed);
  const cx = { stop_propagation() {}, notify() {}, spawn() {} };
  const a = ed.replies.get("15/builder");
  const root = ed.render(t, keys, null);
  for (const id of ["ask-opt-14-builder-0", "ask-chat-14-builder", "ask-14-builder", "reply-chat-15-builder"]) {
    assert.equal(focusesOn(ed, keys, a, () => down(byId(root, id), cx)), 1, id);
  }
  a.set_value("UTC, please.");
  assert.equal(focusesOn(ed, keys, a, () => down(byId(root, "reply-send-15-builder"), cx)), 1, "Send");
  await new Promise((ok) => setImmediate(ok));
  a.handlers.focus();
  const before = keys.count;
  assert.equal(byId(root, "reply-field-15-builder").handlers.on_mouse_down, undefined, "the field's box has no press handler of its own");
  down(byId(root, "reply-15-builder"), cx);
  assert.equal(keys.count, before, "a press on the reply card, where the field is, leaves the focus to the field");
  assert.equal(ed.typing(), true);
  reset();
});

test("a press in the search box or the frame menu's name leaves the focus to the field", () => {
  reset();
  const { ed, cx, press, keys } = typingEditor();
  press("space");
  ed.picker.query.handlers.focus();
  let before = keys.count;
  down(byId(ed.render(t, keys, null), "picker"), cx);
  assert.equal(keys.count, before, "a press on the search box");
  assert.equal(ed.typing(), true);
  press("escape");
  const ids = ed.history.now.nodes.slice(0, 2).map((n) => n.id);
  ed.edit({ ...ed.history.now, groups: [{ id: "g1", title: "Build", color: "blue", nodes: ids }] });
  ed.frameRight("g1", { position: { x: 40, y: 40 } }, cx);
  ed.frameMenu.title.handlers.focus();
  before = keys.count;
  const box = byId(ed.render(t, keys, null), "frame-menu");
  box.calls.filter((c) => c[0] === "on_mouse_down").forEach((c) => c.at(-1)({}, cx));
  assert.equal(keys.count, before, "a press on the frame menu");
  assert.equal(ed.typing(), true);
  reset();
});

test("focusLater gives the keys back to the canvas from a task, as Herdr refuses focus() during render; a saved settings dialog leaves it to the dialog's close event", async () => {
  reset();
  const { ed, keys } = typingEditor();
  const tasks = [];
  const cx = { spawn(body) { tasks.push(body); }, notify() {}, sleep: async () => {} };
  const before = keys.count;
  ed.focusLater(cx);
  assert.equal(keys.count, before, "no focus() in the call, which runs from render");
  assert.equal(tasks.length, 1);
  await tasks[0](cx);
  assert.equal(keys.count, before + 1, "the task gives the canvas the focus");
  ed.settingsToken = "tok-1";
  assert.equal(ed.applySettings({ token: "tok-1", kind: "canvas", values: { name: "Billing" }, action: "save" }, cx), true);
  assert.equal(tasks.length, 1, "applySettings asks for no focus: the dialog's close event does");
  assert.equal(keys.count, before + 1);
  reset();
});

test("focusLater leaves the keys with a canvas field or the prompt box that has focus when its task runs", async () => {
  reset();
  const { ed, keys, a } = typingEditor();
  const tasks = [];
  const cx = { spawn(body) { tasks.push(body); }, notify() {}, sleep: async () => {} };
  const before = keys.count;
  ed.focusLater(cx);
  a.handlers.focus();
  await tasks.pop()(cx);
  assert.equal(keys.count, before, "the reply field clicked after the dialog closed keeps the keys");
  a.handlers.blur();
  ed.pilot.typing = true;
  ed.focusLater(cx);
  await tasks.pop()(cx);
  assert.equal(keys.count, before, "the pilot's prompt box keeps the keys");
  ed.pilot.typing = false;
  ed.focusLater(cx);
  await tasks.pop()(cx);
  assert.equal(keys.count, before + 1, "with no field typing, the canvas takes the keys");
  reset();
});

test("Escape with no popup open does not move the focus", () => {
  reset();
  const { press, keys } = typingEditor();
  const before = keys.count;
  press("escape");
  assert.equal(keys.count, before);
  reset();
});

/** An editor on a canvas in `folder`, with `place` as gitPlace's answer from fake git and find calls. */
async function gitEditor(folder, { repo = null, below = [], space = { name: "work", id: "s1" } } = {}) {
  reset();
  const { host } = await import("herdr");
  const { fakeFiles } = await import("./support/fs.mjs");
  fakeFiles({ [`${folder}/notes.md`]: "", ...Object.fromEntries(below.map((b) => [`${folder}/${b}/.git/HEAD`, ""])) });
  const fs = host.exec;
  const asked = [];
  host.exec = async (bin, args = [], opts) => {
    if (bin === "git") { asked.push(opts.cwd); return repo ? { code: 0, stdout: repo, stderr: "" } : { code: 128, stdout: "", stderr: "fatal: not a git repository" }; }
    if (bin === "/usr/bin/find") return { code: 0, stdout: below.map((b) => `${folder}/${b}/.git`).join("\n"), stderr: "" };
    return fs(bin, args, opts);
  };
  const ed = new Editor({ dir: "/d/workflows", nodesDir: "/d/nodes", examples: "/m/examples", canvas: "work", pilot: () => null });
  ed.history.push({ ...flow, name: "Acme work", folder, ...(space ? { space } : {}) });
  ed.slug = "work";
  const tasks = [];
  const cx = { spawn: (body) => tasks.push(body(cx)), notify() {} };
  ed.followGit(cx);
  await Promise.all(tasks);
  return { ed, cx, tasks, asked };
}

test("a canvas whose folder is not in a git repository shows a strip under the top bar with its repositories as pills", async () => {
  const { ed } = await gitEditor("/home/me/acme-work", { below: ["acme-api", "acme-web"] });
  const strip = walk(ed.render(t, focus, null)).find((e) => e.$id === "git-strip");
  assert.ok(strip, "the strip shows");
  assert.ok(texts(strip).includes("~/acme-work is not in a git repository. Runs in worktrees fail there. Pick one of its git repositories:"));
  const pills = walk(strip).filter((e) => /^git-repo-/.test(e.$id ?? ""));
  assert.deepEqual(pills.map((e) => texts(e)[0]), ["acme-api", "acme-web"]);
  pills[1].handlers.on_click({}, {});
  const [spec] = callsOf("openOverlay").at(-1);
  assert.equal(spec.props.settings.kind, "canvas");
  assert.equal(spec.props.settings.values.folder, "~/acme-work/acme-web", "the pill puts its folder in the box");
  assert.equal(spec.props.settings.baseFolder, "~/acme-work/acme-web");
  walk(strip).find((e) => e.$id === "git-settings").handlers.on_click({}, {});
  assert.equal(callsOf("openOverlay").at(-1)[0].props.settings.values.folder, "/home/me/acme-work", "Canvas settings opens with the canvas folder");
  reset();
});

test("the canvas checks its folder once per folder, and shows no strip for a repo, a template or no folder", async () => {
  const repo = await gitEditor("/home/me/acme-api", { repo: "/home/me/acme-api" });
  assert.ok(!walk(repo.ed.render(t, focus, null)).some((e) => e.$id === "git-strip"));
  for (let i = 0; i < 5; i += 1) repo.ed.followGit(repo.cx);
  assert.equal(repo.tasks.length, 1, "draws with the same folder check it once");
  repo.ed.edit({ ...repo.ed.history.now, folder: "/home/me/acme-work" });
  repo.ed.followGit(repo.cx);
  assert.equal(repo.tasks.length, 2, "a new folder is checked again");
  const plain = await gitEditor("/home/me/notes");
  const strip = walk(plain.ed.render(t, focus, null)).find((e) => e.$id === "git-strip");
  assert.ok(texts(strip).includes("~/notes is not in a git repository. Runs in worktrees fail there. No folder one level below it is a git repository; pick a folder in one."));
  assert.ok(!walk(strip).some((e) => /^git-repo-/.test(e.$id ?? "")));
  const template = await gitEditor("/home/me/notes", { space: null });
  assert.equal(template.tasks.length, 0, "a template has no check");
  assert.ok(!walk(template.ed.render(t, focus, null)).some((e) => e.$id === "git-strip"));
  reset();
});

test("the canvas view checks its canvas folder when it draws", async () => {
  const { canvasView } = await import("./support/canvasview.mjs");
  const { view, cx } = await canvasView();
  view.render(cx);
  assert.equal(view.editor.gitFolder, "/w/acme-api");
  reset();
});

test("⌘↵ in the prompt box's Textarea does what ⌘↵ does on the canvas, and sends no text", async () => {
  reset();
  const ed = new Editor({ dir: "/d/workflows", nodesDir: "/d/nodes", examples: "/m/examples", canvas: "api", pilot: () => null });
  ed.history.push(flow);
  const p = ed.pilot;
  const done = [];
  p.sendAll = async () => { done.push("cards"); };
  p.doKeep = () => done.push("keep");
  p.send = () => done.push("text");
  const cx = { spawn: (f) => f(cx), notify() {}, stop_propagation() {} };
  p.phase = "route";
  p.input.set_value("check the 429 test\n");
  p.input.handlers.submit({ shift: false, secondary: true }, cx);
  await new Promise((r) => setTimeout(r, 1));
  assert.deepEqual(done, ["cards"], "the route cards go, and the text stays in the box");
  assert.equal(p.input.value(), "check the 429 test", "the new line the key put in is taken out");
  p.phase = "review";
  p.kept = new Set(["c1"]);
  p.input.handlers.submit({ shift: false, secondary: true }, cx);
  assert.deepEqual(done, ["cards", "keep"]);
  p.phase = "idle";
  p.input.set_value("hello\n");
  p.input.handlers.submit({ shift: false, secondary: true }, cx);
  assert.deepEqual(done, ["cards", "keep"], "with nothing open, ⌘↵ does nothing and sends no text");
  assert.equal(p.input.value(), "hello");
  ed.key({ keystroke: "cmd-enter" }, cx);
  p.phase = "route";
  ed.key({ keystroke: "cmd-enter" }, cx);
  await new Promise((r) => setTimeout(r, 1));
  assert.deepEqual(done, ["cards", "keep", "cards"], "the canvas's own ⌘↵ still sends the cards");
});

test("on the one-line field, ⌘↵ reaches the canvas itself, so its secondary submit sends no text", async () => {
  reset();
  const ed = new Editor({ dir: "/d/workflows", nodesDir: "/d/nodes", examples: "/m/examples", canvas: "api", pilot: () => null });
  const p = ed.pilot;
  const done = [];
  p.send = () => done.push("text");
  p.sendAll = async () => { done.push("cards"); };
  p.multiLine = false;
  p.phase = "route";
  p.input.set_value("check");
  const cx = { spawn: (f) => f(cx), notify() {}, stop_propagation() {} };
  p.submitted({ shift: false, secondary: true }, cx);
  assert.deepEqual(done, []);
  p.submitted({ shift: false, secondary: false }, cx);
  assert.deepEqual(done, ["text"]);
});

test("clicking a node in a collapsed workflow opens runs and highlights only runs needing attention on that node, or opens plain with no highlight", async () => {
  reset();
  const { HIGHLIGHT_MS, collapsedNodeState, nodeNeedsYou, roundedRectPoints } = await import("../mods/agent-flows/editor.js");
  const mkRun = (num, status, patch) => {
    const run = newRun({ id: String(num), number: num, flow, repo: "/w/acme-api", text: `Job ${num}`, worktree: `/wt/af-${num}`, branch: `af/full-feature-${num}`, space: "api", now: num });
    run.canvas = "full-feature";
    run.status = status;
    for (const [k, v] of Object.entries(patch)) Object.assign(run.nodes[k], v);
    return run;
  };
  const r1 = mkRun(1, "needs", { planner: { state: "done", round: 1 }, ok: { state: "waiting" } });
  const r2 = mkRun(2, "running", { planner: { state: "done", round: 1 }, ok: { state: "done" }, builder: { state: "working", round: 1 } });
  const r3 = mkRun(3, "needs", { planner: { state: "done", round: 1 }, ok: { state: "waiting" } });
  const allRuns = [r3, r2, r1];
  const reqId = flow.nodes.find((n) => n.kind === "request").id;
  const okDef = flow.nodes.find((n) => n.id === "ok");

  assert.equal(nodeNeedsYou(r1, "ok"), true);
  assert.equal(nodeNeedsYou(r2, "ok"), false);
  assert.equal(nodeNeedsYou(r3, "ok"), true);
  const agg = collapsedNodeState(okDef, allRuns, r3);
  assert.equal(agg.ink, "blocked");
  assert.equal(agg.text, "● 2 wait");

  // Scenario 1: click approval node while collapsed -> opens runs and highlights runs 1 and 3 for HIGHLIGHT_MS.
  const ed = new Editor({ dir: "/d/workflows", nodesDir: "/d/nodes", examples: "/m/examples", canvas: "full-feature", pilot: () => null, runner: () => runnerOf(allRuns) });
  ed.history.push(flow);
  ed.slug = "full-feature";
  const cx = { stop_propagation() {}, notify() {}, spawn() {} };
  ed.nodeDown("ok", { position: { x: 200, y: 100 }, modifiers: {} }, cx);
  ed.up({ position: { x: 201, y: 101 } }, cx);
  assert.equal(ed.openFlows.has(reqId), true, "workflow runs opened on node click");
  assert.deepEqual([...ed.highlight.runs].sort(), ["1", "3"], "highlights only runs needing approval");
  assert.equal(ed.highlight.node, "ok");
  assert.equal(ed.highlight.tone, "blocked");
  assert.equal(ed.highlight.until - ed.highlight.started, HIGHLIGHT_MS);
  const sec1 = ed.runSection(t, ed.sectionOf("1"));
  const sec2 = ed.runSection(t, ed.sectionOf("2"));
  assert.equal(sec1.kids.length, sec2.kids.length + 2, "highlighted run draws 2 animated border tracer layers");

  // Scenario 2: click builder node (no run needs attention on builder) while collapsed -> opens runs with no highlight.
  ed.openFlows.clear();
  ed.highlight = null;
  ed.nodeDown("builder", { position: { x: 300, y: 100 }, modifiers: {} }, cx);
  ed.up({ position: { x: 300, y: 100 } }, cx);
  assert.equal(ed.openFlows.has(reqId), true, "workflow runs opened even when no node needs you");
  assert.equal(ed.highlight, null, "no highlight when no run needs attention on clicked node");

  // Dragging a node (> 4 px) moves it without opening collapsed runs.
  ed.openFlows.clear();
  ed.nodeDown("builder", { position: { x: 300, y: 100 }, modifiers: {} }, cx);
  ed.move({ position: { x: 325, y: 115 } }, cx);
  ed.up({ position: { x: 325, y: 115 } }, cx);
  assert.equal(ed.openFlows.has(reqId), false, "dragging a node does not open collapsed runs");

  // Perimeter tracer points stay bounded on the rounded rectangle border.
  const pts = roundedRectPoints(10, 20, 200, 100, 10, 0.2, 0.25, 20);
  assert.equal(pts.length, 21);
  for (const p of pts) {
    assert.ok(p.x >= 9.99 && p.x <= 210.01 && p.y >= 19.99 && p.y <= 120.01);
  }
  reset();
});

const PROMPTS = JSON.parse(readFileSync(new URL("./fixtures/ask-screens/prompts.json", import.meta.url), "utf8"));
const { adapterOf } = await import("../mods/agent-flows/runtimes.js");
const { statusFrom } = await import("../mods/agent-flows/runtimes/base.js");

/** The recorded prompt `name` as the card gets it, with the adapter of its CLI. */
function promptOf(name) {
  const runtime = name.startsWith("agy") ? "antigravity" : "codex";
  const adapter = adapterOf(runtime);
  return { runtime, adapter, ask: adapter.nodeAsk(statusFrom(PROMPTS[name]), readFileSync(new URL(`./fixtures/ask-screens/${name}.txt`, import.meta.url), "utf8"), []) };
}

/** The card of a run whose Builder shows prompt `name`, and what its clicks sent. */
function promptCard(name) {
  const { runtime, ask, adapter } = promptOf(name);
  const run = askingRun(14, "builder", "answer: Keep it? (yes · no)");
  run.flow = structuredClone(run.flow);
  run.flow.nodes.find((n) => n.id === "builder").runtime = runtime;
  run.nodes.builder.ask = ask;
  const { ed, routed } = askingEditor([run]);
  const card = walk(ed.render(t, focus, null)).find((e) => e.$id === "ask-14-builder");
  const opts = walk(card).filter((e) => /^ask-opt-/.test(e.$id ?? ""));
  return { ask, adapter, routed, card, opts, click: (i) => opts.find((e) => e.$id === `ask-opt-14-builder-${i}`).handlers.on_mouse_down({}, { stop_propagation() {}, notify() {}, spawn() {} }) };
}

test("the node card shows every option of a Codex and an Antigravity prompt, and a click sends its index and the prompt's id", async () => {
  for (const [name, count, i] of [["codex-many", 12, 11], ["codex-trust", 2, 1], ["codex-command", 3, 1], ["codex-mcp", 4, 3], ["codex-plan", 3, 0], ["agy-command", 4, 2], ["agy-edit", 2, 1], ["agy-one", 3, 0]]) {
    reset();
    const c = promptCard(name);
    assert.equal(c.opts.length, count, name);
    assert.ok(walk(c.card).some((e) => e.$id === "ask-chat-14-builder"), name);
    c.click(i);
    await new Promise((ok) => setImmediate(ok));
    assert.deepEqual(c.routed, [{ action: "answer", run: "14", node: "builder", option: i, ask: c.ask.id }], name);
  }
  reset();
});

test("the card shows rows for several picks and for a long choice, chips for the rest, and is as tall as they need", async () => {
  reset();
  const long = promptCard("agy-command");
  assert.ok(texts(long.card).some((x) => x.endsWith("(Persist to settings.json)")), "the full label");
  assert.ok(askHeight(long.ask, long.adapter) > askHeight(promptOf("agy-edit").ask, long.adapter) + 100);
  const none = promptCard("agy-multi"), two = promptCard("agy-multi-picked");
  assert.equal(texts(none.card).filter((x) => x === "✓").length, 0);
  assert.equal(texts(two.card).filter((x) => x === "✓").length, 2);
  assert.equal(askHeight(none.ask, none.adapter), askHeight(two.ask, two.adapter), "a pick keeps the height");
  none.click(3);
  two.click(3);
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual([none.routed, two.routed.map((r) => r.option)], [[], [3]], "Submit does nothing until one is picked");
  reset();
});

test("a prompt that no click can answer shows its text, a note and Chat only", () => {
  for (const name of ["agy-plan", "agy-write-in"]) {
    reset();
    const c = promptCard(name);
    assert.equal(c.opts.length, 0, name);
    assert.ok(texts(c.card).includes(c.ask.text) && texts(c.card).includes(c.adapter.askNote(c.ask)), name);
    assert.ok(walk(c.card).some((e) => e.$id === "ask-chat-14-builder"), name);
  }
  reset();
});

test("the card of a Codex or Antigravity question with parts keeps the height of its tallest part", () => {
  for (const cli of ["codex", "agy"]) {
    const seen = {};
    const { adapter } = promptOf(`${cli}-parts-1`);
    const asks = [1, 2, 3].map((n) => promptOf(`${cli}-parts-${n}`).ask);
    const seq = [asks[0], adapter.answering(asks[0], 0), asks[1], adapter.answering(asks[1], 0), asks[2]];
    const own = seq.map((a) => askHeight(a, adapter));
    seq.forEach((a, i) => assert.equal(steadyHeight(seen, a, adapter), Math.max(...own.slice(0, i + 1)), `${cli} step ${i}`));
  }
});

// ---- the work of one draw ------------------------------------------------------------------------------------------

const { made: madeElements } = await import("gpui-kit");
const REQUEST = flow.nodes.find((n) => n.kind === "request").id;

/** `count` runs whose Builder waits for your reply, newest first, which count what reads them in `log`. */
function countedRuns(count, log, text = REPLY_ASKS) {
  return Array.from({ length: count }, (_, i) => {
    const run = replyRun(count - i, "builder", text, true), reply = { asks: true, get text() { log.texts += 1; return text; } };
    run.nodes.builder.reply = reply;
    return new Proxy(run, { get(o, key) { log.visits += 1; return o[key]; } });
  });
}

/** An editor with a view of 900 by 700 at 100% on `runs`, whose runner keeps its version until a test changes it. */
function waitingEditor(runs) {
  const { ed, routed } = askingEditor([]);
  const runner = { version: 1, list: () => runs };
  ed.runner = () => runner;
  ed.openFlows = new Set();
  Object.assign(ed, { size: { width: 900, height: 700 }, sized: true, zoom: 1, pan: { x: 20, y: 0 } });
  return { ed, routed, runner };
}
const sectionIds = (root) => ids(root).map((id) => /^run-(\d+)-builder$/.exec(id ?? "")?.[1]).filter(Boolean);
const showAt = (ed, id) => { ed.pan = { ...ed.pan, y: 90 / ed.zoom - ed.sectionOf(id).top }; };

test("prepare() reads each run once for a version of the runner, and no run while the runner and its version stay the same", () => {
  reset();
  const log = { visits: 0, texts: 0 };
  const { ed, runner } = waitingEditor(countedRuns(6, log));
  const read = [], one = ed.readRun;
  ed.readRun = function (run) { read.push(run.id); return one.call(this, run); };
  assert.equal(ed.prepare(), true);
  assert.deepEqual(read.sort(), ["1", "2", "3", "4", "5", "6"]);
  assert.equal(log.texts, 6, "each message once");
  Object.assign(log, { visits: 0, texts: 0 });
  for (let i = 0; i < 5; i += 1) assert.equal(ed.prepare(), false);
  assert.deepEqual(log, { visits: 0, texts: 0 });
  assert.equal(read.length, 6);
  runner.version = 2;
  assert.equal(ed.prepare(), true, "a new version reads again");
  assert.equal(read.length, 12);
  const next = { version: 2, list: runner.list };
  ed.runner = () => next;
  assert.equal(ed.prepare(), true, "another runner with the same version too");
  ed.runner = () => null;
  assert.equal(ed.prepare(), true);
  assert.deepEqual(ed.runs(), [], "with no runner there are no runs");
  reset();
});

test("older runs under the view, each with 3 pull requests, add no work to a draw: the first one, one of the highlight and a later one", () => {
  const paint = globalThis.window.paint_path;
  const work = (count) => {
    reset();
    const log = { visits: 0, texts: 0, paths: 0, layouts: 0, lists: 0, reads: 0, prs: 0 };
    const { ed, runner } = waitingEditor(countedRuns(count, log));
    const lines = [1, 2, 3].map((n) => ({ key: `acme/api#${n}`, url: `https://github.com/acme/api/pull/${n}`, ref: `acme/api #${n}`, title: "Add a limit ".repeat(20), glyph: "◐", word: "CI running", tone: "run", tip: "" }));
    ed.prs = () => ({ version: 1, rows: (runs) => { log.prs += 1; return new Map(runs.map((r) => [r.id, lines])); } });
    const list = runner.list, measure = ed.measure;
    runner.list = () => { log.lists += 1; return list(); };
    ed.measure = function (...a) { log.layouts += 1; return measure.apply(this, a); };
    globalThis.window.paint_path = (...a) => { log.paths += 1; return paint(...a); };
    ed.prepare();
    ed.syncReplies();
    ed.render(t, focus, null);
    assert.equal(ed.openRunsForNode("builder", { spawn() {}, notify() {} }), true);
    assert.equal(ed.highlight.runs.size, count, "every run that waits lights up");
    const draws = [];
    const draw = (what) => {
      Object.assign(log, { visits: 0, texts: 0, paths: 0, layouts: 0, lists: 0, prs: 0 });
      const io = calls.length;
      const before = madeElements.elements, root = ed.render(t, focus, null);
      log.reads = calls.slice(io).filter((c) => ["exec", "hc", "readTextFile", "writeTextFile"].includes(c[0])).length;
      draws.push({ what, ...log, lines: ids(root).filter((id) => id?.startsWith("section-pr-")).length, elements: madeElements.elements - before, sections: sectionIds(root).length });
    };
    draw("first");
    draw("highlight");
    ed.highlight = null;
    draw("later");
    draw("later still");
    globalThis.window.paint_path = paint;
    return draws;
  };
  const few = work(5), many = work(60);
  assert.deepEqual(many, few);
  for (const d of few) {
    assert.deepEqual([d.layouts, d.lists, d.texts, d.reads, d.prs], [0, 0, 0, 0, 0], `${d.what}: a draw makes no layout, lists no runs and reads no message`);
    assert.ok(d.sections >= 1 && d.sections <= 3, `${d.what}: ${d.sections} sections`);
    assert.equal(d.lines, 3 * d.sections, d.what);
  }
  assert.ok(few[1].paths > few[2].paths, "the highlight has paths of its own");
  reset();
});

test("the oldest run is there when you pan to it, and its Send goes to that run", async () => {
  reset();
  const { ed, routed } = waitingEditor(countedRuns(40, { visits: 0, texts: 0 }));
  ed.toggleRuns(REQUEST);
  ed.syncReplies();
  assert.ok(!sectionIds(ed.render(t, focus, null)).includes("1"));
  showAt(ed, "1");
  const root = ed.render(t, focus, null);
  assert.ok(sectionIds(root).includes("1"));
  assert.ok(sectionIds(root).length <= 3);
  ed.replies.get("1/builder").set_value("UTC, please.");
  walk(root).find((e) => e.$id === "reply-send-1-builder").handlers.on_mouse_down({}, { stop_propagation() {}, notify() {} });
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(routed, [{ action: "tell", run: "1", node: "builder", text: "UTC, please." }]);
  reset();
});

test("a section is drawn while any part of it is in the view, at each zoom and place", () => {
  reset();
  const { ed } = waitingEditor(countedRuns(12, { visits: 0, texts: 0 }));
  ed.toggleRuns(REQUEST);
  for (const zoom of [0.4, 1, 1.6]) {
    ed.zoom = zoom;
    for (let y = 400; y > -9000; y -= 130) {
      ed.pan = { x: 20, y };
      const shown = sectionIds(ed.render(t, focus, null));
      for (let id = 1; id <= 12; id += 1) {
        const s = ed.sectionOf(String(id)), top = (s.top + y) * zoom, bottom = top + s.h * zoom;
        if (bottom > 0 && top < 700) assert.ok(shown.includes(String(id)), `run ${id} at ${y}, ${zoom}`);
        else if (bottom < -200 || top > 900) assert.ok(!shown.includes(String(id)), `run ${id} is out of view at ${y}, ${zoom}`);
      }
    }
  }
  ed.zoom = 1;
  showAt(ed, "12");
  assert.ok(sectionIds(ed.render(t, focus, null)).length);
  ed.pan.x = -5000;
  assert.deepEqual(sectionIds(ed.render(t, focus, null)), [], "a view beside the box draws no section");
  reset();
});

test("a reply field that you pan out of the view gives the keys to the canvas with no blur, and keeps its draft", async () => {
  reset();
  const { ed } = waitingEditor(countedRuns(12, { visits: 0, texts: 0 }));
  ed.toggleRuns(REQUEST);
  ed.syncReplies();
  const keys = { count: 0, focus() { this.count += 1; } };
  const cx = { stops: 0, stop_propagation() { this.stops += 1; }, notify() {}, spawn: (f) => f(cx), sleep: async () => {} };
  const tasks = () => new Promise((ok) => setImmediate(ok));
  const press = (keystroke) => ed.key({ keystroke }, cx);
  showAt(ed, "12");
  ed.render(t, keys, null, cx);
  const field = ed.replies.get("12/builder");
  field.handlers.focus();
  field.set_value("Half a reply");
  ed.render(t, keys, null, cx);
  press("space");
  assert.equal(ed.picker, null, "in the view, the field has the keys");
  assert.equal(keys.count, 0);
  showAt(ed, "1");
  ed.render(t, keys, null, cx);
  assert.equal(ed.typing(), false);
  assert.equal(keys.count, 0, "render itself moves no focus: Herdr refuses that");
  await tasks();
  assert.equal(keys.count, 1, "a task after the draw does");
  press("space");
  assert.ok(ed.picker, "Space opens the search box");
  press("escape");
  ed.picker = null;
  const nodes0 = ed.history.now.nodes.length;
  ed.select({ node: "ready" });
  press("delete");
  assert.equal(ed.history.now.nodes.length, nodes0 - 1, "Delete removes the selected node");
  press("cmd-z");
  assert.equal(ed.history.now.nodes.length, nodes0, "Cmd+Z brings it back");
  showAt(ed, "12");
  const root = ed.render(t, keys, null, cx);
  assert.equal(walk(root).find((e) => e.$id === "reply-field-12-builder").kids[0].args[0], field, "the same field shows again");
  assert.equal(field.value(), "Half a reply");
  assert.equal(field.released, false);

  const count = keys.count, other = ed.replies.get("11/builder");
  field.handlers.focus();
  showAt(ed, "1");
  ed.render(t, keys, null, cx);
  ed.typed.add(other);
  await tasks();
  assert.equal(keys.count, count, "a field that took the focus since keeps it");
  ed.typed.clear();
  reset();
});

test("the sections and the workflows under them follow each change of the layout, with no new version of the runner", () => {
  reset();
  const down = (n) => ({ ...n, id: `low-${n.id}`, y: n.y + 700 });
  const two = { ...flow, nodes: [...flow.nodes, ...flow.nodes.map(down)], wires: [...flow.wires, ...flow.wires.map((w) => ({ ...w, id: `low-${w.id}`, from: `low-${w.from}`, to: `low-${w.to}` }))] };
  const done = replyRun(3, "builder", REPLY_DONE, false), a = replyRun(2, "builder", REPLY_ASKS, true), b = replyRun(1, "builder", REPLY_ASKS, true);
  done.status = "done";
  const { ed, runner } = waitingEditor([done, a, b]);
  ed.history.push(two);
  ed.prepare();
  const lower = () => ed.flow.nodes.find((n) => n.id === "low-request").y;
  const flat = lower();
  const cx = { stop_propagation() {}, notify() {}, spawn() {} };
  ed.toggleRuns(REQUEST);
  const open = lower(), step = ed.sectionOf("1").top - ed.sectionOf("2").top;
  assert.ok(open - flat >= 2 * step - 1, "the open box moves the workflow under it down");
  ed.focusRun("3", cx);
  const opened = ed.sectionOf("2").top;
  assert.ok(ed.sectionOf("3").top < opened && lower() > open, "the done run you opened is on top");
  ed.zoom = 0.4;
  ed.pan = { x: 20, y: 0 };
  walk(ed.render(t, focus, null)).find((e) => e.$id === "section-close-3").handlers.on_mouse_down({}, cx);
  assert.equal(ed.sectionOf("3"), null);
  assert.ok(ed.sectionOf("2").top < opened, "Close moves the next section up");
  assert.equal(lower(), open);

  ed.zoom = 1;
  const top = ed.sectionOf("2").top, ready = ed.flow.nodes.find((n) => n.id === "ready");
  const at = (x, y) => ({ position: { x: (x + ed.pan.x) * ed.zoom, y: (y + ed.pan.y) * ed.zoom }, modifiers: {} });
  ed.nodeDown("ready", at(ready.x + 5, ready.y + 5), cx);
  ed.move(at(ready.x + 5, ready.y + 205), cx);
  const during = ed.sectionOf("2").top, low = lower();
  assert.ok(during > top + 60, "a drag that makes the recipe taller moves the sections while it goes on");
  ed.up(at(ready.x + 5, ready.y + 205), cx);
  assert.equal(ed.sectionOf("2").top, during, "and after it");
  assert.equal(lower(), low);
  ed.key({ keystroke: "cmd-z" }, cx);
  assert.equal(ed.sectionOf("2").top, top, "Cmd+Z puts them back");
  assert.equal(lower(), open);

  const fx = (name) => readFileSync(new URL(`./fixtures/ask-screens/${name}.txt`, import.meta.url), "utf8");
  const status = JSON.parse(readFileSync(new URL("./fixtures/ask-screens/status.json", import.meta.url), "utf8"));
  const parts = [1, 2, 3].map((n) => nodeAsk(status[`parts-${n}`], fx(`parts-${n}`)));
  const size = (ask) => {
    Object.assign(a.nodes.builder, ask ? { state: "working", asks: true, ask, reply: null } : { state: "working", asks: false, ask: null, reply: null });
    runner.version += 1;
    ed.prepare();
    return [ed.sectionOf("1").top - ed.sectionOf("2").top, lower()];
  };
  const small = parts.reduce((x, y) => (askHeight(x) <= askHeight(y) ? x : y)), large = parts.reduce((x, y) => (askHeight(x) > askHeight(y) ? x : y));
  const first = size(small), grown = size(large), kept = size(small), closed = size(null);
  const more = askHeight(large) - askHeight(small);
  assert.ok(more > 0);
  assert.deepEqual([grown[0] - first[0], grown[1] - first[1]], [more, more], "a taller part moves the next section and the next workflow");
  assert.deepEqual(kept, grown, "a smaller part of the same question keeps the height");
  assert.ok(closed[0] < first[0] && closed[1] < first[1], "a closed question gives the room back");
  assert.equal(ed.askTall.size, 0);
  reset();
});

test("replyText() gives the end of a long message as it does for the whole text, with any white space", () => {
  const whole = (raw) => {
    const text = raw.replace(/\s+/g, " ").trim();
    if (text.length <= 180) return text;
    const end = text.slice(text.length - 179), word = end.indexOf(" ");
    return `…${word > 0 && word < 30 ? end.slice(word + 1) : end}`;
  };
  const words = "The limits check found one difference.\n\n- Keep 5 tries\t in both\n";
  const cases = ["", "   \n ", "Short?", words.repeat(3), words.repeat(400), `${words.repeat(40)}${" \n".repeat(9000)}Shall I go on?`, `${" ".repeat(30000)}Shall I go on?`, "x".repeat(20000), `${words.repeat(100)}${"y".repeat(170)}`, `${words.repeat(300)}   \n\n`];
  for (const raw of cases) assert.equal(replyText({ text: raw }), whole(raw), `${raw.length} characters`);
  assert.equal(replyText(null), "");
});

/** An editor whose canvas gets its size only from `resize`, which calls the canvas's own on_size_change with window pixels. */
function sizedEditor() {
  reset();
  const ed = new Editor({ dir: "/d/workflows", nodesDir: "/d/nodes", examples: "/m/examples", canvas: "full-feature", pilot: () => null });
  ed.history.push(flow);
  ed.slug = "full-feature";
  const draw = () => ed.render(t, focus, null);
  const resize = (width, height = 790) => {
    walk(draw()).find((e) => e.$id === "canvas").handlers.on_size_change({ width, height }, { notify() {} });
    return draw();
  };
  return { ed, draw, resize };
}

/** The five states of the pilot's box, each with the text in its field. */
const answer = { state: "answered", at: "2", text: "I sent the export change to run 12 and asked the Verifier to check the CSV headers." };
const boxStates = {
  "new answer": { live: answer, agent: "idle", text: "" },
  "a retry with Stop": { live: { state: "stuck", agent: { kind: "retrying", attempt: 3, max: 10, wait: 20, text: "529 Overloaded" } }, agent: "working", text: "" },
  "a failure with Try again": { live: { state: "error", agent: { kind: "error", text: "API Error 529 Overloaded" } }, agent: "idle", text: "" },
  "text with Send": { live: answer, agent: "idle", text: "Add a CSV export" },
  "text with Queue": { live: { state: "working", text: "Bash: npm test" }, agent: "working", text: "Add a CSV export" },
};
const inState = (ed, name) => {
  const { live, agent, text } = boxStates[name];
  Object.assign(ed.pilot, { live, agent });
  ed.pilot.input.set_value(text);
};

/** The width of each button of the box as Herdr drew it, in pixels at zoom 1, rounded up. An icon button is 28. */
const DRAWN = { "pilot-try-again": 74, "pilot-stop": 49, "pilot-chat-now": 49, "pilot-gear": 28, "pilot-chat": 28 };
const drawn = (e) => DRAWN[e.$id] ?? { Send: 61, Queue: 69 }[texts(e)[0]];

/** Where the row of the box in `root` ends and what its field gets, at the field's least width and the state's most. */
function promptRow(root, boxWidth) {
  const at = (id) => walk(root).find((e) => e.$id === id);
  const field = at("pilot-field"), stacked = Boolean(at("pilot-row-gap"));
  const parts = at("pilot-buttons").kids.map((e) => (e.$id === "pilot-state" ? call(e, "max_w")[0] : drawn(e)));
  assert.ok(parts.every((w) => w > 0), "each part of the row has a width");
  const least = call(field, "min_w")[0];
  const right = 1 + 14 + 16 + 8 + (stacked ? 0 : least) + 8 + parts.reduce((sum, w) => sum + w, 0) + 8 * (parts.length - 1);
  return { right, field: stacked ? boxWidth - 2 - 24 : least, above: Boolean(at("pilot-state-line")), ids: at("pilot-buttons").kids.map((e) => e.$id) };
}

test("the prompt box keeps its field and every button as the canvas narrows and widens, at each Herdr zoom", () => {
  for (const zoom of [1.1, 1, 1.5, 0.8]) {
    const { ed, resize } = sizedEditor();
    host.settings = () => ({ zoom });
    for (const width of [730, 480, 418, 390, 322, 182 * zoom, 322, 390, 418, 480, 730]) {
      for (const name of Object.keys(boxStates)) {
        inState(ed, name);
        const root = resize(width), box = Math.min(560, width / zoom - 24), where = `${name}, ${width} at zoom ${zoom}`;
        assert.ok(Math.abs(ed.size.width - width / zoom) < 0.01, `${where}: the canvas is ${ed.size.width} wide`);
        assert.ok(Math.abs(ed.size.height - 790 / zoom) < 0.01, `${where}: the canvas is ${ed.size.height} tall`);
        assert.ok(Math.abs(ed.pilot.lastRow.box - box) < 0.01, `${where}: the box is drawn for ${ed.pilot.lastRow.box}, and is ${box}`);
        assert.ok(Math.abs(ed.pilot.askWidth() - (box - 26)) < 0.01, `${where}: the question panel`);
        const row = promptRow(root, box);
        assert.ok(row.field >= 120, `${where}: the field is ${row.field}`);
        assert.ok(row.right <= box - 6 + 0.01, `${where}: the last button ends at ${row.right} in a box of ${box}`);
      }
    }
  }
  reset();
});

test("at zoom 1.1 a canvas of 418 window pixels puts the state of a new answer above the field; at zoom 1 it stays on the row", () => {
  const { ed, draw, resize } = sizedEditor();
  host.settings = () => ({ zoom: 1.1 });
  inState(ed, "new answer");
  resize(730);
  assert.equal(promptRow(resize(418), 356).above, true);
  assert.deepEqual(promptRow(draw(), 356).ids, ["pilot-gear", "pilot-chat-now"]);
  host.settings = () => ({ zoom: 1 });
  const row = promptRow(draw(), 394);
  assert.equal(row.above, false, "a new zoom counts with no new size event");
  assert.deepEqual(row.ids, ["pilot-state", "pilot-gear", "pilot-chat-now"]);
  assert.deepEqual([ed.size.width, ed.size.height, ed.pilot.lastRow.box], [418, 790, 394]);
  host.settings = () => ({ zoom: 1.1 });
  assert.equal(promptRow(draw(), 356).above, true);
  reset();
});

test("the size and the pointer share Herdr's zoom, and a zoom that is no positive number counts as 1", () => {
  const { ed, resize } = sizedEditor();
  resize(660, 770);
  ed.origin = { x: 10, y: 20 };
  const corner = { position: { x: 670, y: 790 } };
  for (const zoom of [1.1, 1.5, 0.8, 1]) {
    host.settings = () => ({ zoom });
    assert.deepEqual(ed.local(corner), { x: ed.size.width, y: ed.size.height }, `the canvas's corner at zoom ${zoom}`);
  }
  for (const zoom of [undefined, null, "", "x", NaN, Infinity, 0, -1]) {
    host.settings = () => ({ zoom });
    assert.deepEqual([ed.size, ed.local(corner)], [{ width: 660, height: 770 }, { x: 660, y: 770 }], `zoom ${zoom}`);
  }
  host.settings = () => null;
  assert.deepEqual(ed.size, { width: 660, height: 770 }, "no settings");
  reset();
});

test("at zoom 1.1 the fit, a popup at the corner, the top bar and the review bar stay in the canvas", () => {
  const { ed, draw, resize } = sizedEditor();
  host.settings = () => ({ zoom: 1.1 });
  resize(730);
  const width = 730 / 1.1, height = 790 / 1.1;
  ed.fit();
  for (const n of ed.flow.nodes) {
    const b = nodeBox(n), end = ed.toScreen({ x: b.x + b.w, y: b.y + b.h });
    assert.ok(end.x <= width && end.y <= height - ed.pilot.boxHeight(), `${n.id} ends at ${end.x}, ${end.y}`);
  }
  const corner = ed.local({ position: { x: 725, y: 785 } });
  const inside = (id, w) => {
    const box = walk(draw()).find((e) => e.$id === id);
    assert.ok(call(box, "left")[0] + w <= width - 8 + 0.01, `${id} ends at ${call(box, "left")[0] + w}`);
    assert.ok(call(box, "top")[0] < height - 100, `${id} starts at ${call(box, "top")[0]}`);
  };
  ed.openPicker(corner);
  inside("picker", 320);
  ed.closePopups();
  ed.menu = { node: ed.flow.nodes[0].id, at: corner };
  inside("node-menu", 210);
  ed.closePopups();
  const nameWidth = () => call(walk(ed.topBar(t, focus, null)).find((e) => call(e, "min_w")?.[0] === 100), "w")[0];
  resize(700);
  assert.equal(nameWidth(), 180, "a canvas of 636 has the narrow top bar");
  resize(710);
  assert.notEqual(nameWidth(), 180, "a canvas of 645 has the wide one");
  const draft = { ...flow, name: "Billing export", nodes: flow.nodes.slice(0, -1), wires: flow.wires.filter((w) => w.to !== flow.nodes.at(-1).id) };
  Object.assign(ed.pilot, { base: flow, draft, slug: "full-feature", changes: diffFlows(flow, draft, []) });
  ed.pilot.review();
  const root = resize(418), at = (id) => walk(root).find((e) => e.$id === id);
  assert.ok(Math.abs(ed.pilot.reviewBarLayout(t, []).maxW - (418 / 1.1 - 28)) < 0.01, "the review bar");
  assert.ok(Math.abs(call(at("pilot-changes"), "w")[0] - (418 / 1.1 - 28)) < 0.01, "the change list");
  reset();
});

test("Escape closes only the dropdown of the pilot's cards first, also while you type in the prompt box; the next one cancels the cards", () => {
  for (const typing of [false, true]) {
    reset();
    const { ed, cx, press } = typingEditor(), p = ed.pilot, r = { index: 0, options: [], pick: "x", given: "x", text: "Add the 429 test", send: {} };
    const cancelled = [];
    p.cancelRoutes = () => { cancelled.push(1); };
    Object.assign(p, { phase: "route", turn: 2, routes: [r], typing, places: { r, turn: 2, at: { x: 0, y: 0, w: 0, h: 0 } } });
    press("escape");
    assert.deepEqual([p.places, p.routes, p.phase, cancelled.length, cx.stops], [null, [r], "route", 0, 1], `typing ${typing}`);
    press("escape");
    assert.equal(cancelled.length, typing ? 0 : 1, `typing ${typing}: the second Escape is as before`);
  }
  reset();
});

// ---- the workflow title ---------------------------------------------------------------------------------------------

const agent = (id, x, y) => ({ id, kind: "agent", x, y, title: id, template: "custom", runtime: "claude", tools: [], instructions: "", start: "together", busy: "hold" });
const wireOf = (id, from, to) => ({ id, from, to, name: id, type: "text", send: "", when: "", use: "", wait: true });
/** The acme canvas: Login fixes with 2 agents, one in a frame it shares with the loose node "notes", and Docs check. */
const acmeCanvas = () => parse(JSON.stringify({
  version: 2, name: "Acme API", description: "", folder: "/w/acme-api",
  nodes: [
    { id: "request-3", kind: "request", x: 40, y: 80, title: "Login fixes" }, agent("build", 240, 80), agent("test", 500, 80), agent("notes", 500, 200),
    { id: "docs", kind: "request", x: 40, y: 400, title: "Docs check" }, agent("write", 240, 400),
  ],
  wires: [wireOf("w1", "request-3", "build"), wireOf("w2", "build", "test"), wireOf("w3", "docs", "write")],
  groups: [{ id: "group", title: "Checks", color: "blue", nodes: ["test", "notes"] }, { id: "group-2", title: "Code", color: "green", nodes: ["build"] }],
})).flow;
const acmeRun = (number, { status = "done", request = "request-3", where = "worktree", canvas = "acme" } = {}) => {
  const f = acmeCanvas(), ids = request === "docs" ? ["docs", "write"] : ["request-3", "build", "test"];
  const part = { ...f, nodes: f.nodes.filter((n) => ids.includes(n.id)), wires: f.wires.filter((w) => ids.includes(w.from)), groups: [] };
  const state = status === "running" ? "working" : status === "needs" ? "needs" : "done";
  return { id: String(number), number, canvas, request, where, status, text: `Acme job ${number}`, repo: "/w/acme-api", worktree: where === "worktree" ? `/wt/${number}` : null, flow: part, loops: {}, log: [], nodes: Object.fromEntries(part.nodes.map((n) => [n.id, { state: n.kind === "agent" ? state : "done", round: 1, inputs: {}, outputs: {} }])) };
};
function acmeEditor({ canvas = acmeCanvas(), runs = [], ...more } = {}) {
  reset();
  const only = runnerOf(runs);
  const ed = new Editor({ dir: "/d/workflows", nodesDir: "/d/nodes", examples: "/m/examples", canvas: "acme", pilot: () => null, runner: () => only, ...more });
  ed.history = new History(canvas);
  Object.assign(ed, { slug: "acme", sized: true, needFit: false, size: { width: 1200, height: 800 }, saved: serialize(canvas) });
  ed.prepare();
  return ed;
}
const pieceOf = (ed, id) => walk(ed.render(t, focus, null)).find((x) => x.$id === id);
/** Presses `button` on element `e`: the stub keeps one handler per event, and a title has one for each button. */
const press = (e, button, ev, cx) => e.calls.find((c) => c[0] === "on_mouse_down" && c[1] === button)[2](ev, cx);
const places = (f) => Object.fromEntries(f.nodes.map((n) => [n.id, [n.x, n.y]]));
const moved = (from, ids, dx, dy) => Object.fromEntries(Object.entries(from).map(([id, [x, y]]) => [id, ids.includes(id) ? [x + dx, y + dy] : [x, y]]));
const ptr = (x, y) => ({ position: { x, y }, bounds: { x: 0, y: 0 } });
const LOGIN = ["request-3", "build", "test"];

test("a drag of a workflow's title moves its nodes in one edit, at each zoom and with its runs open, and leaves the other workflow", () => {
  for (const [zoom, herdr, open] of [[1, 1, false], [0.5, 1, false], [1.5, 1.1, false], [1, 1, true]]) {
    const ed = acmeEditor({ runs: [acmeRun(12, { status: "running" }), acmeRun(13, { status: "running", request: "docs" })] });
    host.settings = () => ({ zoom: herdr });
    ed.zoom = zoom;
    if (open) { ed.toggleRuns("request-3"); ed.toggleRuns("docs"); }
    const was = places(ed.history.now), groups = ed.history.now.groups, cx = cxOf();
    const title = pieceOf(ed, "lane-title-request-3");
    assert.ok(call(title, "cursor_move"), "the title has the move pointer");
    press(title, "left", ptr(100, 100), cx);
    assert.ok(cx.stopped, "the press does not reach the canvas, which would draw a selection box");
    ed.move(ptr(100 + 60 * zoom * herdr, 100 + 30 * zoom * herdr), cx);
    ed.move(ptr(100 + 120 * zoom * herdr, 100 + 50 * zoom * herdr), cx);
    assert.deepEqual(places(ed.history.now), was, "no edit before the release");
    ed.up(ptr(100 + 120 * zoom * herdr, 100 + 50 * zoom * herdr), cx);
    assert.deepEqual(places(ed.history.now), moved(was, LOGIN, 120, 50), `zoom ${zoom}, Herdr ${herdr}, open ${open}`);
    assert.deepEqual(ed.history.now.groups, groups, "the frames keep their nodes");
    assert.equal(ed.history.past.length, 1, "one edit");
    ed.undo();
    assert.deepEqual(places(ed.history.now), was, "one Undo takes it back");
    ed.undo(true);
    assert.deepEqual(places(ed.history.now), moved(was, LOGIN, 120, 50));
  }
  reset();
});

test("a click on a workflow's title selects its nodes and makes no edit; the grip shows with the pointer on it", () => {
  const ed = acmeEditor(), cx = cxOf();
  assert.ok(!texts(pieceOf(ed, "lane-title-request-3")).some((x) => /Docs/.test(x)));
  assert.equal(call(pieceOf(ed, "lane-title-request-3"), "bg"), undefined);
  pieceOf(ed, "lane-title-request-3").handlers.on_hover(true, cx);
  assert.ok(call(pieceOf(ed, "lane-title-request-3"), "bg"), "a light fill under the pointer");
  assert.equal(call(pieceOf(ed, "lane-title-docs"), "bg"), undefined);
  pieceOf(ed, "lane-title-docs").handlers.on_hover(false, cx);
  assert.equal(ed.laneHover, "request-3", "a late leave of another title changes nothing");
  pieceOf(ed, "lane-title-request-3").handlers.on_hover(false, cx);
  assert.equal(ed.laneHover, null);
  press(pieceOf(ed, "lane-title-request-3"), "left", ptr(100, 100), cx);
  ed.up(ptr(100, 100), cx);
  assert.deepEqual(ed.selectedIds().sort(), [...LOGIN].sort());
  assert.equal(ed.history.past.length, 0);
  reset();
});

test("a drag on empty canvas still draws a selection box, inside and outside a workflow's box, and frames and run buttons work as before", () => {
  const ed = acmeEditor({ runs: [acmeRun(12, { status: "running" })] }), cx = cxOf();
  const at = (x, y) => { const p = ed.toScreen({ x, y }); return ptr(p.x, p.y); };
  for (const [from, to, want] of [[[225, 70], [470, 130], ["build"]], [[-20, 380], [460, 460], ["docs", "write"]]]) {
    ed.canvasDown(at(...from), cx);
    assert.equal(ed.drag.kind, "box");
    ed.move(at(...to), cx);
    ed.up(at(...to), cx);
    assert.deepEqual(ed.selectedIds(), want);
  }
  assert.equal(ed.history.past.length, 0);
  const was = places(ed.history.now);
  press(pieceOf(ed, "frame-bar-group"), "left", ptr(100, 100), cx);
  ed.move(ptr(140, 120), cx);
  ed.up(ptr(140, 120), cx);
  assert.deepEqual(places(ed.history.now), moved(was, ["test", "notes"], 40, 20), "a frame moves only its own nodes");
  press(pieceOf(ed, "lane-runs-request-3"), "left", ptr(300, 100), cx);
  assert.ok(ed.openFlows.has("request-3"));
  assert.equal(ed.drag, null, "Show runs starts no drag");
  reset();
});

test("while the pilot locks the canvas a press on a workflow's title moves the view, not the nodes", () => {
  const ed = acmeEditor(), cx = cxOf();
  const title = pieceOf(ed, "lane-title-request-3");
  Object.defineProperty(ed, "locked", { get: () => true });
  press(title, "left", ptr(100, 100), cx);
  assert.equal(ed.drag.kind, "pan");
  ed.up(ptr(100, 100), cx);
  assert.equal(ed.history.past.length, 0);
  reset();
});

test("a canvas with one workflow shows its box and title with no run and with only done runs", () => {
  const f = acmeCanvas(), one = { ...f, nodes: f.nodes.filter((n) => LOGIN.includes(n.id)), wires: f.wires.slice(0, 2), groups: [] };
  const none = acmeEditor({ canvas: one });
  assert.ok(texts(pieceOf(none, "lane-title-request-3")).includes("Workflow: Login fixes · 3 nodes"));
  assert.deepEqual(texts(pieceOf(none, "lane-none-request-3")), ["No run yet"]);
  const done = acmeEditor({ canvas: one, runs: [acmeRun(9)] });
  assert.ok(pieceOf(done, "lane-title-request-3"));
  assert.deepEqual(texts(pieceOf(done, "lane-none-request-3")), ["No active run"]);
  reset();
});

// ---- Delete workflow ------------------------------------------------------------------------------------------------

/**
 * An editor on the acme canvas with `runs`, whose file writes, git calls and routed actions are in `log`, in order.
 * `dirty` has the changed files of each worktree by path; `fail` the error that a run's delete throws, by number.
 */
function deleteWorld({ runs = [], dirty = {}, fail = {}, canvas } = {}) {
  const log = [], list = [...runs], loaded = { now: true }, git = { error: "" };
  const ed = acmeEditor({
    canvas, runs: list, runsLoaded: () => loaded.now,
    route: async (x) => {
      const run = list.find((r) => r.id === x.run);
      log.push(`${x.action} ${x.run}${x.force ? " force" : ""}`);
      if (fail[x.run]) throw new Error(fail[x.run]);
      list.splice(list.indexOf(run), 1);
    },
  });
  ed.disk = serialize(ed.history.now);
  const { files, dirs } = fakeFiles({ "/d/workflows/acme.json": ed.disk, ...Object.fromEntries(runs.filter((r) => r.worktree).map((r) => [`${r.worktree}/a.txt`, ""])) });
  const exec = host.exec;
  host.exec = async (bin, args = [], opts = {}) => {
    if (bin !== "git") return exec(bin, args, opts);
    log.push(`git ${args.join(" ")} ${opts.cwd}`);
    if (git.error) return { code: 128, stdout: "", stderr: git.error };
    return { code: 0, stdout: (dirty[opts.cwd] ?? []).map((f) => ` M ${f}\n`).join(""), stderr: "" };
  };
  /** Ends each sleep at once but the one that takes "Saved." away: that task is no `last`, and `later()` ends its sleep. */
  const cx = {
    stop_propagation() {}, notify() {}, timers: [],
    sleep: (ms) => (ms < 4000 ? Promise.resolve() : new Promise((ok) => { cx.timers.push({ ms, ok }); })),
    spawn(f) { const had = cx.timers.length, task = f(cx); if (cx.timers.length === had) cx.last = task; return task; },
    later: async () => { cx.timers.shift().ok(); await new Promise((ok) => setImmediate(ok)); },
  };
  const click = async (id) => { pieceOf(ed, id).handlers.on_click({}, cx); await cx.last; };
  const ask = async (request = "request-3") => {
    press(pieceOf(ed, `lane-title-${request}`), "right", ptr(100, 100), cx);
    await click("lane-delete");
  };
  const save = async () => { await ed.saveAndSay(cx); };
  const says = () => (ed.deletes.open ? texts(pieceOf(ed, "workflow-delete")) : null);
  const acts = () => log.filter((x) => !x.startsWith("git "));
  return { ed, log, list, files, dirs, cx, click, ask, save, says, acts, loaded, git, onDisk: () => parse(files.get("/d/workflows/acme.json")).flow.nodes.map((n) => n.id) };
}
const nodeIds = (ed) => ed.history.now.nodes.map((n) => n.id);

test("Delete workflow with no runs takes its Request, nodes, wires and frames away at once, and one Undo brings them back", async () => {
  const w = deleteWorld({ runs: [acmeRun(20, { request: "docs" }), acmeRun(21, { canvas: "other" })] });
  const before = w.ed.history.now;
  press(pieceOf(w.ed, "lane-title-request-3"), "right", ptr(100, 100), w.cx);
  assert.deepEqual(texts(pieceOf(w.ed, "lane-menu")), ["Select its nodes", "Delete workflow"]);
  await w.click("lane-select");
  assert.deepEqual(w.ed.selectedIds().sort(), [...LOGIN].sort());
  await w.ask();
  assert.equal(w.ed.deletes.open, null, "no question");
  assert.deepEqual(nodeIds(w.ed), ["notes", "docs", "write"]);
  assert.deepEqual(w.ed.history.now.wires.map((x) => x.id), ["w3"]);
  assert.deepEqual(w.ed.history.now.groups.map((g) => [g.id, g.nodes]), [["group", ["notes"]]], "a frame that holds other nodes too keeps them");
  assert.equal(w.ed.history.past.length, 1);
  assert.deepEqual(w.ed.deletes.lines(), []);
  w.ed.undo();
  assert.equal(w.ed.history.now, before);
  assert.deepEqual(w.log, []);
  reset();
});

test("Delete workflow lists every run of the Request with its state, also done ones, and Keep it changes nothing", async () => {
  const w = deleteWorld({ runs: [acmeRun(14, { status: "needs" }), acmeRun(12, { status: "running" }), acmeRun(9), acmeRun(8, { status: "stopped", where: "folder" }), acmeRun(20, { request: "docs" }), acmeRun(21, { canvas: "other" })] });
  await w.ask();
  const says = w.says();
  assert.deepEqual(says.filter((x) => /^#\d+$/.test(x)), ["#14", "#12", "#9", "#8"]);
  assert.deepEqual(says.filter((x) => /^[●◐✓■] /.test(x)), ["● needs you", "◐ running", "✓ done", "■ stopped"]);
  assert.ok(says.includes('Delete the workflow "Login fixes"?'));
  assert.ok(says.includes("It has 4 runs. Save deletes them, with the worktrees and local branches of #14, #12 and #9, and stops the runs that are not done. Their remote branches and pull requests stay. An Undo before Save keeps them."));
  assert.deepEqual(w.log, [], "the question is there before any check");
  await w.click("workflow-keep");
  assert.equal(w.ed.deletes.open, null);
  assert.equal(w.ed.history.past.length, 0);
  await w.ask();
  w.ed.key({ keystroke: "cmd-z" }, w.cx);
  assert.ok(w.ed.deletes.open, "other keys do nothing while the question is open");
  w.ed.key({ keystroke: "escape" }, w.cx);
  assert.equal(w.ed.deletes.open, null, "Escape keeps it");
  reset();
});

test("the worktree check only reads, and uncommitted changes need a second yes", async () => {
  const w = deleteWorld({ runs: [acmeRun(14, { status: "needs" }), acmeRun(12, { status: "running" }), acmeRun(8, { where: "folder" })], dirty: { "/wt/14": ["src/login.js", "src/login.test.js"] } });
  await w.ask();
  await w.click("workflow-delete-yes");
  assert.deepEqual(w.log, ["git status --porcelain /wt/14", "git status --porcelain /wt/12"], "it stops nothing, deletes nothing and tells no pilot");
  assert.equal(w.list.length, 3);
  const says = w.says();
  assert.ok(says.includes("Run #14 has uncommitted changes"));
  assert.ok(says.includes("/wt/14") && says.includes("src/login.js") && says.includes("src/login.test.js"));
  assert.ok(!says.includes("/wt/12"), "a clean worktree is not named");
  assert.equal(w.ed.history.past.length, 0, "nothing is gone before the second yes");
  await w.click("workflow-keep");
  assert.equal(w.ed.history.past.length, 0);
  await w.ask();
  await w.click("workflow-delete-yes");
  await w.click("workflow-delete-yes");
  assert.deepEqual(nodeIds(w.ed), ["notes", "docs", "write"]);
  assert.deepEqual(w.ed.deletes.lines(), ['Save deletes runs #14 (with uncommitted changes), #12 and #8 of "Login fixes". Undo keeps them.']);
  assert.deepEqual(w.acts(), [], "nothing is deleted before Save");
  reset();
});

test("a check that fails, a close during it, and runs that are not read yet delete nothing", async () => {
  const w = deleteWorld({ runs: [acmeRun(12)] });
  w.git.error = "fatal: bad index";
  await w.ask();
  await w.click("workflow-delete-yes");
  assert.equal(w.ed.deletes.open, null);
  assert.match(w.ed.flash, /^"Login fixes" is not deleted: git status failed in \/wt\/12: fatal: bad index/);
  w.git.error = "";
  await w.ask();
  const late = w.ed.deletes.yes(w.cx);
  assert.ok(w.says().includes("Checking the worktrees…"));
  w.ed.deletes.no();
  await late;
  assert.equal(w.ed.history.past.length, 0, "a yes whose check ends after the close does nothing");
  w.loaded.now = false;
  let sleeps = 0;
  w.cx.sleep = async () => { sleeps += 1; if (sleeps === 3) w.loaded.now = true; };
  await w.ask();
  assert.equal(sleeps, 3);
  assert.equal(w.ed.deletes.open.stage, "runs", "it waits for the saved runs");
  w.ed.deletes.no();
  w.loaded.now = false;
  w.cx.sleep = async () => {};
  await w.ask();
  assert.match(w.ed.flash, /the runs are not read yet/);
  assert.equal(w.ed.history.past.length, 0);
  assert.deepEqual(w.acts(), []);
  reset();
});

test("a workflow that shares a node with another one is not deleted, and the message names the node", async () => {
  const f = acmeCanvas();
  const w = deleteWorld({ canvas: { ...f, wires: [...f.wires, wireOf("w4", "write", "test")] }, runs: [acmeRun(12)] });
  await w.ask();
  assert.match(w.ed.flash, /"Login fixes" is not deleted: its node "test" is also in "Docs check"/);
  assert.equal(w.ed.deletes.open, null);
  assert.equal(w.ed.history.past.length, 0);
  reset();
});

test("Undo and Redo take the wait for Save with the workflow, over several edits, and other deletes wait for nothing", async () => {
  const w = deleteWorld({ runs: [acmeRun(12), acmeRun(20, { request: "docs" })] });
  await w.ask();
  await w.click("workflow-delete-yes");
  await w.ask("docs");
  await w.click("workflow-delete-yes");
  assert.deepEqual(w.ed.deletes.pending.map((d) => d.request), ["request-3", "docs"]);
  w.ed.edit({ ...w.ed.history.now, description: "x" });
  assert.equal(w.ed.deletes.pending.length, 2, "a later edit keeps them");
  w.ed.undo();
  w.ed.undo();
  assert.deepEqual(w.ed.deletes.pending.map((d) => d.request), ["request-3"]);
  w.ed.undo();
  assert.deepEqual([w.ed.deletes.pending.length, w.ed.deletes.reserved.size], [0, 0]);
  assert.deepEqual(w.ed.history.now.groups.map((g) => g.id), ["group", "group-2"]);
  w.ed.undo(true);
  assert.deepEqual(w.ed.deletes.pending.map((d) => d.request), ["request-3"]);
  w.ed.undo();
  w.ed.selectNodes(LOGIN);
  w.ed.removePicked();
  assert.equal(w.ed.deletes.pending.length, 0, "Delete on selected nodes keeps the runs, as before");
  w.ed.undo();
  await w.save();
  assert.deepEqual(w.acts(), []);
  assert.equal(w.list.length, 2, "all runs stay after an Undo and a Save");
  reset();
});

test("Save writes the canvas, then deletes each confirmed run once; other Requests and canvases keep theirs", async () => {
  const w = deleteWorld({ runs: [acmeRun(14, { status: "needs" }), acmeRun(12, { status: "running" }), acmeRun(9), acmeRun(8, { status: "stopped", where: "folder" }), acmeRun(20, { request: "docs" }), acmeRun(21, { canvas: "other" })], dirty: { "/wt/14": ["a.js"] } });
  await w.ask();
  await w.click("workflow-delete-yes");
  await w.click("workflow-delete-yes");
  w.log.length = 0;
  const seen = [];
  const route = w.ed.route;
  w.ed.route = async (x) => { seen.push(w.onDisk()); return route(x); };
  await Promise.all([w.save(), w.save()]);
  assert.deepEqual(w.acts(), ["delete 14 force", "delete 12", "delete 9", "delete 8"], "force only for the run with a second yes");
  assert.deepEqual(seen[0], ["notes", "docs", "write"], "the canvas is on disk before the first delete");
  assert.equal(w.ed.flash.startsWith("Saved."), true);
  assert.deepEqual(w.list.map((r) => r.number), [20, 21]);
  await w.save();
  assert.equal(w.acts().length, 4, "a second Save deletes nothing more");
  w.ed.undo();
  w.ed.undo(true);
  assert.equal(w.ed.deletes.pending.length, 0, "a used yes does not come back with Redo");
  assert.equal(w.ed.deletes.reserved.size, 0);
  reset();
});

test("a new or a copied Request gets another id while a delete waits, so Save deletes only the runs of the old one", async () => {
  for (const how of ["add", "duplicate"]) {
    const f = acmeCanvas();
    const canvas = { ...f, nodes: [{ id: "request", kind: "request", x: 40, y: 600, title: "One" }, { id: "request-2", kind: "request", x: 40, y: 700, title: "Two" }, ...f.nodes] };
    const w = deleteWorld({ canvas, runs: [acmeRun(12)] });
    await w.ask();
    await w.click("workflow-delete-yes");
    if (how === "add") {
      w.ed.openPicker({ x: 300, y: 300 });
      w.ed.addAt({ kind: "request" });
    } else {
      w.ed.selectNodes(["request", "request-2"]);
      w.ed.duplicatePicked();
    }
    const made = nodeIds(w.ed).filter((id) => !canvas.nodes.some((n) => n.id === id));
    assert.deepEqual(made, how === "add" ? ["request-4"] : ["request-4", "request-5"]);
    await w.save();
    assert.deepEqual(w.acts(), ["delete 12"]);
    assert.ok(made.every((id) => w.onDisk().includes(id)), "the new Request stays");
    reset();
  }
});

test("Save asks again for a new run, for a run that works again and for a new changed file, and writes nothing until the yes", async () => {
  const dirty = {}, w = deleteWorld({ runs: [acmeRun(12)], dirty });
  await w.ask();
  await w.click("workflow-delete-yes");
  w.list.unshift(acmeRun(13, { status: "running" }));
  await w.save();
  assert.ok(w.says().includes('Delete the runs of "Login fixes"?'));
  assert.ok(w.says().includes("#13"));
  assert.ok(w.onDisk().includes("request-3"), "the file is not written");
  await w.click("workflow-keep");
  assert.equal(w.ed.flash, 'Not saved. Undo brings "Login fixes" back with its runs.');
  dirty["/wt/12"] = ["late.js"];
  await w.save();
  await w.click("workflow-delete-yes");
  assert.ok(w.says().includes("late.js"), "the second question comes after the first");
  dirty["/wt/12"] = ["late.js", "later.js"];
  await w.click("workflow-delete-yes");
  assert.ok(w.says().includes("later.js"), "a file that changed after the yes asks again");
  assert.deepEqual(w.acts(), []);
  await w.click("workflow-delete-yes");
  assert.deepEqual(w.acts(), ["delete 13", "delete 12 force"]);
  assert.ok(!w.onDisk().includes("request-3"));

  const v = deleteWorld({ runs: [acmeRun(12)] });
  await v.ask();
  await v.click("workflow-delete-yes");
  v.list[0].status = "running";
  await v.save();
  assert.ok(v.says().includes("◐ running"), "a done run that works again");
  assert.deepEqual(v.acts(), []);
  reset();
});

test("a Save whose write or check fails deletes nothing and the next Save does; a run that is not deleted is named and its Request id stays taken", async () => {
  const w = deleteWorld({ runs: [acmeRun(14), acmeRun(12)], fail: { 14: "fatal: '/wt/14' is locked" } });
  await w.ask();
  await w.click("workflow-delete-yes");
  const write = host.writeTextFile;
  host.writeTextFile = async () => { throw new Error("disk full"); };
  await w.save();
  assert.match(w.ed.flash, /disk full/);
  assert.deepEqual(w.acts(), []);
  assert.equal(w.ed.deletes.pending.length, 1, "the yes still waits");
  host.writeTextFile = write;
  w.git.error = "fatal: bad index";
  await w.save();
  assert.match(w.ed.flash, /^Not saved: git status failed/);
  assert.deepEqual(w.acts(), []);
  w.git.error = "";
  await w.save();
  assert.deepEqual(w.acts(), ["delete 14", "delete 12"], "the next run still goes");
  assert.equal(w.ed.flash, "Saved. Deleted run #12. Run #14 is not deleted: fatal: '/wt/14' is locked");
  assert.deepEqual([...w.ed.deletes.reserved], ["request-3"], "a new Request does not get the runs that are left");
  await w.save();
  assert.equal(w.acts().length, 2);
  reset();
});

test("an Undo while Save checks the runs keeps the workflow in the file and its runs", async () => {
  const w = deleteWorld({ runs: [acmeRun(12)] });
  await w.ask();
  await w.click("workflow-delete-yes");
  const saving = w.save();
  w.ed.undo();
  await saving;
  assert.ok(w.onDisk().includes("request-3"));
  assert.deepEqual(w.acts(), []);
  reset();
});

// ---- a review of the pilot's draft with unsaved edits ---------------------------------------------------------------

/** Waits until `seen()` is true, for 200 turns of the event loop at most. */
const until = async (seen) => {
  for (let i = 0; i < 200 && !seen(); i += 1) await new Promise((ok) => setImmediate(ok));
  assert.ok(seen(), "it came in time");
};
const PATHS = pilotPaths("/d", "acme");
const BASE = `${PATHS.drafts}/acme.base.json`, DRAFT = `${PATHS.drafts}/acme.json`, FILE = "/d/workflows/acme.json";
const change = (f, id, patch) => ({ ...f, nodes: f.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) });
const at = (f, id) => f.nodes.find((n) => n.id === id);

/**
 * deleteWorld() with a pilot whose turn 1 drafted the model of "write" as haiku. `edit(ed)` makes your unsaved edits
 * before the review opens; `tab()` opens the canvas once more on the same files, as a second tab or a reload does, and
 * shows its review; `turn(n, draft)` is a new turn of the pilot in the view of `ed`.
 */
async function reviewWorld({ edit = () => {}, draft = change(acmeCanvas(), "write", { model: "haiku" }), ...more } = {}) {
  const w = deleteWorld(more);
  const session = () => ({ paths: PATHS, turn: 1, draft: async (slug) => w.files.get(`${PATHS.drafts}/${slug}.json`) ?? null });
  w.dirs.add(PATHS.drafts);
  const write = (n, f) => {
    w.files.set(DRAFT, serialize(f));
    w.files.set(PATHS.status, JSON.stringify({ turn: n, state: "done", workflow: "acme" }));
  };
  const s = session();
  w.ed.pilot.session = () => s;
  await edit(w);
  write(1, draft);
  assert.equal(await w.ed.pilot.pending(s), true);
  const bar = (ed = w.ed) => pieceOf(ed, "pilot-review-bar");
  const line = (ed = w.ed) => pieceOf(ed, "pilot-review-message");
  const press = async (id, ed = w.ed) => { pieceOf(ed, id).handlers.on_click?.({}, w.cx); await w.cx.last; };
  const tab = async () => {
    const mine = session();
    const ed = new Editor({ dir: "/d/workflows", nodesDir: "/d/nodes", examples: "/m/examples", canvas: "acme", pilot: () => mine, runner: w.ed.runner, runsLoaded: () => true, route: w.ed.route });
    Object.assign(ed, { sized: true, needFit: false, size: { width: 1200, height: 800 } });
    await ed.load();
    ed.prepare();
    assert.equal(await ed.pilot.pending(mine), true);
    return ed;
  };
  const turn = async (n, f, ed = w.ed) => {
    write(n, f);
    Object.assign(ed.pilot, { phase: "idle", draft: null, base: null, slug: null, changes: [], kept: new Set() });
    assert.equal(await ed.pilot.pending(ed.pilot.session()), true);
  };
  const disk = () => parse(w.files.get(FILE)).flow;
  return Object.assign(w, { pilot: w.ed.pilot, bar, line, press, tab, turn, disk, write });
}
const moveBuild = (w) => w.ed.edit(change(w.ed.history.now, "build", { x: 900, y: 160 }));
const ink = (e) => walk(e).map((x) => call(x, "text_color")?.[0]);
const colors = new Proxy({}, { get: (_t, k) => `#${String(k)}` });
const redLine = (w) => walk(w.pilot.reviewBar(colors, [])).find((x) => x.$id === "pilot-review-message");

test("a review with unsaved edits says so before a click, and Keep and ⌘↵ write nothing", async () => {
  const w = await reviewWorld({ edit: moveBuild });
  const before = w.files.get(FILE);
  assert.deepEqual(texts(w.line()), ["▲ You have unsaved edits on this canvas. Save or undo them, then Keep works.", "Undo edits", "Save edits"]);
  assert.equal(pieceOf(w.ed, "pilot-keep").handlers.on_click, undefined, "Keep is dimmed");
  w.ed.key({ keystroke: "cmd-enter" }, w.cx);
  await w.cx.last;
  assert.equal(w.files.get(FILE), before);
  assert.equal(w.pilot.phase, "review");
  await assert.rejects(w.pilot.keep(w.cx), /Save or undo your edits first/);
  const clean = await reviewWorld();
  assert.equal(clean.line(), undefined, "a canvas with no edits has no line");
  await clean.press("pilot-keep");
  assert.equal(at(clean.disk(), "write").model, "haiku");
  assert.equal(clean.pilot.phase, "idle");
  reset();
});

test("the review of a new canvas has no warning, and its name stays editable", async () => {
  const w = await reviewWorld({ edit: moveBuild });
  w.pilot.base = null;
  assert.equal(w.pilot.unsaved, false);
  assert.equal(w.line(), undefined);
  assert.ok(walk(w.bar()).some((x) => x.args?.[0] === w.pilot.name), "the bar has the name field");
  reset();
});

test("the canvas name takes no typing in the review, also while a Save runs, and does after it", async () => {
  const w = await reviewWorld({ edit: moveBuild });
  w.ed.bind();
  const type = (v) => { w.ed.fields.name.set_value(v); w.ed.fields.name.handlers.change({}, w.cx); };
  assert.deepEqual(texts(pieceOf(w.ed, "canvas-name")), ["Acme API"], "the name is plain text");
  type("Typed in the review");
  assert.equal(w.ed.history.now.name, "Acme API");
  assert.equal(w.ed.fields.name.value(), "Acme API");
  let free;
  const load = w.ed.load;
  w.ed.load = async () => { await new Promise((ok) => { free = ok; }); };
  const save = w.press("pilot-save-edits");
  await until(() => free);
  assert.deepEqual(texts(w.line()), ["Saving…"]);
  type("Typed in the Save");
  assert.equal(w.ed.history.now.name, "Acme API");
  assert.equal(w.pilot.canKeep, false);
  assert.equal(pieceOf(w.ed, "pilot-discard").handlers.on_click, undefined);
  w.ed.load = load;
  free();
  await save;
  await w.press("pilot-discard");
  type("After the review");
  assert.equal(w.ed.history.now.name, "After the review");
  reset();
});

test("an error of Keep and of Discard shows in red on the bar, the review stays, and the next click clears it", async () => {
  const w = await reviewWorld();
  const write = host.writeTextFile, exec = host.exec;
  host.writeTextFile = async () => { throw new Error("disk full"); };
  await w.press("pilot-keep");
  assert.deepEqual(texts(w.line()), ["▲ disk full"]);
  assert.ok(ink(redLine(w)).includes("#blocked"));
  assert.equal(w.pilot.phase, "review");
  host.exec = async (bin, args, opts) => (bin === "/bin/rm" ? { code: 1, stdout: "", stderr: "rm: Permission denied" } : exec(bin, args, opts));
  await w.press("pilot-discard");
  assert.deepEqual(texts(w.line()), ["▲ Not discarded: the draft file could not be removed. rm: Permission denied"]);
  assert.equal(w.pilot.phase, "review");
  assert.ok(w.files.has(DRAFT));
  host.exec = exec;
  let during;
  host.writeTextFile = async (...a) => { during = w.pilot.error; return write(...a); };
  await w.press("pilot-keep");
  assert.equal(during, "", "the retry starts with no error");
  assert.equal(w.pilot.phase, "idle");
  assert.equal(w.pilot.error, "");
  assert.equal(w.ed.flash, "Saved Acme API.");
  assert.equal(w.files.has(DRAFT), false);
  reset();
});

test("a draft file that Keep cannot remove is named after the canvas is saved", async () => {
  const w = await reviewWorld();
  const exec = host.exec;
  host.exec = async (bin, args, opts) => (bin === "/bin/rm" ? { code: 1, stdout: "", stderr: "rm: Permission denied" } : exec(bin, args, opts));
  await w.press("pilot-keep");
  assert.equal(at(w.disk(), "write").model, "haiku");
  assert.equal(w.ed.flash, "Saved Acme API. The draft file could not be removed: rm: Permission denied");
  reset();
});

test("one Undo on the bar clears edits that ⌘Z cannot, the draft stays, and a normal Undo brings the edits back", async () => {
  const cases = {
    "an edit, a Save and an Undo": async (w) => { moveBuild(w); await w.save(); w.ed.undo(); assert.equal(w.ed.history.past.length, 0); },
    "101 edits": async (w) => {
      for (let i = 0; i < 101; i += 1) w.ed.edit(change(w.ed.history.now, "build", { x: 300 + i * 10 }));
      for (let i = 0; i < 100; i += 1) w.ed.undo();
      assert.equal(w.ed.history.past.length, 0);
    },
  };
  for (const [name, edit] of Object.entries(cases)) {
    const w = await reviewWorld({ edit });
    assert.equal(w.ed.dirty, true, name);
    const edited = w.ed.history.now, saved = w.ed.saved;
    await w.press("pilot-undo-edits");
    assert.equal(w.ed.dirty, false, name);
    assert.equal(serialize(w.ed.history.now), saved);
    assert.equal(w.line(), undefined);
    assert.equal(w.pilot.phase, "review");
    assert.ok(w.files.has(DRAFT));
    assert.ok(w.pilot.canKeep);
    w.ed.undo();
    assert.deepEqual(w.ed.history.now, edited, "a normal Undo reverses it");
    reset();
  }
});

/** You move "build", and give "write" another model than the pilot's draft does, which also changes the model of "test". */
const conflicted = () => reviewWorld({
  edit: (w) => { moveBuild(w); w.ed.edit(change(w.ed.history.now, "write", { model: "opus" })); },
  draft: change(change(acmeCanvas(), "write", { model: "haiku" }), "test", { model: "haiku" }),
});
/** Checks that a Keep in `ed` keeps the saved move, the saved model and the pilot's other change, and cleans up. */
async function keepsAll(w, ed = w.ed) {
  assert.deepEqual(ed.pilot.changes.map((c) => c.id), ["node:test"], "only the pilot's own change is in the list");
  assert.deepEqual(ed.pilot.conflicts.map((c) => c.id), ["node:write:model"]);
  await w.press("pilot-keep", ed);
  const now = w.disk();
  assert.deepEqual([at(now, "build").x, at(now, "build").y], [900, 160], "the saved move");
  assert.equal(at(now, "write").model, "opus", "the saved model, not the pilot's");
  assert.equal(at(now, "test").model, "haiku", "the pilot's change");
  assert.equal(ed.pilot.phase, "idle");
  assert.equal(w.files.has(DRAFT) || w.files.has(BASE), false, "the draft and the record are gone");
  assert.equal(ed.dirty, false);
}

test("Save edits, then Keep: the saved move and a conflicting saved field stay, and the pilot's other change goes in", async () => {
  const w = await conflicted();
  await w.press("pilot-save-edits");
  assert.deepEqual(texts(w.line()), ["Saved."]);
  assert.ok(w.files.has(BASE), "the canvas from before the edits is on disk");
  assert.equal(at(w.disk(), "write").model, "opus");
  await keepsAll(w);
  reset();
});

test("Save edits, then a reload or a new tab: the comparison is the same, and a conflict is yours again", async () => {
  const w = await conflicted();
  await w.press("pilot-save-edits");
  await w.press("pilot-take-0");
  assert.deepEqual(w.pilot.changes.map((c) => c.id).sort(), ["node:test", "node:write"], "the pilot's value is a change now");
  assert.equal(at(w.pilot.merged(), "write").model, "haiku");
  await keepsAll(w, await w.tab());
  reset();
});

test("Save edits, then a new turn of the pilot on the same draft: the saved edits stay", async () => {
  const w = await conflicted();
  await w.press("pilot-save-edits");
  const next = change(change(change(acmeCanvas(), "write", { model: "haiku" }), "test", { model: "haiku" }), "notes", { instructions: "Write notes" });
  await w.turn(2, next);
  assert.deepEqual(w.pilot.changes.map((c) => c.id), ["node:test", "node:notes"]);
  await w.turn(3, change(change(acmeCanvas(), "write", { model: "haiku" }), "test", { model: "haiku" }));
  await keepsAll(w);
  reset();
});

test("taking the pilot's value of a conflict writes it, and a dropped change stays dropped over a Save", async () => {
  const w = await conflicted();
  w.pilot.kept.delete("node:test");
  await w.press("pilot-save-edits");
  assert.deepEqual([...w.pilot.kept], [], "the Drop of an unchanged change stays");
  const row = pieceOf(w.ed, "pilot-conflict-0");
  assert.ok(texts(row).some((x) => /model opus to haiku/.test(x)), texts(row).join(" | "));
  await w.press("pilot-take-0");
  assert.equal(pieceOf(w.ed, "pilot-conflict-0"), undefined);
  await w.press("pilot-keep");
  assert.equal(at(w.disk(), "write").model, "haiku");
  assert.equal(at(w.disk(), "test").model, at(acmeCanvas(), "test").model);
  assert.equal(at(w.disk(), "build").x, 900);
  reset();
});

test("in a second tab the first Keep after a Save elsewhere writes nothing and compares again; the next one keeps the edits", async () => {
  const w = await conflicted();
  const second = await w.tab();
  assert.equal(second.dirty, false);
  assert.equal(second.pilot.changes.length, 2, "it was compared with the canvas from before the Save");
  await w.press("pilot-save-edits");
  const saved = w.files.get(FILE);
  await w.press("pilot-keep", second);
  assert.equal(w.files.get(FILE), saved, "the first Keep writes nothing");
  assert.ok(w.files.has(DRAFT));
  assert.deepEqual(texts(w.line(second)), ["▲ The canvas changed since this review opened. Check the changes, then press Keep again."]);
  await keepsAll(w, second);
  reset();
});

test("a canvas file that another program changed also stops the first Keep, and a reload after that still has the original", async () => {
  const w = await reviewWorld();
  w.files.set(FILE, serialize(change(acmeCanvas(), "build", { x: 900, y: 160 })));
  await w.press("pilot-keep");
  assert.match(texts(w.line())[0], /The canvas changed since this review opened/);
  assert.ok(w.files.has(BASE));
  const again = await w.tab();
  await w.press("pilot-keep", again);
  assert.deepEqual([at(w.disk(), "build").x, at(w.disk(), "write").model], [900, "haiku"]);
  reset();
});

test("a Save writes nothing when the original cannot be kept, and Keep writes nothing while the record cannot be read; Discard removes it", async () => {
  const w = await conflicted();
  const before = w.files.get(FILE), write = host.writeTextFile;
  host.writeTextFile = async (path, ...a) => { if (path === BASE) throw new Error("disk full"); return write(path, ...a); };
  await w.press("pilot-save-edits");
  assert.equal(w.files.get(FILE), before);
  assert.match(texts(w.line())[0], /^▲ Not saved\. The canvas from before your edits could not be kept/);
  assert.deepEqual(texts(w.line()).slice(1), ["Undo edits", "Save edits"], "both ways stay open");
  host.writeTextFile = write;
  await w.press("pilot-save-edits");
  assert.deepEqual(texts(w.line()), ["Saved."]);
  const saved = w.files.get(FILE);
  const record = (flow, canvas = "acme") => JSON.stringify({ version: 1, canvas, flow });
  const corrupt = [{}, [], "acme", 7, null, { ...acmeCanvas(), version: 3 }, { ...acmeCanvas(), nodes: {} }, { ...acmeCanvas(), wires: undefined }];
  for (const bad of ["{", record(acmeCanvas(), "other"), ...corrupt.map((f) => record(f))]) {
    w.files.set(BASE, bad);
    const ed = await w.tab();
    assert.match(texts(w.line(ed))[0], /Your saved edits cannot be told from the draft/);
    await w.press("pilot-keep", ed);
    await w.press("pilot-keep", ed);
    assert.equal(w.files.get(FILE), saved);
    assert.equal(ed.pilot.phase, "review");
  }
  await w.press("pilot-discard");
  assert.equal(w.files.has(DRAFT) || w.files.has(BASE), false);
  assert.equal(w.files.get(FILE), saved);
  reset();
});

test("a draft whose changes you all saved yourself has nothing to keep, and the bar says that Discard closes it", async () => {
  const w = await reviewWorld({ edit: (x) => x.ed.edit(change(x.ed.history.now, "write", { model: "haiku" })) });
  await w.press("pilot-save-edits");
  assert.deepEqual(texts(w.line()), ["Saved. The draft has no other change: Discard closes the review."]);
  assert.equal(w.pilot.canKeep, false);
  await w.press("pilot-discard");
  assert.equal(w.pilot.phase, "idle");
  reset();
});

/** A review with the workflow "Login fixes" deleted and not saved yet; `refreshed` counts the new comparisons. */
async function deletedWorld(more = {}) {
  const w = await reviewWorld({ runs: [acmeRun(14), acmeRun(12)], edit: async (x) => { await x.ask(); await x.click("workflow-delete-yes"); }, ...more });
  const refresh = w.pilot.refresh.bind(w.pilot);
  w.refreshed = 0;
  w.pilot.refresh = async () => { w.refreshed += 1; return refresh(); };
  w.log.length = 0;
  return w;
}
const WAITS = 'Save deletes runs #14 and #12 of "Login fixes". Undo keeps them.';

test("the bar of a review names the runs that Save deletes, and Undo edits brings the workflow back and deletes nothing", async () => {
  const w = await deletedWorld();
  const said = texts(w.line());
  assert.ok(said[0].includes(WAITS), said[0]);
  assert.deepEqual(said.slice(1), ["Undo edits", "Save edits"]);
  await w.press("pilot-undo-edits");
  assert.ok(nodeIds(w.ed).includes("request-3"));
  assert.deepEqual([w.ed.deletes.pending.length, w.ed.dirty, w.line()], [0, false, undefined]);
  w.ed.undo();
  assert.deepEqual(w.ed.deletes.pending.map((d) => d.request), ["request-3"], "a normal Undo brings the delete back");
  await w.press("pilot-undo-edits");
  await w.press("pilot-keep");
  assert.deepEqual(w.acts(), []);
  assert.equal(w.list.length, 2);
  reset();
});

test("run deletes that wait on a canvas equal to the file still stop Keep, and Undo edits clears them", async () => {
  const w = await reviewWorld({ runs: [acmeRun(14)] });
  const wait = [{ request: "docs", title: "Docs check", runs: new Map([["14", { number: 14, files: [], status: "done" }]]), sent: false }];
  w.ed.edit({ ...w.ed.history.now }, wait);
  assert.equal(w.ed.dirty, false, "the canvas is as saved");
  assert.equal(w.pilot.unsaved, true);
  assert.equal(w.pilot.canKeep, false);
  await assert.rejects(w.pilot.keep(w.cx), /Save or undo your edits first/);
  await w.press("pilot-undo-edits");
  assert.equal(w.ed.deletes.pending.length, 0);
  assert.equal(w.pilot.canKeep, true);
  assert.deepEqual(w.acts(), []);
  reset();
});

test("a Save in the review that asks again writes nothing until the yes, and a Keep it leaves everything as it is", async () => {
  const dirty = {}, w = await deletedWorld({ dirty });
  const before = w.files.get(FILE);
  w.list.unshift(acmeRun(15, { status: "running" }));
  await w.press("pilot-save-edits");
  assert.ok(w.says().includes("#15"), "it asks about the new run");
  assert.equal(w.files.get(FILE), before);
  assert.deepEqual([w.refreshed, w.pilot.reviewNote, w.pilot.phase], [0, null, "review"], "no new comparison and no word of a Save");
  assert.equal(w.pilot.canKeep, false);
  assert.equal(pieceOf(w.ed, "pilot-discard").handlers.on_click, undefined, "Discard waits for the answer");
  await w.click("workflow-keep");
  assert.deepEqual(w.acts(), []);
  assert.equal(w.files.get(FILE), before);
  assert.ok(texts(w.line())[0].includes("You have unsaved edits"), "the bar warns again");
  assert.equal(w.refreshed, 0);

  dirty["/wt/12"] = ["late.js"];
  await w.press("pilot-save-edits");
  await w.click("workflow-delete-yes");
  assert.ok(w.says().includes("late.js"), "the second question comes after the first");
  assert.deepEqual([w.acts(), w.refreshed], [[], 0]);
  await w.click("workflow-delete-yes");
  assert.deepEqual(w.acts(), ["delete 15", "delete 14", "delete 12 force"]);
  assert.equal(w.refreshed, 1, "one comparison, also for a Save that the question's yes started");
  assert.equal(w.pilot.reviewNote.text, w.ed.flash);
  assert.ok(texts(w.line())[0].startsWith("Saved. Deleted "));
  reset();
});

test("a Save during another Save changes nothing, and the confirmed runs go once, with one comparison", async () => {
  const w = await deletedWorld();
  await Promise.all([w.pilot.doSave(w.cx), w.ed.saveAndSay(w.cx), w.save()].map((x) => x ?? w.cx.last));
  await w.cx.last;
  await until(() => !w.pilot.held);
  assert.deepEqual(w.acts(), ["delete 14", "delete 12"]);
  assert.equal(w.refreshed, 1);
  assert.deepEqual(texts(w.line()), ["Saved. Deleted runs #14, #12."]);
  await w.press("pilot-keep");
  assert.deepEqual(nodeIds({ history: { now: w.disk() } }), ["notes", "docs", "write"], "the draft does not bring the workflow back");
  assert.equal(at(w.disk(), "write").model, "haiku");
  assert.equal(w.acts().length, 2, "Keep deletes nothing more");
  reset();
});

test("a run that Save cannot delete is named in red on the bar, and a failed check too, with nothing deleted", async () => {
  const w = await deletedWorld({ fail: { 14: "fatal: '/wt/14' is locked" } });
  w.git.error = "fatal: bad index";
  await w.press("pilot-save-edits");
  assert.match(texts(w.line())[0], /^▲ Not saved: git status failed/);
  assert.deepEqual([w.acts(), w.refreshed], [[], 0]);
  w.git.error = "";
  await w.press("pilot-save-edits");
  assert.deepEqual(texts(w.line()), ["▲ Saved. Deleted run #12. Run #14 is not deleted: fatal: '/wt/14' is locked"]);
  assert.ok(ink(redLine(w)).includes("#blocked"));
  assert.equal(w.refreshed, 1);
  assert.equal(w.pilot.canKeep, true, "the canvas is saved, so Keep works");
  reset();
});

test("the canvas of a review fits below the bar, also with the bar's message line", async () => {
  for (const edit of [() => {}, moveBuild]) {
    const w = await reviewWorld({ edit });
    for (const width of [560, 800, 1300]) {
      w.ed.size = { width, height: 800 };
      w.ed.fit();
      const { top } = w.pilot.reviewBarLayout(t, []);
      const first = Math.min(...w.pilot.display().flow.nodes.map((n) => w.ed.toScreen(n).y));
      assert.ok(first >= top, `width ${width}: the first node is at ${first}, the bar needs ${top}`);
    }
  }
  reset();
});

test("a second tab whose draft another tab kept leaves no record behind, and says that Discard closes it", async () => {
  const w = await reviewWorld();
  const second = await w.tab();
  await w.press("pilot-keep");
  const kept = w.files.get(FILE);
  await w.press("pilot-keep", second);
  assert.equal(w.files.get(FILE), kept);
  assert.equal(w.files.has(BASE), false, "a record with no draft would count for the pilot's next draft");
  assert.deepEqual(texts(w.line(second)), ["▲ The canvas changed since this review opened, and it has every change of this draft. Discard closes the review."]);
  assert.equal(second.pilot.canKeep, false);
  await w.press("pilot-discard", second);
  assert.equal(second.pilot.phase, "idle");
  reset();
});

// ---- the canvas file changed in another tab ---------------------------------------------------------------------------

const asks = (ed) => (ed.conflict.open ? texts(pieceOf(ed, "file-conflict")) : null);
const click = async (w, ed, id) => { pieceOf(ed, id).handlers.on_click({}, w.cx); await w.cx.last; };

/**
 * deleteWorld() with a second tab, `b`, of the same canvas: B deletes the workflow "Login fixes" with its 2 runs and
 * moves "docs". `saveA()` gives "write" the model haiku in the first tab and saves it. `log` starts empty.
 */
async function twoTabs(more = {}) {
  const w = deleteWorld({ runs: [acmeRun(14), acmeRun(12)], ...more });
  const b = w.ed;
  b.bind();
  await w.ask();
  await w.click("workflow-delete-yes");
  if (b.deletes.open) await w.click("workflow-delete-yes");
  b.edit(change(b.history.now, "docs", { x: 900, y: 40 }));
  const a = new Editor({ dir: "/d/workflows", nodesDir: "/d/nodes", examples: "/m/examples", canvas: "acme", pilot: () => null, runner: b.runner, runsLoaded: () => true, route: b.route });
  Object.assign(a, { sized: true, needFit: false, size: { width: 1200, height: 800 } });
  await a.load();
  w.log.length = 0;
  const saveA = async (patch = { model: "haiku" }) => { a.edit(change(a.history.now, "write", patch)); await a.saveAndSay(w.cx); assert.equal(a.flash, "Saved."); };
  const state = () => [b.history.now, b.history.past.length, b.deletes.pending.length, b.saved, b.disk];
  return Object.assign(w, { a, b, saveA, state });
}

test("a Save over a file that another tab saved writes nothing, deletes no run and shows each loss", async () => {
  const w = await twoTabs({ dirty: { "/wt/14": ["a.js"] } });
  await w.saveA();
  const file = w.files.get(FILE), before = w.state();
  await w.save();
  assert.equal(w.files.get(FILE), file, "the edits of the other tab stay in the file");
  assert.deepEqual([w.acts(), w.state()], [[], before]);
  assert.notEqual(w.b.flash, "Saved.");
  const says = asks(w.b);
  assert.ok(says.includes("The canvas file changed. Nothing was saved."));
  assert.ok(says.some((x) => /^\d+ unsaved edits in this tab$/.test(x)) && says.includes("Move 1 node"), says.join(" | "));
  assert.ok(says.includes("1 newer edit in the file") && says.some((x) => /^Change .*model.*to haiku/.test(x)), says.join(" | "));
  assert.ok(says.includes("Reload file discards these edits and the Undo history. Runs #12 and #14 stay."));
  assert.ok(says.includes("Replace file discards these edits. It also deletes runs #12 and #14 (with uncommitted changes)."));
  for (const k of ["cmd-z", "backspace", "cmd-enter", "space"]) w.b.key({ keystroke: k }, w.cx);
  await w.save();
  assert.deepEqual([w.files.get(FILE), w.acts(), w.state()], [file, [], before], "other keys and another Save wait");
  assert.ok(w.b.conflict.open);
  reset();
});

test("Cancel, Esc and Enter keep both versions, Undo and the run deletes, and the next Save asks again", async () => {
  const w = await twoTabs();
  await w.saveA();
  const file = w.files.get(FILE), before = w.state();
  for (const no of [() => click(w, w.b, "conflict-cancel"), () => w.b.key({ keystroke: "escape" }, w.cx), () => w.b.key({ keystroke: "enter" }, w.cx)]) {
    await w.save();
    assert.ok(w.b.conflict.open);
    await no();
    assert.equal(w.b.conflict.open, null);
    assert.deepEqual([w.files.get(FILE), w.acts(), w.state()], [file, [], before]);
  }
  w.b.undo();
  w.b.undo();
  assert.ok(nodeIds(w.b).includes("request-3"), "Undo still works");
  assert.equal(w.list.length, 2);
  reset();
});

test("Reload file opens the file, drops the edits, Undo and the waiting deletes, and keeps the runs", async () => {
  const w = await twoTabs();
  await w.saveA();
  const file = w.files.get(FILE);
  await w.save();
  await click(w, w.b, "conflict-reload");
  assert.equal(w.files.get(FILE), file);
  assert.equal(serialize(w.b.history.now), file);
  assert.deepEqual([w.b.history.past.length, w.b.deletes.pending.length, w.b.dirty, w.b.conflict.open], [0, 0, false, null]);
  assert.deepEqual([w.acts(), w.list.length], [[], 2]);
  w.b.edit(change(w.b.history.now, "docs", { x: 700 }));
  await w.save();
  assert.equal(w.b.flash, "Saved.", "the next Save is a normal one");
  assert.equal(at(parse(w.files.get(FILE)).flow, "write").model, "haiku");
  reset();
});

test("Reload file of a file that is no canvas by then, or gone, keeps the edits", async () => {
  const w = await twoTabs();
  await w.saveA();
  await w.save();
  const before = w.state();
  w.files.set(FILE, "{ not json");
  await click(w, w.b, "conflict-reload");
  assert.match(w.b.flash, /acme\.json cannot be read as a canvas/);
  assert.deepEqual([w.state(), w.b.conflict.open, w.files.get(FILE)], [before, null, "{ not json"]);
  await w.save();
  assert.match(w.b.flash, /acme\.json cannot be read as a canvas/, "a Save over it is an error too");
  assert.deepEqual([w.state(), w.acts(), w.files.get(FILE)], [before, [], "{ not json"]);
  w.files.set(FILE, serialize(change(acmeCanvas(), "write", { model: "haiku" })));
  await w.save();
  w.files.delete(FILE);
  await click(w, w.b, "conflict-reload");
  assert.ok(asks(w.b).includes("The canvas was deleted. Nothing was saved."));
  assert.deepEqual(w.state(), before);
  reset();
});

test("Replace file writes over the version the dialog showed, then deletes each confirmed run once", async () => {
  const w = await twoTabs();
  await w.saveA();
  await w.save();
  await click(w, w.b, "conflict-replace");
  assert.equal(w.files.get(FILE), serialize(w.b.history.now));
  assert.deepEqual(w.acts(), ["delete 14", "delete 12"]);
  assert.match(w.b.flash, /^Saved\. Deleted runs/);
  await w.save();
  assert.equal(w.acts().length, 2, "a second Save deletes nothing more");
  assert.equal(w.b.dirty, false);
  reset();
});

test("Replace file asks again when the file changes once more, before the check and at the write", async () => {
  const w = await twoTabs();
  await w.saveA();
  await w.save();
  await w.saveA({ model: "sonnet" });
  const second = w.files.get(FILE), before = w.state();
  await click(w, w.b, "conflict-replace");
  assert.deepEqual([w.files.get(FILE), w.acts(), w.state()], [second, [], before]);
  assert.ok(asks(w.b).some((x) => /to sonnet/.test(x)), "the dialog shows the newest version");

  const third = serialize(change(parse(second).flow, "write", { model: "opus" })), write = host.writeTextFile;
  host.writeTextFile = async (path, ...rest) => { host.writeTextFile = write; w.files.set(path, third); return write(path, ...rest); };
  await click(w, w.b, "conflict-replace");
  assert.deepEqual([w.files.get(FILE), w.acts(), w.state()], [third, [], before], "a change between the check and the write");
  assert.ok(w.b.conflict.open);
  await click(w, w.b, "conflict-replace");
  assert.deepEqual(w.acts(), ["delete 14", "delete 12"]);
  assert.equal(w.files.get(FILE), serialize(w.b.history.now));
  reset();
});

test("Replace file asks about a run that changed since the yes, and that yes saves over the same version", async () => {
  const w = await twoTabs();
  await w.saveA();
  const file = w.files.get(FILE);
  await w.save();
  w.list.unshift(acmeRun(15, { status: "running" }));
  await click(w, w.b, "conflict-replace");
  assert.ok(w.says().includes("#15"));
  assert.equal(w.files.get(FILE), file);
  await w.click("workflow-delete-yes");
  assert.equal(w.b.conflict.open, null, "it does not ask about the file again");
  assert.deepEqual(w.acts(), ["delete 15", "delete 14", "delete 12"]);

  const v = await twoTabs();
  await v.saveA();
  await v.save();
  v.list.unshift(acmeRun(15, { status: "running" }));
  await click(v, v.b, "conflict-replace");
  await v.saveA({ model: "sonnet" });
  const newer = v.files.get(FILE);
  await v.click("workflow-delete-yes");
  assert.deepEqual([v.files.get(FILE), v.acts()], [newer, []], "a file that changed under that question is not replaced");
  assert.ok(v.b.conflict.open);
  reset();
});

test("a deleted canvas: Cancel keeps the tab, Save as new file makes the file only while there is none", async () => {
  const w = await twoTabs();
  const archive = "/d/deleted/workflows/acme.json", text = w.files.get(FILE), before = w.state();
  w.files.set(archive, text);
  w.files.delete(FILE);
  await w.save();
  const says = asks(w.b);
  assert.ok(says.includes("The canvas was deleted. Nothing was saved."));
  assert.ok(says.includes("Save as new file makes acme.json again with this tab's canvas. It also deletes runs #12 and #14."));
  assert.deepEqual(["conflict-reload", "conflict-replace"].map((id) => pieceOf(w.b, id)), [undefined, undefined]);
  await click(w, w.b, "conflict-cancel");
  assert.deepEqual([w.files.has(FILE), w.acts(), w.state()], [false, [], before]);

  await w.save();
  const other = serialize(change(acmeCanvas(), "write", { model: "opus" }));
  w.files.set(FILE, other);
  await click(w, w.b, "conflict-create");
  assert.deepEqual([w.files.get(FILE), w.acts(), w.state()], [other, [], before], "a file that came back is not replaced");
  assert.ok(asks(w.b).includes("The canvas file changed. Nothing was saved."));
  await click(w, w.b, "conflict-cancel");

  w.files.delete(FILE);
  await w.save();
  const write = host.writeTextFile;
  host.writeTextFile = async (path, ...rest) => { host.writeTextFile = write; w.files.set(path, other); return write(path, ...rest); };
  await click(w, w.b, "conflict-create");
  assert.deepEqual([w.files.get(FILE), w.acts(), w.state()], [other, [], before], "nor one that came back at the write");
  await click(w, w.b, "conflict-cancel");

  w.files.delete(FILE);
  await w.save();
  await click(w, w.b, "conflict-create");
  assert.equal(w.files.get(FILE), serialize(w.b.history.now));
  assert.deepEqual(w.acts(), ["delete 14", "delete 12"]);
  assert.equal(w.files.get(archive), text, "the archived copy stays");
  assert.equal(w.b.missing, false);
  reset();
});

test("a file that is no canvas is never written over, also when it did not change", async () => {
  for (const bad of ["not json at all", "[]", "null", JSON.stringify({ version: 99, name: "Acme", nodes: [], wires: [] })]) {
    const w = deleteWorld({ runs: [acmeRun(14)] });
    w.files.set(FILE, bad);
    const ed = new Editor({ dir: "/d/workflows", nodesDir: "/d/nodes", examples: "/m/examples", canvas: "acme", pilot: () => null, runner: w.ed.runner, runsLoaded: () => true, route: w.ed.route });
    await ed.load();
    assert.match(ed.flash, /^Save is off: acme\.json cannot be read as a canvas/, bad);
    ed.edit({ ...ed.history.now, name: "Edited" }, [{ request: "request-3", title: "Login fixes", runs: new Map([["14", { number: 14, files: [], active: false }]]), sent: false }]);
    await ed.saveAndSay(w.cx);
    assert.equal(w.files.get(FILE), bad);
    assert.deepEqual(w.acts(), []);
    assert.match(ed.flash, /^Save is off: acme\.json/);
    assert.deepEqual([ed.history.now.name, ed.deletes.pending.length, ed.conflict.open], ["Edited", 1, null]);
    w.files.set(FILE, serialize(acmeCanvas()));
    await ed.saveAndSay(w.cx);
    assert.equal(pieceOf(ed, "conflict-replace"), undefined, "a tab that opened no canvas cannot replace a good file");
    await click(w, ed, "conflict-reload");
    assert.deepEqual([ed.broken, ed.history.now.name], ["", acmeCanvas().name]);
    reset();
  }
});

test("a refused write: the same text is an error, the text of this Save counts as saved, another text asks", async () => {
  const w = await twoTabs();
  const write = host.writeTextFile, file = w.files.get(FILE), before = w.state();
  host.writeTextFile = async () => { throw new Error("disk full"); };
  await w.save();
  assert.equal(w.b.flash, "Not saved: disk full");
  assert.deepEqual([w.files.get(FILE), w.acts(), w.state(), w.b.conflict.open], [file, [], before, null]);
  const read = host.readTextFile;
  host.readTextFile = async (p) => { if (p === FILE) throw new Error("no access"); return read(p); };
  await w.save();
  assert.match(w.b.flash, /^Not saved: acme\.json could not be read: no access/);
  assert.deepEqual([w.acts(), w.state()], [[], before]);
  host.readTextFile = read;
  host.writeTextFile = async (...x) => { await write(...x); throw new Error("the answer was lost"); };
  await w.save();
  assert.match(w.b.flash, /^Saved\./);
  assert.deepEqual([w.files.get(FILE), w.acts()], [serialize(w.b.history.now), ["delete 14", "delete 12"]]);
  assert.equal(w.b.disk, w.files.get(FILE));
  reset();
});

test("a Save of a workflow with no file yet refuses a name that is taken, and shows a disk error as it is", async () => {
  const w = deleteWorld();
  w.ed.newFlow(null);
  w.ed.edit({ ...w.ed.history.now, name: "Billing" });
  const theirs = serialize({ ...acmeCanvas(), name: "Billing" }), write = host.writeTextFile, path = "/d/workflows/billing.json";
  w.files.set(path, theirs);
  await w.save();
  assert.equal(w.ed.flash, "You have a workflow file called billing.json. Give this one another name.");
  assert.equal(w.files.get(path), theirs);
  w.files.delete(path);
  host.writeTextFile = async () => { throw new Error("disk full"); };
  await w.save();
  assert.equal(w.ed.flash, "Not saved: disk full");
  assert.equal([...w.files.keys()].some((p) => /billing/.test(p)), false);
  host.writeTextFile = write;
  await w.save();
  assert.deepEqual([w.ed.flash, w.ed.slug, w.ed.disk], ["Saved.", "billing", w.files.get(path)]);
  reset();
});

test("the tab takes the canvas's name only after the write, and a Replace renames the tab that has the file's name", async () => {
  const w = await twoTabs();
  host.spaces = () => [{ id: "s1", name: w.b.history.now.space?.name ?? "api", folder: "/w/acme-api", tabs: [{ id: "tab-1", name: "Acme v2" }] }];
  const space = { name: host.spaces()[0].name, id: "s1" };
  w.b.edit({ ...w.b.history.now, name: "Acme mine", space });
  w.files.set(FILE, serialize({ ...acmeCanvas(), name: "Acme v2", space }));
  calls.length = 0;
  await w.save();
  assert.deepEqual(callsOf("run").filter((c) => c[0] === "tab.rename"), []);
  await click(w, w.b, "conflict-replace");
  assert.deepEqual(callsOf("run").filter((c) => c[0] === "tab.rename").map((c) => c[1]), [{ id: "tab-1", name: "Acme mine" }]);
  reset();
});

/** deletedWorld() whose canvas file another tab changed, with the choices of Save edits open. */
async function heldReview() {
  const w = await deletedWorld();
  w.other = serialize(change(acmeCanvas(), "docs", { title: "Docs, by the other tab" }));
  w.files.set(FILE, w.other);
  await w.press("pilot-save-edits");
  assert.ok(w.ed.conflict.open);
  return w;
}

test("with the choices open in a review, ⌘↵ in the prompt, Keep, Discard and another Save wait, and Esc keeps all", async () => {
  const w = await heldReview();
  const same = (what) => {
    assert.deepEqual([w.files.get(FILE), w.files.has(DRAFT), w.files.has(BASE), w.acts(), w.ed.deletes.pending.length, w.pilot.phase, w.refreshed], [w.other, true, false, [], 1, "review", 0], what);
  };
  same("the conflict comes before the record of the original");
  assert.equal(w.pilot.held, true);
  w.pilot.multiLine = true;
  w.pilot.submitted({ secondary: true }, w.cx);
  w.ed.key({ keystroke: "cmd-enter" }, w.cx);
  w.pilot.doKeep(w.cx);
  w.pilot.doDiscard(w.cx);
  w.pilot.doSave(w.cx);
  await w.cx.last;
  await w.save();
  for (const id of ["pilot-keep", "pilot-discard", "pilot-save-edits", "pilot-undo-edits"]) assert.equal(pieceOf(w.ed, id).handlers.on_click, undefined, id);
  same("all wait");
  assert.ok(w.ed.conflict.open);
  let stopped = 0;
  w.ed.key({ keystroke: "escape" }, { ...w.cx, stop_propagation() { stopped += 1; } });
  await w.cx.last;
  same("Esc keeps the draft, the edits and the deletes");
  assert.deepEqual([w.ed.conflict.open, w.ed.dirty, stopped], [null, true, 1]);
  reset();
});

test("Reload file in a review keeps the draft and compares it with the file; Replace file goes on as Save edits", async () => {
  const w = await heldReview();
  await w.click("conflict-reload");
  assert.deepEqual([w.pilot.phase, w.files.has(DRAFT), w.ed.dirty, w.acts(), w.list.length], ["review", true, false, [], 2]);
  assert.equal(at(w.pilot.merged(), "docs").title, "Docs, by the other tab");
  await w.press("pilot-keep");
  assert.deepEqual([at(w.disk(), "write").model, at(w.disk(), "docs").title], ["haiku", "Docs, by the other tab"]);

  const v = await heldReview();
  await v.click("conflict-replace");
  assert.deepEqual(v.acts(), ["delete 14", "delete 12"]);
  assert.match(texts(v.line())[0], /^Saved\. Deleted runs/);
  assert.equal(v.refreshed, 1);
  assert.equal(v.pilot.phase, "review");
  reset();
});

test("Keep compares again when the file changes at its write, and the draft and the runs stay", async () => {
  const w = await reviewWorld();
  const theirs = serialize(change(acmeCanvas(), "docs", { title: "Late" })), write = host.writeTextFile;
  host.writeTextFile = async (path, ...rest) => { if (path === FILE) { host.writeTextFile = write; w.files.set(FILE, theirs); } return write(path, ...rest); };
  await w.press("pilot-keep");
  assert.equal(w.files.get(FILE), theirs);
  assert.match(texts(w.line())[0], /The canvas changed since this review opened\. Check the changes/);
  assert.deepEqual([w.files.has(DRAFT), w.pilot.phase, w.acts()], [true, "review", []]);
  await w.press("pilot-keep");
  assert.deepEqual([at(w.disk(), "docs").title, at(w.disk(), "write").model], ["Late", "haiku"]);
  reset();
});

test("Keep of a canvas that was deleted, or is no canvas, writes nothing at first", async () => {
  const w = await reviewWorld();
  w.files.delete(FILE);
  await w.press("pilot-keep");
  assert.equal(w.files.has(FILE), false);
  assert.match(texts(w.line())[0], /The canvas was deleted since this review opened/);
  moveBuild(w);
  await w.press("pilot-keep");
  assert.equal(w.files.has(FILE), false, "it does not drop unsaved edits");
  assert.match(texts(w.line())[0], /Save or undo your edits first/);
  await w.save();
  await w.click("conflict-create");
  await w.press("pilot-keep");
  assert.deepEqual([at(w.disk(), "build").x, at(w.disk(), "write").model], [900, "haiku"], "the edits and the draft are both in the new file");

  const v = await reviewWorld();
  v.files.set(FILE, "oops");
  await v.press("pilot-keep");
  assert.match(texts(v.line())[0], /acme\.json cannot be read as a canvas/);
  assert.deepEqual([v.files.get(FILE), v.files.has(DRAFT), v.pilot.phase], ["oops", true, "review"]);
  reset();
});

/** The values of the settings form that opened last. */
const formNow = () => callsOf("openOverlay").at(-1)?.[0].props.settings;
const PICKED = { runtime: "codex", model: "gpt-6.3-astra", effort: "high", permission: "", instructions: "Be short" };
const applyPilot = async (w, ed) => { ed.openPilotSettings(); ed.applySettings({ token: ed.settingsToken, kind: "pilot", id: "pilot", values: PICKED, action: "save" }, w.cx); await w.cx.last; };

test("pilot settings over a changed file write nothing: Cancel and Reload open the form again, and a new Save is needed", async () => {
  const w = await twoTabs();
  const session = { setting: null, changed: async () => { session.told = true; return true; } };
  w.b.pilot.session = () => session;
  await w.saveA();
  const file = w.files.get(FILE), before = w.state();
  for (const how of ["conflict-cancel", "conflict-reload"]) {
    await applyPilot(w, w.b);
    const says = asks(w.b);
    assert.ok(says.includes("The canvas file changed. The pilot settings were not saved."));
    assert.ok(says.some((x) => /^Reload file discards these edits and the Undo history\. Then it opens the settings form\. Runs #12 and #14 stay\./.test(x)), says.join(" | "));
    assert.equal(pieceOf(w.b, "conflict-replace"), undefined);
    assert.deepEqual([w.files.get(FILE), w.state(), session.setting, session.told], [file, before, null, undefined], "nothing changed before the choice");
    const forms = callsOf("openOverlay").length;
    await click(w, w.b, how);
    assert.equal(callsOf("openOverlay").length, forms + 1);
    const form = formNow();
    assert.equal(form.kind, "pilot");
    for (const k of ["runtime", "model", "effort", "instructions"]) assert.equal(form.values[k], PICKED[k], k);
    assert.equal(w.files.get(FILE), file, "neither choice writes");
    if (how === "conflict-cancel") assert.deepEqual(w.state(), before);
  }
  assert.equal(serialize(w.b.history.now), file);
  w.b.edit(change(w.b.history.now, "docs", { x: 700 }));
  w.b.applySettings({ token: w.b.settingsToken, kind: "pilot", id: "pilot", values: formNow().values, action: "save" }, w.cx);
  await w.cx.last;
  const disk = parse(w.files.get(FILE)).flow;
  assert.deepEqual([disk.pilot.runtime, at(disk, "write").model, at(disk, "docs").x === 700], ["codex", "haiku", false], "only the pilot settings go in");
  assert.deepEqual([w.b.dirty, at(w.b.history.now, "docs").x, w.b.history.now.pilot.runtime, session.setting.runtime, w.b.disk], [true, 700, "codex", "codex", w.files.get(FILE)]);
  assert.deepEqual(w.acts(), []);
  reset();
});

test("a pilot settings write that fails changes nothing, and one for a deleted canvas offers Cancel only", async () => {
  const w = await twoTabs();
  const before = w.state(), write = host.writeTextFile;
  host.writeTextFile = async () => { throw new Error("disk full"); };
  await applyPilot(w, w.b);
  assert.equal(w.b.pilot.error, "The pilot settings were not saved: disk full");
  assert.deepEqual(w.state(), before);
  assert.equal(w.b.history.now.pilot, undefined);
  assert.equal(w.b.saving, false);
  host.writeTextFile = write;
  w.files.delete(FILE);
  await applyPilot(w, w.b);
  assert.ok(asks(w.b).includes("The canvas was deleted. The pilot settings were not saved."));
  assert.deepEqual(["conflict-reload", "conflict-replace", "conflict-create"].map((id) => pieceOf(w.b, id)), [undefined, undefined, undefined]);
  await click(w, w.b, "conflict-cancel");
  assert.deepEqual([w.state(), w.files.has(FILE), formNow().values.runtime], [before, false, "codex"]);
  reset();
});

test("pilot settings that were not saved say why on the canvas, and the next ones that are saved take that away", async () => {
  const fails = {
    "a write error": [/^The pilot settings were not saved: disk full$/, () => { host.writeTextFile = async () => { throw new Error("disk full"); }; }],
    "a read error": [/^The pilot settings were not saved: no access$/, () => { host.readTextFile = async () => { throw new Error("no access"); }; }],
    "a file that is no canvas": [/^The pilot settings were not saved: acme\.json cannot be read as a canvas, because it is not JSON/, (w) => { w.files.set(FILE, "{ not json"); }],
    "a canvas with no file yet": [/^Save the canvas first/, (w) => { w.b.source = "example"; }],
  };
  for (const [name, [words, fail]] of Object.entries(fails)) {
    const w = await twoTabs(), { writeTextFile, readTextFile } = host, file = w.files.get(FILE), before = w.state();
    w.b.pilot.session = () => null;
    fail(w);
    await applyPilot(w, w.b);
    assert.match(w.b.flash, words, name);
    assert.ok(texts(w.b.render(t, focus, null)).includes(w.b.flash), `${name} shows on the canvas`);
    assert.deepEqual([w.b.conflict.open, w.state(), Boolean(w.b.saving)], [null, before, false], name);
    Object.assign(host, { writeTextFile, readTextFile });
    w.files.set(FILE, file);
    w.b.source = "yours";
    await applyPilot(w, w.b);
    assert.equal(parse(w.files.get(FILE)).flow.pilot.runtime, "codex", name);
    assert.deepEqual([w.b.pilot.error, w.b.flash, w.b.pilot.boxFull({ dot: null })], ["", "", false], `${name}: the next Save takes the error away`);
    reset();
  }
});

test("saved pilot settings leave an error that is not theirs, such as an unreadable seen.json", async () => {
  const w = await twoTabs();
  w.b.pilot.session = () => null;
  w.b.pilot.error = "seen.json cannot be read";
  await applyPilot(w, w.b);
  assert.equal(parse(w.files.get(FILE)).flow.pilot.runtime, "codex");
  assert.equal(w.b.pilot.error, "seen.json cannot be read");
  reset();
});

test("the question about a changed file takes the keys, also from a text field, so that Esc is Cancel", async () => {
  const w = await twoTabs();
  await w.saveA();
  let focused = 0;
  w.b.keys = { focus() { focused += 1; }, is_focused: () => false };
  await w.save();
  assert.ok(w.b.conflict.open);
  assert.equal(focused, 1);
  reset();
});

test("canvas settings are an edit of the tab: their Save asks like any other", async () => {
  const w = await twoTabs();
  await w.saveA();
  const file = w.files.get(FILE);
  w.b.openCanvasSettings();
  w.b.applySettings({ token: w.b.settingsToken, kind: "canvas", id: "canvas", values: { name: "Acme billing", description: "", folder: "/w/acme-web", base: "" }, action: "save" }, w.cx);
  assert.equal(w.files.get(FILE), file);
  await w.save();
  assert.equal(w.files.get(FILE), file);
  assert.ok(asks(w.b).includes("Change the folder to /w/acme-web"));
  reset();
});

test("a second Save does nothing while the first keeps the original or deletes runs, and the bar shows both at once", async () => {
  const w = await deletedWorld();
  const seen = [];
  w.cx.notify = () => { seen.push([w.line() ? texts(w.line())[0] : null, Boolean(pieceOf(w.ed, "pilot-discard").handlers.on_click)]); };
  const save = w.ed.save.bind(w.ed), before = w.pilot.beforeSave.bind(w.pilot), route = w.ed.route;
  let saves = 0, open, go;
  w.ed.save = (cx) => { saves += 1; return save(cx); };
  w.pilot.beforeSave = async () => { await new Promise((ok) => { open = ok; }); return before(); };
  w.pilot.doSave(w.cx);
  const first = w.cx.last;
  assert.deepEqual(seen.at(-1), ["Saving…", false], "the bar says so before any file is read or written");
  await until(() => open);
  await w.ed.saveAndSay(w.cx);
  assert.deepEqual([saves, w.ed.saves], [1, 1], "a second Save during beforeSave() does nothing");
  w.ed.route = async (x) => { await new Promise((ok) => { go = ok; }); return route(x); };
  open();
  await until(() => go);
  assert.equal(w.ed.saving, false, "the canvas is written, and the runs go now");
  await w.ed.saveAndSay(w.cx);
  assert.equal(saves, 1, "a second Save during the deletes does nothing");
  w.ed.route = route;
  go();
  await first;
  assert.deepEqual([w.acts(), w.refreshed, w.ed.saves], [["delete 14", "delete 12"], 1, 0]);
  assert.deepEqual(texts(w.line()), ["Saved. Deleted runs #14, #12."]);
  reset();
});

test("Keep turns the bar's buttons off at once", async () => {
  const w = await reviewWorld();
  const seen = [];
  w.cx.notify = () => { seen.push(w.pilot.phase === "review" && pieceOf(w.ed, "pilot-keep").handlers.on_click === undefined); };
  await w.press("pilot-keep");
  assert.equal(seen[0], true);
  assert.equal(w.pilot.phase, "idle");
  reset();
});

test("the canvas name takes no typing while the pilot still works on a draft that shows", async () => {
  const w = await reviewWorld();
  w.ed.bind();
  w.pilot.phase = "working";
  assert.equal(w.pilot.drafting, true);
  assert.deepEqual(texts(pieceOf(w.ed, "canvas-name")), ["Acme API"]);
  w.ed.fields.name.set_value("Typed");
  w.ed.fields.name.handlers.change({}, w.cx);
  assert.deepEqual([w.ed.history.now.name, w.ed.fields.name.value(), w.ed.dirty], ["Acme API", "Acme API", false]);
  w.pilot.draft = null;
  assert.equal(w.ed.nameLocked, false, "before the draft the name is free");
  reset();
});

test("a draft's files are only in the drafts folder, for a canvas's slug", async () => {
  const w = await reviewWorld();
  const before = [...w.files.keys()];
  for (const slug of ["../acme", "-rf", "a/b", "Acme", "acme.base", "", "a".repeat(41), "acme\n", null, undefined]) {
    assert.throws(() => basePath(PATHS, slug), /is not the name of a draft/, String(slug));
    await assert.rejects(readBase(PATHS, slug), /is not the name of a draft/);
    await assert.rejects(keepBase(PATHS, slug, acmeCanvas()), /is not the name of a draft/);
    await assert.rejects(removeDraft(PATHS, slug), /is not the name of a draft/);
  }
  assert.deepEqual([...w.files.keys()], before);
  await w.press("pilot-discard");
  assert.deepEqual(callsOf("exec").filter(([bin]) => bin === "/bin/rm").map((c) => c[1]), [["-f", "--", DRAFT, BASE]]);
  reset();
});

// ---- the row with the notes -----------------------------------------------------------------------------------------

/** The row with the notes in `ed`, drawn now: `{row, max, lines, ink}`, or null when it takes no room. */
function noteRow(ed) {
  const theme = new Proxy({}, { get: (_, key) => String(key) });
  const root = ed.render(theme, focus, null), all = walk(root);
  const canvas = all.find((e) => e.$id === "canvas"), area = all.find((e) => e.$id === "canvas-area");
  assert.ok(!walk(canvas).some((e) => e.$id === "canvas-notes"), "no note is drawn in the grid");
  const row = all.find((e) => e.$id === "canvas-notes");
  assert.ok(root.kids.indexOf(area) > 0, "the area is under the top bar");
  assert.equal(area.kids.length, row ? 2 : 1, "with no notes the grid has the whole area");
  assert.ok(walk(area.kids.at(-1)).includes(canvas), "the grid is the last part of the area");
  if (!row) return null;
  assert.equal(area.kids[0], row, "the row is between the top bar and the grid");
  assert.ok(!call(row, "absolute") && call(row, "flex_none") && call(row, "overflow_y_scroll"), "the row has its own place and scrolls");
  assert.deepEqual(call(row, "bg"), ["background"]);
  assert.ok(row.kids.every((e) => call(e, "flex_none") && !call(e, "whitespace_nowrap")), "each note wraps and is not squeezed");
  return { row, max: call(row, "max_h")[0], lines: row.kids.map((e) => texts(e).join("")), ink: row.kids.map((e) => call(e, "text_color")[0]) };
}
/** Gives the area of the notes and the grid the height `height` in window pixels, as Herdr does. */
const areaOf = (ed, height) => walk(ed.render(t, focus, null)).find((e) => e.$id === "canvas-area").handlers.on_size_change({ width: 900, height }, cxOf());
/** An edit that takes workflow `request` away, whose runs `numbers` Save then deletes. */
const waits = (ed, list) => ed.edit({ ...ed.history.now, name: "Edited" }, list.map(([request, title, numbers]) => ({ request, title, runs: new Map(numbers.map((n) => [String(n), { number: n, files: [], active: false }])), sent: false })));
const TWO = [["old", "Old login", [12, 14]], ["billing", "Billing export", [9]]];
const TWO_LINES = ['Save deletes runs #12 and #14 of "Old login". Undo keeps them.', 'Save deletes run #9 of "Billing export". Undo keeps it.'];
const LONG = "Save is off: acme.json cannot be read as a canvas, because it is not JSON (Unexpected token 'x', ...\"nodes\": [ x { \"id\": \"request\", \"kin\"... is not valid JSON). The file stays as it is.";
const WIDTHS = [360, 480, 481, 900];
/** The acme canvas with no problem: no loose node, and each agent has its instructions. */
const goodCanvas = () => {
  const f = acmeCanvas(), keep = (id) => id !== "notes";
  return { ...f, nodes: f.nodes.filter((n) => keep(n.id)).map((n) => (n.kind === "agent" ? { ...n, instructions: "Do the work." } : n)), groups: f.groups.map((g) => ({ ...g, nodes: g.nodes.filter(keep) })) };
};

test("a failed Save and several deletions have a row between the top bar and the grid at each width, and Undo takes the deletions", () => {
  for (const width of WIDTHS) {
    const ed = acmeEditor({ canvas: goodCanvas() });
    ed.size = { width, height: 600 };
    assert.deepEqual(ed.problems(), []);
    assert.equal(noteRow(ed), null, `${width}: a valid canvas with no notes`);
    waits(ed, TWO);
    ed.flash = LONG;
    const at = noteRow(ed);
    assert.deepEqual(at.lines, [...TWO_LINES, LONG], `${width}: the deletions come first`);
    assert.deepEqual(at.ink, ["foreground", "foreground", "foreground"]);
    ed.undo();
    assert.deepEqual(noteRow(ed).lines, [LONG], `${width}: Undo takes the deletions away`);
    ed.flash = "";
    assert.equal(noteRow(ed), null, `${width}: the row goes with the last note`);
  }
  reset();
});

test("the row with the notes is at most 96 high, and a quarter of the area under the top bar when that is less, at each Herdr zoom", () => {
  const ed = acmeEditor();
  ed.flash = LONG;
  assert.equal(noteRow(ed).max, 96, "before Herdr reports the area");
  for (const zoom of [1, 1.1]) {
    host.settings = () => ({ zoom });
    for (const [height, max] of [[700, 96], [384, 96], [300, 75], [200, 50]]) {
      areaOf(ed, height * zoom);
      assert.ok(Math.abs(noteRow(ed).max - max) < 0.01, `an area of ${height} at zoom ${zoom} gives ${noteRow(ed).max}`);
    }
  }
  reset();
});

test("a message comes before a problem, a problem before the hint, and both need a canvas over 480 wide", () => {
  for (const width of WIDTHS) {
    const wide = width > 480;
    const bad = acmeCanvas();
    bad.wires = [];
    const ed = acmeEditor({ canvas: bad });
    ed.size = { width, height: 600 };
    const said = noteRow(ed);
    if (wide) {
      assert.match(said.lines[0], /^\d+ problems?: /);
      assert.deepEqual([said.lines.length, said.ink], [1, ["blocked"]]);
    } else assert.equal(said, null, `${width}: no problem line`);
    ed.flash = "Not saved: disk full";
    assert.deepEqual([noteRow(ed).lines, noteRow(ed).ink], [["Not saved: disk full"], ["foreground"]], `${width}: the message comes first`);
    const empty = acmeEditor({ canvas: { ...acmeCanvas(), nodes: [], wires: [], groups: [] } });
    empty.size = { width, height: 600 };
    empty.problems = () => [];
    const hint = noteRow(empty);
    if (wide) assert.deepEqual([hint.lines.length, hint.lines[0].startsWith("Double-click"), hint.ink], [1, true, ["muted"]]);
    else assert.equal(hint, null, `${width}: no hint`);
  }
  reset();
});

test("a locked review shows no row with notes: its bar says them", async () => {
  const { ed } = await reviewWorld({ runs: [acmeRun(14)] });
  waits(ed, TWO);
  ed.flash = LONG;
  assert.equal(ed.locked, true);
  for (const width of WIDTHS) {
    ed.size = { width, height: 600 };
    assert.equal(noteRow(ed), null, `${width}`);
    assert.ok(texts(ed.render(t, focus, null)).some((x) => x.includes(TWO_LINES[0])), `${width}: the bar says it`);
  }
  reset();
});

test("\"Saved.\" stays through the next edit and goes 4 seconds after its Save, and a newer Save or message keeps its own", async () => {
  const w = deleteWorld({ canvas: goodCanvas() }), { ed } = w;
  const rename = (name) => ed.edit({ ...ed.history.now, name });
  rename("One");
  await w.save();
  assert.deepEqual([noteRow(ed).lines, w.cx.timers.map((x) => x.ms)], [["Saved."], [4000]]);
  rename("Two");
  assert.deepEqual(noteRow(ed).lines, ["Saved."], "an edit does not take it away");
  await w.cx.later();
  assert.equal(noteRow(ed), null, "4 seconds after the Save");
  await w.save();
  rename("Three");
  await w.save();
  await w.cx.later();
  assert.deepEqual(noteRow(ed).lines, ["Saved."], "the first Save's time does not end the second one's message");
  await w.cx.later();
  assert.equal(noteRow(ed), null);
  rename("Four");
  await w.save();
  ed.flash = "Not saved: disk full";
  await w.cx.later();
  assert.deepEqual(noteRow(ed).lines, ["Not saved: disk full"], "another message stays");
  reset();
});

test("a Save that fails keeps its message: no time ends it", async () => {
  const w = deleteWorld();
  w.ed.edit({ ...w.ed.history.now, name: "One" });
  w.ed.save = async () => { throw new Error("Not saved: disk full"); };
  await w.save();
  assert.deepEqual([noteRow(w.ed).lines, w.cx.timers], [["Not saved: disk full"], []]);
  reset();
});

test("when the row takes height from the grid, automatic Fit fits again, and a zoom and pan made by hand stay", () => {
  const { ed, resize } = sizedEditor();
  const view = () => ({ zoom: ed.zoom, pan: ed.pan });
  Object.assign(ed, { needFit: false, autoFit: true });
  resize(900, 500);
  assert.deepEqual([ed.needFit, ed.autoFit], [false, true]);
  const full = view();
  resize(900, 404);
  const less = view();
  assert.ok(less.zoom < full.zoom, `the zoom goes from ${full.zoom} to ${less.zoom}`);
  ed.fit();
  assert.deepEqual(view(), less, "the same as Fit at that height");
  resize(900, 500);
  assert.deepEqual(view(), full, "the row closed: the first view is back");
  ed.zoomAt({ x: 100, y: 100 }, 1.3);
  assert.deepEqual([ed.needFit, ed.autoFit], [false, false]);
  const mine = view();
  for (const height of [404, 500]) {
    resize(900, height);
    assert.deepEqual(view(), mine, `height ${height}`);
  }
  reset();
});

test("the ✕ of a reply card closes it for the message it shows; the closed node is grey, with no card and no reply field", async () => {
  reset();
  const run = replyRun(14, "builder", REPLY_DONE, false);
  const { ed, routed } = askingEditor([run]);
  ed.syncReplies();
  const x = walk(ed.render(t, focus, null)).find((e) => e.$id === "reply-close-14-builder");
  assert.equal(call(x, "tooltip")[0], "Close. The run stays active and still takes the report.");
  x.handlers.on_mouse_down({}, { stop_propagation() {}, notify() {}, spawn() {} });
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(routed, [{ action: "dismiss-reply", run: "14", node: "builder", reply: "14:1:1" }]);
  const closed = structuredClone(run);
  closed.status = "running";
  Object.assign(closed.nodes.builder, { state: "working", problem: "", reply: { ...run.nodes.builder.reply, closed: true, turn: 1, at: 1 } });
  const { ed: after } = askingEditor([closed]);
  assert.equal(after.syncReplies(), false, "no reply field");
  const all = walk(after.render(t, focus, null));
  assert.ok(!all.some((e) => /^reply-/.test(e.$id ?? "")), "no card");
  const node = all.find((e) => e.$id === "run-14-builder");
  assert.ok(texts(node).includes("○ reply closed"));
  assert.equal(call(node, "border_color")[0], t.border);
  assert.ok(all.some((e) => e.kids.includes("○ Builder rests, no report yet") && call(e, "text_color")[0] === t.muted), "the run's title is grey");
  assert.equal(nodeNeedsYou(closed, "builder"), false);
  assert.deepEqual(collapsedNodeState(closed.flow.nodes.find((n) => n.id === "builder"), [closed]), { text: "○ reply closed", ink: "muted", rests: true, count: 0 });
  const stopped = structuredClone(closed);
  stopped.status = "needs";
  Object.assign(stopped.nodes.builder, { state: "needs", problem: "x" });
  assert.equal(askingEditor([stopped]).ed.syncReplies(), false, "a closed reply gives no card on a node that needs you for another reason");
  reset();
});

test("a node whose background work runs has the working color, no card, and the number of tasks in its run's title", () => {
  reset();
  const run = replyRun(14, "builder", REPLY_DONE, false);
  run.status = "running";
  delete run.nodes.builder.reply;
  Object.assign(run.nodes.builder, { state: "working", problem: "", bg: { count: 1, label: "Load test" } });
  const { ed } = askingEditor([run]);
  const all = walk(ed.render(t, focus, null)), node = all.find((e) => e.$id === "run-14-builder");
  assert.ok(texts(node).includes("◐ in background"));
  assert.equal(call(node, "border_color")[0], t.working);
  assert.ok(all.some((e) => e.kids.includes("◐ Builder works in the background: 1 task")));
  assert.ok(!all.some((e) => /^reply-/.test(e.$id ?? "")));
  reset();
});

test("Save canvas and ⌘↵ each save a new canvas with 1 or 2 Requests and no change, with the name you typed", async () => {
  for (const n of [1, 2]) for (const act of ["click", "key"]) {
    const w = await draftWorld(blankDraft(n)), where = `${n} with ${act}`;
    w.v.name.set_value("Acme Handbook");
    if (act === "click") assert.equal(await w.click("pilot-keep"), true, where);
    else await w.key();
    assert.deepEqual(w.made(), ["acme-handbook.json"], where);
    const made = w.disk("acme-handbook.json");
    assert.deepEqual([made.name, made.folder, made.nodes.map((x) => x.id), made.wires], ["Acme Handbook", "/w/acme-docs", blankDraft(n).nodes.map((x) => x.id), []], where);
    assert.equal(w.v.phase, "idle", where);
    assert.deepEqual(callsOf("run").filter(([x]) => x === "tab.new").map(([, a]) => a.props.canvas), ["acme-handbook"], where);
  }
  reset();
});

test("⌘↵ after Drop all on a new canvas saves only its Request, and a second ⌘↵ while it saves does nothing", async () => {
  const w = await draftWorld(largeDraft());
  await w.click("pilot-all");
  assert.equal(w.v.kept.size, 0);
  w.ed.key({ keystroke: "cmd-enter" }, w.cx);
  const first = w.cx.last;
  assert.equal(w.v.canKeep, false, "the save holds the bar");
  w.ed.key({ keystroke: "cmd-enter" }, w.cx);
  assert.equal(w.cx.last, first, "no second save");
  await first;
  assert.deepEqual(w.made(), ["acme-docs.json"]);
  assert.deepEqual([w.disk("acme-docs.json").nodes.map((n) => n.id), w.disk("acme-docs.json").wires], [["request-1"], []]);
  reset();
});

test("a saved canvas with every change dropped has Keep off, and ⌘↵ writes nothing", async () => {
  const w = await draftWorld(largeDraft(), { saved: blankDraft(1) });
  const before = w.files.get("/d/workflows/acme-docs.json");
  assert.ok(w.piece("pilot-keep").handlers.on_click, "Keep is on with its changes kept");
  await w.click("pilot-all");
  assert.equal(await w.click("pilot-keep"), false);
  await w.key();
  assert.equal(w.files.get("/d/workflows/acme-docs.json"), before);
  assert.equal(w.v.phase, "review");
  assert.ok(w.says().includes("0 of 2 kept"));
  assert.equal(w.piece("pilot-review-about"), null);
  reset();
});

test("fit() centers a new canvas with no change in the whole width, and leaves room for the list of a larger one", async () => {
  const middle = (w) => {
    w.ed.fit();
    const boxes = w.v.display().flow.nodes.map(nodeBox);
    const left = Math.min(...boxes.map((b) => b.x)), right = Math.max(...boxes.map((b) => b.x + b.w));
    return Math.round((((left + right) / 2) + w.ed.pan.x) * w.ed.zoom);
  };
  assert.equal(middle(await draftWorld(blankDraft(1))), 700);
  assert.equal(middle(await draftWorld(largeDraft())), 500);
  reset();
});

test("Drop all on a new canvas moves the nodes under the higher bar, and leaves a canvas that you moved", async () => {
  const w = await draftWorld(largeDraft());
  const topOf = () => { w.says(); return Math.min(...w.v.display().flow.nodes.map((n) => w.ed.toScreen(n).y)); };
  const free = () => assert.ok(topOf() >= w.v.barBottom() - 8, `${topOf()} is under the bar of ${w.v.barBottom()}`);
  const first = topOf();
  free();
  await w.click("pilot-all");
  free();
  assert.ok(topOf() > first);
  await w.click("pilot-keep-0");
  assert.equal(topOf(), first, "the first change that you keep takes the line away");
  await w.click("pilot-drop-0");
  free();
  w.ed.autoFit = false;
  const pan = { ...w.ed.pan };
  await w.click("pilot-all");
  w.says();
  assert.deepEqual(w.ed.pan, pan);
  reset();
});

/** Whether the drawn canvas has a field whose state is `st`. */
const showsField = (el, st) => walk(el).some((e) => e.kind === "input" && e.args[0] === st);

test("a released canvas name stops no draw: the bar shows the name as text, and the next look at the fields makes it again", () => {
  reset();
  const { ed, cx, keys } = typingEditor(), old = ed.fields.name, { description } = ed.fields;
  old.release();
  const bar = byId(ed.render(t, keys, null), "canvas-name");
  assert.deepEqual([texts(bar), showsField(bar, old)], [[ed.history.now.name], false]);
  assert.equal(ed.tendFields(), true);
  const { name } = ed.fields;
  assert.deepEqual([name === old, name.value(), ed.fields.description === description], [false, ed.history.now.name, true]);
  assert.ok(showsField(byId(ed.render(t, keys, null), "canvas-name"), name));
  typeIn(name, "Edited");
  assert.equal(ed.history.now.name, "Edited", "typing edits the workflow again");
  old.handlers.change(null, cx);
  assert.equal(ed.history.now.name, "Edited");
  assert.equal(ed.tendFields(), false);
  ed.release();
  assert.equal(name.released, true);
  reset();
});

for (const key of ["name", "description"]) {
  test(`a selection works with a released canvas ${key}, before the next look at the fields, and makes the field again`, () => {
    reset();
    const { ed } = typingEditor(), old = ed.fields[key], id = ed.history.now.nodes[0].id;
    ed.edit({ ...ed.history.now, [key]: "Acme limits" });
    old.release();
    ed.select({ node: id });
    assert.deepEqual([ed.sel, ed.fields[key] === old, ed.fields[key].value()], [{ node: id }, false, "Acme limits"]);
    typeIn(ed.fields[key], "Acme");
    assert.equal(ed.history.now[key], "Acme");
    reset();
  });
}

test("a released search box stops no draw: it shows its hint and the whole list, then gets its text back; a closed one stays closed", () => {
  reset();
  const { ed, cx, press, keys } = typingEditor();
  press("space");
  const old = ed.picker.query, all = ed.entries().length;
  old.handlers.focus();
  typeIn(old, "appro");
  assert.ok(ed.entries().length < all);
  old.release();
  const box = byId(ed.render(t, keys, null), "picker");
  assert.ok(texts(box).includes("Add a node…"));
  assert.equal(ed.entries().length, all, "a released box filters nothing");
  assert.equal(ed.tendFields(), true);
  const { query } = ed.picker;
  assert.deepEqual([query === old, query.value(), ed.lastQuery === query, ed.typed.size], [false, "appro", true, 0]);
  const nodes = ed.history.now.nodes.length;
  old.handlers.submit(null, cx);
  assert.equal(ed.history.now.nodes.length, nodes, "the old field picks nothing");
  query.release();
  press("escape");
  assert.equal(ed.tendFields(), false, "a closed search box is not made again");
  ed.release();
  reset();
});

test("a released frame name stops no draw: the menu shows the name as text, then a field with the frame's name", () => {
  reset();
  const { ed, cx, keys } = typingEditor(), ids = ed.history.now.nodes.slice(0, 2).map((n) => n.id);
  ed.edit({ ...ed.history.now, groups: [{ id: "g1", title: "Build", color: "blue", nodes: ids }] });
  ed.frameRight("g1", { position: { x: 40, y: 40 } }, cx);
  const old = ed.frameMenu.title;
  typeIn(old, "Build and test");
  old.handlers.focus();
  old.release();
  assert.deepEqual(texts(byId(ed.render(t, keys, null), "frame-title")), ["Build and test"]);
  assert.equal(ed.tendFields(), true);
  const { title } = ed.frameMenu;
  assert.deepEqual([title === old, title.value(), ed.lastTitle === title, ed.typed.size], [false, "Build and test", true, 0]);
  typeIn(title, "Ship");
  assert.equal(ed.history.now.groups[0].title, "Ship");
  ed.release();
  assert.equal(title.released, true);
  reset();
});

test("a change that comes after the release of a field and before its repair gives no error and edits nothing", async () => {
  reset();
  const { ed, cx } = typingEditor(), ids = ed.history.now.nodes.slice(0, 2).map((n) => n.id);
  ed.edit({ ...ed.history.now, groups: [{ id: "g1", title: "Build", color: "blue", nodes: ids }] });
  ed.frameRight("g1", { position: { x: 40, y: 40 } }, cx);
  const { title } = ed.frameMenu;
  ed.openPicker({ x: 10, y: 10 });
  const { query } = ed.picker, now = ed.history.now;
  typeIn(query, "appro");
  let draws = 0;
  for (const st of [ed.fields.name, ed.fields.description, title, query]) {
    st.release();
    assert.doesNotThrow(() => st.handlers.change(null, { ...cx, notify() { draws += 1; } }));
  }
  assert.deepEqual([ed.history.now === now, ed.picker.text, draws], [true, "appro", 0]);
  ed.release();
  reset();
});

test("a canvas name that Herdr releases while a draft locks it gives no error", () => {
  reset();
  const { ed, cx } = typingEditor(), { name } = ed.fields, now = ed.history.now, { value } = name;
  ed.pilot.phase = "review";
  assert.equal(ed.nameLocked, true);
  name.set_value("Edited");
  name.handlers.change(null, cx);
  assert.equal(name.value(), now.name, "a locked name goes back");
  name.set_value("Edited");
  name.value = () => { const text = value(); name.release(); return text; };
  assert.doesNotThrow(() => name.handlers.change(null, cx), "released between the read and the write");
  assert.equal(ed.history.now, now);
  reset();
});

test("the canvas says once that Agent Flows starts with Herdr, with the layout and the setting, until the person closes it", async () => {
  reset();
  const { NOTICE } = await import("../mods/agent-flows/startup.js");
  const { setShared, shared } = await import("herdr");
  const { ed } = askingEditor([]);
  const line = () => walk(ed.render(t, focus, null)).find((e) => e.$id === "canvas-startup");
  assert.equal(line(), undefined);
  setShared(NOTICE, { layout: "main", open: true });
  assert.match(texts(line()).join(" "), /^Agent Flows now starts with Herdr In the layout main, .*"autoResume": false in config\.json\.$/);
  walk(line()).find((e) => e.$id === "canvas-startup-close").handlers.on_mouse_down({}, CX);
  assert.deepEqual([line(), shared(NOTICE)], [undefined, { layout: "main", open: false }]);
  reset();
});
