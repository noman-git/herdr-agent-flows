// The runner: keeps the runs in <data>/runs/<number>.json, makes each run's worktree, or runs in the canvas folder,
// starts each node's agent in a tab of the canvas's space, watches the agents' statuses, reads their reports, and
// carries out what run.js asks. Requests are JSON files dropped in <data>/requests/: {canvas, request, text, where}
// starts a run ({workflow, text} names the canvas; {workflow, repo, text} for a template), and {action, run, node,
// text} acts on one (approve, send, more, stop, delete). One runner per app; it outlives the views.

import { closeOverlay, exec, focused, hc, home, knownAgents, notify, panes, playSound, run as command, setShared, settings, spaces, terminals } from "herdr";
import { isDir, listDir, makeDir, readText, remove, rename, writeText } from "./files.js";
import { findCanvas } from "./canvases.js";
import { parse, workflowOf } from "./flow.js";
import { clickAction } from "./notices.js";
import { branchOf, findSpace, isDefaultBranch, legacyBranchOf, slugOf, uuid } from "./library.js";
import { cancelChat, chatClosed, chatKey, chatName, chatsOf, inChat, projectDir, releaseChat } from "./chat.js";
import { ACTIVE, EXPIRE_AFTER_MS, RELEASE_AFTER_MS, RUN_DIR, WAKE_MS, addressOf, apply, commandOf, endable, heldStamp, idleSince, isWorking, lateFits, lateReportFits, needsExpiry, needsRelease, interrupted, newRun, pathsOf, readHeld, replyAt, replyClosed, runPlan, sessionRounds, switchRestarts, takesStart, upgradeRun, waitingGate, waitsForYou } from "./run.js";
import { DEFAULT_RUNTIME, adapterOf, agentArgv, isShell, programRow, runtimeOf, runtimeProblems } from "./runtimes.js";
import { cleanScrollback, cleanTranscript, handoffDoc } from "./handoff.js";
import { titleOf } from "./templates.js";
import { TRY_AGAIN, isStop } from "./agentstate.js";
import { asksSomething } from "./sessionstate.js";
import { statusFrom } from "./runtimes/base.js";
import { GROWTH_BYTES, findTranscript, findTranscriptInfo, readWork, transcriptsGrowth, workAt } from "./session.js";
import { Steps } from "./steps.js";
import { Recovery, agentIn } from "./recover.js";
import { CANCELED, START_TRIES, STOPPED, cancelArgv, claimPath, guardOf, guarded, isClaimPath, isTaken, isTryTab, parseClaim, tryTab } from "./starts.js";
import { findOrphans, isParked, readPs, runTerminals, terminalPid, treeOf as procTree } from "./procs.js";
import { sharedKey } from "./modname.js";
import { savedPrs } from "./prs.js";

const ACTIONS = ["approve", "send", "continue", "tell", "more", "stop", "pilot", "retry", "answer", "delete", "switch", "reopen", "touch", "dismiss-reply", "resumes-seen"];
/** The actions that give a run's agents work, so that a brief may name the run's branch. */
const WORK_ACTIONS = ["approve", "send", "continue", "tell", "more", "switch"];
/** The most time for the read of an old run's branches: a load that makes no step for 6 s starts again (main.js). */
const REFS_MS = 5000;
/** How many changed files the error of a refused delete names. */
export const CHANGED_SHOWN = 10;
/** How long one tick may hold the runner's queue: a call that never settles must not stop every run. */
const TICK_LIMIT_MS = 60000;
/** Thrown by an Approve on a plan that is not the one the dialog showed: `changed` tells the dialog to say so. */
export class PlanChanged extends Error {
  constructor() {
    super("The plan changed. Read it again before you approve.");
    this.changed = true;
  }
}
/** Thrown in a tick that went past its time limit, at its next step: the tick after it acts in its place. */
class LateTick extends Error {}
/** Thrown in work on a run that may change nothing more: it took too long, or the start it works on is over. */
class LateWork extends LateTick {}
/** Thrown in a step of a start that did not go on, for a cause that may pass: the start stays pending (followStart). */
class Pending extends Error {}

/** How long one event of a run may take, from its first save to its last effect, before the queue goes on without it. */
const WORK_LIMIT_MS = 60000;
/** After this long, the operation that an event waits on goes into runner-problems.json, so a reload does not lose it. */
const PENDING_MS = 5000;
/** The most time for one read or cancel of a start's claim in a tick. */
const CLAIM_MS = 10000;
/** How many entries runner-problems.json keeps: the newest ones. */
export const NOTES_KEPT = 50;
/** How long a write of runner-problems.json may take before the next one no longer waits for it. */
const NOTE_STALL_MS = 15000;

/** How long a send waits for the terminal of a tab that the agent of the round before still starts in. */
const SEND_WAIT_MS = 10000;
/** How often that wait looks for the terminal. */
const SEND_POLL_MS = 250;

/** A working agent whose transcript, or Herdr's turn for another runtime, has not changed for this long looks stuck. */
const STUCK_MS = 60000;
/** At most one screen read (hc read) a node in this time while it stopped or retries. */
const READ_MS = 5000;
/** At most one screen read a node in this time while it only looks quiet. */
const QUIET_READ_MS = 30000;
/** The most bytes of a long transcript that a tick reads for background work while its agent works. */
const BACKGROUND_PART = 8 * 1024 * 1024;
/** The transcript entries the runner keeps for each watched node. */
const KEEP_ENTRIES = 60;
/** How long the runner waits to read a transcript again when a turn ended and its last answer is not in the file yet. */
const LAST_ANSWER_WAIT = 1500;

/** A screen's text with its digits taken out: spinner lines count seconds, which is no new output. */
const flat = (screen) => String(screen ?? "").replace(/\d+/g, "#");

/** How often the runner reads the question of an agent that stays blocked again, to see a new one. */
const ASK_MS = 5000;
/** After a press on one part of a question with several parts, the screen is read this long after it, then as often. */
export const PART_READ_MS = 300;
/** How long the reads for the next part go on; after that the card shows the part on the screen again. */
export const PART_WAIT_MS = 5000;
/**
 * How long the card of a part just answered stays while Herdr's status is not blocked. Measured in run 93: the status
 * stayed blocked between parts, and the next part was on the screen 50 ms after the key.
 */
export const PART_GRACE_MS = 1000;
/** How long the runner holds back a question that was just answered while Herdr's status still says blocked. */
const ANSWERED_MS = 30000;

/**
 * The open prompt of an agent's terminal, from Herdr's full status (hc get), the end of its screen (hc read) and its
 * transcript `entries`: see nodeAsk in runtimes/base.js. The screen is read only when `adapter` says that a terminal
 * with that status may show a prompt. Null when no prompt is open, undefined when hc cannot tell.
 */
export async function readAsk(terminal, adapter = adapterOf(), entries = []) {
  const r = await hc(["get", "--json", terminal]);
  if (r.code !== 0) return undefined;
  let got = null;
  try {
    got = JSON.parse(r.stdout || "null");
  } catch {
    return undefined;
  }
  const status = statusFrom(got);
  if (!status || !adapter.mayAsk(status.state ?? null)) return null;
  const screen = await hc(["read", terminal]);
  return adapter.nodeAsk(status, screen.code === 0 ? screen.stdout : "", entries);
}

/** How long the processes a terminal left get after SIGTERM, before SIGKILL. */
const END_WAIT_MS = 2000;
/** How often ps is read in that time, to stop waiting once they are gone. */
const END_POLL_MS = 500;
/** How often the runner reads again when the terminal at a working node's address was made. */
const BORN_CHECK_MS = 60000;
/** How often the runner searches again for the session of a stopped run's agent that has none saved. */
const SESSION_SEARCH_MS = 60000;
/** How long a new agent waits for a chat terminal that starts now, to end it; the chat ends a later one itself. */
const CHAT_END_MS = 5000;
/** How many problems the runner keeps for the Agent Flows tab: the newest ones. */
export const PROBLEMS_KEPT = 50;

/** How many times the runner tries to give a hand-off to its pilot before it drops it. */
const HANDOFF_TRIES = 3;
/** How long a write of handoffs.json may take before the runner writes the list again. */
const SAVE_STALL_MS = 15000;
/** How often the runner checks done runs for 15-minute resource release and 3-day record expiry. */
const CLEANUP_EVERY_MS = 60000;
/** How many done runs one cleanup pass releases or expires, so a tick never stalls. */
const CLEANUP_BATCH = 2;


/**
 * Whether a terminal runs, whether an agent (not a shell) is in front in it, and the status its agent reported, from
 * hc: also for a parked terminal with no pane.
 */
export async function terminalState(address) {
  const known = (terminals() ?? []).find((t) => t.address === address || t.name === address);
  if (known) {
    const live = known.state === "live";
    return { address: known.address, live, agent: live && !(known.program?.shell ?? isShell(known.foreground?.argv ?? known.argv)), status: known.status ?? null };
  }
  const r = await hc(["get", "--json", address]);
  if (r.code !== 0) return { live: false, agent: false, status: null };
  try {
    const d = JSON.parse(r.stdout || "null");
    const s = d?.status;
    const live = d?.state === "live";
    return { address: d?.address ?? null, live, agent: live && !isShell(d?.foreground?.argv ?? d?.argv), status: (s && typeof s === "object" ? s.state : s) ?? null };
  } catch {
    return { live: false, agent: false, status: null };
  }
}

/** What hc get says about a terminal, or null when it cannot tell. */
async function terminalInfo(address) {
  const r = await hc(["get", "--json", address]);
  if (r.code !== 0) return null;
  try {
    return JSON.parse(r.stdout || "null");
  } catch {
    return null;
  }
}

/** The full status, {state, msg, ...}, in what terminalInfo gave; null for none. */
function statusIn(info) {
  const s = info?.status;
  return s && typeof s === "object" ? s : s ? { state: s } : null;
}

/** Whether nothing shows terminal `t`: it is not in front, and no chat dialog shows it or is about to. */
function isFree(t) {
  const front = focused();
  return front?.terminal !== t.address && front?.shown !== t.address && !inChat(t);
}

/** Throws for a stopped or done run: the runner reads nothing from its agents, so input typed there would go nowhere. */
function mustWork(run) {
  if (!ACTIVE.includes(run.status)) throw new Error(`Run #${run.number} is ${run.status}. Continue it first.`);
}

const isResting = (t) => !t.status || t.status === "idle" || t.status === "done";
const liveAt = (address) => (terminals() ?? []).find((t) => t.address === address && t.state === "live") ?? null;

const dirname = (p) => p.slice(0, p.lastIndexOf("/"));
const expand = (p) => (p === "~" ? home() : p.startsWith("~/") ? `${home()}${p.slice(1)}` : p);

/** The files `git status --porcelain` lists in a folder: changed, staged and untracked; the run folder is excluded. */
async function changedFiles(folder) {
  const r = await exec("git", ["status", "--porcelain"], { cwd: folder, timeout: 60000 });
  if (r.code !== 0) throw new Error(`git status failed in ${folder}: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.split("\n").filter((l) => l.trim()).map((l) => l.slice(3));
}

/**
 * What the delete of `run` does with its worktree: `{tree, there, changed}`, with `tree` null for a run that has none of
 * its own, `there` false when its folder is gone, and in `changed` the files with uncommitted changes (changedFiles).
 * With `files` false it does not look for those. It only reads: it stops nothing, deletes nothing and tells no pilot.
 */
export async function worktreeState(run, { files = true } = {}) {
  const tree = run.where !== "folder" && run.worktree && run.repo && run.worktree !== run.repo && run.worktree !== run.folder ? run.worktree : null;
  const there = tree ? await isDir(tree) : false;
  return { tree, there, changed: there && files ? await changedFiles(tree) : [] };
}

async function git(args, cwd, timeout = 60000) {
  const r = await exec("git", args, { cwd, timeout });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `git ${args[0]} failed`);
  return r.stdout.trim();
}

/**
 * The branch names on disk in the repo of `root`: its own branches, and those of origin as the last fetch left them. It
 * reads the names, not git's exit code: git ends with 0 also when no branch matches.
 */
async function branchNames(root, timeout) {
  const out = await git(["for-each-ref", "--format=%(refname)", "refs/heads/", "refs/remotes/origin/"], root, timeout);
  return new Set(out.split("\n").map((l) => l.trim().replace(/^refs\/(?:heads|remotes\/origin)\//, "")).filter(Boolean));
}

/**
 * Whether git can make `branch` next to the branches `there` (see branchNames): not when it is there, or a branch below
 * it. Throws for a branch that has the bare name of its prefix, such as "fix", as git then makes no fix/ branch at all.
 */
function canMake(branch, there) {
  const prefix = branch.split("/")[0];
  if (there.has(prefix)) throw new Error(`the branch "${prefix}" is in this repository or on its origin, so git cannot make ${branch}. Rename the branch "${prefix}" first`);
  return ![...there].some((b) => b === branch || b.startsWith(`${branch}/`));
}

/**
 * Whether the runner made the branch of a worktree run, so that a delete of the run may delete it: `createdBranch` says so
 * and is its branch, with a prefix of branchOf and the run's number. A run saved before runs had these fields made only an
 * af/ branch with its number.
 */
function madeBranch(run) {
  const branch = run.branch ?? "", old = [run.createdBranch, run.plannedBranch, run.legacyBranch].every((x) => x === undefined);
  if (!branch.endsWith(`-${run.number}`)) return false;
  return old ? /^af\/[a-z0-9-]+$/.test(branch) : run.createdBranch === branch && /^(?:fix|chore|feature)\/[a-z0-9-]+$/.test(branch);
}

/** Whether a folder run was saved before runs had `createdBranch`, from a folder on no work branch: see plannedOf. */
const needsPlan = (run) => run.where === "folder" && run.createdBranch === undefined && isDefaultBranch(run.branch);

/**
 * The branch fields of an old folder run (needsPlan), from the branches on disk, with no fetch. `legacyBranch` is the af/
 * branch its briefs asked for. When that is there, its agents continue it as `plannedBranch`. Else they make a new one,
 * from the run's request and number, with a counter before the number while the name is taken. A folder outside git gets
 * neither.
 */
async function plannedOf(run) {
  try {
    const there = await branchNames(run.repo || run.folder, REFS_MS);
    const legacyBranch = legacyBranchOf(run.name, run.number);
    if (there.has(legacyBranch)) return { createdBranch: null, plannedBranch: legacyBranch, legacyBranch };
    const first = branchOf(run.text, run.number);
    let plannedBranch = first;
    for (let i = 2; !canMake(plannedBranch, there); i += 1) plannedBranch = first.replace(/-\d+$/, `-${i}$&`);
    return { createdBranch: null, plannedBranch, legacyBranch };
  } catch (e) {
    if (!run.branch && /not a git repository/i.test(e.message)) return { createdBranch: null };
    throw new Error(`run #${run.number} has no branch for new work: ${e.message}`);
  }
}

/**
 * The branch a new run's worktree starts from when no `base` names one, for the repo of `folder`: `{ref, why, name}`, or
 * null when `folder` is not in a git repository. `ref` is what the run gives `git worktree add`; `name` is the branch to
 * show. `why` is "work" for origin/develop or origin/dev, "default" for origin/HEAD, with `name` the branch it points
 * to, and "head" for HEAD, with `name` the branch checked out.
 */
export async function foundBase(folder) {
  if (!folder) return null;
  const root = await git(["rev-parse", "--show-toplevel"], expand(folder)).catch(() => null);
  if (!root) return null;
  const has = (ref) => git(["rev-parse", "--verify", "--quiet", ref], root).then(() => true, () => false);
  for (const ref of ["origin/develop", "origin/dev"]) if (await has(ref)) return { ref, why: "work", name: ref };
  if (await has("origin/HEAD")) return { ref: "origin/HEAD", why: "default", name: (await git(["rev-parse", "--abbrev-ref", "origin/HEAD"], root).catch(() => "")) || "origin/HEAD" };
  return { ref: "HEAD", why: "head", name: (await git(["rev-parse", "--abbrev-ref", "HEAD"], root).catch(() => "")) || "HEAD" };
}

/** The most git repositories below a folder that gitPlace names. */
const BELOW_MAX = 8;

/**
 * Where `folder` stands with git: `{root}` when it is in a git repository, else `{root: null, below}` with the folders one
 * level below it that have a `.git` entry (a folder, or a worktree's file), sorted, hidden folders left out, at most 8,
 * and `more`, how many past 8 it left out. Null for no folder or a folder that is not there. One `git` and one `find`,
 * each with a short timeout, so a dialog that asks does not wait long, even in a folder with many subfolders.
 */
export async function gitPlace(folder) {
  if (!folder) return null;
  const dir = expand(folder).replace(/(.)\/+$/, "$1");
  if (!(await isDir(dir).catch(() => false))) return null;
  const root = await git(["rev-parse", "--show-toplevel"], dir, 5000).catch(() => null);
  if (root) return { root };
  const r = await exec("/usr/bin/find", [dir, "-mindepth", "2", "-maxdepth", "2", "-name", ".git"], { timeout: 5000 }).catch(() => null);
  const names = String(r?.stdout ?? "").split("\n").filter((p) => p.startsWith(`${dir}/`) && p.endsWith("/.git")).map((p) => p.slice(dir.length + 1, -5));
  const all = [...new Set(names)].filter((n) => n && !n.includes("/") && !n.startsWith(".")).sort();
  const below = all.slice(0, BELOW_MAX).map((n) => `${dir}/${n}`);
  return all.length > BELOW_MAX ? { root: null, below, more: all.length - BELOW_MAX } : { root: null, below };
}

/** Whether two agent states say the same, leaving out when the runner saw them. */
function sameAgent(a, b) {
  const key = (x) => (x ? JSON.stringify({ ...x, at: 0, tries: 0 }) : "null");
  return key(a) === key(b);
}

/** The runner of this load of the mod, for the chats, which any view opens. */
let current = null;
export const currentRunner = () => current;
export function setRunner(runner) {
  current = runner;
}

/** The key of the Esc `stop` that an adapter read in node `node`'s transcript: its session and the event, the same at each read. */
const stopKey = (node, stop) => `${node.session ?? ""}:${stop.id}`;

/**
 * Whether the runner reads the transcript of node `node`'s agent at each pass: while it works, stopped on an API error,
 * or waits after an Esc, as only the transcript says that it works again. Also for WAKE_MS after another reply card
 * opened: the Esc that ended that turn can reach the transcript after Herdr's idle.
 */
const watched = (node) => node.state === "working" || (node.state === "needs" && (isStop(node.agent) || interrupted(node) || (Boolean(node.reply) && Date.now() - replyAt(node.reply) < WAKE_MS)));

