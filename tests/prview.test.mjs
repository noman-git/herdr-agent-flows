// The pull request lines on the canvas: in a run's section and in the runs menu.

import { test } from "node:test";
import assert from "node:assert/strict";
import { reset } from "herdr";
import { findId, walk } from "gpui-kit";
import { canvas, canvasView, runOf } from "./support/canvasview.mjs";

const t = new Proxy({}, { get: (_t, k) => (typeof k === "string" ? `#${k}` : undefined) });
const focus = { focus() {}, is_focused: () => false };
const texts = (e) => walk(e).flatMap((x) => x.kids.filter((k) => typeof k === "string"));
const call = (e, key) => e.calls.find((c) => c[0] === key)?.slice(1);
const line = (number, over = {}) => ({ key: `acme/api#${number}`, url: `https://github.com/acme/api/pull/${number}`, ref: `acme/api #${number}`, title: `Acme change ${number}`, glyph: "✓", word: "ready to merge", tone: "ok", tip: `acme/api #${number}`, ...over });
const agent = canvas.nodes.find((n) => n.kind === "agent").id;
const run = (n, status = "running") => ({ ...JSON.parse(runOf(n)), status, where: "worktree" });

/** The canvas view with `runs` and the pull request lines `lines`, `{id: [line]}`, which a test changes with set(). */
async function open(runs, lines = {}) {
  reset();
  const { view } = await canvasView();
  const ed = view.editor, cache = { version: 1, rows: (list) => new Map(list.filter((r) => lines[r.id]?.length).map((r) => [r.id, lines[r.id]])) };
  const runner = { version: 1, list: () => runs };
  ed.runner = () => runner;
  ed.prs = () => cache;
  Object.assign(ed, { size: { width: 1100, height: 700 }, sized: true, zoom: 1, pan: { x: 20, y: 0 } });
  ed.openFlows = new Set(["request"]);
  ed.prepare();
  const set = (next) => { lines = next; cache.version += 1; return ed.prepare(); };
  const opened = [], cx = { stop_propagation() {}, notify() {}, spawn() {}, open_url: (u) => opened.push(u) };
  return { view, ed, set, opened, cx, draw: () => ed.render(t, focus, null) };
}
const at = (ed, id) => { const s = ed.sectionOf(id); return { top: s.top, h: s.h, dy: s.dy }; };

test("the section grows by its pull requests and its nodes move down with them; a run with none keeps its spacing", async () => {
  const { ed, set } = await open([run(2), run(1)]);
  const none = [at(ed, 2), at(ed, 1)];
  assert.equal(set({ 2: [line(42), line(43), line(44)] }), true, "a new version of the cache alone places the sections again");
  const some = [at(ed, 2), at(ed, 1)], room = 3 * 22 + 6;
  assert.deepEqual(some[0], { top: none[0].top, h: none[0].h + room, dy: none[0].dy + room });
  assert.deepEqual(some[1], { top: none[1].top + room, h: none[1].h, dy: none[1].dy + room });
  assert.equal(ed.prepare(), false);
  set({});
  assert.deepEqual([at(ed, 2), at(ed, 1)], none);
  reset();
});

test("the lines sit between the title and the nodes at each zoom, and a click opens only the clicked one", async () => {
  const long = line(43, { title: "Send a limit header ".repeat(30), ref: "acme-international/very-long-repository-name #12345", word: "integration tests on postgres 17 failed", glyph: "✕", tone: "fail" });
  const { ed, opened, cx, draw } = await open([run(2)], { 2: [line(42), long] });
  Object.assign(ed, { autoFit: false, needFit: false });
  for (const zoom of [0.4, 1, 1.6]) {
    ed.zoom = zoom;
    ed.pan = { x: 20, y: 90 / zoom - ed.sectionOf(2).top };
    const root = draw(), rows = [42, 43].map((n) => findId(root, `section-pr-2-acme/api#${n}`)), s = ed.sectionOf(2);
    const title = ed.toScreen({ x: 0, y: s.top }).y + 27 * zoom, node = Math.min(...canvas.nodes.map((n) => ed.toScreen({ x: 0, y: n.y + s.dy }).y));
    rows.forEach((r, i) => assert.ok(Math.abs(call(r, "top")[0] - (title + i * 22 * zoom)) < 0.01));
    assert.ok(call(rows[1], "top")[0] + 22 * zoom < node, "the last line ends over the nodes");
    assert.equal(call(rows[0], "w")[0], call(rows[1], "w")[0]);
    for (const cell of rows[1].kids.slice(0, 3)) assert.ok(call(cell, "text_ellipsis") && call(cell, "overflow_hidden"), "a long text is cut, not wrapped");
    assert.ok(call(rows[1].kids[0], "w")[0] <= 190 * zoom && call(rows[1].kids[1], "w")[0] <= 240 * zoom);
  }
  const row = findId(draw(), "section-pr-2-acme/api#43");
  let stopped = 0;
  row.handlers.on_mouse_down({}, { ...cx, stop_propagation() { stopped += 1; } });
  assert.deepEqual(opened, [long.url]);
  assert.equal(stopped, 1, "the canvas does not take the press as a drag");
  assert.ok(!texts(row).some((x) => x.includes("browser")));
  row.handlers.on_hover(true, cx);
  ed.zoom = 1;
  assert.ok(texts(findId(draw(), "section-pr-2-acme/api#43")).some((x) => x.includes("opens in the browser")));
  reset();
});

