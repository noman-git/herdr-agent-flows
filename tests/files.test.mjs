import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { callsOf, host, reset } from "herdr";
import { fakeFiles } from "./support/fs.mjs";
import { isDir, listDir, writeIf, writeOver, writeText } from "../mods/agent-flows/files.js";
import { CALL_MS } from "../mods/agent-flows/queue.js";

test("writeText makes each folder once: 10 writes in one folder make it once", async () => {
  reset();
  const { files } = fakeFiles();
  for (let i = 0; i < 10; i += 1) await writeText(`/tmp/af-data/runs/${i}.json`, `${i}\n`);
  assert.equal(files.get("/tmp/af-data/runs/9.json"), "9\n");
  assert.equal(callsOf("exec").filter(([bin]) => bin.endsWith("mkdir")).length, 1);
  reset();
});

test("writeText makes the folder again after a failed write, when the folder went", async () => {
  reset();
  const { files, dirs } = fakeFiles();
  await writeText("/tmp/af-data/runs/1.json", "1\n");
  dirs.delete("/tmp/af-data/runs");
  await writeText("/tmp/af-data/runs/2.json", "2\n");
  assert.equal(files.get("/tmp/af-data/runs/2.json"), "2\n");
  reset();
});

test("under the home folder, folders are listed and tested with fs/promises, and made once", async () => {
  reset();
  fakeFiles({ "/home/me/.config/herdr-app/agent-flows/runs/3.json": "{}", "/home/me/.config/herdr-app/agent-flows/runs/12.json": "{}" });
  assert.deepEqual(await listDir("/home/me/.config/herdr-app/agent-flows/runs"), ["12.json", "3.json"]);
  assert.deepEqual(await listDir("/home/me/.config/herdr-app/agent-flows/nodes"), []);
  await writeText("/home/me/.config/herdr-app/agent-flows/pilot/api/now.md", "x");
  assert.equal(await isDir("/home/me/.config/herdr-app/agent-flows/runs"), true);
  assert.equal(await isDir("/home/me/.config/herdr-app/agent-flows/runs/3.json"), false);
  assert.equal(await isDir("/home/me/nowhere"), false);
  assert.deepEqual(callsOf("exec").map(([bin, args]) => [bin, ...args]), [["/bin/mkdir", "-p", "/home/me/.config/herdr-app/agent-flows/pilot/api"]]);
  reset();
});

test("outside the home folder, listDir and isDir still work through processes", async () => {
  reset();
  fakeFiles({ "/tmp/cc-h/herdr-home/agent-flows/runs/3.json": "{}" });
  assert.deepEqual(await listDir("/tmp/cc-h/herdr-home/agent-flows/runs"), ["3.json"]);
  assert.deepEqual(await listDir("/tmp/cc-h/herdr-home/agent-flows/nodes"), []);
  assert.equal(await isDir("/tmp/cc-h/herdr-home/agent-flows/runs"), true);
  assert.equal(await isDir("/tmp/cc-h/nowhere"), false);
  assert.ok(callsOf("exec").length >= 4);
  reset();
});

test("an fs/promises call that throws at once, as Herdr's does for a path outside its read roots, falls back to a process", async () => {
  reset();
  fakeFiles({ "/home/me/.config/herdr-app/agent-flows/runs/3.json": "{}" });
  const { host } = await import("herdr");
  host.fs = { readdir() { throw new Error("outside every granted read root"); }, exists() { throw new Error("outside every granted read root"); } };
  assert.deepEqual(await listDir("/home/me/.config/herdr-app/agent-flows/runs"), ["3.json"]);
  assert.equal(await isDir("/home/me/.config/herdr-app/agent-flows/runs"), true);
  assert.equal(await isDir("/home/me/nowhere"), false);
  reset();
});

