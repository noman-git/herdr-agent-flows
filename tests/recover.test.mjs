import { test } from "node:test";
import assert from "node:assert/strict";
import { callsOf, host } from "herdr";
import { fateOf, nextPass, resumeSummary } from "../mods/agent-flows/recover.js";
import { apply, sentence } from "../mods/agent-flows/run.js";
import { DATA, WT, startWorld } from "./support/startworld.mjs";

const TERM = { address: "t2", created: 100, pid: 7, holder: "h1" };
const live = (more) => ({ address: "t2", state: "live", created_ms: 100, pid: 7, foreground: { argv: ["claude"] }, reason: null, ...more });
const over = (reason, more) => ({ address: "t2", state: "finished", created_ms: 100, pid: 7, reason, ...more });
const SHELL = { foreground: { argv: ["/bin/zsh", "-li"] } };
const kind = (info, more) => fateOf(TERM, info, { gone: true, ...more }).kind;
/** The notices of the queue; startWorld keeps the runner's toasts in `errors`. */
const toasts = (w) => w.errors.filter((text) => /resumes \d/.test(text));
const PASS = `${DATA}/runner-pass.json`;

test("fateOf: which records count as a loss", () => {
  assert.equal(kind(live()), "alive");
  assert.equal(kind(live({ pid: 9 })), "alive", "Herdr resumed the agent in a new process");
  assert.equal(kind(live({ pid: 9, ...SHELL })), "lost");
  assert.equal(kind(live(SHELL)), "ended", "the same process: the agent ended and left its shell");
  for (const reason of ["server_stop", "holder_lost", "stopped_by_restart"]) assert.equal(kind(over(reason)), "lost", reason);
  assert.equal(kind(over("signaled", { keep: true })), "lost");
  assert.equal(kind(over("signaled", { keep: false })), "unsure");
  assert.equal(kind(over("host_shutdown")), "unsure");
  assert.equal(kind(over("host_shutdown"), { windows: true }), "lost");
  assert.equal(kind(over("killed", { finished_ms: 5000 }), { pass: 5000 }), "ended", "also just before the shutdown");
  for (const info of [null, live({ created_ms: 101 }), over(null), over("new_reason")]) assert.equal(kind(info), "unsure");
  assert.equal(fateOf(TERM, null, { gone: false }).kind, "ended");
});

test("fateOf: an exit counts as a loss within 10 s of the last pass or of another lost terminal, the limit included", () => {
  const at = (ms) => over("exited", { finished_ms: ms });
  for (const ms of [40000, 50000, 60000]) assert.equal(kind(at(ms), { pass: 50000 }), "lost", String(ms));
  for (const ms of [39999, 60001]) assert.equal(kind(at(ms), { pass: 50000 }), "unsure", String(ms));
  assert.equal(kind(at(60000), { others: [50000] }), "lost");
  assert.equal(kind(at(60001), { others: [50000] }), "unsure");
  assert.equal(kind(at(60000)), "unsure", "no pass record");
  assert.equal(kind(at(50000), { pass: 50000, gone: false }), "ended", "the holder still runs");
});

test("nextPass keeps the last pass of an earlier holder until it is decided", () => {
  const h = (holder, ...all) => ({ holder, holders: new Set([holder, ...all]) });
  const a = nextPass(null, h("h1"), 1000);
  assert.deepEqual(a, { holder: "h1", at: 1000, since: null, before: [] });
  const b = nextPass(a, h("h2"), 90000);
  assert.deepEqual(b, { holder: "h2", at: 90000, since: 90000, before: [{ holder: "h1", at: 1000 }] });
  assert.deepEqual(nextPass(b, h("h2"), 93000).before, b.before);
  assert.deepEqual(nextPass(b, h("h2"), 93000, () => false), { holder: "h2", at: 93000, since: 90000, before: [] });
  assert.equal(nextPass(a, h("h2", "h1"), 2000).since, null, "the old holder still runs");
  for (const before of ["x", 7, {}, null, [null, "x"]]) assert.deepEqual(nextPass({ ...a, before }, h("h2"), 90000).before, b.before, "a damaged file");
});

