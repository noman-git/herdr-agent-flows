// Two builds of the mod in one Herdr: the loops of the older one can outlive its views and the reload. Each import of
// main.js with its own query is a build with its own state; both share Herdr's values and files.

import { test } from "node:test";
import assert from "node:assert/strict";
import { callsOf, host, reset, setShared, shared } from "herdr";
import * as older from "../mods/agent-flows/main.js";
import { fakeFiles } from "./support/fs.mjs";
import { DATA, canvas, steppedClock } from "./support/canvasview.mjs";
import { OPEN, SHOW } from "../mods/agent-flows/notices.js";

const clock = steppedClock();
const PATH = "../mods/agent-flows/main.js";
reset();
const { files } = fakeFiles({ [`${DATA}/workflows/api.json`]: JSON.stringify(canvas), [`${DATA}/requests/.keep`]: "", [`${DATA}/runs/.keep`]: "" });
host.props = () => ({ canvas: "api" });
host.window = () => ({ visible: false });
host.spaces = () => [{ id: "s1", name: "api", folder: "/w/acme-api", active: true, tabs: [{ id: "tb1", name: "API", active: true }] }];

/** A view of a build, with the pairs of runner loops its cx was asked to start; `start()` runs the newest pair. */
function open(mod) {
  const spawned = [];
  const cx = { spawn: (body, opts) => spawned.push({ body, opts }), notify() {}, sleep: async () => {}, focus_handle: () => ({}) };
  const view = new mod.default();
  view.init({}, cx);
  const loops = () => spawned.filter((s) => s.opts?.owner === null);
  return { mod, view, cx, pairs: () => loops().length / 2, start() { const tab = clock.tab(); for (const s of loops().slice(-2)) s.body(tab); return tab; } };
}
/** Counts the ticks of a build's runner. */
function counted(mod) {
  const r = mod.runnerNow(), tick = r.tick;
  const at = { ticks: 0 };
  r.tick = function () { at.ticks += 1; return tick.call(this); };
  return at;
}
const click = () => setShared(OPEN, { canvas: "api", pilot: true, at: Date.now() });
const shows = () => callsOf("setShared").filter(([k, v]) => k === SHOW && v).length;
const request = (name) => files.set(`${DATA}/requests/${name}.json`, JSON.stringify({ action: "pilot", canvas: "api", text: name }));
const acts = [];
const listen = (mod, label) => { mod.runnerNow().act = async (x) => { acts.push(`${label}:${x.text}`); }; };

let a, b, newer, aTicks;

test("one build runs one pair of loops, and it says which build runs", async () => {
  a = open(older);
  aTicks = counted(older);
  listen(older, "A");
  assert.equal(shared("agent-flows.build"), undefined, "a build that starts no loop says nothing");
  a.start();
  await clock.advance(4000);
  const first = shared("agent-flows.build").id;
  assert.ok(first);
  assert.equal(older.replaced(), false);
  click();
  await clock.advance(250);
  assert.deepEqual([shared(OPEN), shows()], [null, 1]);
  request("one");
  await clock.advance(3000);
  assert.deepEqual(acts, ["A:one"]);
});

test("a newer build that loads but starts no loop leaves the older loops alone", async () => {
  newer = await import(`${PATH}?build=2`);
  b = open(newer);
  counted(newer);
  listen(newer, "B");
  const { ticks } = aTicks;
  await clock.advance(6000);
  assert.ok(aTicks.ticks > ticks);
});

test("a newer build that breaks after it asked for its loops stops nothing: Herdr ends its tasks and goes on with the older build", async () => {
  const broken = open(await import(`${PATH}?build=broken`));
  broken.start().end();
  const { ticks } = aTicks;
  await clock.advance(6000);
  assert.deepEqual([older.replaced(), aTicks.ticks > ticks], [false, true]);
});

test("once the newer build starts its loops, the older tick in progress stops, and only the newer build ticks and takes clicks", async () => {
  const list = host.fs.readdir;
  let release;
  host.fs.readdir = async (dir) => {
    const names = await list(dir);
    if (!release && dir === `${DATA}/requests`) await new Promise((ok) => { release = ok; });
    return names;
  };
  request("two");
  await clock.advance(3000);
  assert.ok(release, "the older build's tick waits with the request in its list");
  const { ticks } = aTicks;
  b.start();
  await clock.advance(500);
  assert.deepEqual([older.replaced(), newer.replaced()], [true, false]);
  release();
  await clock.advance(9000);
  assert.deepEqual(acts, ["A:one", "B:two"]);
  assert.equal(aTicks.ticks, ticks, "the older build ticks no more");
  const before = shows();
  for (let i = 0; i < 5; i += 1) {
    click();
    await older.followClick(older.runnerNow(), a.cx);
    assert.ok(shared(OPEN), "the older build leaves the click");
    await clock.advance(250);
    assert.equal(shared(OPEN), null);
  }
  assert.equal(shows(), before + 5, "each click opens its target once");
  assert.deepEqual([older.runnerNow().problems, newer.runnerNow().problems], [[], []]);
});

