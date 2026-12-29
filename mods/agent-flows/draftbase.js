// The canvas as it was when the pilot's draft of it first came for review, in "<slug>.base.json" beside the draft. A
// Save in the review changes the canvas file, and the draft still has the values from before it: with this file, each
// tab, a reload of the mod and the pilot's next turn can tell your saved edits from the pilot's changes (see rebase.js).
// It stays for each new version of that draft, and goes with the draft on Keep and Discard. A slug has no dot, so no
// draft has that name.

import { readText, remove, writeNew } from "./files.js";
import { parse, serialize, VERSION as FLOW_VERSION } from "./flow.js";

const VERSION = 1;

/** The slugs that a draft can have, as pilot.js reads them. No other name makes a path here, so none leaves the drafts folder. */
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
function fileIn(paths, slug, end) {
  if (typeof slug !== "string" || !SLUG.test(slug)) throw new Error(`${JSON.stringify(slug)} is not the name of a draft.`);
  return `${paths.drafts}/${slug}${end}`;
}

const draftPath = (paths, slug) => fileIn(paths, slug, ".json");

/** The file with the original of canvas `slug`, in the pilot's drafts folder of `paths`. */
export const basePath = (paths, slug) => fileIn(paths, slug, ".base.json");

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
/** Whether `f` is a workflow file's content. parse() makes an empty workflow of anything else, which would count as an original. */
const isFlow = (f) => isObject(f) && [1, FLOW_VERSION].includes(f.version) && Array.isArray(f.nodes) && Array.isArray(f.wires);

/** The original of canvas `slug`, or null when none is kept. Throws when the file cannot be used: a guess could lose edits. */
export async function readBase(paths, slug) {
  const path = basePath(paths, slug);
  const bad = (why) => new Error(`Your saved edits cannot be told from the draft: ${path} ${why}. Discard the draft, or try again.`);
  let text;
  try {
    text = await readText(path);
  } catch (e) {
    throw bad(`could not be read (${e.message})`);
  }
  if (text === null) return null;
  let raw = null;
  try {
    raw = JSON.parse(text);
  } catch {}
  if (raw?.version !== VERSION || raw.canvas !== slug || !isFlow(raw.flow)) throw bad("is not a record of this canvas");
  return parse(JSON.stringify(raw.flow)).flow;
}

/**
 * Keeps `flow` as the original of canvas `slug`, unless one is kept already. Gives the one that counts. With no draft
 * file it writes nothing: another tab kept or discarded the draft, and a record left behind would count for the next one.
 */
export async function keepBase(paths, slug, flow) {
  const there = await readBase(paths, slug);
  if (there || (await readText(draftPath(paths, slug))) === null) return there ?? flow;
  const made = await writeNew(basePath(paths, slug), `${JSON.stringify({ version: VERSION, canvas: slug, flow: JSON.parse(serialize(flow)) }, null, 2)}\n`);
  const now = made ? flow : await readBase(paths, slug);
  if (!now) throw new Error(`The canvas from before your edits could not be kept in ${basePath(paths, slug)}.`);
  return now;
}

/** Removes the draft of canvas `slug` with its original. */
export const removeDraft = async (paths, slug) => remove(draftPath(paths, slug), basePath(paths, slug));
