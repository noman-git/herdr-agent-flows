// The processes of each run's agents, for the Processes view and for the end of a terminal's tree. One ps reads every
// process; each run's terminals give the roots, and the trees go only down from them, never up. A process that its
// parent left (ppid 1) belongs to a terminal while it is on that terminal's tty and started after the terminal's own
// process, as `nohup … &` leaves it. Orphans are the person's other processes with ppid 1 whose folder (one lsof for
// all of them) is in a worktree run's worktree and whose tty no terminal uses now.
// On Linux the person's `systemd --user` takes such a process in place of pid 1 (adoptersOf), /proc gives the folders,
// and ps's RSS is the memory.

import { exec, focused, hc, terminals } from "herdr";
import { chatName, inChat } from "./chat.js";
import { titleOf } from "./templates.js";
import { isLinux } from "./platform.js";
import { plain } from "./queue.js";
import { addressOf } from "./run.js";

export const PS_ARGS = ["-axo", "pid=,ppid=,pgid=,uid=,tty=,rss=,lstart=,command="];

/** Programs of macOS and of apps: never a run's orphan, and not worth an lsof. */
const SYSTEM = /\.app\/Contents\/|^\/System\/|^\/usr\/libexec\/|^\/usr\/sbin\/|^\/sbin\/|\/Library\//;
/**
 * The same for Linux: the desktop's own programs, apps outside /usr/bin, and Herdr with the core that holds every
 * terminal, whose folder can be a worktree when it was started from there. The path of Herdr can have spaces, so any
 * command line with one of its names after a slash counts as Herdr.
 */
const SYSTEM_LINUX = /^\/(?:opt|snap|sbin|usr\/(?:lib|libexec|sbin|share))\/|^\(sd-pam\)|^(?:.*\/)?(?:hc|herdr-core|herdr-app)(?:\s|$)/;
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+\w{3}\s+(\w{3})\s+(\d+)\s+(\d+):(\d+):(\d+)\s+(\d{4})\s+(.*)$/;

/**
 * The processes in the text of `ps` with PS_ARGS: `{pid, ppid, pgid, uid, tty, rss, start, command}`, with `rss` in
 * bytes and `start` the local start time in ms (ps gives whole seconds).
 */
export function parsePs(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    const m = LINE.exec(line);
    if (!m || !(m[7] in MONTHS)) continue;
    const [pid, ppid, pgid, uid] = [m[1], m[2], m[3], m[4]].map(Number);
    const start = new Date(Number(m[12]), MONTHS[m[7]], Number(m[8]), Number(m[9]), Number(m[10]), Number(m[11])).getTime();
    out.push({ pid, ppid, pgid, uid, tty: m[5], rss: Number(m[6]) * 1024, start, command: m[13].trim() });
  }
  return out;
}

export const TOP_ARGS = ["-l", "1", "-s", "0", "-stats", "pid,mem"];
const UNITS = { B: 1, K: 1024, M: 1048576, G: 1073741824, T: 1099511627776 };

/**
 * Each process's memory in bytes from the text of `top` with TOP_ARGS, by pid: macOS's footprint, which counts the
 * pages the memory compressor holds. ps's RSS leaves those out, so an idle process that holds 1 GB can show 19 MB.
 */
export function parseTop(text) {
  const out = new Map();
  let table = false;
  for (const line of String(text ?? "").split("\n")) {
    if (/^PID\s+MEM/.test(line)) {
      table = true;
      continue;
    }
    const m = table && /^(\d+)\s+(\d+(?:\.\d+)?)([BKMGT])?[+-]?\s*$/.exec(line);
    if (m) out.set(Number(m[1]), Math.round(Number(m[2]) * UNITS[m[3] ?? "B"]));
  }
  return out;
}

/** Every process's memory from one top, by pid; empty when top fails, and on Linux, where ps's RSS serves. */
export async function readMem() {
  if (isLinux()) return new Map();
  const r = await exec("/usr/bin/top", TOP_ARGS, { timeout: 15000 }).catch(() => null);
  return r?.code === 0 ? parseTop(r.stdout) : new Map();
}

