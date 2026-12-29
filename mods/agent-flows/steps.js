// Follows work that waits on Herdr's calls. Herdr can cancel such a call with a reload or a closed tab, and the call then
// never settles. A timer of the work can go with the tab too, so the runner's passes ask whether the work still makes
// steps. No Herdr imports.

/** How long work may make no step before it counts as stopped, in ms: longer than any one call of a hand-off takes. */
export const STALL_MS = 60000;
/** The most time that counts between two checks, in ms: the clock goes on while the Mac sleeps, and the work does not. */
const GAP_MS = 20000;

/** Thrown at the next step of work that was stopped, so that a call that settles late changes nothing. */
export class Stopped extends Error {}

export class Steps {
  /** `replaced` says whether a newer build of the mod took over: then the work stops at its next step too. */
  constructor(replaced = () => false) {
    this.replaced = replaced;
    this.ended = false;
    /** Runs when the work is stopped, not when it ends on its own. */
    this.stops = [];
    /** The Steps of other work that this work waits for, such as the start of a pilot, or null. */
    this.on = null;
    /** True from the moment a message goes to an agent until the answer says that it was refused. */
    this.sending = false;
    /** Called before a message goes to an agent. */
    this.onSend = null;
    this.idle = 0;
    this.allow = STALL_MS;
    this.seen = Date.now();
  }

  /** Marks a step; the next one may take `allow` ms. Throws Stopped when the work must not go on. */
  step(allow = STALL_MS) {
    if (this.ended || this.replaced()) throw new Stopped("this work was stopped");
    this.idle = 0;
    this.allow = allow;
    this.seen = Date.now();
  }

  /** Whether the work made no step for too long, at a check at `now`. Checks must come at least each few seconds. */
  stalled(now = Date.now()) {
    const gap = Math.min(Math.max(0, now - this.seen), GAP_MS);
    this.seen = now;
    if (this.on) return this.on.stalled(now);
    this.idle += gap;
    return this.idle >= this.allow;
  }

  end() {
    this.ended = true;
  }

  /** Ends the work from outside: its later steps throw, and `stops` run. */
  stop() {
    if (this.ended) return;
    this.end();
    for (const f of this.stops.splice(0)) f();
  }
}
