// The settings dialog: one dialog centered on the Herdr window, 80% of its height, for a node, a wire, the pilot or the
// canvas. A gear opens it (openSettings) with the values to edit in its props; Save writes them to the shared key
// SAVED with the dialog's token and closes it, and the canvas tab that opened it applies them as one edit, so Undo
// takes them back. A drop-down shows its list under its row. The agent icons are Herdr's own (knownAgents, in ui.js).

import { div, image, svg } from "gpui-kit";
import { InputState, TextareaState, h_flex, v_flex } from "gpui-base";
import { closeOverlay, openOverlay, setShared, theme } from "herdr";
import { LIMITS, LOOP_MODES, PORT_TYPES, refOf } from "./flow.js";
import { RUNTIMES, effortsFor, permissionsOf, runtimeOf } from "./runtimes.js";
import { CHOICES, labelOf } from "./fields.js";
import { TEMPLATES } from "./templates.js";
import { foundBase, gitPlace } from "./runner.js";
import { agentIcon, agentRow, button, gitWarning, hintText, iconButton, loadAgents, tint } from "./ui.js";
import { TextFields, drawInput, drawTextarea } from "./textstate.js";
import { dialogClosed } from "./dialogs.js";
import { MOD, sharedKey } from "./modname.js";

/** The shared key a saved dialog writes: `{token, canvas, kind, id, values, action}`. */
export const SAVED = sharedKey("settings.saved");

/** A height up to 1 is a share of the window: the title and the buttons stay in view in a short window, and the body scrolls. */
const SIZE = { node: { width: 760, height: 0.8 }, wire: { width: 680, height: 0.8 }, pilot: { width: 680, height: 0.8 }, canvas: { width: 680, height: 0.8 } };
/** How long the canvas settings wait after the Folder box changes before they check the folder again. */
export const FOLDER_WAIT_MS = 400;
const STARTS = CHOICES.start;
const BUSY = CHOICES.busy;

const times = (n) => `${n} time${n === 1 ? "" : "s"}`;

/**
 * The hint of an empty "Runs start from": the branch a new run's worktree starts from then. `kind` is "canvas" or
 * "node" (a Request); `found` is foundBase's answer for the canvas folder, undefined while the dialog looks, `{why:
 * "no-folder"}` when the canvas has no folder; a Request shows the canvas's `base` when it has one.
 */
export function baseHint(kind, found, canvasBase = "") {
  if (kind === "node" && canvasBase) return `the canvas's: ${canvasBase}`;
  if (found === undefined) return "Looking for the repo's branch";
  if (found?.why === "no-folder") return "the canvas has no folder yet";
  if (!found) return "the canvas folder is not in a git repository";
  if (kind === "node") return `the canvas's: ${found.name}`;
  if (found.why === "work") return `${found.name}, the repo's work branch`;
  if (found.why === "default") return `${found.name}, the repo's default branch`;
  return found.name === "HEAD" ? "HEAD, the commit the repo has checked out" : `${found.name}, the branch the repo has checked out`;
}

/** The words under "Runs start from". */
export const BASE_NOTE = {
  canvas: "The branch a new run's worktree starts from, such as origin/release. Empty: the branch in the hint.",
  node: "Empty: the canvas's branch. Set it when this workflow's runs start from another branch.",
};

/** Opens the dialog for `spec` `{kind, canvas, id, title, values, ...}`; returns its token. */
export function openSettings(spec) {
  const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  openOverlay({ mod: MOD, props: { settings: { ...spec, token } }, kind: "dialog", modal: true, ...SIZE[spec.kind] });
  return token;
}

export class Settings {
  constructor(spec, overlay) {
    this.spec = spec;
    this.overlay = overlay;
    this.v = JSON.parse(JSON.stringify(spec.values ?? {}));
    if (spec.runScope) this.v.scope = this.v.scope || spec.runScope.defaultScope || "run";
    this.menu = null;
    this.loaded = false;
    /** The dialog's text states by key, and what makes them again when Herdr released one (see textstate.js). */
    this.f = {};
    this.fields = new TextFields(this.f);
    this.hints = {};
  }

