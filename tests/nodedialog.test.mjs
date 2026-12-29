import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { calls, host, reset, setShared, shared, theme } from "herdr";
import { findId, walk } from "gpui-kit";
import { parse } from "../mods/agent-flows/flow.js";
import { apply, heldStamp, newRun } from "../mods/agent-flows/run.js";
import { NODE_ACT, NODE_DID, NodeDialog, dateOf } from "../mods/agent-flows/nodedialog.js";

const flowOf = (path) => parse(readFileSync(new URL(path, import.meta.url), "utf8")).flow;
const direct = flowOf("./fixtures/direct-approval.json");
const fresh = (flow = direct) => newRun({ id: "14", number: 14, flow, repo: "/src/acme-api", text: "Add burst limits.", worktree: "/wt/af-14", branch: "af/full-feature-14", space: "api", now: 0 });
const play = (run, events) => events.reduce((r, e) => apply(r, e, 1).run, run);
const finish = (node, report) => [{ type: "status", node, status: "working" }, { type: "status", node, status: "done" }, { type: "report", node, report }];
const markdown = (el) => walk(el).filter((e) => e.kind === "markdown").map((e) => e.args[0]);
const cx = { spawn() {}, notify() {} };

/** A node dialog of the Approval `ok` in run 14, whose run file is `run` and whose plan file is `plan()`. */
function dialog(run, plan) {
  host.readTextFile = async (path) => (path === "/d/runs/14.json" ? JSON.stringify(run()) : path === "/wt/af-14/.plans/limits.md" ? plan() : null);
  const d = new NodeDialog({ run: "14", node: "ok", canvas: "api", runsDir: "/d/runs" }, "o1");
  d.init(cx);
  return d;
}

test("the node dialog shows the plan of the Approval's current round as Markdown, and reads a plan that was missing again", async () => {
  reset();
  let file = null;
  let run = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, ...finish("planner", { plan: ".plans/limits.md" })]);
  const d = dialog(() => run, () => file);
  await d.load();
  assert.deepEqual(markdown(d.render(theme())), [], "no plan file yet");
  file = "# First plan";
  assert.equal(await d.load(), true, "the dialog draws again");
  assert.deepEqual(markdown(d.render(theme())), ["# First plan"], "a plan file that comes late shows");
  run = play(run, [{ type: "send", node: "ok", text: "Keep the 429 body." }, ...finish("planner", { plan: ".plans/limits.md" })]);
  file = "# Second plan";
  await d.load();
  assert.deepEqual(markdown(d.render(theme())), ["# Second plan"], "the second round's plan shows");
  reset();
});

test("only one HTTP or HTTPS address is a link; every other value of a pull request wire is text", async () => {
  reset();
  const url = "https://github.com/acme/api/pull/4";
  const draw = async (node, value, type = "pr") => {
    const run = holding(play(fresh(), planned), { type, value });
    const end = run.flow.nodes.find((x) => x.kind === "end");
    if (node === "end") Object.assign(run.nodes[end.id], { state: "done", inputs: { w: { type, value } } });
    host.readTextFile = async (path) => (path === "/d/runs/14.json" ? JSON.stringify(run) : null);
    const d = new NodeDialog({ run: "14", node: node === "end" ? end.id : "ok", canvas: "api", runsDir: "/d/runs" }, "o1");
    d.init(cx);
    await d.load();
    const el = findId(d.render(theme()), node === "end" ? "node-pr" : "node-plan-14-ok");
    assert.ok(el, "the value shows");
    return el;
  };
  for (const node of ["ok", "end"]) {
    for (const value of ["file:///etc/passwd", "smb://acme/x", "ssh://acme", "javascript:alert(1)", "#4", `${url} and more`, `${url}\nfile:///x`, "https://", { a: url }, 4]) {
      assert.ok(!(await draw(node, value)).handlers?.on_click, `${node} ${JSON.stringify(value)}`);
    }
    for (const type of ["pr", "text"]) {
      const opened = [], link = await draw(node, ` ${url}\n`, type);
      link.handlers.on_click({}, { open_url: (x) => opened.push(x) });
      assert.deepEqual(opened, [url], "the address with no space around it");
    }
  }
  reset();
});

