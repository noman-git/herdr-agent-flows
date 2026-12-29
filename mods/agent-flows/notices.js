// What a click on a notification of Agent Flows does: opens the canvas in its space, shows the tab's panes, and asks
// the canvas to show the run's node or the pilot's prompt box.
//
// Herdr gives a command only to a shown view, so a click cannot send one to this mod while Home or another tab shows.
// The action has 2 parts for that reason. `share` is for a toast mod that knows it: the toast writes
// `{...share.value, at: Date.now()}` to the shared key `share.key`, and the runner's loop, which runs while every view
// is hidden, opens the target. `name` and `args` are a plain Herdr command for any other toast mod: it selects the
// canvas tab, or opens it again.

import { layout, panes, run as command, setShared, shared, spaces } from "herdr";
import { findCanvas, openCanvas } from "./canvases.js";
import { canvasTabs, findSpace } from "./library.js";
import { MOD, sharedKey } from "./modname.js";

/** The shared key a toast writes on a click: `{canvas, run?, node?, pilot?, at}`. */
export const OPEN = sharedKey("open");
/** The shared key a canvas view reads to show a run, a node or its pilot; with `notice` it comes from a notification. */
export const SHOW = sharedKey("show");
/** How long a click counts, in ms: Herdr keeps shared values, so an older one is from before a restart. */
export const CLICK_MS = 10000;

/**
 * The Herdr command that shows `canvas` with no help from this mod: selects its tab when it is open, else opens a new
 * tab in its space, else a new tab in the space in front.
 */
export function canvasAction(canvas, flow = null) {
  const open = (spaces() ?? []).filter((s) => !s.machine);
  const allPanes = panes() ?? [];
  const name = flow?.name || canvas;
  const tabs = flow ? canvasTabs(open, flow) : [];
  const tab = tabs.find((t) => allPanes.some((p) => p.tab === t.id && p.mod === MOD)) ?? tabs[0] ?? null;
  if (tab) return { name: "tab.select", args: { id: tab.id } };
  const space = flow?.space ? findSpace(flow.space, open, flow.folder, flow.name) : null;
  return { name: "tab.new", args: { ...(space ? { space: space.id } : {}), name, mod: MOD, props: { canvas } } };
}

/** A notification's action for `target` `{canvas, run?, node?, pilot?}`. `flow` is the canvas, for its space and name. */
export function clickAction(target, flow = null) {
  return { ...canvasAction(target.canvas, flow), share: { key: OPEN, value: target } };
}

/** The stacks and hidden nodes of layout `tree` over the block that shows the active tab's panes, from the top; null when it has none. */
export function tabPath(tree) {
  if (!tree || typeof tree !== "object") return null;
  if (tree.content?.tab === "active") return [];
  for (const child of tree.children ?? []) {
    const below = tabPath(child);
    if (!below) continue;
    return [...(tree.type === "stack" ? [{ stack: tree.id, child: child.id }] : []), ...(child.hidden ? [{ show: child.id }] : []), ...below];
  }
  return null;
}

const hasMod = (tree, mod) => Boolean(tree && typeof tree === "object" && (tree.content?.mod === mod || (tree.children ?? []).some((c) => hasMod(c, mod))));

/**
 * Shows the active tab's panes when the layout has another screen in front, such as the home screen or the agent
 * view of another mod. A mod in the folder `cockpit` keeps the screen in front in `cockpit.app` and its agent view in
 * `cockpit.view`, so both follow when the layout has that mod. Does nothing in a layout with no stack over the panes.
 */
export function showPanes(tree = layout()) {
  const path = tabPath(tree) ?? [];
  for (const step of path) {
    if (step.show) command("layout.show", { id: step.show });
    else command("layout.select", step);
  }
  const stacks = path.filter((s) => s.stack);
  if (!stacks.length || !hasMod(tree, "cockpit")) return;
  const last = stacks.at(-1).child;
  setShared("cockpit.app", last === "tab" ? "tab" : stacks[0].child);
  if (last === "main") setShared("cockpit.view", "main");
}

/** The click that waits to be opened, or null: one from the last CLICK_MS. */
export function clicked(now = Date.now()) {
  const want = shared(OPEN);
  return want?.canvas && now - want.at < CLICK_MS ? want : null;
}

/**
 * Opens what a click asked for: the canvas as its file says now, its tab's panes, then the run's node or the prompt box
 * through SHOW. `runs` is the runner's Map of runs. When the run is gone the canvas opens and shows no other run.
 * Throws for a canvas that is gone, and before it changes what is in front.
 */
export async function openClick(want, dir, runs, cx) {
  setShared(OPEN, null);
  const c = await findCanvas(dir, want.canvas);
  if (!c) throw new Error("The notification's canvas was deleted.");
  await openCanvas(c, dir, cx);
  showPanes();
  const run = want.run ? runs.get(String(want.run)) : null;
  const there = run?.canvas === c.slug;
  if (there || want.pilot) setShared(SHOW, { canvas: c.slug, notice: true, ...(there ? { run: run.id, node: want.node ?? null } : { pilot: true }), at: Date.now() });
  if (want.run && !there) throw new Error(`Run #${want.run} is no longer on ${c.name}.`);
}
