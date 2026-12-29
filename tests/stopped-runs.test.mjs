// A stopped or done run waits for nobody: no view shows one of its nodes as waiting, and Stop ends its waiting agents.
// The runs, folders and terminals here are fake (acme).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { callsOf, host, reset, setShared, shared, theme } from "herdr";
import { findId, walk } from "gpui-kit";
import { parse } from "../mods/agent-flows/flow.js";
import { apply, newRun, pathsOf, stateOf } from "../mods/agent-flows/run.js";
import { Runner, setRunner } from "../mods/agent-flows/runner.js";
import { TRY_AGAIN } from "../mods/agent-flows/agentstate.js";
import { chatClosed, chatOpened } from "../mods/agent-flows/chat.js";
import { agentChat } from "../mods/agent-flows/pane.js";
import { nowText } from "../mods/agent-flows/pilot.js";
import { Editor, collapsedNodeState, runCounts } from "../mods/agent-flows/editor.js";
import { runnerOf, sectionFor } from "./support/runs.mjs";
import { NodeDialog } from "../mods/agent-flows/nodedialog.js";
import AgentFlows from "../mods/agent-flows/main.js";
import { fakeFiles } from "./support/fs.mjs";

const flow = parse(readFileSync(new URL("../mods/agent-flows/examples/full-feature.json", import.meta.url), "utf8")).flow;
for (const n of flow.nodes) if (n.kind === "agent") Object.assign(n, { runtime: "claude", model: "", effort: "", permission: "" });
const DATA = "/home/me/.config/herdr-app/agent-flows";
const ERROR = { kind: "error", text: "API Error: 529 Overloaded", error: "server_error", tries: 10, at: 1 };
const ASK = { id: "q1", text: "Where should the 429 test go?", dialog: "d1", questions: [], options: [], keys: false };
const REPLY = { state: "needs", problem: "Builder waits for your reply", reply: { text: "Which limit do you want?", asks: true } };
/** Each way a Builder waits for the person, as a run file keeps it. */
const WAITS = {
  reply: REPLY,
  question: { state: "working", asks: true, ask: ASK, seen: "blocked" },
  "API error": { state: "needs", problem: "Builder stopped on an API error: 529 Overloaded", agent: ERROR },
  "no report": { state: "needs", problem: "Builder's terminal ended before it wrote a report." },
};

/** Run `number` of Full feature on canvas "api", up to its Builder in round 1; `builder` are the Builder's own fields. */
function runOf(number, status, builder = {}, more = {}) {
  const run = newRun({ id: String(number), number, flow: structuredClone(flow), repo: "/w/acme-api", text: `Acme job ${number}`, worktree: `/wt/acme-${number}`, branch: `af/acme-${number}`, space: "api", now: 0 });
  Object.assign(run, { status, canvas: "api", canvasName: "API", request: "request", where: "worktree", spaceId: "s1", handoff: "/h" });
  for (const id of ["request", "planner", "plan-verifier", "ok"]) Object.assign(run.nodes[id], { state: "done", round: 1 });
  Object.assign(run.nodes.builder, { state: "working", round: 1, tab: `#${number} Builder`, terminal: "t2", session: `s-${number}`, bound: 1000, seen: "idle" }, structuredClone(builder));
  Object.assign(run, structuredClone(more));
  return run;
}

/**
 * A runner with `runs` and the live terminals `terms`: `{name, status, made, cwd, argv}` by address, where `made` is what
 * hc get gives as `created_ms`. hc kill ends one, and `sent` has the texts that hc send typed.
 */
function world(runs, terms = {}) {
  reset();
  for (const o of ["o1", "o2"]) chatClosed(o);
  const live = new Map(Object.entries(terms)), sent = [], tabs = [];
  host.spaces = () => [{ id: "s1", name: "api", folder: "/w/acme-api", tabs: tabs.map(({ id, name }) => ({ id, name })) }];
  host.panes = () => tabs.map((x) => ({ pane: `p-${x.id}`, tab: x.id, terminal: x.terminal, status: live.get(x.terminal)?.status ?? null }));
  host.terminals = () => [...live].map(([address, x]) => ({ address, name: x.name ?? null, status: x.status ?? null, state: "live", program: { shell: false }, turn: 1 }));
  host.hc = async (args) => {
    const x = live.get(args[0] === "get" ? args.at(-1) : args[1]);
    if (args[0] === "kill") live.delete(args[1]);
    if (args[0] === "send") sent.push([args[1], args[2]]);
    if (args[0] !== "get") return { code: 0, stdout: "", stderr: "" };
    if (!x) return { code: 3, stdout: "", stderr: "not_found" };
    return { code: 0, stdout: JSON.stringify({ address: args.at(-1), state: "live", created_ms: x.made, cwd: x.cwd, argv: x.argv, status: x.status ? { state: x.status } : null }), stderr: "" };
  };
  const { files } = fakeFiles(Object.fromEntries([...runs.map((r) => [`${DATA}/runs/${r.id}.json`, JSON.stringify(r)]), [`${DATA}/runs/.keep`, ""], [`${DATA}/requests/.keep`, ""]]));
  const exec = host.exec;
  host.exec = async (bin, args = [], opts) => {
    if (bin === "/bin/sh" && String(args[1]).includes("head -n 1")) return { code: 0, stdout: "", stderr: "" };
    if (bin.endsWith("/test") || bin === "test") return { code: 0, stdout: "", stderr: "" };
    if (bin.endsWith("find")) return { code: 0, stdout: "/home/me/.claude/projects/x/session.jsonl\n", stderr: "" };
    return exec(bin, args, opts);
  };
  const r = new Runner({ dataDir: DATA, modDir: "/mods/agent-flows" });
  r.cx = { sleep: (ms) => (ms < 10000 ? Promise.resolve() : new Promise((ok) => setTimeout(ok, ms).unref())) };
  for (const run of runs) r.runs.set(run.id, structuredClone(run));
  return { r, live, sent, files, tabs, node: (id, n = "builder") => r.runs.get(String(id)).nodes[n] };
}
const kills = () => callsOf("hc").map((c) => c[0]).filter((a) => a[0] === "kill").map((a) => a[1]);
const opened = () => callsOf("run").filter((c) => c[0] === "tab.new").map((c) => c[1]);
const texts = (e) => walk(e).flatMap((x) => x.kids.filter((k) => typeof k === "string"));
const ids = (e) => walk(e).map((x) => x.$id).filter(Boolean);
const call = (e, key) => e.calls.find((c) => c[0] === key)?.slice(1);
const tones = new Proxy({}, { get: (_t, k) => (typeof k === "string" ? `#${k}` : undefined) });
const defOf = (id) => flow.nodes.find((d) => d.id === id);

