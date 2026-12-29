// An image pasted into the pilot's prompt box. A mod reads only the clipboard's text, so osascript, macOS's own tool,
// writes the clipboard's image to a PNG in the pilot's folder: pilot/<canvas>/images/<yyyy-mm-dd-hhmmss>-<n>.png. Send
// gives the pilot each image's path after the text, and the pilot reads the file. Images older than 7 days are removed.

import { exec } from "herdr";
import { listDir, makeDir } from "./files.js";
import { MOD } from "./modname.js";

/** The most images the box holds at once. */
export const MAX_IMAGES = 5;

/** The largest image a paste keeps, in bytes. */
export const MAX_BYTES = 20 * 1024 * 1024;

/** How long an image stays in the folder. */
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** The images folder of a pilot, from its pilotPaths. */
export const imagesDir = (paths) => `${paths.dir}/images`;

/** An image's path from the app's own folder, the path `image()` takes to show it. */
export const imageRel = (paths, name) => `${MOD}/${paths.rel.dir}/images/${name}`;

const two = (n) => String(n).padStart(2, "0");

/** The name of the `n`th image pasted at `when`, in local time: 2026-12-19-101512-1.png. */
export function imageName(when, n) {
  const d = `${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())}`;
  return `${d}-${two(when.getHours())}${two(when.getMinutes())}${two(when.getSeconds())}-${n}.png`;
}

const NAME = /^(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2})-\d+\.png$/;

/** When an image of this folder was pasted, from its name, or null for a file the box did not make. */
export function pastedAt(name) {
  const m = NAME.exec(name);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}

/**
 * Writes the clipboard's image to the file `$1` as a PNG: the clipboard's PNG, else its TIFF made a PNG by sips. Exits
 * 2 when the clipboard holds no image, 3 with no osascript (not macOS), 4 past MAX_BYTES, 1 when the write fails.
 * Prints the image's size, as sips gives it.
 */
export const SAVE_SCRIPT = `f=$1
command -v osascript >/dev/null 2>&1 || exit 3
info=$(osascript -e 'clipboard info' 2>/dev/null)
write() { osascript -e 'on run argv' -e 'set f to open for access (POSIX file (item 1 of argv)) with write permission' -e "write (the clipboard as «class $2») to f" -e 'close access f' -e 'end run' "$1" >/dev/null; }
case "$info" in
  *PNGf*) write "$f" PNGf || { rm -f "$f"; exit 1; } ;;
  *TIFF*) write "$f.tiff" TIFF && sips -s format png "$f.tiff" --out "$f" >/dev/null; rm -f "$f.tiff" ;;
  *) exit 2 ;;
esac
[ -s "$f" ] || { rm -f "$f"; exit 1; }
[ "$(wc -c <"$f")" -le ${MAX_BYTES} ] || { rm -f "$f"; exit 4; }
sips -g pixelWidth -g pixelHeight "$f" 2>/dev/null || true
`;

/** Why a save failed, in words for the note line, by the script's exit code. */
export function saveError(r) {
  if (r?.code === 2) return "The clipboard holds no image.";
  if (r?.code === 3) return "Image paste needs macOS: this machine has no osascript.";
  if (r?.code === 4) return `The image is over ${MAX_BYTES / 1024 / 1024} MB.`;
  const why = String(r?.stderr ?? "").trim().split("\n").pop();
  return `The image could not be saved${why ? `: ${why}` : "."}`;
}

/** The width and height in sips's output, or 0 for a size it did not print. */
export function sizeOf(out) {
  const w = Number(/pixelWidth: (\d+)/.exec(String(out ?? ""))?.[1] ?? 0), h = Number(/pixelHeight: (\d+)/.exec(String(out ?? ""))?.[1] ?? 0);
  return { w, h };
}

/**
 * The size and place of an image's picture that fills a `boxW` × `boxH` tile, cut where it is past the tile, as CSS's
 * cover does; an image of unknown size fills the tile.
 */
export function coverFit(w, h, boxW, boxH) {
  if (!w || !h) return { w: boxW, h: boxH };
  const scale = Math.max(boxW / w, boxH / h);
  return { w: Math.round(w * scale), h: Math.round(h * scale) };
}

/**
 * Saves the clipboard's image as the `n`th image pasted at `when` in the pilot's images folder: `{name, path, w, h}`. Throws
 * an Error with a short reason when the clipboard has no image, when this is not macOS, or when the write fails.
 */
export async function saveClipboardImage(paths, n, when = new Date()) {
  const dir = imagesDir(paths);
  await makeDir(dir);
  const name = imageName(when, n);
  const path = `${dir}/${name}`;
  const r = await exec("/bin/sh", ["-c", SAVE_SCRIPT, "sh", path], { timeout: 15000 });
  if (r?.code !== 0) throw new Error(saveError(r));
  return { name, path, ...sizeOf(r.stdout) };
}

/** The names of images pasted more than 7 days before `now`; other files stay. */
export const oldImages = (names, now = Date.now()) => names.filter((n) => {
  const at = pastedAt(n);
  return at !== null && now - at.getTime() > KEEP_MS;
});

/** Removes the pilot's images older than 7 days. A missing folder is no error; a failed remove is tried next time. */
export async function cleanImages(paths, now = Date.now()) {
  const dir = imagesDir(paths);
  const old = oldImages(await listDir(dir), now);
  if (old.length) await exec("/bin/rm", ["-f", ...old.map((n) => `${dir}/${n}`)], { timeout: 15000 }).catch(() => {});
  return old;
}

/** Removes one image the box dropped. */
export const removeImage = (path) => exec("/bin/rm", ["-f", path], { timeout: 15000 }).catch(() => {});

/** A path as Claude Code reads it in a typed line: each space escaped. */
const typedPath = (path) => path.replace(/([\\ ])/g, "\\$1");

/**
 * What Send types to the pilot: the text with its new lines, then each image's absolute path after its last line. `hc send`
 * pastes it as one message and presses Enter once.
 */
export function messageText(text, paths = []) {
  return [String(text ?? "").trim(), ...paths.map(typedPath)].filter(Boolean).join(" ");
}