test("the dialog says before and after an approval that a long text is cut", async () => {
  reset();
  const text = "a".repeat(600 * 1024);
  let run = play(fresh(), planned);
  const d = dialog(() => run, () => text);
  await d.load();
  let el = d.render(theme());
  assert.ok(texts(el).includes("This text has 600 KB. When you approve it, the run keeps the first 256 KB."));
  assert.deepEqual(markdown(el), [text], "you read the whole text");
  assert.deepEqual(controls(el), CONTROLS);
  findId(el, "node-approve").handlers.on_click({}, cx);
  assert.equal(shared(NODE_ACT).act.seen, heldStamp(1, PLAN, { text }), "the stamp is of the whole text");
  run = play(run, [{ type: "approve", node: "ok", content: { path: "/x", text } }]);
  await d.load();
  el = d.render(theme());
  assert.ok(texts(el).includes(`The run keeps the first 256 KB of the 600 KB you approved. File: ${PLAN}`));
  assert.equal(markdown(el)[0].length, 256 * 1024);
  reset();
});

test("a plan file that Herdr refuses, and a path outside the worktree, each say why there is no text", async () => {
  reset();
  const refuse = () => { throw new Error("file is too large"); };
  for (const [value, reason, why] of [[PLAN, "unreadable", "Herdr reads only text files of up to 1 MiB. The dialog tries again each second."], ["../x.md", "outside", "The path does not name a file in the run's worktree."]]) {
    let run = holding(play(fresh(), planned), { value });
    const d = dialog(() => run, refuse);
    await d.load();
    let el = d.render(theme());
    assert.ok(texts(el).includes(`The plan file cannot be read: ${value}`) && texts(el).includes(why), value);
    assert.deepEqual(markdown(el), []);
    run = play(run, [{ type: "approve", node: "ok", content: { missing: true, reason } }]);
    await d.load();
    el = d.render(theme());
    assert.ok(texts(el).includes(`The plan file could not be read when you approved: ${value}`));
  }
  reset();
});

test("Enter in the Approval's changes box sends the changes to the canvas tab, as Send changes does", async () => {
  reset();
  const run = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, ...finish("planner", { plan: ".plans/limits.md" })]);
  const d = dialog(() => run, () => "# Plan");
  await d.load();
  d.note.set_value("Keep the 429 body.");
  d.note.handlers.submit({}, cx);
  assert.deepEqual(shared(NODE_ACT).act, { action: "send", run: "14", node: "ok", text: "Keep the 429 body." });
  assert.equal(shared(NODE_ACT).canvas, "api");
  assert.equal(d.note.value(), "");
  reset();
});

test("in Full feature, the Approval shows the verified plan, and Chat opens the Plan verifier, not the Planner", async () => {
  reset();
  const run = play(fresh(flowOf("../mods/agent-flows/examples/full-feature.json")), [{ type: "start" }, ...finish("planner", { plan: ".plans/limits.md" }), ...finish("plan-verifier", { plan: ".plans/limits.md" })]);
  const d = dialog(() => run, () => "# Verified plan");
  await d.load();
  const el = d.render(theme());
  assert.deepEqual(markdown(el), ["# Verified plan"]);
  const opened = [];
  d.chat = (id) => opened.push(id);
  findId(el, "node-chat").handlers.on_click({}, cx);
  assert.deepEqual(opened, ["plan-verifier"]);
  reset();
});

test("multi-line run text collapses onto one line in ChatHead and NodeDialog headers", async () => {
  reset();
  const { ChatHead } = await import("../mods/agent-flows/chatdialog.js");
  const multi = "Plan only. Write the plan.\n\nSource: acme-backend";
  const head = new ChatHead({ title: "Builder", sub: `Run #82 · ${multi}`, runtime: "claude", terminal: "t1" }, "o1");
  const texts = (el) => walk(el).flatMap((e) => e.kids.filter((c) => typeof c === "string"));
  assert.ok(texts(head.render(theme())).includes("Run #82 · Plan only. Write the plan. Source: acme-backend"));
  const run = { ...fresh(), number: 82, text: multi };
  const d = dialog(() => run, () => null);
  await d.load();
  assert.ok(texts(d.render(theme())).includes("Run #82 · Plan only. Write the plan. Source: acme-backend"));
  reset();
});

