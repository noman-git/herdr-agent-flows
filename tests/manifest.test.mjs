import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const mod = JSON.parse(readFileSync(new URL("../mods/agent-flows/mod.json", import.meta.url), "utf8"));

test("the manifest has a version and a title", () => {
  assert.match(mod.version, /^\d+\.\d+\.\d+$/);
  assert.equal(mod.title, "Agent Flows");
});

test("the palette opens the mod in a tab of its own name", () => {
  const entry = mod.palette.find((p) => p.title === "Agent Flows");
  assert.equal(entry.command, "tab.new");
  assert.deepEqual(entry.args, { name: "Agent Flows", mod: "agent-flows" });
});

test("the palette opens the mod's tab and sends approve and stop to the mod; a run starts from its workflow", () => {
  const byTitle = Object.fromEntries(mod.palette.map((p) => [p.title, p]));
  assert.equal(byTitle["Agent Flows"].args.mod, "agent-flows");
  assert.equal(byTitle["Agent Flows: New run"], undefined);
  assert.equal(byTitle["Agent Flows: Approve the plan"].command, "agent-flows.approve");
  assert.equal(byTitle["Agent Flows: Stop this run"].command, "agent-flows.stop");
});

test("package.json and mod.json have one version, and the mod folder has the license of the repo", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const pkg = JSON.parse(read("../package.json"));
  assert.equal(pkg.version, mod.version);
  assert.deepEqual([pkg.license, pkg.engines.node, pkg.private], ["MIT", ">=22.24.0", true]);
  assert.match(read("../LICENSE"), /^MIT License\n/);
  assert.equal(read("../mods/agent-flows/LICENSE"), read("../LICENSE"), "a person who adds the mod gets only its folder");
});
