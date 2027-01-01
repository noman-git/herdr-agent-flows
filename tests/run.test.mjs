import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "../mods/agent-flows/flow.js";
import { answering, nodeAsk } from "../mods/agent-flows/sessionstate.js";
import { APPROVED_MAX, WAKE_MS, agentLine, agentWords, apply, approvedAt, brief, commandOf, continueTarget, endable, feeders, focusOf, heldStamp, isWorking, keptText, lateFits, newRun, readHeld, replyClosed, reportAsk, sendsOf, stateOf, upgradeRun, waitingGate, workLine } from "../mods/agent-flows/run.js";

const flowOf = (name) => parse(readFileSync(new URL(name === "direct-approval" ? "./fixtures/direct-approval.json" : `../mods/agent-flows/examples/${name}.json`, import.meta.url), "utf8")).flow;
const PR = "https://github.com/acme/api/pull/482";

/**
 * A new run #14 of an example, or by default of the fixture direct-approval: Full feature with the Planner wired direct
 * to the Approval.
 */
function fresh(name = "direct-approval") {
  return newRun({ id: "r1", number: 14, flow: flowOf(name), repo: "/src/acme-api", text: "Add burst limits to the quota API.", worktree: "/wt/acme-api/af-14", branch: "af/full-feature-14", space: "Full feature #14", now: 0 });
}

/** Plays events in order; returns the last run and every effect. */
function play(run, events) {
  const effects = [];
  for (const e of events) {
    const out = apply(run, e, 1);
    run = out.run;
    effects.push(...out.effects);
  }
  return { run, effects };
}

const finish = (node, report) => [{ type: "status", node, status: "working" }, { type: "status", node, status: "done" }, { type: "report", node, report }];
const kinds = (fx) => fx.map((f) => (f.node ? `${f.kind}:${f.node}` : f.kind));

test("the Request starts the Planner with a brief that holds the request and where to report", () => {
  const { run, effects } = play(fresh(), [{ type: "start" }]);
  assert.deepEqual(kinds(effects), ["write", "start-agent:planner"]);
  assert.equal(effects[1].task, "Read and follow the brief in /wt/acme-api/af-14/.agent-flows/14/planner-1.md.");
  assert.equal(effects[0].path, "/wt/acme-api/af-14/.agent-flows/14/planner-1.md");
  assert.match(effects[0].text, /### request, from the Request\n\nAdd burst limits/);
  assert.match(effects[0].text, /- "plan", to the Approval \(plan\): The path of the plan file, from the worktree root\. Always send it\./);
  assert.match(effects[0].text, /Write the file \/wt\/acme-api\/af-14\/\.agent-flows\/14\/planner-1\.json/);
  assert.equal(run.nodes.planner.state, "working");
  assert.equal(run.status, "running");
});

test("an agent that rests is asked for its report, and the plan stops at the Approval", () => {
  let { run, effects } = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", tab: "Planner", terminal: "t1" }, { type: "status", node: "planner", status: "working" }, { type: "status", node: "planner", status: "done" }]);
  assert.deepEqual(effects.at(-1), { kind: "read-report", node: "planner", path: "/wt/acme-api/af-14/.agent-flows/14/planner-1.json" });
  ({ run, effects } = play(run, [{ type: "report", node: "planner", report: { plan: ".plans/burst-limits.md" } }]));
  assert.equal(run.nodes.ok.state, "waiting");
  assert.equal(run.status, "needs");
  assert.deepEqual(kinds(effects), ["notify:ok"]);
});

test("a full run: OK, build, two rounds of changes, approval, then the PR is marked ready", () => {
  let { run, effects } = play(fresh(), [
    { type: "start" }, { type: "started", node: "planner", terminal: "t1" }, ...finish("planner", { plan: ".plans/burst-limits.md" }),
    { type: "approve", node: "ok" },
  ]);
  const built = effects.find((f) => f.kind === "write" && f.path.endsWith("builder-1.md"));
  assert.match(built.text, /The plan: \.plans\/burst-limits\.md\. Read it before you start\./);
  ({ run, effects } = play(run, [{ type: "started", node: "builder", terminal: "t2" }, ...finish("builder", { pr: PR }), { type: "started", node: "verifier", terminal: "t3" }]));
  assert.ok(effects.some((f) => f.kind === "start-agent" && f.node === "verifier"));
  ({ run, effects } = play(run, finish("verifier", { changes: ["Add a test for 429", "Drop the email from the log line"] })));
  assert.deepEqual(kinds(effects).slice(-2), ["write", "send:builder"]);
  assert.match(effects.at(-2).text, /1\. Add a test for 429\n2\. Drop the email/);
  assert.match(effects.at(-2).text, new RegExp(`The pull request: ${PR}`));
  assert.equal(run.loops.w5, 1);
  ({ run, effects } = play(run, [...finish("builder", { pr: PR }), ...finish("verifier", { changes: ["Name the window constant"] }), ...finish("builder", { pr: PR }), ...finish("verifier", { approved: PR })]));
  assert.equal(run.loops.w5, 2);
  assert.deepEqual(effects.filter((f) => f.kind === "pr-ready"), [{ kind: "pr-ready", node: "ready", pr: PR }]);
  assert.equal(run.status, "done");
  assert.equal(run.nodes.builder.round, 3);
});

test("the loop stops at its limit and asks you", () => {
  let { run } = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, ...finish("planner", { plan: "p.md" }), { type: "approve", node: "ok" }, { type: "started", node: "builder", terminal: "t2" }, ...finish("builder", { pr: PR }), { type: "started", node: "verifier", terminal: "t3" }]);
  const changes = finish("verifier", { changes: ["x"] });
  for (let i = 0; i < 3; i += 1) ({ run } = play(run, [...changes, ...finish("builder", { pr: PR })]));
  const out = play(run, changes);
  assert.equal(out.run.nodes.verifier.state, "needs");
  assert.match(out.run.nodes.verifier.problem, /ran 3 times/);
  assert.equal(out.run.status, "needs");
  assert.ok(!out.effects.some((f) => f.node === "builder"));
});

test("an agent that rests with no report, or a report that does not fit, needs you; it goes on when the agent works again", () => {
  let { run, effects } = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, { type: "status", node: "planner", status: "working" }, { type: "status", node: "planner", status: "done" }, { type: "report", node: "planner", report: null }]);
  assert.equal(run.nodes.planner.state, "needs");
  assert.equal(run.nodes.planner.problem, "Planner waits for your reply");
  ({ run } = play(run, [{ type: "status", node: "planner", status: "working" }]));
  assert.equal(run.nodes.planner.state, "working");
  ({ run } = play(run, [{ type: "status", node: "planner", status: "done" }, { type: "report", node: "planner", report: { plan: "" } }]));
  assert.match(run.nodes.planner.problem, /no "plan"/);
  ({ run } = play(run, [{ type: "report", node: "planner", report: { plan: "p.md" } }]));
  assert.equal(run.nodes.ok.state, "waiting");
});

test("an agent that asks you something makes the run need you once", () => {
  const { run, effects } = play(fresh(), [{ type: "start" }, { type: "status", node: "planner", status: "working" }, { type: "status", node: "planner", status: "blocked" }, { type: "status", node: "planner", status: "blocked" }]);
  assert.equal(run.status, "needs");
  const notes = effects.filter((f) => f.kind === "notify");
  assert.equal(notes.length, 1);
  assert.equal(notes[0].text, "Full feature #14: Planner asks");
  assert.equal(notes[0].run, "r1");
});

const ASK = nodeAsk({ state: "blocked", kind: "question", msg: "answer: Where should the 429 test go? (tests/limits.test.ts · tests/burst.test.ts · A new file)" });
const OTHER = nodeAsk({ state: "blocked", kind: "question", msg: "answer: Keep the old limit? (yes · no)" });

test("a node keeps its open question, and the notification has the question and its options", () => {
  const { run, effects } = play(fresh(), [{ type: "start" }, { type: "status", node: "planner", status: "working" }, { type: "status", node: "planner", status: "blocked", ask: ASK }, { type: "status", node: "planner", status: "blocked", ask: ASK }]);
  assert.equal(run.nodes.planner.ask.text, "Where should the 429 test go?");
  const notes = effects.filter((f) => f.kind === "notify");
  assert.equal(notes.length, 1);
  assert.equal(notes[0].text, "Full feature #14: Planner asks");
  assert.equal(notes[0].body, "Where should the 429 test go?\ntests/limits.test.ts · tests/burst.test.ts · A new file");
});

test("a new question while the node stays blocked notifies again; a question that comes after the first block does not", () => {
  const late = play(fresh(), [{ type: "start" }, { type: "status", node: "planner", status: "working" }, { type: "status", node: "planner", status: "blocked" }, { type: "status", node: "planner", status: "blocked", ask: ASK }]);
  assert.equal(late.effects.filter((f) => f.kind === "notify").length, 1);
  assert.equal(late.run.nodes.planner.ask.id, ASK.id);
  const next = play(late.run, [{ type: "status", node: "planner", status: "blocked", ask: OTHER }]);
  assert.equal(next.effects.filter((f) => f.kind === "notify").length, 1);
  assert.match(next.effects[0].body, /^Keep the old limit\?\nyes · no$/);
});

test("the next part of a question with several parts shows on the node with no second notification", () => {
  const fx = (name) => readFileSync(new URL(`./fixtures/ask-screens/${name}.txt`, import.meta.url), "utf8");
  const status = JSON.parse(readFileSync(new URL("./fixtures/ask-screens/status.json", import.meta.url), "utf8"));
  const one = nodeAsk(status["parts-1"], fx("parts-1"));
  const two = nodeAsk(status["parts-2"], fx("parts-2"));
  const { run, effects } = play(fresh(), [{ type: "start" }, { type: "status", node: "planner", status: "working" }, { type: "status", node: "planner", status: "blocked", ask: one },
    { type: "status", node: "planner", status: "working" }, { type: "status", node: "planner", status: "blocked", ask: two }]);
  assert.equal(effects.filter((f) => f.kind === "notify").length, 1);
  assert.equal(run.nodes.planner.ask.current, 1);
  assert.equal(run.nodes.planner.asks, true);
  const later = play(run, [{ type: "status", node: "planner", status: "done" }, { type: "status", node: "planner", status: "working" }, { type: "status", node: "planner", status: "blocked", ask: one }]);
  assert.equal(later.effects.filter((f) => f.kind === "notify").length, 1, "the same question after the turn ended notifies again");
});

test("answering keeps the node's question card in the reading state with no notification, and the next part takes its place", () => {
  const fx = (name) => readFileSync(new URL(`./fixtures/ask-screens/${name}.txt`, import.meta.url), "utf8");
  const status = JSON.parse(readFileSync(new URL("./fixtures/ask-screens/status.json", import.meta.url), "utf8"));
  const one = nodeAsk(status["parts-1"], fx("parts-1"));
  const asked = play(fresh(), [{ type: "start" }, { type: "status", node: "planner", status: "working" }, { type: "status", node: "planner", status: "blocked", ask: one }]).run;
  const reading = answering(one, 0);
  const { run, effects } = play(asked, [{ type: "answering", node: "planner", ask: reading }]);
  const n = run.nodes.planner;
  assert.deepEqual([n.ask.id, n.asks, n.seen, n.dialog], [reading.id, true, "blocked", one.dialog]);
  assert.equal(effects.length, 0);
  assert.equal(stateOf(run.flow.nodes.find((d) => d.id === "planner"), n).text, "● asks you");
  const two = play(run, [{ type: "status", node: "planner", status: "blocked", ask: nodeAsk(status["parts-2"], fx("parts-2")) }]);
  assert.equal(two.run.nodes.planner.ask.current, 1);
  assert.equal(two.effects.filter((f) => f.kind === "notify").length, 0);
  const again = play(run, [{ type: "status", node: "planner", status: "blocked", ask: one }]);
  assert.equal(again.run.nodes.planner.ask.id, one.id, "after 5 s the part on the screen shows again");
  assert.equal(again.effects.filter((f) => f.kind === "notify").length, 0, "with no notification");
  const other = nodeAsk({ ...status["parts-1"], msg: "answer: Which port? (8080 · 9090)" }, "");
  assert.equal(play(run, [{ type: "status", node: "planner", status: "blocked", ask: other }]).effects.filter((f) => f.kind === "notify").length, 1, "another question notifies");
  const idle = play(fresh(), [{ type: "start" }, { type: "status", node: "planner", status: "working" }, { type: "answering", node: "planner", ask: reading }]).run;
  assert.equal(idle.nodes.planner.ask, null, "no card for a node that asks nothing");
  assert.equal(play(run, [{ type: "status", node: "planner", status: "working" }]).run.nodes.planner.ask, null);
});

test("work, a report and an end clear the node's question", () => {
  const asking = play(fresh(), [{ type: "start" }, { type: "status", node: "planner", status: "working" }, { type: "status", node: "planner", status: "blocked", ask: ASK }]).run;
  assert.equal(play(asking, [{ type: "status", node: "planner", status: "working" }]).run.nodes.planner.ask, null);
  const reported = play(asking, [{ type: "report", node: "planner", report: { plan: "p.md" } }]).run.nodes.planner;
  assert.deepEqual([reported.ask, reported.asks], [null, false]);
  const ended = play(asking, [{ type: "ended", node: "planner" }]).run.nodes.planner;
  assert.deepEqual([ended.ask, ended.asks], [null, false]);
});

test("changes sent at the gate go back to the Planner as a new round with your note", () => {
  const { run, effects } = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, ...finish("planner", { plan: "p.md" }), { type: "send", node: "ok", text: "Keep the 429 body as it is." }]);
  assert.equal(run.nodes.ok.state, "idle");
  assert.equal(run.nodes.planner.round, 2);
  assert.match(effects.at(-2).text, /## Note from the person\n\nKeep the 429 body/);
  assert.equal(effects.at(-1).kind, "send");
});

test("a stopped run stays stopped", () => {
  const { run } = play(fresh(), [{ type: "start" }, { type: "stop" }, { type: "status", node: "planner", status: "blocked" }]);
  assert.equal(run.status, "stopped");
});

test("events for a node the run does not have change nothing", () => {
  const r = fresh();
  assert.deepEqual(apply(r, { type: "approve", node: "nope" }), { run: r, effects: [] });
});

