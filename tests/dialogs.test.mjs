import { test } from "node:test";
import assert from "node:assert/strict";
import { host, reset, shared, theme } from "herdr";
import { findId } from "gpui-kit";
import { readFileSync } from "node:fs";
import { parse } from "../mods/agent-flows/flow.js";
import { apply, newRun } from "../mods/agent-flows/run.js";
import { DIALOG_CLOSED } from "../mods/agent-flows/dialogs.js";
import { Settings } from "../mods/agent-flows/settings.js";
import { NodeDialog } from "../mods/agent-flows/nodedialog.js";
import { ChatHead } from "../mods/agent-flows/chatdialog.js";

const cx = { spawn() {}, notify() {}, stop_propagation() {} };
/** Presses the element `id` of `root`, as a click or a mouse press. */
const press = (root, id) => {
  const el = findId(root, id);
  assert.ok(el, id);
  (el.handlers.on_click ?? el.handlers.on_mouse_down)({}, cx);
};

/** The Approval's settings of canvas "api", with one output wire, so the dialog has a wire gear. */
function settings() {
  reset();
  host.knownAgents = () => [];
  const d = new Settings({ kind: "node", canvas: "api", id: "ok", badge: "OK", token: "tok-1", values: { title: "", waits: {} }, inputs: [], outputs: [{ id: "w4", name: "approved", toTitle: "Builder", when: "" }] }, "o1");
  d.init(cx);
  return d;
}

/** What the dialog's release() wrote, and a second release() that writes nothing new. */
function released(d) {
  d.release();
  const first = shared(DIALOG_CLOSED);
  d.release();
  assert.equal(shared(DIALOG_CLOSED), first, "a dialog's close is written once");
  return first;
}

test("a settings dialog that closes in any way tells its canvas tab, with a new token each time; the wire gear opens another dialog", () => {
  const tokens = new Set();
  for (const [how, next] of [["set-cancel", false], ["settings-close", false], ["set-save", false], ["wire-gear-w4", true], [null, false]]) {
    const d = settings();
    if (how) press(d.render(theme()), how);
    const closed = released(d);
    assert.equal(closed.canvas, "api", how);
    assert.equal(closed.next, next, how);
    assert.ok(closed.at > 0);
    tokens.add(closed.token);
  }
  assert.equal(tokens.size, 5, "Escape and a close Herdr makes with no click (null) count too");
  reset();
});

test("the node dialog tells its canvas tab when it closes; its Chat and Switch agent open another dialog next", async () => {
  reset();
  const flow = parse(readFileSync(new URL("../mods/agent-flows/examples/full-feature.json", import.meta.url), "utf8")).flow;
  const start = newRun({ id: "14", number: 14, flow, repo: "/src/acme-api", text: "Add burst limits.", worktree: "/wt/af-14", branch: "af/full-feature-14", space: "api", now: 0 });
  const events = [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, { type: "status", node: "planner", status: "working" }, { type: "status", node: "planner", status: "done" }, { type: "report", node: "planner", report: { plan: ".plans/limits.md" } }];
  const run = events.reduce((r, e) => apply(r, e, 1).run, start);
  const make = (node = "ok") => {
    const d = new NodeDialog({ run: "14", node, canvas: "api", runsDir: "/d/runs" }, "o1");
    d.init(cx);
    d.run = run;
    return d;
  };
  let d = make();
  press(d.render(theme()), "node-dialog-close");
  const a = released(d);
  assert.deepEqual([a.canvas, a.next], ["api", false]);
  d = make();
  press(d.render(theme()), "node-chat");
  const b = released(d);
  assert.deepEqual([b.canvas, b.next], ["api", true]);
  assert.notEqual(a.token, b.token);
  d = make("planner");
  press(d.render(theme()), "node-switch");
  const c = released(d);
  assert.deepEqual([c.canvas, c.next], ["api", true]);
  assert.notEqual(b.token, c.token);
  reset();
});

test("a chat dialog tells its canvas tab when it closes; the pilot's gear opens the pilot's settings next", () => {
  reset();
  host.terminals = () => [];
  const spec = { terminal: "t1", title: "Pilot", runtime: "claude", pilot: true, canvas: "api" };
  let h = new ChatHead(spec, "o1");
  press(h.render(theme()), "chat-close");
  const a = released(h);
  assert.deepEqual([a.canvas, a.next], ["api", false]);
  h = new ChatHead(spec, "o2");
  press(h.render(theme()), "chat-pilot-gear");
  const b = released(h);
  assert.deepEqual([b.canvas, b.next], ["api", true]);
  h = new ChatHead({ ...spec, pilot: false, title: "Builder", run: "14", node: "builder" }, "o3");
  const c = released(h);
  assert.deepEqual([c.canvas, c.next], ["api", false], "a click beside it, or its terminal's end");
  reset();
});

test("the pilot's chat says at its close which terminal it showed and until when, only in a visible window; a run's chat does not", () => {
  const spec = { terminal: "t9", title: "Pilot", canvas: "api" };
  for (const [visible, pilot, want] of [[true, true, "t9"], [false, true, "t9"], [true, false, undefined]]) {
    reset();
    host.window = () => ({ visible });
    const c = released(new ChatHead({ ...spec, pilot }, "o9"));
    assert.equal(c.pilot, want);
    assert.equal(c.shown, visible && pilot ? c.at : undefined, "a hidden window showed nothing");
  }
  reset();
});
