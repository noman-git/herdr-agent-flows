// What the pilot's box, a hand-off and the alerts of a hidden canvas do when Esc stops the pilot, or its turn ends with no result.

import { test } from "node:test";
import assert from "node:assert/strict";
import { callsOf, host, reset } from "herdr";
import { walk } from "gpui-kit";
import { fakeFiles } from "./support/fs.mjs";
import { PilotView } from "../mods/agent-flows/pilotview.js";
import { parse } from "../mods/agent-flows/flow.js";
import { parseStatus, pilotPaths } from "../mods/agent-flows/pilot.js";
import { turnOf } from "../mods/agent-flows/turn.js";

const flow = parse(JSON.stringify({
  version: 2, name: "Shop API", folder: "/w/acme-api",
  nodes: [{ id: "limits-request", kind: "request", title: "Limits", x: 0, y: 0 }, { id: "limits-builder", kind: "agent", template: "builder", x: 200, y: 0 }],
  wires: [{ id: "w1", from: "limits-request", to: "limits-builder", name: "request", type: "text" }],
})).flow;
const theme = new Proxy({}, { get: (_t, k) => `#${String(k)}` });
const START = Date.parse("2026-12-29T10:00:00.000Z");
const texts = (e) => walk(e).flatMap((x) => x.kids.filter((k) => typeof k === "string"));

/** A pilot at work on request 3, whose transcript, Herdr status, background work and status.json the test writes. */
function world({ phase = "working", status = { turn: 3, state: "working" } } = {}) {
  reset();
  const realNow = Date.now, w = { now: START, st: { state: "working" }, lines: [], work: null, reads: 0, sent: [] };
  Date.now = () => w.now;
  const paths = pilotPaths("/d", "shop");
  const { files } = fakeFiles(status ? { [paths.status]: JSON.stringify(status) } : {});
  const said = () => ({ text: w.lines.map((l) => JSON.stringify(l)).join("\n"), size: w.lines.length });
  w.session = {
    paths, turn: 3, terminal: "t9", sentAt: 0, size: 0,
    info: async () => ({ state: "live", address: "t9", status: w.st.state, statusInfo: w.st }),
    transcriptTail: async () => (w.session.size === w.lines.length ? null : ((w.session.size = w.lines.length), (w.session.tail = said()))),
    work: async () => { w.reads += 1; return w.work; },
    read: async () => ({ status: parseStatus(files.get(paths.status) ?? null), live: true, agent: w.st.state }),
    draft: async (slug) => files.get(`${paths.drafts}/${slug}.json`) ?? null,
    changed: async () => false, ensure: async () => {},
    send: async (text) => { w.sent.push(text); w.session.sentAt = w.now; },
  };
  const editor = { history: { now: flow }, canvasSlug: "shop", slug: "shop", source: "yours", flash: "", runs: () => [], prepare() {}, sharePilot() {} };
  w.files = files;
  w.paths = paths;
  w.view = () => Object.assign(new PilotView({ editor, session: () => w.session }), { turn: 3, phase, started: START - 120000, seenTurn: 3, pendingChecked: true, cleaned: true });
  w.v = w.view();
  w.at = () => new Date(w.now).toISOString();
  w.user = (content) => w.lines.push({ type: "user", timestamp: w.at(), message: { content } });
  w.esc = (uuid = "e1") => w.lines.push({ type: "user", uuid, timestamp: w.at(), message: { content: [{ type: "text", text: "[Request interrupted by user]" }] } });
  w.say = (text) => w.lines.push({ type: "assistant", timestamp: w.at(), message: { content: [{ type: "text", text }] } });
  w.pass = async (ms = 1000, v = w.v) => { w.now += ms; await v.poll(); return v.stateWords(theme); };
  w.done = () => { Date.now = realNow; reset(); };
  w.user("Request 3: add a rate limit");
  return w;
}
const inWorld = (opts, body) => async () => { const w = world(opts); try { await body(w); } finally { w.done(); } };

