import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callsOf, shared } from "herdr";
import { CANCELED, STOPPED, cancelArgv, claimPath, guardOf, guarded, isClaimPath, isTaken, isTryTab, parseClaim, tryTab } from "../mods/agent-flows/starts.js";
import { NOTES_KEPT } from "../mods/agent-flows/runner.js";
import { REVIVE, apply, takesStart } from "../mods/agent-flows/run.js";
import { DATA, WT, startWorld } from "./support/startworld.mjs";

const REPORT = { pr: "https://github.com/acme/api/pull/7" };
const NOTES = `${DATA}/runner-problems.json`;
const TEXT = "Resolve the conflict with main.";
const isBrief = (name) => (path) => path.endsWith(`/${name}.md`);
const isRun = (n) => (path) => path.endsWith(`/runs/${n}.json`);
const notes = (w) => JSON.parse(w.files.get(NOTES) ?? "[]");
const toasts = () => callsOf("notify").map((c) => c[0]);
const cont = (text = TEXT) => ({ action: "continue", run: "14", node: "builder", text });

/** A world with run 14 at its Approval, loaded and looping. */
async function ready(t, change, first = () => {}) {
  const w = startWorld();
  t.after(w.end);
  w.approval(14, change);
  await w.load();
  first(w);
  w.loop();
  return w;
}
/** Run 14 with its Builder done after round 1. */
const built = (node = {}) => (run) => {
  for (const id of ["ok", "builder", "verifier"]) run.nodes[id].state = "done";
  run.nodes.ok.held = null;
  Object.assign(run.nodes.builder, { round: 1, terminal: "old-b14", tab: "#14 Builder", session: "s-b14", sessionRound: 1, ...node });
  run.status = "needs";
};
/** A live terminal at `address`, the agent of the Builder's round 1, idle. */
const liveAgent = (w, address = "old-b14") => {
  w.terms.set(address, { address, name: null, state: "live", argv: ["claude", "--session-id", "s-b14"], agent: true, status: "idle", created_ms: 0, turn: 3 });
  w.tabs.push({ id: "old-tab", name: "#14 Builder", terminal: address });
};

// The guard and the cancel, with the real /bin/sh.

const dir = mkdtempSync(join(tmpdir(), "af starts "));
after(() => rmSync(dir, { recursive: true, force: true }));
const sh = ([bin, ...args]) => spawnSync(bin, args, { encoding: "utf8" });
const cancel = (file, stop) => { const [bin, args] = cancelArgv(file, stop); return sh([bin, ...args]); };
const echo = (...args) => ["/bin/sh", "-c", 'for a; do printf "<%s>" "$a"; done', "agent", ...args];
const odd = ["-i", "Read $HOME `date` \"and\" 'it'.\nLine 2", "", "ünï"];

test("the guard runs the agent of the first tab only, with its arguments byte for byte, and the second ends with code 0", () => {
  const file = claimPath(dir, "14", "builder", { round: 1, no: 1 });
  const first = sh(guarded(file, { id: "aaaa-1", tab: "#14 Builder aaaa" }, echo(...odd)));
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, odd.map((a) => `<${a}>`).join(""));
  assert.deepEqual(parseClaim(readFileSync(file, "utf8")), { id: "aaaa-1", tab: "#14 Builder aaaa" });
  const second = sh(guarded(file, { id: "bbbb-2", tab: "#14 Builder bbbb" }, echo("no")));
  assert.deepEqual([second.status, second.stdout, second.stderr], [0, "", ""]);
  assert.equal(parseClaim(readFileSync(file, "utf8")).id, "aaaa-1");
  assert.deepEqual(readdirSync(join(dir, "14")), ["builder-1-1"], "no temporary file stays");
});

test("a cancel before the tab stops it, and one after it keeps the agent's claim, or marks it stopped", () => {
  const file = claimPath(dir, "15", "builder", { round: 1, no: 1 });
  assert.equal(parseClaim(cancel(file).stdout).id, CANCELED);
  assert.equal(parseClaim(cancel(file, true).stdout).id, CANCELED, "a second cancel says the same");
  assert.equal(sh(guarded(file, { id: "aaaa-1", tab: "x" }, echo("no"))).stdout, "");
  const taken = claimPath(dir, "15", "builder", { round: 1, no: 2 });
  sh(guarded(taken, { id: "aaaa-1", tab: "x" }, echo("yes")));
  assert.equal(parseClaim(cancel(taken).stdout).id, "aaaa-1");
  assert.equal(parseClaim(readFileSync(taken, "utf8")).id, "aaaa-1");
  assert.equal(parseClaim(cancel(taken, true).stdout).id, "aaaa-1", "it says what the claim was");
  assert.equal(parseClaim(readFileSync(taken, "utf8")).id, STOPPED);
});

