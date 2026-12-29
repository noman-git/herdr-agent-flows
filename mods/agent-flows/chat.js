// Claude Code keeps each session in ~/.claude/projects/<folder>/<session>.jsonl, where <folder> is the agent's folder
// with each character that is not a letter or a digit as "-". It also keeps the terminals that open chat dialogs show,
// so that the runner does not end them, and for each run's node the chat that opens now, so that a new agent for the
// node cancels it. No Herdr imports: tests load this file as it is.

import { MOD, copyCode } from "./modname.js";

/** The folder name Claude Code gives a working folder under ~/.claude/projects. */
export const projectDir = (cwd) => String(cwd).replace(/[^A-Za-z0-9]/g, "-");

/** hc's limit for a terminal's name. */
const NAME_MAX = 32;

/** A short code for a text, the same each time: 6 characters of a-z and 0-9. */
function codeOf(text) {
  let h = 0x811c9dc5;
  for (const c of text) h = Math.imul(h ^ c.codePointAt(0), 0x01000193) >>> 0;
  return h.toString(36).padStart(7, "0").slice(-6);
}

/**
 * The name of the terminal that opens an ended agent's session again for its chat: af-<run>-<node>. A name over hc's
 * limit is cut and ends in a code of the whole name, so two nodes whose ids start the same never share a terminal. A
 * copy of the mod in another folder has its own names, af<code>-<run>-<node>, as its run numbers start at 1 too.
 */
export function chatName(run, id, mod = MOD) {
  const name = `${copyCode(mod) || "af"}-${run.number}-${id}`.toLowerCase().replace(/[^a-z0-9_-]/g, "-");
  return name.length <= NAME_MAX ? name : `${name.slice(0, NAME_MAX - 7)}-${codeOf(`${run.number}:${id}`)}`;
}

/** The key of one run's node here: "<run>:<node>". */
export const chatKey = (run, id) => `${run.id}:${id}`;

/** What each open chat dialog shows, `{terminal, key}` by overlay id. Herdr gives no list of open overlays. */
const shown = new Map();
/** Terminals, by address or name, that a chat is about to show, with the time until they count as shown. */
const held = new Map();
/** How long a chat that opens holds its terminal before its dialog is there. */
export const HOLD_MS = 15000;
/** How many times a new agent took each node from its chat, by chatKey. */
const turns = new Map();
/** How many times the person opened each node's chat, by chatKey. */
const asks = new Map();
/** The chat terminal that starts now for each node, `{at, done}` with its start and its promise, by chatKey. */
const launches = new Map();

/**
 * Records that the chat dialog `overlay` shows `terminal`, for the node of `key` (none for a pilot); its view's init
 * calls it again after a reload of the mod.
 */
export function chatOpened(overlay, terminal, key = "") {
  if (overlay && terminal) shown.set(overlay, { terminal, key });
}

/** Drops the chat dialog `overlay`, which closed. */
export function chatClosed(overlay) {
  shown.delete(overlay);
}

/** The open chat dialogs of one node, as overlay ids. */
export const chatsOf = (key) => [...shown].filter(([, s]) => key && s.key === key).map(([overlay]) => overlay);

/** Holds a terminal, by address or name, that a chat is about to show, for HOLD_MS from `now`. */
export function holdChat(key, now = Date.now()) {
  if (key) held.set(key, now + HOLD_MS);
}

/** Drops the holds of terminals, by address or name, whose chat was canceled. */
export function releaseChat(...keys) {
  for (const key of keys) held.delete(key);
}

/** Whether an open chat dialog shows the terminal `address`. */
export const chatShown = (address) => [...shown.values()].some((s) => s.terminal === address);

/** Whether a chat dialog shows the terminal `t` ({address, name}), or is about to. */
export function inChat(t, now = Date.now()) {
  for (const [key, until] of held) if (until <= now) held.delete(key);
  return chatShown(t.address) || held.has(t.address) || (Boolean(t.name) && held.has(t.name));
}

/** The number of a node's chat turn: a chat that opens reads it first, and stops once it moved (cancelChat). */
export const chatTurn = (key) => turns.get(key) ?? 0;

/**
 * Cancels the chat that opens for a node now, as a new agent takes the node. Gives the promise of the chat terminal
 * that starts now, or null: once it settles, that terminal is there or its chat ended it.
 */
export function cancelChat(key) {
  turns.set(key, chatTurn(key) + 1);
  return launches.get(key)?.done ?? null;
}

/**
 * Notes that the person opened a node's chat, and gives a function that tells whether this is still the newest time: a
 * chat can wait for its agent, and a second click meanwhile must not open a second dialog.
 */
export function askChat(key) {
  const mine = (asks.get(key) ?? 0) + 1;
  asks.set(key, mine);
  return () => asks.get(key) === mine;
}

/**
 * Runs `work`, which starts a node's chat terminal, one at a time for each node: a second chat gets the first one's. A
 * start older than HOLD_MS counts as gone, so one whose view closed does not block the node's chat.
 */
export function launchChat(key, work, at = Date.now()) {
  const now = launches.get(key);
  if (now && at - now.at < HOLD_MS) return now.done;
  const next = { at, done: work().finally(() => { if (launches.get(key) === next) launches.delete(key); }) };
  launches.set(key, next);
  return next.done;
}

/**
 * How long ago the runner ended an agent, for its chat's header: "2 h ago", "5 min ago", "just now", "3 days ago"; ""
 * when `ended` is not known.
 */
export function endedAgo(ended, now = Date.now()) {
  if (!ended) return "";
  const min = Math.max(0, Math.round((now - ended) / 60000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 60 * 24) return `${Math.round(min / 60)} h ago`;
  const days = Math.round(min / (60 * 24));
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

/** The status of an ended agent's chat: "■ ended 2 h ago · opened again from its session", or "■ ended 2 h ago". */
export function endedWords(ended, now = Date.now(), opened = true) {
  const ago = endedAgo(ended, now);
  return `■ ended${ago ? ` ${ago}` : ""}${opened ? " · opened again from its session" : ""}`;
}
