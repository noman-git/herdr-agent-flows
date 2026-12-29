// Canvases as Herdr sees them: each canvas file in workflows/ and its tab, the tab named after the canvas in the space
// the canvas names. Opens a canvas's tab, making the space and the tab when they are not open, and deletes a canvas.

import { panes, run as command, spaces } from "herdr";
import { listDir, moveInto, readText, writeOver } from "./files.js";
import { fileProblem, parse, serialize } from "./flow.js";
import { canvasTab, findSpace } from "./library.js";
import { MOD } from "./modname.js";

const open = () => (spaces() ?? []).filter((s) => !s.machine);

/** Every canvas you made: `{slug, name, folder, space, flow}`, by name. */
export async function listCanvases(dir) {
  const out = [];
  for (const file of (await listDir(dir)).filter((n) => n.endsWith(".json"))) {
    const { flow } = parse((await readText(`${dir}/${file}`)) ?? "");
    if (flow) out.push({ slug: file.slice(0, -5), name: flow.name || file.slice(0, -5), folder: flow.folder ?? "", space: flow.space?.name ?? "", flow });
  }
  return out.sort((a, b) => a.space.localeCompare(b.space) || a.name.localeCompare(b.name));
}

/** The canvas `slug` as listCanvases gives it, or null when its file is gone or does not parse. */
export async function findCanvas(dir, slug) {
  const { flow } = parse((await readText(`${dir}/${slug}.json`)) ?? "");
  return flow ? { slug, name: flow.name || slug, folder: flow.folder ?? "", space: flow.space?.name ?? "", flow } : null;
}

const sameSpace = (a, b) => (a?.name ?? "") === (b?.name ?? "") && (a?.id ?? "") === (b?.id ?? "");

async function waitFor(find, what, cx) {
  for (let i = 0; i < 30; i += 1) {
    const x = find();
    if (x) return x;
    await cx.sleep(100);
  }
  throw new Error(`${what} did not open`);
}

/**
 * Shows a canvas's tab. Makes its space, with the canvas's folder, and its tab when they are not open; `cx` waits for a
 * new space. With `dir`, the space's id goes into the canvas file when the file does not have it yet, so the canvas
 * finds the same space later. The file stays as it is when it names another space now, or changes during this.
 */
export async function openCanvas(c, dir, cx) {
  const want = c.flow?.space ?? { name: c.space };
  const spaceOf = () => findSpace(want, open(), c.folder, c.name);
  if (!spaceOf()) command("space.new", { name: want.name, folder: c.folder, focus: true });
  const space = await waitFor(spaceOf, `the space ${want.name}`, cx);
  if (dir && c.flow && c.flow.space?.id !== space.id) {
    const path = `${dir}/${c.slug}.json`, text = await readText(path);
    const flow = text === null || fileProblem(text) ? null : parse(text).flow;
    if (flow && sameSpace(flow.space, c.flow.space)) await writeOver(path, serialize({ ...flow, space: { name: space.name, id: space.id } }), text);
  }
  command("space.select", { id: space.id });
  const tabs = space.tabs?.filter((t) => t.name === c.name) ?? [];
  const tab = tabs.find((t) => (panes() ?? []).some((p) => p.tab === t.id && p.mod === MOD)) ?? tabs[0];
  if (tab) command("tab.select", { id: tab.id });
  else command("tab.new", { space: space.id, name: c.name, mod: MOD, props: { canvas: c.slug } });
  return space;
}

/** Moves a canvas's file to the deleted folder and closes its tab. */
export async function deleteCanvas(dir, deletedDir, c) {
  const tab = canvasTab(open(), c.flow);
  await moveInto(`${dir}/${c.slug}.json`, deletedDir);
  if (tab) command("tab.close", { id: tab.id, confirmed: true });
}