test("turnOf: an Esc wins over an old working status, a new send over the Esc, and a wait over all", () => {
  const stop = { id: "e", at: 1000 }, now = 20000;
  const cases = [
    [{ state: "working" }, "working"], [{ state: "working", stop }, "stopped"], [{ state: "idle", stop }, "stopped"], [{ state: null, stop }, "stopped"],
    [{ state: "working", stop, work: { count: 1 } }, "background"], [{ state: "idle", stop, work: { count: 0 } }, "stopped"],
    [{ state: "idle", stop, sentAt: 15000 }, "working"], [{ state: "idle", stop, sentAt: 5000 }, "stopped"], [{ state: "idle", stop: { id: "e", at: 16000 }, sentAt: 15000 }, "stopped"],
    [{ state: "blocked", stop }, "blocked"], [{ state: "idle" }, "rests"], [{ state: "done", work: { count: 2 } }, "background"], [{ state: "done", sentAt: 15000 }, "working"],
    [{ state: "error" }, "error"], [{ state: null }, "unknown"],
  ];
  for (const [x, want] of cases) assert.equal(turnOf({ now, ...x }), want, JSON.stringify(x));
});

for (const state of ["idle", "working"]) {
  test(`Esc shows Stopped with no clock and gives Send, with matching, missing, older or broken status files, while Herdr says ${state}`, async () => {
    for (const status of [{ turn: 3, state: "working", steps: [{ text: "Read", state: "doing" }] }, null, { turn: 2, state: "working" }, { turn: 2, state: "done" }]) {
      const w = world({ status });
      try {
        assert.match((await w.pass()).text, /^Working · 2:0\d/);
        w.v.input.set_value("Use Redis");
        assert.ok(texts(w.v.promptBox(theme, 700)).includes("Queue"));
        w.esc();
        w.st = { state };
        for (let i = 0; i < 4; i += 1) assert.deepEqual(await w.pass(), { text: "Stopped", ink: "#muted", dot: true }, JSON.stringify(status));
        assert.equal(w.v.working, false);
        const box = texts(w.v.promptBox(theme, 700));
        assert.ok(box.includes("Stopped") && box.includes("Send") && !box.includes("Queue"));
        w.v.input.set_value("");
        w.v.boxHover = false;
        assert.ok(texts(w.v.promptBox(theme, 700)).includes("Stopped"), "with no pointer on the box");
      } finally { w.done(); }
    }
  });
}

test("a message from the box or the terminal ends Stopped, and the request's clock starts again", async () => {
  for (const from of ["box", "terminal"]) {
    const w = world();
    try {
      await w.pass();
      w.esc();
      await w.pass();
      if (from === "box") {
        w.v.input.set_value("Go on");
        w.v.send({ spawn: (f) => f({ notify() {} }), notify() {} });
        await new Promise((r) => setTimeout(r, 5));
        assert.deepEqual(w.sent, ["Go on"]);
        assert.match(w.v.stateWords(theme).text, /^Working/, "at once, before the next poll");
        assert.match((await w.pass()).text, /^Working/, "the transcript does not have the message yet");
      }
      w.user("Go on");
      w.st = { state: "working" };
      await w.pass();
      assert.match((await w.pass()).text, /^Working · 0:0\d/, from);
      assert.equal(w.v.phase, "working");
      w.files.set(w.paths.status, JSON.stringify({ turn: 3, state: "failed", problem: "npm test fails" }));
      await w.pass();
      assert.equal(w.v.error, "npm test fails", "the result of the request still counts");
    } finally { w.done(); }
  }
});

test("a message that never reaches the pilot shows Stopped again after 10 seconds", inWorld({}, async (w) => {
  await w.pass();
  w.esc();
  await w.pass();
  w.now += 1000;
  w.session.sentAt = w.now;
  assert.notEqual((await w.pass(0)).text, "Stopped");
  assert.equal((await w.pass(11000)).text, "Stopped");
}));

test("Esc while background work runs keeps the clock and Queue; the stop shows when that work ends, with no change in Herdr", inWorld({}, async (w) => {
  await w.pass();
  w.esc();
  w.work = { count: 1, label: "command" };
  assert.deepEqual(await w.pass(), { text: "Working in background · 2:02", ink: "#working", dot: true });
  assert.equal((await w.pass(5000)).text, "Working in background · 2:07");
  w.v.input.set_value("Use Redis");
  assert.ok(texts(w.v.promptBox(theme, 700)).includes("Queue"));
  w.work = { count: 0, label: "" };
  assert.equal((await w.pass()).text, "Stopped");
  const { reads } = w;
  await w.pass();
  assert.equal(w.reads, reads, "with no work, the transcript is not read again until it grows");
}));

test("background work that ends in a new turn goes on as Working", inWorld({}, async (w) => {
  await w.pass();
  w.esc();
  w.work = { count: 1, label: "agent" };
  await w.pass();
  w.work = { count: 0, label: "" };
  w.user("<task-notification>done</task-notification>");
  assert.match((await w.pass()).text, /^Working · 2:/);
}));