const texts = (el) => walk(el).flatMap((e) => e.kids.filter((c) => typeof c === "string"));
const PLAN = ".plans/limits.md";
const planned = [{ type: "start" }, ...finish("planner", { plan: PLAN })];
const when = dateOf(1);
const CONTROLS = ["node-approve", "node-send", "node-note"];
/** Which of the approval controls an element has, and the status in its header. */
const controls = (el) => CONTROLS.filter((id) => findId(el, id));
/** Sets what the Approval of a waiting run holds. */
const holding = (run, held) => { Object.assign(run.nodes.ok.held, held); return run; };

test("the Approval dialog has nothing to approve before an input comes, and names the agent that sends it", async () => {
  reset();
  const d = dialog(() => fresh(flowOf("../mods/agent-flows/examples/full-feature.json")), () => null);
  await d.load();
  const el = d.render(theme());
  assert.ok(texts(el).includes("Nothing has reached it yet. The Plan verifier sends the plan."));
  assert.ok(texts(el).includes("not yet"));
  assert.deepEqual(controls(el), []);
  assert.ok(findId(el, "node-chat"));
  reset();
});

test("after the approval the dialog shows the saved text with the round and the time, also when the file has another text or is gone", async () => {
  reset();
  const run = play(fresh(), [...planned, { type: "approve", node: "ok", content: { path: `/wt/af-14/${PLAN}`, text: "# A" } }]);
  for (const file of ["# B", null]) {
    const d = dialog(() => run, () => file);
    await d.load();
    const el = d.render(theme());
    assert.deepEqual(markdown(el), ["# A"]);
    assert.ok(walk(el).find((e) => e.kind === "markdown").calls.some((c) => c[0] === "selectable" && c[1] === true));
    assert.ok(texts(el).includes(`You approved round 1 · ${when}`));
    assert.ok(texts(el).includes(`This is the text you approved, saved with the run. File: ${PLAN}`));
    assert.deepEqual(controls(el), []);
    assert.ok(findId(el, "node-chat"));
    assert.ok(!findId(el, "node-tab-approved"), "one round has no tabs");
  }
  reset();
});

test("an approval of a missing file and of a plain value show what the run has", async () => {
  reset();
  const show = async (held, content) => {
    const d = dialog(() => play(holding(play(fresh(), planned), held), [{ type: "approve", node: "ok", content }]), () => "# New file");
    await d.load();
    return d.render(theme());
  };
  const gone = await show({}, { path: "/x", missing: true });
  assert.deepEqual(markdown(gone), []);
  assert.ok(texts(gone).includes(`The plan file was missing when you approved: ${PLAN}`));
  assert.deepEqual(markdown(await show({ type: "text", value: "Use a token bucket." }, {})), ["Use a token bucket."]);
  assert.ok(texts(await show({ type: "changes", value: ["Keep the 429 body."] }, {})).includes("1. Keep the 429 body."));
  const long = "x".repeat(9000);
  assert.deepEqual(markdown(await show({ type: "text", value: long }, {})), [long], "the whole text");
  reset();
});

test("a run approved before approvals were saved shows the file with a warning, and a time only when the log has it", async () => {
  reset();
  const run = play(fresh(), [...planned, { type: "approve", node: "ok" }]);
  delete run.nodes.ok.approval;
  let file = "# Now";
  const d = dialog(() => run, () => file);
  await d.load();
  let el = d.render(theme());
  assert.deepEqual(markdown(el), ["# Now"]);
  assert.ok(texts(el).includes("This file may differ from the plan you approved."));
  assert.ok(texts(el).includes(`You approved round 1 · ${when}`));
  assert.deepEqual(controls(el), []);
  run.log = [];
  file = null;
  await d.load();
  el = d.render(theme());
  assert.ok(texts(el).includes("You approved round 1"));
  assert.ok(texts(el).includes(`The plan file is missing now: ${PLAN}`));
  reset();
});

