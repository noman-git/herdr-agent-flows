import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NAME_MAX, PILOT_NAME, clip, parseStatus, pathsIn, pilotBrief, pilotName, pilotPaths, requestMessage, nowText } from "../mods/agent-flows/pilot.js";
import { RUNTIMES } from "../mods/agent-flows/runtimes.js";
import { TEMPLATES } from "../mods/agent-flows/templates.js";
import { diffFlows } from "../mods/agent-flows/diff.js";
import { order, parse, presetProblems } from "../mods/agent-flows/flow.js";

const check = new URL("../mods/agent-flows/tools/check.mjs", import.meta.url).pathname;

const HC_NAME = /^[a-z0-9][a-z0-9_.-]{0,31}$/;

test("a pilot's terminal name fits hc's rule, and a canvas slug of 14 or fewer keeps the old name", () => {
  assert.equal(NAME_MAX, 32);
  assert.equal(pilotName(), PILOT_NAME);
  assert.equal(pilotName("api"), "agent-flows-pilot-api");
  const old = pilotName("abcdefghij-lmn");
  assert.equal(old, "agent-flows-pilot-abcdefghij-lmn");
  assert.equal(old.length, 32);
  const long = pilotName("my-full-feature");
  assert.match(long, /^af-pilot-my-full-feature-[0-9a-z]{7}$/);
  assert.ok(long.length <= NAME_MAX);
  const forty = "a".repeat(40);
  assert.match(pilotName(forty), /^af-pilot-a{15}-[0-9a-z]{7}$/);
  assert.equal(pilotName(forty).length, 32);
  assert.equal(pilotName(forty), pilotName(forty));
  assert.match(pilotName("my-full-feature-"), /^af-pilot-my-full-feature-[0-9a-z]{7}$/);
  assert.match(pilotName("my-full-feature--x"), /^af-pilot-my-full-feature-[0-9a-z]{7}$/);
  for (const slug of ["a", "api", "abcdefghij-lmn", "abcdefghij-lmno", "my-full-feature", "acme-shop", "x".repeat(39) + "1", "0-1-2-3-4-5-6-7-8-9-a-b-c-d-e-f-g-h-i-j"]) {
    assert.match(pilotName(slug), HC_NAME, slug);
  }
});

test("2 long canvas slugs with the same first 15 characters get 2 pilot names", () => {
  const a = pilotName("acme-billing-api-payments-refunds-europe");
  const b = pilotName("acme-billing-api-payments-refunds-asiapa");
  assert.equal(a.length, 32);
  assert.equal(b.length, 32);
  assert.ok(a.startsWith("af-pilot-acme-billing-ap-"));
  assert.notEqual(a, b);
  assert.notEqual(pilotName("my-full-feature-1"), pilotName("my-full-feature-2"));
});

test("each canvas's pilot has its own files in the mod's data folder; the tab with no canvas keeps pilot/", () => {
  const p = pilotPaths("/h/agent-flows", "billing");
  assert.equal(p.dir, "/h/agent-flows/pilot/billing");
  assert.equal(p.status, "/h/agent-flows/pilot/billing/status.json");
  assert.equal(p.now, "/h/agent-flows/pilot/billing/now.md");
  assert.equal(p.inbox, "/h/agent-flows/pilot/billing/inbox");
  assert.equal(p.session, "/h/agent-flows/pilot/billing/session.json");
  assert.equal(p.drafts, "/h/agent-flows/drafts/billing");
  assert.equal(p.rel.drafts, "drafts/billing");
  const none = pilotPaths("/h/agent-flows");
  assert.equal(none.status, "/h/agent-flows/pilot/status.json");
  assert.equal(none.drafts, "/h/agent-flows/drafts");
  assert.match(requestMessage(2, "billing", "x", true, null, false, p.rel), /your draft drafts\/billing\/billing\.json for review/);
  const brief = pilotBrief({ dataDir: "/h/agent-flows", modDir: "/m", canvas: "billing", folder: "/w/acme-billing" });
  assert.match(brief, /You are the pilot of the canvas `billing`.*Your working folder is its repo, \/w\/acme-billing/);
  assert.match(brief, /`pilot\/billing\/status.json`: your status/);
  assert.match(brief, /such as \/h\/agent-flows\/pilot\/billing\/status.json/);
});

test("a status keeps only known fields, each of its type", () => {
  const s = parseStatus(JSON.stringify({
    turn: 3, state: "done", workflow: "slow-endpoint", extra: 1,
    steps: [{ text: "Read", state: "done" }, { text: "Write", state: "odd" }, { text: "" }, "junk"],
    reasons: { "node:speed": "No node measures speed.", "wire:a.b>c.d": "Loop back.", other: "dropped", "node:x": 5 },
    leftOut: "Planner", summary: "One new node.", next: ["Add a Planner", 7, "", "Use sonnet", "Third", "Fourth"],
    saveNodes: ["speed", "Bad Id", 3],
  }));
  assert.equal(s.turn, 3);
  assert.equal(s.state, "done");
  assert.equal(s.workflow, "slow-endpoint");
  assert.deepEqual(s.steps, [{ text: "Read", state: "done" }, { text: "Write", state: "todo" }]);
  assert.deepEqual(s.reasons, { "node:speed": "No node measures speed.", "wire:a.b>c.d": "Loop back." });
  assert.deepEqual(s.next, ["Add a Planner", "Use sonnet", "Third"]);
  assert.deepEqual(s.saveNodes, ["speed"]);
  assert.equal("extra" in s, false);
});

test("a status that is not a JSON object is null, and odd values fall back", () => {
  assert.equal(parseStatus("not json"), null);
  assert.equal(parseStatus("[1]"), null);
  assert.equal(parseStatus(null), null);
  const s = parseStatus(JSON.stringify({ state: "sleeping", turn: "3", workflow: "../etc" }));
  assert.equal(s.state, "working");
  assert.equal(s.turn, 0);
  assert.equal(s.workflow, "");
});

test("a request message names its number and the canvas its tab shows", () => {
  assert.equal(requestMessage(2, "my-quick-fix", "add a speed\ncheck "), "Request 2 (the canvas tab shows workflows/my-quick-fix.json): add a speed check");
  assert.equal(requestMessage(1, null, "new flow"), "Request 1 (the tab shows no canvas): new flow");
});

test("the brief names the files, the check command, every template and runtime, and what exists now", () => {
  const text = pilotBrief({
    dataDir: "/h/agent-flows", modDir: "/h/mods/agent-flows",
    workflows: [{ slug: "quick-fix", name: "Quick fix", description: "One Builder.", flow: { nodes: [{ id: "request", kind: "request" }, { id: "b", kind: "agent", template: "builder", title: "Acme Builder" }] } }],
    presets: [{ name: "Acme Builder", file: "acme-builder.json", template: "builder", runtime: "claude", model: "opus", effort: "xhigh", tools: ["acme-logs"], instructions: "Fix slow queries.\nMore." }],
  });
  assert.match(text, /Your working folder is \/h\/agent-flows\./);
  assert.match(text, /node \/h\/mods\/agent-flows\/tools\/check\.mjs <file>/);
  assert.match(text, /Use every tool you have, as in any session/);
  for (const id of Object.keys(TEMPLATES)) assert.ok(text.includes(`\`${id}\``), id);
  for (const r of RUNTIMES) assert.ok(text.includes(`\`${r.id}\``), r.id);
  assert.match(text, /`quick-fix`: Quick fix\. One Builder\. Nodes: Request, Acme Builder/);
  assert.match(text, /"Acme Builder" \(`nodes\/acme-builder\.json`\): Builder, claude, opus, xhigh; tools acme-logs\. Fix slow queries\./);
  assert.ok(!/[–—]/.test(text), "no en or em dash");
});

