// The start of the runner with Herdr (startup.js): one kept window per layout, next to canvases, blocks of a layout file
// and the setting autoResume. The tests share one load of main.js, and each closes its views.

import { test } from "node:test";
import assert from "node:assert/strict";
import { callsOf, host, reset } from "herdr";
import AgentFlows from "../mods/agent-flows/main.js";
import { NOTICE, resetStartup, runnerViews } from "../mods/agent-flows/startup.js";
import { fakeHerdr } from "./support/windows.mjs";

const WINDOW = (layout) => `agent-flows.runner.${layout}`;

test("the first canvas registers one kept window with no size and shows the notice once", async () => {
  const herdr = fakeHerdr();
  await herdr.canvas();
  assert.equal(herdr.opens.length, 1);
  const { props, kind, frame, keep, key, mod, width, height } = herdr.opens[0];
  assert.deepEqual({ props, kind, frame, keep, key, mod, width, height }, { props: { runner: true }, kind: "window", frame: "none", keep: true, key: WINDOW("main"), mod: "agent-flows", width: 0, height: 0 });
  assert.deepEqual(herdr.shared(NOTICE), { layout: "main", open: true });
  await herdr.canvas();
  assert.equal(herdr.opens.length, 1, "a second canvas opens no window");
  herdr.setShared(NOTICE, { layout: "main", open: false });
  await herdr.switchTo("terminals");
  await herdr.canvas();
  assert.equal(herdr.shared(NOTICE).open, false, "the notice never comes back");
  await herdr.end();
});

test("two canvases that open at the same time register one window, and the runner loop starts once", async () => {
  const herdr = fakeHerdr();
  await Promise.all([herdr.canvas(), herdr.canvas(), herdr.canvas()]);
  assert.equal(herdr.opens.length, 1);
  assert.equal(herdr.loops, 1);
  await herdr.end();
});

test("the window that Herdr opens at its start is the only one, and a canvas that opens later leaves it", async () => {
  const herdr = fakeHerdr({ kept: { main: [WINDOW("main")] } });
  await herdr.start();
  assert.equal(herdr.loops, 1, "the runner starts with no canvas");
  await herdr.canvas();
  assert.deepEqual([herdr.opens.length, herdr.loops], [0, 1]);
  await herdr.end();
});

test("a layout switch gives the new layout its own window, and a switch back opens no second one", async () => {
  const herdr = fakeHerdr();
  await herdr.canvas();
  await herdr.switchTo("terminals");
  assert.deepEqual(herdr.opens.map((x) => x.key), [WINDOW("main"), WINDOW("terminals")]);
  await herdr.switchTo("main");
  await herdr.switchTo("terminals");
  assert.equal(herdr.opens.length, 2);
  assert.deepEqual([...runnerViews.values()], ["terminals"]);
  assert.equal(herdr.loops, 1, "the canvas that stays open keeps the runner loop");
  await herdr.end();
});

test("a layout with a runner block gets no window, and a window beside a new block closes", async () => {
  const herdr = fakeHerdr({ blocks: { personal: "agent-flows", other: "flows-two" } });
  await herdr.canvas();
  await herdr.switchTo("personal");
  assert.deepEqual(herdr.opens.map((x) => x.key), [WINDOW("main")]);
  await herdr.switchTo("other");
  assert.deepEqual(herdr.opens.map((x) => x.key), [WINDOW("main"), WINDOW("other")], "the block of a renamed copy is not this copy's");
  await herdr.switchTo("main");
  herdr.blocks.main = "agent-flows";
  await herdr.wait();
  assert.deepEqual(herdr.closes, [WINDOW("main")]);
  await herdr.end();
});

test("when Herdr opens no window, the next canvas tries again and the runner goes on", async () => {
  const herdr = fakeHerdr();
  herdr.fails = true;
  await herdr.canvas();
  assert.deepEqual([herdr.opens.length, herdr.loops, herdr.shared(NOTICE)], [0, 1, undefined]);
  herdr.fails = false;
  await herdr.canvas();
  assert.deepEqual([herdr.opens.length, herdr.loops], [1, 1]);
  await herdr.end();
});

test("autoResume false opens no window and closes an open one and the notice, and true registers again with the next canvas", async () => {
  const herdr = fakeHerdr();
  await herdr.canvas();
  herdr.config = { autoResume: false };
  await herdr.wait();
  assert.deepEqual([herdr.closes, herdr.shared(NOTICE).open], [[WINDOW("main")], false]);
  await herdr.canvas();
  await herdr.switchTo("terminals");
  assert.equal(herdr.opens.length, 1);
  herdr.config = {};
  await herdr.canvas();
  assert.deepEqual(herdr.opens.map((x) => x.key), [WINDOW("main"), WINDOW("terminals")]);
  await herdr.end();
});

test("in herdr-app check, a runner view and a canvas register nothing", () => {
  reset();
  resetStartup();
  host.checking = () => true;
  for (const p of [{ runner: true }, { canvas: "api" }]) {
    host.props = () => p;
    new AgentFlows().init({}, { spawn() {}, notify() {}, sleep: async () => {}, focus_handle: () => ({}) });
  }
  assert.deepEqual([runnerViews.size, callsOf("openOverlay").length], [0, 0]);
  reset();
});