test("a turn that ends by itself with no result shows Idle or the answer, with no clock", async () => {
  for (const answer of [true, false]) {
    const w = world();
    try {
      await w.pass();
      if (answer) w.say("The limit is 100 a minute.");
      w.st = { state: "done" };
      await w.pass();
      const st = await w.pass();
      assert.equal(st.text, answer ? "New answer · The limit is 100 a minute." : "Idle");
      assert.equal(w.v.phase, "idle");
      assert.equal(w.v.working, false);
    } finally { w.done(); }
  }
});

test("a request at rest whose background work runs keeps its clock", inWorld({}, async (w) => {
  await w.pass();
  w.say("The build runs in the background.");
  w.st = { state: "idle" };
  w.work = { count: 1, label: "command" };
  assert.match((await w.pass()).text, /^Working in background · 2:/);
  w.work = { count: 0, label: "" };
  assert.match((await w.pass()).text, /^New answer/);
}));

/** status.json files that say nothing about request 3. */
const OTHER_STATUS = [["missing", null], ["broken", "{"], ["older, working", JSON.stringify({ turn: 2, state: "working" })], ["older, done", JSON.stringify({ turn: 2, state: "done" })]];
for (const [name, file] of OTHER_STATUS) {
  const put = (w) => (file === null ? w.files.delete(w.paths.status) : w.files.set(w.paths.status, file));

  test(`status.json ${name}, Herdr idle: Esc with background work keeps the clock and Queue until that work ends`, inWorld({}, async (w) => {
    put(w);
    await w.pass();
    w.esc();
    w.st = { state: "idle" };
    w.work = { count: 1, label: "command" };
    assert.equal((await w.pass()).text, "Working in background · 2:02");
    assert.equal((await w.pass(5000)).text, "Working in background · 2:07");
    assert.equal(w.v.working, true);
    w.work = { count: 0, label: "" };
    assert.equal((await w.pass()).text, "Stopped");
    assert.deepEqual(w.v.rested, { turn: 3, started: START - 120000, over: true });
  }));

  test(`status.json ${name}, Herdr idle: a turn that ends by itself with background work keeps the clock and Queue`, inWorld({}, async (w) => {
    put(w);
    await w.pass();
    w.say("The build runs in the background.");
    w.st = { state: "idle" };
    w.work = { count: 1, label: "command" };
    assert.equal((await w.pass()).text, "Working in background · 2:02");
    assert.equal((await w.pass(5000)).text, "Working in background · 2:07");
    assert.equal(w.v.working, true);
    w.work = { count: 0, label: "" };
    assert.match((await w.pass()).text, /^New answer/);
    assert.equal(w.v.phase, "idle");
  }));

  test(`status.json ${name}, Herdr idle: a result for the request that comes later still shows`, async () => {
    for (const esc of [true, false]) {
      const w = world();
      try {
        put(w);
        await w.pass();
        if (esc) w.esc();
        w.st = { state: "idle" };
        for (let i = 0; i < 3; i += 1) await w.pass();
        assert.equal(w.v.phase, "idle");
        w.files.set(w.paths.status, JSON.stringify({ turn: 3, state: "failed", problem: "No access" }));
        await w.pass();
        assert.equal(w.v.error, "No access", esc ? "after Esc" : "after its own end");
      } finally { w.done(); }
    }
  });
}

test("the box's Stop keeps the request's clock for background work, also while Herdr and the transcript still say working", async () => {
  for (const late of [0, 2]) {
    const w = world();
    try {
      await w.pass();
      w.session.stop = async () => {};
      w.v.stop({ spawn: (f) => f({ notify() {} }), notify() {} });
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(w.v.phase, "idle");
      for (let i = 0; i < late; i += 1) await w.pass();
      assert.equal(w.v.phase, "idle", "the old working status is not new work");
      w.esc();
      w.st = { state: "idle" };
      w.work = { count: 1, label: "command" };
      assert.equal((await w.pass()).text, `Working in background · 2:0${2 + late}`);
      w.work = { count: 0, label: "" };
      assert.equal((await w.pass()).text, "Stopped");
      w.user("Go on");
      w.st = { state: "working" };
      await w.pass();
      await w.pass();
      assert.equal(w.v.phase, "working", "new work on the request after its end counts");
    } finally { w.done(); }
  }
});