test("Send changes and Continue each say what they did and who works on it", async () => {
  reset();
  const verified = [{ type: "start" }, ...finish("planner", { plan: PLAN }), ...finish("plan-verifier", { plan: PLAN })];
  const full = () => fresh(flowOf("../mods/agent-flows/examples/full-feature.json"));
  for (const [event, head, line, sub] of [
    [{ type: "send", node: "ok", text: "Keep the 429 body." }, "Changes sent", `You sent changes for round 1 · ${when}`, "The Plan verifier has them. The next plan comes here as round 2."],
    [{ type: "continue", node: "plan-verifier", text: "Check the limits." }, "Run continued", `The run continued at the Plan verifier · ${when}`, "Round 1 no longer waits for you. The next plan comes here as round 2."],
  ]) {
    const d = dialog(() => play(full(), [...verified, event]), () => "# Plan");
    await d.load();
    const el = d.render(theme());
    for (const text of [head, line, sub]) assert.ok(texts(el).includes(text), text);
    assert.deepEqual(controls(el), []);
    assert.deepEqual(markdown(el), []);
  }
  reset();
});

test("a round that waits after an approval has its own tab, and the approved tab has no controls", async () => {
  reset();
  let run = play(fresh(), [...planned, { type: "approve", node: "ok", content: { path: "/x", text: "# A" } }, { type: "continue", node: "planner", text: "Again." }, ...finish("planner", { plan: PLAN })]);
  const d = dialog(() => run, () => "# B");
  await d.load();
  let el = d.render(theme());
  assert.deepEqual(markdown(el), ["# B"], "it opens on the round that waits");
  assert.deepEqual(controls(el), CONTROLS);
  assert.ok(texts(el).includes("Round 2 · waits for you") && texts(el).includes("Round 1 · approved"));
  findId(el, "node-tab-approved").handlers.on_click({}, cx);
  el = d.render(theme());
  assert.deepEqual(markdown(el), ["# A"]);
  assert.deepEqual(controls(el), []);
  findId(el, "node-tab-now").handlers.on_click({}, cx);
  assert.deepEqual(markdown(d.render(theme())), ["# B"]);
  run = play(run, [{ type: "send", node: "ok", text: "Shorter." }]);
  await d.load();
  el = d.render(theme());
  assert.ok(texts(el).includes("Round 2 · changes sent") && texts(el).includes("The Planner has them. The next plan comes here as round 3."));
  run = play(run, [...finish("planner", { plan: PLAN }), { type: "stop" }]);
  await d.load();
  el = d.render(theme());
  assert.ok(texts(el).includes("Round 3 · stopped") && texts(el).includes("The run stopped before you approved round 3."));
  assert.deepEqual(markdown(el), ["# B"]);
  assert.deepEqual(controls(el), []);
  reset();
});

test("a waiting Approval shows a plan path on a text wire as the file, a plain value as it is, and a missing plan file with a warning", async () => {
  reset();
  const show = async (held, file = "# Plan") => {
    const d = dialog(() => holding(play(fresh(), planned), held), () => file);
    await d.load();
    const el = d.render(theme());
    assert.deepEqual(controls(el), CONTROLS);
    return el;
  };
  assert.deepEqual(markdown(await show({ type: "text" })), ["# Plan"]);
  const plain = await show({ type: "text", name: "summary", value: "The gateway cuts each tenant." });
  assert.deepEqual(markdown(plain), ["The gateway cuts each tenant."]);
  assert.ok(texts(plain).includes("The Planner's summary · round 1"));
  assert.deepEqual(markdown(await show({ type: "text" }, null)), [PLAN], "a text that names no file shows as it is");
  assert.ok(texts(await show({}, null)).includes(`The plan file is missing: ${PLAN}`));
  assert.ok(texts(await show({}, "")).includes("The file is empty."));
  assert.ok(texts(await show({ type: "pr", value: "https://github.com/acme/api/pull/4" })).includes("https://github.com/acme/api/pull/4"));
  assert.ok(texts(await show({ type: "changes", value: ["One", "Two"] })).includes("2. Two"));
  reset();
});