// Bug B: Stop left the waiting agents open.

for (const [why, wait] of Object.entries(WAITS)) {
  test(`Stop ends an agent that waits (${why}): with the command and with a request file`, async () => {
    const a = world([runOf(12, "needs", wait)], { t2: { status: "idle", made: 900 } });
    await a.r.command("stop:12");
    assert.deepEqual(kills(), ["t2"], "the command");
    assert.equal(typeof a.node(12).ended, "number");
    assert.equal(a.node(12).session, "s-12", "its chat opens the session again");
    const b = world([runOf(12, "needs", wait)], { t2: { status: "idle", made: 900 } });
    b.files.set(`${DATA}/requests/stop.json`, JSON.stringify({ action: "stop", run: "12" }));
    await b.r.tick();
    assert.equal(b.r.runs.get("12").status, "stopped");
    assert.deepEqual(kills(), ["t2"], "the request file");
    assert.deepEqual(b.r.problems, []);
    reset();
  });
}

test("the first pass after a reload ends the waiting agent of a stopped run's file, and posts no notification", async () => {
  const w = world([], { t2: { status: "idle", made: 900 } });
  for (const [i, wait] of Object.values(WAITS).entries()) w.files.set(`${DATA}/runs/${20 + i}.json`, JSON.stringify(runOf(20 + i, i ? "done" : "stopped", { ...wait, ...(i ? { terminal: null } : {}) })));
  await w.r.load();
  await w.r.tick();
  assert.deepEqual(kills(), ["t2"]);
  assert.equal(callsOf("notify").length, 0);
  assert.equal(callsOf("playSound").length, 0);
  assert.deepEqual(w.r.problems, []);
  reset();
});

test("a pass ends a stopped run's waiting agent and leaves the waiting agent of an active run of the same workflow", async () => {
  const w = world([runOf(12, "stopped", REPLY), runOf(13, "needs", { ...REPLY, terminal: "t3" })], { t2: { status: "idle", made: 900 }, t3: { status: "idle", made: 900 } });
  await w.r.endAgents();
  assert.deepEqual(kills(), ["t2"]);
  assert.equal(w.node(13).ended, undefined);
  reset();
});

// Bug A: a stopped or done run showed a node as waiting.

for (const [why, wait] of Object.entries(WAITS)) {
  test(`no view shows the node of a stopped or done run as waiting (${why})`, () => {
    for (const [status, text] of [["stopped", "■ stopped"], ["done", "done"]]) {
      const run = runOf(12, status, wait);
      const st = stateOf(defOf("builder"), run.nodes.builder, status);
      assert.deepEqual(st, { text, ink: "muted", over: true }, status);
      assert.deepEqual(collapsedNodeState(defOf("builder"), [], run), { ...st, count: 0 });
      assert.match(nowText({ name: "API", nodes: [], wires: [] }, "api", [run], []), new RegExp(`\`builder\` ${status} round 1`));
    }
  });
}

test("the graph, the canvas and now.md give the same state for each node of a stopped or done run", () => {
  const cases = [
    ["ok", { state: "waiting", held: { value: ".plans/p.md" } }, "stopped", "done"],
    ["builder", { state: "working" }, "stopped", "done"],
    ["builder", { state: "failed", problem: "Builder: no space" }, "failed", "failed"],
    ["builder", { state: "failed", asks: true, ask: ASK }, "failed", "failed"],
    ["builder", { state: "done", asks: true, ask: ASK, agent: ERROR }, "done", "done"],
    ["builder", { state: "idle", asks: true, round: 0 }, "idle", "idle"],
    ["ok", { state: "done" }, "done", "done"],
  ];
  const seen = { stopped: "■ stopped", failed: "failed", idle: "not started" };
  for (const [id, fields, ...want] of cases) {
    for (const [i, status] of ["stopped", "done"].entries()) {
      const run = runOf(12, status);
      Object.assign(run.nodes[id], { asks: false, ask: null, agent: null }, fields);
      const st = stateOf(defOf(id), run.nodes[id], status), where = `${id} ${fields.state} in a ${status} run`;
      const kept = fields.state === "done" ? { ok: "✓ approved", builder: "✓ done" }[id] : null;
      assert.equal(st.text, kept ?? seen[want[i]] ?? "done", where);
      assert.equal(st.ink, kept ? "done" : "muted", where);
      assert.match(nowText({ name: "API", nodes: [], wires: [] }, "api", [run], []), new RegExp(`\`${id}\` ${want[i]}`), where);
    }
  }
  assert.deepEqual(stateOf({ id: "ready", kind: "end" }, { state: "failed" }, "stopped"), { text: "failed", ink: "muted", over: true });
});