test("Quick fix starts the Builder on the request itself", () => {
  const { effects } = play(fresh("quick-fix"), [{ type: "start" }]);
  assert.match(effects[0].text, /### request, from the Request\n\nAdd burst limits/);
  assert.equal(effects[1].node, "builder");
});

test("the brief carries your instructions and tools", () => {
  const r = fresh();
  r.flow.nodes[1].instructions = "Check the quota logs in acme-logs first.";
  r.flow.nodes[1].tools = ["acme-logs", "gh"];
  const text = brief(r, "planner", 1);
  assert.match(text, /## Instructions from the person\n\nCheck the quota logs/);
  assert.match(text, /## Tools\n\nUse these tools and MCP servers where they help: acme-logs, gh\./);
});

test("a run with no end node is done once nothing works or waits", () => {
  const r = fresh();
  r.flow.nodes = r.flow.nodes.filter((n) => n.id !== "ready");
  r.flow.wires = r.flow.wires.filter((w) => w.to !== "ready");
  delete r.nodes.ready;
  const { run } = play(r, [{ type: "start" }, ...finish("planner", { plan: "p.md" }), { type: "approve", node: "ok" }, ...finish("builder", { pr: PR }), ...finish("verifier", {})]);
  assert.equal(run.status, "done");
});

test("one more round after the limit goes back to the Builder once, then stops at the limit again", () => {
  let { run } = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, ...finish("planner", { plan: "p.md" }), { type: "approve", node: "ok" }, { type: "started", node: "builder", terminal: "t2" }, ...finish("builder", { pr: PR }), { type: "started", node: "verifier", terminal: "t3" }]);
  const changes = finish("verifier", { changes: ["x"] });
  for (let i = 0; i < 3; i += 1) ({ run } = play(run, [...changes, ...finish("builder", { pr: PR })]));
  ({ run } = play(run, changes));
  assert.equal(run.nodes.verifier.state, "needs");
  let effects;
  ({ run, effects } = play(run, [{ type: "more", node: "verifier" }]));
  assert.equal(run.nodes.builder.round, 5);
  assert.equal(effects.at(-1).kind, "send");
  assert.equal(run.status, "running");
  ({ run } = play(run, [...finish("builder", { pr: PR }), ...changes]));
  assert.match(run.nodes.verifier.problem, /ran 3 times/);
});

test("one more round does nothing for a node that is not at a loop limit", () => {
  const r = play(fresh(), [{ type: "start" }]).run;
  assert.deepEqual(apply(r, { type: "more", node: "planner" }).effects, []);
});

test("the run screen reads each node's state and selects the node that needs you first", () => {
  let { run } = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, ...finish("planner", { plan: "p.md" })]);
  const def = (id) => run.flow.nodes.find((n) => n.id === id);
  assert.deepEqual(stateOf(def("ok"), run.nodes.ok), { text: "● waits for you", ink: "blocked" });
  assert.deepEqual(stateOf(def("planner"), run.nodes.planner), { text: "✓ done", ink: "done" });
  assert.deepEqual(stateOf(def("builder"), run.nodes.builder), { text: "not started", ink: "muted" });
  assert.equal(focusOf(run), "ok");
  ({ run } = play(run, [{ type: "approve", node: "ok" }]));
  assert.equal(focusOf(run), "builder");
  assert.deepEqual(stateOf(def("builder"), run.nodes.builder), { text: "◐ working", ink: "working" });
});

test("a command names its run after a colon", () => {
  assert.deepEqual(commandOf("approve"), { verb: "approve", run: null });
  assert.deepEqual(commandOf("approve:14"), { verb: "approve", run: "14" });
  assert.deepEqual(commandOf("stop:r1"), { verb: "stop", run: "r1" });
  assert.deepEqual(commandOf("stop:"), { verb: "stop", run: null });
});

test("waitingGate finds the Approval that waits, and only that one", () => {
  const run = fresh("full-feature");
  assert.equal(waitingGate(run), null);
  run.nodes.ok.state = "waiting";
  assert.equal(waitingGate(run).id, "ok");
  run.nodes.ok.state = "done";
  assert.equal(waitingGate(run), null);
});

test("a run in the canvas folder tells its agents to make its planned branch and never push to the default one", () => {
  const r = { ...fresh(), where: "folder", worktree: "/src/acme-api", branch: "main", createdBranch: null, plannedBranch: "feature/burst-limits-14" };
  for (const [node, round] of [["planner", 1], ["builder", 1], ["builder", 2], ["verifier", 1]]) {
    const text = brief(r, node, round);
    assert.match(text, /You work in \/src\/acme-api, the person's own folder, not a worktree, on the branch main when the run started\./);
    assert.match(text, /Before your first commit, make the branch feature\/burst-limits-14 and work on it\. When it is there already, an earlier round made it: continue it\. Never commit or push to the default branch\./);
  }
  assert.match(brief(fresh(), "planner", 1), /You work in \/wt\/acme-api\/af-14, on the branch af\/full-feature-14\./);
});

test("continue gives a done or stopped run new instructions: the Builder starts a new round with them in its brief", () => {
  let r = { ...fresh(), status: "done" };
  for (const n of Object.values(r.nodes)) n.state = "done";
  r.nodes.builder.round = 1;
  r.nodes.builder.tab = "#14 Builder";
  assert.equal(continueTarget(r), "builder");
  const { run, effects } = apply({ ...r, status: "stopped" }, { type: "continue", text: "Resolve the conflict with main" });
  assert.equal(run.status, "running");
  assert.equal(run.nodes.builder.round, 2);
  assert.equal(run.nodes.builder.state, "working");
  assert.match(effects[0].text, /## Note from the person\n\nResolve the conflict with main/);
  assert.equal(effects[1].kind, "send");
  assert.match(run.log.at(-1).text, /You continued the run at Builder: Resolve the conflict/);
  assert.equal(apply(r, { type: "continue", text: "  " }).effects.length, 0);
  const planner = apply(r, { type: "continue", node: "planner", text: "Plan the 429 test too" }).run;
  assert.equal(planner.nodes.planner.state, "working");
});

test("started keeps the agent's session id and clears a dead terminal on a restart", () => {
  const r = fresh();
  r.nodes.builder.terminal = "t9";
  const a = apply(r, { type: "started", node: "builder", tab: "#14 Builder", terminal: null, session: "s-1" }).run;
  assert.equal(a.nodes.builder.terminal, null);
  assert.equal(a.nodes.builder.session, "s-1");
  assert.equal(apply(a, { type: "started", node: "builder", terminal: "t10" }).run.nodes.builder.session, "s-1");
});

test("a run in the canvas folder continues a work branch, and makes its planned one from a default branch or a detached head", () => {
  const r = { ...fresh(), where: "folder", worktree: "/src/acme-api", branch: "feature/burst-limits", createdBranch: null };
  assert.match(brief(r, "planner", 1), /on the branch feature\/burst-limits\. Continue that branch: commit to it and push to it; do not make a new branch\./);
  const planned = { ...r, plannedBranch: "feature/burst-limits-14" };
  for (const branch of ["main", "master", "develop", "dev"]) assert.match(brief({ ...planned, branch }, "planner", 1), new RegExp(`on the branch ${branch} when the run started\\. Before your first commit, make the branch feature/burst-limits-14`));
  for (const branch of ["HEAD", ""]) assert.match(brief({ ...planned, branch }, "planner", 1), /not a worktree\. Before your first commit, make the branch feature\/burst-limits-14/);
});

test("a run in a folder outside git gets no word on branches", () => {
  const text = brief({ ...fresh(), where: "folder", worktree: "/notes", branch: "", createdBranch: null }, "planner", 1);
  assert.match(text, /You work in \/notes, the person's own folder, not a worktree\.\n/);
  assert.doesNotMatch(text.split("## Your job")[0], /branch|commit/);
});

test("an old folder run continues the af/ branch it has, and no brief asks for a new one", () => {
  const r = { ...fresh(), where: "folder", worktree: "/src/acme-api", branch: "main" };
  const has = brief({ ...r, createdBranch: null, plannedBranch: "af/full-feature-14", legacyBranch: "af/full-feature-14" }, "builder", 2);
  assert.match(has, /This run already has the branch af\/full-feature-14: switch to it before your first commit, commit to it and push to it; do not make a new branch\./);
  const gone = brief({ ...r, createdBranch: null, plannedBranch: "feature/burst-limits-14", legacyBranch: "af/full-feature-14" }, "builder", 2);
  assert.match(gone, /make the branch feature\/burst-limits-14/);
  assert.doesNotMatch(gone, /af\//);
  const unread = brief(r, "builder", 2);
  assert.match(unread, /When this run made a branch already, continue it\. Else make a new branch before your first commit, with a name for the work that ends in -14\. Never commit/);
  assert.doesNotMatch(unread, /af\//);
});

test("an agent's brief tells it to hand work beyond its round to its canvas's pilot", () => {
  const r = { ...fresh(), canvas: "acme-shop", handoff: "/m/tools/handoff.mjs" };
  assert.match(brief(r, "builder", 1), /## Work that is not for this round[\s\S]*node \/m\/tools\/handoff\.mjs acme-shop "<the work in full sentences>" --from "run 14 Builder"/);
  assert.doesNotMatch(brief(fresh(), "builder", 1), /Work that is not for this round/);
});

const wire = (id, from, to, name, extra = {}) => ({ id, from, to, name, type: "text", send: "", when: "", use: "", wait: true, ...extra });
const agent = (id, extra = {}) => ({ id, kind: "agent", template: "custom", runtime: "claude", model: "", effort: "", permission: "", tools: [], instructions: "", start: "together", busy: "hold", x: 0, y: 0, ...extra });
function custom(nodes, wires) {
  const flow = { version: 2, name: "Acme", description: "", nodes: [{ id: "request", kind: "request", x: 0, y: 0 }, ...nodes], wires };
  return newRun({ id: "r2", number: 3, flow, repo: "/src", text: "Fix the quota bug.", worktree: "/wt", branch: "b", space: "s", now: 0 });
}

test("a wire's send text goes into the sender's brief and its use text into the receiver's", () => {
  const r = custom([agent("a"), agent("b")], [wire("w1", "request", "a", "request"), wire("w2", "a", "b", "api notes", { send: "A list of the endpoints.", when: "the plan changes an endpoint", use: "Update docs/api.md." })]);
  let { run, effects } = play(r, [{ type: "start" }]);
  assert.match(effects[0].text, /- "api notes", to the Agent \(text\): A list of the endpoints\. Send it only when the plan changes an endpoint\./);
  assert.match(effects[0].text, /"api notes": "<text>"\n}\n\nLeave out a wire whose condition does not hold\./);
  ({ run, effects } = play(run, finish("a", { "api notes": "GET /v1/limits" })));
  assert.match(effects.find((f) => f.kind === "write").text, /### api notes, from the Agent\n\nGET \/v1\/limits\n\nWhat to do with it: Update docs\/api\.md\./);
  ({ run, effects } = play(run, finish("b", {})));
  assert.equal(run.status, "done");
});

test("a node that waits for two wires starts once both arrive, together; one that starts on each starts on the first", () => {
  const nodes = [agent("a"), agent("b"), agent("c")];
  const wires = [wire("w1", "request", "a", "request"), wire("w2", "request", "b", "request"), wire("w3", "a", "c", "one"), wire("w4", "b", "c", "two")];
  let { run } = play(custom(nodes, wires), [{ type: "start" }, ...finish("a", { one: "first" })]);
  assert.equal(run.nodes.c.state, "idle");
  ({ run } = play(run, finish("b", { two: "second" })));
  assert.equal(run.nodes.c.state, "working");
  assert.equal(run.nodes.c.round, 1);
  ({ run } = play(custom([agent("a"), agent("b"), agent("c", { start: "each" })], wires), [{ type: "start" }, ...finish("a", { one: "first" })]));
  assert.equal(run.nodes.c.state, "working");
  const off = wires.map((w) => (w.id === "w4" ? { ...w, wait: false } : w));
  ({ run } = play(custom(nodes, off), [{ type: "start" }, ...finish("a", { one: "first" })]));
  assert.equal(run.nodes.c.state, "working", "a wire it does not wait for does not hold it back");
});

test("a wire that arrives while the agent works waits for its next round, or goes into its chat now", () => {
  const nodes = (busy) => [agent("a"), agent("b"), agent("c", { start: "each", busy })];
  const wires = [wire("w1", "request", "a", "request"), wire("w2", "request", "b", "request"), wire("w3", "a", "c", "one"), wire("w4", "b", "c", "two")];
  let { run, effects } = play(custom(nodes("hold"), wires), [{ type: "start" }, ...finish("a", { one: "first" }), ...finish("b", { two: "second" })]);
  assert.deepEqual(run.nodes.c.queue, ["w4"]);
  assert.equal(run.nodes.c.round, 1);
  ({ run, effects } = play(run, finish("c", {})));
  assert.equal(run.nodes.c.round, 2, "the held wire starts its next round");
  assert.match(effects.find((f) => f.kind === "write").text, /### two, from the Agent\n\nsecond/);
  ({ run, effects } = play(custom(nodes("now"), wires), [{ type: "start" }, ...finish("a", { one: "first" }), ...finish("b", { two: "second" })]));
  assert.equal(run.nodes.c.round, 1);
  assert.match(effects.find((f) => f.kind === "send" && f.node === "c").text, /^New input "two" from the Agent: second/);
});

test("a fixed loop runs all its rounds, also after the condition stops holding, and only then sends the other wires", () => {
  const nodes = [agent("build"), agent("check"), { id: "end", kind: "end", x: 0, y: 0 }];
  const wires = [wire("w1", "request", "build", "request"), wire("w2", "build", "check", "work"),
    wire("w3", "check", "build", "fixes", { type: "changes", when: "you ask for changes", wait: false, loop: { mode: "fixed", max: 2 } }),
    wire("w4", "check", "end", "approved", { type: "pr", when: "you approve" })];
  let { run } = play(custom(nodes, wires), [{ type: "start" }, ...finish("build", { work: "v1" })]);
  assert.deepEqual(sendsOf(run, "check").map((w) => [w.name, w.when]), [["fixes", ""]]);
  ({ run } = play(run, [...finish("check", { fixes: ["one"] }), ...finish("build", { work: "v2" }), ...finish("check", { fixes: ["none left"] }), ...finish("build", { work: "v3" })]));
  assert.equal(run.loops.w3, 2);
  assert.equal(run.nodes.build.round, 3);
  assert.deepEqual(sendsOf(run, "check").map((w) => w.name), ["approved"]);
  ({ run } = play(run, finish("check", { approved: PR })));
  assert.equal(run.nodes.end.state, "done");
  assert.equal(run.status, "done");
});

test("a run saved before wires had names reads with named wires and no old loop counts", () => {
  const old = { id: "r9", flow: { version: 1, name: "Old", nodes: [{ id: "request", kind: "request" }, { id: "b", kind: "agent", template: "builder" }], wires: [{ from: "request.text", to: "b.task" }] }, nodes: { request: {}, b: {} }, loops: { "x.y>z.w": 2 } };
  const run = upgradeRun(old);
  assert.equal(run.flow.version, 2);
  assert.deepEqual(run.flow.wires.map((w) => [w.from, w.to, w.name]), [["request", "b", "request"]]);
  assert.deepEqual(run.loops, {});
  assert.deepEqual(run.nodes.b.queue, []);
});

test("an agent whose terminal ended is read for its report, and with none the run needs you", () => {
  let { run, effects } = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, { type: "status", node: "planner", status: "working" }, { type: "ended", node: "planner" }]);
  const read = effects.find((f) => f.kind === "read-report");
  assert.ok(read?.ended, "the run asks for the report of the agent that ended");
  ({ run } = play(run, [{ type: "report", node: "planner", report: null, ended: true }]));
  assert.equal(run.status, "needs");
  assert.equal(run.nodes.planner.state, "needs");
  assert.match(run.nodes.planner.problem, /terminal ended before it wrote a report/);
  ({ run } = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, { type: "ended", node: "planner" }, { type: "report", node: "planner", report: { plan: ".plans/burst-limits.md" } }]));
  assert.equal(run.nodes.planner.state, "done", "a report that is there still counts");
  ({ run, effects } = play(run, [{ type: "ended", node: "planner" }]));
  assert.ok(!effects.some((f) => f.kind === "read-report"), "a node that is done is not read again");
});

/** What a reply card shows of a node's reply, without the id that a close names. */
const shown = (reply) => {
  assert.ok(reply.id, "each reply has an id");
  return { text: reply.text, asks: reply.asks };
};

const MESSAGE = "I added the per-key limiter in src/limits.js.\n\nShould the daily limit reset at midnight UTC, or at each key's own midnight?";
const resting = () => play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, { type: "status", node: "planner", status: "working" }, { type: "status", node: "planner", status: "idle" }]);

test("an agent that ends its turn with no report while its terminal lives waits for your reply, with its last message, and no ✕", () => {
  const { run, effects } = play(resting().run, [{ type: "report", node: "planner", report: null, reply: { text: MESSAGE, asks: true } }]);
  const n = run.nodes.planner, def = run.flow.nodes.find((d) => d.id === "planner");
  assert.equal(n.state, "needs");
  assert.equal(run.status, "needs");
  assert.deepEqual(shown(n.reply), { text: MESSAGE, asks: true });
  assert.equal(n.problem, "Planner waits for your reply");
  assert.deepEqual(stateOf(def, n), { text: "● waits for your reply", ink: "blocked" });
  const notes = effects.filter((f) => f.kind === "notify");
  assert.equal(notes.length, 1);
  assert.equal(notes[0].text, "Full feature #14: Planner waits for your reply");
  assert.equal(notes[0].body, "I added the per-key limiter in src/limits.js.", "the body is the first line of the message");
  assert.equal(notes[0].run, "r1");
  const quiet = play(resting().run, [{ type: "report", node: "planner", report: null }]).run.nodes.planner;
  assert.deepEqual(shown(quiet.reply), { text: "", asks: false }, "a runtime with no transcript gives no text");
  assert.equal(stateOf(def, quiet).text, "● waits for your reply");
  const long = play(resting().run, [{ type: "report", node: "planner", report: null, reply: { text: "x".repeat(300), asks: false } }]).effects.find((f) => f.kind === "notify");
  assert.equal(long.body.length, 160);
});

test("a reply puts a node that waits for your reply back to working, and so does an answer in its own tab", () => {
  const waiting = play(resting().run, [{ type: "report", node: "planner", report: null, reply: { text: MESSAGE, asks: true } }]).run;
  let { run, effects } = play(waiting, [{ type: "told", node: "planner", text: "UTC" }]);
  assert.equal(run.nodes.planner.state, "working");
  assert.equal(run.nodes.planner.problem, "");
  assert.equal(run.nodes.planner.reply, undefined);
  assert.equal(run.status, "running");
  assert.deepEqual(effects, [], "a reply starts no new round");
  ({ run } = play(waiting, [{ type: "status", node: "planner", status: "working" }]));
  assert.equal(run.nodes.planner.state, "working");
  assert.equal(run.nodes.planner.reply, undefined);
  ({ run } = play(waiting, [{ type: "ended", node: "planner" }, { type: "report", node: "planner", report: null, ended: true }]));
  assert.equal(run.nodes.planner.reply, undefined);
  assert.match(run.nodes.planner.problem, /terminal ended before it wrote a report/);
  assert.equal(stateOf(run.flow.nodes.find((d) => d.id === "planner"), run.nodes.planner).text, "✕ needs you", "an ended terminal keeps the ✕");
  ({ run } = play(waiting, [{ type: "status", node: "planner", status: "working" }, { type: "status", node: "planner", status: "done" }, { type: "report", node: "planner", report: { plan: "" } }]));
  assert.equal(stateOf(run.flow.nodes.find((d) => d.id === "planner"), run.nodes.planner).text, "✕ needs you", "a report with a problem keeps the ✕");
  ({ run } = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, { type: "told", node: "planner", text: "Keep the 429 body." }]));
  assert.equal(run.nodes.planner.state, "working", "a told to a working node changes nothing");
});

