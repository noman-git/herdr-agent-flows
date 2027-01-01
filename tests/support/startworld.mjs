// A runner on fake files and a fake Herdr for the tests of a node's start: tabs that open, never open or open late, the
// claim that lets one tab start the agent, calls that wait until the test lets them go, and a clock the test moves.

import { readFileSync } from "node:fs";
import { host, reset } from "herdr";
import { fakeFiles } from "./fs.mjs";
import { parse } from "../../mods/agent-flows/flow.js";
import { apply, newRun } from "../../mods/agent-flows/run.js";
import { Runner } from "../../mods/agent-flows/runner.js";

export const DATA = "/home/me/.config/herdr-app/agent-flows";
export const WT = "/home/me/wt";
const TICK_MS = 3000;
const settle = async () => { for (let i = 0; i < 25; i += 1) await new Promise((ok) => setImmediate(ok)); };

/** Whether `args` of host.exec look for a session's transcript. */
export const looksForSession = (bin, args = []) => bin.endsWith("find") && args.some((a) => String(a).includes(".claude/projects"));

export function startWorld({ runs = 1 } = {}) {
  reset();
  const realNow = Date.now;
  const clock = { t: 1_800_000_000_000 };
  Date.now = () => clock.t;
  const sleeps = new Set();
  const { files } = fakeFiles({ [`${DATA}/requests/.keep`]: "", [`${DATA}/runs/.keep`]: "", [`${WT}/.keep`]: "" });
  const tabs = [], terms = new Map(), agents = [], sent = [], shells = [], sessions = new Set();
  const w = { clock, files, tabs, terms, agents, sent, shells, sessions, modes: [], held: [], errors: [], runners: [] };
  let ids = 1, pids = 1000;

  /**
   * Starts the program of a tab as Herdr's login shell does: the claim guard runs first when the command line has it. A
   * tab that `stalls` stays in its login shell and never gets to the guard.
   */
  const launch = ({ name, argv, task }, stalls = false) => {
    const address = `t${(ids += 1)}`, tab = { id: `tab${ids}`, name, terminal: address };
    const at = argv.indexOf("agent-flows-start");
    let program = [...argv, ...(task ? [task] : [])], wins = true;
    if (stalls) wins = false;
    else if (at >= 0) {
      const [file, id, tabName] = argv.slice(at + 1, at + 4);
      wins = !files.has(file);
      if (wins) files.set(file, `${id}\n${tabName}\n`);
      program = program.slice(at + 4);
    }
    const term = { address, name: null, state: "live", argv: [...argv, task], agent: wins, status: wins ? "working" : null, created_ms: clock.t, turn: 0, pid: (pids += 1), keep: true };
    terms.set(address, term);
    tabs.push(tab);
    if (wins) agents.push({ address, argv: program, name, task });
    else shells.push(address);
    return address;
  };
  host.run = (name, args) => {
    if (name === "tab.new") {
      const mode = w.modes.shift() ?? "open";
      if (mode === "open") launch(args);
      if (mode === "stall") launch(args, true);
      if (mode === "hold") w.held.push(() => launch(args));
    }
    if (name === "tab.close") {
      const i = tabs.findIndex((t) => t.id === args.id);
      if (i >= 0) terms.delete(tabs.splice(i, 1)[0].terminal);
    }
    if (name === "terminal.park") {
      const i = tabs.findIndex((t) => t.terminal === args.terminal);
      if (i >= 0) tabs.splice(i, 1);
      if (terms.has(args.terminal)) terms.get(args.terminal).keep = false;
    }
    return null;
  };
  host.spaces = () => [{ id: "s1", name: "api", folder: "/r", tabs: [{ id: "tab1", name: "API" }, ...tabs.map(({ id, name }) => ({ id, name }))] }];
  host.panes = () => tabs.map((t) => ({ pane: `p-${t.id}`, tab: t.id, terminal: t.terminal, status: terms.get(t.terminal)?.status ?? null }));
  host.terminals = () => [...terms.values()].map((t) => ({ address: t.address, name: t.name, state: t.state, status: t.status, turn: t.turn, program: { shell: !t.agent }, argv: t.argv }));
  host.hc = async (args) => {
    if (args[0] === "server") return w.holder ? { code: 0, stdout: JSON.stringify({ holder: { instance: w.holder }, holders: [{ instance: w.holder }] }), stderr: "" } : { code: 1, stdout: "", stderr: "" };
    const t = terms.get(args.at(-1)) ?? terms.get(args[1]);
    if (args[0] === "get") {
      if (!t) return { code: 3, stdout: "", stderr: "not_found" };
      return { code: 0, stdout: JSON.stringify({ address: t.address, state: t.state, argv: t.argv, created_ms: t.created_ms, cwd: WT, pid: t.pid, keep: t.keep, reason: t.reason ?? null, finished_ms: t.finished_ms ?? null, status: t.status ? { state: t.status } : null, foreground: { argv: t.agent ? ["claude"] : ["/bin/zsh", "-li"] } }), stderr: "" };
    }
    if (args[0] === "send") {
      if (!t) return { code: 3, stdout: "", stderr: "not_found" };
      sent.push([args[1], args[2]]);
      t.status = "working";
      return { code: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "kill" || args[0] === "rm") terms.delete(args[1]);
    return { code: 0, stdout: "", stderr: "" };
  };
  const exec = host.exec;
  host.exec = async (bin, args = [], opts) => {
    if (bin === "/bin/sh" && args[2] === "agent-flows-cancel") {
      const file = args[3], stop = args[6];
      const now = files.get(file);
      if (now === undefined) files.set(file, "canceled\n\n");
      else if (stop && !now.startsWith("canceled\n")) files.set(file, "stopped\n\n");
      return { code: 0, stdout: now ?? "canceled\n\n", stderr: "" };
    }
    if (looksForSession(bin, args)) {
      const id = [...sessions].find((s) => args.some((a) => String(a).includes(s)));
      return { code: 0, stdout: id ? `/home/me/.claude/projects/-home-me-wt/${id}.jsonl\n` : "", stderr: "" };
    }
    return exec(bin, args, opts);
  };

  const flow = () => {
    const f = parse(readFileSync(new URL("../fixtures/direct-approval.json", import.meta.url), "utf8")).flow;
    for (const n of f.nodes) if (n.kind === "agent") Object.assign(n, { runtime: "claude", model: "", effort: "", permission: "" });
    return f;
  };
  /** Run `number`, whose Planner is done and whose Approval waits with the plan; `change` edits it. */
  w.approval = (number = 14, change = () => {}) => {
    let run = newRun({ id: String(number), number, flow: flow(), repo: "/r", text: "Add burst limits", worktree: WT, branch: "b", space: "api", now: clock.t });
    Object.assign(run, { spaceId: "s1", where: "folder", folder: WT });
    run = apply(run, { type: "start" }, clock.t).run;
    run = apply(run, { type: "started", node: "planner", terminal: `old-p${number}`, tab: `#${number} Planner`, session: `s-p${number}` }, clock.t).run;
    run = apply(run, { type: "report", node: "planner", report: { plan: ".plans/burst.md" } }, clock.t).run;
    change(run);
    files.set(`${DATA}/runs/${number}.json`, `${JSON.stringify(run, null, 2)}\n`);
    return run;
  };
  /** A runner that loaded the saved runs, as a load of the mod does. */
  w.load = async () => {
    const r = new Runner({ dataDir: DATA, modDir: "/mods/agent-flows" });
    r.cx = { sleep: (ms) => new Promise((ok) => sleeps.add({ at: clock.t + ms, ok, r })) };
    r.toast = (text) => w.errors.push(text);
    await r.load();
    await settle();
    w.runners.push(r);
    w.r = r;
    return r;
  };
  /** Runs `r`'s loop as main.js does, a tick and 3 s of sleep, until w.end() or r.over. */
  w.loop = (r = w.r) => {
    (async () => {
      while (!w.ended && !r.over) {
        await r.tick().catch((e) => w.errors.push(e.message));
        await new Promise((ok) => sleeps.add({ at: clock.t + TICK_MS, ok, r }));
      }
    })();
  };
  /** Moves the clock on through each sleep that ends. */
  w.advance = async (ms) => {
    const until = clock.t + ms;
    await settle();
    for (;;) {
      const next = [...sleeps].filter((s) => s.at <= until && !s.r.over).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      sleeps.delete(next);
      clock.t = Math.max(clock.t, next.at);
      next.ok();
      await settle();
    }
    clock.t = until;
  };
  /** The app starts again: the loops of the runner before end, and what they wait on never settles. */
  w.restart = async () => {
    w.r.over = true;
    w.r.replaced = () => true;
    await w.load();
    w.loop();
  };
  /**
   * Makes the next `times` calls of `host[name]` that `picks(...args)` wait before they run, until `release()`; `waits`
   * counts them.
   */
  w.block = (name, picks = () => true, times = 1) => {
    const call = host[name] ?? (name === "knownAgents" ? async () => [] : null);
    const b = { waits: 0 };
    const gate = new Promise((ok) => { b.release = ok; });
    host[name] = async (...args) => {
      if (b.waits < times && picks(...args)) {
        b.waits += 1;
        await gate;
      }
      return call(...args);
    };
    return b;
  };
  w.act = (request, r = w.r) => r.serial(() => r.act(request)).catch((e) => w.errors.push(e.message));
  w.approve = (number = 14) => w.act({ action: "approve", run: String(number), node: "ok" });
  w.node = (id = "builder", number = 14, r = w.r) => r.runs.get(String(number)).nodes[id];
  w.saved = (number = 14) => JSON.parse(files.get(`${DATA}/runs/${number}.json`));
  w.log = (number = 14) => w.r.runs.get(String(number)).log.map((l) => l.text);
  w.briefs = (number = 14, id = "builder") => [...files.keys()].filter((p) => new RegExp(`/\\.agent-flows/${number}/${id}-\\d+\\.md$`).test(p)).map((p) => p.split("/").pop()).sort();
  /** The agents that a start of node `id` in run `number` began, by the brief in their task. */
  w.started = (number = 14, id = "builder") => agents.filter((a) => a.argv.at(-1).includes(`/.agent-flows/${number}/${id}-`));
  /** Ends the terminal of an agent, as an app that closed does. */
  w.kill = (address) => {
    terms.delete(address);
    const i = tabs.findIndex((t) => t.terminal === address);
    if (i >= 0) tabs.splice(i, 1);
  };
  /**
   * Herdr and its holder stop at once and start again, as the sandbox showed it: a terminal in a tab comes back live, with
   * a shell of a new process; a parked one is finished, with `reason` and the time of the stop.
   */
  w.crash = (reason = "holder_lost") => {
    w.holder = `h${Number(w.holder.slice(1)) + 1}`;
    for (const t of terms.values()) {
      if (t.state !== "live") continue;
      if (t.keep) Object.assign(t, { agent: false, status: null, pid: (pids += 1) });
      else Object.assign(t, { state: "finished", status: null, reason, finished_ms: clock.t });
    }
  };
  w.end = () => {
    w.ended = true;
    Date.now = realNow;
    reset();
  };
  return w;
}
