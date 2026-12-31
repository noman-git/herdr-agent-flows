// Small drawing helpers shared by the mod's views, in the theme's colors.

import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { home, knownAgents, setShared, shared, theme } from "herdr";
import { RUNTIMES, programRow, runtimeOf } from "./runtimes.js";
import { notGitText, tildeOf } from "./fields.js";
import { drawInput } from "./textstate.js";
import { MOD, sharedKey } from "./modname.js";

const AGENTS_KEY = sharedKey("agents");
let agents = [];
let loading = null;

function cachedAgents() {
  const own = shared?.(AGENTS_KEY);
  if (Array.isArray(own) && own.length) return own;
  const menu = shared?.("new-menu.agents")?.[""];
  if (Array.isArray(menu) && menu.length) return menu;
  return shared ? [] : agents;
}

/** True once at least one knownAgents() row is available in memory or shared cache. */
export const hasAgents = () => cachedAgents().length > 0;

/**
 * Asks Herdr for its list of agents, from a view's init, never from module code, which also runs in `herdr-app check`.
 * Each view's init asks again (Herdr keeps the answer for a minute), so an agent installed later gets its icon; a
 * failed or empty ask keeps the list it had. Shares the rows so overlays and reloads show icons immediately.
 */
export function loadAgents() {
  loading ??= Promise.resolve(knownAgents()).then((rows) => {
    if (Array.isArray(rows) && rows.length) {
      agents = rows;
      if (JSON.stringify(shared?.(AGENTS_KEY)) !== JSON.stringify(rows)) setShared?.(AGENTS_KEY, rows);
    }
  }, () => {}).finally(() => { loading = null; });
  return loading;
}

/** Herdr's agent row for a runtime, with its icon and whether it is installed, or null. */
export const agentRow = (runtime) => programRow(cachedAgents(), runtime);

/** The icon of the agent a runtime runs: Herdr's own, else the runtime's first 2 letters on a tile. */
export function agentIcon(t, runtime, size = 16) {
  const row = agentRow(runtime);
  if (row?.icon) return row.tint === false ? image(row.icon).w(size).h(size).flex_none() : svg(row.icon).size(size).flex_none().text_color(t.foreground);
  const rt = runtimeOf(runtime || "claude") ?? RUNTIMES[0];
  return div().w(size).h(size).flex_none().rounded(size / 4).bg(t.hover).text_size(size * 0.45).font_weight(700).flex().items_center().justify_center().child(rt.name.slice(0, 2).toUpperCase());
}

/** Button heights: the normal size, and the small size for tight places such as a node, a wire or a card. */
export const BUTTON_H = 32;
export const BUTTON_SMALL_H = 26;

/**
 * A button, a round pill like every button in the mod: `solid` for the main action, `danger` for one that stops
 * something, `on` for a toggle that is on, `small` for a tight place; dimmed and inert when disabled. `down` acts on the
 * mouse press and stops it there, for a button over the canvas, which would take the press as its own. `maxW` caps its
 * width and cuts a longer label with an ellipsis.
 */
export function button(id, label, onClick, { solid = false, alert = false, danger = false, disabled = false, on = false, small = false, down = false, tooltip, maxW } = {}) {
  const t = theme();
  const h = small ? BUTTON_SMALL_H : BUTTON_H;
  let el = h_flex().id(id).h(h).px(small ? 11 : 14).gap(6).flex_none().items_center().justify_center().rounded(h / 2).text_size(small ? 12 : 13)
    .font_weight(solid || alert ? 600 : 500).whitespace_nowrap()
    .bg(alert ? t.blocked : solid ? t.solid : on ? t.selected ?? t.hover : t.background).text_color(alert ? "#ffffff" : solid ? t.solid_foreground : danger ? t.blocked : t.foreground)
    .border(1).border_color(alert ? t.blocked : solid ? t.solid : on ? t.foreground : danger ? tint(t.blocked, "66") : t.border)
    .child(maxW ? div().min_w(0).overflow_hidden().text_ellipsis().child(label) : label);
  if (maxW) el = el.max_w(maxW).overflow_hidden();
  if (disabled) return (tooltip ? el.tooltip(tooltip) : el).opacity(0.5);
  el = el.cursor_pointer().hover((x) => x.bg(alert ? t.blocked : solid ? t.solid : t.hover).opacity(solid || alert ? 0.9 : 1));
  el = down ? el.on_mouse_down("left", (e, cx) => { cx.stop_propagation(); onClick(e, cx); }) : el.on_click((e, cx) => onClick(e, cx));
  return tooltip ? el.tooltip(tooltip) : el;
}