test("a turn that starts and ends between two passes moves Herdr's turn count, and the run reads the report", () => {
  let { run, effects } = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, { type: "status", node: "planner", status: "working", turn: 0 }, { type: "status", node: "planner", status: "done", turn: 1 }]);
  assert.equal(effects.filter((f) => f.kind === "read-report").length, 1);
  ({ run, effects } = play(run, [{ type: "report", node: "planner", report: null, reply: { text: "Should I keep the 429 body?", asks: true } }, { type: "told", node: "planner", text: "Yes." }]));
  assert.equal(run.nodes.planner.state, "working");
  ({ run, effects } = play(run, [{ type: "status", node: "planner", status: "done", turn: 1 }]));
  assert.equal(effects.filter((f) => f.kind === "read-report").length, 0, "the same turn reads nothing");
  ({ run, effects } = play(run, [{ type: "status", node: "planner", status: "done", turn: 2 }]));
  assert.equal(effects.filter((f) => f.kind === "read-report").length, 1, "a new turn with no working between reads the report");
  assert.equal(run.nodes.planner.turn, 2);
});

test("an answer in the agent's own tab whose turn ends between two passes takes the reply away and reads the report", () => {
  let { run, effects } = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, { type: "status", node: "planner", status: "working", turn: 0 }, { type: "status", node: "planner", status: "idle", turn: 1 }, { type: "report", node: "planner", report: null, reply: { text: "Should I keep the 429 body?", asks: true } }]);
  assert.ok(run.nodes.planner.reply);
  ({ run, effects } = play(run, [{ type: "status", node: "planner", status: "idle", turn: 1 }]));
  assert.deepEqual(effects, [], "the same turn changes nothing");
  assert.ok(run.nodes.planner.reply);
  ({ run, effects } = play(run, [{ type: "status", node: "planner", status: "idle", turn: 2 }]));
  assert.equal(run.nodes.planner.reply, undefined);
  assert.equal(run.nodes.planner.state, "working");
  assert.equal(run.nodes.planner.problem, "");
  assert.deepEqual(effects.map((f) => [f.kind, f.path]), [["read-report", "/wt/acme-api/af-14/.agent-flows/14/planner-1.json"]], "the report of the same round");
  ({ run } = play(run, [{ type: "report", node: "planner", report: { plan: ".plans/burst-limits.md" } }]));
  assert.equal(run.nodes.planner.state, "done", "the report the agent wrote in that turn counts");
  ({ run } = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, { type: "status", node: "planner", status: "working", turn: 0 }, { type: "status", node: "planner", status: "idle", turn: 1 }, { type: "report", node: "planner", report: null, reply: { text: "x", asks: false } }, { type: "status", node: "planner", status: "idle", turn: 2 }, { type: "report", node: "planner", report: null, reply: { text: "Should I add a test?", asks: true } }]));
  assert.deepEqual(shown(run.nodes.planner.reply), { text: "Should I add a test?", asks: true }, "with no report, the card shows the new message");
});

/** Plays events at one time, in ms: apply takes `now` from it. */
function playAt(run, now, events) {
  const effects = [];
  for (const e of events) {
    const out = apply(run, e, now);
    run = out.run;
    effects.push(...out.effects);
  }
  return { run, effects };
}

const reads = (fx) => fx.filter((f) => f.kind === "read-report").length;
const SENT = 100000;

/** Full feature #14 with the Approval sent back to the Planner at SENT: round 2 starts in the Planner's own terminal, whose last status was done at turn 1. */
function sentBack() {
  const { run } = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, { type: "status", node: "planner", status: "working", turn: 0 }, { type: "status", node: "planner", status: "done", turn: 1 }, { type: "report", node: "planner", report: { plan: ".plans/burst-limits.md" } }]);
  assert.equal(run.nodes.ok.state, "waiting");
  const out = playAt(run, SENT, [{ type: "send", node: "ok", text: "Split the plan in two." }]);
  assert.deepEqual(kinds(out.effects), ["write", "send:planner"]);
  return out.run;
}

test("input, then Herdr's old idle or done, then work: no report is read, no reply card shows, and the node reads as working", () => {
  for (const old of ["idle", "done"]) {
    let { run, effects } = playAt(sentBack(), SENT + 1500, [{ type: "status", node: "planner", status: old, turn: 1 }]);
    assert.equal(reads(effects), 0, `${old} right after the input is the last turn's status`);
    assert.equal(run.nodes.planner.state, "working");
    assert.equal(run.nodes.planner.reply, undefined);
    assert.deepEqual(stateOf(run.flow.nodes.find((d) => d.id === "planner"), run.nodes.planner), { text: "◐ working · round 2", ink: "working" });
    ({ run, effects } = playAt(run, SENT + 2500, [{ type: "status", node: "planner", status: "working", turn: 1 }]));
    assert.equal(reads(effects), 0);
    assert.equal(run.nodes.planner.wake, undefined, "work after the input ends the wait");
    ({ run, effects } = playAt(run, SENT + 9000, [{ type: "status", node: "planner", status: "done", turn: 2 }]));
    assert.equal(reads(effects), 1, "the end of the new turn reads the report");
  }
});

test("input, then work, then idle or done: the report is read at once, and with none the reply card shows", () => {
  for (const end of ["idle", "done"]) {
    let { run, effects } = playAt(sentBack(), SENT + 1000, [{ type: "status", node: "planner", status: "working", turn: 1 }, { type: "status", node: "planner", status: end, turn: 2 }]);
    assert.deepEqual(effects.map((f) => [f.kind, f.path]), [["read-report", "/wt/acme-api/af-14/.agent-flows/14/planner-2.json"]]);
    ({ run } = playAt(run, SENT + 1000, [{ type: "report", node: "planner", report: null, reply: { text: "Which half first?", asks: true } }]));
    assert.equal(run.nodes.planner.state, "needs");
    assert.deepEqual(shown(run.nodes.planner.reply), { text: "Which half first?", asks: true });
  }
  const { effects } = playAt(sentBack(), SENT + 1000, [{ type: "status", node: "planner", status: "blocked", turn: 1 }, { type: "status", node: "planner", status: "idle", turn: 1 }]);
  assert.equal(reads(effects), 1, "a question after the input also ends the wait");
});

test("after a reply from the card, a turn count that moves reads the report, also with no work seen", () => {
  let { run } = playAt(sentBack(), SENT + 1000, [{ type: "status", node: "planner", status: "working", turn: 1 }, { type: "status", node: "planner", status: "idle", turn: 2 }, { type: "report", node: "planner", report: null, reply: { text: "Which half first?", asks: true } }]);
  let effects;
  ({ run, effects } = playAt(run, SENT + 5000, [{ type: "told", node: "planner", text: "The API half." }]));
  assert.deepEqual(effects, []);
  assert.deepEqual(run.nodes.planner.wake, { at: SENT + 5000, turn: 2 });
  ({ run, effects } = playAt(run, SENT + 6000, [{ type: "status", node: "planner", status: "done", turn: 2 }]));
  assert.equal(reads(effects), 0, "the last turn's done reads nothing");
  assert.equal(run.nodes.planner.state, "working");
  ({ run, effects } = playAt(run, SENT + 8000, [{ type: "status", node: "planner", status: "done", turn: 3 }]));
  assert.equal(reads(effects), 1, "a turn that started and ended between two passes reads the report");
  assert.equal(run.nodes.planner.wake, undefined);
});

test("a resumed agent in a new terminal, whose turn count starts again lower, reads nothing until it works", () => {
  let { run } = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, { type: "status", node: "planner", status: "working", turn: 2 }, { type: "status", node: "planner", status: "done", turn: 3 }, { type: "report", node: "planner", report: { plan: ".plans/burst-limits.md" } }, { type: "agent-ended", node: "planner" }]);
  let effects;
  ({ run } = playAt(run, SENT, [{ type: "send", node: "ok", text: "Split the plan in two." }, { type: "started", node: "planner", terminal: "t9" }]));
  assert.equal(run.nodes.planner.turn, undefined, "a new terminal counts its turns from the start");
  ({ run, effects } = playAt(run, SENT + 1000, [{ type: "status", node: "planner", status: "idle", turn: 0 }]));
  assert.equal(reads(effects), 0);
  assert.equal(run.nodes.planner.state, "working");
  ({ run, effects } = playAt(run, SENT + 1500, [{ type: "status", node: "planner", status: "done", turn: 1 }]));
  assert.equal(reads(effects), 1, "a first turn that ended between two passes reads the report");
  ({ run } = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, { type: "status", node: "planner", status: "working", turn: 2 }, { type: "status", node: "planner", status: "done", turn: 3 }, { type: "report", node: "planner", report: { plan: ".plans/burst-limits.md" } }]));
  ({ run, effects } = playAt(run, SENT, [{ type: "send", node: "ok", text: "Split the plan in two." }, { type: "started", node: "planner", terminal: "t9" }, { type: "status", node: "planner", status: "done", turn: 1 }]));
  assert.equal(reads(effects), 1, "a new terminal whose first turn already ended reads the report");
});

test("a new agent's first idle, before it takes its brief, reads nothing", () => {
  let { run, effects } = playAt(fresh(), SENT, [{ type: "start" }, { type: "started", node: "planner", tab: "#14 Planner", terminal: null }, { type: "started", node: "planner", terminal: "t1" }, { type: "status", node: "planner", status: "idle", turn: 0 }]);
  assert.equal(reads(effects), 0);
  assert.equal(run.nodes.planner.state, "working");
  assert.ok(!run.log.some((l) => /waits for your reply/.test(l.text)));
  ({ run, effects } = playAt(run, SENT + 500, [{ type: "status", node: "planner", status: "working", turn: 0 }, { type: "status", node: "planner", status: "idle", turn: 1 }]));
  assert.equal(reads(effects), 1);
});

test("idle 20 s after the input reads the report, also with no status change", () => {
  let { run, effects } = playAt(sentBack(), SENT + 1000, [{ type: "status", node: "planner", status: "idle", turn: 1 }]);
  assert.equal(reads(effects), 0);
  ({ run, effects } = playAt(run, SENT + 19999, [{ type: "status", node: "planner", status: "idle", turn: 1 }]));
  assert.equal(reads(effects), 0, "19.999 s is still the wait");
  ({ run, effects } = playAt(run, SENT + WAKE_MS, [{ type: "status", node: "planner", status: "idle", turn: 1 }]));
  assert.equal(reads(effects), 1, "the same idle at 20 s reads the report");
  assert.equal(run.nodes.planner.wake, undefined);
  ({ run } = playAt(run, SENT + WAKE_MS, [{ type: "report", node: "planner", report: null, reply: { text: "Done?", asks: true } }]));
  assert.equal(run.nodes.planner.state, "needs");
  assert.ok(run.nodes.planner.reply);
  ({ effects } = playAt(sentBack(), SENT + WAKE_MS + 5000, [{ type: "status", node: "planner", status: "done", turn: 1 }]));
  assert.equal(reads(effects), 1, "a first status after 20 s reads the report");
});

test("the notification body leaves out a message's leading markdown marks", () => {
  for (const [text, body] of [["## Summary\n\nThe limiter is in.", "Summary"], ["> note: tests pass\nShould I push?", "note: tests pass"], ["- one\n- two", "one"]]) {
    const { effects } = play(resting().run, [{ type: "report", node: "planner", report: null, reply: { text, asks: false } }]);
    assert.equal(effects.find((f) => f.kind === "notify").body, body, text);
  }
});

test("Ask for the report asks the agent for the report of its round, with the wires it must send", () => {
  const { run } = resting();
  assert.equal(reportAsk(run, "planner"), 'If your work is done, write your report now: the file /wt/acme-api/af-14/.agent-flows/14/planner-1.json, with the wire "plan", as the section "When you finish" of your brief says. If it is not done, say what is left.');
});

test("an agent that the runner ended starts again once in its own chat; one that a person killed needs you", async () => {
  const { REVIVE } = await import("../mods/agent-flows/run.js");
  let { run, effects } = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, { type: "status", node: "planner", status: "working" }]);
  const over = [{ type: "ended", node: "planner" }, { type: "report", node: "planner", report: null, ended: true }];
  const byHand = play(run, over).run;
  assert.equal(byHand.nodes.planner.state, "needs", "a person ended it, so nothing starts");
  assert.equal(byHand.nodes.planner.round, 1);
  assert.match(byHand.nodes.planner.problem, /terminal ended before it wrote a report/);
  ({ run, effects } = play(run, [{ type: "agent-ended", node: "planner" }, ...over]));
  assert.equal(run.nodes.planner.state, "working");
  assert.equal(run.nodes.planner.round, 2);
  assert.equal(run.status, "running");
  const brief = effects.find((f) => f.kind === "write");
  assert.ok(brief.text.includes(REVIVE), "the new round's brief says to carry on");
  assert.ok(effects.some((f) => f.kind === "send" && f.node === "planner"), "the runner types the brief line, which starts the agent again when its terminal is gone");
  ({ run } = play(run, over));
  assert.equal(run.nodes.planner.state, "needs");
  assert.match(run.nodes.planner.problem, /terminal ended before it wrote a report/);
});

