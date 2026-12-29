import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { host, reset } from "herdr";
import { adapterOf } from "../mods/agent-flows/runtimes.js";
import { newWork, runningWork } from "../mods/agent-flows/runtimes/background.js";
import { scanBackgroundGrowth } from "../mods/agent-flows/session.js";

const T0 = Date.parse("2026-12-20T10:00:00Z"), MIN = 60000;
const iso = (ms) => new Date(T0 + ms).toISOString();
const claude = adapterOf("claude"), agy = adapterOf("antigravity");
/** What runs `ms` after T0, from `list`; the transcript grew last at that time. */
const at = (adapter, list, ms, opts = {}) => adapter.backgroundWork(adapter.applyBackgroundEntries(newWork(), list), { now: T0 + ms, since: T0, grewAt: T0 + ms, ...opts });

const result = (ms, toolUseResult, extra = {}) => ({ type: "user", timestamp: iso(ms), message: { role: "user", content: [{ type: "tool_result", content: "ok" }] }, toolUseResult, ...extra });
const note = (id, status) => `<task-notification>\n<task-id>${id}</task-id>\n${status ? `<status>${status}</status>\n` : "<event>12 requests done</event>\n"}</task-notification>`;
const queued = (ms, id, status, operation = "enqueue") => ({ type: "queue-operation", operation, timestamp: iso(ms), content: note(id, status) });
const bash = (ms, id) => result(ms, { stdout: "", backgroundTaskId: id });

test("Claude Code: a background command runs until its notification, and 5 seconds more", () => {
  const list = [bash(1000, "b1")];
  assert.deepEqual(at(claude, list, 2000), { count: 1, label: "command" });
  for (const status of ["completed", "failed", "killed"]) {
    const ended = [...list, queued(10000, "b1", status)];
    assert.equal(at(claude, ended, 14000).count, 1);
    assert.equal(at(claude, ended, 15000).count, 0, status);
  }
  assert.equal(at(claude, [...list, { type: "user", timestamp: iso(10000), message: { role: "user", content: note("b1", "completed") } }], 15000).count, 0, "the notification as the turn's first entry");
  assert.equal(at(claude, [...list, queued(10000, "b1", "completed", "remove")], 15000).count, 1, "only an enqueue counts");
});

test("Claude Code: the words of a notification inside a tool's result end nothing", () => {
  const quoted = { type: "user", timestamp: iso(2000), message: { role: "user", content: [{ type: "tool_result", content: note("b1", "completed") }] } };
  assert.equal(at(claude, [bash(1000, "b1"), quoted], 60000).count, 1);
  assert.equal(at(claude, [{ ...bash(1000, "b1"), isSidechain: true }], 2000).count, 0, "a subagent's own command is not the agent's");
});

test("Claude Code: an async agent counts with its description, and TaskStop ends work at once", () => {
  const list = [result(1000, { isAsync: true, status: "async_launched", agentId: "a1", description: "Review the limiter" })];
  assert.deepEqual(at(claude, list, 2000), { count: 1, label: "Review the limiter" });
  assert.equal(at(claude, [...list, result(3000, { message: "Stopped", task_id: "a1", task_type: "local_agent" })], 3000).count, 0);
});

test("Claude Code: a monitor runs until its time limit, its events do not end it, and a persistent one does not count", () => {
  const list = [result(1000, { taskId: "m1", timeoutMs: 5 * MIN, persistent: false }), queued(20000, "m1", null), queued(40000, "m1", null)];
  assert.equal(at(claude, list, MIN).count, 1);
  assert.equal(at(claude, list, 5 * MIN + 7000).count, 0);
  assert.equal(at(claude, [...list, queued(MIN, "m1", "completed")], 2 * MIN).count, 0);
  assert.equal(at(claude, [result(1000, { taskId: "m1", timeoutMs: 0, persistent: true })], 2000).count, 0);
});

test("work of an earlier round does not count, and work with no end counts for 30 minutes with nothing new", () => {
  const list = [bash(1000, "b1"), bash(5000, "b2")];
  assert.equal(at(claude, list, 6000).count, 2);
  assert.equal(at(claude, list, 6000, { since: T0 + 5000 }).count, 1);
  assert.equal(at(claude, list, 40 * MIN).count, 2, "the transcript still grows");
  assert.equal(at(claude, list, 40 * MIN, { grewAt: T0 + 11 * MIN }).count, 2);
  assert.equal(at(claude, list, 41 * MIN, { grewAt: T0 + 11 * MIN }).count, 0);
});

