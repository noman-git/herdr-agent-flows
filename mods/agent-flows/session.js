// The pilot's session: one agent per canvas in a terminal that starts with no pane, in the canvas folder, with the
// runtime, model, effort and permission mode from config.json ("pilot": {...}). The canvas tab shows it in the chat
// dialog; closing the dialog leaves it running. The editor sends requests to it, reads its status file and stops its
// turn.

import { exec, hc, home, knownAgents, panes, run as command, terminals } from "herdr";
import { isDir, isFile, listDir, makeDir, readText, remove, writeText } from "./files.js";
import { parse } from "./flow.js";
import { uuid } from "./library.js";
import { gitPlace } from "./runner.js";
import { parseStatus, pilotArgv, pilotBrief, pilotName, pilotPaths, pilotPrompt, requestMessage, startMessage } from "./pilot.js";
import { TEMPLATES } from "./templates.js";
import { newWork } from "./runtimes/background.js";
import { isLinux } from "./platform.js";
import { DEFAULT_RUNTIME, RUNTIMES, adapterOf, isShell, programRow, runtimeOf } from "./runtimes.js";
import { statusFrom } from "./runtimes/base.js";
import { plain } from "./queue.js";
import { STALL_MS, Steps } from "./steps.js";
import { atRest, turnOf } from "./turn.js";

const READY_MS = 30000;
const BLOCKED_MS = 600000;
const SETTLE_MS = 10000;
const POLL_MS = 500;
/** How long hc waits for the end of the pilot's first turn. */
const FIRST_TURN_MS = 180000;


function hcError(raw, fallback) {
  const text = String(raw ?? "").trim();
  try {
    const e = JSON.parse(text)?.error;
    if (e?.message) return e.message;
  } catch {}
  return text || fallback;
}

async function json(args) {
  const r = await hc([args[0], "--json", ...args.slice(1)]);
  try {
    return { code: r.code, data: JSON.parse(r.stdout || "null"), error: hcError(r.stderr, "") };
  } catch {
    return { code: r.code, data: null, error: hcError(r.stderr || r.stdout, "") };
  }
}

/**
 * A terminal as hc describes it, by name or address, from terminals(), which Herdr keeps current and which lists every
 * terminal of herdr-core. With `ask`, a terminal it does not list is asked of `hc get` (a process, about 100 ms): right
 * after `hc run`, terminals() may not list the new terminal yet.
 */
async function describe(address, ask = false) {
  const listed = (terminals() ?? []).find((t) => t.address === address || t.name === address);
  if (listed) return { code: 0, data: listed, error: "", listed: true };
  return ask ? json(["get", address]) : { code: 1, data: null, error: "" };
}

/** Per-runtime session map from a saved session.json marker (reads legacy `claude` and top-level `session` fields). */
export function sessionsOf(marker) {
  const out = {};
  if (marker?.sessions && typeof marker.sessions === "object") {
    for (const [k, v] of Object.entries(marker.sessions)) if (typeof v === "string" && v) out[k] = v;
  }
  if (typeof marker?.claude === "string" && marker.claude && !out.claude) out.claude = marker.claude;
  const rt = runtimeOf(marker?.runtime || DEFAULT_RUNTIME)?.id ?? DEFAULT_RUNTIME;
  if (typeof marker?.session === "string" && marker.session && !out[rt]) out[rt] = marker.session;
  return out;
}

/**
 * Finds the transcript for `runtime` using its runtime adapter, returning `{path, sessionId}` or null.
 * `matchText` allows runtimes that generate their own conversation ID (such as Antigravity) to locate the active
 * conversation by its unique brief path.
 */
export async function findTranscriptInfo(folders, id, { runtime = DEFAULT_RUNTIME, matchText = "" } = {}) {
  const adapter = adapterOf(runtime);
  if (!adapter.hasTranscript) return null;
  return adapter.findTranscript({ home: home(), folders, sessionId: id ?? "", matchText, exec, isFile });
}

/** The transcript path for `runtime` (`{runtime, matchText}` optional, defaults to DEFAULT_RUNTIME), or null. */
export async function findTranscript(folders, id, opts = {}) {
  const found = await findTranscriptInfo(folders, id, opts);
  return found?.path ?? null;
}

/** How much of a transcript's new part transcriptsGrowth reads: its end, so a longer part has a gap before it. */
export const GROWTH_BYTES = 65536;