test("a claim file that cannot be written starts no agent and says so", () => {
  const got = sh(guarded("/dev/null/14/builder-1-1", { id: "aaaa-1", tab: "x" }, echo("no")));
  assert.deepEqual([got.status, got.stdout], [1, ""]);
  assert.match(got.stderr, /Agent Flows could not write \/dev\/null\/14\/builder-1-1, so this agent did not start\./);
  assert.notEqual(cancel("/dev/null/14/builder-1-1").status, 0);
  assert.equal(existsSync("/dev/null/14"), false);
});

test("the claim, the guard's command line and a try's tab name read back", () => {
  assert.equal(parseClaim(null), null);
  assert.throws(() => parseClaim(""), /empty/);
  assert.deepEqual([{ id: "a", tab: "" }, { id: CANCELED }, { id: STOPPED }, null].map(isTaken), [true, false, false, false]);
  assert.deepEqual(guardOf(["/bin/zsh", "-lic", "x", ...guarded("/d/f", { id: "abc", tab: "t" }, ["claude"])]), { file: "/d/f", id: "abc" });
  assert.equal(guardOf(["claude"]), null);
  assert.equal(guardOf(null), null);
  assert.equal(tryTab("#14 Plan\nverifier", "0a1b2c3d"), "#14 Plan verifier 0a1b");
  assert.ok(isTryTab("#14 Plan verifier 0a1b"));
  for (const name of ["#14 Builder", "zsh", "", null, "#14 Builder 0a1"]) assert.ok(!isTryTab(name), String(name));
});

// The time limit.

test("the first save of an approval never settles: the queue is free after 60 s, with no tick, and the click says what hung", async (t) => {
  const w = startWorld();
  t.after(w.end);
  w.approval(14);
  await w.load();
  const blocked = w.block("writeTextFile", isRun(14));
  w.approve();
  let next = false;
  w.r.serial(async () => { next = true; });
  await w.advance(59000);
  assert.equal(next, false);
  await w.advance(2000);
  assert.equal(next, true, "the next job runs");
  assert.match(w.errors.join("\n"), /saving the run: no answer in 60 s/);
  assert.equal(w.agents.length, 0);
  assert.ok(w.node().start, "the run in memory keeps the pending start");
  w.loop();
  await w.advance(15000);
  assert.equal(w.started().length, 1);
  assert.equal(w.saved().nodes.builder.terminal, w.agents[0].address);
  blocked.release();
  await w.advance(9000);
  assert.equal(w.saved().nodes.builder.terminal, w.agents[0].address, "the old save does not replace the newer file");
});

for (const [what, over] of [
  ["a stop", (w) => { w.act({ action: "stop", run: "14" }); }],
  ["a newer build", (w) => w.restart()],
]) {
  test(`${what} ends the work that hangs: its late answer starts nothing`, async (t) => {
    const w = await ready(t);
    const blocked = w.block("writeTextFile", isBrief("builder-1"));
    w.approve();
    await w.advance(1000);
    assert.equal(blocked.waits, 1);
    const old = w.r;
    await over(w);
    await w.advance(90000);
    const before = w.agents.length;
    blocked.release();
    await w.advance(30000);
    assert.equal(w.agents.length, before);
    assert.equal(w.agents.length, what === "a stop" ? 0 : 1);
    if (what === "a stop") assert.equal(old.works.size, 0);
    if (what === "a stop") assert.equal(w.saved().status, "stopped");
    else assert.equal(w.node().terminal, w.agents[0].address);
  });
}

test("a new round takes the place of a start that hangs: one agent, in the new round, with both notes", async (t) => {
  const w = await ready(t, built());
  const blocked = w.block("writeTextFile", isBrief("builder-2"), 9);
  w.act(cont("First note."));
  await w.advance(61000);
  w.act({ action: "switch", run: "14", node: "builder", runtime: "claude", model: "opus", restart: true });
  await w.advance(200000);
  blocked.release();
  await w.advance(20000);
  assert.equal(w.agents.length, 1);
  assert.equal(w.node().round, 3);
  assert.match(w.agents[0].argv.at(-1), /builder-3\.md/);
  assert.match(w.files.get(`${WT}/.agent-flows/14/builder-3.md`), /First note\./);
});

// Tries and claims.

test("a brief write that fails is done again, and the agent starts only with its brief in place", async (t) => {
  const w = await ready(t);
  const write = (await import("herdr")).host;
  const real = write.writeTextFile;
  let fails = 3;
  write.writeTextFile = async (path, ...rest) => {
    if (path.endsWith("/builder-1.md") && fails > 0) { fails -= 1; throw new Error("disk full"); }
    return real(path, ...rest);
  };
  w.approve();
  await w.advance(1000);
  assert.equal(w.agents.length, 0);
  await w.advance(20000);
  assert.equal(w.started().length, 1);
  assert.deepEqual(w.briefs(), ["builder-1.md"]);
  assert.ok(w.log().some((l) => l === "Builder did not start yet: writing its brief: disk full. Try 2 of 3"), w.log().join("\n"));
});

test("the tries of a start count on over a reload of the mod", async (t) => {
  const w = await ready(t);
  w.modes.push("drop", "drop", "drop", "drop");
  w.approve();
  await w.advance(4000);
  await w.restart();
  await w.advance(4000);
  await w.restart();
  await w.advance(60000);
  assert.equal(w.modes.length, 1, "3 tabs in all");
  assert.equal(w.node().state, "needs");
  assert.equal(w.node().round, 1);
});

