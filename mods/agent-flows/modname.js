// The name of the folder this mod runs from. A person who adds the mod renames the folder when `agent-flows` is taken,
// and 2 copies can run side by side, so each name that Herdr or herdr-core sees comes from here. Herdr gives a module no
// `import.meta.url`, so the name comes from the path of this file in an error's stack. No Herdr imports: tests and the
// tools load this file as it is.

/** The folder the mod ships in. A copy there keeps the shared keys and terminal names the mod has always had. */
export const SHIPPED = "agent-flows";

const FRAME = /[\\/]mods[\\/]([^\\/?#]+)[\\/]modname\.js(?=[?:#]|$)/m;

/** A folder's name as it is on disk: Node writes it in a URL, with a space as %20. */
function decoded(name, inUrl) {
  if (!inUrl) return name;
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/**
 * The mod's folder name from a stack whose first frame is this file: `.../mods/<name>/modname.js?v=1:2:31` in Herdr,
 * `file://.../mods/<name>/modname.js:2:31` in Node. Throws when no frame has it: a guess would read and write the data
 * of another copy. It also throws for a name that is a path step, or has a separator or a null byte once decoded, as
 * the name goes into paths.
 */
export function modNameFrom(stack) {
  const text = String(stack ?? "");
  const found = decoded(FRAME.exec(text)?.[1] ?? "", text.includes("file://"));
  if (!found || found === "." || found === ".." || /[\\/\0]/.test(found)) throw new Error(`Agent Flows cannot find the name of its own folder, so it does not start. It must be in a folder mods/<name>/. The stack was: ${text.trim().slice(0, 300) || "empty"}`);
  return found;
}

/** The mod's folder name, which is also its id in Herdr and the name of its data folder. */
export const MOD = modNameFrom(new Error().stack);

/** A key of Herdr's shared state that is this copy's own: `<folder>.<name>`. */
export const sharedKey = (name) => `${MOD}.${name}`;

/**
 * The start of the terminal names of a copy in the folder `mod`: "" for the shipped folder, else "af" and a code of 6
 * characters made from the folder's name. herdr-core has one list of names for all copies, and a name has 32 characters
 * at most, so the folder's name itself does not go in. The shipped folder's own names start with "af-" or
 * "agent-flows-", which this never is.
 */
export function copyCode(mod = MOD) {
  if (mod === SHIPPED) return "";
  let h = 0x811c9dc5;
  for (const c of String(mod)) h = Math.imul(h ^ c.codePointAt(0), 0x01000193) >>> 0;
  return `af${h.toString(36).padStart(7, "0").slice(-6)}`;
}