test("a reason becomes one sentence, also with no text or with its own full stop", () => {
  assert.deepEqual(["its worktree is gone", "Codex is not installed.", "", null].map(sentence), ["Its worktree is gone.", "Codex is not installed.", "", ""]);
  const w = startWorld(), started = w.approval();
  w.end();
  for (const [why, body] of [["", "Agent Flows does not know the reason."], ["Codex is not installed.", "Codex is not installed."]]) {
    const run = structuredClone(started);
    run.status = "running";
    Object.assign(run.nodes.builder, { state: "working", round: 1, terminal: "t2", tab: "#14 Builder", bound: 1, term: TERM, recover: { state: "queued", round: 1, at: 1, batch: 1, term: TERM } });
    const got = apply(run, { type: "not-resumed", node: "builder", why }, 2), n = got.run.nodes.builder;
    assert.equal(got.effects.find((e) => e.kind === "notify").body, body);
    assert.doesNotMatch(n.problem, /\.\.|: \./);
    assert.deepEqual([n.terminal, n.tab, n.term, n.recover.term], [null, null, undefined, TERM]);
  }
});

/** Runs with the Builder at work in round 1 in terminal b<number>, with a holder, after two passes. */
async function working(t, { runs = [14], keep = false, change = () => {}, config = null } = {}) {
  const w = startWorld();
  t.after(w.end);
  w.holder = "h1";
  if (config) w.files.set(`${DATA}/config.json`, JSON.stringify(config));
  runs.forEach((no, i) => {
    w.approval(no, (run) => {
      Object.assign(run.nodes.ok, { state: "done", held: null });
      Object.assign(run.nodes.builder, { state: "working", round: 1, terminal: `b${no}`, bound: w.clock.t, tab: `#${no} Builder`, session: `s-b${no}`, sessionRound: 1, seen: "working" });
      run.status = "running";
      change(run);
    });
    w.sessions.add(`s-b${no}`);
    w.terms.set(`b${no}`, { address: `b${no}`, name: null, state: "live", argv: ["claude"], agent: true, status: "working", created_ms: w.clock.t - 5, turn: 1, pid: 100 + i, keep });
    if (keep) w.tabs.push({ id: `kept-${no}`, name: `#${no} Builder`, terminal: `b${no}` });
  });
  await w.load();
  w.loop();
  await w.advance(6100);
  return w;
}
const states = (w, ...runs) => runs.map((no) => w.node("builder", no).recover?.state ?? w.node("builder", no).state);
const report = (w, no = 14, round = 1) => w.files.set(`${WT}/.agent-flows/${no}/builder-${round}.json`, JSON.stringify({ pr: "https://github.com/acme/api/pull/7" }));

test("a working node saves the identity of its terminal, and each pass saves its time", async (t) => {
  const w = await working(t);
  assert.deepEqual(w.saved().nodes.builder.term, { address: "b14", created: w.terms.get("b14").created_ms, pid: 100, holder: "h1" });
  const at = JSON.parse(w.files.get(PASS)).at;
  assert.equal(JSON.parse(w.files.get(PASS)).holder, "h1");
  await w.advance(3000);
  assert.equal(JSON.parse(w.files.get(PASS)).at, at + 3000);
});

test("lost agents are resumed one at a time in their own session and round, with one notice", async (t) => {
  const w = await working(t, { runs: [14, 15, 16] });
  w.crash();
  let most = 0;
  await w.restart();
  for (let i = 0; i < 20; i += 1) {
    await w.advance(1500);
    most = Math.max(most, states(w, 14, 15, 16).filter((s) => s === "starting").length);
  }
  assert.equal(most, 1, "one at a time");
  assert.deepEqual(toasts(w), ["Agent Flows resumes 3 agents"]);
  assert.equal(w.agents.length, 3);
  for (const no of [14, 15, 16]) {
    const n = w.node("builder", no), a = w.agents.find((x) => x.argv.includes(`s-b${no}`));
    assert.ok(a.argv.includes("--resume"));
    assert.match(a.task, new RegExp(`round 1\\. Continue the same round.*/\\.agent-flows/${no}/builder-1\\.md`));
    assert.deepEqual([n.state, n.round, n.session, n.recover, n.terminal], ["working", 1, `s-b${no}`, undefined, a.address]);
    assert.deepEqual(w.briefs(no), [], "no new brief");
  }
  assert.deepEqual(resumeSummary(w.r.list()), { ok: [16, 15, 14].map((run) => ({ run, title: "Builder" })), bad: [], total: 3 });
  await w.restart();
  await w.advance(30000);
  assert.equal(w.agents.length, 3, "a reload starts nothing again");
  assert.equal(toasts(w).length, 1);
});

