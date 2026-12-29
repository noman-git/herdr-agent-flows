// A stand-in for "gpui-kit": elements record their children and handlers, so a test can find an element by id and
// call its handler.

export const made = { elements: 0 };

/** An element whose every builder method returns itself; `when` runs its function when the condition holds. */
export function element(kind = "div", ...args) {
  made.elements += 1;
  const node = { kind, args, kids: [], handlers: {}, $id: null, calls: [] };
  const self = new Proxy(node, {
    get(t, key) {
      if (key in t) return t[key];
      if (typeof key !== "string" || key === "then") return undefined;
      return (...a) => {
        t.calls.push([key, ...a]);
        if (key === "child") t.kids.push(a[0]);
        else if (key === "children") t.kids.push(...a[0]);
        else if (key === "id") t.$id = a[0];
        else if (key === "when") return a[0] ? (a[1](self) ?? self) : self;
        else if (key.startsWith("on_")) t.handlers[key] = a.at(-1);
        return self;
      };
    },
  });
  return self;
}

/** Every element under `root` (itself included), depth first. */
export function walk(root, out = []) {
  if (!root || typeof root !== "object" || !("kids" in root)) return out;
  out.push(root);
  for (const k of root.kids) walk(k, out);
  return out;
}

export const findId = (root, id) => walk(root).find((e) => e.$id === id) ?? null;

export const div = () => element("div");
export const svg = (path) => element("svg", path);
export const image = (path) => element("image", path);
/** A path whose every builder method returns itself; build() gives a value to paint. */
const path = () => new Proxy({}, { get: (_t, key) => (key === "build" ? () => ({}) : key === "then" ? undefined : () => path()) });
export const PathBuilder = { stroke: path, fill: path };

export class View {}
