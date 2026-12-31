import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callsOf, host, reset } from "herdr";
import { adoptersOf, findOrphans, forgetProcs, parsePs, readMem, readPs, treeOf } from "../mods/agent-flows/procs.js";
import { PilotSession, scanBackgroundGrowth, transcriptsGrowth } from "../mods/agent-flows/session.js";
import { chordOf } from "../mods/agent-flows/platform.js";
import { adapterOf } from "../mods/agent-flows/runtimes.js";

const onLinux = { skip: process.platform !== "linux" && "needs Linux" };
const real = (bin, args, { timeout, cwd } = {}) => new Promise((ok) => {
  execFile(bin, args, { timeout, cwd, maxBuffer: 64 * 1024 * 1024 }, (e, stdout, stderr) => ok({ code: e ? (typeof e.code === "number" ? e.code : null) : 0, stdout, stderr }));
});
function machine(platform = "linux") {
  reset();
  forgetProcs();
  host.window = () => ({ platform });
}

const row = (pid, ppid, tty, command, { at = "10:00:00", uid = 1000 } = {}) => `${pid} ${ppid} ${pid} ${uid} ${tty} 1000 Mon Dec 28 ${at} 2026 ${command}`;
/** Herdr's core and its terminal t2 (pid 600) on Linux, with what earlier and later programs left. */
const PS = [
  row(1, 0, "?", "/usr/lib/systemd/systemd --system splash", { uid: 0 }),
  row(50, 1, "?", "/usr/lib/systemd/systemd --user"),
  row(51, 50, "?", "(sd-pam)"),
  row(52, 50, "?", "/usr/bin/pipewire"),
  row(60, 50, "?", "/home/me/.local/bin/herdr-core serve"),
  row(61, 50, "?", "/home/me/.local/bin/herdr-core hold --socket /run/x.sock"),
  row(600, 61, "pts/0", "bash"),
  row(601, 600, "pts/0", "claude", { at: "10:01:00" }),
  row(610, 50, "pts/0", "node watch.js", { at: "10:02:00" }),
  row(800, 50, "?", "node server.js", { at: "10:03:00" }),
  row(801, 800, "?", "esbuild --service", { at: "10:03:01" }),
  row(810, 50, "?", "/opt/google/chrome/chrome", { at: "10:04:00" }),
  row(820, 50, "?", "python3 -m http.server", { at: "10:04:00" }),
  row(830, 50, "?", "node other.js", { at: "10:04:00", uid: 1001 }),
].join("\n");
const pids = (list) => list.map((p) => p.pid);

test("systemd --user takes processes as pid 1 does, and no other program does", () => {
  assert.deepEqual([...adoptersOf(parsePs(PS))], [1, 50]);
  assert.deepEqual([...adoptersOf(parsePs(row(70, 1, "?", "node run.js --user systemd")))], [1]);
});

test("a terminal's tree has what its shell left on its tty, and never a process with no tty", () => {
  const procs = parsePs(PS);
  assert.deepEqual(pids(treeOf(procs, 600)), [600, 601, 610]);
  assert.deepEqual(pids(treeOf(procs, 800)), [800, 801], "a root with no tty takes no other process with no tty");
  assert.deepEqual(treeOf(procs, 50), [], "never from systemd --user");
});

test("a run's orphans on Linux: only the person's own programs in its worktree, never Herdr's core or an app", async () => {
  machine();
  // The core was started in the worktree, so its folder is there too.
  host.exec = async (bin, args) => ({ code: 0, stderr: "", stdout: bin === "/usr/bin/id" ? "1000\n" : args.slice(3).map((p) => `${p}\0${p === "820" ? "/w/wt-14-other" : "/w/wt-14/api"}\0`).join("") });
  const got = await findOrphans(parsePs(PS), [{ id: "14", where: "worktree", worktree: "/w/wt-14" }], new Set([600, 601, 610]));
  const asked = callsOf("exec").find((c) => c[0] === "/bin/sh")[1].slice(3);
  assert.ok(!asked.some((p) => ["50", "51", "60", "61", "810", "830"].includes(p)), asked.join());
  assert.ok(!pids(got.get("14")).some((p) => [60, 61, 810, 820, 830].includes(p)));
  assert.ok(pids(got.get("14")).includes(800) && pids(got.get("14")).includes(801));
  reset();
});

test("Herdr's own programs are never a run's orphans on Linux, also from a path with spaces", async () => {
  machine();
  const herdr = ["/home/my user/bin/herdr-core serve", "/home/my user/bin/herdr-core hold --socket /run/x.sock", "/home/my user/bin/hc events", "/home/my user/My Apps/herdr-app", "herdr-core serve", "/home/me/.local/bin/herdr-app"];
  const other = ["node server.js", "/home/my user/bin/herdr-core-notes serve"];
  const ps = [row(50, 1, "?", "/usr/lib/systemd/systemd --user"), ...[...herdr, ...other].map((c, i) => row(900 + i, 50, "?", c)), row(950, 901, "pts/1", "bash")].join("\n");
  host.exec = async (bin, args) => ({ code: 0, stderr: "", stdout: bin === "/usr/bin/id" ? "1000\n" : args.slice(3).map((p) => `${p}\0/w/wt-14\0`).join("") });
  const got = await findOrphans(parsePs(ps), [{ id: "14", where: "worktree", worktree: "/w/wt-14" }]);
  assert.deepEqual(got.get("14").map((p) => p.command), other);
  reset();
});