test("a reload, a new app on the same core, and a crash of only the core start nothing", async (t) => {
  const w = await working(t, { runs: [14, 15] });
  await w.restart();
  await w.advance(20000);
  await w.restart();
  await w.advance(20000);
  assert.equal(w.agents.length, 0);
  assert.deepEqual(states(w, 14, 15), ["working", "working"]);
  assert.equal(toasts(w).length, 0);
});

test("a kept tab with a new shell is a loss, and its tab closes when the space has another one", async (t) => {
  const w = await working(t, { keep: true });
  w.terms.get("b14").keep = true;
  if (!w.tabs.length) w.tabs.push({ id: "kept-14", name: "#14 Builder", terminal: "b14" });
  w.crash();
  await w.restart();
  await w.advance(20000);
  assert.equal(w.agents.length, 1);
  assert.ok(callsOf("run").some((c) => c[0] === "tab.close" && c[1].id === "kept-14"));
  assert.equal(w.node().state, "working");
});

test("the leftover shell stays when its tab is the last one of the space", async (t) => {
  const w = await working(t, { keep: true });
  w.terms.get("b14").keep = true;
  if (!w.tabs.length) w.tabs.push({ id: "kept-14", name: "#14 Builder", terminal: "b14" });
  w.crash();
  await w.restart();
  host.spaces = () => [{ id: "s1", name: "api", folder: "/r", tabs: w.tabs.filter((x) => x.id === "kept-14").map(({ id, name }) => ({ id, name })) }];
  await w.advance(9000);
  assert.ok(!callsOf("run").some((c) => c[0] === "tab.close"));
});

test("an agent that ended into its shell in the same process stays ended", async (t) => {
  const w = await working(t, { keep: true });
  Object.assign(w.terms.get("b14"), { agent: false, status: null });
  await w.advance(9000);
  assert.equal(w.node().state, "needs");
  assert.match(w.node().problem, /terminal ended before it wrote a report/);
  w.crash();
  await w.restart();
  await w.advance(20000);
  assert.equal(w.agents.length, 0, "an exit that the runner handled is never a loss");
});

test("an agent that Herdr itself started again in its tab is kept, with its new process", async (t) => {
  const w = await working(t, { keep: true });
  if (!w.tabs.length) w.tabs.push({ id: "kept-14", name: "#14 Builder", terminal: "b14" });
  w.terms.get("b14").keep = true;
  w.crash();
  Object.assign(w.terms.get("b14"), { agent: true, status: "idle" });
  await w.restart();
  await w.advance(20000);
  assert.equal(w.agents.length, 0);
  assert.deepEqual([w.node().term.pid, w.node().term.holder], [w.terms.get("b14").pid, "h2"]);
});

test("a terminal that a person closed just before the shutdown stays ended", async (t) => {
  const w = await working(t);
  Object.assign(w.terms.get("b14"), { state: "finished", status: null, reason: "killed", finished_ms: w.clock.t });
  w.crash();
  await w.restart();
  await w.advance(20000);
  assert.equal(w.agents.length, 0);
  assert.equal(w.node().state, "needs");
});

test("an exit at the shutdown is resumed by the last pass, also after a night, and one long before is not", async (t) => {
  for (const [ago, launches] of [[0, 1], [60000, 0]]) {
    const w = await working(t);
    const at = JSON.parse(w.files.get(PASS)).at;
    Object.assign(w.terms.get("b14"), { state: "finished", status: null, reason: "exited", exit_code: 0, finished_ms: at + 10000 - ago });
    w.crash();
    w.clock.t += 9 * 3600 * 1000;
    await w.restart();
    await w.advance(30000);
    assert.equal(w.agents.length, launches, `${ago} ms`);
    if (!launches) assert.match(w.node().recover.why, /cannot tell why/);
    w.end();
  }
});