test("a click on plan A after the file has plan B changes nothing, keeps the dialog open on B and says so; then B can be approved", async () => {
  reset();
  const { Runner } = await import("../mods/agent-flows/runner.js");
  const { fakeFiles } = await import("./support/fs.mjs");
  const { files } = fakeFiles({ [`/wt/af-14/${PLAN}`]: "# A" });
  const r = new Runner({ dataDir: "/d", modDir: "/mods/agent-flows" });
  r.cx = { sleep: () => new Promise(() => {}) };
  r.loaded = true;
  r.effect = async () => null;
  r.runs.set("14", play(fresh(), planned));
  await r.save(r.runs.get("14"));
  const saved = files.get("/d/runs/14.json");
  const closed = () => calls.filter((c) => c[0] === "closeOverlay").length;
  const spawned = [], tab = { spawn(f) { spawned.push(f); }, notify() {}, sleep: () => new Promise((ok) => setTimeout(ok, 1).unref()) };
  /** What the canvas tab does with a click (followShared in main.js; tests/main.test.mjs has the real one). */
  const answer = async () => {
    const did = shared(NODE_ACT), said = await r.serial(() => r.act(did.act)).then(() => null, (e) => e);
    setShared(NODE_DID, { at: did.at, error: said?.message ?? "", changed: Boolean(said?.changed) });
  };
  const d = new NodeDialog({ run: "14", node: "ok", canvas: "api", runsDir: "/d/runs" }, "o1");
  d.init(cx);
  await d.load();
  const el = d.render(theme());
  assert.deepEqual(markdown(el), ["# A"]);
  files.set(`/wt/af-14/${PLAN}`, "# B");
  calls.length = 0;
  findId(el, "node-approve").handlers.on_click({}, tab);
  assert.equal(shared(NODE_ACT).act.seen, heldStamp(1, PLAN, { text: "# A" }));
  assert.ok(!JSON.stringify(shared(NODE_ACT)).includes("# A"), "the plan's text is not in the shared value");
  assert.equal(closed(), 0, "it stays open until the runner answers");
  findId(el, "node-approve").handlers.on_click({}, tab);
  assert.equal(spawned.length, 1, "a second click while it waits does nothing");
  await answer();
  await spawned[0](tab);
  let next = d.render(theme());
  assert.deepEqual(markdown(next), ["# B"]);
  assert.ok(texts(next).includes("The plan changed. Read it again before you approve."));
  assert.equal(closed(), 0);
  assert.equal(files.get("/d/runs/14.json"), saved, "the run is as it was");
  assert.equal(await d.load(), false, "nothing new to draw");
  findId(next, "node-approve").handlers.on_click({}, tab);
  assert.ok(!texts(d.render(theme())).includes("The plan changed. Read it again before you approve."));
  await answer();
  await spawned[1](tab);
  assert.equal(closed(), 1, "the approval closes the dialog");
  assert.equal(JSON.parse(files.get("/d/runs/14.json")).nodes.ok.approval.text, "# B");
  reset();
});

test("an open dialog shows an edit of the plan in the same round on its next poll", async () => {
  reset();
  let file = "# A";
  const run = play(fresh(), planned);
  const d = dialog(() => run, () => file);
  assert.equal(await d.load(), true);
  assert.equal(await d.load(), false);
  file = "# B";
  assert.equal(await d.load(), true);
  assert.deepEqual(markdown(d.render(theme())), ["# B"]);
  file = null;
  assert.equal(await d.load(), true);
  assert.ok(texts(d.render(theme())).includes(`The plan file is missing: ${PLAN}`));
  reset();
});

