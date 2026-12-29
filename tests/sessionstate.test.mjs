import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { answerKey, answering, askScreen, entries, firstLine, fromStatus, nodeAsk, sameDialogRead, sessionState, toolWords } from "../mods/agent-flows/sessionstate.js";

const user = (text) => ({ type: "user", message: { role: "user", content: text } });
const said = (text, timestamp = "2026-12-18T10:00:00Z") => ({ type: "assistant", timestamp, message: { content: [{ type: "text", text }] } });
const use = (id, name, input) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
const result = (id, content = "ok") => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content }] } });
const planRow = (value) => ({ type: "system", subtype: "informational", pluginRow: { plugin: "cc-plugin-plan", name: "state:kept", data: { key: "isWaiting", value } } });
const ASK = {
  questions: [{ question: "Which store should the quota API use?", header: "Store", multiSelect: false, options: [{ label: "Redis", description: "Shared" }, { label: "Memory", description: "Per pod" }] }],
};

test("entries keeps each line that parses and leaves out the rest", () => {
  const list = entries(`${JSON.stringify(user("hi"))}\nnot json\n\n${JSON.stringify(said("hello"))}\n`);
  assert.equal(list.length, 2);
});

test("an open question dialog is asks, with its options", () => {
  const s = sessionState([user("add burst limits to acme-api"), use("q1", "AskUserQuestion", ASK)], { state: "blocked", kind: "question" });
  assert.equal(s.state, "asks");
  assert.equal(s.questions[0].question, "Which store should the quota API use?");
  assert.deepEqual(s.questions[0].options.map((o) => o.label), ["Redis", "Memory"]);
  assert.equal(answerKey(s, 1), "2");
});

test("an answered question is no longer asks", () => {
  const s = sessionState([user("go"), use("q1", "AskUserQuestion", ASK), result("q1", "The user answered"), said("Using Redis.")], { state: "done" });
  assert.equal(s.state, "answered");
  assert.equal(s.text, "Using Redis.");
});

test("one key cannot answer several questions or a question with several picks", () => {
  const two = sessionState([use("q1", "AskUserQuestion", { questions: [ASK.questions[0], ASK.questions[0]] })], { state: "blocked" });
  assert.equal(answerKey(two, 0), null);
  const multi = sessionState([use("q1", "AskUserQuestion", { questions: [{ ...ASK.questions[0], multiSelect: true }] })], { state: "blocked" });
  assert.equal(answerKey(multi, 0), null);
  const one = sessionState([use("q1", "AskUserQuestion", ASK)], { state: "blocked" });
  assert.equal(answerKey(one, 5), null);
});

test("the plan sidebar's wait is plan, with the plan file", () => {
  const list = [user("plan the burst limits"), use("w1", "Write", { file_path: "/tmp/s/scratchpad/plan-for-review.md", content: "# Burst limits" }), result("w1"), said("I wrote the plan."), planRow(true)];
  assert.deepEqual(sessionState(list, { state: "done" }), { state: "plan", plan: "/tmp/s/scratchpad/plan-for-review.md" });
  assert.equal(sessionState([...list, planRow(false)], { state: "done" }).state, "answered");
});

test("a typed message ends the plan's wait", () => {
  const list = [user("plan it"), said("Plan written."), planRow(true), user("start")];
  assert.equal(sessionState(list, { state: "working" }).state, "working");
});

test("a blocked terminal with no question is waits, with what Herdr saw", () => {
  const s = sessionState([user("push it"), use("b1", "Bash", { command: "git push", description: "Push the branch" })], { state: "blocked", kind: "permission", msg: "allow Bash: git push" });
  assert.deepEqual(s, { state: "waits", text: "allow Bash: git push" });
});

test("a tool with no result yet is working, and names the tool", () => {
  const s = sessionState([user("check"), use("r1", "Read", { file_path: "/acme-api/quota.go" })], { state: "working" });
  assert.deepEqual(s, { state: "working", text: "Read: /acme-api/quota.go" });
  assert.equal(sessionState([user("check")], { state: "working" }).state, "working");
});

