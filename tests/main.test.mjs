import { test } from "node:test";
import assert from "node:assert/strict";
import { calls, callsOf, host, reset } from "herdr";
import { walk } from "gpui-kit";
import AgentFlows from "../mods/agent-flows/main.js";

const IO = ["exec", "hc", "readTextFile", "writeTextFile"];

function canvasView() {
  host.props = () => ({ canvas: "api" });
  host.checking = () => true;
  const notes = { count: 0 };
  const cx = { spawn() {}, notify() { notes.count += 1; }, sleep: async () => {}, focus_handle: () => ({}) };
  const view = new AgentFlows();
  view.init({}, cx);
  return { view, cx, notes };
}

test("a canvas tab does no work each second while the window is hidden", async () => {
  reset();
  const { view, cx, notes } = canvasView();
  host.window = () => ({ visible: false });
  calls.length = 0;
  await view.pass(cx, 0);
  assert.deepEqual(calls.filter((c) => IO.includes(c[0])), []);
  assert.equal(notes.count, 0);
  host.window = () => ({ visible: true });
  await view.pass(cx, 0);
  assert.ok(calls.some((c) => c[0] === "readTextFile"), "a shown tab reads the pilot's status");
  reset();
});

test("a canvas tab does no work each second while another tab of its space shows", async () => {
  reset();
  const { view, cx } = canvasView();
  view.editor.history.now.space = { name: "api", id: "s1" };
  view.editor.history.now.name = "API";
  host.window = () => ({ visible: true });
  const space = (active) => [{ id: "s1", name: "api", active: true, folder: "", machine: null, tabs: [{ id: "tab-canvas", name: "API", active }, { id: "tab-2", name: "zsh", active: !active }] }];
  host.panes = () => [{ pane: "p1", tab: "tab-canvas", mod: "agent-flows", terminal: null }];
  host.spaces = () => space(false);
  calls.length = 0;
  await view.pass(cx, 0);
  assert.deepEqual(calls.filter((c) => IO.includes(c[0])), []);
  host.spaces = () => space(true);
  await view.pass(cx, 0);
  assert.ok(calls.some((c) => c[0] === "readTextFile"));
  reset();
});

test("the chat dialog's header has no timer: it draws again when terminals() changes", async () => {
  const { ChatHead } = await import("../mods/agent-flows/chatdialog.js");
  let spawned = 0;
  new ChatHead({ terminal: "t1", title: "Builder" }, "o1").init({ spawn() { spawned += 1; } });
  assert.equal(spawned, 0);
});

test("a saved settings token applies once, from render, with no polling loop", async () => {
  reset();
  const { SAVED } = await import("../mods/agent-flows/settings.js");
  const { setShared } = await import("herdr");
  host.props = () => ({ canvas: "api" });
  host.checking = () => true;
  const spawned = [];
  const cx = { spawn(body) { spawned.push(body); }, notify() {}, sleep: async () => {}, focus_handle: () => ({ focus() {}, is_focused: () => false }) };
  const view = new AgentFlows();
  view.init({}, cx);
  const loops = spawned.length;
  view.editor.settingsToken = "tok-1";
  setShared(SAVED, { token: "tok-1", canvas: "api", kind: "canvas", values: { name: "Billing", description: "", folder: "/w" }, action: "save", at: 1 });
  const run = { spawn(body) { body(run); }, notify() {} };
  view.render(run);
  view.render(run);
  assert.equal(view.editor.history.now.name, "Billing");
  assert.equal(view.editor.history.past.length, 1, "applied once");
  assert.equal(loops, spawned.length);
  reset();
});

/** A canvas view of "api" whose focusLater calls are counted in `later.count`, and a render cx that runs no task. */
async function closingView() {
  reset();
  host.props = () => ({ canvas: "api" });
  host.checking = () => true;
  const cx = { spawn() {}, notify() {}, sleep: async () => {}, focus_handle: () => ({ focus() {}, is_focused: () => false }) };
  const view = new AgentFlows();
  view.init({}, cx);
  const later = { count: 0 };
  view.editor.focusLater = () => { later.count += 1; };
  return { view, later, run: { spawn() {}, notify() {} } };
}