test("Esc keeps a draft for the review and the send cards, and a result that comes later shows", inWorld({}, async (w) => {
  const draft = JSON.parse(JSON.stringify(flow));
  w.files.set(`${w.paths.drafts}/shop.json`, JSON.stringify({ ...draft, name: "Shop limits" }));
  w.files.set("/d/workflows/shop.json", JSON.stringify(draft));
  w.files.set(w.paths.status, JSON.stringify({ turn: 3, state: "working", workflow: "shop" }));
  await w.pass();
  assert.ok(w.v.draft);
  w.esc();
  await w.pass();
  assert.equal(w.v.phase, "review");
  assert.ok(w.v.draft, "the draft stays");
  assert.equal(w.v.stateWords(theme).text, "A draft waits for you on the canvas");
  w.files.set(`${w.paths.drafts}/shop.json`, JSON.stringify({ ...draft, name: "Shop limits 2" }));
  w.files.set(w.paths.status, JSON.stringify({ turn: 3, state: "done", workflow: "shop", summary: "Renamed" }));
  await w.pass();
  assert.equal(w.v.phase, "review");
  assert.equal(w.v.draft.name, "Shop limits 2");
}));

test("Esc does not change send cards that wait", inWorld({ phase: "route" }, async (w) => {
  w.v.routes = [{ index: 0, text: "AC1", options: [], pick: "" }];
  w.v.parts = null;
  w.v.refreshRoutes = async () => false;
  w.esc();
  await w.pass();
  assert.equal(w.v.phase, "route");
  assert.equal(w.v.routes.length, 1);
  assert.equal(w.v.stateWords(theme).text, "Instructions wait for you to send them");
}));

test("a canvas opened again after Esc shows Stopped, and still takes the request's late result", inWorld({}, async (w) => {
  w.esc();
  for (const state of ["idle", "working"]) {
    w.st = { state };
    w.session.size = 0;
    const v = Object.assign(w.view(), { phase: "idle", turn: 0, seenTurn: null, pendingChecked: false });
    await w.pass(1000, v);
    assert.equal((await w.pass(1000, v)).text, "Stopped", state);
    assert.equal(v.phase, "idle", state);
    if (state === "idle") continue;
    w.files.set(w.paths.status, JSON.stringify({ turn: 3, state: "failed", problem: "No access" }));
    await w.pass(1000, v);
    assert.equal(v.error, "No access");
  }
}));

/** A canvas view that is hidden, with the pilot of `world`. */
async function hidden(w) {
  host.spaces = () => [{ id: "s2", name: "billing", folder: "/w/acme-api", active: false, machine: null, tabs: [{ id: "t2", name: "Shop API", active: true }] }];
  host.panes = () => [{ pane: "p2", tab: "t2", mod: "agent-flows", terminal: null }];
  host.checking = () => true;
  host.props = () => ({ canvas: "shop" });
  const { default: AgentFlows, resetPilotWatch } = await import("../mods/agent-flows/main.js");
  resetPilotWatch();
  const view = new AgentFlows();
  view.init({}, { spawn() {}, notify() {}, sleep: async () => {}, focus_handle: () => ({ focus() {}, is_focused: () => false }) });
  Object.assign(view.editor.history.now, { name: "Shop API", folder: "/w/acme-api", space: { name: "billing", id: "s2" } });
  view.editor.prepare();
  view.editor.pilot.session = () => w.session;
  return { view, look: async (ms = 2000) => { w.now += ms; await view.watchHidden(); } };
}
test("the canvas draws the background clock again at each pass, also after the box's Stop ended the request", async () => {
  const w = world();
  try {
    const { view } = await hidden(w);
    host.spaces = () => [{ id: "s2", name: "billing", folder: "/w/acme-api", active: true, machine: null, tabs: [{ id: "t2", name: "Shop API", active: true }] }];
    let draws = 0;
    const cx = { spawn() {}, notify() { draws += 1; }, sleep: async () => {}, focus_handle: () => ({ focus() {}, is_focused: () => false }) };
    Object.assign(view.editor.pilot, { turn: 3, phase: "idle", rested: { turn: 3, started: START - 120000 }, seenTurn: 3, pendingChecked: true, cleaned: true });
    view.first = null;
    w.esc();
    w.st = { state: "idle" };
    w.work = { count: 1, label: "command" };
    const pass = async () => { w.now += 1000; draws = 0; await view.pass(cx, 1); return draws; };
    for (let i = 0; i < 4; i += 1) await pass();
    assert.equal(view.editor.pilot.phase, "idle");
    for (let i = 0; i < 2; i += 1) {
      assert.ok(await pass() > 0, "a pass with no other change draws");
      assert.equal(view.editor.pilot.stateWords(theme).text, `Working in background · 2:0${5 + i}`);
    }
    w.work = { count: 0, label: "" };
    for (let i = 0; i < 3; i += 1) await pass();
    assert.equal(await pass(), 0, "Stopped has no clock, so nothing draws");
  } finally { w.done(); }
});