/** An icon from the mod's icons/ folder, drawn in the text color. */
export const icon = (name, size = 14) => svg(`mods/${MOD}/icons/${name}.svg`).size(size).flex_none();

/**
 * A round button with only an icon, 28 pixels, or 24 with `small`; `on` marks a toggle that is on. It acts on the mouse
 * press and stops it there.
 */
export function iconButton(id, name, tip, onDown, { small = false, on = false } = {}) {
  const t = theme();
  const h = small ? 24 : 28;
  return h_flex().id(id).w(h).h(h).flex_none().rounded(h / 2).items_center().justify_center().text_color(on ? t.foreground : t.muted).cursor_pointer()
    .when(on, (x) => x.bg(tint(t.accent, "38"))).hover((x) => x.bg(t.hover).text_color(t.foreground)).tooltip(tip).child(icon(name, small ? 13 : 15))
    .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); onDown(e, cx); });
}

/** A pill to pick one of a few choices, the shape and height of a button. */
export function pill(id, label, on, onClick, { note = "", small = false } = {}) {
  const t = theme();
  const h = small ? BUTTON_SMALL_H : BUTTON_H;
  return h_flex().id(id).h(h).px(small ? 11 : 14).gap(6).flex_none().items_center().rounded(h / 2).text_size(small ? 12 : 13).cursor_pointer()
    .bg(on ? t.selected ?? t.hover : t.background).border(1).border_color(on ? t.foreground : t.border)
    .hover((x) => x.bg(t.hover))
    .child(label)
    .when(Boolean(note), (x) => x.child(div().text_size(11.5).text_color(t.muted).child(note)))
    .on_click((e, cx) => onClick(e, cx));
}

/** A small grey label above a field. */
export function label(text) {
  return div().text_size(11.5).text_color(theme().muted).child(text);
}

/** The look of field() with `value` as plain text, for a value that cannot change now: Herdr's Input has no read-only state. */
export function lockedField(t, id, value, { height = 30 } = {}) {
  return h_flex().id(id).h(height).px(10).items_center().rounded(6).border(1).border_color(t.border).text_size(13).text_color(t.muted).min_w(0)
    .tooltip("Keep or discard the pilot's draft to change the name").child(div().min_w(0).overflow_hidden().text_ellipsis().whitespace_nowrap().child(value ?? ""));
}

/** Text in the place of a field that Herdr released, until its view makes the field again. */
export const hintText = (text) => div().text_color(theme().muted).child(text ?? "");

/** A text box: Herdr's Input in a bordered field the height of a button row, or `hint` when Herdr released its state. */
export function field(id, state, { height = 32, hint = "" } = {}) {
  const t = theme();
  return h_flex().id(id).h(height).px(10).items_center().rounded(6).border(1).border_color(t.border).bg(t.background).text_size(13).min_w(0)
    .child(drawInput(state, () => hintText(hint)));
}

/** The color of a pull request's status tone (see prStatus in prgithub.js): a failure and a ready one as in a terminal. */
export const prInk = (t, tone) => ({ fail: t.ansi1 ?? t.blocked, run: t.working, ok: t.ansi2 ?? t.done })[tone] ?? t.muted;

/**
 * What one pull request's line shows, for a row (see rows in prcache.js) and its column widths: the status, the repo with
 * the number and the title. A text that does not fit is cut, the title first.
 */
export const prCells = (t, row, z, cols) => [
  div().w(cols.word * z).flex_none().text_color(prInk(t, row.tone)).whitespace_nowrap().overflow_hidden().text_ellipsis().child(`${row.glyph} ${row.word}`),
  div().w(cols.ref * z).flex_shrink(1).min_w(0).text_color(t.muted).whitespace_nowrap().overflow_hidden().text_ellipsis().child(row.ref),
  div().flex_1().min_w(0).whitespace_nowrap().overflow_hidden().text_ellipsis().text_color(["merged", "closed"].includes(row.word) ? t.muted : t.foreground).child(row.title),
];

