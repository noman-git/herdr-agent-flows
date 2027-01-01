// What happened to an agent whose terminal is gone, and the queue that resumes the agents that a restart of Herdr or of
// the computer ended. fateOf decides from the record that Herdr keeps of the terminal and from the terminal's identity
// that the runner saved while the agent worked. Of Herdr it calls nothing itself: runner.js gives what this file needs.

import { ACTIVE, pathsOf, replyClosed, waitsForYou } from "./run.js";
import { DEFAULT_RUNTIME, adapterOf, isShell, runtimeOf } from "./runtimes.js";
import { autoResumeIn } from "./startup.js";
import { titleOf } from "./templates.js";

/** How far an exit may be from the runner's last pass, or from another lost terminal, to count as a part of a shutdown. */
export const WINDOW_MS = 10000;
/** How long one agent gets to start again before the queue goes on with the next one. */
export const RESUME_LIMIT_MS = 120000;

/** Herdr's reasons for a terminal that ended because Herdr or the computer stopped. */
const LOSSES = ["server_stop", "holder_lost", "stopped_by_restart"];
/** The losses whose `finished_ms` is the time of the stop. That of stopped_by_restart is the next start. */
const TIMED = ["server_stop", "holder_lost"];

const inWindow = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= WINDOW_MS;

/** The identity of a terminal, from hc get and the holder that runs now: what a node saves as `term`. */
export const termOf = (info, holder) => ({ address: info.address, created: info.created_ms, pid: info.pid, holder });

/** Whether the program in front of a live terminal, from hc get, is an agent and not a shell. */
export const agentIn = (info) => info?.state === "live" && !isShell(info.foreground?.argv ?? info.argv);

/**
 * What happened to the agent of the terminal `term` ({address, created, pid, holder}), from `info`, what hc get says
 * about its address now: `{kind, why}`. "alive": the agent runs. "ended": it ended by itself or a person ended it.
 * "lost": Herdr or the computer stopped it. "unsure": nobody can tell, so nothing starts.
 * `gone` says that the terminal's holder, the process that keeps Herdr's terminals, runs no more. `pass` is the time of
 * the last runner pass with that holder, and `others` the times at which other terminals of the same holder were lost.
 */
export function fateOf(term, info, { gone = false, pass = null, others = [], windows = false } = {}) {
  if (!info) return gone ? { kind: "unsure", why: "Herdr has no record of its terminal any more" } : { kind: "ended", why: "its terminal is gone" };
  if (info.created_ms !== term.created) return gone ? { kind: "unsure", why: "Herdr gave the address of its terminal to another terminal" } : { kind: "ended", why: "its terminal is gone" };
  if (info.state === "live") {
    if (agentIn(info)) return { kind: "alive", why: "" };
    if (!term.pid || !info.pid) return { kind: gone ? "unsure" : "ended", why: "its terminal shows a shell" };
    return info.pid === term.pid ? { kind: "ended", why: "its agent ended and left a shell" } : { kind: "lost", why: "Herdr opened its terminal again with a new shell" };
  }
  const reason = info.reason ?? "";
  if (LOSSES.includes(reason) || (reason === "signaled" && info.keep) || (reason === "host_shutdown" && windows)) return { kind: "lost", why: "Herdr or the computer stopped" };
  if (reason === "killed") return { kind: "ended", why: "its terminal was closed" };
  if (reason === "exited") {
    if (!gone) return { kind: "ended", why: "its agent ended" };
    if (inWindow(info.finished_ms, pass) || others.some((at) => inWindow(info.finished_ms, at))) return { kind: "lost", why: "it ended while Herdr or the computer stopped" };
    return { kind: "unsure", why: "it ended before Herdr stopped, and Agent Flows cannot tell why" };
  }
  return { kind: "unsure", why: reason ? `Herdr gives the reason "${reason}" for the end of its terminal` : "Herdr gives no reason for the end of its terminal" };
}

/**
 * The record of runner-pass.json after a pass at `now` with the holder `holder`, from the record `was` before it:
 * `{holder, at, since, before}`. `since` is when the runner first saw this holder after another one, and null when it saw
 * no other. `before` has the last pass, `{holder, at}`, of each earlier holder that `needs(holder)` still asks for.
 */
export function nextPass(was, { holder, holders }, now, needs = () => true) {
  const old = was?.holder ?? null;
  const changed = Boolean(old && holder && old !== holder && !holders.has(old));
  const kept = Array.isArray(was?.before) ? was.before : [];
  const before = [...kept, ...(changed ? [{ holder: old, at: was.at }] : [])].filter((x) => x?.holder && needs(x.holder));
  return { holder: holder ?? old, at: now, since: changed ? now : was?.since ?? null, before };
}

