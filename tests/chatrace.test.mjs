import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { calls, callsOf, host, reset } from "herdr";
import { Runner, setRunner } from "../mods/agent-flows/runner.js";
import { CHAT_WAIT_MS, agentChat, openAgentChat } from "../mods/agent-flows/pane.js";
import { chatClosed, chatOpened, holdChat, HOLD_MS, launchChat, releaseChat } from "../mods/agent-flows/chat.js";
import { apply, newRun, sessionRounds } from "../mods/agent-flows/run.js";
import { parse } from "../mods/agent-flows/flow.js";
import { claims } from "./support/claims.mjs";

const OLD = "019d5555-6666-7777-8888-999900001111";
const rollout = (id) => `/home/me/.codex/sessions/2026/12/22/rollout-2026-12-22T10-00-00-${id}.jsonl`;

/**
 * A runner with run 14 of Quick fix, whose Builder (Codex) has round 2 and the fields of `node`. `sessions` are the
 * Codex sessions on disk by id, each with the brief paths its first lines have. `live` holds the live terminals, `tabs` the tabs of space s1
 * with their terminals; hc run adds a live terminal, hc kill ends one.
 */
function world({ node = {}, status = "running", sessions = {} } = {}) {
  reset();
  chatClosed("overlay-1");
  releaseChat("t8", "c1", "c9", "af-14-builder");
  const flow = parse(readFileSync(new URL("../mods/agent-flows/examples/quick-fix.json", import.meta.url), "utf8")).flow;
  Object.assign(flow.nodes.find((n) => n.id === "builder"), { runtime: "codex", model: "", effort: "", permission: "" });
  const run = newRun({ id: "14", number: 14, flow, repo: "/r", text: "Fix the login redirect", worktree: "/wt", branch: "b", space: "api", now: 0 });
  Object.assign(run, { status, spaceId: "s1" });
  run.nodes.request.state = "done";
  Object.assign(run.nodes.builder, { state: "working", round: 2, tab: null, terminal: null, session: null, ...node });
  const live = new Map(), tabs = [];
  host.terminals = () => [...live].map(([address, t]) => ({ address, state: "live", program: { shell: false }, ...t }));
  host.spaces = () => [{ id: "s1", name: "api", folder: "/r", tabs: tabs.map(({ id, name }) => ({ id, name })) }];
  host.panes = () => tabs.filter((t) => t.terminal).map((t) => ({ pane: `p-${t.id}`, tab: t.id, terminal: t.terminal, status: live.get(t.terminal)?.status ?? null }));
  host.exec = async (bin, args = []) => {
    if (bin === "/bin/ps") return { code: 0, stdout: "", stderr: "" };
    const wanted = bin === "/bin/sh" ? String(args[4]) : null;
    const id = wanted && Object.keys(sessions).find((k) => k === wanted || sessions[k].includes(wanted));
    return { code: 0, stdout: id ? `${rollout(id)}\n` : "", stderr: "" };
  };
  const { claim } = claims();
  let made = 0;
  const hc = async (args) => {
    if (args[0] === "kill") live.delete(args[1]);
    if (args[0] === "run") {
      const address = `c${(made += 1)}`;
      live.set(address, { name: args[args.indexOf("--name") + 1], status: "idle" });
      return { code: 0, stdout: JSON.stringify({ address }), stderr: "" };
    }
    return { code: 0, stdout: "{}", stderr: "" };
  };
  host.hc = hc;
  const r = new Runner({ dataDir: "/data/agent-flows", modDir: "/mods/agent-flows" });
  r.cx = { sleep: async () => {} };
  r.save = async (x) => { r.runs.set(x.id, x); };
  r.runs.set("14", run);
  return { r, run, live, tabs, hc, claim, builder: () => r.runs.get("14").nodes.builder };
}
const verbs = (...names) => callsOf("hc").map((c) => c[0]).filter((a) => names.includes(a[0]));