  init(cx) {
    const v = this.v;
    const add = (key, placeholder, make, value, apply, on = {}) => {
      this.hints[key] = placeholder;
      this.fields.add(key, make, { ...on, change: (text, cx) => { apply(text, cx); cx.notify(); } }, value);
    };
    const input = (key, value, placeholder, apply, on) => add(key, placeholder, () => InputState.new({ placeholder }), value, apply, on);
    const area = (key, value, placeholder, rows, apply) => add(key, placeholder, (text) => {
      const s = TextareaState.new({ placeholder, value: text, rows });
      s.set_auto_grow(rows, rows * 3);
      return s;
    }, value, apply);
    const k = this.spec.kind;
    if (k === "node") {
      input("title", v.title, this.spec.defaultTitle ?? "Title", (x) => { v.title = x; });
      if ("folder" in v) input("folder", v.folder, "The canvas folder", (x) => { v.folder = x.trim(); });
      if (this.spec.agent) {
        input("model", v.model, "Default model", (x) => { v.model = x.trim(); this.fit(); });
        input("tool", "", "Add a tool or MCP server", () => {}, { submit: (_e, cx) => this.addTool(cx) });
        area("instructions", v.instructions, "Added after the template's instructions", 4, (x) => { v.instructions = x; });
      }
    } else if (k === "wire") {
      input("name", v.name, "Name", (x) => { v.name = x.trim(); });
      area("send", v.send, "What the sender puts on this wire", 3, (x) => { v.send = x; });
      input("when", v.when, "the condition, in words", (x) => { v.when = x; });
      area("use", v.use, "What the receiver does with it", 3, (x) => { v.use = x; });
      input("max", String(v.loop?.max ?? 3), "3", (x) => { const n = Number.parseInt(x, 10); if (v.loop && Number.isInteger(n)) v.loop.max = Math.max(1, Math.min(LIMITS.loop, n)); });
      this.custom = Boolean(v.when);
    } else if (k === "pilot") {
      input("model", v.model, "Default model", (x) => { v.model = x.trim(); this.fit(); });
      area("instructions", v.instructions, "Added to the pilot's brief", 4, (x) => { v.instructions = x; });
    } else if (k === "canvas") {
      input("name", v.name, "Canvas name", (x) => { v.name = x; });
      area("description", v.description, "What it is for", 2, (x) => { v.description = x; });
      input("folder", v.folder, "The folder its agents work in", (x, cx) => { v.folder = x.trim(); this.lookFolder(cx, FOLDER_WAIT_MS, true); });
      this.lookFolder(cx, 0, false);
    }
    if ("base" in v) {
      this.addBase(v.base);
      if (!(k === "node" && this.spec.canvasBase)) {
        cx.spawn(async (cx) => {
          this.found = this.spec.baseFolder ? await foundBase(this.spec.baseFolder).catch(() => null) : { why: "no-folder" };
          this.newHint();
          cx.notify();
        });
      }
    }
    if (k === "node" || k === "pilot") {
      cx.spawn(async (cx) => {
        await loadAgents();
        this.loaded = true;
        cx.notify();
      });
    }
  }

  /** Makes "Runs start from", with the hint baseHint gives now: Herdr sets a placeholder only when it makes a state. */
  addBase(value) {
    const make = () => InputState.new({ placeholder: this.hints.base = baseHint(this.spec.kind, this.found, this.spec.canvasBase) });
    this.fields.add("base", make, { change: (text, cx) => { this.v.base = text.trim(); cx.notify(); } }, value);
  }

  /** Makes "Runs start from" again with the hint for `this.found`, while it is empty: a typed value keeps its state. */
  newHint() {
    const old = this.f.base;
    if (old && this.fields.read("base") === "") {
      this.addBase("");
      old.release();
    }
  }

  /**
   * Checks the folder in the canvas's Folder box with gitPlace, after `wait` ms, for the warning under it. When the folder
   * `changed` (a typed change or a repository pill, not the first check), also the branch of "Runs start from"'s hint. A
   * newer change drops an older check.
   */
  lookFolder(cx, wait, changed) {
    const folder = this.v.folder ?? "";
    const seq = (this.folderSeq = (this.folderSeq ?? 0) + 1);
    cx.spawn(async (cx) => {
      if (wait) await cx.sleep(wait);
      if (seq !== this.folderSeq) return;
      const place = folder ? await gitPlace(folder).catch(() => null) : null;
      if (seq !== this.folderSeq) return;
      this.place = { folder, place };
      if (changed && this.f.base) {
        this.found = folder ? (place?.root ? await foundBase(folder).catch(() => null) : null) : { why: "no-folder" };
        if (seq !== this.folderSeq) return;
        this.newHint();
      }
      cx.notify();
    });
  }

  /** Puts `folder` in the canvas's Folder box, from a pill under it, and checks it. */
  pickFolder(folder, cx) {
    this.fields.set("folder", folder);
    this.v.folder = folder;
    this.lookFolder(cx, 0, true);
    cx.notify();
  }

  /** The "Runs start from" field: its box, its note, and a line when the text is not a branch name. */
  baseField(t) {
    const typed = String(this.v.base ?? "").trim();
    return v_flex().gap(6).child(this.label(t, labelOf(this.spec.kind, "base"))).child(this.box(t, this.draw("base")))
      .child(div().text_size(12).text_color(t.muted).child(BASE_NOTE[this.spec.kind]))
      .when(Boolean(typed) && !refOf(typed), (x) => x.child(div().text_size(12).text_color(t.blocked).child(`${typed} is not a branch name, so Save leaves the field empty.`)));
  }