/** Each process's folder in the text of `lsof -a -d cwd -Fpn -p <pids>`, by pid. */
export function parseCwds(text) {
  const out = new Map();
  let pid = null;
  for (const line of String(text ?? "").split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid) out.set(pid, line.slice(1));
  }
  return out;
}

/** Whether a process holds a real tty: ps shows "??" for none, and "?" on Linux. */
const hasTty = (p) => Boolean(p.tty) && !["?", "??", "-"].includes(p.tty);

/**
 * The pids that take a process whose parent ended: pid 1, and on Linux each `systemd --user`, which asks for them as a
 * subreaper.
 */
export function adoptersOf(procs) {
  return new Set([1, ...procs.filter((p) => p.ppid === 1 && /^(?:\S*\/)?systemd\s(?:.*\s)?--user(?:\s|$)/.test(p.command)).map((p) => p.pid)]);
}

/**
 * The tree under process `root`, the root first, each with its `depth`: its children and their children, and each
 * process that an adopter (adoptersOf) took, on the root's tty, that started after the root, with its own tree. Never a
 * process above the root, never an adopter, and nothing when the root is not in `procs`.
 */
export function treeOf(procs, root) {
  const top = procs.find((p) => p.pid === root);
  const adopters = adoptersOf(procs);
  if (!top || root <= 1 || adopters.has(root)) return [];
  const children = new Map();
  for (const p of procs) if (p.pid > 1) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p]);
  const out = [], seen = new Set();
  const walk = (p, depth) => {
    if (seen.has(p.pid)) return;
    seen.add(p.pid);
    out.push({ ...p, depth });
    for (const c of children.get(p.pid) ?? []) walk(c, depth + 1);
  };
  walk(top, 0);
  if (hasTty(top)) for (const p of procs) if (adopters.has(p.ppid) && !adopters.has(p.pid) && p.tty === top.tty && p.start >= top.start) walk(p, 1);
  return out;
}

/**
 * The live terminals of a run, by node: its own terminal (addressOf in run.js, else the terminal of its tab in the run's
 * space, for an agent the runner has not seen yet) and its chat terminal af-<run>-<node>. `{node, kind, address}`.
 */
export function runTerminals(run, { live, space, panes }) {
  const out = [];
  for (const [id, node] of Object.entries(run.nodes ?? {})) {
    const tab = node.tab && space?.tabs?.find((t) => t.name === node.tab);
    const shown = tab ? panes.find((p) => p.tab === tab.id && p.terminal)?.terminal : null;
    const own = [...new Set([addressOf(node), shown].filter(Boolean))].map((a) => live.find((t) => t.address === a)).filter(Boolean);
    for (const t of own) out.push({ node: id, kind: "own", address: t.address });
    const chat = live.find((t) => t.name === chatName(run, id) && !own.includes(t));
    if (chat) out.push({ node: id, kind: "chat", address: chat.address });
  }
  return out;
}

/**
 * Whether a chat terminal `t` ({address, name}) is parked: no chat dialog shows it or is about to, no pane shows it, and
 * it is not in front.
 */
export function isParked(t, panes = []) {
  const front = focused();
  return !inChat(t) && !panes.some((p) => p.terminal === t.address) && front?.terminal !== t.address && front?.shown !== t.address;
}

/** Where a terminal's own process was, by address: `{pid, start}`, so a terminal costs one hc get while it lives. */
const roots = new Map();
let myUid = null;

/** Forgets the terminals' pids and the person's uid, for tests. */
export function forgetProcs() {
  roots.clear();
  myUid = null;
}

