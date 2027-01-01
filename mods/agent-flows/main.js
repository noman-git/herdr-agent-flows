// Agent Flows: canvases of agent nodes, drawn in a node editor and run in Herdr. The view is a canvas's tab (the editor,
// the request for a run and the canvas's runs), else the list of canvases by space and every run.
// The first view to open starts the runner, which outlives it and takes the palette commands.

import { SAVED, Settings } from "./settings.js";
import { CHAT_ASK, ChatHead } from "./chatdialog.js";
import { DIALOG_CLOSED } from "./dialogs.js";
import { isNew } from "./seen.js";
import { firstLine } from "./sessionstate.js";
import { shortError } from "./agentstate.js";
import { View, div } from "gpui-kit";
import { Scrollbar, TextareaState, h_flex, v_flex, v_virtual_list } from "gpui-base";
import { appHome, checking, nextCommand, notify, panes, props, run as command, setShared, shared, spaces, theme, window as appWindow } from "herdr";
import { branchOf, findSpace, uuid } from "./library.js";
import { readText, writeText } from "./files.js";
import { nowText, parseStatus } from "./pilot.js";
import { Editor } from "./editor.js";
import { pilotBindings } from "./pilotview.js";
import { Runner, setRunner } from "./runner.js";
import { PrCache } from "./prcache.js";
import { NODE_ACT, NODE_DID, NodeDialog } from "./nodedialog.js";
import { PilotSession, pilotRuntime } from "./session.js";
import { titleOf } from "./templates.js";
import { DEFAULT_RUNTIME, adapterOf } from "./runtimes.js";
import { parse, workflowOf, workflowsOf } from "./flow.js";
import { ACTIVE, workLine } from "./run.js";
import { button, hasAgents, hintText, iconButton, label, loadAgents, oneLine, pill, prCells } from "./ui.js";
import { deleteCanvas, listCanvases, openCanvas } from "./canvases.js";
import { NewCanvas } from "./newcanvas.js";
import { CLICK_MS, SHOW, clickAction, clicked, openClick } from "./notices.js";
import { readProcesses } from "./procs.js";
import { processSection } from "./procview.js";
import { CALL_MS, GONE, Queue, plain, stepsWhile } from "./queue.js";
import { drawTextarea, isDead, textIn } from "./textstate.js";
import { Steps } from "./steps.js";
import { SEND_GRACE_MS } from "./turn.js";
import { MOD, sharedKey } from "./modname.js";
import { closeWindow, register, runnerClosed, runnerShown, unwanted } from "./startup.js";

const TICK_MS = 3000;
/** How often the runner looks for a click on a notification, and for an agent that started or was answered (look). */
const CLICK_POLL_MS = 250;
const REDRAW_MS = 1000;
/** How often the Agent Flows tab reads the runs' processes while it shows, in view passes (one a second). */
const PROCS_PASSES = 5;

/** The mod's own folder in Herdr's folder, so a Herdr with another HERDR_APP_HOME keeps its own workflows and runs. */
export const dataDir = () => `${appHome()}/${MOD}`;

/** The text of the settings file, or null. */
const readConfig = () => readText(`${dataDir()}/config.json`);

/** Where canvas files live: one JSON file per canvas. */
export const workflowsDir = () => `${dataDir()}/workflows`;

let runner = null;
/**
 * The newest pair of runner loops, or null: `owner`, the view that started it, null once that view closed; `polledAt`,
 * when its click loop last looked for a click (Date.now()); `opening`, true while that loop opens a click's target.
 */
let loops = null;
/** The shared key with the build of the mod whose loops run: the `id` that the newest build wrote when they started. */
const BUILD = sharedKey("build");
/** The id of this build once its loops started, or null. */
let build = null;

/**
 * Makes this build the one whose loops run, once per load of the mod. Both loops call it first. It waits until the view
 * that starts them is up: when a save breaks a view's init or render, Herdr goes on with the build before it and ends
 * the tasks of the broken one, which then never gets here.
 */
async function claimBuild(cx) {
  if (build) return;
  await cx.sleep(CLICK_POLL_MS);
  if (build) return;
  build = uuid();
  setShared(BUILD, { id: build });
}

/**
 * Whether a newer build of the mod started its loops. Loops that a view started after its init outlive every view, and
 * Herdr reloads no build that has none open, so the loops of an older build end only when they see this.
 */
export function replaced() {
  const now = build ? shared(BUILD)?.id : null;
  return Boolean(now) && now !== build;
}

/** The runner of this load of the mod, or null: for the tests. */
export const runnerNow = () => runner;
/** The pull requests of the runs, one cache for every view of this load of the mod (see prcache.js), or null. */
let prs = null;
export const prsNow = () => prs;
const prCache = () => (prs ??= new PrCache({ path: `${dataDir()}/pr-cache.json`, replaced }));
/** True once a view of this build of the mod loaded the agent list (see pass). */
let started = false;
/** Whether this load of the mod bound the prompt box's keys (Ctrl+J): `cx.bind_keys` is app-wide, so once. */
let keysBound = false;
/** The pilots, by canvas slug ("" for the tab with no canvas): one per canvas, made on first use. */
const pilots = new Map();
/** Mounted canvas views in this load of the mod, used to check whether a canvas tab is shown. */
export const mountedViews = new Set();
/** Active background hand-off turns being watched for notifications when no canvas view is shown, by canvas slug. */
export const bgHandoffs = new Map();
/** Last pilot notification sent per canvas slug, shared between watchHidden(), startup onBlocked, and bgHandoffs. */
const pilotNotified = new Map();

/** Clears background hand-off tracking and notification dedup state (for tests). */
export function resetPilotWatch() {
  mountedViews.clear();
  bgHandoffs.clear();
  pilotNotified.clear();
}

/** True when any mounted view for `canvas` is currently shown on screen. */
export function canvasShown(canvas) {
  for (const v of mountedViews) if (v.canvas === canvas && v.shown()) return true;
  return false;
}

/** Clears transient blocked/error dedup markers for `canvas` once the pilot leaves that state or the tab is shown. */
function clearPilotAlert(canvas) {
  const prev = pilotNotified.get(canvas);
  if (prev && (prev.kind === "blocked" || prev.kind === "error")) pilotNotified.delete(canvas);
}

/**
 * Posts one notification for `canvas`'s pilot unless the canvas tab is currently shown or the same alert/result was
 * already posted by `watchHidden()`, startup `onBlocked`, or `pollBackgroundHandoffs()`.
 */
export function notifyCanvasPilot(canvas, flow, { kind, key, title, body = "", level = "info" }) {
  if (!canvas || canvasShown(canvas)) return false;
  const prev = pilotNotified.get(canvas);
  if (prev) {
    if (prev.key === key) return false;
    if ((kind === "blocked" || kind === "error") && prev.kind === kind) return false;
  }
  pilotNotified.set(canvas, { kind, key, at: Date.now() });
  notify({ title, body, level, action: clickAction({ canvas, pilot: true }, flow) });
  return true;
}

/**
 * The pilot of a canvas, made the first time it is asked for. `flow` is the canvas as the editor has it, which gives
 * the pilot its folder, space and name; they follow the canvas when it changes.
 */
export function pilotFor(canvas = "", flow = null) {
  const key = canvas ?? "";
  let p = pilots.get(key);
  if (!p) {
    p = new PilotSession({ dataDir: dataDir(), modDir: `${appHome()}/mods/${MOD}`, canvas: key });
    p.replaced = replaced;
    pilots.set(key, p);
  }
  if (flow && key) {
    const open = (spaces() ?? []).filter((x) => !x.machine);
    const spaceId = flow.space ? findSpace(flow.space, open, flow.folder, flow.name)?.id ?? p.spaceId : null;
    Object.assign(p, { folder: flow.folder ?? "", spaceId, canvasName: flow.name || key, setting: flow.pilot ?? null });
  }
  return p;
}

/** Post-send wake window: right after hc send, a live terminal may still report idle/done for a few seconds. */
export const HANDOFF_WAKE_MS = SEND_GRACE_MS;

/**
 * Whether pilot `p` is busy and should wait for the next pass before taking a hand-off. Checks `p.starting`, live
 * terminal status via `p.info(false)`, `p.sentAt` within HANDOFF_WAKE_MS, and its turn (see turnOf): one that Esc stopped
 * is over also while Herdr still says "working", and one with background work is not over yet. Falls back to `status.json` `working`
 * only when the terminal is live and reports `status === null` (generic runtimes without Herdr status), so a stale
 * `status.json` `"working"` never blocks a stopped, idle, done, or errored pilot. A start that makes no more steps is
 * ended, so that the hand-off can start the pilot again.
 */