  /** Drops an effort or a permission mode the runtime and model do not take. */
  fit() {
    const v = this.v;
    if (v.effort && !effortsFor(v.runtime, v.model).includes(v.effort)) v.effort = "";
    if (v.permission && !permissionsOf(v.runtime).some((p) => p.id === v.permission)) v.permission = "";
  }

  addTool(cx) {
    const name = this.fields.read("tool")?.trim();
    if (name === undefined) return;
    if (name && !this.v.tools.includes(name)) this.v.tools.push(name);
    this.fields.set("tool", "");
    cx.notify();
  }

  /**
   * Frees the dialog's text states when its view goes, and tells the canvas tab that the dialog closed, once. The gear
   * of an output (open-wire) opens the wire's settings next.
   */
  release() {
    this.fields.release();
    for (const key of Object.keys(this.f)) delete this.f[key];
    if (this.closed) return;
    this.closed = true;
    dialogClosed(this.spec.canvas, this.action === "open-wire");
  }

  close(action = null) {
    this.action = action;
    if (action) setShared(SAVED, { token: this.spec.token, canvas: this.spec.canvas, kind: this.spec.kind, id: this.spec.id, ...(this.spec.runScope ? { run: this.spec.runScope.run } : {}), values: this.v, action, at: Date.now() });
    closeOverlay(this.overlay);
  }

  // ---- parts ----------------------------------------------------------------------------------------------------

  logo(t, runtime, size = 16) {
    return agentIcon(t, runtime, size);
  }

  label(t, text, note = "") {
    return h_flex().gap(4).text_size(12).text_color(t.muted).child(text).when(Boolean(note), (x) => x.child(div().text_color(t.dim ?? t.muted).opacity(0.8).child(`(${note})`)));
  }

  section(t, text) {
    return h_flex().gap(10).items_center().pt(2)
      .child(div().text_size(10.5).font_weight(600).text_color(t.dim ?? t.muted).child(text.toUpperCase()))
      .child(div().flex_1().h(1).bg(t.border));
  }

  box(t, child, { height = 36, focus = false } = {}) {
    return h_flex().h(height).px(10).gap(8).items_center().rounded(8).border(1).border_color(focus ? t.foreground : t.border).bg(t.background).text_size(13).min_w(0).child(child);
  }

  /** Herdr's field `key`, or its last text or hint while Herdr has released it. */
  draw(key) { return drawInput(this.f[key], () => this.hint(key)); }

  hint(key) { return hintText(this.fields.last(key) || this.hints[key]); }

  area(t, key, height) {
    return div().min_h(height).rounded(8).border(1).border_color(t.border).bg(t.background).px(10).py(8).text_size(12.5).overflow_hidden().child(drawTextarea(this.f[key], () => this.hint(key)));
  }

  /** A drop-down's button: the value with its lead and note, and a caret; a click opens its list under the row. */
  dropdown(t, id, lead, value, note, { locked = false } = {}) {
    const open = this.menu === id;
    let el = h_flex().id(`dd-${id}`).h(36).px(10).gap(8).items_center().rounded(8).border(1).border_color(open ? t.foreground : t.border).bg(t.background).text_size(13).min_w(0)
      .when(Boolean(lead), (x) => x.child(lead))
      .child(h_flex().flex_1().min_w(0).gap(4).overflow_hidden().whitespace_nowrap().child(value).when(Boolean(note), (x) => x.child(div().text_color(t.muted).child(note))))
      .child(div().text_color(t.muted).text_size(11).child(locked ? "" : open ? "▴" : "▾"));
    if (locked) return el.opacity(0.7);
    return el.cursor_pointer().hover((x) => x.bg(t.hover)).on_click((_e, cx) => { this.menu = open ? null : id; cx.notify(); });
  }

  /** The open list of a drop-down: each choice `{id, text, lead?, note?}`, the current one marked. */
  list(t, id, choices, current, pick) {
    return v_flex().p(4).gap(1).rounded(10).border(1).border_color(t.border).bg(t.background).max_h(260).overflow_y_scroll()
      .children(choices.map((c) => h_flex().id(`dd-${id}-${c.id || "default"}`).h(32).px(10).gap(10).items_center().rounded(6).text_size(13).cursor_pointer()
        .bg(c.id === current ? tint(t.accent ?? t.foreground, "24") : t.background).hover((x) => x.bg(t.hover))
        .when(Boolean(c.lead), (x) => x.child(c.lead))
        .child(div().flex_1().child(c.text))
        .when(Boolean(c.note), (x) => x.child(div().text_size(11.5).text_color(t.muted).child(c.note)))
        .when(c.id === current, (x) => x.child(div().text_color(t.accent ?? t.foreground).child("✓")))
        .on_click((_e, cx) => { pick(c.id); this.menu = null; cx.notify(); })));
  }