const running = (ms, n, words, extra = {}) => ({ type: "GENERIC", status: "RUNNING", step_index: n, created_at: iso(ms), content: `Created At: x\nTool is running as a background task with task id: 1f-2c/task-${n}\nTask Description: ${words}\nTask logs are available`, ...extra });
const system = (ms, content) => ({ type: "SYSTEM_MESSAGE", source: "SYSTEM", created_at: iso(ms), content: `[Message] timestamp=x sender=1f-2c/task-7 priority=MESSAGE_PRIORITY_HIGH content=${content}` });
const calls = (ms, n, ...tool_calls) => ({ type: "PLANNER_RESPONSE", step_index: n, created_at: iso(ms), tool_calls });

test("Antigravity: a command runs until its system message, and a cancel or a kill ends it at once", () => {
  const list = [calls(500, 6, { name: "run_command", args: { CommandLine: "\"npm run load\"" } }), running(1000, 7, "npm run load")];
  assert.deepEqual(at(agy, list, 2000), { count: 1, label: "npm run load" });
  const done = [...list, system(3000, "Task id \"1f-2c/task-7\" finished with result:\nok")];
  assert.equal(at(agy, done, 4000).count, 1);
  assert.equal(at(agy, done, 8000).count, 0);
  assert.equal(at(agy, [...list, system(3000, "Task id \"1f-2c/task-7\" was canceled with result:\nx")], 3000).count, 0);
  assert.equal(at(agy, [...list, calls(3000, 9, { name: "manage_task", args: { Action: "\"kill\"", TaskId: "\"1f-2c/task-7\"" } })], 3000).count, 0);
  assert.equal(at(agy, [...list, system(3000, "[Notice] All your subagents and background tasks have been stopped due to server restart")], 3000).count, 0);
});

test("Antigravity: a daemon does not count, and a call beside it does", () => {
  const both = calls(500, 6, { name: "run_command", args: { CommandLine: "\"npm start\"", IsDaemon: "true" } }, { name: "run_command", args: { CommandLine: "\"npm run load\"" } });
  assert.deepEqual(at(agy, [both, running(1000, 7, "npm start"), running(1000, 8, "npm run load")], 2000), { count: 1, label: "npm run load" });
});

test("Antigravity: a timer runs until the message it sends, and at the latest when its time is over", () => {
  const list = [running(1000, 7, "Timer: 1m 30s, Prompt: Check the load test")];
  assert.equal(at(agy, list, MIN).count, 1);
  assert.equal(at(agy, list, 97000).count, 0);
  assert.equal(at(agy, [...list, system(30000, "Check the load test")], 36000).count, 0);
});

test("Codex and other runtimes record no background work", () => {
  for (const id of ["codex", "opencode", "pi"]) {
    const a = adapterOf(id);
    assert.equal(a.backgroundLines, null, id);
    assert.equal(a.backgroundWork(newWork(), { now: T0, since: 0 }), null, id);
  }
});

/** Runs `fn(path)` with an empty transcript on disk and the real shell behind Herdr's exec. */
async function onDisk(fn) {
  const dir = mkdtempSync(join(tmpdir(), "af-background-")), path = join(dir, "s1.jsonl");
  writeFileSync(path, "");
  reset();
  host.exec = (bin, args, { timeout } = {}) => new Promise((ok) => {
    execFile(bin, args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (e, stdout, stderr) => ok({ code: e ? (typeof e.code === "number" ? e.code : null) : 0, stdout, stderr }));
  });
  try {
    await fn(path);
  } finally {
    reset();
    rmSync(dir, { recursive: true });
  }
}
const lineOf = (e) => `${JSON.stringify(e)}\n`;
const filler = (kb) => lineOf({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "é".repeat(kb * 512) }] } });

test("the read of a transcript finds a start and an end with more than 64 KB between them, and more than 64 KB after", async () => {
  await onDisk(async (path) => {
    appendFileSync(path, lineOf(bash(1000, "b1")) + filler(100) + lineOf(queued(5000, "b1", "completed")) + filler(100));
    const got = await scanBackgroundGrowth({ path }, claude.backgroundLines);
    assert.equal(got.to, got.size);
    assert.equal(got.text.split("\n").length, 2);
    assert.equal(at(claude, claude.parseEntries(got.text), 60000).count, 0);
  });
});

