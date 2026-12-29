// A click on a notification, from the shared ask to what the canvas shows. In its own process, so the runner starts new.

import { test } from "node:test";
import assert from "node:assert/strict";
import { callsOf, host, setShared } from "herdr";
import { DATA, canvas, canvasView, loopCx, wait } from "./support/canvasview.mjs";
import { findId } from "./support/gpui-kit.mjs";
import { SHOW } from "../mods/agent-flows/notices.js";
import { runnerNow } from "../mods/agent-flows/main.js";
import { nodeAsk } from "../mods/agent-flows/sessionstate.js";

const ASK = nodeAsk({ state: "blocked", kind: "question", msg: "answer: Where should the 429 test go? (tests/limits.test.ts · tests/burst.test.ts · A new file)" });
const request = canvas.nodes.find((n) => n.kind === "request").id;
const runFile = (n, builder) => JSON.stringify({
  id: String(n), number: n, name: "API", canvas: "api", canvasName: "API", request, text: `Acme job ${n}`, status: "needs", branch: `af/api-${n}`, worktree: `/wt/${n}`, spaceId: "s1", flow: canvas,
  nodes: Object.fromEntries(canvas.nodes.map((d) => [d.id, { state: d.id === "builder" ? "needs" : "idle", round: 1, inputs: {}, outputs: {}, queue: [], open: [], ...(d.id === "builder" ? builder : {}) }])), loops: {}, log: [],
});
const asks = { problem: "Builder asks", asks: true, ask: ASK };
const { view, cx, loops } = await canvasView({ [`${DATA}/runs/5.json`]: runFile(5, asks), [`${DATA}/runs/6.json`]: runFile(6, { problem: "Builder failed" }), [`${DATA}/requests/.keep`]: "" });
const ed = view.editor;
const chats = [];
ed.showRunAgent = (run, node) => chats.push([run.id, node]);
ed.pilot.showTerminal = () => chats.push(["pilot"]);
const show = (want) => setShared(SHOW, { canvas: "api", at: Date.now(), ...want });

const theme = new Proxy({ blocked: "#f00000", accent: "#0000f0" }, { get: (o, k) => o[k] ?? "#000000" });
const styleOf = (el, key) => el.calls.findLast(([name]) => name === key)?.[1];

/** Whether run `id`'s node, and its question card when it has one, are drawn in the part of the canvas no bar covers. */
function inView(id, node = "builder") {
  const at = ed.sectionOf(id), section = ed.runSection(theme, at), v = ed.clearView();
  const card = findId(section, `ask-${id}-${node}`), el = findId(section, `run-${id}-${node}`);
  const within = (e, h) => {
    const x = styleOf(e, "left"), y = styleOf(e, "top"), w = styleOf(e, "w");
    return x >= v.left - 0.5 && x + w <= v.right + 0.5 && y >= v.top - 0.5 && y + h <= v.bottom + 0.5;
  };
  return within(el, styleOf(el, "h")) && (!card || within(card, at.item.asks.get(node).h * ed.zoom));
}

test("a click waits for the canvas's size and for the saved runs, also in a view it opened itself", () => {
  const at = view.born - 400;
  show({ notice: true, run: "5", node: "builder", at });
  assert.equal(ed.ready, false);
  assert.equal(view.followAsk(cx), false, "no size yet");
  ed.size = { width: 460, height: 700 };
  ed.sized = true;
  ed.needFit = false;
  ed.fit();
  assert.equal(runnerNow().loaded, false);
  assert.equal(view.followAsk(cx), false, "no runs yet");
  assert.equal(ed.openFlows?.size ?? 0, 0);
});