  /** Cells in one row, each `{label, el, grow}`; an open list of one of them shows under its own column. */
  row(t, cells, menus = {}) {
    const top = h_flex().gap(12).items_start().children(cells.map((c) => v_flex().flex_grow(c.grow ?? 1).flex_basis(0).min_w(0).gap(6).child(c.label).child(c.el)));
    const open = cells.findIndex((c) => c.menu && c.menu === this.menu);
    if (open < 0 || !menus[this.menu]) return top;
    const under = h_flex().gap(12).children(cells.map((c, i) => v_flex().flex_grow(c.grow ?? 1).flex_basis(0).min_w(0).child(i === open ? menus[this.menu]() : div())));
    return v_flex().gap(6).child(top).child(under);
  }

  radio(t, id, text, on, pick, extra = null) {
    const dot = div().w(16).h(16).flex_none().rounded(8).border(1.5).border_color(on ? t.accent ?? t.foreground : t.muted).flex().items_center().justify_center()
      .when(on, (x) => x.child(div().w(8).h(8).rounded(4).bg(t.accent ?? t.foreground)));
    return h_flex().gap(10).items_center().min_h(32)
      .child(h_flex().id(`radio-${id}`).gap(10).items_center().cursor_pointer().on_click((_e, cx) => { pick(); cx.notify(); })
        .child(dot).child(div().text_size(13).text_color(on ? t.foreground : t.muted).child(text)))
      .when(Boolean(extra), (x) => x.child(extra));
  }

  switch(t, id, on, flip) {
    return h_flex().id(`switch-${id}`).w(30).h(18).flex_none().rounded(9).px(2).items_center().cursor_pointer()
      .bg(on ? t.accent ?? t.foreground : t.border).when(on, (x) => x.justify_end())
      .child(div().w(14).h(14).rounded(7).bg("#ffffff"))
      .on_click((_e, cx) => { flip(); cx.notify(); });
  }

  /** The effort as stops on a line: "default" then the levels the runtime and model take. */
  slider(t, levels, value, pick) {
    const stops = ["", ...levels];
    const at = Math.max(0, stops.indexOf(value || ""));
    const ink = t.accent ?? t.foreground;
    return h_flex().gap(0).items_start().children(stops.map((s, i) => v_flex().id(`effort-${s || "default"}`).flex_1().items_center().gap(4).cursor_pointer()
      .on_click((_e, cx) => { pick(s); cx.notify(); })
      .child(h_flex().w_full().h(16).items_center()
        .child(div().flex_1().h(2).bg(i === 0 ? t.background : i <= at ? ink : t.border))
        .child(i === at ? div().w(16).h(16).rounded(8).bg(t.foreground).border(2).border_color(ink) : div().w(8).h(8).rounded(4).bg(i <= at ? ink : t.border))
        .child(div().flex_1().h(2).bg(i === stops.length - 1 ? t.background : i < at ? ink : t.border)))
      .child(div().text_size(11.5).text_color(i === at ? t.foreground : t.muted).font_weight(i === at ? 600 : 400).child(s || "default"))));
  }

  table(t, heads, rows, empty) {
    const grid = (cells, header = false) => h_flex().h(header ? 26 : 34).px(10).gap(10).items_center().when(!header, (x) => x.border_t(1).border_color(t.border))
      .children(cells.map((c, i) => div().when(i === 0, (x) => x.w(120).flex_none()).when(i === 1, (x) => x.flex_1().min_w(0)).when(i === 2, (x) => x.flex_none().flex().justify_end())
        .text_size(header ? 11 : 12.5).text_color(header || i === 1 ? t.muted : t.foreground).font_weight(!header && i === 0 ? 600 : 400).overflow_hidden().whitespace_nowrap().text_ellipsis().child(c)));
    return v_flex().flex_1().min_w(0).rounded(8).border(1).border_color(t.border)
      .child(grid(heads, true))
      .children(rows.length ? rows.map((r) => grid(r)) : [h_flex().h(34).px(10).items_center().border_t(1).border_color(t.border).text_size(12).text_color(t.muted).child(empty)]);
  }

  problems(t) {
    return (this.spec.problems ?? []).map((p) => div().text_size(12.5).text_color(t.blocked).child(p));
  }

  // ---- the dialog -----------------------------------------------------------------------------------------------

  render(t = theme()) {
    const k = this.spec.kind;
    const body = k === "node" ? this.nodeBody(t) : k === "wire" ? this.wireBody(t) : k === "pilot" ? this.pilotBody(t) : this.canvasBody(t);
    return v_flex().id("settings").size_full().min_h(0).bg(t.background).text_color(t.foreground)
      .child(h_flex().flex_none().gap(12).items_center().px(20).pt(18).pb(14).border_b(1).border_color(t.border)
        .child(this.head(t))
        .child(h_flex().id("settings-close").w(30).h(30).flex_none().rounded(15).items_center().justify_center().text_color(t.muted).cursor_pointer().hover((x) => x.bg(t.hover)).child("✕").on_click(() => this.close())))
      .child(v_flex().id("settings-body").flex_1().min_h(0).overflow_y_scroll().px(20).py(16).gap(14).children(body).children(this.problems(t)))
      .child(h_flex().flex_none().gap(8).items_center().px(20).py(14).border_t(1).border_color(t.border).children(this.foot(t)));
  }

