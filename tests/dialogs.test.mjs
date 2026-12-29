import { test } from "node:test";
import assert from "node:assert/strict";
import { callsOf, host, reset, shared, theme } from "herdr";
import { findId, walk } from "gpui-kit";
import { readFileSync } from "node:fs";
import { parse } from "../mods/agent-flows/flow.js";
import { apply, newRun } from "../mods/agent-flows/run.js";
import { DIALOG_CLOSED } from "../mods/agent-flows/dialogs.js";
import { Settings, openSettings } from "../mods/agent-flows/settings.js";
import { NodeDialog, openNodeDialog } from "../mods/agent-flows/nodedialog.js";
import { ChatHead, openChat } from "../mods/agent-flows/chatdialog.js";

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

const has = (el, ...call) => el.calls.some((c) => JSON.stringify(c) === JSON.stringify(call));
const scrolls = (root) => walk(root).filter((e) => has(e, "overflow_y_scroll")).map((e) => e.$id);
const sizes = () => callsOf("openOverlay").map(([{ width, height }]) => [width, height]);

test("the settings views and the node dialog take 80% of the window height, and their header and buttons do not shrink", () => {
  reset();
  for (const kind of ["node", "wire", "pilot", "canvas"]) openSettings({ kind, canvas: "api", id: kind, values: {} });
  openNodeDialog({ run: "14", node: "ok", canvas: "api", runsDir: "/d/runs" });
  assert.deepEqual(sizes(), [[760, 0.8], [680, 0.8], [680, 0.8], [680, 0.8], [760, 0.8]]);
  const [head, body, foot] = settings().render(theme()).kids;
  assert.ok(has(head, "flex_none") && has(foot, "flex_none"));
  assert.ok(findId(head, "settings-close") && findId(foot, "set-save"));
  assert.ok(body.$id === "settings-body" && has(body, "overflow_y_scroll"));
  reset();
});

test("the Approval's dialog scrolls only its text: the header and Approve stay beside it", () => {
  reset();
  const flow = parse(readFileSync(new URL("../mods/agent-flows/examples/full-feature.json", import.meta.url), "utf8")).flow;
  const run = newRun({ id: "14", number: 14, flow, repo: "/src/acme-api", text: "Add burst limits.", worktree: "/wt/af-14", branch: "af/full-feature-14", space: "api", now: 0 });
  Object.assign(run.nodes.ok, { state: "waiting", round: 1 });
  const d = new NodeDialog({ run: "14", node: "ok", canvas: "api", runsDir: "/d/runs" }, "o1");
  d.init(cx);
  d.run = run;
  const root = d.render(theme());
  assert.deepEqual(root.kids.map((e) => e.$id), ["node-dialog-head", "node-dialog-body", "node-dialog-foot"]);
  assert.deepEqual(scrolls(root), ["node-dialog-body"]);
  for (const id of ["node-dialog-head", "node-dialog-foot"]) assert.ok(has(findId(root, id), "flex_none"), id);
  assert.ok(findId(findId(root, "node-dialog-foot"), "node-approve"));
  reset();
});

test("a chat that cannot open takes half of the window height: its text and note scroll, and its buttons stay below them", async () => {
  reset();
  const spec = { title: "Builder", runtime: "claude", canvas: "api", run: "14", number: 14, node: "builder", worktree: "/wt/af-14", branch: "af/full-feature-14", ended: 0 };
  for (const [more, action] of [[{ gone: "session" }, "chat-gone-continue"], [{ gone: "worktree", where: "folder" }, null], [{ gone: "worktree", where: "worktree" }, "chat-gone-reopen"]]) {
    await openChat({ ...spec, ...more }, cx);
    const h = new ChatHead({ ...spec, ...more }, "o1");
    h.init(cx);
    const root = h.render(theme()), body = findId(root, "chat-gone"), actions = findId(root, "chat-gone-actions");
    assert.deepEqual(root.kids.map((e) => e.$id), ["chat-head", "chat-gone", "chat-gone-actions"]);
    assert.deepEqual(scrolls(root), ["chat-gone"]);
    assert.ok(has(body, "flex_1") && has(body, "min_h", 0));
    for (const row of body.kids) assert.ok(has(row, "flex_none"), "each row keeps its height");
    assert.equal(body.kids.at(-1).$id === "chat-gone-note", more.gone === "session", "the note is the last row of a missing session");
    assert.ok(has(actions, "flex_none") && findId(actions, "chat-gone-close"));
    if (action) assert.ok(findId(actions, action), action);
    h.release();
  }
  assert.deepEqual(sizes(), [[640, 0.5], [640, 0.5], [640, 0.5]]);
  reset();
});