test("an exit with no pass near it is resumed when another terminal of the same holder was lost then", async (t) => {
  for (const [reason, launches] of [["holder_lost", 2], ["stopped_by_restart", 1]]) {
    const w = await working(t, { runs: [14, 15] });
    w.files.delete(PASS);
    w.clock.t += 60000;
    Object.assign(w.terms.get("b14"), { state: "finished", status: null, reason: "exited", finished_ms: w.clock.t - 10000 });
    w.crash(reason);
    await w.restart();
    await w.advance(60000);
    assert.equal(w.agents.length, launches, reason);
    w.end();
  }
});

test("a node that waits for you keeps its question and starts nothing; your reply goes into its own session and round", async (t) => {
  const ask = { id: "q1", state: "asks", text: "Which currency does the acme invoice use?", questions: [{ header: "Currency", options: [{ label: "Euro" }, { label: "Dollar" }] }] };
  const w = await working(t, { runs: [14, 15] });
  for (const [no, more] of [[14, { asks: true, ask, seen: "blocked" }], [15, { state: "needs", reply: { id: "1:1:", text: "Euro or Dollar?", asks: true } }]]) {
    Object.assign(w.r.runs.get(String(no)).nodes.builder, more);
    w.r.runs.get(String(no)).status = "needs";
    w.terms.get(`b${no}`).status = no === 14 ? "blocked" : "done";
    await w.r.save(w.r.runs.get(String(no)));
  }
  w.crash();
  await w.restart();
  await w.advance(12000);
  await w.restart();
  await w.advance(12000);
  assert.equal(w.agents.length, 0);
  assert.equal(toasts(w).length, 0);
  assert.deepEqual(w.node().ask, ask);
  assert.ok(w.node().asks && w.node().detached);
  assert.equal(w.node("builder", 15).reply.text, "Euro or Dollar?");
  const { agentChat } = await import("../mods/agent-flows/pane.js");
  const hc = host.hc;
  host.hc = async (args) => (args[0] === "run" ? { code: 0, stdout: '{"address":"c1"}', stderr: "" } : hc(args));
  for (const no of ["14", "15"]) {
    const chat = await agentChat(w.r.runs.get(no), "builder", { sleep: async () => {} }, w.r);
    assert.deepEqual([chat.terminal, chat.resumed], ["c1", true], "Chat opens its session again");
  }
  host.hc = hc;
  for (const no of ["14", "15"]) await w.act({ action: "tell", run: no, node: "builder", text: "Euro" });
  await w.advance(12000);
  assert.deepEqual(w.agents.map((a) => a.task), ["Euro", "Euro"]);
  for (const no of [14, 15]) {
    const n = w.node("builder", no);
    assert.deepEqual([n.state, n.round, n.asks, n.reply, n.detached], ["working", 1, false, undefined, undefined]);
  }
});

test("a report that a detached node's chat writes ends its round", async (t) => {
  const w = await working(t);
  Object.assign(w.r.runs.get("14").nodes.builder, { asks: true, ask: { id: "q", text: "Which?" }, seen: "blocked" });
  w.terms.get("b14").status = "blocked";
  await w.r.save(w.r.runs.get("14"));
  w.crash();
  await w.restart();
  await w.advance(9000);
  assert.ok(w.node().detached);
  report(w);
  await w.advance(6000);
  assert.equal(w.node().state, "done");
  assert.equal(w.node().detached, undefined);
});

test("autoResume false starts nothing and gives each lost agent a card", async (t) => {
  const w = await working(t, { runs: [14, 15], config: { autoResume: false } });
  w.crash();
  await w.restart();
  await w.advance(20000);
  assert.equal(w.agents.length, 0);
  assert.equal(toasts(w).length, 0);
  assert.deepEqual(states(w, 14, 15), ["failed", "failed"]);
  assert.match(w.node().problem, /autoResume in config\.json is false/);
  await w.act({ action: "continue", run: "14", node: "builder", text: "Carry on." });
  await w.advance(6000);
  assert.deepEqual([w.node().round, w.node().state, w.node().recover, w.agents.length], [2, "working", undefined, 1]);
});