test("an active run still shows each wait, and its events still notify", () => {
  const texts = { reply: "● waits for your reply", question: "● asks you", "API error": "✕ API error", "no report": "✕ needs you" };
  for (const [why, wait] of Object.entries(WAITS)) {
    for (const status of ["needs", "running"]) assert.deepEqual(stateOf(defOf("builder"), runOf(12, status, wait).nodes.builder, status), { text: texts[why], ink: "blocked" });
  }
  assert.deepEqual(stateOf(defOf("ok"), { state: "waiting" }, "needs"), { text: "● waits for you", ink: "blocked" });
  const asks = { type: "status", node: "builder", status: "blocked", ask: ASK };
  const notes = (run, event) => apply(run, event, 5).effects.filter((f) => f.kind === "notify").length;
  for (const event of [asks, { type: "report", node: "builder", report: null, reply: REPLY.reply }, { type: "status", node: "builder", status: "error", agent: ERROR }, { type: "failed", node: "builder", problem: "no space" }]) {
    assert.equal(notes(runOf(12, "running"), event), 1, `${event.type} in an active run`);
    assert.equal(notes(runOf(12, "stopped"), event), 0, `${event.type} that comes late in a stopped run`);
  }
});

/** An editor of canvas "api" that shows `runs`, with the workflow's box open unless `open` is false. */
function editorOf(runs, open = true) {
  const routed = [], runner = runnerOf(runs);
  const ed = new Editor({ dir: `${DATA}/workflows`, nodesDir: `${DATA}/nodes`, examples: "/m/examples", canvas: "api", pilot: () => null, runner: () => runner, route: async (x) => { routed.push(x); } });
  ed.history.push(flow);
  ed.slug = "api";
  if (open) ed.openFlows = new Set(["request"]);
  ed.size = { width: 6000, height: 6000 };
  ed.prepare();
  return { ed, routed };
}
const focus = { focus() {}, is_focused: () => false };
const cxOf = (spawned = []) => ({ stop_propagation() {}, notify() {}, spawn(body) { spawned.push(body); }, sleep: async () => {} });

test("a stopped or done run you opened shows no card, no red border and no extra height, and keeps its chat icon", () => {
  for (const [why, wait] of Object.entries(WAITS)) {
    for (const status of ["stopped", "done"]) {
      reset();
      const run = runOf(12, status, wait), plain = runOf(12, status);
      const { ed } = editorOf([run]);
      const where = `${why}, ${status}`;
      ed.focusRun("12", cxOf(), "builder");
      assert.equal(ed.highlight.tone, "accent", `${where}: a click on an old notification opens the run with no alert color`);
      assert.equal(ed.sectionOf("12").h, sectionFor(editorOf([]).ed, plain).h, `${where}: height`);
      ed.highlight = null;
      const all = ids(ed.render(tones, focus, null));
      assert.ok(all.includes("run-12-builder"), `${where}: the run shows`);
      assert.deepEqual(all.filter((id) => /^(ask|reply|stop)-.*builder/.test(id)), [], `${where}: cards`);
      const card = ed.runNodeCard(tones, defOf("builder"), run);
      assert.deepEqual([call(card, "border"), call(card, "border_color")], [[1], ["#border"]], `${where}: border`);
      assert.ok(texts(card).includes(status === "stopped" ? "■ stopped" : "done"), `${where}: its state on the node`);
      const gate = runOf(12, status), mark = () => texts(ed.runNodeCard(tones, defOf("ok"), gate)).filter((x) => /^[■●✓]/.test(x));
      gate.nodes.ok.state = "waiting";
      assert.deepEqual(mark(), status === "stopped" ? ["■"] : [], `${where}: the Approval's mark`);
      gate.nodes.ok.state = "idle";
      assert.deepEqual(mark(), [], `${where}: an Approval that never waited`);
      assert.equal(ed.syncReplies(), false, `${where}: no reply field`);
      ed.hoverRun = "12/builder";
      assert.ok(ids(ed.runNodeCard(tones, defOf("builder"), run)).includes("run-chat-12-builder"), `${where}: chat`);
    }
  }
  reset();
});

test("a workflow's box counts only running and needs runs as active, also with stopped and done runs opened", () => {
  reset();
  const runs = [runOf(16, "stopped", REPLY), runOf(15, "done", REPLY), runOf(14, "running"), runOf(13, "needs", REPLY)];
  const { ed } = editorOf(runs);
  ed.pinned = new Set(["15", "16"]);
  const said = texts(ed.render(tones, focus, null));
  assert.ok(said.includes("◐ 1 running"), said.filter((x) => /running/.test(x)).join());
  assert.ok(said.includes("● 1 needs you"));
  assert.ok(said.includes("Hide runs ▴"));
  const { ed: rest } = editorOf(runs.slice(0, 2));
  rest.pinned = new Set(["15", "16"]);
  assert.ok(!texts(rest.render(tones, focus, null)).some((x) => /running|needs? you|waits/.test(x)));
  reset();
});

