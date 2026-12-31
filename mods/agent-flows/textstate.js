// Text states that Herdr may release while a view still holds them. A text state belongs to the view whose call runs
// when it is made, not to the view whose task makes it: after an await, a task can go on inside a call of another view,
// and then its text states, sleeps and new tasks belong to that view. They end when that view closes. So a view makes
// its text states in init, in an event handler, or in a task that waits only on its own sleeps (watchRunner in main.js).

import { Input, Textarea } from "gpui-base";

/** What each call on a released text state throws, in Herdr 0.1.21. Herdr has no way to ask a state whether it lives. */
const RELEASED = new Set(["input", "textarea"].flatMap((kind) => [
  `this ${kind} state has been released and can no longer be rendered`,
  `this ${kind} state has been released`,
  `${kind} state has been released`,
]));

/** Whether `e` is the error of a released text state. */
export const isReleased = (e) => e instanceof TypeError && RELEASED.has(e.message);

/** The result of `use()`, or `other` when it meets a released text state. Any other error goes on. */
export function ifLive(use, other = null) {
  try {
    return use();
  } catch (e) {
    if (isReleased(e)) return other;
    throw e;
  }
}

export const isDead = (st) => ifLive(() => { st.value(); return false; }, true);
export const textIn = (st, other = "") => ifLive(() => st.value(), other);
/** Puts `text` in `st`; false when Herdr released it. */
export const setText = (st, text) => ifLive(() => { st.set_value(text); return true; }, false);

/** Herdr's field for `st`, or what `other()` gives when Herdr released it. */
export const drawInput = (st, other) => ifLive(() => Input.new(st)) ?? other();
export const drawTextarea = (st, other) => ifLive(() => Textarea.new(st)) ?? other();

/**
 * The text fields of one object: `at[key]` is the state of field `key`. It keeps each field's last text, so that mend()
 * can make a released state again with its text and its handlers. A handler of a state that was replaced does nothing,
 * nor does the change of one that Herdr released.
 */
export class TextFields {
  constructor(at) {
    this.at = at;
    this.specs = new Map();
    this.texts = {};
  }

  /** Makes field `key` with `make(text)`, which may leave the text to this. `on` has its handlers by event; `change` gets the text and cx, the others Herdr's arguments. */
  add(key, make, on = {}, text = "") {
    this.specs.set(key, { make, on });
    this.texts[key] = text ?? "";
    this.build(key);
  }

  build(key) {
    const { make, on } = this.specs.get(key), st = make(this.texts[key]);
    if (st.value() !== this.texts[key]) st.set_value(this.texts[key]);
    const mine = () => this.at[key] === st;
    st.on("change", (_e, cx) => {
      const text = mine() ? textIn(st, null) : null;
      if (text === null) return;
      this.texts[key] = text;
      on.change?.(text, cx);
    });
    for (const [event, run] of Object.entries(on)) if (event !== "change") st.on(event, (...a) => { if (mine()) run(...a); });
    this.at[key] = st;
  }

  /** The text of field `key`, or null when Herdr released it. */
  read(key) {
    const text = textIn(this.at[key], null);
    if (text !== null) this.texts[key] = text;
    return text;
  }

  /** The text of field `key`, or its last known text when Herdr released it. */
  last(key) { return this.read(key) ?? this.texts[key]; }

  set(key, text) {
    this.texts[key] = text ?? "";
    setText(this.at[key], this.texts[key]);
  }

  /** The fields that Herdr released. */
  dead() { return [...this.specs.keys()].filter((key) => isDead(this.at[key])); }

  /** Makes each released field again and gives their keys. Not from render: Herdr makes no text state there. */
  mend() {
    const keys = this.dead();
    for (const key of keys) this.build(key);
    return keys;
  }

  release() {
    for (const key of this.specs.keys()) this.at[key]?.release();
    this.specs.clear();
  }
}