export async function pilotBusy(p, now = Date.now()) {
  if (!p) return false;
  if (p.starting) {
    if (!p.startStalled?.(now)) return true;
    p.dropStart();
  }
  const info = await p.info(false).catch(() => null);
  if (info?.state !== "live") return false;
  if (info.status === "blocked") return true;
  const { state: turn } = await p.turnNow(info.statusInfo).catch(() => ({ state: info.status }));
  if (turn === "stopped") return false;
  if (info.status === "working" || turn === "background") return true;
  if (p.sentAt && now - p.sentAt < HANDOFF_WAKE_MS) return true;
  if (info.status === null) return parseStatus(await readText(p.paths.status))?.state === "working";
  return false;
}

/**
 * Human-readable text for a blocked pilot status, reading runtime-specific screen prompts when Herdr msg is empty: the
 * title of a prompt and what it is about. A question with several parts has one text for all of them, as the
 * notification of each new text shows once.
 */
export function blockedBody(flowOrRuntime, status, screen = "") {
  const msg = String(status?.msg ?? "").trim();
  if (msg) return msg;
  const runtime = typeof flowOrRuntime === "string" ? flowOrRuntime : flowOrRuntime?.pilot?.runtime;
  const adapter = adapterOf(runtime || DEFAULT_RUNTIME);
  const st = adapter.sessionState([], status ?? { state: "blocked" }, screen);
  if (st?.parts?.length) return `A question with ${st.parts.length} parts`;
  return [st?.header, st?.text].map((x) => String(x ?? "").trim()).filter(Boolean).join(" ");
}

/** Notification title and body for a finished status.json turn with a draft, sends, batch drafts, or failure. */
function handoffResultNote(name, st) {
  if (st.state === "failed") {
    return { kind: "result", title: `The pilot of ${name} could not finish`, body: st.problem || "Open the canvas to check the pilot.", level: "error" };
  }
  if (st.state !== "done") return null;
  if (st.drafts.length && !st.workflow) {
    const n = st.drafts.length;
    return { kind: "result", title: `The pilot of ${name} drafted ${n} canvas${n === 1 ? "" : "es"}`, body: st.summary || "Open the canvas to review them.", level: "info" };
  }
  if (st.sends.length && !st.workflow) {
    const n = st.sends.length;
    return { kind: "result", title: `The pilot of ${name} has instructions ready`, body: st.summary || `${n} instruction${n === 1 ? "" : "s"} ready to send.`, level: "info" };
  }
  if (st.workflow) {
    return { kind: "result", title: `The pilot of ${name} drafted changes`, body: st.summary || "Open the canvas to review the draft.", level: "info" };
  }
  return null;
}

/** The notification for a pilot whose turn the Esc `stop` ended: one for each Esc. */
const stoppedNote = (name, stop) => ({ kind: "stopped", key: `stopped:${stop.id}`, title: `The pilot of ${name} stopped`, body: "", level: "warning" });

/**
 * Polls active background hand-off pilots on runner ticks whenever no view for that canvas is shown. Notifies when
 * the pilot blocks mid-turn, stops on an error, or finishes a turn with a draft, sends, batch drafts, or failure.
 * Stops at its next step once `live()` is false: a newer runner loop polls then.
 */
export async function pollBackgroundHandoffs(now = Date.now(), live = () => true) {
  for (const [canvas, entry] of [...bgHandoffs]) {
    if (!live()) return;
    const p = pilots.get(canvas);
    if (!p) {
      bgHandoffs.delete(canvas);
      continue;
    }
    const flow = entry.flow;
    const name = flow?.name || canvas;
    const shown = canvasShown(canvas);
    const st = parseStatus(await readText(p.paths.status));
    if (!live()) return;
    if (entry.turn && st && st.turn >= entry.turn && (st.state === "done" || st.state === "failed")) {
      const note = handoffResultNote(name, st);
      if (note && !shown) notifyCanvasPilot(canvas, flow, { ...note, key: `result:${st.turn}:${st.state}` });
      bgHandoffs.delete(canvas);
      continue;
    }
    if (shown) {
      clearPilotAlert(canvas);
      continue;
    }
    const info = await p.info(false).catch(() => null);
    if (!live()) return;
    if (info?.state !== "live") {
      if (entry.turn && !p.starting) {
        notifyCanvasPilot(canvas, flow, {
          kind: "error",
          key: `ended:${entry.turn}`,
          title: `The pilot of ${name} stopped`,
          body: "The pilot's terminal ended. Open the canvas to check it.",
          level: "error",
        });
        bgHandoffs.delete(canvas);
      }
      continue;
    }
    const state = info.status;
    if (state === "blocked") {
      const detail = info.statusInfo?.msg ? info.statusInfo : (await p.statusDetail().catch(() => null)) ?? info.statusInfo;
      const screen = !detail?.msg ? await p.screen().catch(() => "") : "";
      const rt = await pilotRuntime(p, flow?.pilot?.runtime);
      if (!live()) return;
      const body = blockedBody(rt, detail, screen);
      notifyCanvasPilot(canvas, flow, {
        kind: "blocked",
        key: `blocked:${body}`,
        title: `The pilot of ${name} waits for you`,
        body,
        level: "warning",
      });
      continue;
    }
    if (state === "error") {
      const detail = info.statusInfo?.msg ? info.statusInfo : (await p.statusDetail().catch(() => null)) ?? info.statusInfo;
      const screen = await p.screen().catch(() => "");
      const rt = await pilotRuntime(p, flow?.pilot?.runtime);
      if (!live()) return;
      const adapter = adapterOf(rt);
      const api = adapter.agentState({ status: detail ?? "error", screen, entries: [] });
      const title = `The pilot of ${name} stopped on ${api?.kind === "limit" ? "a usage limit" : "an API error"}`;
      const body = api ? `${api.kind === "limit" ? api.text : shortError(api.text)}. Try again from the canvas.` : "Open the canvas to try again.";
      notifyCanvasPilot(canvas, flow, { kind: "error", key: `error:${body}`, title, body, level: "error" });
      continue;
    }
    clearPilotAlert(canvas);
    const { state: turn, stop } = await p.turnNow(info.statusInfo).catch(() => ({ state, stop: null }));
    if (!live()) return;
    if (entry.turn && turn === "stopped" && stop.at > (p.sentAt ?? 0)) {
      notifyCanvasPilot(canvas, flow, stoppedNote(name, stop));
      bgHandoffs.delete(canvas);
      continue;
    }
    if (turn === "background") entry.idleTicks = 0;
    else if (entry.turn && (state === "idle" || state === "done") && (!p.sentAt || now - p.sentAt >= HANDOFF_WAKE_MS)) {
      entry.idleTicks = (entry.idleTicks ?? 0) + 1;
      if (entry.idleTicks >= 2) bgHandoffs.delete(canvas);
    } else {
      entry.idleTicks = 0;
    }
  }
}

/**
 * Gives a hand-off `{canvas, text, from}` to that canvas's pilot as a request, with the canvas's now.md, and shares
 * the turn so the canvas's tab follows it (agent-flows.pilot.<canvas>). False while that pilot is busy, or while
 * the runner has not read the saved runs, which now.md lists. Restarts the pilot first when its saved runtime, model,
 * effort, or permission changed, and passes an `onBlocked` hook so startup trust prompts notify immediately. Marks each
 * step in `steps`, the delivery's: once that is stopped, a call that settles late sends nothing and changes nothing.
 */
export async function handOff(h, cx, r = runner, steps = new Steps()) {
  if (!h.canvas || !h.text.trim()) return true;
  const { flow } = parse((await readText(`${workflowsDir()}/${h.canvas}.json`)) ?? "");
  steps.step();
  if (!flow) throw new Error(`there is no canvas ${h.canvas}`);
  const p = pilotFor(h.canvas, flow);
  if (!r?.loaded || (await pilotBusy(p))) return false;
  steps.step();
  const changed = await p.changed();
  steps.step();
  if (changed) await p.restart(cx, steps);
  steps.step();
  const who = h.from || "another pilot";
  const now = nowText(flow, h.canvas, r.list(), workflowsOf(flow), r.deleted);
  const name = flow.name || h.canvas;
  const onBlocked = async ({ status, screen, runtime }) => {
    const rt = runtime || (await pilotRuntime(p, flow?.pilot?.runtime));
    const body = blockedBody(rt, status, screen);
    notifyCanvasPilot(h.canvas, flow, {
      kind: "blocked",
      key: `blocked:${body}`,
      title: `The pilot of ${name} waits for you`,
      body,
      level: "warning",
    });
  };
  const entry = { canvas: h.canvas, flow, turn: 0, startedAt: Date.now(), idleTicks: 0 };
  const forget = () => { if (bgHandoffs.get(h.canvas) === entry) bgHandoffs.delete(h.canvas); };
  bgHandoffs.set(h.canvas, entry);
  steps.stops.push(forget);
  try {
    const turn = await p.ask(`From ${who}: ${h.text}`, h.canvas, cx, false, null, now, { onBlocked, steps });
    steps.step();
    bgHandoffs.set(h.canvas, { canvas: h.canvas, flow, turn, startedAt: Date.now(), idleTicks: 0 });
    setShared(sharedKey(`pilot.${h.canvas}`), { turn, request: h.text, from: who, at: Date.now() });
    return true;
  } catch (e) {
    forget();
    throw e;
  }
}