test("the last answer of the turn is answered, with its time; a new message clears it", () => {
  const list = [user("what is left?"), said("Reading.", "2026-12-18T10:00:00Z"), said("## Left\nBE17 and AC19 are done.", "2026-12-18T10:01:00Z")];
  const s = sessionState(list, { state: "done" });
  assert.equal(s.state, "answered");
  assert.equal(s.at, "2026-12-18T10:01:00Z");
  assert.equal(firstLine(s.text), "Left");
  assert.equal(firstLine("Checked [now.md](file:///a/now.md) and branch `af/x`."), "Checked now.md and branch af/x.");
  assert.equal(sessionState([...list, user("thanks")], null).state, "idle");
});

test("toolWords names an MCP tool by its own name and cuts long text", () => {
  assert.equal(toolWords({ name: "mcp__claude_ai_Linear__get_issue", input: { query: "ENG-412" } }), "get_issue: ENG-412");
  assert.equal(toolWords({ name: "Bash", input: { command: "x".repeat(100) } }).length, "Bash: ".length + 80);
});

test("an open question that is only in Herdr's status is asks, with its options from the status text", () => {
  const s = sessionState([user("pick a store")], { state: "blocked", kind: "question", msg: "answer: Which store should the quota API use? (Redis · Memory)" });
  assert.equal(s.state, "asks");
  assert.equal(s.questions[0].question, "Which store should the quota API use?");
  assert.deepEqual(s.questions[0].options.map((o) => o.label), ["Redis", "Memory"]);
  assert.equal(answerKey(s, 0), "1");
  assert.equal(sessionState([user("x")], { state: "blocked", kind: "question", msg: "something else" }).state, "waits");
});

test("an option label with parentheses keeps the question and its options", () => {
  const msg = "answer: acme-billing is a separate repo, and no canvas has it. Each canvas runs agents in one repo. Where should its workflow go? (New canvas, acme-api space (Recommended) · New canvas, new space)";
  const q = fromStatus(msg);
  assert.equal(q.question, "acme-billing is a separate repo, and no canvas has it. Each canvas runs agents in one repo. Where should its workflow go?");
  assert.deepEqual(q.options.map((o) => o.label), ["New canvas, acme-api space (Recommended)", "New canvas, new space"]);
  const s = sessionState([user("add a billing workflow")], { state: "blocked", kind: "question", msg });
  assert.equal(s.state, "asks");
  assert.equal(answerKey(s, 0), "1");
  assert.equal(nodeAsk({ state: "blocked", kind: "question", msg }).state, "asks");
});

test("parentheses in the question stay in the question", () => {
  const q = fromStatus("answer: Which store (for the quota API) should we use? (Redis (Recommended) · Memory)");
  assert.equal(q.question, "Which store (for the quota API) should we use?");
  assert.deepEqual(q.options.map((o) => o.label), ["Redis (Recommended)", "Memory"]);
});

test("a label with ' · ' splits in 2, and a text with no balanced option list gives no question", () => {
  const q = fromStatus("answer: Which limit? (Burst · per key · Daily)");
  assert.deepEqual(q.options.map((o) => o.label), ["Burst", "per key", "Daily"]);
  assert.equal(fromStatus("answer: Which limit? Burst · Daily)"), null);
  assert.equal(fromStatus("answer: Which limit? (Burst · Daily"), null);
  assert.equal(fromStatus("allow Bash: git push (origin)"), null);
});

const fixture = (name) => entries(readFileSync(new URL(`./fixtures/agent-states/transcripts/${name}.jsonl`, import.meta.url), "utf8"));

test("an API error entry is the pilot's error, not its answer, with Herdr's error state or none", () => {
  const list = fixture("500");
  for (const status of [{ state: "error", msg: "API Error: 500 Internal server error." }, null]) {
    const s = sessionState(list, status);
    assert.equal(s.state, "error");
    assert.equal(s.agent.kind, "error");
    assert.match(s.agent.text, /^API Error: 500 Internal server error/);
  }
});

