// Shared runtime adapter contract and helpers: every CLI adapter (Claude Code, Antigravity, Codex, generic) uses
// defineAdapter() so runner, session, pilot, pilotview, and handoff call one interface with no hardcoded CLI branches.
// No Herdr imports: tests load this file as it is.

export const DEFAULT_RUNTIME = "claude";

/** A model name a command line can take as one argument: no leading dash, no spaces or quotes. */
export const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,99}$/;

/** Minutes with no new transcript line and no screen change after which a working agent counts as quiet. */
export const QUIET_MINUTES = 10;

const SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "tcsh", "csh", "nu", "login"]);

/** True when `argv` runs a shell, not a program: what a terminal holds after its agent ended or Herdr restored it. */
export const isShell = (argv) => SHELLS.has(String(argv?.[0] ?? "").split("/").pop().replace(/^-/, ""));

export const perm = (id, name, argv) => ({ id, name, argv });

/** Clips `text` to `max` characters, ending with an ellipsis when cut. */
export const clipText = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Joins `blocks` from the end up to `maxBytes`, prefixing `note` when earlier blocks were omitted. */
export function tailBlocks(blocks, maxBytes, note) {
  const joined = blocks.join("\n\n");
  if (joined.length <= maxBytes) return joined;
  const kept = [];
  let len = note.length + 2;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const b = blocks[i];
    const add = b.length + (kept.length ? 2 : 0);
    if (kept.length && len + add > maxBytes) break;
    if (!kept.length && len + b.length > maxBytes) {
      kept.push(b.slice(Math.max(0, b.length - (maxBytes - len))));
      break;
    }
    kept.push(b);
    len += add;
  }
  return `${note}\n\n${kept.reverse().join("\n\n")}`;
}

/** The last non-empty trimmed lines of a terminal screen. */
export function bottomLines(screen, n = 12) {
  return String(screen ?? "").split("\n").map((l) => l.trim()).filter(Boolean).slice(-n);
}

/** `base` without the permission flags a runtime takes, each with its value, so the node's own mode is the only one. */
export function withoutPermissions(r, base) {
  const flags = new Set(r.permissionFlags ?? []), out = [];
  const valued = new Set(["--permission-mode", "-a", "--ask-for-approval", "-s", "--sandbox", "--approval-mode", "--mode"]);
  for (let i = 0; i < base.length; i++) {
    const [flag] = String(base[i]).split("=");
    if (!flags.has(flag)) { out.push(base[i]); continue; }
    if (valued.has(flag) && !String(base[i]).includes("=")) i++;
  }
  return out;
}

/** Extracts the flag value following any flag in `names` (supports both `--flag val` and `--flag=val`). */
export function flagValue(argv, names) {
  const list = Array.isArray(argv) ? argv : [];
  for (let i = 0; i < list.length; i += 1) {
    const a = String(list[i] ?? "");
    for (const name of names) {
      if (a === name && list[i + 1]) return String(list[i + 1]);
      if (a.startsWith(`${name}=`)) return a.slice(name.length + 1);
    }
  }
  return "";
}

/** Default state check for runtimes without a custom screen or transcript error parser. */
export function genericAgentState({ status = null, quietFor = 0 } = {}) {
  const state = typeof status === "string" ? status : status?.state ?? null;
  const msg = typeof status === "object" && status ? String(status.msg ?? "").trim() : "";
  if (state === "error") return { kind: "error", text: msg || "API error", error: "" };
  const minutes = Math.floor((quietFor ?? 0) / 60000);
  if (state === "working" && minutes >= QUIET_MINUTES) return { kind: "quiet", minutes, last: "" };
  return null;
}

/** What a card says when the terminal's prompt has no action that a click can do. */
export const CHAT_NOTE = "The terminal shows no choice a click can answer. Answer in the chat.";

/** An open prompt with nothing to click: `text` says what the program waits for, `note` why only Chat is there. */
export function waitAsk(text, note = "") {
  const id = `waits\n${text}`;
  return { state: "waits", questions: [], header: "", several: false, partial: true, parts: [], current: -1, submit: false, id, dialog: id, text, ...(note ? { note } : {}) };
}

/**
 * The status in what hc get gives for a terminal: its `status`, else a blocked record in `records`, which is where a
 * program's prompt is before its first turn (Codex's folder trust and hook review). Null when neither says anything.
 */