/** The pid of a terminal's own process, from hc get, checked against `procs`; null when hc does not know it. */
export async function terminalPid(address, procs) {
  const known = roots.get(address);
  if (known && procs.some((p) => p.pid === known.pid && p.start === known.start)) return known.pid;
  roots.delete(address);
  const r = await hc(["get", "--json", address]);
  if (r.code !== 0) return null;
  let pid = null;
  try {
    pid = JSON.parse(r.stdout || "null")?.pid ?? null;
  } catch {
    return null;
  }
  const p = procs.find((x) => x.pid === pid);
  if (!p || pid <= 1) return null;
  roots.set(address, { pid, start: p.start });
  return pid;
}

/** Every process now, from one ps. */
export async function readPs() {
  const r = await exec("/bin/ps", PS_ARGS, { timeout: 15000 });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "ps failed");
  return parsePs(r.stdout);
}

async function uid() {
  if (myUid === null) {
    const r = await exec("/usr/bin/id", ["-u"], { timeout: 5000 });
    const n = Number(r.stdout.trim());
    if (r.code === 0 && Number.isInteger(n)) myUid = n;
  }
  return myUid;
}

const real = (path) => String(path ?? "").replace(/^\/private(?=\/)/, "").replace(/\/+$/, "");
const inside = (path, folder) => Boolean(folder) && (path === folder || path.startsWith(`${folder}/`));

/**
 * Prints each pid and its folder from /proc, as Linux may have no lsof, each with a NUL after it: a folder's name can
 * have newlines, also at its end, which $(...) alone would drop.
 */
const PROC_CWDS = 'for p; do d=$(/usr/bin/readlink -n "/proc/$p/cwd" 2>/dev/null && printf /) || continue; d=${d%/}; printf "%s\\0%s\\0" "$p" "${d% (deleted)}"; done; true';

/** Each process's folder in the text of PROC_CWDS, by pid. */
function parseProcCwds(text) {
  const out = new Map(), parts = String(text ?? "").split("\0");
  for (let i = 0; i + 1 < parts.length; i += 2) out.set(Number(parts[i]), parts[i + 1]);
  return out;
}

/** The folder of each of `pids`, by pid; a process that ended has none. */
async function readCwds(pids) {
  if (isLinux()) return parseProcCwds((await exec("/bin/sh", ["-c", PROC_CWDS, "sh", ...pids.map(String)], { timeout: 15000 })).stdout);
  return parseCwds((await exec("/usr/sbin/lsof", ["-a", "-d", "cwd", "-Fpn", "-p", pids.join(",")], { timeout: 15000 })).stdout);
}

/**
 * The person's processes that an adopter took (ppid 1, or `systemd --user` on Linux) whose folder is in the worktree of one of `runs` (worktree runs only), with
 * their trees, by run id. A process on a tty that another process with a living parent uses, started before it, is a
 * terminal's, not an orphan. `taken` holds the pids of the terminals' trees.
 */
export async function findOrphans(procs, runs, taken = new Set()) {
  const me = await uid();
  const folders = runs.filter((r) => r.where !== "folder" && r.worktree).map((r) => ({ id: r.id, folder: real(r.worktree) }));
  if (me === null || !folders.length) return new Map();
  const adopters = adoptersOf(procs), system = isLinux() ? SYSTEM_LINUX : SYSTEM;
  const held = (p) => hasTty(p) && procs.some((q) => !adopters.has(q.ppid) && q.tty === p.tty && q.start <= p.start);
  const candidates = procs.filter((p) => adopters.has(p.ppid) && !adopters.has(p.pid) && p.uid === me && !taken.has(p.pid) && !system.test(p.command) && !held(p));
  if (!candidates.length) return new Map();
  const cwds = await readCwds(candidates.map((p) => p.pid));
  const out = new Map();
  for (const p of candidates) {
    const cwd = cwds.has(p.pid) ? real(cwds.get(p.pid)) : null;
    const owner = cwd && folders.filter((f) => inside(cwd, f.folder)).sort((a, b) => b.folder.length - a.folder.length)[0];
    if (!owner) continue;
    const tree = treeOf(procs, p.pid).filter((x) => !taken.has(x.pid));
    for (const x of tree) taken.add(x.pid);
    out.set(owner.id, [...(out.get(owner.id) ?? []), ...tree.map((x) => (x.pid === p.pid ? { ...x, cwd } : x))]);
  }
  return out;
}

