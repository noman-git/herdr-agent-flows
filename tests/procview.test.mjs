import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { walk } from "gpui-kit";
import { callsOf, host, reset } from "herdr";
import AgentFlows, { runnerNow } from "../mods/agent-flows/main.js";
import { forgetProcs } from "../mods/agent-flows/procs.js";
import { processSection } from "../mods/agent-flows/procview.js";

const fixture = (name) => readFileSync(new URL(`./fixtures/procs/${name}`, import.meta.url), "utf8");
const texts = (e) => walk(e).flatMap((x) => x.kids.filter((k) => typeof k === "string"));
const psReads = () => callsOf("exec").filter((c) => c[0] === "/bin/ps").length;

/** The Agent Flows tab with no canvas, a loaded runner with done run 12 (worktree /tmp/wt-14), and the fixture ps. */
function homeView() {
  reset();
  forgetProcs();
  const tab = { id: "tab-h", name: "Agent Flows", active: true };
  host.spaces = () => [{ id: "s1", name: "api", active: true, folder: "", machine: null, tabs: [tab, { id: "tab-2", name: "zsh", active: !tab.active }] }];
  host.panes = () => [{ pane: "p1", tab: "tab-h", mod: "agent-flows", terminal: null }];
  host.window = () => ({ visible: true });
  host.exec = async (bin) => ({ code: 0, stdout: bin === "/bin/ps" ? fixture("ps.txt") : bin === "/usr/bin/id" ? "501\n" : bin === "/usr/sbin/lsof" ? fixture("lsof.txt") : "", stderr: "" });
  host.hc = async (args) => (args[0] === "get" && args[2] === "t2" ? { code: 0, stdout: JSON.stringify({ pid: 600 }), stderr: "" } : { code: 1, stdout: "", stderr: "" });
  host.terminals = () => [{ address: "t2", name: "#12 Builder", state: "live" }];
  const cx = { spawn() {}, notify() {}, sleep: async () => {}, focus_handle: () => ({}) };
  const view = new AgentFlows();
  view.init({}, cx);
  const r = runnerNow();
  r.loaded = true;
  r.runs.set("12", { id: "12", number: 12, name: "Quick fix", text: "Fix the login redirect", status: "done", where: "worktree", worktree: "/tmp/wt-14", branch: "af/quick-fix-12", nodes: { builder: { state: "done", terminal: "t2" } }, flow: { nodes: [{ id: "builder", kind: "agent", template: "builder" }] } });
  return { view, cx, tab };
}

test("the Agent Flows tab reads the processes every 5 passes while it shows, and not while it is hidden", async () => {
  const { view, cx, tab } = homeView();
  await view.pass(cx, 0);
  assert.equal(psReads(), 1);
  for (let tick = 1; tick < 5; tick += 1) await view.pass(cx, tick);
  assert.equal(psReads(), 1, "no read between");
  await view.pass(cx, 5);
  assert.equal(psReads(), 2);
  tab.active = false;
  await view.pass(cx, 10);
  assert.equal(psReads(), 2, "another tab shows");
  tab.active = true;
  host.window = () => ({ visible: false });
  await view.pass(cx, 15);
  assert.equal(psReads(), 2, "the window is hidden");
  reset();
});

test("each run with processes gets a section under its row: total, marks, trees, what it left behind", async () => {
  const { view, cx } = homeView();
  await view.pass(cx, 0);
  const shown = texts(view.render(cx));
  const at = shown.indexOf("Quick fix #12");
  assert.ok(at >= 0);
  const after = shown.slice(at);
  assert.ok(after.includes("Processes"));
  assert.ok(after.includes("done"));
  assert.ok(!after.includes("terminal gone"), "its terminal is live");
  assert.ok(after.includes("Left behind"));
  assert.ok(after.some((t) => t.startsWith("node server.js  in /tmp/wt-14/api")));
  assert.ok(after.some((t) => t.startsWith("└ node vue-tsc.js --noEmit")));
  assert.ok(after.includes("4.0 GB"));
  reset();
});

test("End processes shows only for a done or stopped run, and asks first", () => {
  const t = new Proxy({}, { get: (_x, k) => `#${String(k)}` });
  const entry = (status) => ({ id: "12", number: 12, status, marks: [], total: 2048, groups: [{ node: "builder", title: "Builder", kind: "own", procs: [{ pid: 600, depth: 0, rss: 1024, start: 0, command: "/bin/zsh -l" }] }], orphans: [{ pid: 800, depth: 0, rss: 1024, start: 0, command: "node server.js", cwd: "/wt/api" }] });
  const ids = (e) => walk(e).map((x) => x.$id).filter(Boolean);
  assert.ok(!ids(processSection(t, entry("running"), { onEnd() {} })).includes("procs-end-12"));
  assert.ok(ids(processSection(t, entry("done"), { onEnd() {} })).includes("procs-end-12"));
  assert.ok(ids(processSection(t, entry("stopped"), { onEnd() {} })).includes("procs-end-12"));
  const asking = processSection(t, entry("done"), { onEnd() {}, confirming: true });
  assert.ok(!ids(asking).includes("procs-end-12"));
  assert.ok(ids(asking).includes("procs-yes-12"));
  assert.ok(texts(asking).some((x) => x.startsWith("End 2 processes of run #12, 2 KB?")));
});