test("Herdr's error state alone is the pilot's error", () => {
  const s = sessionState([user("go")], { state: "error", msg: "API Error: The response stopped arriving." });
  assert.deepEqual(s, { state: "error", agent: { kind: "error", text: "API Error: The response stopped arriving.", error: "" } });
});

test("a usage limit Claude Code waits out is stuck, and a cancelled one is an error", () => {
  const list = fixture("limit-cancelled");
  const waits = sessionState(list.slice(0, -1), { state: "error", msg: "You've hit your 5-hour limit · resets 4:10am (UTC)" });
  assert.equal(waits.state, "stuck");
  assert.equal(waits.agent.waits, true);
  const stopped = sessionState(list, { state: "error" });
  assert.equal(stopped.state, "error");
  assert.equal(stopped.agent.kind, "limit");
});

test("Try again and the answer after it end the error", () => {
  const list = fixture("529-then-try-again");
  assert.equal(sessionState(list, { state: "done" }).state, "answered");
  assert.equal(sessionState(list, { state: "done" }).text, "Back again.");
});

const screenOf = (name) => readFileSync(new URL(`./fixtures/ask-screens/${name}.txt`, import.meta.url), "utf8");

test("askScreen reads a one part question's header, question and options with their descriptions and keys", () => {
  const a = askScreen(screenOf("recommended"));
  assert.equal(a.several, false);
  assert.equal(a.header, "Store");
  assert.deepEqual(a.parts, []);
  assert.equal(a.question, "Which store should the quota API use?");
  assert.deepEqual(a.options, [
    { label: "Redis (Recommended)", description: "Shared across pods", key: "1", chosen: false },
    { label: "Memory", description: "One copy per pod", key: "2", chosen: false },
    { label: "Postgres", description: "Slower, durable", key: "3", chosen: false },
  ]);
});

test("askScreen reads each part of a question with 3 parts, which have answers and the part on the screen", () => {
  const first = askScreen(screenOf("parts-1"));
  assert.equal(first.several, false);
  assert.deepEqual(first.parts.map((p) => [p.header, p.answered]), [["Store", false], ["Limit", false], ["Tests", false]]);
  assert.equal(first.current, 0);
  assert.equal(first.submit, false);
  assert.deepEqual(first.options.map((o) => o.label), ["Redis (Recommended)", "Memory"]);
  const second = askScreen(screenOf("parts-2"));
  assert.equal(second.current, 1);
  assert.equal(second.question, "Which limit (per key) comes first?");
  assert.deepEqual(second.options.map((o) => [o.key, o.label]), [["1", "Burst"], ["2", "Daily"], ["3", "Both"]]);
  assert.deepEqual(second.parts.map((p) => p.answered), [true, false, false]);
  const third = askScreen(screenOf("parts-3"));
  assert.equal(third.current, 2);
  assert.equal(third.options[0].label, "test/limits.test.js (Recommended)");
});

test("askScreen reads the Submit tab's answers, and an answered part on the screen is not a part it can name", () => {
  const sub = askScreen(screenOf("parts-submit"));
  assert.equal(sub.submit, true);
  assert.equal(sub.current, 3);
  assert.equal(sub.question, "");
  assert.deepEqual(sub.options.map((o) => [o.key, o.label]), [["1", "Submit answers"], ["2", "Cancel"]]);
  assert.deepEqual(sub.parts.map((p) => p.answer), ["Redis (Recommended)", "Daily", "test/limits.test.js (Recommended)"]);
  const partial = askScreen(screenOf("parts-submit-partial"));
  assert.deepEqual(partial.parts.map((p) => [p.answered, p.answer]), [[true, "Memory"], [false, ""], [false, ""]]);
  const back = askScreen(screenOf("parts-back"));
  assert.equal(back.current, -1);
  assert.deepEqual(back.options.map((o) => o.chosen), [false, true]);
});