export class Runner {
  constructor({ dataDir, modDir }) {
    this.gone = new Map();
    /** When the runner last read when the terminal at a node's address was made, by "<run>:<node>:<address>". */
    this.born = new Map();
    /** When endAgents last searched for the session of a stopped run's node, by "<run>:<node>". */
    this.searched = new Map();
    /** When endAgents last found another terminal at a run's address, by "<run>:<node>:<address>". */
    this.refused = new Map();
    this.dataDir = dataDir;
    this.modDir = modDir;
    this.runs = new Map();
    /** True once load() has read every saved run; until then list() has only the runs started since. */
    this.loaded = false;
    /** When the runner's loop or its load last made a step (Date.now()), for the views' stall check. */
    this.beat = 0;
    /** How many loads started: a load that a later one replaced stops. */
    this.loads = 0;
    /** The tick that runs or waits in the queue, which restart() marks late, or null. */
    this.current = null;
    this.version = 0;
    this.tickLimit = TICK_LIMIT_MS;
    this.ticks = 0;
    this.chain = Promise.resolve();
    this.problems = [];
    this.workLimit = WORK_LIMIT_MS;
    /** What the runner waits on now or did last, `{operation, at, tick?, run?, node?, round?, attempt?}` (see mark). */
    this.doing = null;
    /** The events that dispatch carries out now: `{tick, at, late, done, doing, keys, fail}`. */
    this.works = new Set();
    /** The event that works on the pending start of each node now, by "<run>:<node>". */
    this.starting = new Map();
    /** Why the last try of each node's start did not go on, `{operation, reason}` by "<run>:<node>". */
    this.lost = new Map();
    /** The number of each run's newest save, and when the newest save of a run began that is not on disk, by run id. */
    this.saves = new Map();
    this.unsaved = new Map();
    /** The claim guards of open tabs, `{file, id}` or null for a tab with none, by tab id (see closeTries). */
    this.guards = new Map();
    /** The entries of runner-problems.json, whether the ones on disk are read, whether some are not written yet, and the job that reads or writes it. */
    this.notes = [];
    this.notesRead = false;
    this.notesNew = false;
    this.noting = null;
    this.handoffs = [];
    /** True once handoffs.json has been restored into this Runner instance, so retried loads never duplicate entries. */
    this.handoffsLoaded = false;
    /** Per-entry retry count kept out of the `{canvas, text, from}` object shape. */
    this.handoffTries = new WeakMap();
    /** Per-canvas in-flight delivery task, so slow pilot starts never block ticks or run twice for one canvas. */
    this.handoffActive = new Map();
    /** What each delivery in handoffActive does, by canvas: `{h, steps, task, release}` (see recoverHandoffs). */
    this.handoffAttempts = new Map();
    /** The hand-offs whose message goes to the pilot now: handoffs.json says so, and they are never sent again. */
    this.handoffSending = new WeakSet();
    /** Serializes writes to `<dataDir>/handoffs.json`. */
    this.handoffSaveChain = Promise.resolve();
    /** The write of handoffs.json that runs now, `{steps, drop}`, or null. */
    this.handoffSaving = null;
    /** Whether a newer build of the mod took over: this runner then changes no hand-off and ends its tick. */
    this.replaced = () => false;
    this.reserved = new Set();
    this.onPilot = null;
    this.cx = null;
    /** What the runner knows of each watched agent node's transcript and screen, by "<run>:<node>". */
    this.watch = new Map();
    /** The background work of each node's agent, `{path, from, state}` by "<run>:<node>" (see backgroundOf). */
    this.tasks = new Map();
    this.askAt = new Map();
    /** The last press on one part of each node's question, `{at, id}` by "<run>:<node>", while its next part is read. */
    this.parts = new Map();
    /** The question each node's answer pressed, `{id, at}` by "<run>:<node>", until its status leaves blocked. */
    this.answered = new Map();
    /** What look() does now, by "<run>:<node>": "bind", or the turn of an answered wait until its terminal rests or asks. */
    this.looks = new Map();
    /** The deleted runs, from deleted-runs.json: `{id, number, canvas, request, name, text, branch, at}`. */
    this.deleted = [];
    /** When the periodic done-run cleanup sweep last ran, and the cached policy from config.json. */
    this.cleanupAt = Date.now();
    this.cleanupPolicyAt = 0;
    this.cleanupPolicy = { releaseMs: RELEASE_AFTER_MS, expireMs: EXPIRE_AFTER_MS };
    /** Finds the agents that a restart of Herdr or of the computer ended, and resumes them one at a time (recover.js). */
    this.recovery = new Recovery(this, {
      terminalInfo, terminalState, isDir, findTranscript, readText, writeText, isTaken,
      claimTerminal: (id) => (terminals() ?? []).find((t) => guardOf(t.argv)?.id === id)?.address ?? null,
      herdr: { hc, spaces, panes, run: command },
    });
  }

  /** Reads optional `cleanup.releaseAfterMinutes` and `cleanup.expireAfterDays` from config.json (cached 60 s). */
  async readCleanupPolicy(now = Date.now()) {
    if (now - this.cleanupPolicyAt < CLEANUP_EVERY_MS) return this.cleanupPolicy;
    this.cleanupPolicyAt = now;
    try {
      const cfg = JSON.parse((await readText(`${this.dataDir}/config.json`)) ?? "{}")?.cleanup ?? {};
      const rel = Number(cfg.releaseAfterMinutes);
      const exp = Number(cfg.expireAfterDays);
      this.cleanupPolicy = {
        releaseMs: Number.isFinite(rel) && rel >= 0 ? Math.round(rel * 60000) : RELEASE_AFTER_MS,
        expireMs: Number.isFinite(exp) && exp >= 0 ? Math.round(exp * 86400000) : EXPIRE_AFTER_MS,
      };
    } catch {
      this.cleanupPolicy = { releaseMs: RELEASE_AFTER_MS, expireMs: EXPIRE_AFTER_MS };
    }
    return this.cleanupPolicy;
  }

  get runsDir() { return `${this.dataDir}/runs`; }
  get requestsDir() { return `${this.dataDir}/requests`; }
  get workflowsDir() { return `${this.dataDir}/workflows`; }
  /** The list of deleted runs, outside runs/ so that load() does not read it as a run. */
  get deletedPath() { return `${this.dataDir}/deleted-runs.json`; }
  /** Pending pilot hand-offs, persisted so a reload or late tick does not drop them. */
  get handoffsPath() { return `${this.dataDir}/handoffs.json`; }
  /** The claims of the runs' starts (see starts.js). They stay after a delete: a tab may still open late. */
  get startsDir() { return `${this.dataDir}/starts`; }
  /** What the runner waited on when a call did not answer: the newest NOTES_KEPT entries, also from before a reload. */
  get notesPath() { return `${this.dataDir}/runner-problems.json`; }

  /** The deleted runs in deleted-runs.json; none when the file is not there or not a list. */
  async readDeleted() {
    try {
      const list = JSON.parse((await readText(this.deletedPath)) ?? "[]");
      return Array.isArray(list) ? list.filter((d) => d && Number.isInteger(d.number)) : [];
    } catch {
      return [];
    }
  }

  /** Reads pending hand-offs from handoffs.json; restores `{canvas, text, from}` entries and any retry counts. */
  async readHandoffs() {
    try {
      const list = JSON.parse((await readText(this.handoffsPath)) ?? "[]");
      if (!Array.isArray(list)) return [];
      const out = [];
      for (const x of list) {
        if (!x || typeof x !== "object" || typeof x.canvas !== "string" || typeof x.text !== "string") continue;
        const h = { canvas: x.canvas, text: x.text, from: typeof x.from === "string" ? x.from : "" };
        if (Number.isInteger(x.tries) && x.tries > 0) this.handoffTries.set(h, x.tries);
        if (x.sending === true) this.handoffSending.add(h);
        out.push(h);
      }
      return out;
    } catch {
      return [];
    }
  }

  /**
   * Persists the current pending hand-offs list to `<dataDir>/handoffs.json`, serialized across concurrent updates.
   * Fails when recoverHandoffs drops the write. A dropped write that still lands makes the runner save the list again.
   */
  saveHandoffs() {
    if (this.replaced()) return Promise.resolve();
    const snapshot = this.handoffs.map((h) => {
      const tries = this.handoffTries.get(h) ?? 0;
      return { canvas: h.canvas, text: h.text, from: h.from, ...(tries ? { tries } : {}), ...(this.handoffSending.has(h) ? { sending: true } : {}) };
    });
    const text = `${JSON.stringify(snapshot, null, 2)}\n`;
    const next = this.handoffSaveChain.then(() => new Promise((ok, fail) => {
      const steps = new Steps();
      steps.allow = SAVE_STALL_MS;
      const save = (this.handoffSaving = { steps, drop: () => { steps.stop(); fail(new Error("a write did not finish; the runner writes the list again")); } });
      writeText(this.handoffsPath, text, () => !steps.ended && !this.replaced()).then((wrote) => {
        if (steps.ended && wrote) this.saveHandoffs().catch(() => {});
        ok();
      }, fail).finally(() => { if (this.handoffSaving === save) this.handoffSaving = null; });
    }));
    this.handoffSaveChain = next.catch((e) => this.problem(`handoffs.json: ${e.message}`));
    return next;
  }

  /** Adds a hand-off to the queue (preserving `{canvas, text, from}`) and persists handoffs.json. */
  async enqueueHandoff({ canvas, text, from }) {
    const entry = { canvas: String(canvas ?? ""), text: String(text ?? ""), from: String(from ?? "") };
    this.handoffs.push(entry);
    await this.saveHandoffs().catch(() => {});
    return entry;
  }

  /**
   * Starts one asynchronous delivery task for the oldest pending hand-off `h` of `canvas`, outside TICK_LIMIT_MS.
   * Tracks it in `handoffActive` so at most one delivery runs per canvas at a time. onPilot gets the delivery's Steps:
   * it marks each step there, and recoverHandoffs ends a delivery that makes none.
   */
  deliverHandoff(canvas, h) {
    const steps = new Steps(this.replaced);
    const attempt = { h, steps, task: null, release: null };
    steps.onSend = async () => {
      this.handoffSending.add(h);
      await this.saveHandoffs().catch(() => {});
    };
    const released = new Promise((ok) => { attempt.release = ok; });
    this.handoffAttempts.set(canvas, attempt);
    const work = (async () => {
      let done = false, error = null;
      try {
        done = Boolean(await this.onPilot(h, this.cx, steps));
      } catch (e) {
        error = e;
      }
      await this.endHandoff(canvas, attempt, done, error);
    })();
    attempt.task = Promise.race([work, released]);
    if (!steps.ended) this.handoffActive.set(canvas, attempt.task);
    return attempt.task;
  }

  /**
   * Ends a delivery once, with its result, and lets the canvas's next one start. Takes a delivered hand-off from the
   * list. After an `error`, a hand-off stays for another try, up to HANDOFF_TRIES, unless its message may have reached
   * the pilot: that one fails at once, because a second send could give the pilot the same work twice. A delivery that
   * ended already, or whose runner a newer build replaced, changes nothing.
   */
  async endHandoff(canvas, attempt, done, error = null) {
    const { h, steps } = attempt;
    if (steps.ended && this.handoffAttempts.get(canvas) !== attempt) return;
    steps.end();
    this.handoffAttempts.delete(canvas);
    this.handoffActive.delete(canvas);
    if (this.replaced()) return;
    if (!done && !error) return;
    if (error && steps.sending) {
      this.unsureHandoff(h);
      done = true;
    } else if (error) {
      const tries = (this.handoffTries.get(h) ?? 0) + 1;
      this.handoffTries.set(h, tries);
      if (tries >= HANDOFF_TRIES) {
        this.toast(`Agent Flows: the hand-off to ${h.canvas} failed: ${error.message}`, "error");
        done = true;
      }
    }
    this.handoffSending.delete(h);
    if (done) {
      const at = this.handoffs.indexOf(h);
      if (at >= 0) this.handoffs.splice(at, 1);
      this.handoffTries.delete(h);
    }
    await this.saveHandoffs().catch(() => {});
  }

  /** Reports a hand-off whose message may or may not have reached its pilot; the runner does not send it again. */
  unsureHandoff(h) {
    const what = `the hand-off to ${h.canvas}${h.from ? ` from ${h.from}` : ""} may not have reached its pilot`;
    this.problem(`${what}: ${h.text}`);
    this.toast(`Agent Flows: ${what}. Look in the pilot's chat, and send it again if it is not there.`, "error");
  }

  /**
   * Ends what a reload or a closed tab stranded, at the start of each tick: a write of handoffs.json, which holds every
   * later write, and a delivery, which holds its canvas. Each pass checks, because Herdr can cancel the timers of the
   * loop that started them. A delivery that waits for an answer to the pilot's question makes steps, so it stays.
   */
  recoverHandoffs(now = Date.now()) {
    if (this.replaced()) return;
    const save = this.handoffSaving;
    if (save?.steps.stalled(now)) {
      this.handoffSaving = null;
      save.drop();
      this.saveHandoffs().catch(() => {});
    }
    for (const [canvas, attempt] of [...this.handoffAttempts]) {
      if (!attempt.steps.stalled(now)) continue;
      attempt.steps.stop();
      this.endHandoff(canvas, attempt, false, new Error("the pilot's start or send did not finish"));
      attempt.release();
    }
  }

  /** Stops this runner's work for good, when a newer build of the mod took over: its tick and its deliveries. */
  retire() {
    this.restart();
    for (const attempt of this.handoffAttempts.values()) {
      attempt.steps.end();
      attempt.release();
    }
    this.handoffAttempts.clear();
    this.handoffActive.clear();
  }

  /**
   * Launches per-canvas delivery tasks for pending hand-offs through onPilot(handoff, cx), oldest first per canvas,
   * with the runner loop's own `cx`, which no view owns. Inside a tick (`tick !== null`), returns without awaiting
   * slow pilot starts so TICK_LIMIT_MS is never stalled. Direct callers (`tick === null`) await the launched tasks
   * unless `wait: false` is passed.
   */
  async passHandoffs(tick = null, { wait = tick === null } = {}) {
    if (!this.onPilot) return;
    this.step(tick);
    this.recoverHandoffs();
    const launched = [];
    const seen = new Set();
    for (const h of [...this.handoffs]) {
      const key = h.canvas;
      if (seen.has(key) || this.handoffActive.has(key)) continue;
      seen.add(key);
      launched.push(this.deliverHandoff(key, h));
    }
    if (wait && launched.length) await Promise.all(launched);
  }

