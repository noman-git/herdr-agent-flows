import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { callsOf, host, reset, setShared, shared } from "herdr";
import { CLICK_MS, OPEN, SHOW, clickAction, clicked, openClick, showPanes, tabPath } from "../mods/agent-flows/notices.js";
import { fakeFiles } from "./support/fs.mjs";

const DIR = "/d/workflows";
const quick = JSON.parse(readFileSync(new URL("../mods/agent-flows/examples/quick-fix.json", import.meta.url), "utf8"));
const canvas = { ...quick, name: "Billing", folder: "/w/acme-billing", space: { name: "billing", id: "s2" } };
const block = (id, content) => ({ id, type: "block", content });
const cockpit = (more = {}) => ({ id: "root", type: "row", children: [
  { id: "sidebar", type: "column", children: [block("cockpit-sidebar", { mod: "cockpit" })] },
  { id: "center", type: "stack", children: [
    block("home", { mod: "cockpit" }),
    { id: "work", type: "row", ...more, children: [{ id: "view", type: "stack", children: [block("main", { tab: "active" }), block("agent-term", { agent: "focused" })] }] },
    block("workflows", { mod: "agent-flows" }),
  ] },
] });
const chat = { id: "root", type: "row", children: [{ id: "screen", type: "stack", children: [
  { id: "work", type: "row", children: [
    { id: "view", type: "stack", children: [block("chat", { mod: "cockpit" }), block("tab", { tab: "active" })] },
    { id: "panel-body", type: "stack", children: [block("browser", { tab: "active" })] },
  ] },
  block("home", { mod: "cockpit" }),
] }] };
const plain = { id: "root", type: "row", children: [block("tabs", { mod: "tabs" }), block("main", { tab: "active" })] };

const cx = { sleep: async () => {} };
const tab = (id, name) => ({ id, name, active: false });
/** The canvas in space s2 with `tabs`, behind another space that is in front, and the canvas's file. */
function world(tabs, { panes = [], file = canvas } = {}) {
  reset();
  fakeFiles(file ? { [`${DIR}/billing.json`]: JSON.stringify(file) } : {});
  host.spaces = () => [
    { id: "s1", name: "web", folder: "/w/acme-web", machine: null, active: true, tabs: [tab("t1", "zsh")] },
    { id: "s2", name: "billing", folder: "/w/acme-billing", machine: null, active: false, tabs },
  ];
  host.panes = () => panes;
  host.layout = () => plain;
}
const runs = new Map([["12", { id: "12", canvas: "billing" }], ["13", { id: "13", canvas: "billing" }], ["20", { id: "20", canvas: "other" }]]);
const commands = () => callsOf("run");

test("the path to the tab's panes has each stack over them and each hidden node, from the top", () => {
  assert.deepEqual(tabPath(cockpit()), [{ stack: "center", child: "work" }, { stack: "view", child: "main" }]);
  assert.deepEqual(tabPath(cockpit({ hidden: true })), [{ stack: "center", child: "work" }, { show: "work" }, { stack: "view", child: "main" }]);
  assert.deepEqual(tabPath(chat), [{ stack: "screen", child: "work" }, { stack: "view", child: "tab" }]);
  assert.deepEqual(tabPath(plain), []);
  assert.equal(tabPath({ id: "root", type: "row", children: [block("home", { mod: "home" })] }), null);
  assert.equal(tabPath(null), null);
});

test("showing the panes leaves the home screen and the agent view of another mod, and tells the mod `cockpit`; a layout with no stack gets no command", () => {
  reset();
  setShared("cockpit.app", "home");
  setShared("cockpit.view", "agent");
  showPanes(cockpit());
  assert.deepEqual(commands(), [["layout.select", { stack: "center", child: "work" }], ["layout.select", { stack: "view", child: "main" }]]);
  assert.equal(shared("cockpit.app"), "work");
  assert.equal(shared("cockpit.view"), "main");
  reset();
  showPanes(chat);
  assert.equal(shared("cockpit.app"), "tab");
  assert.equal(shared("cockpit.view"), undefined);
  reset();
  showPanes(plain);
  assert.deepEqual(commands(), []);
  assert.equal(shared("cockpit.app"), undefined);
  reset();
});

test("a click in another space opens the canvas's own tab and asks it to show the run's node", async () => {
  world([tab("t2", "Billing"), tab("t3", "Billing")], { panes: [{ pane: "p2", tab: "t2", terminal: "x1" }, { pane: "p3", tab: "t3", mod: "agent-flows", terminal: null }] });
  setShared(OPEN, { canvas: "billing", run: "12", node: "builder", at: Date.now() });
  await openClick(clicked(), DIR, runs, cx);
  assert.deepEqual(commands(), [["space.select", { id: "s2" }], ["tab.select", { id: "t3" }]], "the tab that draws the canvas, not a terminal tab with its name");
  const { at, ...want } = shared(SHOW);
  assert.deepEqual(want, { canvas: "billing", notice: true, run: "12", node: "builder" });
  assert.ok(Date.now() - at < 1000);
  assert.equal(clicked(), null, "one click opens once");
  reset();
});