test("the views of the older build start no loops again, and take no click in their pass", async () => {
  const id = shared("agent-flows.build").id;
  const pairs = a.pairs();
  await a.view.pass(a.cx, 1);
  const late = open(older);
  await clock.advance(120000);
  await a.view.pass(a.cx, 2);
  assert.deepEqual([a.pairs(), late.pairs(), shared("agent-flows.build").id], [pairs, 0, id]);
});

test("when the owner of the newer build closes, its next view starts a pair, and the build stays the same", async () => {
  const id = shared("agent-flows.build").id;
  const c = open(newer);
  assert.equal(c.pairs(), 0);
  await b.view.close();
  await c.view.pass(c.cx, 1);
  assert.equal(c.pairs(), 1);
  c.start();
  await clock.advance(1000);
  click();
  await clock.advance(250);
  assert.deepEqual([shared(OPEN), shared("agent-flows.build").id], [null, id]);
});

test("a delivery of the older build sends nothing and leaves handoffs.json to the newer one", async () => {
  const third = await import(`${PATH}?build=3`);
  const d = open(third);
  const r = newer.runnerNow();
  delete r.act;
  let release;
  const got = [];
  r.onPilot = async (h, _cx, steps) => { await new Promise((ok) => { release = ok; }); steps.step(); got.push(`B:${h.text}`); return true; };
  request("three");
  await clock.advance(6000);
  assert.ok(release);
  d.start();
  third.runnerNow().onPilot = async (h) => { got.push(`C:${h.text}`); return true; };
  await clock.advance(250);
  release();
  await clock.advance(9000);
  assert.deepEqual(got, ["C:three"]);
  assert.deepEqual(JSON.parse(files.get(`${DATA}/handoffs.json`)), []);
  assert.equal(r.handoffActive.size, 0);
});

test("a request that the older build took when the newer one started goes back for the newer one", async () => {
  const fourth = await import(`${PATH}?build=4`), fifth = await import(`${PATH}?build=5`);
  const [x, y] = [open(fourth), open(fifth)];
  listen(fourth, "D");
  listen(fifth, "E");
  x.start();
  await clock.advance(4000);
  const exec = host.exec;
  let release;
  host.exec = async (bin, args, opts) => {
    if (!release && bin === "/bin/mv" && args.at(-1).endsWith("four.done")) await new Promise((ok) => { release = ok; });
    return exec(bin, args, opts);
  };
  request("four");
  await clock.advance(3000);
  assert.ok(release);
  y.start();
  await clock.advance(3000);
  release();
  await clock.advance(9000);
  assert.deepEqual(acts.slice(2), ["E:four"], "the newer build put the claimed file back and took it; the older one adds no second");
  assert.equal([...files.keys()].filter((f) => f.startsWith(`${DATA}/requests/four`)).length, 0);
  host.exec = exec;
});

test("a request that the older build owns when the newer one starts, after its load, goes back once", async () => {
  const sixth = await import(`${PATH}?build=6`), seventh = await import(`${PATH}?build=7`);
  const [x, y] = [open(sixth), open(seventh)];
  listen(sixth, "F");
  listen(seventh, "G");
  x.start();
  await clock.advance(4000);
  const exec = host.exec;
  let release;
  host.exec = async (bin, args, opts) => {
    const out = await exec(bin, args, opts);
    if (!release && bin === "/bin/mv" && args.at(-1).endsWith("five.done")) await new Promise((ok) => { release = ok; });
    return out;
  };
  request("five");
  await clock.advance(3000);
  assert.ok(release);
  y.start();
  await clock.advance(3000);
  assert.equal(seventh.runnerNow().loaded, true);
  release();
  await clock.advance(9000);
  assert.deepEqual(acts.slice(3), ["G:five"]);
  assert.equal([...files.keys()].filter((f) => f.startsWith(`${DATA}/requests/five`)).length, 0);
  host.exec = exec;
});