  /**
   * Reads every saved run. A watched agent's last status is forgotten, so the first one seen counts as a change. A run
   * that is in the runner already, such as one a start added while the load read, keeps its state. A load that a later
   * load replaced, or that ends after the runner is loaded, stops at its next step, so a load that a reload stranded
   * and that settles late changes nothing. Each step moves `beat`, so a long load that makes steps does not count as
   * stalled. An active old folder run gets its branch here (plannedOf); a done or stopped one gets it with new work.
   */
  async load() {
    const mine = (this.loads += 1);
    const step = () => {
      if (this.loads !== mine || this.loaded) return false;
      this.beat = Date.now();
      return true;
    };
    this.mark("reading the saved runs");
    await makeDir(this.runsDir);
    if (!step()) return;
    await makeDir(this.requestsDir);
    if (!step()) return;
    await this.putBackClaims(() => !step());
    if (!step()) return;
    const names = await listDir(this.runsDir);
    if (!step()) return;
    const deleted = await this.readDeleted();
    if (!step()) return;
    this.deleted = deleted;
    if (!this.handoffsLoaded) {
      const savedHandoffs = await this.readHandoffs();
      if (!step()) return;
      this.handoffsLoaded = true;
      if (savedHandoffs.length) {
        const unsure = savedHandoffs.filter((h) => this.handoffSending.has(h));
        const had = this.handoffs.length > 0;
        this.handoffs = [...savedHandoffs.filter((h) => !unsure.includes(h)), ...this.handoffs];
        for (const h of unsure) this.unsureHandoff(h);
        if (had || unsure.length) await this.saveHandoffs().catch(() => {});
      }
    }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      try {
        const text = await readText(`${this.runsDir}/${name}`);
        if (!step()) return;
        const run = upgradeRun(JSON.parse(text));
        if (this.runs.has(run.id)) continue;
        const active = ACTIVE.includes(run.status);
        if (active) for (const n of Object.values(run.nodes)) n.seen = null;
        let plan = null, failed = null;
        if (active && needsPlan(run)) {
          plan = await plannedOf(run).catch((e) => { failed = e; });
          if (!step()) return;
          if (this.runs.has(run.id)) continue;
        }
        this.runs.set(run.id, run);
        if (failed) this.problem(failed.message);
        if (plan) await this.save({ ...run, ...plan });
        if (!step()) return;
      } catch (e) {
        this.problem(`${name}: ${e.message}`);
      }
    }
    this.loaded = true;
    this.cleanupAt = Date.now();
    this.version += 1;
  }

  list() {
    return [...this.runs.values()].sort((a, b) => b.number - a.number);
  }

  /**
   * Saves a run. `tick` is the tick that saves it and `work` the event (see dispatch): neither may save once it is late.
   * Only the newest save of a run writes: one whose call answers late changes nothing on disk. A run whose save did not
   * end stays in `unsaved`, and a later tick saves it.
   */
  async save(run, tick = null, work = null) {
    this.step(tick);
    if (work) this.mayWork(work);
    this.runs.set(run.id, run);
    this.version += 1;
    const no = (this.saves.get(run.id) ?? 0) + 1;
    this.saves.set(run.id, no);
    this.unsaved.set(run.id, Date.now());
    this.mark("saving the run", { work, tick, run, node: work?.start });
    const newest = () => this.saves.get(run.id) === no;
    const wrote = await writeText(`${this.runsDir}/${run.id}.json`, `${JSON.stringify(run, null, 2)}\n`, () => newest() && !work?.late && !(work && this.replaced()));
    if (!wrote) throw new LateWork(`run #${run.number} changed while it was saved`);
    if (newest()) this.unsaved.delete(run.id);
  }

  /** Throws LateWork for an event that took too long, or whose runner a newer build replaced. */
  mayWork(work) {
    if (work.late || this.replaced()) throw new LateWork("this work took too long");
  }

  /**
   * One pass: new requests, then what each active run's agents do now. Each pass has a number. A pass that does not
   * settle within tickLimit lets the queue go on, so the next pass runs, and is listed in the problems; it is late
   * then, and stops at its next step (a request file, a hand-off, a run, a save), so two passes never act at once.
   * `release` is set while the pass runs: it lets the queue go on before the pass settles (see restart).
   */
  tick() {
    const tick = { no: (this.ticks += 1), late: false, release: null, released: false };
    this.current = tick;
    return this.serial(() => this.limited(tick, async () => {
      this.recoverWork();
      this.recoverHandoffs();
      this.mark("reading the requests", { tick });
      await this.takeRequests(tick);
      this.mark("starting the hand-offs", { tick });
      await this.passHandoffs(tick);
      this.step(tick);
      this.pruneWatch();
      this.mark("reading the transcripts", { tick });
      await this.growTranscripts();
      this.mark("reading what Herdr runs", { tick });
      await this.recovery.begin(tick);
      for (const run of this.inTurn()) {
        if (!ACTIVE.includes(run.status)) continue;
        this.step(tick);
        this.mark("checking the run's terminals", { tick, run });
        await this.checkEnded(run, tick);
        this.step(tick);
        this.mark("reading the run's agents", { tick, run });
        if (ACTIVE.includes(this.runs.get(run.id)?.status)) await this.observe(this.runs.get(run.id), tick);
      }
      this.step(tick);
      this.mark("resuming the lost agents", { tick });
      await this.recovery.next(tick);
      await this.recovery.end(tick);
      for (const id of [...this.unsaved.keys()]) {
        this.step(tick);
        const run = this.runs.get(id);
        if (!run) this.unsaved.delete(id);
        else if (![...this.works].some((w) => w.run === id)) await this.save(run, tick);
      }
      this.step(tick);
      await this.cancelOld(tick);
      this.mark("closing spare tabs", { tick });
      await this.closeTries(tick);
      this.step(tick);
      this.mark("ending agents", { tick });
      await this.endAgents(tick, null, { releaseMs: this.cleanupPolicy.releaseMs });
      this.step(tick);
      this.mark("cleaning up done runs", { tick });
      if (this.loaded && Date.now() - this.cleanupAt >= CLEANUP_EVERY_MS) await this.cleanupDone(tick);
      this.step(tick);
      this.shareTabs();
    })).finally(() => { if (this.current === tick) this.current = null; });
  }

  /**
   * The runs in the order a tick takes them: newest first, but those whose start or save did not end the last time go
   * last, the one that waited longest first, so that a call that never answers for one run does not hold the others.
   */
  inTurn() {
    const at = (run) => Math.max(this.unsaved.get(run.id) ?? 0, ...Object.entries(run.nodes).map(([id, n]) => (n.start && (n.start.tries > 1 || this.lost.has(`${run.id}:${id}`)) ? n.start.at : 0)));
    return this.list().map((run) => ({ run, at: at(run) })).sort((a, b) => a.at - b.at).map((x) => x.run);
  }

  /** Ends each event that is past its limit: Herdr can cancel the timer that would have done it. */
  recoverWork(now = Date.now()) {
    for (const work of [...this.works]) if (now - work.at > this.workLimit) this.lateWork(work);
    if (!this.notesRead || this.notesNew) this.saveNotes();
  }

  /**
   * Notes the call that the runner waits on next, before it makes it, as a call that never answers leaves nothing else to
   * read: for the event `work`, for the tick, and for the stall check of the views.
   */
  mark(operation, { work = null, tick = null, run = null, node = null } = {}) {
    const n = node ? run?.nodes[node] : null, tries = n?.start?.tries;
    const doing = { operation, at: Date.now(), ...(tick ? { tick: tick.no } : {}), ...(run ? { run: run.number } : {}), ...(n ? { node, round: n.start?.round ?? n.round } : {}), ...(tries ? { attempt: tries } : {}) };
    this.doing = doing;
    if (tick) tick.doing = doing;
    if (!work) return;
    work.doing = doing;
    if (work.note) {
      Object.assign(work.note, this.entry(doing, work.note.reason), { pending: true });
      this.saveNotes(true);
    }
  }

  /** An entry of runner-problems.json: when, what the runner waited on, why it went on, and for which run. */
  entry(doing, reason) {
    const { operation = "", tick, run, node, round, attempt } = doing ?? {};
    return { at: new Date().toISOString(), operation, reason, ...Object.fromEntries(Object.entries({ tick, run, node, round, attempt }).filter(([, v]) => v !== undefined)) };
  }

  /** Adds an entry to runner-problems.json; nothing waits for the write. */
  note(reason, doing = this.doing, more = {}) {
    const entry = { ...this.entry(doing, reason), ...more };
    this.notes.push(entry);
    this.saveNotes(true);
    return entry;
  }

  /** A tick or a load of the runner failed with `e`. */
  loopFailed(what, e) {
    this.problem(`${what}: ${e.message}`);
    this.note(e.message);
  }

  /** The runner's loop had no answer for too long, so a view starts it again: says what it waited on. */
  stopped() {
    const operation = this.doing?.operation ?? "reading the saved runs";
    this.problem(`the runner stopped while ${operation}; it started again`);
    this.note("the runner had no answer for too long and started again");
  }

  /**
   * Writes `notes` to runner-problems.json, after it read the ones on disk once. One job at a time, but a job that hangs
   * holds the next one for NOTE_STALL_MS only, and changes nothing later. An entry on disk that still was `pending` is
   * of a call that a reload cut off: it also says why that start did not go on.
   */
  saveNotes(changed = false) {
    this.notesNew ||= changed;
    if (this.replaced() || (this.noting && Date.now() - this.noting.at < NOTE_STALL_MS)) return;
    const mine = (this.noting = { at: Date.now() });
    const live = () => this.noting === mine && !this.replaced();
    (async () => {
      if (!this.notesRead) {
        const text = await readText(this.notesPath);
        if (!live()) return;
        this.notes.unshift(...this.oldNotes(text));
        this.notesRead = true;
      }
      while (live() && this.notesNew) {
        this.notesNew = false;
        this.notes.splice(0, Math.max(0, this.notes.length - NOTES_KEPT));
        await writeText(this.notesPath, `${JSON.stringify(this.notes, null, 2)}\n`, live);
      }
    })().catch(() => {}).finally(() => {
      if (this.noting === mine) this.noting = null;
    });
  }

  /** The entries that runner-problems.json had when this runner started. */
  oldNotes(text) {
    let list = [];
    try {
      list = JSON.parse(text ?? "[]");
    } catch {}
    list = (Array.isArray(list) ? list : []).filter((e) => e && typeof e === "object");
    for (const e of list.filter((x) => x.pending)) {
      delete e.pending;
      e.reason = "Agent Flows stopped before the answer came";
      this.notesNew = true;
      const run = this.list().find((r) => r.number === e.run);
      if (run && run.nodes[e.node]?.start?.round === e.round) this.lost.set(`${run.id}:${e.node}`, { operation: e.operation, reason: e.reason });
    }
    return list;
  }

  /**
   * Ends the agents that no longer work for their run (endable in run.js), so that done and stopped runs do not fill
   * the memory: hc kill, then hc rm, on each live terminal of theirs, the node's own and the one its chat opened
   * (af-<run>-<node>), and `ended` on the node whose own one ended. Its `session` stays: its chat and new work open it
   * again. A terminal stays while it is in front or in an open chat dialog (inChat in chat.js), and while its agent
   * works or waits for you; in a stopped run, the node's own terminal ends also while it works or waits. In every run,
   * isStillIts must say that the address is still the node's, before the process tree is read and again before the
   * kill. A chat terminal ends once its dialog is closed, it is not in
   * front, and its agent rests; or, also while its agent works or waits for you, when the node's agent runs in another
   * terminal (otherAgent) or the run stopped. That does not depend on endable. Each check runs again right before the
   * kill, as a chat can open and a run can go on while hc and ps answer. `runs` limits it to those runs.
   */
  async endAgents(tick = null, runs = null, { now = Date.now(), releaseMs = 0 } = {}) {
    const live = (terminals() ?? []).filter((t) => t.state === "live");
    if (!live.length) return;
    for (const given of runs ?? this.list()) {
      const run = given.status === "stopped" ? await this.findSessions(given, live, tick) : given;
      const ids = new Set(endable(run, now, releaseMs));
      for (const d of run.flow.nodes) {
        if (d.kind !== "agent") continue;
        this.step(tick);
        const id = d.id, address = addressOf(run.nodes[id]), name = chatName(run, id);
        const chat = live.find((t) => t.name === name && t.address !== address);
        const mayEnd = () => {
          this.step(tick);
          const latest = this.runs.get(run.id), t = liveAt(address);
          if (!latest || !t || addressOf(latest.nodes[id]) !== address || !endable(latest, now, releaseMs).includes(id) || !isFree(t)) return false;
          return latest.status === "stopped" ? !this.activeOwner(t) : isResting(t);
        };
        const its = async () => (await this.isStillIts(run.id, id, address)) && mayEnd();
        if (address && ids.has(id) && mayEnd() && (await its()) && (await this.endTerminal(address, "", its))) {
          if (this.runs.get(run.id)?.nodes[id]?.terminal === address) await this.dispatch(this.runs.get(run.id), { type: "agent-ended", node: id }, tick);
        }
        if (!chat) continue;
        const mayEndChat = () => {
          this.step(tick);
          const latest = this.runs.get(run.id) ?? run, t = liveAt(chat.address);
          if (t?.name !== name || !isFree(t)) return false;
          return latest.status === "stopped" ? !this.activeOwner(t) : isResting(t) || this.otherAgent(latest, id, t.address);
        };
        if (mayEndChat()) await this.endTerminal(chat.address, name, mayEndChat);
      }
    }
  }

  /**
   * Finds and saves the session of each agent in a stopped run that has none and still runs, as for Antigravity, which
   * makes its own id: without it the agent stays open, as no chat could open it again. Gives the run as it is then. It
   * searches again after SESSION_SEARCH_MS.
   */
  async findSessions(run, live, tick = null) {
    let latest = run;
    for (const d of run.flow.nodes) {
      const node = latest.nodes[d.id], rt = adapterOf(d.runtime || DEFAULT_RUNTIME), key = `${run.id}:${d.id}`;
      if (d.kind !== "agent" || !node || node.session || !rt.hasTranscript || !live.some((t) => t.address === addressOf(node))) continue;
      if (Date.now() - (this.searched.get(key) ?? 0) < SESSION_SEARCH_MS) continue;
      this.searched.set(key, Date.now());
      this.step(tick);
      const found = await this.findNodeTranscript(latest, d.id, rt);
      if (found?.sessionId) latest = (await this.dispatch(this.runs.get(run.id) ?? latest, { type: "session-found", node: d.id, session: found.sessionId, runtime: rt.id }, tick)) ?? latest;
    }
    return latest;
  }

  /**
   * Whether the live terminal at a node's address is still that node's, from hc get, for a run in any state. For an
   * agent that waits for you, only when Herdr made the terminal (`created_ms`) before the node took the address
   * (`bound`): with either one not known, the agent stays open. For any other agent, unless isOther knows it is another
   * terminal; in a run that is not stopped, hc get must also answer. A terminal that is not the node's is checked again
   * after BORN_CHECK_MS.
   */
  async isStillIts(runId, id, address) {
    const run = this.runs.get(runId), node = run?.nodes[id], key = `${runId}:${id}:${address}`;
    if (!node) return false;
    if (waitsForYou(node) && !Number.isFinite(node.bound)) return false;
    if (Date.now() - (this.refused.get(key) ?? 0) < BORN_CHECK_MS) return false;
    const info = await terminalInfo(address), made = info?.created_ms;
    const its = waitsForYou(node) ? Number.isFinite(made) && made > 0 && made <= node.bound : (Boolean(info) || run.status === "stopped") && !this.isOther(run, id, info);
    if (its) this.refused.delete(key);
    else this.refused.set(key, Date.now());
    return its;
  }

  /**
   * Whether `info`, from hc get for node `id`'s address, is another terminal, as Herdr gives short addresses again
   * after a restart: one made after the node took the address (`bound`). A node saved before runs kept `bound` goes by
   * the session in the agent's command line for a runtime that starts with one, else by the folder it started in. A
   * terminal with the node's address and time that shows a shell of another process is another one too: Herdr opened it
   * again after a restart. False when that is not known.
   */
  isOther(run, id, info) {
    const node = run.nodes[id], term = node.term?.address === node.terminal ? node.term : null;
    if (!info) return false;
    if (term && Number.isFinite(info.created_ms) && (info.created_ms !== term.created || (info.pid && info.pid !== term.pid && isShell(info.foreground?.argv ?? info.argv)))) return true;
    if (node.bound) return Number.isFinite(info.created_ms) && info.created_ms > node.bound;
    if (node.session && Array.isArray(info.argv) && this.adapterFor(run, id).preallocateSession) return !info.argv.includes(node.session);
    const real = (path) => String(path).replace(/^\/private(?=\/)/, "").replace(/\/+$/, "");
    return Boolean(info.cwd && run.worktree) && real(info.cwd) !== real(run.worktree);
  }

  /**
   * The state of the terminal node `id`'s agent runs in (terminalState), or not live when the node has none now: the
   * runner ended its agent, or the address names another terminal (isOther). Input goes only to a terminal it gives.
   */
  async ownState(run, id) {
    const address = addressOf(run.nodes[id]);
    const state = address ? await terminalState(address) : null;
    return state?.live && !this.isOther(run, id, await terminalInfo(address)) ? state : { live: false, agent: false, status: null };
  }

  /** Whether an active run has the live terminal `t`: as a node's own, in a node's tab, or as a node's chat. */
  activeOwner(t) {
    return this.list().some((run) => ACTIVE.includes(run.status) && run.flow.nodes.some((d) => {
      const node = run.nodes[d.id];
      return d.kind === "agent" && (addressOf(node) === t.address || t.name === chatName(run, d.id) || this.shownIn(run, node?.tab) === t.address);
    }));
  }

  /** Whether node `id`'s agent runs in a live terminal other than `chat`: its own, or the one its tab shows. */
  otherAgent(run, id, chat) {
    const node = run.nodes[id];
    return [addressOf(node), this.shownIn(run, node.tab)].some((address) => {
      const t = address && address !== chat && (terminals() ?? []).find((x) => x.address === address && x.state === "live");
      return Boolean(t) && !(t.program?.shell ?? isShell(t.foreground?.argv ?? t.argv));
    });
  }

  /**
   * The live terminals a cleanup of `run` may end, as runTerminals gives them, each with `saved`: whether its address is
   * the node's saved one (addressOf), not one that only the node's tab gives. A node's chat terminal is a "chat" also
   * when it got the node's old address. isRunTerminal then says which of them are still the run's.
   */
  cleanupTerminals(run) {
    const live = (terminals() ?? []).filter((t) => t.state === "live");
    const space = (spaces() ?? []).find((s) => s.id === this.spaceId(run));
    return runTerminals(run, { live, space, panes: panes() ?? [] }).map((t) => ({
      ...t,
      kind: liveAt(t.address)?.name === chatName(run, t.node) ? "chat" : t.kind,
      saved: t.address === addressOf(run.nodes[t.node]),
    }));
  }

  /**
   * Whether terminal `t` of cleanupTerminals is live and still the run's, from the run as it is now. A chat terminal
   * goes by its name. The saved address must still be the node's, and a new hc get must answer and not give another
   * terminal (isOther), also when the node's tab shows that address. An address that only the tab gave has no `bound`,
   * so there the node's tab must still show it.
   */
  async isRunTerminal(runId, t) {
    const info = t.kind === "own" && t.saved ? await terminalInfo(t.address) : null;
    const run = this.runs.get(runId), node = run?.nodes[t.node], now = liveAt(t.address);
    if (!node || !now) return false;
    if (t.kind === "chat") return now.name === chatName(run, t.node);
    if (t.saved) return addressOf(node) === t.address && Boolean(info) && !this.isOther(run, t.node, info);
    return addressOf(node) !== t.address && this.shownIn(run, node.tab) === t.address;
  }

  /**
   * Releases runtime resources (all terminals, child process trees, worktree orphan processes, and temporary Herdr
   * spaces) for a done run while keeping its saved record, clean worktree, and agent session IDs so it can respawn.
   * Captures any missing session IDs (such as Antigravity conversation IDs) before ending terminals. It leaves a terminal
   * that is no longer the run's (isRunTerminal, checked first and again right before the kill), and the temporary space
   * while a tab of it shows such a terminal. Returns false, with the run not released, when a terminal of the run or its
   * temporary space is focused, in an open chat, or actively working, also when that starts during the release.
   */
  async releaseRun(run, tick = null) {
    let current = this.runs.get(run.id) ?? run;
    if (current.status !== "done") return false;
    const sid = this.spaceId(current);
    if (current.ownSpace && sid && focused()?.space === sid) return false;
    const terms = [], skipped = new Set();
    for (const t of this.cleanupTerminals(current)) {
      this.step(tick);
      if (await this.isRunTerminal(current.id, t)) terms.push(t);
      else skipped.add(t.address);
    }
    for (const t of terms) {
      const info = liveAt(t.address);
      if (info && !(isFree(info) && isResting(info))) return false;
    }
    for (const d of current.flow.nodes) {
      if (d.kind !== "agent") continue;
      const node = current.nodes[d.id];
      const rt = adapterOf(d.runtime || DEFAULT_RUNTIME);
      if (node && !node.session && rt.hasTranscript) {
        this.step(tick);
        const found = await this.findNodeTranscript(current, d.id, rt);
        if (found?.sessionId) {
          current = (await this.dispatch(this.runs.get(current.id) ?? current, { type: "session-found", node: d.id, session: found.sessionId, runtime: rt.id }, tick)) ?? current;
        }
      }
    }
    let busy = false;
    for (const t of terms) {
      const mayEnd = async () => {
        const its = await this.isRunTerminal(current.id, t), info = liveAt(t.address);
        this.step(tick);
        if (!its || !info) {
          skipped.add(t.address);
          return false;
        }
        if (this.runs.get(current.id)?.status === "done" && isFree(info) && isResting(info)) return true;
        busy = true;
        return false;
      };
      if ((await mayEnd()) && (await this.endTerminal(t.address, "", mayEnd)) && t.kind === "own") {
        current = (await this.dispatch(this.runs.get(current.id) ?? current, { type: "agent-ended", node: t.node }, tick)) ?? current;
      }
    }
    if (busy || this.runs.get(current.id)?.status !== "done") return false;
    if (current.where !== "folder" && current.worktree) {
      this.step(tick);
      const orphans = (await findOrphans(await readPs().catch(() => []), [current]).catch(() => new Map())).get(current.id) ?? [];
      if (orphans.length) await this.endProcs(orphans);
    }
    if (current.where !== "folder" && current.ownSpace) {
      const space = (spaces() ?? []).find((s) => s.id === this.spaceId(current));
      const tabs = new Set((space?.tabs ?? []).map((x) => x.id));
      const showsSkipped = (panes() ?? []).some((p) => tabs.has(p.tab) && skipped.has(p.terminal) && liveAt(p.terminal));
      if (space && focused()?.space !== space.id && !showsSkipped) command("space.close", { id: space.id, confirmed: true });
    }
    for (const map of [this.watch, this.tasks, this.askAt, this.answered, this.looks, this.parts, this.gone, this.lost, this.born, this.searched, this.refused]) {
      for (const key of [...map.keys()]) if (key.startsWith(`${current.id}:`)) map.delete(key);
    }
    await this.dispatch(this.runs.get(current.id) ?? current, { type: "released" }, tick);
    return true;
  }

  /**
   * Whether the run's own branch has commits that no other branch, remote branch or tag has, in a run with no pull
   * request: such as the work of a workflow that never pushes. Also true when git does not tell.
   */
  async onlyHere(run) {
    if (!run.worktree || run.where === "folder" || !madeBranch(run) || savedPrs(run).length) return false;
    const count = await git(["rev-list", "--count", `refs/heads/${run.branch}`, "--not", `--exclude=${run.branch}`, "--branches", "--remotes", "--tags"], run.repo).catch(() => "");
    return count !== "0";
  }

  /**
   * Expires an inactive done run after expireMs (default 3 days) by safely calling deleteRun(..., false). Never
   * force-deletes a worktree with uncommitted changes: records expireBlockedAt so the run stays intact and is not
   * retried every sweep. The branch stays when it has commits that are nowhere else (onlyHere). Skips while any terminal or temporary space of the run is focused, in an open chat, or busy.
   */
  async expireRun(run, tick = null) {
    const current = this.runs.get(run.id) ?? run;
    if (current.status !== "done") return false;
    const live = (terminals() ?? []).filter((t) => t.state === "live");
    const front = focused();
    const keep = new Set([front?.terminal, front?.shown].filter(Boolean));
    const resting = (t) => !t.status || t.status === "idle" || t.status === "done";
    const space = (spaces() ?? []).find((s) => s.id === this.spaceId(current));
    if (current.ownSpace && space && front?.space === space.id) return false;
    for (const t of runTerminals(current, { live, space, panes: panes() ?? [] })) {
      const info = live.find((x) => x.address === t.address);
      if (info && (keep.has(info.address) || inChat(info) || !resting(info))) return false;
    }
    try {
      if (current.where !== "folder" && current.worktree) {
        const orphans = (await findOrphans(await readPs().catch(() => []), [current]).catch(() => new Map())).get(current.id) ?? [];
        if (orphans.length) await this.endProcs(orphans);
      }
      await this.deleteRun(current, false, tick, await this.onlyHere(current));
      return true;
    } catch (e) {
      if (/uncommitted changes/.test(e.message)) {
        await this.dispatch(this.runs.get(current.id) ?? current, { type: "expire-blocked", problem: e.message }, tick).catch(() => {});
        return true;
      }
      throw e;
    }
  }

  /**
   * Periodic sweep for done runs: expires inactive done runs after `expireMs` (default 3 days), and releases resources
   * after `releaseMs` (default 15 min) while preserving resumable records. Handles at most CLEANUP_BATCH runs per sweep
   * so ticks stay bounded.
   */
  async cleanupDone(tick = null, { now = Date.now(), limit = CLEANUP_BATCH } = {}) {
    this.cleanupAt = now;
    const { releaseMs, expireMs } = await this.readCleanupPolicy(now);
    let done = 0;
    const byAge = this.list().sort((a, b) => idleSince(a) - idleSince(b));
    for (const run of byAge) {
      if (done >= limit) break;
      this.step(tick);
      if (needsExpiry(run, now, expireMs)) {
        if (await this.expireRun(run, tick).catch((e) => { this.problem(`expiring run #${run.number}: ${e.message}`); return false; })) done += 1;
        continue;
      }
      if (needsRelease(run, now, releaseMs)) {
        if (await this.releaseRun(run, tick).catch((e) => { this.problem(`releasing run #${run.number}: ${e.message}`); return false; })) done += 1;
      }
    }
    return done;
  }

  /**
   * Ends a terminal's program (hc kill), then removes the finished terminal (hc rm), so its name is free again. hc kill
   * ends only the terminal's process group: a child started with nohup or in its own session stays, with ppid 1. So
   * the runner reads the terminal's process tree first (treeOf in procs.js, which goes only down from the terminal's
   * own pid), and ends what is left of it after hc rm (endProcs). With `name`, it ends nothing once Herdr shows another
   * terminal at that address, as Herdr gives short addresses again, and with `may` only when that gives true right
   * before the kill. Gives whether it ended the terminal: false too when the terminal is still live after that.
   */
  async endTerminal(address, name = "", may = null) {
    const tree = await this.terminalTree(address);
    if (may && !(await may())) return false;
    const now = name ? (terminals() ?? []).find((t) => t.address === address) : null;
    if (now && now.name !== name) return false;
    await hc(["kill", address]);
    let live = true;
    for (let waited = 0; (live = (await terminalState(address)).live) && waited < 2000; waited += 250) await this.cx.sleep(250);
    await hc(["rm", address]);
    if (tree.length) await this.endProcs(tree);
    return !live || !(await terminalState(address)).live;
  }

  /**
   * Takes a node from its chat, before a new agent starts there or its run goes: cancels the chat that opens now, drops
   * its holds, closes the node's open chat dialogs, waits for a chat terminal that starts now, then ends the chat
   * terminal. A chat terminal that starts after CHAT_END_MS ends in its own chat, which sees that it was canceled.
   */
  async endChat(run, id) {
    const key = chatKey(run, id), name = chatName(run, id);
    const starting = cancelChat(key);
    releaseChat(name, run.nodes[id]?.terminal);
    for (const overlay of chatsOf(key)) {
      closeOverlay(overlay);
      chatClosed(overlay);
    }
    if (starting) await Promise.race([starting.catch(() => {}), this.cx.sleep(CHAT_END_MS)]);
    const listed = (terminals() ?? []).find((t) => t.state === "live" && t.name === name);
    const chat = listed ? { address: listed.address, live: true } : await terminalState(name);
    if (chat.live && chat.address) await this.endTerminal(chat.address, name);
  }

  /** The process tree of a terminal now, from one ps; none when ps or hc cannot tell. */
  async terminalTree(address) {
    try {
      const procs = await readPs();
      const pid = await terminalPid(address, procs);
      return pid ? procTree(procs, pid) : [];
    } catch {
      return [];
    }
  }

  /**
   * Ends the processes of `list` that are still there: SIGTERM, then SIGKILL to those left after END_WAIT_MS. Right
   * before each signal it reads ps again, and sends it only to a pid whose start time and command are the same as in
   * `list`, so a pid that a new process took meanwhile is never ended. Never pid 1 or below.
   */
  async endProcs(list) {
    const same = (now) => list.filter((p) => p.pid > 1 && now.some((q) => q.pid === p.pid && q.start === p.start && q.command === p.command));
    let left = same(await readPs().catch(() => []));
    if (!left.length) return;
    await exec("/bin/kill", ["-TERM", ...left.map((p) => String(p.pid))], { timeout: 10000 });
    for (let waited = 0; waited < END_WAIT_MS; waited += END_POLL_MS) {
      await this.cx.sleep(END_POLL_MS);
      left = same(await readPs().catch(() => []));
      if (!left.length) return;
    }
    await exec("/bin/kill", ["-KILL", ...left.map((p) => String(p.pid))], { timeout: 10000 });
  }

  /**
   * For a loop that starts again after the one before ended: a tick that still runs counts as late, so it stops at its
   * next step if it ever settles, and the queue goes on without it, in order. A tick that only waits in the queue does
   * nothing when its turn comes, and the work before it keeps its place; when the loop is `stuck`, that work is what
   * holds the queue, so the queue goes on without it too. The events that then have no loop end as late (lateWork).
   * look() starts again what it did, as a reload can strand that.
   */
  restart({ stuck = false } = {}) {
    this.looks.clear();
    const tick = this.current;
    for (const work of [...this.works]) if (stuck || (tick && work.tick === tick)) this.lateWork(work, "the runner's loop ended before the answer came");
    if (!tick) return;
    tick.late = true;
    if (tick.release) {
      tick.released = true;
      tick.release();
    } else if (stuck) this.chain = Promise.resolve();
    this.current = null;
  }

  /** Stops a late tick: throws LateTick when `tick` went past its limit. Work outside a tick passes null. */
  step(tick) {
    if (tick?.late || (tick && this.replaced())) throw new LateTick(`tick ${tick.no} is late`);
  }

  /**
   * Runs a tick's `work`, and returns when it settles or after tickLimit, whichever comes first. At the limit the tick
   * is marked late. What a late tick throws after the limit goes to the problems; its LateTick goes nowhere. A tick
   * that restart() released returns at once and lists no problem: Herdr cancelled its calls. One that restart() marked
   * late before it started does nothing.
   */
  limited(tick, work) {
    if (tick.late) return null;
    let settled = false;
    const released = new Promise((ok) => { tick.release = ok; });
    const done = work().catch((e) => {
      if (!(e instanceof LateTick)) throw e;
    }).finally(() => { settled = true; });
    done.catch((e) => {
      if (tick.late && !tick.released) this.problem(`tick ${tick.no}, after its limit: ${e.message}`);
    });
    const limit = this.cx.sleep(this.tickLimit).then(() => {
      if (settled || tick.released) return;
      tick.late = true;
      const limit = `${Math.round(this.tickLimit / 1000)} s`;
      this.problem(`tick ${tick.no} took more than ${limit}${tick.doing ? ` while ${tick.doing.operation}` : ""}; the next one runs`);
      for (const w of [...this.works]) if (w.tick === tick) this.lateWork(w);
      this.note(`the tick took more than ${limit}`, tick.doing ?? { tick: tick.no });
    });
    return Promise.race([done, limit, released]);
  }

  /**
   * Finds working agents whose terminal has ended: Herdr then gives no status for them, so the run would show them as
   * working for ever. A terminal counts as ended when two ticks in a row find it not live; then the run reads its report,
   * and with none the node needs you. An agent that the runner ended with its run (`ended`, as when its run stopped while it
   * worked) starts again once with a note to carry on; one that a person closed or killed does not. What a restart of
   * Herdr ended goes to the recovery first (check in recover.js).
   *
   * A node with a pending start (`start`) has no agent yet, so any old address it has counts for nothing: followStart
   * goes on with it. Two more cases count as ended. A working agent node with no terminal and no tab of `node.tab` in the
   * run's listed space, for two ticks in a row: its round started, but its agent never did, for example when Herdr
   * restarted before the tab opened. A node with a tab that the space lists still opens. And a node whose terminal
   * address now names a terminal made after the node took that address (`bound`): Herdr gives short addresses again
   * after a restart. That node loses the address at once, so no send, status or end reaches the other terminal; so does
   * a node that needs you. An address whose agent the runner ended (`ended`) counts as not live. A node whose reply card
   * you closed loses its ended terminal once, in run.js, and is skipped after that: it waits for its report file only.
   */
  async checkEnded(run, tick = null) {
    const space = (spaces() ?? []).find((s) => s.id === this.spaceId(run));
    for (const [id, node] of Object.entries(run.nodes)) {
      this.step(tick);
      if (await this.recovery.check(this.runs.get(run.id) ?? run, id, tick)) continue;
      if (node.state === "needs" && liveAt(addressOf(node)) && (await this.madeLater(run, id))) {
        await this.dispatch(this.runs.get(run.id) ?? run, { type: "started", node: id, terminal: null }, tick);
      }
      if (node.state !== "working") continue;
      if (node.start) {
        await this.followStart(this.runs.get(run.id) ?? run, id, tick);
        continue;
      }
      if (!node.terminal) {
        if (run.flow.nodes.find((d) => d.id === id)?.kind !== "agent" || replyClosed(node)) continue;
        const key = `${run.id}:${id}:`;
        if (node.tab && (!space || space.tabs?.some((t) => t.name === node.tab))) {
          this.gone.delete(key);
          continue;
        }
        if (!(await this.goneTwice(key))) continue;
        await this.dispatch(this.runs.get(run.id) ?? run, { type: "ended", node: id }, tick);
        continue;
      }
      const key = `${run.id}:${id}:${node.terminal}`;
      const live = !node.ended && (await terminalState(node.terminal)).live;
      if (live && (await this.madeLater(run, id))) {
        this.gone.delete(key);
        const current = await this.dispatch(this.runs.get(run.id) ?? run, { type: "started", node: id, terminal: null }, tick);
        await this.dispatch(current, { type: "ended", node: id }, tick);
        continue;
      }
      if (live) {
        this.gone.delete(key);
        continue;
      }
      if (!(await this.goneTwice(key))) continue;
      await this.dispatch(this.runs.get(run.id) ?? run, { type: "ended", node: id }, tick);
    }
  }

  /** Counts one more tick that found the thing of `key` gone: true at the second tick in a row, which clears the count. */
  async goneTwice(key) {
    const seen = (this.gone.get(key) ?? 0) + 1;
    this.gone.set(key, seen);
    if (seen < 2) return false;
    this.gone.delete(key);
    return true;
  }

  /**
   * Whether the live terminal at a node's address is another terminal (isOther). One hc get for each node and address
   * when the runner first sees them, then at most every BORN_CHECK_MS.
   */
  async madeLater(run, id) {
    const address = run.nodes[id].terminal, key = `${run.id}:${id}:${address}`;
    const last = this.born.get(key);
    if (last && Date.now() - last < BORN_CHECK_MS) return false;
    this.born.set(key, Date.now());
    return this.isOther(run, id, await terminalInfo(address));
  }

  /** Runs one piece of work after the last one, so two never change a run at once. */
  serial(work) {
    const next = this.chain.then(work, work);
    this.chain = next.catch(() => {});
    return next;
  }

  /**
   * Takes each request file in requests/. A tick claims a file by renaming <name>.json to <name>.taken in one step;
   * only the tick whose rename succeeds owns it. That tick reads the claimed file and acts on it, even when it goes late
   * meanwhile, so no request is lost or given twice. A late tick stops only before a claim. A newer build of the mod that
   * loads meanwhile puts a claimed file back (putBackClaims), so the tick renames it to <name>.done before it acts: when
   * that fails, the newer build has the request, and when that build started, the tick gives the file back to it. A
   * claimed file that reads null is skipped with no problem.
   */
  async takeRequests(tick = null) {
    const names = (await listDir(this.requestsDir)).filter((n) => n.endsWith(".json")).sort();
    for (const name of names) {
      this.step(tick);
      const path = `${this.requestsDir}/${name}`, taken = `${path.slice(0, -5)}.taken`, done = `${path.slice(0, -5)}.done`;
      if (!(await rename(path, taken))) continue;
      try {
        const text = await readText(taken);
        if (!(await rename(taken, done))) continue;
        if (tick && this.replaced()) {
          await rename(done, path);
          return;
        }
        remove(done).catch(() => {});
        if (text === null) continue;
        const req = JSON.parse(text);
        if (ACTIONS.includes(req.action)) await this.act(req);
        else this.start(req).catch((e) => this.failed(name, e));
      } catch (e) {
        await remove(taken).catch(() => {});
        this.failed(name, e);
      }
    }
  }

  /**
   * Renames each request file that a stopped mod claimed (<name>.taken) back to <name>.json, so a tick takes it. Stops
   * once `stale()` is true: a tick of this runner may have claimed the file since.
   */
  async putBackClaims(stale = () => false) {
    for (const name of (await listDir(this.requestsDir)).filter((n) => n.endsWith(".taken"))) {
      if (stale()) return;
      await rename(`${this.requestsDir}/${name}`, `${this.requestsDir}/${name.slice(0, -6)}.json`);
    }
  }

  /** Adds a problem to the list, which keeps the newest PROBLEMS_KEPT. */
  problem(text) {
    this.problems.push(text);
    if (this.problems.length > PROBLEMS_KEPT) this.problems.splice(0, this.problems.length - PROBLEMS_KEPT);
  }

  /** Shows a request file that failed: in the list of problems and as a toast. */
  failed(name, e) {
    this.problem(`${name}: ${e.message}`);
    this.toast(`Agent Flows: ${name}: ${e.message}`, "error");
  }

  async act({ action, run: id, node, text, canvas, from, option, force, runtime, model, effort, permission, restart, ask, reply, seen }, tick = null) {
    if (action === "pilot") {
      await this.enqueueHandoff({ canvas, text, from });
      return;
    }
    let run = this.runs.get(String(id));
    if (!run) throw new Error(`there is no run ${id}`);
    if (WORK_ACTIONS.includes(action)) run = await this.planned(run, tick);
    if (action === "approve") return this.approve(run, node, seen, tick);
    if (action === "tell") return this.tell(run, node, text, tick);
    if (action === "retry") return this.retry(run, node, tick);
    if (action === "answer") return this.answer(run, node, option, tick, ask);
    if (action === "delete") return this.deleteRun(run, force === true, tick);
    if (action === "switch") return this.switchAgent(run, node, { runtime, model, effort, permission, restart }, tick);
    if (action === "reopen") return this.reopen(run, tick);
    if (action === "dismiss-reply") {
      const { state, reply: open } = run.nodes[node] ?? {};
      if (state !== "needs" || !open || (open.id ?? null) !== (reply ?? null)) return;
      return this.dispatch(run, { type: "dismiss-reply", node, reply }, tick);
    }
    if (action === "touch") return this.dispatch(run, { type: "touched" }, tick);
    if (action === "continue") await this.reopen(run, tick);
    const next = await this.dispatch(this.runs.get(run.id) ?? run, { type: action, node, text }, tick);
    if (action === "stop") await this.endAgents(tick, [next]);
  }

  /**
   * Approves what gate `id` of a run holds, and saves the file's text with it. `seen` is the stamp of what the node
   * dialog showed (heldStamp): when the gate now holds another round, value or text, it throws PlanChanged and the run
   * stays as it was. A second click on the approved plan does nothing. A palette command or a request file has no
   * `seen`: it approves the file as it is now.
   */
  async approve(run, id, seen, tick = null) {
    const was = run.nodes[id];
    if (seen && was?.state === "done" && was.approval?.stamp === seen) return;
    const content = was?.state === "waiting" ? await readHeld(run, id, readText) : null;
    this.step(tick);
    const now = this.runs.get(run.id) ?? run, node = now.nodes[id];
    const waits = node?.state === "waiting" && Boolean(content) && node.round === was.round;
    if (seen ? !waits || !ACTIVE.includes(now.status) || heldStamp(node.round, node.held?.value, content) !== seen : content && !waits) throw new PlanChanged();
    await this.dispatch(now, { type: "approve", node: id, content }, tick);
  }

  /** The run with the branch its new work goes on, saved, for an old folder run that has none yet (plannedOf). */
  async planned(run, tick = null) {
    if (!needsPlan(run)) return run;
    const plan = await plannedOf(run);
    await this.save({ ...(this.runs.get(run.id) ?? run), ...plan }, tick);
    return this.runs.get(run.id);
  }

  /**
   * Switches an agent node of a run to another runtime, model, effort or permission mode. When switching mid-round
   * (working, stopped on a limit or API error, waiting for a reply, or failed), captures local worktree git state and
   * cleaned history from any previous CLI (Claude JSONL transcript or `hc read` scrollback), writes a handoff file
   * with zero LLM calls, closes the node's chat (endChat), ends the old terminal, and starts the new CLI on the same
   * worktree and branch.
   */
  async switchAgent(run, nodeId, spec = {}, tick = null) {
    const def = run.flow.nodes.find((d) => d.id === nodeId);
    if (!def || def.kind !== "agent") throw new Error(`${nodeId} is not an agent node.`);
    const from = { runtime: def.runtime || "claude", model: def.model ?? "", effort: def.effort ?? "", permission: def.permission ?? "" };
    const to = {
      runtime: String(spec.runtime ?? from.runtime).trim() || "claude",
      model: String(spec.model ?? "").trim(),
      effort: String(spec.effort ?? "").trim(),
      permission: String(spec.permission ?? "").trim(),
    };
    const problems = runtimeProblems(to);
    if (problems.length) throw new Error(problems[0]);
    const restart = spec.restart !== undefined ? Boolean(spec.restart) : switchRestarts(run, nodeId);
    if (restart) await this.reopen(run, tick);
    const current = this.runs.get(run.id) ?? run;
    const node = current.nodes[nodeId];
    const live = (terminals() ?? []).filter((t) => t.state === "live");
    const space = (spaces() ?? []).find((s) => s.id === this.spaceId(current));
    const tab = node.tab ? space?.tabs?.find((x) => x.name === node.tab) : null;
    const tabPane = tab ? (panes() ?? []).find((p) => p.tab === tab.id && p.terminal) : null;
    const address = addressOf(node);
    const other = live.some((t) => t.address === address) && this.isOther(current, nodeId, await terminalInfo(address));
    const ownAddr = (other ? null : address) || tabPane?.terminal || null;
    const chatTerm = live.find((t) => t.name === chatName(current, nodeId) && t.address !== ownAddr);

    let handoffAbs = "";
    if (restart && current.worktree) {
      const nextRound = (node.round ?? 0) + 1;
      const rel = pathsOf(current, nodeId, nextRound).handoff;
      handoffAbs = `${current.worktree}/${rel}`;
      const gitState = { checked: false, log: "", status: "", diffStat: "" };
      if (await isDir(current.worktree).catch(() => false)) {
        gitState.checked = true;
        const logArgs = current.base ? ["log", "--oneline", "-n", "20", `${current.base}..HEAD`] : ["log", "--oneline", "-n", "10"];
        gitState.log = await git(logArgs, current.worktree, 10000).catch(() => "");
        gitState.status = await git(["status", "--short"], current.worktree, 10000).catch(() => "");
        gitState.diffStat = await git(["diff", "--stat"], current.worktree, 10000).catch(() => "");
      }
      const prevBrief = node.round ? `${current.worktree}/${pathsOf(current, nodeId, node.round).brief}` : "";
      let history = "", historyKind = "scrollback", transcriptPath = "";
      const fromAdapter = adapterOf(from.runtime);
      if (fromAdapter.hasTranscript) {
        const found = await findTranscriptInfo([current.worktree, current.folder], node.session, { runtime: fromAdapter.id, matchText: prevBrief }).catch(() => null);
        if (found?.path) {
          transcriptPath = found.path;
          const [got] = await transcriptsGrowth([{ path: found.path, from: 0 }], 262144).catch(() => [null]);
          const raw = got?.text ?? "";
          const text = got?.size > 262144 ? raw.slice(raw.indexOf("\n") + 1) : raw;
          const cleaned = cleanTranscript(fromAdapter.parseEntries(text), 16000, fromAdapter.id);
          if (cleaned) {
            history = cleaned;
            historyKind = "transcript";
          }
        }
      }
      if (!history && (ownAddr || chatTerm?.address)) {
        const r = await hc(["read", ownAddr || chatTerm.address]).catch(() => null);
        if (r?.code === 0 && r.stdout) history = cleanScrollback(r.stdout);
      }
      const reason = node.agent?.kind === "limit" ? "previous agent stopped on a usage limit"
        : node.agent?.kind === "error" ? "previous agent stopped on an API error"
        : node.problem ? node.problem : "";
      const doc = handoffDoc({ run: current, nodeId, round: nextRound, from, to, git: gitState, plan: runPlan(current), prevBrief, transcriptPath, history, historyKind, reason });
      await writeText(handoffAbs, doc);
    }

    if (restart) {
      await this.endChat(current, nodeId);
      if (ownAddr) {
        const st = await terminalState(ownAddr).catch(() => ({ live: false }));
        if (st.live) await this.endTerminal(ownAddr);
        else await hc(["rm", ownAddr]).catch(() => {});
      }
      const key = `${run.id}:${nodeId}`;
      this.watch.delete(key);
      this.askAt.delete(key);
      this.answered.delete(key);
      this.gone.delete(key);
    }
    return this.dispatch(this.runs.get(run.id) ?? current, { type: "switch", node: nodeId, ...to, handoff: handoffAbs, restart }, tick);
  }

  /**
   * Tells a node's agent something at once: typed into its terminal while it works there, or while it waits for your
   * reply (its turn ended with no report), which puts the node back to working. An agent that does not work now, or
   * whose terminal is gone, gets it as new instructions instead (continue): a new round with it in the brief. So does
   * each agent of a stopped or done run, also one that is still open: the run must go on for its report to count. While
   * the node's round still starts, or its lost agent waits to be resumed, the text waits for the agent that gets the
   * round (`texts` in run.js): a terminal the node has then is of the round before. An agent that waited for you when
   * Herdr restarted (`detached`) gets the text in its own session, in the same round; with no session to open, as new
   * instructions.
   */
  async tell(run, node, text, tick = null) {
    const n = run.nodes[node];
    if (!n || !String(text ?? "").trim()) return;
    if (ACTIVE.includes(run.status) && (n.start || n.recover?.state === "queued")) {
      await this.dispatch(run, { type: "start-text", node, text: String(text).trim(), told: true }, tick);
      return;
    }
    if (n.detached && ACTIVE.includes(run.status) && !(await this.recovery.blocked(run, node))) {
      await this.dispatch(this.runs.get(run.id) ?? run, { type: "restart", node, text: String(text).trim(), told: true }, tick);
      return;
    }
    const alive = ACTIVE.includes(run.status) && (await this.ownState(run, node)).agent;
    if (alive && (n.state === "working" || (n.state === "needs" && n.reply))) {
      const r = await hc(["send", n.terminal, String(text).trim()]);
      if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "hc send failed");
      await this.dispatch(run, { type: "told", node, text }, tick);
      return;
    }
    await this.reopen(run, tick);
    await this.dispatch(this.runs.get(run.id) ?? run, { type: "continue", node, text }, tick);
  }

  /**
   * Deletes a run, `{"action": "delete", "run": "12", "force": false}`. For a worktree run it first runs `git status
   * --porcelain` in the worktree: with changes and no `force`, it changes nothing, hands the same text to the run's
   * canvas pilot, and throws an error that names the worktree and its first files. Else it stops an active run, ends
   * every terminal of the run (endRunTerminals), removes the worktree (`git worktree prune` when its folder is gone),
   * deletes the branch the runner made for the run here (madeBranch), and closes the run's space when the run made it
   * (`ownSpace`). A folder run gets no git work and no space close, and its report folder stays. Then it removes
   * runs/<id>.json, forgets the run, and adds it to deleted-runs.json. It never pushes and never deletes a remote branch.
   * A git step that fails throws, and the run file stays. With `keepBranch`, the branch stays.
   */
  async deleteRun(run, force = false, tick = null, keepBranch = false) {
    const { tree, there, changed } = await worktreeState(run, { files: !force });
    if (changed.length) {
      const more = changed.length > CHANGED_SHOWN ? `, and ${changed.length - CHANGED_SHOWN} more` : "";
      const text = `Run #${run.number} is not deleted: its worktree ${tree} has uncommitted changes in ${changed.slice(0, CHANGED_SHOWN).join(", ")}${more}. A delete with force loses them.`;
      if (run.canvas) await this.enqueueHandoff({ canvas: run.canvas, text, from: "Agent Flows" });
      throw new Error(text);
    }
    let current = this.runs.get(run.id) ?? run;
    if (ACTIVE.includes(current.status)) current = (await this.dispatch(current, { type: "stop" }, tick)) ?? current;
    await this.endRunTerminals(current, tick);
    await this.cancelOld(tick, current);
    await this.closeTries(tick);
    let branch = "";
    if (tree) {
      if (there) await git(["worktree", "remove", ...(force ? ["--force"] : []), tree], run.repo);
      else await git(["worktree", "prune"], run.repo).catch(() => {});
      const here = !keepBranch && madeBranch(run) && (await git(["rev-parse", "--verify", "--quiet", `refs/heads/${run.branch}`], run.repo).then(() => true, () => false));
      if (here) await git(["branch", "-D", run.branch], run.repo);
      if (here) branch = run.branch;
    }
    if (tree && run.ownSpace && current.spaceId && (spaces() ?? []).some((s) => s.id === current.spaceId)) command("space.close", { id: current.spaceId, confirmed: true });
    await remove(`${this.runsDir}/${run.id}.json`);
    this.runs.delete(run.id);
    this.unsaved.delete(run.id);
    for (const d of run.flow.nodes) if (d.kind === "agent") await this.endChat(run, d.id);
    for (const map of [this.watch, this.tasks, this.askAt, this.answered, this.looks, this.parts, this.gone, this.lost, this.born, this.searched, this.refused]) for (const key of [...map.keys()]) if (key.startsWith(`${run.id}:`)) map.delete(key);
    const entry = { id: run.id, number: run.number, canvas: run.canvas ?? null, request: run.request ?? null, name: run.name, text: String(run.text ?? "").slice(0, 80), branch, at: Date.now() };
    this.deleted = [...(await this.readDeleted()).filter((d) => d.number !== run.number), entry];
    await writeText(this.deletedPath, `${JSON.stringify(this.deleted, null, 2)}\n`);
    this.version += 1;
  }

  /**
   * Ends every terminal of a run for its delete: each node's own terminal, the terminal of a tab the node started that
   * the runner has not seen yet, and its chat terminal af-<run>-<node>. Also a node that needs you, one with an open
   * question, and an agent with no session: endable() does not pick those.
   */
  async endRunTerminals(run, tick = null) {
    const live = (terminals() ?? []).filter((t) => t.state === "live");
    const space = (spaces() ?? []).find((s) => s.id === this.spaceId(run));
    const ends = new Set(runTerminals(run, { live, space, panes: panes() ?? [] }).map((t) => t.address));
    for (const address of ends) {
      this.step(tick);
      await this.endTerminal(address);
    }
  }

  /**
   * End processes, for a done or stopped run: ends each terminal that is still the run's (isRunTerminal, checked before
   * the process tree is read and again right before the kill) and what is left of its tree, with `ended` on each node
   * whose own terminal ended, also an agent that waits for you and has no `bound`. Then it ends the run's orphans
   * (findOrphans in procs.js: processes with ppid 1 whose folder is in the run's worktree; none for a run in the canvas
   * folder), with the same checks as endProcs. Throws for a run that works. Returns how many orphans it found.
   */
  async endProcesses(id) {
    let run = this.runs.get(String(id));
    if (!run) throw new Error(`There is no run ${id}.`);
    if (run.status !== "done" && run.status !== "stopped") throw new Error(`Run #${run.number} works: its processes end once it is done or stopped.`);
    for (const d of run.flow.nodes) {
      if (d.kind !== "agent") continue;
      const node = run.nodes[d.id];
      const rt = adapterOf(d.runtime || DEFAULT_RUNTIME);
      if (node && !node.session && rt.hasTranscript) {
        const found = await this.findNodeTranscript(run, d.id, rt);
        if (found?.sessionId) run = (await this.dispatch(this.runs.get(run.id) ?? run, { type: "session-found", node: d.id, session: found.sessionId, runtime: rt.id })) ?? run;
      }
    }
    const over = () => ["done", "stopped"].includes(this.runs.get(run.id)?.status);
    for (const t of this.cleanupTerminals(run)) {
      const mayEnd = async () => (await this.isRunTerminal(run.id, t)) && over();
      if ((await mayEnd()) && (await this.endTerminal(t.address, "", mayEnd)) && t.kind === "own") run = (await this.dispatch(this.runs.get(run.id) ?? run, { type: "agent-ended", node: t.node })) ?? run;
    }
    if (!over()) return 0;
    const orphans = (await findOrphans(await readPs(), [run])).get(run.id) ?? [];
    if (orphans.length) await this.endProcs(orphans);
    if (run.status === "done" && !run.releasedAt) await this.dispatch(this.runs.get(run.id) ?? run, { type: "released" });
    return orphans.length;
  }

  /**
   * Stop chat, for one parked chat terminal of a run in any state: ends the terminal at `address` only while it is live,
   * has the name of node `node`'s chat terminal, and nothing shows it. No other terminal of the run is touched. Throws
   * when it cannot end it.
   */
  async stopChat(id, node, address) {
    const run = this.runs.get(String(id));
    if (!run) throw new Error(`There is no run ${id}.`);
    const name = chatName(run, node), title = titleOf(run.flow.nodes.find((d) => d.id === node) ?? {});
    const t = (terminals() ?? []).find((x) => x.address === address && x.name === name && x.state === "live");
    if (!t) throw new Error(`The ${title}'s chat in run #${run.number} has ended already.`);
    if (!isParked(t, panes() ?? [])) throw new Error(`The ${title}'s chat in run #${run.number} is open now. Close it first.`);
    await this.endTerminal(address, name);
    if ((terminals() ?? []).some((x) => x.address === address && x.name === name && x.state === "live")) throw new Error(`The ${title}'s chat in run #${run.number} did not end.`);
  }

  /**
   * Try again for a node that stopped on an API error: reads its state again right before it types TRY_AGAIN into its
   * terminal, and types only when it is still stopped and an agent is in front, not the shell it left; the node then
   * works again. Else throws "The agent is no longer stopped". A stopped or done run throws too (mustWork).
   */
  async retry(run, node, tick = null) {
    mustWork(run);
    const n = run.nodes[node];
    const info = addressOf(n) ? await terminalInfo(n.terminal) : null;
    if (!addressOf(n) || !isStop(n.agent) || !agentIn(info) || this.isOther(run, node, info)) throw new Error("The agent is no longer stopped.");
    const status = statusIn(info);
    const now = await this.agentOf(run, node, n.terminal, status?.state ?? null, { force: true, status });
    if (!isStop(now?.agent)) {
      if (now) await this.dispatch(run, { type: "status", node, status: status?.state ?? n.seen, agent: now.agent }, tick);
      throw new Error("The agent is no longer stopped.");
    }
    const r = await hc(["send", n.terminal, TRY_AGAIN]);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "hc send failed");
    this.watch.delete(`${run.id}:${node}`);
    await this.dispatch(this.runs.get(run.id) ?? run, { type: "retried", node }, tick);
  }

  /** Herdr's full status for a terminal, {state, msg, ...}, from hc get; null when hc cannot tell. */
  async statusOf(terminal) {
    return statusIn(await terminalInfo(terminal));
  }

  /**
   * Finds the active transcript `{path, sessionId}` for node `id` of `run` using its runtime adapter. When `node.session`
   * is not yet known (for runtimes such as Antigravity that allocate their own conversation ID), checks brief paths from
   * the latest round down to the first round of the node's session (sessionRounds in run.js), so a session of several
   * rounds is found, and the session of an agent before a switch or a fresh start is not.
   */
  async findNodeTranscript(run, id, adapter = null) {
    const node = run?.nodes?.[id];
    const def = run?.flow?.nodes?.find((d) => d.id === id);
    const rt = adapter ?? adapterOf(def?.runtime || DEFAULT_RUNTIME);
    if (!node || !rt.hasTranscript) return null;
    if (node.session) {
      const found = await findTranscriptInfo([run.worktree, run.folder], node.session, { runtime: rt.id }).catch(() => null);
      if (found?.path) return found;
    }
    if (!run.worktree) return null;
    for (const r of sessionRounds(run, id)) {
      const matchText = `${run.worktree}/${pathsOf(run, id, r).brief}`;
      const found = await findTranscriptInfo([run.worktree, run.folder], "", { runtime: rt.id, matchText }).catch(() => null);
      if (found?.path) return found;
    }
    return null;
  }

  /**
   * What a working agent node waits on (agentState), as `{agent}`, or null when there is nothing new to say. The tick
   * reads the size of each watched transcript, and what it got since the last tick, in one command for all nodes
   * (growTranscripts). The
   * screen (hc read) is read only for a node that looks stuck: Herdr says error, the transcript shows a retry, or
   * nothing new came for STUCK_MS; at most every READ_MS, or QUIET_READ_MS while it only looks quiet. For another
   * runtime, Herdr's status_ms and turn stand for the transcript. A new status word from Herdr, such as error after a
   * retry, reads at once. `force` reads now; `status` is Herdr's full status
   * when the caller has it.
   */
  async agentOf(run, id, terminal, word, { force = false, status = null } = {}) {
    const key = `${run.id}:${id}`, node = run.nodes[id];
    const def = run.flow.nodes.find((d) => d.id === id);
    if (def?.kind !== "agent" || run.status === "stopped" || !watched(node)) {
      this.watch.delete(key);
      return null;
    }
    const now = Date.now();
    let w = this.watch.get(key);
    if (!w || w.round !== node.round || w.terminal !== terminal) {
      w = { round: node.round, terminal, path: null, size: null, rest: "", list: [], grewAt: now, screen: null, screenAt: now, readAt: 0, agent: null, mark: null };
      this.watch.set(key, w);
    }
    const adapter = adapterOf(def.runtime);
    const hasTranscript = adapter.hasTranscript && (Boolean(node.session) || Boolean(run.worktree && node.round));
    if (hasTranscript) {
      if (!w.path) {
        const found = await this.findNodeTranscript(run, id, adapter);
        if (found?.path) w.path = found.path;
        if (found?.sessionId && !node.session) {
          await this.dispatch(this.runs.get(run.id) ?? run, { type: "session-found", node: id, session: found.sessionId, runtime: adapter.id }).catch(() => {});
        }
      }
      if (w.path && force) await this.growTranscripts([w]);
      if (w.path && w.got !== undefined) {
        const got = w.got;
        delete w.got;
        if (got && got.size !== w.size) {
          if (w.size !== null && got.size < w.size) w.rest = "";
          // Of a part longer than GROWTH_BYTES only the end was read. The entries from before the gap go: a message in
          // the gap can have ended an Esc or an error that is the last thing they show.
          const cutHead = got.size - (w.size ?? 0) > GROWTH_BYTES;
          if (cutHead) w.list = [];
          const text = cutHead ? got.text.slice(got.text.indexOf("\n") + 1) : `${w.size === null ? "" : w.rest}${got.text}`;
          const cut = text.lastIndexOf("\n");
          w.rest = text.slice(cut + 1);
          w.list = [...w.list, ...adapter.parseEntries(text.slice(0, cut + 1)).map((e) => adapter.slimEntry(e))].slice(-KEEP_ENTRIES);
          if (w.size !== null) w.grewAt = now;
          w.size = got.size;
        }
      }
      // A long transcript is read for background work in parts while its agent works, so that the read at the end of the
      // turn is short.
      const known = w.path && w.size && adapter.backgroundLines ? this.tasksOf(run, id, w.path) : null;
      if (known && !known.stuck && w.size - known.from > BACKGROUND_PART) await readWork(known, adapter, BACKGROUND_PART);
    }
    if (!hasTranscript || !w.path) {
      const t = (terminals() ?? []).find((x) => x.address === terminal);
      const mark = `${t?.status_ms ?? ""}:${t?.turn ?? ""}:${t?.status ?? ""}`;
      if (mark !== w.mark) {
        if (w.mark !== null) w.grewAt = now;
        w.mark = mark;
      }
    }
    const state = status?.state ?? word;
    if (adapter.interrupt(w.list, state)) return node.agent ? { agent: null } : null;
    if (node.state === "needs" && !isStop(node.agent)) return null;
    const signals = adapter.transcriptSignals(w.list);
    const errorish = state === "error" || signals.tries >= 2 || isStop(node.agent);
    const quietish = state === "working" && now - w.grewAt >= STUCK_MS;
    if (!errorish && !quietish) {
      w.agent = null;
      return node.agent ? { agent: null } : null;
    }
    if (!force && word === node.seen && now - w.readAt < (errorish ? READ_MS : QUIET_READ_MS)) return null;
    w.readAt = now;
    const known = hasTranscript && signals.error && state === "error";
    if (state === "error" && !status && !known) status = await this.statusOf(terminal);
    let screen = "";
    if (!known) {
      const r = await hc(["read", terminal]);
      if (r.code === 0) {
        screen = r.stdout;
        const f = flat(screen);
        if (w.screen !== null && f !== w.screen) w.screenAt = now;
        w.screen = f;
      }
    }
    const agent = adapter.agentState({ status: status ?? state, screen, entries: w.list, quietFor: now - Math.max(w.grewAt, w.screenAt) });
    w.agent = agent;
    return { agent };
  }

  /**
   * Drops each watched node that no longer needs watching: its run is gone, stopped or done, or the node neither works,
   * nor stopped on an API error, nor waits after an Esc (see watched). Else a stopped run's agent, which keeps working,
   * would have its transcript read each tick, from an offset that no longer moves.
   */
  pruneWatch() {
    for (const key of [...this.watch.keys()]) {
      const at = key.indexOf(":");
      const run = this.runs.get(key.slice(0, at));
      const node = run?.nodes[key.slice(at + 1)];
      const keep = Boolean(node) && ACTIVE.includes(run.status) && watched(node);
      if (!keep) this.watch.delete(key);
    }
  }

  /**
   * Reads what each watched Claude Code transcript (`watch` entries with a path, or `only`) got since the last read, in
   * one command for all of them, into each entry's `got` for agentOf.
   */
  async growTranscripts(only = null) {
    const list = (only ?? [...this.watch.values()]).filter((w) => w.path);
    if (!list.length) return;
    const got = await transcriptsGrowth(list.map((w) => ({ path: w.path, from: w.size ?? 0 }))).catch(() => list.map(() => null));
    list.forEach((w, i) => { w.got = got[i]; });
  }

  /**
   * The Esc that stopped node `id`'s turn, as `{id, at}` with the session in its id, from the `stop` that its adapter
   * read, or null. An Esc from before this round or this terminal does not count, nor one that the node handled
   * (`interrupted`), nor for WAKE_MS one from before a message that you sent since: the transcript may not have it yet.
   */
  freshStop(run, id, stop) {
    const node = run.nodes[id];
    if (!stop || !(stop.at > Math.max(node.roundAt ?? 0, node.bound ?? 0))) return null;
    if (stop.at < (node.toldAt ?? 0) && Date.now() - node.toldAt < WAKE_MS) return null;
    const key = stopKey(node, stop);
    return key === node.interrupted ? null : { id: key, at: stop.at };
  }

  /**
   * Whether the agent of node `id` works again after the Esc it handled or waits to handle: its transcript has a new
   * message, an answer or a tool call after that Esc. Only the transcript says so, as Herdr's status can be an old one.
   */
  resumed(run, id) {
    const node = run.nodes[id], was = node.bg?.stop ?? (node.reply?.interrupted ? node.interrupted : null), list = this.entriesOf(run.id, id);
    if (!was || node.start || !list.length) return false;
    const stop = this.adapterFor(run, id).interrupt(list, "idle");
    return !stop || stopKey(node, stop) !== was;
  }

  /**
   * Handles an Esc in a working node that its transcript shows while Herdr's status does not change, as for Claude Code
   * with a subagent that runs on: reads the report as at the end of a turn. A node that already waits for the work it
   * left running does that when the work ends (pollBackground).
   */
  async pollStop(run, id, word, tick = null) {
    const node = run.nodes[id];
    if ((node.state !== "working" && !(node.state === "needs" && node.reply && !node.reply.interrupted)) || node.bg || node.start || word === "blocked") return;
    if (!this.freshStop(run, id, this.adapterFor(run, id).interrupt(this.entriesOf(run.id, id), word))) return;
    const event = await this.effect(run, { kind: "read-report", node: id, path: `${run.worktree}/${pathsOf(run, id, node.round).report}` });
    if (event?.stop || event?.report || event?.problem) await this.dispatch(this.runs.get(run.id) ?? run, event, tick);
  }

  /**
   * The work that node `id`'s agent left running in the background, `{count, label}`, from its transcript: what started
   * in this round, in the terminal the node has now. Reads what the file got since the last read, with no cut, so no
   * start or end is lost. Null when the runtime records no such work, or when not all of the file was read: the caller
   * then shows the reply card.
   */
  async backgroundOf(run, id) {
    const node = run.nodes[id], adapter = this.adapterFor(run, id);
    if (!adapter.backgroundLines) return null;
    const path = (await this.findNodeTranscript(run, id, adapter))?.path;
    const known = path && this.tasksOf(run, id, path), got = known && (await readWork(known, adapter));
    if (!got) return null;
    return adapter.backgroundWork(known.state, { now: Date.now(), since: Math.max(node.roundAt ?? 0, node.bound ?? 0), grewAt: got.grewAt });
  }

  /** What the runner read of the background work in the transcript at `path` of node `id`'s agent, from its start. */
  tasksOf(run, id, path) {
    const key = `${run.id}:${id}`;
    if (this.tasks.get(key)?.path !== path) this.tasks.set(key, workAt(path));
    return this.tasks.get(key);
  }

  /**
   * Looks again at a node that rests while its background work runs (`bg`): saves a changed number of tasks, and once
   * none runs, or the runner cannot tell, ends the wait, so that run.js reads the report and the reply card can show.
   */
  async pollBackground(run, id, tick = null) {
    const { bg } = run.nodes[id], work = (await this.backgroundOf(run, id)) ?? { count: 0, label: "" };
    if (work.count === bg.count && work.label === bg.label) return;
    await this.dispatch(this.runs.get(run.id) ?? run, { type: "background", node: id, ...work }, tick);
  }

  /**
   * Answers node `node`'s open prompt with option `option` (from 0), as a person does in its terminal: presses the
   * keys that the node's runtime adapter gives for it, in one hc call. `shown` is the id of the prompt that the click
   * was on: a click that waited in the queue answers no other prompt. Right before the press it reads the prompt again,
   * and presses only when the same prompt, with the same part, choices and picks, is still on the screen of the same
   * terminal. The node then counts as working until its status says otherwise. When a key moves on to the next part of
   * a question, or picks one of several options, the node keeps its card in the state that the adapter's `answering`
   * gives, and readPart reads the screen again outside the queue. A stopped or done run throws (mustWork).
   */
  async answer(run, node, option, tick = null, shown = null) {
    mustWork(run);
    const n = run.nodes[node];
    if (!n?.terminal || !n.ask || (shown && shown !== n.ask.id) || !(await this.ownState(run, node)).agent) throw new Error("The question is no longer open.");
    const adapter = this.adapterFor(run, node);
    const now = await readAsk(n.terminal, adapter, this.entriesOf(run.id, node));
    if (!now || now.id !== n.ask.id || this.runs.get(run.id)?.nodes[node]?.terminal !== n.terminal) throw new Error("The question is no longer open.");
    const keys = adapter.answerKeys(now, Number(option));
    if (!keys?.length) throw new Error("One click cannot answer this question. Answer it in the chat.");
    const r = await hc(["keys", n.terminal, ...keys]);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "hc keys failed");
    const k = `${run.id}:${node}`;
    const next = adapter.answering(now, Number(option));
    if (next) {
      const press = { at: Date.now(), id: next.id };
      this.parts.set(k, press);
      await this.dispatch(run, { type: "answering", node, ask: next }, tick);
      this.readPart(run.id, node, n.terminal, press);
      return;
    }
    this.parts.delete(k);
    this.askAt.set(k, Date.now());
    this.answered.set(k, { id: now.id, at: Date.now() });
    await this.dispatch(run, { type: "status", node, status: "working", ...(n.turn > 0 ? {} : { input: true }) }, tick);
  }

  /**
   * Reads the question of node `node` after a press on one part or on one of several picks (`press`, from answer),
   * outside the runner's queue: PART_READ_MS after the press, then every PART_READ_MS until a read gives another part,
   * the new picks, another question or none, or PART_WAIT_MS passes. A read that sameDialogRead drops waits for the
   * next, and so does a read with no question in the first PART_GRACE_MS. The read that ends it goes into the run in the
   * queue, only while the node's card still reads for that press; after PART_WAIT_MS that is the part still
   * on the screen, not answered. A later press on the same node stops this one.
   */
  async readPart(runId, node, terminal, press) {
    const k = `${runId}:${node}`;
    if (!this.cx?.sleep) {
      this.parts.delete(k);
      return;
    }
    const adapter = this.adapterFor(this.runs.get(runId), node);
    let got = null;
    for (;;) {
      await this.cx.sleep(PART_READ_MS);
      if (this.parts.get(k) !== press) return;
      got = await readAsk(terminal, adapter, this.entriesOf(runId, node)).catch(() => undefined);
      const reading = this.runs.get(runId)?.nodes[node]?.ask;
      if (!(reading?.reading || reading?.picked) || reading.id !== press.id) return;
      const since = Date.now() - press.at;
      if (!got && since < PART_GRACE_MS) continue;
      if (!got || !adapter.sameDialogRead(reading, got) || since >= PART_WAIT_MS) break;
    }
    await this.serial(async () => {
      const run = this.runs.get(runId);
      const ask = run?.nodes[node]?.ask;
      if (this.parts.get(k) !== press || !(ask?.reading || ask?.picked) || ask.id !== press.id) return;
      this.parts.delete(k);
      this.askAt.set(k, Date.now());
      if (got) await this.dispatch(run, { type: "status", node, status: "blocked", ask: got });
    }).catch((e) => this.problem(`reading the next part of ${node}'s question: ${e.message}`));
  }

  /** The runtime adapter of node `id` of `run`. */
  adapterFor(run, id) {
    return adapterOf(run?.flow?.nodes?.find((d) => d.id === id)?.runtime);
  }

  /** The transcript entries the runner has of a node's round that works now (see agentOf); [] when it has none. */
  entriesOf(runId, id) {
    return this.watch.get(`${runId}:${id}`)?.list ?? [];
  }

  /**
   * Gets a run ready for new instructions: makes its worktree again from its branch when the worktree is gone (the
   * branch comes from origin when it is not here), and opens its space again when it is closed. The run keeps its
   * `ownSpace`: a space that begin() made for the run is made again for the run, and a canvas's space stays the canvas's.
   */
  async reopen(run, tick = null) {
    if (!run.handoff) await this.save({ ...run, handoff: `${this.modDir}/tools/handoff.mjs` }, tick);
    if (run.where !== "folder" && run.worktree && run.branch && !(await isDir(run.worktree))) {
      await git(["worktree", "prune"], run.repo).catch(() => {});
      const here = await git(["rev-parse", "--verify", "--quiet", `refs/heads/${run.branch}`], run.repo).then(() => true, () => false);
      if (!here) await git(["fetch", "--quiet", "origin", `${run.branch}:${run.branch}`], run.repo);
      await makeDir(dirname(run.worktree));
      await git(["worktree", "add", run.worktree, run.branch], run.repo);
      await this.exclude(run.repo);
      await this.inherit(run.worktree).catch(() => {});
    }
    if (!this.spaceId(run)) {
      const next = { ...run, spaceId: null };
      if (!this.spaceId(next)) command("space.new", { name: run.space, folder: run.folder || run.worktree, focus: false });
      next.spaceId = await this.waitForSpace(next);
      await this.save(next, tick);
    }
    const latest = this.runs.get(run.id) ?? run;
    if (latest.releasedAt || latest.expireBlockedAt) {
      await this.dispatch(latest, { type: "reopened" }, tick);
    }
  }


  /** The run a command means: the one it names, else the one whose space is in front, else the only one that waits on this kind of node. */
  target(waits, id = null) {
    if (id) return this.list().find((r) => r.id === id && ACTIVE.includes(r.status)) ?? null;
    const here = focused()?.space;
    const mine = this.list().find((r) => ACTIVE.includes(r.status) && r.spaceId && r.spaceId === here);
    if (mine) return mine;
    const waiting = this.list().filter((r) => ACTIVE.includes(r.status) && waits(r));
    return waiting.length === 1 ? waiting[0] : null;
  }

  /** A palette command: `approve` the plan that waits, or `stop` a run; `approve:<run>` and `stop:<run>` name the run. */
  async command(name) {
    const { verb, run: id } = commandOf(name);
    if (verb === "approve") {
      const run = this.target(waitingGate, id);
      if (!run || !waitingGate(run)) return this.toast(id ? `Agent Flows: run #${id} has no plan that waits for you.` : "Agent Flows: no plan waits for you here. Open the run's space first.", "warning");
      await this.serial(() => this.act({ action: "approve", run: run.id, node: waitingGate(run).id }));
    } else if (verb === "stop") {
      const run = this.target(() => true, id);
      if (!run) return this.toast(id ? `Agent Flows: run #${id} is not running.` : "Agent Flows: open the space of the run to stop.", "warning");
      await this.serial(async () => this.endAgents(null, [await this.dispatch(run, { type: "stop" })]));
      this.toast(`${run.name} #${run.number} stopped. Its agents end; their chats open again from their sessions.`, "info");
    }
  }

  /** The canvas a request names: one of yours in workflows/, else an example the mod ships. */
  async workflow(name) {
    const file = `${slugOf(name, "run")}.json`;
    for (const dir of [this.workflowsDir, `${this.modDir}/examples`]) {
      const text = await readText(`${dir}/${file}`);
      if (text === null) continue;
      const { flow, problems } = parse(text);
      if (problems.length) throw new Error(`${name}: ${problems[0].text}`);
      return flow;
    }
    throw new Error(`there is no canvas "${name}"`);
  }

  /**
   * Starts a run of one workflow of a canvas, `{canvas, request, text, where}`: `request` is the Request node (the only
   * one when left out), `where` is "worktree" (a new worktree and branch from the git root of the canvas folder) or
   * "folder" (the Request's own folder when it names one, else the canvas folder; one run at a time in a folder). Its
   * agent tabs go in the canvas's space, which opens again when it is closed. `{workflow, text}` names the canvas as
   * `workflow`; a template with no space takes `repo` and gets a new space. Saves the run, fires its Request and
   * answers the run. The git work (fetch, worktree) runs outside the runner's queue, as a fetch can take seconds; only
   * the save and the first dispatch wait in it. Call it outside serial(): it queues its own part.
   */
  async start(req) {
    const ready = await this.prepare(req);
    try {
      return await this.serial(() => this.begin(ready));
    } finally {
      this.reserved.delete(ready.number);
    }
  }

  /**
   * The next run's number: one above every run's number, every deleted run's (`deleted`), every number held for a run
   * that starts, and `more`, such as the run files on disk. The Run dialog shows its branch with it.
   */
  nextNumber(...more) {
    return Math.max(0, ...this.list().map((r) => r.number), ...this.deleted.map((d) => d.number), ...this.reserved, ...more.flat()) + 1;
  }

  /**
   * A run's number, folder, branch and worktree, made outside the queue; its number is held until the run is saved. A
   * number whose branch is there already, here or on origin, goes free again, and the run takes the next higher one.
   * `createdBranch` is the branch that git made for the run, which a delete of the run may delete. It is null for a run in
   * the canvas folder. When that folder is on no work branch, `plannedBranch` is the one its agents make.
   */
  async prepare({ canvas = null, workflow = null, request = null, text, where = "worktree", repo = "" }) {
    if (!String(text ?? "").trim()) throw new Error("the request has no text");
    const slug = canvas ?? workflow;
    const whole = await this.workflow(slug);
    const flow = workflowOf(whole, request);
    if (!flow) throw new Error(request ? `${whole.name} has no Request ${request}` : `${whole.name} has several workflows: name its Request`);
    const canvasFolder = expand(String(whole.folder || repo || ""));
    if (!canvasFolder.trim()) throw new Error(`${whole.name} has no folder`);
    const inPlace = where === "folder";
    const own = flow.nodes.find((n) => n.kind === "request")?.folder;
    const folder = inPlace && own ? expand(own) : canvasFolder;
    if (inPlace && own && !(await isDir(folder))) throw new Error(`the workflow's folder ${own} is not there`);
    if (inPlace) this.checkFree(folder);
    const root = await git(["rev-parse", "--show-toplevel"], folder).catch(() => null);
    if (!root && !inPlace) throw new Error(`${folder} is not in a git repository, so a run cannot make a worktree there; run it in the canvas folder`);
    const onDisk = (await listDir(this.runsDir)).map((n) => Number.parseInt(n, 10)).filter(Number.isFinite);
    const gone = (await this.readDeleted()).map((d) => d.number);
    let number = this.nextNumber(onDisk, gone);
    this.reserved.add(number);
    try {
      const name = slugOf(flow.name, "run");
      let worktree = folder, branch = "", base = "", createdBranch = null, plannedBranch = "";
      if (inPlace) branch = root ? await git(["rev-parse", "--abbrev-ref", "HEAD"], folder).catch(() => "") : "";
      if (root && (!inPlace || isDefaultBranch(branch))) {
        await git(["fetch", "--quiet", "origin"], root).catch(() => {});
        while (!canMake((plannedBranch = branchOf(text, number)), await branchNames(root))) {
          const next = this.nextNumber(onDisk, gone);
          this.reserved.delete(number);
          this.reserved.add((number = next));
        }
      }
      if (!inPlace) {
        branch = plannedBranch;
        plannedBranch = "";
        worktree = `${await this.worktreesDir(root)}/${root.split("/").pop()}/af-${name}-${number}`;
        base = await this.baseOf(root, flow.nodes.find((n) => n.kind === "request")?.base || whole.base || "");
        await makeDir(dirname(worktree));
        // With an upstream, git also writes .git/config, and the second of 2 starts at once fails on its lock.
        await git(["worktree", "add", "--no-track", "-b", branch, worktree, base], root);
        createdBranch = branch;
      }
      if (root) await this.exclude(root);
      if (root) await this.inherit(worktree).catch((e) => this.toast(`Agent Flows: the worktree did not get the repo's Claude context: ${e.message}`, "warning"));
      return { slug, whole, flow, text: String(text), inPlace, folder, root, number, worktree, branch, base, createdBranch, plannedBranch };
    } catch (e) {
      this.reserved.delete(number);
      throw e;
    }
  }

  /** Throws when a run that is still going works in `folder`: one run at a time can use a folder. */
  checkFree(folder) {
    const busy = this.list().find((r) => r.where === "folder" && r.folder === folder && ACTIVE.includes(r.status));
    if (busy) throw new Error(`run #${busy.number} works in ${folder} now; use a new worktree`);
  }

  /** The part of a start that changes the runs, in the queue: the space, the save and the first dispatch. */
  async begin({ slug, whole, flow, text, inPlace, folder, root, number, worktree, branch, base, createdBranch, plannedBranch }) {
    if (inPlace) this.checkFree(folder);
    const space = whole.space?.name || `${flow.name} #${number}`;
    const run = newRun({ id: String(number), number, flow, repo: root ?? folder, text, worktree, branch, space, now: Date.now() });
    Object.assign(run, { handoff: `${this.modDir}/tools/handoff.mjs`, canvas: slug, canvasName: whole.name, request: flow.nodes.find((n) => n.kind === "request")?.id ?? null, where: inPlace ? "folder" : "worktree", folder, createdBranch });
    if (base) run.base = base;
    if (plannedBranch) run.plannedBranch = plannedBranch;
    const open = whole.space ? findSpace(whole.space, (spaces() ?? []).filter((s) => !s.machine), folder, whole.name) : null;
    if (open) run.spaceId = open.id;
    else {
      command("space.new", { name: space, folder: whole.space ? folder : worktree, focus: false });
      run.spaceId = await this.waitForSpace(run);
      if (!whole.space) run.ownSpace = true;
    }
    this.runs.set(run.id, run);
    await this.dispatch(run, { type: "start" });
    return this.runs.get(run.id) ?? run;
  }

  /**
   * The ref a run's new worktree starts from: `named`, the Request's or the canvas's `base`, when it names one; else
   * foundBase's, the one the settings dialog shows as its hint.
   */
  async baseOf(root, named) {
    if (named) {
      if (await git(["rev-parse", "--verify", "--quiet", named], root).then(() => true, () => false)) return named;
      throw new Error(`${named} is not a branch of ${root}; change \`base\` of the Request node or of the canvas file, or ask the canvas's pilot to change it`);
    }
    return (await foundBase(root))?.ref ?? "HEAD";
  }

  /**
   * Where runs make their worktrees: `worktrees` in <data>/config.json, else Herdr's `worktrees.directory` setting, else
   * a worktrees folder next to the repo, so the CLAUDE.md files of the repo's parent folders still apply. Each run's
   * worktree is <here>/<repo>/af-<workflow>-<number>.
   */
  async worktreesDir(root) {
    let mine = null;
    try {
      mine = JSON.parse((await readText(`${this.dataDir}/config.json`)) ?? "{}")?.worktrees ?? null;
    } catch {}
    const theirs = settings()?.worktrees?.directory;
    return expand(String(mine || theirs || `${dirname(root)}/worktrees`));
  }

  /**
   * Gives a worktree of a repo the Claude context the main checkout has: Claude Code keeps memory per folder, so the
   * worktree's memory folder becomes a link to the main checkout's, and the untracked .claude/settings.local.json and
   * CLAUDE.local.md are copied in. Nothing happens for the main checkout itself or when the worktree has its own.
   */
  async inherit(folder) {
    const common = await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], folder).catch(() => "");
    if (!common.endsWith("/.git")) return;
    const main = dirname(common);
    const top = await git(["rev-parse", "--show-toplevel"], folder).catch(() => "");
    if (!top || top === main) return;
    const projects = `${home()}/.claude/projects`;
    const from = `${projects}/${projectDir(main)}/memory`, to = `${projects}/${projectDir(top)}`;
    await exec("/bin/sh", ["-c", 'mkdir -p "$1" "$2" && { [ -e "$2/memory" ] || ln -s "$1" "$2/memory"; }', "sh", from, to], { timeout: 10000 });
    for (const rel of [".claude/settings.local.json", "CLAUDE.local.md"]) {
      await exec("/bin/sh", ["-c", '[ -f "$1/$3" ] && [ ! -e "$2/$3" ] && mkdir -p "$(dirname "$2/$3")" && cp -p "$1/$3" "$2/$3"; true', "sh", main, top, rel], { timeout: 10000 });
    }
  }

  /** Keeps the run folder out of git in every worktree of the repo, through its shared info/exclude. */
  async exclude(root) {
    const common = await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], root);
    const path = `${common}/info/exclude`;
    const now = (await readText(path)) ?? "";
    if (now.split("\n").includes(`${RUN_DIR}/`)) return;
    await writeText(path, `${now}${now && !now.endsWith("\n") ? "\n" : ""}${RUN_DIR}/\n`);
  }

  /** The id of a space just made: Herdr lists it a moment after space.new returns. */
  async waitForSpace(run) {
    for (let i = 0; i < 30; i += 1) {
      const id = this.spaceId(run);
      if (id) return id;
      await this.cx.sleep(100);
    }
    throw new Error(`the space "${run.space}" did not open`);
  }

  /**
   * Shares the runs that work or have an agent that still runs, as `agent-flows.runs`: [{spaceId, run, number,
   * workflow, text, status, canvas, canvasName, agents: [{id, node, terminal}]}]. Another mod's sidebar can draw each run under
   * its canvas with its agents; their terminals have no tab, so the agents are listed by terminal address. It can
   * count each run that needs you and leave the listed agents out of its count. It runs at the end of each tick and
   * after each save of a run (dispatch), so an action drops its wait at once. Only a change is shared.
   */
  shareTabs() {
    const live = new Set((terminals() ?? []).filter((t) => t.state === "live").map((t) => t.address));
    const out = [];
    for (const run of this.list()) {
      const agents = run.flow.nodes
        .filter((d) => d.kind === "agent" && live.has(addressOf(run.nodes[d.id])))
        .map((d) => ({ id: d.id, node: titleOf(d), terminal: run.nodes[d.id].terminal }));
      if (!ACTIVE.includes(run.status) && !agents.length) continue;
      out.push({ spaceId: this.spaceId(run), run: run.id, number: run.number, workflow: run.name, text: run.text.slice(0, 80), status: run.status, canvas: run.canvas ?? null, canvasName: run.canvasName ?? null, agents });
    }
    const text = JSON.stringify(out);
    if (text === this.sharedTabs) return;
    this.sharedTabs = text;
    setShared(sharedKey("runs"), out);
  }

  /**
   * What cannot wait for the next tick, from Herdr's lists only, so the click loop runs it 4 times a second: a starting
   * agent whose terminal shows in the tab of one of its tries gets it in its node (bindOwn), so that an early finish is
   * the run's own, and a node that waits for you, or stopped, whose terminal works again, as you answered it in its chat,
   * is observed at once. A node with a pending start has no such wait: followStart goes on with it.
   * Each does its work in the runner's queue; the tick does it too, for one that fails here.
   */
  async look() {
    if (!this.loaded || this.replaced()) return;
    const live = new Map((terminals() ?? []).filter((t) => t.state === "live").map((t) => [t.address, t]));
    const work = [];
    for (const run of this.runs.values()) {
      if (!ACTIVE.includes(run.status)) continue;
      for (const [id, node] of Object.entries(run.nodes)) {
        const key = `${run.id}:${id}`, doing = this.looks.get(key);
        const tabs = node.start?.attempts.length ? node.start.attempts.map((a) => a.tab) : [node.tab];
        if (isWorking(run, node) && !addressOf(node) && tabs.some(Boolean)) {
          if (doing === "bind" || !tabs.some((tab) => live.has(this.shownIn(run, tab)))) continue;
          this.looks.set(key, "bind");
          work.push(this.bindOwn(run.id, id).catch(() => {}).finally(() => { if (this.looks.get(key) === "bind") this.looks.delete(key); }));
          continue;
        }
        const t = live.get(addressOf(node));
        const answered = !node.start && (node.asks || node.reply || node.bg || isStop(node.agent)) && node.seen !== "working" && t?.status === "working";
        if (!answered) {
          if (doing && doing !== "bind") this.looks.delete(key);
          continue;
        }
        const turn = `turn ${t.turn ?? ""}`;
        if (doing === turn) continue;
        this.looks.set(key, turn);
        work.push(this.observeAnswer(run.id, id).catch((e) => this.problem(`run ${run.number}: ${e.message}`)));
      }
    }
    await Promise.all(work);
  }

  /** Observes a run whose node `id` was answered in its chat, in the queue, while its address is still the node's terminal. */
  async observeAnswer(runId, id) {
    await this.serial(async () => {
      if (!ACTIVE.includes(this.runs.get(runId)?.status) || !(await this.ownState(this.runs.get(runId), id)).live) return;
      await this.growTranscripts();
      await this.observe(this.runs.get(runId));
    });
  }

  /** The run's space: the one it made, by id; by name only until the id is known. */
  spaceId(run) {
    const all = spaces();
    if (run.spaceId) return all.some((s) => s.id === run.spaceId) ? run.spaceId : null;
    return all.find((s) => s.name === run.space)?.id ?? null;
  }

  /**
   * Turns what Herdr shows about a run's agents into events: the terminal found, a status changed. An agent starts in
   * a tab of its own, which types its task; once it works, its terminal is parked (no tab, it keeps running), and the
   * canvas tab opens it in the chat dialog when you click its node's chat icon. A parked agent's status comes from hc.
   * A lost agent that waits for its decision or in the queue of the recovery is not read, and a terminal that is not the
   * agent's any more (owns in recover.js) counts as none.
   * A working node whose `wake` is WAKE_MS old gets its status again with no change, so run.js reads its report.
   */
  async observe(run, tick = null) {
    const id = this.spaceId(run);
    const space = id && spaces().find((s) => s.id === id);
    if (!space) return;
    const all = panes();
    for (const [id, node] of Object.entries(run.nodes)) {
      if (node.start || node.recover?.state === "queued" || this.recovery.pending.has(`${run.id}:${id}`)) continue;
      const tab = node.tab && space.tabs.find((t) => t.name === node.tab);
      // A closed node that lost its terminal takes only a live one from its tab: else it would lose it again each tick.
      let own = tab && all.find((p) => p.tab === tab.id && p.terminal && (!replyClosed(node) || node.terminal || liveAt(p.terminal)));
      if (own && node.term && own.terminal !== node.terminal) {
        const st = await terminalState(own.terminal);
        if (st.live && !st.agent) own = null;
      }
      const terminal = own?.terminal ?? addressOf(node);
      if (!terminal || !(await this.recovery.owns(run, id, terminal))) {
        if (replyClosed(node) || node.detached || node.recover?.state === "failed") await this.pollReport(this.runs.get(run.id) ?? run, id, "idle", tick);
        else if (lateFits(node)) await this.pollLate(this.runs.get(run.id) ?? run, id, tick);
        continue;
      }
      const pane = all.find((p) => p.terminal === terminal);
      const status = pane ? pane.status : (await terminalState(terminal)).status;
      let current = this.runs.get(run.id);
      if (terminal !== current.nodes[id].terminal) current = await this.dispatch(current, { type: "started", node: id, terminal }, tick);
      current = await this.recovery.bind(current, id, tick);
      const stuck = await this.agentOf(current, id, terminal, status).catch(() => null);
      if (this.resumed(current, id)) current = await this.dispatch(current, { type: "status", node: id, status: "working", resumed: true, ...(status === "working" ? {} : { input: true }) }, tick);
      const changed = stuck && sameAgent(stuck.agent, current.nodes[id].agent) === false;
      const found = await this.askOf(current, id, terminal, status);
      const held = Boolean(found?.held), ask = held ? null : found;
      const word = ask ? "blocked" : status;
      const asked = ask && JSON.stringify(ask) !== JSON.stringify(current.nodes[id].ask);
      const turn = (terminals() ?? []).find((t) => t.address === terminal)?.turn ?? null;
      const turned = turn !== null && turn !== current.nodes[id].turn;
      const wake = current.nodes[id].wake, late = Boolean(wake) && current.nodes[id].state === "working" && Date.now() - wake.at >= WAKE_MS;
      if (word && !held && (word !== current.nodes[id].seen || changed || asked || turned || late)) current = await this.dispatch(current, { type: "status", node: id, status: word, ...(stuck ? { agent: stuck.agent } : {}), ...(ask ? { ask } : {}), ...(turn !== null ? { turn } : {}) }, tick);
      if (own && status && status !== "idle") command("terminal.park", { terminal });
      await this.pollReport(current, id, held ? null : word, tick);
      current = this.runs.get(run.id) ?? current;
      if (!held) await this.pollStop(current, id, word, tick);
      current = this.runs.get(run.id) ?? current;
      if (current.nodes[id].bg && current.nodes[id].state === "working") await this.pollBackground(current, id, tick);
    }
  }

  /**
   * The open prompt of a working agent node whose status may cover one (`mayAsk` of its adapter): blocked for every
   * runtime, and for Codex also a rest or no status, as its plan prompt and its folder trust show then. It is read when
   * the status changes, then again every ASK_MS while it stays, to see a new prompt. Null when none is open. A prompt at
   * a status that is not blocked goes into the run as blocked, so its node keeps its card; between two reads of it, and
   * when hc cannot tell, askOf gives `{held: true}`. So it does when the status says blocked and the read finds nothing
   * that waits for you, as while Antigravity signs in. Right after an answer, Herdr's status
   * can still say blocked with the question just answered: then it gives `{held: true}`, and observe dispatches
   * nothing, until the status leaves blocked, another question opens, or ANSWERED_MS passes. After a press on one part
   * of a question with several parts, readPart reads the next part: `{held: true}` while it does, and while the status
   * is not blocked for less than PART_GRACE_MS. A card that still reads after that (as after a reload, which loses the
   * press) gets the question read again at once.
   */
  async askOf(run, id, terminal, status) {
    const key = `${run.id}:${id}`;
    const node = run.nodes[id];
    const def = run.flow.nodes.find((d) => d.id === id);
    const adapter = adapterOf(def?.runtime);
    const press = node.ask?.reading || node.ask?.picked ? this.parts.get(key) : null;
    if (press) {
      const since = Date.now() - press.at;
      if (adapter.mayAsk(status) ? since < PART_WAIT_MS + 2 * PART_READ_MS : since < PART_GRACE_MS) return { held: true };
      this.parts.delete(key);
    }
    const blocked = status === "blocked";
    if (!adapter.mayAsk(status) || def?.kind !== "agent" || node.state !== "working") {
      this.askAt.delete(key);
      this.answered.delete(key);
      return null;
    }
    const now = Date.now(), entries = this.entriesOf(run.id, id);
    const read = () => readAsk(terminal, adapter, entries).catch(() => undefined);
    const covered = !blocked && node.seen === "blocked" && Boolean(node.ask);
    const answered = this.answered.get(key);
    if (answered && now - answered.at >= ANSWERED_MS) this.answered.delete(key);
    else if (answered) {
      if (blocked && now - (this.askAt.get(key) ?? 0) < ASK_MS) return { held: true };
      if (!blocked && now - answered.at < PART_GRACE_MS) return { held: true };
      this.askAt.set(key, now);
      const ask = await read();
      if (blocked ? !ask || ask.id === answered.id : ask?.id === answered.id) return { held: true };
      this.answered.delete(key);
      return ask ?? null;
    }
    const same = blocked ? node.seen === "blocked" : covered || node.seen === status || (!status && !node.seen);
    if (same && !node.ask?.reading && now - (this.askAt.get(key) ?? 0) < ASK_MS) return covered ? { held: true } : null;
    this.askAt.set(key, now);
    const ask = await read();
    if (ask === undefined) return covered ? { held: true } : null;
    return ask === null && blocked ? { held: true } : ask;
  }

  /**
   * Reads a resting agent's report when it is there: a turn shorter than a tick shows no "working" between two "done"s,
   * so the status alone can miss it. A missing report counts only on a status change, in run.js. With no report of this
   * round, a node that takes the report of an earlier one (lateFits) gets that.
   */
  async pollReport(run, id, status, tick = null) {
    const node = run.nodes[id];
    if ((node.state === "working" || node.detached || node.recover?.state === "failed") && (status === "done" || status === "idle")) {
      const path = `${run.worktree}/${pathsOf(run, id, node.round).report}`;
      if ((await readText(path)) !== null) {
        const event = await this.effect(run, { kind: "read-report", node: id, path });
        if (event) await this.dispatch(run, event, tick);
        return;
      }
    }
    if (lateFits(node) && status !== "working") await this.pollLate(run, id, tick);
  }

  /**
   * The terminal of a node's tab, for a send while the agent of the round before still starts there: the tab of that
   * name in the run's space, then its pane with a terminal, once an agent is in front in it. Looks every SEND_POLL_MS
   * for at most SEND_WAIT_MS; null when none comes.
   */
  async tabTerminal(run, tab) {
    for (let waited = 0; ; waited += SEND_POLL_MS) {
      const address = this.shownIn(run, tab);
      if (address && (await terminalState(address)).agent) return address;
      if (waited >= SEND_WAIT_MS) return null;
      await this.cx.sleep(SEND_POLL_MS);
    }
  }

  /** The terminal that the tab named `tab` shows in the run's space now, or null. */
  shownIn(run, tab) {
    const space = tab && (spaces() ?? []).find((s) => s.id === this.spaceId(run));
    const t = space && space.tabs?.find((x) => x.name === tab);
    return (t && (panes() ?? []).find((p) => p.tab === t.id && p.terminal)?.terminal) || null;
  }

  /**
   * Saves the address of a starting agent's terminal in its node before a pass sees it: for look(), and for a chat that
   * takes the terminal out of its tab, as the runner finds it only by the tab until then. Looks outside the queue, and
   * saves in it only while the node still works in the same round with no terminal, and its tab still shows that one.
   */
  async bindOwn(runId, id) {
    const run = this.runs.get(runId), was = run?.nodes[id];
    const claim = was?.start ? await this.claimOf(run, id) : null;
    if (was?.start && !isTaken(claim)) return;
    const tab = claim?.tab ?? was?.tab;
    const address = was && this.shownIn(run, tab);
    if (!address || !(await terminalState(address)).agent) return;
    await this.serial(async () => {
      const now = this.runs.get(runId), node = now?.nodes[id];
      if (!node || (node.terminal && !node.start) || !isWorking(now, node) || node.round !== was.round || node.start?.no !== was.start?.no) return;
      if ((!claim && node.tab !== tab) || this.shownIn(now, tab) !== address) return;
      await this.startDone(`${runId}:${id}`, () => this.dispatch(now, { type: "started", node: id, tab, terminal: address }));
    });
  }

  /**
   * Reads the report of each earlier round that was still open when the node's last round started, while that last
   * round failed or ended with no report (lateFits), and dispatches the first one that the node can use
   * (lateReportFits) as a report of its round. A report that is not JSON, or does not give what the wires carry, is
   * skipped, so it changes nothing in the run.
   */
  async pollLate(run, id, tick = null) {
    for (const round of run.nodes[id].open) {
      const text = await readText(`${run.worktree}/${pathsOf(run, id, round).report}`);
      if (text === null) continue;
      let report;
      try {
        report = JSON.parse(text);
      } catch {
        continue;
      }
      if (lateReportFits(run, id, round, report)) return this.dispatch(run, { type: "report", node: id, report, round }, tick);
    }
  }

  /**
   * Applies an event, saves the run, shares the runs, then carries out each effect; effects that learn something apply it
   * in turn, as part of the same `work`. Until load() read every saved run, and once a newer build took over, it shares
   * nothing. The work has workLimit from before its first save, also outside a tick: past that it rejects, so
   * the queue goes on, and nothing of it that answers later may save, write, type or open a tab. A start that was cut
   * off so stays pending in the run, and followStart goes on with it.
   */
  dispatch(run, event, tick = null, work = null) {
    if (work) return this.carry(run, event, tick, work);
    const mine = { run: run.id, tick, at: Date.now(), late: false, done: false, doing: null, keys: new Set(), start: null, note: null, fail: null };
    this.works.add(mine);
    const late = new Promise((_ok, fail) => { mine.fail = fail; });
    this.atLimit(this.workLimit, () => this.lateWork(mine));
    this.atLimit(PENDING_MS, () => {
      if (!mine.done && !mine.late && mine.doing) mine.note = this.note("no answer yet", mine.doing, { pending: true });
    });
    const done = this.carry(run, event, tick, mine).finally(() => this.endWork(mine));
    return Promise.race([done, late]);
  }

  /** Runs `then` once `ms` have passed. A sleep that comes back early, as one that Herdr canceled may, runs nothing. */
  atLimit(ms, then) {
    const from = Date.now();
    this.cx?.sleep?.(ms)?.then(() => { if (Date.now() - from >= ms * 0.9) then(); }, () => {});
  }

  /** What `call` gives, or an error when it has no answer after `ms`. */
  inTime(call, ms = CLAIM_MS) {
    return Promise.race([call, new Promise((_ok, fail) => this.atLimit(ms, () => fail(new Error(`no answer in ${Math.round(ms / 1000)} s`))))]);
  }

  /** Ends an event that settled, and takes its pending entry out of runner-problems.json. */
  endWork(work) {
    if (work.late) return;
    work.done = true;
    this.works.delete(work);
    for (const key of work.keys) if (this.starting.get(key) === work) this.starting.delete(key);
    if (!work.note) return;
    this.notes = this.notes.filter((e) => e !== work.note);
    this.saveNotes(true);
  }

  /** Ends an event with no answer: it rejects now, and changes nothing later (see dispatch). */
  lateWork(work, reason = `no answer in ${Math.round(this.workLimit / 1000)} s`) {
    if (work.done || work.late) return;
    work.late = true;
    this.works.delete(work);
    const operation = work.doing?.operation ?? "saving the run";
    for (const key of work.keys) {
      if (this.starting.get(key) === work) this.starting.delete(key);
      this.lost.set(key, { operation, reason });
    }
    if (work.note) {
      Object.assign(work.note, this.entry(work.doing, reason));
      delete work.note.pending;
      this.saveNotes(true);
    } else this.note(reason, work.doing);
    work.fail(new LateWork(`${operation}: ${reason}.${work.keys.size ? " The runner tries the start again." : ""}`));
  }

  async carry(run, event, tick, work) {
    const out = apply(this.runs.get(run.id) ?? run, event);
    for (const fx of out.effects) {
      if (!fx.start || fx.kind === "cancel-start") continue;
      const key = `${run.id}:${fx.start.node}`;
      work.keys.add(key);
      work.start ??= fx.start.node;
      this.starting.set(key, work);
    }
    await this.save(out.run, tick, work);
    if (this.loaded && !this.replaced()) this.shareTabs();
    const over = new Set(), notReady = new Set();
    for (const fx of out.effects) {
      if (fx.kind === "notify" && fx.level === "success" && notReady.has(fx.node)) continue;
      // What the person must see and a finished PR go on also after the limit: nothing else would do them later.
      const always = fx.kind === "notify" || fx.kind === "pr-ready";
      if ((work.late && !always) || over.has(fx.start?.node)) continue;
      let follow = null;
      try {
        follow = await this.effect(out.run, fx, tick, work);
      } catch (e) {
        if (fx.start && (e instanceof LateTick || e instanceof Pending || fx.kind === "write" || fx.kind === "cancel-start")) {
          over.add(fx.start.node);
          if (e instanceof LateTick) continue;
          this.lost.set(`${run.id}:${fx.start.node}`, { operation: work.doing.operation, reason: e.message });
          this.note(e.message, work.doing);
          continue;
        }
        if (fx.kind === "pr-ready") notReady.add(fx.node);
        if (fx.node && fx.kind !== "notify") follow = { type: "failed", node: fx.node, problem: e.message };
        else this.toast(e.message, "error");
      }
      if (!follow) continue;
      if (work.late) {
        if (always) this.serial(() => this.dispatch(this.runs.get(run.id) ?? out.run, follow)).catch((e) => this.problem(`run #${run.number}: ${e.message}`));
        continue;
      }
      await this.dispatch(out.run, follow, tick, work);
    }
    if (work.late) throw new LateWork("this work took too long");
    return this.runs.get(run.id);
  }

  /**
   * The run as it is now, for a step of `start` ({node, round, no}). Throws LateWork when the start is over: its work took
   * too long, a newer build runs, the run stopped, another start took its place, or an agent has the round.
   */
  stillStarts(runId, start, work) {
    this.mayWork(work);
    const run = this.runs.get(runId), now = run?.nodes[start.node]?.start;
    if (!ACTIVE.includes(run?.status) || now?.no !== start.no || now.round !== start.round) throw new LateWork("this start is over");
    return run;
  }

  /** What the claim of node `id`'s pending start says (parseClaim); null when no tab made it yet. */
  async claimOf(run, id) {
    return parseClaim(await this.inTime(readText(claimPath(this.startsDir, run.id, id, run.nodes[id].start))));
  }

  /**
   * Cancels a start, so that no tab of it that comes late starts an agent, and gives what its claim said before: CANCELED
   * when no agent had it. With `stop`, a tab whose agent has it closes (closeTries).
   */
  async cancelStart(runId, start, stop = false) {
    const [bin, args] = cancelArgv(claimPath(this.startsDir, runId, start.node, start), stop);
    const r = await exec(bin, args, { timeout: CLAIM_MS });
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "the claim could not be written");
    return parseClaim(r.stdout);
  }

  /** Cancels the starts that are over and whose cancel did not work before (`cancels` in run.js), of `only` or each run. */
  async cancelOld(tick = null, only = null) {
    for (const { id: runId } of only ? [only] : this.list()) {
      for (const id of Object.keys(this.runs.get(runId)?.nodes ?? {})) {
        for (const fx of this.runs.get(runId).nodes[id].cancels ?? []) {
          if ([...this.works].some((w) => w.run === runId)) continue;
          try {
            const follow = await this.inTime(this.effect(this.runs.get(runId), fx, tick));
            this.step(tick);
            await this.dispatch(this.runs.get(runId), follow, tick);
          } catch (e) {
            if (e instanceof LateTick) throw e;
            this.note(e.message);
          }
        }
      }
    }
  }

  /**
   * Goes on with the pending start of a working node, once no event works on it. The first that fits:
   * - its report is there: the round is done;
   * - an agent took the start (its claim): the node gets that agent's terminal, or, when its tab was there and is gone
   *   for two ticks, its terminal ended;
   * - the runner began to type the brief into an agent that runs, and the answer never came: it is not typed again. The
   *   agent works or its turn count moved, or the node needs you;
   * - a tab of the start still opens: it waits, at most workLimit for each tab;
   * - the node's own agent still runs, or for two ticks nothing is there while Herdr lists the space: the next try, with
   *   the same brief. After START_TRIES tries the start is canceled and the node needs you, with the last operation and
   *   its reason.
   */
  async followStart(run, id, tick = null) {
    const key = `${run.id}:${id}`, s = run.nodes[id].start, seen = `${key}:start-${s.no}`;
    if (this.starting.has(key)) return;
    const at = (operation) => this.mark(operation, { tick, run, node: id });
    const go = (event) => this.dispatch(this.runs.get(run.id) ?? run, { node: id, ...event }, tick);
    const path = `${run.worktree}/${pathsOf(run, id, s.round).report}`;
    at("reading its report");
    const report = await this.inTime(this.effect(run, { kind: "read-report", node: id, path, ended: true })).catch(() => null);
    if (report?.report) return go(report);
    let claim = null, unread = "";
    at("reading its claim");
    try {
      claim = await this.claimOf(run, id);
    } catch (e) {
      unread = e.message;
    }
    this.step(tick);
    const space = (spaces() ?? []).find((x) => x.id === this.spaceId(run));
    const open = (tab) => space?.tabs?.some((t) => t.name === tab);
    if (isTaken(claim)) {
      const terminal = this.shownIn(run, claim.tab) ?? (terminals() ?? []).find((t) => t.state === "live" && guardOf(t.argv)?.id === claim.id)?.address;
      if (terminal) return this.startDone(key, () => go({ type: "started", tab: claim.tab, terminal }));
      if (!space || open(claim.tab)) this.gone.delete(seen);
      else if (await this.goneTwice(seen)) {
        await this.startDone(key, () => go({ type: "taken", no: s.no, tab: claim.tab, gone: true }));
        await go({ type: "ended" });
      }
      return;
    }
    at("checking its terminal");
    const own = await this.ownState(run, id);
    this.step(tick);
    if (s.sending) {
      if (!own.live) return this.startDone(key, () => go({ type: "sent" }));
      const turn = (terminals() ?? []).find((t) => t.address === own.address)?.turn ?? null;
      if (own.status === "working" || own.status === "blocked" || (turn !== null && s.turn !== undefined && turn > s.turn)) return this.startDone(key, () => go({ type: "sent" }));
      if (!(await this.goneTwice(seen))) return;
      const reason = this.lost.get(key)?.reason ?? "Agent Flows stopped before the answer came";
      return this.startDone(key, () => go({ type: "unstarted", sent: true, operation: "typing the brief into its terminal", reason }));
    }
    if (!own.agent) {
      const opens = s.attempts.some((a) => Date.now() - a.at < this.workLimit && open(a.tab));
      if (!space || opens) return void this.gone.delete(seen);
      if (!(await this.goneTwice(seen))) return;
    }
    const why = this.whyLost(run, id, unread, open);
    if (!this.lost.has(key)) this.note(why.reason, { ...this.doing, operation: why.operation });
    if (s.tries >= START_TRIES || claim) {
      at("canceling its start");
      const was = await this.inTime(this.cancelStart(run.id, { node: id, round: s.round, no: s.no })).catch((e) => void this.note(e.message, this.doing));
      this.step(tick);
      if (isTaken(was)) return;
      return this.startDone(key, () => go({ type: "unstarted", ...why }));
    }
    this.lost.delete(key);
    return go({ type: "start-again", ...why, of: START_TRIES, ...(unread ? { hold: true } : {}) });
  }

  /** Runs the last event of a pending start, after which the next start of the node begins with no reason from this one. */
  startDone(key, last) {
    this.lost.delete(key);
    return last();
  }

  /** The last operation of a start that did not go on, and why, `{operation, reason}`. */
  whyLost(run, id, unread, open) {
    const s = run.nodes[id].start, lost = this.lost.get(`${run.id}:${id}`), last = s.attempts.at(-1);
    if (unread) return { operation: "reading its claim", reason: unread };
    if (lost) return lost;
    if (last && open(last.tab)) return { operation: "starting its agent", reason: `its tab opened, but the agent did not start in ${Math.round(this.workLimit / 1000)} s` };
    if (last) return { operation: "opening its tab", reason: "Herdr did not open the tab" };
    if (s.tries === 0) return { operation: "starting its agent", reason: "the run was stopped first" };
    return { operation: "starting its agent", reason: "Agent Flows stopped before it was done" };
  }

  /**
   * Closes the tabs of a start that another tab's agent has, or that was canceled: Herdr leaves a shell in them. It takes a
   * tab only by the claim file and the id in its terminal's own command line, and only while a shell is in front there,
   * also in the tab of a run that is done or deleted. After a stop, the tab whose agent had the start closes too. The last
   * tab of a space stays, as Herdr would close the space with it.
   */
  async closeTries(tick = null) {
    for (const space of (spaces() ?? []).filter((x) => !x.machine)) {
      for (const tab of space.tabs ?? []) {
        if (!isTryTab(tab.name) || this.guards.get(tab.id) === null) continue;
        const terminal = (panes() ?? []).find((p) => p.tab === tab.id && p.terminal)?.terminal;
        if (!terminal) continue;
        let guard = this.guards.get(tab.id), info = null;
        if (!guard) {
          info = await terminalInfo(terminal);
          this.step(tick);
          if (!info) continue;
          guard = guardOf(info.argv);
          if (guard && !isClaimPath(this.startsDir, guard.file)) guard = null;
          this.guards.set(tab.id, guard);
          if (!guard) continue;
        }
        const claim = await readText(guard.file).then(parseClaim).catch(() => null);
        this.step(tick);
        if (!claim || claim.id === guard.id) continue;
        info ??= await terminalInfo(terminal);
        this.step(tick);
        if (guardOf(info?.argv)?.id !== guard.id || (claim.id !== STOPPED && !isShell(info.foreground?.argv))) continue;
        const now = (spaces() ?? []).find((x) => x.id === space.id);
        if (now?.tabs?.length > 1 && now.tabs.some((t) => t.id === tab.id && t.name === tab.name)) command("tab.close", { id: tab.id, confirmed: true });
      }
    }
  }

  /**
   * One try to start a node's agent in a tab of its own. The node's chat ends first, so that two agents never use one
   * session and no chat of the agent before stays. With resume, the agent opens its own session again; when Claude Code
   * deleted the session file, claude --resume would exit at once, so the agent starts a new session. Each later try of
   * the start uses the same session. The try is saved before its tab opens, and its command runs the agent only when no
   * other tab of the start did (guarded in starts.js).
   */
  async startAgent(given, fx, tick, work) {
    const id = fx.node, here = () => this.stillStarts(given.id, fx.start, work);
    let run = here();
    const at = (operation) => this.mark(operation, { work, tick, run, node: id });
    at("closing its old chat");
    await this.endChat(run, id);
    here();
    const r = adapterOf(fx.def.runtime);
    at("reading the list of installed agents");
    const row = programRow(await knownAgents().catch(() => []), r.id);
    run = here();
    if (row?.installed === false) throw new Error(`${r.name} is not installed on this computer. Install it and ask the pilot to continue the run at this node, or click the node and pick another agent with Switch agent.`);
    const base = row?.run ?? null;
    let session = run.nodes[id].start.session;
    if (!session) {
      const last = run.nodes[id].session;
      let resume = Boolean(fx.resume && last && r.resume);
      at("looking for its last session");
      if (resume) resume = Boolean(await findTranscript([run.worktree, run.folder], last, { runtime: r.id }).catch(() => null));
      run = here();
      if (fx.recover && !resume) throw new Error("its session file is gone, so it cannot go on in the same chat");
      session = { id: resume ? last : r.preallocateSession ? uuid() : "", resume };
    }
    const argv = agentArgv(fx.def, base, { session: session.id, resume: session.resume, handoff: `${this.modDir}/tools/handoff.mjs` });
    const space = this.spaceId(run);
    if (!space) throw new Error(`the space "${run.space}" is gone`);
    at("reading its claim");
    if (await this.claimOf(run, id).catch((e) => { throw new Pending(e.message); })) return null;
    run = here();
    const mine = uuid(), tab = tryTab(`#${run.number} ${fx.title}`, mine);
    await this.dispatch(run, { type: "attempt", node: id, id: mine, tab, session: session.id, resume: session.resume, holder: this.recovery.holder }, tick, work);
    run = here();
    at("opening its tab");
    command("tab.new", { space, name: tab, folder: run.worktree, argv: guarded(claimPath(this.startsDir, run.id, id, fx.start), { id: mine, tab }, argv), task: fx.task, focus: false });
    return null;
  }

  /**
   * Types a text into a node's agent, or starts the agent again when its terminal is gone. The brief of a pending start
   * (`fx.start`) goes to the agent once: the run says so before the runner types it, so that no later try types it again.
   * Any other text for a node whose agent still starts waits for that agent.
   */
  async sendTo(given, fx, tick, work) {
    const here = () => (fx.start ? this.stillStarts(given.id, fx.start, work) : given);
    let run = here();
    const at = (operation) => this.mark(operation, { work, tick, run, node: fx.node });
    if (!fx.start && this.runs.get(given.id)?.nodes[fx.node]?.start) return { type: "start-text", node: fx.node, text: fx.text };
    const node = run.nodes[fx.node];
    if (!fx.start && (node.detached || node.recover?.state === "queued")) return { type: "start-text", node: fx.node, text: fx.text };
    const spaceTabs = spaces().find((s) => s.id === this.spaceId(run))?.tabs ?? [];
    const tabOpen = Boolean(node.tab) && spaceTabs.some((t) => t.name === node.tab);
    at("checking its terminal");
    const state = node.terminal ? await this.ownState(run, fx.node) : null;
    run = here();
    if (!state?.agent && (!tabOpen || (state && (fx.start || !state.live)))) {
      if (!fx.start) return { type: "restart", node: fx.node, text: fx.text };
      const def = run.flow.nodes.find((d) => d.id === fx.node);
      return this.startAgent(run, { ...fx, title: titleOf(def), def, task: fx.text, resume: run.nodes[fx.node].start.resume }, tick, work);
    }
    at("waiting for its terminal");
    const address = node.terminal ?? (await this.tabTerminal(run, node.tab));
    if (!address) throw new (fx.start ? Pending : Error)("its terminal is not found yet");
    if (fx.start) {
      here();
      await this.dispatch(run, { type: "sending", node: fx.node, turn: (terminals() ?? []).find((t) => t.address === address)?.turn }, tick, work);
      run = here();
    }
    at(fx.start ? "typing the brief into its terminal" : "typing a message into its terminal");
    const r = await hc(["send", address, fx.text]).catch((e) => { throw fx.start ? new Pending(e.message) : e; });
    here();
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "hc send failed");
    if (!node.terminal) return { type: "started", node: fx.node, terminal: address };
    return fx.start ? { type: "sent", node: fx.node } : null;
  }

  async effect(run, fx, tick = null, work = null) {
    switch (fx.kind) {
      case "write": {
        const here = () => this.stillStarts(run.id, fx.start, work);
        this.mark("writing its brief", { work, tick, run: here(), node: fx.start.node });
        const may = () => {
          try {
            return Boolean(here());
          } catch {
            return false;
          }
        };
        if (!(await writeText(fx.path, fx.text, may))) throw new LateWork("this start is over");
        here();
        return null;
      }
      case "cancel-start": {
        this.mark("canceling its old start", { work, tick, run, node: fx.node });
        const { no } = fx.start, keep = fx.keep && takesStart(this.runs.get(run.id)?.nodes[fx.node] ?? {}, no);
        const claim = await this.cancelStart(run.id, fx.start, !keep);
        if (isTaken(claim) && keep) return { type: "taken", node: fx.node, no, tab: claim.tab };
        if (isTaken(claim)) await this.closeTries();
        return { type: "untaken", node: fx.node, no, tab: fx.tab ?? null, ...(claim?.id === CANCELED && fx.was ? { was: fx.was } : {}) };
      }
      case "start-agent":
        return this.startAgent(run, fx, tick, work);
      case "send":
        return this.sendTo(run, fx, tick, work);
      case "read-report": {
        const text = await readText(fx.path);
        if (text === null && !fx.ended) {
          const { stop: esc, ...reply } = await this.lastAnswer(run, fx.node), stop = this.freshStop(this.runs.get(run.id) ?? run, fx.node, esc);
          // A question always shows its card, also while background work runs, but not when Esc stopped the turn after it.
          const background = reply.asks && !stop ? null : await this.backgroundOf(this.runs.get(run.id) ?? run, fx.node).catch(() => null);
          return { type: "report", node: fx.node, report: null, reply, ...(background?.count ? { background } : {}), ...(stop ? { stop: stop.id } : {}) };
        }
        if (text === null) return { type: "report", node: fx.node, report: null, ended: true };
        try {
          return { type: "report", node: fx.node, report: JSON.parse(text) };
        } catch (e) {
          return { type: "report", node: fx.node, problem: `the report is not JSON: ${e.message}` };
        }
      }
      case "pr-ready": {
        // A wire of the type `any` can bring any text here, and gh would take one that starts with "-" as an option.
        if (!/^https?:\/\/\S+$/.test(String(fx.pr))) throw new Error(`"${String(fx.pr).slice(0, 200)}" is not the URL of a pull request, so gh did not run. Continue the run at the agent before this node and ask for the URL. For the next runs, give the wire into this node the type pr.`);
        const r = await exec("gh", ["pr", "ready", fx.pr], { cwd: run.worktree, timeout: 60000 }).catch((e) => {
          throw new Error(`gh, the GitHub CLI, did not run: ${String(e?.message ?? e).replace(/^`herdr\.exec`:\s*/, "")}. ${fx.pr} is still a draft. Mark it ready on GitHub, then stop this run. For the next runs, install gh from https://cli.github.com and sign in with "gh auth login".`);
        });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "gh pr ready failed");
        return null;
      }
      case "notify": {
        // The canvas file has the canvas's space and name as they are now; the run has those of its start.
        const canvas = run.canvas ? await findCanvas(this.workflowsDir, run.canvas).catch(() => null) : null;
        const action = run.canvas ? clickAction({ canvas: run.canvas, run: fx.run, node: fx.node }, canvas?.flow ?? { ...run.flow, name: run.canvasName ?? run.flow.name }) : null;
        notify({ title: fx.text, level: fx.level, ...(fx.body ? { body: fx.body } : {}), ...(action ? { action } : {}) });
        if (fx.sound) playSound(fx.sound);
        return null;
      }
      default:
        return null;
    }
  }

  /**
   * The last answer of node `id`'s agent, from the end of its transcript, and whether it asks something: what the card
   * under a node that waits for your reply shows. `stop` is the Esc that stopped its turn, when one did, with the text
   * before it. A turn can end before its last line reaches the file, so it reads
   * once more after a short wait when it finds none. Runtimes other than Claude Code give no text.
   */
  async lastAnswer(run, id) {
    const node = run.nodes[id], def = run.flow.nodes.find((d) => d.id === id);
    const adapter = adapterOf(def?.runtime);
    if (!adapter.hasTranscript) return { text: "", asks: false };
    const matchText = !node?.session && run.worktree && node?.round ? `${run.worktree}/${pathsOf(run, id, node.round).brief}` : "";
    const path = await findTranscript([run.worktree, run.folder], node?.session, { runtime: adapter.id, matchText }).catch(() => null);
    if (!path) return { text: "", asks: false };
    for (let i = 0; i < 2; i++) {
      if (i) await this.cx?.sleep(LAST_ANSWER_WAIT);
      const [got] = await transcriptsGrowth([{ path, from: 0 }], 262144).catch(() => [null]);
      const text = got?.text ?? "";
      const st = adapter.sessionState(adapter.parseEntries(got?.size > 262144 ? text.slice(text.indexOf("\n") + 1) : text));
      if (st.state === "stopped") return { text: st.text, asks: asksSomething(st.text), stop: { id: st.id, at: st.at } };
      if (st.state === "answered" && st.text) return { text: st.text, asks: asksSomething(st.text) };
    }
    return { text: "", asks: false };
  }

  /** A Herdr notification, which the layout's toast mod shows. */
  toast(title, level = "info", body = "") {
    notify({ title, level, ...(body ? { body } : {}) });
  }
}