  head(t) {
    const s = this.spec;
    const tile = (inner, bg) => div().w(34).h(34).flex_none().rounded(8).bg(bg).flex().items_center().justify_center().child(inner);
    let lead, title, sub;
    if (s.kind === "node") {
      lead = s.agent ? tile(this.logo(t, this.v.runtime, 20), t.hover) : tile(div().text_size(10.5).font_weight(700).child(s.badge ?? "··"), t.hover);
      title = div().w_full().text_size(15).font_weight(600).child(this.draw("title"));
      sub = s.subtitle;
    } else if (s.kind === "wire") {
      lead = tile(div().text_size(16).text_color(s.loop ? t.blocked : t.muted).child(s.loop ? "↻" : "⟷"), s.loop ? tint(t.blocked, "2e") : t.hover);
      title = this.v.name || "wire";
      sub = `Wire · ${s.fromTitle} → ${s.toTitle}${s.loop ? " · a loop, because it goes back" : ""}`;
    } else if (s.kind === "pilot") {
      lead = tile(this.logo(t, this.v.runtime, 20), t.hover);
      title = "Pilot";
      sub = s.subtitle ?? "This canvas's pilot";
    } else {
      lead = tile(div().text_size(16).child("⑂"), t.hover);
      title = this.v.name || "Canvas";
      sub = s.subtitle ?? "Canvas";
    }
    return h_flex().flex_1().min_w(0).gap(12).items_center().child(lead)
      .child(v_flex().flex_1().min_w(0).child(typeof title === "string" ? div().text_size(15).font_weight(600).child(title) : title).child(div().text_size(12).text_color(t.muted).child(sub ?? "")));
  }

  foot(t) {
    const s = this.spec, out = [];
    const runOnly = Boolean(s.kind === "node" && s.runScope && this.v.scope === "run");
    if (s.kind === "node" && !runOnly) {
      if (s.agent) out.push(button("set-mine", "Save as my node", () => this.close("save-mine")));
      out.push(button("set-duplicate", "Duplicate", () => this.close("duplicate")));
      out.push(button("set-delete", "Delete", () => this.close("delete"), { danger: true }));
    } else if (s.kind === "wire") {
      out.push(button("set-delete", "Delete wire", () => this.close("delete"), { danger: true }));
    } else if (s.kind === "pilot") {
      out.push(div().text_size(12).text_color(t.muted).child("Saved in the canvas file"));
    }
    const saveLabel = s.kind === "node" && s.runScope && this.v.scope !== "workflow" && s.runScope.active
      ? (this.v.scope === "both" ? "Switch & save" : "Switch & continue")
      : "Save";
    out.push(div().flex_1());
    out.push(button("set-cancel", "Cancel", () => this.close()));
    out.push(button("set-save", saveLabel, () => this.close("save"), { solid: true }));
    return out;
  }

