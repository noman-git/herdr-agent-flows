// One press of Send on the pilot's cards, as the views of a canvas share it on the pilot's session. A send waits on
// seen.json and on the runner, and a reload of the mod can strand either call, which then never settles. Each view
// counts the time that the wait takes, and the first poll that finds it over its limit ends the send. No Herdr imports.

import { CALL_MS, stepsWhile } from "./queue.js";

/**
 * How long the runner may take to start one part. It reports no progress during a start, which makes a worktree with
 * several Git calls of up to 60 s each, so this is longer than several slow calls.
 */
export const SEND_DISPATCH_MS = 300000;
/** The most time that counts between two checks: each view checks once a second, and later than that the app was paused. */
const CHECK_MS = 1000;

/**
 * What a send waits for: "read" the first read of seen.json, "trying" the mark before a part starts, "dispatch" the
 * runner, "failed" and "sent" the mark after it, "handled" the mark of the whole turn at the end.
 */
export class SendAttempt {
  /** `owner` is the view that sends the cards of turn `turn`, and `routing` the counts that its Send button shows. */
  constructor(session, owner, turn, routing) {
    this.session = session;
    this.owner = owner;
    this.turn = turn;
    this.routing = routing;
    /** The card that goes out now. */
    this.part = null;
    /** Why the runner refused the part, while the "failed" mark is written. */
    this.refusal = "";
    this.live = () => session.sendingParts === this;
    /** Waits for one call; it throws GONE once the attempt ended, for a late result and for a late error. */
    this.on = stepsWhile(this.live);
    this.wait("read");
  }

  /** Starts the wait `stage`, with its full time. */
  wait(stage) {
    this.stage = stage;
    this.limit = stage === "dispatch" ? SEND_DISPATCH_MS : CALL_MS;
    this.step();
  }

  /** Marks progress: the wait has its full time again. */
  step() {
    this.idle = 0;
    this.seen = Date.now();
  }

  /**
   * Counts the time since the last check of any view, at most CHECK_MS of it: when timers are late or the Mac sleeps,
   * the clock goes on and the calls do not.
   */
  count(now = Date.now()) {
    this.idle += Math.min(Math.max(0, now - this.seen), CHECK_MS);
    this.seen = now;
  }

  get expired() { return this.idle >= this.limit; }
}
