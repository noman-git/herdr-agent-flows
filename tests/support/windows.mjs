// A stand-in for Herdr's layouts and kept windows, for the tests of the start with Herdr (startup.js): `openOverlay` with
// `keep` saves a window with the shown layout, a layout switch closes the views of the old layout and opens the saved
// windows of the new one, and a block of the layout is a view too. Time runs 50 times as fast.

import { host, reset, setShared, shared } from "herdr";
import AgentFlows from "../../mods/agent-flows/main.js";
import { resetStartup } from "../../mods/agent-flows/startup.js";
import { fakeFiles } from "./fs.mjs";

const FASTER = 50;

/**
 * Herdr with the layout "main". `kept` has the keys of the saved windows by layout, `blocks` the mod of a runner block by
 * layout, and `config` is the text of config.json as an object.
 */
export function fakeHerdr({ kept = {}, blocks = {}, config = {} } = {}) {
  reset();
  resetStartup();
  fakeFiles({});
  setShared("layout", "main");
  const herdr = { kept, blocks, config, opens: [], closes: [], loops: 0, fails: false, shared, setShared };
  const windows = new Map();
  const canvases = [];
  let blockView = null;
  let ids = 0;
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms / FASTER));
  const wait = (ms = 2500) => sleep(ms);
  const show = (props) => {
    host.props = () => props;
    const view = new AgentFlows();
    const cx = {
      spawn(body, opts) {
        if (opts?.owner === null) { if (body.name !== "clickLoop") herdr.loops += 1; return; }
        if (/watchBlock|startWithHerdr/.test(String(body))) body(cx);
      },
      notify() {}, sleep, focus_handle: () => ({}),
    };
    view.init({}, cx);
    return { view, cx };
  };
  const showKept = (key) => {
    const id = `o${(ids += 1)}`;
    windows.set(id, { key, ...show({ runner: true, overlay: id }) });
  };
  const showLayout = () => {
    for (const key of herdr.kept[shared("layout")] ?? []) showKept(key);
    if (herdr.blocks[shared("layout")] === "agent-flows") blockView = show({ runner: true });
  };
  const closeLayout = () => {
    const gone = [...windows.values(), ...(blockView ? [blockView] : [])];
    windows.clear();
    blockView = null;
    return gone.map(({ view, cx }) => view.close(cx));
  };
  const readTextFile = host.readTextFile;
  host.readTextFile = async (path) => (path.endsWith("/agent-flows/config.json") ? JSON.stringify(herdr.config) : readTextFile(path));
  host.window = () => ({ visible: false });
  host.layout = () => ({ type: "row", children: [{ type: "tabs" }, ...(herdr.blocks[shared("layout")] ? [{ type: "block", content: { mod: herdr.blocks[shared("layout")], props: { runner: true } } }] : [])] });
  host.openOverlay = (spec) => {
    if (herdr.fails) throw new Error("no window");
    herdr.opens.push(spec);
    (herdr.kept[shared("layout")] ??= []).push(spec.key);
    setTimeout(() => showKept(spec.key), 2);
    return "opening";
  };
  host.closeOverlay = (id) => {
    const { key, view, cx } = windows.get(id);
    windows.delete(id);
    herdr.closes.push(key);
    herdr.kept[shared("layout")] = herdr.kept[shared("layout")].filter((x) => x !== key);
    view.close(cx);
  };
  return Object.assign(herdr, {
    wait,
    /** Herdr opens with the saved windows and the block of its layout. */
    async start() { showLayout(); await wait(); },
    /** A person opens a canvas tab. */
    async canvas() { canvases.push(show({ canvas: "api" })); await wait(); },
    async switchTo(name) {
      const closed = closeLayout();
      setShared("layout", name);
      showLayout();
      await Promise.all(closed);
      await wait();
    },
    /** Herdr quits: every view closes, the layout stays. */
    async end() {
      await Promise.all([...closeLayout(), ...canvases.map(({ view, cx }) => view.close(cx))]);
      await wait(200);
    },
  });
}