test("askScreen gives several for several picks, and for parts with no options on the screen", () => {
  assert.equal(askScreen("Ask · Store\n\nWhich stores?\n❯ 1. [ ] Redis\n  2. [ ] Memory\n\nenter to select · space to toggle · esc to cancel").several, true);
  assert.equal(askScreen("text cut\n↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel").several, true);
  assert.deepEqual(askScreen("").options, []);
});

const STATUS = JSON.parse(readFileSync(new URL("./fixtures/ask-screens/status.json", import.meta.url), "utf8"));

test("nodeAsk gives each part of a question with 3 parts, the part on the screen with its options, and an id per part", () => {
  const one = nodeAsk(STATUS["parts-1"], screenOf("parts-1"));
  assert.equal(one.state, "asks");
  assert.equal(one.several, false);
  assert.deepEqual(one.parts.map((p) => p.header), ["Store", "Limit", "Tests"]);
  assert.equal(one.current, 0);
  assert.equal(one.header, "Store");
  assert.equal(one.questions[0].options[0].description, "Shared across pods");
  assert.equal(answerKey(one, 1), "2");
  const two = nodeAsk(STATUS["parts-2"], screenOf("parts-2"));
  assert.equal(two.current, 1);
  assert.equal(two.text, "Which limit (per key) comes first?");
  assert.deepEqual(two.questions[0].options.map((o) => o.label), ["Burst", "Daily", "Both"]);
  assert.equal(answerKey(two, 2), "3");
  assert.notEqual(two.id, one.id, "an answer that moves to the next part changes the id");
  assert.equal(nodeAsk(STATUS["parts-2"], screenOf("parts-2")).id, two.id);
  const sub = nodeAsk(STATUS["parts-submit"], screenOf("parts-submit"));
  assert.equal(sub.submit, true);
  assert.equal(sub.current, 3);
  assert.equal(sub.header, "Submit");
  assert.deepEqual(sub.parts.map((p) => p.answer), ["Redis (Recommended)", "Daily", "test/limits.test.js (Recommended)"]);
  assert.equal(answerKey(sub, 0), "1", "Submit answers");
  assert.equal(answerKey(sub, 1), "2", "Cancel");
  assert.equal(answerKey(sub, 2), null);
});

test("a part on the screen that has an answer is part 1 when its question is the status text's", () => {
  const back = nodeAsk(STATUS["parts-1"], screenOf("parts-back"));
  assert.equal(back.current, 0);
  assert.equal(back.questions[0].options[1].chosen, true);
});

test("the pilot's question from the status text takes the screen's options, keys and parts", () => {
  const s = sessionState([user("add burst limits")], STATUS["parts-2"], screenOf("parts-2"));
  assert.equal(s.state, "asks");
  assert.equal(s.current, 1);
  assert.equal(s.questions[0].question, "Which limit (per key) comes first?");
  assert.equal(answerKey(s, 0), "1");
  const one = sessionState([user("pick a store")], STATUS.recommended, screenOf("recommended"));
  assert.deepEqual(one.parts, []);
  assert.equal(one.questions[0].header, "Store");
  assert.equal(one.questions[0].options[2].description, "Slower, durable");
});

test("answering marks the clicked part answered and moves to the next part, with no options while it reads", () => {
  const one = nodeAsk(STATUS["parts-1"], screenOf("parts-1"));
  const a = answering(one, 0);
  assert.equal(a.reading, true);
  assert.equal(a.current, 1);
  assert.equal(a.header, "Limit");
  assert.equal(a.submit, false);
  assert.deepEqual(a.parts.map((p) => [p.answered, p.answer]), [[true, "Redis (Recommended)"], [false, ""], [false, ""]]);
  assert.deepEqual(a.questions[0].options, []);
  assert.equal(answerKey(a, 0), null, "no option to press while it reads");
  assert.deepEqual(a.answered, { part: 0, header: "Store", label: "Redis (Recommended)" });
  assert.equal(a.was, one.id);
  assert.equal(a.id, `${one.id}\nreading`);
  assert.equal(a.dialog, one.dialog);
  const three = nodeAsk(STATUS["parts-3"], screenOf("parts-3"));
  const last = answering(three, 1);
  assert.equal(last.current, 3, "the last part moves to Submit");
  assert.equal(last.header, "Submit");
  assert.equal(last.parts[2].answer, "A new file");
  assert.equal(answering(nodeAsk(STATUS["parts-submit"], screenOf("parts-submit")), 0), null, "Submit keeps the old way");
  assert.equal(answering(nodeAsk(STATUS.recommended, screenOf("recommended")), 0), null, "one part keeps the old way");
  assert.equal(answering(one, 5), null);
  const pilot = sessionState([user("pick")], STATUS["parts-2"], screenOf("parts-2"));
  assert.equal(answering(pilot, 2).current, 2);
});