test("a collapsed node shows an active run before a newer stopped one, and a stopped one as stopped", () => {
  const stopped = runOf(16, "stopped", REPLY), active = runOf(14, "running");
  assert.equal(collapsedNodeState(defOf("builder"), [stopped, active], stopped).text, "◐ working");
  assert.equal(collapsedNodeState(defOf("builder"), [stopped, runOf(14, "needs", REPLY)], stopped).text, "● waits for your reply");
  const { ed } = editorOf([stopped], false);
  const card = ed.nodeCard(tones, defOf("builder"), false);
  assert.deepEqual([call(card, "border"), call(card, "border_color")], [[1], ["#border"]]);
  assert.ok(texts(card).includes("■ stopped") && !texts(card).some((x) => /waits/.test(x)));
});

test("the run list and the top bar show a stopped or done run by its status, with the release and expiry notes", () => {
  reset();
  host.props = () => ({ canvas: "api" });
  const view = new AgentFlows();
  view.init({}, { spawn() {}, notify() {}, sleep: async () => {}, focus_handle: () => ({}) });
  const what = (run) => texts(view.runRow(run, tones)).filter((x) => !/^(Full feature|af\/|Reopen|.$)/.test(x));
  for (const wait of [...Object.values(WAITS), { state: "working" }]) {
    for (const [more, state, row] of [[{ status: "stopped" }, "stopped", "stopped"], [{ status: "done" }, "done", "done"], [{ status: "done", releasedAt: 5 }, "done", "done · released"], [{ status: "done", expireBlockedAt: 5 }, "done", "done · uncommitted changes"]]) {
      const run = runOf(12, more.status, wait, more);
      Object.assign(run.nodes.ok, { state: "waiting" });
      assert.equal(view.runState(run), state);
      assert.deepEqual(what(run), [row]);
    }
  }
  assert.equal(view.runState(runOf(12, "needs", REPLY)), "Builder waits");
  assert.deepEqual(what(runOf(12, "needs", REPLY)), ["Builder needs you"]);
  assert.ok(texts(view.runsPill(tones, runCounts([runOf(12, "stopped", REPLY), runOf(13, "done", REPLY)]))).includes("Runs"));
  assert.ok(texts(view.runsPill(tones, runCounts([runOf(12, "stopped", REPLY), runOf(13, "needs", REPLY)]))).includes("● 1 needs you"));
  reset();
});

/** The node dialog of `node` in `run`, as it draws. */
async function dialogOf(run, node) {
  host.readTextFile = async (path) => (path.endsWith("/runs/12.json") ? JSON.stringify(run) : path.endsWith("/.plans/p.md") ? "# The plan" : null);
  const d = new NodeDialog({ run: "12", node, canvas: "api", runsDir: `${DATA}/runs` }, "o1");
  d.init({ spawn() {}, notify() {} });
  await d.load();
  return d.render(theme());
}

test("the node dialog of a stopped or done run hides old problems and approval actions, and keeps the plan and the chat", async () => {
  reset();
  for (const status of ["stopped", "done"]) {
    for (const wait of Object.values(WAITS).filter((x) => x.problem)) {
      const el = await dialogOf(runOf(12, status, wait), "builder");
      assert.ok(!texts(el).includes(wait.problem), wait.problem);
      assert.ok(findId(el, "node-chat"), "chat");
      assert.ok(texts(await dialogOf(runOf(12, "needs", wait), "builder")).includes(wait.problem), "an active run shows it");
    }
    const failed = await dialogOf(runOf(12, status, { state: "failed", problem: "Builder: no space" }), "builder");
    assert.ok(texts(failed).includes("Builder: no space"), "why it failed stays");
    const run = runOf(12, status);
    Object.assign(run.nodes.ok, { state: "waiting", held: { value: ".plans/p.md", name: "plan" } });
    const gate = await dialogOf(run, "ok");
    assert.ok(walk(gate).some((e) => e.kind === "markdown" && e.args[0] === "# The plan"), "the plan stays");
    assert.ok(findId(gate, "node-chat"));
    for (const id of ["node-approve", "node-send", "node-note"]) assert.ok(!findId(gate, id), id);
    const over = `The run ${status === "stopped" ? "stopped" : "ended"} before you approved round 1.`;
    assert.ok(texts(gate).includes(over));
    run.nodes.ok.held = null;
    assert.ok(texts(await dialogOf(run, "ok")).includes(over), "also with no input");
    Object.assign(run.nodes.ok, { state: "done", round: 1, approval: { round: 1, at: 0, name: "plan", type: "plan", from: "planner", value: ".plans/gone.md", path: "/gone/.plans/gone.md", text: "# The approved plan" } });
    const saved = await dialogOf(run, "ok");
    assert.ok(walk(saved).some((e) => e.kind === "markdown" && e.args[0] === "# The approved plan"), "the approved text shows with no file");
    assert.ok(findId(saved, "node-chat"));
    for (const id of ["node-approve", "node-send", "node-note"]) assert.ok(!findId(saved, id), id);
    Object.assign(run.nodes.ok, { state: "idle", cleared: { action: "send", agent: "planner", round: 2, at: 0 } });
    assert.ok(texts(await dialogOf(run, "ok")).includes(`The run ${status === "stopped" ? "stopped" : "ended"} before the next round came.`));
  }
  reset();
});

// Which terminals the cleanup of a stopped run leaves, one reason at a time.

const OWN = { status: "idle", made: 900 };

/** Runs `passes` passes of endAgents over a stopped run 12 whose Builder waits, and checks that they end nothing. */
async function spares(what, { builder = REPLY, terms = { t2: OWN }, others = [], runtime = "claude", before = () => {} } = {}, passes = 3) {
  const run = runOf(12, "stopped", builder);
  run.flow.nodes.find((d) => d.id === "builder").runtime = runtime;
  const w = world([run, ...others], terms);
  before(w);
  for (let i = 0; i < passes; i += 1) await w.r.endAgents();
  assert.deepEqual(kills(), [], what);
  assert.equal(w.node(12).ended, builder.ended, `${what}: not marked`);
  return w;
}

