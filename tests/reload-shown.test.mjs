// A canvas view that Herdr builds again after a mod reload shows the pilot's waiting send on its first shown pass after
// the runner reads the saved runs: in the canvas's tab, in a second tab of the same canvas, and after a pass while the
// window was hidden.

import { test } from "node:test";
import assert from "node:assert/strict";
import { host, reset } from "herdr";
import { DATA, canvasView, loopCx, wait } from "./support/canvasview.mjs";
import { runnerNow } from "../mods/agent-flows/main.js";

const status = JSON.stringify({ turn: 3, state: "done", workflow: "", steps: [], sends: [{ request: "request", text: "Add a rate limit to the Acme API gateway." }], drafts: [] });
const pilot = { [`${DATA}/pilot/api/status.json`]: status };

/** Runs the runner's loop that the view started, once, until the runner has read the saved runs. */
async function loadRuns(loops) {
  if (runnerNow().loaded) return;
  loops()[0].body(loopCx);
  for (let i = 0; i < 50 && !runnerNow().loaded; i += 1) await wait(2);
  assert.equal(runnerNow().loaded, true);
}

/** Herdr's space api with `tabs` `{id, name, active}`, each with one pane: the canvas's tabs an agent-flows pane. */
function open(tabs, { visible = true, spaceActive = true } = {}) {
  host.spaces = () => [{ id: "s1", name: "api", active: spaceActive, folder: "/w/acme-api", tabs }];
  host.panes = () => tabs.map((t, i) => ({ pane: `p${i}`, tab: t.id, ...(t.name === "API" ? { mod: "agent-flows", terminal: null } : { terminal: `t${i}` }) }));
  host.window = () => ({ visible });
}

test("a new view of a canvas with a waiting send shows its card on its first shown pass after the runner reads the runs", async () => {
  reset();
  const { view, cx, loops } = await canvasView(pilot);
  open([{ id: "tb1", name: "zsh", active: false }, { id: "tb2", name: "API", active: true }]);
  assert.equal(view.shown(), true);
  await view.pass(cx, 1);
  const pv = view.editor.pilot;
  assert.equal(pv.phase, "idle", "no card while the runner reads the saved runs");
  assert.equal(pv.error, "");
  await loadRuns(loops);
  await view.pass(cx, 2);
  assert.equal(pv.phase, "route");
  assert.equal(pv.routes.length, 1);
  assert.equal(pv.routes[0].text, "Add a rate limit to the Acme API gateway.");
  reset();
});

test("a view in the second of two tabs of the canvas counts as shown while that tab shows", async () => {
  reset();
  const { view, cx, loops } = await canvasView(pilot);
  await loadRuns(loops);
  open([{ id: "tb1", name: "API", active: false }, { id: "tb2", name: "API", active: true }]);
  assert.equal(view.shown(), true, "the first tab of the canvas does not show, the second does");
  await view.pass(cx, 1);
  assert.equal(view.editor.pilot.phase, "route");
  open([{ id: "tb1", name: "API", active: false }, { id: "tb2", name: "API", active: false }, { id: "tb3", name: "zsh", active: true }]);
  assert.equal(view.shown(), false, "no tab of the canvas shows");
  open([{ id: "tb1", name: "API", active: false }, { id: "tb2", name: "API", active: true }], { spaceActive: false });
  assert.equal(view.shown(), false, "the canvas's space does not show");
  reset();
});

test("a view whose first passes are hidden shows the card on the first pass after the window shows", async () => {
  reset();
  const { view, cx, loops } = await canvasView(pilot);
  await loadRuns(loops);
  open([{ id: "tb1", name: "API", active: true }], { visible: false });
  await view.pass(cx, 1);
  await view.pass(cx, 2);
  const pv = view.editor.pilot;
  assert.equal(pv.phase, "idle", "a hidden view does not read the pilot's status");
  assert.ok(!pv.pendingChecked);
  open([{ id: "tb1", name: "API", active: true }]);
  await view.pass(cx, 3);
  assert.equal(pv.phase, "route");
  assert.equal(pv.routes.length, 1);
  reset();
});
