// The close event of the dialogs that a canvas tab opens: a settings dialog, the node dialog and a chat dialog. Herdr
// closes a dialog on Escape and on a click beside it with no call into the mod; the one call on every close is the
// dialog view's release(). Each of these dialogs writes DIALOG_CLOSED from there, and its canvas tab then gives the keys
// back to the canvas. A reload of the mod keeps an open dialog and calls no release().

import { setShared } from "herdr";
import { sharedKey } from "./modname.js";

/**
 * The shared key a dialog writes once when it closes: `{canvas, token, next, at}`. `token` is new for each close; `next`
 * is true when the close opens another dialog, which takes the keys. The pilot's chat adds `pilot`, the terminal it
 * showed, and `shown`, the time of the close, when the window was visible then: the person saw each answer up to it.
 */
export const DIALOG_CLOSED = sharedKey("dialog.closed");

let closes = 0;

/** Writes DIALOG_CLOSED for the dialog of canvas `canvas`, with a new token. `chat` is `{pilot, visible}` for a pilot's chat. */
export function dialogClosed(canvas, next = false, chat = null) {
  const at = Date.now();
  closes += 1;
  setShared(DIALOG_CLOSED, { canvas: canvas ?? "", token: `${at.toString(36)}-${closes}-${Math.random().toString(36).slice(2, 8)}`, next: Boolean(next), at, ...(chat ? { pilot: chat.pilot, ...(chat.visible ? { shown: at } : {}) } : {}) });
}
