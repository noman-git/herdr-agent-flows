// What the Codex and Antigravity adapters share to read a prompt from a terminal's screen: its option rows, the keys
// that choose each one, and the prompt's state for the node card and the pilot's prompt box, in the shape that
// sessionstate.js gives for Claude Code. No Herdr imports: tests load this file as it is.

import { answering as partAnswering, dialogOf } from "../sessionstate.js";

/** A row such as "› 2. Memory   One copy per pod": the cursor, the number and the text. */
const ROW = /^(\s*(?:[›>❯]\s+)?)(\d+)\.\s+(?=\S)/;
/** A box or a mark before an option's label: "[x] Web" of several picks, "✓ Both" of an answered part. */
const MARK = /^(?:\[( |x|X)\]|(✓))\s+/;

/** The index of the last line of `lines` that is not blank, or -1. */
export function lastLine(lines) {
  let i = lines.length - 1;
  while (i >= 0 && !lines[i].trim()) i -= 1;
  return i;
}

/** The index of the last line at or above `from` that matches `re`, or -1. */
export function lineAbove(lines, re, from = lines.length - 1) {
  let i = from;
  while (i >= 0 && !re.test(lines[i])) i -= 1;
  return i;
}

/** Lines of a terminal joined into one text, with one space where a line wrapped. */
export const joined = (lines) => lines.map((l) => l.trim()).filter(Boolean).join(" ");

/**
 * The numbered options at the end of `lines`: `{first, rows}`, where `first` is the index of the first one and each row
 * is `{label, description, cursor, chosen, box}`. Only the last block with no blank line in it can have them, from its
 * last "1." down to its last line: a numbered list above them belongs to the question or the command. A second column,
 * after 2 or more spaces, is the description; a wrapped line goes on in the column it stands under. Null for fewer than
 * 2 options, when the numbers do not count up from 1, as when the top of the list is off the screen, or when no row, or
 * more than one, has the cursor.
 */
export function optionRows(lines) {
  const end = lastLine(lines);
  let first = end;
  while (first >= 0 && lines[first].trim() && ROW.exec(lines[first])?.[2] !== "1") first -= 1;
  if (first < 0 || !lines[first].trim()) return null;
  const rows = [];
  let labelAt = 0, textAt = -1;
  for (const raw of lines.slice(first, end + 1)) {
    const m = ROW.exec(raw);
    if (m) {
      if (Number(m[2]) !== rows.length + 1) return null;
      labelAt = m[0].length;
      const gap = /\S(\s{2,})\S/.exec(raw.slice(labelAt));
      textAt = gap ? labelAt + gap.index + 1 + gap[1].length : -1;
      const mark = MARK.exec(raw.slice(labelAt));
      const label = (textAt < 0 ? raw.slice(labelAt) : raw.slice(labelAt, textAt)).replace(MARK, "").trim();
      rows.push({ label, description: textAt < 0 ? "" : raw.slice(textAt).trim(), cursor: /[›>❯]/.test(m[1]), chosen: Boolean(mark && mark[1] !== " "), box: Boolean(mark && mark[1] !== undefined) });
      continue;
    }
    const o = rows[rows.length - 1];
    const add = (key, text) => { if (text.trim()) o[key] = `${o[key]} ${text.trim()}`.trim(); };
    if (textAt < 0) add("label", raw);
    else if (raw.length <= textAt || raw[textAt - 1] === " ") {
      add("label", raw.slice(0, textAt));
      add("description", raw.slice(textAt));
    } else add("description", raw);
  }
  return rows.length > 1 && rows.filter((r) => r.cursor).length === 1 ? { first, rows } : null;
}

/** The arrow keys that move a cursor from row `from` to row `to`. */
export const moves = (from, to) => Array(Math.abs(to - from)).fill(to > from ? "down" : "up");

/**
 * The options of `rows` with the `keys` that choose each one. `how` is "number" when a number answers at once, or
 * "cursor" when only Enter does: the arrows then start from the row that has the cursor now. A row above 9 always goes
 * by the arrows, as a terminal takes one digit.
 */
export function withKeys(rows, how) {
  const at = rows.findIndex((r) => r.cursor);
  return rows.map(({ label, description, chosen }, i) => ({ label, description, chosen, keys: how === "number" && i < 9 ? [String(i + 1)] : [...moves(at, i), "enter"] }));
}

/**
 * An open prompt with options, in the shape of nodeAsk in sessionstate.js. `kind` names the sort of prompt, `text` is
 * what the card shows, `options` come from withKeys. `parts` and `current` are for a question with several parts,
 * `multi` for several picks. `submitTab` is false: the last part sends the answers, with no Submit tab after it. The id holds all that a click depends on, but not the cursor, which every read finds again.
 */
export function openAsk({ kind, header = "", text, options, multi = false, parts = [], current = -1, note = "" }) {
  const many = parts.length > 1;
  const part = many ? `${current + 1}/${parts.length}` : "";
  const picks = multi ? options.map((o) => (o.chosen ? "x" : "-")).join("") : "";
  const labels = options.map((o) => o.label).join("\n");
  const id = ["asks", kind, part, text, labels, picks].join("\n");
  return {
    state: "asks",
    questions: [{ question: text, header, multi, options }],
    header, several: false, partial: false, multi,
    parts: many ? parts : [], current: many ? current : -1, submit: false, submitTab: false,
    id, dialog: many ? `asks\n${kind}\n${parts.length} parts` : ["asks", kind, text, labels].join("\n"), text, ...(note ? { note } : {}),
  };
}

/** The keys of option `i` of a prompt that openAsk made, or null. */
export function dialogKeys(ask, i) {
  if (ask?.state !== "asks" || ask.several || ask.reading) return null;
  const keys = ask.questions?.[0]?.options?.[i]?.keys;
  return Array.isArray(keys) && keys.length ? keys : null;
}

/**
 * The card's state after a click on option `i` (see `answering` in base.js). A pick of several turns its box over: the
 * same prompt with that box changed. A part that is not the last goes on to the next one, and so does the last part
 * when it `asksMore`, as a program does that then asks about the parts with no answer. Else null: the prompt ends.
 */
export function dialogAnswering(ask, i, asksMore = false) {
  const q = ask?.questions?.[0], o = q?.options?.[i];
  if (!o || !dialogKeys(ask, i)) return null;
  if (ask.multi && !o.send) {
    const options = q.options.map((x, n) => (n === i ? { ...x, chosen: !x.chosen } : x));
    const pickId = (list) => list.map((x) => (x.chosen ? "x" : "-")).join("");
    return { ...ask, questions: [{ ...q, options }], id: `${ask.id.slice(0, ask.id.lastIndexOf("\n") + 1)}${pickId(options)}`, picked: true, was: ask.id };
  }
  if (!ask.parts.length || (ask.current === ask.parts.length - 1 && !asksMore)) return null;
  const label = ask.multi ? q.options.filter((x) => x.chosen).map((x) => x.label).join(", ") : o.label;
  const next = partAnswering({ ...ask, questions: [{ ...q, options: [{ label }] }] }, 0);
  return next && { ...next, multi: false, answered: { ...next.answered, question: q.question } };
}

/** True when read `next` still shows the part just answered in `prev`, or the boxes from before the last pick. */
export function dialogStill(prev, next) {
  if (prev?.picked) return next?.id === prev.was;
  if (!prev?.reading || next?.state !== "asks" || next.reading || dialogOf(next) !== dialogOf(prev)) return false;
  return next.current === prev.answered?.part && next.questions[0]?.question === prev.answered?.question;
}