test("an agent that cannot go on gets the reason, and the queue goes on", async (t) => {
  const cases = [
    [(w) => w.sessions.delete("s-b14"), /session file is gone/],
    [(w) => { w.r.runs.get("14").nodes.builder.session = null; }, /did not find its session/],
    [(w) => { w.r.runs.get("14").worktree = "/home/me/none"; }, /worktree|folder/],
    [(w) => { w.r.runs.get("14").spaceId = "s9"; }, /space "api" is closed/],
  ];
  for (const [change, why] of cases) {
    const w = await working(t, { runs: [14, 15] });
    change(w);
    await w.r.save(w.r.runs.get("14"));
    w.crash();
    await w.restart();
    await w.advance(30000);
    assert.match(w.node().recover?.why ?? "", why);
    assert.equal(w.agents.length, 1, String(why));
    assert.equal(w.node("builder", 15).state, "working");
    w.end();
  }
});

test("an agent that does not start in 2 minutes gives its place to the next one, and its late tab starts nothing", async (t) => {
  const w = await working(t, { runs: [14, 15] });
  w.crash();
  w.modes.push("hold", "never", "never");
  await w.restart();
  await w.advance(160000);
  assert.equal(states(w, 14)[0], "failed");
  assert.equal(w.agents.length, 1);
  w.held.forEach((open) => open());
  await w.advance(9000);
  assert.equal(w.agents.length, 1);
});

test("a report on disk ends the round and no agent starts", async (t) => {
  const w = await working(t);
  report(w);
  w.r.over = true;
  w.crash();
  await w.restart();
  await w.advance(20000);
  assert.equal(w.node().state, "done");
  assert.equal(w.started().length, 0);
});

test("a Stop while agents wait in the queue starts none of them", async (t) => {
  const w = await working(t, { runs: [14, 15] });
  w.crash();
  w.modes.push("hold");
  await w.restart();
  await w.advance(7000);
  assert.deepEqual(states(w, 14, 15), ["starting", "queued"]);
  for (const run of ["14", "15"]) await w.act({ action: "stop", run });
  w.held.forEach((open) => open());
  await w.advance(30000);
  assert.equal(w.agents.length, 0);
  for (const no of [14, 15]) assert.equal(w.node("builder", no).recover, undefined);
});

test("a reload while an agent resumes starts it once", async (t) => {
  for (const mode of ["open", "hold"]) {
    const w = await working(t);
    w.crash();
    w.modes.push(mode);
    await w.restart();
    await w.advance(3500);
    await w.restart();
    await w.advance(3000);
    w.held.forEach((open) => open());
    await w.advance(120000);
    assert.equal(w.agents.length, 1, mode);
    assert.equal(w.node().state, "working");
    w.end();
  }
});

test("a second restart during a recovery resumes the agent again, once", async (t) => {
  const w = await working(t);
  w.crash();
  await w.restart();
  await w.advance(9000);
  assert.equal(w.agents.length, 1);
  w.crash();
  await w.restart();
  await w.advance(30000);
  assert.equal(w.agents.length, 2);
  assert.equal(w.node().state, "working");
  assert.equal(w.node().round, 1);
});

test("a start that no agent took goes on with its own brief and claim after a restart, in the queue", async (t) => {
  const w = await working(t, { runs: [14, 15], change: (run) => {
    if (run.number !== 15) return;
    Object.assign(run.nodes.builder, { round: 0, state: "idle", terminal: null, tab: null, session: null });
    run.nodes.ok.state = "waiting";
    run.nodes.ok.held = { name: "plan", type: "plan", value: ".plans/burst.md", from: "planner" };
    run.status = "needs";
  } });
  w.modes.push("hold");
  await w.act({ action: "approve", run: "15", node: "ok" });
  await w.advance(1000);
  const no = w.node("builder", 15).start.no;
  w.crash();
  await w.restart();
  await w.advance(60000);
  assert.deepEqual(toasts(w), ["Agent Flows resumes 2 agents"]);
  assert.equal(w.started(15).length, 1);
  assert.deepEqual(w.briefs(15), ["builder-1.md"]);
  assert.ok([...w.files.keys()].includes(`${DATA}/starts/15/builder-1-${no}`));
  assert.equal(w.agents.length, 2);
});