test("a stopped run shows no node as working: its working nodes read as stopped, on the graph and in its summary", async () => {
  const { nowText } = await import("../mods/agent-flows/pilot.js");
  const { run: going } = play(fresh(), [{ type: "start" }, { type: "status", node: "planner", status: "working" }]);
  assert.equal(stateOf(going.flow.nodes.find((d) => d.id === "planner"), going.nodes.planner, going.status).text, "◐ working");
  const { run } = play(going, [{ type: "stop" }]);
  assert.equal(run.status, "stopped");
  const def = run.flow.nodes.find((d) => d.id === "planner");
  const st = stateOf(def, run.nodes.planner, run.status);
  assert.notEqual(st.ink, "working");
  assert.equal(st.text, "■ stopped");
  assert.ok(!isWorking(run, run.nodes.planner));
  assert.ok(isWorking(going, going.nodes.planner));
  const now = nowText({ name: "x", nodes: [], wires: [] }, "x", [{ ...run, canvas: "x" }], []);
  assert.match(now, /`planner` stopped/);
});

test("the brief names the branch a run's worktree started from, and where its pull requests go", async () => {
  const { refOf } = await import("../mods/agent-flows/flow.js");
  const run = newRun({ id: "5", number: 5, flow: flowOf("full-feature"), repo: "/w/acme-api", text: "Fix it.", worktree: "/w/wt", branch: "af/full-feature-5", space: "api", now: 1 });
  const builder = run.flow.nodes.find((n) => n.template === "builder").id;
  assert.doesNotMatch(brief(run, builder, 1), /starts from/);
  run.base = "origin/develop";
  assert.match(brief(run, builder, 1), /The branch starts from origin\/develop: open pull requests against develop/);
  run.base = "origin/HEAD";
  assert.doesNotMatch(brief(run, builder, 1), /starts from/);
  assert.equal(refOf(" origin/develop "), "origin/develop");
  for (const bad of ["-x", "a..b", "a b", "x.lock", "x/", ""]) assert.equal(refOf(bad), "", bad);
});

const RETRY = { kind: "retrying", attempt: 3, max: 10, wait: 20, text: "529 Overloaded" };
const STOP = { kind: "error", text: "API Error: The response stopped arriving. The response above may be incomplete.", error: "server_error" };
const WAITS = { kind: "limit", resets: "9:20am", waits: true, text: "You've hit your 5-hour limit · resets 9:20am (UTC)" };
const working = () => play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, { type: "status", node: "planner", status: "working" }]).run;
const plannerDef = () => flowOf("full-feature").nodes.find((d) => d.id === "planner");

test("a retry, a limit Claude Code waits out and no output keep the node working, with the state on it", () => {
  for (const [agent, text] of [[RETRY, "↻ retrying 3/10 · 20s"], [WAITS, "◷ limit · resets 9:20am"], [{ kind: "quiet", minutes: 14, last: "Bash: npm test" }, "◌ no output 14m"]]) {
    const { run, effects } = play(working(), [{ type: "status", node: "planner", status: agent.kind === "limit" ? "error" : "working", agent }]);
    assert.equal(run.nodes.planner.state, "working", agent.kind);
    assert.equal(run.status, "running");
    assert.deepEqual(run.nodes.planner.agent, { ...agent, ...(agent.kind === "retrying" ? { tries: 3 } : {}), at: 1 });
    assert.deepEqual(stateOf(plannerDef(), run.nodes.planner), { text, ink: "working" });
    assert.deepEqual(effects, [], "no notification");
  }
});

test("a stop on an API error makes the node need you, with one notification for the stop", () => {
  let { run, effects } = play(working(), [{ type: "status", node: "planner", status: "working", agent: RETRY }, { type: "status", node: "planner", status: "error", agent: STOP }]);
  const n = run.nodes.planner;
  assert.equal(n.state, "needs");
  assert.equal(run.status, "needs");
  assert.equal(n.agent.tries, 3, "the card says after how many tries");
  assert.match(n.problem, /^Planner stopped on an API error: The response stopped arriving\./);
  assert.deepEqual(effects, [{ kind: "notify", level: "error", sound: "blocked", text: "Full feature #14: Planner stopped on an API error", body: STOP.text, run: "r1", node: "planner" }]);
  assert.deepEqual(stateOf(plannerDef(), n), { text: "✕ API error", ink: "blocked" });
  ({ run, effects } = play(run, [{ type: "status", node: "planner", status: "error", agent: STOP }, { type: "status", node: "planner", status: "error", agent: STOP }]));
  assert.deepEqual(effects, [], "the same stop notifies once");
  assert.equal(run.nodes.planner.agent.at, 1);
});

test("a usage limit that Claude Code does not wait out is a stop", () => {
  const limit = { ...WAITS, waits: false, text: `${WAITS.text} · Automatic continue cancelled` };
  const { run, effects } = play(working(), [{ type: "status", node: "planner", status: "error", agent: WAITS }, { type: "status", node: "planner", status: "error", agent: limit }]);
  assert.equal(run.nodes.planner.state, "needs");
  assert.equal(effects.length, 1);
  assert.equal(effects[0].text, "Full feature #14: Planner stopped on a usage limit");
  assert.deepEqual(stateOf(plannerDef(), run.nodes.planner), { text: "✕ limit · resets 9:20am", ink: "blocked" });
});

test("Herdr's error state with no agent state is a stop on an API error", () => {
  const { run } = play(working(), [{ type: "status", node: "planner", status: "error" }]);
  assert.equal(run.nodes.planner.state, "needs");
  assert.equal(run.nodes.planner.agent.kind, "error");
});

test("new output, a report or an end clears the state; a stop after Try again notifies again", () => {
  let { run } = play(working(), [{ type: "status", node: "planner", status: "error", agent: STOP }]);
  ({ run } = play(run, [{ type: "status", node: "planner", status: "working", agent: null }]));
  assert.equal(run.nodes.planner.state, "working");
  assert.equal(run.nodes.planner.agent, null);
  assert.equal(run.nodes.planner.problem, "");
  let effects;
  ({ run, effects } = play(run, [{ type: "status", node: "planner", status: "error", agent: STOP }]));
  assert.equal(effects.length, 1, "a new stop notifies");
  ({ run } = play(run, [{ type: "retried", node: "planner" }]));
  assert.equal(run.nodes.planner.state, "working");
  assert.equal(run.nodes.planner.agent, null);
  ({ run } = play(run, [{ type: "status", node: "planner", status: "working", agent: RETRY }, { type: "status", node: "planner", status: "done", agent: null }, { type: "report", node: "planner", report: { plan: ".plans/x.md" } }]));
  assert.equal(run.nodes.planner.agent, null);
  assert.equal(run.nodes.planner.state, "done");
  ({ run } = play(working(), [{ type: "status", node: "planner", status: "error", agent: STOP }, { type: "ended", node: "planner" }]));
  assert.equal(run.nodes.planner.agent, null);
  ({ run } = play(working(), [{ type: "status", node: "planner", status: "working", agent: RETRY }, { type: "status", node: "planner", status: "working" }]));
  assert.equal(run.nodes.planner.agent, null, "a working status with no agent state clears it");
});

test("retried does nothing for a node that did not stop", () => {
  const before = working();
  const { run } = play(before, [{ type: "retried", node: "planner" }]);
  assert.deepEqual(run.nodes.planner, before.nodes.planner);
});

test("the old status words read as before", () => {
  let { run, effects } = play(working(), [{ type: "status", node: "planner", status: "blocked" }]);
  assert.equal(run.nodes.planner.asks, true);
  assert.equal(effects[0].text, "Full feature #14: Planner asks");
  ({ run } = play(working(), []));
  assert.deepEqual(stateOf(plannerDef(), run.nodes.planner), { text: "◐ working", ink: "working" });
  ({ run, effects } = play(working(), [{ type: "status", node: "planner", status: "idle" }]));
  assert.equal(effects.at(-1).kind, "read-report");
});

test("agentWords and agentLine say each state as the picked design does", () => {
  assert.equal(agentWords({ kind: "retrying", attempt: 2, max: null, wait: null, text: "API error" }).text, "↻ retrying 2");
  assert.equal(agentLine("Builder", RETRY), "Builder retries: API Error 529 Overloaded");
  assert.equal(agentLine("Builder", { ...RETRY, text: "API error" }), "Builder retries: API error");
  assert.equal(agentLine("Planner", WAITS), "Planner waits for the limit to reset at 9:20am");
  assert.equal(agentLine("Verifier", STOP), "Verifier stopped on an API error");
  assert.equal(agentLine("Builder", { kind: "quiet", minutes: 14, last: "" }), "Builder has shown nothing new for 14 min");
  assert.equal(agentLine("Builder", null), null);
});

/** A run of Full feature whose agents start with sessions; the Verifier runs `verifier` (opencode keeps no session). */
function sessions(verifier = "opencode") {
  const run = fresh();
  run.flow.nodes.find((d) => d.id === "verifier").runtime = verifier;
  return run;
}
const started = (node, terminal) => ({ type: "started", node, terminal, session: `s-${node}` });

test("endable: a done run lists each resumable agent with a session, never a non-resumable runtime", () => {
  const { run } = play(sessions(), [
    { type: "start" }, started("planner", "t1"), ...finish("planner", { plan: ".plans/p.md" }), { type: "approve", node: "ok" },
    started("builder", "t2"), ...finish("builder", { pr: PR }), started("verifier", "t3"), ...finish("verifier", { approved: PR }),
  ]);
  assert.equal(run.status, "done");
  assert.equal(run.nodes.verifier.session, "s-verifier", "the opencode node has a session id, yet its runtime keeps none");
  assert.deepEqual(endable(run), ["planner", "builder"]);
});

test("endable: a stopped run lists each resumable agent with a session, also one that works, asks or needs you", () => {
  const { run } = play(sessions("claude"), [
    { type: "start" }, started("planner", "t1"), ...finish("planner", { plan: ".plans/p.md" }), { type: "approve", node: "ok" },
    started("builder", "t2"), { type: "status", node: "builder", status: "working" }, { type: "stop" },
  ]);
  assert.equal(run.status, "stopped");
  assert.deepEqual(endable(run), ["planner", "builder"]);
  const waits = (fields, more = {}) => ({ ...run, ...more, nodes: { ...run.nodes, builder: { ...run.nodes.builder, ...fields } } });
  const asks = { asks: true, ask: { id: "q1", text: "Which file?" } }, needs = { state: "needs", problem: "Builder waits for your reply" };
  for (const wait of [asks, needs, { ...needs, session: "s-builder", agent: { kind: "error", text: "529" } }]) {
    assert.deepEqual(endable(waits(wait)), ["planner", "builder"]);
    assert.ok(!endable(waits(wait, { status: "needs" })).includes("builder"), "an active run keeps it");
    assert.ok(!endable(waits(wait, { status: "done" })).includes("builder"), "the rule of a done run is as before");
    assert.deepEqual(endable(waits({ ...wait, session: null })), ["planner"], "no session to open again");
  }
  const opencode = waits(needs);
  opencode.flow = { ...run.flow, nodes: run.flow.nodes.map((d) => (d.id === "builder" ? { ...d, runtime: "opencode" } : d)) };
  assert.deepEqual(endable(opencode), ["planner"], "a runtime with no resume");
});

test("endable: in a needs run, a Planner before an Approval that waits keeps its agent, as Send changes go back to it", () => {
  const { run } = play(sessions(), [{ type: "start" }, started("planner", "t1"), ...finish("planner", { plan: ".plans/p.md" })]);
  assert.equal(run.status, "needs");
  assert.equal(run.nodes.ok.state, "waiting");
  assert.ok(feeders(run, "planner").has("ok"));
  assert.deepEqual(endable(run), []);
});

test("endable: in a running run, the Planner ends once the Approval passed; the Builder stays while the Verifier can loop back", () => {
  let { run } = play(sessions("claude"), [
    { type: "start" }, started("planner", "t1"), ...finish("planner", { plan: ".plans/p.md" }), { type: "approve", node: "ok" },
    started("builder", "t2"), ...finish("builder", { pr: PR }), started("verifier", "t3"), { type: "status", node: "verifier", status: "working" },
  ]);
  assert.equal(run.status, "running");
  assert.equal(run.nodes.builder.state, "done");
  assert.deepEqual(endable(run), ["planner"], "the Verifier works and its changes loop back to the Builder");
  ({ run } = play(run, [{ type: "status", node: "verifier", status: "done" }, { type: "report", node: "verifier", report: { changes: ["Name the constant"] } }]));
  assert.equal(run.nodes.builder.state, "working");
  assert.equal(run.nodes.verifier.state, "done");
  assert.deepEqual(endable(run), ["planner"], "the Verifier is done, but the Builder works and feeds it again");
  ({ run } = play(run, [...finish("builder", { pr: PR }), ...finish("verifier", { approved: PR })]));
  assert.equal(run.status, "done");
  assert.deepEqual(endable(run), ["planner", "builder", "verifier"]);
});

test("endable: a done node with input held for its next round keeps its agent", () => {
  const { run } = play(sessions("claude"), [
    { type: "start" }, started("planner", "t1"), ...finish("planner", { plan: ".plans/p.md" }), { type: "approve", node: "ok" },
  ]);
  const held = JSON.parse(JSON.stringify(run));
  Object.assign(held.nodes.planner, { queue: ["w1"] });
  assert.deepEqual(endable(held), []);
});