/**
 * What each transcript file in `list` ({path, from}) got after its first `from` bytes, at most `bytes` of it, all in
 * one command (GNU's stat takes -c and a format, macOS's -f; -c comes first, as macOS's refuses it, and GNU's reads the format after -f as a file): for each, `{size, text}`, with text "" when the size is `from`, or null when the file cannot be read.
 */
export async function transcriptsGrowth(list, bytes = GROWTH_BYTES) {
  if (!list.length) return [];
  const script = 'b=$1; shift; while [ $# -gt 1 ]; do s=$(/usr/bin/stat -c %s -- "$1" 2>/dev/null) || s=$(/usr/bin/stat -f %z -- "$1" 2>/dev/null) || s=-1; printf "\\001AF %s\\n" "$s"; if [ "$s" != -1 ] && [ "$s" -gt "$2" ]; then /usr/bin/tail -c "+$(( $2 + 1 ))" "$1" | /usr/bin/tail -c "$b"; fi; shift 2; done';
  const r = await exec("/bin/sh", ["-c", script, "sh", String(bytes), ...list.flatMap((x) => [x.path, String(Math.max(0, x.from ?? 0))])], { timeout: 10000 });
  if (r.code !== 0) return list.map(() => null);
  const parts = r.stdout.split("\u0001AF ").slice(1);
  return list.map((_x, i) => {
    const part = parts[i];
    if (part === undefined) return null;
    const nl = part.indexOf("\n");
    const size = Number(part.slice(0, nl < 0 ? undefined : nl));
    return Number.isFinite(size) && size >= 0 ? { size, text: nl < 0 ? "" : part.slice(nl + 1) } : null;
  });
}

/** The most time for one read of a transcript's background work: past it the runner cannot tell, so the card shows. */
export const BACKGROUND_MS = 2000;

/**
 * The lines of the transcript at `path` that say what an agent runs in the background (`backgroundLines` of its
 * adapter), from byte `from` to the end of the last full line: `{text, to, size, grewAt}`, where `to` is the byte after
 * that line, so that a line half written now is read whole the next time, and grewAt is when the file last changed. When
 * the file is shorter than `from`, it reads from its start, with `again` true. Null when the file cannot be read, or
 * not all of it in BACKGROUND_MS. The mark after the last byte gives the place of the last line. The script writes it
 * only when the file opened and each step of the read worked, so an answer with the mark is a whole read. dd only moves
 * to `from`, as tail reads a byte at a time there. With `most`, it reads at most that many bytes.
 */
export async function scanBackgroundGrowth({ path, from = 0, most = null }, { types, keys }) {
  const script = 's=$(/usr/bin/stat -c "%s %Y" -- "$1" 2>/dev/null) || s=$(/usr/bin/stat -f "%z %m" -- "$1") || exit 3; o=$2; [ "${s%% *}" -lt "$o" ] && o=0; m=$(printf "\\001AFEND"); printf "%s %s\\n" "$s" "$o"; { { { [ "$o" -eq 0 ] || /bin/dd bs="$o" skip=1 count=0 2>/dev/null; } && /usr/bin/head -c "$5"; } < "$1" && printf "%s\\n" "$m"; } | LC_ALL=C /usr/bin/grep -a -b -E -e "$3|$m\$" | LC_ALL=C /usr/bin/grep -a -E -e "$4|$m\$"';
  const r = await exec("/bin/sh", ["-c", script, "sh", path, String(Math.max(0, from)), keys, types, String(most ?? Number.MAX_SAFE_INTEGER)], { timeout: BACKGROUND_MS }).catch(() => null);
  const lines = r?.code === 0 ? r.stdout.replace(/\n$/, "").split("\n") : [];
  const [, size, changed, start] = /^(\d+) (\d+) (\d+)$/.exec(lines.shift() ?? "") ?? [];
  const last = lines.pop() ?? "", end = /^(\d+):/.exec(last);
  if (!size || !end || !last.endsWith("\u0001AFEND")) return null;
  const text = lines.map((l) => l.replace(/^\d+:/, "")).join("\n");
  return { text, to: Number(start) + Number(end[1]), size: Number(size), grewAt: Number(changed) * 1000, again: Number(start) < from };
}

/** What a reader has of the background work in the transcript at `path` before its first read (see readWork). */
export const workAt = (path) => ({ path, from: 0, state: newWork() });

/**
 * The ends of background work that the runtime does not write to its transcript (`workNotes` of its adapter), as
 * entries for applyBackgroundEntries; [] when it has none.
 */