/** The one message that a resumed agent gets: it continues the round it had, and its brief is on disk. */
export const resumeText = (run, id) => `Herdr or the computer stopped while you worked on round ${run.nodes[id].round}. Continue the same round where you left it; do not start it again. Its brief is ${run.worktree}/${pathsOf(run, id, run.nodes[id].round).brief}. When the work is done, write the report that the brief asks for.`;

const agentsText = (n) => `${n} agent${n === 1 ? "" : "s"}`;

/**
 * The recovery of a runner's lost agents. check() runs in each pass for each node, before the runner's own check of ended
 * agents; next() runs after it and resumes one agent at a time, over all runs. What it decides is in the run (`recover`,
 * `detached` and `term` of a node, see run.js), so a reload goes on with it and starts nothing twice.
 * `io` has terminalInfo(address), isDir(path), findTranscript, readText and writeText of the runner, and `herdr`, the
 * calls of Herdr.
 */
export class Recovery {
  constructor(runner, io) {
    this.runner = runner;
    this.io = io;
    /** The holder that runs new terminals, and all that run now; `holders` is null when hc did not tell in this pass. */
    this.holder = null;
    this.holders = null;
    /** The record of runner-pass.json, and whether the one on disk was read. */
    this.pass = null;
    this.passRead = false;
    /** Whether this pass found an agent gone for the first time: the queue waits for the next pass, which decides. */
    this.deciding = false;
    /** The nodes that this pass found gone for the first time, as "<run>:<node>": observe reads nothing for them. */
    this.pending = new Set();
    /** The passes that found the agent of a started recovery in its terminal, by "<run>:<node>". */
    this.seen = new Map();
  }

  get path() { return `${this.runner.dataDir}/runner-pass.json`; }

  gone(holder) { return Boolean(holder && this.holders && !this.holders.has(holder)); }

  active() { return this.runner.list().filter((run) => ACTIVE.includes(run.status)); }

  /** Starts a pass: reads the last record before anything is written, and which holders run now. */
  async begin(tick) {
    this.deciding = false;
    this.pending.clear();
    this.holders = null;
    if (!this.active().length) return;
    if (!this.passRead) {
      const text = await this.io.readText(this.path);
      this.runner.step(tick);
      try {
        const got = JSON.parse(text ?? "null");
        this.pass = got && typeof got === "object" ? got : null;
      } catch {
        this.pass = null;
      }
      this.passRead = true;
    }
    const r = await this.io.herdr.hc(["server", "status", "--json"]);
    this.runner.step(tick);
    try {
      const d = r.code === 0 ? JSON.parse(r.stdout || "null") : null;
      if (!Array.isArray(d?.holders)) return;
      this.holders = new Set(d.holders.map((h) => h.instance));
      this.holder = d.holder?.instance ?? null;
      this.pass = { ...nextPass(this.pass, this, Date.now()), at: this.pass?.at ?? null };
    } catch {
      this.holders = null;
    }
  }

  /** Ends a pass: saves its time, and keeps the last pass of an earlier holder while an agent of it is not decided. */
  async end(tick) {
    if (!this.holders || !this.active().length) return;
    this.pass = nextPass(this.pass, this, Date.now(), (holder) => this.undecided(holder));
    this.runner.step(tick);
    await this.io.writeText(this.path, `${JSON.stringify(this.pass)}\n`, () => !tick?.late && !this.runner.replaced());
  }

  /** Whether an agent of holder `holder`, or the taker of a start that was under way with it, still waits for a decision. */
  undecided(holder) {
    const its = (n) => (n.term?.holder === holder && (n.state === "working" || waitsForYou(n))) || Boolean(n.start?.attempts?.some((a) => a.holder === holder));
    return this.active().some((run) => Object.values(run.nodes).some((n) => !n.recover && !n.detached && its(n)));
  }

  /**
   * Whether the agent in front in terminal `address` is that of node `id`, for observe: not a shell, and after a new
   * holder, or while hc does not tell the holders, not another terminal that Herdr gave the same address.
   */
  async owns(run, id, address) {
    const { term } = run.nodes[id];
    if (!term) return true;
    const now = await this.io.terminalState(address);
    if (now.live && !now.agent) return false;
    if (term.address !== address || (this.holders && !this.gone(term.holder))) return true;
    return !this.runner.isOther(run, id, await this.io.terminalInfo(address));
  }