test("moveInto makes its folder again when the move fails because the folder went", async () => {
  reset();
  const { files, dirs } = fakeFiles({ "/tmp/af-data/workflows/a.json": "a", "/tmp/af-data/workflows/b.json": "b" });
  const { host } = await import("herdr");
  const fs = host.exec;
  host.exec = async (bin, args, opts) => {
    if (bin.endsWith("mv") && !dirs.has(args.at(-1).slice(0, args.at(-1).lastIndexOf("/")))) return { code: 1, stdout: "", stderr: "No such file or directory" };
    return fs(bin, args, opts);
  };
  const { moveInto } = await import("../mods/agent-flows/files.js");
  await moveInto("/tmp/af-data/workflows/a.json", "/tmp/af-data/deleted/workflows");
  assert.equal(files.get("/tmp/af-data/deleted/workflows/a.json"), "a");
  dirs.delete("/tmp/af-data/deleted/workflows");
  await moveInto("/tmp/af-data/workflows/b.json", "/tmp/af-data/deleted/workflows");
  assert.equal(files.get("/tmp/af-data/deleted/workflows/b.json"), "b");
  reset();
});

// writeIf with its real program, on real files.

/** A temporary folder with a space in its name, and a host.exec that starts real processes. */
function realFiles(t) {
  reset();
  const root = mkdtempSync(`${tmpdir()}/af-files-`), dir = `${root}/pilot shop`;
  mkdirSync(dir);
  t.after(() => { rmSync(root, { recursive: true, force: true }); reset(); });
  host.exec = (bin, args, options) => new Promise((ok) => execFile(bin, args, { timeout: options.timeout }, (e, stdout, stderr) => ok({ code: e ? e.code ?? 1 : 0, stdout, stderr })));
  const path = `${dir}/seen.json`;
  return { dir, path, now: () => (existsSync(path) ? readFileSync(path, "utf8") : null) };
}

/** A process that holds the lock of seen.json in `dir` until `kill()`, which waits for its end. */
async function holdLock(dir) {
  const child = spawn("/usr/bin/perl", ["-e", 'use Fcntl ":flock"; open(my $f, ">>", $ARGV[0]) or die; flock($f, LOCK_EX) or die; $| = 1; print "held"; sleep 60;', `${dir}/seen.lock`]);
  const ended = new Promise((ok) => child.once("exit", ok));
  await new Promise((ok) => child.stdout.once("data", ok));
  return { kill: () => { child.kill("SIGKILL"); return ended; } };
}

for (const [what, before] of [["no file", null], ["a file", '{"turn":1}\n']]) {
  test(`writeIf, 8 processes at once on ${what}: one writes, and the others give a conflict`, async (t) => {
    const { dir, path, now } = realFiles(t);
    if (before !== null) writeFileSync(path, before);
    const texts = Array.from({ length: 8 }, (_, i) => `{"turn":2,"by":${i}}\n`);
    const wrote = await Promise.all(texts.map((text) => writeIf(path, text, before)));
    assert.equal(wrote.filter(Boolean).length, 1);
    assert.equal(now(), texts[wrote.indexOf(true)]);
    assert.deepEqual(readdirSync(dir).sort(), ["seen.json", "seen.lock"], "the lock file stays and no temporary file is left");
  });
}

test("writeIf passes text as it is, and takes only a missing file as absent", async (t) => {
  const { path, now } = realFiles(t);
  const odd = `{"a":"$(touch x) \`y\` 'q' \\\\ @ARGV é 日本"}\n`;
  assert.equal(await writeIf(path, "x", ""), false, "an empty text is not a missing file");
  assert.equal(now(), null);
  assert.equal(await writeIf(path, odd, null), true);
  assert.equal(now(), odd);
  assert.equal(await writeIf(path, "2\n", odd), true);
  writeFileSync(path, "");
  assert.equal(await writeIf(path, "3\n", null), false, "an empty file is there");
  assert.equal(now(), "");
});