test("once both are there, it shows the node and its question card on both axes, lights the node, and opens no chat", async () => {
  loops()[0].body(loopCx);
  for (let i = 0; i < 100 && !runnerNow().loaded; i += 1) await wait(10);
  assert.equal(runnerNow().loaded, true);
  runnerNow().loop += 1;
  ed.zoom = 1;
  ed.pan = { x: -3000, y: 900 };
  assert.equal(view.followAsk(cx), true);
  assert.ok(ed.openFlows.has(request));
  assert.deepEqual([[...ed.highlight.runs], ed.highlight.node, ed.highlight.tone], [["5"], "builder", "blocked"]);
  assert.equal(ed.zoom, 1, "the zoom stays");
  assert.ok(inView("5"));
  assert.deepEqual(chats, []);
  const pan = ed.pan;
  ed.pan = { x: 7, y: 7 };
  assert.equal(view.followAsk(cx), false, "one click moves the canvas once");
  assert.deepEqual(ed.pan, { x: 7, y: 7 });
  ed.pan = pan;
});

test("of 2 runs that need you, a click shows the one it names", () => {
  show({ notice: true, run: "6", node: "builder", at: Date.now() + 1 });
  assert.equal(view.followAsk(cx), true);
  assert.deepEqual([...ed.highlight.runs], ["6"]);
  assert.ok(inView("6"));
  show({ notice: true, run: "5", node: "builder", at: Date.now() + 2 });
  view.followAsk(cx);
  assert.deepEqual([...ed.highlight.runs], ["5"]);
  assert.ok(inView("5"));
});

test("a click for the pilot closes the runs menu over the canvas, and opens no chat and moves nothing", () => {
  view.runsOpen = true;
  const pan = { ...ed.pan };
  show({ notice: true, pilot: true, at: Date.now() + 3 });
  assert.equal(view.followAsk(cx), true);
  assert.equal(view.runsOpen, false);
  assert.deepEqual(ed.pan, pan);
  assert.deepEqual(chats, []);
});

test("an old click, a click on another canvas and a run that is gone show nothing", () => {
  ed.highlight = null;
  show({ notice: true, run: "5", node: "builder", at: Date.now() - 11000 });
  assert.equal(view.followAsk(cx), false);
  setShared(SHOW, { canvas: "web", notice: true, run: "5", node: "builder", at: Date.now() + 4 });
  assert.equal(view.followAsk(cx), false);
  show({ notice: true, run: "99", node: "builder", at: Date.now() + 5 });
  view.followAsk(cx);
  assert.equal(ed.highlight, null);
});

test("a click shows a run of a workflow that an open workflow above moves down", () => {
  const down = (n) => ({ ...n, id: `low-${n.id}`, y: n.y + 500 });
  const lower = { ...canvas, nodes: canvas.nodes.map(down), wires: canvas.wires.map((w) => ({ ...w, id: `low-${w.id}`, from: `low-${w.from}`, to: `low-${w.to}` })) };
  ed.history.push({ ...canvas, nodes: [...canvas.nodes, ...lower.nodes], wires: [...canvas.wires, ...lower.wires] });
  const run = JSON.parse(runFile(7, asks));
  const nodes = Object.fromEntries(Object.entries(run.nodes).map(([id, n]) => [`low-${id}`, n]));
  runnerNow().runs.set("7", { ...run, request: `low-${request}`, flow: lower, nodes });
  runnerNow().version += 1;
  assert.ok(ed.openFlows.has(request), "the workflow above shows its runs");
  const at = (f) => f.nodes.find((n) => n.id === "low-builder").y;
  assert.ok(at(ed.flow) - at(ed.history.now) > 300, "and they move the lower workflow down");
  show({ notice: true, run: "7", node: "low-builder", at: Date.now() + 20 });
  assert.equal(view.followAsk(cx), true);
  assert.ok(inView("7", "low-builder"));
});

