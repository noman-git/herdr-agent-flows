import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanScrollback, cleanTranscript, handoffDoc, handoffNote, runtimeLabel } from "../mods/agent-flows/handoff.js";

test("cleanTranscript keeps user text, assistant text, API errors and one-line tool labels, and drops tool results", () => {
  const entries = [
    { type: "user", message: { role: "user", content: "Read and follow .agent-flows/14/builder-1.md." } },
    { type: "assistant", message: { role: "assistant", content: [
      { type: "text", text: "Reading the plan first." },
      { type: "tool_use", id: "t1", name: "Bash", input: { command: "npm test" } },
    ] } },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "10000 lines of giant test output" }] } },
    { type: "assistant", isApiErrorMessage: true, message: { role: "assistant", content: "You've hit your 5-hour limit" } },
  ];
  const out = cleanTranscript(entries);
  assert.match(out, /User: Read and follow \.agent-flows\/14\/builder-1\.md\./);
  assert.match(out, /Assistant: Reading the plan first\./);
  assert.match(out, /Tool: Bash: npm test/);
  assert.match(out, /Error: You've hit your 5-hour limit/);
  assert.ok(!out.includes("10000 lines of giant test output"), "tool results are dropped");

  const huge = Array.from({ length: 40 }, (_, i) => ({ type: "assistant", message: { role: "assistant", content: `Step ${i}: ${"x".repeat(400)}` } }));
  const capped = cleanTranscript(huge, 2000);
  assert.ok(capped.length <= 2100);
  assert.match(capped, /^\(Earlier transcript turns omitted\.\)/);
  assert.match(capped, /Step 39:/, "keeps the newest turns");
});

test("cleanScrollback strips ANSI escapes, removes spinner-only and duplicate lines, and keeps the tail", () => {
  const screen = [
    "\x1b[32mRunning tests...\x1b[0m",
    "⠋",
    "⠙ 12s",
    "Line A",
    "Line A",
    "",
    "",
    "\x1b]0;agy\x07Step 2 done: added route handler",
    "Edited src/routes.ts",
  ].join("\n");
  const out = cleanScrollback(screen);
  assert.equal(out, "Running tests...\nLine A\n\nStep 2 done: added route handler\nEdited src/routes.ts");

  const many = Array.from({ length: 250 }, (_, i) => `row-${i}`).join("\n");
  const tail = cleanScrollback(many, { maxLines: 5, maxBytes: 1000 });
  assert.equal(tail, "(Earlier terminal output omitted.)\nrow-245\nrow-246\nrow-247\nrow-248\nrow-249");
});

test("handoffDoc formats worktree git state, file pointers, and either transcript or scrollback history", () => {
  const run = { number: 14, name: "Full feature", branch: "af/full-feature-14", worktree: "/wt/af-14", flow: { nodes: [{ id: "builder", kind: "agent", template: "builder" }] } };
  const from = { runtime: "claude", model: "opus", effort: "high" };
  const to = { runtime: "antigravity", model: "gemini-4-neon", effort: "high" };
  assert.equal(runtimeLabel(from), "Claude Code (opus, high)");
  assert.equal(runtimeLabel(to), "Antigravity (gemini-4-neon, high)");
  assert.match(handoffNote("/wt/af-14/.agent-flows/14/builder-handoff-2.md", from, to), /Claude Code \(opus, high\).*Antigravity \(gemini-4-neon, high\)/);

  const doc = handoffDoc({
    run, nodeId: "builder", round: 2, from, to,
    git: { checked: true, log: "abc1234 Add rate limit middleware", status: " M src/limits.ts", diffStat: " src/limits.ts | 12 ++++++" },
    plan: ".plans/limits.md", prevBrief: "/wt/af-14/.agent-flows/14/builder-1.md", transcriptPath: "/home/.claude/s1.jsonl",
    history: "Assistant: Finished step 1.", historyKind: "transcript", reason: "previous agent stopped on a usage limit",
  });
  assert.match(doc, /# Handoff for Builder: Full feature, run 14, round 2/);
  assert.match(doc, /Switched from Claude Code \(opus, high\) to Antigravity \(gemini-4-neon, high\)\. Reason: previous agent stopped on a usage limit\./);
  assert.match(doc, /abc1234 Add rate limit middleware/);
  assert.match(doc, /Plan file: `\.plans\/limits\.md`/);
  assert.match(doc, /Full previous transcript: `\/home\/\.claude\/s1\.jsonl`/);
  assert.match(doc, /## Previous session transcript \(cleaned\)\n\nAssistant: Finished step 1\./);

  const fallback = handoffDoc({ run, nodeId: "builder", round: 2, from: to, to: from, history: "", historyKind: "scrollback" });
  assert.match(fallback, /No previous transcript or terminal scrollback was available/);
});

test("cleanTranscript and handoffDoc support switching between Codex and Antigravity", () => {
  const codexEntries = [
    { type: "session_meta", payload: { id: "019d5555-6666-7777-8888-999900001111", cwd: "/wt/af-14" } },
    { type: "event_msg", payload: { type: "user_message", message: "Read and follow .agent-flows/14/builder-1.md." } },
    { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Checking the route handlers." }] } },
    { type: "response_item", payload: { type: "function_call", name: "exec_command", arguments: JSON.stringify({ cmd: "go test ./..." }), call_id: "c1" } },
    { type: "response_item", payload: { type: "function_call_output", call_id: "c1", output: "giant test output" } },
    { type: "event_msg", payload: { type: "error", message: "Rate limit reached" } },
  ];
  const cleaned = cleanTranscript(codexEntries, 12000, "codex");
  assert.match(cleaned, /User: Read and follow \.agent-flows\/14\/builder-1\.md\./);
  assert.match(cleaned, /Assistant: Checking the route handlers\./);
  assert.match(cleaned, /Tool: exec_command: go test \.\/\.\.\./);
  assert.match(cleaned, /Error: Rate limit reached/);
  assert.ok(!cleaned.includes("giant test output"));

  const run = { number: 14, name: "Full feature", branch: "af/full-feature-14", worktree: "/wt/af-14", flow: { nodes: [{ id: "builder", kind: "agent", template: "builder" }] } };
  const from = { runtime: "codex", model: "gpt-6.3-astra", effort: "high" };
  const to = { runtime: "antigravity", model: "gemini-4-neon", effort: "high" };
  const doc = handoffDoc({
    run, nodeId: "builder", round: 2, from, to,
    history: cleaned, historyKind: "transcript", reason: "rate limit reached",
  });
  assert.match(doc, /Switched from Codex \(gpt-6\.3-astra, high\) to Antigravity \(gemini-4-neon, high\)/);
  assert.match(doc, /Tool: exec_command: go test \.\/\.\.\./);
});
