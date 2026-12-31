// The editor of the canvas "Home" with a pilot whose turn 1 drafted the new canvas "Acme Docs", on files in memory.

import { host, reset } from "herdr";
import { parse, serialize } from "../../mods/agent-flows/flow.js";
import { Editor } from "../../mods/agent-flows/editor.js";
import { pilotPaths } from "../../mods/agent-flows/pilot.js";
import { walk } from "gpui-kit";
import { fakeFiles } from "./fs.mjs";

const DIR = "/d/workflows", PATHS = pilotPaths("/d", "home");
const NONE = new Proxy({}, { get: () => "#000" }), FOCUS = { focus() {}, is_focused: () => false };
export const LABELS = /^\d+ of \d+ kept$|^\d+ changes?$|^Drop all$/;

const requests = (n) => Array.from({ length: n }, (_, i) => ({ id: `request-${i + 1}`, kind: "request", title: `Docs ${i + 1}`, x: 24, y: 64 + 160 * i }));

/** A new canvas with `n` Requests and nothing else; `bad` gives the first one an id that fails the check. */
export const blankDraft = (n, { bad = false } = {}) => parse(JSON.stringify({
  version: 2, name: "Acme Docs", folder: "/w/acme-docs", space: { name: "acme", id: "s1" }, wires: [],
  nodes: requests(n).map((r, i) => (bad && !i ? { ...r, id: "Bad Id" } : r)),
})).flow;

/** A new canvas with `n` Requests, and a Builder and a Reviewer after the first one. */
export const largeDraft = (n = 1) => parse(JSON.stringify({
  version: 2, name: "Acme Docs", folder: "/w/acme-docs", space: { name: "acme", id: "s1" },
  nodes: [...requests(n), { id: "build", kind: "agent", template: "builder", x: 294, y: 64 }, { id: "look", kind: "agent", template: "verifier", x: 564, y: 64 }],
  wires: [{ id: "w1", from: "request-1", to: "build", name: "request", type: "text" }, { id: "w2", from: "build", to: "look", name: "done", type: "text" }],
})).flow;

/** Opens the review of `draft`; with `saved`, that canvas is in the canvas folder and the draft is of it. */
export async function draftWorld(draft, { leftOut = "", saved = null, size = { width: 1400, height: 800 } } = {}) {
  reset();
  const FILE = `${DIR}/acme-docs.json`;
  const { files } = fakeFiles({
    [`${DIR}/home.json`]: serialize({ ...blankDraft(1), name: "Home" }),
    ...(saved ? { [FILE]: serialize(saved) } : {}),
    [`${PATHS.drafts}/acme-docs.json`]: serialize(draft),
    [PATHS.status]: JSON.stringify({ turn: 1, state: "done", workflow: "acme-docs", ...(leftOut ? { leftOut } : {}) }),
  });
  host.spaces = () => [{ id: "s1", name: "acme", folder: "/w/acme", machine: null, active: true, tabs: [] }];
  const session = { paths: PATHS, turn: 1, draft: async (slug) => files.get(`${PATHS.drafts}/${slug}.json`) ?? null };
  const ed = new Editor({ dir: DIR, nodesDir: "/d/nodes", examples: "/m/examples", canvas: "home", pilot: () => session, runner: () => null, runsLoaded: () => true, route: async () => {} });
  Object.assign(ed, { sized: true, needFit: false, size });
  await ed.load();
  const v = ed.pilot, cx = { spawn: (f) => { cx.last = f(cx); return cx.last; }, notify() {}, stop_propagation() {}, sleep: async () => {} };
  if (!(await v.pending(session)) || v.phase !== "review") throw new Error(`the draft did not open: ${v.phase} ${v.error}`);
  const all = () => walk(ed.render(NONE, FOCUS, null));
  const piece = (id) => all().find((e) => e.$id === id) ?? null;
  const texts = (e) => (e ? walk(e).flatMap((x) => x.kids.filter((k) => typeof k === "string")) : []);
  return {
    ed, v, cx, files, piece, texts,
    /** The texts of the review: the bar and the list of changes. */
    says: () => [...texts(piece("pilot-review-bar")), ...texts(piece("pilot-changes"))],
    about: () => texts(piece("pilot-review-about")),
    /** Presses a button of the review; false when it is off. */
    click: async (id) => {
      const on = piece(id).handlers.on_click;
      on?.({}, cx);
      await cx.last;
      return Boolean(on);
    },
    key: async () => { ed.key({ keystroke: "cmd-enter" }, cx); await cx.last; },
    /** The canvas files other than Home, by name. */
    made: () => [...files.keys()].filter((p) => p.startsWith(`${DIR}/`) && p !== `${DIR}/home.json`).map((p) => p.slice(DIR.length + 1)),
    disk: (name) => parse(files.get(`${DIR}/${name}`)).flow,
  };
}
