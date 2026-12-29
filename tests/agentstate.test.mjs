import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { agentState, isStop, resetsOf, retryOf, shortError, transcriptSignals } from "../mods/agent-flows/agentstate.js";
import { entries } from "../mods/agent-flows/sessionstate.js";

const dir = new URL("./fixtures/agent-states/", import.meta.url);
const screen = (name) => readFileSync(new URL(`screens/${name}.txt`, dir), "utf8");
const transcript = (name) => entries(readFileSync(new URL(`transcripts/${name}.jsonl`, dir), "utf8"));
const herdr = JSON.parse(readFileSync(new URL("herdr-status.json", dir), "utf8")).get;

/** The transcript lines up to (not with) the first entry that `stop` matches: the state at that moment. */
const until = (list, stop) => list.slice(0, list.findIndex(stop));
const user = (text) => ({ type: "user", message: { role: "user", content: text } });
const apiError = (text, error = "server_error", apiErrorStatus = 529) => ({ type: "assistant", isApiErrorMessage: true, error, apiErrorStatus, message: { role: "assistant", model: "<synthetic>", content: [{ type: "text", text }] } });
const note = (content) => ({ type: "system", subtype: "informational", content });

test("a 529 retry reads its try, its most tries and its wait from the screen", () => {
  const list = until(transcript("529-then-try-again"), (e) => e.isApiErrorMessage);
  const s = agentState({ status: herdr.retry, screen: screen("retry-529"), entries: list });
  assert.deepEqual(s, { kind: "retrying", attempt: 7, max: 10, wait: 32, text: "529 Overloaded" });
});

test("the retry lines of a 500 and a plain 429 read the same way", () => {
  assert.deepEqual(retryOf(screen("retry-500")), { kind: "retrying", attempt: 3, max: 3, wait: 1, text: "500 Internal server error" });
  assert.deepEqual(retryOf(screen("retry-429")), { kind: "retrying", attempt: 2, max: 3, wait: 20, text: "API error" });
});

test("with no screen, 2 or more requests since the last message are a retry", () => {
  const list = until(transcript("529-then-try-again"), (e) => e.isApiErrorMessage);
  const s = agentState({ status: "working", entries: list });
  assert.equal(s.kind, "retrying");
  assert.equal(s.attempt, 10);
  assert.equal(s.max, null);
  const first = list.slice(0, 2);
  assert.equal(agentState({ status: "working", entries: first }), null, "one request in flight is no retry");
});

test("each stop on an API error reads as error, with Herdr's status and the transcript", () => {
  for (const [name, file, error] of [["stopped-529", "529-then-try-again", "server_error"], ["stopped-500", "500", "server_error"], ["stopped-429", "429", "rate_limit"], ["stopped-close", "close", "unknown"]]) {
    let list = transcript(file);
    if (file === "529-then-try-again") list = list.slice(0, list.findIndex((e) => e.isApiErrorMessage) + 1);
    const s = agentState({ status: herdr[name], screen: screen(name), entries: list });
    assert.equal(s.kind, "error", name);
    assert.equal(s.error, error, name);
    assert.equal(s.text, herdr[name].msg, `${name}: the transcript's text is Herdr's msg`);
    assert.ok(isStop(s));
  }
});

test("a plain 429 is an API error, not a usage limit", () => {
  const s = agentState({ status: herdr["stopped-429"], entries: transcript("429") });
  assert.equal(s.kind, "error");
  assert.equal(shortError(s.text), "Server is temporarily limiting requests (not your usage limit)");
});

test("a usage limit that Claude Code waits out is a limit that waits, not a stop", () => {
  const list = until(transcript("limit-cancelled"), (e) => /cancelled/.test(String(e.content ?? "")));
  const s = agentState({ status: herdr["limit-waits"], screen: screen("limit-waits"), entries: list });
  assert.deepEqual(s, { kind: "limit", resets: "4:10am", waits: true, text: "You've hit your 5-hour limit · resets 4:10am (UTC)" });
  assert.equal(isStop(s), false);
  assert.equal(agentState({ status: herdr["limit-waits"], screen: screen("limit-waits") }).waits, true, "the screen alone says it waits");
});

