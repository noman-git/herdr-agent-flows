// Registry of all CLI runtime adapters and shared command-line helpers.
// Adding a new CLI with custom transcript, session, or error behavior means creating one adapter module in this
// folder and registering it in RUNTIMES below. No Herdr imports: tests load this file as it is.

import { DEFAULT_RUNTIME, MODEL_NAME, isShell, withoutPermissions } from "./base.js";
import { claudeAdapter } from "./claude.js";
import { codexAdapter } from "./codex.js";
import { antigravityAdapter } from "./antigravity.js";
import { ampAdapter, copilotAdapter, cursorAdapter, opencodeAdapter, piAdapter } from "./generic.js";

export { DEFAULT_RUNTIME, MODEL_NAME, isShell };

export const RUNTIMES = [
  claudeAdapter,
  codexAdapter,
  antigravityAdapter,
  opencodeAdapter,
  piAdapter,
  ampAdapter,
  cursorAdapter,
  copilotAdapter,
];

/** The adapter row for an id or one of its aliases, or null. */
export function runtimeOf(id) {
  const key = String(id ?? "").toLowerCase();
  return RUNTIMES.find((r) => r.id === key || r.aliases.includes(key)) ?? null;
}

/** The adapter for `id`, falling back to the default runtime when empty or unknown. */
export function adapterOf(id) {
  return runtimeOf(id || DEFAULT_RUNTIME) ?? runtimeOf(DEFAULT_RUNTIME) ?? RUNTIMES[0];
}

/** Short 2-letter badge for a runtime id, such as "CC" or "AG". */
export function badgeOf(id) {
  return runtimeOf(id || DEFAULT_RUNTIME)?.badge ?? "AG";
}

/** Herdr's agent row (knownAgents) for a runtime id or one of its aliases, matched by key, alias or program; or null. */
export function programRow(rows, runtime) {
  const rt = runtimeOf(runtime || DEFAULT_RUNTIME);
  if (!rt) return null;
  const list = rows ?? [];
  return list.find((k) => k.key === rt.id) ?? list.find((k) => rt.aliases.includes(k.key) || k.key === rt.bin) ?? null;
}

/**
 * The effort levels a runtime takes with a model: the first `modelEfforts` row whose pattern matches the model's name,
 * else the runtime's own list. With no model, the runtime's list, as its default model is one of its newest.
 */
export function effortsFor(runtime, model = "") {
  const r = runtimeOf(runtime || DEFAULT_RUNTIME);
  if (!r) return [];
  const m = String(model ?? "").toLowerCase();
  const row = m ? r.modelEfforts?.find((x) => x.match.test(m)) : null;
  return row ? row.efforts : r.efforts;
}

/** The permission modes a runtime takes, `[{id, name, argv}]`; empty when its docs name none it takes at start. */
export const permissionsOf = (runtime) => runtimeOf(runtime || DEFAULT_RUNTIME)?.permissions ?? [];

/** What is wrong with a node's runtime, model, effort and permission mode, as sentences; empty when nothing is. */
export function runtimeProblems({ runtime, model, effort, permission }) {
  const r = runtimeOf(runtime || DEFAULT_RUNTIME);
  if (!r) return [`"${runtime}" is not a runtime this mod knows.`];
  const out = [];
  if (model && !MODEL_NAME.test(model)) out.push(`"${model}" is not a model name.`);
  const efforts = effortsFor(r.id, model);
  if (effort && !efforts.includes(effort)) {
    out.push(efforts.length ? `${r.name}${model ? ` with ${model}` : ""} takes effort ${efforts.join(", ")}, not "${effort}".` : `${r.name}${model && r.efforts.length ? ` with ${model}` : ""} takes no effort level.`);
  }
  if (permission && !r.permissions.some((p) => p.id === permission)) {
    out.push(r.permissions.length ? `${r.name} takes the permission modes ${r.permissions.map((p) => p.id).join(", ")}, not "${permission}".` : `${r.name} takes no permission mode from Agent Flows.`);
  }
  return out;
}

/**
 * The command line that starts a node's agent: `base` (the program as Herdr starts it, else its bin) with the model,
 * the effort and the permission mode added (a mode replaces the permission flags `base` has), and for a runtime with
 * sessions, `session` as its new session id or, with `resume`, the session it opens again. Throws on a value
 * runtimeProblems rejects, so a bad file never reaches a command line.
 */
export function startArgv({ runtime, model, effort, permission }, base = null, { session = "", resume = false, extra = [] } = {}) {
  const problems = runtimeProblems({ runtime, model, effort, permission });
  if (problems.length) throw new Error(problems[0]);
  const r = runtimeOf(runtime || DEFAULT_RUNTIME);
  const resuming = Boolean(session && resume && r.resume);
  const own = session
    ? (resuming ? r.resume(session) : !resume && r.session ? r.session(session) : [])
    : [];
  const mode = permission ? r.permissions.find((p) => p.id === permission).argv : [];
  const start = base?.length ? (mode.length ? withoutPermissions(r, base) : base) : [r.bin];
  const head = resuming && r.resumeSubcommand ? [start[0], r.resumeSubcommand, ...start.slice(1)] : start;
  const opts = [...(model ? r.model(model) : []), ...(effort ? r.effort(effort) : []), ...mode];
  return resuming && r.resumeSubcommand ? [...head, ...opts, ...extra, ...own] : [...head, ...opts, ...own, ...extra];
}

/**
 * A run agent's command line: startArgv plus the adapter's extra agent flags (for example Claude Code's allowed handoff
 * tool and "--"), and for runtimes with a task flag (such as Antigravity's "-i") that flag before Herdr's trailing task.
 */
export function agentArgv(def, base, { session = "", resume = false, handoff = "" } = {}) {
  const r = runtimeOf(def.runtime || DEFAULT_RUNTIME);
  const extra = r?.agentExtraArgs ? r.agentExtraArgs({ handoff, session, resume }) : [];
  const argv = startArgv(def, base, { session, resume, extra });
  const tail = r?.taskFlag ? [r.taskFlag] : [];
  return [...argv, ...tail];
}

/**
 * A pilot's command line: startArgv with the adapter's default pilot permission mode when none is specified, plus the
 * adapter's pilot extra flags (such as `--add-dir`, `--append-system-prompt`, or `--allowedTools`).
 */
export function pilotRuntimeArgv({ runtime = DEFAULT_RUNTIME, model = "", effort = "", permissionMode = "" } = {}, opts = {}) {
  const r = runtimeOf(runtime || DEFAULT_RUNTIME);
  const permission = r?.permissions.length ? (permissionMode || r.defaultPilotPermission || "") : "";
  const extra = r?.pilotExtraArgs ? r.pilotExtraArgs(opts) : [];
  return startArgv({ runtime, model, effort, permission }, opts.base ?? null, { session: opts.session ?? "", resume: Boolean(opts.session && opts.resume), extra });
}