/** How long the runner's loop may make no step in its load before a view starts the loop again. */
const LOAD_STALL_MS = 6000;
/** A gap between view passes longer than this is a pause of the app, such as a sleep of the Mac, not a stall. */
const PASS_GAP_MS = 5000;
/** How long the transcript of a hidden canvas's pilot is read after its status changed: an Esc can reach the file later. */
const HIDDEN_READ_MS = 6000;
/** How long the click loop may miss its polls before a view starts both loops again. */
const CLICK_STALL_MS = 3000;
/** When a view's pass last checked the runner (Date.now()). */
let lastPass = 0;
/** How long a view's loop may take to come back from its sleep of REDRAW_MS before a new loop takes its place. */
const SLEEP_STALL_MS = 3000;
/** The most time a step of a pass gets: the limit doubles each time a pass is replaced before one ends. */
const STALL_MAX_MS = 60000;

/**
 * Whether the runner's loop has made no step for too long: a reload that comes while the loop starts can strand the
 * host call it waits on, and that call never settles. A tick ends at the runner's time limit, so a loop that ticks
 * may take that long.
 */
const stalled = (r) => Date.now() - r.beat > (r.loaded ? r.tickLimit + 3 * TICK_MS : LOAD_STALL_MS);

/**
 * Whether the click loop missed its polls for CLICK_STALL_MS: Herdr ended the loops with their owner's tab and did not
 * call its close(). The time the loop takes to open a click's target does not count.
 */
const clicksStopped = () => !loops.opening && Date.now() - loops.polledAt >= CLICK_STALL_MS;

/**
 * The runner check of `view`'s init, of its watchRunner task and of each of its passes. When no view checked for PASS_GAP_MS, the app was
 * paused, for example while the Mac slept: the wall clock moved on and the loops' timers did not, so both loops get
 * their full time again from now.
 */
function keepRunner(cx, view) {
  const now = Date.now();
  if (runner && now - lastPass > PASS_GAP_MS) {
    runner.beat = now;
    loops.polledAt = now;
  }
  lastPass = now;
  startRunner(cx, view);
}

/**
 * Opens the target of a click on a notification, when there is one and runner `r` has read the saved runs; a target
 * that is gone gives a toast. Both the runner's click loop and each view's pass call it, and the first one takes the
 * click: Herdr can end the runner's loops with the tab of the view that started them, until another view's pass starts
 * them again. An older build takes none.
 */
export async function followClick(r, cx) {
  const want = r?.loaded && !replaced() ? clicked() : null;
  if (want) await openClick(want, workflowsDir(), r.runs, cx).catch((e) => r.toast(`Agent Flows: ${e.message}`, "warning"));
}

/**
 * Starts the runner once per load of the mod, and its pair of loops, the tick loop and the click loop, for `view`. The
 * loops have no owner in Herdr (owner null), but Herdr can still end them with the tab of the view that started them.
 * So a view starts a new pair when the owner closed or the click loop stopped, and, with a line in the problems, when
 * the tick loop stalled. A closed view, whose last pass may still run, starts none. A tick that does not settle ends
 * at the runner's time limit. Until the runner has read the saved runs, the loop tries the load again each TICK_MS. A
 * loop that a newer loop replaced does nothing more once its current call settles. A reload of the mod loads this file
 * again with no runner, and the old loops end at their next cx call, or when they see that a newer build started its
 * own (see replaced); the views of the old build then start none. Commands are each view's own (see followCommands).
 */
function startRunner(cx, view) {
  if (checking() || view.closed || replaced()) return;
  if (runner) {
    const stuck = Boolean(loops.owner) && stalled(runner);
    if (loops.owner && !stuck && !clicksStopped()) return;
    if (stuck) runner.stopped();
    runner.restart({ stuck });
  }
  runner ??= new Runner({ dataDir: dataDir(), modDir: `${appHome()}/mods/${MOD}` });
  setRunner(runner);
  const mine = runner;
  mine.replaced = replaced;
  mine.onPilot = (h, cx, steps) => handOff(h, cx, mine, steps);
  const loop = (mine.loop = (mine.loop ?? 0) + 1);
  const live = () => {
    if (mine.loop !== loop) return false;
    if (!replaced()) return true;
    mine.loop += 1;
    mine.retire();
    return false;
  };
  const report = (what) => (e) => { if (live()) mine.loopFailed(what, e); };
  const pair = (loops = { owner: view, polledAt: Date.now(), opening: false });
  mine.beat = Date.now();
  cx.spawn(async (cx) => {
    if (!live()) return;
    mine.cx = cx;
    await claimBuild(cx);
    while (live() && !mine.loaded) {
      mine.beat = Date.now();
      await mine.load().catch(report("load"));
      if (live() && !mine.loaded) await cx.sleep(TICK_MS);
    }
    while (live()) {
      mine.beat = Date.now();
      await mine.tick().catch(report("tick"));
      if (!live()) return;
      await pollBackgroundHandoffs(Date.now(), live).catch(report("pilot watch"));
      if (!live()) return;
      mine.version += 1;
      await cx.sleep(TICK_MS);
    }
  }, { owner: null });
  cx.spawn(async function clickLoop(cx) {
    await claimBuild(cx);
    while (live()) {
      pair.opening = true;
      await followClick(mine, cx).finally(() => { pair.opening = false; });
      if (live()) mine.look().catch(() => {});
      pair.polledAt = Date.now();
      await cx.sleep(CLICK_POLL_MS);
    }
  }, { owner: null });
}

const ASK_HINT = "What should the workflow do?";
const RUN_WORDS = { running: "running", needs: "needs you", done: "done", stopped: "stopped" };