test("plan A stays in the run after the file gets plan B, a reload and the loss of the worktree, and plan B needs its own approval", async () => {
  reset();
  const { Runner } = await import("../mods/agent-flows/runner.js");
  const { fakeFiles } = await import("./support/fs.mjs");
  const { files, dirs } = fakeFiles({ [`/wt/af-14/${PLAN}`]: "# A" });
  dirs.add("/d/requests");
  const r = new Runner({ dataDir: "/d", modDir: "/mods/agent-flows" });
  r.cx = { sleep: () => new Promise(() => {}) };
  r.loaded = true;
  r.effect = async () => null;
  r.runs.set("14", play(fresh(), planned));
  await r.act({ action: "approve", run: "14", node: "ok" });
  assert.equal(Object.values(r.runs.get("14").nodes.builder.inputs)[0].value, PLAN, "the wire carries the path");
  files.set(`/wt/af-14/${PLAN}`, "# B");
  await r.dispatch(r.runs.get("14"), { type: "continue", node: "planner", text: "Again." });
  let run = play(JSON.parse(files.get("/d/runs/14.json")), finish("planner", { plan: PLAN }));
  assert.equal(run.nodes.ok.state, "waiting", "plan B waits");
  files.set("/d/runs/14.json", JSON.stringify(run));
  const open = async () => {
    const d = new NodeDialog({ run: "14", node: "ok", canvas: "api", runsDir: "/d/runs" }, "o1");
    d.init(cx);
    await d.load();
    return d;
  };
  assert.deepEqual(markdown((await open()).render(theme())), ["# B"]);
  files.delete(`/wt/af-14/${PLAN}`);
  const d = await open();
  d.tab = "approved";
  const el = d.render(theme());
  assert.deepEqual(markdown(el), ["# A"]);
  assert.ok(walk(el).find((e) => e.kind === "markdown").calls.some((c) => c[0] === "selectable"));
  reset();
});

test("with no answer from the canvas tab, Approve works again after a time and says why", async () => {
  reset();
  const d = dialog(() => play(fresh(), planned), () => "# A");
  await d.load();
  findId(d.render(theme()), "node-approve").handlers.on_click({}, { spawn() {}, notify() {} });
  assert.equal(await d.load(), false);
  d.clicked -= 20000;
  assert.equal(await d.load(), true);
  const el = d.render(theme());
  assert.ok(texts(el).includes("No answer from the canvas yet. Open its tab, then approve again."));
  assert.ok(findId(el, "node-approve").handlers.on_click);
  reset();
});

test("a time shows its year only when it is not this year", () => {
  const at = new Date(2026, 11, 8, 7, 5).getTime();
  assert.equal(dateOf(at, at), "Dec 8, 7:05");
  assert.equal(dateOf(at, new Date(2027, 0, 1).getTime()), "Dec 8 2026, 7:05");
});

test("the dialog of an agent that rests with no report shows its message or its work, a reply field and Ask for the report", async () => {
  reset();
  const start = play(fresh(), [{ type: "start" }, { type: "started", node: "planner", terminal: "t1" }, { type: "status", node: "planner", status: "working" }, { type: "status", node: "planner", status: "idle" }]);
  const reply = { text: "The plan is in .plans/limits.md.", asks: false };
  const waits = play(start, [{ type: "report", node: "planner", report: null, reply }]);
  const closed = play(waits, [{ type: "dismiss-reply", node: "planner", reply: waits.nodes.planner.reply.id }]);
  const busy = play(start, [{ type: "report", node: "planner", report: null, reply, background: { count: 2, label: "Load test" } }]);
  const open = async (run) => {
    const d = dialog(() => run, () => null);
    d.spec.node = "planner";
    await d.load();
    return d;
  };
  let d = await open(closed), el = d.render(theme());
  assert.equal(markdown(el)[0], "The plan is in .plans/limits.md.");
  assert.ok(findId(el, "node-chat"));
  d.reply.set_value("  Write the report.  ");
  findId(d.render(theme()), "node-reply-send").handlers.on_click({}, cx);
  assert.deepEqual(shared(NODE_ACT).act, { action: "tell", run: "14", node: "planner", text: "Write the report." });
  assert.equal(d.reply.value(), "");
  findId(el, "node-report").handlers.on_click({}, cx);
  assert.equal(shared(NODE_ACT).act.action, "tell");
  assert.match(shared(NODE_ACT).act.text, /^If your work is done, write your report now: the file \/wt\/af-14\/\.agent-flows\/14\/planner-1\.json/);
  el = (await open(busy)).render(theme());
  assert.ok(walk(el).some((e) => e.kids?.includes("2 tasks still run: Load test")));
  assert.ok(findId(el, "node-reply-send") && findId(el, "node-report"));
  for (const run of [start, waits, { ...closed, status: "stopped" }]) assert.ok(!findId((await open(run)).render(theme()), "node-report"), "a node at work, with its card open, or of a stopped run has none");
  reset();
});
