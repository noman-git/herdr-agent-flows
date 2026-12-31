// The loop of passes of a view of an older build, once a newer build of the mod starts its loops. The view's tasks can
// outlive the view and the reload. Each import of main.js with its own query is a build with its own state.

import { test } from "node:test";
import assert from "node:assert/strict";
import { callsOf, host, reset } from "herdr";
import * as older from "../mods/agent-flows/main.js";
import { fakeFiles } from "./support/fs.mjs";
import { states } from "gpui-base";
import { walk } from "gpui-kit";
import { DATA, canvas, openView, runOf, steppedClock } from "./support/canvasview.mjs";

const PILOT = `${DATA}/pilot/api`;

/** A view of build `mod` whose own tasks and runner loops run; `passes` counts the passes that began, `sleeps` the sleeps of all its tasks. */
function start(mod, clock) {
  const opened = openView({ canvas: "api" }, mod.default);
  const { view } = opened, { pass } = view;
  const at = Object.assign(opened, { passes: 0, sleeps: 0 });
  view.pass = (...a) => { at.passes += 1; return pass.apply(view, a); };
  const { sleep } = clock.tab();
  const tab = { sleep: (ms) => { at.sleeps += 1; return sleep(ms); } };
  opened.run(tab);
  for (const s of [...opened.loops(), ...opened.clickLoops()]) s.body(tab);
  return at;
}

test("a newer build starts its loops: the older build's view passes no more, starts nothing again, and only the newer one posts the pilot's alert", async () => {
  reset();
  const clock = steppedClock();
  fakeFiles({ [`${DATA}/workflows/api.json`]: JSON.stringify(canvas), [`${DATA}/requests/.keep`]: "", [`${DATA}/runs/.keep`]: "", [`${PILOT}/session.json`]: JSON.stringify({ runtime: "claude" }) });
  let state = "working";
  host.spaces = () => [{ id: "s1", name: "api", active: true, folder: "/w/acme-api", tabs: [{ id: "tb1", name: "API", active: true }] }];
  host.terminals = () => [{ name: "agent-flows-pilot-api", address: "t9", state: "live", foreground: { argv: ["claude"] }, status: { state, msg: state === "blocked" ? "May I run npm test?" : "" } }];
  const alerts = () => callsOf("notify").filter(([n]) => /waits for you/.test(n.title)).length;

  const a = start(older, clock);
  await clock.advance(5000);
  assert.ok(a.passes >= 4);
  const b = start(await import("../mods/agent-flows/main.js?build=view2"), clock);
  await clock.advance(3000);
  assert.equal(older.replaced(), true);
  const { passes } = a, tasks = () => [a.started("runLoop"), a.started("watchRunner")], before = tasks(), bPasses = b.passes;
  const polls = a.view.editor.pilot.polls;
  let ran = 0;
  const { run } = polls;
  polls.run = (...x) => { ran += 1; return run.apply(polls, x); };

  state = "blocked";
  await clock.advance(5000);
  assert.equal(alerts(), 1);
  const { sleeps } = a;
  for (let i = 0; i < 10; i += 1) {
    a.view.render(a.cx);
    await clock.advance(1000);
  }
  assert.deepEqual([a.passes, tasks(), ran, alerts()], [passes, before, 0, 1]);
  assert.equal(a.sleeps, sleeps, "no task of the older build waits for its next turn");
  assert.equal(a.view.loop.ended, true);
  assert.ok(b.passes >= bPasses + 14, "the newer build's view goes on");
  assert.equal(b.started("runLoop"), 1);
  assert.deepEqual(older.runnerNow().problems, []);
});

test("a canvas keeps its reply field when the tab in front closes after a reload, though that tab's call woke the canvas's pass", async () => {
  reset();
  const clock = steppedClock(), run = JSON.parse(runOf(14));
  Object.assign(run, { status: "needs" });
  Object.assign(run.nodes.builder, { state: "needs", reply: { id: "1:1:1", text: "Is 100 requests per minute right?", asks: true } });
  fakeFiles({ [`${DATA}/workflows/api.json`]: JSON.stringify(canvas), [`${DATA}/requests/.keep`]: "", [`${DATA}/runs/14.json`]: JSON.stringify(run) });
  const build = await import("../mods/agent-flows/main.js?build=owner");

  states.running = "back";
  const back = start(build, clock);
  states.running = "front";
  const front = start(build, clock);
  await clock.advance(4000);
  const field = back.view.editor.replies.get("14/builder");
  assert.ok(field && front.view.editor.replies.get("14/builder"), "each canvas has its reply field");

  states.running = "front";
  await front.view.close();
  clock.close("front");
  assert.equal(back.view.editor.replies.get("14/builder").released, false, "the field of the canvas that stays is its own");
  states.running = "back";
  back.view.editor.openFlows = new Set(["request"]);
  const drawn = walk(back.view.render(back.cx));
  assert.ok(drawn.some((e) => e.kind === "input" && e.args[0] === field), "the card still shows the same field");

  field.release();
  states.running = "front";
  assert.doesNotThrow(() => back.view.render(back.cx), "a field that Herdr released stops no draw");
  await clock.advance(2000);
  const next = back.view.editor.replies.get("14/builder");
  assert.deepEqual([next === field, next.released, next.owner], [false, false, "back"], "the view makes the field again as its own");
  states.running = undefined;
});
