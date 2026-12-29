// Work that waits on Herdr's calls and goes on when one of them never settles. After a reload of the mod, a layout
// switch or the close of another tab can cancel a call or a sleep that a view waits on, and its promise stays pending
// for ever. Nothing can end such a wait, so newer work takes its place, and a late result of the old work is dropped.
// No Herdr imports: tests load this file as it is.

/** How long one step (one call to Herdr) may take before newer work takes the place of the work that waits on it. */
export const CALL_MS = 5000;

/** What a step of replaced work throws when its call settles late, so that nothing after it runs. */
export const GONE = new Error("newer work took the place of this one");

/** Waits for a call with no check, for work that nothing replaces. */
export const plain = (p) => p;

/** A wait for one call at a time that throws GONE, for a result and for an error, once `live()` is false. */
export const stepsWhile = (live) => async (p) => {
  try {
    const value = await p;
    if (live()) return value;
  } catch (e) {
    if (live()) throw e;
  }
  throw GONE;
};

/**
 * Jobs that run one at a time, in order. `run(work, live, limit)` runs `work(on)` after the jobs before it, where
 * `on(call)` waits for a call as stepsWhile does. When the job that runs now has a `live()` that is false, or made no
 * step for its own `limit` ms, `run` first drops it and each job behind it: they do nothing more, and the new job runs at once.
 * `era` changes with each such drop.
 */
export class Queue {
  constructor() {
    this.drop();
  }

  drop() {
    this.era = {};
    this.active = null;
    this.tail = Promise.resolve();
  }

  run(work, live = () => true, limit = CALL_MS) {
    const now = this.active;
    if (now && (!now.live() || Date.now() - now.beat >= now.limit)) this.drop();
    const era = this.era;
    const job = { live, limit, beat: 0 };
    const mine = () => {
      if (this.era !== era || !live()) return false;
      job.beat = Date.now();
      return true;
    };
    const start = async () => {
      if (!mine()) throw GONE;
      this.active = job;
      try {
        return await work(stepsWhile(mine));
      } finally {
        if (this.active === job) this.active = null;
      }
    };
    const next = this.tail.then(start, start);
    this.tail = next.catch(() => {});
    return next;
  }
}