async function workEnds(path, { folder, keys, entries }) {
  const script = 'for f in "$1"/*.json; do [ -f "$f" ] && LC_ALL=C /usr/bin/grep -a -h -E -e "$2" -- "$f"; done; exit 0';
  const r = await exec("/bin/sh", ["-c", script, "sh", folder(path), keys], { timeout: BACKGROUND_MS }).catch(() => null);
  return r?.code === 0 ? entries(r.stdout) : [];
}

/**
 * Reads on in the transcript of `known` (see workAt) for the work its agent runs in the background, at most `most` bytes
 * of it, into `known.state`: for a run's node and for a canvas's pilot. While some of it is open, it also reads the ends
 * that the transcript does not have. Gives what scanBackgroundGrowth gives, or null when the read was not complete.
 */
export async function readWork(known, adapter, most = null) {
  const got = await scanBackgroundGrowth({ ...known, most }, adapter.backgroundLines).catch(() => null);
  if (!got) return null;
  if (got.again) known.state = newWork();
  known.stuck = most !== null && got.to === known.from;
  known.from = got.to;
  adapter.applyBackgroundEntries(known.state, adapter.parseEntries(got.text));
  if (most === null && adapter.workNotes && [...known.state.tasks.values()].some((t) => t.ended === null)) {
    adapter.applyBackgroundEntries(known.state, await workEnds(known.path, adapter.workNotes));
  }
  return got;
}

export class PilotSession {
  constructor({ dataDir, modDir, canvas = "", folder = "", spaceId = null, canvasName = "" }) {
    this.dataDir = dataDir;
    this.modDir = modDir;
    this.canvas = canvas;
    this.folder = folder;
    this.spaceId = spaceId;
    this.canvasName = canvasName;
    this.name = pilotName(canvas);
    this.said = new Map();
    this.transcriptPath = null;
    this.paths = pilotPaths(dataDir, canvas);
    this.turn = 0;
    this.status = null;
    this.terminal = null;
    this.starting = null;
    /** The Steps of the start that runs now, or null. */
    this.startSteps = null;
    this.startingRuntime = null;
    this.sentAt = 0;
    /** The end of the transcript that a view read last, `{path, text, size}`, for the other views of the canvas. */
    this.tail = null;
    /** What was read of the pilot's background work (see workAt), or null. */
    this.known = null;
    /** Which answers the person has seen, for every view of the canvas (see seen.js). */
    this.seenAnswer = undefined;
    this.answerAt = null;
    this.shownUntil = 0;
    this.onBlocked = null;
    /** Whether a newer build of the mod took over: a start then stops at its next step. */
    this.replaced = () => false;
  }

  /**
   * The pilot's terminal as hc describes it, or null when it is not there. Asks hc only with `ask`, which is on while
   * the pilot starts: a terminal that ended can keep its name in herdr-core. A prompt before the first turn, such as Codex's
   * folder trust, has no status, only a record in `records` (see statusFrom). With `ask`, a listed terminal with neither
   * is asked of `hc get` too.
   * `this.terminal` is empty when the pilot does not run. `steps` are those of a start; `on`
   * waits for each call of a poll (see queue.js).
   */
  async info(ask = Boolean(this.starting), steps = null, on = plain) {
    const r = await on(describe(this.name, ask));
    steps?.step();
    if ((r.code !== 0 || r.data?.state !== "live") && !this.starting) this.terminal = null;
    if (r.code !== 0 || !r.data?.address) return null;
    if (r.data.state === "live" && (r.data.program?.shell ?? isShell(r.data.foreground?.argv ?? r.data.argv))) {
      command("terminal.kill", { terminal: r.data.address });
      for (let tries = 0; tries < 20; tries += 1) if ((await json(["get", r.data.address])).data?.state !== "live") break;
      await hc(["rm", r.data.address]);
      steps?.step();
      this.terminal = null;
      return null;
    }
    if (r.data.state === "live") this.terminal = r.data.address;
    const argv = r.data.foreground?.argv ?? r.data.argv ?? [];
    for (const rt of RUNTIMES) {
      const id = rt.extractSessionId(argv);
      if (id) { this.sessionId = id; break; }
    }
    let s = statusFrom(r.data) ?? r.data.status;
    if (!s && ask && r.listed && r.data.state === "live") s = await on(this.statusDetail().catch(() => null));
    return { ...r.data, status: (s && typeof s === "object" ? s.state : s) ?? null, statusInfo: s && typeof s === "object" ? s : s ? { state: s } : null };
  }