test("a dialog of this canvas that closes gives the keys back to the canvas once per close, and not when it opens another dialog", async () => {
  const { DIALOG_CLOSED } = await import("../mods/agent-flows/dialogs.js");
  const { setShared } = await import("herdr");
  const { view, later, run } = await closingView();
  const at = view.born + 10;
  setShared(DIALOG_CLOSED, { canvas: "api", token: "c1", next: false, at });
  view.render(run);
  view.render(run);
  assert.equal(later.count, 1, "once per token, though Herdr draws the view again");
  setShared(DIALOG_CLOSED, { canvas: "api", token: "c2", next: true, at: at + 1 });
  view.render(run);
  assert.equal(later.count, 1, "a close that opens another dialog leaves the keys to it");
  setShared(DIALOG_CLOSED, { canvas: "web", token: "c3", next: false, at: at + 2 });
  view.render(run);
  assert.equal(later.count, 1, "another canvas's dialog");
  setShared(DIALOG_CLOSED, { canvas: "api", token: "c4", next: false, at: view.born - 1 });
  view.render(run);
  assert.equal(later.count, 1, "a close from before this view opened");
  setShared(DIALOG_CLOSED, { canvas: "api", token: "c5", next: false, at: at + 3 });
  view.render(run);
  assert.equal(later.count, 2, "the next close");
  setShared(DIALOG_CLOSED, { canvas: "api", token: "c5", next: false, at: at + 4 });
  view.render(run);
  assert.equal(later.count, 2, "an old token");
  reset();
});

test("a node dialog's action and a chat's ask give no focus by themselves: the dialog's close event does", async () => {
  const { NODE_ACT } = await import("../mods/agent-flows/nodedialog.js");
  const { CHAT_ASK } = await import("../mods/agent-flows/chatdialog.js");
  const { setShared } = await import("herdr");
  const { view, later, run } = await closingView();
  let at = view.born + 10;
  for (const action of ["send", "approve", "stop", "more"]) {
    setShared(NODE_ACT, { canvas: "api", act: { action, run: "1", node: "ok", text: "" }, at: (at += 1) });
    view.render(run);
  }
  setShared(CHAT_ASK, { canvas: "api", action: "continue", run: "1", node: "builder", text: "Go on", at: (at += 1) });
  view.render(run);
  setShared(CHAT_ASK, { canvas: "api", action: "pilot-settings", at: (at += 1) });
  view.render(run);
  assert.equal(later.count, 0);
  reset();
});