test("a node that needs you lights up in the blocked color, and one that does not in the accent color", () => {
  const border = (id, node) => styleOf(findId(ed.runSection(theme, ed.sectionOf(id)), `run-${id}-${node}`), "border_color");
  const fill = (id, node) => styleOf(findId(ed.runSection(theme, ed.sectionOf(id)), `run-${id}-${node}`), "bg");
  show({ notice: true, run: "5", node: "builder", at: Date.now() + 21 });
  assert.equal(view.followAsk(cx), true);
  assert.equal(ed.highlight.tone, "blocked");
  assert.equal(border("5", "builder"), theme.blocked);
  const run = runnerNow().runs.get("5"), saved = structuredClone(run);
  run.status = "done";
  for (const n of Object.values(run.nodes)) Object.assign(n, { state: "done", asks: false, ask: null, problem: null });
  show({ notice: true, run: "5", node: "ready", at: Date.now() + 22 });
  assert.equal(view.followAsk(cx), true);
  assert.deepEqual([ed.highlight.node, ed.highlight.tone], ["ready", "accent"]);
  assert.equal(border("5", "ready"), theme.accent);
  assert.ok(fill("5", "ready").startsWith(theme.accent), fill("5", "ready"));
  assert.ok(inView("5", "ready"));
  Object.assign(run, saved);
});

test("a click while the pilot's draft shows keeps the draft and says when the run shows", () => {
  const { phase, draft } = ed.pilot;
  Object.assign(ed.pilot, { phase: "review", draft: canvas });
  show({ notice: true, run: "5", node: "builder", at: Date.now() + 6 });
  assert.equal(view.followAsk(cx), true);
  assert.equal(ed.flash, "Run #5 shows here when you keep or discard the pilot's draft.");
  Object.assign(ed.pilot, { phase, draft });
});

test("a click in another mod's sidebar still opens the agent's chat and the pilot's chat, and one from before the view opened does not", () => {
  show({ run: "5", node: "builder", at: Date.now() + 7 });
  assert.equal(view.followAsk(cx), true);
  show({ pilot: true, at: Date.now() + 8 });
  assert.equal(view.followAsk(cx), true);
  assert.deepEqual(chats, [["5", "builder"], ["pilot"]]);
  show({ pilot: true, at: view.born - 1 });
  assert.equal(view.followAsk(cx), false);
  assert.equal(chats.length, 2);
  assert.deepEqual(callsOf("openOverlay"), []);
  host.window = () => null;
});

test("a hidden view's pass opens the target of a click, for when Herdr ended the runner's loops with a closed tab", async () => {
  const { OPEN } = await import("../mods/agent-flows/notices.js");
  const { shared } = await import("herdr");
  view.shown = () => false;
  view.watchHidden = async () => {};
  const toasts = [];
  runnerNow().toast = (text) => toasts.push(text);
  host.spaces = () => [{ id: "s1", name: canvas.space?.name ?? "api", folder: canvas.folder, machine: null, active: false, tabs: [{ id: "t1", name: "API" }] }];
  setShared(SHOW, null);
  setShared(OPEN, { canvas: "api", run: "5", node: "builder", at: Date.now() });
  await view.pass(cx, 1);
  assert.equal(shared(OPEN), null);
  assert.deepEqual(toasts, []);
  const { at, ...show } = shared(SHOW);
  assert.deepEqual(show, { canvas: "api", notice: true, run: "5", node: "builder" });
});

test("a click on a notification finds a run that came, and a card that grew, after the view's last pass", () => {
  view.closed = true;
  const r = runnerNow();
  r.runs.delete("7");
  ed.history.push(canvas);
  Object.assign(ed, { openFlows: new Set(), zoom: 1, highlight: null });
  r.version += 1;
  ed.prepare();
  r.runs.set("8", JSON.parse(runFile(8, asks)));
  r.version += 1;
  show({ notice: true, run: "8", node: "builder", at: Date.now() + 40 });
  assert.equal(view.followAsk(cx), true);
  assert.ok(inView("8"));
  const { nodes } = r.runs.get("8");
  const was = ed.sectionOf("5").top;
  nodes.builder.ask = nodeAsk({ state: "blocked", kind: "question", msg: `answer: ${"Where should the 429 test go? ".repeat(6)}(tests/limits.test.ts · tests/burst.test.ts · A new file · In both files, with one helper · Nowhere)` });
  r.version += 1;
  show({ notice: true, run: "5", node: "builder", at: Date.now() + 41 });
  assert.equal(view.followAsk(cx), true);
  assert.ok(ed.sectionOf("5").top > was, "the newer run's card moved it down");
  assert.ok(inView("5"));
});