test("an old runner that still waits when a new one starts the agent opens no second tab later", async (t) => {
  const w = await ready(t);
  const blocked = w.block("knownAgents");
  w.approve();
  await w.advance(1000);
  assert.equal(blocked.waits, 1);
  w.r.over = true;
  await w.load();
  w.loop();
  await w.advance(20000);
  assert.equal(w.agents.length, 1);
  blocked.release();
  await w.advance(20000);
  assert.equal(w.agents.length, 1, "also when the old runner does not know that it is replaced");
  assert.equal(w.node().terminal, w.agents[0].address);
});

for (const order of [[0, 1], [1, 0]]) {
  test(`two tabs of one start that open late, in the order ${order.join(", ")}: one agent, its terminal in the run, no spare tab`, async (t) => {
    const w = await ready(t);
    w.modes.push("hold", "hold", "hold");
    w.approve();
    await w.advance(8000);
    assert.equal(w.held.length, 2);
    for (const i of order) {
      w.held[i]();
      await w.advance(1000);
    }
    await w.advance(20000);
    assert.equal(w.agents.length, 1);
    assert.equal(w.shells.length, 1);
    assert.deepEqual([...w.terms.keys()], [w.agents[0].address], "the tab with a shell is closed");
    assert.equal(w.node().terminal, w.agents[0].address);
    assert.equal(w.node().tab, w.agents[0].name);
    assert.equal(w.node().round, 1);
    assert.equal(w.log().filter((l) => l === "Builder started round 1").length, 1);
  });
}