test("step 7 of the brief puts saved nodes first and names each template's default settings", () => {
  const text = pilotBrief({ dataDir: "/h/agent-flows", modDir: "/h/mods/agent-flows" });
  const step = text.split("\n").find((l) => l.startsWith("7. "));
  assert.match(step, /^7\. Reuse a saved node when it fits: .* Use a built-in template next, with its default settings unless the person asks for others: /);
  const none = "`\"\"` (the runtime's default)";
  assert.ok(step.includes(`Planner, Builder, Verifier and custom: runtime \`claude\`, model ${none}, effort ${none}, permission ${none}. Make a custom agent`), step);
});

test("a saved node's row names its permission mode only when it has one", () => {
  const preset = { name: "Acme review", file: "acme-review.json", template: "verifier", runtime: "antigravity", model: "gemini-4-carbon", effort: "high" };
  const row = (p) => pilotBrief({ dataDir: "/h/agent-flows", modDir: "/h/mods/agent-flows", presets: [p] }).split("\n").find((l) => l.startsWith('- "Acme review"'));
  assert.equal(row({ ...preset, permission: "bypassPermissions" }), '- "Acme review" (`nodes/acme-review.json`): Verifier, antigravity, gemini-4-carbon, high, permission bypassPermissions.');
  for (const p of [preset, { ...preset, permission: "" }]) assert.equal(row(p), '- "Acme review" (`nodes/acme-review.json`): Verifier, antigravity, gemini-4-carbon, high.');
});

test("a saved node file is checked by its name and its fields", () => {
  assert.deepEqual(presetProblems({ name: "Acme Builder", template: "builder", runtime: "claude", model: "opus", effort: "high", tools: ["acme-logs"], instructions: "" }), []);
  const bad = presetProblems({ name: "", template: "nope", model: "--x", tools: ["a b"] });
  assert.ok(bad.includes("The node has no name."));
  assert.ok(bad.some((p) => p.includes('"nope" is not a template')));
  assert.ok(bad.some((p) => p.includes('"--x" is not a model name')));
  assert.ok(bad.some((p) => p.includes('"a b" is not a tool name')));
});

test("the check command prints 0 problems for a good file and each problem for a bad one", () => {
  const dir = mkdtempSync(join(tmpdir(), "af-check-"));
  const good = join(dir, "good.json"), bad = join(dir, "bad.json");
  writeFileSync(good, JSON.stringify({ version: 1, name: "Q", nodes: [{ id: "request", kind: "request" }, { id: "b", kind: "agent", template: "builder" }, { id: "ready", kind: "end" }], wires: [{ from: "request.text", to: "b.task" }, { from: "b.pr", to: "ready.pr" }] }));
  writeFileSync(bad, JSON.stringify({ version: 1, name: "Q", nodes: [{ id: "request", kind: "request" }, { id: "b", kind: "agent", template: "builder" }], wires: [] }));
  assert.match(execFileSync("node", [check, good], { encoding: "utf8" }), /good\.json: 0 problems/);
  let out = "";
  try {
    execFileSync("node", [check, bad], { encoding: "utf8" });
  } catch (e) {
    out = e.stdout;
    assert.equal(e.status, 1);
  }
  assert.match(out, /b has no wire into it\. \(node b\)/);
});

test("the pilot's command line adds resume, edits without a prompt and the check for Claude Code only", async () => {
  const { pilotArgv, startMessage } = await import("../mods/agent-flows/pilot.js");
  assert.deepEqual(pilotArgv({ model: "opus" }, { modDir: "/m" }), ["claude", "--model", "opus", "--permission-mode", "auto", "--allowedTools", "Bash(node /m/tools/check.mjs:*)", "Bash(node /m/tools/handoff.mjs:*)"]);
  assert.deepEqual(pilotArgv({}, { modDir: "/m", session: "s-1", dataDir: "/d" }).slice(0, 7), ["claude", "--permission-mode", "auto", "--session-id", "s-1", "--add-dir", "/d"]);
  assert.deepEqual(pilotArgv({}, { modDir: "/m", session: "s-1", resume: true, dataDir: "/d" }).slice(0, 5), ["claude", "--permission-mode", "auto", "--resume", "s-1"]);
  assert.deepEqual(pilotArgv({}, { resume: true, modDir: "/m" }).slice(0, 4), ["claude", "--permission-mode", "auto", "--continue"]);
  assert.deepEqual(pilotArgv({ runtime: "codex", effort: "high" }, { resume: true, base: ["codex"] }), ["codex", "-c", 'model_reasoning_effort="high"', "--approve-for-me"]);
  assert.throws(() => pilotArgv({ model: "--yolo" }), /not a model name/);
  assert.ok(pilotArgv({ permissionMode: "plan" }, { modDir: "/m" }).join(" ").includes("--permission-mode plan"));
  const { pilotPrompt } = await import("../mods/agent-flows/pilot.js");
  const prompt = pilotPrompt("/h/agent-flows", "billing");
  assert.match(prompt, /the pilot of the Agent Flows canvas `billing`.*brief at \/h\/agent-flows\/pilot\/billing\/brief\.md.*normal Claude Code session/);
  const argv = pilotArgv({}, { modDir: "/m", session: "s-1", prompt });
  assert.equal(argv[argv.indexOf("--append-system-prompt") + 1], prompt);
  const brief = pilotBrief({ dataDir: "/d", modDir: "/m", canvas: "web", folder: "/w" });
  assert.doesNotMatch(brief, /Run no shell command|never change them|you do not change code/);
  assert.match(brief, /a full Claude Code session/);
  assert.match(startMessage("/h/agent-flows"), /brief in \/h\/agent-flows\/pilot\/brief\.md/);
});

test("a request names the space that shows now and the open spaces", () => {
  const api = { name: "api", folder: "/w/acme-api" }, web = { name: "web", folder: "" };
  const m = requestMessage(4, null, "a flow for slow endpoints", false, { here: api, open: [api, web] });
  assert.equal(m, 'Request 4 (the tab shows no canvas; the space that shows now is "api" in /w/acme-api; open spaces: "api" in /w/acme-api, "web" in the home folder): a flow for slow endpoints');
  assert.match(requestMessage(5, "fix", "x", false, { here: null, open: [] }), /no space shows\)/);
  assert.equal(requestMessage(6, "fix", "x"), "Request 6 (the canvas tab shows workflows/fix.json): x");
});