test("a usage limit whose automatic continue was cancelled is a stop", () => {
  const s = agentState({ status: herdr["limit-cancelled"], screen: screen("limit-cancelled"), entries: transcript("limit-cancelled") });
  assert.equal(s.kind, "limit");
  assert.equal(s.waits, false);
  assert.equal(s.resets, "4:10am");
  assert.match(s.text, /Automatic continue cancelled$/);
  assert.ok(isStop(s));
  const screenOnly = agentState({ status: herdr["limit-cancelled"], screen: screen("limit-cancelled") });
  assert.equal(screenOnly.waits, false);
});

test("the limit texts found in saved transcripts read their reset time", () => {
  assert.equal(resetsOf("You've hit your 5-hour limit · resets 9:20am (UTC)"), "9:20am");
  assert.equal(resetsOf("You've hit your weekly limit · resets Dec 3 at 5pm (UTC)"), "Dec 3 at 5pm");
  const limit = agentState({ status: "idle", entries: [user("go"), apiError("You've hit your weekly limit · resets Dec 3 at 5pm (UTC)", "rate_limit", 429)] });
  assert.deepEqual(limit, { kind: "limit", resets: "Dec 3 at 5pm", waits: false, text: "You've hit your weekly limit · resets Dec 3 at 5pm (UTC)" });
  const stopped = agentState({ status: "error", entries: [user("go"), apiError("You've hit your 5-hour limit · resets 9:20am (UTC)", "rate_limit", 429), note("Usage limit reached · set to continue automatically at 9:20am"), note("Automatic continue stopped · the usage limit now resets more than 24 hours out, so this task will not resume on its own (/rate-limit-options to wait anyway)")] });
  assert.equal(stopped.waits, false);
  assert.match(stopped.text, /Automatic continue stopped$/);
});

test("the other API error texts found in saved transcripts read as errors", () => {
  for (const [text, error] of [["API Error: Connection lost mid-response. The response above may be incomplete.", "server_error"], ["API Error: Can't reach the API server, check your internet or DNS (ENOTFOUND)", "server_error"], ["Not logged in · Please run /login", "authentication_failed"]]) {
    const s = agentState({ status: "error", entries: [user("go"), apiError(text, error, null)] });
    assert.deepEqual(s, { kind: "error", text, error });
  }
  assert.equal(shortError("API Error: Connection lost mid-response. The response above may be incomplete."), "Connection lost mid-response");
});

test("a message after the error, such as Try again, clears it, and the answer after it is no state", () => {
  const list = transcript("529-then-try-again");
  const sent = list.slice(0, list.findIndex((e) => e.message?.content === "Try again: the last API call failed. Carry on with this round.") + 1);
  assert.equal(agentState({ status: "working", entries: sent }), null);
  assert.equal(agentState({ status: herdr["after-try-again"], screen: screen("after-try-again"), entries: list }), null);
});

test("only Herdr's error state, for a runtime with no transcript, is a stop with Herdr's msg", () => {
  assert.deepEqual(agentState({ status: { state: "error", msg: "stream disconnected before completion" } }), { kind: "error", text: "stream disconnected before completion", error: "" });
  assert.deepEqual(agentState({ status: { state: "error" } }), { kind: "error", text: "API error", error: "" });
});

test("a working agent with no new output for 10 minutes is quiet, with the tool it runs", () => {
  const run = { type: "assistant", message: { content: [{ type: "tool_use", id: "b1", name: "Bash", input: { command: "npm test" } }] } };
  assert.deepEqual(agentState({ status: "working", entries: [user("go"), run], quietFor: 14 * 60000 }), { kind: "quiet", minutes: 14, last: "Bash: npm test" });
  assert.equal(agentState({ status: "working", entries: [user("go"), run], quietFor: 9 * 60000 }), null);
  assert.equal(agentState({ status: "done", quietFor: 30 * 60000 }), null, "an agent at rest is not quiet");
});

test("a retry line in the screen's history, above the bottom, does not count", () => {
  const old = `✻ 529 Overloaded · retrying in 4s · attempt 2/10\n${"line\n".repeat(20)}❯ \n`;
  assert.equal(retryOf(old), null);
});

test("transcriptSignals counts only the main thread's requests", () => {
  const side = { type: "api-request", querySource: "agent:builtin:general-purpose" };
  const main = { type: "api-request", querySource: "repl_main_thread" };
  assert.equal(transcriptSignals([user("go"), main, side, side]).tries, 1);
  assert.equal(transcriptSignals([user("go"), main, main]).tries, 2);
});