/**
 * The processes of `runs`: for each run with any, `{id, number, name, status, where, worktree, marks, total, groups,
 * orphans}`. `groups` are its terminals' trees, `{node, title, kind, address, parked, procs}`: `parked` is true for a
 * chat terminal that nothing shows (isParked), and a chat terminal whose process is not found is there with no `procs`.
 * `orphans` are what findOrphans gives it. Each process gets `mem`, its memory from top (readMem), else its RSS; `total` is the sum of them. `marks` are "done" or "stopped" for such a run, and
 * "terminal gone" when a node's terminal address names no live terminal and the runner did not end it. `spaceOf(run)` gives the run's Herdr space, `panes` Herdr's panes, and
 * `on` waits for each call (see queue.js).
 */
export async function readProcesses(runs, { spaceOf = () => null, panes = [], on = plain } = {}) {
  const procs = await on(readPs());
  const live = (terminals() ?? []).filter((t) => t.state === "live");
  const taken = new Set();
  const out = [];
  for (const run of runs) {
    const groups = [];
    for (const t of runTerminals(run, { live, space: spaceOf(run), panes })) {
      const pid = await on(terminalPid(t.address, procs));
      const tree = pid ? treeOf(procs, pid).filter((p) => !taken.has(p.pid)) : [];
      if (!tree.length && t.kind !== "chat") continue;
      for (const p of tree) taken.add(p.pid);
      const def = run.flow?.nodes?.find((d) => d.id === t.node);
      groups.push({ ...t, title: def ? titleOf(def) : t.node, parked: t.kind === "chat" && isParked(live.find((x) => x.address === t.address), panes), procs: tree });
    }
    out.push({ run, groups });
  }
  const orphans = await on(findOrphans(procs, runs, taken));
  const mem = out.some((x) => x.groups.length) || orphans.size ? await on(readMem()) : new Map();
  const withMem = (p) => ({ ...p, mem: mem.get(p.pid) ?? p.rss });
  for (const x of out) for (const g of x.groups) g.procs = g.procs.map(withMem);
  for (const [id, list] of orphans) orphans.set(id, list.map(withMem));
  return out
    .map(({ run, groups }) => {
      const left = orphans.get(run.id) ?? [];
      const all = [...groups.flatMap((g) => g.procs), ...left];
      const gone = Object.values(run.nodes ?? {}).some((n) => n.terminal && !n.ended && !live.some((t) => t.address === n.terminal));
      const marks = [...(["done", "stopped"].includes(run.status) ? [run.status] : []), ...(gone ? ["terminal gone"] : [])];
      return { id: run.id, number: run.number, name: run.name, status: run.status, where: run.where ?? "worktree", worktree: run.worktree, marks, total: all.reduce((n, p) => n + p.mem, 0), groups, orphans: left };
    })
    .filter((r) => r.groups.length || r.orphans.length);
}

/** A memory size for a row: "840 MB", "4.0 GB". */
export function sizeText(bytes) {
  const mb = bytes / 1048576;
  if (mb < 1) return `${Math.max(0, Math.round(bytes / 1024))} KB`;
  return mb < 1024 ? `${Math.round(mb)} MB` : `${(mb / 1024).toFixed(1)} GB`;
}

/** How long a process has run: "13 s", "4 min", "2 h", "3 d". */
export function ageText(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86400)} d`;
}

/** A process's command for a row: the program's name, each path argument as its last part, at most `max` characters. */
export function shortCommand(command, max = 60) {
  const words = String(command ?? "").split(/\s+/).filter(Boolean);
  const short = words.map((w, i) => (i === 0 || w.startsWith("/") ? w.slice(w.lastIndexOf("/") + 1) || w : w)).join(" ");
  return short.length > max ? `${short.slice(0, max - 1)}…` : short;
}