  /** Saves the identity of the terminal that node `id` has now, once an agent is in front in it. */
  async bind(run, id, tick) {
    const node = run.nodes[id];
    if (!this.holder || !this.holders || !node?.terminal || node.ended || node.term?.address === node.terminal) return run;
    const info = await this.io.terminalInfo(node.terminal);
    if (!agentIn(info) || !info.created_ms || !info.pid || this.runner.isOther(run, id, info)) return run;
    return this.runner.dispatch(run, { type: "bound", node: id, term: { ...termOf(info, this.holder), address: node.terminal } }, tick);
  }

  /** The times at which Herdr lost other terminals of holder `holder`, from the terminals that the runs saved. */
  async otherLosses(holder, address) {
    const out = [];
    for (const run of this.runner.list()) {
      for (const n of Object.values(run.nodes)) {
        for (const t of [n.term, n.recover?.term, n.detached?.term]) {
          if (!t || t.holder !== holder || t.address === address) continue;
          const info = await this.io.terminalInfo(t.address);
          if (info?.created_ms === t.created && TIMED.includes(info.reason)) out.push(info.finished_ms);
        }
      }
    }
    return out;
  }

  /** fateOf with what this pass knows of the holder of `term`. */
  async fate(term, info) {
    const gone = this.gone(term.holder);
    const old = this.pass?.before?.find((x) => x.holder === term.holder);
    const others = gone && info?.reason === "exited" ? await this.otherLosses(term.holder, term.address) : [];
    return fateOf(term, info, { gone, pass: old?.at ?? null, others });
  }

  /** Whether node `id` has written the report of its round. */
  async reported(run, id, round) {
    return (await this.io.readText(`${run.worktree}/${pathsOf(run, id, round).report}`)) !== null;
  }

  /**
   * Looks for a lost agent in node `id` of an active run. True when the node needs no other check in this pass: its loss
   * is decided, waits for a second pass, or waits in the queue. A node that waits for you keeps its card and no agent
   * starts for it. A report on disk comes before a recovery.
   */
  async check(run, id, tick) {
    const { runner } = this, node = run.nodes[id];
    if (run.flow.nodes.find((d) => d.id === id)?.kind !== "agent") return false;
    if (node.recover?.state === "queued" || node.detached) return true;
    if (node.ended) return false;
    const waits = waitsForYou(node) || replyClosed(node);
    if (node.state !== "working" && !(node.state === "needs" && (node.reply || node.agent))) return false;
    if (node.start) return this.checkStart(run, id, tick);
    if (!node.terminal) return false;
    const term = node.term?.address === node.terminal ? node.term : null, gone = this.gone(term?.holder);
    if (node.state !== "working" && !gone) return false;
    const now = await this.io.terminalState(node.terminal);
    if (now.live && now.agent && !gone) return false;
    if (!term && !(waits && !now.live)) return false;
    const info = await this.io.terminalInfo(node.terminal);
    const go = (event) => runner.dispatch(runner.runs.get(run.id) ?? run, { node: id, ...event }, tick);
    const key = `${run.id}:${id}:lost:${node.terminal}`;
    if (!term) {
      if (!LOSSES.includes(info?.reason) || !node.bound || info.created_ms > node.bound) return false;
      if (!(await this.twice(key, run, id))) return true;
      await go({ type: "detached" });
      return true;
    }
    const fate = await this.fate(term, info);
    if (fate.kind === "alive") {
      runner.gone.delete(key);
      if (this.holder && (gone || info.pid !== term.pid)) await go({ type: "bound", term: { ...term, pid: info.pid, holder: this.holder } });
      return false;
    }
    if (!(await this.twice(key, run, id))) return true;
    if (node.state === "working" && (fate.kind === "ended" || (await this.reported(run, id, node.round)))) await go({ type: "ended" });
    else if (waits || node.state === "needs") await go({ type: "detached" });
    else await go({ type: "lost", batch: this.batch(), why: fate.why, ...(fate.kind === "unsure" ? { fail: fate.why } : {}) });
    return true;
  }

