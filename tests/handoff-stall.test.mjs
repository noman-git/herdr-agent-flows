// Hand-offs to a pilot when Herdr cancels a call that the delivery waits on: the call never settles. The runner's tick
// loop, handOff and PilotSession are the mod's own; files, hc and the clock are fake.

import { test } from "node:test";
import assert from "node:assert/strict";
import { callsOf, host, reset } from "herdr";
import { bgHandoffs, handOff, pilotFor } from "../mods/agent-flows/main.js";
import { PilotSession } from "../mods/agent-flows/session.js";
import { Runner } from "../mods/agent-flows/runner.js";
import { fakeFiles } from "./support/fs.mjs";
import { DATA, canvas, steppedClock } from "./support/canvasview.mjs";

const clock = steppedClock();
const HANDOFFS = `${DATA}/handoffs.json`;
let count = 0;

/**
 * A canvas with a pilot terminal, and a runner whose tick loop `loop()` starts in a tab of its own. `hold(match)` makes
 * the next hc call that `match` accepts never settle until its `release(result)`.
 */
async function world({ live = true, status = "idle", saved = [] } = {}) {
  reset();
  const slug = `stall-${(count += 1)}`;
  const { files } = fakeFiles({ [`${DATA}/workflows/${slug}.json`]: JSON.stringify(canvas), [`${DATA}/requests/.keep`]: "", [`${DATA}/runs/.keep`]: "", [HANDOFFS]: JSON.stringify(saved.map((h) => ({ canvas: slug, ...h }))) });
  const p = pilotFor(slug, canvas);
  const w = { slug, files, p, live, status, sent: [], held: null };
  const row = () => ({ address: "t9", name: p.name, state: "live", status: w.status, argv: ["claude"], program: { shell: false } });
  host.terminals = () => (w.live ? [row()] : []);
  host.hc = async (args) => {
    if (w.held && !w.held.waits && w.held.match(args)) {
      w.held.waits = true;
      const out = await new Promise((ok) => { w.held.release = ok; });
      if (out) return out;
    }
    if (args[0] === "run") { w.live = true; return { code: 0, stdout: JSON.stringify(row()), stderr: "" }; }
    if (args[0] === "get") return w.live ? { code: 0, stdout: JSON.stringify(row()), stderr: "" } : { code: 1, stdout: "", stderr: "not found" };
    if (args[0] === "send") {
      if (w.refuse) return { code: 1, stdout: "", stderr: w.refuse };
      w.sent.push(args.at(-1));
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  w.hold = (match) => (w.held = { match, waits: false, release: null });
  w.start = async () => {
    const r = (w.r = new Runner({ dataDir: DATA, modDir: "/mods/agent-flows" }));
    r.onPilot = (h, cx, steps) => handOff(h, cx, r, steps);
    w.loop();
    await r.load();
  };
  w.loop = () => {
    const r = w.r, tab = clock.tab(), mine = (r.loop = (r.loop ?? 0) + 1);
    r.restart();
    r.cx = tab;
    (async () => {
      while (r.loop === mine) {
        if (r.loaded) await r.tick();
        await tab.sleep(3000);
      }
    })();
    return (w.tab = tab);
  };
  w.give = (text) => w.r.act({ action: "pilot", canvas: slug, text, from: "run 1" });
  /** The texts of the requests that reached the pilot. */
  w.requests = () => w.sent.filter((t) => t.startsWith("Request ")).map((t) => /From run 1: (\w+)/.exec(t)?.[1]);
  w.saved = () => JSON.parse(files.get(HANDOFFS)).map((h) => ({ text: h.text, ...(h.tries ? { tries: h.tries } : {}), ...(h.sending ? { sending: true } : {}) }));
  w.errors = () => callsOf("notify").map(([n]) => n).filter((n) => n.level === "error").map((n) => n.title);
  w.done = () => { w.r.loop = -1; reset(); };
  await w.start();
  return w;
}

const isRequest = (args) => args[0] === "send" && args.at(-1).startsWith("Request ");

test("a send that never settles is reported once and not sent again, and the next hand-off goes once", async () => {
  const w = await world();
  await w.give("one");
  const held = w.hold(isRequest);
  await clock.advance(6000);
  assert.equal(held.waits, true);
  assert.deepEqual(w.saved(), [{ text: "one", sending: true }], "the file says that the message is on its way");
  w.tab.end();
  w.loop();
  await w.give("two");
  await clock.advance(30000);
  assert.deepEqual([w.requests(), w.errors()], [[], []], "a send may take a while");
  await clock.advance(60000);
  assert.deepEqual(w.requests(), ["two"]);
  assert.deepEqual(w.saved(), []);
  assert.equal(w.errors().length, 1);
  assert.match(w.errors()[0], /the hand-off to stall-\d+ from run 1 may not have reached its pilot/);
  const { turn } = w.p, { sentAt } = w.p, entry = bgHandoffs.get(w.slug), shares = callsOf("setShared").length;
  held.release({ code: 0, stdout: "", stderr: "" });
  await clock.advance(3000);
  assert.deepEqual([w.p.turn, w.p.sentAt, bgHandoffs.get(w.slug), callsOf("setShared").length], [turn, sentAt, entry, shares], "the late result changes nothing of the pilot");
  assert.deepEqual([w.requests(), w.saved(), w.errors().length], [["two"], [], 1]);
  w.done();
});

test("a reload while a message is on its way reports the hand-off and does not send it again", async () => {
  const w = await world({ saved: [{ text: "one", from: "run 1", sending: true }, { text: "two", from: "run 1", tries: 1 }] });
  await clock.advance(9000);
  assert.deepEqual([w.requests(), w.saved()], [["two"], []]);
  assert.equal(w.errors().length, 1);
  w.done();
});

test("a pilot start that never settles is started again, and its late result sends nothing", async () => {
  const w = await world({ live: false });
  await w.give("one");
  const held = w.hold((args) => args[0] === "run");
  await clock.advance(6000);
  assert.equal(held.waits, true);
  assert.ok(w.p.starting);
  w.tab.end();
  w.loop();
  await w.give("two");
  await clock.advance(100000);
  assert.deepEqual(w.requests(), ["one", "two"]);
  assert.equal(w.p.starting, null);
  assert.deepEqual([w.saved(), w.errors()], [[], []]);
  const count = w.sent.length, { terminal } = w.p;
  held.release({ code: 0, stdout: JSON.stringify({ address: "t1" }), stderr: "" });
  await clock.advance(6000);
  assert.deepEqual([w.sent.length, w.p.terminal, w.p.starting], [count, terminal, null]);
  w.done();
});

test("a start that a view began and a reload stranded does not keep the pilot busy", async () => {
  const w = await world({ live: false });
  const held = w.hold((args) => args[0] === "run");
  const tab = clock.tab();
  const view = w.p.ask("From the prompt box", w.slug, tab).then(() => "sent", (e) => e.message);
  await clock.advance(1000);
  assert.equal(held.waits, true);
  tab.end();
  await w.give("one");
  await clock.advance(45000);
  assert.deepEqual([w.requests(), w.saved()], [[], [{ text: "one" }]], "the hand-off waits, and that is no failed try");
  await clock.advance(45000);
  assert.deepEqual(w.requests(), ["one"]);
  assert.equal(await view, "the pilot's start did not finish");
  w.done();
});

test("calls that never settle use up the 3 tries, and the queue goes on", async () => {
  const w = await world({ live: false });
  const read = host.readTextFile;
  let holds = 0;
  host.readTextFile = (path) => (path.endsWith(`pilot/${w.slug}/status.json`) && holds < 3 ? new Promise(() => { holds += 1; }) : read(path));
  await w.give("one");
  await w.give("two");
  const tries = [];
  for (let i = 0; i < 90; i += 1) {
    await clock.advance(3000);
    const now = JSON.stringify(w.saved());
    if (tries.at(-1) !== now) tries.push(now);
  }
  assert.ok(tries.includes('[{"text":"one","tries":1},{"text":"two"}]'));
  assert.ok(tries.includes('[{"text":"one","tries":2},{"text":"two"}]'));
  assert.deepEqual([w.requests(), w.saved()], [["two"], []]);
  assert.deepEqual(w.errors(), [`Agent Flows: the hand-off to ${w.slug} failed: the pilot's start or send did not finish`]);
  w.done();
});

test("a pilot that waits 9 minutes for an answer at its start gets the hand-off once, and a busy pilot keeps it queued", async () => {
  const w = await world({ live: false, status: "blocked" });
  await w.give("one");
  await clock.advance(9 * 60000);
  assert.deepEqual([w.requests(), w.saved(), w.errors()], [[], [{ text: "one" }], []]);
  w.status = "idle";
  await clock.advance(6000);
  assert.deepEqual([w.requests(), w.saved()], [["one"], []]);
  w.status = "working";
  await w.give("two");
  await clock.advance(5 * 60000);
  assert.deepEqual([w.requests(), w.saved()], [["one"], [{ text: "two" }]]);
  w.status = "idle";
  await clock.advance(6000);
  assert.deepEqual([w.requests(), w.saved(), w.errors()], [["one", "two"], [], []]);
  w.done();
});

test("a send that hc refuses is tried again, and a sleep of the Mac ends no delivery", async () => {
  const w = await world();
  w.refuse = "the terminal is blocked";
  await w.give("one");
  await clock.advance(3000);
  assert.deepEqual(w.saved(), [{ text: "one", tries: 1 }]);
  w.refuse = "";
  const held = w.hold(isRequest);
  await clock.advance(3000);
  assert.equal(held.waits, true);
  clock.pause(8 * 3600000);
  await clock.advance(9000);
  assert.deepEqual([w.saved(), w.errors()], [[{ text: "one", tries: 1, sending: true }], []]);
  held.release();
  await clock.advance(3000);
  assert.deepEqual([w.requests(), w.saved(), w.errors()], [["one"], [], []]);
  w.done();
});

test("a pilot with no hand-off starts as before: ensure gives one start to 2 callers", async () => {
  const w = await world({ live: false });
  const s = new PilotSession({ dataDir: DATA, modDir: "/m", canvas: w.slug });
  const cx = { sleep: async () => {} };
  const [a, b] = [s.ensure(cx), s.ensure(cx)];
  assert.equal(a, b);
  assert.deepEqual([await a, s.starting, s.startSteps], ["t9", null, null]);
  w.done();
});
