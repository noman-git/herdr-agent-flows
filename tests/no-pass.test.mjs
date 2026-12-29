// What the canvas shows right after an action, with no pass of the view between the action and the next draw: a run you
// start, and a run you stop. In its own process, so the runner starts new.

import { test } from "node:test";
import assert from "node:assert/strict";
import { DATA, canvas, canvasView, loopCx, wait } from "./support/canvasview.mjs";
import { findId, walk } from "./support/gpui-kit.mjs";
import { runnerNow } from "../mods/agent-flows/main.js";

const request = canvas.nodes.find((n) => n.kind === "request").id;
const runOf = (n) => ({
  id: String(n), number: n, name: "API", canvas: "api", canvasName: "API", request, text: `Acme job ${n}`, status: "needs", branch: `af/api-${n}`, worktree: `/wt/${n}`, spaceId: "s1", flow: canvas,
  nodes: Object.fromEntries(canvas.nodes.map((d) => [d.id, { state: d.id === "builder" ? "needs" : "idle", round: 1, inputs: {}, outputs: {}, queue: [], open: [], ...(d.id === "builder" ? { problem: "Builder waits for your reply", reply: { text: "Shall I go on?", asks: true } } : {}) }])), loops: {}, log: [],
});
const files = Object.fromEntries([5, 6].map((n) => [`${DATA}/runs/${n}.json`, JSON.stringify(runOf(n))]));
const { view, cx, loops } = await canvasView({ ...files, [`${DATA}/requests/.keep`]: "" });
const ed = view.editor;
Object.assign(ed, { size: { width: 900, height: 700 }, sized: true, needFit: false, autoFit: false });
loops()[0].body(loopCx);
for (let i = 0; i < 100 && !runnerNow().loaded; i += 1) await wait(10);
runnerNow().loop += 1;
view.shown = () => true;
await view.pass(cx, 1);

const press = { stop_propagation() {} };
const texts = (e) => walk(e).flatMap((x) => x.kids.filter((k) => typeof k === "string"));
const sections = (root) => walk(root).map((e) => /^run-(\d+)-builder$/.exec(e.$id ?? "")?.[1]).filter(Boolean);
const styleOf = (el, key) => el.calls.findLast(([name]) => name === key)?.[1];

test("a run you start opens its section and scrolls to it as soon as it started, with no pass before the draw", async () => {
  ed.pan = { x: -4000, y: -9000 };
  ed.zoom = 1;
  view.askRun("api", request);
  view.runAsk.text.set_value("Acme job 7");
  let started;
  runnerNow().start = (req) => new Promise((ok) => { started = () => runnerNow().save({ ...runOf(7), text: req.text }).then(() => ok(runnerNow().runs.get("7"))); });
  view.startRun(cx);
  assert.deepEqual(sections(view.render(cx)), [], "nothing shows while it starts");
  await started();
  await wait(0);
  assert.equal(view.runAsk, null, "the Run dialog closed");
  assert.ok(ed.openFlows.has(request));
  ed.pan = { ...ed.pan, x: 20 };
  const node = findId(view.render(cx), "run-7-builder");
  assert.ok(node, "the next draw has the new run's section");
  const y = styleOf(node, "top");
  assert.ok(y > 60 && y < 400, `the canvas scrolled to it: ${y}`);
});

test("Stop on a waiting run that you did not open by hand takes its section away in the next draw, and the counts follow", async () => {
  Object.assign(ed, { highlight: null, zoom: 0.4, pan: { x: 20, y: 60 } });
  ed.size = { width: 900, height: 4000 };
  const before = view.render(cx);
  assert.deepEqual(sections(before), ["7", "6", "5"]);
  assert.ok(texts(before).includes("● 3 need you"));
  assert.equal(ed.pinned.size, 0);
  let drawn = null;
  const settled = new Promise((ok) => { drawn = ok; });
  findId(before, "section-stop-6").handlers.on_mouse_down({}, { ...cx, ...press, notify: drawn });
  await settled;
  assert.equal(runnerNow().runs.get("6").status, "stopped");
  const after = view.render(cx);
  assert.deepEqual(sections(after), ["7", "5"]);
  assert.ok(texts(after).includes("● 2 need you"));
  assert.ok(!texts(after).includes("● 3 need you"));
  assert.deepEqual(texts(findId(after, `lane-needs-${request}`)), ["● 2 need you"], "the count on the workflow's box");
});