  /**
   * The same for a node whose start was under way when Herdr stopped: a start that no agent took goes into the queue and
   * then on as before, with its own brief and claim; the agent that took one is looked up by the claim's id. A brief
   * that the runner typed into a running agent, with no answer, is never typed again.
   */
  async checkStart(run, id, tick) {
    const { runner } = this, node = run.nodes[id], s = node.start;
    const since = this.pass?.since;
    if (!this.holders || !since || s.at >= since) return false;
    if ((await runner.ownState(run, id)).agent || (await this.reported(run, id, s.round))) return false;
    const claim = await runner.claimOf(run, id).catch(() => null);
    const terminal = claim && this.io.claimTerminal(claim.id);
    const info = terminal ? await this.io.terminalInfo(terminal) : null;
    if (claim && !this.io.isTaken(claim)) return false;
    if (agentIn(info)) return false;
    if (!(await this.twice(`${run.id}:${id}:lost:start-${s.no}`, run, id))) return true;
    let event = { pending: true, why: "Herdr stopped before it started" };
    if (s.sending) event = { why: "Herdr stopped while it got its brief", fail: "Herdr stopped while Agent Flows gave it the brief, so it may not have it" };
    else if (claim) {
      const holder = s.attempts.find((a) => a.id === claim.id)?.holder ?? null;
      const term = info ? { address: terminal, created: info.created_ms, pid: null, holder } : null;
      const fate = !term ? { kind: "unsure", why: "Herdr has no record of its terminal any more" }
        : info.state === "live" && this.gone(holder) ? { kind: "lost", why: "Herdr opened its terminal again with a new shell" } : await this.fate(term, info);
      event = { term, taken: true, why: fate.why, ...(fate.kind === "lost" ? {} : { fail: fate.why }) };
    }
    await runner.dispatch(runner.runs.get(run.id) ?? run, { type: "lost", node: id, batch: this.batch(), ...event }, tick);
    return true;
  }

  /** The restart that a loss belongs to, for the canvas's summary. */
  batch() { return this.pass?.since ?? this.pass?.holder ?? ""; }

  async twice(key, run, id) {
    if (await this.runner.goneTwice(key)) return true;
    this.deciding = true;
    this.pending.add(`${run.id}:${id}`);
    return false;
  }

  /** The nodes of the active runs whose recovery has one of the states `states`, oldest first. */
  nodes(...states) {
    const out = [];
    for (const run of this.active()) for (const [id, n] of Object.entries(run.nodes)) if (states.includes(n.recover?.state)) out.push({ run, id, node: n });
    return out.sort((a, b) => a.node.recover.at - b.node.recover.at || a.run.number - b.run.number);
  }

  /** The global setting `autoResume` in config.json: true unless it is false. */
  async autoResume() {
    return autoResumeIn(await this.io.readText(`${this.runner.dataDir}/config.json`));
  }

  /** Goes on with the queue: ends the recovery that is under way when it can, then starts the next one. */
  async next(tick) {
    const { runner } = this;
    const go = (run, id, event) => runner.dispatch(runner.runs.get(run.id) ?? run, { node: id, ...event }, tick);
    for (const { run, id, node } of this.nodes("starting")) if (!(await this.settled(run, id, node, go))) return;
    runner.step(tick);
    const queued = this.nodes("queued");
    if (!queued.length || this.deciding || !(this.io.herdr.spaces() ?? []).length) return;
    if (!(await this.autoResume())) {
      for (const { run, id, node } of queued) {
        await go(run, id, { type: "not-resumed", why: "the setting autoResume in config.json is false" });
        if (node.recover.term) await this.closeShell(run, node.recover.term);
      }
      return;
    }
    const unsaid = queued.filter((x) => !x.node.recover.said);
    if (unsaid.length) {
      for (const { run, id } of unsaid) await go(run, id, { type: "resume-said" });
      runner.toast(`Agent Flows resumes ${agentsText(unsaid.length)}`, "info", unsaid.length === 1 ? "It stopped when Herdr stopped." : "They stopped when Herdr stopped. They start one at a time.");
    }
    for (const { run, id } of queued) {
      runner.step(tick);
      if (await this.launch(run.id, id, go)) return;
    }
  }

  /** Whether the started recovery of node `id` is over: its agent runs, it ended, or its time is up. */
  async settled(run, id, node, go) {
    const key = `${run.id}:${id}`;
    const agent = !node.start && node.terminal ? await this.runner.ownState(run, id) : null;
    if (agent?.agent) {
      const seen = (this.seen.get(key) ?? 0) + 1;
      this.seen.set(key, seen);
      if (agent.status || seen >= 2) {
        this.seen.delete(key);
        await go(run, id, { type: "resumed" });
        return true;
      }
    }
    if (Date.now() - node.recover.at < RESUME_LIMIT_MS) return false;
    this.seen.delete(key);
    await go(run, id, { type: "not-resumed", why: `it did not start in ${RESUME_LIMIT_MS / 60000} minutes` });
    return true;
  }