  /** Agent, Model, Effort and Permissions: the part a node and the pilot share. */
  agentRows(t, { template = false } = {}) {
    const v = this.v, rt = runtimeOf(v.runtime || "claude") ?? RUNTIMES[0];
    const installed = (r) => agentRow(r.id)?.installed !== false;
    const cells = [];
    const menus = {};
    if (template) {
      cells.push({ label: this.label(t, labelOf(this.spec.kind === "pilot" ? "pilot" : "node", "template")), menu: "template", el: this.dropdown(t, "template", null, TEMPLATES[v.template]?.title ?? v.template, "") });
      menus.template = () => this.list(t, "template", Object.entries(TEMPLATES).map(([id, tp]) => ({ id, text: tp.title })), v.template, (id) => { v.template = id; });
    }
    cells.push({ label: this.label(t, labelOf(this.spec.kind === "pilot" ? "pilot" : "node", "runtime")), menu: "agent", el: this.dropdown(t, "agent", this.logo(t, v.runtime), rt.name, "") });
    menus.agent = () => this.list(t, "agent", RUNTIMES.map((r) => ({ id: r.id, text: r.name, lead: this.logo(t, r.id, 18), note: this.loaded && !installed(r) ? "not installed" : "" })), rt.id, (id) => { v.runtime = id; if (v.model && !runtimeOf(id).models.includes(v.model)) { v.model = ""; this.fields.set("model", ""); } this.fit(); });
    const model = h_flex().h(36).pl(10).gap(4).items_center().rounded(8).border(1).border_color(this.menu === "model" ? t.foreground : t.border).bg(t.background).text_size(13).min_w(0)
      .child(div().flex_1().min_w(0).child(this.draw("model")))
      .child(h_flex().id("dd-model").w(30).h(34).flex_none().items_center().justify_center().text_color(t.muted).cursor_pointer().child(this.menu === "model" ? "▴" : "▾")
        .on_click((_e, cx) => { this.menu = this.menu === "model" ? null : "model"; cx.notify(); }));
    cells.push({ label: this.label(t, labelOf(this.spec.kind === "pilot" ? "pilot" : "node", "model")), menu: "model", el: model });
    menus.model = () => this.list(t, "model", [{ id: "", text: "default", note: "the agent's own" }, ...rt.models.map((m) => ({ id: m, text: m }))], v.model || "", (id) => { v.model = id; this.fields.set("model", id); this.fit(); });
    const out = [this.row(t, cells, menus)];
    const levels = effortsFor(rt.id, v.model);
    const perms = permissionsOf(rt.id);
    const second = [];
    second.push({ grow: 3, label: this.label(t, labelOf(this.spec.kind === "pilot" ? "pilot" : "node", "effort")), el: levels.length ? this.slider(t, levels, v.effort, (e) => { v.effort = e; }) : h_flex().h(36).items_center().text_size(12.5).text_color(t.muted).child(`${rt.name}${v.model ? ` with ${v.model}` : ""} takes no effort level.`) });
    const perm = perms.find((p) => p.id === v.permission);
    second.push({ grow: 2, menu: perms.length ? "permission" : null, label: this.label(t, labelOf(this.spec.kind === "pilot" ? "pilot" : "node", "permission")), el: perms.length ? this.dropdown(t, "permission", null, perm?.name ?? "Default", perm ? "" : "its own setting") : h_flex().h(36).items_center().text_size(12.5).text_color(t.muted).child("Its own setting") });
    out.push(this.row(t, second, { permission: () => this.list(t, "permission", [{ id: "", text: "Default", note: "its own setting" }, ...perms.map((p) => ({ id: p.id, text: p.name }))], v.permission || "", (id) => { v.permission = id; }) }));
    return out;
  }

