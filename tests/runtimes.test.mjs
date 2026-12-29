import { test } from "node:test";
import assert from "node:assert/strict";
import { agentArgv, effortsFor, permissionsOf, runtimeOf, runtimeProblems, startArgv } from "../mods/agent-flows/runtimes.js";

test("a runtime is found by its id or an alias", () => {
  assert.equal(runtimeOf("claude-code").id, "claude");
  assert.equal(runtimeOf("agy").id, "antigravity");
  assert.equal(runtimeOf("antigravity-cli").id, "antigravity");
  assert.equal(runtimeOf("cursor-agent").id, "cursor");
  assert.equal(runtimeOf("nope"), null);
});

test("the start command adds the model and the effort in each runtime's own form", () => {
  assert.deepEqual(startArgv({ runtime: "claude", model: "opus", effort: "xhigh" }), ["claude", "--model", "opus", "--effort", "xhigh"]);
  assert.deepEqual(startArgv({ runtime: "codex", model: "", effort: "high" }), ["codex", "-c", 'model_reasoning_effort="high"']);
  assert.deepEqual(startArgv({ runtime: "antigravity", model: "gemini-4-neon", effort: "high" }), ["agy", "--model", "gemini-4-neon", "--effort", "high"]);
  assert.deepEqual(startArgv({ runtime: "copilot", model: "acme-large" }), ["copilot", "--model=acme-large"]);
  assert.deepEqual(startArgv({ runtime: "claude", model: "sonnet" }, ["/opt/acme/bin/claude"]), ["/opt/acme/bin/claude", "--model", "sonnet"]);
});

test("an empty runtime is Claude Code", () => {
  assert.deepEqual(startArgv({ runtime: "", model: "", effort: "" }), ["claude"]);
});

test("a model that could be read as a flag, or an effort the runtime does not take, never reaches a command line", () => {
  assert.throws(() => startArgv({ runtime: "claude", model: "--dangerously-skip-permissions" }));
  assert.throws(() => startArgv({ runtime: "claude", model: "opus; rm -rf ~" }));
  assert.deepEqual(runtimeProblems({ runtime: "opencode", effort: "high" }), ["OpenCode takes no effort level."]);
  assert.deepEqual(runtimeProblems({ runtime: "antigravity", model: "gemini-4-carbon", effort: "xhigh" }), ['Antigravity with gemini-4-carbon takes effort low, medium, high, not "xhigh".']);
  assert.deepEqual(runtimeProblems({ runtime: "antigravity", model: "gemini-pro-orchestrator-neon", effort: "high" }), ["Antigravity with gemini-pro-orchestrator-neon takes no effort level."]);
  assert.match(runtimeProblems({ runtime: "claude", effort: "ultra" })[0], /takes effort low, medium/);
});

test("a Claude agent starts with its own session id and resumes it; runtimes with no sessions take none", () => {
  assert.deepEqual(startArgv({ runtime: "claude" }, null, { session: "s-1" }), ["claude", "--session-id", "s-1"]);
  assert.deepEqual(startArgv({ runtime: "claude", model: "opus" }, null, { session: "s-1", resume: true }), ["claude", "--model", "opus", "--resume", "s-1"]);
  assert.deepEqual(startArgv({ runtime: "codex" }, null, { session: "s-1" }), ["codex"]);
});

test("isShell tells a shell from an agent, with or without a path or a login dash", async () => {
  const { isShell } = await import("../mods/agent-flows/runtimes.js");
  for (const argv of [["/bin/zsh", "-l"], ["-zsh"], ["bash"], ["/usr/local/bin/fish"]]) assert.equal(isShell(argv), true, argv[0]);
  for (const argv of [["claude", "--resume", "x"], ["/opt/homebrew/bin/codex"], [], null]) assert.equal(isShell(argv), false, String(argv?.[0]));
});

test("a Claude Code agent's command line ends with -- after its allowed tools, and Antigravity ends with -i, so Herdr's task is the prompt", async () => {
  const { agentArgv } = await import("../mods/agent-flows/runtimes.js");
  const argv = agentArgv({ runtime: "claude", model: "haiku", effort: "" }, null, { session: "s1", handoff: "/m/tools/handoff.mjs" });
  assert.deepEqual(argv.slice(-3), ["--allowedTools", "Bash(node /m/tools/handoff.mjs:*)", "--"]);
  assert.deepEqual(argv.slice(0, 3), ["claude", "--model", "haiku"]);
  const agy = agentArgv({ runtime: "antigravity", model: "gemini-4-neon", effort: "high" }, null, { handoff: "/m/tools/handoff.mjs" });
  assert.deepEqual(agy, ["agy", "--model", "gemini-4-neon", "--effort", "high", "-i"]);
  const codex = agentArgv({ runtime: "codex", model: "", effort: "" }, null, { handoff: "/m/tools/handoff.mjs" });
  assert.equal(codex.includes("--"), false);
});