test("a stopped run's waiting agent stays when the runner cannot tell that the terminal is its own", async () => {
  await spares("no bound", { builder: { ...REPLY, bound: undefined } });
  for (const made of [undefined, null, "900", 0, -5]) await spares(`created_ms ${JSON.stringify(made)}`, { terms: { t2: { status: "idle", made } } });
  await spares("made after the node took the address", { terms: { t2: { status: "idle", made: 1001 } } });
  await spares("hc get fails", { before: () => { const hc = host.hc; host.hc = async (args) => (args[0] === "get" ? { code: 1, stdout: "", stderr: "" } : hc(args)); } });
  await spares("no session", { builder: { ...REPLY, session: null } });
  await spares("a runtime with no resume", { runtime: "opencode" });
  const equal = world([runOf(12, "stopped", REPLY)], { t2: { status: "idle", made: 1000 } });
  await equal.r.endAgents();
  assert.deepEqual(kills(), ["t2"], "made at the same moment as bound");
  reset();
});

test("a stopped run's cleanup leaves an address that an active run has, also when the stopped agent worked", async () => {
  for (const builder of [REPLY, { state: "working" }, { state: "done" }]) {
    await spares(`own, ${builder.state}`, { builder, others: [runOf(13, "running", { terminal: "t2" })] });
    await spares(`tab, ${builder.state}`, { builder, others: [runOf(13, "running", { terminal: null })], before: (w) => w.tabs.push({ id: "b1", name: "#13 Builder", terminal: "t2" }) });
    await spares(`chat, ${builder.state}`, { builder, terms: { t2: { ...OWN, status: "working", name: "af-13-builder" } }, others: [runOf(13, "needs", { terminal: null })] });
  }
  const w = world([runOf(12, "stopped", REPLY), runOf(13, "done", { state: "done", terminal: "t2", ended: 5 })], { t2: OWN });
  await w.r.endAgents(null, [w.r.runs.get("12")]);
  assert.deepEqual(kills(), ["t2"], "a done run's old address does not hold it");
  reset();
});

test("a stopped run's waiting agent stays while it is in front or in an open chat, then a later pass ends it once", async () => {
  const guards = [
    ["in front", () => { host.focused = () => ({ terminal: "t2", shown: null }); }, () => { host.focused = () => null; }],
    ["shown", () => { host.focused = () => ({ terminal: "t9", shown: "t2" }); }, () => { host.focused = () => null; }],
    ["open chat", () => chatOpened("o1", "t2", "12:builder"), () => chatClosed("o1")],
  ];
  for (const [what, guard, free] of guards) {
    const w = await spares(what, { before: guard });
    free();
    for (let i = 0; i < 3; i += 1) await w.r.endAgents();
    assert.deepEqual(kills(), ["t2"], `${what}: ended once`);
    assert.equal(typeof w.node(12).ended, "number");
  }
  reset();
});

test("a terminal that gets the address of a gone or ended agent later stays, for each state of the stopped node", async () => {
  const passes = await spares("no bound", { builder: { ...REPLY, bound: undefined }, before: () => {} });
  assert.ok(passes && !callsOf("exec").some((c) => c[0] === "/bin/ps"), "a pass reads no processes for an address it cannot verify");
  for (const builder of [REPLY, WAITS.question, { state: "working" }, { state: "done" }]) {
    const w = await spares("the terminal is gone", { builder, terms: { t9: OWN } });
    w.live.set("t2", { status: "idle", made: 5000 });
    for (let i = 0; i < 3; i += 1) await w.r.endAgents();
    assert.deepEqual(kills(), [], `${builder.state}: reused after it was gone`);
    const e = world([runOf(12, "stopped", builder)], { t2: OWN, t9: OWN });
    await e.r.endAgents();
    assert.deepEqual(kills(), ["t2"]);
    e.live.set("t2", { status: "idle" });
    for (let i = 0; i < 3; i += 1) await e.r.endAgents();
    assert.deepEqual(kills(), ["t2"], `${builder.state}: reused after the runner ended it`);
    assert.equal(await e.r.endProcesses("12"), 0);
    assert.ok(e.live.has("t2"), "End processes leaves it too");
  }
  for (const [what, term] of [["another session", { argv: ["claude", "--session-id", "s-99"], cwd: "/wt/acme-12" }], ["another folder", { cwd: "/w/other" }]]) {
    await spares(`no bound, ${what}`, { builder: { state: "done", bound: undefined }, terms: { t2: { ...OWN, ...term } } });
  }
  const old = world([runOf(12, "stopped", { state: "done", bound: undefined })], { t2: { ...OWN, argv: ["claude", "--session-id", "s-12"], cwd: "/wt/acme-12" } });
  await old.r.endAgents();
  assert.deepEqual(kills(), ["t2"], "an old file's done agent ends as before when the session is its own");
  reset();
});

/** Calls `change` once, while the runner waits for hc get number `nth` of address `at`. */
function during(at, change, nth = 1) {
  const hc = host.hc;
  let gets = 0;
  host.hc = async (args) => {
    const out = await hc(args);
    if (args[0] === "get" && args.at(-1) === at && (gets += 1) === nth) await change();
    return out;
  };
}