  /**
   * The pilot's settings: the runtime, model and effort the canvas picked (`setting`, from its file), else those in
   * config.json's "pilot", else Claude Code. The permission mode always comes from config.json.
   */
  async config() {
    let app = {};
    try {
      app = JSON.parse((await readText(`${this.dataDir}/config.json`)) ?? "{}")?.pilot ?? {};
    } catch {}
    const own = this.setting?.runtime ? { runtime: this.setting.runtime, model: this.setting.model ?? "", effort: this.setting.effort ?? "", permission: this.setting.permission ?? "" } : {};
    return { ...app, ...own };
  }

  /** Writes the brief with the workflows and saved nodes there are now; true when its text changed since the pilot read it. */
  async writeBrief(track = true) {
    const workflows = [];
    for (const name of (await listDir(`${this.dataDir}/workflows`)).filter((n) => n.endsWith(".json")).sort()) {
      const { flow } = parse((await readText(`${this.dataDir}/workflows/${name}`)) ?? "");
      if (flow) workflows.push({ slug: name.slice(0, -5), name: flow.name || name.slice(0, -5), description: flow.description, flow });
    }
    const presets = [];
    for (const name of (await listDir(`${this.dataDir}/nodes`)).filter((n) => n.endsWith(".json")).sort()) {
      try {
        const p = JSON.parse((await readText(`${this.dataDir}/nodes/${name}`)) ?? "");
        if (p?.name && TEMPLATES[p.template]) presets.push({ ...p, file: name });
      } catch {}
    }
    const git = this.canvas && this.folder ? await gitPlace(this.folder).catch(() => null) : null;
    const text = pilotBrief({ dataDir: this.dataDir, modDir: this.modDir, workflows, presets, canvas: this.canvas, folder: this.folder, instructions: this.setting?.instructions ?? "", git });
    if (text !== (await readText(this.paths.brief))) await writeText(this.paths.brief, text);
    if (!track) return false;
    const told = `${this.paths.dir}/brief-told.md`;
    this.briefRead ??= await readText(told);
    const changed = text !== this.briefRead;
    if (changed) await writeText(told, text);
    this.briefRead = text;
    return changed;
  }

  /**
   * The pilot's terminal address, started first when it is not running; one start at a time. `cx` waits. Fails when
   * dropStart ends the start.
   */
  ensure(cx, opts = {}) {
    if (opts.onBlocked) this.onBlocked = opts.onBlocked;
    if (this.starting) return this.starting;
    const steps = (this.startSteps = new Steps(() => this.replaced()));
    const over = () => {
      if (this.startSteps !== steps) return;
      this.starting = null;
      this.startSteps = null;
      this.startingRuntime = null;
      this.onBlocked = null;
    };
    this.starting = new Promise((ok, fail) => {
      steps.stops.push(() => { over(); fail(new Error("the pilot's start did not finish")); });
      this.start(cx, { ...opts, steps }).finally(over).then(ok, fail);
    });
    return this.starting;
  }

  /** Whether the start that runs now makes no more steps, as when a reload cancelled a call it waits on. */
  startStalled(now = Date.now()) {
    return Boolean(this.startSteps?.stalled(now));
  }

  /** Ends the start `steps`, by default the one that runs now, so that the pilot can start again. */
  dropStart(steps = this.startSteps) {
    if (steps && steps === this.startSteps) steps.stop();
  }

