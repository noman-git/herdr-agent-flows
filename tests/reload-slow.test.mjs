// A load of the saved runs that takes long but makes steps is not a stalled loop.

import { test } from "node:test";
import assert from "node:assert/strict";
import { host, reset } from "herdr";
import { runnerNow } from "../mods/agent-flows/main.js";
import { DATA, canvasView, fakeClock, loopCx, runOf, wait } from "./support/canvasview.mjs";

test("a load that takes 10 s in steps of 1 s loads with one loop and no problem line", async () => {
  reset();
  const clock = fakeClock();
  const saved = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`${DATA}/runs/${i + 1}.json`, runOf(i + 1)]));
  const { files, view, cx, loops, now, clickLoops } = await canvasView(saved);
  const read = host.readTextFile;
  const gates = [];
  host.readTextFile = (path) => (path.startsWith(`${DATA}/runs/`) ? new Promise((ok) => gates.push(ok)).then(() => read(path)) : read(path));
  loops()[0].body(loopCx);
  clickLoops()[0].body(loopCx);
  for (let tick = 1; tick <= 10; tick += 1) {
    for (let i = 0; i < 50 && !gates.length; i += 1) await wait(2);
    clock.t += 1000;
    await wait(20);
    await view.pass(cx, tick);
    gates.shift()?.();
  }
  for (let i = 0; i < 50 && !runnerNow().loaded; i += 1) await wait(2);
  assert.equal(runnerNow().loaded, true);
  assert.equal(loops().length, 1, "no second loop");
  assert.deepEqual(runnerNow().problems, []);
  host.window = () => ({ visible: true });
  await view.writeNow(view.editor.pilot);
  assert.match(files.get(now), /Run 10 \(#10\)[\s\S]*Run 1 \(#1\)/);
  reset();
});