test("what changes while the runner checks a terminal counts: the kill does not happen", async () => {
  const changes = {
    "a chat opens": () => chatOpened("o1", "t2", "12:builder"),
    "it comes to the front": () => { host.focused = () => ({ terminal: "t2", shown: null }); },
    "an active run takes it": (w) => { w.r.runs.get("13").nodes.builder.terminal = "t2"; },
    "the terminal goes": (w) => w.live.delete("t2"),
    "the run is deleted": (w) => w.r.runs.delete("12"),
    "the run continues at another node": (w) => w.r.act({ action: "continue", run: "12", node: "verifier", text: "Check it." }),
    "the run continues at the node": (w) => { w.r.runs.set("12", { ...w.r.runs.get("12"), status: "running" }); },
  };
  for (const [what, change] of Object.entries(changes)) {
    // The runner asks 3 times before a kill: whose terminal it is, its process id, and whose it is again.
    for (const [builder, nth] of [REPLY, { state: "working" }].flatMap((b) => [1, 2, 3].map((n) => [b, n]))) {
      const w = world([runOf(12, "stopped", builder), runOf(13, "running", { terminal: "t3" })], { t2: OWN, t3: OWN });
      let changed = false;
      during("t2", () => { changed = true; return change(w); }, nth);
      await w.r.endAgents();
      assert.ok(changed, `${what}, call ${nth}`);
      assert.deepEqual(kills(), [], `${what}, call ${nth}`);
      assert.equal(w.r.runs.get("12")?.nodes.builder.ended, undefined, what);
    }
  }
  reset();
});

test("a stopped run's parked chat ends once nothing shows it, and stays when it changes while the runner checks", async () => {
  const chat = { name: "af-12-builder", status: "blocked", made: 5000 };
  const w = world([runOf(12, "stopped", { ...REPLY, terminal: null })], { c9: chat });
  chatOpened("o1", "c9", "12:builder");
  await w.r.endAgents();
  chatClosed("o1");
  during("c9", () => { host.focused = () => ({ terminal: "c9", shown: null }); });
  await w.r.endAgents();
  assert.deepEqual(kills(), []);
  host.focused = () => null;
  during("c9", () => { w.live.set("c9", { name: "notes", status: "idle" }); });
  await w.r.endAgents();
  assert.deepEqual(kills(), [], "another terminal has the address");
  w.live.set("c9", chat);
  await w.r.endAgents();
  await w.r.endAgents();
  assert.deepEqual(kills(), ["c9"]);
  assert.equal(w.node(12).ended, undefined, "the node's own agent is not marked");
  reset();
});

test("an agent whose terminal does not end is not marked as ended, and the next pass tries again", async () => {
  const w = world([runOf(12, "stopped", REPLY)], { t2: OWN });
  const hc = host.hc;
  host.hc = async (args) => (args[0] === "kill" ? { code: 1, stdout: "", stderr: "busy" } : hc(args));
  await w.r.endAgents();
  assert.equal(w.node(12).ended, undefined);
  host.hc = hc;
  await w.r.endAgents();
  assert.equal(typeof w.node(12).ended, "number");
  assert.deepEqual(kills(), ["t2", "t2"]);
  reset();
});

test("a stopped Antigravity agent with no session saved ends once its session is found, and stays while it is not", async () => {
  const world2 = (found) => {
    const run = runOf(12, "needs", { ...REPLY, session: null });
    run.flow.nodes.find((d) => d.id === "builder").runtime = "antigravity";
    const w = world([run], { t2: OWN });
    const exec = host.exec, state = { found, searches: 0 };
    host.exec = async (bin, args = [], opts) => {
      if (bin !== "/bin/sh" || !String(args[1]).includes("head -n 1")) return exec(bin, args, opts);
      state.searches += 1;
      const hit = state.found && args.some((a) => String(a).includes("/wt/acme-12/.agent-flows/12/builder-1.md"));
      return { code: 0, stdout: hit ? "/home/me/.gemini/antigravity-cli/brain/agy-12/.system_generated/logs/transcript.jsonl\n" : "", stderr: "" };
    };
    return { w, state };
  };
  const yes = world2(true);
  await yes.w.r.command("stop:12");
  assert.equal(yes.w.node(12).session, "agy-12");
  assert.deepEqual(kills(), ["t2"]);
  assert.equal(typeof yes.w.node(12).ended, "number");
  const { w, state } = world2(false);
  await w.r.command("stop:12");
  const searches = state.searches;
  assert.ok(searches > 0);
  await w.r.endAgents();
  assert.equal(state.searches, searches, "it does not search in each pass");
  assert.deepEqual(kills(), [], "with no session its chat could not open again");
  assert.equal(w.node(12).ended, undefined);
  state.found = true;
  w.r.searched.set("12:builder", Date.now() - 61000);
  await w.r.endAgents();
  assert.deepEqual(kills(), ["t2"], "a later search finds it");
  reset();
});

// Continue after Stop ended the waiting agents.

/** Run 12, stopped with its waiting Builder ended, then continued at the Verifier; `t2` now names another terminal. */
async function continued(wait) {
  const w = world([runOf(12, "needs", wait)], { t2: OWN });
  await w.r.act({ action: "stop", run: "12" });
  assert.equal(typeof w.node(12).ended, "number");
  w.live.set("t2", { status: "working", made: 5000, argv: ["claude", "--session-id", "s-99"], cwd: "/w/other" });
  await w.r.act({ action: "continue", run: "12", node: "verifier", text: "Check the limits." });
  assert.equal(w.r.runs.get("12").status, "needs");
  assert.equal(w.node(12, "verifier").round, 1);
  assert.equal(opened().length, 1, "the Verifier's agent starts");
  w.tabs.push({ id: "b1", name: "#12 Verifier", terminal: "v1" });
  w.live.set("v1", { status: "working", made: Date.now() });
  return w;
}