  /**
   * Starts the pilot with no pane, named by pilotName (agent-flows-pilot-<canvas>, or af-pilot-<start>-<hash> for a long
   * canvas slug), in the canvas folder (else the data folder).
   * Claude Code gets its own session id the first time and resumes it after, because --continue would take the last
   * chat of the folder, which can be another session in the same repo. Waits until the agent rests.
   * session.json is written as soon as the terminal is there, so that the pilot's runtime is known while it waits, with
   * `waiting` until the pilot has its first message. A pilot that runs already but still has `waiting`, as when the mod
   * reloaded while its folder trust was open, goes on from there.
   */
  async start(cx, { onBlocked, steps = new Steps() } = {}) {
    const now = await this.info(true, steps);
    steps.step();
    if (now?.state === "live") {
      if (this.sessionId && (await readText(this.paths.session)) === null) {
        const cfg = await this.config();
        const rt = adapterOf(cfg.runtime);
        steps.step();
        await writeText(this.paths.session, `${JSON.stringify({ runtime: rt.id, session: this.sessionId, sessions: { [rt.id]: this.sessionId }, terminal: now.address, started: new Date().toISOString() })}\n`);
      }
      steps.step();
      this.terminal = now.address;
      const was = await this.marker();
      steps.step();
      if (!was?.waiting) return this.terminal;
      const rt = adapterOf(was.runtime);
      this.startingRuntime = rt.id;
      try {
        await this.greet(cx, rt, onBlocked, steps);
        return this.terminal;
      } finally {
        if (!steps.ended) this.startingRuntime = null;
      }
    }
    if (now) await hc(["rm", this.name]);
    steps.step();
    this.terminal = null;
    await makeDir(this.paths.dir);
    await makeDir(this.paths.drafts);
    await this.writeBrief(false);
    const cfg = await this.config();
    const rt = runtimeOf(cfg.runtime || DEFAULT_RUNTIME);
    if (!rt) throw new Error(`config.json names the pilot runtime "${cfg.runtime}", which this mod does not know.`);
    const agent = programRow(await knownAgents().catch(() => []), rt.id);
    if (agent && agent.installed === false) throw new Error(`${rt.name} is not installed on this computer. Install it, or pick another runtime for the pilot.`);
    steps.step();
    this.startingRuntime = rt.id;
    try {
      const base = agent?.run ?? null;
      let marker = null;
      try {
        marker = JSON.parse((await readText(this.paths.session)) ?? "null");
      } catch {}
      const savedSessions = sessionsOf(marker);
      const prevId = savedSessions[rt.id] || "";
      const session = this.canvas && rt.preallocateSession ? prevId || uuid() : prevId;
      this.transcriptPath = null;
      this.tailSize = undefined;
      const foundPrev = prevId && rt.resume ? await findTranscriptInfo([this.folder, this.dataDir], prevId, { runtime: rt.id }).catch(() => null) : null;
      const saved = Boolean(foundPrev?.path);
      steps.step();
      this.transcriptPath = null;
      this.sessionId = session || null;
      const prompt = rt.pilotPromptMode === "system" ? pilotPrompt(this.dataDir, this.canvas) : "";
      const argv = pilotArgv({ runtime: rt.id, model: cfg.model ?? "", effort: cfg.effort ?? "", permissionMode: cfg.permission || cfg.permissionMode || "" }, { base, resume: saved, modDir: this.modDir, session: saved || rt.preallocateSession ? session : "", dataDir: this.canvas ? this.dataDir : "", prompt });
      const cwd = this.canvas && this.folder && (await isDir(this.folder)) ? this.folder : this.dataDir;
      steps.step();
      const r = await json(["run", "--bg", "--name", this.name, "--no-parent", "--cwd", cwd, "--", ...argv]);
      steps.step();
      if (r.code !== 0 || !r.data?.address) throw new Error(r.error || "hc run failed for the pilot");
      this.terminal = r.data.address;
      const nextSessions = { ...savedSessions, ...(session ? { [rt.id]: session } : {}) };
      await writeText(this.paths.session, `${JSON.stringify({ runtime: rt.id, model: cfg.model ?? "", effort: cfg.effort ?? "", permission: cfg.permission || cfg.permissionMode || "", session: session || null, sessions: nextSessions, terminal: this.terminal, started: new Date().toISOString(), waiting: true })}\n`);
      await this.greet(cx, rt, onBlocked, steps);
      if (rt.pilotPromptMode === "system" && !saved) {
        await remove(`${this.paths.dir}/brief-told.md`).catch(() => {});
        steps.step();
        this.briefRead = null;
      }
      return this.terminal;
    } finally {
      if (!steps.ended) this.startingRuntime = null;
    }
  }

  /** What session.json has now, or null. */
  async marker() {
    try {
      return JSON.parse((await readText(this.paths.session)) ?? "null");
    } catch {
      return null;
    }
  }

  /** Waits until the pilot is ready, gives it its first message when its runtime needs one, and ends `waiting`. */
  async greet(cx, rt, onBlocked, steps = new Steps()) {
    await this.ready(cx, rt, onBlocked, steps);
    if (rt.pilotPromptMode !== "system") await this.send(startMessage(this.dataDir, this.canvas), cx, true, steps);
    const { waiting, ...rest } = (await this.marker()) ?? {};
    steps.step();
    if (waiting) await writeText(this.paths.session, `${JSON.stringify(rest)}\n`);
  }

