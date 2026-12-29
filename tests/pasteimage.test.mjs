import { test } from "node:test";
import assert from "node:assert/strict";
import { callsOf, host, reset } from "herdr";
import { fakeFiles } from "./support/fs.mjs";
import { pilotPaths } from "../mods/agent-flows/pilot.js";
import {
  KEEP_MS, SAVE_SCRIPT, cleanImages, coverFit, sizeOf, imageName, imageRel, imagesDir, messageText, oldImages, pastedAt, saveClipboardImage, saveError,
} from "../mods/agent-flows/pasteimage.js";

const DATA = "/home/me/.config/herdr-app/agent-flows";
const paths = pilotPaths(DATA, "acme-api");
const AT = new Date(2026, 11, 19, 10, 15, 2);

test("an image is named by the local time it was pasted and its number", () => {
  assert.equal(imageName(AT, 1), "2026-12-19-101502-1.png");
  assert.equal(imageName(new Date(2027, 0, 3, 7, 4, 9), 12), "2027-01-03-070409-12.png");
});

test("the images folder is in the pilot's folder, and image() gets its path from the app's folder", () => {
  assert.equal(imagesDir(paths), `${DATA}/pilot/acme-api/images`);
  assert.equal(imageRel(paths, "2026-12-19-101502-1.png"), "agent-flows/pilot/acme-api/images/2026-12-19-101502-1.png");
  assert.equal(imageRel(pilotPaths(DATA), "a.png"), "agent-flows/pilot/images/a.png");
});

test("a save makes the images folder, then runs the script with the file's path, and reads the image's size", async () => {
  reset();
  host.exec = async (bin) => ({ code: 0, stdout: bin === "/bin/sh" ? "/x.png\n  pixelWidth: 654\n  pixelHeight: 250\n" : "", stderr: "" });
  const got = await saveClipboardImage(paths, 2, AT);
  assert.deepEqual(got, { name: "2026-12-19-101502-2.png", path: `${DATA}/pilot/acme-api/images/2026-12-19-101502-2.png`, w: 654, h: 250 });
  const execs = callsOf("exec");
  assert.deepEqual(execs[0].slice(0, 2), ["/bin/mkdir", ["-p", `${DATA}/pilot/acme-api/images`]]);
  assert.deepEqual(execs[1][0], "/bin/sh");
  assert.deepEqual(execs[1][1], ["-c", SAVE_SCRIPT, "sh", got.path]);
  reset();
});

test("the script writes the clipboard's PNG, else its TIFF as a PNG, and checks the file", () => {
  assert.match(SAVE_SCRIPT, /«class \$2»/);
  assert.match(SAVE_SCRIPT, /\*PNGf\*\) write "\$f" PNGf/);
  assert.match(SAVE_SCRIPT, /\*TIFF\*\) write "\$f\.tiff" TIFF && sips -s format png/);
  assert.match(SAVE_SCRIPT, /-le 20971520 \]/);
});

test("a save that fails throws a short reason for the note line", async () => {
  for (const [code, words] of [
    [2, "The clipboard holds no image."],
    [3, "Image paste needs macOS: this machine has no osascript."],
    [4, "The image is over 20 MB."],
  ]) {
    reset();
    host.exec = async (bin) => (bin === "/bin/sh" ? { code, stdout: "", stderr: "" } : { code: 0, stdout: "", stderr: "" });
    await assert.rejects(saveClipboardImage(paths, 1, AT), { message: words });
  }
  assert.equal(saveError({ code: 1, stderr: "execution error: -1700\n" }), "The image could not be saved: execution error: -1700");
  assert.equal(saveError({ code: 1, stderr: "" }), "The image could not be saved.");
  reset();
});

test("an image's age comes from its name; files the box did not make have none", () => {
  assert.deepEqual(pastedAt("2026-12-19-101502-1.png"), AT);
  assert.equal(pastedAt("notes.txt"), null);
  assert.equal(pastedAt("2026-12-19-101502.png"), null);
});

test("images of 8 days go, images of 6 days stay, other files stay", () => {
  const now = AT.getTime();
  const day = 24 * 60 * 60 * 1000;
  const eight = imageName(new Date(now - 8 * day), 1);
  const six = imageName(new Date(now - 6 * day), 1);
  assert.deepEqual(oldImages([eight, six, "notes.txt"], now), [eight]);
  assert.deepEqual(oldImages([imageName(new Date(now - KEEP_MS + 60000), 1)], now), []);
});

test("cleanImages removes the old images in one rm, and a missing folder is no error", async () => {
  reset();
  const now = AT.getTime();
  const day = 24 * 60 * 60 * 1000;
  const eight = imageName(new Date(now - 8 * day), 1), nine = imageName(new Date(now - 9 * day), 3), six = imageName(new Date(now - 6 * day), 2);
  const dir = imagesDir(paths);
  fakeFiles({ [`${dir}/${eight}`]: "", [`${dir}/${nine}`]: "", [`${dir}/${six}`]: "", [`${dir}/notes.txt`]: "" });
  assert.deepEqual(await cleanImages(paths, now), [nine, eight]);
  const rm = callsOf("exec").filter(([bin]) => bin === "/bin/rm");
  assert.deepEqual(rm.map((c) => c[1]), [["-f", `${dir}/${nine}`, `${dir}/${eight}`]]);

  reset();
  fakeFiles({});
  assert.deepEqual(await cleanImages(paths, now), []);
  assert.equal(callsOf("exec").filter(([bin]) => bin === "/bin/rm").length, 0);
  reset();
});

test("the message is the text with its new lines, then each image's path after its last line", () => {
  const a = `${DATA}/pilot/acme-api/images/2026-12-19-101502-1.png`;
  const b = `${DATA}/pilot/acme-api/images/2026-12-19-101509-2.png`;
  const c = `${DATA}/pilot/acme-api/images/2026-12-19-101515-3.png`;
  assert.equal(messageText("Add a retry to Billing export"), "Add a retry to Billing export");
  assert.equal(messageText("  Why is this node red?  ", [a]), `Why is this node red? ${a}`);
  assert.equal(messageText("Compare these", [a, b, c]), `Compare these ${a} ${b} ${c}`);
  assert.equal(messageText("", [a, b]), `${a} ${b}`);
  assert.equal(messageText("/review", [a]), `/review ${a}`);
  assert.equal(messageText("one\ntwo\nthree"), "one\ntwo\nthree", "the new lines stay");
  assert.equal(messageText("\none\ntwo\n\n", [a]), `one\ntwo ${a}`, "the paths come after the last line");
  assert.equal(messageText("", []), "");
});

test("a space in an image's path is escaped, as Claude Code reads a typed path", () => {
  assert.equal(messageText("See", ["/tmp/my box/images/a.png"]), "See /tmp/my\\ box/images/a.png");
});

test("a picture fills its tile and is cut where it is past it; an image of unknown size fills the tile", () => {
  assert.deepEqual(sizeOf("  pixelWidth: 1200\n  pixelHeight: 800\n"), { w: 1200, h: 800 });
  assert.deepEqual(sizeOf(""), { w: 0, h: 0 });
  assert.deepEqual(coverFit(654, 250, 106, 64), { w: 167, h: 64 });
  assert.deepEqual(coverFit(400, 1200, 106, 64), { w: 106, h: 318 });
  assert.deepEqual(coverFit(0, 0, 106, 64), { w: 106, h: 64 });
});