test("a fresh round records where its session starts, and a continued session keeps its first round", () => {
  const { run } = world({ node: { round: 3, session: "s-3", sessionRound: 2 } });
  let next = apply(run, { type: "started", node: "builder", tab: "#14 Builder", terminal: null, session: "s-3", fresh: false }).run;
  assert.equal(next.nodes.builder.sessionRound, 2);
  assert.deepEqual(sessionRounds(next, "builder"), [3, 2]);
  next = apply(run, { type: "started", node: "builder", tab: "#14 Builder", terminal: null, session: null, fresh: true }).run;
  assert.equal(next.nodes.builder.session, null, "a runtime that makes its own id does not keep the old one");
  assert.deepEqual(sessionRounds(next, "builder"), [3]);
  next = apply(run, { type: "switch", node: "builder", runtime: "codex", restart: true }).run;
  assert.equal(next.nodes.builder.round, 4);
  assert.deepEqual(sessionRounds(next, "builder"), [4], "also before the new agent's tab opens");
  assert.deepEqual(sessionRounds({ nodes: { b: { round: 2 } } }, "b"), [2, 1], "a run saved before gives every round");
});

test("a fresh round never finds the session of the round before; a continued one still does", async () => {
  const sessions = { [OLD]: ["/wt/.agent-flows/14/builder-1.md"] };
  const fresh = world({ status: "done", node: { state: "done", sessionRound: 2 }, sessions });
  assert.equal(await fresh.r.findNodeTranscript(fresh.run, "builder"), null);
  await assert.rejects(agentChat(fresh.run, "builder", fresh.r.cx, fresh.r), /keeps no session to open again/);
  assert.equal(verbs("run").length, 0);

  const kept = world({ status: "done", node: { state: "done", sessionRound: 1 }, sessions });
  assert.equal((await kept.r.findNodeTranscript(kept.run, "builder"))?.sessionId, OLD);
  const got = await agentChat(kept.run, "builder", kept.r.cx, kept.r);
  assert.deepEqual(got, { terminal: "c1", resumed: true, turn: 0 });
  assert.ok(verbs("run")[0].includes(OLD));
  reset();
});

/** A cx whose sleep runs `at[ms]` once that much time has passed, and gives other work a turn. */
function clock(at = {}) {
  const c = { passed: 0, sleep: async (ms) => {
    const from = c.passed;
    c.passed += ms;
    for (const [t, f] of Object.entries(at)) if (Number(t) > from && Number(t) <= c.passed) await f();
    await new Promise((ok) => setImmediate(ok));
  } };
  return c;
}

test("a chat on a node that starts waits for the node's own terminal and saves its address before the dialog takes it", async () => {
  const w = world({ node: { round: 2, tab: "#14 Builder", sessionRound: 2 }, sessions: { [OLD]: ["/wt/.agent-flows/14/builder-1.md"] } });
  setRunner(w.r);
  const old = { ...w.run, nodes: { ...w.run.nodes, builder: { ...w.run.nodes.builder, state: "done", round: 1, sessionRound: 1, tab: null, session: OLD } } };
  let saved = null;
  host.run = (name) => { if (name === "terminal.park") saved = w.builder().terminal; };
  const cx = clock({ 1000: () => { w.live.set("t8", { name: null, status: "working" }); w.tabs.push({ id: "b1", name: "#14 Builder", terminal: "t8" }); } });
  await openAgentChat(old, "builder", "api", cx);
  assert.equal(saved, "t8", "the run has the address before the terminal leaves its tab");
  const [spec] = callsOf("openOverlay").at(-1);
  assert.equal(spec.layout.children[1].content.terminal, "t8", "the old copy of the run opens no old session");
  assert.equal(verbs("run").length, 0);
  assert.ok(cx.passed >= 1000 && cx.passed < CHAT_WAIT_MS);
  setRunner(null);
  reset();
});

test("a chat takes a terminal out of its tab only once its agent works on the task", async () => {
  const w = world({ node: { terminal: "t8", tab: "#14 Builder", bound: Date.now(), wake: { at: Date.now(), turn: 0 } } });
  w.live.set("t8", { status: "idle" });
  w.tabs.push({ id: "b1", name: "#14 Builder", terminal: "t8" });
  const cx = clock({ 750: () => { w.live.get("t8").status = "working"; } });
  assert.deepEqual(await agentChat(w.run, "builder", cx, w.r), { terminal: "t8", resumed: false, turn: 0 });
  assert.equal(cx.passed, 750);
  reset();
});

