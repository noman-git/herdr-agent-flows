import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tool = new URL("../mods/agent-flows/tools/handoff.mjs", import.meta.url).pathname;
const watch = new URL("./support/watch-writes.cjs", import.meta.url).pathname;

test("handoff.mjs writes its request whole under a name the runner skips, then renames it to .json", () => {
  const home = mkdtempSync(join(tmpdir(), "af-handoff-"));
  mkdirSync(join(home, "agent-flows", "workflows"), { recursive: true });
  writeFileSync(join(home, "agent-flows", "workflows", "api.json"), '{"name":"API"}');
  const r = spawnSync(process.execPath, ["--require", watch, tool, "api", "Fix the typo", "--from", "run 3"], { env: { ...process.env, HERDR_APP_HOME: home }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const steps = r.stderr.trim().split("\n");
  assert.equal(steps.length, 2, r.stderr);
  const [, written] = steps[0].split(" ");
  const [verb, from, to] = steps[1].split(" ");
  assert.ok(!written.endsWith(".json"), `the first write is to ${written}`);
  assert.equal(verb, "rename");
  assert.equal(from, written);
  assert.ok(to.endsWith(".json"));
  const names = readdirSync(join(home, "agent-flows", "requests"));
  assert.deepEqual(names.filter((n) => !n.endsWith(".json")), [], "no temporary file is left");
  assert.deepEqual(JSON.parse(readFileSync(to, "utf8")), { action: "pilot", canvas: "api", text: "Fix the typo", from: "run 3" });
});
