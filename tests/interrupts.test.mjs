// The rules that tell an Esc from any other end of a turn, on transcripts recorded in a sandbox (fixtures/interrupts).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { adapterOf } from "../mods/agent-flows/runtimes.js";
import { typed } from "../mods/agent-flows/sessionstate.js";

const dir = new URL("./fixtures/interrupts/", import.meta.url);
const read = (name) => readFileSync(new URL(name, dir), "utf8");
const status = JSON.parse(read("status.json"));
const list = (name) => adapterOf(name.split("-")[0]).parseEntries(read(`${name}.jsonl`));
const slim = (name, l) => l.map((e) => adapterOf(name.split("-")[0]).slimEntry(e));
/** Runs `check(entries, how)` for the full entries and for the slim ones that the runner keeps. */
const both = (name, l, check) => { check(l, `${name}, full`); check(slim(name, l), `${name}, slim`); };
const isStop = (e) => typed(e) === false && /^\[Request interrupted/.test(e?.message?.content?.[0]?.text ?? "") || e?.payload?.type === "turn_aborted" || e?.status === "CANCELED";
const isInput = (e) => typed(e) || e?.type === "USER_INPUT" || (e?.payload?.type === "message" && e.payload.role === "user") || e?.payload?.type === "task_started";
const upTo = (l) => l.slice(0, l.findLastIndex(isStop) + 1);
const ESC = ["claude-text", "claude-tool", "claude-permission", "claude-background", "claude-subagent", "codex-text", "codex-tool", "codex-background", "codex-subagent", "antigravity-text", "antigravity-tool", "antigravity-background", "antigravity-subagent"];

test("Esc gives a stop with an id and a time, in full and slim entries, with the status Herdr had then", () => {
  for (const name of ESC) {
    const a = adapterOf(name.split("-")[0]), l = upTo(list(name)), ids = [];
    both(name, l, (es, how) => {
      for (const s of status[name].filter((x) => x.when.startsWith("after"))) {
        const live = a.sessionState(es, { state: s.state });
        assert.equal(live.state, "stopped", `${how} at ${s.state}`);
        assert.ok(live.id && Number.isFinite(live.at), how);
        ids.push(`${live.id} ${live.at}`);
      }
      const { id, at } = a.interrupt(es, { state: "idle" });
      ids.push(`${id} ${at}`);
    });
    assert.equal(new Set(ids).size, 1, `${name}: the same id in each read`);
  }
});

test("before Esc the turn works, also with an open tool call", () => {
  for (const name of ESC) {
    const a = adapterOf(name.split("-")[0]), l = list(name);
    both(name, l.slice(0, l.findIndex(isStop)), (es, how) => {
      assert.equal(a.interrupt(es, { state: "working" }), null, how);
      assert.equal(a.sessionState(es, { state: "working" }).state, "working", how);
    });
  }
});

test("a stop overrides an old working status and an open tool call", () => {
  for (const name of ESC.filter((n) => n !== "antigravity-tool")) {
    const a = adapterOf(name.split("-")[0]), l = upTo(list(name)).filter((e) => !JSON.stringify(e).includes("tool_result") && !/_output$/.test(e.payload?.type ?? ""));
    both(name, l, (es, how) => {
      assert.equal(a.sessionState(es, { state: "working" }).state, "stopped", how);
      assert.equal(a.agentState({ status: { state: "working" }, entries: es, quietFor: 0 }), null, how);
      assert.equal(a.transcriptSignals(es).last, "", `${how}: no tool runs`);
    });
  }
});

test("a canceled Antigravity tool counts only while Herdr does not say working, and not once the turn goes on", () => {
  const a = adapterOf("antigravity"), l = list("antigravity-tool");
  both("antigravity-tool", l, (es, how) => {
    assert.equal(a.interrupt(es, { state: "working" }), null, how);
    assert.equal(a.sessionState(es, { state: "working" }).state, "working", how);
    assert.ok(a.interrupt(es, { state: "idle" }), how);
    const more = [...es, { type: "PLANNER_RESPONSE", source: "MODEL", status: "DONE", created_at: "2026-12-29T12:53:30Z", content: "The other tool passed." }];
    assert.equal(a.sessionState(more, { state: "done" }).text, "The other tool passed.", how);
    const other = [...es, { type: "GENERIC", source: "MODEL", status: "DONE", created_at: "2026-12-29T12:53:18Z" }];
    assert.ok(a.interrupt(other, { state: "idle" }), `${how}: a second tool of the same step ended by itself`);
  });
});

test("a new message, and work that starts a new turn, clear the stop", () => {
  for (const name of ["claude-text", "claude-tool", "claude-background", "codex-text", "antigravity-text"]) {
    const a = adapterOf(name.split("-")[0]);
    both(name, list(name), (es, how) => {
      assert.equal(a.interrupt(es, { state: "idle" }), null, how);
      const at = es.findLastIndex(isStop), input = es.findIndex((e, i) => i > at && isInput(e));
      assert.ok(input > at, how);
      assert.equal(a.sessionState(es.slice(0, input), { state: "working" }).state, "stopped", `${how}: right before the new input`);
      assert.equal(a.sessionState(es.slice(0, input + 1), { state: "working" }).state, "working", `${how}: right after it`);
    });
  }
  assert.equal(adapterOf("claude").sessionState(list("claude-text"), { state: "done" }).text, "The quota test passes.");
  assert.equal(adapterOf("codex").sessionState(list("codex-text"), { state: "done" }).text, "The quota test passes.");
  assert.equal(adapterOf("antigravity").sessionState(list("antigravity-text"), { state: "done" }).text, "Resumed.");
});

test("a turn that ends by itself, and Esc before the first output, are no stop", () => {
  for (const name of ["claude-normal", "claude-normal-subagent", "claude-no-output", "codex-normal", "codex-normal-subagent", "antigravity-normal"]) {
    const a = adapterOf(name.split("-")[0]);
    both(name, list(name), (es, how) => assert.equal(a.interrupt(es, { state: "idle" }), null, how));
  }
  assert.equal(adapterOf("claude").sessionState(list("claude-no-output").slice(0, 2), { state: "idle" }).state, "idle");
});

test("the rollout of a Codex subagent starts with its parent's stop, which is not its own", () => {
  both("codex-subagent-child", list("codex-subagent-child"), (es, how) => assert.equal(adapterOf("codex").interrupt(es), null, how));
});

test("only Claude Code's own entry is a mark: no quote, no string message, no second block, no subagent", () => {
  const a = adapterOf("claude"), mark = "[Request interrupted by user]", ask = { type: "user", message: { content: "Run the quota tests." }, timestamp: "2026-12-29T10:00:00.000Z" };
  const user = (content, more = {}) => ({ type: "user", uuid: "u1", timestamp: "2026-12-29T10:00:05.000Z", message: { content }, ...more });
  const no = [user(mark), user([{ type: "text", text: `What is "${mark}"?` }]), user([{ type: "text", text: `${mark} ` }]), user([{ type: "text", text: mark }, { type: "text", text: "and more" }]),
    user([{ type: "text", text: mark }], { isSidechain: true }), user([{ type: "tool_result", tool_use_id: "t", content: mark }]), { type: "assistant", message: { content: [{ type: "text", text: mark }] } }];
  for (const e of no) both("claude", [ask, e], (es, how) => assert.equal(a.interrupt(es), null, `${how}: ${JSON.stringify(e)}`));
  for (const text of [mark, "[Request interrupted by user for tool use]"]) both("claude", [ask, user([{ type: "text", text }])], (es, how) => {
    assert.deepEqual(a.interrupt(es), { id: "u1", at: Date.parse("2026-12-29T10:00:05.000Z") }, how);
    assert.equal(typed(es[1]), false, how);
    const after = [...es, { type: "assistant", isSidechain: true, message: { content: [{ type: "text", text: "A subagent goes on." }] } }];
    assert.ok(a.interrupt(slim("claude", after)), `${how}: a subagent's entry clears nothing`);
  });
  const slimmed = a.slimEntry(user([{ type: "text", text: mark }], { interruptedMessageId: "msg_1", isSidechain: false }));
  assert.deepEqual([slimmed.uuid, slimmed.timestamp, slimmed.interruptedMessageId, slimmed.message.content[0].text], ["u1", "2026-12-29T10:00:05.000Z", "msg_1", mark]);
});

test("the mark is not in the history for another agent", () => {
  assert.doesNotMatch(adapterOf("claude").cleanTranscript(list("claude-text")), /interrupted/i);
  assert.doesNotMatch(adapterOf("codex").cleanTranscript(list("codex-text")), /interrupted/i);
});

test("a Codex turn that ended for another reason is no stop, and its reason is no API error", () => {
  const a = adapterOf("codex"), l = upTo(list("codex-text")).map((e) => (e.payload.type === "turn_aborted" ? { ...e, payload: { ...e.payload, reason: "replaced" } } : e));
  both("codex", l, (es, how) => {
    assert.equal(a.interrupt(es), null, how);
    assert.equal(a.transcriptSignals(es).error, null, how);
  });
});

test("an error before Esc is over; an error after it is an error", () => {
  const e = (error, at) => ({ type: "assistant", isApiErrorMessage: true, error: "server_error", timestamp: at, message: { content: [{ type: "text", text: error }] } });
  const l = upTo(list("claude-text"));
  both("claude", [...l.slice(0, -1), e("API Error: 529 Overloaded", "2026-12-29T12:44:56.000Z"), l.at(-1)], (es, how) => assert.equal(adapterOf("claude").sessionState(es, { state: "idle" }).state, "stopped", how));
  both("claude", [...l, e("API Error: 529 Overloaded", "2026-12-29T12:45:56.000Z")], (es, how) => assert.equal(adapterOf("claude").sessionState(es, { state: "idle" }).state, "error", how));
  const x = upTo(list("codex-text")), stream = { type: "event_msg", timestamp: "2026-12-29T12:46:30.000Z", payload: { type: "stream_error", message: "stream closed" } };
  both("codex", [...x.slice(0, -1), stream, x.at(-1)], (es, how) => assert.equal(adapterOf("codex").sessionState(es, { state: "idle" }).state, "stopped", how));
});

test("a question or a permission that Herdr shows now comes before an old stop", () => {
  const l = upTo(list("claude-subagent"));
  assert.equal(adapterOf("claude").sessionState(l, { state: "blocked", kind: "question", msg: "answer: Which store? (Redis · Memory)" }).state, "asks");
  assert.equal(adapterOf("claude").sessionState(l, { state: "blocked", msg: "Permission for Bash" }).state, "waits");
});

test("the text of a canceled Antigravity step is no answer; the text before a stop is kept", () => {
  both("antigravity-text", upTo(list("antigravity-text")), (es, how) => assert.equal(adapterOf("antigravity").sessionState(es, { state: "idle" }).text, "", how));
  assert.match(adapterOf("claude").sessionState(upTo(list("claude-text")), { state: "idle" }).text, /^Checking the acme-api quota tests/);
});

test("the screen after Esc changes nothing, and its text alone is no stop", () => {
  for (const id of ["claude", "codex", "antigravity"]) for (const how of ["text", "background", "subagent"]) {
    const a = adapterOf(id), screen = read(`${id}-${how}.txt`), name = `${id}-${how}`, l = list(name);
    both(name, upTo(l), (es, w) => assert.equal(a.sessionState(es, { state: "idle" }, screen).state, "stopped", w));
    both(name, l.slice(0, l.findIndex(isStop)), (es, w) => assert.notEqual(a.sessionState(es, { state: "idle" }, screen).state, "stopped", `${w}, before Esc`));
    assert.notEqual(a.sessionState([], { state: "idle" }, screen).state, "stopped", `${name}: no transcript`);
  }
});
