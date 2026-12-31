// What a pilot's turn is now: one answer for its prompt box, for a hand-off that waits for it, and for the alerts while
// its canvas is hidden.
// No Herdr imports: tests load this file as it is.

/** How long after a send Herdr's status and the transcript may still be those of the turn before it. */
export const SEND_GRACE_MS = 10000;

/** True for a Herdr status of an agent that does nothing. */
export const atRest = (state) => state === "idle" || state === "done";

/**
 * The pilot's turn, from Herdr's status word `state`, the Esc that its transcript ends with (`stop`, see `interrupt` in
 * runtimes/base.js), the background work that still runs (`work`) and the time of the last send:
 * - "blocked": it waits for you.
 * - "working": it works, or a message was sent to it a moment ago.
 * - "background": its turn ended, by itself or by Esc, and work that it started still runs.
 * - "stopped": Esc stopped its turn. The status word and status.json can still say that it works.
 * - "rests": its turn ended by itself.
 * - "error", or "unknown" for a runtime with no status.
 */
export function turnOf({ state = null, stop = null, work = null, sentAt = 0, now = Date.now() }) {
  if (state === "blocked") return "blocked";
  const sent = Boolean(sentAt) && now - sentAt < SEND_GRACE_MS;
  if (stop) return sent && stop.at < sentAt ? "working" : work?.count > 0 ? "background" : "stopped";
  if (state === "working" || (sent && (atRest(state) || state === null))) return "working";
  if (atRest(state)) return work?.count > 0 ? "background" : "rests";
  return state === "error" ? "error" : "unknown";
}