test("the brief explains canvases, a workflow per Request, and where a new canvas goes", () => {
  const brief = pilotBrief({ dataDir: "/d", modDir: "/m" });
  assert.match(brief, /Each \`request\` node starts a workflow/);
  assert.match(brief, /add a workflow to it with a Request of its own/);
  assert.match(brief, /A new canvas goes in the space the person names, else the space that shows now/);
  assert.match(brief, /"folder": "\/work\/acme-api",\n  "space": \{ "name": "api" \}/);
});

test("the status file's sends keep a run's node or a new run's Request, and drop the rest", () => {
  const s = parseStatus(JSON.stringify({ turn: 2, state: "done", sends: [
    { run: "13", node: "builder", text: "Add a 429 test for the burst window." },
    { run: 14, text: "Resolve the conflict with main." },
    { request: "request-2", text: "Fix the typo on the pricing page." },
    { request: "Bad Id", text: "x" },
    { run: "13", text: "" },
  ] }));
  assert.deepEqual(s.sends, [
    { run: "13", node: "builder", text: "Add a 429 test for the burst window." },
    { run: "14", node: "", text: "Resolve the conflict with main." },
    { request: "request-2", text: "Fix the typo on the pricing page." },
  ]);
  assert.deepEqual(parseStatus("{}").sends, []);
  assert.deepEqual(s.dropped, ["x", "(no text)"]);
});

test("the status file keeps 20 sends and names each one it drops", () => {
  const sends = (n) => Array.from({ length: n }, (_, i) => ({ request: "limits-request", text: `AC${i + 1} fix the endpoint` }));
  const nine = parseStatus(JSON.stringify({ turn: 2, state: "done", sends: sends(9) }));
  assert.equal(nine.sends.length, 9);
  assert.deepEqual(nine.dropped, []);
  const many = parseStatus(JSON.stringify({ turn: 2, state: "done", sends: sends(21) }));
  assert.equal(many.sends.length, 20);
  assert.deepEqual(many.dropped, ["AC21 fix the endpoint"]);
  assert.match(pilotBrief({ dataDir: "/h/agent-flows", modDir: "/m", canvas: "billing", folder: "/w" }), /at most 20 sends/);
});

test("now.md lists the canvas's workflows and its runs with request, state, branch and PR, and the request points at it", () => {
  const flow = { name: "Checkout work", folder: "/w/acme-api", nodes: [{ id: "request", kind: "request" }, { id: "builder", kind: "agent", template: "builder" }, { id: "request-2", kind: "request" }, { id: "fix", kind: "agent", template: "builder", title: "Acme Builder" }], wires: [] };
  const workflows = [{ request: "request", title: "Feature", nodes: ["request", "builder"] }, { request: "request-2", title: "Small fix", nodes: ["request-2", "fix"] }];
  const run = { id: "13", number: 13, canvas: "checkout-work", request: "request", text: "Add burst limits.\nMore lines.", status: "done", branch: "af/feature-13",
    flow: { nodes: flow.nodes.slice(0, 2) }, nodes: { request: { state: "done", round: 0 }, builder: { state: "done", round: 2, outputs: { pr: "https://github.com/acme/api/pull/490" } } } };
  const text = nowText(flow, "checkout-work", [run, { ...run, canvas: "other" }], workflows);
  assert.match(text, /- Request `request` "Feature": `builder` Builder\./);
  assert.match(text, /- Request `request-2` "Small fix": `fix` Acme Builder\./);
  assert.match(text, /- Run 13 \(#13\) of request `request`: "Add burst limits"\. State done\. Branch af\/feature-13, PR https:\/\/github\.com\/acme\/api\/pull\/490\. Nodes: `builder` done round 2\./);
  assert.equal(text.match(/- Run /g).length, 1);
  assert.match(requestMessage(3, "checkout-work", "x", false, null, true), /^Request 3 \(the canvas tab shows workflows\/checkout-work\.json; its workflows and runs now are in pilot\/now\.md\): x$/);
});

test("now.md says when an agent of an active run rests with no report, or waits for its background work", () => {
  const flow = { name: "Checkout work", folder: "/w/acme-api", nodes: [{ id: "request", kind: "request" }, { id: "builder", kind: "agent", template: "builder" }], wires: [] };
  const words = (node, status = "running") => {
    const run = { id: "13", number: 13, canvas: "checkout-work", request: "request", text: "Add burst limits.", status, branch: "", flow, nodes: { request: { state: "done", round: 0 }, builder: { state: "working", round: 2, ...node } } };
    return /Nodes: (.*?)\./.exec(nowText(flow, "checkout-work", [run], []))[1];
  };
  const reply = { id: "2:1:1", text: "Done.", asks: false, closed: true };
  assert.equal(words({ reply }), "`builder` reply closed round 2");
  assert.equal(words({ bg: { count: 1, label: "" } }), "`builder` working in background round 2");
  assert.equal(words({}), "`builder` working round 2");
  assert.equal(words({ reply }, "stopped"), "`builder` stopped round 2");
});

test("the brief says how to send instructions to workflows", () => {
  const brief = pilotBrief({ dataDir: "/d", modDir: "/m" });
  assert.match(brief, /## Sending instructions to workflows/);
  assert.match(brief, /\{"run": "13", "node": "builder", "text": "\.\.\."\}/);
  assert.match(brief, /\{"request": "request-2", "text": "\.\.\."\}/);
  assert.match(brief, /Each "text" holds at most 8000 characters: Agent Flows cuts a longer one and shows the cut/);
  assert.match(brief, /write it to a file and name the file in the text/);
  assert.match(brief, /Start the "text" of each new run with one short line that names the work, such as "Fix the login redirect"/);
  assert.match(brief, /"fix:", "chore:" or "feature:"/);
  assert.match(brief, /Put no private names or data in that line.*because the branch can go to GitHub/);
  assert.doesNotMatch(brief, /\baf\//, "no text asks for an af/ branch");
});

test("pathsIn finds the folders a request names, and the status file keeps the pilot's canvas drafts", () => {
  assert.deepEqual(pathsIn("make canvases from ~/handoffs/2026-12-17, and /w/acme-docs."), ["~/handoffs/2026-12-17", "/w/acme-docs"]);
  assert.deepEqual(pathsIn("no folder here, only a/b"), []);
  assert.deepEqual(parseStatus(JSON.stringify({ drafts: ["billing-export", "Bad Slug", "billing-export", "status-page"] })).drafts, ["billing-export", "status-page"]);
  assert.match(pilotBrief({ dataDir: "/d", modDir: "/m" }), /## Several canvases from a folder of files/);
});

test("handoff.mjs drops a pilot request for a canvas that exists, and lists the canvases", () => {
  const home = mkdtempSync(join(tmpdir(), "af-handoff-"));
  execFileSync("mkdir", ["-p", join(home, "agent-flows", "workflows")]);
  writeFileSync(join(home, "agent-flows", "workflows", "acme-shop.json"), JSON.stringify({ name: "acme-shop", folder: "/w/acme-api", space: { name: "api" } }));
  const tool = new URL("../mods/agent-flows/tools/handoff.mjs", import.meta.url).pathname;
  const env = { ...process.env, HERDR_APP_HOME: home };
  assert.match(execFileSync("node", [tool], { env }).toString(), /- acme-shop: acme-shop, folder \/w\/acme-api, space api/);
  execFileSync("node", [tool, "acme-shop", "Add a 429 test to the quota API.", "--from", "the pilot of web"], { env });
  const files = execFileSync("ls", [join(home, "agent-flows", "requests")]).toString().trim().split("\n");
  assert.equal(files.length, 1);
  const req = JSON.parse(execFileSync("cat", [join(home, "agent-flows", "requests", files[0])]).toString());
  assert.deepEqual(req, { action: "pilot", canvas: "acme-shop", text: "Add a 429 test to the quota API.", from: "the pilot of web" });
  assert.throws(() => execFileSync("node", [tool, "nope", "x"], { env, stdio: "pipe" }));
  assert.match(pilotBrief({ dataDir: "/d", modDir: "/m", canvas: "web" }), /## Work for another canvas[\s\S]*node \/m\/tools\/handoff\.mjs <canvas slug> ".*" --from "the pilot of web"/);
});

test("the pilot takes requests typed in its terminal: the brief and the fixed prompt say how", async () => {
  const { pilotPrompt } = await import("../mods/agent-flows/pilot.js");
  const prompt = pilotPrompt("/h/agent-flows", "acme");
  assert.match(prompt, /types to you in this terminal/);
  assert.match(prompt, /read the brief at \/h\/agent-flows\/pilot\/acme\/brief\.md first, each time/);
  const brief = pilotBrief({ dataDir: "/h/agent-flows", modDir: "/m", canvas: "acme", folder: "/code/acme" });
  assert.match(brief, /typed in your terminal: then n is one more than the "turn"/);
  assert.match(brief, /pilot\/acme\/now\.md lists its workflows and runs/);
  assert.doesNotMatch(brief, /The editor shows your chat/);
});

test("the fixed prompt calls work on the repo a request, also after a question, and leaves the plan to the run's Planner", async () => {
  const { pilotPrompt } = await import("../mods/agent-flows/pilot.js");
  for (const canvas of ["acme", ""]) {
    const prompt = pilotPrompt("/h/agent-flows", canvas);
    assert.match(prompt, /or for work on the repo, also when it first asks a question or asks you to check something/);
    assert.match(prompt, /Work on the repo goes to a workflow: do a job yourself only when the person asks you to do it yourself/);
    assert.match(prompt, /asks a question and also asks for work, answer the question and handle the work as a request/);
    assert.match(prompt, /plan-first rules and plan hooks .* do not apply to a request, because each run's Planner makes the plan/);
    assert.match(prompt, /normal Claude Code session/);
    assert.ok(prompt.length < 1200, `${prompt.length} characters`);
  }
});

test("the brief calls work on the repo a request and a mixed message is not a chat turn", () => {
  const brief = pilotBrief({ dataDir: "/h/agent-flows", modDir: "/m", canvas: "acme", folder: "/code/acme" });
  assert.match(brief, /A request is a message that asks you to make or change a workflow or a canvas, to send work to a workflow, or for work on the repo\./);
  assert.match(brief, /A message that asks a question and also asks for work is a request, not a chat turn: answer the question/);
  assert.match(brief, /plan-first rules and plan hooks .* do not apply to a request: the plan of the work is each run's own Planner's job/);
});

test("the pilot of a canvas starts with its permission mode, and its instructions go into its brief", async () => {
  const { pilotArgv, pilotBrief } = await import("../mods/agent-flows/pilot.js");
  const claude = pilotArgv({ runtime: "claude", permissionMode: "plan" }, { modDir: "/m" });
  assert.equal(claude[claude.indexOf("--permission-mode") + 1], "plan");
  assert.deepEqual(pilotArgv({ runtime: "codex", permissionMode: "read-only" }, { modDir: "/m" }), ["codex", "-s", "read-only"]);
  assert.deepEqual(pilotArgv({ runtime: "codex" }, { modDir: "/m" }), ["codex", "--approve-for-me"], "Codex pilot defaults to --approve-for-me");
  assert.deepEqual(pilotArgv({ runtime: "opencode", permissionMode: "plan" }, { modDir: "/m" }), ["opencode"], "a runtime with no permission modes ignores the setting");
  const brief = pilotBrief({ dataDir: "/d", modDir: "/m", canvas: "api", folder: "/w", instructions: "Ask before you start a run on main." });
  assert.match(brief, /## Instructions from the person for this canvas\n\nAsk before you start a run on main\.$/);
  assert.doesNotMatch(pilotBrief({ dataDir: "/d", modDir: "/m" }), /Instructions from the person/);
});

test("the pilot's brief names \"Runs start from\" for the canvas and for a Request, with the words the dialog shows", async () => {
  const { pilotBrief } = await import("../mods/agent-flows/pilot.js");
  const brief = pilotBrief({ dataDir: "/d", modDir: "/m", canvas: "api", folder: "/w" });
  const lines = brief.split("\n").filter((l) => l.startsWith("- `base` (\"Runs start from\")"));
  assert.equal(lines.length, 2, "one line for the canvas and one for a Request");
  assert.match(lines[0], /the repo's default branch, the one origin\/HEAD names/);
  assert.match(lines[1], /^- `base` \("Runs start from"\): Request nodes only: .*the canvas's: origin\/develop/);
});

test("each setting that flow.js keeps is in fields.js, and fields.js has no setting flow.js drops", async () => {
  const { FIELDS, STRUCTURE } = await import("../mods/agent-flows/fields.js");
  const { normalize } = await import("../mods/agent-flows/flow.js");
  const f = normalize({
    version: 2, name: "Acme", description: "d", folder: "/work/acme-api", base: "origin/develop", space: { name: "api", id: "s1" },
    pilot: { runtime: "claude", model: "opus", effort: "high", permission: "plan", instructions: "Ask first." },
    nodes: [
      { id: "request", kind: "request", x: 0, y: 0, folder: "/work/acme-wt", base: "origin/release" },
      { id: "b", kind: "agent", x: 1, y: 1, title: "T", template: "builder", runtime: "claude", model: "opus", effort: "high", permission: "plan", tools: ["gh"], instructions: "i", start: "each", busy: "now" },
    ],
    wires: [
      { id: "w1", from: "request", to: "b", name: "request", type: "text", send: "s", when: "w", use: "u", wait: true },
      { id: "w2", from: "b", to: "b", name: "again", type: "text", loop: { mode: "fixed", max: 2 } },
    ],
    groups: [{ id: "g", title: "G", color: "amber", nodes: ["b"] }],
  });
  const kept = {
    canvas: Object.keys(f),
    node: [...new Set(f.nodes.flatMap((n) => Object.keys(n)))],
    wire: [...new Set(f.wires.flatMap((w) => Object.keys(w)))],
    pilot: Object.keys(f.pilot),
  };
  for (const kind of Object.keys(kept)) {
    const listed = [...STRUCTURE[kind], ...FIELDS[kind].map((x) => x.key)].sort();
    assert.deepEqual([...kept[kind]].sort(), listed, `${kind}: add the new key to fields.js, or drop the old one`);
  }
});

test("the brief lists every setting, the effort levels per model, and the editor", async () => {
  const { FIELDS } = await import("../mods/agent-flows/fields.js");
  const { RUNTIMES } = await import("../mods/agent-flows/runtimes.js");
  const { pilotBrief } = await import("../mods/agent-flows/pilot.js");
  const brief = pilotBrief({ dataDir: "/d", modDir: "/m", canvas: "api", folder: "/w" });
  for (const [kind, list] of Object.entries(FIELDS)) for (const x of list) assert.ok(brief.includes(`- \`${x.key}\` ("${x.label}"): ${x.about}.`), `${kind}.${x.key}`);
  for (const r of RUNTIMES) for (const row of r.modelEfforts ?? []) {
    assert.ok(row.about, `${r.id}: a modelEfforts row needs "about" words for the brief`);
    assert.ok(brief.includes(`with ${row.about}: ${row.efforts.length ? row.efforts.join(", ") : "none"}`));
  }
  assert.match(brief, /with Opus 4\.6 and Sonnet 4\.6, such as claude-opus-4-6: low, medium, high, max/);
  assert.match(brief, /## The editor/);
  assert.match(brief, /Approval, Request and Ready for review/);
});