  /**
   * Waits until the pilot that starts now rests. A prompt at its start, such as a folder trust, gets BLOCKED_MS for its
   * answer, and the program READY_MS from then to get ready: a message typed into the prompt would answer it. Calls
   * `onBlocked` once for each such prompt. A rest counts only when the screen has no prompt, as Codex rests while its
   * list of hooks is open.
   */
  async ready(cx, rt, onBlocked, steps = new Steps()) {
    let limit = READY_MS, blocked = false;
    for (let waited = 0; waited < limit; waited += POLL_MS) {
      const i = await this.info(undefined, steps);
      steps.step();
      if (!i || i.state !== "live") throw new Error(`the pilot ended at start: ${i?.reason ?? "no terminal"}`);
      this.terminal = i.address;
      const rests = i.status === "idle" || i.status === "done";
      const was = blocked;
      blocked = i.status === "blocked" || (rests && (await this.promptOpen(i.statusInfo, rt)));
      steps.step();
      if (rests && !blocked) return;
      if (was && !blocked) limit = waited + READY_MS;
      if (blocked) limit = BLOCKED_MS;
      const cb = onBlocked ?? this.onBlocked;
      if (blocked && !was && cb) {
        const detail = i.statusInfo?.msg ? i.statusInfo : (await this.statusDetail().catch(() => null)) ?? i.statusInfo;
        const screen = !detail?.msg ? await this.screen().catch(() => "") : "";
        steps.step();
        await Promise.resolve(cb({ info: i, status: detail, screen, runtime: rt.id })).catch(() => {});
      }
      await cx.sleep(POLL_MS);
    }
    if (blocked) throw new Error("The pilot still waits for your answer to a question it asked at its start. Answer it, then send your message again.");
  }

  /** True when a pilot of runtime `rt` with this status has a prompt open that a typed message would answer. */
  async promptOpen(status, rt) {
    if (status?.state === "blocked") return true;
    if (!status || !rt.mayAsk(status.state ?? null)) return false;
    return Boolean(rt.nodeAsk(status, await this.screen().catch(() => "")));
  }

  /**
   * The active pilot runtime's transcript path, via its runtime adapter. When `runtime` is passed (for example to check
   * if an older session can be resumed), looks up that runtime's saved session id; otherwise uses the running runtime.
   */
  async transcript({ runtime = "", on = plain } = {}) {
    if (!runtime && this.transcriptPath) return this.transcriptPath;
    let marker = null;
    try {
      marker = JSON.parse((await readText(this.paths.session)) ?? "null");
    } catch {}
    await on();
    const rt = adapterOf(runtime || this.startingRuntime || marker?.runtime || DEFAULT_RUNTIME);
    if (!rt.hasTranscript) return null;
    const savedSessions = sessionsOf(marker);
    const id = savedSessions[rt.id] || (!runtime ? this.sessionId : "") || "";
    const matchText = !runtime && !id ? this.paths.brief : "";
    const found = await on(findTranscriptInfo([this.folder, this.dataDir], id, { runtime: rt.id, matchText }));
    if (!found?.path) return null;
    if (!runtime) {
      this.transcriptPath = found.path;
      if (found.sessionId && found.sessionId !== savedSessions[rt.id] && marker) {
        const nextSessions = { ...savedSessions, [rt.id]: found.sessionId };
        await writeText(this.paths.session, `${JSON.stringify({ ...marker, session: found.sessionId, sessions: nextSessions })}\n`, undefined, on).catch(() => {});
      }
    }
    return found.path;
  }

  /**
   * The end of the pilot's transcript, `bytes` long at most, read again only when the file's size changed since the
   * last call: `{text, size}`, or null when the size is the same or there is no transcript. `on` waits for each call of
   * a poll (see steps.js): a replaced poll changes no size, so that the next one reads the text.
   */
  async transcriptTail(bytes = 262144, on = plain) {
    const path = await on(this.transcript({ on }));
    if (this.tail?.path !== path) this.tail = null;
    if (!path) return null;
    const st = await on(exec("/usr/bin/stat", [...(isLinux() ? ["-c", "%s"] : ["-f", "%z"]), "--", path], { timeout: 5000 }));
    const size = Number(st.stdout.trim()) || 0;
    if (st.code !== 0 || size === this.tailSize) return null;
    const r = await on(exec("/usr/bin/tail", ["-c", String(bytes), path], { timeout: 5000 }));
    if (r.code !== 0) return null;
    this.tailSize = size;
    this.tail = { path, text: r.stdout, size };
    return this.tail;
  }

