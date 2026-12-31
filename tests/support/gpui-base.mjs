// A stand-in for "gpui-base": text states keep their value and handlers, and count how many are made and released. A
// released state throws as in Herdr 0.1.21, with the text of each call. A state belongs to `states.running`, the view
// whose call runs when it is made, and `states.closed(owner)` releases the states of a view that closes, as Herdr does.

import { element } from "./gpui-kit.mjs";

export const states = {
  made: 0, released: 0, live: new Set(), running: undefined,
  closed(owner) {
    for (const s of [...this.live]) if (s.owner === owner) s.release();
  },
};

function textState(kind, options = {}) {
  states.made += 1;
  let value = options.value ?? "";
  let released = false;
  let cursor = null;
  const handlers = {};
  const must = (text, use) => (...a) => {
    if (released) throw new TypeError(text);
    return use(...a);
  };
  const gone = `${kind} state has been released`, thisGone = `this ${gone}`;
  const s = {
    kind,
    options,
    handlers,
    owner: states.running,
    drawn: must(`${thisGone} and can no longer be rendered`, () => {}),
    get released() { return released; },
    value: must(thisGone, () => value),
    set_value: must(thisGone, (v) => { value = String(v); cursor = null; }),
    selected_range: must(gone, () => ({ start: cursor ?? value.length, end: cursor ?? value.length })),
    set_selected_range: (r) => { cursor = r.start; },
    on: must(thisGone, (event, fn) => { handlers[event] = fn; return true; }),
    release: () => {
      if (released) return false;
      released = true;
      states.released += 1;
      states.live.delete(s);
      return true;
    },
    focus: must(thisGone, () => {}), blur() {}, set_auto_grow() {}, set_rows() {}, set_soft_wrap() {}, set_masked() {}, set_loading() {},
    set_step() {}, set_min() {}, set_max() {}, replace: must(gone, (t) => { value += t; }),
  };
  states.live.add(s);
  return s;
}

export const InputState = { new: (o) => textState("input", o) };
export const TextareaState = { new: (o) => textState("textarea", o) };
const drawn = (kind) => ({ new: (state) => { state?.drawn?.(); return element(kind, state); } });
export const Input = drawn("input");
export const Textarea = drawn("textarea");
/** A list that shows its first rows, as many as a menu of 560 pixels has room for. */
export const v_virtual_list = (id, count, sizes, key, render) => {
  const el = element("virtual_list", count, sizes, key).id(id);
  let end = 0;
  for (let h = 0; end < count && h < 560; end += 1) h += Array.isArray(sizes) ? sizes[end] : sizes;
  el.children(render({ start: 0, end }));
  return el;
};
export const Scrollbar = { vertical: (id) => element("scrollbar", id), horizontal: (id) => element("scrollbar", id) };
export const h_flex = () => element("h_flex");
export const v_flex = () => element("v_flex");
export const TextView = { markdown: (id, text) => element("markdown", text).id(id), html: (id, text) => element("html", text).id(id) };