test("the settings dialog takes its labels from fields.js", async () => {
  const { FIELDS } = await import("../mods/agent-flows/fields.js");
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../mods/agent-flows/settings.js", import.meta.url), "utf8");
  for (const list of Object.values(FIELDS)) for (const x of list) assert.ok(!src.includes(`this.label(t, "${x.label}"`), `settings.js writes "${x.label}" itself`);
});

test("the pilot's permission mode goes through the runtime's mapping, and replaces the base command's permission flags", async () => {
  const { pilotArgv } = await import("../mods/agent-flows/pilot.js");
  const manual = pilotArgv({ permissionMode: "manual" }, { modDir: "/m" });
  assert.equal(manual[manual.indexOf("--permission-mode") + 1], "default", "Ask each time starts Claude Code in its default mode");
  const base = ["claude", "--dangerously-skip-permissions", "--permission-mode", "bypassPermissions"];
  const argv = pilotArgv({ permissionMode: "acceptEdits" }, { modDir: "/m", base });
  assert.equal(argv.filter((a) => a === "--permission-mode").length, 1);
  assert.ok(!argv.includes("--dangerously-skip-permissions"));
  assert.equal(argv[argv.indexOf("--permission-mode") + 1], "acceptEdits");
  const auto = pilotArgv({}, { modDir: "/m", base });
  assert.deepEqual(auto.filter((a) => a.startsWith("--permission") || a.startsWith("--danger")), ["--permission-mode"]);
  assert.equal(auto[auto.indexOf("--permission-mode") + 1], "auto");
  assert.throws(() => pilotArgv({ permissionMode: "yolo" }), /Claude Code takes the permission modes/);
});

