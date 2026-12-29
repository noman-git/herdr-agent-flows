import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callsOf, host, reset } from "herdr";
import { adoptersOf, findOrphans, forgetProcs, parsePs, readMem, readPs, treeOf } from "../mods/agent-flows/procs.js";
import { transcriptsGrowth } from "../mods/agent-flows/session.js";
import { chordOf } from "../mods/agent-flows/platform.js";

const onLinux = { skip: process.platform !== "linux" && "needs Linux" };
const real = (bin, args, { timeout } = {}) => new Promise((ok) => {
  execFile(bin, args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (e, stdout, stderr) => ok({ code: e ? (typeof e.code === "number" ? e.code : null) : 0, stdout, stderr }));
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
  host.exec = async (bin, args) => ({ code: 0, stderr: "", stdout: bin === "/usr/bin/id" ? "1000\n" : args.slice(3).map((p) => `p${p}\nn${p === "820" ? "/w/wt-14-other" : "/w/wt-14/api"}\n`).join("") });
  const got = await findOrphans(parsePs(PS), [{ id: "14", where: "worktree", worktree: "/w/wt-14" }], new Set([600, 601, 610]));
  const asked = callsOf("exec").find((c) => c[0] === "/bin/sh")[1].slice(3);
  assert.ok(!asked.some((p) => ["50", "51", "60", "61", "810", "830"].includes(p)), asked.join());
  assert.ok(!pids(got.get("14")).some((p) => [60, 61, 810, 820, 830].includes(p)));
  assert.ok(pids(got.get("14")).includes(800) && pids(got.get("14")).includes(801));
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

test("a real process that its parent left is an orphan of the run whose worktree it is in", onLinux, async () => {
  machine();
  host.exec = real;
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "af orphan-"))), wt = join(dir, "wt"), other = join(dir, "wt-2");
  mkdirSync(wt);
  mkdirSync(other);
  const left = (cwd) => new Promise((ok) => {
    const p = spawn("/bin/sh", ["-c", "setsid sleep 30 >/dev/null 2>&1 & echo $!"], { cwd });
    let out = "";
    p.stdout.on("data", (d) => { out += d; });
    p.on("close", () => ok(Number(out)));
  });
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
