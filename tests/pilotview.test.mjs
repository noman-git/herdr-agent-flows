import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { callsOf, host, reset } from "herdr";
import { walk } from "gpui-kit";
import { fakeFiles } from "./support/fs.mjs";
import { FIELD_MIN, PilotView, boxRow, buttonWidth, placeBox, placeRows, reviewLayout } from "../mods/agent-flows/pilotview.js";
import { v_flex } from "gpui-base";
import { Editor } from "../mods/agent-flows/editor.js";
import { cutLines } from "../mods/agent-flows/ui.js";
import { parse, serialize } from "../mods/agent-flows/flow.js";
import { parseStatus, pilotPaths } from "../mods/agent-flows/pilot.js";
import { steppedClock } from "./support/canvasview.mjs";
import { LABELS, blankDraft, draftWorld, largeDraft } from "./support/newdraft.mjs";

const flow = parse(JSON.stringify({
  version: 2, name: "Shop API", folder: "/w/acme-api",
  nodes: [
    { id: "limits-request", kind: "request", title: "Limits", x: 0, y: 0 },
    { id: "limits-builder", kind: "agent", template: "builder", x: 200, y: 0 },
    { id: "theme-request", kind: "request", title: "Theme", x: 0, y: 200 },
    { id: "theme-builder", kind: "agent", template: "builder", x: 200, y: 200 },
  ],
  wires: [
    { id: "w1", from: "limits-request", to: "limits-builder", name: "request", type: "text" },
    { id: "w2", from: "theme-request", to: "theme-builder", name: "request", type: "text" },
  ],
})).flow;

const nine = Array.from({ length: 9 }, (_, i) => ({ request: "limits-request", text: `AC${40 + i} fix the endpoint` }));

/** One canvas's pilot session, its status file with `sends` in turn 2, and a route call that counts each start. */
function setup(sends = nine, { runs = [], fail = null } = {}) {
  reset();
  const paths = pilotPaths("/d", "shop");
  const { files } = fakeFiles({ [paths.status]: JSON.stringify({ turn: 2, state: "done", workflow: "", sends }) });
  const session = { paths, turn: 2 };
  const started = [];
  const editor = {
    history: { now: flow }, canvasSlug: "shop", flash: "", runs: () => runs, prepare() {},
    route: async (x) => {
      await new Promise((r) => setTimeout(r, 1));
      if (fail?.(x)) throw new Error("the space did not open");
      started.push(x.start ? `${x.start.request}: ${x.start.text}` : `${x.run}/${x.node}: ${x.text}`);
    },
  };
  const view = () => Object.assign(new PilotView({ editor, session: () => session }), { turn: 2 });
  return { files, session, started, editor, view, paths };
}

const count = (list) => list.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map());

test("each send starts once: two views of one canvas press Send at once, and a third view reads the status again", async () => {
  const { started, view, session } = setup();
  const a = view(), b = view();
  await a.routeSends(nine.map((s) => ({ ...s })));
  await b.routeSends(nine.map((s) => ({ ...s })));
  await Promise.all([a.sendAll(), b.sendAll()]);
  await b.sendAll();
  const c = view();
  if (await c.pending(session)) await c.sendAll();
  assert.equal(started.length, 9);
  for (const [text, n] of count(started)) assert.equal(n, 1, `${text} started ${n} times`);
  assert.equal(c.phase, "idle");
});

test("a part that fails leaves only the parts not sent on the cards, and Send again starts only those", async () => {
  let once = true;
  const { started, view } = setup(nine, { fail: (x) => x.start?.text.startsWith("AC43") && once && !(once = false) });
  const a = view();
  await a.routeSends(nine);
  await assert.rejects(a.sendAll(), /AC43 fix the endpoint.*the space did not open/);
  assert.equal(started.length, 3);
  assert.deepEqual(a.routes.map((r) => r.text), nine.slice(3).map((s) => s.text));
  await a.sendAll();
  assert.equal(started.length, 9);
  for (const [text, n] of count(started)) assert.equal(n, 1, `${text} started ${n} times`);
});

test("a view whose cards another view sent goes back to idle on its next read, and a reload shows nothing", async () => {
  const { view, session } = setup();
  const a = view(), b = view();
  await a.routeSends(nine);
  await b.routeSends(nine);
  await a.sendAll();
  await b.refreshRoutes(session);
  assert.equal(b.phase, "idle");
  assert.equal(await view().pending(session), false);
});

test("a part the mod was starting when it stopped is not sent again, and the note line names it", async () => {
  const eight = nine.slice(0, 8);
  const { files, paths, started, view, session } = setup(eight);
  files.set(`${paths.dir}/seen.json`, JSON.stringify({ turn: 2, sent: [0, 1], trying: 2 }));
  const c = view();
  assert.equal(await c.pending(session), true);
  assert.deepEqual(c.routes.map((r) => r.text), eight.slice(3).map((s) => s.text));
  assert.match(c.error, /AC42 fix the endpoint/);
  await c.sendAll();
  assert.equal(started.length, 5);
});

test("an older view's Cancel does not mark a newer turn as handled", async () => {
  const { files, paths, view } = setup();
  files.set(`${paths.dir}/seen.json`, JSON.stringify({ turn: 3, sent: [0] }));
  const old = view();
  old.turn = 2;
  old.reset();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(JSON.parse(files.get(`${paths.dir}/seen.json`)), { turn: 3, sent: [0] });
});

const run = (id, request) => ({ id, number: Number(id), name: "Shop API", canvas: "shop", status: "running", request, flow: { nodes: [{ id: "limits-builder", kind: "agent", template: "builder" }] } });

test("a send to a missing Request or a missing run starts nothing, and the note line names it", async () => {
  const sends = [
    { request: "limits-request", text: "AC34 keep this one" },
    { request: "gone-request", text: "AC35 to a Request that is not on the canvas" },
    { run: "99", node: "limits-builder", text: "AC36 to a run that is not there" },
  ];
  const { started, view } = setup(sends);
  const a = view();
  await a.routeSends(sends);
  assert.deepEqual(a.routes.map((r) => r.text), ["AC34 keep this one"]);
  assert.match(a.error, /AC35 to a Request.*gone-request/);
  assert.match(a.error, /AC36 to a run.*run 99/);
  assert.match(a.routeNote, /AC35 to a Request.*gone-request.*AC36 to a run.*run 99/);
  await a.sendAll();
  assert.deepEqual(started, ["limits-request: AC34 keep this one"]);
});

test("a card's pick stays on its target when the options are built again with new runs", async () => {
  const runs = [];
  const sends = [{ request: "limits-request", text: "AC35 limits" }, { request: "theme-request", text: "AC36 theme" }];
  const { started, view, session } = setup(sends, { runs });
  const a = view();
  await a.routeSends(sends);
  assert.equal(a.routes[0].pick, "request:limits-request");
  runs.push(run("1", "limits-request"), run("2", "theme-request"));
  await a.refreshRoutes(session);
  assert.equal(a.routes[0].options.length, 4);
  assert.equal(a.routes[0].pick, "request:limits-request");
  assert.equal(a.routes[1].pick, "request:theme-request");
  await a.sendAll();
  assert.deepEqual(started, ["limits-request: AC35 limits", "theme-request: AC36 theme"]);
});

test("a card that was moved names the target the pilot gave", async () => {
  const sends = [{ request: "limits-request", text: "AC35 limits" }];
  const { view } = setup(sends);
  const a = view();
  await a.routeSends(sends);
  const { findId, walk } = await import("gpui-kit");
  const texts = (root) => walk(root).flatMap((e) => e.kids.filter((k) => typeof k === "string"));
  const theme = new Proxy({}, { get: (_t, k) => `#${String(k)}` });
  assert.equal(findId(a.routeCards(theme), "pilot-route-restore-0"), null, "at the pilot's pick there is nothing to go back to");
  a.moveTo(a.routes[0], a.turn, "request:theme-request");
  assert.ok(texts(a.routeCards(theme)).some((t) => /The pilot sent it to Limits → new run/.test(t)));
});

test("the route box's title and the note line name the sends the status file dropped", async () => {
  const sends = Array.from({ length: 21 }, (_, i) => ({ request: "limits-request", text: `AC${i + 1} fix the endpoint` }));
  const { view, session } = setup(sends);
  const c = view();
  assert.equal(await c.pending(session), true);
  assert.equal(c.routes.length, 20);
  assert.match(c.error, /1 send was not shown: "AC21 fix the endpoint"/);
  const { walk } = await import("gpui-kit");
  const theme = new Proxy({}, { get: (_t, k) => `#${String(k)}` });
  const texts = walk(c.promptBox(theme, 500)).flatMap((e) => e.kids.filter((k) => typeof k === "string"));
  assert.ok(texts.some((t) => /1 send was not shown: "AC21 fix the endpoint"/.test(t)));
});

test("a canvas tab shows the pilot's last sends only once its canvas file is open, not before", async () => {
  const { view, editor } = setup();
  const session = { paths: pilotPaths("/d", "shop"), turn: 0, info: async () => null };
  const blank = { version: 2, name: "", nodes: [], wires: [] };
  Object.assign(editor, { history: { now: blank }, slug: null, missing: false });
  const v = Object.assign(new PilotView({ editor, session: () => session }), { turn: 0 });
  await v.poll();
  assert.equal(v.phase, "idle");
  Object.assign(editor, { history: { now: flow }, slug: "shop" });
  await v.poll();
  assert.equal(v.phase, "route");
  assert.equal(v.routes.length, 9);
});

test("a part the mod was starting when it stopped stays handled when a later part fails, so a reload does not send it", async () => {
  const { files, paths, started, view, session } = setup(nine, { fail: (x) => x.start?.text.startsWith("AC45") });
  files.set(`${paths.dir}/seen.json`, JSON.stringify({ turn: 2, sent: [0, 1], trying: 2 }));
  const a = view();
  assert.equal(await a.pending(session), true);
  await assert.rejects(a.sendAll(), /AC45/);
  assert.deepEqual(started.map((t) => t.split(" ")[1]), ["AC43", "AC44"]);
  const b = view();
  assert.equal(await b.pending(session), true);
  assert.ok(!b.routes.some((r) => r.text.startsWith("AC42")), "AC42 is on the cards again");
  await b.sendAll().catch(() => {});
  assert.ok(!started.some((t) => t.includes("AC42")), "AC42 started");
});

/** A pilot view whose session's transcript ends with `lines` and whose terminal has Herdr status `status`. */
function liveView(lines, status) {
  const { editor } = setup([]);
  const pressed = [];
  const session = {
    paths: pilotPaths("/d", "shop"), turn: 0, terminal: "t9",
    info: async () => ({ state: "live", address: "t9", status: status.state, statusInfo: status }),
    transcriptTail: async () => ({ text: lines.map((l) => JSON.stringify(l)).join("\n"), size: 1 }),
    keys: async (...k) => { pressed.push(k); },
  };
  const v = Object.assign(new PilotView({ editor, session: () => session }), { turn: 0 });
  return { v, pressed };
}
const texts = (e) => walk(e).flatMap((x) => x.kids.filter((k) => typeof k === "string"));
const theme = new Proxy({}, { get: (_t, k) => `#${String(k)}` });
const cx = { spawn: (f) => f(cx), notify() {} };

test("the prompt box shows the pilot's open question, and an option's button presses its number in the terminal", async () => {
  const ask = { type: "assistant", message: { content: [{ type: "tool_use", id: "q1", name: "AskUserQuestion", input: { questions: [{ question: "Public API limits or the AI limits recheck?", header: "Scope", multiSelect: false, options: [{ label: "Public API", description: "" }, { label: "AI recheck", description: "" }] }] } }] } };
  const { v, pressed } = liveView([{ type: "user", message: { content: "plan the rest" } }, ask], { state: "blocked", kind: "question" });
  await v.poll();
  assert.equal(v.stateWords(theme).text, "Waits for you · a question");
  walk(v.askPanel(theme)).find((e) => e.$id === "pilot-opt-1").handlers.on_click({}, cx);
  await new Promise((r) => setTimeout(r, 1));
  assert.deepEqual(pressed, [["2"]]);
});

test("an answer from before the view started is seen; a new one is New answer until the chat opens", async () => {
  const said = (text, ts) => ({ type: "assistant", timestamp: ts, message: { content: [{ type: "text", text }] } });
  const lines = [{ type: "user", message: { content: "what is left?" } }, said("AC17 and AC19 are done.", "2026-12-18T10:00:00Z")];
  const { v } = liveView(lines, { state: "done" });
  await v.poll();
  assert.equal(v.unread, false);
  lines.push({ type: "user", message: { content: "and AC20?" } }, said("AC20 is on develop.", "2026-12-18T10:05:00Z"));
  v.session().transcriptTail = async () => ({ text: lines.map((l) => JSON.stringify(l)).join("\n"), size: 2 });
  await v.poll();
  assert.equal(v.unread, true);
  assert.equal(v.stateWords(theme).text, "New answer · AC20 is on develop.");
  v.showTerminal({ spawn() {}, notify() {} });
  assert.equal(v.unread, false);
});

test("a terminal that waits for a permission shows Waits for you with what Herdr saw", async () => {
  const { v } = liveView([{ type: "user", message: { content: "push" } }], { state: "blocked", kind: "permission", msg: "allow Bash: git push" });
  await v.poll();
  assert.equal(v.stateWords(theme).text, "Waits for you · allow Bash: git push");
});

