// A canvas view of the acme API canvas on fake files, with the runner loops it starts and a clock the test moves, for
// the tests of the runner's loop after a reload. Each test file runs in its own process, so main.js starts with no
// runner there.

import { readFileSync } from "node:fs";
import { host } from "herdr";
import { states } from "gpui-base";
import { fakeFiles } from "./fs.mjs";
import AgentFlows from "../../mods/agent-flows/main.js";

export const DATA = "/home/me/.config/herdr-app/agent-flows";
const quick = JSON.parse(readFileSync(new URL("../../mods/agent-flows/examples/quick-fix.json", import.meta.url), "utf8"));
export const canvas = { ...quick, name: "API", folder: "/w/acme-api", space: { name: "api", id: "s1" } };
export const runOf = (n) => JSON.stringify({ id: String(n), number: n, name: "API", canvas: "api", request: "request", text: `Acme job ${n}`, status: "done", branch: `af/api-${n}`, flow: canvas, nodes: Object.fromEntries(canvas.nodes.map((d) => [d.id, { state: "done", round: 1, inputs: {}, outputs: {} }])), loops: {}, log: [] });
export const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** A cx for a runner loop: its sleep does not keep the test process alive. */
export const loopCx = { sleep: (ms) => new Promise((ok) => setTimeout(ok, Math.min(ms, 5)).unref()) };

/** Date.now() as the test sets it, from now on. */
export function fakeClock() {
  const clock = { t: Date.now() };
  Date.now = () => clock.t;
  return clock;
}

/**
 * A fake clock that also ends sleeps: `tab()` is a cx for one tab's loops, whose `end()` stops them as Herdr does when
 * the tab closes, so what they wait on never settles; `advance(ms)` moves the clock on through each sleep that ends;
 * `pause(ms)` moves only the clock on, as a sleep of the Mac does. A sleep belongs to the view whose call runs when it
 * starts (`states.running` in the gpui-base stub), and what goes on after it runs in a call of that view; `close(owner)`
 * releases that view's text states, and its sleeps never end, as in Herdr.
 */
export function steppedClock() {
  const clock = fakeClock();
  const sleeps = new Set();
  const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((ok) => setImmediate(ok)); };
  clock.tab = () => {
    const tab = { ended: false };
    return { sleep: (ms) => new Promise((ok) => sleeps.add({ at: clock.t + ms, ok, tab, owner: states.running })), end() { tab.ended = true; } };
  };
  clock.pause = (ms) => {
    clock.t += ms;
    for (const s of sleeps) s.at += ms;
  };
  clock.close = (owner) => {
    states.closed(owner);
    for (const s of sleeps) if (s.owner === owner) sleeps.delete(s);
  };
  clock.advance = async (ms) => {
    const until = clock.t + ms;
    await settle();
    for (;;) {
      const next = [...sleeps].filter((s) => !s.tab.ended && s.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      sleeps.delete(next);
      clock.t = next.at;
      states.running = next.owner;
      next.ok();
      await settle();
    }
    clock.t = until;
  };
  return clock;
}

/** The first call of `host[name]` (or of `host.fs[name]`) on `path`, or that `path(...args)` picks, waits for the answer's `release()`. */
export function holdFirst(at, name, path) {
  const call = at[name];
  const picks = typeof path === "function" ? path : (first) => first === path;
  const held = { waits: false };
  const gate = new Promise((ok) => { held.release = ok; });
  at[name] = async (...args) => {
    const out = await call(...args);
    if (held.waits || !picks(...args)) return out;
    held.waits = true;
    await gate;
    return out;
  };
  return held;
}

/**
 * A view of the canvas "api", or of the tab with no canvas, with the runner loops its cx was asked to start: `loops()`
 * has the tick loops and `clickLoops()` the click loops. The test runs them, and `view.watchRunner(cx)` or the passes.
 * `Mod` is the view class of another build of main.js (see view-replace.test.mjs).
 */
export function openView(props = { canvas: "api" }, Mod = AgentFlows) {
  host.props = () => props;
  host.window = () => ({ visible: false });
  const spawned = [];
  const cx = { spawn(body, opts) { spawned.push({ body, opts }); }, notify() {}, sleep: async () => {}, focus_handle: () => ({}) };
  const view = new Mod();
  view.init({}, cx);
  /**
   * Runs the tasks of the view itself, not the runner's loops, those it started and those it starts later, with the
   * sleeps of `tab` (see steppedClock). `strand(name, how)` makes the next sleep of a task whose body calls `name` never
   * end, or throw with how "throw", as a layout switch after a reload does; `started(name)` counts such tasks.
   */
  const strands = new Map();
  const started = (name) => spawned.filter((s) => String(s.body).includes(name)).length;
  const run = (tab) => {
    const start = (s) => {
      if (s.opts?.owner === null) return;
      const name = ["watchRunner", "runLoop"].find((n) => String(s.body).includes(n));
      const sleep = (ms) => {
        const how = strands.get(name);
        strands.delete(name);
        if (how === "throw") throw new Error("the task's build is gone");
        return how ? new Promise(() => {}) : tab.sleep(ms);
      };
      Promise.resolve(s.body({ ...cx, sleep })).catch(() => {});
    };
    const first = [...spawned];
    cx.spawn = (body, opts) => { spawned.push({ body, opts }); start(spawned.at(-1)); };
    first.forEach(start);
  };
  const strand = (name, how = "hang") => strands.set(name, how);
  const runnerLoops = (click) => spawned.filter((s) => s.opts?.owner === null && (s.body.name === "clickLoop") === click);
  return { view, cx, loops: () => runnerLoops(false), clickLoops: () => runnerLoops(true), run, strand, started };
}

/** The canvas view on `extra` files and the canvas file, after its editor loaded and its first poll ended. */
export async function canvasView(extra = {}) {
  const { files } = fakeFiles({ [`${DATA}/workflows/api.json`]: JSON.stringify(canvas), ...extra });
  const opened = openView();
  await opened.view.editor.load();
  opened.view.first = null;
  return { files, ...opened, now: opened.view.editor.pilot.session().paths.now };
}
