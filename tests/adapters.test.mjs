import { test } from "node:test";
import assert from "node:assert/strict";
import { RUNTIMES, adapterOf, agentArgv, badgeOf, pilotRuntimeArgv, startArgv } from "../mods/agent-flows/runtimes.js";
import { agyToolWords, antigravityAdapter, cleanAntigravityTranscript, conversationIdFromPath, unwrapUserRequest } from "../mods/agent-flows/runtimes/antigravity.js";
import { cleanCodexTranscript, codexAdapter, codexSessionIdFromPath, codexToolWords, extractCodexSessionId } from "../mods/agent-flows/runtimes/codex.js";
import { cleanTranscript } from "../mods/agent-flows/handoff.js";
import { sessionsOf } from "../mods/agent-flows/session.js";

test("each registered runtime exposes a full adapter contract and badge", () => {
  for (const r of RUNTIMES) {
    assert.ok(r.id && r.name && r.bin && r.badge, `${r.id} has metadata`);
    assert.equal(typeof r.agentExtraArgs, "function");
    assert.equal(typeof r.pilotExtraArgs, "function");
    assert.equal(typeof r.findTranscript, "function");
    assert.equal(typeof r.parseEntries, "function");
    assert.equal(typeof r.sessionState, "function");
    assert.equal(typeof r.agentState, "function");
    assert.equal(typeof r.cleanTranscript, "function");
  }
  assert.equal(badgeOf("claude"), "CC");
  assert.equal(badgeOf("antigravity"), "AG");
  assert.equal(badgeOf("codex"), "CX");
  assert.equal(adapterOf("agy").id, "antigravity");
});

test("antigravity adapter builds agent and pilot command lines and extracts conversation IDs", () => {
  assert.deepEqual(
    agentArgv({ runtime: "antigravity", model: "gemini-4-neon", effort: "high", permission: "auto" }, null, { handoff: "/m/handoff.mjs" }),
    ["agy", "--model", "gemini-4-neon", "--effort", "high", "--mode", "auto", "-i"],
  );
  assert.deepEqual(
    pilotRuntimeArgv({ runtime: "antigravity", model: "gemini-4-neon", effort: "high" }, { dataDir: "/d/agent-flows" }),
    ["agy", "--model", "gemini-4-neon", "--effort", "high", "--mode", "auto", "--add-dir", "/d/agent-flows"],
  );
  assert.equal(antigravityAdapter.extractSessionId(["agy", "--resume", "conv-123"]), "conv-123");
  assert.equal(antigravityAdapter.extractSessionId(["agy", "--conversation=conv-456"]), "conv-456");
  assert.equal(conversationIdFromPath("/u/.gemini/antigravity-cli/brain/conv-789/.system_generated/logs/transcript.jsonl"), "conv-789");
});

test("antigravity transcript parser handles user requests, tool calls, answers, errors, and handoff cleaning", () => {
  const raw = [
    JSON.stringify({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: "2026-12-21T12:00:00Z", content: "<USER_REQUEST>\nFix the rate limiter\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nlocal\n</ADDITIONAL_METADATA>" }),
    JSON.stringify({ step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: "2026-12-21T12:00:02Z", tool_calls: [{ name: "run_command", args: { CommandLine: '"npm test"', toolSummary: '"Run unit tests"' } }] }),
    JSON.stringify({ step_index: 2, source: "MODEL", type: "GENERIC", status: "DONE", exit_code: 0, created_at: "2026-12-21T12:00:05Z", content: "all pass" }),
    JSON.stringify({ step_index: 3, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: "2026-12-21T12:00:08Z", content: "Fixed the limiter and all tests pass." }),
  ].join("\n");
  assert.equal(unwrapUserRequest("<USER_REQUEST>\nHello\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>"), "Hello");
  assert.equal(agyToolWords({ name: "default_api:read_file", args: { Path: '"/a/b.js"' } }), "read_file: /a/b.js");

  const parsed = antigravityAdapter.parseEntries(raw).map((e) => antigravityAdapter.slimEntry(e));
  assert.equal(antigravityAdapter.sessionState(parsed, { state: "done" }).state, "answered");
  assert.equal(antigravityAdapter.sessionState(parsed, { state: "done" }).text, "Fixed the limiter and all tests pass.");

  const cleaned = cleanAntigravityTranscript(parsed);
  assert.match(cleaned, /User: Fix the rate limiter/);
  assert.match(cleaned, /Tool: run_command: Run unit tests/);
  assert.match(cleaned, /Assistant: Fixed the limiter and all tests pass\./);
  assert.equal(cleanTranscript(parsed, 16000, "antigravity"), cleaned);
});

