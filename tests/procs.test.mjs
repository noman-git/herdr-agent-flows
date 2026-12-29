import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { callsOf, host, reset } from "herdr";
import { ageText, forgetProcs, parseCwds, parsePs, parseTop, readProcesses, runTerminals, shortCommand, sizeText, treeOf } from "../mods/agent-flows/procs.js";

const fixture = (name) => readFileSync(new URL(`./fixtures/procs/${name}`, import.meta.url), "utf8");
const pids = (list) => list.map((p) => p.pid);

/** Herdr with the fixture ps and lsof, uid 501, and terminals t2 (pid 600) and t7 (af-14-planner, pid 700). */
function machine() {
  reset();
  forgetProcs();
  host.exec = async (bin) => ({ code: 0, stdout: bin === "/bin/ps" ? fixture("ps.txt") : bin === "/usr/bin/id" ? "501\n" : bin === "/usr/sbin/lsof" ? fixture("lsof.txt") : "", stderr: "" });
  host.hc = async (args) => {
    const pid = { t2: 600, t7: 700 }[args[2]];
    return args[0] === "get" && pid ? { code: 0, stdout: JSON.stringify({ address: args[2], pid }), stderr: "" } : { code: 1, stdout: "", stderr: "not found" };
  };
  host.terminals = () => [{ address: "t2", name: "#14 Builder", state: "live" }, { address: "t7", name: "af-14-planner", state: "live" }, { address: "t9", name: "notes", state: "live" }];
}

const runs = () => [
  { id: "14", number: 14, name: "Full feature", status: "done", where: "worktree", worktree: "/tmp/wt-14", nodes: { planner: { terminal: null }, builder: { terminal: "t2" }, verifier: { terminal: "t41", ended: 5 } }, flow: { nodes: [{ id: "planner", kind: "agent", template: "planner" }, { id: "builder", kind: "agent", template: "builder", title: "My Builder" }, { id: "verifier", kind: "agent", template: "verifier" }] } },
  { id: "15", number: 15, name: "Quick fix", status: "running", where: "folder", worktree: "/w/acme-web", nodes: { builder: { terminal: null } }, flow: { nodes: [{ id: "builder", kind: "agent", template: "builder" }] } },
];

test("ps lines become processes with their memory in bytes and their start time", () => {
  const procs = parsePs(fixture("ps.txt"));
  assert.equal(procs.length, 18);
  const tsc = procs.find((p) => p.pid === 603);
  assert.deepEqual({ ...tsc, start: undefined }, { pid: 603, ppid: 602, pgid: 602, uid: 501, tty: "ttys010", rss: 4194304 * 1024, start: undefined, command: "node /tmp/wt-14/node_modules/vue-tsc/bin/vue-tsc.js --noEmit --incremental" });
  assert.equal(tsc.start, new Date(2026, 11, 21, 10, 5, 1).getTime());
  assert.equal(procs.find((p) => p.pid === 615).start, new Date(2026, 11, 1, 9, 30, 0).getTime(), "a day with one digit");
  assert.equal(procs.find((p) => p.pid === 500).command.startsWith("/Applications/Herdr Core.app/"), true, "a command with spaces");
});

test("a terminal's tree goes only down, and takes the processes its shell left on its tty after it started", () => {
  const procs = parsePs(fixture("ps.txt"));
  const tree = treeOf(procs, 600);
  assert.deepEqual(pids(tree), [600, 601, 602, 603, 610]);
  assert.deepEqual(tree.map((p) => p.depth), [0, 1, 2, 3, 1]);
  assert.ok(!pids(tree).includes(500), "never herdr-core above it");
  assert.ok(!pids(tree).includes(615), "a process on the same tty from before the terminal is not its");
  assert.deepEqual(treeOf(procs, 1), [], "never from pid 1");
  assert.deepEqual(treeOf(procs, 4242), [], "a pid that is gone has no tree");
});

test("lsof's cwd lines give each process's folder", () => {
  assert.deepEqual([...parseCwds(fixture("lsof.txt"))], [[615, "/home/me"], [800, "/private/tmp/wt-14/api"], [810, "/home/me/elsewhere"], [860, "/w/acme-web"]]);
});

test("a run's terminals are its nodes' own terminals, their tabs' terminals and their chat terminals", () => {
  const run = { number: 14, nodes: { planner: { terminal: null, tab: "#14 Planner" }, builder: { terminal: "t2" } } };
  const live = [{ address: "t2", name: "#14 Builder" }, { address: "t5", name: "#14 Planner" }, { address: "t7", name: "af-14-planner" }, { address: "t8", name: "af-14-builder" }];
  const space = { tabs: [{ id: "tab-1", name: "#14 Planner" }] };
  const panes = [{ tab: "tab-1", terminal: "t5" }];
  assert.deepEqual(runTerminals(run, { live, space, panes }), [
    { node: "planner", kind: "own", address: "t5" },
    { node: "planner", kind: "chat", address: "t7" },
    { node: "builder", kind: "own", address: "t2" },
    { node: "builder", kind: "chat", address: "t8" },
  ]);
});