export default class AgentFlows extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (p.runner) {
      this.block = true;
      this.overlay = p.overlay ?? null;
      if (checking()) return;
      runnerShown(this);
      cx.spawn((cx) => this.watchBlock(cx));
      return;
    }
    if (p.settings) {
      this.settings = new Settings(p.settings, p.overlay);
      this.settings.init(cx);
      return;
    }
    if (p.chat) {
      this.chat = new ChatHead(p.chat, p.overlay);
      this.chat.init(cx);
      return;
    }
    if (p.node) {
      this.nodeDialog = new NodeDialog(p.node, p.overlay);
      this.nodeDialog.init(cx);
      return;
    }
    if (!checking()) cx.spawn(async (cx) => {
      await loadAgents();
      cx.notify();
      await cx.sleep(1000);
      cx.notify();
    });
    this.canvas = p.canvas ?? null;
    this.born = Date.now();
    this.creating = p.overlay && !this.canvas ? new NewCanvas({ dir: workflowsDir(), examples: `${appHome()}/mods/${MOD}/examples`, overlay: p.overlay, space: p.space }) : null;
    if (this.creating) {
      if (!checking()) cx.spawn(async (cx) => { await this.creating.load().catch(() => {}); cx.notify(); });
      return;
    }
    this.home = !this.canvas;
    this.focus = cx.focus_handle();
    this.editor = new Editor({
      dir: workflowsDir(),
      nodesDir: `${dataDir()}/nodes`,
      examples: `${appHome()}/mods/${MOD}/examples`,
      canvas: this.canvas,
      pilot: () => pilotFor(this.canvas ?? "", this.canvas ? this.editor?.history.now : null),
      onRun: (slug, request) => this.askRun(slug, request),
      runsDir: `${dataDir()}/runs`,
      runner: () => runner,
      prs: () => prs,
      runsLoaded: () => Boolean(runner?.loaded),
      route: (x) => (x.start ? runner.start(x.start) : runner.serial(() => runner.act(x))),
      sharePilot: () => { if (this.canvas) this.shareCanvas(); },
    });
    /** What the first passes of a canvas's view still do (see firstLoad): "load", then "poll", then null. */
    this.first = this.canvas && !checking() ? "load" : null;
    this.canvases = [];
    this.confirmDelete = null;
    this.seen = -1;
    this.runAsk = null;
    this.error = "";
    keepRunner(cx, this);
    this.editor.prepare();
    if (checking()) return;
    if (this.canvas) mountedViews.add(this);
    if (this.canvas && !keysBound) keysBound = (cx.bind_keys?.(pilotBindings()) ?? 0) > 0;
    started = true;
    this.followCommands(cx);
    if (this.home) this.loadCanvases(cx);
    this.keepLoop(cx);
    cx.spawn((cx) => this.startWithHerdr(cx));
  }

  /**
   * Registers the window that starts the runner with Herdr (see startup.js), a second after this canvas or the Agent
   * Flows tab opened: at a start of Herdr and after a reload, the window that is there already shows in that time.
   */
  async startWithHerdr(cx) {
    await cx.sleep(REDRAW_MS);
    if (!this.over()) await register(readConfig).catch((e) => runner?.problem(`start with Herdr: ${e.message}`));
  }

  /**
   * The task of a view with the props `{"runner": true}`, which shows nothing: it only keeps the runner going. It is the
   * kept window of startup.js, or a block that a person added to a layout. Herdr shows it when it opens, also with
   * another space in front, so the runs go on before a tab of the mod shows. A window reads config.json first, and starts
   * no runner when it must go. The loop never waits on that read: a layout switch can leave one without an answer.
   */
  async watchBlock(cx) {
    await Promise.race([this.checkWindow(), cx.sleep(REDRAW_MS)]);
    while (!this.over() && !this.left) {
      keepRunner(cx, this);
      await cx.sleep(REDRAW_MS);
      this.checkWindow();
    }
  }

  /** Closes this view's window when it must go (unwanted in startup.js). A block of a layout stays. */
  async checkWindow() {
    if (!(await unwanted(readConfig)) || !this.overlay || this.left || this.over()) return;
    this.left = true;
    closeWindow(this.overlay);
  }

  /** Whether this view's tasks must stop: it closed, or a newer build started its loops, which these can outlive (see replaced). */
  over() {
    return this.closed || replaced();
  }

  /**
   * Checks the runner and this view's loop each second, in a task that waits on nothing but its own timer. After a
   * reload of the mod, a layout switch or the close of another tab can cancel a file or process call, or the sleep, that
   * a view's loop waits on; that wait never ends, and the loop with its own check of the runner stops there. The newest
   * such task of a view is the one that goes on. The time by which its own timer was late does not count as time that the
   * loop took: the app was paused, as in a sleep of the Mac, or its timers were slow. It also counts the time that a
   * send of the pilot's cards waits, for a hidden view too (see sending.js), and tends the text fields (tendFields).
   */
  async watchRunner(cx) {
    const watch = (this.watch = { beat: Date.now() });
    while (!this.over() && this.watch === watch) {
      await cx.sleep(REDRAW_MS);
      if (this.over() || this.watch !== watch) return;
      const now = Date.now();
      if (this.loop) this.loop.beat = Math.min(now, this.loop.beat + Math.max(0, now - watch.beat - REDRAW_MS));
      watch.beat = now;
      this.editor.pilot.countSend(now);
      keepRunner(cx, this);
      this.keepLoop(cx);
      this.tendFields(cx);
    }
  }

  /**
   * Makes the canvas's reply fields, and makes each text state that Herdr released again. Only watchRunner calls it: a
   * pass can go on inside a call of another view, whose close would then release the states made in it (see
   * textstate.js). An error shows once in the list of problems.
   */
  tendFields(cx) {
    try {
      const asked = this.tendAsk();
      if (this.editor.tendFields() || asked) cx.notify();
      this.fieldError = "";
    } catch (e) {
      if (e.message !== this.fieldError) runner?.problem(`${this.canvas ?? "Agent Flows tab"}: ${e.message}`);
      this.fieldError = e.message;
    }
  }

  /**
   * Starts this view's loop of passes and the task that watches it (watchRunner), or takes the place of one that
   * stopped: the one way in for init, watchRunner and render. A loop stopped when it ended, when its sleep did not come
   * back for SLEEP_STALL_MS, or when a step of its pass took longer than its limit: CALL_MS, and twice the last limit
   * after each loop that was replaced before a pass ended, so that slow calls still get done. Only the newest loop does
   * work. When the watch itself made no check for PASS_GAP_MS, the app was paused or the watch stopped too: a new watch
   * starts, and the loop gets its full time again.
   */
  keepLoop(cx) {
    if (checking() || this.over()) return;
    const now = Date.now(), was = this.loop;
    if (!this.watch || now - this.watch.beat > PASS_GAP_MS) {
      this.watch = { beat: now };
      if (was) was.beat = now;
      cx.spawn((cx) => this.watchRunner(cx));
    }
    if (was && now - was.beat < (was.ended ? REDRAW_MS : was.sleeps ? SLEEP_STALL_MS : was.limit)) return;
    const loop = (this.loop = { beat: now, sleeps: false, ended: false, tick: was?.tick ?? 0, limit: was && !was.sleeps && !was.ended ? Math.min(was.limit * 2, STALL_MAX_MS) : CALL_MS });
    cx.spawn((cx) => this.runLoop(cx, loop, Boolean(was)));
  }

  /**
   * The passes of `loop`, one a second, while it is the view's newest loop. An error of a pass shows once in the list of
   * problems, and the next pass runs after the sleep. A loop that takes the place of another starts with a sleep of 0,
   * as render may have started it, and a pass may not run inside render.
   */
  async runLoop(cx, loop, again = false) {
    const live = () => {
      if (this.loop !== loop || this.over()) return false;
      loop.beat = Date.now();
      return true;
    };
    const sleep = async (ms) => {
      loop.sleeps = true;
      await cx.sleep(ms);
      loop.sleeps = false;
    };
    try {
      if (again) await sleep(0);
      while (live()) {
        try {
          await this.pass(cx, loop.tick, live, loop.limit);
          loop.limit = CALL_MS;
          this.passError = "";
        } catch (e) {
          if (!live()) return;
          if (e.message !== this.passError) runner?.problem(`${this.canvas ?? "Agent Flows tab"}: ${e.message}`);
          this.passError = e.message;
        }
        if (!live()) return;
        loop.tick += 1;
        await sleep(REDRAW_MS);
      }
    } finally {
      loop.ended = true;
    }
  }

  /**
   * One pass of the view's loop, each second. Each pass starts the runner when there is none, or its loops when their
   * owner closed or they stopped, and opens the target of a click on a notification. The first pass of a build of the
   * mod loads the agent list when a view has not, such as a view that Herdr reloaded in place after a save. Clicks,
   * asks from other mods and the canvas share count always; the rest (the pilot's state, now.md, a redraw) only while
   * the view shows, because a hidden tab or window needs none of it, and the next pass after it shows again catches up.
   * It ends with GONE at its next step once `live()` is false: a newer loop's pass does the work then. `limit` is how
   * long a step may take (see keepLoop). The first pass opens the canvas file, also while the view is hidden.
   */
  async pass(cx, tick, live = () => true, limit = CALL_MS) {
    const on = stepsWhile(live);
    if ((!started || (!hasAgents() && tick > 0 && tick % 10 === 0)) && !checking()) {
      started = true;
      loadAgents().then(() => cx.notify(), () => {});
    }
    keepRunner(cx, this);
    this.editor.prepare();
    await on(followClick(runner, cx));
    this.editor.prepare();
    if (this.followAsk(cx)) cx.notify();
    if (this.canvas) this.shareCanvas();
    if (this.first) await on(this.firstLoad(cx, on, live, limit));
    if (!this.shown()) {
      if (this.canvas && tick % 2 === 0) await on(this.watchHidden(on, live, limit).catch(() => {}));
      return;
    }
    this.hiddenState = undefined;
    if (this.canvas) clearPilotAlert(this.canvas);
    if (this.canvas && runner?.loaded && this.tabShows()) prCache().check(this.editor.canvasRuns(), runner.list());
    if (this.canvas && prs && prs.version !== this.seenPrs) {
      this.editor.prepare();
      this.seenPrs = prs.version;
      cx.notify();
    }
    if (this.home && tick % 5 === 4) this.loadCanvases(cx);
    if (this.home && tick % PROCS_PASSES === 0 && this.homeShown()) await on(this.readProcs(cx, live, limit));
    const pv = this.editor.pilot;
    const moved = await on(pv.poll(live, limit).catch((e) => {
      if (e === GONE) return false;
      pv.error = e.message;
      return true;
    }));
    if (this.canvas) this.shareCanvas();
    if (moved || pv.phase === "working" || pv.result === "background") cx.notify();
    if (this.canvas && tick % 3 === 0) await on(this.writeNow(pv, on).catch(() => {}));
    if (runner && runner.version !== this.seen) {
      this.editor.prepare();
      this.seen = runner.version;
      cx.notify();
    }
  }

  /**
   * Opens the canvas file and polls the pilot once, in the view's first pass. A reload of the mod can strand a file call
   * of the load: the pass of the next loop then does the load again, and the old one changes nothing more. A load that
   * ends, also with an error, is not done again: the error goes in the list of problems once.
   */
  async firstLoad(cx, on, live, limit) {
    if (this.first === "load") {
      await this.editor.load(on).catch((e) => {
        if (e === GONE) throw e;
        runner?.problem(`canvas: ${e.message}`);
      });
      this.first = "poll";
      cx.notify();
    }
    await on(this.editor.pilot.poll(live, limit).catch(() => {}));
    this.first = null;
    cx.notify();
  }

  /**
   * Reads the processes of every run for the Agent Flows tab, from a pass while the tab shows: one ps, an hc get for a
   * terminal not seen yet, and one lsof for the orphan candidates. A read that fails keeps the last one and shows why.
   * Reads run one at a time, and a read that waits on a call that never settles is dropped (see queue.js).
   */
  async readProcs(cx, live, limit) {
    if (!runner?.loaded) return;
    try {
      await (this.procReads ??= new Queue()).run(async (on) => {
        const all = spaces() ?? [];
        const list = await on(readProcesses(runner.list(), { spaceOf: (r) => all.find((s) => s.id === runner.spaceId(r)) ?? null, panes: panes() ?? [], on }));
        this.procs = new Map(list.map((e) => [e.id, e]));
        if (!list.some((e) => e.groups.some((g) => g.address === this.chatAsk && g.parked))) this.chatAsk = null;
      }, live, limit);
      this.procsError = "";
    } catch (e) {
      if (e === GONE) return;
      this.procsError = e.message;
    }
    cx.notify();
  }

  /**
   * While the canvas tab is hidden, watches Herdr's status for its pilot's terminal, and posts a notification when the
   * pilot starts to wait for you or ends a turn with a new answer or a plan. While the pilot works, and for HIDDEN_READ_MS
   * after its status changed, it also reads its transcript: Esc stops a turn, and Herdr can go on to say "working", as
   * while a subagent of Claude Code runs. Each Esc gives one notification, once no work of that turn runs. A click
   * opens the canvas (see notices.js), where the prompt box shows the question, the plan or the answer. A status counts
   * as seen once its notification is out, so that a pass which takes the place of a stopped one posts it.
   */
  async watchHidden(on = plain, live, limit) {
    const pv = this.editor.pilot, s = pv.session();
    const i = s ? await on(s.info(undefined, null, on).catch(() => null)) : null;
    const st = i?.state === "live" ? i.statusInfo : null;
    const state = st?.state ?? null;
    const was = this.hiddenState, first = was === undefined;
    if (first || state !== was) this.hiddenAt = Date.now();
    if (was !== undefined && state !== was) {
      await this.noteHidden(pv, s, st, state, was, on, live, limit).catch((e) => {
        if (e !== GONE) this.hiddenState = state;
        throw e;
      });
    } else if (s && st && (state === "working" || pv.result === "background" || Date.now() - this.hiddenAt < HIDDEN_READ_MS)) {
      await on(pv.follow(s, st, live, limit).catch(() => {}));
    }
    this.hiddenState = state;
    const stop = pv.result === "stopped" && pv.live?.state === "stopped" ? pv.live : null;
    if (stop && !first && stop.id !== this.hiddenStop) {
      const note = stoppedNote(this.editor.history.now?.name || this.canvas, stop);
      this.notifyPilot(note.title, note.body, note.level, note);
    }
    if (stop || first) this.hiddenStop = stop?.id ?? null;
  }

  /** Posts what a change of a hidden canvas's pilot from status `was` to `state` calls for (see watchHidden). */
  async noteHidden(pv, s, st, state, was, on, live, limit) {
    const flow = this.editor.history.now;
    const name = flow?.name || this.canvas;
    if (state === "blocked") {
      const detail = st?.msg ? st : (await on(s.statusDetail?.().catch(() => null))) ?? st;
      const screen = !detail?.msg ? await on(s.screen?.().catch(() => "")) : "";
      const rt = await on(pilotRuntime(s, flow?.pilot?.runtime));
      const body = blockedBody(rt, detail, screen);
      return this.notifyPilot(`The pilot of ${name} waits for you`, body, "warning", { kind: "blocked", key: `blocked:${body}` });
    }
    if (state === "error") {
      await on(pv.follow(s, st, live, limit).catch(() => {}));
      const a = pv.live?.state === "error" ? pv.live.agent : null;
      if (a) {
        const body = `${a.kind === "limit" ? a.text : shortError(a.text)}. Try again from the canvas.`;
        this.notifyPilot(`The pilot of ${name} stopped on ${a.kind === "limit" ? "a usage limit" : "an API error"}`, body, "error", { kind: "error", key: `error:${body}` });
      }
      return;
    }
    clearPilotAlert(this.canvas);
    if (was !== "working" || (state !== "done" && state !== "idle")) return;
    await on(pv.follow(s, st, live, limit).catch(() => {}));
    this.shareCanvas();
    if (pv.live?.state === "plan") return this.notifyPilot(`The pilot of ${name} has a plan for you`, "Start it from the canvas.", "warning", { kind: "plan", key: `plan:${pv.live.plan ?? ""}` });
    if (pv.unread && !bgHandoffs.has(this.canvas)) {
      const prev = pilotNotified.get(this.canvas);
      if (prev?.kind === "result" && Date.now() - prev.at < 15000) return;
      this.notifyPilot(`The pilot of ${name} answered`, firstLine(pv.live.text), "info", { kind: "answered", key: `answered:${pv.live.at ?? firstLine(pv.live.text)}` });
    }
  }

  /** Posts a notification about this canvas's pilot, deduplicated with the background watch (see notifyCanvasPilot). */
  notifyPilot(title, body, level, { kind = "info", key = `${kind}:${title}:${body}` } = {}) {
    return notifyCanvasPilot(this.canvas, this.editor.history.now, { kind, key, title, body, level });
  }

  /**
   * Whether this view shows: the window is visible, and one of the canvas's tabs (see modTabs) is the tab its space
   * shows in the space that shows. A view cannot read its own pane, so with 2 tabs of one canvas both views count as
   * shown while either tab shows: seen.json keeps a send from going out twice. A canvas with no tab found counts as
   * shown.
   */
  shown() {
    if (appWindow()?.visible === false) return false;
    if (!this.canvas) return true;
    const tabs = this.editor.pilot.modTabs();
    if (!tabs.length) return true;
    const space = (spaces() ?? []).find((s) => s.tabs.some((t) => t.id === tabs[0].id));
    return Boolean(space?.active && tabs.some((x) => space.tabs.find((t) => t.id === x.id)?.active));
  }

  /**
   * Whether the canvas's tab is really in front in a visible window. shown() also says yes when it finds no tab; this
   * one says no, as it starts reads from GitHub.
   */
  tabShows() {
    const ids = this.editor.pilot.modTabs().map((x) => x.id);
    return appWindow()?.visible === true && (spaces() ?? []).some((s) => s.active && s.tabs.some((x) => x.active && ids.includes(x.id)));
  }

  /**
   * What Stop chat does on a parked chat terminal in a run's Processes section, also while the run works: it asks first,
   * then ends that one terminal in the runner's queue (runner.stopChat), shows a toast, and reads the processes again.
   */
  chatProps(run) {
    return {
      asking: this.chatAsk ?? null,
      ending: this.chatEnding ?? null,
      onStop: (g, cx) => { this.chatAsk = g.address; cx.notify(); },
      onCancel: (_g, cx) => { this.chatAsk = null; cx.notify(); },
      onConfirm: (g, cx) => {
        this.chatAsk = null;
        this.chatEnding = g.address;
        cx.spawn(async (cx) => {
          try {
            await runner.serial(() => runner.stopChat(run.id, g.node, g.address));
            runner.toast(`Agent Flows: stopped the ${g.title}'s parked chat in ${run.name} #${run.number}`, "success");
          } catch (e) {
            runner.toast(`Agent Flows: ${e.message}`, "error");
          }
          this.chatEnding = null;
          await this.readProcs(cx);
        });
        cx.notify();
      },
    };
  }

  /**
   * What End processes does in a run's Processes section: it asks first, then ends the run's processes in the runner's
   * queue (runner.endProcesses), shows a toast, and reads the processes again.
   */
  endProps(run, entry) {
    return {
      chat: this.chatProps(run),
      confirming: this.procsAsk === run.id,
      ending: this.procsEnding === run.id,
      onEnd: (_e, cx) => { this.procsAsk = run.id; cx.notify(); },
      onCancel: (_e, cx) => { this.procsAsk = null; cx.notify(); },
      onConfirm: (_e, cx) => {
        this.procsAsk = null;
        this.procsEnding = run.id;
        cx.spawn(async (cx) => {
          try {
            await runner.serial(() => runner.endProcesses(run.id));
            runner.toast(`Agent Flows: ended the processes of ${run.name} #${run.number}`, "success");
          } catch (e) {
            runner.toast(`Agent Flows: ${e.message}`, "error");
          }
          this.procsEnding = null;
          await this.readProcs(cx);
        });
        cx.notify();
      },
    };
  }

  /**
   * Whether the Agent Flows tab shows: its pane's tab (props().pane, else a tab named "Agent Flows" with this mod's
   * pane) is the active tab of the active space. True when no such tab is found.
   */
  homeShown() {
    const all = panes() ?? [], list = spaces() ?? [];
    const own = props()?.pane;
    const tabOf = (id) => list.flatMap((s) => s.tabs.map((t) => ({ space: s, tab: t }))).find((x) => x.tab.id === id);
    const mine = own ? all.filter((p) => p.pane === own) : all.filter((p) => p.mod === MOD && tabOf(p.tab)?.tab.name === "Agent Flows");
    if (!mine.length) return true;
    return mine.some((p) => {
      const at = tabOf(p.tab);
      return Boolean(at?.space.active && at.tab.active);
    });
  }

  /** Herdr calls this when the view goes: the text states of its dialogs and its editor go with it. */
  async close(cx) {
    this.closed = true;
    mountedViews.delete(this);
    if (loops?.owner === this) loops.owner = null;
    this.settings?.release();
    this.creating?.release();
    this.nodeDialog?.release();
    this.chat?.release();
    this.editor?.release();
    this.lastAsk?.release();
    if (this.block) await runnerClosed(this, cx);
  }

  /**
   * Applies what a settings dialog this canvas opened saved, and what a chat header asked, such as the pilot's
   * settings: both are other views, which write a shared value, and Herdr draws every mod again when one changes. Runs
   * from render, so the work goes to a task: render may not change the view. When a dialog of this canvas closes in any
   * way and opens no other dialog (DIALOG_CLOSED), the canvas takes the keys again. When the pilot's chat closes, the
   * answers it showed count as seen at once.
   */
  followShared(cx) {
    const closed = shared(DIALOG_CLOSED);
    if (closed?.token && closed.canvas === this.canvas && closed.token !== this.closedToken && closed.at > (this.born ?? 0)) {
      this.closedToken = closed.token;
      if (!closed.next) this.editor.focusLater(cx);
      if (closed.pilot) cx.spawn(async () => this.shareCanvas());
    }
    const saved = shared(SAVED);
    if (saved?.token && saved.token === this.editor.settingsToken && saved.token !== this.applied) {
      this.applied = saved.token;
      cx.spawn(async (cx) => { if (this.editor.applySettings(saved, cx)) cx.notify(); });
    }
    const did = shared(NODE_ACT);
    if (did?.canvas === this.canvas && did.at > (this.nodeActed ?? this.born ?? 0)) {
      this.nodeActed = did.at;
      if (did.act?.action === "open-switch") {
        cx.spawn(async (cx) => {
          const run = runner?.runs.get(String(did.act.run));
          if (run) this.editor.openNodeSettings(did.act.node, { run });
          cx.notify();
        });
      } else {
        cx.spawn(async (cx) => {
          const said = await runner?.serial(() => runner.act(did.act)).then(() => null, (e) => e);
          if (did.act?.action === "approve") setShared(NODE_DID, { at: did.at, error: runner ? said?.message ?? "" : "The runner has not started yet. Try again.", changed: Boolean(said?.changed) });
          if (said && !said.changed) runner.toast(said.message, "error");
          this.editor.prepare();
          cx.notify();
        });
      }
    }
    const show = shared(SHOW);
    if (show?.notice && show.canvas === this.canvas && show.at !== this.shownAsk && Date.now() - show.at < CLICK_MS) cx.spawn(async (cx) => { if (this.followAsk(cx)) cx.notify(); });
    const ask = shared(CHAT_ASK);
    if (ask?.canvas === this.canvas && ask.at > (this.chatAsked ?? this.born ?? 0)) {
      this.chatAsked = ask.at;
      if (ask.action === "pilot-settings") cx.spawn(async (cx) => { this.editor.openPilotSettings(); cx.notify(); });
      if (ask.action === "continue" && runner) {
        cx.spawn(async (cx) => {
          await runner.serial(() => runner.act({ action: "continue", run: ask.run, node: ask.node, text: ask.text })).catch((e) => runner.toast(e.message, "error"));
          this.editor.prepare();
          cx.notify();
        });
      }
      if (ask.action === "reopen" && runner?.runs.get(String(ask.run))) {
        cx.spawn(async (cx) => {
          try {
            await runner.serial(() => runner.reopen(runner.runs.get(String(ask.run))));
            this.editor.showRunAgent(runner.runs.get(String(ask.run)), ask.node, cx);
          } catch (e) {
            runner.toast(`Agent Flows: the worktree was not made again: ${e.message}`, "error");
          }
          this.editor.prepare();
          cx.notify();
        });
      }
    }
  }

  /**
   * Takes the commands Herdr gives this copy of the mod, the one in front: "pilot" shows or parks this canvas's pilot,
   * the others (approve, stop) go to the runner. Each view waits for its own, because Herdr gives a command to one copy.
   */
  followCommands(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        const name = await nextCommand();
        if (name === "pilot") {
          if (this.canvas) this.editor.pilot.showTerminal(cx);
          continue;
        }
        if (name === "focus") continue;
        await runner?.command(name).catch((e) => runner?.toast(e.message, "error"));
        cx.notify();
      }
    });
  }

  loadCanvases(cx) {
    cx.spawn(async (cx) => {
      this.canvases = await listCanvases(workflowsDir()).catch(() => this.canvases);
      cx.notify();
    });
  }




  /**
   * Makes the text fields of dialog `d` again that Herdr released, in a task, as render may make no text state. A dialog
   * has no loop of passes, so its draw asks for it. One task at a time: a draw while it runs starts no other.
   */
  mendDialog(d, cx) {
    if (this.mending === d) return;
    this.mending = d;
    cx.spawn(async (cx) => {
      try {
        await cx.sleep(0);
        if (!this.closed && d.fields.mend().length) cx.notify();
      } finally {
        this.mending = null;
      }
    });
  }

  /** Draws the view. Each draw also checks this view's loop, for when both the loop and its watch stopped. */
  render(cx) {
    if (this.block) return div();
    const t = theme();
    const dialog = this.settings ?? this.chat ?? this.nodeDialog ?? this.creating;
    if (dialog) {
      if (dialog.fields?.dead().length) this.mendDialog(dialog, cx);
      return dialog.render(t);
    }
    if (this.loop) this.keepLoop(cx);
    if (this.canvas) {
      this.followShared(cx);
      this.editor.followGit(cx);
    }
    if (this.canvas) {
      const root = v_flex().id("root").size_full().min_h(0).bg(t.background).text_color(t.foreground).relative();
      const { counts, menu: rows } = this.editor.index, menu = this.runsPill(t, counts);
      root.child(div().flex_1().min_h(0).child(this.editor.render(t, this.focus, menu, cx)));
      const at = this.editor.namesWidth();
      if (this.runsOpen && menu) root.child(this.runsMenu(t, rows, Math.max(8, Math.min(at, (this.editor.size?.width ?? 800) - 388))));
      return root.when(Boolean(this.runAsk), (x) => x.child(this.runDialog(t)));
    }
    const runs = runner?.list() ?? [];
    const root = v_flex().id("root").size_full().min_h(0).bg(t.background).text_color(t.foreground).p(24).gap(16).overflow_y_scroll().relative();
    if (this.home) {
      root.child(h_flex().items_center().gap(10)
        .child(div().text_size(18).font_weight(600).child("Agent Flows"))
        .child(div().flex_1())
        .child(button("home-new-canvas", "New canvas", () => command("mod.open", { name: MOD }), { solid: true, tooltip: "Make a canvas in the space in front" })));
      root.child(this.canvasList(t, runs));
    }
    if (runs.length) root.child(label("Runs"));
    for (const run of runs) {
      root.child(this.runRow(run, t));
      const entry = this.home ? this.procs?.get(run.id) : null;
      if (entry) root.child(processSection(t, entry, this.endProps(run, entry)));
    }
    if (this.home && this.procsError) root.child(div().text_size(12).text_color(t.blocked).child(`Processes: ${this.procsError}`));
    for (const p of runner?.problems ?? []) root.child(div().text_size(12).text_color(t.blocked).child(p));
    if (this.confirmDelete) root.child(this.deleteDialog(t));
    return root;
  }

  /**
   * The runs menu's button in the canvas's top bar: how many runs of this canvas run or need you (see runCounts), else
   * "Runs". Null while the canvas has no run.
   */
  runsPill(t, { all, needs, running }) {
    if (!all) return null;
    const words = needs ? `● ${needs} need${needs === 1 ? "s" : ""} you` : running ? `◐ ${running} running` : "Runs";
    const ink = needs ? t.blocked : running ? t.working : t.muted;
    return button("runs-menu", h_flex().gap(6).items_center().child(div().text_color(ink).child(words)).child(div().text_color(t.muted).child("▾")),
      (_e, cx) => { this.runsOpen = !this.runsOpen; cx.notify(); }, { on: this.runsOpen, down: true, tooltip: "This canvas's runs" });
  }

  /**
   * The runs menu: every run of this canvas in a list that scrolls, from the editor's `rows` (see menuRows), then All
   * runs, which opens the Agent Flows tab. Herdr asks only for the rows on the screen, so its work does not grow with
   * the runs. A click on a run opens its section, and one on a pull request opens that in the browser.
   */
  runsMenu(t, rows, left) {
    const close = (cx) => { this.runsOpen = false; cx.notify(); };
    const list = v_flex().absolute().top(44).left(left).w(Math.min(380, (this.editor.size?.width ?? 800) - 16)).p(4).gap(2).rounded(10).bg(t.popover ?? t.background).border(1).border_color(t.border).shadow_lg()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_scroll_wheel((_e, cx) => cx.stop_propagation());
    const row = ({ h, run: r, pr, cols }) => {
      if (pr) return div().w_full().h(h).child(h_flex().w_full().h(22).px(10).gap(6).items_center().rounded(6).text_size(11.5).cursor_pointer().hover((x) => x.bg(t.hover)).children(prCells(t, pr, 1, cols)));
      const rests = r.status === "running" && Boolean(workLine(r)?.rests);
      const ink = r.status === "needs" ? t.blocked : rests ? t.muted : r.status === "running" ? t.working : r.status === "done" ? t.done : t.muted;
      const mark = rests ? "○" : { needs: "●", running: "◐", done: "✓", stopped: "■" }[r.status] ?? "";
      return v_flex().w_full().h(h).px(10).gap(2).justify_center().rounded(6).cursor_pointer().hover((x) => x.bg(t.hover))
        .child(div().text_size(12.5).font_weight(600).whitespace_nowrap().overflow_hidden().text_ellipsis().child(oneLine(`#${r.number} ${r.text.slice(0, 300)}`)))
        .child(div().text_size(11.5).text_color(ink).whitespace_nowrap().child(`${mark} ${this.runState(r)} · ${r.where === "folder" ? "canvas folder" : "worktree"}`));
    };
    const heights = rows.map((r) => r.h), tall = heights.reduce((a, h) => a + h, 0);
    const room = Math.max(96, Math.min(560, (this.editor.size?.height ?? 600) - 150));
    list.child(div().relative().w_full().h(Math.min(tall, room))
      .child(v_virtual_list("runs-list", rows.length, heights, (i) => rows[i].key, (range) => rows.slice(range.start, range.end).map(row)).size_full()
        .on_item_click((key, cx) => {
          const hit = this.editor.index.menu.find((r) => r.key === key);
          if (hit?.pr) cx.open_url(hit.pr.url);
          else if (hit) { this.editor.focusRun(hit.run.id, cx); close(cx); }
        }))
      .when(tall > room, (el) => el.child(Scrollbar.vertical("runs-list").absolute().inset_0())));
    list.child(div().h(1).my(2).bg(t.border));
    list.child(h_flex().id("runs-all").h(30).px(10).items_center().rounded(6).cursor_pointer().text_size(12.5).text_color(t.muted).hover((x) => x.bg(t.hover))
      .child("All runs").on_click((_e, cx) => { command("tab.new", { name: "Agent Flows", mod: MOD }); close(cx); }));
    return div().absolute().inset_0().on_mouse_down("left", (_e, cx) => close(cx)).child(list);
  }

  /** What a run waits on or does now, in a few words; a done or stopped run gives its status. */
  runState(run) {
    if (!ACTIVE.includes(run.status)) return RUN_WORDS[run.status] ?? run.status;
    const waiting = run.flow.nodes.filter((d) => run.nodes[d.id].state === "needs" || run.nodes[d.id].asks || (d.kind === "gate" && run.nodes[d.id].state === "waiting")).map((d) => titleOf(d));
    return waiting.length ? `${waiting[0]} waits` : workLine(run)?.text ?? RUN_WORDS[run.status];
  }

  /**
   * Shows what SHOW asks of this canvas. A click on a notification (`notice`) brings the run's node and its card into
   * view, see followNotice. Another ask, such as a run row in another mod's sidebar, opens the run in its workflow's box;
   * with a node, also that agent's chat, and with `pilot` the pilot's chat. Herdr keeps shared values, so such an ask
   * from before this view opened is old and does not count.
   */
  followAsk(cx) {
    const want = shared(SHOW);
    if (!this.canvas || !want || want.canvas !== this.canvas || want.at === this.shownAsk) return false;
    if (want.notice) return this.followNotice(want, cx);
    if (want.at < this.born) return false;
    this.shownAsk = want.at;
    if (want.pilot) {
      this.editor.pilot.showTerminal(cx);
      return true;
    }
    const run = runner?.runs.get(String(want.run));
    if (!run) return false;
    this.editor.focusRun(run.id, cx);
    if (want.node) this.editor.showRunAgent(run, want.node, cx);
    return true;
  }

  /**
   * Shows the target of a click on a notification: the run's node with its card, or the prompt box for the pilot, with
   * no chat. The click may have opened this view, so its ask can be older than the view; it waits for the canvas file,
   * the canvas's size and the saved runs, for CLICK_MS at most.
   */
  followNotice(want, cx) {
    if (Date.now() - want.at > CLICK_MS) return false;
    if (!this.editor.ready || (want.run && !runner?.loaded)) return false;
    this.shownAsk = want.at;
    this.runsOpen = false;
    if (want.run && runner.runs.has(String(want.run))) this.editor.focusRun(want.run, cx, want.node);
    return true;
  }

  /** From the Agent Flows tab: opens the run's canvas, which then opens the run's section in its workflow's box. */
  showRun(run, cx) {
    const c = this.canvases.find((x) => x.slug === run.canvas);
    if (!c) return runner?.toast(`Run #${run.number} has no canvas open here.`, "warning");
    cx.spawn(async (cx) => {
      await openCanvas(c, workflowsDir(), cx).catch((e) => runner?.toast(e.message, "error"));
      setShared(SHOW, { canvas: c.slug, run: run.id, at: Date.now() });
      cx.notify();
    });
  }

  /**
   * Shares this canvas tab's slug, its pilot's terminal and whether the pilot rests on an answer you have not seen as
   * `agent-flows.canvas.<tab id>`, so that another mod's sidebar can draw the pilot under the canvas and count the
   * answer. First it counts what the pilot's chat showed as seen. It runs in each pass, right after each read of the
   * pilot, and at once when you act on an answer. `unread` comes from the canvas's session and not from this view, as
   * the views of one canvas share one key: a view that is behind writes the same value. Only a change is shared.
   */
  shareCanvas() {
    const pv = this.editor.pilot, s = pv.session();
    pv.seeShown(appWindow()?.visible === true, shared(DIALOG_CLOSED));
    const pane = pv.modPane();
    const tab = pane && (panes() ?? []).find((p) => p.pane === pane)?.tab;
    if (!tab) return;
    const key = sharedKey(`canvas.${tab}`), was = shared(key);
    const value = { canvas: this.canvas, pilot: s?.terminal ?? null, unread: isNew(s, s?.answerAt) };
    if (was && Object.keys(value).every((k) => was[k] === value[k])) return;
    setShared(key, value);
  }

  /**
   * Keeps the pilot's now.md current while the canvas tab is open: the canvas's workflows and its runs, which the pilot
   * reads for a request typed in its terminal. Writes only when the text changed, and nothing until the runner has read
   * the saved runs: now.md keeps the text from before, which a pilot reads in place of "None yet.".
   */
  async writeNow(pv, on = plain) {
    const s = pv.session();
    const flow = this.editor.history.now;
    if (!s || !this.editor.slug || !runner?.loaded) return;
    const text = nowText(flow, this.canvas, runner?.list() ?? [], workflowsOf(flow), runner?.deleted ?? []);
    if (text === this.nowWritten) return;
    await writeText(s.paths.now, text, undefined, on);
    this.nowWritten = text;
  }

  /** Opens the Run dialog for a workflow of the canvas; with no request, the dialog asks which one. */
  askRun(slug, request) {
    this.runAsk = { slug, request, text: this.newAsk(), where: "worktree", error: "" };
  }

  /** The text state of the Run dialog's request, with `typed`, in the place of the last one. */
  newAsk(typed = "") {
    this.lastAsk?.release();
    const text = this.lastAsk = TextareaState.new({ placeholder: ASK_HINT, rows: 3 });
    if (typed) text.set_value(typed);
    text.on("change", (_e, cx) => {
      const typed = this.runAsk?.text === text ? textIn(text, null) : null;
      if (typed === null) return;
      this.runAsk.typed = typed;
      cx.notify();
    });
    return text;
  }

  /** Makes the open Run dialog's request field again when Herdr released it, with its text; true when it did. */
  tendAsk() {
    if (!this.runAsk || !isDead(this.runAsk.text)) return false;
    this.runAsk.text = this.newAsk(this.runAsk.typed);
    return true;
  }

  /** The request typed in the Run dialog, as the run gets it: its branch in the dialog and in the runner is the same. */
  askedText() {
    return textIn(this.runAsk.text).trim();
  }

  /** The canvas folder's run that is still going, if one works there. */
  folderBusy(folder) {
    return this.editor.runs().find((r) => r.where === "folder" && r.folder === folder && ACTIVE.includes(r.status)) ?? null;
  }

  /** The Run dialog: which workflow when the canvas has several, the request, and where its agents work. */
  runDialog(t) {
    const a = this.runAsk;
    const f = this.editor.history.now;
    const flows = workflowsOf(f);
    const w = flows.find((x) => x.request === a.request);
    const own = w ? f.nodes.find((n) => n.id === w.request)?.folder : null;
    const place = own || f.folder;
    const busy = this.folderBusy(place);
    const radio = (on) => div().w(14).h(14).flex_none().rounded(7).border(1.5).border_color(on ? t.accent : t.border).flex().items_center().justify_center()
      .when(on, (x) => x.child(div().w(7).h(7).rounded(4).bg(t.accent)));
    const choice = (id, on, title, note, sub, disabled, pick) => h_flex().id(id).gap(10).p(10).items_start().rounded(8).bg(on ? t.hover : t.popover ?? t.background)
      .when(!disabled, (x) => x.cursor_pointer().on_click((_e, cx) => { a.where = pick; cx.notify(); }))
      .when(disabled, (x) => x.opacity(0.5))
      .child(radio(on))
      .child(v_flex().flex_1().min_w(0).gap(2).child(h_flex().gap(6).flex_wrap().child(div().text_size(13).child(title)).child(div().min_w(0).text_size(12).text_color(t.muted).overflow_hidden().text_ellipsis().whitespace_nowrap().child(note)))
        .child(div().text_size(12).text_color(t.muted).child(sub)));
    const name = w ? (flows.length > 1 ? `${f.name} · ${w.title}` : f.name) : f.name;
    const box = v_flex().w_full().max_w(520).p(22).gap(12).rounded(12).bg(t.popover ?? t.background).border(1).border_color(t.border).shadow_lg()
      .child(div().font_weight(600).text_size(16).child(w ? `Run ${flows.length > 1 ? w.title : f.name}` : "Run a workflow"));
    if (flows.length > 1) {
      box.child(label("Workflow")).child(h_flex().gap(6).flex_wrap()
        .children(flows.map((x) => pill(`run-pick-${x.request}`, x.title, x.request === a.request, (_e, cx) => { a.request = x.request; cx.notify(); }))));
    }
    box.child(label("Request"))
      .child(div().rounded(6).border(1).border_color(t.border).p(8).text_size(13).child(drawTextarea(a.text, () => hintText(ASK_HINT))))
      .child(label("Where its agents work"))
      .child(choice("run-in-worktree", a.where === "worktree", "A new worktree", branchOf(this.askedText(), runner?.nextNumber() ?? 1), "Its own copy of the repository. Runs at the same time do not touch each other.", false, "worktree"))
      .child(choice("run-in-folder", a.where === "folder", own ? "The workflow's folder" : "The canvas folder", place ?? "", busy ? `Run #${busy.number} works there now. One run at a time can use it.` : "Your files directly, on their branch. One run at a time can use it.", Boolean(busy), "folder"));
    if (a.error) box.child(div().text_size(12.5).text_color(t.blocked).child(a.error));
    box.child(h_flex().justify_end().gap(8)
      .child(button("run-cancel", "Cancel", (_e, cx) => { this.runAsk = null; cx.notify(); }))
      .child(button("run-start", "Start run", (_e, cx) => this.startRun(cx), { solid: true, disabled: !w || !this.askedText() })));
    return div().id("run-dialog").absolute().inset_0().bg("#00000066")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_scroll_wheel((_e, cx) => cx.stop_propagation())
      .child(v_flex().size_full().px(16).items_center().justify_center().child(box));
  }

  startRun(cx) {
    const a = this.runAsk;
    if (isDead(a.text)) return;
    a.error = "";
    const req = { canvas: a.slug, request: a.request, text: this.askedText(), where: a.where };
    runner.start(req).then(
      (run) => { this.runAsk = null; if (run && this.canvas) this.editor.focusRun(run.id, cx); cx.notify(); },
      (e) => { a.error = e.message; cx.notify(); },
    );
    cx.notify();
  }

  /** The canvases by space: each with its folder and its active runs. A click shows its tab; the trash deletes it. */
  canvasList(t, runs) {
    const box = v_flex().gap(2);
    if (!this.canvases.length) return box.child(div().text_size(13).text_color(t.muted).child("No canvas yet. A canvas is a tab where you draw a workflow of agents and run it. Press New canvas to make one."));
    let space = null;
    for (const c of this.canvases) {
      if (c.space !== space) {
        space = c.space;
        box.child(div().pt(10).pb(4).child(label(space || "No space")));
      }
      const active = runs.filter((r) => r.canvas === c.slug && (r.status === "running" || r.status === "needs")).length;
      box.child(h_flex().id(`canvas-${c.slug}`).h(38).px(12).gap(12).items_center().rounded(8).cursor_pointer().hover((x) => x.bg(t.hover))
        .child(div().text_color(t.accent).child("⑂"))
        .child(div().w(240).font_weight(600).whitespace_nowrap().overflow_hidden().text_ellipsis().child(c.name))
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted).whitespace_nowrap().overflow_hidden().text_ellipsis().child(c.folder))
        .child(div().text_size(12).text_color(active ? t.working : t.muted).child(active ? `${active} run${active === 1 ? "" : "s"}` : ""))
        .child(iconButton(`canvas-${c.slug}-delete`, "trash", "Delete canvas", (_e, cx) => { this.confirmDelete = c; cx.notify(); }))
        .on_click((_e, cx) => cx.spawn(async (cx) => { await openCanvas(c, workflowsDir(), cx).catch((e) => runner?.toast(e.message, "error")); cx.notify(); })));
    }
    return box;
  }

  /** Asks before a canvas is deleted. */
  deleteDialog(t) {
    const c = this.confirmDelete;
    const yes = (_e, cx) => {
      this.confirmDelete = null;
      cx.spawn(async (cx) => {
        await deleteCanvas(workflowsDir(), `${dataDir()}/deleted/workflows`, c).catch((e) => runner?.toast(e.message, "error"));
        this.loadCanvases(cx);
      });
      cx.notify();
    };
    return div().id("delete-dialog").absolute().inset_0().bg("#00000066").on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(v_flex().size_full().items_center().justify_center()
        .child(v_flex().w(400).p(20).gap(14).rounded(10).bg(t.popover ?? t.background).border(1).border_color(t.border).shadow_lg()
          .child(div().font_weight(600).text_size(15).child(`Delete "${c.name}"?`))
          .child(div().text_size(12.5).text_color(t.muted).child(`${c.slug}.json moves to deleted/workflows/ in Agent Flows' folder, and its tab closes. Its runs keep going.`))
          .child(h_flex().justify_end().gap(8)
            .child(button("delete-cancel", "Cancel", (_e, cx) => { this.confirmDelete = null; cx.notify(); }))
            .child(button("delete-ok", "Delete", yes, { danger: true })))));
  }



  /** One run in the list: its state, workflow, branch and what waits; a click opens its canvas at the run. */
  runRow(run, t) {
    const waiting = run.flow.nodes.filter((d) => run.nodes[d.id].state === "needs" || run.nodes[d.id].asks || (d.kind === "gate" && run.nodes[d.id].state === "waiting")).map((d) => titleOf(d));
    const work = workLine(run, { all: true }), rests = run.status === "running" && Boolean(work?.rests);
    const doneNote = run.status === "done"
      ? (run.expireBlockedAt ? "done · uncommitted changes" : run.releasedAt ? "done · released" : RUN_WORDS[run.status])
      : RUN_WORDS[run.status] ?? run.status;
    const what = !ACTIVE.includes(run.status) ? doneNote : waiting.length ? `${waiting.join(", ")} need${waiting.length === 1 ? "s" : ""} you` : work?.text ?? doneNote;
    const ink = run.status === "needs" ? t.blocked : rests ? t.muted : run.status === "running" ? t.working : run.status === "done" ? (run.expireBlockedAt ? t.blocked : run.releasedAt ? t.muted : t.done) : t.muted;
    const glyph = rests ? "○" : { needs: "●", running: "◐", done: "✓", stopped: "■" }[run.status] ?? "·";
    const row = h_flex().id(`run-row-${run.id}`).h(40).px(12).gap(12).items_center().rounded(8).cursor_pointer().hover((x) => x.bg(t.hover))
      .child(div().w(14).text_color(ink).child(glyph))
      .child(div().w(220).font_weight(600).child(`${run.name} #${run.number}`))
      .child(div().flex_1().min_w(0).text_size(13).text_color(ink).whitespace_nowrap().overflow_hidden().text_ellipsis().child(what))
      .child(div().text_size(12).text_color(t.muted).child(run.branch));
    if (run.status === "done" && run.releasedAt) {
      row.child(button(`run-reopen-${run.id}`, "Reopen", (e, cx) => {
        e?.stop_propagation?.();
        cx.spawn(async (cx) => {
          try {
            await runner.serial(() => runner.reopen(runner.runs.get(run.id) ?? run));
            this.showRun(runner.runs.get(run.id) ?? run, cx);
          } catch (err) {
            runner.toast(`Agent Flows: ${err.message}`, "error");
          }
          cx.notify();
        });
      }, { small: true, tooltip: "Reopen this run's space and reset its inactivity timer" }));
    }
    return row.on_click((_e, cx) => this.showRun(run, cx));
  }
}