test("the status file keeps the pilot's reasons for a rename, a base change, and a space move", () => {
  const s = parseStatus(JSON.stringify({ turn: 2, state: "done", reasons: { "flow:base": "Work branches from release.", "flow:name": "A clearer name.", "flow:space": "Move to the docs space.", "flow:other": "x", "node:b": "y" } }));
  assert.deepEqual(s.reasons, { "flow:base": "Work branches from release.", "flow:name": "A clearer name.", "flow:space": "Move to the docs space.", "node:b": "y" });
});

test("the brief documents moving a canvas to another or a new space, clearing space, and flow:space reasons", () => {
  const brief = pilotBrief({ dataDir: "/d", modDir: "/m", canvas: "acme-api", folder: "/w/acme-api" });
  assert.match(brief, /To move an existing canvas to another open space, set `space` to that space's name .* omit the old `space\.id`/);
  assert.match(brief, /To move an existing canvas to a new space, set `space` to `\{ "name": "<new space>" \}` with the old `space\.id` omitted and keep `folder` set/);
  assert.match(brief, /To clear the canvas's space so it saves as a template, omit `space`/);
  assert.match(brief, /Give your reason for any space change under `"flow:space"`/);
  assert.match(brief, /and "flow:space" for a space change/);
});

test("the check accepts a space-only draft and rejects a draft that only omits space.id", () => {
  const data = mkdtempSync(join(tmpdir(), "af-space-check-"));
  execFileSync("mkdir", ["-p", join(data, "workflows"), join(data, "drafts", "acme-api")]);
  const flow = { version: 2, name: "Acme API", folder: "/w/acme-api", space: { name: "api", id: "s1" }, nodes: [{ id: "request", kind: "request" }, { id: "b", kind: "agent", template: "builder" }, { id: "ready", kind: "end" }], wires: [{ from: "request", to: "b", name: "request", type: "text" }, { from: "b", to: "ready", name: "pr", type: "pr" }] };
  writeFileSync(join(data, "workflows", "acme-api.json"), JSON.stringify(flow));
  const draft = join(data, "drafts", "acme-api", "acme-api.json");

  writeFileSync(draft, JSON.stringify({ ...flow, space: { name: "api" } }));
  let out = "";
  try {
    execFileSync("node", [check, draft], { encoding: "utf8" });
  } catch (e) {
    out = e.stdout;
    assert.equal(e.status, 1);
  }
  assert.equal(out, `${draft}: no change from workflows/acme-api.json, so there is nothing to keep\n`);

  writeFileSync(draft, JSON.stringify({ ...flow, space: { name: "docs" } }));
  assert.match(execFileSync("node", [check, draft], { encoding: "utf8" }), /acme-api\.json: 0 problems/);

  const cleared = { ...flow };
  delete cleared.space;
  writeFileSync(draft, JSON.stringify(cleared));
  assert.match(execFileSync("node", [check, draft], { encoding: "utf8" }), /acme-api\.json: 0 problems/);
});

test("the brief makes work that starts with an analysis a request that ends in sends, and asks with the question tool", () => {
  const brief = pilotBrief({ dataDir: "/d", modDir: "/m", canvas: "acme-api", folder: "/w/acme-api" });
  assert.match(brief, /also when it first asks you to check or analyze something/);
  assert.match(brief, /never ends in a plan for the person to start in your terminal/);
  assert.match(brief, /AskUserQuestion/);
  assert.match(brief, /Any other message is a chat turn/);
});

test("the status file keeps the pilot's reason for a frame, and the brief names its key", () => {
  const s = parseStatus(JSON.stringify({ turn: 2, state: "done", reasons: { "group:fix": "One frame for the fix and its check.", "frame:fix": "x" } }));
  assert.deepEqual(s.reasons, { "group:fix": "One frame for the fix and its check." });
  const brief = pilotBrief({ dataDir: "/d", modDir: "/m", canvas: "acme-api", folder: "/w/acme-api" });
  assert.match(brief, /"group:<id>" for a frame \(a group\) you added, removed or changed/);
  assert.match(brief, /The check also reports a draft with no change from its saved file/);
});

test("the brief says to frame only some nodes of one workflow, and the check reports a frame around a whole workflow", () => {
  const brief = pilotBrief({ dataDir: "/d", modDir: "/m", canvas: "acme-api", folder: "/w/acme-api" });
  assert.match(brief, /Add a frame only around some nodes of one workflow that belong together, never around a whole workflow: the editor draws its own frame around each workflow\./);
  const dir = mkdtempSync(join(tmpdir(), "af-frame-"));
  const flow = { version: 2, name: "Acme fix", nodes: [{ id: "request", kind: "request", title: "Access hole fix" }, { id: "b", kind: "agent", template: "builder" }, { id: "ready", kind: "end" }], wires: [{ from: "request", to: "b", name: "request", type: "text" }, { from: "b", to: "ready", name: "pr", type: "pr" }], groups: [{ id: "holes", title: "Access holes", color: "amber", nodes: ["request", "b", "ready"] }] };
  const file = join(dir, "acme-fix.json");
  writeFileSync(file, JSON.stringify(flow));
  let out = "";
  try {
    execFileSync("node", [check, file], { encoding: "utf8" });
  } catch (e) {
    out = e.stdout;
    assert.equal(e.status, 1);
  }
  assert.equal(out, `${file}: The frame "Access holes" holds every node of the workflow "Access hole fix". The editor frames each workflow: frame only some of its nodes that belong together, or take the frame out. (frame holes)\n`);
  writeFileSync(file, JSON.stringify({ ...flow, groups: [{ ...flow.groups[0], nodes: ["b", "ready"] }] }));
  assert.match(execFileSync("node", [check, file], { encoding: "utf8" }), /acme-fix\.json: 0 problems/, "a frame around 2 nodes");
});

test("the check says a draft with no change from its saved file has nothing to keep, and exits 1", () => {
  const data = mkdtempSync(join(tmpdir(), "af-same-"));
  execFileSync("mkdir", ["-p", join(data, "workflows"), join(data, "drafts", "acme-api")]);
  const flow = { version: 2, name: "Acme fix", nodes: [{ id: "request", kind: "request" }, { id: "b", kind: "agent", template: "builder" }, { id: "ready", kind: "end" }], wires: [{ from: "request", to: "b", name: "request", type: "text" }, { from: "b", to: "ready", name: "pr", type: "pr" }], groups: [{ id: "fix", title: "Fix", color: "amber", nodes: ["b"] }] };
  writeFileSync(join(data, "workflows", "acme-fix.json"), JSON.stringify(flow));
  const draft = join(data, "drafts", "acme-api", "acme-fix.json");
  writeFileSync(draft, JSON.stringify(flow));
  let out = "";
  try {
    execFileSync("node", [check, draft], { encoding: "utf8" });
  } catch (e) {
    out = e.stdout;
    assert.equal(e.status, 1);
  }
  assert.equal(out, `${draft}: no change from workflows/acme-fix.json, so there is nothing to keep\n`);
  writeFileSync(draft, JSON.stringify({ ...flow, groups: [] }));
  assert.match(execFileSync("node", [check, draft], { encoding: "utf8" }), /acme-fix\.json: 0 problems/, "a removed frame is a change");
  const fresh = join(data, "drafts", "acme-new.json");
  writeFileSync(fresh, JSON.stringify(flow));
  assert.match(execFileSync("node", [check, fresh], { encoding: "utf8" }), /acme-new\.json: 0 problems/, "a new canvas has no saved file");
});

test("a send of 8000 characters is kept whole, and a longer one is cut with a line that names the count over", () => {
  const whole = "a".repeat(8000);
  const ok = parseStatus(JSON.stringify({ turn: 2, state: "done", sends: [{ request: "request-2", text: whole }] }));
  assert.equal(ok.sends[0].text, whole);
  assert.deepEqual(ok.cuts, []);
  const long = parseStatus(JSON.stringify({ turn: 2, state: "done", sends: [{ run: "13", text: "Short." }, { request: "request-2", text: "b".repeat(8551) }] }));
  assert.equal(long.sends[1].text.length, 8000);
  assert.ok(long.sends[1].text.endsWith("b…"));
  assert.deepEqual(long.cuts, ["Send 2 is cut: 551 characters over the 8000 limit."]);
});

test("a cut does not split a surrogate pair", () => {
  const cuts = [];
  const text = clip(`${"a".repeat(8)}😀xyz`, 10, "Send 1", cuts);
  assert.equal(text, `${"a".repeat(8)}…`);
  assert.equal(clip(`${"a".repeat(7)}😀xyz`, 10, "Send 1", cuts), `${"a".repeat(7)}😀…`);
  assert.equal(cuts.length, 2);
});

test("each text field over its cap is cut, with a line that names the field", () => {
  const s = parseStatus(JSON.stringify({
    turn: 2, state: "failed",
    steps: [{ text: "Read", state: "done" }, { text: "s".repeat(210), state: "doing" }],
    reasons: { "node:speed": "r".repeat(401) },
    leftOut: "l".repeat(602), summary: "m".repeat(603), problem: "p".repeat(604),
    next: ["Use sonnet", "c".repeat(85)],
    sends: Array.from({ length: 21 }, () => ({ request: "request-2", text: "x".repeat(8001) })),
  }));
  assert.equal(s.steps[1].text.length, 200);
  assert.equal(s.reasons["node:speed"].length, 400);
  assert.equal(s.leftOut.length, 600);
  assert.equal(s.next[1].length, 80);
  assert.deepEqual(s.cuts.slice(0, 7), [
    "Step 2 is cut: 10 characters over the 200 limit.",
    "The reason for node:speed is cut: 1 character over the 400 limit.",
    "Left out is cut: 2 characters over the 600 limit.",
    "The summary is cut: 3 characters over the 600 limit.",
    "The problem is cut: 4 characters over the 600 limit.",
    "Next 2 is cut: 5 characters over the 80 limit.",
    "Send 1 is cut: 1 character over the 8000 limit.",
  ]);
  assert.equal(s.cuts.length, 26, "the dropped 21st send adds no cut");
  assert.equal(s.dropped[0].length, 80, "a dropped send keeps its 80-character label");
});

test("parseStatus keeps deletes with run ids of digits only, each once, force only when true, at most 50", () => {
  const st = parseStatus(JSON.stringify({ turn: 4, state: "done", deletes: [{ run: "12" }, { run: 14, force: true }, { run: "12", force: true }, { run: "x1" }, { run: "15", force: "yes" }, null] }));
  assert.deepEqual(st.deletes, [{ run: "12", force: false }, { run: "14", force: true }, { run: "15", force: false }]);
  assert.equal(parseStatus(JSON.stringify({ deletes: Array.from({ length: 60 }, (_, i) => ({ run: String(i + 1) })) })).deletes.length, 50);
  assert.deepEqual(parseStatus(JSON.stringify({ turn: 1 })).deletes, []);
});

test("the brief tells each canvas pilot how to remove a workflow and its runs", () => {
  const brief = pilotBrief({ dataDir: "/d", modDir: "/m", canvas: "api", folder: "/w/acme-api" });
  const each = brief.slice(brief.indexOf("## Each request"), brief.indexOf("## Several canvases"));
  assert.match(each, /3\. Work on the canvas[\s\S]*4\. When the person asks to remove a workflow[\s\S]*5\. Keep the canvas's space/);
  assert.match(each, /"Delete it and its runs" and "Keep it"/);
  assert.match(each, /git -C <worktree> status --porcelain/);
  assert.match(each, /"deletes": \[\{"run": "12", "force": false\}\]/);
  assert.match(each, /Keep runs the deletes/);
  assert.match(each, /Discard deletes nothing/);
  assert.match(each, /Never write a delete request file yourself \(`\{"action": "delete", "run": "12", "force": false\}` in `requests\/`\)/);
  assert.match(brief, /- "deletes" lists the runs of a workflow you remove/);
});

test("now.md lists each run's worktree, and the canvas's deleted runs, newest first", () => {
  const flow = { name: "API", folder: "/w/acme-api", nodes: [{ id: "request", kind: "request" }], wires: [] };
  const run = { id: "13", number: 13, canvas: "api", request: "request", text: "Add burst limits.", status: "done", branch: "af/api-13", where: "worktree", worktree: "/w/worktrees/acme-api/af-api-13", flow: { nodes: [] }, nodes: {} };
  const folderRun = { ...run, id: "16", number: 16, where: "folder", folder: "/w/acme-api", worktree: "/w/acme-api", branch: "main" };
  const at = new Date(2026, 11, 19, 15, 0).getTime();
  const deleted = [
    { id: "12", number: 12, canvas: "api", request: "request-2", name: "API", text: "Fix the login redirect", branch: "af/api-12", at },
    { id: "14", number: 14, canvas: "api", request: "request-2", name: "API", text: "Fix the logout redirect", branch: "", at },
    { id: "15", number: 15, canvas: "web", request: "request", name: "Web", text: "x", branch: "af/web-15", at },
  ];
  const text = nowText(flow, "api", [run, folderRun], [], deleted);
  assert.match(text, /- Run 13 \(#13\) .* Nodes: none\. Worktree \/w\/worktrees\/acme-api\/af-api-13\./);
  assert.match(text, /- Run 16 \(#16\) .* Folder \/w\/acme-api, the canvas folder\./);
  assert.match(text, /## Deleted runs\n\n- Run 14 \(#14\) of request `request-2`: "Fix the logout redirect"\. Deleted 2026-12-19\.\n- Run 12 \(#12\) of request `request-2`: "Fix the login redirect"\. Deleted 2026-12-19\. Branch af\/api-12 deleted locally; the remote branch stays\.\n$/);
  assert.ok(!text.includes("#15"));
  assert.ok(!nowText(flow, "api", [run], []).includes("## Deleted runs"));
});

test("notGitText names the folder and the git repositories below it, or says there are none", async () => {
  const { notGitText, tildeOf } = await import("../mods/agent-flows/fields.js");
  const home = "/home/me";
  const place = { root: null, below: ["/home/me/acme/acme-gateway", "/home/me/acme/web"] };
  assert.equal(notGitText("/home/me/acme", place, { home }), "~/acme is not in a git repository. Runs in worktrees fail there. Git repositories in it: ~/acme/acme-gateway, ~/acme/web.");
  assert.equal(notGitText("/home/me/acme", { ...place, more: 3 }, { home }), "~/acme is not in a git repository. Runs in worktrees fail there. Git repositories in it: ~/acme/acme-gateway, ~/acme/web, and 3 more.");
  assert.equal(notGitText("/home/me/acme", place, { home, list: false }), "~/acme is not in a git repository. Runs in worktrees fail there. Pick one of its git repositories:");
  assert.equal(notGitText("/srv/plain", { root: null, below: [] }), "/srv/plain is not in a git repository. Runs in worktrees fail there. No folder one level below it is a git repository; pick a folder in one.");
  assert.equal(tildeOf("/home/me", home), "~");
  assert.equal(tildeOf("/home/meadow/x", home), "/home/meadow/x");
});

test("the brief's Your files says when the canvas folder is not in a git repository, and names the repositories below it", async () => {
  const { pilotBrief } = await import("../mods/agent-flows/pilot.js");
  const git = { root: null, below: ["/w/acme/acme-gateway", "/w/acme/web"] };
  const brief = pilotBrief({ dataDir: "/d", modDir: "/m", canvas: "gateway", folder: "/w/acme", git });
  const files = brief.slice(brief.indexOf("## Your files"), brief.indexOf("## Each request"));
  assert.ok(files.includes("/w/acme is not in a git repository. Runs in worktrees fail there. Git repositories in it: /w/acme/acme-gateway, /w/acme/web."));
  assert.ok(files.includes("Before you write a send that starts a new run (`{\"request\": ...}`), tell the person that a new run in a worktree fails in this folder, and ask which git repository to use."));
  for (const other of [{ root: "/w/acme-api" }, null]) {
    assert.doesNotMatch(pilotBrief({ dataDir: "/d", modDir: "/m", canvas: "api", folder: "/w/acme-api", git: other }), /not in a git repository\. Runs in worktrees/);
  }
  assert.doesNotMatch(pilotBrief({ dataDir: "/d", modDir: "/m", git }), /not in a git repository\. Runs in worktrees/, "the tab with no canvas has no folder to warn about");
});

test("the pilot session checks its canvas folder when it writes the brief", async () => {
  const { host, reset } = await import("herdr");
  const { fakeFiles } = await import("./support/fs.mjs");
  const { PilotSession } = await import("../mods/agent-flows/session.js");
  const write = async (folder, repo) => {
    reset();
    const { files } = fakeFiles({ "/home/me/data/workflows/.keep": "", [`${folder}/notes.md`]: "", "/home/me/acme/acme-gateway/.git/HEAD": "" });
    const fs = host.exec;
    host.exec = async (bin, args = [], opts) => {
      if (bin === "git") return repo ? { code: 0, stdout: repo, stderr: "" } : { code: 128, stdout: "", stderr: "fatal: not a git repository" };
      if (bin === "/usr/bin/find") return { code: 0, stdout: "/home/me/acme/acme-gateway/.git", stderr: "" };
      return fs(bin, args, opts);
    };
    const s = new PilotSession({ dataDir: "/home/me/data", modDir: "/m", canvas: "gateway", folder });
    await s.writeBrief(false);
    const brief = files.get(s.paths.brief);
    reset();
    return brief;
  };
  assert.match(await write("/home/me/acme", null), /\/home\/me\/acme is not in a git repository\. Runs in worktrees fail there\. Git repositories in it: \/home\/me\/acme\/acme-gateway\./);
  assert.doesNotMatch(await write("/home/me/acme/acme-gateway", "/home/me/acme/acme-gateway"), /not in a git repository\. Runs in worktrees/);
});

test("now.md gives a short line for each run past the newest 20, so an old run of a removed Request is there", () => {
  const flow = { name: "Shop API", folder: "/w/acme-shop", nodes: [{ id: "limits-request", kind: "request" }], wires: [] };
  const runs = Array.from({ length: 37 }, (_, i) => {
    const n = 37 - i;
    return { id: String(n), number: n, canvas: "shop", request: n <= 22 ? "limits-request" : "theme-request", text: `Job ${n}`, status: n === 2 ? "stopped" : "done", branch: `af/shop-${n}`, where: "worktree", worktree: `/w/worktrees/acme-shop/af-shop-${n}`, flow: { nodes: [] }, nodes: {} };
  });
  const text = nowText(flow, "shop", runs, []);
  assert.equal(text.match(/^- Run \d+ \(#\d+\) of request `[a-z-]+`: "/gm).length, 20, "the newest 20 in full");
  assert.match(text, /### Older runs \(17\)\n\n- Run 17 \(#17\) of request `limits-request`\. State done\. Worktree \/w\/worktrees\/acme-shop\/af-shop-17\./);
  assert.match(text, /- Run 2 \(#2\) of request `limits-request`\. State stopped\. Worktree \/w\/worktrees\/acme-shop\/af-shop-2\./);
  assert.equal(text.match(/of request `limits-request`/g).length, 22, "every run of limits-request is listed");
  assert.ok(!nowText(flow, "shop", runs.slice(0, 20), []).includes("Older runs"));
  assert.match(pilotBrief({ dataDir: "/d", modDir: "/m", canvas: "shop", folder: "/w" }), /read every run of its Request in pilot\/shop\/now\.md: the newest 20 runs in full, and each older one under "Older runs"/);
});

/** The Plan verifier section of the brief, with the node and the wires of its 2 JSON blocks. */
function planVerifier() {
  const brief = pilotBrief({ dataDir: "/d", modDir: "/m", canvas: "acme-api", folder: "/w/acme-api" });
  const text = brief.slice(brief.indexOf("## The Plan verifier"), brief.indexOf("## Saved workflows now"));
  const [node, wires] = [...text.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1]));
  return { brief, text, node, wires };
}

/** A saved canvas from before the Plan verifier: a Planner and a Builder, with an Approval between them or not. */
function oldFlow(approval) {
  const agent = (id, x) => ({ id, kind: "agent", x, y: 80, template: id, runtime: "claude", model: "", effort: "", permission: "", tools: [], instructions: "", start: "together", busy: "hold" });
  const wire = (id, from, to, name, type, more = {}) => ({ id, from, to, name, type, send: "", when: "", use: "", wait: true, ...more });
  return parse(JSON.stringify({
    version: 2, name: "Acme burst limits",
    nodes: [{ id: "request", kind: "request", x: 40, y: 80 }, agent("planner", 300), ...(approval ? [{ id: "ok", kind: "gate", x: 860, y: 80 }] : []), agent("builder", 1140)],
    wires: [wire("w1", "request", "planner", "request", "text"), wire("w2", "planner", approval ? "ok" : "builder", "plan", "plan"), ...(approval ? [wire("w3", "ok", "builder", "plan", "any", { use: "Build it in steps." })] : [])],
  })).flow;
}

/** The old canvas with the change the brief asks for: the brief's node and wires in place of the direct plan wire. */
function withPlanVerifier(flow, { node, wires }) {
  const approval = flow.nodes.some((n) => n.id === "ok");
  const added = wires.map((w, i) => ({ id: `p${i + 1}`, ...w, to: !approval && w.to === "ok" ? "builder" : w.to }));
  return parse(JSON.stringify({ ...flow, nodes: [...flow.nodes, { ...node, x: 580, y: 80 }], wires: [...flow.wires.filter((w) => !(w.from === "planner" && w.name === "plan")), ...added] }));
}

test("the brief gives the Plan verifier's node and its 4 wires", () => {
  const { brief, text, node, wires } = planVerifier();
  assert.match(text, /Every workflow with both a Planner and a Builder has a Plan verifier/);
  assert.match(brief.split("\n").find((l) => l.startsWith("6. ")), /A workflow with both a Planner and a Builder always has a Plan verifier, also with no Approval: see "The Plan verifier"\./);
  const { instructions, ...rest } = node;
  assert.deepEqual(rest, { id: "plan-verifier", kind: "agent", title: "Plan verifier", template: "custom", runtime: "claude", model: "", effort: "", permission: "", tools: [], start: "together", busy: "hold" });
  assert.match(instructions, /Compare the plan with the request, that feedback and the code/);
  assert.match(instructions, /Send exactly one output\. When the plan is ready, send "plan" with the plan's path from the worktree root, unchanged, and leave out "changes"\. Else send "changes" with a list of the changes the Planner must make, and leave out "plan"\./);
  assert.deepEqual(wires, [
    { from: "planner", to: "plan-verifier", name: "plan", type: "plan", send: "The path of the plan file, from the worktree root.", when: "", use: "", wait: true },
    { from: "request", to: "plan-verifier", name: "original request", type: "text", send: "", when: "", use: "Check the plan against this request.", wait: true },
    { from: "plan-verifier", to: "ok", name: "plan", type: "plan", send: "The path of the verified plan file, from the worktree root.", when: "the plan is ready for approval", use: "", wait: true },
    { from: "plan-verifier", to: "planner", name: "changes", type: "changes", send: "Each change the Planner must make to the plan, one item each, with the file or assumption that is wrong.", when: "you found at least one change the Planner must make", use: "", wait: false, loop: { mode: "variable", max: 1 } },
  ]);
});

test("the brief's Plan verifier passes the check in both routes: to the Approval, and to the Builder with no Approval", () => {
  const section = planVerifier();
  assert.match(section.text, /With no Approval, the wire "plan" from `plan-verifier` goes to `builder` in place of `ok`\. Change only its "to": keep its name, type, "when", "wait" and "send"\./);
  assert.match(section.text, /No plan wire goes from the Planner direct to the Approval or the Builder\./);
  for (const approval of [true, false]) {
    const { flow, problems } = withPlanVerifier(oldFlow(approval), section);
    assert.deepEqual(problems, []);
    assert.deepEqual(order(flow), ["request", "planner", "plan-verifier", ...(approval ? ["ok"] : []), "builder"]);
  }
});

test("an edit of a saved workflow adds the Plan verifier, and the brief asks for a reason for each change it makes", () => {
  const section = planVerifier();
  assert.match(section.text, /When you change a saved workflow that has a Planner and a Builder but no Plan verifier, add the Plan verifier to the draft and replace the Planner's direct plan wire with these wires\./);
  assert.match(section.text, /Give a reason in "reasons" for each node and wire the draft adds, changes or removes\. Keep every other field and workflow as it is\./);
  assert.match(section.text, /Do not change a saved canvas only to add a Plan verifier/);
  const saved = oldFlow(true);
  const { flow } = withPlanVerifier(saved, section);
  const changes = diffFlows(saved, flow);
  assert.deepEqual(changes.map((c) => [c.id, c.kind]).sort(), [["node:plan-verifier", "add-node"], ["wire:plan-verifier>planner:changes", "add-wire"], ["wire:planner>ok:plan", "remove-wire"]]);
  assert.deepEqual(changes.find((c) => c.kind === "add-node").wires.sort(), ["plan-verifier>ok:plan", "planner>plan-verifier:plan", "request>plan-verifier:original request"], "the new node's own wires come with it");
  assert.deepEqual(flow.wires.find((w) => w.from === "ok"), saved.wires.find((w) => w.from === "ok"), "the Approval's wire to the Builder stays");
});