test("agent-ended keeps the session and marks when; the agent's next start clears the mark", () => {
  let { run } = play(sessions(), [{ type: "start" }, started("planner", "t1"), ...finish("planner", { plan: ".plans/p.md" }), { type: "approve", node: "ok" }]);
  ({ run } = play(run, [{ type: "agent-ended", node: "planner" }]));
  assert.equal(run.nodes.planner.ended, 1);
  assert.equal(run.nodes.planner.session, "s-planner");
  assert.match(run.log.at(-1).text, /Planner's agent ended; its chat opens its session again/);
  ({ run } = play(run, [{ type: "started", node: "planner", tab: "#14 Planner", terminal: null, session: "s-planner" }]));
  assert.equal(run.nodes.planner.ended, undefined);
  assert.equal(run.nodes.planner.session, "s-planner");
});

/** Full feature #14 after its Builder opened the PR and the Verifier approved: done, each agent ended. */
function doneAt(busy = "hold") {
  let { run } = play(fresh(), [
    { type: "start" }, { type: "started", node: "planner", tab: "#14 Planner", terminal: "t1" }, ...finish("planner", { plan: ".plans/burst-limits.md" }),
    { type: "approve", node: "ok" }, { type: "started", node: "builder", tab: "#14 Builder", terminal: "t2" }, ...finish("builder", { pr: PR }),
    { type: "started", node: "verifier", tab: "#14 Verifier", terminal: "t3" }, ...finish("verifier", { approved: PR }),
  ]);
  run.flow.nodes.find((d) => d.id === "planner").busy = busy;
  assert.equal(run.status, "done");
  return run;
}

test("a second continue to a node whose round works starts no round: it holds the note, and the round after the report has it", () => {
  let run = doneAt();
  let out = apply(run, { type: "continue", node: "planner", text: "Plan the open gaps of the quota review." }, 1000);
  ({ run } = out);
  assert.equal(run.nodes.planner.round, 2);
  assert.equal(out.effects.filter((f) => f.kind === "send").length, 1);
  ({ run } = apply(run, { type: "started", node: "planner", tab: "#14 Planner", terminal: null, session: "s-planner" }, 1100));
  out = apply(run, { type: "continue", node: "planner", text: "Plan the open gaps of the quota review. Keep it all in one pull request." }, 4000);
  ({ run } = out);
  assert.deepEqual(out.effects, [], "no second round and no send");
  assert.equal(run.nodes.planner.round, 2);
  assert.equal(run.nodes.planner.state, "working");
  assert.deepEqual(run.nodes.planner.notes, ["Plan the open gaps of the quota review. Keep it all in one pull request."]);
  assert.equal(run.log.at(-1).text, "Planner holds your note for its next round");
  assert.deepEqual(endable({ ...run, nodes: { ...run.nodes, planner: { ...run.nodes.planner, state: "done", session: "s-planner" } } }).includes("planner"), false, "a node with a held note keeps its agent");
  out = apply(run, { type: "report", node: "planner", report: { plan: ".plans/quota-gaps.md" } }, 9000);
  ({ run } = out);
  assert.equal(run.nodes.ok.state, "waiting");
  assert.equal(run.nodes.ok.held.value, ".plans/quota-gaps.md");
  assert.equal(run.nodes.planner.round, 3, "the held note starts the next round");
  assert.deepEqual(run.nodes.planner.notes, []);
  const brief3 = out.effects.find((f) => f.kind === "write" && f.path.endsWith("planner-3.md"));
  assert.match(brief3.text, /## Note from the person\n\nPlan the open gaps of the quota review\. Keep it all in one pull request\./);
});

test("a held note goes into the round that a continue at needs starts, with the new text after it", () => {
  let run = doneAt();
  ({ run } = apply(run, { type: "continue", node: "planner", text: "First note." }, 1));
  ({ run } = apply(run, { type: "continue", node: "planner", text: "Second note." }, 2));
  ({ run } = apply(run, { type: "status", node: "planner", status: "working" }, 3));
  ({ run } = apply(run, { type: "status", node: "planner", status: "done" }, 4));
  ({ run } = apply(run, { type: "report", node: "planner", report: null }, 5));
  assert.equal(run.nodes.planner.state, "needs");
  const out = apply(run, { type: "continue", node: "planner", text: "Third note." }, 6);
  assert.equal(out.run.nodes.planner.round, 3);
  assert.match(out.effects.find((f) => f.kind === "write").text, /## Note from the person\n\nSecond note\.\n\nThird note\./);
});

test("a continue to a working node with busy now types the note into its chat, and a stopped run's working node starts a round", () => {
  let run = doneAt("now");
  ({ run } = apply(run, { type: "continue", node: "planner", text: "Plan the open gaps." }, 1));
  const out = apply(run, { type: "continue", node: "planner", text: "Keep it in one pull request." }, 2);
  assert.deepEqual(out.effects, [{ kind: "send", node: "planner", text: "Keep it in one pull request." }]);
  assert.equal(out.run.nodes.planner.round, 2);
  assert.equal(out.run.log.at(-1).text, "You told Planner: Keep it in one pull request.");
  const stopped = apply(apply(doneAt(), { type: "continue", node: "planner", text: "Plan the open gaps." }, 1).run, { type: "stop" }, 2).run;
  const again = apply(stopped, { type: "continue", node: "planner", text: "Plan it again." }, 3);
  assert.equal(again.run.nodes.planner.round, 3);
  assert.equal(again.run.status, "running");
});

/** Run 68's times on 2026-12-20, as run 14 of acme: rounds 2 and 3 of the Planner 3 s apart, round 2's report at 19:29:40. */
const AT = { round2: Date.UTC(2026, 11, 20, 14, 25, 51, 196), round3: Date.UTC(2026, 11, 20, 14, 25, 54, 30), failed: Date.UTC(2026, 11, 20, 14, 25, 54, 39), report: Date.UTC(2026, 11, 20, 14, 29, 40, 0) };
const GAPS = "Plan the open gaps of the quota review in .plans/quota-review.md.";

test("run 68's events: the second continue is held, and the Approval gets the round 2 plan", () => {
  let run = doneAt();
  let out = apply(run, { type: "continue", node: "planner", text: GAPS }, AT.round2);
  ({ run } = apply(out.run, { type: "started", node: "planner", tab: "#14 Planner", terminal: null, session: "s-planner" }, AT.round2));
  ({ run } = apply(run, { type: "continue", node: "planner", text: `${GAPS} Keep it all in one pull request.` }, AT.round3));
  assert.equal(run.nodes.planner.state, "working");
  assert.equal(run.nodes.planner.round, 2);
  ({ run } = apply(run, { type: "report", node: "planner", report: { plan: ".plans/quota-gaps.md" } }, AT.report));
  assert.equal(run.nodes.ok.state, "waiting");
  assert.equal(run.nodes.ok.held.value, ".plans/quota-gaps.md");
  assert.equal(run.status, "needs");
});

test("run 68's events: a round 2 report that comes after round 3 failed is used, and the Approval gets its plan", () => {
  let run = doneAt();
  ({ run } = apply(run, { type: "continue", node: "planner", text: GAPS }, AT.round2));
  ({ run } = apply(run, { type: "started", node: "planner", tab: "#14 Planner", terminal: null, session: "s-planner" }, AT.round2));
  ({ run } = apply(run, { type: "send", node: "planner", text: `${GAPS} Keep it all in one pull request.` }, AT.round3));
  assert.equal(run.nodes.planner.round, 3);
  assert.deepEqual(run.nodes.planner.open, [2], "round 2 still worked when round 3 started");
  ({ run } = apply(run, { type: "failed", node: "planner", problem: "its terminal is not found yet" }, AT.failed));
  assert.equal(apply(run, { type: "report", node: "planner", report: { plan: ".plans/quota-gaps.md" }, round: 1 }, AT.report).run.nodes.planner.state, "failed", "a round that was not open gives nothing");
  const out = apply(run, { type: "report", node: "planner", report: { plan: ".plans/quota-gaps.md" }, round: 2 }, AT.report);
  ({ run } = out);
  assert.equal(run.nodes.planner.state, "done");
  assert.deepEqual(run.nodes.planner.open, []);
  assert.equal(run.nodes.ok.state, "waiting");
  assert.equal(run.nodes.ok.held.value, ".plans/quota-gaps.md");
  assert.equal(run.status, "needs");
  assert.ok(run.log.some((l) => l.text === "Planner used its round 2 report; round 3 failed"));
  assert.ok(out.effects.some((f) => f.kind === "notify" && /Approval waits for you/.test(f.text)));
});

/** Full feature #14 after a continue at the Planner: its round 2 plan waits at the Approval. */
function planWaits() {
  let run = doneAt();
  ({ run } = play(run, [{ type: "continue", node: "planner", text: GAPS }, ...finish("planner", { plan: ".plans/quota-gaps.md" })]));
  assert.equal(run.nodes.ok.state, "waiting");
  assert.equal(run.nodes.planner.round, 2);
  return run;
}

test("a continue at the Builder while the Approval waits keeps the Approval, and the Builder holds the note until you approve", () => {
  let run = planWaits();
  const before = run.nodes.ok;
  let out = apply(run, { type: "continue", node: "builder", text: "Keep the old limit as the default." }, 10);
  ({ run } = out);
  assert.equal(run.nodes.ok.state, "waiting");
  assert.equal(run.nodes.ok.held.value, ".plans/quota-gaps.md");
  assert.equal(run.nodes.ok.round, before.round);
  assert.deepEqual(run.nodes.ok.inputs, before.inputs);
  assert.equal(run.status, "needs");
  assert.equal(run.nodes.builder.round, 1, "the Builder starts no round");
  assert.equal(run.nodes.builder.state, "done");
  assert.deepEqual(run.nodes.builder.notes, ["Keep the old limit as the default."]);
  assert.equal(run.log.at(-1).text, "Builder holds your note until you approve at Approval");
  assert.deepEqual(out.effects, [], "no round and no notification");
  out = apply(run, { type: "approve", node: "ok" }, 11);
  ({ run } = out);
  assert.equal(run.nodes.builder.round, 2);
  assert.deepEqual(run.nodes.builder.notes, []);
  const next = briefOf(out.effects, "builder-2.md");
  assert.match(section(next, "Input for this round"), /### plan, from the Approval\n\nThe plan: \.plans\/quota-gaps\.md\./);
  assert.match(next, /## Note from the person\n\nKeep the old limit as the default\./);
});

test("a continue at the Planner while the Approval waits clears the Approval and says so, and the new plan waits there", () => {
  let run = planWaits();
  let out = apply(run, { type: "continue", node: "planner", text: "Split the plan in two." }, 10);
  ({ run } = out);
  assert.equal(run.nodes.planner.round, 3);
  assert.equal(run.nodes.planner.state, "working");
  assert.match(briefOf(out.effects, "planner-3.md"), /## Note from the person\n\nSplit the plan in two\./);
  assert.equal(run.nodes.ok.state, "idle");
  assert.equal(run.nodes.ok.held, null);
  assert.deepEqual(run.nodes.ok.cleared, { action: "continue", agent: "planner", round: 2, at: 10 });
  const lines = run.log.map((l) => l.text);
  const cleared = lines.indexOf("Approval no longer waits: Planner starts round 3, and its new plan comes to Approval");
  assert.ok(cleared >= 0);
  assert.ok(!lines.includes("Planner started round 3"), "no agent has the round yet");
  const notes = out.effects.filter((f) => f.kind === "notify");
  assert.equal(notes.length, 1);
  assert.equal(notes[0].text, "Full feature #14: Approval no longer waits: Planner starts round 3, and its new plan comes to Approval");
  ({ run } = play(run, finish("planner", { plan: ".plans/quota-gaps-1.md" })));
  assert.equal(run.nodes.ok.state, "waiting");
  assert.equal(run.nodes.ok.held.value, ".plans/quota-gaps-1.md");
  assert.ok(!("cleared" in run.nodes.ok), "the new plan clears the mark");
});

test("a continue with no node named at a stopped run while the Approval waits goes to the Builder, which holds the note", () => {
  let run = apply(planWaits(), { type: "stop" }, 9).run;
  assert.equal(continueTarget(run), "builder");
  ({ run } = apply(run, { type: "continue", text: "Keep the old limit as the default." }, 10));
  assert.notEqual(run.status, "stopped");
  assert.equal(run.status, "needs");
  assert.equal(run.nodes.ok.state, "waiting");
  assert.equal(run.nodes.ok.held.value, ".plans/quota-gaps.md");
  assert.deepEqual(run.nodes.builder.notes, ["Keep the old limit as the default."]);
  assert.equal(run.log.at(-1).text, "Builder holds your note until you approve at Approval");
});

test("a late report counts only while the last round failed or has no report, and never while it works", () => {
  let run = doneAt();
  ({ run } = apply(run, { type: "continue", node: "planner", text: GAPS }, 1));
  ({ run } = apply(run, { type: "send", node: "planner", text: "Again." }, 2));
  const late = { type: "report", node: "planner", report: { plan: ".plans/quota-gaps.md" }, round: 2 };
  assert.equal(apply(run, late, 3).run.nodes.planner.state, "working", "round 3 works: the round 2 report waits");
  ({ run } = apply(run, { type: "report", node: "planner", report: null }, 4));
  assert.equal(run.nodes.planner.state, "needs");
  assert.ok(run.nodes.planner.reply, "round 3 waits for your reply");
  let out = apply(run, late, 5);
  assert.equal(out.run.nodes.planner.state, "done");
  assert.equal(out.run.nodes.planner.reply, undefined, "the late report ends the wait for a reply");
  assert.ok(out.run.log.some((l) => l.text === "Planner used its round 2 report; round 3 has no report"));
  ({ run } = apply(run, { type: "report", node: "planner", report: { plan: ".plans/quota-gaps.md" } }, 6));
  assert.deepEqual(run.nodes.planner.open, [], "the last round's own report clears the open rounds");
  assert.equal(apply(run, late, 7).run.log.length, run.log.length);
});

/** The text of a brief's "## <heading>" section, up to the next section; null when the brief has none. */
function section(text, heading) {
  const start = text.indexOf(`\n## ${heading}\n`);
  if (start < 0) return null;
  const end = text.indexOf("\n## ", start + 1);
  return text.slice(start + 1, end < 0 ? undefined : end);
}

const briefOf = (effects, file) => effects.find((f) => f.kind === "write" && f.path.endsWith(file))?.text;

/** Full feature #14 with its Builder at round 2 from a continue, while the Verifier reviews round 1's PR. */
function builderBusy(busy = "hold") {
  let { run } = play(fresh(), [
    { type: "start" }, { type: "started", node: "planner", terminal: "t1" }, ...finish("planner", { plan: ".plans/burst-limits.md" }),
    { type: "approve", node: "ok" }, { type: "started", node: "builder", terminal: "t2" }, ...finish("builder", { pr: PR }),
    { type: "started", node: "verifier", terminal: "t3" }, { type: "status", node: "verifier", status: "working" },
  ]);
  run.flow.nodes.find((d) => d.id === "builder").busy = busy;
  ({ run } = play(run, [{ type: "continue", node: "builder", text: "Add the limit to the docs too." }]));
  assert.equal(run.nodes.builder.round, 2);
  assert.equal(run.nodes.builder.state, "working");
  return run;
}

test("run 68's events: after a changes round and a new plan, the Builder's brief has the new plan as its work and no old changes", () => {
  let { run, effects } = play(fresh(), [
    { type: "start" }, { type: "started", node: "planner", terminal: "t1" }, ...finish("planner", { plan: ".plans/burst-limits.md" }),
    { type: "approve", node: "ok" }, { type: "started", node: "builder", terminal: "t2" }, ...finish("builder", { pr: PR }),
    { type: "started", node: "verifier", terminal: "t3" }, ...finish("verifier", { changes: ["Add a test for 429"] }),
  ]);
  const second = briefOf(effects, "builder-2.md");
  assert.match(section(second, "Input for this round"), /### changes, from the Verifier\n\nThese changes:\n1\. Add a test for 429/);
  assert.match(section(second, "Earlier inputs"), /### plan, from the Approval, handled in round 1\n\nThe plan: \.plans\/burst-limits\.md\./);
  assert.match(section(second, "Earlier inputs"), new RegExp(`### Your pull request\n\nThe pull request: ${PR}`));
  ({ run } = play(run, [...finish("builder", { pr: PR }), ...finish("verifier", { approved: PR })]));
  assert.equal(run.status, "done");
  assert.deepEqual([run.nodes.builder.inputs.w3.handled, run.nodes.builder.inputs.w5.handled], [1, 2]);
  ({ run, effects } = play(run, [{ type: "continue", node: "planner", text: GAPS }, ...finish("planner", { plan: ".plans/quota-gaps.md" }), { type: "approve", node: "ok" }]));
  const third = briefOf(effects, "builder-3.md");
  assert.ok(third, "the Approval starts the Builder's round 3");
  assert.match(section(third, "Input for this round"), /### plan, from the Approval\n\nThe plan: \.plans\/quota-gaps\.md\. Read it before you start\./);
  assert.ok(!third.includes("These changes"), "the changes of round 2 are not the work again");
  assert.ok(!third.includes("\n## Input\n"));
  assert.match(section(third, "Earlier inputs"), /### Your pull request/);
  assert.equal(run.nodes.builder.inputs.w3.round, 3);
});

test("an input held while a round works is the work of the next round, not of the round that ends", () => {
  let run = builderBusy("hold"), effects;
  ({ run } = play(run, [{ type: "status", node: "verifier", status: "done" }, { type: "report", node: "verifier", report: { changes: ["Name the window constant"] } }]));
  assert.deepEqual(run.nodes.builder.queue, ["w5"]);
  assert.equal(run.nodes.builder.inputs.w5.round, 3);
  ({ run, effects } = play(run, finish("builder", { pr: PR })));
  assert.equal(run.nodes.builder.round, 3);
  assert.equal(run.nodes.builder.inputs.w5.handled, undefined);
  assert.match(section(briefOf(effects, "builder-3.md"), "Input for this round"), /1\. Name the window constant/);
  ({ run } = play(run, finish("builder", { pr: PR })));
  assert.equal(run.nodes.builder.inputs.w5.handled, 3);
});

test("an input that goes into the chat of a working round is handled by that round, and earlier in the next brief", () => {
  let run = builderBusy("now"), effects;
  ({ run, effects } = play(run, [{ type: "status", node: "verifier", status: "done" }, { type: "report", node: "verifier", report: { changes: ["Name the window constant"] } }]));
  assert.ok(effects.some((f) => f.kind === "send" && f.node === "builder" && /Name the window constant/.test(f.text)));
  assert.equal(run.nodes.builder.inputs.w5.round, 2);
  ({ run } = play(run, finish("builder", { pr: PR })));
  assert.equal(run.nodes.builder.inputs.w5.handled, 2);
  ({ run, effects } = play(run, [{ type: "continue", node: "builder", text: "Rename the flag." }]));
  const next = briefOf(effects, "builder-3.md");
  assert.equal(section(next, "Input for this round"), null);
  assert.ok(!next.includes("These changes"));
  assert.match(section(next, "Earlier inputs"), /### plan, from the Approval, handled in round 1/);
});

test("a round that is started again after the runner ended its agent keeps its inputs as the work", () => {
  let { run, effects } = play(fresh(), [
    { type: "start" }, { type: "started", node: "planner", terminal: "t1" }, ...finish("planner", { plan: ".plans/burst-limits.md" }),
    { type: "approve", node: "ok" }, { type: "started", node: "builder", terminal: "t2" }, ...finish("builder", { pr: PR }),
    { type: "started", node: "verifier", terminal: "t3" }, ...finish("verifier", { changes: ["Add a test for 429"] }),
    { type: "status", node: "builder", status: "working" }, { type: "agent-ended", node: "builder" }, { type: "ended", node: "builder" },
    { type: "report", node: "builder", report: null, ended: true },
  ]);
  assert.equal(run.nodes.builder.round, 3);
  assert.match(section(briefOf(effects, "builder-3.md"), "Input for this round"), /1\. Add a test for 429/);
  ({ run } = play(run, finish("builder", { pr: PR })));
  assert.equal(run.nodes.builder.inputs.w5.handled, 3);
});

test("a late report marks only the inputs of its own round: an input given to the failed round stays the work", () => {
  let run = builderBusy("hold"), effects;
  ({ run } = play(run, [{ type: "status", node: "verifier", status: "done" }, { type: "report", node: "verifier", report: { changes: ["Name the window constant"] } }]));
  ({ run } = play(run, [{ type: "send", node: "builder", text: "Also rename the flag." }, { type: "failed", node: "builder", problem: "its terminal is not found yet" }]));
  assert.deepEqual(run.nodes.builder.open, [2]);
  ({ run } = play(run, [{ type: "report", node: "builder", report: { pr: PR }, round: 2 }]));
  assert.equal(run.nodes.builder.state, "done");
  assert.equal(run.nodes.builder.inputs.w5.handled, undefined, "round 2 did not have the changes");
  ({ run, effects } = play(run, [{ type: "continue", node: "builder", text: "Carry on." }]));
  assert.match(section(briefOf(effects, "builder-4.md"), "Input for this round"), /1\. Name the window constant/);
});

test("an input saved before inputs had rounds stays the work of each round", () => {
  let { run } = play(fresh(), [
    { type: "start" }, { type: "started", node: "planner", terminal: "t1" }, ...finish("planner", { plan: ".plans/burst-limits.md" }),
    { type: "approve", node: "ok" }, { type: "started", node: "builder", terminal: "t2" },
  ]);
  delete run.nodes.builder.inputs.w3.round;
  ({ run } = play(run, finish("builder", { pr: PR })));
  assert.equal(run.nodes.builder.inputs.w3.handled, undefined);
  assert.match(section(brief(run, "builder", 2), "Input for this round"), /### plan, from the Approval\n\nThe plan: \.plans\/burst-limits\.md/);
});

test("a Verifier with no plan input gets the run's plan as an earlier input, and its job checks the plan's steps", () => {
  const { run, effects } = play(fresh(), [
    { type: "start" }, { type: "started", node: "planner", terminal: "t1" }, ...finish("planner", { plan: ".plans/burst-limits.md" }),
    { type: "approve", node: "ok" }, { type: "started", node: "builder", terminal: "t2" }, ...finish("builder", { pr: PR }),
  ]);
  const text = briefOf(effects, "verifier-1.md");
  assert.match(section(text, "Input for this round"), new RegExp(`### pr, from the Builder\n\nThe pull request: ${PR}`));
  assert.match(section(text, "Earlier inputs"), /### The run's plan\n\nThe plan: \.plans\/burst-limits\.md\. Read it before you start\./);
  assert.match(section(text, "Your job"), /When the plan has numbered steps, check that each approved step is done and checked in the plan\. For each open step, send a change in place of an approval\./);
  assert.ok(!briefOf(effects, "builder-1.md").includes("The run's plan"), "a node with its own plan input does not get it twice");
  const plain = fresh();
  assert.ok(!brief(plain, "verifier", 1).includes("The run's plan"), "no plan was sent yet");
  plain.flow.wires.push({ id: "w9", from: "ok", to: "verifier", name: "plan", type: "any", send: "", when: "", use: "", wait: false });
  plain.nodes.verifier.inputs.w9 = { name: "plan", type: "plan", value: ".plans/burst-limits.md", from: "ok", round: 1 };
  const own = brief(plain, "verifier", 1);
  assert.ok(!own.includes("The run's plan"), "a Verifier with a plan input reads that input");
  assert.match(section(own, "Input for this round"), /### plan, from the Approval/);
});

test("the Verifier's job says how to report security issues, insecure dependencies, missing fixes and a failed advisory search", () => {
  const job = section(brief(fresh(), "verifier", 1), "Your job");
  assert.match(job, /\n5\. When the plan has numbered steps/, "the plan check stays");
  assert.match(job, /\n6\. Check the security of the code and the design in the diff, and of each dependency it adds or updates and each library or framework it touches\./);
  assert.match(job, /each confirmed security issue, such as a missing tenant check, sensitive data in a log or an unbounded request, as its own item on "changes": its location, the risk and the fix for the Builder\. Leave out secret values and sensitive data\./);
  assert.match(job, /latest published CVEs and security advisories/);
  assert.match(job, /an item on "changes": the package, the CVE or advisory ID, and the safe target version\./);
  assert.match(job, /no published fix, send an item on "changes": the package, the advisory ID, the words "no fixed version published", and the mitigation or replacement the Builder must apply\./);
  assert.match(job, /When the advisory search fails, name the packages you did not check in a comment on the pull request\. Do not send the failed search on "changes", and do not make up an ID or a safe version\./);
  assert.match(job, /"approved" carries only the URL of the pull request\./);
  assert.match(job, /Approve only when nothing must change\./, "the approval rule stays");
});

test("each security finding the Verifier sends is its own item in the Builder's next round", () => {
  const found = [
    "src/quota.ts:41 reads a quota by id with no tenant check: one tenant can read another's quota. Filter by tenant_id.",
    "src/log.ts:12 writes the customer's email to the log. Log the customer id.",
    "src/export.ts:88 has no limit on the rows of one request: one call can use all the memory. Cap it at 1000 rows.",
    "acme-http 2.1.0: ACME-2026-0001. Update to 2.1.4.",
    "acme-xml 1.0.0: ACME-2026-0002, no fixed version published. Turn off external entities.",
  ];
  const { run, effects } = play(fresh("full-feature"), [
    { type: "start" }, ...finish("planner", { plan: "p.md" }), ...finish("plan-verifier", { plan: "p.md" }), { type: "approve", node: "ok" },
    ...finish("builder", { pr: PR }), ...finish("verifier", { changes: found }),
  ]);
  assert.equal(run.nodes.builder.round, 2);
  assert.equal(run.nodes.ready.state, "idle", "a security finding stops the approval");
  assert.ok(section(briefOf(effects, "builder-2.md"), "Input for this round").includes(found.map((f, i) => `${i + 1}. ${f}`).join("\n")));
});

test("switch updates an active or stopped node's runtime, clears old session state, and starts a new round with the handoff note", () => {
  let { run } = play(fresh(), [
    { type: "start" }, { type: "started", node: "planner", terminal: "t1", session: "s-1" }, ...finish("planner", { plan: ".plans/limits.md" }),
    { type: "approve", node: "ok" }, { type: "started", node: "builder", terminal: "t2", session: "s-2" },
    { type: "status", node: "builder", status: "working" },
    { type: "status", node: "builder", status: "error", agent: { kind: "limit", resets: "5pm", waits: false, text: "You've hit your 5-hour limit" } },
  ]);
  assert.equal(run.nodes.builder.state, "needs");
  const handoff = "/wt/af-14/.agent-flows/14/builder-handoff-2.md";
  const out = apply(run, { type: "switch", node: "builder", runtime: "antigravity", model: "gemini-4-neon", effort: "high", permission: "auto", handoff }, 50);
  const def = out.run.flow.nodes.find((d) => d.id === "builder");
  assert.deepEqual([def.runtime, def.model, def.effort, def.permission], ["antigravity", "gemini-4-neon", "high", "auto"]);
  assert.equal(out.run.nodes.builder.state, "working");
  assert.equal(out.run.nodes.builder.round, 2);
  assert.equal(out.run.nodes.builder.terminal, null);
  assert.equal(out.run.nodes.builder.session, null);
  assert.equal(out.run.nodes.builder.agent, null);
  assert.equal(out.run.nodes.builder.problem, "");
  assert.ok(out.run.log.some((l) => l.text === "Switched Builder from Claude Code (claude-opus-5-6, high) to Antigravity (gemini-4-neon, high)"));
  const startFx = out.effects.find((f) => f.kind === "start-agent" && f.node === "builder");
  assert.equal(startFx?.def.runtime, "antigravity");
  const b2 = briefOf(out.effects, "builder-2.md");
  assert.match(b2, /Read the handoff file \/wt\/af-14\/\.agent-flows\/14\/builder-handoff-2\.md first/);
  assert.match(section(b2, "Input for this round"), /### plan, from the Approval/, "round 1's unhandled plan input carries over");
});

test("switch on an idle node updates its runtime in the run without starting a round yet", () => {
  let { run } = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }]);
  assert.equal(run.nodes.builder.state, "idle");
  const out = apply(run, { type: "switch", node: "builder", runtime: "antigravity", model: "gemini-4-neon", effort: "high", permission: "" }, 50);
  assert.equal(out.run.flow.nodes.find((d) => d.id === "builder").runtime, "antigravity");
  assert.equal(out.run.nodes.builder.state, "idle");
  assert.equal(out.run.nodes.builder.round, 0);
  assert.equal(out.effects.length, 0);
});

test("switch with restart false keeps an active node's live terminal open", () => {
  let { run } = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1", session: "s-1" }]);
  const out = apply(run, { type: "switch", node: "planner", runtime: "antigravity", model: "gemini-4-neon", effort: "high", permission: "", restart: false }, 50);
  assert.equal(out.run.flow.nodes.find((d) => d.id === "planner").runtime, "antigravity");
  assert.equal(out.run.nodes.planner.terminal, "t1");
  assert.equal(out.run.nodes.planner.session, null);
  assert.equal(out.effects.length, 0);
});

test("done run lifecycle tracks doneAt, activeAt, releasedAt, and 15-min release / 3-day expiry predicates", async () => {
  const { EXPIRE_AFTER_MS, RELEASE_AFTER_MS, endable, idleSince, needsExpiry, needsRelease } = await import("../mods/agent-flows/run.js");
  const T0 = 1_700_000_000_000;
  let run = fresh();
  run = apply(run, { type: "start" }, T0).run;
  run = apply(run, { type: "started", node: "planner", terminal: "t1", session: "s-plan" }, T0 + 1000).run;
  run = apply(run, { type: "report", node: "planner", report: { plan: "p.md" } }, T0 + 2000).run;
  run = apply(run, { type: "approve", node: "ok" }, T0 + 3000).run;
  run = apply(run, { type: "started", node: "builder", terminal: "t2" }, T0 + 4000).run;
  run = apply(run, { type: "session-found", node: "builder", session: "agy-b1", runtime: "antigravity" }, T0 + 5000).run;
  assert.equal(run.nodes.builder.session, "agy-b1");
  assert.equal(run.nodes.builder.sessions.antigravity, "agy-b1");
  run = apply(run, { type: "report", node: "builder", report: { pr: PR } }, T0 + 6000).run;
  run = apply(run, { type: "started", node: "verifier", terminal: "t3", session: "agy-v1" }, T0 + 7000).run;
  run = apply(run, { type: "report", node: "verifier", report: { approved: PR } }, T0 + 10000).run;
  assert.equal(run.status, "done");
  assert.equal(run.doneAt, T0 + 10000);
  assert.equal(idleSince(run), T0 + 10000);

  // Within 15 min: not release-ready, endable with RELEASE_AFTER_MS returns empty.
  assert.equal(needsRelease(run, T0 + 10000 + RELEASE_AFTER_MS - 1000), false);
  assert.deepEqual(endable(run, T0 + 10000 + RELEASE_AFTER_MS - 1000, RELEASE_AFTER_MS), []);

  // At 15 min: ready to release; releasing does not reset idleSince.
  const atRelease = T0 + 10000 + RELEASE_AFTER_MS;
  assert.equal(needsRelease(run, atRelease), true);
  assert.equal(endable(run, atRelease, RELEASE_AFTER_MS).length > 0, true);
  run = apply(run, { type: "released" }, atRelease).run;
  assert.equal(run.releasedAt, atRelease);
  assert.equal(idleSince(run), T0 + 10000, "housekeeping release does not reset inactivity timer");
  assert.equal(needsRelease(run, atRelease + 60000), false);

  // At 3 days from original completion: ready to expire.
  assert.equal(needsExpiry(run, T0 + 10000 + EXPIRE_AFTER_MS - 1000), false);
  assert.equal(needsExpiry(run, T0 + 10000 + EXPIRE_AFTER_MS), true);

  // Reopening clears releasedAt and resets activeAt, pushing both timers forward.
  const atReopen = T0 + 10000 + EXPIRE_AFTER_MS - 60000;
  run = apply(run, { type: "reopened" }, atReopen).run;
  assert.equal(run.releasedAt, undefined);
  assert.equal(idleSince(run), atReopen);
  assert.equal(needsRelease(run, atReopen + 60000), false);
  assert.equal(needsExpiry(run, T0 + 10000 + EXPIRE_AFTER_MS), false);

  // Stopped runs are never auto-released or auto-expired.
  const stopped = apply(fresh(), { type: "stop" }, T0).run;
  assert.equal(needsRelease(stopped, T0 + EXPIRE_AFTER_MS), false);
  assert.equal(needsExpiry(stopped, T0 + EXPIRE_AFTER_MS), false);
});

test("each notification names its run and the node to show, with its text, sound and level", () => {
  const verified = () => play(fresh(), [
    { type: "start" }, ...finish("planner", { plan: ".plans/burst-limits.md" }), { type: "approve", node: "ok" }, ...finish("builder", { pr: PR }),
  ]).run;
  const looped = () => {
    let run = verified();
    for (let i = 0; i < 3; i += 1) ({ run } = play(run, [...finish("verifier", { changes: ["Add a test"] }), ...finish("builder", { pr: PR })]));
    return run;
  };
  const report = (more) => ({ type: "report", node: "planner", report: null, ...more });
  const cases = [
    [working(), finish("planner", { plan: ".plans/burst-limits.md" }), "ok", "Approval waits for you.", "warning", "blocked"],
    [verified(), finish("verifier", { approved: PR }), "ready", "ready for review.", "success", "done"],
    [looped(), finish("verifier", { changes: ["Add a test"] }), "verifier", "the loop reached its limit.", "warning", "blocked"],
    [working(), [{ type: "status", node: "planner", status: "error", agent: STOP }], "planner", "Planner stopped on an API error", "error", "blocked"],
    [planWaits(), [{ type: "continue", node: "planner", text: "Split the plan in two." }], "ok", "Approval no longer waits: Planner starts round 3, and its new plan comes to Approval", "warning", undefined],
    [working(), [{ type: "status", node: "planner", status: "blocked", ask: ASK }], "planner", "Planner asks", "warning", "blocked"],
    [resting().run, [report({ ended: true })], "planner", "Planner's terminal ended with no report.", "warning", "blocked"],
    [resting().run, [report({ reply: { text: MESSAGE, asks: true } })], "planner", "Planner waits for your reply", "warning", "blocked"],
    [resting().run, [report({ report: { plan: "" } })], "planner", "Planner's report has a problem.", "warning", "blocked"],
    [play(fresh(), [{ type: "start" }]).run, [{ type: "unstarted", node: "planner", operation: "opening its tab", reason: "no answer in 60 s" }], "planner", "Planner did not start", "error", "blocked"],
    [working(), [{ type: "failed", node: "planner", problem: "its tab did not open" }], "planner", "Planner failed.", "error", "blocked"],
    [working(), [{ type: "lost", node: "planner", batch: 1, why: "Herdr or the computer stopped" }, { type: "not-resumed", node: "planner", why: "its worktree is gone" }], "planner", "Planner was not resumed", "warning", "blocked"],
  ];
  for (const [run, events, node, text, level, sound] of cases) {
    const notes = play(run, events).effects.filter((f) => f.kind === "notify");
    assert.deepEqual(notes.map((n) => [n.text, n.run, n.node, n.level, n.sound]), [[`Full feature #14: ${text}`, "r1", node, level, sound]], text);
  }
  const source = readFileSync(new URL("../mods/agent-flows/run.js", import.meta.url), "utf8").split("\n").filter((l) => l.includes('fx.push({ kind: "notify"'));
  assert.equal(source.length, cases.length, "a new notification effect needs a case here");
});

const PLAN = ".plans/burst-limits.md";
const rounds = (run) => Object.fromEntries(["planner", "plan-verifier", "builder"].map((id) => [id, run.nodes[id].round]));

test("Full feature: the Plan verifier waits for the plan and the original request, and its brief has both", () => {
  let { run, effects } = play(fresh("full-feature"), [{ type: "start" }]);
  assert.deepEqual(kinds(effects), ["write", "start-agent:planner"], "the request alone does not start the Plan verifier");
  assert.equal(run.nodes["plan-verifier"].state, "idle");
  assert.match(effects[0].text, /- "plan", to the Plan verifier \(plan\): The path of the plan file, from the worktree root\. Always send it\./);
  ({ run, effects } = play(run, finish("planner", { plan: PLAN })));
  assert.deepEqual(rounds(run), { planner: 1, "plan-verifier": 1, builder: 0 });
  assert.equal(run.nodes.ok.state, "idle", "the Approval does not get the plan before the check");
  const text = briefOf(effects, "plan-verifier-1.md");
  const input = section(text, "Input for this round");
  assert.match(input, /### plan, from the Planner\n\nThe plan: \.plans\/burst-limits\.md\. Read it before you start\./);
  assert.match(input, /### original request, from the Request\n\nAdd burst limits to the quota API\.\n\nWhat to do with it: Check the plan against this request\./);
  const sends = section(text, "What you send");
  assert.match(sends, /- "plan", to the Approval \(plan\): The path of the verified plan file, from the worktree root\. Send it only when the plan is ready for approval\./);
  assert.match(sends, /- "changes", to the Planner \(changes\): Each change the Planner must make to the plan, one item each, with the file or assumption that is wrong\. Send it only when you found at least one change the Planner must make\./);
  // The same with the plan first: the Plan verifier waits for the request too.
  const late = fresh("full-feature");
  Object.assign(late.nodes.planner, { state: "working", round: 1 });
  assert.equal(play(late, finish("planner", { plan: PLAN })).run.nodes["plan-verifier"].state, "idle");
});

test("Full feature: the Builder starts on the verified plan only after the Approval", () => {
  let { run, effects } = play(fresh("full-feature"), [{ type: "start" }, ...finish("planner", { plan: PLAN }), ...finish("plan-verifier", { plan: PLAN })]);
  assert.equal(run.nodes.ok.state, "waiting");
  assert.equal(run.nodes.ok.held.value, PLAN);
  assert.equal(run.nodes.builder.round, 0);
  ({ run, effects } = play(run, [{ type: "approve", node: "ok" }]));
  assert.equal(run.nodes.builder.round, 1);
  assert.match(section(briefOf(effects, "builder-1.md"), "Input for this round"), /### plan, from the Approval\n\nThe plan: \.plans\/burst-limits\.md\./);
  ({ run, effects } = play(run, [...finish("builder", { pr: PR }), ...finish("verifier", { approved: PR })]));
  assert.equal(run.status, "done");
  assert.ok(effects.some((f) => f.kind === "pr-ready"));
});

test("Full feature: the plan goes back to the Planner once, and a second request for changes asks you", () => {
  let { run, effects } = play(fresh("full-feature"), [{ type: "start" }, ...finish("planner", { plan: PLAN }), ...finish("plan-verifier", { changes: ["Step 2 names src/limit.ts, and the file is src/limits.ts"] })]);
  assert.deepEqual(rounds(run), { planner: 2, "plan-verifier": 1, builder: 0 });
  assert.match(section(briefOf(effects, "planner-2.md"), "Input for this round"), /### changes, from the Plan verifier\n\nThese changes:\n1\. Step 2 names src\/limit\.ts/);
  ({ run, effects } = play(run, finish("planner", { plan: PLAN })));
  assert.deepEqual(rounds(run), { planner: 2, "plan-verifier": 2, builder: 0 });
  assert.match(section(briefOf(effects, "plan-verifier-2.md"), "Earlier inputs"), /### original request, from the Request, handled in round 1/);
  ({ run, effects } = play(run, finish("plan-verifier", { changes: ["Add a test for 429"] })));
  assert.equal(run.status, "needs");
  assert.equal(run.nodes["plan-verifier"].state, "needs");
  assert.match(run.nodes["plan-verifier"].problem, /The loop back to Planner ran 1 time\. Allow one more round, or stop the run\./);
  assert.deepEqual(rounds(run), { planner: 2, "plan-verifier": 2, builder: 0 }, "nothing starts before you answer");
  ({ run } = play(run, [{ type: "more", node: "plan-verifier" }]));
  assert.equal(run.nodes.planner.round, 3);
  ({ run } = play(run, [...finish("planner", { plan: PLAN }), ...finish("plan-verifier", { plan: PLAN })]));
  assert.equal(run.nodes.ok.state, "waiting");
  assert.equal(run.nodes.builder.round, 0);
});

test("Full feature: changes sent at the Approval go to the Plan verifier, which passes them to the Planner", () => {
  let { run, effects } = play(fresh("full-feature"), [{ type: "start" }, ...finish("planner", { plan: PLAN }), ...finish("plan-verifier", { plan: PLAN }), { type: "send", node: "ok", text: "Keep the 429 body as it is." }]);
  assert.equal(run.nodes.ok.state, "idle");
  assert.deepEqual(rounds(run), { planner: 1, "plan-verifier": 2, builder: 0 }, "the feedback does not go to the Planner direct");
  const text = briefOf(effects, "plan-verifier-2.md");
  assert.match(section(text, "Note from the person"), /Keep the 429 body as it is\./);
  assert.match(text, /When this brief has a note from the person, it is their feedback on the plan from the Approval/);
  ({ run, effects } = play(run, finish("plan-verifier", { changes: ["Keep the 429 body as it is"] })));
  assert.match(section(briefOf(effects, "planner-2.md"), "Input for this round"), /1\. Keep the 429 body as it is/);
  ({ run } = play(run, [...finish("planner", { plan: PLAN }), ...finish("plan-verifier", { plan: PLAN })]));
  assert.equal(run.nodes.ok.state, "waiting");
  ({ run } = play(run, [{ type: "send", node: "ok", text: "Drop step 3." }, ...finish("plan-verifier", { changes: ["Drop step 3"] })]));
  assert.equal(run.nodes["plan-verifier"].state, "needs", "the one return is used, so the run asks you");
  assert.deepEqual(rounds(run), { planner: 2, "plan-verifier": 4, builder: 0 });
});

test("a run needs you until the last of its waits ends", () => {
  let { run } = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, { type: "status", node: "planner", status: "working" }, { type: "status", node: "planner", status: "blocked", ask: ASK }]);
  run = structuredClone(run);
  Object.assign(run.nodes.builder, { state: "needs", round: 1, problem: "Builder waits for your reply", reply: { text: "Which port?", asks: true }, terminal: "t2" });
  ({ run } = play(run, [{ type: "status", node: "planner", status: "working" }]));
  assert.equal(run.status, "needs", "the Builder still waits for a reply");
  ({ run } = play(run, [{ type: "told", node: "builder", text: "8080" }]));
  assert.equal(run.status, "running");
});

test("a send that an agent takes and a report that goes on by itself post no notification and leave the run working", () => {
  const start = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, ...finish("planner", { plan: ".plans/burst-limits.md" }), { type: "approve", node: "ok" }, { type: "started", node: "builder", terminal: "t2" }]).run;
  const told = play(start, [{ type: "status", node: "builder", status: "working" }, { type: "told", node: "builder", text: "Name the limit burst_limit." }]);
  const passed = play(told.run, [{ type: "status", node: "builder", status: "done" }, { type: "report", node: "builder", report: { pr: PR } }]);
  assert.equal(passed.run.nodes.builder.state, "done");
  assert.deepEqual([...told.effects, ...passed.effects].filter((f) => f.kind === "notify"), []);
  assert.equal(passed.run.status, "running");
});

/** Run 14 whose Approval `ok` waits on `value`, which came on a wire of `type`. */
function holds(type, value) {
  const run = play(fresh(), [{ type: "start" }, ...finish("planner", { plan: ".plans/burst-limits.md" })]).run;
  Object.assign(run.nodes.ok.held, { type, value });
  return run;
}

test("an approval keeps the round, the time and the text on the gate, apart from what the gate holds, and the wire carries the path", () => {
  let run = holds("plan", ".plans/burst-limits.md");
  const content = { path: "/wt/acme-api/af-14/.plans/burst-limits.md", text: "# A" };
  const out = apply(run, { type: "approve", node: "ok", content }, 50);
  ({ run } = out);
  const saved = { round: 1, at: 50, name: "plan", type: "plan", from: "planner", value: ".plans/burst-limits.md", ...content, stamp: heldStamp(1, ".plans/burst-limits.md", content) };
  assert.deepEqual(run.nodes.ok.approval, saved);
  assert.equal(Object.values(run.nodes.builder.inputs)[0].value, ".plans/burst-limits.md");
  assert.ok(!JSON.stringify(out.effects).includes("# A"), "the brief has the path only");
  ({ run } = play(run, [{ type: "continue", node: "planner", text: "Add a retry header." }, ...finish("planner", { plan: ".plans/burst-limits-2.md" })]));
  assert.equal(run.nodes.ok.state, "waiting");
  assert.equal(run.nodes.ok.round, 2);
  assert.deepEqual(run.nodes.ok.approval, saved, "a new round keeps the last approval");
  ({ run } = apply(run, { type: "send", node: "ok", text: "Keep the 429 body." }, 60));
  assert.deepEqual(run.nodes.ok.cleared, { action: "send", agent: "planner", round: 2, at: 60 });
  assert.deepEqual(run.nodes.ok.approval, saved, "Send changes keeps it too");
  ({ run } = play(run, finish("planner", { plan: ".plans/burst-limits-3.md" })));
  assert.ok(!("cleared" in run.nodes.ok), "the next input clears the mark");
  ({ run } = apply(run, { type: "approve", node: "ok", content: { path: "/p", missing: true } }, 70));
  assert.deepEqual([run.nodes.ok.approval.round, run.nodes.ok.approval.missing, run.nodes.ok.approval.text], [3, true, undefined]);
});

test("an Approval reads a file only for one line of type plan, text or any that is no URL", async () => {
  const files = { "/wt/acme-api/af-14/.plans/a.md": "# A", "/abs/b.md": "# B", "/wt/acme-api/af-14/7": "seven" };
  const asked = [];
  const read = async (path) => { asked.push(path); if (path.endsWith("/docs")) throw new Error("is a folder"); return files[path] ?? null; };
  const got = (type, value) => readHeld(holds(type, value), "ok", read);
  const a = { path: "/wt/acme-api/af-14/.plans/a.md", text: "# A" };
  for (const type of ["plan", "text", "any"]) {
    assert.deepEqual(await got(type, ".plans/a.md"), a, type);
    assert.deepEqual(await got(type, "/abs/b.md"), { path: "/abs/b.md", text: "# B" }, type);
  }
  assert.deepEqual(await got("plan", ".plans/gone.md"), { path: "/wt/acme-api/af-14/.plans/gone.md", missing: true });
  for (const type of ["text", "any"]) for (const value of ["The gateway cuts each tenant.", ".plans/gone.md", "docs"]) assert.deepEqual(await got(type, value), {}, value);
  assert.deepEqual(await got("plan", "docs"), { path: "/wt/acme-api/af-14/docs", missing: true, reason: "unreadable" });
  asked.length = 0;
  for (const type of ["plan", "text", "any"]) for (const value of [PR, "file:///abs/b.md", "one\ntwo", "", "  ", 7, null, ["a"], { a: 1 }]) assert.deepEqual(await got(type, value), {}, JSON.stringify(value));
  for (const type of ["pr", "changes"]) assert.deepEqual(await got(type, ".plans/a.md"), {}, type);
  assert.deepEqual(asked, [], "no file is read");
  const old = holds("plan", ".plans/a.md");
  delete old.nodes.ok.held.type;
  assert.deepEqual(await readHeld(old, "ok", read), a, "an input with no type takes its wire's");
  old.flow.wires.find((w) => w.to === "ok").type = "pr";
  assert.deepEqual(await readHeld(old, "ok", read), {});
});

test("a stamp differs with the round, the value, the text and a missing file", () => {
  const all = [heldStamp(1, "p.md", { text: "A" }), heldStamp(2, "p.md", { text: "A" }), heldStamp(1, "q.md", { text: "A" }), heldStamp(1, "p.md", { text: "B" }), heldStamp(1, "p.md", { text: "" }), heldStamp(1, "p.md", { missing: true }), heldStamp(1, "p.md", { missing: true, reason: "outside" }), heldStamp(1, "p.md", {}), heldStamp(1, null)];
  assert.equal(new Set(all).size, all.length);
  assert.equal(heldStamp(1, "p.md", { path: "/a", text: "A" }), all[0], "the same content gives the same stamp");
});

test("a stamp is a SHA-256 digest", () => {
  const all = JSON.stringify([1, "p.md", "A", false, null]);
  assert.equal(heldStamp(1, "p.md", { text: "A" }), createHash("sha256").update(all).digest("hex"));
});

test("a relative path is read only in the run's worktree", async () => {
  const asked = [];
  const got = (type, value, worktree) => {
    const run = holds(type, value);
    if (worktree !== undefined) run.worktree = worktree;
    return readHeld(run, "ok", async (path) => { asked.push(path); return "# A"; });
  };
  const out = ["../af-15/a.md", "../../../etc/passwd", ".plans/../../af-15/a.md", "../af-14/.plans/a.md", "..", ".", "./", ".plans/a.md\0", "/etc/passwd\0.md", "a\0b"];
  for (const value of out) {
    assert.deepEqual(await got("plan", value), { missing: true, reason: "outside" }, JSON.stringify(value));
    for (const type of ["text", "any"]) assert.deepEqual(await got(type, value), {}, JSON.stringify(value));
  }
  for (const worktree of ["", null, "wt/af-14"]) {
    assert.deepEqual(await got("plan", "etc/passwd", worktree), { missing: true, reason: "outside" });
    assert.deepEqual(await got("text", "etc/passwd", worktree), {});
  }
  const none = holds("plan", "etc/passwd");
  delete none.worktree;
  assert.deepEqual(await readHeld(none, "ok", async (path) => { asked.push(path); return "x"; }), { missing: true, reason: "outside" });
  assert.deepEqual(asked, [], "no file is read");
  for (const value of ["./.plans/a.md", ".plans/./a.md", ".plans//a.md", "docs/../.plans/a.md", ".plans/x/../a.md"]) assert.equal((await got("plan", value)).path, "/wt/acme-api/af-14/.plans/a.md", value);
  assert.equal((await got("plan", ".plans/a..b.md")).path, "/wt/acme-api/af-14/.plans/a..b.md");
});

test("an approval of a long text keeps the part that fits its gate's share, with the sizes and the stamp of the whole", () => {
  const json = (text) => Buffer.byteLength(JSON.stringify(text)) - 2;
  for (const unit of ["a", '"', "\\", "\n", "\u0001", "é", "漢", "😀", "\ud800", "x\"é😀\n"]) {
    const text = unit.repeat(Math.ceil(700000 / unit.length)), run = holds("plan", "p.md");
    const saved = apply(run, { type: "approve", node: "ok", content: { path: "/p.md", text } }, 5).run.nodes.ok.approval;
    assert.ok(text.startsWith(saved.text));
    assert.ok(json(saved.text) <= APPROVED_MAX && json(saved.text) > APPROVED_MAX - 30, `${JSON.stringify(unit)} takes ${json(saved.text)}`);
    assert.deepEqual([saved.kept, saved.size], [Buffer.byteLength(saved.text), Buffer.byteLength(text)]);
    assert.equal(saved.stamp, heldStamp(1, "p.md", { text }));
    if (unit === "😀") assert.equal(saved.text.length % 2, 0, "no half character");
  }
  const run = holds("plan", "p.md"), fits = "a".repeat(APPROVED_MAX);
  assert.deepEqual(keptText(run, fits), { text: fits, kept: APPROVED_MAX, size: APPROVED_MAX });
  assert.ok(!("size" in apply(run, { type: "approve", node: "ok", content: { path: "/p.md", text: fits } }, 5).run.nodes.ok.approval));
  run.flow.nodes.push({ id: "ok2", kind: "gate" });
  assert.equal(keptText(run, fits).kept, APPROVED_MAX / 2, "2 gates share it");
});

test("an approval of a long value cuts its own copy, and the wire carries the whole value", () => {
  for (const [type, value] of [["text", "a".repeat(400000)], ["changes", ["b".repeat(400000)]]]) {
    const { run } = apply(holds(type, value), { type: "approve", node: "ok", content: {} }, 5), a = run.nodes.ok.approval;
    assert.ok(typeof a.value === "string" && a.value.length <= APPROVED_MAX && a.kept < a.size, type);
    assert.deepEqual(Object.values(run.nodes.builder.inputs)[0].value, value);
  }
});

test("the time of an older approval comes from the log, and only when one gate can have it", () => {
  const { run } = play(holds("plan", "p.md"), [{ type: "approve", node: "ok" }]);
  assert.equal(approvedAt(run, "ok"), 1);
  const two = JSON.parse(JSON.stringify(run));
  two.flow.nodes.push({ ...two.flow.nodes.find((d) => d.id === "ok"), id: "ok2" });
  assert.equal(approvedAt(two, "ok"), null, "2 gates with one title");
  run.log = run.log.filter((l) => !l.text.startsWith("You approved"));
  assert.equal(approvedAt(run, "ok"), null, "the log no longer has it");
});

const withReply = (turn = 1, asks = false) => play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1", session: "s1" }, { type: "status", node: "planner", status: "working", turn: turn === null ? undefined : turn - 1 }, { type: "status", node: "planner", status: "idle", turn: turn ?? undefined }, { type: "report", node: "planner", report: null, reply: { text: MESSAGE, asks } }]).run;
const close = (run) => play(run, [{ type: "dismiss-reply", node: "planner", reply: run.nodes.planner.reply.id }]).run;
const plannerOf = (run) => run.flow.nodes.find((d) => d.id === "planner");

test("a close of the reply card takes the red away, and keeps the run active and the message", () => {
  const waiting = withReply(), { run, effects } = play(waiting, [{ type: "dismiss-reply", node: "planner", reply: waiting.nodes.planner.reply.id }]);
  const n = run.nodes.planner;
  assert.deepEqual(effects, [], "no notification and no new round");
  assert.equal(run.status, "running");
  assert.equal(n.state, "working");
  assert.equal(n.problem, "");
  assert.equal(n.reply.text, MESSAGE);
  assert.ok(replyClosed(n));
  assert.deepEqual(stateOf(plannerOf(run), n), { text: "○ reply closed", ink: "muted", rests: true });
  assert.deepEqual(workLine(run), { text: "Planner rests, no report yet", rests: true });
  assert.match(run.log.at(-1).text, /You closed Planner's reply card/);
  assert.equal(stateOf(plannerOf(run), n, "stopped").text, "■ stopped", "a stopped run shows stopped");
});

test("a close for another message changes nothing", () => {
  const waiting = withReply();
  for (const reply of ["1:0:0", undefined, null]) assert.equal(play(waiting, [{ type: "dismiss-reply", node: "planner", reply }]).run, waiting);
  const closed = close(waiting);
  assert.equal(play(closed, [{ type: "dismiss-reply", node: "planner", reply: closed.nodes.planner.reply.id }]).run, closed, "a second click");
  const older = structuredClone(waiting);
  delete older.nodes.planner.reply.id;
  assert.ok(replyClosed(play(older, [{ type: "dismiss-reply", node: "planner" }]).run.nodes.planner), "a run saved before replies had an id");
});

test("the close holds while the same turn rests, also after a reload, and a new turn with no report shows a new card", () => {
  const closed = close(withReply(3));
  const reloaded = JSON.parse(JSON.stringify(closed));
  reloaded.nodes.planner.seen = null;
  for (const start of [closed, reloaded]) {
    let { run, effects } = play(start, [{ type: "status", node: "planner", status: "idle", turn: 3 }, { type: "status", node: "planner", status: "done", turn: 3 }]);
    assert.deepEqual(effects, []);
    assert.ok(replyClosed(run.nodes.planner));
    ({ run, effects } = play(run, [{ type: "status", node: "planner", status: "idle", turn: 4 }]));
    assert.equal(run.nodes.planner.reply, undefined);
    assert.equal(effects.filter((f) => f.kind === "read-report").length, 1);
    ({ run, effects } = play(run, [{ type: "report", node: "planner", report: null, reply: { text: "Should I add a test?", asks: true } }]));
    assert.equal(run.nodes.planner.state, "needs");
    assert.equal(effects.filter((f) => f.kind === "notify").length, 1);
    assert.notEqual(run.nodes.planner.reply.id, closed.nodes.planner.reply.id);
  }
});

test("a turn count that starts again lower holds the close, and the next turn ends it", () => {
  let { run, effects } = play(close(withReply(9)), [{ type: "status", node: "planner", status: "idle", turn: 0 }]);
  assert.ok(replyClosed(run.nodes.planner));
  assert.deepEqual(effects, []);
  ({ run, effects } = play(run, [{ type: "status", node: "planner", status: "idle", turn: 1 }]));
  assert.equal(run.nodes.planner.reply, undefined);
  assert.equal(effects.filter((f) => f.kind === "read-report").length, 1);
});

test("with no turn count, rest holds the close and work ends it", () => {
  let { run, effects } = play(close(withReply(null)), [{ type: "status", node: "planner", status: "done" }, { type: "status", node: "planner", status: "idle" }]);
  assert.ok(replyClosed(run.nodes.planner));
  assert.deepEqual(effects, []);
  ({ run, effects } = play(run, [{ type: "status", node: "planner", status: "working" }]));
  assert.equal(run.nodes.planner.reply, undefined);
  ({ run, effects } = play(run, [{ type: "status", node: "planner", status: "idle" }]));
  assert.equal(effects.filter((f) => f.kind === "read-report").length, 1);
});

test("a closed node whose terminal ends stays closed, gives up the terminal and keeps its session; a report still counts", () => {
  let { run, effects } = play(close(withReply()), [{ type: "ended", node: "planner" }]);
  assert.deepEqual(effects.map((f) => f.kind), ["read-report"]);
  ({ run, effects } = play(run, [{ type: "report", node: "planner", report: null, ended: true }]));
  const n = run.nodes.planner;
  assert.deepEqual(effects.filter((f) => f.kind === "notify"), []);
  assert.equal(run.status, "running");
  assert.ok(replyClosed(n));
  assert.equal(n.terminal ?? null, null);
  assert.equal(n.session, "s1");
  ({ run } = play(run, [{ type: "report", node: "planner", report: { plan: ".plans/burst-limits.md" } }]));
  assert.equal(run.nodes.planner.state, "done");
  assert.equal(run.nodes.planner.reply, undefined);
});

test("a wire and new instructions start a new round on a closed node at once", () => {
  const { run } = play(close(withReply()), [{ type: "continue", node: "planner", text: "Split the plan." }]);
  assert.equal(run.nodes.planner.round, 2);
  assert.equal(run.nodes.planner.state, "working");
  assert.equal(run.nodes.planner.reply, undefined);
  let r = play(fresh(), [{ type: "start" }, ...finish("planner", { plan: ".plans/burst-limits.md" }), { type: "approve", node: "ok" }, ...finish("builder", { pr: PR }), ...finish("verifier", { changes: ["Add a test."] }), { type: "started", node: "builder", terminal: "t2" }, { type: "status", node: "builder", status: "working" }, { type: "status", node: "builder", status: "idle" }, { type: "report", node: "builder", report: null, reply: { text: "Done.", asks: false } }]).run;
  assert.equal(r.nodes.builder.round, 2);
  r = play(r, [{ type: "dismiss-reply", node: "builder", reply: r.nodes.builder.reply.id }, { type: "continue", node: "verifier", text: "Check again." }, ...finish("verifier", { changes: ["Name the test."] })]).run;
  assert.equal(r.nodes.builder.round, 3, "the wire starts round 3");
});

test("a node that rests takes a late report of an earlier round", () => {
  const closed = structuredClone(close(withReply()));
  Object.assign(closed.nodes.planner, { round: 2, open: [1] });
  assert.ok(lateFits(closed.nodes.planner));
  const { reply, ...rest } = closed.nodes.planner;
  assert.ok(lateFits({ ...rest, bg: { count: 1, label: "" } }));
  assert.ok(!lateFits(rest), "a node at work does not");
});

const inBackground = (background = { count: 2, label: "Load test" }) => play(resting().run, [{ type: "report", node: "planner", report: null, reply: { text: "The load test runs.", asks: false }, background }]);

test("a turn that ends with no report while background work runs shows no card; the end of the work reads the report again", () => {
  let { run, effects } = inBackground();
  const n = run.nodes.planner;
  assert.deepEqual(effects.filter((f) => f.kind === "notify"), []);
  assert.equal(run.status, "running");
  assert.equal(n.state, "working");
  assert.equal(n.reply, undefined);
  assert.deepEqual(n.bg, { count: 2, label: "Load test" });
  assert.deepEqual(stateOf(plannerOf(run), n), { text: "◐ in background", ink: "working" });
  assert.deepEqual(workLine(run), { text: "Planner works in the background: 2 tasks", rests: false });
  ({ run, effects } = play(run, [{ type: "background", node: "planner", count: 1, label: "Load test" }]));
  assert.deepEqual(effects, []);
  assert.equal(workLine(run).text, "Planner works in the background: 1 task");
  ({ run, effects } = play(run, [{ type: "background", node: "planner", count: 0, label: "" }]));
  assert.equal(run.nodes.planner.bg, undefined);
  assert.deepEqual(effects.map((f) => f.kind), ["read-report"]);
  ({ run, effects } = play(run, [{ type: "report", node: "planner", report: null, reply: { text: "The load test passed.", asks: false } }]));
  assert.equal(run.nodes.planner.state, "needs");
  assert.equal(effects.filter((f) => f.kind === "notify").length, 1);
});

test("a message that asks shows its card, also while background work runs", () => {
  const { run } = play(resting().run, [{ type: "report", node: "planner", report: null, reply: { text: MESSAGE, asks: true }, background: { count: 1, label: "" } }]);
  assert.equal(run.nodes.planner.state, "needs");
  assert.equal(run.nodes.planner.bg, undefined);
});

test("work, a question, a report, an ended terminal, a reply, a failure and an API error each take the background state away", () => {
  const cases = {
    work: [{ type: "status", node: "planner", status: "working" }],
    question: [{ type: "status", node: "planner", status: "blocked" }],
    report: [{ type: "report", node: "planner", report: { plan: ".plans/burst-limits.md" } }],
    ended: [{ type: "ended", node: "planner" }],
    reply: [{ type: "told", node: "planner", text: "Go on." }],
    failed: [{ type: "failed", node: "planner", problem: "x" }],
    error: [{ type: "status", node: "planner", status: "error", agent: { kind: "error", text: "529 Overloaded" } }],
  };
  for (const [name, events] of Object.entries(cases)) assert.equal(play(inBackground().run, events).run.nodes.planner.bg, undefined, name);
});

test("a reply from the dialog of a closed node ends the close, and the node works in the same round", () => {
  const { run, effects } = play(close(withReply()), [{ type: "told", node: "planner", text: "Write the report." }]);
  assert.deepEqual(effects, []);
  assert.equal(run.nodes.planner.reply, undefined);
  assert.equal(run.nodes.planner.round, 1);
  assert.equal(stateOf(plannerOf(run), run.nodes.planner).text, "◐ working");
});

test("a stop on an API error takes a closed reply away", () => {
  const { run } = play(close(withReply()), [{ type: "status", node: "planner", status: "error", agent: { kind: "error", text: "529 Overloaded" } }]);
  assert.equal(run.nodes.planner.state, "needs");
  assert.equal(run.nodes.planner.reply, undefined);
});

const esc = (node, stop) => ({ type: "report", node, report: null, reply: { text: "", asks: false }, stop });

test("an interrupted node: its report counts first, another node works on, and Stop ends the run", () => {
  let run = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1", session: "s1" }, { type: "status", node: "planner", status: "working" }]).run;
  run = JSON.parse(JSON.stringify(run));
  const other = Object.keys(run.nodes).find((id) => id !== "planner" && run.flow.nodes.find((d) => d.id === id).kind === "agent");
  Object.assign(run.nodes[other], { state: "working", round: 1, terminal: "t2", seen: "working" });
  const { run: cut, effects } = play(run, [esc("planner", "s1:e1")]);
  const def = run.flow.nodes.find((d) => d.id === "planner");
  assert.deepEqual(effects.map((f) => f.text), ["Full feature #14: Planner was interrupted"]);
  assert.equal(cut.status, "needs");
  assert.equal(cut.nodes[other].state, "working");
  assert.deepEqual(stateOf(def, cut.nodes.planner, cut.status), { text: "● interrupted", ink: "blocked" });
  assert.equal(play(cut, [{ type: "status", node: "planner", status: "working" }]).run.nodes.planner.state, "needs", "an old working status");
  const both = play(cut, [esc(other, "s2:e1")]);
  assert.equal(both.effects.length, 1);
  const back = play(both.run, [{ type: "status", node: "planner", status: "working", resumed: true }]).run;
  assert.equal(back.nodes.planner.state, "working");
  assert.equal(back.nodes[other].state, "needs", "only the node that works again loses its card");
  const stopped = play(cut, [{ type: "stop" }]).run;
  assert.equal(stateOf(def, stopped.nodes.planner, stopped.status).text, "■ stopped");
  assert.equal(stateOf(def, stopped.nodes.planner, stopped.status).ink, "muted");
  const done = play(cut, [{ type: "report", node: "planner", report: { plan: ".plans/burst-limits.md" } }]);
  assert.equal(done.run.nodes.planner.state, "done", "a report after the Esc still counts");
  assert.equal(done.run.nodes.planner.reply, undefined);
});
