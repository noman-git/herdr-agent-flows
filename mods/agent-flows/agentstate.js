// What an agent waits on when the API fails, from Herdr's status for its terminal, the end of its screen (hc read) and
// the end of its Claude Code transcript: a retry, a usage limit, a stop on an API error, or a long time with no output.
// No Herdr imports: tests load this file as it is. The texts are Claude Code 2.1.352's; tests/fixtures/agent-states
// holds the screens and transcript lines they come from.

import { interruptMark, toolWords, typed } from "./sessionstate.js";

/** What Try again types into an agent that stopped on an API error, a node's or the pilot's. */
export const TRY_AGAIN = "Try again: the last API call failed. Carry on with this round.";

/** Minutes with no new transcript line and no screen change after which a working agent counts as quiet. */
export const QUIET_MINUTES = 10;

/** The retry line Claude Code shows while it waits: "✻ 529 Overloaded · retrying in 32s · attempt 7/10". */
const RETRY = /^\W*(.*?)\s*·\s*retrying in (\d+)s\s*·\s*attempt (\d+)\/(\d+)/;
/** A wait for a usage limit's reset, on the screen or in a transcript note. */
const CONTINUES = /continu\w* automatically at ([^·\n]+?)\s*(?:·|$)/i;
/** The end of that wait: Claude Code no longer continues on its own. */
const NO_CONTINUE = /Automatic continue (?:stopped|cancelled|was cancelled)/i;
/** A usage limit, as Claude Code words it: "You've hit your 5-hour limit · resets 4:10am (UTC)". */
const LIMIT = /hit your [\w\s-]*limit|usage limit reached/i;
const RESETS = /resets ([^·(\n]+?)\s*(?:\(|·|$)/i;

/** The last lines of a screen with text, where Claude Code draws what it does now. */
function bottom(screen, n = 12) {
  return String(screen ?? "").split("\n").map((l) => l.trim()).filter(Boolean).slice(-n);
}

const textOf = (e) => {
  const c = e?.message?.content;
  if (typeof c === "string") return c.trim();
  return Array.isArray(c) ? c.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim() : String(e?.content ?? "").trim();
};

/** The reset time in a limit text, such as "4:10am" or "Dec 3 at 5pm"; "" when it has none. */
export function resetsOf(text) {
  return RESETS.exec(String(text ?? ""))?.[1]?.trim() ?? "";
}

/**
 * What the transcript entries after the person's last message, or after an Esc that stopped the turn, say: the last API error (an `isApiErrorMessage` entry
 * with no answer after it), Claude Code's notes about a limit's wait, the requests since the last message (each try
 * writes an `api-request` entry, so 2 or more mean a retry), and the tool that runs now.
 */
export function transcriptSignals(list) {
  let error = null, waits = null, stopped = null, tries = 0, last = "";
  const pending = new Map();
  for (const e of list ?? []) {
    const stop = interruptMark(e) && !e.isSidechain;
    if (typed(e) || stop) {
      error = waits = stopped = null;
      tries = 0;
    }
    if (stop) pending.clear();
    if (e?.type === "api-request" && (!e.querySource || e.querySource === "repl_main_thread")) tries += 1;
    if (e?.type === "assistant" || e?.type === "user") {
      if (e.type === "assistant") tries = 0;
      if (e.type === "user" && !typed(e)) tries = 0;
    }
    if (e?.type === "assistant") {
      if (e.isApiErrorMessage) {
        error = { text: textOf(e), error: String(e.error ?? ""), status: e.apiErrorStatus ?? null };
        waits = stopped = null;
      } else if (Array.isArray(e.message?.content) && e.message.content.some((b) => b.type === "text" || b.type === "tool_use")) {
        error = waits = stopped = null;
      }
      for (const b of Array.isArray(e.message?.content) ? e.message.content : []) if (b.type === "tool_use") pending.set(b.id, b);
    }
    if (e?.type === "user" && Array.isArray(e.message?.content)) {
      for (const b of e.message.content) if (b.type === "tool_result") pending.delete(b.tool_use_id);
    }
    if (e?.type === "system" && e.subtype === "informational" && error) {
      const text = String(e.content ?? "");
      const at = CONTINUES.exec(text);
      if (at) {
        waits = at[1].trim();
        stopped = null;
      } else if (NO_CONTINUE.test(text)) stopped = text.split(" · ")[0].trim();
    }
  }
  const running = [...pending.values()].pop();
  if (running) last = toolWords(running);
  return { error, waits, stopped, tries, last };
}

/** The retry line at the bottom of a screen, or null. */
export function retryOf(screen) {
  for (const line of bottom(screen).reverse()) {
    const m = RETRY.exec(line);
    if (m) return { kind: "retrying", attempt: Number(m[3]), max: Number(m[4]), wait: Number(m[2]), text: m[1].trim() || "API error" };
  }
  return null;
}

/** Whether the bottom of a screen says Claude Code waits for a limit's reset and continues on its own. */
function screenWaits(screen) {
  const lines = bottom(screen);
  const cut = lines.findLastIndex((l) => NO_CONTINUE.test(l));
  const at = lines.findLastIndex((l) => CONTINUES.test(l));
  return at > cut ? CONTINUES.exec(lines[at])[1].trim() : null;
}

/**
 * The state of an agent that does not move on, or null when nothing is wrong:
 * - {kind: "retrying", attempt, max, wait, text}: Claude Code tries the API again; `wait` is the seconds to the next
 *   try. From the screen's retry line, else from the transcript's tries (then `max` and `wait` are null).
 * - {kind: "limit", resets, waits, text}: a usage limit; `waits` is true while Claude Code waits for the reset and
 *   continues on its own, false when it does not (then the agent stopped).
 * - {kind: "error", text, error}: it stopped on an API error and waits for a message.
 * - {kind: "quiet", minutes, last}: it works, but nothing came for `quietFor` ms, at least QUIET_MINUTES; `last` names
 *   the tool that runs.
 * `status` is Herdr's status for its terminal ({state, msg}, or the state word), `screen` the text of hc read,
 * `entries` the end of its transcript, and `quietFor` the ms since the transcript or the screen last changed.
 */
export function agentState({ status = null, screen = "", entries = [], quietFor = 0 } = {}) {
  const state = typeof status === "string" ? status : status?.state ?? null;
  const msg = typeof status === "object" && status ? String(status.msg ?? "").trim() : "";
  const t = transcriptSignals(entries);
  const limit = (text, waitsAt, stopText) => ({ kind: "limit", resets: resetsOf(text) || waitsAt || "", waits: Boolean(waitsAt) && !stopText, text: stopText ? `${text} · ${stopText}` : text });
  if (t.error && state !== "working") {
    if (LIMIT.test(t.error.text)) return limit(t.error.text, t.waits ?? screenWaits(screen), t.stopped);
    return { kind: "error", text: t.error.text, error: t.error.error };
  }
  const retry = retryOf(screen);
  if (retry && state !== "error") return retry;
  if (state === "working" && t.tries >= 2) return { kind: "retrying", attempt: t.tries - 1, max: null, wait: null, text: "API error" };
  if (state === "error") {
    const text = msg || "API error";
    if (LIMIT.test(text)) {
      const lines = bottom(screen);
      return limit(text, screenWaits(screen), lines.some((l) => NO_CONTINUE.test(l)) ? lines.find((l) => NO_CONTINUE.test(l)).replace(/^\W*/, "").split(" · ")[0] : null);
    }
    return { kind: "error", text, error: "" };
  }
  const minutes = Math.floor((quietFor ?? 0) / 60000);
  if (state === "working" && minutes >= QUIET_MINUTES) return { kind: "quiet", minutes, last: t.last };
  return null;
}

/** Whether an agent in this state waits for a person: a stop on an API error, or a limit Claude Code does not wait out. */
export const isStop = (a) => a?.kind === "error" || (a?.kind === "limit" && !a.waits);

/** The name of a usage limit in its text, for a title: "5-hour limit reached", "Weekly limit reached"; "Limit reached". */
export function limitName(text) {
  const m = /hit your ([\w\s-]*?)\s*limit/i.exec(String(text ?? ""));
  const name = m?.[1]?.trim();
  return name ? `${name[0].toUpperCase()}${name.slice(1)} limit reached` : "Limit reached";
}

/** The first sentence of an error text, for one line. */
export function shortError(text, max = 90) {
  const s = String(text ?? "").replace(/^API Error:\s*/i, "").split(/(?<=\.)\s|\s·\s/)[0].replace(/\.$/, "").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