test("a chat on a node whose terminal does not come says that it is starting, and opens no session", async () => {
  for (const node of [{ tab: "#14 Builder" }, { terminal: "t2", session: OLD, tab: "#14 Builder" }]) {
    const w = world({ node, sessions: { [OLD]: ["/wt/.agent-flows/14/builder-1.md"] } });
    const cx = clock();
    await assert.rejects(agentChat(w.run, "builder", cx, w.r), (e) => e.level === "info" && /Builder in run #14 is starting\. Open its chat again/.test(e.message));
    assert.equal(cx.passed, CHAT_WAIT_MS);
    assert.equal(verbs("run", "kill").length, 0, "no parked session");
  }
  reset();
});

test("Chat on a node whose reply card you closed and whose terminal is gone opens its session at once", async () => {
  const w = world({ node: { terminal: null, session: OLD, tab: "#14 Builder", reply: { id: "2:1:1", text: "Done.", asks: false, closed: true, turn: null, at: 1 } }, sessions: { [OLD]: ["/wt/.agent-flows/14/builder-2.md"] } });
  const cx = clock();
  const chat = await agentChat(w.run, "builder", cx, w.r);
  assert.ok(chat.terminal);
  assert.ok(cx.passed < CHAT_WAIT_MS, "no wait for a start");
  assert.ok(verbs("run").some((args) => args.includes(OLD)), "it resumes the session");
  reset();
});

test("bindOwn saves nothing once the node moved on while it waited in the queue", async () => {
  const w = world({ node: { tab: "#14 Builder" } });
  w.live.set("t8", { status: "working" });
  w.tabs.push({ id: "b1", name: "#14 Builder", terminal: "t8" });
  let go;
  w.r.serial(() => new Promise((ok) => { go = ok; }));
  const bound = w.r.bindOwn("14", "builder");
  await new Promise((ok) => setImmediate(ok));
  await w.r.dispatch(w.run, { type: "switch", node: "builder", runtime: "codex", restart: false });
  w.builder().round = 3;
  go();
  await bound;
  assert.equal(w.builder().terminal, null);
  reset();
});

test("a chat of a deleted run says so", async () => {
  const w = world({ node: { state: "done", session: OLD }, sessions: { [OLD]: [] } });
  w.r.loaded = true;
  w.r.runs.clear();
  await assert.rejects(agentChat(w.run, "builder", w.r.cx, w.r), /Run #14 is deleted/);
  reset();
});

/** The Builder of run 14, ended with session OLD, with the terminal of its open chat in dialog overlay-1. */
async function chatting(node = {}) {
  const w = world({ status: "needs", node: { state: "failed", session: OLD, sessionRound: 1, round: 1, ...node }, sessions: { [OLD]: ["/wt/.agent-flows/14/builder-1.md"] } });
  w.r.cx = clock();
  host.closeOverlay = () => null;
  await openAgentChat(w.run, "builder", "api", clock(), w.r);
  assert.deepEqual([...w.live].map(([a, t]) => [a, t.name]), [["c1", "af-14-builder"]]);
  return w;
}
/** The hc verbs on terminals and the tabs opened, in order. */
const order = () => calls.filter((c) => (c[0] === "hc" && ["run", "kill"].includes(c[1][0])) || c[0] === "closeOverlay" || (c[0] === "run" && c[1] === "tab.new"))
  .map((c) => (c[0] === "hc" ? `${c[1][0]}${c[1][0] === "kill" ? ` ${c[1][1]}` : ""}` : c[0] === "run" ? c[1] : `close ${c[1]}`));

test("a switch closes the old dialog and ends its chat terminal before the new tab opens", async () => {
  const w = await chatting();
  await w.r.act({ action: "switch", run: "14", node: "builder", runtime: "claude", model: "opus", effort: "high" });
  assert.deepEqual(order(), ["run", "close overlay-1", "kill c1", "tab.new"]);
  assert.equal(w.live.size, 0);
  assert.equal(w.builder().sessionRound, 2);
  reset();
});

test("a fresh start and a resumed one both end the chat before their tab opens", async () => {
  for (const resume of [false, true]) {
    const w = await chatting();
    if (!resume) Object.assign(w.run.nodes.builder, { session: null });
    await w.r.dispatch(w.run, { type: "restart", node: "builder", text: "Read the brief." });
    assert.deepEqual(order(), ["run", "close overlay-1", "kill c1", "tab.new"]);
    assert.equal(w.builder().session, resume ? OLD : null);
    assert.equal(callsOf("run").find((c) => c[0] === "tab.new")[1].argv.includes("resume"), resume);
  }
  reset();
});

/** A world whose `hc run` waits until `go()`, with the chat's click made and its hc run called. */
async function lateLaunch() {
  const w = world({ status: "needs", node: { state: "failed", session: OLD, sessionRound: 1, round: 1 }, sessions: { [OLD]: ["/wt/.agent-flows/14/builder-1.md"] } });
  let go, asked;
  const gate = new Promise((ok) => { go = ok; }), called = new Promise((ok) => { asked = ok; });
  host.hc = async (args) => {
    if (args[0] === "run") { asked(); await gate; }
    return w.hc(args);
  };
  host.run = (name, args) => {
    if (name !== "tab.new" || !w.claim(args.argv)) return;
    w.live.set("t8", { name: null, status: "working" });
    w.tabs.push({ id: "b1", name: args.name, terminal: "t8" });
  };
  const chat = openAgentChat(w.run, "builder", "api", clock(), w.r);
  await called;
  return { ...w, go, chat };
}
const dialogTerminals = () => callsOf("openOverlay").map(([spec]) => spec.layout.children[1].content.terminal);

test("a chat launch that a switch overtakes ends its terminal, and the chat opens on the new agent", async () => {
  const w = await lateLaunch();
  w.r.cx = clock();
  w.r.cx.sleep = (ms) => (ms === 5000 ? new Promise(() => {}) : Promise.resolve());
  const switched = w.r.act({ action: "switch", run: "14", node: "builder", runtime: "claude", model: "opus" });
  await new Promise((ok) => setTimeout(ok, 20));
  assert.ok(!order().includes("tab.new"), "the new tab waits for the launch");
  w.go();
  await switched;
  await w.chat;
  assert.deepEqual(order(), ["run", "kill c1", "tab.new"]);
  assert.deepEqual([...w.live.keys()], ["t8"]);
  assert.deepEqual(dialogTerminals(), ["t8"], "no dialog of the old agent");
  assert.equal(w.builder().terminal, "t8");
  reset();
});

test("a chat launch that takes longer than the switch waits still ends its own terminal", async () => {
  const w = await lateLaunch();
  w.r.cx = { sleep: async () => {} };
  await w.r.act({ action: "switch", run: "14", node: "builder", runtime: "claude", model: "opus" });
  assert.ok(order().includes("tab.new"), "the switch goes on");
  w.go();
  await w.chat;
  assert.deepEqual(order().slice(-1), ["kill c1"]);
  assert.deepEqual([...w.live.keys()], ["t8"]);
  assert.deepEqual(dialogTerminals(), ["t8"]);
  reset();
});

test("a switch while the dialog is about to open leaves no old dialog", async () => {
  const w = world({ status: "needs", node: { state: "failed", session: OLD, sessionRound: 1, round: 1 }, sessions: { [OLD]: [] } });
  host.run = (name, args) => {
    if (name !== "tab.new" || !w.claim(args.argv)) return;
    w.live.set("t8", { name: null, status: "working" });
    w.tabs.push({ id: "b1", name: args.name, terminal: "t8" });
  };
  const listed = host.terminals;
  let hidden = true;
  host.terminals = () => listed().filter((t) => !hidden || t.name !== "af-14-builder");
  const cx = clock({ 1000: async () => { hidden = false; await w.r.act({ action: "switch", run: "14", node: "builder", runtime: "claude", model: "opus" }); } });
  await openAgentChat(w.run, "builder", "api", cx, w.r);
  assert.deepEqual(dialogTerminals(), ["t8"]);
  assert.deepEqual([...w.live.keys()], ["t8"]);
  reset();
});

test("a switch while the chat takes the agent out of its tab leaves no old dialog", async () => {
  const w = world({ node: { terminal: "t2", tab: "#14 Builder", session: OLD }, sessions: { [OLD]: [] } });
  w.live.set("t2", { name: null, status: "working" });
  w.tabs.push({ id: "b0", name: "#14 Builder", terminal: "t2" });
  host.run = (name, args) => {
    if (name === "terminal.park") w.tabs.length = 0;
    if (name !== "tab.new" || !w.claim(args.argv)) return;
    w.live.set("t8", { name: null, status: "working" });
    w.tabs.push({ id: "b1", name: args.name, terminal: "t8" });
  };
  const cx = clock({ 300: () => w.r.act({ action: "switch", run: "14", node: "builder", runtime: "claude", model: "opus" }) });
  await openAgentChat(w.run, "builder", "api", cx, w.r);
  assert.deepEqual(dialogTerminals(), ["t8"]);
  assert.deepEqual([...w.live.keys()], ["t8"]);
  reset();
});

test("two chats of one node at once start one terminal", async () => {
  const w = world({ status: "done", node: { state: "done", session: OLD }, sessions: { [OLD]: [] } });
  const got = await Promise.all([agentChat(w.run, "builder", clock(), w.r), agentChat(w.run, "builder", clock(), w.r)]);
  assert.deepEqual(got.map((g) => g.terminal), ["c1", "c1"]);
  assert.equal(verbs("run").length, 1);
  reset();
});

test("the end of a chat terminal leaves an address that Herdr gave to another terminal meanwhile", async () => {
  const w = await chatting();
  const exec = host.exec;
  host.exec = async (bin, args) => {
    if (bin === "/bin/ps") w.live.set("c1", { name: "notes", status: "idle" });
    return exec(bin, args);
  };
  await w.r.endChat(w.run, "builder");
  assert.equal(verbs("kill").length, 0);
  assert.equal(w.live.get("c1").name, "notes");
  reset();
});

test("a chat that a delete of its run overtakes leaves no terminal", async () => {
  const w = await lateLaunch();
  w.r.cx = { sleep: async () => {} };
  w.r.runs.get("14").where = "folder";
  await w.r.act({ action: "delete", run: "14" });
  w.go();
  await assert.rejects(w.chat, /Run #14 is deleted/);
  assert.equal(w.live.size, 0);
  assert.equal(dialogTerminals().length, 0);
  reset();
});

/** Run 14 with a chat terminal c9 of the Builder in `status`, and, with `own`, the Builder's own agent in t8. */
function parked({ status = "working", own = true, run = "running", node = {} } = {}) {
  const w = world({ status: run, node: { terminal: own ? "t8" : "t2", session: OLD, ...node } });
  if (own) w.live.set("t8", { name: null, status: "working" });
  w.live.set("c9", { name: "af-14-builder", status });
  return w;
}

test("a parked chat that works or waits for you ends when the node's agent runs in another terminal", async () => {
  for (const status of ["working", "blocked", "idle"]) {
    const w = parked({ status });
    await w.r.endAgents();
    assert.deepEqual([...w.live.keys()], ["t8"], status);
    assert.equal(w.builder().ended, undefined, "the node's own agent is not marked as ended");
  }
  const tab = parked({ node: { terminal: null, tab: "#14 Builder" } });
  tab.tabs.push({ id: "b1", name: "#14 Builder", terminal: "t8" });
  await tab.r.endAgents();
  assert.deepEqual([...tab.live.keys()], ["t8"], "also when the runner has not taken the terminal of its tab yet");
  reset();
});

test("a parked chat of a stopped run ends also while it works", async () => {
  const w = parked({ run: "stopped", own: false });
  await w.r.endAgents();
  assert.equal(w.live.size, 0);
  reset();
});

test("a parked chat stays while a dialog shows it, while it is in front, and while a chat holds it", async () => {
  const w = parked();
  chatOpened("o1", "c9", "14:builder");
  await w.r.endAgents();
  assert.ok(w.live.has("c9"), "its dialog is open");
  chatClosed("o1");
  for (const front of [{ terminal: "c9", shown: null }, { terminal: "t1", shown: "c9" }]) {
    host.focused = () => front;
    await w.r.endAgents();
    assert.ok(w.live.has("c9"), "it is in front");
  }
  host.focused = () => null;
  holdChat("af-14-builder");
  await w.r.endAgents();
  assert.ok(w.live.has("c9"), "a chat is about to show it");
  releaseChat("af-14-builder");
  holdChat("af-14-builder", Date.now() - HOLD_MS);
  await w.r.endAgents();
  assert.ok(!w.live.has("c9"), "the hold ran out");
  reset();
});

test("an ended agent's only chat stays while it works or waits for you, and ends once it rests", async () => {
  for (const status of ["working", "blocked"]) {
    const w = parked({ status, own: false, run: "done", node: { state: "done", ended: 5 } });
    await w.r.endAgents();
    assert.ok(w.live.has("c9"), status);
    w.live.set("t2", { name: null, program: { shell: true }, status: null });
    await w.r.endAgents();
    assert.ok(w.live.has("c9"), "a plain shell at the node's address is no agent");
    w.live.get("c9").status = "idle";
    await w.r.endAgents();
    assert.ok(!w.live.has("c9"));
  }
  reset();
});

test("a chat that opens while the pass ends another terminal is not ended", async () => {
  const w = parked({ status: "idle", run: "done", node: { state: "done" } });
  w.live.get("t8").status = "idle";
  const hc = host.hc;
  host.hc = async (args) => {
    if (args[0] === "kill" && args[1] === "t8") holdChat("af-14-builder");
    return hc(args);
  };
  await w.r.endAgents();
  assert.deepEqual([...w.live.keys()], ["c9"]);
  releaseChat("af-14-builder");
  reset();
});

test("Stop chat ends no terminal that a dialog shows, that has another name, or that ended", async () => {
  const w = parked();
  chatOpened("o1", "c9", "14:builder");
  await assert.rejects(w.r.stopChat("14", "builder", "c9"), /is open now\. Close it first/);
  chatClosed("o1");
  await assert.rejects(w.r.stopChat("14", "builder", "t8"), /has ended already/, "the node's own terminal is not its chat");
  await assert.rejects(w.r.stopChat("15", "builder", "c9"), /There is no run 15/);
  assert.equal(verbs("kill").length, 0);
  const hc = host.hc;
  host.hc = async (args) => (args[0] === "kill" ? { code: 1, stdout: "", stderr: "" } : hc(args));
  await assert.rejects(w.r.stopChat("14", "builder", "c9"), /did not end/);
  host.hc = hc;
  await w.r.stopChat("14", "builder", "c9");
  assert.deepEqual([...w.live.keys()], ["t8"]);
  reset();
});

test("two clicks on Chat while the agent starts open one dialog", async () => {
  const w = world({ node: { tab: "#14 Builder" } });
  setRunner(w.r);
  const cx = clock({ 1000: () => { w.live.set("t8", { status: "working" }); w.tabs.push({ id: "b1", name: "#14 Builder", terminal: "t8" }); } });
  const got = await Promise.all([openAgentChat(w.run, "builder", "api", cx), openAgentChat(w.run, "builder", "api", cx)]);
  assert.equal(callsOf("openOverlay").length, 1);
  assert.deepEqual([got[0], Boolean(got[1])], [null, true]);
  const late = world({ node: { tab: "#14 Builder" } });
  setRunner(late.r);
  const slow = clock();
  const both = await Promise.allSettled([openAgentChat(late.run, "builder", "api", slow), openAgentChat(late.run, "builder", "api", slow)]);
  assert.deepEqual(both.map((b) => b.status), ["fulfilled", "rejected"], "one click says that it is starting");
  setRunner(null);
  reset();
});

test("a chat start that never ends does not block the node's next chat for good", async () => {
  launchChat("99:builder", () => new Promise(() => {}), 0);
  assert.equal(await launchChat("99:builder", async () => "new", HOLD_MS), "new");
});