test("antigravity adapter detects folder trust prompts, quota limits, and API errors", () => {
  const trust = antigravityAdapter.sessionState([], { state: "blocked", msg: "" }, "Accessing workspace:\nDo you trust the contents of this project?\n> Yes, I trust this folder");
  assert.equal(trust.state, "waits");
  assert.match(trust.text, /Trust workspace folder/);

  const quota = antigravityAdapter.agentState({ status: { state: "error", msg: "Quota exhausted · resets 5pm" } });
  assert.equal(quota.kind, "limit");
  assert.equal(quota.resets, "5pm");

  const errEntries = [{ type: "PLANNER_RESPONSE", status: "ERROR", error: "503 Service Unavailable" }];
  const errState = antigravityAdapter.agentState({ status: { state: "done" }, entries: errEntries });
  assert.equal(errState.kind, "error");
  assert.match(errState.text, /503/);
});

test("sessionsOf preserves per-runtime session ids and migrates legacy claude field", () => {
  assert.deepEqual(
    sessionsOf({ runtime: "antigravity", session: "agy-1", claude: "cc-1" }),
    { claude: "cc-1", antigravity: "agy-1" },
  );
  assert.deepEqual(
    sessionsOf({ runtime: "antigravity", sessions: { claude: "cc-1", antigravity: "agy-2", codex: "cx-3" } }),
    { claude: "cc-1", antigravity: "agy-2", codex: "cx-3" },
  );
});

test("antigravity findTranscript only matches the opening line and settled status clears dangling pending tools", async () => {
  let ranScript = "";
  const found = await antigravityAdapter.findTranscript({
    home: "/u",
    matchText: "/d/pilot/acme-shop/brief.md",
    isFile: async () => false,
    exec: async (_bin, args) => {
      ranScript = args[1];
      return { code: 0, stdout: "/u/.gemini/antigravity-cli/brain/real-pilot-id/.system_generated/logs/transcript.jsonl\n", stderr: "" };
    },
  });
  assert.equal(found?.sessionId, "real-pilot-id");
  assert.match(ranScript, /head -n 1 "\$f"/);

  const dangling = [
    { type: "USER_INPUT", source: "USER_EXPLICIT", content: "hi" },
    { type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "read_file", args: { Path: '"/x"' } }], content: "" },
  ];
  assert.equal(antigravityAdapter.sessionState(dangling, { state: "working" }).state, "working");
  assert.equal(antigravityAdapter.sessionState(dangling, { state: "done" }).state, "idle");
  assert.equal(antigravityAdapter.sessionState(dangling, { state: "idle" }).state, "idle");
});

test("codex adapter builds launch and subcommand resume command lines and extracts session IDs", () => {
  assert.deepEqual(
    agentArgv({ runtime: "codex", model: "gpt-6.3-astra", effort: "high", permission: "auto" }, null, { handoff: "/m/handoff.mjs" }),
    ["codex", "--model", "gpt-6.3-astra", "-c", 'model_reasoning_effort="high"', "--approve-for-me"],
  );
  assert.deepEqual(
    startArgv({ runtime: "codex", model: "gpt-6.3-astra", effort: "high", permission: "auto" }, null, { session: "019a-bcde", resume: true }),
    ["codex", "resume", "--model", "gpt-6.3-astra", "-c", 'model_reasoning_effort="high"', "--approve-for-me", "019a-bcde"],
  );
  assert.deepEqual(
    pilotRuntimeArgv({ runtime: "codex", model: "gpt-6.3-astra", effort: "high" }, { dataDir: "/d/agent-flows", session: "019a-bcde", resume: true }),
    ["codex", "resume", "--model", "gpt-6.3-astra", "-c", 'model_reasoning_effort="high"', "--approve-for-me", "--add-dir", "/d/agent-flows", "019a-bcde"],
  );
  assert.equal(extractCodexSessionId(["codex", "resume", "--model", "gpt-6.3-astra", "--approve-for-me", "019a-bcde"]), "019a-bcde");
  assert.equal(codexSessionIdFromPath("/u/.codex/sessions/2026/12/22/rollout-2026-12-22T12-30-00-019a1234-5678-7abc-def0-1234567890ab.jsonl"), "019a1234-5678-7abc-def0-1234567890ab");
});

