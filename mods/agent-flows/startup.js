// Starts the runner with Herdr. Herdr loads a mod only while it shows a view of it, so the first canvas a person opens
// in a layout registers a window with no size, with the props {"runner": true}. Herdr keeps it with the layout's name and
// opens it again at each start and when the layout shows again. No layout file changes.

import { checking, closeOverlay, layout, openOverlay, setShared, shared } from "herdr";
import { MOD, sharedKey } from "./modname.js";

/** How often a runner view that closes looks for a new layout, and for how long: Herdr ends its tasks soon after. */
export const LAYOUT_POLL_MS = 50;
const LAYOUT_WAIT_MS = 1000;
/** How long a window that was asked for has to show before another view may ask for it again. */
const OPENING_MS = 10000;
/**
 * The window's width and height: it draws nothing and takes no mouse input. Herdr reads 1 as the whole width or height,
 * and moves a window that is outside its own window back into view, where even 2 pixels would take clicks.
 */
const SIZE = 0;

/** The shared key of the notice about the start with Herdr: `{layout, open}` once it was shown, and for good. */
export const NOTICE = sharedKey("startup");

/** The layout of each runner view that Herdr shows in this load of the mod: windows and blocks of a layout file. */
export const runnerViews = new Map();
/** When the window of a layout was asked for, by layout, until its view is there. */
const opening = new Map();
/** What `autoResume` in config.json said last, or null before the first read. A closing view has no time to read it. */
let allowed = null;

/** Forgets the views, the windows asked for and the setting, for tests. */
export function resetStartup() {
  runnerViews.clear();
  opening.clear();
  allowed = null;
}

/** The setting `autoResume` in the text of config.json: true unless it is false. */
export function autoResumeIn(text) {
  try {
    return JSON.parse(text ?? "{}")?.autoResume !== false;
  } catch {
    return true;
  }
}

/** Keeps what `read`, a read of config.json, says about autoResume, and gives it. */
export async function readAllowed(read) {
  return (allowed = autoResumeIn(await read().catch(() => null)));
}

/** Whether the layout in `tree` has a block of this copy of the mod with the props {"runner": true}, which a person added. */
export function hasRunnerBlock(tree = layout()) {
  if (!tree || typeof tree !== "object") return false;
  if (tree.content?.mod === MOD && tree.content.props?.runner === true) return true;
  return Object.values(tree).some((x) => hasRunnerBlock(x));
}

/** Adds runner view `view`, as Herdr shows it. */
export function runnerShown(view) {
  const name = shared("layout");
  runnerViews.set(view, name);
  opening.delete(name);
}

/** Whether the shown layout `name` has a runner view, gets one now, or has a block for one. */
function covered(name) {
  return [...runnerViews.values()].includes(name) || Date.now() - (opening.get(name) ?? -Infinity) < OPENING_MS || hasRunnerBlock();
}

/** Opens the window of the shown layout and has Herdr keep it, unless the layout has a runner view already. */
function openWindow() {
  const name = shared("layout");
  if (checking() || !name || allowed !== true || covered(name)) return false;
  opening.set(name, Date.now());
  try {
    openOverlay({ mod: MOD, props: { runner: true }, kind: "window", frame: "none", keep: true, key: `${MOD}.runner.${name}`, width: SIZE, height: SIZE, at: { x: 0, y: 0 } });
  } catch (e) {
    opening.delete(name);
    throw e;
  }
  return true;
}

/**
 * Registers the window of the shown layout for a canvas or the Agent Flows tab, after a read of config.json with `read`.
 * The first window ever gives the notice. Throws when Herdr opens no window: the next canvas that opens tries again.
 */
export async function register(read) {
  if (checking() || !(await readAllowed(read))) return;
  const name = shared("layout");
  if (openWindow() && !shared(NOTICE)) setShared(NOTICE, { layout: name, open: true });
}

/** Closes the notice for good. */
export const closeNotice = () => setShared(NOTICE, { ...shared(NOTICE), open: false });

/**
 * Whether the window of a runner view must go: its layout has a runner block too, or autoResume is false. `read` reads
 * config.json. A window that closes this way stays closed until a canvas registers one again.
 */
export async function unwanted(read) {
  const on = await readAllowed(read);
  if (!on && shared(NOTICE)?.open) closeNotice();
  return !on || hasRunnerBlock();
}

/** Closes the window `overlay`. It can be gone already. */
export function closeWindow(overlay) {
  try {
    closeOverlay(overlay);
  } catch {}
}

/**
 * The last work of runner view `view` when it closes. A layout switch closes it, so the new layout gets its window, when
 * it has none. On a quit, a reload or a close of only this view, the layout stays and nothing opens.
 */
export async function runnerClosed(view, cx) {
  const was = runnerViews.get(view);
  runnerViews.delete(view);
  if (!was || !cx?.sleep) return;
  for (let waited = 0; waited < LAYOUT_WAIT_MS; waited += LAYOUT_POLL_MS) {
    await cx.sleep(LAYOUT_POLL_MS);
    const now = shared("layout");
    if (!now || now === was) continue;
    openWindow();
    return;
  }
}