test("a brief that was being typed when Herdr stopped is not sent again", async (t) => {
  const w = await working(t);
  const run = w.r.runs.get("14");
  run.nodes.builder.start = { round: 1, no: 1, tries: 1, at: w.clock.t, attempts: [], brief: "x", note: "", task: "Read it.", resume: true, sending: w.clock.t, turn: 1 };
  run.nodes.builder.starts = 1;
  await w.r.save(run);
  w.r.over = true;
  w.crash();
  w.clock.t += 60000;
  await w.restart();
  await w.advance(30000);
  assert.equal(w.agents.length, 0);
  assert.match(w.node().recover.why, /may not have it/);
});

test("a message for a lost agent waits for it", async (t) => {
  const w = await working(t, { runs: [14, 15], change: (run) => { run.flow.nodes.find((d) => d.id === "builder").busy = "now"; } });
  w.crash();
  w.modes.push("hold");
  await w.restart();
  await w.advance(7000);
  assert.deepEqual(states(w, 14, 15), ["starting", "queued"]);
  await w.act({ action: "continue", run: "15", node: "builder", text: "Name it burst." });
  assert.equal(w.agents.length, 0);
  w.held.forEach((open) => open());
  await w.advance(30000);
  assert.equal(w.agents.length, 2);
  assert.deepEqual(w.sent.map((s) => s[1]), ["Name it burst."]);
});

test("a message from you for a lost agent goes into its round, also when its node holds new input", async (t) => {
  const w = await working(t, { runs: [14, 15] });
  w.crash();
  w.modes.push("hold");
  await w.restart();
  await w.advance(7000);
  assert.deepEqual(states(w, 14, 15), ["starting", "queued"]);
  assert.notEqual(w.r.runs.get("15").flow.nodes.find((d) => d.id === "builder").busy, "now");
  await w.act({ action: "tell", run: "15", node: "builder", text: "Name it burst." });
  assert.deepEqual([w.node("builder", 15).recover.texts, w.node("builder", 15).notes ?? []], [["Name it burst."], []]);
  w.held.forEach((open) => open());
  await w.advance(30000);
  assert.deepEqual(w.sent.map((s) => s[1]), ["Name it burst."]);
  assert.deepEqual([w.node("builder", 15).state, w.node("builder", 15).round], ["working", 1]);
});

test("another agent at the address of a lost one is not read, and the node keeps no trace of it", async (t) => {
  const w = await working(t, { runs: [14, 15] });
  w.crash();
  w.modes.push("hold");
  for (const no of [14, 15]) w.terms.set(`b${no}`, { address: `b${no}`, name: null, state: "live", argv: ["claude"], agent: true, status: "blocked", created_ms: w.clock.t + 1000, turn: 9, pid: 900 + no, keep: false });
  const read = [], hc = host.hc;
  host.hc = async (args) => {
    if (args[0] === "read") read.push(args.at(-1));
    return hc(args);
  };
  const log = [], at = (x) => log.push([x.asks, x.reply, x.turn === 9, x.detached]);
  await w.restart();
  for (let i = 0; i < 5; i += 1) {
    await w.advance(3000);
    for (const no of [14, 15]) at(w.node("builder", no));
  }
  assert.deepEqual(read, []);
  for (const x of log) assert.deepEqual(x, [false, undefined, false, undefined]);
  assert.deepEqual(states(w, 14, 15), ["failed", "failed"], "Herdr has no record of the old terminals");
  assert.equal(w.terms.get("b14").status, "blocked");
});

test("a parked terminal with the address of a queued agent is not read while it waits", async (t) => {
  const w = await working(t, { runs: [14, 15] });
  w.crash();
  w.modes.push("hold", "never", "never");
  await w.restart();
  await w.advance(7000);
  assert.deepEqual(states(w, 14, 15), ["starting", "queued"]);
  w.terms.set("b15", { address: "b15", name: null, state: "live", argv: ["claude"], agent: true, status: "done", created_ms: w.clock.t, turn: 9, pid: 915, keep: false });
  await w.advance(6000);
  assert.deepEqual([w.node("builder", 15).recover.state, w.node("builder", 15).seen, w.node("builder", 15).reply], ["queued", "ended", undefined]);
});