  /**
   * The work that the pilot left running in the background, `{count, label}`, from its transcript: what started since
   * its terminal did. Null when its runtime records no such work, or when not all of the file was read.
   */
  async work(on = plain) {
    const marker = await on(this.marker()), adapter = adapterOf(marker?.runtime || DEFAULT_RUNTIME);
    const path = adapter.backgroundLines ? await on(this.transcript({ on })) : null;
    if (!path) return null;
    if (this.known?.path !== path) this.known = workAt(path);
    const known = this.known, got = await on(readWork(known, adapter));
    return got && adapter.backgroundWork(known.state, { now: Date.now(), since: Date.parse(marker?.started) || 0, grewAt: got.grewAt });
  }

  /**
   * What the pilot's turn is now for Herdr's `status`, `{state, stop}` (see turnOf), with no canvas view: from its
   * transcript, and from its background work when the turn is over.
   */
  async turnNow(status, on = plain) {
    const adapter = adapterOf(await on(pilotRuntime(this)));
    if (adapter.hasTranscript) await on(this.transcriptTail(undefined, on).catch(() => null));
    const stop = this.tail ? adapter.interrupt(adapter.parseEntries(this.tail.text), status) : null, state = status?.state ?? null;
    const work = stop || atRest(state) ? await on(this.work(on).catch(() => null)) : null;
    return { state: turnOf({ state, stop, work, sentAt: this.sentAt }), stop };
  }

  /** Herdr's full status for the pilot's terminal, with the kind and the text of a wait, from hc get; null on failure. */
  async statusDetail() {
    if (!this.terminal) return null;
    const r = await json(["get", this.terminal]);
    return statusFrom(r.data);
  }

  /** The pilot's screen and history as text, from hc read; "" on failure. */
  async screen() {
    if (!this.terminal) return "";
    const r = await hc(["read", this.terminal]);
    return r.code === 0 ? r.stdout : "";
  }

  /** Presses keys in the pilot's terminal, as a person would: "2" picks a question's second option, "enter" a Start. */
  async keys(...keys) {
    if (!this.terminal) throw new Error("The pilot is not running.");
    const r = await hc(["keys", this.terminal, ...keys]);
    if (r.code !== 0) throw new Error(hcError(`${r.stderr ?? ""}${r.stdout ?? ""}`, "hc keys failed"));
  }

  /**
   * Types text into the pilot; waits up to SETTLE_MS while its terminal is still starting. With wait, returns when that
   * turn ends. Fails while a prompt is open: hc send refuses only a terminal that Herdr calls blocked, and Codex can show
   * a prompt with no status or at rest, where the text would answer it. `steps.sending` is true while the text may be on
   * its way: from right before hc send until hc says that it refused the text.
   */
  async send(text, cx, wait = false, steps = new Steps()) {
    const rt = adapterOf(await pilotRuntime(this));
    if (rt.mayAsk("idle") && (await this.promptOpen(await this.statusDetail().catch(() => null), rt))) throw new Error("The pilot waits for your answer to its question. Answer it, then send your message again.");
    steps.step();
    const args = ["send", ...(wait ? ["--wait", "--timeout", String(FIRST_TURN_MS / 1000)] : []), this.terminal || this.name, text];
    await steps.onSend?.();
    for (let waited = 0; ; waited += POLL_MS) {
      steps.step(wait ? FIRST_TURN_MS + STALL_MS : STALL_MS);
      steps.sending = true;
      const r = await hc(args);
      if (r.code !== 0) steps.sending = false;
      steps.step();
      if (r.code === 0) {
        if (!wait) this.sentAt = Date.now();
        return;
      }
      const raw = `${r.stderr ?? ""}${r.stdout ?? ""}`;
      if (waited < SETTLE_MS && /still starting|not settled/.test(raw)) {
        await cx.sleep(POLL_MS);
        continue;
      }
      throw new Error(hcError(raw, "hc send failed"));
    }
  }