const notes = () => callsOf("notify").map(([n]) => `${n.level}: ${n.title}`);

test("a hidden canvas gives one alert for each Esc, also when Herdr's status never changes, and none for an old one", async () => {
  for (const state of ["working", "idle"]) {
    const w = world();
    try {
      w.esc("old");
      const { look } = await hidden(w);
      for (let i = 0; i < 4; i += 1) await look();
      assert.deepEqual(notes(), [], "an Esc from before the canvas was hidden");
      w.user("Go on");
      w.st = { state: "working" };
      await look();
      w.esc("e2");
      w.st = { state };
      for (let i = 0; i < 5; i += 1) await look();
      assert.deepEqual(notes(), ["warning: The pilot of Shop API stopped"], state);
    } finally { w.done(); }
  }
});

test("a hidden canvas's Esc that reaches the transcript after Herdr's idle still gives its alert, and background work holds it back", inWorld({}, async (w) => {
  const { look } = await hidden(w);
  await look();
  w.st = { state: "idle" };
  await look();
  w.work = { count: 1, label: "agent" };
  w.esc();
  await look();
  await look(60000);
  assert.deepEqual(notes(), []);
  w.work = { count: 0, label: "" };
  await look();
  await look();
  assert.deepEqual(notes(), ["warning: The pilot of Shop API stopped"]);
}));

test("a hand-off goes to a pilot that Esc stopped while Herdr says working, and waits while its background work runs", async () => {
  const { bgHandoffs, pilotBusy, pilotFor, pollBackgroundHandoffs } = await import("../mods/agent-flows/main.js");
  const w = world();
  try {
    await hidden(w);
    const p = pilotFor("shop", { ...flow, space: { name: "billing", id: "s2" } });
    const base = Object.getPrototypeOf(p), own = { info: w.session.info, work: w.session.work, transcriptTail: async () => { p.tail = { text: w.lines.map((l) => JSON.stringify(l)).join("\n") }; return p.tail; } };
    Object.assign(p, own, { sentAt: 0, starting: null });
    assert.equal(await pilotBusy(p), true, "it works");
    w.esc();
    assert.equal(await pilotBusy(p), false);
    w.work = { count: 1, label: "agent" };
    assert.equal(await pilotBusy(p), true);
    w.st = { state: "idle" };
    assert.equal(await pilotBusy(p), true, "also when Herdr says idle");
    w.work = { count: 0, label: "" };
    assert.equal(await pilotBusy(p), false);

    w.st = { state: "working" };
    bgHandoffs.set("shop", { canvas: "shop", flow, turn: 3, startedAt: START, idleTicks: 0 });
    w.work = { count: 1, label: "agent" };
    await pollBackgroundHandoffs(w.now);
    assert.deepEqual(notes(), []);
    assert.ok(bgHandoffs.has("shop"));
    w.work = null;
    await pollBackgroundHandoffs(w.now);
    await pollBackgroundHandoffs(w.now);
    assert.deepEqual(notes(), ["warning: The pilot of Shop API stopped"]);
    const { look } = await hiddenKeep(w);
    await look();
    await look();
    assert.equal(notes().length, 1, "the hidden canvas's own watch gives no second alert");
    assert.equal(typeof base.turnNow, "function");
  } finally { w.done(); }
});

/** `hidden` for a view whose watch began before the Esc, with the alerts given so far kept. */
async function hiddenKeep(w) {
  const { default: AgentFlows } = await import("../mods/agent-flows/main.js");
  const view = new AgentFlows();
  view.init({}, { spawn() {}, notify() {}, sleep: async () => {}, focus_handle: () => ({ focus() {}, is_focused: () => false }) });
  Object.assign(view.editor.history.now, { name: "Shop API", folder: "/w/acme-api", space: { name: "billing", id: "s2" } });
  view.editor.prepare();
  view.editor.pilot.session = () => w.session;
  Object.assign(view, { hiddenState: "working", hiddenAt: w.now, hiddenStop: null });
  return { look: async () => { w.now += 2000; await view.watchHidden(); } };
}