  nodeBody(t) {
    const s = this.spec, v = this.v, out = [];
    if (s.runScope) {
      const sc = s.runScope;
      const hint = v.scope === "workflow"
        ? `Leaves run #${sc.number} as it is. Changes apply to the next run.`
        : sc.active
          ? `Writes a handoff file from the worktree and current session, ends the old terminal, and starts the new agent on run #${sc.number}.`
          : `Updates run #${sc.number}'s node so its next round uses the new agent.`;
      const radios = h_flex().gap(18).flex_wrap().items_center()
        .child(this.radio(t, "scope-run", `Run #${sc.number} only`, v.scope === "run", () => { v.scope = "run"; }));
      if (sc.hasWorkflow !== false) {
        radios.child(this.radio(t, "scope-both", `Run #${sc.number} and workflow`, v.scope === "both", () => { v.scope = "both"; }))
          .child(this.radio(t, "scope-workflow", "Workflow only", v.scope === "workflow", () => { v.scope = "workflow"; }));
      }
      out.push(v_flex().id("settings-scope").gap(6).px(12).py(10).rounded(8).bg(tint(t.accent ?? t.foreground, "14")).border(1).border_color(tint(t.accent ?? t.foreground, "40"))
        .child(this.label(t, "Apply to"))
        .child(radios)
        .child(div().text_size(12).text_color(t.muted).child(hint)));
    } else if (s.note?.length) {
      out.push(v_flex().id("settings-note").gap(3).px(12).py(10).rounded(8).bg(tint(t.accent ?? t.foreground, "14")).border(1).border_color(tint(t.accent ?? t.foreground, "40"))
        .text_size(12.5).children(s.note.map((line, i) => div().text_color(i ? t.muted : t.foreground).child(line))));
    }
    const runOnly = Boolean(s.runScope && v.scope === "run");
    if (s.agent) {
      out.push(this.section(t, "Agent"), ...this.agentRows(t, { template: !runOnly }));
      if (runOnly) return out;
      out.push(v_flex().gap(6).child(this.label(t, labelOf("node", "tools")))
        .child(h_flex().gap(6).flex_wrap().items_center()
          .children(v.tools.map((x, i) => h_flex().id(`tool-${i}`).h(26).pl(9).pr(6).gap(6).items_center().rounded(13).border(1).border_color(t.border).bg(t.hover).text_size(12).child(x)
            .child(div().id(`tool-x-${i}`).text_color(t.muted).cursor_pointer().child("✕").on_click((_e, cx) => { v.tools.splice(i, 1); cx.notify(); }))))
          .child(div().w(220).child(this.box(t, this.draw("tool"), { height: 28 })))));
      out.push(this.section(t, "Instructions"));
      const tpl = TEMPLATES[v.template]?.instructions ?? "";
      if (tpl) {
        const lines = tpl.split("\n");
        const long = lines.length > 3;
        const shown = this.allTemplate || !long ? tpl : lines.slice(0, 3).join("\n");
        out.push(v_flex().gap(6).child(this.label(t, "Template instructions", `from the ${TEMPLATES[v.template].title} template, read only`))
          .child(v_flex().gap(6).rounded(8).border(1).border_color(t.border).bg(t.hover).px(10).py(8).text_size(12).text_color(t.muted)
            .child(div().child(shown))
            .when(long, (x) => x.child(div().id("tpl-more").text_color(t.foreground).cursor_pointer().child(this.allTemplate ? "Show less" : `Show all (${lines.length} lines)`)
              .on_click((_e, cx) => { this.allTemplate = !this.allTemplate; cx.notify(); })))));
      }
      out.push(v_flex().gap(6).child(this.label(t, tpl ? labelOf("node", "instructions") : "Instructions")).child(this.area(t, "instructions", 84)));
    }
    if (this.f.folder) {
      out.push(v_flex().gap(6).child(this.label(t, labelOf("node", "folder"))).child(this.box(t, this.draw("folder")))
        .child(div().text_size(12).text_color(t.muted).child("Empty: the canvas folder. Name a worktree of the canvas's repo when this workflow works there.")));
    }
    if (this.f.base) out.push(this.baseField(t));
    const ins = s.inputs ?? [], outs = s.outputs ?? [];
    if (ins.length || outs.length || s.agent) out.push(this.section(t, s.agent ? "Inputs and outputs" : "Wires"));
    const inRows = ins.map((w) => {
      const now = v.waits?.[w.id] ?? w.wait;
      return [w.name, `${w.fromTitle}${w.loop ? " · loop" : ""}`, this.switch(t, `wait-${w.id}`, now, () => { v.waits = { ...(v.waits ?? {}), [w.id]: !now }; })];
    });
    const outRows = outs.map((w) => [w.name, `${w.toTitle} · ${w.when ? `only when ${w.when}` : "always"}`,
      iconButton(`wire-gear-${w.id}`, "gear", "Wire settings", () => { this.v.openWire = w.id; this.close("open-wire"); }, { small: true })]);
    const tables = [];
    if (s.kind === "node" && s.badge !== "IN") tables.push(v_flex().flex_1().min_w(0).gap(6).child(this.label(t, "Inputs")).child(this.table(t, ["Input", "From", s.agent ? labelOf("wire", "wait") : ""], inRows, "No wire comes in yet")));
    if (s.badge !== "PR") tables.push(v_flex().flex_1().min_w(0).gap(6).child(this.label(t, "Outputs")).child(this.table(t, ["Output", "To · condition", ""], outRows, "Drag from the node's output point")));
    if (tables.length) out.push(h_flex().gap(12).items_start().children(tables));
    if (s.agent) {
      out.push(this.row(t, [
        { menu: "start", label: this.label(t, labelOf("node", "start")), el: this.dropdown(t, "start", null, STARTS[v.start] ?? STARTS.together, "") },
        { menu: "busy", label: this.label(t, labelOf("node", "busy")), el: this.dropdown(t, "busy", null, BUSY[v.busy] ?? BUSY.hold, "") },
      ], {
        start: () => this.list(t, "start", Object.entries(STARTS).map(([id, text]) => ({ id, text })), v.start, (id) => { v.start = id; }),
        busy: () => this.list(t, "busy", Object.entries(BUSY).map(([id, text]) => ({ id, text })), v.busy, (id) => { v.busy = id; }),
      }));
    }
    return out;
  }