  /** Sends one request; its number is one more than the last the editor sent or the status file holds. */
  async ask(text, open, cx, revise = false, spaces = null, now = "", opts = {}) {
    const { steps = new Steps(), onBlocked } = opts;
    const status = parseStatus(await readText(this.paths.status));
    steps.step();
    this.status = status;
    this.turn = Math.max(this.turn, this.status?.turn ?? 0) + 1;
    const turn = this.turn;
    const starting = this.ensure(cx, { onBlocked });
    const start = (steps.on = this.startSteps);
    steps.stops.push(() => { if (steps.on) this.dropStart(start); });
    await starting.finally(() => { steps.on = null; });
    steps.step();
    if (now) await writeText(this.paths.now, now);
    steps.step();
    const fresh = await this.writeBrief();
    steps.step();
    const msg = requestMessage(turn, open, text, revise, spaces, Boolean(now), this.paths.rel);
    this.said.set(`Request ${turn} `, text);
    await this.send(fresh ? msg.replace(/^Request (\d+) \(/, "Request $1 (the brief changed: read it again first; ") : msg, cx, false, steps);
    return turn;
  }

  /** Reads the status file and the terminal's state: live, its status, gone. */
  async read(on = plain) {
    this.status = parseStatus(await on(readText(this.paths.status)));
    const i = await on(this.info(undefined, null, on));
    this.terminal = i?.state === "live" ? i.address : null;
    return { status: this.status, live: Boolean(this.terminal), agent: i?.status ?? null };
  }

  async draft(slug) {
    return slug ? readText(`${this.paths.drafts}/${slug}.json`) : null;
  }

  /** Ends the pilot's turn, as Escape would. */
  async stop() {
    if (this.terminal) await hc(["interrupt", this.terminal]);
  }

  /** The runtime, model and effort the pilot started with, from session.json; a model or effort it did not record is null. */
  async running() {
    try {
      const m = JSON.parse((await readText(this.paths.session)) ?? "null");
      return m ? { runtime: m.runtime ?? DEFAULT_RUNTIME, model: m.model ?? null, effort: m.effort ?? null, permission: m.permission ?? null } : null;
    } catch {
      return null;
    }
  }

  /** True while a pilot runs with another runtime, model or effort than the canvas picks now. */
  async changed() {
    if ((await this.info())?.state !== "live") return false;
    const was = await this.running();
    if (!was) return false;
    const want = await this.config();
    return (want.runtime || DEFAULT_RUNTIME) !== was.runtime || (was.model !== null && (want.model ?? "") !== was.model) || (was.effort !== null && (want.effort ?? "") !== was.effort)
      || (was.permission !== null && (want.permission || want.permissionMode || "") !== was.permission);
  }

  /**
   * Ends the running pilot, so that the next start uses the canvas's new runtime. A pilot with a pane is parked first:
   * Herdr brings back a terminal with a pane when it ends.
   */
  async restart(cx, steps = new Steps()) {
    const address = this.terminal;
    if (address) {
      if ((panes() ?? []).some((p) => p.terminal === address)) {
        command("terminal.park", { terminal: address });
        await cx.sleep(300);
        steps.step();
      }
      command("terminal.kill", { terminal: address });
      for (let tries = 0; tries < 20 && (await json(["get", address])).data?.state === "live"; tries += 1) await cx.sleep(150);
      steps.step();
      await hc(["rm", this.name]);
      steps.step();
    }
    this.terminal = null;
    this.transcriptPath = null;
    this.tailSize = undefined;
    this.sessionId = null;
    this.sentAt = 0;
  }

  /** Ends the pilot and forgets its chat, so that the next message starts a new one. */
  async newChat(cx) {
    await this.restart(cx);
    await remove(this.paths.session).catch(() => {});
    await remove(`${this.paths.dir}/brief-told.md`).catch(() => {});
    this.briefRead = null;
    this.transcriptPath = null;
  }

  /**
   * The pilot's terminal address, started first when it is not running. Returns as soon as the terminal is there, not
   * when the agent is ready, so that you can answer a question it asks at start.
   */
  async launch(cx) {
    const i = await this.info();
    if (i?.state === "live") return i.address;
    this.terminal = null;
    let failed = null;
    this.ensure(cx).catch((e) => { failed = e; });
    for (let waited = 0; waited < READY_MS && !this.terminal && !failed; waited += POLL_MS) await cx.sleep(POLL_MS);
    if (failed) throw failed;
    if (!this.terminal) throw new Error("the pilot did not start");
    return this.terminal;
  }
}

/**
 * Resolves the active runtime ID for pilot session `s`: the launching runtime while `start()` is in progress,
 * else the running session's runtime from `session.json`, else `config()` (which reads `config.json`), else
 * `fallback` or `DEFAULT_RUNTIME`.
 */
export async function pilotRuntime(s, fallback = "") {
  if (s?.startingRuntime) return s.startingRuntime;
  if (s?.starting && s.config) {
    const cfg = await s.config().catch(() => null);
    return cfg?.runtime || fallback || DEFAULT_RUNTIME;
  }
  const running = s?.running ? await s.running().catch(() => null) : null;
  if (running?.runtime) return running.runtime;
  const cfg = s?.config ? await s.config().catch(() => null) : null;
  return cfg?.runtime || fallback || DEFAULT_RUNTIME;
}