test("a click opens a tab that was closed after the notification, in the canvas's space", async () => {
  world([tab("t1b", "zsh")]);
  await openClick({ canvas: "billing", pilot: true, at: Date.now() }, DIR, runs, cx);
  assert.deepEqual(commands(), [["space.select", { id: "s2" }], ["tab.new", { space: "s2", name: "Billing", mod: "agent-flows", props: { canvas: "billing" } }]]);
  const { at, ...want } = shared(SHOW);
  assert.deepEqual(want, { canvas: "billing", notice: true, pilot: true });
  assert.ok(at);
  reset();
});

test("of 2 spaces with one name, a click opens the one the canvas file names by id", async () => {
  world([tab("t2", "Billing")], { panes: [{ pane: "p2", tab: "t2", mod: "agent-flows", terminal: null }] });
  const both = host.spaces();
  host.spaces = () => [{ ...both[0], name: "billing", tabs: [tab("t9", "Billing")] }, both[1]];
  await openClick({ canvas: "billing", run: "13", node: "builder", at: Date.now() }, DIR, runs, cx);
  assert.deepEqual(commands(), [["space.select", { id: "s2" }], ["tab.select", { id: "t2" }]]);
  reset();
});

test("a click on a canvas that was deleted changes nothing in front and says so", async () => {
  world([tab("t2", "Billing")], { file: null });
  await assert.rejects(openClick({ canvas: "billing", run: "12", at: Date.now() }, DIR, runs, cx), /canvas was deleted/);
  assert.deepEqual(commands(), []);
  assert.equal(shared(SHOW), undefined);
  reset();
});

test("a click on a run that is gone, or on another canvas now, opens the canvas, shows no other run and says so", async () => {
  for (const run of ["99", "20"]) {
    world([tab("t2", "Billing")]);
    await assert.rejects(openClick({ canvas: "billing", run, node: "builder", at: Date.now() }, DIR, runs, cx), new RegExp(`Run #${run} is no longer on Billing`));
    assert.deepEqual(commands().at(-1), ["tab.select", { id: "t2" }]);
    assert.equal(shared(SHOW), undefined);
  }
  reset();
});

test("a click that Herdr kept from before a restart does not count", () => {
  reset();
  setShared(OPEN, { canvas: "billing", run: "12", at: 1000 });
  assert.equal(clicked(1000 + CLICK_MS), null);
  assert.equal(clicked(1000 + CLICK_MS - 1).run, "12");
  reset();
});

test("a notification's action is a Herdr command for any toast mod, with the exact target for one that shares it", () => {
  world([tab("t2", "Billing")]);
  assert.deepEqual(clickAction({ canvas: "billing", run: "12", node: "ok" }, canvas), { name: "tab.select", args: { id: "t2" }, share: { key: OPEN, value: { canvas: "billing", run: "12", node: "ok" } } });
  reset();
});

test("while every view is hidden, the runner's click loop opens the target, and a target that is gone gives a toast", async () => {
  world([tab("t2", "Billing")]);
  const data = "/home/me/.config/herdr-app/agent-flows";
  fakeFiles({ [`${data}/workflows/billing.json`]: JSON.stringify(canvas) });
  const { followClick } = await import("../mods/agent-flows/main.js");
  const toasts = [];
  const r = { loaded: true, runs, toast: (text, level) => toasts.push([text, level]) };
  await followClick(r, cx);
  assert.deepEqual(commands(), [], "no click, no command");
  setShared(OPEN, { canvas: "billing", run: "12", node: "ok", at: Date.now() });
  await followClick(null, cx);
  await followClick({ ...r, loaded: false }, cx);
  assert.deepEqual(commands(), [], "the click waits for the saved runs");
  await followClick(r, cx);
  await followClick(r, cx);
  assert.deepEqual(commands(), [["space.select", { id: "s2" }], ["tab.select", { id: "t2" }]]);
  assert.deepEqual(toasts, []);
  setShared(OPEN, { canvas: "gone", pilot: true, at: Date.now() });
  await followClick(r, cx);
  assert.deepEqual(toasts, [["Agent Flows: The notification's canvas was deleted.", "warning"]]);
  reset();
});

// What a canvas shares of its pilot (`agent-flows.canvas.<tab>`), and the pilot's notifications while the canvas is hidden.