test("writeIf that does not get the lock in 3 seconds writes nothing, and ends before its caller gives up", async (t) => {
  const { dir, path, now } = realFiles(t);
  writeFileSync(path, "1\n");
  const lock = await holdLock(dir);
  const start = Date.now();
  await assert.rejects(writeIf(path, "2\n", "1\n"), /the lock was not free for 3 seconds/);
  assert.ok(Date.now() - start >= 2900 && Date.now() - start < CALL_MS, `${Date.now() - start} ms`);
  await lock.kill();
  assert.equal(now(), "1\n");
  assert.deepEqual(readdirSync(dir).sort(), ["seen.json", "seen.lock"]);
  assert.ok(callsOf("exec").at(-1)[2].timeout < CALL_MS);
});

test("writeIf gets the lock when the process that holds it is killed", async (t) => {
  const { dir, path, now } = realFiles(t);
  writeFileSync(path, "1\n");
  const lock = await holdLock(dir);
  const write = writeIf(path, "2\n", "1\n");
  await new Promise((ok) => setTimeout(ok, 300));
  assert.equal(now(), "1\n", "it waits");
  await lock.kill();
  assert.equal(await write, true);
  assert.equal(now(), "2\n");
});

test("writeIf throws when the folder refuses the write, and the file stays the same", async (t) => {
  const { dir, path, now } = realFiles(t);
  writeFileSync(path, "1\n");
  writeFileSync(`${dir}/seen.lock`, "");
  chmodSync(dir, 0o500);
  try {
    await assert.rejects(writeIf(path, "2\n", "1\n"), /the temporary file did not open/);
  } finally {
    chmodSync(dir, 0o700);
  }
  assert.equal(now(), "1\n");
});

test("writeIf takes only exit code 0 with the exact word as a result", async (t) => {
  reset();
  t.after(reset);
  const says = (out) => { host.exec = async (bin) => (bin.endsWith("perl") ? { code: 0, stdout: "", stderr: "", ...out } : { code: 0, stdout: "", stderr: "" }); };
  const write = () => writeIf("/tmp/af-data/pilot/shop/seen.json", "2\n", "1\n");
  for (const out of [{}, { stdout: "written\n" }, { stdout: "error" }, { stdout: "writtenconflict" }, { code: 1, stdout: "written" }, { code: null, stdout: "written" }, { code: 1, stdout: "conflict" }]) {
    says(out);
    await assert.rejects(write(), /the write gave no result/, JSON.stringify(out));
  }
  says({ stdout: "written" });
  assert.equal(await write(), true);
  says({ stdout: "conflict" });
  assert.equal(await write(), false);
  host.exec = async () => { throw new Error("timed out"); };
  await assert.rejects(write(), /timed out/);
});

test("writeOver writes only over the text its caller read, and tells a write error from a change", async () => {
  reset();
  const { files, dirs } = fakeFiles({ "/tmp/af-data/workflows/api.json": "old" });
  const path = "/tmp/af-data/workflows/api.json", write = host.writeTextFile;
  assert.deepEqual(await writeOver(path, "new", "old"), { wrote: true, now: "new" });
  assert.deepEqual(await writeOver(path, "mine", "old"), { wrote: false, now: "new" }, "another text");
  assert.deepEqual(await writeOver(path, "mine", null), { wrote: false, now: "new" }, "a new file where there is one");
  assert.deepEqual(await writeOver(path, "new", "old"), { wrote: true, now: "new" }, "the text it wants is there already");
  files.delete(path);
  assert.deepEqual(await writeOver(path, "mine", "new"), { wrote: false, now: null }, "a deleted file is not made again");
  assert.equal(files.has(path), false);
  dirs.delete("/tmp/af-data/workflows");
  assert.deepEqual(await writeOver(path, "mine", null), { wrote: true, now: "mine" }, "the folder is made again for a new file");
  let writes = 0;
  host.writeTextFile = async () => { writes += 1; throw new Error("disk full"); };
  await assert.rejects(writeOver(path, "next", "mine"), /disk full/);
  assert.deepEqual([writes, files.get(path)], [1, "mine"], "one try, with no fresh text");
  host.writeTextFile = write;
  reset();
});
