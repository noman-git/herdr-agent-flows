// A sleep of the Mac moves the wall clock on while the app's timers stop: that is no stall of the runner's loop.

import { test } from "node:test";
import assert from "node:assert/strict";
import { reset } from "herdr";
import { runnerNow } from "../mods/agent-flows/main.js";
import { DATA, canvasView, fakeClock, loopCx, runOf, wait } from "./support/canvasview.mjs";

test("a jump of the clock with no passes between starts no second loop and adds no problem line", async () => {
  reset();
  const clock = fakeClock();
  const { view, cx, loops, clickLoops } = await canvasView({ [`${DATA}/runs/5.json`]: runOf(5) });
  loops()[0].body(loopCx);
  clickLoops()[0].body(loopCx);
  for (let i = 0; i < 50 && !runnerNow().loaded; i += 1) await wait(2);
  assert.equal(runnerNow().loaded, true);
  for (let tick = 1; tick <= 3; tick += 1) {
    clock.t += 1000;
    await wait(20);
    await view.pass(cx, tick);
  }
  clock.t += 8 * 3600 * 1000;
  await view.pass(cx, 4);
  clock.t += 1000;
  await view.pass(cx, 5);
  assert.equal(loops().length, 1, "no second loop after the sleep");
  assert.equal(clickLoops().length, 1, "no second click loop after the sleep");
  assert.deepEqual(runnerNow().problems, []);
  reset();
});