test("an agent whose tab closes before the run has its terminal counts as ended, and no other tab opens for the start", async (t) => {
  const w = await ready(t);
  w.approve();
  await w.advance(100);
  assert.equal(w.agents.length, 1);
  assert.ok(w.node().start);
  w.kill(w.agents[0].address);
  await w.advance(20000);
  assert.equal(w.agents.length, 1);
  assert.equal(w.node().state, "needs");
  assert.match(w.node().problem, /Builder's terminal ended before it wrote a report/);
  assert.equal(w.node().unstarted, undefined);
});

test("a report that is there wins over the pending start", async (t) => {
  const w = await ready(t);
  w.modes.push("drop");
  w.approve();
  await w.advance(100);
  w.files.set(`${WT}/.agent-flows/14/builder-1.json`, JSON.stringify(REPORT));
  await w.advance(10000);
  assert.equal(w.node().state, "done");
  assert.equal(w.started(14, "builder").length, 0);
  assert.equal(w.started(14, "verifier").length, 1);
});

test("a tab that opens after its run was stopped starts nothing and closes", async (t) => {
  const w = await ready(t);
  w.modes.push("hold");
  w.approve();
  await w.advance(100);
  w.act({ action: "stop", run: "14" });
  await w.advance(1000);
  w.held[0]();
  await w.advance(9000);
  assert.equal(w.agents.length, 0);
  assert.deepEqual(w.tabs, []);
  w.act({ action: "continue", run: "14", node: "builder", text: "Go on." });
  await w.advance(20000);
  assert.equal(w.agents.length, 1);
  assert.match(w.files.get(`${WT}/.agent-flows/14/builder-2.md`), /Go on\./);
});

test("a stop while the agent's tab is not in the run yet closes that tab", async (t) => {
  const w = await ready(t);
  w.approve();
  await w.advance(100);
  assert.equal(w.agents.length, 1);
  w.act({ action: "stop", run: "14" });
  await w.advance(9000);
  assert.deepEqual(w.tabs, []);
  assert.equal(w.terms.size, 0);
});

test("a cancel that fails is done again, and the next round starts only after it", async (t) => {
  const w = await ready(t);
  w.modes.push("hold");
  w.approve();
  await w.advance(100);
  const { host } = await import("herdr"), real = host.exec;
  let fails = 1;
  host.exec = async (bin, args, opts) => (args?.[2] === "agent-flows-cancel" && fails-- > 0 ? { code: 1, stdout: "", stderr: "disk full" } : real(bin, args, opts));
  w.act({ action: "stop", run: "14" });
  await w.advance(100);
  assert.equal(w.node().cancels.length, 1);
  await w.advance(6000);
  assert.equal(w.node().cancels, undefined);
  w.held[0]();
  await w.advance(6000);
  assert.equal(w.agents.length, 0);
});

test("a claim that cannot be read starts no agent, and the node says why", async (t) => {
  const w = await ready(t);
  w.modes.push("drop");
  w.approve();
  await w.advance(100);
  const { host } = await import("herdr"), real = host.readTextFile;
  host.readTextFile = async (path) => { if (path.includes("/starts/")) throw new Error("permission denied"); return real(path); };
  await w.advance(40000);
  assert.equal(w.agents.length, 0);
  assert.equal(w.node().state, "needs");
  assert.match(w.node().problem, /Builder did not start: reading its claim: permission denied\./);
});

test("a tab of the same name that the runner did not open stays open", async (t) => {
  const w = await ready(t);
  w.terms.set("mine", { address: "mine", name: null, state: "live", argv: ["/bin/zsh", "-li"], agent: false, status: null, created_ms: 0 });
  w.tabs.push({ id: "mine-tab", name: "#14 Builder 0a1b", terminal: "mine" });
  w.approve();
  await w.advance(20000);
  assert.ok(w.tabs.some((x) => x.id === "mine-tab"));
});

// An agent that runs.

test("a round for an agent that runs: a brief write that hangs is done again, and the task is typed once", async (t) => {
  let blocked;
  const w = await ready(t, built(), (x) => {
    liveAgent(x);
    blocked = x.block("writeTextFile", isBrief("builder-2"));
    x.act(cont());
  });
  await w.advance(90000);
  blocked.release();
  await w.advance(9000);
  assert.equal(w.agents.length, 0, "no new agent");
  assert.equal(w.sent.length, 1);
  assert.equal(w.node().terminal, "old-b14");
  assert.equal(w.node().round, 2);
  assert.ok(w.log().includes("Builder started round 2"));
});

test("a new round at a node whose old address is another terminal now: one new agent, and nothing typed into that terminal", async (t) => {
  const w = await ready(t, built(), (x) => {
    liveAgent(x);
    x.terms.get("old-b14").argv = ["claude", "--session-id", "another"];
    x.tabs.length = 0;
    x.modes.push("drop");
    x.act(cont());
  });
  await w.advance(30000);
  assert.equal(w.agents.length, 1);
  assert.deepEqual(w.sent, []);
  assert.ok(w.terms.has("old-b14"));
  assert.deepEqual([w.node().round, w.node().terminal], [2, w.agents[0].address]);
});

for (const got of [true, false]) {
  test(`the task was typed but the answer never came, and the agent ${got ? "works" : "stays idle"}: it is not typed again`, async (t) => {
    let blocked;
    const w = await ready(t, built(), (x) => {
      liveAgent(x);
      blocked = x.block("hc", (args) => args[0] === "send");
      x.act(cont());
    });
    await w.advance(1000);
    if (got) w.terms.get("old-b14").status = "working";
    await w.advance(90000);
    assert.equal(blocked.waits, 1);
    assert.equal(w.sent.length, 0, "no second send");
    assert.equal(w.agents.length, 0);
    assert.equal(w.node().state, got ? "working" : "needs");
    if (!got) assert.match(w.node().problem, /Builder may not have its brief for round 2: typing the brief into its terminal: no answer in 60 s/);
  });
}

test("a message for an agent that still starts goes to it once it runs", async (t) => {
  const w = await ready(t, (run) => { run.flow.nodes.find((d) => d.id === "builder").busy = "now"; });
  w.modes.push("drop");
  w.approve();
  await w.advance(100);
  w.act(cont("Also fix the docs."));
  await w.advance(20000);
  assert.equal(w.agents.length, 1);
  assert.deepEqual(w.sent, [[w.agents[0].address, "Also fix the docs."]]);
});

// No agent started.

for (const round of [1, 2]) {
  test(`three tries with no agent in round ${round}: the node needs you, and the problem, log and notification say why, also after a reload`, async (t) => {
    const w = await ready(t, round === 2 ? built() : undefined);
    w.modes.push("drop", "drop", "drop", "drop");
    if (round === 1) w.approve();
    else w.act(cont());
    await w.advance(60000);
    assert.equal(w.modes.length, 1, "3 tries");
    assert.deepEqual(notes(w).map((n) => [n.operation, n.reason, n.run, n.node, n.round, n.attempt]), [1, 2, 3].map((k) => ["opening its tab", "Herdr did not open the tab", 14, "builder", round, k]));
    const why = "opening its tab: Herdr did not open the tab";
    const check = () => {
      const n = w.node();
      assert.deepEqual([n.state, n.round, n.start, n.unstarted.operation], ["needs", round, undefined, "opening its tab"]);
      assert.equal(n.problem, `Builder did not start: ${why}. Continue the run at Builder to start it again, or stop the run.`);
      assert.equal(w.r.runs.get("14").status, "needs");
      assert.ok(w.log().includes(`Builder did not start: ${why}`));
    };
    check();
    assert.deepEqual(toasts().filter((x) => /did not start/.test(x.title)).map((x) => [x.title.replace(/^.*#14: /, ""), x.body, x.level]), [["Builder did not start", why, "error"]]);
    await w.restart();
    await w.advance(20000);
    check();
    assert.equal(w.node().tab, null);
    if (round === 2) assert.equal(w.node().session, "s-b14", "it keeps the session of round 1");
    w.modes.length = 0;
    w.act(cont("Go on."));
    await w.advance(20000);
    assert.equal(w.agents.length, 1);
    assert.deepEqual([w.node().state, w.node().round, w.node().unstarted, w.node().problem], ["working", round + 1, undefined, ""]);
    if (round === 2) assert.match(w.files.get(`${WT}/.agent-flows/14/builder-3.md`), /Resolve the conflict with main\.\n\nGo on\./);
  });
}

test("after round 2 did not start, a valid report of the open round 1 is used", async (t) => {
  const w = await ready(t);
  w.approve();
  await w.advance(10000);
  w.kill(w.node().terminal);
  w.modes.push("drop", "drop", "drop");
  w.act({ action: "switch", run: "14", node: "builder", runtime: "claude", model: "opus", restart: true });
  await w.advance(60000);
  assert.equal(w.node().state, "needs");
  assert.equal(w.node().round, 2);
  Object.assign(w.node(), { open: [1] });
  w.files.set(`${WT}/.agent-flows/14/builder-1.json`, JSON.stringify(REPORT));
  await w.advance(9000);
  assert.equal(w.node().state, "done");
  assert.equal(w.node().unstarted, undefined);
  assert.ok(w.log().includes("Builder used its round 1 report; round 2 has no report"));
});

test("a run saved by an older build, whose agent never got a terminal, still ends as before", async (t) => {
  const w = await ready(t, (run) => {
    Object.assign(run.nodes.ok, { state: "done", held: null });
    Object.assign(run.nodes.builder, { state: "working", round: 1, tab: "#14 Builder", terminal: null, session: "s-b14" });
    run.status = "running";
  });
  await w.advance(20000);
  assert.equal(w.agents.length, 0);
  assert.equal(w.node().state, "needs");
  assert.match(w.node().problem, /terminal ended before it wrote a report/);
});

test("the agent's terminal is closed after it started: the carry-on round is as before", async (t) => {
  const w = await ready(t);
  w.approve();
  await w.advance(10000);
  assert.equal(w.node().start, undefined);
  const { host } = await import("herdr"), real = host.hc;
  const gone = w.node().terminal;
  w.kill(gone);
  host.hc = async (args) => (args[0] === "wait" || (args[0] === "get" && args.includes(gone)) ? { code: 0, stdout: JSON.stringify({ address: gone, state: "exited", reason: "killed" }), stderr: "" } : real(args));
  await w.advance(20000);
  assert.equal(w.node().round, 2);
  assert.ok(w.files.get(`${WT}/.agent-flows/14/builder-2.md`).includes(REVIVE));
  assert.equal(w.agents.length, 2);
});

// runner-problems.json.

test("a call that hangs is in runner-problems.json with its run, node, round and try, and one that a reload cut off too", async (t) => {
  const w = await ready(t);
  w.block("knownAgents", () => true, 2);
  w.approve();
  await w.advance(6000);
  const [first] = notes(w);
  assert.deepEqual([first.operation, first.reason, first.pending], ["reading the list of installed agents", "no answer yet", true]);
  assert.deepEqual([first.run, first.node, first.round, first.attempt, first.tick], [14, "builder", 1, 1, undefined]);
  assert.match(first.at, /^\d{4}-\d\d-\d\dT/);
  await w.restart();
  await w.advance(2000);
  assert.deepEqual([notes(w)[0].reason, notes(w)[0].pending], ["Agent Flows stopped before the answer came", undefined]);
  await w.advance(100000);
  assert.ok(w.log().includes("Builder did not start yet: reading the list of installed agents: Agent Flows stopped before the answer came. Try 2 of 3"), w.log().join("\n"));
  assert.ok(notes(w).some((n) => n.reason === "no answer in 60 s" && n.tick > 0 && n.attempt === 2), JSON.stringify(notes(w)));
  assert.equal(w.agents.length, 1);
});

test("an event that ends in time leaves no entry", async (t) => {
  const w = await ready(t);
  const blocked = w.block("knownAgents");
  w.approve();
  await w.advance(7000);
  assert.equal(notes(w).length, 1);
  blocked.release();
  await w.advance(6000);
  assert.deepEqual(notes(w), []);
  assert.equal(w.agents.length, 1);
});

test("a write of runner-problems.json that hangs leaves the queue free, and a later one still has every entry", async (t) => {
  const w = await ready(t);
  const blocked = w.block("writeTextFile", (path) => path === NOTES);
  w.r.note("a test entry");
  w.approve();
  await w.advance(10000);
  assert.equal(blocked.waits, 1);
  assert.equal(w.agents.length, 1);
  await w.advance(20000);
  w.r.note("a second entry");
  await w.advance(1000);
  assert.deepEqual(notes(w).map((n) => n.reason), ["a test entry", "a second entry"]);
  blocked.release();
  await w.advance(1000);
  assert.equal(notes(w).length, 2);
});

test("runner-problems.json keeps the newest entries and those of before a reload", async (t) => {
  const w = await ready(t);
  for (let i = 0; i < NOTES_KEPT + 5; i += 1) w.r.note(`entry ${i}`);
  await w.advance(1000);
  assert.equal(notes(w).length, NOTES_KEPT);
  await w.restart();
  w.r.note("after the reload");
  await w.advance(1000);
  assert.equal(notes(w).length, NOTES_KEPT);
  assert.deepEqual([notes(w)[0].reason, notes(w).at(-1).reason], ["entry 6", "after the reload"]);
});

test("a tick at its limit and a loop that stopped both name the call they waited on", async (t) => {
  const w = await ready(t);
  await w.advance(1000);
  w.block("fs", () => false);
  const { host } = await import("herdr"), real = host.fs.readdir;
  let hangs = true;
  host.fs.readdir = (path) => (hangs && path.endsWith("/requests") ? new Promise(() => {}) : real(path));
  await w.advance(66000);
  hangs = false;
  assert.ok(w.r.problems.some((p) => /^tick \d+ took more than 60 s while reading the requests; the next one runs$/.test(p.text ?? p)), JSON.stringify(w.r.problems));
  assert.ok(notes(w).some((n) => n.operation === "reading the requests" && n.reason === "the tick took more than 60 s" && n.tick > 0));
  w.r.mark("closing spare tabs");
  w.r.loopFailed("tick", new Error("hc is gone"));
  await w.advance(1000);
  assert.deepEqual([notes(w).at(-1).operation, notes(w).at(-1).reason], ["closing spare tabs", "hc is gone"]);
  w.r.mark("reading the saved runs");
  w.r.stopped();
  await w.advance(1000);
  assert.equal(notes(w).at(-1).operation, "reading the saved runs");
  assert.ok(!JSON.stringify(w.r.problems).includes("reload"));
});

test("the look between two ticks gives the node the agent that has the claim, not the shell of a later try", async (t) => {
  const w = startWorld();
  t.after(w.end);
  w.approval(14);
  await w.load();
  w.modes.push("hold", "hold");
  w.approve();
  await w.advance(100);
  for (let i = 0; i < 3 && w.held.length < 2; i += 1) {
    w.r.tick();
    await w.advance(100);
  }
  assert.equal(w.held.length, 2);
  w.held[0]();
  w.held[1]();
  assert.notEqual(w.node().tab, w.agents[0].name, "the node names the later try");
  w.r.look();
  await w.advance(100);
  assert.equal(w.node().terminal, w.agents[0].address);
  assert.equal(w.node().tab, w.agents[0].name);
  assert.equal(w.node().start, undefined);
});

/** The terminals of run 14's agents that the runner shares, which another mod's spaces list leaves out of its count. */
const listed = () => (shared("agent-flows.runs") ?? []).find((x) => x.run === "14")?.agents.map((a) => a.terminal) ?? [];

test("an agent that finishes before the next tick is in the shared runs once the look sees its tab", async (t) => {
  const w = await ready(t);
  await w.approve();
  const { address } = w.started()[0];
  w.terms.get(address).status = "done";
  assert.deepEqual(listed(), []);
  await w.r.look();
  assert.deepEqual([listed(), w.node().terminal, w.node().start], [[address], address, undefined]);
  await w.r.look();
  assert.equal(w.started().length, 1);
});

test("the look finds an agent whose first tab opened late, after a second try, and drops the reason of the lost try", async (t) => {
  const w = await ready(t, undefined, (w) => w.modes.push("hold", "never"));
  await w.approve();
  for (let i = 0; i < 60 && w.node().start.attempts.length < 2; i += 1) await w.advance(3000);
  assert.equal(w.node().start.attempts.length, 2);
  const first = w.node().start.attempts[0].tab;
  w.r.lost.set("14:builder", { operation: "opening its tab", reason: "no answer in 60 s" });
  w.held.shift()();
  await w.r.look();
  assert.deepEqual([w.node().tab, listed()], [first, [w.started()[0].address]]);
  assert.equal(w.r.lost.has("14:builder"), false);
});

test("the look leaves a node whose start is pending to that start, also when its old agent works", async (t) => {
  const w = await ready(t, built({ reply: { text: "Which port?", asks: true }, state: "needs" }));
  liveAgent(w);
  w.terms.get("old-b14").status = "working";
  Object.assign(w.node(), { seen: "done", start: { round: 1, no: 1, tries: 1, at: 0, attempts: [], brief: null, task: "8080", resume: true } });
  let seen = 0;
  w.r.observeAnswer = async () => { seen += 1; };
  await w.r.look();
  assert.equal(seen, 0);
});

// A tab that opens and starts nothing.

test("a tab that stays open with no agent gets 60 s, then a second tab opens and the first one closes", async (t) => {
  const w = await ready(t);
  w.modes.push("stall");
  w.approve();
  await w.advance(50000);
  assert.equal(w.agents.length, 0);
  assert.equal(w.tabs.length, 1);
  const first = w.tabs[0];
  await w.advance(30000);
  assert.equal(w.agents.length, 1);
  assert.notEqual(w.agents[0].name, first.name);
  assert.deepEqual([...w.terms.keys()], [w.agents[0].address], "the first tab is closed");
  assert.deepEqual(w.sent, [], "nothing is typed: the agent has its task as an argument");
  assert.deepEqual([w.node().round, w.node().terminal, w.node().tab], [1, w.agents[0].address, w.agents[0].name]);
  assert.ok(w.log().includes("Builder did not start yet: starting its agent: its tab opened, but the agent did not start in 60 s. Try 2 of 3"), w.log().join("\n"));
});

test("three tabs that stay open with no agent: the node needs you, and all three close", async (t) => {
  const w = await ready(t);
  w.modes.push("stall", "stall", "stall", "stall");
  w.approve();
  await w.advance(240000);
  assert.equal(w.modes.length, 1);
  assert.equal(w.node().state, "needs");
  assert.match(w.node().problem, /^Builder did not start: starting its agent: its tab opened, but the agent did not start in 60 s\./);
  assert.deepEqual(w.tabs, []);
});

// A cancel that is done late.

/** Makes the cancel of the claim file with the name `name` fail until `ok()`. */
async function failCancel(name) {
  const { host } = await import("herdr"), real = host.exec;
  let fails = true;
  host.exec = async (bin, args, opts) => (fails && args?.[2] === "agent-flows-cancel" && args[3].endsWith(`/${name}`) ? { code: 1, stdout: "", stderr: "disk full" } : real(bin, args, opts));
  return { ok: () => { fails = false; } };
}

for (const [what, next] of [
  ["a continue", cont("Go on.")],
  ["a switch", { action: "switch", run: "14", node: "builder", runtime: "claude", model: "opus", restart: true }],
]) {
  test(`a stop whose cancel fails, then ${what}: no agent starts before the cancel, and the late tab of the old start starts none`, async (t) => {
    const w = await ready(t, built());
    w.sessions.add("s-b14");
    w.modes.push("hold");
    w.act(cont());
    await w.advance(100);
    assert.equal(w.held.length, 1);
    const cancels = await failCancel("builder-2-1");
    w.act({ action: "stop", run: "14" });
    await w.advance(100);
    w.act(next);
    await w.advance(100);
    assert.equal(w.node().round, 3);
    assert.equal(w.agents.length, 0, "the round waits for the cancel");
    cancels.ok();
    await w.advance(20000);
    w.held[0]();
    await w.advance(20000);
    assert.equal(w.agents.length, 1);
    assert.equal(w.node().terminal, w.agents[0].address);
    assert.deepEqual([...w.terms.keys()], [w.agents[0].address]);
    assert.equal(w.node().cancels, undefined);
    const session = w.agents[0].argv[w.agents[0].argv.findIndex((a) => a === "--resume" || a === "--session-id") + 1];
    assert.equal(w.node().session, session, "the run has the session of the agent that runs");
    assert.equal(session === "s-b14", what === "a continue");
    assert.equal(w.node().sessionRound, what === "a continue" ? 1 : 3);
  });
}

/** Run 14 whose Builder's round 1 had one try, stopped before an agent had it, with the cancel still to do. */
const uncanceled = () => {
  const w = startWorld();
  let run = w.approval(14);
  w.end();
  run = apply(run, { type: "approve", node: "ok" }).run;
  Object.assign(run.nodes.builder, { session: "s-old", sessionRound: 1 });
  run = apply(run, { type: "attempt", node: "builder", id: "aaaa", tab: "#14 Builder aaaa", session: "s-1", resume: false }).run;
  return apply(run, { type: "stop" }).run;
};
const was = { session: "s-old", sessionRound: 1 };

test("a cancel that is done after a newer start had a tab or an agent changes neither its tab nor its session", () => {
  const stopped = uncanceled();
  assert.deepEqual(stopped.nodes.builder.cancels.map((c) => [c.start.no, c.tab, c.was]), [[1, "#14 Builder aaaa", was]]);
  const early = apply(stopped, { type: "untaken", node: "builder", no: 1, tab: "#14 Builder aaaa", was }).run.nodes.builder;
  assert.deepEqual([early.tab, early.session, early.sessionRound, early.cancels], [null, "s-old", 1, undefined], "in time, it gives the session back");
  let run = apply(stopped, { type: "continue", node: "builder", text: "Go on." }).run;
  const { no } = run.nodes.builder.start;
  run = apply(run, { type: "attempt", node: "builder", id: "bbbb", tab: "#14 Builder bbbb", session: "s-2", resume: false }).run;
  const bound = apply(run, { type: "started", node: "builder", terminal: "t9" }).run;
  for (const [what, before] of [["a tab", run], ["an agent", bound]]) {
    for (const event of [{ type: "untaken", tab: "#14 Builder aaaa", was }, { type: "taken", tab: "#14 Builder aaaa" }]) {
      const now = apply(before, { ...event, node: "builder", no: 1 }).run.nodes.builder, old = before.nodes.builder;
      assert.deepEqual([now.tab, now.session, now.sessionRound, now.terminal, now.start?.resume], [old.tab, old.session, old.sessionRound, old.terminal, old.start?.resume], `${event.type} after ${what}`);
      assert.ok(!now.cancels?.some((c) => c.start.no === 1), "the cancel is done");
    }
  }
  assert.deepEqual([takesStart(stopped.nodes.builder, 1), takesStart(run.nodes.builder, 1), takesStart(bound.nodes.builder, no)], [true, false, false]);
});

test("a switch takes the old session and agent out of each cancel that is still to do", () => {
  const stopped = uncanceled();
  Object.assign(stopped.nodes.builder.cancels[0], { keep: true });
  const { run, effects } = apply(stopped, { type: "switch", node: "builder", runtime: "codex", model: "", restart: true });
  assert.ok(run.nodes.builder.cancels.length > 0);
  for (const c of [...run.nodes.builder.cancels, ...effects.filter((f) => f.kind === "cancel-start")]) assert.deepEqual([c.keep, c.was], [false, undefined]);
  assert.ok(effects.findIndex((f) => f.kind === "write") > effects.findLastIndex((f) => f.kind === "cancel-start"), "the cancels go first");
  assert.equal(new Set(effects.filter((f) => f.kind === "cancel-start").map((f) => f.start.no)).size, effects.filter((f) => f.kind === "cancel-start").length, "each once");
  const later = apply(run, { type: "untaken", node: "builder", no: 1, tab: "#14 Builder aaaa" }).run.nodes.builder;
  assert.deepEqual([later.tab, later.session], [null, null]);
});

test("the agent of an old start whose cancel comes after a newer agent runs is closed", async (t) => {
  const w = await ready(t);
  w.approve();
  await w.advance(10000);
  const own = w.node().terminal;
  const old = { node: "builder", round: 1, no: 0 };
  const file = claimPath(`${DATA}/starts`, "14", "builder", old);
  w.files.set(file, "0a1b-old\n#14 Builder 0a1b\n");
  w.terms.set("old", { address: "old", name: null, state: "live", argv: guarded(file, { id: "0a1b-old", tab: "#14 Builder 0a1b" }, ["claude"]), agent: true, status: "working", created_ms: 0 });
  w.tabs.push({ id: "old-tab", name: "#14 Builder 0a1b", terminal: "old" });
  w.node().cancels = [{ kind: "cancel-start", node: "builder", start: old, keep: true, tab: "#14 Builder 0a1b" }];
  await w.advance(9000);
  assert.ok(!w.terms.has("old"));
  assert.ok(w.terms.has(own));
  assert.deepEqual([w.node().terminal, w.node().cancels], [own, undefined]);
});

// A message while a round starts.

test("a message you send while round 2 still starts waits for its brief, also when the agent of round 1 is open", async (t) => {
  const w = startWorld();
  t.after(w.end);
  w.approval(14, built());
  await w.load();
  liveAgent(w);
  const blocked = w.block("writeTextFile", isBrief("builder-2"));
  w.act(cont());
  await w.advance(61000);
  assert.equal(blocked.waits, 1);
  assert.ok(w.node().start);
  w.act({ action: "tell", run: "14", node: "builder", text: "Use UTC." });
  await w.advance(1000);
  assert.deepEqual(w.sent, []);
  assert.deepEqual(w.node().start.texts, ["Use UTC."]);
  assert.ok(w.log().includes("You told Builder: Use UTC."));
  w.loop();
  await w.advance(20000);
  assert.deepEqual(w.sent.map(([to, text]) => [to, /builder-2\.md/.test(text) ? "brief" : text]), [["old-b14", "brief"], ["old-b14", "Use UTC."]]);
  assert.equal(w.node().round, 2);
});

// The guard's file of a terminal that is not ours.

test("the runner reads a claim only at a path that claimPath gives", async (t) => {
  const dir = `${DATA}/starts`;
  assert.ok(isClaimPath(dir, claimPath(dir, "14", "plan-verifier", { round: 2, no: 3 })));
  const bad = [`${dir}/../../secret`, `${dir}/14/../../secret-1-1`, `${dir}/../builder-1-1`, `${dir}/14/x/builder-1-1`, `${dir}/14/builder-1`, `${dir}/builder-1-1`, `${dir}//builder-1-1`, `${dir}/14/builder-1-1\n`, `/etc/14/builder-1-1`, `${dir}x/14/builder-1-1`, ""];
  for (const file of bad) assert.ok(!isClaimPath(dir, file), JSON.stringify(file));
  const w = await ready(t);
  const { host } = await import("herdr"), real = host.readTextFile, read = [];
  host.readTextFile = async (path) => { read.push(path); return real(path); };
  bad.slice(0, -1).forEach((file, i) => {
    w.files.set(file, "other\n\n");
    w.terms.set(`bad${i}`, { address: `bad${i}`, name: null, state: "live", argv: ["/bin/sh", "-c", "x", "agent-flows-start", file, "mine", "tab"], agent: false, status: null, created_ms: 0 });
    w.tabs.push({ id: `bad-tab${i}`, name: `#14 Builder 0a${10 + i}`, terminal: `bad${i}` });
  });
  await w.advance(9000);
  assert.deepEqual(read.filter((p) => bad.includes(p)), []);
  assert.equal(w.tabs.length, bad.length - 1, "their tabs stay open");
});
