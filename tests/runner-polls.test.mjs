// When a view starts the runner's loops again because the click loop missed its polls, and when it leaves them alone.
// The tests share one runner and run in order.

import { test } from "node:test";
import assert from "node:assert/strict";
import { host, setShared, shared } from "herdr";
import { runnerNow } from "../mods/agent-flows/main.js";
import { OPEN } from "../mods/agent-flows/notices.js";
import { DATA, canvasView, holdFirst, openView, steppedClock } from "./support/canvasview.mjs";

const clock = steppedClock();
await canvasView({ [`${DATA}/requests/.keep`]: "" });
const opened = openView();
const runner = runnerNow();
const pairs = () => [opened.loops().length, opened.clickLoops().length];
const tab = clock.tab();

async function passes(n) {
  for (let i = 1; i <= n; i += 1) {
    await clock.advance(1000);
    await opened.view.pass(opened.cx, i);
  }
}

test("a click loop that misses its polls for 3 s, with no close(), gets one new pair and no problem line", async () => {
  assert.deepEqual(pairs(), [0, 0], "the first view started the loops, and they never ran");
  await passes(2);
  assert.deepEqual(pairs(), [0, 0]);
  await passes(1);
  assert.deepEqual(pairs(), [1, 1]);
  opened.loops()[0].body(tab);
  opened.clickLoops()[0].body(tab);
  await passes(10);
  assert.deepEqual(pairs(), [1, 1]);
  assert.equal(runner.loaded, true);
  assert.deepEqual(runner.problems, []);
});

test("a click that takes 20 s to open, while ticks go on, starts nothing", async () => {
  const toasts = [];
  runner.toast = (text) => toasts.push(text);
  const held = holdFirst(host, "readTextFile", `${DATA}/workflows/gone.json`);
  setShared(OPEN, { canvas: "gone", at: clock.t });
  const ticks = runner.ticks;
  await passes(20);
  assert.equal(held.waits, true, "the click loop waits in the click");
  assert.equal(shared(OPEN), null);
  assert.ok(runner.ticks >= ticks + 5);
  assert.deepEqual(pairs(), [1, 1]);
  held.release();
  await passes(5);
  assert.equal(toasts.length, 1);
  assert.deepEqual(pairs(), [1, 1]);
  assert.deepEqual(runner.problems, []);
});

test("a sleep of 8 hours starts nothing", async () => {
  clock.pause(8 * 3600 * 1000);
  await opened.view.pass(opened.cx, 1);
  await passes(5);
  assert.deepEqual(pairs(), [1, 1]);
  assert.deepEqual(runner.problems, []);
});

test("a tick that never settles, while the click loop polls, starts nothing and ends at its limit of 60 s", async () => {
  const held = holdFirst(host.fs, "readdir", `${DATA}/requests`);
  for (let i = 0; i < 6 && !held.waits; i += 1) await passes(1);
  assert.equal(held.waits, true);
  const ticks = runner.ticks;
  await passes(55);
  assert.equal(runner.ticks, ticks);
  assert.deepEqual(runner.problems, []);
  await passes(15);
  assert.ok(runner.ticks > ticks, "the next ticks run");
  assert.deepEqual(runner.problems, [`tick ${ticks} took more than 60 s while reading the requests; the next one runs`]);
  assert.deepEqual(pairs(), [1, 1]);
  tab.end();
});