  /** Starts the recovery of node `id` when everything is still as it was. False when the queue can go on at once. */
  async launch(runId, id, go) {
    const { runner } = this;
    let run = runner.runs.get(runId), node = run?.nodes[id];
    const waits = () => {
      run = runner.runs.get(runId);
      node = run?.nodes[id];
      return ACTIVE.includes(run?.status) && node?.recover?.state === "queued";
    };
    if (!waits()) return false;
    const own = node.terminal ? await runner.ownState(run, id) : null;
    if (own?.agent) {
      await go(run, id, { type: "still-alive" });
      return false;
    }
    if (await this.reported(run, id, node.round)) {
      await go(run, id, { type: "still-alive" });
      await go(run, id, { type: "ended" });
      return false;
    }
    const why = await this.blocked(run, id, node.recover.pending);
    if (!waits()) return false;
    if (why) {
      const { term } = node.recover;
      await go(run, id, { type: "not-resumed", why });
      if (term) await this.closeShell(run, term);
      return false;
    }
    if (!(await this.autoResume()) || !waits()) return false;
    if (node.recover.pending) {
      await go(run, id, { type: "resume-start" });
      return true;
    }
    const { term } = node.recover;
    await go(run, id, { type: "restart", recover: true, text: resumeText(run, id) });
    if (term) await this.closeShell(run, term);
    return true;
  }

  /** Why node `id` cannot go on in its own session, or "". `pending`: its agent never started, so it needs no session. */
  async blocked(run, id, pending = false) {
    const { runner, io } = this, def = run.flow.nodes.find((d) => d.id === id);
    const r = runtimeOf(def.runtime || DEFAULT_RUNTIME), rt = adapterOf(def.runtime);
    if (!run.worktree || !(await io.isDir(run.worktree))) return `its ${run.where === "folder" ? "folder" : "worktree"} ${run.worktree} is gone`;
    if (!runner.spaceId(run)) return `the space "${run.space}" is closed`;
    if (pending) return "";
    if (!r?.resume) return `${r?.name ?? def.runtime} cannot open a session again`;
    const session = run.nodes[id].session;
    if (session) return (await io.findTranscript([run.worktree, run.folder], session, { runtime: rt.id }).catch(() => null)) ? "" : "its session file is gone, so it cannot go on in the same chat";
    const found = await runner.findNodeTranscript(run, id, rt);
    if (!found?.sessionId) return "Agent Flows did not find its session";
    await runner.dispatch(runner.runs.get(run.id) ?? run, { type: "session-found", node: id, session: found.sessionId, runtime: rt.id });
    return "";
  }

  /**
   * Closes the tab that Herdr opened again with a shell in the place of a lost agent: only while it has that one
   * terminal, a shell is in front in it, and the space has another tab.
   */
  async closeShell(run, term) {
    const { herdr } = this.io, info = await this.io.terminalInfo(term.address);
    if (info?.state !== "live" || info.created_ms !== term.created || !info.pid || info.pid === term.pid || agentIn(info)) return;
    const pane = (herdr.panes() ?? []).find((p) => p.terminal === term.address);
    const space = pane && (herdr.spaces() ?? []).find((s) => s.id === this.runner.spaceId(run));
    if (!space?.tabs?.some((t) => t.id === pane.tab) || space.tabs.length < 2) return;
    if ((herdr.panes() ?? []).filter((p) => p.tab === pane.tab).length !== 1) return;
    herdr.run("tab.close", { id: pane.tab, confirmed: true });
  }
}

/**
 * What the line over a canvas says about the last restart of Herdr, from the runs of the canvas: `{ok, bad, total}` with
 * `{run, title}` of each agent that was resumed and of each that was not, or null when no run has any.
 */
export function resumeSummary(runs) {
  const ok = [], bad = [];
  let open = 0;
  for (const run of runs) {
    const name = (id) => ({ run: run.number, title: titleOf(run.flow.nodes.find((d) => d.id === id) ?? { kind: "agent" }) });
    for (const x of run.resumes?.done ?? []) ok.push(name(x.node));
    if (!run.resumes) continue;
    for (const [id, n] of Object.entries(run.nodes)) {
      if (n.recover?.state === "failed") bad.push(name(id));
      else if (n.recover) open += 1;
    }
  }
  const total = ok.length + bad.length + open;
  return total ? { ok, bad, total } : null;
}