/** A theme color with an alpha in 2 hex digits, such as "1f"; a color that is not "#rrggbb..." stays as it is. */
export const tint = (color, alpha) => (/^#[0-9a-f]{6}/i.test(color ?? "") ? `${color.slice(0, 7)}${alpha}` : color);

/** `text` on one line: collapses newlines and runs of whitespace so single-line headers never break onto extra lines. */
export const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();

/**
 * The block under a Folder box whose folder is not in a git repository, in the canvas settings and the New canvas
 * dialog: the warning, then a pill for each git repository one level below it (`place`, gitPlace's answer), which calls
 * `onPick` with that folder, the home folder as "~". `id` starts the ids of the block and its pills.
 */
export function gitWarning(t, id, folder, place, onPick) {
  const h = home(), red = t.blocked;
  const pills = place.below.map((p, i) => pill(`${id}-repo-${i}`, tildeOf(p, h), false, (_e, cx) => onPick(tildeOf(p, h), cx), { small: true }));
  if (place.more) pills.push(div().text_size(12).text_color(t.muted).child(`${place.more} more`));
  return v_flex().id(id).gap(8).px(12).py(10).rounded(8).border(1).border_color(tint(red, "55")).bg(tint(red, "1a"))
    .child(div().text_size(12).text_color(red).child(notGitText(folder, place, { home: h, list: false })))
    .when(pills.length > 0, (x) => x.child(h_flex().gap(6).flex_wrap().items_center().children(pills)));
}

/**
 * The tab row of a question with several parts (see withScreen in sessionstate.js), as Claude Code's dialog shows it:
 * each part's header with ✓ when it has an answer, then Submit where the dialog has that tab, with the tab on the screen marked. `z` scales it, for
 * the canvas's zoom.
 */
export function partTabs(t, id, ask, z = 1) {
  const green = t.ansi2 ?? t.done ?? t.accent;
  const row = h_flex().id(id).flex_wrap().gap(4 * z).items_center();
  [...ask.parts, ...(ask.submitTab === false ? [] : [{ header: "Submit", answered: false }])].forEach((p, i) => {
    const on = i === ask.current;
    row.child(h_flex().id(`${id}-${i}`).h(22 * z).px(9 * z).gap(5 * z).flex_none().items_center().rounded(11 * z).border(1)
      .border_color(on ? t.border : tint(t.border, "00")).when(on, (el) => el.bg(t.hover))
      .text_size(11.5 * z).font_weight(on ? 600 : 500).text_color(on ? t.foreground : t.muted).whitespace_nowrap()
      .child(p.header).when(p.answered, (el) => el.child(div().text_color(green).child("✓")))
      .when(Boolean(p.answer), (el) => el.tooltip(p.answer)));
  });
  return row;
}

/**
 * The part a click just answered, while the card reads the next part (see answering in sessionstate.js): the part's
 * header, then the chosen option as a filled chip with ✓.
 */
export function partAnswered(t, id, ask, z = 1) {
  const green = t.ansi2 ?? t.done ?? t.accent;
  const a = ask.answered ?? { header: "", label: "" };
  return h_flex().id(id).gap(10 * z).items_center().text_size(12 * z)
    .child(div().w(56 * z).flex_none().text_color(t.muted).whitespace_nowrap().overflow_hidden().text_ellipsis().child(a.header))
    .child(h_flex().h(22 * z).px(11 * z).gap(6 * z).min_w(0).items_center().rounded(11 * z).border(1).border_color(green).bg(tint(green, "26"))
      .text_size(12 * z).font_weight(600).text_color(t.foreground)
      .child(div().min_w(0).whitespace_nowrap().overflow_hidden().text_ellipsis().child(a.label))
      .child(div().flex_none().text_color(green).child("✓")));
}

/** The mark that takes the place of the options while the card reads the next part: "◐ Reading part 2". */
export function partReading(t, id, ask, z = 1) {
  const what = ask.current >= (ask.parts?.length ?? 0) ? "Reading the Submit tab" : `Reading part ${ask.current + 1}`;
  return h_flex().id(id).h(26 * z).gap(8 * z).items_center().text_size(12 * z).text_color(t.muted)
    .child(div().flex_none().child("◐")).child(div().whitespace_nowrap().child(what));
}

/** The longest label, in characters, that an option of a prompt has as a chip. A longer one makes a row of each option. */
const CHIP_CHARS = 36;
const ROW_GAP = 4;

/**
 * How the node card and the pilot's prompt box show the options of prompt `ask`, by the runtime adapter that answers
 * it: `picks` are the options as `{o, i, on}`, with their index in the prompt and, for one of several picks, whether it
 * is picked; `send` is the Submit of several picks, with `off` while nothing is picked; `rows` is true when each
 * option gets a full-width row, for several picks and for a label over CHIP_CHARS. An option that no key answers is
 * left out.
 */
export function shownOptions(ask, adapter) {
  const all = (ask?.state === "asks" && !ask.reading ? ask.questions?.[0]?.options ?? [] : []).map((o, i) => ({ o, i }));
  const picks = all.filter(({ o, i }) => !o.send && adapter.answerKeys(ask, i)).map(({ o, i }) => ({ o, i, on: ask.multi ? Boolean(o.chosen) : null }));
  const last = all.find(({ o }) => o.send);
  return {
    picks, send: picks.length && last ? { ...last, off: !picks.some((p) => p.on) } : null,
    rows: picks.some((p) => p.on !== null || p.o.label.length > CHIP_CHARS),
  };
}

/** About how many lines `text` takes in `width`, at `px` per character; a line break in it starts a new line. */
export const linesOf = (text, px, width) => String(text ?? "").split("\n").reduce((n, l) => n + Math.max(1, Math.ceil((l.length * px) / width)), 0);

/**
 * What a box `width` wide shows of `text` in at most `max` lines, by the count of linesOf: `{text, cut}`, with "…" at the
 * end of a text that is `cut`.
 */
export function cutLines(text, px, width, max) {
  const per = Math.max(1, Math.floor(width / px)), out = [];
  let left = max;
  for (const line of String(text ?? "").split("\n")) {
    const need = linesOf(line, px, width);
    if (need > left) {
      if (left) out.push(line.slice(0, per * left - 1).replace(/\s+\S*$/, "").replace(/[\uD800-\uDBFF]$/, ""));
      return { text: `${out.join("\n").trimEnd()}…`, cut: true };
    }
    out.push(line);
    left -= need;
  }
  return { text: out.join("\n"), cut: false };
}

/** The height of option rows `picks` (see shownOptions) in a column of `width`. */
export const rowsHeight = (picks, width) => picks.reduce((h, p, n) => h + (n ? ROW_GAP : 0) + 12 + 16 * linesOf(p.o.label, 6.7, width - 22 - (p.on === null ? 0 : 22)), 0);

/** The column of option rows `picks`: `idOf(i)` is the id of option i's row and `act(i, cx)` answers with it. */
export function optionRows(t, picks, idOf, act, z = 1) {
  const col = v_flex().w_full().gap(ROW_GAP * z);
  for (const { o, i, on } of picks) {
    const row = h_flex().id(idOf(i)).w_full().min_h(28 * z).px(10 * z).py(5 * z).gap(8 * z).items_start().rounded(8 * z).border(1)
      .border_color(on ? t.foreground : t.border).bg(on ? t.selected ?? t.hover : t.background).text_size(12 * z).line_height(16 / 12).font_weight(on ? 600 : 500)
      .cursor_pointer().hover((el) => el.bg(t.hover)).on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); act(i, cx); });
    if (o.description) row.tooltip(o.description);
    if (on !== null) row.child(div().flex_none().mt(1 * z).size(14 * z).rounded(4 * z).border(1).border_color(on ? t.solid : t.muted).when(on, (el) => el.bg(t.solid))
      .flex().items_center().justify_center().text_size(10 * z).line_height(1).text_color(t.solid_foreground).child(on ? "✓" : ""));
    col.child(row.child(div().flex_1().min_w(0).child(o.label)));
  }
  return col;
}

/** Each part's header and its answer, for the Submit tab of a question with several parts; "Not answered" in red. */
export function partAnswers(t, id, ask, z = 1) {
  const list = v_flex().id(id).gap(4 * z);
  ask.parts.forEach((p, i) => list.child(h_flex().id(`${id}-${i}`).gap(10 * z).text_size(12.5 * z)
    .child(div().w(56 * z).flex_none().text_color(t.muted).whitespace_nowrap().overflow_hidden().text_ellipsis().child(p.header))
    .child(div().min_w(0).text_color(p.answered ? t.foreground : t.blocked).child(p.answered ? p.answer || "Answered" : "Not answered"))));
  return list;
}