export function statusFrom(got) {
  const st = got?.status;
  if (st && typeof st === "object") return st;
  return Object.values(got?.records ?? {}).find((r) => r?.state === "blocked") ?? null;
}

/**
 * Wraps a runtime specification with safe defaults for every adapter hook so callers can always invoke
 * `adapter.<hook>(...)` without checking runtime IDs.
 *
 * The hooks for the prompt a program shows in its terminal, used by the run nodes (runner.js) and the pilot
 * (pilotview.js):
 * - `mayAsk(state)`: whether a terminal with this status word, or null for none, may show a prompt, so its screen is
 *   read. Always true for "blocked".
 * - `nodeAsk(status, screen, entries)`: the open prompt, `{state: "asks", questions, parts, current, ...}` with its
 *   options, or `{state: "waits", text}` with none, or null when nothing is open. `id` changes when the prompt, its
 *   part, its choices or its picks change; `dialog` is the same for every part of one question.
 * - `answerKeys(ask, i)`: the keys, in order, that choose option `i` of that prompt, or null when no key is safe.
 * - `answering(ask, i)`: the card's state right after those keys, until the screen is read again, or null when the
 *   prompt ends.
 * - `sameDialogRead(prev, next)`: true when read `next` still shows the part just answered in `prev`.
 * - `planKeys(live)`: the keys of Start for a session state "plan", or null.
 * - `askNote(ask)`: what the card says next to Chat when no option has keys, or "".
 *
 * - `interrupt(entries, status)`: the Esc that stopped the turn the transcript ends with, `{id, at}`, or null: `id` is
 *   the same in each read, for full and for slim entries, and `at` is its time in ms. A message, an answer or a tool
 *   call after it gives null. Null also for a runtime with no record of it.
 *
 * The hooks for the work an agent left running in the background when its turn ended (see background.js):
 * - `backgroundLines`: `{types, keys}`, regular expressions (grep -E) for the transcript lines that say so: a line has
 *   one of `keys`, and its entry one of `types`. Null when the runtime records no such work.
 * - `applyBackgroundEntries(state, entries)`: reads entries into the state of newWork.
 * - `workNotes`: `{folder(path), keys, entries(text)}` for ends that the transcript at `path` may not have: the folder
 *   of JSON files with one line each, the regular expression (grep -E) for the lines to read, and those lines as entries
 *   for applyBackgroundEntries. Null when the transcript has every end.
 * - `backgroundWork(state, {now, since, grewAt})`: what runs now, `{count, label}`, or null when it cannot tell.
 */
export function defineAdapter(spec) {
  return {
    aliases: [],
    models: [],
    efforts: [],
    modelEfforts: [],
    permissions: [],
    permissionFlags: [],
    badge: String(spec.name ?? spec.id ?? "AG").slice(0, 2).toUpperCase(),
    taskFlag: "",
    defaultPilotPermission: "",
    pilotPromptMode: "message",
    preallocateSession: false,
    hasTranscript: false,
    session: null,
    resumeSubcommand: "",
    resume: null,
    extractSessionId: () => "",
    agentExtraArgs: () => [],
    pilotExtraArgs: () => [],
    findTranscript: async () => null,
    parseEntries: () => [],
    slimEntry: (e) => e,
    transcriptSignals: () => ({ error: null, waits: null, stopped: null, tries: 0, last: "" }),
    sessionState: (_list, status = null) => {
      const state = typeof status === "string" ? status : status?.state ?? null;
      const msg = typeof status === "object" && status ? String(status.msg ?? "").trim() : "";
      if (state === "blocked") return { state: "waits", text: msg };
      if (state === "error") return { state: "error", agent: { kind: "error", text: msg || "API error", error: "" } };
      if (state === "working") return { state: "working", text: "" };
      return { state: "idle" };
    },
    agentState: genericAgentState,
    interrupt: () => null,
    mayAsk: (state) => state === "blocked",
    nodeAsk: (status) => (status?.state === "blocked" ? waitAsk(String(status.msg ?? "").trim()) : null),
    answerKeys: () => null,
    answering: () => null,
    sameDialogRead: () => false,
    planKeys: () => null,
    askNote: (ask) => ask?.note || CHAT_NOTE,
    backgroundLines: null,
    applyBackgroundEntries: (state) => state,
    workNotes: null,
    backgroundWork: () => null,
    cleanTranscript: () => "",
    ...spec,
  };
}
