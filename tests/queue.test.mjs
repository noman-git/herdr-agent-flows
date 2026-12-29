// Jobs in order that go on when a call never settles (queue.js).

import { test } from "node:test";
import assert from "node:assert/strict";
import { GONE, CALL_MS, Queue } from "../mods/agent-flows/queue.js";
import { fakeClock } from "./support/canvasview.mjs";

const clock = fakeClock();
const held = () => {
  const h = {};
  h.call = new Promise((ok, fail) => Object.assign(h, { ok, fail }));
  return h;
};
const settle = () => new Promise((ok) => setImmediate(ok));

test("jobs run one at a time, in order, and a job that makes steps keeps its turn", async () => {
  const steps = new Queue(), log = [];
  const calls = [held(), held(), held()];
  const first = steps.run(async (on) => { for (const c of calls) log.push(await on(c.call)); return "first"; });
  const later = [];
  for (let i = 0; i < 3; i += 1) {
    await settle();
    clock.t += CALL_MS - 1;
    later.push(steps.run(async () => log.push(`later ${i}`)));
    calls[i].ok(i);
  }
  assert.equal(await first, "first");
  await Promise.all(later);
  assert.deepEqual(log, [0, 1, 2, "later 0", "later 1", "later 2"]);
});

test("a job that waits on one call for the limit is dropped with the jobs behind it, and its late result or error runs nothing", async () => {
  for (const how of ["ok", "fail"]) {
    const steps = new Queue(), log = [], h = held();
    const old = steps.run(async (on) => { await on(h.call); log.push("old"); }).catch((e) => e);
    const behind = steps.run(async () => log.push("behind")).catch((e) => e);
    await settle();
    clock.t += CALL_MS;
    await steps.run(async () => log.push("new"));
    h[how](new Error("late"));
    assert.equal(await old, GONE);
    assert.equal(await behind, GONE);
    assert.deepEqual(log, ["new"]);
  }
});

test("a stopped job is dropped at its own limit, also for a caller with a longer one, and a slow job keeps its longer limit", async () => {
  const steps = new Queue(), h = held(), slow = held();
  const old = steps.run((on) => on(h.call)).catch((e) => e);
  await settle();
  clock.t += CALL_MS;
  const next = steps.run((on) => on(slow.call), () => true, 4 * CALL_MS);
  await settle();
  clock.t += 2 * CALL_MS;
  const last = steps.run(async () => "last");
  h.ok();
  slow.ok("slow");
  assert.deepEqual([await old, await next, await last], [GONE, "slow", "last"]);
});

test("a job whose caller is gone is dropped at once, and a job that never started runs nothing", async () => {
  const steps = new Queue(), log = [], h = held();
  let live = true;
  steps.run((on) => on(h.call), () => live).catch(() => {});
  const behind = steps.run(async () => log.push("behind"), () => live).catch((e) => e);
  await settle();
  live = false;
  await steps.run(async () => log.push("new"));
  h.ok();
  assert.equal(await behind, GONE);
  assert.deepEqual(log, ["new"]);
});
