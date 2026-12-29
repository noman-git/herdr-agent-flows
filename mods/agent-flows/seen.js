// Which answers of a pilot the person has seen. The canvas's PilotSession keeps it, so that each view of the canvas
// gives the same: `seenAnswer`, the time of the newest answer seen, undefined until the first read of the pilot;
// `answerAt`, the time of the answer the pilot rests on now, or null while it works, asks or stops; and `shownUntil`,
// when its chat dialog last closed in a visible window. The times of answers are those of the transcript.

import { chatShown } from "./chat.js";

const time = (at) => (at ? Date.parse(at) : NaN);

/**
 * Keeps what a view read of the pilot of session `s`. The first answer read counts as seen, so that only one that comes
 * after it is new. An answer older than the last one read, from a view that is behind, changes nothing.
 */
export function noteAnswer(s, live) {
  if (!s) return;
  const at = live?.state === "answered" ? live.at ?? null : null;
  if (s.seenAnswer === undefined) s.seenAnswer = at;
  if (at && time(at) < time(s.answerAt)) return;
  s.answerAt = at;
}

/** Whether the answer from `at` is one the person has not seen: newer than the last one seen, and than the last close of the chat. */
export function isNew(s, at) {
  if (!at || at === s?.seenAnswer) return false;
  return !(time(at) <= time(s?.seenAnswer)) && !(time(at) <= (s?.shownUntil ?? 0));
}

/** Counts the answer from `at` as seen; true when it was new. An answer older than the last one seen changes nothing. */
export function seeAnswer(s, at) {
  if (!s || !isNew(s, at)) return false;
  s.seenAnswer = at;
  return true;
}

/**
 * Counts the answers that the pilot's chat dialog showed as seen: the one the pilot rests on, while the dialog is open in
 * a window that is `visible`, and each one up to the dialog's close, from its last close event `closed` (see dialogs.js).
 * A dialog that only opens now showed nothing yet.
 */
export function seeShown(s, visible, closed = null) {
  if (!s?.terminal) return;
  if (closed?.pilot === s.terminal && closed.shown > (s.shownUntil ?? 0)) s.shownUntil = closed.shown;
  if (visible && chatShown(s.terminal)) seeAnswer(s, s.answerAt);
}