test("codex rollout parser handles user turns, tool calls, answers, errors, trust prompts, handoffs, and transcript discovery", async () => {
  const raw = [
    JSON.stringify({ timestamp: "2026-12-22T07:00:00Z", type: "session_meta", payload: { id: "019a-1", cwd: "/w/app" } }),
    JSON.stringify({ timestamp: "2026-12-22T07:00:00Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions\n\n<INSTRUCTIONS>rules</INSTRUCTIONS>" }] } }),
    JSON.stringify({ timestamp: "2026-12-22T07:00:01Z", type: "event_msg", payload: { type: "user_message", message: "Fix the retry backoff" } }),
    JSON.stringify({ timestamp: "2026-12-22T07:00:03Z", type: "response_item", payload: { type: "function_call", call_id: "c1", name: "exec_command", arguments: '{"cmd":"npm test"}' } }),
    JSON.stringify({ timestamp: "2026-12-22T07:00:06Z", type: "response_item", payload: { type: "function_call_output", call_id: "c1", output: "ok" } }),
    JSON.stringify({ timestamp: "2026-12-22T07:00:08Z", type: "event_msg", payload: { type: "agent_message", message: "Fixed the backoff and tests pass." } }),
    JSON.stringify({ timestamp: "2026-12-22T07:00:08Z", type: "event_msg", payload: { type: "task_complete", last_agent_message: "Fixed the backoff and tests pass." } }),
  ].join("\n");

  assert.equal(codexToolWords({ name: "exec_command", arguments: '{"cmd":"npm test"}' }), "exec_command: npm test");
  const parsed = codexAdapter.parseEntries(raw).map((e) => codexAdapter.slimEntry(e));
  assert.equal(codexAdapter.sessionState(parsed, { state: "done" }).state, "answered");
  assert.equal(codexAdapter.sessionState(parsed, { state: "done" }).text, "Fixed the backoff and tests pass.");

  const cleaned = cleanCodexTranscript(parsed);
  assert.ok(!cleaned.includes("# AGENTS.md instructions"), "bootstrap AGENTS.md preamble is skipped");
  assert.match(cleaned, /User: Fix the retry backoff/);
  assert.match(cleaned, /Tool: exec_command: npm test/);
  assert.match(cleaned, /Assistant: Fixed the backoff and tests pass\./);
  assert.equal(cleanTranscript(parsed, 16000, "codex"), cleaned);

  const trust = codexAdapter.sessionState([], { state: "blocked", msg: "" }, "Trust this folder? Codex can read, edit, and run files here.\n› 1. Trust and continue");
  assert.equal(trust.state, "waits");
  assert.match(trust.text, /Trust workspace directory/);

  const hooks = codexAdapter.sessionState([], { state: "blocked", msg: "" }, "Hooks need review\n› 1. Review hooks\n  2. Trust all and continue");
  assert.equal(hooks.state, "waits");
  assert.match(hooks.text, /Trust workspace directory/);

  const quota = codexAdapter.agentState({ status: { state: "done" }, entries: [{ type: "event_msg", payload: { type: "error", message: "Usage limit reached · resets 6pm" } }] });
  assert.equal(quota.kind, "limit");
  assert.equal(quota.resets, "6pm");

  let ranScript = "";
  const found = await codexAdapter.findTranscript({
    home: "/u",
    matchText: "/wt/.agent-flows/14/builder-1.md",
    exec: async (_bin, args) => {
      ranScript = args[1];
      return { code: 0, stdout: "/u/.codex/sessions/2026/12/22/rollout-2026-12-22T12-30-00-019a1234-5678-7abc-def0-1234567890ab.jsonl\n", stderr: "" };
    },
  });
  assert.equal(found?.sessionId, "019a1234-5678-7abc-def0-1234567890ab");
  assert.match(ranScript, /head -n 30 "\$f"/);
});