test("sameDialogRead drops a read with no tab row or with the part just answered, and takes the next part", () => {
  const one = nodeAsk(STATUS["parts-1"], screenOf("parts-1"));
  const a = answering(one, 0);
  assert.equal(sameDialogRead(a, nodeAsk(STATUS["parts-1"], screenOf("parts-1"))), true, "the old part");
  assert.equal(sameDialogRead(a, nodeAsk(STATUS["parts-1"], "")), true, "no tab row: part 1 from the status text");
  assert.equal(sameDialogRead(a, nodeAsk(STATUS["parts-2"], screenOf("parts-2"))), false, "the next part");
  const b = answering(nodeAsk(STATUS["parts-2"], screenOf("parts-2")), 1);
  assert.equal(sameDialogRead(b, nodeAsk(STATUS["parts-2"], screenOf("parts-2"))), true);
  assert.equal(sameDialogRead(b, nodeAsk(STATUS["parts-3"], screenOf("parts-3"))), false);
  const c = answering(nodeAsk(STATUS["parts-3"], screenOf("parts-3")), 0);
  assert.equal(sameDialogRead(c, nodeAsk(STATUS["parts-3"], screenOf("parts-3"))), true);
  assert.equal(sameDialogRead(c, nodeAsk(STATUS["parts-submit"], screenOf("parts-submit"))), false, "the Submit tab");
  const other = nodeAsk({ ...STATUS["parts-1"], msg: "answer: Which port? (8080 · 9090)" }, "");
  assert.equal(sameDialogRead(a, other), false, "another question");
  assert.equal(sameDialogRead(a, null), false);
  assert.equal(sameDialogRead(a, { state: "waits", questions: [], id: "waits\nx" }), false);
  assert.equal(sameDialogRead(one, nodeAsk(STATUS["parts-1"], "")), false, "only while it reads");
  const p = answering(sessionState([user("pick")], STATUS["parts-1"], screenOf("parts-1")), 0);
  assert.equal(sameDialogRead(p, sessionState([user("pick")], STATUS["parts-1"], "")), true, "the pilot's read with no tab row");
  assert.equal(sameDialogRead(p, sessionState([user("pick")], STATUS["parts-2"], screenOf("parts-2"))), false);
});

test("with no screen, a question from the status text keeps the status text's options and one id", () => {
  const a = nodeAsk(STATUS.recommended);
  assert.deepEqual(a.parts, []);
  assert.equal(a.id, `asks\n${STATUS.recommended.msg}`);
  assert.equal(answerKey(a, 2), "3");
});

test("asksSomething: a question mark or words such as Should I in the last paragraph ask something; a done message does not", async () => {
  const { asksSomething } = await import("../mods/agent-flows/sessionstate.js");
  assert.equal(asksSomething("I added the limiter.\n\nShould the daily limit reset at midnight UTC?"), true);
  assert.equal(asksSomething("Done. Want me to push the branch"), true);
  assert.equal(asksSomething("The tests pass. Let me know if the 429 body should change."), true);
  assert.equal(asksSomething("Is the limit per key?\n\nDone. npm test passes and the branch is pushed."), false, "only the last paragraph counts");
  assert.equal(asksSomething("Done. The docs are at https://acme.example/api?v=2."), false, "a ? in a link is no question");
  assert.equal(asksSomething("Done. I ran `ls ?.json` to check."), false, "a ? in code is no question");
  assert.equal(asksSomething(""), false);
});