test("the card of a question stays under its node when the run has pull requests", async () => {
  const asks = run(2, "needs");
  asks.nodes[agent] = { state: "needs", round: 1, reply: { text: "Which limit?", asks: true } };
  const { ed, set } = await open([asks]);
  const gap = () => { const s = ed.sectionOf(2), n = canvas.nodes.find((x) => x.id === agent); return s.top + s.h - (n.y + s.dy); };
  const before = gap();
  set({ 2: [line(42), line(43)] });
  assert.equal(gap(), before);
  reset();
});

test("the runs menu has every run, with the pull requests under done and stopped ones, and draws only what it shows", async () => {
  const runs = Array.from({ length: 80 }, (_, i) => run(80 - i, i === 0 ? "running" : i === 1 ? "stopped" : "done"));
  const lines = Object.fromEntries(runs.map((r) => [r.id, [line(r.number * 10), line(r.number * 10 + 1, { word: "merged", tone: "muted" })]]));
  const { view, ed, opened, cx } = await open(runs, lines);
  view.runsOpen = true;
  const root = view.runsMenu(t, ed.index.menu, 20), list = findId(root, "runs-list");
  const [count, heights, key] = list.args, keys = Array.from({ length: count }, (_, i) => key(i));
  assert.equal(count, 80 + 79 * 2, "the running one shows its pull requests in its section");
  assert.equal(heights.length, count);
  assert.equal(new Set(keys).size, count);
  assert.deepEqual(keys.slice(0, 4), ["run-80", "run-79", "pr-79-acme/api#790", "pr-79-acme/api#791"]);
  assert.ok(list.kids.length < 25, `${list.kids.length} rows drawn`);
  assert.ok(walk(list).every((e) => Object.keys(e.handlers).length === 0 || e === list), "Herdr takes no handler inside the rows");
  assert.ok(findId(root, "runs-all"));
  let stopped = 0;
  root.kids[0].handlers.on_scroll_wheel({}, { stop_propagation() { stopped += 1; } });
  assert.equal(stopped, 1, "a scroll in the menu does not move the canvas");
  list.handlers.on_item_click("pr-3-acme/api#31", cx);
  assert.deepEqual(opened, ["https://github.com/acme/api/pull/31"]);
  assert.equal(view.runsOpen, true);
  assert.equal(ed.sectionOf(1), null);
  list.handlers.on_item_click("run-1", cx);
  assert.equal(view.runsOpen, false);
  assert.ok(ed.sectionOf(1), "the oldest run opens, past the first 12");
  assert.ok(ed.index.items.get("1").prs.length === 2);
  list.handlers.on_item_click("run-999", cx);
  reset();
});

test("a few runs with no pull request make a menu as tall as its rows, with no scrollbar", async () => {
  const { view, ed } = await open([run(2), run(1, "done")]);
  const list = findId(view.runsMenu(t, ed.index.menu, 20), "runs-list");
  assert.deepEqual(list.args[1], [48, 48]);
  assert.ok(!walk(view.runsMenu(t, ed.index.menu, 20)).some((e) => e.kind === "scrollbar"));
  const wide = () => call(view.runsMenu(t, ed.index.menu, 8).kids[0], "w")[0];
  assert.equal(wide(), 380);
  ed.size = { width: 320, height: 700 };
  assert.equal(wide(), 304, "the menu fits in a narrow canvas");
  reset();
});
