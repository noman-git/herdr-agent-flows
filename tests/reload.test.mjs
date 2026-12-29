// A reload that comes while the runner's loop starts can strand the host call the loop waits on.

import { test } from "node:test";
import assert from "node:assert/strict";
import { callsOf, host, reset } from "herdr";
import { runnerNow } from "../mods/agent-flows/main.js";
import { DATA, canvas, canvasView, fakeClock, holdFirst, loopCx, openView, runOf, steppedClock, wait } from "./support/canvasview.mjs";
import { fakeFiles } from "./support/fs.mjs";

test("a view starts the runner's loop again when a reload stranded its load, and the new loop reads the runs and takes requests", async () => {
  reset();
  const clock = fakeClock();
  let stranded = true;
  const { files, view, cx, loops, clickLoops, now } = await canvasView({
    [`${DATA}/runs/5.json`]: runOf(5),
    [`${DATA}/runs/6.json`]: runOf(6),
    [`${DATA}/requests/a.json`]: JSON.stringify({ action: "pilot", canvas: "nowhere", text: "probe" }),
  });
  const read = host.readTextFile;
  host.readTextFile = (path) => (stranded && path.startsWith(`${DATA}/runs/`) ? new Promise(() => {}) : read(path));
  loops()[0].body(loopCx);
  clickLoops()[0].body(loopCx);
  await wait(30);
  for (let tick = 1; tick <= 6; tick += 1) {
    clock.t += 1000;
    await wait(20);
    await view.pass(cx, tick);
  }
  assert.equal(loops().length, 1, "a load that made no step for 5 s since the first pass is left alone");
  for (let tick = 7; tick <= 8; tick += 1) {
    clock.t += 1000;
    await wait(20);
    await view.pass(cx, tick);
  }
  assert.equal(loops().length, 2, "a pass starts the loop again after 6 s with no step");
  assert.equal(runnerNow().problems.length, 1);
  stranded = false;
  loops()[1].body(loopCx);
  clickLoops()[1].body(loopCx);
  host.window = () => ({ visible: true });
  for (let i = 0; i < 100 && !(files.get(now)?.includes("Run 6") && !files.has(`${DATA}/requests/a.json`)); i += 1) {
    await wait(10);
    await view.writeNow(view.editor.pilot);
  }
  assert.match(files.get(now), /Run 6 \(#6\)[\s\S]*Run 5 \(#5\)/);
  assert.equal(files.has(`${DATA}/requests/a.json`), false, "the new loop took the request file");
  await view.close();
  reset();
});

// A view's own loop of passes after a reload. A layout switch, or the close of another tab, can cancel the call or the
// sleep that the loop waits on, and that wait never ends. These tests run the tasks that the view starts.

const PILOT = `${DATA}/pilot/api`;
const statusText = (turn, sends = []) => JSON.stringify({ turn, state: "done", workflow: "", steps: [], sends, drafts: [] });
const send = [{ request: "request", text: "Add a rate limit to the Acme API gateway." }];
const io = () => ["exec", "hc", "readTextFile", "writeTextFile"].reduce((n, name) => n + callsOf(name).length, 0);

/** Herdr's space api with the canvas's tab, in front unless `active` is false; a Codex pilot waits at its folder trust. */
function onScreen({ visible = true, active = true, pilot = "live" } = {}) {
  host.window = () => ({ visible });
  host.spaces = () => [{ id: "s1", name: "api", active: true, folder: "/w/acme-api", tabs: [{ id: "tb1", name: "API", active }, { id: "tb2", name: "zsh", active: !active }] }];
  host.panes = () => [{ pane: "p1", tab: "tb1", mod: "agent-flows", terminal: null }, { pane: "p2", tab: "tb2", terminal: "t2" }];
  host.terminals = () => (pilot === "live" ? [{ name: "agent-flows-pilot-api", address: "t9", state: "live", foreground: { argv: ["codex"] }, status: null }] : []);
}

/** A canvas view whose tasks run on a clock the test moves; `passes` and `polls` count the ones that ended, `draws` the redraws. */
async function running(files = {}, before = null) {
  reset();
  const clock = steppedClock();
  const opened = await canvasView({ [`${PILOT}/session.json`]: JSON.stringify({ runtime: "codex" }), ...files });
  host.hc = async (args) => (args[0] === "get" ? { code: 0, stdout: JSON.stringify({ address: "t9", state: "live", records: { "startup/trust": { app: "codex", kind: "permission", state: "blocked" } } }), stderr: "" } : { code: 0, stdout: "Trust this folder?", stderr: "" });
  onScreen();
  runnerNow().loaded = true;
  runnerNow().problems.length = 0;
  const { view } = opened, pv = view.editor.pilot;
  const count = { passes: 0, polls: 0, draws: 0, clock, pv };
  opened.cx.notify = () => { count.draws += 1; };
  const open = new Set();
  const { pass } = view, { pollOnce } = pv;
  view.pass = async (cx, tick, live, limit) => {
    for (const other of open) assert.equal(other(), false, "one pass is active");
    open.add(live);
    try {
      await pass.call(view, cx, tick, live, limit);
      count.passes += 1;
    } finally { open.delete(live); }
  };
  let era = null;
  pv.pollOnce = async (on) => {
    assert.notEqual(era, pv.polls.era, "one poll runs, or the one before it was dropped");
    const mine = (era = pv.polls.era);
    try {
      const moved = await pollOnce.call(pv, on);
      count.polls += 1;
      return moved;
    } finally { if (era === mine) era = null; }
  };
  const tab = clock.tab();
  const held = before?.();
  opened.run(tab);
  if (held) return Object.assign(count, opened, { tab, held });
  await clock.advance(1500);
  assert.equal(opened.started("runLoop"), 1);
  assert.ok(count.passes >= 1 && count.polls >= 1);
  return Object.assign(count, opened, { tab });
}

for (const [what, at, pick] of [
  ["file", "readTextFile", (path) => path === `${PILOT}/status.json`],
  ["process", "hc", (args) => args[0] === "get"],
]) {
  test(`another tab closes and a ${what} call of the pilot's poll never settles: the view goes on with no render, and the late result changes nothing`, async () => {
    const w = await running({ [`${PILOT}/status.json`]: statusText(3, send) });
    w.files.set(`${PILOT}/seen.json`, JSON.stringify({ turn: 3 }));
    w.pv.reset();
    w.files.set(`${PILOT}/status.json`, statusText(9, send));
    w.pv.seenTurn = 3;
    const held = holdFirst(host, at, pick);
    for (let i = 0; i < 5 && !held.waits; i += 1) await w.clock.advance(1000);
    assert.equal(held.waits, true);
    w.files.set(`${PILOT}/status.json`, statusText(3));
    const { passes, polls } = w;
    const from = w.clock.t;
    while (w.polls === polls && w.clock.t - from < 20000) await w.clock.advance(250);
    assert.ok(w.clock.t - from <= 7000, `the next poll ended after ${w.clock.t - from} ms`);
    await w.clock.advance(5000);
    assert.ok(w.passes >= passes + 4);
    assert.equal(w.started("runLoop"), 2);
    const before = [w.pv.phase, w.pv.turn, JSON.stringify(w.pv.live), io()];
    held.release();
    await w.clock.advance(0);
    assert.deepEqual([w.pv.phase, w.pv.turn, JSON.stringify(w.pv.live), io()], before);
    onScreen({ pilot: "ended" });
    await w.clock.advance(4000);
    assert.equal(w.pv.live.state, "idle", "the prompt goes when the pilot ends");
    assert.equal(w.started("runLoop"), 2);
    assert.deepEqual(runnerNow().problems, []);
    await w.view.close();
  });
}

test("the first poll stops while it looks for waiting sends: the next loop's poll shows the card, once", async () => {
  const w = await running({ [`${PILOT}/status.json`]: statusText(3, send) }, () => holdFirst(host, "readTextFile", `${PILOT}/status.json`));
  await w.clock.advance(1000);
  assert.equal(w.held.waits, true);
  assert.equal(w.pv.phase, "idle");
  await w.clock.advance(8000);
  assert.equal(w.pv.phase, "route");
  const cards = w.pv.routes;
  assert.deepEqual(cards.map((r) => r.text), [send[0].text]);
  w.held.release();
  await w.clock.advance(0);
  assert.equal(w.pv.routes, cards, "the late read makes no new cards");
  await w.view.close();
});

test("a poll that shows the pilot's cards stops before its redraw: the next poll draws them, once", async () => {
  const w = await running();
  const s = w.pv.session();
  w.files.set(`${PILOT}/status.json`, statusText(9, send));
  Object.assign(w.pv, { phase: "working", turn: 9 });
  s.turn = 9;
  const held = holdFirst(host, "hc", (args) => args[0] === "get" && w.pv.phase === "route");
  for (let i = 0; i < 5 && !held.waits; i += 1) await w.clock.advance(1000);
  assert.equal(held.waits, true);
  assert.equal(w.pv.phase, "route");
  const { draws, polls } = w;
  await w.clock.advance(3000);
  assert.deepEqual([w.draws, w.polls], [draws, polls], "nothing drew the cards yet");
  await w.clock.advance(4000);
  assert.ok(w.polls > polls);
  assert.equal(w.draws, draws + 1);
  held.release();
  await w.clock.advance(5000);
  assert.equal(w.draws, draws + 1, "no redraw while nothing changes");
  await w.view.close();
});

test("the first poll of a view, in its first pass, stops: the view polls again about 6 seconds later, in its second loop", async () => {
  reset();
  const clock = steppedClock(), tab = clock.tab();
  fakeFiles({ [`${DATA}/workflows/api.json`]: JSON.stringify(canvas) });
  const read = host.readTextFile;
  let slow = true;
  host.readTextFile = async (path) => {
    if (slow && path.endsWith("workflows/api.json")) {
      slow = false;
      await tab.sleep(400);
    }
    return read(path);
  };
  let w = null;
  const held = holdFirst(host, "readTextFile", (path) => path === `${PILOT}/status.json` && Boolean(w?.view.editor.slug));
  w = openView();
  onScreen();
  const pv = w.view.editor.pilot, { pollOnce } = pv;
  let polls = 0;
  pv.pollOnce = async (on) => {
    const moved = await pollOnce.call(pv, on);
    polls += 1;
    return moved;
  };
  w.run(tab);
  await clock.advance(900);
  assert.deepEqual([held.waits, w.view.loop.tick, w.view.loop.sleeps], [true, 0, false], "pass 0 opened the canvas, and its poll waits");
  const from = clock.t;
  polls = 0;
  while (!polls && clock.t - from < 90000) await clock.advance(250);
  assert.ok(clock.t - from <= 7000, `the next poll ended after ${clock.t - from} ms`);
  assert.equal(w.started("runLoop"), 2);
  held.release();
  await w.view.close();
});

test("a hidden canvas's alert stops at a call that never settles: the next loop posts it, once", async () => {
  const w = await running();
  const status = (state) => { host.terminals = () => [{ name: "agent-flows-pilot-api", address: "t9", state: "live", foreground: { argv: ["codex"] }, status: { state } }]; };
  onScreen({ visible: false });
  status("working");
  await w.clock.advance(3000);
  const held = holdFirst(host, "hc", (args) => args[0] === "get");
  const notes = callsOf("notify").length;
  status("blocked");
  await w.clock.advance(3000);
  assert.equal(held.waits, true);
  assert.equal(callsOf("notify").length, notes);
  await w.clock.advance(8000);
  assert.equal(callsOf("notify").length, notes + 1);
  assert.match(callsOf("notify").at(-1)[0].title, /waits for you/);
  held.release();
  await w.clock.advance(5000);
  assert.equal(callsOf("notify").length, notes + 1);
  await w.view.close();
});

test("a layout switch: the loop's sleep never ends, and the watch starts one new loop with no render", async () => {
  const w = await running();
  w.strand("runLoop");
  await w.clock.advance(1000);
  const { passes } = w;
  await w.clock.advance(5000);
  assert.equal(w.started("runLoop"), 2);
  assert.ok(w.passes > passes);
  await w.view.close();
});

test("a layout switch that stops the loop and its watch: draws start one new loop and one new watch", async () => {
  const w = await running();
  w.strand("runLoop");
  w.strand("watchRunner");
  await w.clock.advance(1000);
  const { passes } = w;
  for (let i = 0; i < 48; i += 1) {
    await w.clock.advance(250);
    w.view.render(w.cx);
  }
  assert.deepEqual([w.started("runLoop"), w.started("watchRunner")], [2, 2]);
  assert.ok(w.passes >= passes + 2, `${w.passes - passes} passes`);
  await w.view.close();
});

test("a loop that ends is started again once, by a draw, a second after its last step", async () => {
  const w = await running();
  w.strand("runLoop", "throw");
  w.strand("watchRunner");
  await w.clock.advance(1000);
  assert.equal(w.view.loop.ended, true);
  const { passes } = w;
  w.view.render(w.cx);
  w.view.render(w.cx);
  assert.equal(w.started("runLoop"), 1, "not at once");
  await w.clock.advance(1000);
  for (let i = 0; i < 5; i += 1) w.view.render(w.cx);
  await w.clock.advance(3000);
  assert.equal(w.started("runLoop"), 2);
  assert.ok(w.passes >= passes + 3);
  await w.view.close();
});

test("a pass that throws shows one problem line, and the same loop tries again each second", async () => {
  const w = await running();
  const share = w.view.shareCanvas;
  let throws = 0;
  w.view.shareCanvas = () => { throws += 1; throw new Error("no panes now"); };
  await w.clock.advance(5000);
  assert.ok(throws >= 4 && throws <= 6, `${throws} tries in 5 s`);
  assert.deepEqual(runnerNow().problems, ["api: no panes now"]);
  w.view.shareCanvas = share;
  const { passes } = w;
  await w.clock.advance(3000);
  assert.ok(w.passes >= passes + 2);
  assert.equal(w.started("runLoop"), 1);
  await w.view.close();
});

test("a slow pass and a sleep of the Mac start no new loop, and a call slower than the limit ends in the next loop", async () => {
  const w = await running();
  const read = host.readTextFile;
  let delay = 4000;
  host.readTextFile = async (path) => {
    if (path.startsWith(PILOT)) await w.tab.sleep(delay);
    return read(path);
  };
  const { passes } = w;
  await w.clock.advance(40000);
  assert.ok(w.passes > passes);
  assert.equal(w.started("runLoop"), 1, "each call takes 4 s");
  for (const draws of [false, true]) {
    for (let i = 0; i < 20 && w.view.loop.sleeps; i += 1) await w.clock.advance(250);
    assert.equal(w.view.loop.sleeps, false, "the Mac sleeps in the middle of a pass");
    w.clock.pause(8 * 3600 * 1000);
    if (draws) w.view.render(w.cx);
    await w.clock.advance(20000);
    assert.equal(w.started("runLoop"), 1, "after 8 hours of sleep");
  }
  delay = 8000;
  const slow = w.passes;
  await w.clock.advance(120000);
  assert.ok(w.passes > slow, "calls of 8 s still get a pass done");
  await w.view.close();
});

test("a view that closed starts nothing again, also when its old call settles late", async () => {
  const w = await running();
  const held = holdFirst(host, "readTextFile", `${PILOT}/status.json`);
  for (let i = 0; i < 5 && !held.waits; i += 1) await w.clock.advance(1000);
  assert.equal(held.waits, true);
  await w.view.close();
  const { passes } = w, tasks = [w.started("runLoop"), w.started("watchRunner")], before = io();
  held.release();
  for (let i = 0; i < 30; i += 1) {
    await w.clock.advance(1000);
    w.view.keepLoop(w.cx);
  }
  assert.deepEqual([w.passes, w.started("runLoop"), w.started("watchRunner"), io()], [passes, ...tasks, before]);
});

test("a hidden window and a tab behind another one read and write nothing each second, also after a new loop starts", async () => {
  const w = await running();
  for (const place of [{ visible: false }, { active: false }]) {
    onScreen(place);
    await w.clock.advance(2000);
    const before = io();
    await w.clock.advance(10000);
    w.strand("runLoop");
    await w.clock.advance(10000);
    assert.equal(io(), before);
  }
  assert.equal(w.started("runLoop"), 3);
  await w.view.close();
});

test("a check of the mod starts no loop and no watch, also when it draws", async () => {
  reset();
  host.checking = () => true;
  const w = await canvasView();
  for (let i = 0; i < 3; i += 1) w.view.render(w.cx);
  assert.deepEqual([w.started("runLoop"), w.started("watchRunner")], [0, 0]);
  reset();
});

// The first load of the canvas file. A reload can strand one of its reads too.

const FILE = `${DATA}/workflows/api.json`;

/** Holds read number `nth` of the canvas file: 1 is the read of the list of canvases, 2 is the one that opens it. */
function holdRead(nth) {
  let n = 0;
  return holdFirst(host, "readTextFile", (path) => path === FILE && (n += 1) === nth);
}

/** A view of the canvas "api" that has not read its file yet, on a clock the test moves. `prepare` runs before its tasks start. */
function loading(prepare = () => {}) {
  reset();
  const clock = steppedClock(), tab = clock.tab();
  const { files } = fakeFiles({ [FILE]: JSON.stringify(canvas), [`${PILOT}/session.json`]: JSON.stringify({ runtime: "codex" }), [`${PILOT}/status.json`]: statusText(3, send) });
  const held = prepare();
  const w = openView();
  onScreen();
  runnerNow().loaded = true;
  runnerNow().problems.length = 0;
  let draws = 0;
  w.cx.notify = () => { draws += 1; };
  w.run(tab);
  return { ...w, clock, tab, files, held, editor: w.view.editor, pv: w.view.editor.pilot, draws: () => draws };
}

for (const [nth, what] of [[1, "the first read of the canvas file"], [2, "the read that opens the canvas"]]) {
  test(`a reload strands ${what}: the next loop opens the canvas and shows the pilot's card, and the late read keeps the edits`, async () => {
    const w = loading(() => holdRead(nth));
    await w.clock.advance(3000);
    assert.deepEqual([w.held.waits, w.editor.slug], [true, null]);
    await w.clock.advance(6000);
    assert.equal(w.editor.slug, "api");
    assert.equal(w.editor.history.now.name, "API");
    assert.equal(w.started("runLoop"), 2);
    assert.equal(w.pv.phase, "route");
    assert.ok(w.draws() > 0);
    const edited = { ...w.editor.history.now, name: "API edited" };
    w.editor.edit(edited);
    w.held.release();
    await w.clock.advance(3000);
    assert.equal(w.editor.history.now, edited);
    assert.equal(w.editor.dirty, true);
    assert.deepEqual(runnerNow().problems, []);
    await w.view.close();
  });
}

test("an edit while the read that opens the canvas is slow stays, and the load is not done again", async () => {
  const w = loading(() => holdRead(2));
  await w.clock.advance(2000);
  assert.equal(w.held.waits, true);
  w.editor.edit({ ...w.editor.history.now, name: "My draft" });
  w.held.release();
  await w.clock.advance(3000);
  assert.deepEqual([w.editor.history.now.name, w.editor.slug, w.view.first, w.started("runLoop")], ["My draft", null, null, 1]);
  const reads = callsOf("readTextFile").filter(([p]) => p === FILE).length;
  await w.clock.advance(20000);
  assert.equal(callsOf("readTextFile").filter(([p]) => p === FILE).length, reads);
  await w.view.close();
});

test("an edit while a reload holds the read that opens the canvas stays after the next loop's load", async () => {
  const w = loading(() => holdRead(2));
  await w.clock.advance(2000);
  w.editor.edit({ ...w.editor.history.now, name: "My draft" });
  await w.clock.advance(9000);
  assert.deepEqual([w.editor.history.now.name, w.view.first, w.started("runLoop")], ["My draft", null, 2]);
  w.held.release();
  await w.clock.advance(3000);
  assert.equal(w.editor.history.now.name, "My draft");
  await w.view.close();
});

test("a view that closes while its canvas loads opens nothing when the read ends", async () => {
  const w = loading(() => holdRead(2));
  await w.clock.advance(2000);
  await w.view.close();
  const before = [w.draws(), io()];
  w.held.release();
  await w.clock.advance(10000);
  assert.deepEqual([w.editor.slug, w.editor.history.now.name, w.draws(), io()], [null, "New workflow", ...before]);
});

test("a canvas load that fails shows one problem and is not done again, and the passes go on", async () => {
  let reads = 0, writes = 0;
  const w = loading(() => {
    const read = host.readTextFile;
    host.readTextFile = async (path) => {
      if (path !== FILE) return read(path);
      reads += 1;
      throw new Error("the disk gave an error");
    };
  });
  const { writeNow } = w.view, { pollOnce } = w.pv;
  w.view.writeNow = (...args) => { writes += 1; return writeNow.apply(w.view, args); };
  let polls = 0;
  w.pv.pollOnce = async (on) => { const out = await pollOnce.call(w.pv, on); polls += 1; return out; };
  await w.clock.advance(20000);
  assert.deepEqual(runnerNow().problems, ["canvas: the disk gave an error"]);
  assert.deepEqual([reads, w.started("runLoop"), w.view.first], [1, 1, null]);
  assert.ok(polls >= 18 && writes >= 6, `${polls} polls, ${writes} writes of now.md`);
  const draws = w.draws();
  runnerNow().version += 1;
  await w.clock.advance(2000);
  assert.equal(w.draws(), draws + 1);
  await w.view.close();
});

test("a canvas whose file is gone says so, and its load is not done again", async () => {
  const w = loading();
  w.files.delete(FILE);
  await w.clock.advance(5000);
  assert.deepEqual([w.editor.missing, w.view.first, w.started("runLoop")], [true, null, 1]);
  await w.view.close();
});

test("a canvas tab that starts hidden opens its file and polls the pilot once", async () => {
  const w = loading();
  onScreen({ active: false });
  let polls = 0;
  const { pollOnce } = w.pv;
  w.pv.pollOnce = async (on) => { polls += 1; return pollOnce.call(w.pv, on); };
  await w.clock.advance(10000);
  assert.deepEqual([w.editor.slug, polls, w.pv.phase], ["api", 1, "route"]);
  await w.view.close();
});

for (const [what, to, name] of [["run start", send[0], "start"], ["node message", { run: "5", node: "builder", text: "Add the 429 test." }, "act"]]) {
  test(`two views of a canvas, one ${what} that never settles: the views' own loops end the send after 5 minutes, and show the newer turn`, async () => {
    const w = await running({ [`${PILOT}/status.json`]: statusText(3, [to]) });
    const r = runnerNow();
    r.runs.set("5", JSON.parse(runOf(5)));
    const other = openView();
    onScreen();
    other.run(w.tab);
    const pv2 = other.view.editor.pilot;
    await w.clock.advance(4000);
    assert.deepEqual([w.pv.routes?.length, pv2.routes?.length], [1, 1]);
    const real = r[name];
    let calls = 0;
    r[name] = () => { calls += 1; return new Promise(() => {}); };
    w.pv.sendAll().catch(() => {});
    await w.clock.advance(1000);
    assert.equal(calls, 1);
    w.files.set(`${PILOT}/status.json`, statusText(4, [send[0]]));
    onScreen({ active: false });
    await w.clock.advance(200000);
    w.clock.pause(8 * 3600 * 1000);
    await w.clock.advance(95000);
    onScreen();
    await w.clock.advance(1000);
    assert.deepEqual([w.pv.turn, Boolean(w.pv.session().sendingParts), w.pv.session().sendWarning ?? null], [3, true, null], "the time while the tab is hidden counts, the sleep of the Mac does not");
    w.pv.session().read = async () => ({ live: true, agent: "done", status: { turn: 4, state: "done", workflow: "", steps: [], sends: [send[0]], drafts: [], dropped: [], cuts: [] } });
    await w.clock.advance(10000);
    assert.deepEqual([w.pv.turn, pv2.turn, w.pv.phase, pv2.phase], [4, 4, "route", "route"]);
    assert.match(w.pv.warning, /may not have started/);
    assert.equal(calls, 1);
    r[name] = real;
    delete w.pv.session().read;
    w.pv.session().sendWarning = null;
    await other.view.close();
    await w.view.close();
  });
}
