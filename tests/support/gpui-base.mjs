// A stand-in for "gpui-base": text states keep their value and handlers, and count how many are made and released.

import { element } from "./gpui-kit.mjs";

export const states = { made: 0, released: 0, live: new Set() };

function textState(kind, options = {}) {
  states.made += 1;
  let value = options.value ?? "";
  let released = false;
  let cursor = null;
  const handlers = {};
  const s = {
    kind,
    options,
    handlers,
    get released() { return released; },
    value: () => value,
    set_value: (v) => { value = String(v); cursor = null; },
    selected_range: () => ({ start: cursor ?? value.length, end: cursor ?? value.length }),
    set_selected_range: (r) => { cursor = r.start; },
    on: (event, fn) => { handlers[event] = fn; return true; },
    release: () => {
      if (released) return false;
      released = true;
      states.released += 1;
      states.live.delete(s);
      return true;
    },
    focus() {}, blur() {}, set_auto_grow() {}, set_rows() {}, set_soft_wrap() {}, set_masked() {}, set_loading() {},
    set_step() {}, set_min() {}, set_max() {}, replace(t) { value += t; },
  };
  states.live.add(s);
  return s;
}

export const InputState = { new: (o) => textState("input", o) };
export const TextareaState = { new: (o) => textState("textarea", o) };
export const Input = { new: (state) => element("input", state) };
export const Textarea = { new: (state) => element("textarea", state) };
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