  wireBody(t) {
    const s = this.spec, v = this.v, out = [];
    const type = s.lockedType
      ? this.dropdown(t, "type", null, v.type, `· from the ${s.fromTitle} template`, { locked: true })
      : this.dropdown(t, "type", null, v.type, "");
    out.push(this.row(t, [{ label: this.label(t, labelOf("wire", "name")), el: this.box(t, this.draw("name")) }, { menu: s.lockedType ? null : "type", label: this.label(t, labelOf("wire", "type")), el: type }],
      { type: () => this.list(t, "type", PORT_TYPES.map((x) => ({ id: x, text: x })), v.type, (id) => { v.type = id; }) }));
    if (s.fromAgent) out.push(v_flex().gap(6).child(this.label(t, labelOf("wire", "send"), `added to the ${s.fromTitle}'s instructions`)).child(this.area(t, "send", 64)));
    if (s.fromAgent) {
      out.push(v_flex().gap(4).child(this.label(t, labelOf("wire", "when")))
        .child(h_flex().gap(22).items_center()
          .child(this.radio(t, "always", "Always", !this.custom, () => { this.custom = false; v.when = ""; }))
          .child(this.radio(t, "custom", "Custom", this.custom, () => { this.custom = true; v.when = this.fields.last("when"); },
            h_flex().w(360).h(32).px(10).gap(6).items_center().rounded(8).border(1).border_color(t.border).bg(t.background).text_size(13).opacity(this.custom ? 1 : 0.5)
              .child(div().flex_none().text_color(t.muted).child("Only when"))
              .child(div().flex_1().min_w(0).child(this.draw("when")))))));
    }
    if (s.loop) {
      const mode = v.loop?.mode ?? "variable";
      const count = h_flex().h(32).items_center().rounded(7).border(1).border_color(t.foreground)
        .child(h_flex().id("loop-less").w(30).h_full().items_center().justify_center().text_color(t.muted).cursor_pointer().child("−").on_click((_e, cx) => this.step(-1, cx)))
        .child(div().w(40).h_full().border_l(1).border_r(1).border_color(t.border).flex().items_center().justify_center().child(this.draw("max")))
        .child(h_flex().id("loop-more").w(30).h_full().items_center().justify_center().text_color(t.muted).cursor_pointer().child("+").on_click((_e, cx) => this.step(1, cx)));
      out.push(v_flex().gap(4).child(this.label(t, labelOf("wire", "loop")))
        .child(h_flex().gap(22).items_center()
          .child(this.radio(t, "variable", CHOICES.loop.variable, mode === "variable", () => { v.loop = { ...(v.loop ?? { max: 3 }), mode: "variable" }; }))
          .child(this.radio(t, "fixed", CHOICES.loop.fixed, mode === "fixed", () => { v.loop = { ...(v.loop ?? { max: 3 }), mode: "fixed" }; }))
          .child(div().flex_1())
          .child(h_flex().gap(8).items_center().text_size(13).text_color(t.muted).child(mode === "fixed" ? "Exactly" : "At most").child(count).child("times")))
        .child(div().text_size(12).text_color(t.muted).child(mode === "fixed"
          ? `Runs ${times(v.loop?.max ?? 3)}, also when the condition stops holding before that.`
          : `Runs again while the condition holds, ${times(v.loop?.max ?? 3)} at most.`)));
    }
    if (s.toAgent) out.push(v_flex().gap(6).child(this.label(t, labelOf("wire", "use"), `added to the ${s.toTitle}'s instructions`)).child(this.area(t, "use", 64)));
    return out;
  }

  step(by, cx) {
    const v = this.v;
    v.loop = { ...(v.loop ?? { mode: "variable", max: 3 }) };
    v.loop.max = Math.max(1, Math.min(LIMITS.loop, (v.loop.max ?? 3) + by));
    this.fields.set("max", String(v.loop.max));
    cx.notify();
  }

  pilotBody(t) {
    const out = [...this.agentRows(t)];
    out.push(v_flex().gap(6).child(this.label(t, "Chat"))
      .child(h_flex().gap(10).items_center()
        .child(div().flex_1().text_size(12.5).text_color(t.muted).child(this.spec.chat ?? "Not started"))
        .child(button("pilot-new-chat", "Start a new chat", () => this.close("new-chat")))));
    out.push(v_flex().gap(6).child(this.label(t, labelOf("pilot", "instructions"))).child(this.area(t, "instructions", 84)));
    out.push(div().px(12).py(10).rounded(8).bg(tint(t.accent ?? t.foreground, "14")).border(1).border_color(tint(t.accent ?? t.foreground, "40")).text_size(12)
      .child("A new agent, model or effort starts with your next message. A switch back to Claude Code opens the same chat."));
    return out;
  }

  /** Whether the folder in the canvas's Folder box was checked and is not in a git repository. */
  notGit() {
    const p = this.place;
    return Boolean(p && p.folder === (this.v.folder ?? "") && p.place && !p.place.root);
  }

  canvasBody(t) {
    return [
      this.row(t, [{ label: this.label(t, labelOf("canvas", "name")), el: this.box(t, this.draw("name")) }, { label: this.label(t, labelOf("canvas", "space")), el: this.box(t, div().text_color(t.muted).child(this.spec.space ?? "None: a template")) }]),
      v_flex().gap(6).child(this.label(t, labelOf("canvas", "description"))).child(this.area(t, "description", 60)),
      v_flex().gap(6).child(this.label(t, labelOf("canvas", "folder"))).child(this.box(t, this.draw("folder")))
        .child(this.notGit()
          ? gitWarning(t, "settings-git", this.v.folder, this.place.place, (folder, cx) => this.pickFolder(folder, cx))
          : div().text_size(12).text_color(t.muted).child("Where the canvas's agents work: a folder in a git repository when runs use worktrees.")),
      ...(this.f.base ? [this.baseField(t)] : []),
    ];
  }
}