test("a line that is half written in one read is read whole in the next", async () => {
  await onDisk(async (path) => {
    const end = lineOf(queued(5000, "b1", "completed")), first = lineOf(bash(1000, "b1")) + filler(1);
    appendFileSync(path, first + end.slice(0, 60));
    const one = await scanBackgroundGrowth({ path }, claude.backgroundLines);
    assert.equal(one.to, Buffer.byteLength(first));
    const state = claude.applyBackgroundEntries(newWork(), claude.parseEntries(one.text));
    assert.equal(runningWork(state, { now: T0 + 60000, since: T0, grewAt: T0 + 60000 }).count, 1);
    appendFileSync(path, end.slice(60));
    const two = await scanBackgroundGrowth({ path, from: one.to }, claude.backgroundLines);
    assert.equal(two.again, false);
    claude.applyBackgroundEntries(state, claude.parseEntries(two.text));
    assert.equal(runningWork(state, { now: T0 + 60000, since: T0, grewAt: T0 + 60000 }).count, 0);
    const three = await scanBackgroundGrowth({ path, from: two.to }, claude.backgroundLines);
    assert.deepEqual([three.text, three.to], ["", two.to], "nothing new");
  });
});

test("a read in parts goes on where the last part ended, and a shorter file is read again from its start", async () => {
  await onDisk(async (path) => {
    appendFileSync(path, lineOf(bash(1000, "b1")) + filler(4) + lineOf(bash(2000, "b2")));
    const one = await scanBackgroundGrowth({ path, most: 1000 }, claude.backgroundLines);
    assert.match(one.text, /"b1"/);
    assert.doesNotMatch(one.text, /"b2"/);
    const two = await scanBackgroundGrowth({ path, from: one.to }, claude.backgroundLines);
    assert.match(two.text, /"b2"/);
    truncateSync(path, 0);
    appendFileSync(path, lineOf(bash(1000, "b3")));
    const three = await scanBackgroundGrowth({ path, from: two.to }, claude.backgroundLines);
    assert.equal(three.again, true);
    assert.match(three.text, /"b3"/);
  });
});

test("lines of other types that quote the words are left out", async () => {
  await onDisk(async (path) => {
    appendFileSync(path, lineOf({ type: "api-request-blob", body: { backgroundTaskId: "b9", text: note("b1", "completed") } }) + lineOf({ type: "assistant", x: { backgroundTaskId: "b8" } }) + lineOf(bash(1000, "b1")));
    const got = await scanBackgroundGrowth({ path }, claude.backgroundLines);
    assert.equal(got.text.split("\n").length, 1);
    assert.match(got.text, /"b1"/);
  });
});

test("a transcript that cannot be opened gives null, from its start and from a later byte", { skip: process.getuid?.() === 0 }, async () => {
  await onDisk(async (path) => {
    appendFileSync(path, lineOf(bash(1000, "b1")) + filler(1));
    const { to } = await scanBackgroundGrowth({ path }, claude.backgroundLines);
    chmodSync(path, 0);
    assert.equal(await scanBackgroundGrowth({ path }, claude.backgroundLines), null);
    assert.equal(await scanBackgroundGrowth({ path, from: to }, claude.backgroundLines), null);
    chmodSync(path, 0o600);
    assert.equal((await scanBackgroundGrowth({ path }, claude.backgroundLines)).to, to);
  });
});

test("a read that fails after the file opened, and a move to a later byte that fails, give null", async () => {
  await onDisk(async (path) => {
    const folder = `${path}.folder`;
    mkdirSync(folder);
    assert.equal(await scanBackgroundGrowth({ path: folder }, claude.backgroundLines), null, "head cannot read a folder");
    appendFileSync(path, lineOf(bash(1000, "b1")) + lineOf(bash(2000, "b2")));
    const exec = host.exec;
    host.exec = (bin, [flag, script, ...rest], opts) => {
      assert.match(script, /\/bin\/dd /);
      return exec(bin, [flag, script.replace("/bin/dd ", "/usr/bin/false "), ...rest], opts);
    };
    assert.equal(await scanBackgroundGrowth({ path, from: 10 }, claude.backgroundLines), null);
    assert.ok(await scanBackgroundGrowth({ path }, claude.backgroundLines), "a read from the start does not move");
  });
});

test("a file that is not there, a read that is cut and one that fails give null", async () => {
  await onDisk(async (path) => {
    assert.equal(await scanBackgroundGrowth({ path: `${path}.none` }, claude.backgroundLines), null);
    for (const out of [{ code: 0, stdout: "" }, { code: 0, stdout: "120 1000 0\n0:{\"type\":\"user\"}\n" }, { code: null, stdout: "120 1000 0\n120:\u0001AFEND\n" }]) {
      host.exec = async () => ({ stderr: "", ...out });
      assert.equal(await scanBackgroundGrowth({ path }, claude.backgroundLines), null);
    }
    host.exec = async () => { throw new Error("timeout"); };
    assert.equal(await scanBackgroundGrowth({ path }, claude.backgroundLines), null);
  });
});