/** A pilot view whose clipboard holds an image, its session's sends in `sent`; `failSend` makes a send fail. */
function pasteView({ failSend = false, clipboard = 0, kit } = {}) {
  const { editor } = setup([]);
  const sent = [];
  const paths = pilotPaths("/d", "shop");
  const session = {
    paths, turn: 0, terminal: "t9",
    changed: async () => false, ensure: async () => {},
    send: async (text) => { if (failSend) throw new Error("hc send failed"); sent.push(text); },
  };
  host.exec = async (bin, args = []) => {
    if (bin === "/bin/sh") return { code: clipboard, stdout: clipboard ? "" : "  pixelWidth: 654\n  pixelHeight: 250\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const v = Object.assign(new PilotView({ editor, session: () => session, kit }), { turn: 0 });
  return { v, sent, paths, editor };
}
const settle = () => new Promise((r) => setTimeout(r, 5));
const shown = (el) => walk(el).flatMap((e) => e.kids.filter((k) => typeof k === "string"));

test("a paste of an image saves it in the pilot's images folder and shows its tile; Send gives its path after the text", async () => {
  const { v, sent } = pasteView();
  v.input.handlers.paste_other(null, cx);
  await settle();
  assert.equal(v.images.length, 1);
  assert.match(v.images[0].path, /^\/d\/pilot\/shop\/images\/\d{4}-\d{2}-\d{2}-\d{6}-1\.png$/);
  assert.equal(v.images[0].rel, `agent-flows/pilot/shop/images/${v.images[0].name}`);
  assert.deepEqual([v.images[0].w, v.images[0].h], [654, 250]);
  assert.ok(v.boxFull({}), "the box shows in full while it holds an image");
  const box = v.promptBox(theme, 560);
  assert.ok(walk(box).some((e) => e.kind === "image" && e.args[0] === v.images[0].rel));
  assert.ok(shown(box).includes(v.images[0].name));
  assert.ok(shown(box).includes("Send"), "Send shows with an image and no text");
  v.input.set_value("Why is this node red?");
  const path = v.images[0].path;
  v.send(cx);
  await settle();
  assert.deepEqual(sent, [`Why is this node red? ${path}`]);
  assert.equal(v.images.length, 0);
  assert.equal(v.input.value(), "");
});

test("Send works with images and no text, and a send that fails keeps the text and the images", async () => {
  const ok = pasteView();
  ok.v.input.handlers.paste_other(null, cx);
  await settle();
  ok.v.pasteDown = null;
  ok.v.input.handlers.paste_other(null, cx);
  await settle();
  ok.v.send(cx);
  await settle();
  assert.deepEqual(ok.sent, [ok.sent[0]]);
  assert.match(ok.sent[0], /^\/d\/pilot\/shop\/images\/\S+-1\.png \/d\/pilot\/shop\/images\/\S+-2\.png$/);

  const bad = pasteView({ failSend: true });
  bad.v.input.handlers.paste_other(null, cx);
  await settle();
  bad.v.input.set_value("Compare");
  bad.v.send(cx);
  await settle();
  assert.equal(bad.v.images.length, 1);
  assert.equal(bad.v.input.value(), "Compare");
  assert.match(bad.v.error, /The pilot did not get it/);
});

test("✕ drops an image's tile and deletes its file", async () => {
  const { v } = pasteView();
  v.input.handlers.paste_other(null, cx);
  await settle();
  const path = v.images[0].path;
  reset();
  v.dropImage(path, cx);
  await settle();
  assert.equal(v.images.length, 0);
  assert.deepEqual(callsOf("exec").filter(([bin]) => bin === "/bin/rm").map((c) => c[1]), [["-f", path]]);
});

test("a held ⌘V pastes once, the box holds 5 images, and the 6th says so in the note line", async () => {
  const { v, editor } = pasteView();
  v.input.handlers.paste_other(null, cx);
  v.input.handlers.paste_other(null, cx);
  await settle();
  assert.equal(v.images.length, 1, "a held ⌘V pasted twice");
  for (let i = 0; i < 5; i += 1) {
    v.pasteDown = null;
    v.input.handlers.paste_other(null, cx);
    await settle();
  }
  assert.equal(v.images.length, 5);
  assert.equal(new Set(v.images.map((i) => i.name)).size, 5);
  assert.match(editor.flash, /The box holds 5 images at most/);
});

test("a paste with no image on the clipboard says so in the note line and adds no tile", async () => {
  const { v, editor } = pasteView({ clipboard: 2 });
  v.input.handlers.paste_other(null, cx);
  await settle();
  assert.equal(v.images.length, 0);
  assert.equal(editor.flash, "The clipboard holds no image.");
});

test("the box's height counts each row of tiles: 4 a row in a wide canvas, 3 in a narrow one", async () => {
  const { v, editor } = pasteView();
  editor.size = { width: 1200, height: 800 };
  const empty = v.boxHeight();
  v.images = [{ name: "a.png", path: "/a.png", rel: "a.png", w: 1, h: 1 }];
  assert.equal(v.boxHeight(), empty + 98);
  v.images = Array.from({ length: 4 }, (_, i) => ({ name: `${i}.png`, path: `/${i}.png`, rel: `${i}.png`, w: 1, h: 1 }));
  assert.equal(v.boxHeight(), empty + 98);
  v.images.push({ name: "4.png", path: "/4.png", rel: "4.png", w: 1, h: 1 });
  assert.equal(v.boxHeight(), empty + 196);
  editor.size = { width: 466, height: 800 };
  v.images.pop();
  assert.equal(v.boxHeight(), empty + 196);
});

const apiFixture = (name) => readFileSync(new URL(`./fixtures/agent-states/${name}`, import.meta.url), "utf8");
const apiLines = (name) => apiFixture(`transcripts/${name}.jsonl`).trim().split("\n").map((l) => JSON.parse(l));

test("a retrying pilot gets its screen read at most every 5 seconds, and shows the retry", async () => {
  const lines = apiLines("529-then-try-again").slice(0, 8);
  const { v } = liveView(lines, { state: "working" });
  const reads = [];
  v.session().screen = async () => { reads.push(1); return apiFixture("screens/retry-529.txt"); };
  await v.poll();
  assert.equal(reads.length, 1);
  assert.equal(v.live.state, "stuck");
  assert.deepEqual(v.live.agent, { kind: "retrying", attempt: 7, max: 10, wait: 32, text: "529 Overloaded" });
  await v.poll();
  await v.poll();
  assert.equal(reads.length, 1, "no second read within 5 seconds");
  v.screenReadAt -= 5000;
  await v.poll();
  assert.equal(reads.length, 2);
});

test("a pilot that writes to its transcript gets no screen read", async () => {
  const { v } = liveView([{ type: "user", message: { content: "go" } }, { type: "api-request", querySource: "repl_main_thread" }], { state: "working" });
  let reads = 0;
  v.session().screen = async () => { reads += 1; return ""; };
  for (let i = 0; i < 5; i += 1) await v.poll();
  assert.equal(reads, 0);
});

test("Try again types the message into a pilot that is still stopped, and not into one that works again", async () => {
  const lines = apiLines("500");
  const { v } = liveView(lines, { state: "error" });
  const sent = [];
  Object.assign(v.session(), { send: async (text) => { sent.push(text); }, statusDetail: async () => ({ state: "error", msg: "API Error: 500" }) });
  await v.poll();
  assert.equal(v.live.state, "error");
  v.tryAgain(cx);
  await new Promise((r) => setTimeout(r, 1));
  assert.deepEqual(sent, ["Try again: the last API call failed. Carry on with this round."]);
  assert.equal(v.live.state, "working");
  v.session().statusDetail = async () => ({ state: "working" });
  v.session().transcriptTail = async () => ({ text: [...lines, { type: "user", message: { content: "go on" } }].map((l) => JSON.stringify(l)).join("\n"), size: 9 });
  v.live = { state: "error", agent: { kind: "error", text: "x", error: "" } };
  v.tryAgain(cx);
  await new Promise((r) => setTimeout(r, 1));
  assert.equal(sent.length, 1, "no second send");
  assert.equal(v.editor.flash, "The pilot is no longer stopped.");
});

test("the prompt box says each API state of the pilot, with Try again for a stop and Stop for a retry or no output", async () => {
  const { v, pressed } = liveView([{ type: "user", message: { content: "go" } }], { state: "working" });
  const ids = (e) => walk(e).map((x) => x.$id).filter(Boolean);
  const cases = [
    [{ kind: "retrying", attempt: 3, max: 10, wait: 20, text: "529 Overloaded" }, "↻ Retrying 3/10 in 20s · API Error 529 Overloaded", "pilot-stop"],
    [{ kind: "limit", resets: "9:20am", waits: true, text: "You've hit your 5-hour limit · resets 9:20am (UTC)" }, "◷ Limit reached · resets 9:20am, then the pilot goes on", null],
    [{ kind: "error", text: "API Error: The response stopped arriving. The response above may be incomplete.", error: "server_error" }, "✕ Stopped on an API error · The response stopped arriving", "pilot-try-again"],
    [{ kind: "limit", resets: "Dec 24 at 5pm", waits: false, text: "You've hit your weekly limit · resets Dec 24 at 5pm (UTC) · Automatic continue stopped" }, "✕ Weekly limit reached · resets Dec 24 at 5pm", "pilot-try-again"],
    [{ kind: "quiet", minutes: 14, last: "Bash: npm test" }, "◌ No output for 14 min · last: Bash: npm test", "pilot-stop"],
  ];
  for (const [agent, words, button] of cases) {
    v.live = { state: agent.kind === "error" || (agent.kind === "limit" && !agent.waits) ? "error" : "stuck", agent };
    assert.equal(v.stateWords(theme).text, words);
    const box = v.promptBox(theme, 800);
    assert.ok(texts(box).includes(words), `the box shows "${words}"`);
    for (const b of ["pilot-try-again", "pilot-stop"]) assert.equal(ids(box).includes(b), b === button, `${agent.kind}: ${b}`);
  }
  v.live = { state: "stuck", agent: cases[0][0] };
  walk(v.promptBox(theme, 800)).find((x) => x.$id === "pilot-stop").handlers.on_mouse_down(null, { ...cx, stop_propagation() {} });
  await new Promise((r) => setTimeout(r, 1));
  assert.deepEqual(pressed, [["esc"]]);
});

/** A pilot view whose open question is only in Herdr's status text, `msg`, and whose screen ends with `screen`. */
function statusAskView(msg, screen) {
  const { v, pressed } = liveView([{ type: "user", message: { content: "plan the rest" } }], { state: "blocked", kind: "question", msg });
  const reads = [];
  v.session().screen = async () => { reads.push(1); return screen; };
  return { v, pressed, reads };
}
const ids = (e) => walk(e).map((x) => x.$id).filter(Boolean);
const ONE = "  Ask · Scope\n  Public API limits or the AI limits recheck?\n  ❯ 1. Public API\n    2. AI recheck\n    3. Type something else\n  ↑/↓ to navigate · enter to select · esc to cancel\n";
const PARTS = "  Ask  Scope   Order   Submit\n  │ Public API limits or the AI limits recheck?\n  ❯ 1. Public API\n    2. AI recheck\n  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel\n";
const PICKS = "  Ask · Suites\n  Which acme-api suites should run?\n  ❯ 1. [ ] unit\n    2. [ ] e2e\n       Submit\n  ↑/↓ to navigate · space to toggle · esc to cancel\n";

test("the pilot's 1 part question from Herdr's text gets its header from the screen and a button for each option", async () => {
  const { v, pressed, reads } = statusAskView("answer: Public API limits or the AI limits recheck? (Public API · AI recheck)", ONE);
  await v.poll();
  await v.poll();
  assert.equal(reads.length, 1, "one screen read for one question");
  const panel = v.askPanel(theme);
  assert.ok(texts(panel).includes("Scope"));
  assert.ok(ids(panel).includes("pilot-opt-0") && ids(panel).includes("pilot-opt-1"));
  assert.ok(!ids(panel).includes("pilot-ask-note"));
  walk(panel).find((e) => e.$id === "pilot-opt-1").handlers.on_click({}, cx);
  await new Promise((r) => setTimeout(r, 1));
  assert.deepEqual(pressed, [["2"]]);
});

const askFixture = (name) => readFileSync(new URL(`./fixtures/ask-screens/${name}.txt`, import.meta.url), "utf8");
const ASK_STATUS = JSON.parse(readFileSync(new URL("./fixtures/ask-screens/status.json", import.meta.url), "utf8"));

test("the pilot's 3 part question shows the tab row and the part on the screen; a click presses its key and the next poll shows the next part", async () => {
  const { v, pressed, reads } = statusAskView(ASK_STATUS["parts-1"].msg, askFixture("parts-1"));
  let screen = askFixture("parts-1");
  v.session().screen = async () => { reads.push(1); return screen; };
  await v.poll();
  assert.equal(v.live.several, false);
  assert.equal(v.live.current, 0);
  let panel = v.askPanel(theme);
  assert.ok(texts(panel).includes("The pilot asks · part 1 of 3"));
  assert.ok(ids(panel).includes("pilot-ask-tabs"));
  for (const h of ["Store", "Limit", "Tests", "Submit"]) assert.ok(texts(panel).includes(h), h);
  assert.ok(!ids(panel).includes("pilot-ask-note"));
  v.session().keys = async (...k) => { pressed.push(k); screen = askFixture("parts-2"); };
  walk(panel).find((e) => e.$id === "pilot-opt-0").handlers.on_click({}, cx);
  await new Promise((r) => setTimeout(r, 1));
  assert.deepEqual(pressed, [["1"]]);
  await v.poll();
  assert.equal(v.live.current, 1);
  panel = v.askPanel(theme);
  assert.ok(texts(panel).includes("The pilot asks · part 2 of 3"));
  assert.ok(texts(panel).includes("Which limit (per key) comes first?"));
  assert.deepEqual(walk(panel).filter((e) => /^pilot-opt-/.test(e.$id ?? "")).map((e) => texts(e)[0]), ["Burst", "Daily", "Both"]);
  assert.ok(v.boxHeight() > 0);
});

/**
 * A pilot view on the 3 part question of tests/fixtures/ask-screens, with a fake clock that the view's sleep moves.
 * `screens` gives each screen read after the click in turn (the last one again); "" is a read with no tab row.
 */
function partsView(screens, { status = () => ASK_STATUS["parts-1"] } = {}) {
  const { v, pressed } = statusAskView(ASK_STATUS["parts-1"].msg, askFixture("parts-1"));
  const s = v.session();
  let after = null, read = 0;
  s.screen = async () => {
    if (!after) return askFixture("parts-1");
    const name = after[Math.min(read, after.length - 1)];
    read += 1;
    return name ? askFixture(name) : "";
  };
  s.statusDetail = async () => status();
  s.keys = async (...k) => { pressed.push(k); after = screens; read = 0; };
  const real = Date.now;
  let now = real();
  Date.now = () => now;
  const sleeps = [];
  const fake = { spawn: (f) => f(fake), notify() {}, sleep: async (ms) => { sleeps.push(ms); now += ms; } };
  const settle = async () => { for (let i = 0; i < 200; i += 1) await new Promise((ok) => setImmediate(ok)); };
  return { v, pressed, fake, settle, sleeps, reads: () => read, wait: (ms) => { now += ms; }, done: () => { Date.now = real; } };
}

test("a click on the pilot's part shows the answered part at once, and reads the next part about 300 ms later", async () => {
  const w = partsView(["parts-2"]);
  try {
    await w.v.poll();
    const hold = [];
    const slow = { ...w.fake, spawn: (f) => f(slow), sleep: () => new Promise((ok) => hold.push(ok)) };
    w.v.answer(0, slow);
    await new Promise((r) => setTimeout(r, 1));
    assert.deepEqual(w.pressed, [["1"]]);
    assert.equal(w.v.live.reading, true, "the answering state before any read");
    assert.equal(w.v.live.current, 1);
    assert.equal(w.v.live.parts[0].answer, "Redis (Recommended)");
    const panel = w.v.askPanel(theme);
    assert.ok(texts(panel).includes("The pilot asks · part 2 of 3"));
    assert.ok(texts(walk(panel).find((e) => e.$id === "pilot-ask-answered")).includes("Redis (Recommended)"));
    assert.ok(texts(walk(panel).find((e) => e.$id === "pilot-ask-reading")).includes("Reading part 2"));
    assert.ok(!ids(panel).some((x) => /^pilot-opt-/.test(x)), "no option buttons while it reads");
    assert.ok(ids(panel).includes("pilot-ask-chat") && !ids(panel).includes("pilot-ask-note"));
    hold.forEach((ok) => ok());
    await w.settle();
    assert.equal(w.v.live.reading, undefined);
    assert.equal(w.v.live.current, 1);
    assert.equal(w.v.live.questions[0].question, "Which limit (per key) comes first?");
  } finally { w.done(); }
});

test("the pilot's reads with no tab row or with the part just answered are dropped, and the next part is taken", async () => {
  const w = partsView(["parts-1", "", "parts-2"]);
  try {
    await w.v.poll();
    w.v.answer(0, w.fake);
    await w.settle();
    assert.equal(w.v.live.current, 1);
    assert.equal(w.reads(), 3, "3 reads after the key: the old part, no tab row, part 2");
    assert.deepEqual(w.sleeps, [300, 300, 300]);
  } finally { w.done(); }
});

test("a poll while the pilot's panel reads keeps the answering state for a dropped read, and after 5 s shows the part again", async () => {
  const w = partsView(["parts-1"]);
  try {
    await w.v.poll();
    const never = { ...w.fake, spawn: (f) => f(never), sleep: () => new Promise(() => {}) };
    w.v.answer(0, never);
    await new Promise((r) => setTimeout(r, 1));
    await w.v.poll();
    assert.equal(w.v.live.reading, true, "the old part on the screen is dropped");
    w.wait(5200);
    w.v.askReadAt = 0;
    await w.v.poll();
    assert.equal(w.v.live.reading, undefined);
    assert.equal(w.v.live.current, 0, "part 1 again, not answered");
    assert.equal(w.v.live.parts[0].answered, false);
  } finally { w.done(); }
});

test("the pilot's panel stays while the status is not blocked for less than 1 s after a click, and goes after", async () => {
  let st = ASK_STATUS["parts-1"];
  const w = partsView(["parts-2"], { status: () => st });
  try {
    await w.v.poll();
    const never = { ...w.fake, spawn: (f) => f(never), sleep: () => new Promise(() => {}) };
    w.v.answer(0, never);
    await new Promise((r) => setTimeout(r, 1));
    st = { state: "working" };
    w.v.session().info = async () => ({ state: "live", address: "t9", status: "working", statusInfo: st });
    await w.v.poll();
    assert.equal(w.v.live.reading, true);
    w.wait(1200);
    await w.v.poll();
    assert.equal(w.v.live.state, "working");
  } finally { w.done(); }
});

test("the prompt box keeps the height of the tallest part of the pilot's question until the question closes", async () => {
  const w = partsView(["parts-2"]);
  try {
    const s = w.v.session();
    const seen = [];
    for (const name of ["parts-2", "parts-1", "parts-3", "parts-submit"]) {
      s.screen = async () => askFixture(name);
      s.statusDetail = async () => ASK_STATUS[name];
      w.v.askReadAt = 0;
      await w.v.poll();
      seen.push([PilotView.askHeight(w.v.live), w.v.boxHeight()]);
    }
    const tallest = Math.max(...seen.map(([own]) => own));
    seen.forEach(([, box], i) => assert.equal(box, seen[0][1] + Math.max(...seen.slice(0, i + 1).map(([o]) => o)) - seen[0][0], `read ${i}`));
    assert.equal(seen.at(-1)[1] - seen[0][1] + seen[0][0], tallest);
    s.screen = async () => askFixture("parts-1");
    s.statusDetail = async () => ASK_STATUS["parts-1"];
    w.v.askReadAt = 0;
    await w.v.poll();
    assert.ok(ids(w.v.askPanel(theme)).includes("pilot-ask-room"), "part 1 keeps the room of the taller parts");
  } finally { w.done(); }
});

test("Submit answers on the pilot's question shows no answering state", async () => {
  const w = partsView(["parts-submit"]);
  try {
    w.v.session().screen = async () => askFixture("parts-submit");
    w.v.session().statusDetail = async () => ASK_STATUS["parts-submit"];
    await w.v.poll();
    w.v.answer(0, w.fake);
    await w.settle();
    assert.equal(w.v.live.reading, undefined);
    assert.deepEqual(w.sleeps, []);
  } finally { w.done(); }
});

test("the pilot's Submit tab lists each answer, and Submit answers presses 1", async () => {
  const { v, pressed } = statusAskView(ASK_STATUS["parts-submit"].msg, askFixture("parts-submit"));
  await v.poll();
  assert.equal(v.live.submit, true);
  const panel = v.askPanel(theme);
  assert.ok(texts(panel).includes("The pilot asks · Submit"));
  assert.ok(texts(panel).includes("test/limits.test.js (Recommended)"));
  assert.equal(texts(walk(panel).find((e) => e.$id === "pilot-opt-0"))[0], "Submit answers");
  walk(panel).find((e) => e.$id === "pilot-opt-0").handlers.on_click({}, cx);
  await new Promise((r) => setTimeout(r, 1));
  assert.deepEqual(pressed, [["1"]]);
});

test("a click reads Herdr's full status, as Herdr's list of terminals has no question text, and presses the key", async () => {
  const { v, pressed } = statusAskView(ASK_STATUS["parts-1"].msg, askFixture("parts-1"));
  const s = v.session();
  s.info = async () => ({ state: "live", address: "t9", status: "blocked", statusInfo: { state: "blocked" } });
  s.statusDetail = async () => ASK_STATUS["parts-1"];
  await v.poll();
  assert.equal(v.live.current, 0);
  walk(v.askPanel(theme)).find((e) => e.$id === "pilot-opt-1").handlers.on_click({}, cx);
  await new Promise((r) => setTimeout(r, 1));
  assert.deepEqual(pressed, [["2"]]);
});

test("a click presses nothing when another part is on the screen by then", async () => {
  const { v, pressed } = statusAskView(ASK_STATUS["parts-1"].msg, askFixture("parts-1"));
  await v.poll();
  const panel = v.askPanel(theme);
  v.session().screen = async () => askFixture("parts-2");
  walk(panel).find((e) => e.$id === "pilot-opt-0").handlers.on_click({}, cx);
  await new Promise((r) => setTimeout(r, 1));
  assert.deepEqual(pressed, []);
  assert.match(v.editor.flash, /question changed/);
});

test("the pilot's parts with no options on the screen show the note and Chat, with no option buttons", async () => {
  const { v } = statusAskView("answer: Public API limits or the AI limits recheck? (Public API · AI recheck)", "  Ask  Scope   Order   Submit\n  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel\n");
  await v.poll();
  assert.equal(v.live.several, true);
  const panel = v.askPanel(theme);
  assert.ok(texts(panel).includes("Public API limits or the AI limits recheck?"));
  assert.ok(ids(panel).includes("pilot-ask-note"));
  assert.ok(ids(panel).includes("pilot-ask-chat"));
  assert.ok(!ids(panel).some((id) => id.startsWith("pilot-opt-")), "no option button");
});

test("the pilot's question with a label in parentheses gets a button for each option, with the screen's descriptions", async () => {
  const { v, pressed } = statusAskView(ASK_STATUS.recommended.msg, askFixture("recommended"));
  await v.poll();
  const panel = v.askPanel(theme);
  assert.ok(texts(panel).includes("Store"));
  assert.deepEqual(walk(panel).filter((e) => /^pilot-opt-/.test(e.$id ?? "")).map((e) => texts(e)[0]), ["Redis (Recommended)", "Memory", "Postgres"]);
  walk(panel).find((e) => e.$id === "pilot-opt-2").handlers.on_click({}, cx);
  await new Promise((r) => setTimeout(r, 1));
  assert.deepEqual(pressed, [["3"]]);
});

test("the pilot's question with several picks shows the note and Chat, and a new question reads the screen again", async () => {
  const { v, reads } = statusAskView("answer: Which acme-api suites should run? (unit · e2e)", PICKS);
  await v.poll();
  const panel = v.askPanel(theme);
  assert.ok(ids(panel).includes("pilot-ask-note"));
  assert.ok(!ids(panel).some((id) => id.startsWith("pilot-opt-")));
  const s = v.session();
  s.info = async () => ({ state: "live", address: "t9", status: "blocked", statusInfo: { state: "blocked", kind: "question", msg: "answer: Ship it? (yes · no)" } });
  s.screen = async () => { reads.push(1); return ONE; };
  await v.poll();
  assert.equal(reads.length, 2, "a new question reads the screen once more");
  assert.equal(v.live.several, false);
  assert.ok(ids(v.askPanel(theme)).includes("pilot-opt-0"));
});

/** The width of the prompt box's input row with the parts `fit` puts on it, and the text field at FIELD_MIN. */
function rowWidth(fit, o) {
  const small = (label) => 8 + buttonWidth(label, { small: true });
  let w = 14 + 5 + 16 + 8 + FIELD_MIN;
  if (!fit.above) w += (o.state ? 8 + fit.stateMax : 0) + (o.retry ? small("Try again") : 0) + (o.stop ? small("Stop") : 0);
  w += (fit.gear ? 36 : 0) + (fit.chat === "button" ? small("Chat") : fit.chat === "icon" ? 36 : 0);
  return w + (o.send ? 8 + buttonWidth(o.send) : 0);
}

test("at each canvas width from 320 to 1600, in each pilot state, the text field keeps 120 px and the row fits in the box", () => {
  const states = {
    "new answer": { state: true, chat: true },
    working: { state: true, wide: false },
    "a question": { state: true, pad: 12 },
    "a stop with Try again": { state: true, retry: true, chat: true, wide: true },
    "a retry with Stop": { state: true, stop: true, wide: true },
    images: { state: false },
    idle: { full: false },
  };
  for (let canvas = 320; canvas <= 1600; canvas += 20) {
    const width = PilotView.prototype.boxWidth({ width: canvas });
    for (const [name, base] of Object.entries(states)) {
      for (const send of ["", "Send", "Queue"]) {
        const o = { ...base, send: name === "images" ? send || "Send" : send };
        const fit = boxRow(width, o);
        const inner = width - 2 - 2 * (o.pad ?? 0);
        assert.equal(fit.field, FIELD_MIN, `${name}, ${send || "no text"}, canvas ${canvas}: the field`);
        assert.ok(rowWidth(fit, o) <= inner, `${name}, ${send || "no text"}, canvas ${canvas}: the row is ${rowWidth(fit, o)} px in ${inner}`);
        if (o.state && !fit.above) assert.ok(fit.stateMax >= 100, `${name}, canvas ${canvas}: the state text has ${fit.stateMax} px`);
      }
    }
  }
  assert.equal(boxRow(296, { state: true, chat: true, send: "Send" }).gear, false, "a 320 canvas hides the gear while Send shows");
  assert.equal(boxRow(296, { state: true, chat: true, send: "Send" }).chat, "icon");
  assert.equal(boxRow(296, { state: true, chat: true }).gear, true, "and shows it with no text");
  assert.deepEqual(boxRow(536, { state: true, chat: true, send: "Send" }), { above: true, stateMax: 0, gear: true, chat: "button", field: FIELD_MIN, width: 325, stack: false });
  assert.deepEqual(boxRow(536, { state: true, chat: true }), { above: false, stateMax: 220, gear: true, chat: "button", field: FIELD_MIN, width: 167, stack: false });
});

test("in a narrow box the pilot's state and Try again take their own line above the row; in a wide box they stay on the row", () => {
  const { v } = liveView([{ type: "user", message: { content: "go" } }], { state: "error" });
  v.live = { state: "error", agent: { kind: "error", text: "API Error: The response stopped arriving.", error: "server_error" } };
  const narrow = v.promptBox(theme, 296);
  const line = walk(narrow).find((e) => e.$id === "pilot-state-line");
  assert.ok(line, "a state line");
  assert.deepEqual(ids(line).filter((id) => id !== "pilot-state-line"), ["pilot-state", "pilot-try-again"]);
  assert.equal(v.boxLine, true);
  const wide = v.promptBox(theme, 800);
  assert.ok(!ids(wide).includes("pilot-state-line"));
  assert.ok(ids(wide).includes("pilot-state") && ids(wide).includes("pilot-try-again"));
  assert.equal(v.boxLine, false);
  const field = walk(narrow).find((e) => e.$id === "pilot-field");
  assert.deepEqual(field.calls.find((c) => c[0] === "min_w"), ["min_w", FIELD_MIN]);
});

test("an option over 36 characters is a row with its full label, and a chip is at most as wide as the question panel", async () => {
  const optsFor = async (label) => {
    const ask = { type: "assistant", message: { content: [{ type: "tool_use", id: "q1", name: "AskUserQuestion", input: { questions: [{ question: "Where does the 429 test go?", header: "Test file", multiSelect: false, options: [{ label, description: "Next to the handler" }, { label: "A new file", description: "" }] }] } }] } };
    const { v } = liveView([{ type: "user", message: { content: "plan the rest" } }, ask], { state: "blocked", kind: "question" });
    await v.poll();
    const box = v.promptBox(theme, 296);
    return [0, 1].map((i) => walk(box).find((e) => e.$id === `pilot-opt-${i}`));
  };
  const of = (el, name) => el.calls.find((c) => c[0] === name);
  const long = "tests/billing/export_rate_limit_test.go, next to the export handler tests in acme-api";
  const [row, second] = await optsFor(long);
  assert.deepEqual([texts(row), of(row, "tooltip"), of(row, "w_full") !== undefined], [[long], ["tooltip", "Next to the handler"], true]);
  assert.deepEqual([texts(second), of(second, "tooltip")], [["A new file"], undefined]);
  const chip = "tests/export_rate_limit_acme_test.go";
  assert.equal(chip.length, 36);
  const [cut, short] = await optsFor(chip);
  assert.deepEqual(of(cut, "max_w"), ["max_w", 270]);
  assert.deepEqual(of(cut, "tooltip"), ["tooltip", `${chip} · Next to the handler`]);
  assert.deepEqual(of(short, "tooltip"), ["tooltip", "A new file"]);
});

test("a cut send shows its cut on its card, and a cut of another field goes in the note line", async () => {
  reset();
  const paths = pilotPaths("/d", "shop");
  const sends = [{ request: "limits-request", text: "AC34 short" }, { request: "limits-request", text: "x".repeat(8551) }];
  fakeFiles({ [paths.status]: JSON.stringify({ turn: 2, state: "done", workflow: "", summary: "s".repeat(642), sends }) });
  const session = { paths, turn: 2 };
  const editor = { history: { now: flow }, canvasSlug: "shop", flash: "", runs: () => [], prepare() {}, route: async () => {} };
  const a = new PilotView({ editor, session: () => session });
  assert.equal(await a.pending(session), true);
  assert.equal(a.routes[1].text.length, 8000);
  const { walk } = await import("gpui-kit");
  const texts = walk(a.routeCards(new Proxy({}, { get: (_t, k) => `#${String(k)}` }))).flatMap((e) => e.kids.filter((k) => typeof k === "string"));
  assert.equal(texts.filter((t) => t === "Cut: 551 characters over the 8000 limit").length, 1);
  assert.match(a.routeNote, /^The summary is cut: 42 characters over the 600 limit\.$/);
  assert.doesNotMatch(a.routeNote, /Send 2/);
});

/**
 * A review of a draft of the Shop API canvas (shop) that removes the Theme workflow, with `deletes` for runs 12 and 14
 * of Theme and run 15 of Limits. `fail` makes a delete throw.
 */
async function removeView({ fail = null, deletes = [{ run: "12" }, { run: "14", force: true }, { run: "15" }] } = {}) {
  reset();
  const { diffFlows } = await import("../mods/agent-flows/diff.js");
  const { parseStatus } = await import("../mods/agent-flows/pilot.js");
  const paths = pilotPaths("/d", "shop");
  const { files } = fakeFiles({ "/d/workflows/shop.json": JSON.stringify(flow), [`${paths.drafts}/shop.json`]: "{}" });
  const runs = [
    { ...run("12", "theme-request"), status: "done", where: "worktree" },
    { ...run("14", "theme-request"), status: "stopped", where: "worktree" },
    { ...run("15", "limits-request"), status: "running", where: "worktree" },
  ];
  const routed = [];
  const editor = {
    history: { now: flow }, canvasSlug: "shop", slug: "shop", dir: "/d/workflows", source: "yours", dirty: false, flash: "", spaces: [], presets: [],
    list: [{ slug: "shop", source: "yours" }], runs: () => runs, prepare() {}, load: async () => {}, open: async () => {}, savePreset: async () => {},
    route: async (x) => {
      routed.push(x);
      if (fail?.(x)) throw new Error(`Run #${x.run} is not deleted: its worktree /wt/${x.run} has uncommitted changes in a.js.`);
    },
  };
  const draft = { ...flow, nodes: flow.nodes.filter((n) => !n.id.startsWith("theme")), wires: flow.wires.filter((w) => w.id !== "w2") };
  const view = new PilotView({ editor, session: () => ({ paths, turn: 3 }) });
  const changes = diffFlows(flow, draft, []);
  Object.assign(view, { phase: "review", turn: 3, slug: "shop", base: flow, draft, changes, kept: new Set(changes.map((c) => c.id)), status: parseStatus(JSON.stringify({ turn: 3, state: "done", workflow: "shop", deletes })) });
  return { view, editor, routed, runs, files, changes };
}

test("Keep deletes the runs of the Request it removes, one at a time with their force, and leaves a run of a Request it keeps", async () => {
  const { view, editor, routed, files } = await removeView();
  await view.keep(cx);
  assert.deepEqual(routed, [{ action: "delete", run: "12", force: false }, { action: "delete", run: "14", force: true }]);
  assert.ok(!JSON.parse(files.get("/d/workflows/shop.json")).nodes.some((n) => n.id === "theme-request"), "the canvas is written first");
  assert.equal(editor.flash, "Saved Shop API. Deleted runs #12, #14.");
  reset();
});

test("Keep deletes no run when the person drops the removal of the Request, and Discard deletes none", async () => {
  const { view, routed, changes } = await removeView();
  view.kept.delete(changes.find((c) => c.node === "theme-request").id);
  assert.equal(view.deleteLine(), null, "the review line goes");
  await view.keep(cx).catch(() => {});
  assert.deepEqual(routed, []);
  const second = await removeView();
  await second.view.discard();
  assert.deepEqual(second.routed, []);
  reset();
});

test("a delete that is refused goes in the flash after Saved, with its run number and reason, and the next one still runs", async () => {
  const { view, editor, routed } = await removeView({ fail: (x) => x.run === "12" });
  await view.keep(cx);
  assert.deepEqual(routed.map((x) => x.run), ["12", "14"]);
  assert.equal(editor.flash, "Saved Shop API. Deleted run #14. Run #12 is not deleted: its worktree /wt/12 has uncommitted changes in a.js.");
  reset();
});

test("the change list's footer says what Keep deletes, with each run's state now and the runs with force", async () => {
  const { deletesWords } = await import("../mods/agent-flows/pilotview.js");
  const { view, runs } = await removeView();
  assert.deepEqual(view.deleteLine(), { text: 'Keep deletes runs #12 and #14 (with uncommitted changes) of Request "Theme", with their worktrees and local branches.', rest: "Their remote branches and pull requests stay." });
  runs[0].status = "running";
  const line = view.deleteLine().text;
  assert.match(line, /#12 \(running\) and #14/, "a run that became active after the draft shows running");
  const list = view.changeList(theme, { width: 1000, height: 800 }, []);
  assert.ok(texts(list).includes(line));
  assert.ok(texts(list).includes("Their remote branches and pull requests stay."));
  assert.deepEqual(deletesWords([{ number: 20, status: "needs", force: false, folder: true, request: "Limits" }]), { text: 'Keep deletes run #20 (needs you) of Request "Limits".', rest: "" });
  assert.equal(deletesWords([]), null);
  reset();
});

test("with no draft, the review line is empty and asks for no merge", async () => {
  const { view } = await removeView();
  Object.assign(view, { draft: null, phase: "idle" });
  assert.equal(view.deleteLine(), null);
  view.base = null;
  assert.deepEqual(view.deletesFor(), []);
  reset();
});

test("cards of turn 10, then the pilot writes turn 11: the cards show turn 11, turn 10 is handled with no send, and Send sends turn 11 once", async () => {
  const runs = [run("68", "limits-request")];
  const turn10 = [{ run: "68", node: "limits-builder", text: "Plan the open gaps of the quota review." }];
  const turn11 = [{ run: "68", node: "limits-builder", text: "Plan the open gaps of the quota review. Keep it all in one pull request." }];
  const { files, paths, started, view, session } = setup(turn10, { runs });
  const { parseStatus } = await import("../mods/agent-flows/pilot.js");
  session.read = async () => ({ live: true, agent: "done", status: parseStatus(files.get(paths.status)) });
  files.set(paths.status, JSON.stringify({ turn: 10, state: "done", workflow: "", sends: turn10 }));
  const a = Object.assign(view(), { turn: 10 });
  await a.routeSends(turn10, session);
  assert.equal(a.phase, "route");
  assert.equal(await a.pollState(session), false, "the same turn changes nothing");
  files.set(paths.status, JSON.stringify({ turn: 11, state: "done", workflow: "", sends: turn11 }));
  assert.equal(await a.pollState(session), true);
  assert.equal(a.phase, "route");
  assert.equal(a.turn, 11);
  assert.deepEqual(a.routes.map((r) => r.text), [turn11[0].text]);
  assert.match(a.routeNote, /The pilot changed its sends in turn 11: these cards replace the cards of turn 10 that were not sent\./);
  assert.deepEqual(started, [], "turn 10 is not sent");
  await a.sendAll();
  await a.sendAll();
  assert.deepEqual(started, [`68/limits-builder: ${turn11[0].text}`]);
  const seen = JSON.parse(files.get(`${paths.dir}/seen.json`));
  assert.equal(seen.turn, 11);
  assert.equal(seen.sent, undefined);
  assert.deepEqual(seen.recent.map((x) => [x.run, x.node, x.turn]), [["68", "limits-builder", 11]]);
  await a.pollState(session);
  assert.equal(a.phase, "idle", "turn 10's cards do not come back");
});

test("a later turn while the cards send waits until the send is done", async () => {
  const runs = [run("68", "limits-request")];
  const turn10 = [{ run: "68", node: "limits-builder", text: "Plan the open gaps." }];
  const { files, paths, view, session } = setup(turn10, { runs });
  files.set(paths.status, JSON.stringify({ turn: 11, state: "done", workflow: "", sends: turn10 }));
  const a = Object.assign(view(), { turn: 10 });
  await a.routeSends(turn10, session);
  session.sendingParts = true;
  await a.pollState(session);
  assert.equal(a.turn, 10);
  assert.equal(a.phase, "route");
});

/** Turn 11's card to run 68's Builder, after turn 10's part went to that node `ago` ms before. */
async function repeatSetup(ago = 3000, turn = 10) {
  const runs = [run("68", "limits-request")];
  const turn11 = [{ run: "68", node: "limits-builder", text: "Plan the open gaps of the quota review. Keep it all in one pull request." }, { request: "theme-request", text: "Fix the typo on the pricing page." }];
  const out = setup(turn11, { runs });
  out.files.set(`${out.paths.dir}/seen.json`, JSON.stringify({ turn: 10, recent: [{ run: "68", node: "limits-builder", at: Date.now() - ago, turn }] }));
  out.files.set(out.paths.status, JSON.stringify({ turn: 11, state: "done", workflow: "", sends: turn11 }));
  const a = Object.assign(out.view(), { turn: 11 });
  await a.routeSends(turn11, out.session);
  return { ...out, a, turn11 };
}

test("turn 11's card to the node that got turn 10's part 3 s ago shows the warning, and the first Send routes nothing", async () => {
  const { a, started, files, paths } = await repeatSetup();
  assert.equal(a.repeats().length, 1);
  assert.equal(a.repeats()[0].index, 0);
  const all = texts(a.routeCards(theme));
  assert.ok(all.includes("⚠ Run #68 Builder got a send 3 s ago, from turn 10. Send this one too only when it is new work."), all.join(" | "));
  assert.ok(all.includes("Send both  ⌘↵"));
  await a.sendAll();
  assert.deepEqual(started, [], "the first Send routes nothing");
  assert.equal(a.again, true);
  const after = texts(a.routeCards(theme));
  assert.ok(after.includes("Send again  ⌘↵"));
  assert.ok(after.includes("Click again to send it to the Builder a second time."));
  await a.sendAll();
  assert.deepEqual(started, ["68/limits-builder: Plan the open gaps of the quota review. Keep it all in one pull request.", "theme-request: Fix the typo on the pricing page."]);
  const seen = JSON.parse(files.get(`${paths.dir}/seen.json`));
  assert.deepEqual(seen.recent.map((x) => [x.node, x.turn]), [["limits-builder", 10], ["limits-builder", 11]], "the list keeps the older entry and adds the new part; a new run is not in it");
});

test("a card shows no warning after a minute, for a part of its own turn, or once it moves to another place", async () => {
  assert.equal((await repeatSetup(61000)).a.repeats().length, 0, "a send over a minute ago");
  assert.equal((await repeatSetup(3000, 11)).a.repeats().length, 0, "a part of the same turn");
  const { a, started } = await repeatSetup();
  await a.sendAll();
  assert.equal(a.again, true);
  const { findId } = await import("gpui-kit");
  a.moveTo(a.routes[0], a.turn, "request:limits-request");
  assert.equal(a.again, false, "a move puts Send back");
  assert.equal(a.repeats().length, 0);
  await a.sendAll();
  assert.equal(started.length, 2);
});

test("markSeen and markPart keep the recent list, and drop entries older than a minute", async () => {
  const { a, files, paths, session } = await repeatSetup();
  files.set(`${paths.dir}/seen.json`, JSON.stringify({ turn: 10, recent: [{ run: "68", node: "limits-builder", at: Date.now() - 3000, turn: 10 }, { run: "5", node: "x", at: Date.now() - 120000, turn: 9 }] }));
  a.reset();
  await session.ledger.tail;
  const seen = JSON.parse(files.get(`${paths.dir}/seen.json`));
  assert.equal(seen.turn, 11);
  assert.deepEqual(seen.recent.map((x) => x.run), ["68"]);
});

test("cards of turn 10, turn 11 with no sends, then turn 12 with sends: turn 12's cards have no replace note", async () => {
  const runs = [run("68", "limits-request")];
  const turn10 = [{ run: "68", node: "limits-builder", text: "Plan the open gaps of the quota review." }];
  const turn12 = [{ run: "68", node: "limits-builder", text: "Add a 429 test for the burst window." }];
  const { files, paths, view, session } = setup(turn10, { runs });
  const { parseStatus } = await import("../mods/agent-flows/pilot.js");
  session.read = async () => ({ live: true, agent: "done", status: parseStatus(files.get(paths.status)) });
  files.set(paths.status, JSON.stringify({ turn: 10, state: "done", workflow: "", sends: turn10 }));
  const a = Object.assign(view(), { turn: 10, seenTurn: 10 });
  await a.routeSends(turn10, session);
  files.set(paths.status, JSON.stringify({ turn: 11, state: "done", workflow: "", sends: [], summary: "An answer only." }));
  await a.pollState(session);
  assert.equal(a.turn, 11);
  assert.equal(a.phase, "idle");
  files.set(paths.status, JSON.stringify({ turn: 12, state: "done", workflow: "", sends: turn12 }));
  await a.pollState(session);
  assert.equal(a.turn, 12);
  assert.equal(a.phase, "route");
  assert.deepEqual(a.routes.map((r) => r.text), [turn12[0].text]);
  assert.doesNotMatch(a.routeNote, /changed its sends/);
});

/** A view of turn 2's send to run 90's Builder, in a canvas tab whose runner has not read the saved runs yet. */
async function loadingSetup() {
  const runs = [];
  const sends = [{ run: "90", node: "limits-builder", text: "Add the 429 test for the burst window." }];
  const out = setup(sends, { runs });
  let loaded = false;
  Object.assign(out.editor, { slug: "shop", runsLoaded: () => loaded });
  const { parseStatus } = await import("../mods/agent-flows/pilot.js");
  out.session.read = async () => ({ live: true, agent: "done", status: parseStatus(out.files.get(out.paths.status)) });
  const load = () => {
    runs.push(run("90", "limits-request"));
    loaded = true;
  };
  return { ...out, runs, sends, load, unload: () => { runs.length = 0; loaded = false; } };
}

test("after a reload, a send to run 90's Builder waits for the saved runs, then shows as a card with no note", async () => {
  const { view, session, load } = await loadingSetup();
  const a = view();
  await a.pollState(session);
  assert.equal(a.phase, "idle");
  assert.deepEqual(a.routes ?? [], []);
  assert.equal(a.error, "");
  assert.equal(a.routeNote ?? "", "");
  load();
  assert.equal(await a.pollState(session), true);
  assert.equal(a.phase, "route");
  assert.deepEqual(a.routes.map((r) => [r.text, r.pick]), [["Add the 429 test for the burst window.", "run:90:limits-builder"]]);
  assert.equal(a.error, "");
  assert.equal(a.routeNote, "");
});

test("a turn that ends with a send while the runner loads stays working past 8 s, then shows the card", async () => {
  const { view, session, load } = await loadingSetup();
  const a = Object.assign(view(), { phase: "working", started: Date.now() - 60000, seenTurn: 2 });
  await a.pollState(session);
  await a.pollState(session);
  assert.equal(a.phase, "working");
  assert.deepEqual(a.routes ?? [], []);
  assert.equal(a.error, "");
  load();
  await a.pollState(session);
  assert.equal(a.phase, "route");
  assert.deepEqual(a.routes.map((r) => r.text), ["Add the 429 test for the burst window."]);
  assert.equal(a.error, "");
  assert.equal(a.routeNote, "");
});

test("the cards keep their run while the runner reads the saved runs again, and no card goes as gone", async () => {
  const { view, session, sends, load, unload } = await loadingSetup();
  load();
  const a = view();
  await a.routeSends(sends, session);
  assert.equal(a.phase, "route");
  unload();
  assert.equal(await a.refreshRoutes(session), false);
  assert.equal(a.routes.length, 1);
  assert.equal(a.phase, "route");
  assert.equal(a.error, "");
  load();
  await a.refreshRoutes(session);
  assert.deepEqual(a.routes.map((r) => r.pick), ["run:90:limits-builder"]);
  assert.equal(a.error, "");
  assert.equal(a.routeNote, "");
});

/** What the Textarea does on a key: puts "\n" at the end of `text`, then fires submit with the key's modifiers. */
function press(v, text, mods = {}) {
  v.input.set_value(`${text}\n`);
  v.input.handlers.submit({ shift: false, secondary: false, ...mods }, cx);
}

test("the prompt box is a Textarea of 1 to 8 lines, made with the view and not in render", async () => {
  const { states } = await import("gpui-base");
  const { v } = pasteView();
  assert.equal(v.multiLine, true);
  assert.equal(v.input.kind, "textarea");
  assert.equal(v.input.options.rows, 1);
  const made = states.made;
  for (let i = 0; i < 3; i += 1) v.promptBox(theme, 560);
  v.input.set_value("one\ntwo\nthree");
  v.promptBox(theme, 560);
  assert.equal(states.made, made, "render makes no text state: Herdr refuses one there");
  assert.ok(walk(v.promptBox(theme, 560)).some((e) => e.kind === "textarea"));
});

test("Enter sends the text with its new lines as one message; Shift+Enter keeps the new line and sends nothing", async () => {
  const { v, sent } = pasteView();
  press(v, "one", { shift: true });
  assert.equal(v.input.value(), "one\n", "Shift+Enter keeps its new line");
  press(v, "one\ntwo", { shift: true });
  assert.equal(v.input.value(), "one\ntwo\n");
  await settle();
  assert.deepEqual(sent, [], "Shift+Enter sends nothing");
  press(v, "one\ntwo\nthree");
  await settle();
  assert.deepEqual(sent, ["one\ntwo\nthree"]);
  assert.equal(v.input.value(), "");
});

test("Enter takes out the new line it put in at the cursor, not the last one", async () => {
  const { v, sent } = pasteView();
  v.input.set_value("one\n\ntwo");
  v.input.set_selected_range({ start: 4, end: 4 });
  v.input.handlers.submit({ shift: false, secondary: false }, cx);
  await settle();
  assert.deepEqual(sent, ["one\ntwo"]);
});

test("a box with only new lines and no image sends nothing; with an image it sends the image", async () => {
  const { v, sent } = pasteView();
  press(v, "\n\n");
  await settle();
  assert.deepEqual(sent, []);
  v.input.handlers.paste_other(null, cx);
  await settle();
  press(v, "");
  await settle();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^\/d\/pilot\/shop\/images\/\S+-1\.png$/);
});

test("on a Herdr with no Textarea, the box is the one-line Input, and Enter sends as before", async () => {
  const base = await import("gpui-base");
  const kit = { InputState: base.InputState };
  const { promptField } = await import("../mods/agent-flows/pilotview.js");
  const f = promptField("Ask", kit);
  assert.equal(f.multiLine, false);
  assert.equal(f.input.kind, "input");
  assert.equal(promptField("Ask", { ...kit, TextareaState: base.TextareaState }).multiLine, false, "the state alone is not enough");
  const { v, sent } = pasteView();
  Object.assign(v, promptField("Ask", kit));
  v.input.on("submit", (e, cx) => v.submitted(e, cx));
  assert.ok(walk(v.promptBox(theme, 560)).some((e) => e.kind === "input"));
  v.input.set_value("one line");
  v.input.handlers.submit({ shift: false, secondary: false }, cx);
  await settle();
  assert.deepEqual(sent, ["one line"]);
});

test("Ctrl+J is bound once in the field's own key context, and its action puts one new line in the Textarea", async () => {
  const { pilotBindings, NEWLINE_ACTION } = await import("../mods/agent-flows/pilotview.js");
  const base = await import("gpui-base");
  assert.deepEqual(pilotBindings(), [{ keystroke: "ctrl-j", action: NEWLINE_ACTION, context: "AgentFlowsPilotBox > Input" }]);
  assert.deepEqual(pilotBindings({ InputState: base.InputState }), [], "no binding on a Herdr with no Textarea");
  const { v } = pasteView();
  v.input.set_value("one");
  const { findId } = await import("gpui-kit");
  const field = findId(v.promptBox(theme, 560), "pilot-field");
  assert.ok(field.calls.some((c) => c[0] === "key_context" && c[1] === "AgentFlowsPilotBox"));
  assert.ok(field.calls.some((c) => c[0] === "on_action" && c[1] === NEWLINE_ACTION));
  field.handlers.on_action(null, cx);
  assert.equal(v.input.value(), "one\n");
  v.input.set_value("one\ntwo");
  field.handlers.on_action(null, cx);
  assert.equal(v.input.value(), "one\ntwo\n", "one new line each press");
});

test("the field grows beside the buttons: at 1, 2 and 8 lines the field, gear, Chat and Send are in one row, with the agent icon on the top line", async () => {
  const { findId } = await import("gpui-kit");
  const { v } = pasteView();
  v.stateWords = () => ({ text: "", chat: true });
  const radius = (box) => box.calls.filter((c) => c[0] === "rounded").at(-1)[1];
  const lines = (n) => Array.from({ length: n }, (_, i) => `Line ${i + 1} of the acme-api rate limit request.`).join("\n");
  for (const n of [1, 2, 8]) {
    v.input.set_value(lines(n));
    const box = findId(v.promptBox(theme, 560), "pilot-box");
    const row = box.kids.find((k) => k && findId(k, "pilot-agent"));
    for (const id of ["pilot-field", "pilot-gear", "pilot-chat-now", "pilot-send"]) assert.ok(findId(row, id), `${n} lines: ${id} is in the row`);
    assert.equal(findId(box, "pilot-row-gap"), null, `${n} lines: no gap in place of the field`);
    assert.equal(box.kids.filter((k) => k && findId(k, "pilot-field")).length, 1, `${n} lines: the field is only in the row`);
    assert.equal(radius(box), 22, `${n} lines: the corners stay 22`);
    assert.ok(row.calls.some((c) => c[0] === "items_end"), "the buttons sit on the last line");
    assert.ok(findId(row, "pilot-agent").calls.some((c) => c[0] === "self_start"), "the agent icon sits on the first line");
    assert.equal(v.stacked(560), false);
  }
});

test("typing never switches the layout: a text of any length stays in the row of a wide box, and stays stacked in a box too narrow for the field", async () => {
  const { findId } = await import("gpui-kit");
  const { v } = pasteView();
  for (const width of [560, 336, 226]) {
    const stacked = width < 278;
    for (let n = 0; n <= 400; n += 10) {
      v.input.set_value("x".repeat(n));
      const box = findId(v.promptBox(theme, width), "pilot-box");
      assert.equal(v.stacked(width), stacked, `${n} characters in ${width}`);
      assert.equal(Boolean(findId(box, "pilot-row-gap")), stacked, `${n} characters in ${width}: the row's gap`);
    }
  }
});

test("boxRow stacks only a box too narrow for the field, the same for every send, state and button", () => {
  const options = [];
  for (const send of ["", "Send", "Queue"]) {
    for (const state of [false, true]) {
      for (const more of [{}, { retry: true, chat: true, wide: true }, { stop: true }, { chat: true }, { full: false }]) options.push({ send, state, ...more });
    }
  }
  for (const o of options) {
    for (const width of [278, 296, 336, 536, 560]) assert.equal(boxRow(width, o).stack, false, `${width}, ${JSON.stringify(o)}`);
    for (const width of [200, 226, 277]) assert.equal(boxRow(width, o).stack, true, `${width}, ${JSON.stringify(o)}`);
    assert.equal(boxRow(266, { ...o, pad: 12 }).stack, false, "a padded box hides the chat icon, so it keeps the row to 266");
    assert.equal(boxRow(265, { ...o, pad: 12 }).stack, true);
  }
  assert.equal(boxRow(226, { send: "Send" }).field, 0, "a stacked box's row has no field");
});

test("in a narrow box the state keeps the line above at every line count, as in run 49", async () => {
  const { findId } = await import("gpui-kit");
  const { v } = pasteView();
  v.stateWords = () => ({ text: "Working", ink: "#e5b440", dot: true });
  v.agent = "working";
  for (const text of ["Add a limit", "Add a per-key rate limit to acme-api.\nUse the Redis client in src/cache."]) {
    v.input.set_value(text);
    const box = findId(v.promptBox(theme, 336), "pilot-box");
    assert.ok(findId(box, "pilot-state-line"), `${text.split("\n").length} lines: the state line above`);
    const row = box.kids.find((k) => k && findId(k, "pilot-agent"));
    assert.equal(findId(row, "pilot-state"), null, "the state is not in the row");
    assert.ok(findId(row, "pilot-field"), "the field is in the row");
  }
});

test("textRows counts the lines of the text and the rows a long line wraps to, at most 8", async () => {
  const { textRows, MAX_LINES } = await import("../mods/agent-flows/pilotview.js");
  assert.equal(textRows("", 534), 1);
  assert.equal(textRows("one", 534), 1);
  assert.equal(textRows("one\ntwo\nthree", 534), 3);
  assert.equal(textRows("a\n\nb", 534), 3, "an empty line is a line");
  assert.equal(textRows("x".repeat(100), 350), 2, "100 characters at 7 px wrap once in 350 px");
  assert.equal(textRows(`${"x".repeat(160)}\nshort`, 350), 5, "a line of 160 characters takes 4 rows");
  assert.equal(textRows(Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n"), 534), MAX_LINES);
});

test("boxHeight: in the row each line past the first adds a row (measured in Herdr: 44, 65 and 191 pt at 1, 2 and 8 lines); a stacked box adds 16 and its lines", async () => {
  const { ROW_H } = await import("../mods/agent-flows/pilotview.js");
  const { v, editor } = pasteView();
  const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");
  editor.size = { width: 800, height: 600 };
  v.input.set_value("");
  assert.equal(v.boxHeight(), 46);
  v.input.set_value("Add a per-key rate limit to acme-api.");
  assert.equal(v.boxHeight(), 46, "one line: as before");
  v.input.set_value(lines(2));
  assert.equal(v.boxHeight(), 46 + ROW_H);
  v.input.set_value(lines(8));
  assert.equal(v.boxHeight(), 46 + 7 * ROW_H);
  v.input.set_value(lines(20));
  assert.equal(v.boxHeight(), 46 + 7 * ROW_H, "20 lines count as 8: the rest scrolls");
  v.input.set_value("x".repeat(60));
  assert.equal(v.rows(560), 2, "60 characters wrap once in the row's field");
  assert.equal(v.boxHeight(), 46 + ROW_H);
  editor.size = { width: 250, height: 600 };
  const width = v.boxWidth(editor.size);
  assert.equal(v.stacked(width), true, "a 250 canvas has a box of 226: stacked");
  for (const [n, rows] of [[1, 1], [2, 2], [8, 8], [20, 8]]) {
    v.input.set_value(lines(n));
    assert.equal(v.boxHeight(), 46 + 16 + rows * ROW_H, `stacked, ${n} lines`);
  }
  v.input.set_value("");
  assert.equal(v.boxHeight(), 46 + 16 + ROW_H, "a stacked box is stacked when empty too");
  editor.size = { width: 800, height: 600 };
  v.multiLine = false;
  v.input.set_value(lines(3));
  assert.equal(v.boxHeight(), 46, "the one-line field never grows");
});

test("rows counts the lines at the field's width in the last render, with the state on the row", async () => {
  const { v } = pasteView();
  v.input.set_value("x".repeat(60));
  v.promptBox(theme, 560);
  const field = v.lastRow.field;
  assert.ok(field > 340 && field < 400, `the field is ${field} px in a box of 560`);
  assert.equal(v.rows(560), 2);
  v.stateWords = () => ({ text: "Working", ink: "#e5b440", dot: true });
  v.agent = "working";
  v.promptBox(theme, 560);
  assert.ok(v.lastRow.field < field && v.lastRow.field > field - 120, "the state text takes its own width from the field, not all of stateMax");
});

test("switching the pilot from Claude to Antigravity clears Claude's cached weekly limit error", async () => {
  const limitLine = { type: "assistant", isApiErrorMessage: true, timestamp: "2026-12-21T12:00:00Z", message: { content: [{ type: "text", text: "You've hit your weekly limit · resets Dec 24 at 5pm (UTC)" }] } };
  const { v } = liveView([limitLine], { state: "done" });
  v.session().running = async () => ({ runtime: "claude", model: "opus", effort: "high", permission: "auto" });
  await v.poll();
  assert.equal(v.live?.state, "error");
  v.session().terminal = "t99";
  v.session().running = async () => ({ runtime: "antigravity", model: "gemini-4-neon", effort: "high", permission: "auto" });
  v.session().transcriptTail = async () => null;
  await v.poll();
  assert.notEqual(v.live?.state, "error", "old Claude weekly limit error is cleared after switching to Antigravity");
  assert.equal(v.liveEntries.length, 0);
});

/** A review setup for moving an existing canvas `shop` from open space `api` (s1) to `targetSpace` (or clearing space). */
async function spaceMoveView({ targetSpace = { name: "docs" }, openSpaces = null, panesList = [], openNewSpace = true, failOpen = false, deletes = [] } = {}) {
  reset();
  const { diffFlows } = await import("../mods/agent-flows/diff.js");
  const { parseStatus } = await import("../mods/agent-flows/pilot.js");
  const savedFlow = { ...flow, space: { name: "api", id: "s1" } };
  const draftFlow = targetSpace === null ? { ...flow } : { ...flow, space: targetSpace };
  if (targetSpace === null) delete draftFlow.space;
  const paths = pilotPaths("/d", "shop");
  const { files } = fakeFiles({ "/d/workflows/shop.json": JSON.stringify(savedFlow), [`${paths.drafts}/shop.json`]: JSON.stringify(draftFlow) });
  const liveSpaces = openSpaces ?? [
    { id: "s1", name: "api", folder: "/w/acme-api", machine: null, active: true, tabs: [{ id: "tab-old", name: "Shop API", active: true }, { id: "tab-term", name: "Shop API", active: false }] },
    { id: "s2", name: "web", folder: "/w/acme-web", machine: null, active: false, tabs: [] },
  ];
  const events = [];
  host.spaces = () => liveSpaces;
  host.panes = () => panesList;
  host.run = (cmd, args) => {
    events.push([cmd, args]);
    if (cmd === "space.new" && openNewSpace && !failOpen) {
      liveSpaces.push({ id: "s-new", name: args.name, folder: args.folder, machine: null, active: true, tabs: [] });
    }
  };
  const session = { paths, turn: 3, spaceId: "s1", folder: "/w/acme-api", canvasName: "Shop API" };
  let openedItem = null;
  let loadedCount = 0;
  const runs = deletes.length ? [{ ...run("12", "theme-request"), status: "done", where: "worktree" }] : [];
  const editor = {
    history: { now: savedFlow }, canvasSlug: "shop", slug: "shop", dir: "/d/workflows", source: "yours", dirty: false, flash: "", presets: [],
    get spaces() { return liveSpaces; },
    list: [{ slug: "shop", source: "yours", dir: "/d/workflows", name: "Shop API", space: savedFlow.space }],
    runs: () => runs, prepare() {},
    load: async () => {
      loadedCount += 1;
      const disk = parse(files.get("/d/workflows/shop.json") ?? "").flow;
      editor.list = [{ slug: "shop", source: "yours", dir: "/d/workflows", name: disk?.name || "Shop API", space: disk?.space ?? null }];
    },
    open: async (item) => { openedItem = item; editor.flash = ""; },
    savePreset: async () => {},
    route: async (x) => { events.push(["route", x]); },
  };
  const draft = deletes.length ? { ...draftFlow, nodes: draftFlow.nodes.filter((n) => !n.id.startsWith("theme")), wires: draftFlow.wires.filter((w) => w.id !== "w2") } : draftFlow;
  const changes = diffFlows(savedFlow, draft, []);
  const view = new PilotView({ editor, session: () => session });
  Object.assign(view, {
    phase: "review", turn: 3, slug: "shop", base: savedFlow, draft, changes,
    kept: new Set(changes.map((c) => c.id)),
    status: parseStatus(JSON.stringify({ turn: 3, state: "done", workflow: "shop", reasons: { "flow:space": "Move to target space." }, deletes })),
  });
  const waitCx = { spawn: (f) => f(waitCx), notify() {}, sleep: async () => {} };
  return { view, editor, session, files, events, liveSpaces, waitCx, getOpenedItem: () => openedItem, getLoadedCount: () => loadedCount };
}

test("reviewBar reads merged() so space move notes reflect kept vs dropped flow:space and Keep disables when dropped", async () => {
  const { findId } = await import("gpui-kit");
  const toNew = await spaceMoveView({ targetSpace: { name: "docs" } });
  let bar = toNew.view.reviewBar(theme, []);
  assert.ok(texts(bar).includes("Makes the space docs in /w/acme-api, and moves the canvas tab there"));
  assert.ok(Boolean(findId(bar, "pilot-keep").handlers.on_click), "Keep is enabled when flow:space is kept");
  toNew.view.kept.delete("flow:space");
  bar = toNew.view.reviewBar(theme, []);
  assert.ok(!texts(bar).some((t) => /Makes the space|Moves the canvas tab|no space/.test(t)), "dropping flow:space clears the space note");
  assert.ok(!findId(bar, "pilot-keep").handlers.on_click, "Keep disables when kept.size is 0");
  assert.ok(findId(bar, "pilot-keep").calls.some((c) => c[0] === "opacity" && c[1] === 0.5), "Keep dims when disabled");

  const toOpen = await spaceMoveView({ targetSpace: { name: "web" } });
  bar = toOpen.view.reviewBar(theme, []);
  assert.ok(texts(bar).includes("Moves the canvas tab to web"));

  const cleared = await spaceMoveView({ targetSpace: null });
  bar = cleared.view.reviewBar(theme, []);
  assert.ok(texts(bar).includes("no space: it saves as a template"));
  cleared.view.kept.delete("flow:space");
  bar = cleared.view.reviewBar(theme, []);
  assert.ok(!texts(bar).includes("no space: it saves as a template"));
  reset();
});

test("keep moves an existing canvas to a new space with one space.new call, records space.id, opens the tab, closes only the agent-flows old tab, and updates pilot state", async () => {
  const panesList = [
    { pane: "p-canvas", tab: "tab-old", mod: "agent-flows", terminal: null },
    { pane: "p-term", tab: "tab-term", mod: null, terminal: "t1" },
  ];
  const { view, editor, session, files, events, waitCx } = await spaceMoveView({ targetSpace: { name: "docs", id: "s1" }, panesList });
  await view.keep(waitCx);
  const spaceNews = events.filter(([c]) => c === "space.new");
  assert.equal(spaceNews.length, 1, "one space.new call, no duplicate");
  assert.deepEqual(spaceNews[0][1], { name: "docs", folder: "/w/acme-api", focus: true });
  const saved = JSON.parse(files.get("/d/workflows/shop.json"));
  assert.deepEqual(saved.space, { name: "docs", id: "s-new" });
  assert.deepEqual(editor.list[0].space, { name: "docs", id: "s-new" }, "e.load reloaded the new space.id");
  assert.ok(events.some(([c, a]) => c === "tab.new" && a.space === "s-new" && a.name === "Shop API" && a.props?.canvas === "shop"));
  const closed = events.filter(([c]) => c === "tab.close").map(([, a]) => a);
  assert.deepEqual(closed, [{ id: "tab-old", confirmed: true }], "only the agent-flows tab closes, not the same-named terminal tab");
  assert.equal(session.spaceId, "s-new");
  assert.equal(session.folder, "/w/acme-api");
  assert.equal(session.canvasName, "Shop API");
  reset();
});

test("keep moves an existing canvas to another open space, runs deletes before closing the old tab, and updates pilot spaceId", async () => {
  const { view, session, files, events, waitCx } = await spaceMoveView({ targetSpace: { name: "web" }, deletes: [{ run: "12" }] });
  await view.keep(waitCx);
  assert.equal(events.filter(([c]) => c === "space.new").length, 0);
  assert.deepEqual(JSON.parse(files.get("/d/workflows/shop.json")).space, { name: "web", id: "s2" });
  const routeIdx = events.findIndex(([c, a]) => c === "route" && a.action === "delete" && a.run === "12");
  const closeIdx = events.findIndex(([c]) => c === "tab.close");
  assert.ok(routeIdx >= 0 && closeIdx > routeIdx, "deletes finish before tab.close");
  assert.equal(session.spaceId, "s2");
  reset();
});

test("keep keeps the old tab open and reloads it when openCanvas fails", async () => {
  const { view, editor, events, waitCx, getOpenedItem } = await spaceMoveView({ targetSpace: { name: "docs" }, failOpen: true });
  await view.keep(waitCx);
  assert.equal(events.filter(([c]) => c === "tab.close").length, 0, "old tab stays open on openCanvas failure");
  assert.equal(getOpenedItem()?.slug, "shop");
  assert.match(editor.flash, /the space docs did not open/);
  reset();
});

test("keep keeps the current tab open and clears pilot spaceId when space is cleared to a template", async () => {
  const { view, session, files, events, waitCx, getOpenedItem } = await spaceMoveView({ targetSpace: null });
  await view.keep(waitCx);
  assert.equal(JSON.parse(files.get("/d/workflows/shop.json")).space, undefined);
  assert.equal(events.filter(([c]) => c === "tab.close").length, 0);
  assert.equal(events.filter(([c]) => c === "tab.new").length, 0);
  assert.equal(getOpenedItem()?.slug, "shop");
  assert.equal(session.spaceId, null);
  reset();
});

test("reviewBar constrains to canvas width, moves space notes to a second row when narrow, and pushes changeList down", async () => {
  const { findId } = await import("gpui-kit");
  const toNew = await spaceMoveView({ targetSpace: { name: "acme-docs" } });
  const narrow = { width: 656, height: 800 };
  const narrowOverlays = toNew.view.overlays(theme, narrow);
  const bar = findId(narrowOverlays[0], "pilot-review-bar");
  assert.deepEqual(bar.calls.find((c) => c[0] === "max_w"), ["max_w", 628]);
  assert.ok(bar.calls.some((c) => c[0] === "overflow_hidden"));
  assert.ok(findId(bar, "pilot-keep").handlers.on_click, "Keep stays clickable");
  assert.ok(findId(bar, "pilot-discard").handlers.on_click, "Discard stays clickable");
  const note = findId(bar, "pilot-review-note");
  assert.ok(note, "space note renders with its own element");
  assert.deepEqual(note.calls.find((c) => c[0] === "tooltip"), ["tooltip", "Makes the space acme-docs in /w/acme-api, and moves the canvas tab there"]);
  assert.ok(note.calls.some((c) => c[0] === "text_ellipsis"));
  const list = findId(narrowOverlays[1], "pilot-changes");
  const listTop = list.calls.find((c) => c[0] === "top")[1];
  assert.ok(listTop >= 96, `changeList top (${listTop}) clears multi-row reviewBar`);

  const veryNarrow = { width: 460, height: 800 };
  const vnOverlays = toNew.view.overlays(theme, veryNarrow);
  assert.deepEqual(findId(vnOverlays[0], "pilot-review-bar").calls.find((c) => c[0] === "max_w"), ["max_w", 432]);
  assert.equal(findId(vnOverlays[1], "pilot-changes").calls.find((c) => c[0] === "top")[1], 128);

  const wide = { width: 1300, height: 800 };
  const wideOverlays = toNew.view.overlays(theme, wide);
  assert.equal(findId(wideOverlays[1], "pilot-changes").calls.find((c) => c[0] === "top")[1], 70);
  assert.equal(reviewLayout(1300, { title: "Pilot draft for Shop API", note: "Moves the canvas tab to web", kept: "1 of 1 kept", check: "check passes" }).rows, 1);
  reset();
});

test("the review bar's message line has its height kept over the change list, at each width, and its buttons fit", async () => {
  const { findId } = await import("gpui-kit");
  const { messageLayout } = await import("../mods/agent-flows/pilotview.js");
  const { view, editor } = await removeView();
  const at = (width) => {
    const [bar, list] = view.overlays(theme, { width, height: 800 });
    return { bar: findId(bar, "pilot-review-bar"), line: findId(bar, "pilot-review-message"), top: findId(list, "pilot-changes").calls.find((c) => c[0] === "top")[1] };
  };
  const widths = [420, 460, 560, 656, 800, 1300], clean = widths.map((w) => at(w).top);
  editor.dirty = true;
  widths.forEach((width, i) => {
    const { bar, line, top } = at(width);
    const m = view.reviewBarLayout(theme, [], { width, height: 800 }).message;
    assert.equal(top, clean[i] + m.h, `width ${width}`);
    assert.ok(m.h >= 41, "a row for the buttons, with its border and gaps");
    assert.ok(m.w <= width - 28, "the bar stays on the canvas");
    assert.deepEqual(bar.calls.find((c) => c[0] === "w"), ["w", m.w]);
    assert.ok(findId(line, "pilot-undo-edits") && findId(line, "pilot-save-edits"));
  });
  assert.ok(texts(at(460).bar).includes(`${view.kept.size} of ${view.changes.length} kept`));
  assert.ok(!texts(at(364).bar).some((x) => / kept$/.test(x)), "with no room for the count, the buttons are not cut");
  assert.equal(at(420).line.calls.some((c) => c[0] === "items_center"), false, "in a narrow bar the buttons are under the text");
  editor.dirty = false;
  view.error = "The space docs has no folder. ".repeat(8).trim();
  const long = at(460);
  assert.ok(long.top >= clean[1] + 15 + 18 * 3, "a long error pushes the list down by its lines");
  assert.equal(findId(long.line, "pilot-save-edits"), null, "an error with no unsaved edits has no buttons");
  view.error = "";
  assert.equal(messageLayout(1200, 500, "Saved.").w, 500);
  reset();
});

test("keep reloads the current tab via e.open when moving space with no oldTabs to close (template or closed previous space)", async () => {
  const { diffFlows } = await import("../mods/agent-flows/diff.js");
  const { parseStatus } = await import("../mods/agent-flows/pilot.js");

  // Case 1: template canvas (no previous space) moved to an open space
  reset();
  const templateFlow = { ...flow };
  delete templateFlow.space;
  const draftFlow = { ...flow, space: { name: "web" } };
  const paths = pilotPaths("/d", "shop");
  const { files } = fakeFiles({ "/d/workflows/shop.json": JSON.stringify(templateFlow), [`${paths.drafts}/shop.json`]: JSON.stringify(draftFlow) });
  const liveSpaces = [{ id: "s2", name: "web", folder: "/w/acme-web", machine: null, active: true, tabs: [] }];
  const events = [];
  host.spaces = () => liveSpaces;
  host.run = (cmd, args) => { events.push([cmd, args]); };
  const session = { paths, turn: 3, spaceId: null, folder: "/w/acme-api", canvasName: "Shop API" };
  let openedItem = null;
  const editor = {
    history: { now: templateFlow }, canvasSlug: "shop", slug: "shop", dir: "/d/workflows", source: "yours", dirty: false, flash: "", presets: [],
    get spaces() { return liveSpaces; },
    list: [{ slug: "shop", source: "yours", dir: "/d/workflows", name: "Shop API", space: null }],
    runs: () => [], prepare() {},
    load: async () => {
      const disk = parse(files.get("/d/workflows/shop.json") ?? "").flow;
      editor.list = [{ slug: "shop", source: "yours", dir: "/d/workflows", name: disk?.name || "Shop API", space: disk?.space ?? null }];
    },
    open: async (item) => { openedItem = item; editor.flash = ""; },
    savePreset: async () => {},
    route: async () => {},
  };
  const changes = diffFlows(templateFlow, draftFlow, []);
  const view = new PilotView({ editor, session: () => session });
  Object.assign(view, { phase: "review", turn: 3, slug: "shop", base: templateFlow, draft: draftFlow, changes, kept: new Set(changes.map((c) => c.id)), status: parseStatus(JSON.stringify({ turn: 3, state: "done", workflow: "shop" })) });
  const waitCx = { spawn: (f) => f(waitCx), notify() {}, sleep: async () => {} };
  await view.keep(waitCx);
  assert.equal(events.filter(([c]) => c === "tab.close").length, 0);
  assert.deepEqual(openedItem?.space, { name: "web", id: "s2" }, "current tab reloads when template gets a space and oldTabs is empty");
  assert.equal(session.spaceId, "s2");

  // Case 2: previous space is closed (not in open spaces), so oldTabs is empty
  const closedPrev = await spaceMoveView({
    targetSpace: { name: "web" },
    openSpaces: [{ id: "s2", name: "web", folder: "/w/acme-web", machine: null, active: true, tabs: [] }],
  });
  await closedPrev.view.keep(closedPrev.waitCx);
  assert.equal(closedPrev.events.filter(([c]) => c === "tab.close").length, 0);
  assert.deepEqual(closedPrev.getOpenedItem()?.space, { name: "web", id: "s2" }, "current tab reloads when previous space is closed and oldTabs is empty");
  assert.equal(closedPrev.session.spaceId, "s2");
  reset();
});

test("opening a canvas tab mid-turn resumes an unhandled hand-off share (older than handedAt) and displays results when done", async () => {
  const { setShared } = await import("herdr");
  const { files, paths, editor } = setup([]);
  const sends = [{ request: "limits-request", text: "Add quota retry test" }];
  files.set(paths.status, JSON.stringify({ turn: 4, state: "done", workflow: "", sends: [] }));
  files.set(`${paths.dir}/seen.json`, JSON.stringify({ turn: 4 }));
  const oldAt = Date.now() - 5000;
  setShared("agent-flows.pilot.shop", { turn: 5, request: "Add quota retry test", from: "run 9", at: oldAt });

  let status = "working";
  const session = {
    paths, turn: 0, terminal: "t9",
    info: async () => ({ state: "live", address: "t9", status, statusInfo: { state: status } }),
    read: async () => ({ live: true, agent: status, status: (await import("../mods/agent-flows/pilot.js")).parseStatus(files.get(paths.status)) }),
  };
  let runsLoaded = false;
  Object.assign(editor, { slug: null, missing: false, runsLoaded: () => runsLoaded });
  const v = new PilotView({ editor, session: () => session });

  // Before canvasReady && runsReady: seenTurn stays null and pendingChecked stays false
  await v.poll();
  assert.equal(v.seenTurn, null, "seenTurn defers until pendingChecked runs");
  assert.equal(v.phase, "idle");

  // Once canvasReady && runsReady: resumes turn 5 from the share even though oldAt < v.handedAt
  editor.slug = "shop";
  runsLoaded = true;
  await v.poll();
  assert.equal(v.phase, "working");
  assert.equal(v.turn, 5);
  assert.equal(v.request, "From run 9: Add quota retry test");

  // When turn 5 completes, shows the route cards
  status = "done";
  files.set(paths.status, JSON.stringify({ turn: 5, state: "done", workflow: "", sends }));
  await v.poll();
  assert.equal(v.phase, "route");
  assert.equal(v.routes.length, 1);
  assert.equal(v.routes[0].text, "Add quota retry test");

  // Once handled in seen.json, reopening a new view does NOT replay the old share
  files.set(`${paths.dir}/seen.json`, JSON.stringify({ turn: 5 }));
  const v2 = new PilotView({ editor, session: () => session });
  await v2.poll();
  assert.equal(v2.phase, "idle");
  reset();
});

test("opening a canvas tab resumes an unhandled live status.json working turn and shows Starting the pilot while session.starting is active", async () => {
  const { files, paths, editor } = setup([]);
  const sends = [{ request: "limits-request", text: "Fix billing leak" }];
  files.set(paths.status, JSON.stringify({ turn: 7, state: "working", workflow: "", steps: [{ text: "Reading repo", state: "doing" }] }));
  let status = "working";
  const session = {
    paths, turn: 0, terminal: "t12", starting: Promise.resolve("t12"),
    info: async () => ({ state: "live", address: "t12", status, statusInfo: { state: status } }),
    read: async () => ({ live: true, agent: status, status: (await import("../mods/agent-flows/pilot.js")).parseStatus(files.get(paths.status)) }),
  };
  Object.assign(editor, { slug: "shop", runsLoaded: () => true });
  const v = new PilotView({ editor, session: () => session });
  assert.equal(v.stateWords(theme).text, "Starting the pilot");
  assert.equal(v.stateWords(theme).dot, true);

  session.starting = null;
  await v.poll();
  assert.equal(v.phase, "working");
  assert.equal(v.turn, 7);

  status = "done";
  files.set(paths.status, JSON.stringify({ turn: 7, state: "done", workflow: "", sends }));
  await v.poll();
  assert.equal(v.phase, "route");
  assert.equal(v.routes[0].text, "Fix billing leak");
  reset();
});

test("readLive reads screen text when blocked with an empty status message so Antigravity trust prompts appear", async () => {
  const { editor } = setup([]);
  editor.history.now = { ...flow, pilot: { runtime: "antigravity", model: "gemini-4-neon", effort: "high", permission: "auto" } };
  let reads = 0;
  const session = {
    paths: pilotPaths("/d", "shop"), turn: 0, terminal: "t15",
    running: async () => ({ runtime: "antigravity", model: "gemini-4-neon", effort: "high", permission: "auto" }),
    info: async () => ({ state: "live", address: "t15", status: "blocked", statusInfo: { state: "blocked", msg: "" } }),
    statusDetail: async () => ({ state: "blocked", msg: "" }),
    screen: async () => { reads += 1; return "Do you trust the contents of this project?\n1. Yes\n2. No\n"; },
  };
  const v = new PilotView({ editor, session: () => session });
  await v.poll();
  assert.equal(reads, 1, "screen read runs when blocked with empty msg");
  assert.deepEqual([v.live.state, v.live.text], ["waits", "Trust workspace folder in Antigravity"]);
  assert.equal(v.stateWords(theme).text, "Waits for you");
  assert.ok(walk(v.askPanel(theme)).flatMap((x) => x.kids).includes("Trust workspace folder in Antigravity"), "the panel has the text");
  reset();
});

const PROMPTS = JSON.parse(readFileSync(new URL("./fixtures/ask-screens/prompts.json", import.meta.url), "utf8"));
const promptStatus = (name) => PROMPTS[name].status ?? Object.values(PROMPTS[name].records ?? {})[0];

/**
 * A pilot of Codex or Antigravity whose terminal shows fixture `name`, with a clock that `wait` and the sleeps move. For
 * a prompt before the first turn the list of terminals gives nothing here: only statusDetail (hc get) has it.
 */
function promptView(name) {
  const { v, pressed } = liveView([], { state: "idle" });
  const s = v.session();
  const at = { name, status: null, runtime: name.startsWith("agy") ? "antigravity" : "codex", next: null, reads: 0, gets: 0 };
  const status = () => at.status ?? promptStatus(at.name);
  const listed = () => at.status ?? PROMPTS[at.name].status;
  Object.assign(s, {
    transcriptTail: async () => null,
    running: async () => ({ runtime: at.runtime }),
    info: async () => ({ state: "live", address: s.terminal, status: listed()?.state ?? null, statusInfo: listed() }),
    statusDetail: async () => { at.gets += 1; return status(); },
    screen: async () => { at.reads += 1; return at.name ? askFixture(at.name) : ""; },
    keys: async (...k) => { pressed.push(k); if (at.next) { Object.assign(at, { status: null }, at.next); at.next = null; } },
  });
  const real = Date.now;
  let now = real();
  Date.now = () => now;
  const fake = { spawn: (f) => f(fake), notify() {}, sleep: async (ms) => { now += ms; await new Promise((ok) => setImmediate(ok)); } };
  const settle = async () => { for (let i = 0; i < 200; i += 1) await new Promise((ok) => setImmediate(ok)); };
  return { v, s, at, pressed, fake, settle, wait: (ms) => { now += ms; }, done: () => { Date.now = real; } };
}
const optionLabels = (panel) => walk(panel).filter((e) => /^pilot-opt-/.test(e.$id ?? "")).map((e) => texts(e).join(""));

test("each prompt of Codex and Antigravity shows in the prompt box, and a click sends its keys once, in order", async () => {
  for (const [name, option, keys] of [
    ["codex-trust-down", 0, ["up", "enter"]], ["codex-hooks", 2, ["down", "down", "enter"]], ["codex-many", 10, [...Array(10).fill("down"), "enter"]], ["codex-command", 1, ["2"]],
    ["codex-plan", 2, ["3"]], ["agy-trust", 0, ["enter"]], ["agy-one", 1, ["2"]], ["agy-command", 0, ["1"]], ["agy-edit", 1, ["2"]],
  ]) {
    const w = promptView(name);
    try {
      await w.v.poll();
      const button = walk(w.v.askPanel(theme)).find((e) => e.$id === `pilot-opt-${option}`);
      assert.ok(button, name);
      w.at.next = { name: "", status: { state: "working" } };
      (button.handlers.on_click ?? button.handlers.on_mouse_down)({ }, { ...w.fake, stop_propagation() {} });
      await w.settle();
      assert.deepEqual(w.pressed, [keys], name);
      await w.v.poll();
      assert.equal(w.v.live.state, "working", name);
      assert.equal(w.v.askPanel(theme), null, name);
    } finally { w.done(); }
  }
});

test("a running Codex pilot with no status is asked of hc get every 2 s, and a pilot that ended is not", async () => {
  const w = promptView("codex-trust");
  const { v, at } = w, s = v.session();
  try {
    await v.poll();
    await v.poll();
    assert.deepEqual([v.agent, v.live.state, v.live.header, at.gets, at.reads], [null, "asks", "Trust this folder?", 1, 1]);
    assert.equal(v.stateWords(theme).text, "Waits for you · a question");
    w.wait(2500);
    at.name = "codex-hooks";
    await v.poll();
    assert.deepEqual([v.live.header, at.gets, at.reads], ["Hooks need review", 2, 2], "the next prompt");
    s.statusDetail = async () => { at.gets += 1; return null; };
    w.wait(2500);
    await v.poll();
    assert.deepEqual([v.live.state, v.askPanel(theme), at.gets, at.reads], ["idle", null, 3, 2], "no prompt, so no read of the screen");
    at.runtime = "antigravity";
    w.wait(2500);
    await v.poll();
    assert.equal(at.gets, 3, "only for a CLI that may ask with no status");
    at.runtime = "codex";
    s.info = async () => { s.terminal = null; return null; };
    w.wait(2500);
    await v.poll();
    assert.deepEqual([at.gets, at.reads], [3, 2], "the pilot ended");
    assert.equal(v.stateWords(theme).text, "Not started");
  } finally { w.done(); }
});

test("a click sends no keys when the prompt, the runtime or the terminal changed", async () => {
  for (const [what, change] of [
    ["another command", (w) => { w.at.name = "agy-edit"; }],
    ["a text field opened", (w) => { w.at.name = "agy-write-in"; }],
    ["another runtime", (w) => { w.at.runtime = "codex"; }],
    ["another terminal", (w) => { w.s.terminal = "t10"; }],
  ]) {
    const w = promptView("agy-command");
    try {
      await w.v.poll();
      change(w);
      w.v.answer(0, w.fake);
      await w.settle();
      assert.deepEqual(w.pressed, [], what);
      assert.match(w.v.editor.flash, /question changed/, what);
    } finally { w.done(); }
  }
});

test("another terminal or runtime clears the prompt and stops the reads of the last one", async () => {
  const w = promptView("agy-parts-1");
  try {
    await w.v.poll();
    const never = { ...w.fake, spawn: (f) => f(never), sleep: () => new Promise(() => {}) };
    w.v.answer(0, never);
    await w.settle();
    assert.equal(w.v.live.reading, true);
    Object.assign(w.at, { name: "", status: { state: "working" }, runtime: "codex" });
    w.s.terminal = "t10";
    await w.v.poll();
    assert.deepEqual([w.v.partPress, w.v.askText, w.v.live.state], [null, "", "working"]);
  } finally { w.done(); }
});

test("a click on a part of the pilot's question shows the next part, for Codex and Antigravity", async () => {
  for (const cli of ["codex", "agy"]) {
    const w = promptView(`${cli}-parts-1`);
    try {
      await w.v.poll();
      w.at.next = { name: `${cli}-parts-2` };
      w.v.answer(1, w.fake);
      await w.settle();
      assert.deepEqual([w.pressed, w.v.live.current, w.v.live.questions[0].question], [[["2"]], 1, "Which limit (per key) comes first?"], cli);
      assert.ok(texts(w.v.askPanel(theme)).includes("The pilot asks · part 2 of 3"), cli);
    } finally { w.done(); }
  }
});

test("picks of several stay on the panel, and Submit is there once one is picked", async () => {
  const w = promptView("agy-multi");
  try {
    await w.v.poll();
    const never = { ...w.fake, spawn: (f) => f(never), sleep: () => new Promise(() => {}) };
    w.v.answer(0, never);
    await w.settle();
    assert.deepEqual([w.pressed, w.v.live.picked, w.v.live.questions[0].options[0].chosen], [[["1"]], true, true]);
    w.at.name = "agy-multi-picked";
    await w.v.poll();
    assert.equal(w.v.live.picked, undefined);
    assert.ok(optionLabels(w.v.askPanel(theme)).some((l) => /Submit/.test(l)));
  } finally { w.done(); }
});

test("a resting Codex pilot has a few screen reads after each change, and its open plan prompt one each 2 seconds", async () => {
  const w = promptView("codex-one-done");
  try {
    for (let i = 0; i < 20; i += 1) { await w.v.poll(); w.wait(1000); }
    assert.equal(w.at.reads, 3);
    w.at.status = { state: "working" };
    for (let i = 0; i < 10; i += 1) { await w.v.poll(); w.wait(1000); }
    assert.equal(w.at.reads, 3, "no read while it works");
    Object.assign(w.at, { name: "codex-plan", status: null, reads: 0 });
    for (let i = 0; i < 20; i += 1) { await w.v.poll(); w.wait(1000); }
    assert.equal(w.at.reads, 10);
    assert.equal(w.v.live.header, "Plan ready");
    w.at.name = "codex-plan-done";
    await w.v.poll();
    assert.notEqual(w.v.live.state, "asks");
  } finally { w.done(); }
});

test("a resting Claude Code or Antigravity pilot has no screen read", async () => {
  for (const runtime of ["claude", "antigravity"]) {
    const w = promptView("codex-one-done");
    try {
      w.at.runtime = runtime;
      for (let i = 0; i < 10; i += 1) { await w.v.poll(); w.wait(1000); }
      assert.equal(w.at.reads, 0, runtime);
    } finally { w.done(); }
  }
});

test("Start presses Enter only while the same plan still waits", async () => {
  const row = (value) => ({ type: "plugin", pluginRow: { plugin: "cc-plugin-plan", data: { key: "isWaiting", value } } });
  const user = { type: "user", message: { content: "plan the quota API" } };
  for (const [lines, want] of [[[user, row(true)], [["enter"]]], [[user, row(true), row(false)], []]]) {
    const { v, pressed } = liveView([user, row(true)], { state: "done" });
    await v.poll();
    assert.equal(v.live.state, "plan");
    v.session().transcriptTail = async () => ({ text: lines.map((l) => JSON.stringify(l)).join("\n"), size: 2 });
    walk(v.askPanel(theme)).find((e) => e.$id === "pilot-plan-start").handlers.on_click({}, cx);
    await new Promise((r) => setTimeout(r, 1));
    assert.deepEqual(pressed, want);
    if (!want.length) assert.match(v.editor.flash, /no longer waits/);
  }
});

test("Stop presses Esc only while the pilot works", async () => {
  for (const [state, want] of [["working", [["esc"]]], ["done", []], ["blocked", []]]) {
    const { v, pressed } = liveView([], { state });
    v.stopTurn(cx);
    await new Promise((r) => setTimeout(r, 1));
    assert.deepEqual(pressed, want, state);
  }
});

test("several picks and a long approval choice show rows, with the full label, Submit and Chat as buttons", async () => {
  const w = promptView("agy-multi");
  try {
    await w.v.poll();
    let panel = w.v.askPanel(theme);
    const at = (id) => walk(panel).find((e) => e.$id === id);
    assert.ok(at("pilot-opt-0").handlers.on_mouse_down && at("pilot-opt-2"), "rows");
    assert.ok(!at("pilot-opt-3").handlers.on_click, "Submit is off while nothing is picked");
    const h = w.v.boxHeight();
    w.at.name = "agy-multi-picked";
    w.v.askReadAt = 0;
    await w.v.poll();
    panel = w.v.askPanel(theme);
    assert.ok(texts(at("pilot-opt-0")).includes("✓") && !texts(at("pilot-opt-1")).includes("✓"));
    assert.ok(at("pilot-opt-3").handlers.on_click);
    assert.equal(w.v.boxHeight(), h, "a pick keeps the height");
    w.at.name = "agy-command";
    w.v.askReadAt = 0;
    await w.v.poll();
    panel = w.v.askPanel(theme);
    assert.ok(texts(at("pilot-opt-2")).some((x) => x.endsWith("(Persist to settings.json)")));
    assert.ok(w.v.boxHeight() > h, "long rows make the box taller");
  } finally { w.done(); }
});

test("a prompt that no click can answer shows its text, a note and Chat only", async () => {
  for (const name of ["agy-plan", "agy-write-in"]) {
    const w = promptView(name);
    try {
      await w.v.poll();
      const panel = w.v.askPanel(theme);
      assert.ok(ids(panel).includes("pilot-ask-note") && ids(panel).includes("pilot-ask-chat"), name);
      assert.deepEqual(optionLabels(panel), [], name);
      assert.ok(w.v.boxHeight() > 46 + 100, name);
    } finally { w.done(); }
  }
});

test("readLive falls back to session.config() before session.json exists and prefers startingRuntime over stale session.json while switching", async () => {
  // Before session.json exists, config.json sets codex
  const { editor } = setup([]);
  editor.history.now = { ...flow, pilot: null };
  const s1 = {
    paths: pilotPaths("/d", "shop"), turn: 0, terminal: "t20",
    running: async () => null,
    config: async () => ({ runtime: "codex" }),
    info: async () => ({ state: "live", address: "t20", status: "blocked", statusInfo: { state: "blocked", msg: "" } }),
    statusDetail: async () => ({ state: "blocked", msg: "" }),
    screen: async () => "Do you trust the contents of this directory?\n1. Yes\n",
  };
  const v1 = new PilotView({ editor, session: () => s1 });
  await v1.poll();
  assert.deepEqual([v1.live.state, v1.live.text], ["waits", "Trust workspace directory in Codex"]);

  // While a switched pilot is starting, stale session.json still says claude, but startingRuntime says antigravity
  const s2 = {
    paths: pilotPaths("/d", "shop"), turn: 0, terminal: "t21",
    starting: Promise.resolve("t21"),
    startingRuntime: "antigravity",
    running: async () => ({ runtime: "claude", model: "opus", effort: "high", permission: "auto" }),
    config: async () => ({ runtime: "antigravity" }),
    info: async () => ({ state: "live", address: "t21", status: "blocked", statusInfo: { state: "blocked", msg: "" } }),
    statusDetail: async () => ({ state: "blocked", msg: "" }),
    screen: async () => "Do you trust the contents of this project?\n1. Yes\n",
  };
  const v2 = new PilotView({ editor, session: () => s2 });
  await v2.poll();
  assert.deepEqual([v2.live.state, v2.live.text], ["waits", "Trust workspace folder in Antigravity"]);
  reset();
});

test("concurrent PilotView.poll() calls serialize so pending() completes before the next poll checks seenTurn or readLive", async () => {
  const { files, paths, editor } = setup([]);
  const sends = [{ request: "limits-request", text: "Check concurrent poll" }];
  files.set(paths.status, JSON.stringify({ turn: 9, state: "done", workflow: "", sends }));
  const read = host.readTextFile;
  let releasePendingRead;
  const holdPendingRead = new Promise((ok) => { releasePendingRead = ok; });
  let heldOnce = false;
  let infoCalls = 0;
  host.readTextFile = async (p) => {
    if (!heldOnce && p === paths.status) {
      heldOnce = true;
      await holdPendingRead;
    }
    return read(p);
  };
  const session = {
    paths, turn: 0, terminal: "t30",
    info: async () => {
      infoCalls += 1;
      return { state: "live", address: "t30", status: "done", statusInfo: { state: "done" } };
    },
    read: async () => ({ live: true, agent: "done", status: null }),
  };
  Object.assign(editor, { slug: "shop", runsLoaded: () => true });
  const v = new PilotView({ editor, session: () => session });

  // Launch two poll() calls concurrently, mirroring init() after editor.load() plus pass(cx, 0)
  const p1 = v.poll();
  const p2 = v.poll();
  for (let i = 0; i < 20 && !heldOnce; i += 1) await new Promise((ok) => setTimeout(ok, 5));
  assert.equal(v.pendingChecked, true);
  assert.equal(v.seenTurn, null, "second poll did not run pollState and initialize seenTurn while pending() is in flight");
  assert.equal(infoCalls, 0, "second poll did not run info/readLive while pending() is in flight");

  releasePendingRead();
  await Promise.all([p1, p2]);
  assert.equal(v.phase, "route");
  assert.equal(v.turn, 9);
  assert.equal(v.routes.length, 1);
  assert.equal(v.routes[0].text, "Check concurrent poll");
  assert.equal(infoCalls, 2, "both serialized polls completed in order");
  reset();
});

// A send that stops while the ledger or the runner gives no answer. These tests move the clock, and call what each view's
// watch and pass call each second.

const realNow = Date.now;
const three = [
  { request: "limits-request", text: "Add the 429 test" },
  { request: "theme-request", text: "Fix the pricing typo" },
  { run: "68", node: "limits-builder", text: "Name the burst limit" },
];
const LEDGER = "/d/pilot/shop/seen.json";

/** Two views of one canvas with the cards of `sends`, and a route call that waits for the test when `hold(x)` says so. */
async function stalling(t, sends = three, { hold = () => false, turn = 2 } = {}) {
  const out = setup(sends, { runs: [run("68", "limits-request")] });
  const clock = steppedClock();
  t.after(() => { Date.now = realNow; reset(); });
  assert.equal(`${out.paths.dir}/seen.json`, LEDGER);
  const calls = [], waits = [];
  Object.assign(out.editor, { slug: "shop", runsLoaded: () => true, size: { width: 800, height: 600 }, openPilotSettings() {} });
  out.editor.route = (x) => {
    const text = x.start?.text ?? x.text;
    calls.push(text);
    if (!hold(x)) return Promise.resolve();
    return new Promise((ok, fail) => waits.push({ text, ok, fail }));
  };
  const write = (n, list) => out.files.set(out.paths.status, JSON.stringify({ turn: n, state: "done", workflow: "", sends: list }));
  write(turn, sends);
  Object.assign(out.session, { info: async () => null, read: async () => ({ live: true, agent: "done", status: parseStatus(out.files.get(out.paths.status)) }) });
  const open = async () => {
    const v = Object.assign(new PilotView({ editor: { ...out.editor }, session: () => out.session }), { turn: 0 });
    await v.poll();
    return v;
  };
  const a = await open(), b = await open();
  const polling = new Set();
  /** Each view's watch, then its pass, once a second for `seconds`. Gives how many polls of each view asked for a redraw. */
  const tick = async (seconds = 1, views = [a, b]) => {
    const draws = views.map(() => 0);
    for (let i = 0; i < seconds; i += 1) {
      await clock.advance(1000);
      for (const v of views) v.countSend?.();
      for (const [k, v] of views.entries()) {
        if (polling.has(v)) continue;
        polling.add(v);
        v.poll().then((moved) => { if (moved) draws[k] += 1; }).finally(() => polling.delete(v));
        await clock.advance(0);
      }
    }
    return draws;
  };
  /** Presses Send as the button does, and does not wait for it. */
  const press = async (v) => {
    const sent = v.sendAll().catch((e) => { v.error = e.message; });
    await clock.advance(0);
    return sent;
  };
  const seen = () => JSON.parse(out.files.get(LEDGER) ?? "null");
  return { ...out, clock, calls, waits, a, b, open, tick, press, write, seen };
}

const boxText = (v) => texts(v.promptBox(theme, 560)).join(" | ");
const cards = (v) => (v.routes ?? []).map((r) => r.text);

for (const [what, at] of [["run start", 0], ["node message", 2]]) {
  test(`a ${what} that never settles: after 5 minutes both views show the pilot's newer turn, and the part went once`, async (t) => {
    const one = [three[at]];
    const w = await stalling(t, one, { hold: () => true });
    assert.deepEqual([cards(w.a), cards(w.b)], [[one[0].text], [one[0].text]]);
    w.press(w.a);
    await w.tick(2);
    assert.deepEqual(w.calls, [one[0].text]);
    w.write(3, [three[1]]);
    await w.tick(290);
    assert.deepEqual([w.a.turn, w.b.turn], [2, 2]);
    await w.tick(15);
    assert.deepEqual([w.a.turn, w.b.turn], [3, 3]);
    assert.deepEqual([cards(w.a), cards(w.b)], [[three[1].text], [three[1].text]]);
    assert.deepEqual(w.calls, [one[0].text]);
    assert.deepEqual([Boolean(w.a.routing), Boolean(w.session.sendingParts)], [false, false]);
  });
}

/** Makes ledger read number `nth` from now on give what `change()` gives, or throw. Gives how many reads there were. */
function onRead(nth, change) {
  const read = host.readTextFile;
  const seen = { reads: 0 };
  host.readTextFile = async (path) => {
    if (path !== LEDGER) return read(path);
    seen.reads += 1;
    return seen.reads === nth ? change(await read(path)) : read(path);
  };
  return seen;
}

const LEDGER_01 = `${JSON.stringify({ turn: 2, sent: [0, 1] })}\n`;
const broken = () => { throw new Error("the disk gave an error"); };

for (const [nth, what] of [[1, "first read"], [2, "read of the claim"]]) {
  for (const [how, change] of [["fails", broken], ["is not JSON", () => "{\"turn\": 2, \"se"], ["is JSON but no ledger", () => "null"], ["has a wrong list", () => "{\"turn\":2,\"sent\":\"0\"}"]]) {
    test(`the ${what} of seen.json in a send ${how}: no part starts and the file stays the same`, async (t) => {
      const w = await stalling(t, nine);
      w.files.set(LEDGER, LEDGER_01);
      const reads = onRead(nth, change);
      await assert.rejects(w.a.sendAll(), /seen\.json/);
      assert.ok(reads.reads >= nth);
      assert.deepEqual(w.calls, []);
      assert.equal(w.files.get(LEDGER), LEDGER_01);
      assert.equal(Boolean(w.session.sendingParts), false);
      assert.equal(w.a.routing ?? null, null);
    });
  }
}

for (const [what, now] of [
  ["another writer handled the turn", { turn: 2 }],
  ["a newer turn took its place", { turn: 3, sent: [] }],
  ["another writer sent the part", { turn: 2, sent: [0, 1, 2] }],
  ["another writer starts the part", { turn: 2, sent: [0, 1], trying: 2 }],
]) {
  test(`between the two reads of a send, ${what}: no part starts and the file stays the same`, async (t) => {
    const w = await stalling(t, nine);
    w.files.set(LEDGER, LEDGER_01);
    const text = `${JSON.stringify(now)}\n`;
    onRead(2, () => { w.files.set(LEDGER, text); return text; });
    await assert.rejects(w.a.sendAll(), /AC42 fix the endpoint.*seen\.json lists it as handled/);
    assert.deepEqual(w.calls, []);
    assert.equal(w.files.get(LEDGER), text);
  });
}

test("with no seen.json, a send starts each part once and writes the file", async (t) => {
  const w = await stalling(t);
  w.files.delete(LEDGER);
  await w.a.sendAll();
  assert.deepEqual(w.calls, three.map((x) => x.text));
  assert.equal(w.seen().turn, 2);
});

/** Answers each write of seen.json by writeIf's program with `answer(write, next)`, where `write()` runs it and `next` is the new ledger. */
function onLedgerWrite(answer) {
  const { exec } = host;
  host.exec = (bin, args, options) => (bin === "/usr/bin/perl" && args.includes(LEDGER) ? Promise.resolve().then(() => answer(() => exec(bin, args, options), JSON.parse(args.at(-1)))) : exec(bin, args, options));
}

test("a write of the trying mark that fails starts no part", async (t) => {
  const w = await stalling(t);
  onLedgerWrite(() => ({ code: 1, stdout: "error", stderr: "the disk is full\n" }));
  await assert.rejects(w.a.sendAll(), /seen\.json could not be written: the disk is full/);
  assert.deepEqual(w.calls, []);
});

/** Fake files where a write of seen.json that `pick(text)` picks waits for ever, after it reached the disk or before. */
function stallWrite(w, pick, { lands = true } = {}) {
  const held = { waits: 0, late: [] };
  onLedgerWrite(async (write, next) => {
    if (held.waits || !pick(next)) return write();
    held.waits += 1;
    const out = lands ? await write() : null;
    await new Promise((ok, fail) => held.late.push({ ok, fail }));
    return out ?? write();
  });
  held.release = () => held.late.forEach((x) => x.ok());
  held.refuse = () => held.late.forEach((x) => x.fail(new Error("a late error")));
  return held;
}

const warned = (v) => /did not start|may not have started/.test(boxText(v));

for (const [stage, hold, pick] of [
  ["trying", false, (l) => l.trying === 0],
  ["dispatch", true, () => false],
  ["sent", false, (l) => l.sent?.includes(0) && l.trying === undefined],
  ["handled", false, (l) => l.sent === undefined],
]) {
  test(`the Mac sleeps 8 hours in the ${stage} wait of a send: nothing ends on wake, and the wait ends after its own time`, async (t) => {
    const w = await stalling(t, [three[0]], { hold: () => hold });
    stallWrite(w, pick);
    w.press(w.a);
    await w.clock.advance(0);
    const limit = stage === "dispatch" ? 300 : 5, before = limit - 2;
    await w.tick(before);
    const send = w.session.sendingParts;
    assert.equal(send.stage, stage);
    w.clock.pause(8 * 3600 * 1000);
    await w.tick(1);
    assert.equal(w.session.sendingParts, send, "still waits after the wake");
    assert.equal(w.session.sendWarning ?? null, null);
    await w.tick(2);
    assert.equal(w.session.sendingParts, null);
    assert.equal(w.calls.length, stage === "trying" ? 0 : 1);
    assert.equal(Boolean(w.session.sendWarning), stage === "trying" || stage === "dispatch");
  });
}

test("the Mac sleeps 8 hours while the runner's refusal is written, and in the first read: nothing ends on wake", async (t) => {
  const w = await stalling(t, [three[0]], { hold: () => true });
  const held = holdLedgerRead();
  w.press(w.a);
  await w.tick(3);
  assert.equal(w.session.sendingParts.stage, "read");
  w.clock.pause(8 * 3600 * 1000);
  await w.tick(1);
  assert.equal(w.session.sendingParts?.stage, "read");
  held.release();
  await w.clock.advance(0);
  stallWrite(w, (l) => l.sent?.length === 0 && l.trying === undefined);
  w.waits[0].fail(new Error("the space did not open"));
  await w.tick(3);
  assert.equal(w.session.sendingParts.stage, "failed");
  w.clock.pause(8 * 3600 * 1000);
  await w.tick(1);
  assert.equal(w.session.sendingParts?.stage, "failed");
  await w.tick(2);
  assert.equal(w.session.sendingParts, null);
  assert.match(w.session.sendWarning.text, /the space did not open/);
});

/** Holds the next read of seen.json until `release()`. */
function holdLedgerRead() {
  const read = host.readTextFile;
  const held = { waits: false };
  const gate = new Promise((ok) => { held.release = ok; });
  host.readTextFile = async (path) => {
    if (path !== LEDGER || held.waits) return read(path);
    held.waits = true;
    await gate;
    return read(path);
  };
  return held;
}

test("two views that both count the time of a send end it after 5 minutes, not after 2.5", async (t) => {
  const w = await stalling(t, [three[0]], { hold: () => true });
  w.press(w.a);
  await w.tick(290);
  assert.ok(w.session.sendingParts);
  await w.tick(12);
  assert.equal(w.session.sendingParts, null);
});

test("steps of the ledger that are slow but go on do not end a send", async (t) => {
  const w = await stalling(t, [three[0]]);
  const slow = w.clock.tab();
  const read = host.readTextFile;
  host.readTextFile = async (path) => {
    if (path === LEDGER) await slow.sleep(4000);
    return read(path);
  };
  onLedgerWrite(async (write) => {
    await slow.sleep(4000);
    return write();
  });
  w.press(w.a);
  await w.tick(60);
  assert.deepEqual(w.calls, [three[0].text]);
  assert.equal(w.session.sendWarning ?? null, null);
  assert.deepEqual([w.a.phase, w.b.phase, w.seen().turn, w.seen().sent], ["idle", "idle", 2, undefined]);
});

test("the trying mark reaches the disk and its call never settles: no part starts, the warning names it, and it stays blocked", async (t) => {
  const w = await stalling(t);
  const held = stallWrite(w, (l) => l.trying === 0);
  w.press(w.a);
  await w.tick(8);
  assert.deepEqual(w.calls, []);
  assert.deepEqual([cards(w.a), cards(w.b)], [three.slice(1).map((x) => x.text), three.slice(1).map((x) => x.text)]);
  for (const v of [w.a, w.b]) assert.match(boxText(v), /"Add the 429 test" did not start: seen\.json gave no answer for 5 seconds/);
  const before = w.files.get(LEDGER);
  held.release();
  await w.tick(5);
  assert.equal(w.files.get(LEDGER), before);
  assert.deepEqual(w.calls, []);
  await w.press(w.b);
  await w.tick(2);
  assert.deepEqual(w.calls, three.slice(1).map((x) => x.text));
});

test("the trying mark never reaches the disk: its card stays, and a late write does not undo a new send", async (t) => {
  const w = await stalling(t, [three[0]]);
  const held = stallWrite(w, (l) => l.trying === 0, { lands: false });
  w.press(w.a);
  await w.tick(8);
  assert.deepEqual([w.calls, cards(w.a), warned(w.a), warned(w.b)], [[], [three[0].text], true, true]);
  await w.press(w.a);
  await w.tick(2);
  const after = w.files.get(LEDGER);
  held.release();
  await w.tick(3);
  assert.deepEqual([w.calls, w.a.phase, w.files.get(LEDGER)], [[three[0].text], "idle", after]);
});

for (const late of ["success", "error"]) {
  test(`a part whose start never settles: one call, a warning in both views, no resend after a reload, and a late ${late} changes nothing`, async (t) => {
    const w = await stalling(t, three, { hold: (x) => x.start?.text === three[0].text });
    w.press(w.a);
    await w.tick(305);
    assert.deepEqual(w.calls, [three[0].text]);
    for (const v of [w.a, w.b]) {
      assert.match(boxText(v), /"Add the 429 test" may not have started: Agent Flows got no answer for 5 minutes\. It is not sent again\./);
      assert.deepEqual(cards(v), three.slice(1).map((x) => x.text));
    }
    await w.tick(20);
    assert.equal(w.calls.length, 1, "the other parts wait for a new Send");
    const fresh = { ...w.session, sendingParts: null, sendWarning: null, told: null, starts: null, ledger: undefined };
    const reloaded = Object.assign(new PilotView({ editor: w.editor, session: () => fresh }), { turn: 0 });
    await reloaded.poll();
    assert.deepEqual(cards(reloaded), three.slice(1).map((x) => x.text));
    assert.match(reloaded.error, /"Add the 429 test" may not have started/);
    const before = [w.files.get(LEDGER), cards(w.a), w.a.error];
    if (late === "success") w.waits[0].ok();
    else w.waits[0].fail(new Error("too late"));
    await w.tick(5);
    assert.deepEqual([w.files.get(LEDGER), cards(w.a), w.a.error], before);
    await w.press(w.b);
    await w.tick(3);
    assert.deepEqual(w.calls, three.map((x) => x.text));
    assert.deepEqual([w.a.phase, w.b.phase], ["idle", "idle"]);
    assert.equal(w.session.sendWarning, null, "a new Send takes the warning away");
  });
}

test("an old start that settles during a new send does not end it, and does not free it for a second one", async (t) => {
  const w = await stalling(t, three, { hold: (x) => x.start });
  w.press(w.a);
  await w.tick(305);
  w.press(w.b);
  await w.tick(2);
  assert.deepEqual(w.calls, [three[0].text, three[1].text]);
  const send = w.session.sendingParts, before = w.files.get(LEDGER);
  w.waits[0].ok();
  await w.tick(3);
  assert.deepEqual([w.session.sendingParts, w.b.routing, w.files.get(LEDGER)], [send, send.routing, before]);
  await w.press(w.a);
  assert.equal(w.calls.length, 2);
  w.waits[1].ok();
  await w.tick(3);
  assert.deepEqual(w.calls, three.map((x) => x.text));
});

for (const lands of [true, false]) {
  test(`the runner refuses a part and the failed mark never settles${lands ? "" : ", nor reaches the disk"}: the warning has the refusal`, async (t) => {
    const w = await stalling(t, three.slice(0, 2), { hold: () => true });
    const held = stallWrite(w, (l) => l.sent?.length === 0 && l.trying === undefined, { lands });
    w.press(w.a);
    await w.tick(2);
    w.waits[0].fail(new Error("the space did not open"));
    await w.tick(1);
    assert.match(w.a.error, /did not start: the space did not open/, "the refusal shows before the write ends");
    await w.tick(8);
    for (const v of [w.a, w.b]) assert.match(boxText(v), /"Add the 429 test" did not start: the space did not open\. Then seen\.json gave no answer/);
    assert.equal(boxText(w.a).split("the space did not open").length, 2, "the box shows the refusal once");
    assert.deepEqual(cards(w.a), three.slice(lands ? 0 : 1, 2).map((x) => x.text), "a trying mark that is left blocks the part");
    held.refuse();
    await w.tick(3);
    assert.equal(w.calls.length, 1);
  });
}

test("a part starts and its sent mark never settles: no warning, and the part does not go again", async (t) => {
  for (const lands of [true, false]) {
    const w = await stalling(t);
    const held = stallWrite(w, (l) => l.sent?.includes(0) && l.trying === undefined, { lands });
    w.press(w.a);
    await w.tick(8);
    assert.deepEqual(w.calls, [three[0].text]);
    for (const v of [w.a, w.b]) assert.deepEqual([cards(v), warned(v), v.error], [three.slice(1).map((x) => x.text), false, ""]);
    assert.match(w.a.editor.flash, /Sent 1 instruction\./);
    held.release();
    await w.tick(3);
    await w.press(w.b);
    await w.tick(3);
    assert.deepEqual(w.calls, three.map((x) => x.text));
  }
});

for (const how of ["never settles", "fails"]) {
  test(`the mark of the whole turn ${how} after the last part: the views go idle, and no part goes again`, async (t) => {
    const w = await stalling(t, three.slice(0, 2));
    let last = false;
    const read = host.readTextFile;
    host.readTextFile = (path) => {
      const l = path === LEDGER ? w.seen() : null;
      if (l?.sent?.length === 2 && !last) {
        last = true;
        return how === "fails" ? Promise.reject(new Error("the disk gave an error")) : new Promise(() => {});
      }
      return read(path);
    };
    w.press(w.a);
    await w.tick(8);
    assert.equal(last, true);
    assert.deepEqual([w.a.phase, w.a.busy, w.b.phase, w.b.busy], ["idle", false, "idle", false]);
    assert.deepEqual([warned(w.a), warned(w.b)], [false, false]);
    if (how === "fails") assert.match(w.a.error, /seen\.json could not be read/);
    const c = await w.open();
    await w.tick(5, [w.a, w.b, c]);
    for (const v of [w.a, w.b, c]) await w.press(v);
    assert.deepEqual([c.phase, w.calls], ["idle", three.slice(0, 2).map((x) => x.text)]);
  });
}

test("a part that the runner refuses stays on the cards, and a new Send starts it", async (t) => {
  let refuse = true;
  const w = await stalling(t, three.slice(0, 2), { hold: () => refuse });
  w.press(w.a);
  await w.tick(1);
  refuse = false;
  w.waits[0].fail(new Error("the space did not open"));
  await w.tick(2);
  assert.deepEqual([cards(w.a), w.a.error, w.session.sendWarning ?? null], [three.slice(0, 2).map((x) => x.text), '"Add the 429 test" did not start: the space did not open', null]);
  assert.equal(boxText(w.a).split("the space did not open").length, 2, "the box shows the refusal once");
  const tall = w.a.boxHeight(), { error } = w.a;
  w.a.error = "";
  assert.equal(tall - w.a.boxHeight(), 19 + 8);
  w.a.error = error;
  await w.press(w.a);
  await w.tick(2);
  assert.deepEqual(w.calls, [three[0].text, three[0].text, three[1].text]);
  assert.equal(w.a.phase, "idle");
});

test("a start of 180 seconds gives no warning, and the send goes on with the next part", async (t) => {
  const w = await stalling(t, three, { hold: (x) => x.start?.text === three[0].text });
  w.press(w.a);
  await w.tick(180);
  w.waits[0].ok();
  await w.tick(3);
  assert.deepEqual(w.calls, three.map((x) => x.text));
  assert.deepEqual([w.a.phase, w.b.phase, w.session.sendWarning, warned(w.a)], ["idle", "idle", null, false]);
});

test("a view that opens while the last part starts does not mark the turn handled, and shows the card when the runner refuses it", async (t) => {
  const w = await stalling(t, [three[0]], { hold: () => true });
  w.press(w.a);
  await w.tick(2);
  const c = await w.open();
  await w.tick(3, [w.a, w.b, c]);
  assert.deepEqual([c.phase, w.seen()], ["idle", { turn: 2, sent: [], trying: 0 }]);
  w.waits[0].fail(new Error("the space did not open"));
  await w.tick(3, [w.a, w.b, c]);
  assert.deepEqual([cards(w.a), cards(c)], [[three[0].text], [three[0].text]]);
});

test("the warning shows once in the idle box after its only card goes, and stays until a message goes to the pilot", async (t) => {
  const w = await stalling(t, [three[0]], { hold: () => true });
  w.press(w.a);
  const draws = await w.tick(303);
  assert.ok(draws[0] > 0 && draws[1] > 0, "both views draw again");
  await w.tick(30);
  for (const v of [w.a, w.b]) {
    assert.deepEqual([v.phase, cards(v)], ["idle", []]);
    const box = v.promptBox(theme, 560);
    assert.equal(walk(box).filter((e) => e.$id === "pilot-send-warning").length, 1);
    assert.equal(v.boxFull({ dot: false }), true);
    const heights = [800, 320].map((width) => {
      v.editor.size = { width, height: 600 };
      const kept = w.session.sendWarning, all = v.boxHeight();
      w.session.sendWarning = null;
      const rest = v.boxHeight();
      w.session.sendWarning = kept;
      return all - rest;
    });
    v.editor.size = { width: 800, height: 600 };
    assert.equal(heights[0], 19 * 2 + 18, "two lines and the space around them");
    assert.ok(heights[1] > heights[0], "more lines in a narrow box");
  }
  w.a.reset();
  await w.tick(2);
  assert.equal(warned(w.a), true, "reset keeps it");
  Object.assign(w.session, { changed: async () => false, ensure: async () => {}, send: async () => {} });
  w.a.input.set_value("Send the 429 test again");
  w.a.send({ spawn: (f) => f({ notify() {} }), notify() {} });
  await w.tick(1);
  assert.deepEqual([warned(w.a), warned(w.b)], [false, false]);
});

test("the warning stands beside the note of a newer turn's cards, and Cancel takes it away in both views", async (t) => {
  const w = await stalling(t, three, { hold: () => true });
  w.press(w.a);
  await w.tick(100);
  w.write(3, [three[1]]);
  await w.tick(205);
  for (const v of [w.a, w.b]) {
    assert.match(boxText(v), /"Add the 429 test" may not have started/);
    assert.match(boxText(v), /The pilot changed its sends in turn 3/);
    assert.deepEqual([v.turn, cards(v)], [3, [three[1].text]]);
  }
  const { findId } = await import("gpui-kit");
  findId(w.a.promptBox(theme, 560), "pilot-route-cancel").handlers.on_click({}, { notify() {} });
  await w.tick(2);
  assert.deepEqual([warned(w.a), warned(w.b), w.a.phase, w.b.phase], [false, false, "idle", "idle"]);
  assert.equal(w.calls.length, 1);
});

test("seen.json that is not JSON: the polls go on, Send stops, and a repair lets the cards that are left go", async (t) => {
  const w = await stalling(t);
  w.a.routes[1].pick = w.a.routes[1].options.at(-1).key;
  const pick = w.a.routes[1].pick;
  const lives = { n: 0 };
  const { readLive } = w.a;
  w.a.readLive = async (...args) => { lives.n += 1; return readLive.apply(w.a, args); };
  w.files.set(LEDGER, "{\"turn\": 2, \"se");
  const draws = await w.tick(6);
  assert.deepEqual([lives.n, draws], [6, [1, 1]], "one redraw for the error");
  assert.match(w.a.error, /seen\.json/);
  assert.equal(boxText(w.a).split("seen.json is not a list of sent instructions").length, 2, "the box shows the error once");
  assert.deepEqual([cards(w.a), w.a.routes[1].pick, w.a.phase], [three.map((x) => x.text), pick, "route"]);
  const { findId } = await import("gpui-kit");
  const box = w.a.promptBox(theme, 560);
  assert.equal(findId(box, "pilot-route-send").handlers.on_click, undefined, "Send is off");
  assert.equal(findId(box, "pilot-route-place-0").handlers.on_mouse_down, undefined, "the dropdown is off");
  await w.press(w.a);
  assert.deepEqual([w.calls, w.files.get(LEDGER)], [[], "{\"turn\": 2, \"se"]);
  w.files.set(LEDGER, JSON.stringify({ turn: 2, sent: [0], trying: 2 }));
  await w.tick(2);
  assert.deepEqual([cards(w.a), w.a.routes[0].pick], [[three[1].text], pick]);
  assert.doesNotMatch(boxText(w.a), /not a list of sent/);
  assert.equal(boxText(w.a).split("may not have started").length, 2, "the note shows once");
  assert.match(w.a.error, /"Name the burst limit" may not have started/);
  await w.press(w.a);
  await w.tick(2);
  assert.deepEqual(w.calls, [three[1].text]);
});

test("a newer turn while seen.json is bad: its cards show with Send off, and a repair turns Send on", async (t) => {
  const w = await stalling(t, [three[0]]);
  w.files.set(LEDGER, "not json");
  await w.tick(2);
  w.write(3, three.slice(1));
  await w.tick(3);
  for (const v of [w.a, w.b]) {
    assert.deepEqual([v.turn, cards(v), v.sendBlocked], [3, three.slice(1).map((x) => x.text), true]);
    assert.match(boxText(v), /seen\.json is not a list/);
    await w.press(v);
  }
  assert.deepEqual(w.calls, []);
  w.files.set(LEDGER, JSON.stringify({ turn: 2 }));
  await w.tick(2);
  assert.deepEqual([w.a.sendBlocked, w.a.error], [false, ""]);
  await w.press(w.a);
  await w.tick(2);
  assert.deepEqual([w.calls, w.a.phase, w.b.phase], [three.slice(1).map((x) => x.text), "idle", "idle"]);
});

test("a view that opens while seen.json is bad looks again each poll, and shows the cards after the repair", async (t) => {
  const w = await stalling(t);
  w.files.set(LEDGER, "not json");
  const c = await w.open();
  await w.tick(4, [c]);
  assert.deepEqual([c.phase, cards(c)], ["idle", []]);
  assert.match(c.error, /seen\.json/);
  w.files.set(LEDGER, JSON.stringify({ turn: 2, sent: [0] }));
  await w.tick(2, [c]);
  assert.deepEqual([c.phase, cards(c), c.error], ["route", three.slice(1).map((x) => x.text), ""]);
});

for (const [stage, pick, first, warns] of [
  ["trying", (l) => l.trying === 0, 0, true],
  ["dispatch", () => false, 1, true],
  ["failed", (l) => l.sent?.length === 0 && l.trying === undefined, 1, true],
  ["sent", (l) => l.sent?.includes(0) && l.trying === undefined, 1, false],
]) {
  test(`a send that ends in the ${stage} wait: Send in both views and after a reload never starts that part again, and late calls change nothing`, async (t) => {
    const w = await stalling(t, three, { hold: (x) => x.start?.text === three[0].text && ["dispatch", "failed"].includes(stage) });
    // A "failed" mark that does not reach the disk leaves the trying mark, which blocks the part.
    const held = stallWrite(w, pick, { lands: stage !== "failed" });
    w.press(w.a);
    await w.tick(1);
    if (stage === "failed") w.waits[0].fail(new Error("the space did not open"));
    await w.tick(stage === "dispatch" ? 305 : 9);
    const times = () => w.calls.filter((x) => x === three[0].text).length;
    assert.deepEqual([times(), w.calls.length], [first, first]);
    assert.deepEqual([warned(w.a), warned(w.b)], [warns, warns]);
    const next = { ...w.session, sendingParts: null, sendWarning: null, told: null, starts: null, ledger: undefined };
    const reloaded = Object.assign(new PilotView({ editor: w.editor, session: () => next }), { turn: 0 });
    await reloaded.poll();
    const all = [w.a, w.b, reloaded];
    assert.ok(all.every((v) => !cards(v).includes(three[0].text)), "no view has its card");
    const sent = w.press(reloaded);
    // The late "failed" mark comes after the other load's claims here, so it finds another file and writes nothing.
    if (stage === "failed") await sent;
    held.release();
    w.waits.forEach((x) => x.ok());
    await sent;
    await Promise.all([w.press(w.b), w.press(w.a)]);
    await w.tick(5, all);
    for (const v of all) await w.press(v);
    await w.tick(3, all);
    assert.equal(times(), first);
    for (const x of three.slice(1)) assert.equal(w.calls.filter((c) => c === x.text).length, 1, `${x.text} started once`);
    assert.deepEqual(all.map((v) => [v.phase, v.busy]), [["idle", false], ["idle", false], ["idle", false]]);
    assert.deepEqual(w.seen(), { turn: 2, sent: [0, 1, 2], recent: w.seen().recent }, "no load started each part, so the turn stays open");
  });
}

// Two loads of the mod on one pilot folder, such as the build before a reload and the one after it: each has its own
// session and queue, and only seen.json stands between them.

const { PilotView: SecondLoad } = await import("../mods/agent-flows/pilotview.js?load=2");

/** What stalling() gives, with `b` a view of a second load. `load()` opens a view of one more load, with its own session. */
async function twoLoads(t, sends = three, options = {}) {
  const w = await stalling(t, sends, options);
  const load = async () => {
    const session = { paths: w.paths, turn: 2, info: w.session.info, read: w.session.read };
    const v = Object.assign(new SecondLoad({ editor: { ...w.editor }, session: () => session }), { turn: 0 });
    await v.poll();
    return v;
  };
  const b = await load();
  return { ...w, b, load, tick: (seconds = 1, views = [w.a, b]) => w.tick(seconds, views) };
}

/** Counts the writes of seen.json that ended well with part `index` as starting. */
function countClaims(index) {
  const claims = { n: 0 };
  const { writeTextFile, exec } = host;
  host.writeTextFile = async (path, text, expected) => {
    const out = await writeTextFile(path, text, expected);
    if (path === LEDGER && JSON.parse(text).trying === index) claims.n += 1;
    return out;
  };
  host.exec = async (bin, args, options) => {
    const out = await exec(bin, args, options);
    if (bin === "/usr/bin/perl" && out.stdout === "written" && JSON.parse(args.at(-1)).trying === index) claims.n += 1;
    return out;
  };
  return claims;
}

for (const [what, at] of [["run start", 0], ["node message", 2]]) {
  for (const [ledger, text] of [["no seen.json", null], ["a seen.json of an older turn", `${JSON.stringify({ turn: 1 })}\n`]]) {
    test(`two loads that read the same claim state for a ${what} with ${ledger}: one claim and one start`, async (t) => {
      const w = await twoLoads(t, [three[at]], { hold: () => true });
      if (text) w.files.set(LEDGER, text);
      const claims = countClaims(0), read = host.readTextFile, gates = [];
      let reads = 0;
      host.readTextFile = async (path) => {
        const out = await read(path);
        if (path !== LEDGER) return out;
        reads += 1;
        // Each load reads the file at the start of its send, then again for the claim.
        if (reads === 2 || reads === 4) await new Promise((go) => gates.push({ go, out }));
        return out;
      };
      w.press(w.a);
      await w.clock.advance(0);
      w.press(w.b);
      await w.clock.advance(0);
      assert.deepEqual(gates.map((g) => g.out), [text, text], "both loads wait with the same claim state");
      gates.forEach((g) => g.go());
      await w.clock.advance(0);
      assert.deepEqual([claims.n, w.calls], [1, [three[at].text]]);
      w.waits[0].ok();
      await w.tick(3);
      assert.deepEqual([claims.n, w.calls.length, w.a.phase, w.b.phase], [1, 1, "idle", "idle"]);
    });
  }
}

test("the program gives no word with exit code 0: no load starts a part, for a run and for a node message", async (t) => {
  for (const at of [0, 2]) {
    const w = await twoLoads(t, [three[at]]);
    onLedgerWrite(() => ({ code: 0, stdout: "", stderr: "" }));
    await Promise.all([w.press(w.a), w.press(w.b)]);
    await w.tick(2);
    assert.deepEqual([w.calls, w.seen()], [[], null]);
    for (const v of [w.a, w.b]) assert.deepEqual(cards(v), [three[at].text], "the card stays");
  }
});

test("a conflict each time ends the claim with an error, and starts nothing", async (t) => {
  const w = await twoLoads(t, [three[0]]);
  let writes = 0;
  onLedgerWrite(() => { writes += 1; return { code: 0, stdout: "conflict", stderr: "" }; });
  await w.press(w.a);
  assert.match(w.a.error, /another writer changed it each time/);
  assert.deepEqual([writes, w.calls], [8, []]);
});

for (const [what, at] of [["run start", 0], ["node message", 2]]) {
  test(`load B only polls while load A starts the only part, a ${what}: a refusal gives B its card back, and B can start it`, async (t) => {
    let hold = true;
    const w = await twoLoads(t, [three[at]], { hold: () => hold });
    w.press(w.a);
    await w.tick(3);
    assert.deepEqual([w.b.phase, cards(w.b), w.seen()], ["idle", [], { turn: 2, sent: [], trying: 0 }], "B's polls do not close the turn");
    assert.match(w.b.error, /may not have started/);
    w.waits[0].fail(new Error("the space did not open"));
    await w.tick(2);
    assert.deepEqual([cards(w.a), cards(w.b)], [[three[at].text], [three[at].text]]);
    assert.doesNotMatch(boxText(w.b), /may not have started/, "the note goes, as the part can go again");
    hold = false;
    await w.press(w.b);
    await w.tick(2);
    assert.deepEqual([w.calls.length, w.seen().sent, w.a.phase, w.b.phase], [2, undefined, "idle", "idle"]);
  });
}

test("load B's note of a part that load A starts goes when the part started", async (t) => {
  const w = await twoLoads(t, [three[0]], { hold: () => true });
  w.press(w.a);
  await w.tick(2);
  assert.match(w.b.error, /may not have started/);
  w.waits[0].ok();
  await w.tick(2);
  assert.deepEqual([w.b.phase, w.b.error, w.seen()], ["idle", "", { turn: 2 }]);
});

for (const a of ["starts", "is refused"]) {
  for (const b of ["starts", "is refused"]) {
    for (const first of ["A", "B"]) {
      test(`load A claims part 0, which ${a}, and load B part 1, which ${b}, ${first} ends first: only a started part stays in seen.json`, async (t) => {
        let hold = true;
        const w = await twoLoads(t, three.slice(0, 2), { hold: () => hold });
        // A sends one card only: with both, it would go on with part 1 when B's start of it is refused.
        w.a.routes = w.a.routes.slice(0, 1);
        w.press(w.a);
        await w.tick(1);
        w.press(w.b);
        await w.tick(1);
        assert.deepEqual([w.calls, w.seen()], [three.slice(0, 2).map((x) => x.text), { turn: 2, sent: [0], trying: 1 }]);
        hold = false;
        const settle = { A: () => (a === "starts" ? w.waits[0].ok() : w.waits[0].fail(new Error("no"))), B: () => (b === "starts" ? w.waits[1].ok() : w.waits[1].fail(new Error("no"))) };
        settle[first]();
        await w.tick(2);
        if (first === "B" && b === "starts") assert.deepEqual([w.seen(), w.b.phase], [{ turn: 2, sent: [0, 1] }, "idle"], "A's part is not decided, so the turn stays open");
        settle[first === "A" ? "B" : "A"]();
        await w.tick(3);
        const started = [...(a === "starts" ? [0] : []), ...(b === "starts" ? [1] : [])];
        const free = three.slice(0, 2).filter((_x, i) => !started.includes(i)).map((x) => x.text);
        assert.deepEqual(w.seen(), { turn: 2, sent: started });
        assert.deepEqual([cards(w.a), cards(w.b)], [free, free]);
        const c = await w.load();
        assert.deepEqual(cards(c), free, "a reload shows the same cards");
        if (free.length) await w.press(w.b);
        await w.tick(2, [w.a, w.b, c]);
        const times = count(w.calls);
        for (const [i, x] of three.slice(0, 2).entries()) assert.equal(times.get(x.text), started.includes(i) ? 1 : 2);
        assert.deepEqual([w.a, w.b, c].map((v) => [v.phase, warned(v)]), [["idle", false], ["idle", false], ["idle", false]]);
      });
    }
  }
}

test("a refusal gives a part back while the other load still has cards", async (t) => {
  const w = await twoLoads(t, three, { hold: () => true });
  w.press(w.a);
  await w.tick(2);
  assert.deepEqual(cards(w.b), three.slice(1).map((x) => x.text));
  w.waits[0].fail(new Error("the space did not open"));
  await w.tick(2);
  assert.deepEqual([cards(w.b), w.b.phase], [three.map((x) => x.text), "route"]);
});

for (const [when, claimed] of [["before", false], ["after", true]]) {
  test(`load A stops ${when} its claim reaches the disk: ${claimed ? "the next load warns, and the part never goes again" : "the next load can send the part"}`, async (t) => {
    const w = await twoLoads(t, [three[0]]), { exec } = host;
    onLedgerWrite(async (write) => {
      if (claimed) await write();
      return new Promise(() => {});
    });
    w.press(w.a);
    await w.clock.advance(0);
    host.exec = exec;
    assert.deepEqual([w.calls, w.seen()], [[], claimed ? { turn: 2, sent: [], trying: 0 } : null]);
    const next = await w.load();
    assert.deepEqual([cards(next), /may not have started/.test(next.error)], [claimed ? [] : [three[0].text], claimed]);
    await w.press(next);
    await w.tick(3, [next]);
    assert.deepEqual([w.calls, next.phase], [claimed ? [] : [three[0].text], "idle"]);
  });
}

test("a load that stopped after its claim: with no card left, each new load warns once, the turn stays open and nothing starts", async (t) => {
  const w = await twoLoads(t, [three[0]]);
  const left = `${JSON.stringify({ turn: 2, sent: [], trying: 0 })}\n`;
  w.files.set(LEDGER, left);
  await w.tick(3, [w.b]);
  assert.equal(w.b.error, '"Add the 429 test" may not have started: Agent Flows stopped while it started it. It is not sent again.');
  w.b.error = "";
  await w.tick(5, [w.b]);
  assert.equal(w.b.error, "", "once in this load");
  for (let i = 0; i < 2; i += 1) {
    const next = await w.load();
    assert.match(next.error, /^"Add the 429 test" may not have started/);
    assert.equal(next.error.split("may not have started").length, 2);
    await w.press(next);
    await w.tick(3, [next]);
    assert.deepEqual([next.phase, cards(next)], ["idle", []]);
  }
  assert.deepEqual([w.calls, w.files.get(LEDGER)], [[], left]);
});

test("a claim's reply is lost after the write: it is an error, the claim stays, and no load starts the part", async (t) => {
  const w = await twoLoads(t, three.slice(0, 2));
  let lost = false;
  onLedgerWrite(async (write) => {
    const out = await write();
    if (lost) return out;
    lost = true;
    throw new Error("the process timed out");
  });
  await w.press(w.a);
  assert.match(w.a.error, /seen\.json could not be written: the process timed out/);
  assert.deepEqual([w.calls, w.seen()], [[], { turn: 2, sent: [], trying: 0 }]);
  await w.tick(2);
  for (const v of [w.a, w.b]) assert.deepEqual(cards(v), [three[1].text]);
  assert.match(w.a.error, /"Add the 429 test" may not have started/);
  await w.press(w.b);
  await w.tick(3);
  assert.deepEqual([w.calls, w.seen()], [[three[1].text], { turn: 2, sent: [0, 1] }]);
});

test("a late refused mark that finds the file unchanged frees the part, and it starts once more", async (t) => {
  let hold = true;
  const w = await twoLoads(t, [three[0]], { hold: () => hold });
  const held = stallWrite(w, (l) => l.sent?.length === 0 && l.trying === undefined, { lands: false });
  w.press(w.a);
  await w.tick(1);
  w.waits[0].fail(new Error("the space did not open"));
  await w.tick(9);
  assert.deepEqual([cards(w.a), cards(w.b)], [[], []]);
  held.release();
  hold = false;
  await w.tick(2);
  assert.deepEqual([cards(w.a), cards(w.b)], [[three[0].text], [three[0].text]]);
  await Promise.all([w.press(w.a), w.press(w.b)]);
  await w.tick(3);
  assert.deepEqual([w.calls.length, w.a.phase, w.b.phase], [2, "idle", "idle"]);
});

for (const how of ["starts", "is refused"]) {
  test(`load B follows a newer turn while load A's part ${how} late: A changes nothing in the newer turn`, async (t) => {
    const w = await twoLoads(t, three.slice(0, 2), { hold: (x) => x.start?.text === three[0].text });
    w.press(w.a);
    await w.tick(1);
    w.write(3, [three[2]]);
    await w.tick(3, [w.b]);
    assert.deepEqual([w.b.turn, cards(w.b), w.seen()], [3, [three[2].text], { turn: 2 }]);
    await w.press(w.b);
    const before = w.files.get(LEDGER);
    assert.equal(w.seen().turn, 3);
    if (how === "starts") w.waits[0].ok();
    else w.waits[0].fail(new Error("the space did not open"));
    await w.tick(4);
    assert.equal(w.files.get(LEDGER), before);
    assert.deepEqual(w.calls, [three[0].text, three[2].text], "A's next part does not start, as its turn is handled");
  });
}

test("load B's Cancel closes the turn while load A starts a part", async (t) => {
  const w = await twoLoads(t, three.slice(0, 2), { hold: () => true });
  w.press(w.a);
  await w.tick(2);
  w.b.cancelRoutes();
  await w.tick(1);
  assert.deepEqual([w.seen(), w.b.phase], [{ turn: 2 }, "idle"]);
  w.waits[0].ok();
  await w.tick(3);
  assert.deepEqual([w.calls, w.seen(), w.a.phase], [[three[0].text], { turn: 2 }, "idle"]);
});

// Which answers of the pilot count as new (seen.js): the canvas's session keeps them, for every view of the canvas.

const AT = (n) => `2026-12-24T10:0${n}:00.000Z`;
const saidAt = (text, n) => ({ type: "assistant", timestamp: AT(n), message: { content: [{ type: "text", text }] } });

/** Views of one canvas over one real PilotSession, whose transcript the test writes with `say`; `shares` has what each share saw. */
async function answering(t, { sends = three, first = 1, views = 2 } = {}) {
  const { PilotSession } = await import("../mods/agent-flows/session.js");
  const out = setup(sends);
  t.after(() => reset());
  const lines = [{ type: "user", message: { content: "what is left?" } }, ...(first ? [saidAt("AC17 is done.", first)] : [])];
  const session = Object.assign(new PilotSession({ dataDir: "/d", modDir: "/m", canvas: "shop" }), { terminal: "t9" });
  const status = { state: "done" };
  const fsExec = host.exec;
  const text = () => lines.map((l) => JSON.stringify(l)).join("\n");
  Object.assign(session, {
    transcript: async () => "/home/me/pilot.jsonl",
    info: async () => ({ state: "live", address: "t9", status: status.state, statusInfo: status }),
    statusDetail: async () => status,
    screen: async () => "",
  });
  host.exec = async (bin, args, opts) => {
    if (bin === "/usr/bin/stat") return { code: 0, stdout: `${text().length}\n`, stderr: "" };
    if (bin === "/usr/bin/tail") return { code: 0, stdout: text(), stderr: "" };
    return fsExec(bin, args, opts);
  };
  const { isNew } = await import("../mods/agent-flows/seen.js");
  const shares = [];
  const editor = { ...out.editor, sharePilot: () => shares.push(isNew(session, session.answerAt)) };
  const list = Array.from({ length: views }, () => Object.assign(new PilotView({ editor, session: () => session }), { turn: 2 }));
  for (const v of list) await v.poll();
  const say = async (what, n, readers = list) => {
    lines.push(saidAt(what, n));
    for (const v of readers) await v.poll();
  };
  return { ...out, session, status, lines, list, a: list[0], b: list[1], say, shares, editor };
}

test("the first answer counts as seen once for the canvas: a view that opens later still shows a newer one as new", async (t) => {
  const w = await answering(t);
  assert.deepEqual([w.a.unread, w.b.unread], [false, false]);
  await w.say("AC20 is on develop.", 2, [w.a]);
  const c = new PilotView({ editor: w.editor, session: () => w.session });
  await c.poll();
  assert.equal(c.live.at, AT(2), "the new view gets the transcript that another view read");
  assert.deepEqual([w.a.unread, c.unread], [true, true]);
});

test("an answer seen in one view is seen in the other, and a view with an older answer changes nothing", async (t) => {
  const w = await answering(t);
  await w.say("AC20 is on develop.", 2, [w.a]);
  assert.equal(w.b.live.at, AT(1), "the second view has not read it");
  w.a.showTerminal({ spawn() {}, notify() {} });
  assert.equal(w.session.seenAnswer, AT(2));
  assert.deepEqual(w.shares, [false], "shared at once");
  w.b.showTerminal({ spawn() {}, notify() {} });
  assert.equal(w.session.seenAnswer, AT(2), "the older answer does not take its place");
  assert.deepEqual([w.a.unread, w.b.unread], [false, false]);
  await w.b.poll();
  assert.equal(w.b.unread, false);
  await w.say("AC21 is done too.", 3, [w.b]);
  assert.equal(w.session.answerAt, AT(3));
  assert.equal(w.b.unread, true);
});

test("another terminal in a view that is behind clears no answer of the canvas while its reads wait, or when they are dropped", async (t) => {
  const w = await answering(t);
  await w.say("AC20 is on develop.", 2, [w.a]);
  assert.deepEqual([w.a.unread, w.session.answerAt], [true, AT(2)]);
  w.b.liveSource = "t4:claude";
  const tail = w.session.transcriptTail;
  let go;
  w.session.transcriptTail = () => new Promise((ok) => { go = ok; });
  let live = true;
  const read = w.b.poll(() => live).catch(() => {});
  while (!go) await new Promise((ok) => setTimeout(ok, 1));
  assert.equal(w.b.live, null, "the view itself starts again");
  assert.deepEqual([w.a.unread, w.session.answerAt], [true, AT(2)], "while the read of the transcript waits");
  live = false;
  go(null);
  await read;
  w.session.transcriptTail = tail;
  assert.deepEqual([w.a.unread, w.session.answerAt], [true, AT(2)], "after the view closed in the read");
  await w.b.poll();
  assert.deepEqual([w.b.live.at, w.b.unread, w.session.answerAt], [AT(2), true, AT(2)]);
});

test("Send, a typed or sent message and Chat in a view that is behind mark the canvas's newest answer seen", async (t) => {
  const none = { spawn() {}, notify() {} };
  const acts = {
    chat: (v) => v.showTerminal(none),
    type: (v) => { v.input.set_value("AC20"); v.input.handlers.change({}, none); },
    message: (v) => { v.input.set_value("AC20"); v.send(none); },
    send: async (v) => { await v.routeSends(three.slice(0, 1)); await v.sendAll(); },
  };
  for (const [name, act] of Object.entries(acts)) {
    for (const [what, live] of [["an older answer", undefined], ["nothing", null], ["work", { state: "working", text: "" }]]) {
      const w = await answering(t);
      await w.say("AC20 is on develop.", 2, [w.a]);
      if (live !== undefined) w.b.live = live;
      await act(w.b);
      assert.deepEqual([w.session.seenAnswer, w.a.unread, w.shares], [AT(2), false, [false]], `${name} in a view that shows ${what}`);
      await w.say("AC21 is done too.", 3);
      assert.deepEqual([w.a.unread, w.b.unread], [true, true], `${name}: a later answer is new`);
    }
  }
});

test("the press that starts Send marks the answer seen and shares it before the first read of seen.json", async (t) => {
  const w = await answering(t);
  await w.say("I split it into 3 instructions.", 2);
  await w.a.routeSends(three.slice(0, 2));
  assert.equal(w.a.unread, true);
  let reads = 0;
  const read = host.readTextFile;
  host.readTextFile = async (p) => { if (p === LEDGER) reads += 1; return read(p); };
  let go;
  w.editor.route = () => new Promise((ok) => { go = ok; });
  const readsAtShare = [];
  const share = w.editor.sharePilot;
  w.editor.sharePilot = () => { readsAtShare.push(reads); share(); };
  const sent = w.a.sendAll();
  assert.deepEqual([readsAtShare, w.shares], [[0], [false]]);
  assert.deepEqual([w.a.unread, w.b.unread], [false, false]);
  while (!go) await new Promise((ok) => setTimeout(ok, 1));
  await w.say("One more thing: AC22 waits.", 3);
  assert.deepEqual([w.a.unread, w.b.unread], [true, true], "an answer that comes during Send is new");
  w.editor.route = async () => {};
  go();
  await sent;
  assert.equal(w.a.unread, true);
});

test("a repeat warning's first click marks nothing, and a part that fails keeps its card, its error and the seen mark", async (t) => {
  const w = await answering(t);
  await w.say("I split it into 3 instructions.", 2);
  await w.a.routeSends(three.slice(0, 2));
  w.a.repeats = () => (w.a.again ? [] : [{}]);
  await w.a.sendAll();
  assert.deepEqual([w.a.again, w.a.unread, w.shares], [true, true, []]);
  w.editor.route = async () => { throw new Error("the space did not open"); };
  await assert.rejects(w.a.sendAll(), /the space did not open/);
  assert.deepEqual([w.a.routes.length, w.a.unread, w.shares], [2, false, [false]]);
  assert.match(w.a.error, /the space did not open/);
});

test("typing a reply marks the answer seen; an empty box, and the text of a failed message put back, mark nothing", async (t) => {
  const w = await answering(t);
  await w.say("Which one first?", 2);
  const type = (text) => { w.a.input.set_value(text); w.a.input.handlers.change({}, { notify() {} }); };
  type("");
  type("  \n");
  assert.equal(w.a.unread, true);
  w.a.sending = true;
  type("AC20");
  assert.equal(w.a.unread, true, "the box gets the text of a failed message back");
  w.a.sending = false;
  type("AC20");
  assert.deepEqual([w.a.unread, w.shares], [false, [false]]);
  await w.say("AC20 it is.", 3);
  assert.equal(w.a.unread, true, "a later answer is new, also with text in the box");
  let spawned = 0;
  w.a.send({ spawn() { spawned += 1; }, notify() {} });
  assert.deepEqual([spawned, w.a.unread, w.shares], [1, false, [false, false]], "the message that goes marks it");
});

test("typing at an open question keeps the question", async () => {
  const ask = { type: "assistant", message: { content: [{ type: "tool_use", id: "q1", name: "AskUserQuestion", input: { questions: [{ question: "Which scope?", header: "Scope", multiSelect: false, options: [{ label: "API", description: "" }, { label: "AI", description: "" }] }] } }] } };
  const { v } = liveView([ask], { state: "blocked", kind: "question" });
  await v.poll();
  v.input.set_value("The API");
  v.input.handlers.change({}, { notify() {} });
  assert.equal(v.live.state, "asks");
  assert.equal(v.stateWords(theme).text, "Waits for you · a question");
});

test("an answer shown in the open chat of a visible window is seen; a hidden window or a chat that only opens marks nothing", async (t) => {
  const { chatClosed, chatOpened, holdChat, releaseChat } = await import("../mods/agent-flows/chat.js");
  t.after(() => { chatClosed("o1"); chatClosed("o2"); releaseChat("t9"); });
  const w = await answering(t);
  await w.say("AC20 is on develop.", 2);
  holdChat("t9");
  w.a.seeShown(true);
  assert.equal(w.a.unread, true, "the dialog is not there yet");
  chatOpened("o2", "t5");
  w.a.seeShown(true);
  assert.equal(w.a.unread, true, "the chat of another agent");
  chatOpened("o1", "t9");
  w.a.seeShown(false);
  assert.equal(w.a.unread, true, "the window is hidden");
  w.a.seeShown(true);
  assert.equal(w.a.unread, false);
  chatClosed("o1");
  await w.say("AC21 is done too.", 3);
  w.a.seeShown(true);
  assert.equal(w.a.unread, true, "an answer after the close");
});

test("a close that comes late marks the answers up to it, also one read after it, and no later one or another terminal's", async (t) => {
  const w = await answering(t);
  const at = (n, ms = 0) => Date.parse(AT(n)) + ms;
  await w.say("AC20 is on develop.", 2);
  w.a.seeShown(true, { pilot: "t9", shown: at(2, -1) });
  assert.equal(w.a.unread, true, "it came after the close");
  w.a.seeShown(true, { pilot: "t4", shown: at(2, 1) });
  assert.equal(w.a.unread, true, "the chat of a pilot that ended");
  w.a.seeShown(true, { pilot: "t9" });
  assert.equal(w.a.unread, true, "a close in a hidden window says no time");
  w.a.seeShown(true, { pilot: "t9", shown: at(2, 1) });
  assert.deepEqual([w.a.unread, w.b.unread], [false, false]);
  w.a.seeShown(true, { pilot: "t9", shown: at(3, 500) });
  await w.say("AC21 is done too.", 3);
  assert.deepEqual([w.a.unread, w.b.unread], [false, false], "read only after the close, shown before it");
  await w.say("AC22 is done.", 4);
  assert.deepEqual([w.a.unread, w.b.unread], [true, true]);
});

test("a pilot that asks, works or stops has no new answer, and its next answer is new", async (t) => {
  const w = await answering(t);
  await w.say("AC20 is on develop.", 2);
  w.status.state = "working";
  await w.a.poll();
  assert.deepEqual([w.a.unread, w.session.answerAt], [false, null]);
  w.status.state = "done";
  await w.say("AC21 is done too.", 3);
  assert.deepEqual([w.a.unread, w.session.answerAt], [true, AT(3)]);
});

/** A run of canvas shop in `status` with a Request and the agent nodes `ids`, in the order of its flow. */
const flowRun = (id, status, ids = ["planner", "builder"], more = {}) => ({
  id, number: Number(id), name: "Shop API · Limits", canvas: "shop", status, request: "limits-request",
  flow: { nodes: [{ id: "req", kind: "request" }, ...ids.map((n) => ({ id: n, kind: "agent", template: n })), { id: "ok", kind: "gate" }] }, ...more,
});
/** Runs newest first, as runner.list() gives them: two active, two finished, a stopped one and one of another canvas. */
const mixedRuns = () => [
  flowRun("9", "done", ["planner", "builder"], { canvas: "other" }), flowRun("8", "done"), flowRun("7", "needs"), flowRun("6", "stopped"), flowRun("5", "running"), flowRun("4", "done"),
];

test("the places of a send: the pilot's pick once, new runs, active runs, finished runs, with the newest run first and the nodes in flow order", () => {
  const { view } = setup([], { runs: mixedRuns() });
  const v = view(), keys = (send) => v.targets(send).map((o) => o.key);
  const news = ["request:limits-request", "request:theme-request"];
  const active = ["run:7:planner", "run:7:builder", "run:5:planner", "run:5:builder"];
  const done = ["run:8:planner", "run:8:builder", "run:4:planner", "run:4:builder"];
  const all = [...news, ...active, ...done];
  const picks = { "request:theme-request": { request: "theme-request" }, "run:5:builder": { run: "5", node: "builder" }, "run:7:planner": { run: "7", node: "planner" }, "run:4:builder": { run: "4", node: "builder" } };
  assert.deepEqual(keys({ request: "limits-request" }), all);
  for (const [key, send] of Object.entries(picks)) assert.deepEqual(keys(send), [key, ...all.filter((k) => k !== key)], key);
  for (const send of [{ run: "6", node: "builder" }, { run: "9", node: "builder" }]) assert.deepEqual(keys(send), all, "a stopped run and another canvas's run are no places");
  assert.deepEqual(v.targets({ run: "4" })[0].key, "run:4:builder", "a send with no node goes to the Builder");
  assert.deepEqual(v.targets({ request: "limits-request" }).filter((o) => o.done).map((o) => o.key), done);
});

test("the dropdown's rows have a heading over the finished runs, none when no finished run is left, and none over the pilot's pick", () => {
  const rows = (runs, send) => { const { view } = setup([], { runs }); return placeRows(view().targets(send)).map((r) => r.key); };
  const list = rows(mixedRuns(), { request: "limits-request" });
  assert.equal(list.indexOf("finished"), list.indexOf("run:8:planner") - 1);
  assert.ok(!rows([flowRun("5", "running")], { request: "limits-request" }).includes("finished"));
  assert.deepEqual(rows([flowRun("4", "done", ["builder"])], { run: "4", node: "builder" }), ["run:4:builder", "request:limits-request", "request:theme-request"]);
});

test("a place shows the run number and the node, then the workflow without the canvas's name", () => {
  const { view } = setup([], { runs: mixedRuns() });
  const of = (key) => { const o = view().targets({ request: "limits-request" }).find((x) => x.key === key); return [o.name, o.about, o.label]; };
  assert.deepEqual(of("run:7:builder"), ["#7 → Builder", "Limits", "Shop API · Limits · #7 → Builder"]);
  assert.deepEqual(of("run:4:builder"), ["#4 → Builder", "Limits", "Shop API · Limits · #4 → Builder"]);
  assert.deepEqual(of("request:theme-request"), ["New run", "Theme", "Theme → new run"]);
});

const by = (root, id) => walk(root).find((e) => e.$id === id) ?? null;
const longText = (first) => `${first} ${"Keep the public contract of the API as it is now and add a test for each case. ".repeat(12)}`.trim();
const threePlaces = [
  { request: "limits-request", text: longText("Add the 429 test.") },
  { run: "7", node: "builder", text: longText("Check the quota limits.") },
  { run: "4", node: "builder", text: longText("Add the monthly quota.") },
];

/** A view with the cards of `sends` in turn 2 on a canvas of `size` with mixedRuns(), and what its draws and presses give. */
async function placing(sends = threePlaces, { size = { width: 900, height: 700 }, runs = mixedRuns(), recent = null } = {}) {
  const out = setup(sends, { runs }), focus = { n: 0 };
  Object.assign(out.editor, { size, slug: "shop", runsLoaded: () => true, openPilotSettings() {}, local: (e) => ({ x: e.position.x, y: e.position.y }), focusCanvas() { focus.n += 1; }, popup: Editor.prototype.popup });
  if (recent) out.files.set(`${out.paths.dir}/seen.json`, JSON.stringify({ turn: 1, recent }));
  const v = out.view();
  await v.routeSends(sends, out.session);
  const cx = { stops: 0, stop_propagation() { cx.stops += 1; }, notify() {}, spawn: (f) => f(cx) };
  const draw = () => { const root = v_flex(); for (const o of v.overlays(theme, size)) root.child(o); return root; };
  const open = (i) => by(draw(), `pilot-route-place-${i}`).handlers.on_mouse_down({ position: { x: 200, y: 310 }, bounds: { x: 190, y: 300, width: 510, height: 30 } }, cx);
  const list = () => by(draw(), "pilot-places-list");
  return { ...out, v, cx, draw, open, list, focus, picks: () => v.routes.map((r) => r.pick) };
}

test("the name on a card opens the dropdown, a click on a place moves only that card, and the button goes back to the pilot's pick", async () => {
  const w = await placing();
  const given = ["request:limits-request", "run:7:builder", "run:4:builder"];
  assert.deepEqual(w.picks(), given);
  assert.equal(w.list(), null);
  w.open(1);
  const rows = texts(w.list());
  assert.deepEqual(rows.slice(0, 4), ["✓", "#7 → Builder", "Limits", "Pilot's pick"], "the pilot's pick is first, with both marks");
  assert.equal(rows.filter((x) => x === "Pilot's pick").length, 1);
  assert.equal(rows.filter((x) => x === "Finished runs").length, 1);
  const click = w.list().handlers.on_item_click;
  click("finished", w.cx);
  assert.deepEqual([w.picks(), Boolean(w.v.places)], [given, true], "the heading is no place");
  click("run:8:planner", w.cx);
  assert.deepEqual([w.picks(), w.v.places, w.list()], [[given[0], "run:8:planner", given[2]], null, null]);
  w.open(1);
  const moved = texts(w.list());
  assert.equal(moved[moved.indexOf("#8 → Planner") - 1], "✓");
  assert.equal(moved[moved.indexOf("Pilot's pick") - 2], "#7 → Builder");
  assert.ok(!moved.includes("· finished"), "the heading says it for the rows under it");
  w.v.closePlaces();
  assert.equal(texts(w.draw()).filter((x) => x === "· finished").length, 2, "the cards at runs 8 and 4 say it");
  const box = w.draw();
  assert.ok(texts(box).includes("The pilot sent it to Shop API · Limits · #7 → Builder"));
  assert.deepEqual([0, 2].map((i) => by(box, `pilot-route-restore-${i}`)), [null, null]);
  by(box, "pilot-route-restore-1").handlers.on_click({}, w.cx);
  assert.deepEqual(w.picks(), given);
  assert.equal(by(w.draw(), "pilot-route-restore-1"), null);
});

test("a press outside, left or right, closes the dropdown, goes no further and keeps the pick; the wheel stays off the cards and the canvas", async () => {
  const w = await placing(), before = w.picks();
  for (const button of ["left", "right"]) {
    w.open(0);
    const at = w.cx.stops, out = by(w.draw(), "pilot-places-out");
    out.calls.find((c) => c[0] === "on_mouse_down" && c[1] === button)[2]({}, w.cx);
    assert.deepEqual([w.v.places, w.cx.stops, w.picks()], [null, at + 1, before]);
  }
  w.open(0);
  const root = w.draw(), at = w.cx.stops;
  by(root, "pilot-places").handlers.on_scroll_wheel({}, w.cx);
  by(root, "pilot-places-out").handlers.on_scroll_wheel({}, w.cx);
  assert.equal(w.cx.stops, at + 2);
  const last = w.draw().kids;
  assert.equal(last.at(-1).$id, "pilot-places-out", "it is drawn over the prompt box, not in it");
});

test("the dropdown takes the keys for Escape, but not from the prompt box while you type there", async () => {
  const w = await placing();
  w.open(0);
  assert.equal(w.focus.n, 1);
  w.v.closePlaces();
  w.v.typing = true;
  w.open(0);
  assert.equal(w.focus.n, 1);
});

for (const [what, block, free] of [
  ["a send of this view", (w) => { w.v.routing = { done: 0, of: 3 }; }, (w) => { w.v.routing = null; }],
  ["a send of another view", (w) => { w.session.sendingParts = { owner: {}, routing: {} }; }, (w) => { w.session.sendingParts = null; }],
  ["an error of seen.json", (w) => { w.v.sendBlocked = true; }, (w) => { w.v.sendBlocked = false; }],
]) {
  test(`${what} closes the dropdown, turns the name and the restore button off, and a click on an old draw changes nothing`, async () => {
    const w = await placing();
    w.v.moveTo(w.v.routes[1], 2, "run:8:planner");
    const old = w.draw(), before = w.picks();
    w.open(0);
    const rows = w.list();
    block(w);
    rows.handlers.on_item_click("run:5:planner", w.cx);
    by(old, "pilot-route-restore-1").handlers.on_click({}, w.cx);
    by(old, "pilot-route-place-0").handlers.on_mouse_down({ position: { x: 0, y: 0 } }, w.cx);
    assert.deepEqual([w.picks(), w.v.places, w.list()], [before, null, null]);
    const box = w.draw();
    assert.equal(by(box, "pilot-route-place-0").handlers.on_mouse_down, undefined);
    assert.equal(by(box, "pilot-route-restore-1").handlers.on_click, undefined);
    free(w);
    assert.equal(w.list(), null, "it stays closed after the block");
  });
}

test("Send, ⌘↵'s call, Cancel, an error of seen.json and a new turn close the dropdown", async () => {
  const cases = {
    send: (w) => w.v.sendAll(w.cx),
    cancel: (w) => w.v.cancelRoutes(),
    error: (w) => { w.files.set(`${w.paths.dir}/seen.json`, "{"); return w.v.refreshRoutes(w.session); },
    turn: (w) => { w.files.set(w.paths.status, JSON.stringify({ turn: 3, state: "working" })); w.session.read = async () => ({ live: true, agent: "working", status: null }); return w.v.pollState(w.session); },
  };
  for (const [name, act] of Object.entries(cases)) {
    const w = await placing();
    w.open(0);
    const row = w.list().handlers.on_item_click;
    await act(w);
    assert.equal(w.v.openMenu(), null, name);
    row("run:5:planner", w.cx);
    assert.ok(!w.picks().includes("run:5:planner"), `${name}: an old row moves nothing`);
  }
});

test("a first Send that only warns closes the dropdown too", async () => {
  const w = await placing(threePlaces, { recent: [{ run: "7", node: "builder", at: Date.now() - 2000, turn: 1 }] });
  w.open(0);
  await w.v.sendAll(w.cx);
  assert.deepEqual([w.started, w.v.again, w.v.places], [[], true, null]);
});

test("a refresh keeps each card's place and the dropdown of a card that stays; one whose card or place goes changes nothing", async () => {
  const runs = mixedRuns(), w = await placing(threePlaces, { runs });
  w.v.moveTo(w.v.routes[1], 2, "run:8:planner");
  w.open(1);
  runs.unshift(flowRun("10", "running"));
  w.files.set(`${w.paths.dir}/seen.json`, JSON.stringify({ turn: 2, sent: [0] }));
  assert.equal(await w.v.refreshRoutes(w.session), true);
  assert.deepEqual(w.picks(), ["run:8:planner", "run:4:builder"], "part 0 went, and the others keep their places");
  assert.ok(texts(w.list()).includes("#10 → Planner"), "the open dropdown lists the new run");
  const row = w.list().handlers.on_item_click;
  runs.splice(runs.findIndex((r) => r.id === "5"), 1);
  await w.v.refreshRoutes(w.session);
  row("run:5:planner", w.cx);
  assert.deepEqual(w.picks(), ["run:8:planner", "run:4:builder"], "a place that is gone");
  w.open(0);
  const gone = w.list().handlers.on_item_click;
  w.files.set(`${w.paths.dir}/seen.json`, JSON.stringify({ turn: 2, sent: [0, 1] }));
  await w.v.refreshRoutes(w.session);
  assert.equal(w.list(), null, "its card went");
  gone("run:7:planner", w.cx);
  assert.deepEqual(w.picks(), ["run:4:builder"]);
});

test("another view that starts to send makes this view draw again, so its dropdown goes and its names dim", async (t) => {
  const w = await stalling(t, three, { hold: () => true });
  w.b.places = { r: w.b.routes[0], turn: 2, at: { x: 0, y: 0, w: 0, h: 0 } };
  w.press(w.a);
  const [, draws] = await w.tick(1);
  assert.deepEqual([draws, w.b.places], [1, null]);
});

test("the way back shows only while the pilot's place is there; without it the line names that place", async () => {
  const runs = mixedRuns(), w = await placing(threePlaces, { runs });
  w.v.moveTo(w.v.routes[1], 2, "request:theme-request");
  runs.splice(runs.findIndex((r) => r.id === "7"), 1);
  await w.v.refreshRoutes(w.session);
  const box = w.draw();
  assert.equal(w.picks()[1], "request:theme-request");
  assert.ok(texts(box).includes("The pilot sent it to run 7, node builder"));
  assert.equal(by(box, "pilot-route-restore-1"), null);
});

test("a move and the way back each put Send back, and the same place again does not; the second Send tells a finished run's node once", async () => {
  const w = await placing([threePlaces[2]], { recent: [{ run: "4", node: "builder", at: Date.now() - 2000, turn: 1 }] });
  const routed = [];
  w.editor.route = async (x) => { routed.push(x); };
  const r = w.v.routes[0];
  await w.v.sendAll();
  assert.deepEqual([routed, w.v.again], [[], true], "the first Send only warns");
  w.v.moveTo(r, 2, "run:4:builder");
  assert.equal(w.v.again, true);
  w.v.moveTo(r, 2, "request:theme-request");
  assert.equal(w.v.again, false);
  w.v.again = true;
  by(w.draw(), "pilot-route-restore-0").handlers.on_click({}, w.cx);
  assert.deepEqual([w.v.again, w.picks()], [false, ["run:4:builder"]]);
  assert.ok(texts(w.draw()).some((x) => x.startsWith("⚠ Run #4 Builder got a send")));
  await w.v.sendAll();
  assert.deepEqual([routed, w.v.again], [[], true]);
  await w.v.sendAll();
  assert.deepEqual(routed, [{ action: "tell", run: "4", node: "builder", text: threePlaces[2].text }]);
});

test("a card shows its place's name over 3 lines of its text, and Show all gives the rest", async () => {
  const w = await placing();
  const card = () => by(w.draw(), "pilot-route-1"), all = threePlaces[1].text;
  assert.equal(card().kids[0].$id, "pilot-route-place-1", "the name is on top");
  assert.ok(card().kids[0].calls.some((c) => c[0] === "tooltip" && c[1] === "Shop API · Limits · #7 → Builder"));
  const shown = texts(card()).find((x) => x.startsWith("Check the quota"));
  assert.ok(shown.endsWith("…") && shown.length < 300 && all.startsWith(shown.slice(0, -1)));
  const before = w.v.boxHeight();
  by(card(), "pilot-route-text-1").handlers.on_click({}, w.cx);
  assert.ok(texts(card()).includes(all));
  assert.ok(w.v.cardHeight(w.v.routes[1]) > 137 && w.v.boxHeight() >= before);
  by(card(), "pilot-route-text-1").handlers.on_click({}, w.cx);
  assert.ok(texts(card()).includes(shown));
  assert.equal(by((await placing([{ request: "limits-request", text: "Fix the typo" }])).draw(), "pilot-route-text-0"), null, "a short text has no Show all");
});

test("the box's height counts three long cards as drawn, their way back, cut note and warning, up to the limit of the list", async () => {
  const w = await placing(threePlaces, { size: { width: 936, height: 1200 }, recent: [{ run: "7", node: "builder", at: Date.now() - 2000, turn: 1 }] });
  const { v } = w, [a, b, c] = v.routes, warned = 5 + 2 * 19;
  assert.deepEqual([a, b, c].map((r) => v.cardHeight(r)), [137, 137 + warned, 137], "137 as measured in Herdr");
  assert.equal(v.boxHeight(), 46 + 100 + 3 * 137 + warned + 2 * 6);
  v.moveTo(a, 2, "request:theme-request");
  assert.equal(v.cardHeight(a), 137 + 5 + 26);
  c.send = { ...c.send, cut: 40 };
  assert.equal(v.cardHeight(c), 137 + 5 + 19);
  w.editor.size.height = 409;
  assert.equal(v.boxHeight(), 46 + 100 + 204.5, "at the limit the list scrolls");
  w.editor.size.height = 200;
  assert.equal(v.boxHeight(), 46 + 100 + 160);
  w.editor.size = { width: 296, height: 683 };
  assert.equal(v.boxHeight(), 46 + 100 + 21 + 341.5, "a second line of the title in a narrow canvas");
});

test("the dropdown stays in the canvas: under the name, over it when only that fits, else moved, at most 260 high", () => {
  const rows = Array.from({ length: 40 }, () => ({ h: 30 })), at = { x: 213, y: 98, w: 510, h: 28 };
  assert.deepEqual(placeBox(at, rows, { width: 936, height: 900 }), { x: 213, y: 130, w: 510, h: 260 });
  assert.deepEqual(placeBox({ ...at, y: 700 }, rows, { width: 936, height: 900 }), { x: 213, y: 436, w: 510, h: 260 });
  assert.deepEqual(placeBox(at, rows, { width: 936, height: 300 }), { x: 213, y: 32, w: 510, h: 260 });
  assert.deepEqual(placeBox(at, rows, { width: 936, height: 180 }), { x: 213, y: 8, w: 510, h: 164 });
  assert.deepEqual(placeBox({ x: 40, y: 10, w: 180, h: 28 }, rows.slice(0, 2), { width: 230, height: 300 }), { x: 8, y: 42, w: 214, h: 74 });
});

test("cutLines counts lines as linesOf does, and marks what it cuts", () => {
  assert.deepEqual(cutLines("one two three", 10, 50, 3), { text: "one two three", cut: false });
  assert.deepEqual(cutLines("one two three four", 10, 50, 3), { text: "one two three…", cut: true });
  assert.deepEqual(cutLines("a\nb\nc\nd", 10, 50, 3), { text: "a\nb\nc…", cut: true });
  assert.deepEqual(cutLines("a\nb\nc", 10, 50, 3), { text: "a\nb\nc", cut: false });
  assert.deepEqual(cutLines("abcdefghijklmnopqrstuvwxyz", 10, 50, 2), { text: "abcdefghi…", cut: true });
});

test("the note with Send again is beside the buttons, and on its own line in a narrow canvas, where it does not push the cards away", async () => {
  const w = await placing(threePlaces, { recent: [{ run: "7", node: "builder", at: Date.now() - 2000, turn: 1 }] });
  await w.v.sendAll(w.cx);
  const said = "Click again to send it to the Builder a second time.";
  const row = () => walk(w.draw()).find((e) => e.kids?.some?.((k) => k?.$id === "pilot-route-send"));
  assert.ok(texts(row()).includes(said));
  w.editor.size = { width: 296, height: 683 };
  assert.ok(!texts(row()).includes(said) && texts(w.draw()).includes(said));
  const tall = w.v.boxHeight();
  w.v.again = false;
  assert.equal(tall - w.v.boxHeight(), 2 * 19 + 8);
  assert.ok(!texts(w.draw()).includes(said));
});

test("the name of a place has a width of its own up to the row's, and the finished mark goes where it leaves the name too little", async () => {
  const w = await placing([threePlaces[2]]);
  const first = () => walk(w.list()).find((e) => e.kids?.length === 1 && e.kids[0] === "#4 → Builder");
  const most = (e) => e.calls.find((c) => c[0] === "max_w")?.[1];
  w.open(0);
  assert.equal(most(first()), 510 - 54 - 70 - 64);
  assert.ok(texts(w.list()).includes("· finished"));
  w.editor.size = { width: 296, height: 683 };
  w.v.places.at = { x: 37, y: 193, w: 222, h: 28 };
  const list = by(w.v.placeMenu(theme, w.editor.size), "pilot-places-list");
  assert.ok(texts(list).includes("#4 → Builder") && !texts(list).includes("· finished"));
});

test("Make goes on after a conflict: it makes drafts 1 and 3, and the next Make makes only draft 2 under a free name", async () => {
  reset();
  const paths = pilotPaths("/d", "home"), dir = "/d/workflows";
  const names = { "acme-api": "Acme API", "acme-web": "Acme Web", "acme-docs": "Acme Docs" };
  const draftOf = (slug) => serialize({ ...flow, name: names[slug], folder: `/w/${slug}`, space: { name: "acme", id: "s1" } });
  const { files } = fakeFiles({ [`${dir}/home.json`]: serialize({ ...flow, name: "Home" }), ...Object.fromEntries(Object.keys(names).map((s) => [`${paths.drafts}/${s}.json`, draftOf(s)])) });
  host.spaces = () => [{ id: "s1", name: "acme", folder: "/w/acme", machine: null, active: true, tabs: [] }];
  const session = { paths, turn: 1, draft: async (slug) => files.get(`${paths.drafts}/${slug}.json`) ?? null };
  const ed = new Editor({ dir, nodesDir: "/d/nodes", examples: "/m/examples", canvas: "home", pilot: () => session, runner: () => null, runsLoaded: () => true, route: async () => {} });
  await ed.load();
  const v = ed.pilot, cx = { spawn: (f) => { cx.last = f(cx); return cx.last; }, notify() {}, stop_propagation() {}, sleep: async () => {} };
  const tabs = () => callsOf("run").filter(([n]) => n === "tab.new").map(([, a]) => a.props.canvas);
  await v.loadBatch(Object.keys(names));
  assert.deepEqual(v.batch.map((i) => [i.file, i.keep]), [["acme-api", true], ["acme-web", true], ["acme-docs", true]]);
  const theirs = serialize({ ...flow, name: "Someone's web" });
  files.set(`${dir}/acme-web.json`, theirs);
  await Promise.all([v.makeCanvases(cx), v.makeCanvases(cx)]);
  assert.equal(files.get(`${dir}/acme-web.json`), theirs);
  assert.deepEqual([files.has(`${dir}/acme-api.json`), files.has(`${dir}/acme-docs.json`)], [true, true]);
  assert.deepEqual(Object.keys(names).map((s) => files.has(`${paths.drafts}/${s}.json`)), [false, true, false], "only the draft that is left stays");
  assert.deepEqual([v.phase, v.batch.map((i) => [i.slug, i.file])], ["batch", [["acme-web", "acme-web-2"]]]);
  assert.match(v.error, /^Acme Web is not made: there is a canvas file called acme-web\.json now\./);
  assert.ok(texts(v.batchDialog(theme)).some((x) => x === v.error), "the table shows it");
  assert.equal(ed.flash, "Made 2 canvases.");
  assert.deepEqual(tabs(), ["acme-api", "acme-docs"]);
  const first = files.get(`${dir}/acme-api.json`);
  ed.key({ keystroke: "cmd-enter" }, cx);
  await cx.last;
  assert.deepEqual([...files.keys()].filter((p) => p.startsWith(`${dir}/`)).sort(), ["acme-api", "acme-docs", "acme-web-2", "acme-web", "home"].map((s) => `${dir}/${s}.json`));
  assert.equal(files.get(`${dir}/acme-api.json`), first);
  assert.deepEqual(tabs(), ["acme-api", "acme-docs", "acme-web-2"]);
  assert.deepEqual([v.phase, v.error, ed.flash, files.has(`${paths.drafts}/acme-web.json`)], ["idle", "", "Made 1 canvas.", false]);
  reset();
});

test("a disk error in Make keeps the draft and its file name, and Make can go again", async () => {
  const { view, files, editor, waitCx } = await spaceMoveView();
  const item = { slug: "acme-web", file: "acme-web", flow: { ...flow, name: "Acme Web" }, at: { id: "s2", name: "web", folder: "/w/acme-web" }, issue: "", keep: true };
  files.set("/d/pilot/shop/drafts/acme-web.json", "x");
  Object.assign(view, { phase: "batch", batch: [item], draft: null, base: null });
  const write = host.writeTextFile, tried = new Set();
  host.writeTextFile = async (path) => { tried.add(path); throw new Error("disk full"); };
  await view.makeCanvases(waitCx);
  assert.deepEqual([[...tried], view.batch.map((i) => i.file), view.phase], [["/d/workflows/acme-web.json"], ["acme-web"], "batch"]);
  assert.match(view.error, /^Acme Web is not made: disk full\./);
  host.writeTextFile = write;
  await view.makeCanvases(waitCx);
  assert.ok(files.has("/d/workflows/acme-web.json"));
  assert.equal(editor.flash, "Made 1 canvas.");
  reset();
});

test("a Keep whose file changed at the write makes no space and deletes no run", async () => {
  const { view, files, events, waitCx } = await spaceMoveView({ targetSpace: { name: "docs" }, deletes: [{ run: "12" }] });
  const file = "/d/workflows/shop.json", theirs = serialize({ ...flow, space: { name: "api", id: "s1" }, description: "Late edit" }), write = host.writeTextFile;
  host.writeTextFile = async (path, ...rest) => { if (path === file) files.set(file, theirs); return write(path, ...rest); };
  await view.keep(waitCx);
  assert.equal(files.get(file), theirs);
  assert.deepEqual(events.filter(([c]) => ["space.new", "route", "tab.close"].includes(c)), []);
  assert.match(view.error, /The canvas changed since this review opened/);
  reset();
});

// ---- a new canvas with no kept change --------------------------------------------------------------------------------

const callOf = (e, key) => e.calls.find((c) => c[0] === key)?.slice(1);

test("the review of a new canvas with only Requests says what it is at each width, with no count, no Drop all and no list", async () => {
  const wanted = { 1: "New blank canvas", 2: "New canvas with 2 Requests", 3: "New canvas with 3 Requests" };
  for (const [n, words] of Object.entries(wanted)) {
    const w = await draftWorld(blankDraft(Number(n)), { leftOut: "Agent nodes: you named no job." });
    for (const width of [1400, 800, 460, 364]) {
      w.ed.size = { width, height: 800 };
      const where = `${n} at ${width}`;
      assert.deepEqual(w.about(), [words, "Left out: Agent nodes: you named no job."], where);
      assert.deepEqual(w.says().filter((x) => LABELS.test(x)), [], where);
      assert.equal(w.says().includes("check passes"), width > 364, `${where}: the check is left out where it would be cut`);
      assert.equal(w.piece("pilot-changes"), null, where);
      assert.ok(callOf(w.piece("pilot-review-bar"), "w")[0] <= width - 28, `${where}: the bar stays on the canvas`);
    }
  }
  reset();
});

test("a new canvas with no change that fails the check shows its problems with no count, and neither the button nor ⌘↵ writes it", async () => {
  for (const [draft, problem] of [[blankDraft(0), /^▲ The canvas has no Request node\.$/], [blankDraft(1, { bad: true }), /^▲ "Bad Id" is not a node id/]]) {
    const w = await draftWorld(draft);
    for (const width of [1400, 364]) {
      w.ed.size = { width, height: 800 };
      assert.match(w.about()[0], problem);
      assert.ok(!w.about().some((x) => /^New /.test(x)));
      assert.deepEqual(w.says().filter((x) => LABELS.test(x)), []);
      assert.equal(w.says().includes("1 problem"), width > 364);
    }
    assert.equal(await w.click("pilot-keep"), false, "Save canvas is off");
    await w.key();
    assert.deepEqual(w.made(), []);
    assert.equal(w.v.phase, "review");
  }
  reset();
});

test("after Drop all on a new canvas the bar says what Save canvas saves, and Keep all brings the changes back", async () => {
  for (const [n, words] of [[1, "Nothing is kept. Save canvas saves only the Request."], [2, "Nothing is kept. Save canvas saves only the 2 Requests."]]) {
    const w = await draftWorld(largeDraft(n));
    assert.equal(w.piece("pilot-review-about"), null, "no line while a change is kept");
    const top = callOf(w.piece("pilot-changes"), "top")[0];
    await w.click("pilot-all");
    for (const width of [1400, 364]) {
      w.ed.size = { width, height: 800 };
      assert.deepEqual(w.about(), [words]);
      assert.ok(w.says().includes("2 changes") && w.says().includes("Keep all"), "the list stays");
    }
    w.ed.size = { width: 1400, height: 800 };
    assert.ok(callOf(w.piece("pilot-changes"), "top")[0] >= top + 33, "the list is under the line");
    await w.click("pilot-all");
    assert.deepEqual([w.v.kept.size, w.v.merged().nodes.length, w.v.merged().wires.length], [2, n + 2, 2]);
    assert.equal(w.piece("pilot-review-about"), null);
    await w.click("pilot-all");
    assert.equal(await w.click("pilot-keep"), true);
    assert.deepEqual(w.made(), ["acme-docs.json"]);
    assert.deepEqual(w.disk("acme-docs.json").nodes.map((x) => x.id), largeDraft(n).nodes.filter((x) => x.kind === "request").map((x) => x.id));
    assert.deepEqual(w.disk("acme-docs.json").wires, []);
  }
  reset();
});

test("a long Left out note takes 3 lines of the bar with its full text in a tooltip, and an error of Save canvas shows under it", async () => {
  const long = "Agent nodes: the acme-docs repo has no files yet. ".repeat(11).trim();
  const w = await draftWorld(blankDraft(1), { leftOut: long, size: { width: 460, height: 800 } });
  const line = w.piece("pilot-review-about-1");
  assert.match(w.texts(line)[0], /…$/);
  assert.deepEqual(callOf(line, "tooltip"), [`Left out: ${long}`]);
  const L = w.v.reviewBarLayout(theme, []);
  assert.equal(L.about.h, 6 + 9 + 4 * 18 + 2);
  w.files.set("/d/workflows/acme-docs.json", serialize({ ...flow, name: "Someone's docs" }));
  const theirs = w.files.get("/d/workflows/acme-docs.json");
  await w.click("pilot-keep");
  assert.equal(w.files.get("/d/workflows/acme-docs.json"), theirs, "a file of the same name stays");
  assert.match(w.texts(w.piece("pilot-review-message"))[0], /^▲ You have a workflow file called acme-docs\.json/);
  assert.equal(w.about()[0], "New blank canvas");
  assert.equal(w.v.reviewBarLayout(theme, []).top, L.top + w.v.reviewBarLayout(theme, []).message.h);
  reset();
});

test("a blank draft of a batch opens on the canvas and goes back, and ⌘↵ in the list makes only the ticked canvases", async () => {
  const w = await draftWorld(blankDraft(1)), { v, ed, files, cx } = w;
  const at = pilotPaths("/d", "home").drafts;
  for (const s of ["acme-one", "acme-two"]) files.set(`${at}/${s}.json`, serialize({ ...blankDraft(1), name: s, folder: `/w/${s}` }));
  await v.loadBatch(["acme-one", "acme-two"]);
  assert.deepEqual(v.batch.map((i) => [i.slug, i.keep, i.issue]), [["acme-one", true, ""], ["acme-two", true, ""]]);
  v.preview(v.batch[0]);
  await w.key();
  assert.deepEqual([w.made(), v.phase], [[], "batch-view"], "⌘↵ on the open draft makes nothing");
  assert.ok(walk(ed.render(theme, { focus() {}, is_focused: () => false }, null)).some((e) => e.$id === "batch-back"));
  await w.click("batch-back");
  assert.equal(v.phase, "batch");
  v.batch[1].keep = false;
  ed.key({ keystroke: "cmd-enter" }, cx);
  await cx.last;
  assert.deepEqual(w.made(), ["acme-one.json"]);
  assert.deepEqual(w.disk("acme-one.json").nodes.map((n) => n.id), ["request-1"]);
  reset();
});

for (const multiLine of [true, false]) {
  test(`a released prompt box of ${multiLine ? "several lines" : "one line"} stops no draw, shows its hint and sends nothing, then gets its text back`, async () => {
    const { InputState } = await import("gpui-base");
    const { v, sent } = pasteView(multiLine ? {} : { kit: { InputState } }), kind = multiLine ? "textarea" : "input";
    const old = v.input, full = () => v.boxFull({ dot: false });
    assert.deepEqual([old.kind, v.multiLine, full()], [kind, multiLine, false]);
    old.set_value("Fix the limits");
    old.handlers.change(null, cx);
    assert.equal(full(), true, "a box with text shows in full");
    v.images = [{ path: "/d/a.png", w: 10, h: 10, name: "a" }];
    assert.ok(ids(v.promptBox(theme, 560)).includes("pilot-send"));
    v.typing = true;
    old.release();
    const box = v.promptBox(theme, 560);
    assert.ok(texts(box).includes("Ask the pilot · / for commands"));
    assert.equal(ids(box).includes("pilot-send"), false, "no Send, also with an image");
    assert.equal(v.rows(560), 1);
    v.send(cx);
    await settle();
    assert.deepEqual([sent, v.images.length], [[], 1]);
    v.typing = false;
    v.images = [];
    assert.equal(full(), false, "a released box counts as empty");
    v.typing = true;
    assert.equal(v.mend(), true);
    assert.deepEqual([v.input === old, v.input.kind, v.multiLine, v.input.value(), v.typing, v.mend()], [false, kind, multiLine, "Fix the limits", false, false]);
    assert.ok(walk(v.promptBox(theme, 560)).some((e) => e.kind === kind && e.args[0] === v.input));
    v.input.handlers.focus();
    old.handlers.blur();
    assert.equal(v.typing, true, "the old field changes nothing");
    v.input.set_value("Fix the limits now");
    v.input.handlers.change(null, cx);
    v.input.release();
    v.mend();
    assert.equal(v.input.value(), "Fix the limits now", "the new field keeps its next edit");
    if (multiLine) v.input.set_value("Fix the limits now\n");
    v.input.handlers.submit({ shift: false, secondary: false }, cx);
    await settle();
    assert.deepEqual([sent, v.input.value()], [["Fix the limits now"], ""]);
  });
}

test("Enter and Ctrl+J in a prompt box that Herdr releases then send nothing and give no error", async () => {
  const { dropNewline } = await import("../mods/agent-flows/pilotview.js");
  const { InputState, TextareaState } = await import("gpui-base");
  const { findId } = await import("gpui-kit");
  for (const State of [InputState, TextareaState]) {
    const st = State.new({}), { selected_range } = st;
    st.set_value("one\n");
    st.selected_range = () => { st.release(); return selected_range(); };
    assert.equal(dropNewline(st), false, "released between the read of the text and of the cursor");
  }
  const { v, sent } = pasteView();
  const field = findId(v.promptBox(theme, 560), "pilot-field"), old = v.input;
  let draws = 0;
  old.set_value("one\n");
  old.release();
  old.handlers.submit({ shift: false, secondary: false }, cx);
  field.handlers.on_action(null, { notify() { draws += 1; } });
  await settle();
  assert.deepEqual([sent, draws], [[], 0]);
  v.mend();
  field.handlers.on_action(null, cx);
  assert.equal(v.input.value(), "\n", "Ctrl+J works in the new field");
  const odd = InputState.new({});
  odd.selected_range = () => { throw new TypeError("another error"); };
  assert.throws(() => dropNewline(odd), /another error/);
});

test("a released workflow name in the review stops no draw: the bar shows the name as text, Keep uses it, and the field comes back", async () => {
  const w = await draftWorld(largeDraft()), old = w.v.name;
  assert.ok(walk(w.piece("pilot-review-bar")).some((e) => e.kind === "input" && e.args[0] === old));
  old.release();
  assert.ok(w.texts(w.piece("pilot-review-bar")).includes("Acme Docs"));
  assert.equal(w.v.merged().name, "Acme Docs");
  assert.equal(w.ed.tendFields(), true);
  assert.deepEqual([w.v.name === old, w.v.name.value()], [false, "Acme Docs"]);
  w.v.name.set_value("Acme Guides");
  w.v.name.handlers.change(null, w.cx);
  w.v.name.release();
  w.ed.tendFields();
  assert.equal(w.v.name.value(), "Acme Guides", "a name you typed stays");
  reset();
});