test("the effort levels follow the model: Opus 4.6 has no xhigh, older Claude models and Orchestrator have none", () => {
  assert.deepEqual(effortsFor("claude", "opus"), ["low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(effortsFor("claude", ""), ["low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(effortsFor("claude", "claude-opus-4-7"), ["low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(effortsFor("claude", "claude-opus-4-6"), ["low", "medium", "high", "max"]);
  assert.deepEqual(effortsFor("claude", "claude-sonnet-4-5-20250929"), []);
  assert.deepEqual(effortsFor("claude", "claude-haiku-4-5"), []);
  assert.ok(!effortsFor("codex", "gpt-6-luna").includes("ultra"));
  assert.ok(effortsFor("codex", "gpt-6.3-astra").includes("ultra"));
  assert.deepEqual(effortsFor("antigravity", ""), ["low", "medium", "high", "xhigh"]);
  assert.deepEqual(effortsFor("antigravity", "gemini-4-neon"), ["low", "medium", "high", "xhigh"]);
  assert.deepEqual(effortsFor("antigravity", "gemini-4-carbon"), ["low", "medium", "high"]);
  assert.deepEqual(effortsFor("antigravity", "gemini-pro-orchestrator-neon"), []);
  assert.equal(runtimeProblems({ runtime: "claude", model: "claude-opus-4-6", effort: "xhigh" })[0], 'Claude Code with claude-opus-4-6 takes effort low, medium, high, max, not "xhigh".');
  assert.equal(runtimeProblems({ runtime: "claude", model: "claude-haiku-4-5", effort: "low" })[0], "Claude Code with claude-haiku-4-5 takes no effort level.");
});

test("a permission mode adds its flags and replaces the ones Herdr's command line has", () => {
  assert.deepEqual(permissionsOf("claude").map((p) => p.id), ["manual", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions"]);
  assert.deepEqual(permissionsOf("antigravity").map((p) => p.id), ["accept-edits", "auto", "plan", "bypassPermissions"]);
  assert.deepEqual(permissionsOf("opencode"), []);
  assert.deepEqual(startArgv({ runtime: "claude", permission: "plan" }), ["claude", "--permission-mode", "plan"]);
  assert.deepEqual(startArgv({ runtime: "claude", permission: "auto" }, ["claude", "--permission-mode", "acceptEdits", "--verbose"]), ["claude", "--verbose", "--permission-mode", "auto"]);
  assert.deepEqual(startArgv({ runtime: "claude", permission: "auto" }, ["claude", "--dangerously-skip-permissions"]), ["claude", "--permission-mode", "auto"]);
  assert.deepEqual(startArgv({ runtime: "claude" }, ["claude", "--permission-mode", "acceptEdits"]), ["claude", "--permission-mode", "acceptEdits"]);
  assert.deepEqual(startArgv({ runtime: "codex", permission: "never" }, ["codex", "--sandbox=read-only"]), ["codex", "-a", "never", "-s", "workspace-write"]);
  assert.deepEqual(startArgv({ runtime: "antigravity", permission: "auto" }, ["agy", "--mode", "plan"]), ["agy", "--mode", "auto"]);
  assert.deepEqual(startArgv({ runtime: "antigravity", permission: "bypassPermissions" }), ["agy", "--dangerously-skip-permissions"]);
  assert.deepEqual(startArgv({ runtime: "pi", effort: "high" }), ["pi", "--thinking", "high"]);
  assert.match(runtimeProblems({ runtime: "claude", permission: "yolo" })[0], /takes the permission modes manual, acceptEdits/);
  assert.equal(runtimeProblems({ runtime: "amp", permission: "auto" })[0], "Amp takes no permission mode from Agent Flows.");
});

test("a run agent starts with its node's permission mode", () => {
  assert.deepEqual(agentArgv({ runtime: "claude", model: "", effort: "", permission: "auto" }, ["claude", "--permission-mode", "acceptEdits"], { handoff: "/m/h.mjs" }), ["claude", "--permission-mode", "auto", "--allowedTools", "Bash(node /m/h.mjs:*)", "--"]);
});