test("End processes in the tab asks first, then ends the run's processes in the runner's queue and reads them again", async () => {
  const { view, cx } = homeView();
  const tasks = [];
  cx.spawn = (f) => tasks.push(f(cx));
  await view.pass(cx, 0);
  const find = (id) => walk(view.render(cx)).find((x) => x.$id === id);
  find("procs-end-12").handlers.on_click(null, cx);
  assert.equal(find("procs-end-12"), undefined, "the ask takes the button's place");
  find("procs-cancel-12").handlers.on_click(null, cx);
  assert.ok(find("procs-end-12"), "Cancel puts the button back");
  const ended = [];
  runnerNow().endProcesses = async (id) => { ended.push(id); return 0; };
  find("procs-end-12").handlers.on_click(null, cx);
  const before = psReads();
  find("procs-yes-12").handlers.on_click(null, cx);
  await Promise.all(tasks);
  assert.deepEqual(ended, ["12"]);
  assert.ok(callsOf("notify").some((c) => /ended the processes of Quick fix #12/.test(c[0].title)));
  assert.equal(psReads(), before + 1, "the tab reads the processes again");
  reset();
});

test("each parked chat has Stop chat, also in a running run and with no process found; End processes stays for a done or stopped run", () => {
  const t = new Proxy({}, { get: (_x, k) => `#${String(k)}` });
  const ids = (e) => walk(e).map((x) => x.$id).filter(Boolean);
  const proc = (pid) => ({ pid, depth: 0, rss: 1024, start: 0, command: "claude" });
  const entry = { id: "14", number: 14, status: "running", marks: [], total: 2048, orphans: [], groups: [
    { node: "builder", title: "Builder", kind: "own", address: "t8", parked: false, procs: [proc(600)] },
    { node: "builder", title: "Builder", kind: "chat", address: "c9", parked: true, procs: [proc(700)] },
    { node: "planner", title: "Planner", kind: "chat", address: "c10", parked: true, procs: [] },
    { node: "verifier", title: "Verifier", kind: "chat", address: "c11", parked: false, procs: [proc(800)] }] };
  const chat = { asking: null, ending: null, onStop() {}, onConfirm() {}, onCancel() {} };
  const plain = processSection(t, entry, { onEnd() {}, chat });
  assert.deepEqual(ids(plain).filter((x) => x.startsWith("procs-") && x !== "procs-14"), ["procs-chat-c9", "procs-chat-c10"]);
  assert.ok(texts(plain).includes("Terminal c10, its process is not found"));
  assert.equal(texts(plain).filter((x) => x === "chat, no dialog open").length, 2);
  const asks = processSection(t, entry, { onEnd() {}, chat: { ...chat, asking: "c9" } });
  assert.ok(texts(asks).includes("End this chat, 1 process, 1 KB? The Builder's own terminal and run #14 go on."));
  assert.ok(!ids(asks).includes("procs-chat-c9") && ids(asks).includes("procs-chat-yes-c9") && ids(asks).includes("procs-chat-c10"));
  assert.ok(texts(processSection(t, entry, { chat: { ...chat, asking: "c10" } })).includes("End this chat? Run #14 stays as it is."));
  const bare = { ...entry, status: "done", groups: [entry.groups[2]] };
  assert.ok(texts(processSection(t, bare, { onEnd() {}, confirming: true })).some((x) => x.startsWith("End 1 terminal of run #14?")));
});

test("Stop chat in the tab asks first, then ends only that terminal while the run works", async () => {
  const { view, cx } = homeView();
  const run = runnerNow().runs.get("12");
  Object.assign(run, { status: "running" });
  Object.assign(run.nodes.builder, { state: "working" });
  const live = new Map([["t2", "#12 Builder"], ["c9", "af-12-builder"], ["c7", "af-11-builder"]]);
  host.terminals = () => [...live].map(([address, name]) => ({ address, name, state: "live" }));
  const hc = host.hc, kills = [];
  host.hc = async (args) => {
    if (args[0] === "kill") { kills.push(args[1]); live.delete(args[1]); return { code: 0, stdout: "", stderr: "" }; }
    return hc(args);
  };
  const tasks = [];
  cx.spawn = (f) => tasks.push(f(cx));
  runnerNow().cx = cx;
  await view.pass(cx, 0);
  const find = (id) => walk(view.render(cx)).find((x) => x.$id === id);
  assert.equal(find("procs-end-12"), undefined, "no End processes while the run works");
  find("procs-chat-c9").handlers.on_click(null, cx);
  assert.deepEqual(kills, [], "it asks first");
  find("procs-chat-no-c9").handlers.on_click(null, cx);
  find("procs-chat-c9").handlers.on_click(null, cx);
  find("procs-chat-yes-c9").handlers.on_click(null, cx);
  await Promise.all(tasks);
  assert.deepEqual(kills, ["c9"]);
  assert.deepEqual([...live.keys()], ["t2", "c7"]);
  assert.equal(run.status, "running");
  assert.ok(callsOf("notify").some((c) => /stopped the Builder's parked chat in Quick fix #12/.test(c[0].title)));
  assert.equal(find("procs-chat-c9"), undefined);
  reset();
});