test("a folder with newlines in its name gives no other process a folder", async () => {
  machine();
  const cwds = { 800: "/home/me/work", 810: "/w/x\np800\nn/w/wt-14", 820: "/w/wt-14\n", 840: "/w/wt-14/a\nb" };
  const ps = [row(50, 1, "?", "/usr/lib/systemd/systemd --user"), ...Object.keys(cwds).map((p) => row(p, 50, "?", `node ${p}.js`))].join("\n");
  host.exec = async (bin, args) => ({ code: 0, stderr: "", stdout: bin === "/usr/bin/id" ? "1000\n" : args.slice(3).map((p) => `${p}\0${cwds[p]}\0`).join("") });
  const got = await findOrphans(parsePs(ps), [{ id: "14", where: "worktree", worktree: "/w/wt-14" }]);
  assert.deepEqual(got.get("14").map((p) => [p.pid, p.cwd]), [[840, "/w/wt-14/a\nb"]]);
  reset();
});

test("Linux reads no top", async () => {
  machine();
  assert.equal((await readMem()).size, 0);
  assert.equal(callsOf("exec").length, 0);
  reset();
});

test("ctrl is cmd in the editor's chords on Linux only, and its own ctrl chords stay", () => {
  machine();
  assert.deepEqual(["ctrl-z", "ctrl-shift-z", "ctrl-k", "ctrl-a", "ctrl-enter", "cmd-z", "ctrl-d", "ctrl-g", "z"].map(chordOf), ["cmd-z", "cmd-shift-z", "cmd-k", "cmd-a", "cmd-enter", "cmd-z", "ctrl-d", "ctrl-g", "z"]);
  machine("macos");
  assert.equal(chordOf("ctrl-z"), "ctrl-z");
  reset();
});

test("the growth of a transcript is read with this machine's stat", async () => {
  machine();
  host.exec = real;
  const dir = mkdtempSync(join(tmpdir(), "af-growth-")), path = join(dir, "s 1.jsonl");
  try {
    writeFileSync(path, "one\n");
    appendFileSync(path, "twé\n");
    assert.deepEqual(await transcriptsGrowth([{ path, from: 4 }, { path: `${path}.none`, from: 0 }, { path, from: 9 }]), [{ size: 9, text: "twé\n" }, null, { size: 9, text: "" }]);
  } finally {
    reset();
    rmSync(dir, { recursive: true });
  }
});

test("files named as stat's formats in the working folder, and a path that starts with a dash, change no read", async () => {
  machine(process.platform === "linux" ? "linux" : "macos");
  const dir = mkdtempSync(join(tmpdir(), "af-stat-")), path = join(dir, "s.jsonl"), line = '{"type":"user"}\n', time = 1790000000;
  host.exec = (bin, args, opts) => real(bin, args, { ...opts, cwd: dir });
  try {
    for (const name of ["%z", "%z %m", "%s", "%s %Y"]) writeFileSync(join(dir, name), "x");
    for (const p of [path, join(dir, "-s.jsonl")]) {
      writeFileSync(p, line);
      utimesSync(p, time, time);
    }
    const size = line.length, none = { size, text: "" };
    assert.deepEqual(await transcriptsGrowth([{ path, from: 0 }, { path, from: size }, { path: "-s.jsonl", from: size }]), [{ size, text: line }, none, none]);
    for (const p of [path, "-s.jsonl"]) {
      const got = await scanBackgroundGrowth({ path: p }, adapterOf("claude").backgroundLines);
      assert.deepEqual([got?.size, got?.to, got?.grewAt], [size, size, time * 1000], p);
    }
    const s = new PilotSession({ dataDir: dir, modDir: "/m", canvas: "acme" });
    s.transcript = async () => path;
    assert.deepEqual(await s.transcriptTail(), { path, text: line, size });
    assert.deepEqual(callsOf("exec").find((c) => c[0] === "/usr/bin/stat")[1].slice(-2), ["--", path]);
  } finally {
    reset();
    rmSync(dir, { recursive: true });
  }
});

/** A real process in `cwd` whose parent ended; its pid. */
const left = (cwd) => new Promise((ok) => {
  const p = spawn("/bin/sh", ["-c", "setsid sleep 30 >/dev/null 2>&1 & echo $!"], { cwd });
  let out = "";
  p.stdout.on("data", (d) => { out += d; });
  p.on("close", () => ok(Number(out)));
});

test("a real process in a folder with newlines in its name gives no other process that folder", onLinux, async () => {
  machine();
  host.exec = real;
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "af-newline-"))), wt = join(dir, "wt"), other = join(dir, "other"), mine = [];
  try {
    for (const d of [wt, other, `${wt}\n`]) mkdirSync(d);
    mine.push(await left(other));
    const trap = `${dir}/x\np${mine[0]}\nn${wt}`;
    mkdirSync(trap, { recursive: true });
    mine.push(await left(trap), await left(`${wt}\n`), await left(wt));
    const got = await findOrphans(await readPs(), [{ id: "1", where: "worktree", worktree: wt }]);
    assert.deepEqual(pids(got.get("1") ?? []), [mine[3]]);
  } finally {
    for (const pid of mine) try { process.kill(pid); } catch { /* ended */ }
    reset();
    rmSync(dir, { recursive: true });
  }
});

test("a real process that its parent left is an orphan of the run whose worktree it is in", onLinux, async () => {
  machine();
  host.exec = real;
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "af orphan-"))), wt = join(dir, "wt"), other = join(dir, "wt-2");
  mkdirSync(wt);
  mkdirSync(other);
  const mine = [];
  try {
    mine.push(await left(wt), await left(other));
    const got = await findOrphans(await readPs(), [{ id: "1", where: "worktree", worktree: wt }]);
    assert.deepEqual(pids(got.get("1") ?? []), [mine[0]]);
    assert.equal(got.get("1")[0].cwd, wt);
  } finally {
    for (const pid of mine) try { process.kill(pid); } catch { /* ended */ }
    reset();
    rmSync(dir, { recursive: true });
  }
});
