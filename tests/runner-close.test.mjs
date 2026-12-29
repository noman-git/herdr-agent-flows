// The runner's loops after the tab of the view that started them closes: a pass of a view that is still open starts
// both again, and no work is lost or done twice. The tests share one runner and run in order.

import { test } from "node:test";
import assert from "node:assert/strict";
import { host } from "herdr";
import { runnerNow } from "../mods/agent-flows/main.js";
import { DATA, canvasView, holdFirst, openView, steppedClock } from "./support/canvasview.mjs";

const clock = steppedClock();
const { files, ...first } = await canvasView({ [`${DATA}/requests/.keep`]: "" });
const second = openView();
const runner = runnerNow();
const acts = [];
runner.act = async (x) => { acts.push(x.text); };
const request = (text) => files.set(`${DATA}/requests/${text}.json`, JSON.stringify({ action: "pilot", canvas: "api", text }));
const pairs = (opened) => [opened.loops().length, opened.clickLoops().length];

/** Runs the newest pair of loops that `opened` started, in a tab of its own. */
function start(opened) {
  const tab = clock.tab();
  opened.loops().at(-1).body(tab);
  opened.clickLoops().at(-1).body(tab);
  return tab;
}

async function passes(opened, n) {
  for (let i = 1; i <= n; i += 1) {
    await clock.advance(1000);
    await opened.view.pass(opened.cx, i);
  }
}

let tab;

test("the first view starts one pair of loops, and closing another view starts none", async () => {
  assert.deepEqual([pairs(first), pairs(second)], [[1, 1], [0, 0]]);
  tab = start(first);
  const other = openView({});
  await passes(first, 2);
  assert.equal(runner.loaded, true);
  await other.view.close();
  await passes(first, 4);
  await passes(second, 1);
  assert.deepEqual([pairs(first), pairs(second), pairs(other)], [[1, 1], [0, 0], [0, 0]]);
});

test("the owner closes during a tick: the next pass starts both loops, a request is taken once, and queued work runs once", async () => {
  const held = holdFirst(host.fs, "readdir", `${DATA}/requests`);
  request("one");
  for (let i = 0; i < 6 && !held.waits; i += 1) await passes(second, 1);
  assert.equal(held.waits, true, "a tick waits in its list of the requests");
  const done = [];
  runner.serial(async () => done.push("queued"));
  await first.view.close();
  tab.end();
  await first.view.pass(first.cx, 9);
  assert.deepEqual(pairs(first), [1, 1], "a last pass of the closed view starts nothing");
  const closed = clock.t;
  await passes(second, 1);
  assert.deepEqual(pairs(second), [1, 1]);
  tab = start(second);
  await clock.advance(250);
  assert.ok(clock.t - closed <= 2000);
  assert.deepEqual([acts, done], [["one"], ["queued"]]);
  held.release();
  await passes(second, 8);
  assert.deepEqual([acts, done], [["one"], ["queued"]], "the old tick did nothing more");
  assert.deepEqual(pairs(second), [1, 1]);
  assert.deepEqual(runner.problems, []);
});

test("the owner closes between ticks, and again while a tick waits: work in the queue keeps its place before the new tick", async () => {
  const third = openView();
  let release;
  await clock.advance(200);
  assert.equal(runner.current, null, "no tick runs");
  runner.serial(() => new Promise((ok) => { release = ok; })).then(() => acts.push("queued"));
  await clock.advance(0);
  request("two");
  await second.view.close();
  tab.end();
  await passes(third, 1);
  assert.deepEqual(pairs(third), [1, 1]);
  tab = start(third);
  await passes(third, 2);
  assert.deepEqual(acts, ["one"], "the new tick waits for the work before it");
  const fourth = openView();
  await third.view.close();
  tab.end();
  await passes(fourth, 1);
  assert.deepEqual(pairs(fourth), [1, 1]);
  tab = start(fourth);
  await passes(fourth, 2);
  assert.deepEqual(acts, ["one"], "the tick of the next pair waits too");
  release();
  await passes(fourth, 1);
  assert.deepEqual(acts, ["one", "queued", "two"]);
  await fourth.view.close();
});

test("the owner closes while the other view's pass never returns: that view's own check starts one pair", async () => {
  const [owner, other] = [openView(), openView()];
  assert.deepEqual([pairs(owner), pairs(other)], [[1, 1], [0, 0]]);
  tab.end();
  tab = start(owner);
  const timer = clock.tab();
  other.view.watchRunner({ ...other.cx, sleep: timer.sleep });
  await clock.advance(5000);
  assert.deepEqual(pairs(other), [0, 0]);
  await owner.view.close();
  tab.end();
  await clock.advance(1000);
  assert.deepEqual(pairs(other), [1, 1]);
  tab = start(other);
  await clock.advance(5000);
  assert.deepEqual(pairs(other), [1, 1]);
  assert.deepEqual(runner.problems, []);
  await other.view.close();
});

test("every view closes: the next view that opens starts one pair, with no problem line", async () => {
  tab.end();
  await clock.advance(120 * 1000);
  const last = openView();
  assert.deepEqual(pairs(last), [1, 1]);
  const lastTab = start(last);
  request("three");
  await passes(last, 4);
  assert.equal(acts.at(-1), "three");
  assert.deepEqual(pairs(last), [1, 1]);
  assert.deepEqual(runner.problems, []);
  lastTab.end();
});
