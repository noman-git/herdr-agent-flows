// A load of the saved runs that fails is tried again by the runner's loop. Each test file runs in its own process, so
// main.js starts here with no runner.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { host, reset } from "herdr";
import { fakeFiles } from "./support/fs.mjs";
import AgentFlows from "../mods/agent-flows/main.js";

const DATA = "/home/me/.config/herdr-app/agent-flows";
const quick = JSON.parse(readFileSync(new URL("../mods/agent-flows/examples/quick-fix.json", import.meta.url), "utf8"));
const canvas = { ...quick, name: "API", folder: "/w/acme-api", space: { name: "api", id: "s1" } };
const run = { id: "5", number: 5, name: "API", canvas: "api", request: "request", text: "Acme job 5", status: "done", branch: "af/api-5", flow: canvas, nodes: Object.fromEntries(canvas.nodes.map((d) => [d.id, { state: "done", round: 1, inputs: {}, outputs: {} }])), loops: {}, log: [] };

test("a load that fails is tried again by the runner's loop before its first tick", async () => {
  reset();
  const { files } = fakeFiles({ [`${DATA}/workflows/api.json`]: JSON.stringify(canvas), [`${DATA}/runs/5.json`]: JSON.stringify(run) });
  const exec = host.exec;
  let fails = 1;
  host.exec = async (bin, args, opts) => (bin.endsWith("/mkdir") && args.includes(`${DATA}/runs`) && fails-- > 0 ? { code: 1, stdout: "", stderr: "mkdir: no space left" } : exec(bin, args, opts));
  host.props = () => ({ canvas: "api" });
  host.window = () => ({ visible: true });
  const spawned = [];
  const cx = { spawn(body, opts) { spawned.push({ body, opts }); }, notify() {}, sleep: async () => {}, focus_handle: () => ({}) };
  const view = new AgentFlows();
  view.init({}, cx);
  await view.editor.load();
  spawned.find((s) => s.opts?.owner === null).body({ sleep: (ms) => new Promise((ok) => setTimeout(ok, Math.min(ms, 5)).unref()) });
  const now = view.editor.pilot.session().paths.now;
  for (let i = 0; i < 100 && !files.get(now)?.includes("Run 5"); i += 1) {
    await new Promise((ok) => setTimeout(ok, 10));
    await view.writeNow(view.editor.pilot);
  }
  assert.match(files.get(now) ?? "", /Run 5 \(#5\)/);
  reset();
});