test("the Run dialog shows the branch the run gets: from the text typed now and the runner's next number, and none while it is blank", async () => {
  reset();
  const { readFileSync } = await import("node:fs");
  const { walk } = await import("gpui-kit");
  const { fakeFiles } = await import("./support/fs.mjs");
  const { Runner } = await import("../mods/agent-flows/runner.js");
  const { PilotView } = await import("../mods/agent-flows/pilotview.js");
  const { pilotPaths } = await import("../mods/agent-flows/pilot.js");
  const quick = JSON.parse(readFileSync(new URL("../mods/agent-flows/examples/quick-fix.json", import.meta.url), "utf8"));
  const canvas = { ...quick, name: "★★★", folder: "/w/acme-api", space: { name: "api", id: "s1" } };

  const { view } = canvasView();
  view.editor.history.push(canvas);
  view.askRun("stars", "request");
  const shown = () => walk(view.runDialog(new Proxy({}, { get: () => "#000" }))).flatMap((e) => e.kids.filter((k) => typeof k === "string")).filter((x) => /^(af|fix|chore|feature)\//.test(x));
  assert.deepEqual(shown(), []);
  view.runAsk.text.set_value("  \n ");
  assert.deepEqual(shown(), []);
  view.runAsk.text.set_value("Update the docs");
  assert.deepEqual(shown(), ["chore/update-docs-1"]);
  const typed = "\n  Fix the login redirect.\nIt goes to the old page. ";
  view.runAsk.text.set_value(typed);
  assert.deepEqual(shown(), ["fix/login-redirect-1"]);

  const paths = pilotPaths("/d", "stars");
  fakeFiles({
    "/data/agent-flows/workflows/stars.json": JSON.stringify(canvas), "/w/acme-api/.git/info/exclude": "",
    [paths.status]: JSON.stringify({ turn: 2, state: "done", workflow: "", sends: [{ request: "request", text: typed.trim() }] }),
  });
  const fs = host.exec;
  host.exec = async (bin, args, opts) => {
    if (bin !== "git") return fs(bin, args, opts);
    if (args.includes("--show-toplevel")) return { code: 0, stdout: "/w/acme-api\n", stderr: "" };
    if (args.includes("--git-common-dir")) return { code: 0, stdout: "/w/acme-api/.git\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  host.spaces = () => [{ id: "s1", name: "api", folder: "/w/acme-api", machine: null, active: true, tabs: [] }];
  const runner = () => Object.assign(new Runner({ dataDir: "/data/agent-flows", modDir: "/m" }), { cx: { sleep: async () => {} } });
  const mine = runner();
  let asked = null;
  const run = await mine.start({ canvas: "stars", request: "request", text: view.askedText(), where: "worktree" });
  assert.equal(run.branch, "fix/login-redirect-1");
  assert.equal(shown()[0], run.branch);

  host.exec = ((exec) => async (bin, args, opts) => (args.at(-1)?.endsWith?.("/runs") && bin.endsWith("ls") ? { code: 0, stdout: "", stderr: "" } : exec(bin, args, opts)))(host.exec);
  const theirs = runner();
  const editor = { history: { now: canvas }, canvasSlug: "stars", flash: "", runs: () => [], prepare() {}, route: async (x) => { asked = await theirs.start(x.start); } };
  const pilot = Object.assign(new PilotView({ editor, session: () => ({ paths, turn: 2 }) }), { turn: 2 });
  await pilot.routeSends([{ request: "request", text: typed.trim() }]);
  await pilot.sendAll();
  assert.equal(asked?.branch, "fix/login-redirect-1", "a pilot's send of the same text");
  reset();
});

test("in herdr-app check, a view starts no loop and waits for no command", () => {
  reset();
  host.props = () => ({});
  host.checking = () => true;
  let spawned = 0;
  new AgentFlows().init({}, { spawn() { spawned += 1; }, notify() {}, sleep: async () => {}, focus_handle: () => ({}) });
  assert.equal(spawned, 0);
  assert.equal(callsOf("nextCommand").length, 0);
  reset();
});

test("a canvas tab writes no now.md while the runner has not read the saved runs, and lists them once it has", async () => {
  reset();
  const { readFileSync } = await import("node:fs");
  const { fakeFiles } = await import("./support/fs.mjs");
  const quick = JSON.parse(readFileSync(new URL("../mods/agent-flows/examples/quick-fix.json", import.meta.url), "utf8"));
  const canvas = { ...quick, name: "API", folder: "/w/acme-api", space: { name: "api", id: "s1" } };
  const data = "/home/me/.config/herdr-app/agent-flows";
  const runOf = (n) => JSON.stringify({ id: String(n), number: n, name: "API", canvas: "api", request: "request", text: `Acme job ${n}`, status: "done", branch: `af/api-${n}`, flow: canvas, nodes: Object.fromEntries(canvas.nodes.map((d) => [d.id, { state: "done", round: 1, inputs: {}, outputs: {} }])), loops: {}, log: [] });
  const { files } = fakeFiles({ [`${data}/workflows/api.json`]: JSON.stringify(canvas), [`${data}/runs/5.json`]: runOf(5), [`${data}/runs/6.json`]: runOf(6), [`${data}/requests/.keep`]: "" });
  host.props = () => ({ canvas: "api" });
  host.window = () => ({ visible: true });
  const spawned = [];
  const cx = { spawn(body, opts) { spawned.push({ body, opts }); }, notify() {}, sleep: async () => {}, focus_handle: () => ({}) };
  const view = new AgentFlows();
  view.init({}, cx);
  await view.editor.load();
  const pv = view.editor.pilot;
  const now = pv.session().paths.now;
  await view.writeNow(pv);
  assert.equal(files.get(now), undefined, "no now.md from a runner that has not loaded");
  const loop = spawned.find((s) => s.opts?.owner === null);
  assert.ok(loop, "the view started the runner's loop");
  let sleeps = 0;
  loop.body({ sleep: () => (sleeps++ ? new Promise(() => {}) : Promise.resolve()) });
  for (let i = 0; i < 50 && !files.get(now)?.includes("Run 6"); i += 1) {
    await new Promise((ok) => setTimeout(ok, 10));
    await view.writeNow(pv);
  }
  assert.match(files.get(now), /Run 6 \(#6\)/);
  assert.match(files.get(now), /Run 5 \(#5\)/);
  assert.doesNotMatch(files.get(now), /None yet/);
  reset();
});

test("a canvas view binds Ctrl+J for the prompt box once for this load of the mod", async () => {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  fakeFiles({});
  host.props = () => ({ canvas: "api" });
  host.window = () => ({ visible: true });
  const bound = [];
  const cx = { spawn() {}, notify() {}, sleep: async () => {}, focus_handle: () => ({}), bind_keys: (b) => (bound.push(...b), b.length) };
  new AgentFlows().init({}, cx);
  new AgentFlows().init({}, cx);
  assert.deepEqual(bound.map((b) => [b.keystroke, b.context]), [["ctrl-j", "AgentFlowsPilotBox > Input"]]);
});

test("pilotFor clears spaceId when flow.space is cleared to a template", async () => {
  reset();
  const { pilotFor } = await import("../mods/agent-flows/main.js");
  host.spaces = () => [{ id: "s1", name: "api", folder: "/w/acme-api", machine: null, active: true, tabs: [] }];
  const p = pilotFor("api", { name: "API", folder: "/w/acme-api", space: { name: "api", id: "s1" } });
  assert.equal(p.spaceId, "s1");
  pilotFor("api", { name: "API", folder: "/w/acme-api" });
  assert.equal(p.spaceId, null);
  reset();
});

test("handOff delivers to a stopped pilot even with stale status.json working, respects post-send wake window and generic null status, and restarts on changed runtime", async () => {
  reset();
  const { readFileSync } = await import("node:fs");
  const { fakeFiles } = await import("./support/fs.mjs");
  const { handOff, pilotBusy, pilotFor, resetPilotWatch } = await import("../mods/agent-flows/main.js");
  resetPilotWatch();
  const quick = JSON.parse(readFileSync(new URL("../mods/agent-flows/examples/quick-fix.json", import.meta.url), "utf8"));
  const data = "/home/me/.config/herdr-app/agent-flows";
  const slug = "handoff-stop-test";
  const canvas = { ...quick, name: "Handoff Stop", folder: "/w/acme-api", space: { name: "api", id: "s1" }, pilot: { runtime: "claude", model: "sonnet", effort: "medium" } };
  const statusPath = `${data}/pilot/${slug}/status.json`;
  const sessionPath = `${data}/pilot/${slug}/session.json`;
  const { files } = fakeFiles({
    [`${data}/workflows/${slug}.json`]: JSON.stringify(canvas),
    [statusPath]: JSON.stringify({ turn: 2, state: "working", steps: [{ text: "Old stale step", state: "doing" }] }),
  });

  // 1. Stopped pilot with stale status.json "working" is NOT busy and receives the hand-off
  const p = pilotFor(slug, canvas);
  p.terminal = null;
  p.sentAt = 0;
  p.starting = null;
  let liveTerm = null;
  const sends = [];
  host.terminals = () => (liveTerm ? [liveTerm] : []);
  host.hc = async (args) => {
    if (args[0] === "run") {
      liveTerm = { address: "t50", name: p.name, state: "live", status: "idle", argv: ["claude"], program: { shell: false } };
      return { code: 0, stdout: JSON.stringify(liveTerm), stderr: "" };
    }
    if (args[0] === "send") {
      sends.push(args.at(-1));
      return { code: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "get") return { code: 0, stdout: JSON.stringify(liveTerm ?? null), stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const fakeRunner = { loaded: true, list: () => [], deleted: [] };
  const cx = { sleep: async () => {} };
  assert.equal(await pilotBusy(p), false, "stopped pilot ignores stale status.json working");
  assert.equal(await handOff({ canvas: slug, text: "Check billing retries", from: "run 10 Builder" }, cx, fakeRunner), true);
  assert.equal(sends.length, 1);
  assert.match(sends[0], /From run 10 Builder: Check billing retries/);

  // 2. Post-send wake window holds off a second hand-off while terminal still reports idle
  assert.equal(await pilotBusy(p, p.sentAt + 1000), true, "within wake window after send");
  assert.equal(await handOff({ canvas: slug, text: "Too soon", from: "run 11" }, cx, fakeRunner), false);

  // 3. After wake window, live idle terminal ignores stale status.json working; generic null status falls back to status.json
  p.sentAt = Date.now() - 20000;
  assert.equal(await pilotBusy(p), false, "live idle ignores stale status.json working");
  liveTerm = { ...liveTerm, status: null };
  assert.equal(await pilotBusy(p), true, "live terminal with null status falls back to status.json working");

  // 4. Changed runtime in canvas file triggers p.restart(cx) before p.ask()
  liveTerm = { ...liveTerm, status: "idle" };
  files.set(sessionPath, JSON.stringify({ runtime: "claude", model: "sonnet", effort: "medium", permission: "", terminal: "t50" }));
  files.set(`${data}/workflows/${slug}.json`, JSON.stringify({ ...canvas, pilot: { runtime: "antigravity", model: "gemini-4-neon", effort: "high", permission: "auto" } }));
  const killed = [];
  host.run = (cmd, args) => {
    if (cmd === "terminal.kill") {
      killed.push(args.terminal);
      liveTerm = null;
    }
    return null;
  };
  assert.equal(await handOff({ canvas: slug, text: "Switch to Antigravity", from: "run 12" }, cx, fakeRunner), true);
  assert.deepEqual(killed, ["t50"], "changed runtime restarts the running pilot before ask()");
  assert.ok(sends.some((m) => /Switch to Antigravity/.test(m)));
  resetPilotWatch();
  reset();
});

test("background hand-off posts startup trust and completion notifications with tab.new or tab.select actions, deduplicated against watchHidden", async () => {
  reset();
  const { readFileSync } = await import("node:fs");
  const { fakeFiles } = await import("./support/fs.mjs");
  const { canvasAction } = await import("../mods/agent-flows/notices.js");
  const { bgHandoffs, handOff, mountedViews, pilotFor, pollBackgroundHandoffs, resetPilotWatch } = await import("../mods/agent-flows/main.js");
  resetPilotWatch();
  const quick = JSON.parse(readFileSync(new URL("../mods/agent-flows/examples/quick-fix.json", import.meta.url), "utf8"));
  const data = "/home/me/.config/herdr-app/agent-flows";
  const slug = "bg-notify-test";
  const canvas = { ...quick, name: "Billing", folder: "/w/acme-billing", space: { name: "billing", id: "sp-bill" }, pilot: { runtime: "antigravity", model: "gemini-4-neon", effort: "high", permission: "auto" } };
  const statusPath = `${data}/pilot/${slug}/status.json`;
  const { files } = fakeFiles({ [`${data}/workflows/${slug}.json`]: JSON.stringify(canvas) });

  // Action builder covers: closed space -> tab.new without space; open space -> tab.new with space; open tab -> tab.select
  host.spaces = () => [];
  host.panes = () => [];
  assert.deepEqual(canvasAction(slug, canvas), { name: "tab.new", args: { name: "Billing", mod: "agent-flows", props: { canvas: slug } } });
  host.spaces = () => [{ id: "sp-bill", name: "billing", folder: "/w/acme-billing", active: false, machine: null, tabs: [{ id: "tb-1", name: "1", active: true }] }];
  assert.deepEqual(canvasAction(slug, canvas), { name: "tab.new", args: { space: "sp-bill", name: "Billing", mod: "agent-flows", props: { canvas: slug } } });
  host.spaces = () => [{ id: "sp-bill", name: "billing", folder: "/w/acme-billing", active: false, machine: null, tabs: [{ id: "tb-bill", name: "Billing", active: false }] }];
  host.panes = () => [{ pane: "p-bill", tab: "tb-bill", mod: "agent-flows", terminal: null }];
  assert.deepEqual(canvasAction(slug, canvas), { name: "tab.select", args: { id: "tb-bill" } });

  // Unopened canvas (open space, closed tab): startup trust block notifies once, completion notifies with sends and tab.new
  host.spaces = () => [{ id: "sp-bill", name: "billing", folder: "/w/acme-billing", active: false, machine: null, tabs: [{ id: "tb-1", name: "1", active: true }] }];
  host.panes = () => [];
  const p = pilotFor(slug, canvas);
  p.terminal = null;
  p.sentAt = 0;
  p.starting = null;
  let polls = 0;
  let termStatus = "blocked";
  let ran = false;
  host.terminals = () => {
    if (!ran) return [];
    polls += 1;
    if (polls >= 3 && termStatus === "blocked") termStatus = "idle";
    return [{ address: "t88", name: p.name, state: "live", status: termStatus, argv: ["agy"], program: { shell: false } }];
  };
  host.hc = async (args) => {
    if (args[0] === "run") {
      ran = true;
      return { code: 0, stdout: JSON.stringify({ address: "t88", name: p.name, state: "live" }), stderr: "" };
    }
    if (args[0] === "get") {
      if (!ran) return { code: 1, stdout: "", stderr: "not found" };
      return { code: 0, stdout: JSON.stringify({ address: "t88", name: p.name, state: "live", status: { state: termStatus, msg: "" } }), stderr: "" };
    }
    if (args[0] === "read") return { code: 0, stdout: "Do you trust the contents of this project?\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const fakeRunner = { loaded: true, list: () => [], deleted: [] };
  await handOff({ canvas: slug, text: "Add rate limit test", from: "run 7" }, { sleep: async () => {} }, fakeRunner);
  const notes1 = callsOf("notify").map(([n]) => n);
  assert.equal(notes1.length, 1);
  assert.equal(notes1[0].title, "The pilot of Billing waits for you");
  assert.equal(notes1[0].body, "Trust workspace folder in Antigravity");
  assert.deepEqual(notes1[0].action, { name: "tab.new", args: { space: "sp-bill", name: "Billing", mod: "agent-flows", props: { canvas: slug } }, share: { key: "agent-flows.open", value: { canvas: slug, pilot: true } } });

  // Deduplication against watchHidden on a hidden open view for the same blocked state
  const { view } = canvasView();
  view.canvas = slug;
  view.editor.history.now = canvas;
  view.editor.pilot.session = () => p;
  view.hiddenState = "working";
  termStatus = "blocked";
  host.terminals = () => [{ address: "t88", name: p.name, state: "live", status: "blocked", argv: ["agy"], program: { shell: false } }];
  await view.watchHidden();
  await pollBackgroundHandoffs();
  assert.equal(callsOf("notify").length, 1, "watchHidden and background poller deduplicate the same blocked alert");

  // Completion with sends notifies once and removes bgHandoffs entry
  files.set(statusPath, JSON.stringify({ turn: 1, state: "done", workflow: "", summary: "Routed 1 instruction.", sends: [{ request: "request", text: "Add 429 test" }] }));
  await pollBackgroundHandoffs();
  const notes2 = callsOf("notify").map(([n]) => n);
  assert.equal(notes2.length, 2);
  assert.equal(notes2[1].title, "The pilot of Billing has instructions ready");
  assert.equal(notes2[1].body, "Routed 1 instruction.");
  assert.equal(bgHandoffs.has(slug), false);

  // When a mounted view IS shown, no background notification is posted on completion
  bgHandoffs.set(slug, { canvas: slug, flow: canvas, turn: 2, startedAt: Date.now(), idleTicks: 0 });
  view.shown = () => true;
  mountedViews.add(view);
  files.set(statusPath, JSON.stringify({ turn: 2, state: "done", workflow: slug, summary: "Drafted changes." }));
  await pollBackgroundHandoffs();
  assert.equal(callsOf("notify").length, 2, "no notification when the canvas tab is shown");
  assert.equal(bgHandoffs.has(slug), false);

  resetPilotWatch();
  reset();
});

test("the notification of a blocked pilot names the prompt of a Codex or Antigravity screen", async () => {
  const { readFileSync } = await import("node:fs");
  const { blockedBody } = await import("../mods/agent-flows/main.js");
  const { statusFrom } = await import("../mods/agent-flows/runtimes/base.js");
  const file = (name) => readFileSync(new URL(`./fixtures/ask-screens/${name}`, import.meta.url), "utf8");
  const prompts = JSON.parse(file("prompts.json"));
  const body = (name) => blockedBody({ pilot: { runtime: name.startsWith("agy") ? "antigravity" : "codex" } }, statusFrom(prompts[name]), file(`${name}.txt`));
  assert.equal(body("agy-trust"), "Trust this folder?");
  assert.equal(body("codex-trust"), "Trust this folder? /work/acme-web");
  assert.match(body("codex-command"), /^Run this command\? mkdir -p \/tmp\/acme-out/);
  assert.equal(body("codex-one"), "Which store should the quota API use?");
  assert.deepEqual([body("codex-parts-1"), body("codex-parts-2")], ["A question with 3 parts", "A question with 3 parts"], "a new part is no new notification");
  assert.equal(body("agy-command"), "Approve Bash: curl -s https://acme.example/quota", "Herdr's message when there is one");
});

test("background notifications use config.json pilot.runtime and startingRuntime across switches for Codex and Antigravity prompts and errors", async () => {
  reset();
  const { readFileSync } = await import("node:fs");
  const { fakeFiles } = await import("./support/fs.mjs");
  const { bgHandoffs, handOff, pilotFor, pollBackgroundHandoffs, resetPilotWatch } = await import("../mods/agent-flows/main.js");
  resetPilotWatch();
  const quick = JSON.parse(readFileSync(new URL("../mods/agent-flows/examples/quick-fix.json", import.meta.url), "utf8"));
  const data = "/home/me/.config/herdr-app/agent-flows";

  // Case 1: config.json sets pilot.runtime to codex while canvas has no flow.pilot
  const codexSlug = "codex-cfg-test";
  const codexCanvas = { ...quick, name: "CodexCfg", folder: "/w/acme-codex", space: { name: "codex", id: "sp-cx" } };
  const { files } = fakeFiles({
    [`${data}/config.json`]: JSON.stringify({ pilot: { runtime: "codex" } }),
    [`${data}/workflows/${codexSlug}.json`]: JSON.stringify(codexCanvas),
    "/w/acme-codex/.keep": "",
  });
  const fsExec = host.exec;
  host.exec = async (bin, args = [], opts) => {
    if (bin === "/bin/test" && args[0] === "-d") return { code: 0, stdout: "", stderr: "" };
    return fsExec(bin, args, opts);
  };
  host.spaces = () => [{ id: "sp-cx", name: "codex", folder: "/w/acme-codex", machine: null, active: false, tabs: [{ id: "t-other", name: "1", active: true }] }];
  host.panes = () => [];

  const pc = pilotFor(codexSlug, codexCanvas);
  let ranCodex = false;
  let pollStep = 0;
  let currentStatus = "blocked";
  let termStatus = "idle";
  let errMsg = "";
  host.terminals = () => {
    if (!ranCodex) return [];
    pollStep += 1;
    currentStatus = pollStep <= 1 ? "blocked" : termStatus;
    return [{ address: "t91", name: pc.name, state: "live", status: currentStatus, argv: ["codex"], program: { shell: false } }];
  };
  host.hc = async (args) => {
    if (args[0] === "run") {
      ranCodex = true;
      return { code: 0, stdout: JSON.stringify({ address: "t91", name: pc.name, state: "live" }), stderr: "" };
    }
    if (args[0] === "get") {
      if (!ranCodex) return { code: 1, stdout: "", stderr: "not found" };
      return { code: 0, stdout: JSON.stringify({ address: "t91", name: pc.name, state: "live", status: { state: currentStatus, msg: errMsg } }), stderr: "" };
    }
    if (args[0] === "read") return { code: 0, stdout: "Do you trust the contents of this directory?\n1. Yes\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const fakeRunner = { loaded: true, list: () => [], deleted: [] };
  await handOff({ canvas: codexSlug, text: "Check retries", from: "run 2" }, { sleep: async () => {} }, fakeRunner);
  const notes1 = callsOf("notify").map(([n]) => n);
  assert.equal(notes1.length, 1);
  assert.equal(notes1[0].body, "Trust workspace directory in Codex");

  // Mid-turn Codex error ("out of credits" is a Codex limit) parses with Codex adapter via running/config
  termStatus = "error";
  errMsg = "You are out of credits";
  await pollBackgroundHandoffs();
  const notes2 = callsOf("notify").map(([n]) => n);
  assert.equal(notes2.length, 2);
  assert.equal(notes2[1].title, "The pilot of CodexCfg stopped on a usage limit");
  assert.match(notes2[1].body, /out of credits/);

  // Case 2: switched pilot (old session.json says claude) starting Antigravity reports Antigravity trust prompt
  const agySlug = "agy-switch-test";
  const agyCanvas = { ...quick, name: "AgySwitch", folder: "/w/acme-codex", space: { name: "codex", id: "sp-cx" }, pilot: { runtime: "antigravity", model: "gemini-4-neon", effort: "high", permission: "auto" } };
  files.set(`${data}/workflows/${agySlug}.json`, JSON.stringify(agyCanvas));
  const pa = pilotFor(agySlug, agyCanvas);
  files.set(pa.paths.session, JSON.stringify({ runtime: "claude", session: "old-claude", sessions: { claude: "old-claude" } }));
  pa.startingRuntime = "antigravity";
  pa.terminal = "t92";
  bgHandoffs.set(agySlug, { canvas: agySlug, flow: agyCanvas, turn: 0, startedAt: Date.now(), idleTicks: 0 });
  host.terminals = () => [{ address: "t92", name: pa.name, state: "live", status: "blocked", argv: ["agy"], program: { shell: false } }];
  host.hc = async (args) => {
    if (args[0] === "get") return { code: 0, stdout: JSON.stringify({ address: "t92", name: pa.name, state: "live", status: { state: "blocked", msg: "" } }), stderr: "" };
    if (args[0] === "read") return { code: 0, stdout: "Do you trust the contents of this project?\n1. Yes\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  await pollBackgroundHandoffs();
  const notes3 = callsOf("notify").map(([n]) => n);
  assert.equal(notes3.length, 3);
  assert.equal(notes3[2].title, "The pilot of AgySwitch waits for you");
  assert.equal(notes3[2].body, "Trust workspace folder in Antigravity");

  pa.startingRuntime = null;
  resetPilotWatch();
  reset();
});

test("the Run dialog's number follows the runner's next number at each draw", async () => {
  reset();
  const { walk } = await import("gpui-kit");
  const { openView } = await import("./support/canvasview.mjs");
  const { runnerNow } = await import("../mods/agent-flows/main.js");
  const { view } = openView();
  view.askRun("api", "request");
  view.runAsk.text.set_value("Fix the login redirect");
  const shown = () => walk(view.runDialog(new Proxy({}, { get: () => "#000" }))).flatMap((e) => e.kids.filter((k) => typeof k === "string")).find((x) => x.startsWith("fix/"));
  const r = runnerNow(), next = r.nextNumber();
  assert.equal(shown(), `fix/login-redirect-${next}`);
  r.reserved.add(next);
  assert.equal(shown(), `fix/login-redirect-${next + 1}`, "another start took the number, with no new version");
  r.reserved.delete(next);
  reset();
});

test("the Agent Flows tab has a New canvas button that opens the dialog, also with no canvas", async () => {
  reset();
  const view = new AgentFlows();
  const cx = { spawn() {}, notify() {}, sleep: async () => {}, focus_handle: () => ({}) };
  view.init({}, cx);
  const drawn = walk(view.render(cx));
  assert.ok(drawn.some((e) => e.kids.includes("No canvas yet. A canvas is a tab where you draw a workflow of agents and run it. Press New canvas to make one.")));
  drawn.find((e) => e.$id === "home-new-canvas").handlers.on_click(null, cx);
  assert.deepEqual(callsOf("run").at(-1), ["mod.open", { name: "agent-flows" }]);
  reset();
});

test("the canvas tab gives the runner's answer to Approve back to the node dialog, with a toast only for another error", async () => {
  reset();
  const { NODE_ACT, NODE_DID } = await import("../mods/agent-flows/nodedialog.js");
  const { PlanChanged } = await import("../mods/agent-flows/runner.js");
  const support = await import("./support/canvasview.mjs");
  const { setShared, shared } = await import("herdr");
  const { view } = await support.canvasView();
  const runner = view.editor.runner();
  const toasts = [];
  runner.toast = (text) => toasts.push(text);
  const tasks = [], run = { spawn(f) { tasks.push(f(run)); }, notify() {} };
  let at = view.born + 10;
  const click = async (action, act) => {
    runner.act = act;
    setShared(NODE_ACT, { canvas: "api", act: { action, run: "1", node: "ok", text: "", seen: "s" }, at: (at += 1) });
    view.followShared(run);
    await Promise.all(tasks);
    return shared(NODE_DID);
  };
  const got = [];
  assert.deepEqual(await click("approve", async (act) => { got.push(act.seen); }), { at, error: "", changed: false });
  assert.deepEqual(got, ["s"]);
  assert.deepEqual(await click("approve", async () => { throw new PlanChanged(); }), { at, error: "The plan changed. Read it again before you approve.", changed: true });
  assert.deepEqual(toasts, [], "the dialog says it, so no toast does");
  assert.deepEqual(await click("approve", async () => { throw new Error("no space"); }), { at, error: "no space", changed: false });
  assert.deepEqual(toasts, ["no space"]);
  const last = at;
  assert.equal((await click("send", async () => {})).at, last, "only Approve gets an answer");
  reset();
});

test("a released request field stops no draw of the Run dialog: it shows the hint and starts nothing, then gets its text back", () => {
  reset();
  const { view, cx, notes } = canvasView();
  view.askRun("api", "request");
  const colors = new Proxy({}, { get: () => "#000" }), old = view.runAsk.text;
  const texts = () => walk(view.runDialog(colors)).flatMap((e) => e.kids.filter((k) => typeof k === "string"));
  old.set_value("Fix the login redirect");
  old.handlers.change(null, cx);
  view.runAsk.where = "folder";
  old.release();
  assert.ok(texts().includes("What should the workflow do?"));
  assert.equal(view.askedText(), "");
  view.startRun(cx);
  assert.ok(view.runAsk, "Start run does nothing");
  notes.count = 0;
  assert.doesNotThrow(() => old.handlers.change(null, cx), "a change between the release and the repair");
  assert.deepEqual([view.runAsk.typed, notes.count], ["Fix the login redirect", 0]);
  view.tendFields(cx);
  const { text, where, slug, request } = view.runAsk;
  assert.deepEqual([text === old, view.lastAsk === text, view.askedText(), where, slug, request, notes.count], [false, true, "Fix the login redirect", "folder", "api", "request", 1]);
  old.handlers.change(null, cx);
  view.tendFields(cx);
  assert.equal(notes.count, 1, "a second look changes nothing");
  text.release();
  view.runAsk = null;
  view.tendFields(cx);
  assert.equal(view.lastAsk, text, "a closed dialog gets no new field");
  reset();
});

test("an error of the text fields that is not a release shows, and the view's watch goes on", () => {
  reset();
  const { view, cx } = canvasView();
  view.editor.fields.name.value = () => { throw new TypeError("another error"); };
  assert.doesNotThrow(() => view.tendFields(cx));
  assert.equal(view.fieldError, "another error");
  reset();
});
