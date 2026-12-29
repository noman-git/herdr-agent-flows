import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { callsOf, host, reset } from "herdr";

test("loading the mod asks Herdr for no agents: a view's init does, and a failed load is tried again", async () => {
  reset();
  host.knownAgents = async () => { throw new Error("the shell check failed"); };
  const ui = await import("../mods/agent-flows/ui.js");
  await import("../mods/agent-flows/main.js");
  assert.equal(callsOf("knownAgents").length, 0, "module code makes no knownAgents call");
  await ui.loadAgents();
  assert.equal(ui.agentRow("claude"), null);
  host.knownAgents = async () => [{ key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, installed: true, run: ["claude"] }];
  await ui.loadAgents();
  assert.equal(ui.agentRow("claude")?.icon, "icons/claude.svg", "an agent installed later gets its icon");
  assert.equal(callsOf("knownAgents").length, 2);
  reset();
});

test("one helper matches a runtime to Herdr's agent row; no file has its own copy", async () => {
  const { programRow } = await import("../mods/agent-flows/runtimes.js");
  const rows = [{ key: "claude-code" }, { key: "cursor-agent" }, { key: "antigravity" }];
  assert.equal(programRow(rows, "claude").key, "claude-code");
  assert.equal(programRow(rows, "cursor").key, "cursor-agent");
  assert.equal(programRow(rows, "antigravity").key, "antigravity");
  assert.equal(programRow(rows, "agy").key, "antigravity");
  assert.equal(programRow(rows, "codex"), null);
  const dir = new URL("../mods/agent-flows/", import.meta.url);
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".js") && n !== "runtimes.js")) {
    assert.doesNotMatch(readFileSync(new URL(name, dir), "utf8"), /k\.key === \w+\.id \|\| \w+\.aliases\.includes\(k\.key\)/, `${name} has its own copy`);
  }
});

test("no text says a chat shows beside the canvas: every chat opens in a dialog", async () => {
  const { pilotBrief, pilotPrompt } = await import("../mods/agent-flows/pilot.js");
  assert.doesNotMatch(pilotBrief({ dataDir: "/d", modDir: "/m", canvas: "api", folder: "/w" }), /beside the canvas/);
  assert.doesNotMatch(pilotPrompt("/d", "api"), /beside the canvas/);
  const dir = new URL("../mods/agent-flows/", import.meta.url);
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".js"))) {
    assert.doesNotMatch(readFileSync(new URL(name, dir), "utf8"), /beside the canvas|right of the canvas/, name);
  }
});

test("the first pass of a build loads the agent list once, also for a view whose init did not", async () => {
  reset();
  host.props = () => ({ canvas: "api" });
  host.checking = () => true;
  host.knownAgents = async () => [];
  const { default: AgentFlows } = await import("../mods/agent-flows/main.js");
  const view = new AgentFlows();
  const cx = { spawn() {}, notify() {}, focus_handle: () => ({}), sleep: async () => {} };
  view.init({}, cx);
  assert.equal(callsOf("knownAgents").length, 0, "no agents while a check loads the mod");
  host.checking = () => false;
  view.shown = () => false;
  await view.pass(cx, 0);
  await view.pass(cx, 1);
  assert.equal(callsOf("knownAgents").length, 1, "the first pass loads them once");
  await view.pass(cx, 10);
  assert.equal(callsOf("knownAgents").length, 2, "retries after 10 ticks while agent list is still empty");
  reset();
});

test("an empty knownAgents reply keeps the cached rows and shares them with overlays", async () => {
  reset();
  const ui = await import("../mods/agent-flows/ui.js");
  host.knownAgents = async () => [{ key: "antigravity", name: "Antigravity", icon: "icons/antigravity.svg", tint: false, installed: true, run: ["agy"] }];
  await ui.loadAgents();
  assert.equal(ui.agentRow("antigravity")?.icon, "icons/antigravity.svg");
  host.knownAgents = async () => [];
  await ui.loadAgents();
  assert.equal(ui.agentRow("antigravity")?.icon, "icons/antigravity.svg", "empty reply does not wipe loaded icons");
  reset();
});