const T = (n, ms = 0) => new Date(Date.parse("2026-12-24T10:00:00.000Z") + n * 60000 + ms).toISOString();
/** The view of canvas "billing" in tab t2, with a pilot whose status is `st` and whose answers the test writes with `say`. */
async function pilotCanvas({ front = true } = {}) {
  world([{ ...tab("t2", "Billing"), active: true }], { panes: [{ pane: "p2", tab: "t2", mod: "agent-flows", terminal: null }] });
  const both = host.spaces();
  const at = { front, visible: true };
  host.spaces = () => [{ ...both[0], active: !at.front }, { ...both[1], active: at.front }];
  host.window = () => ({ visible: at.visible });
  host.checking = () => true;
  host.props = () => ({ canvas: "billing" });
  const { default: AgentFlows, resetPilotWatch } = await import("../mods/agent-flows/main.js");
  resetPilotWatch();
  const spawned = [];
  const cx = { spawn(body) { spawned.push(body); }, notify() {}, sleep: async () => {}, focus_handle: () => ({ focus() {}, is_focused: () => false }) };
  const view = new AgentFlows();
  view.init({}, cx);
  view.first = null;
  Object.assign(view.editor.history.now, { name: "Billing", folder: "/w/acme-billing", space: { name: "billing", id: "s2" } });
  view.editor.prepare();
  const st = { state: "done" }, lines = [];
  let size = 0;
  const { pilotPaths } = await import("../mods/agent-flows/pilot.js");
  const session = {
    paths: pilotPaths("/d", "billing"), turn: 0, terminal: "t9",
    info: async () => ({ state: "live", address: "t9", status: st.state, statusInfo: st }),
    statusDetail: async () => st, screen: async () => "",
    transcriptTail: async () => (size === lines.length ? null : ((size = lines.length), { text: lines.join("\n"), size })),
  };
  view.editor.pilot.session = () => session;
  const say = (text, n) => lines.push(JSON.stringify({ type: "assistant", timestamp: T(n), message: { content: [{ type: "text", text }] } }));
  say("AC17 is done.", 1);
  await view.editor.pilot.poll();
  view.shareCanvas();
  const now = () => shared("agent-flows.canvas.t2");
  return { view, cx, st, say, now, at, session, pv: view.editor.pilot, spawned };
}

test("the share of a canvas has a new answer after the pass that reads it, and drops it at once when you act", async () => {
  const w = await pilotCanvas();
  assert.deepEqual(w.now(), { canvas: "billing", pilot: "t9", unread: false });
  w.say("AC20 is on develop.", 2);
  await w.view.pass(w.cx, 1);
  assert.equal(w.now().unread, true, "with no second pass");
  w.pv.showTerminal({ spawn() {}, notify() {} });
  assert.equal(w.now().unread, false);
  const writes = callsOf("setShared").length;
  w.view.shareCanvas();
  assert.equal(callsOf("setShared").length, writes, "only a change is shared");
  setShared("agent-flows.canvas.t2", { canvas: "billing", pilot: "t9", unread: true });
  w.view.shareCanvas();
  assert.equal(w.now().unread, false, "a value that another view or load left is put right");
  reset();
});

test("an answer in the open chat of a visible window is never shared as new, also when the close comes before the read", async () => {
  const { DIALOG_CLOSED } = await import("../mods/agent-flows/dialogs.js");
  const { chatClosed, chatOpened } = await import("../mods/agent-flows/chat.js");
  const w = await pilotCanvas();
  chatOpened("o1", "t9");
  w.say("AC20 is on develop.", 2);
  await w.view.pass(w.cx, 1);
  assert.equal(w.now().unread, false);
  chatClosed("o1");
  await w.view.pass(w.cx, 1);
  assert.equal(w.now().unread, false, "and stays so after the close");

  w.say("AC21 is done too.", 3);
  await w.view.pass(w.cx, 1);
  assert.equal(w.now().unread, true, "the close event is late");
  w.view.born = 0;
  setShared(DIALOG_CLOSED, { canvas: "billing", token: "c1", next: true, at: Date.parse(T(3, 200)), pilot: "t9", shown: Date.parse(T(3, 200)) });
  w.spawned.length = 0;
  w.view.followShared(w.cx);
  for (const body of w.spawned) await body(w.cx);
  assert.equal(w.now().unread, false, "from the render that the event draws, with no pass");
  w.say("AC22 is done.", 4);
  await w.view.pass(w.cx, 1);
  assert.equal(w.now().unread, true);
  chatOpened("o1", "t9");
  w.at.visible = false;
  w.view.shareCanvas();
  assert.equal(w.now().unread, true, "a hidden window shows no chat");
  w.at.visible = true;
  w.view.shareCanvas();
  assert.equal(w.now().unread, false);
  chatClosed("o1");
  reset();
});

test("a hidden canvas's pilot posts one notification for a new answer, one for a question, and none for an answer you saw", async () => {
  const { chatClosed, chatOpened } = await import("../mods/agent-flows/chat.js");
  const w = await pilotCanvas({ front: false });
  const turn = async (state) => { w.st.state = state; await w.view.watchHidden(); await w.view.watchHidden(); };
  const titles = () => callsOf("notify").map(([n]) => n.title);
  await turn("working");
  w.say("AC20 is on develop.", 2);
  await turn("done");
  assert.deepEqual(titles(), ["The pilot of Billing answered"]);
  assert.equal(w.now().unread, true, "shared with the notification");
  await turn("blocked");
  assert.deepEqual(titles().slice(1), ["The pilot of Billing waits for you"]);
  await turn("working");
  chatOpened("o1", "t9");
  w.say("AC21 is done too.", 3);
  await turn("done");
  chatClosed("o1");
  assert.equal(titles().length, 2, "its chat showed the answer");
  assert.equal(w.now().unread, false);
  reset();
});