test("a report that the chat of an agent that was not resumed writes ends its round, and its leftover shell closes", async (t) => {
  for (const keep of [false, true]) {
    const w = await working(t, { keep, config: { autoResume: false } });
    if (keep) {
      w.terms.get("b14").keep = true;
      if (!w.tabs.length) w.tabs.push({ id: "kept-14", name: "#14 Builder", terminal: "b14" });
    }
    w.crash();
    await w.restart();
    await w.advance(12000);
    assert.deepEqual([w.node().recover.state, w.node().terminal, w.node().tab, w.node().recover.term.address], ["failed", null, null, "b14"]);
    assert.equal(w.tabs.length, 0);
    report(w);
    await w.advance(6000);
    assert.equal(w.node().state, "done");
    w.end();
  }
});

test("an agent that took its start just before the shutdown is resumed by the last pass", async (t) => {
  const w = await working(t);
  const run = w.r.runs.get("14"), n = run.nodes.builder, at = JSON.parse(w.files.get(PASS)).at;
  delete n.term;
  Object.assign(n, { terminal: null, tab: "#14 Builder x", starts: 1 });
  n.start = { round: 1, no: 1, tries: 1, at, attempts: [{ id: "c1", tab: "#14 Builder x", at, holder: "h1" }], brief: "x", note: "", task: "Read it.", resume: false, session: { id: "s-b14", resume: false } };
  w.r.over = true;
  await w.r.save(run);
  w.files.set(`${DATA}/starts/14/builder-1-1`, "c1\n#14 Builder x\n");
  Object.assign(w.terms.get("b14"), { state: "finished", status: null, reason: "exited", finished_ms: at + 9000, argv: ["/bin/sh", "-c", "x", "agent-flows-start", `${DATA}/starts/14/builder-1-1`, "c1", "#14 Builder x", "claude"] });
  w.crash();
  w.clock.t += 60000;
  await w.restart();
  await w.advance(30000);
  assert.equal(w.agents.length, 1, w.node().recover?.why);
  assert.deepEqual([w.node().state, w.node().round, w.node().recover], ["working", 1, undefined]);
});

test("a runner that a newer build replaced decides and starts nothing", async (t) => {
  const w = await working(t);
  w.crash();
  const old = w.r;
  await w.restart();
  await Promise.all([w.advance(20000), old.recovery.next(null).catch(() => {})]);
  assert.equal(w.agents.length, 1);
});

test("a layout block with the runner prop starts the runner and draws nothing", async () => {
  const { openView } = await import("./support/canvasview.mjs");
  const { currentRunner } = await import("../mods/agent-flows/runner.js");
  const { view, cx, loops } = openView({ runner: true });
  const beats = [];
  await view.watchBlock({ ...cx, sleep: async (ms) => { beats.push(ms); if (beats.length === 3) view.closed = true; } });
  assert.ok(currentRunner());
  assert.equal(loops().length, 1, "one runner for all passes");
  assert.equal(view.editor, undefined);
  assert.ok(view.render(cx));
  await view.close();
});

test("a saved window with autoResume false closes before it starts the runner, and a block starts it", async () => {
  const { fakeHerdr } = await import("./support/windows.mjs");
  const herdr = fakeHerdr({ kept: { main: ["agent-flows.runner.main"] }, config: { autoResume: false }, blocks: { personal: "agent-flows" } });
  await herdr.start();
  assert.deepEqual([herdr.loops, herdr.closes], [0, ["agent-flows.runner.main"]]);
  await herdr.switchTo("personal");
  assert.deepEqual([herdr.loops, herdr.opens.length, herdr.closes.length], [1, 0, 1]);
  await herdr.end();
});

test("a runner view that closes while its layout stays, as on a quit or a reload, opens no window", async () => {
  const { fakeHerdr } = await import("./support/windows.mjs");
  const herdr = fakeHerdr({ kept: { main: ["agent-flows.runner.main"] } });
  await herdr.start();
  await herdr.end();
  assert.equal(herdr.opens.length, 0);
});