test("a reply after Stop and a Continue at another node starts one new round of the node, and types nothing into a reused address", async () => {
  const w = await continued(REPLY);
  for (let i = 0; i < 3; i += 1) await w.r.tick();
  assert.equal(w.node(12).state, "needs", "the other terminal's status is not the Builder's");
  assert.equal(stateOf(defOf("builder"), w.node(12), w.r.runs.get("12").status).text, "● waits for your reply");
  await w.r.act({ action: "tell", run: "12", node: "builder", text: "100 a minute." });
  const n = w.node(12);
  assert.deepEqual([n.state, n.round, n.reply, n.ended, n.terminal], ["working", 2, undefined, undefined, null]);
  assert.deepEqual(w.sent, []);
  const tabs = opened().filter((x) => /Builder/.test(x.name));
  assert.equal(tabs.length, 1, "one agent starts");
  assert.deepEqual(tabs[0].argv.slice(tabs[0].argv.indexOf("--resume"), tabs[0].argv.indexOf("--resume") + 2), ["--resume", "s-12"]);
  assert.match(w.files.get(`/wt/acme-12/${pathsOf(w.r.runs.get("12"), "builder", 2).brief}`), /## Note from the person\n\n100 a minute\./);
  assert.ok(w.live.has("t2"), "the other terminal stays");
  assert.deepEqual(w.r.problems, []);
  reset();
});

test("Try again for an ended agent continues the run at the node once; for a live one it stays a retry", async () => {
  const w = await continued(WAITS["API error"]);
  await assert.rejects(w.r.act({ action: "retry", run: "12", node: "builder" }), /no longer stopped/, "a retry has no terminal to type in");
  const { ed } = editorOf([...w.r.runs.values()]);
  const acts = [];
  ed.runner = () => w.r;
  ed.route = (x) => { acts.push(x); return w.r.serial(() => w.r.act(x)); };
  const click = () => walk(ed.render(tones, focus, null)).find((e) => e.$id === "stop-retry-12-builder").handlers.on_mouse_down({}, cxOf());
  click();
  click();
  await w.r.serial(async () => {});
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(acts, [{ action: "continue", run: "12", node: "builder", text: TRY_AGAIN }]);
  const n = w.node(12);
  assert.deepEqual([n.state, n.round, n.agent, n.notes], ["working", 2, null, []]);
  assert.equal(opened().filter((x) => /Builder/.test(x.name)).length, 1);
  assert.deepEqual(w.sent, []);
  assert.ok(!ids(ed.render(tones, focus, null)).includes("stop-retry-12-builder"), "the card goes");
  assert.equal(ed.flash, "");

  const gone = editorOf([runOf(14, "needs", { ...WAITS["API error"], terminal: null })]);
  walk(gone.ed.render(tones, focus, null)).find((e) => e.$id === "stop-retry-14-builder").handlers.on_mouse_down({}, cxOf());
  assert.equal(gone.routed[0].action, "continue", "a node that lost its address");
  const live = editorOf([runOf(14, "needs", WAITS["API error"])]);
  walk(live.ed.render(tones, focus, null)).find((e) => e.$id === "stop-retry-14-builder").handlers.on_mouse_down({}, cxOf());
  assert.deepEqual(live.routed, [{ action: "retry", run: "14", node: "builder" }]);
  reset();
});

test("no input goes to another terminal at a node's old address: reply, note, Try again, answer and new work", async () => {
  const others = [
    [{}, { made: 5000 }],
    [{ bound: undefined }, { made: 5000, argv: ["claude", "--session-id", "s-99"] }],
    [{ ended: 5 }, OWN],
  ];
  for (const [fields, term] of others) {
    const at = (wait) => world([runOf(12, "needs", { ...wait, ...fields })], { t2: { status: "idle", ...term } });
    const typed = () => callsOf("hc").map((c) => c[0]).filter((a) => ["send", "keys"].includes(a[0]));
    for (const wait of [REPLY, { state: "working" }]) {
      const w = at(wait);
      await w.r.act({ action: "tell", run: "12", node: "builder", text: "100 a minute." });
      assert.deepEqual(typed(), []);
    }
    const api = at(WAITS["API error"]);
    await assert.rejects(api.r.act({ action: "retry", run: "12", node: "builder" }), /no longer stopped/);
    assert.deepEqual(typed(), []);
    const asks = at(WAITS.question);
    await assert.rejects(asks.r.act({ action: "answer", run: "12", node: "builder", option: 0 }), /no longer open/);
    assert.deepEqual(typed(), []);
    const next = at({ state: "done" });
    await next.r.act({ action: "continue", run: "12", node: "builder", text: "Add a 429 test." });
    assert.deepEqual(typed(), []);
    assert.equal(opened().length, 1, "a new terminal opens the session again");
  }
  const own = world([runOf(12, "needs", REPLY)], { t2: OWN });
  await own.r.act({ action: "tell", run: "12", node: "builder", text: "100 a minute." });
  assert.deepEqual(own.sent, [["t2", "100 a minute."]], "its own terminal still gets the reply");
  reset();
});

/** What was typed into terminals: hc send and hc keys. */
const typedIn = () => callsOf("hc").map((c) => c[0]).filter((a) => ["send", "keys"].includes(a[0]));

test("a tell to a stopped run whose agent stayed open continues the run: one new round, and its report counts", async () => {
  // Why the agent is still open after Stop: no bound, no session, or an open chat.
  const open = [["no bound", { bound: undefined }], ["no session", { session: null }], ["open chat", {}]];
  for (const [why, fields] of open) {
    for (const wait of [REPLY, WAITS.question, WAITS["API error"], { state: "working" }]) {
      if (why === "no bound" && !wait.asks && wait.state === "working") continue; // Its command line names its session, so Stop ends it.
      const where = `${why}, ${wait.state}`;
      const w = world([runOf(12, "stopped", { ...wait, ...fields })], { t2: { ...OWN, cwd: "/wt/acme-12", argv: ["claude", "--session-id", "s-12"] } });
      if (why === "open chat") chatOpened("o1", "t2", "12:builder");
      await w.r.endAgents();
      assert.ok(w.live.has("t2"), `${where}: the agent stays open after Stop`);
      w.files.set(`${DATA}/requests/tell.json`, JSON.stringify({ action: "tell", run: "12", node: "builder", text: "100 a minute." }));
      await w.r.tick();
      const run = w.r.runs.get("12"), n = w.node(12), paths = pathsOf(run, "builder", 2);
      assert.deepEqual([run.status, n.state, n.round, n.reply], ["running", "working", 2, undefined], where);
      assert.match(w.files.get(`/wt/acme-12/${paths.brief}`), /## Note from the person\n\n100 a minute\./, where);
      assert.deepEqual(w.sent, [["t2", `Read and follow the brief in /wt/acme-12/${paths.brief}.`]], `${where}: the terminal gets the brief, not the bare text`);
      assert.deepEqual(opened(), [], `${where}: no second agent starts`);
      w.live.get("t2").status = "working";
      await w.r.tick();
      w.files.set(`/wt/acme-12/${paths.report}`, JSON.stringify({ pr: "https://github.com/acme/api/pull/12", done: "ready" }));
      w.live.get("t2").status = "idle";
      await w.r.tick();
      assert.equal(w.node(12).state, "done", `${where}: the runner reads the new round's report`);
      assert.deepEqual(w.r.problems, [], where);
      chatClosed("o1");
    }
  }
  reset();
});

test("a retry or an answer types nothing into the open terminal of a stopped or done run", async () => {
  const asks = [
    [WAITS["API error"], { action: "retry" }],
    [WAITS.question, { action: "answer", option: 0 }],
    [WAITS.question, { action: "answer", option: 0, ask: ASK.id }],
  ];
  for (const status of ["stopped", "done"]) {
    for (const [wait, ask] of asks) {
      const before = runOf(12, status, { ...wait, bound: undefined });
      const w = world([before], { t2: { ...OWN, status: ask.action === "retry" ? "error" : "blocked" } });
      const file = { ...ask, run: "12", node: "builder" };
      await assert.rejects(w.r.act(file), new RegExp(`Run #12 is ${status}\\. Continue it first\\.`));
      assert.deepEqual(w.r.runs.get("12"), before, "the run keeps its state");
      w.files.set(`${DATA}/requests/late.json`, JSON.stringify(file));
      await w.r.tick();
      assert.match(w.r.problems.join(), new RegExp(`Run #12 is ${status}`), "a request file shows why");
      assert.deepEqual(typedIn(), [], `${ask.action}, ${status}`);
    }
  }
  reset();
});

test("a click that waits in the queue while the run stops types nothing", async () => {
  for (const [wait, ask] of [[WAITS["API error"], { action: "retry" }], [WAITS.question, { action: "answer", option: 0 }]]) {
    const w = world([runOf(12, "needs", { ...wait, bound: undefined })], { t2: { ...OWN, status: "blocked" } });
    const stop = w.r.command("stop:12");
    const click = w.r.serial(() => w.r.act({ ...ask, run: "12", node: "builder" }));
    await assert.rejects(click, /Run #12 is stopped/);
    await stop;
    assert.ok(w.live.has("t2"));
    assert.deepEqual(typedIn(), [], ask.action);
  }
  reset();
});

test("a waiting node of an active run drops an address that names another terminal, so its status changes nothing", async () => {
  const w = world([runOf(12, "needs", { ...REPLY, bound: undefined })], { t2: { status: "working", made: 5000, argv: ["claude", "--session-id", "s-99"] } });
  await w.r.tick();
  assert.deepEqual([w.node(12).state, w.node(12).terminal], ["needs", null]);
  assert.equal(callsOf("notify").length, 0);
  assert.ok(w.live.has("t2"));
  reset();
});

test("the chat of a stopped run's ended agent opens its session, not the terminal that has its old address now", async () => {
  for (const [fields, term] of [[{ ended: 5 }, OWN], [{}, { status: "idle", made: 5000 }]]) {
    const w = world([runOf(12, "stopped", { ...REPLY, ...fields })], { t2: term });
    setRunner(w.r);
    const hc = host.hc;
    host.hc = async (args) => (args[0] === "run" ? { code: 0, stdout: JSON.stringify({ address: "c1" }), stderr: "" } : hc(args));
    const got = await agentChat(w.r.runs.get("12"), "builder", { sleep: async () => {} }, w.r);
    assert.deepEqual([got.terminal, got.resumed], ["c1", true]);
    assert.ok(callsOf("hc").some((c) => c[0][0] === "run" && c[0].includes("--resume") && c[0].includes("s-12")));
  }
  setRunner(null);
  reset();
});

test("another mod's sidebar gets no ended agent of a stopped run whose address another terminal has", () => {
  const w = world([runOf(12, "stopped", { ...REPLY, ended: 5 })], { t2: OWN });
  setShared("agent-flows.runs", null);
  w.r.shareTabs();
  assert.deepEqual(shared("agent-flows.runs"), []);
  reset();
});