test("the processes of each run: its terminals' trees, its orphans in its worktree, its total and its marks", async () => {
  machine();
  const got = await readProcesses(runs());
  assert.equal(got.length, 1, "run 15 has no terminal, and a folder run gets no orphans");
  const [r] = got;
  assert.deepEqual(r.groups.map((g) => [g.node, g.title, g.kind, g.address, pids(g.procs)]), [
    ["planner", "Planner", "chat", "t7", [700, 701]],
    ["builder", "My Builder", "own", "t2", [600, 601, 602, 603, 610]],
  ]);
  assert.deepEqual(pids(r.orphans), [800, 801], "node server.js in the worktree, with its child");
  assert.equal(r.orphans[0].cwd, "/tmp/wt-14/api");
  assert.deepEqual(r.marks, ["done"], "t41 ended, as the runner ended it");
  const gone = runs();
  gone[0].nodes.verifier = { terminal: "t40" };
  assert.deepEqual((await readProcesses(gone))[0].marks, ["done", "terminal gone"], "t40 is not live and the runner did not end it");
  const kb = [3000, 180000, 3568, 276576, 60000, 4194304, 1216, 900000, 50000].reduce((a, b) => a + b, 0);
  assert.equal(r.total, kb * 1024);
  const lsof = callsOf("exec").find((c) => c[0] === "/usr/sbin/lsof");
  assert.deepEqual(lsof[1], ["-a", "-d", "cwd", "-Fpn", "-p", "615,800,810,860"], "only processes with ppid 1 that are mine, not an app's, and whose tty no terminal holds");
  reset();
});

test("a terminal costs one hc get while its process lives, and another once its pid is a new process", async () => {
  machine();
  await readProcesses(runs());
  await readProcesses(runs());
  assert.equal(callsOf("hc").filter((c) => c[0][0] === "get").length, 2, "t2 and t7 once each");
  const ps = fixture("ps.txt").replace("  600   500   600   501 ttys010    3568 Mon Dec 21 10:00:00 2026", "  600   500   600   501 ttys010    3568 Mon Dec 21 12:00:00 2026");
  host.exec = async (bin) => ({ code: 0, stdout: bin === "/bin/ps" ? ps : bin === "/usr/sbin/lsof" ? "" : "501\n", stderr: "" });
  await readProcesses(runs());
  assert.equal(callsOf("hc").filter((c) => c[0][0] === "get").length, 3, "t2 again");
  reset();
});

test("rows show memory, age and a short command", () => {
  assert.equal(sizeText(4.2 * 1073741824), "4.2 GB");
  assert.equal(sizeText(840 * 1048576), "840 MB");
  assert.equal(sizeText(1216 * 1024), "1 MB");
  assert.equal(sizeText(300 * 1024), "300 KB");
  assert.equal(ageText(13000), "13 s");
  assert.equal(ageText(4 * 60000 + 5000), "4 min");
  assert.equal(ageText(2 * 3600000), "2 h");
  assert.equal(ageText(3 * 86400000), "3 d");
  assert.equal(shortCommand("node /tmp/wt-14/node_modules/vue-tsc/bin/vue-tsc.js --noEmit --incremental"), "node vue-tsc.js --noEmit --incremental");
  assert.equal(shortCommand("/bin/zsh -l"), "zsh -l");
  assert.equal(shortCommand("x".repeat(80)).length, 60);
});

test("top's MEM column gives each process's memory with the compressor's pages, and the rows use it", async () => {
  const mem = parseTop(fixture("top.txt"));
  assert.equal(mem.get(603), 4096 * 1048576);
  assert.equal(mem.get(801), 48 * 1048576, "a trailing + is no part of the number");
  assert.equal(mem.get(600), 3456 * 1024);
  assert.equal(mem.size, 5, "the header lines are not processes");
  machine();
  const exec = host.exec;
  host.exec = async (bin, args, o) => (bin === "/usr/bin/top" ? { code: 0, stdout: fixture("top.txt"), stderr: "" } : exec(bin, args, o));
  const [r] = await readProcesses(runs());
  const builder = r.groups.find((g) => g.node === "builder").procs;
  assert.equal(builder.find((p) => p.pid === 603).mem, 4096 * 1048576);
  assert.equal(builder.find((p) => p.pid === 601).mem, 276576 * 1024, "a pid that top does not list keeps its RSS");
  assert.equal(r.orphans.find((p) => p.pid === 800).mem, 1038 * 1048576);
  const all = [...r.groups.flatMap((g) => g.procs), ...r.orphans];
  assert.equal(r.total, all.reduce((n, p) => n + p.mem, 0));
  reset();
});

test("a chat terminal shows also when its process is not found, and counts as parked while nothing shows it", async () => {
  const { chatClosed, chatOpened } = await import("../mods/agent-flows/chat.js");
  machine();
  const hc = host.hc;
  host.hc = async (args) => (args[2] === "t2" ? hc(args) : { code: 1, stdout: "", stderr: "not found" });
  const planner = async (opts) => (await readProcesses(runs(), opts))[0].groups.find((g) => g.node === "planner");
  assert.deepEqual(await planner(), { node: "planner", kind: "chat", address: "t7", title: "Planner", parked: true, procs: [] });
  chatOpened("o1", "t7", "14:planner");
  assert.equal((await planner()).parked, false, "a dialog shows it");
  chatClosed("o1");
  assert.equal((await planner({ panes: [{ pane: "p1", tab: "x", terminal: "t7" }] })).parked, false, "a pane shows it");
  host.focused = () => ({ terminal: "t7", shown: null });
  assert.equal((await planner()).parked, false, "it is in front");
  host.focused = () => null;
  const only = [{ ...runs()[1], nodes: { builder: { terminal: null } } }];
  host.terminals = () => [{ address: "t7", name: "af-15-builder", state: "live" }];
  assert.equal((await readProcesses(only))[0].groups.length, 1, "a run with only that terminal gets a section");
  forgetProcs();
  host.hc = async () => ({ code: 1, stdout: "", stderr: "" });
  host.terminals = () => [{ address: "t2", name: "#14 Builder", state: "live" }];
  assert.ok(!(await readProcesses(runs()))[0].groups.some((g) => g.kind === "own"), "an own terminal with no process shows no row");
  reset();
});
