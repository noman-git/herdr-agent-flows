// The question when a write of the canvas file finds that another tab or program changed or deleted the file: nothing
// is written then. The dialog lists the edits of this tab and those of the file, each beside the choice that discards
// it. Cancel keeps both, with Undo and the run deletes that wait. Reload file opens the file as it is now. Replace file,
// or Save as new file when there is no file, saves over the version that the dialog showed and over no later one: Save
// then checks the file, the runs and their worktrees again. The pilot settings go in the file at once, so they have no
// Replace file: Cancel and Reload file both open their form again with the values that were not saved.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { runsNamed } from "./deleteflow.js";
import { editsBetween } from "./diff.js";
import { readText } from "./files.js";
import { fileProblem, parse } from "./flow.js";
import { button } from "./ui.js";

/** The width of the dialog, and the width of the canvas under which its 2 lists go one under the other. */
const WIDE = 640, STACK = 560;

/** What the canvas says about pilot settings that did not go in the file. */
export const UNSAVED = "The pilot settings were not saved";

const counted = (n, what) => `${n || "No"} ${what} edit${n === 1 ? "" : "s"}`;

export class FileConflict {
  constructor(editor) {
    this.editor = editor;
    /**
     * The open question, or null: `{text, theirs, write, pilot, busy}`. `text` is the file's text that the person saw,
     * null for a deleted file; `theirs` the edits in it; `write` whether this tab's canvas may go in its place; `pilot`
     * the pilot settings that were not saved, else null; `busy` while Reload file reads the file.
     */
    this.open = null;
    this.memo = null;
  }

  /**
   * Asks what to do with the file that now has `text`, null when it is gone. Throws when that text is no canvas: then
   * there is no choice, and the edits and the runs stay.
   */
  ask(text, pilot = null) {
    const e = this.editor, why = text === null ? "" : fileProblem(text);
    if (why) throw new Error(e.brokenWords(why, pilot ? UNSAVED : undefined));
    e.closePopups();
    const theirs = text === null || e.broken ? [] : editsBetween(parse(e.saved).flow, parse(text).flow, e.presets);
    this.open = { text, theirs, write: !pilot && !e.broken, pilot, busy: false };
    e.focusCanvas();
  }

  /** The edits of this tab that are not in the file it read. */
  get mine() {
    const e = this.editor, flow = e.history.now;
    if (this.memo?.flow !== flow || this.memo.saved !== e.saved) this.memo = { flow, saved: e.saved, list: e.dirty ? editsBetween(parse(e.saved).flow, flow, e.presets) : [] };
    return this.memo.list;
  }

  /** Cancel: nothing changes. */
  no() {
    const ask = this.open;
    if (!ask) return;
    this.open = null;
    if (ask.pilot) this.editor.openPilotSettings(ask.pilot);
    else this.editor.say("Not saved. Your edits and the file stay as they are.");
  }

  /** Reload file: opens the file as it is now, without this tab's edits, its Undo history and the deletes that wait. */
  async reload(cx) {
    const ask = this.open, e = this.editor;
    if (!ask || ask.busy || ask.text === null) return;
    ask.busy = true;
    cx?.notify?.();
    try {
      const text = await readText(e.path);
      if (this.open !== ask) return;
      this.open = null;
      if (text === null) return this.ask(null, ask.pilot);
      const why = fileProblem(text);
      if (why) throw new Error(e.brokenWords(why));
      e.show({ slug: e.slug, source: "yours" }, text);
      e.say("Opened the canvas file as it is now.");
      await e.pilot.reloaded();
    } catch (err) {
      if (this.open === ask) this.open = null;
      e.say(err.message, true);
    }
    if (ask.pilot) e.openPilotSettings(ask.pilot);
  }

  /** Replace file, or Save as new file: a Save over the version of the file that the dialog showed. */
  async replace(cx) {
    const ask = this.open;
    if (!ask || ask.busy || !ask.write) return;
    this.open = null;
    await this.editor.saveAndSay(cx, { text: ask.text });
  }

  /** The dialog in the middle of the canvas tab. */
  dialog(t) {
    const ask = this.open, e = this.editor, gone = ask.text === null, file = `${e.slug}.json`;
    const stop = (_e, cx) => cx.stop_propagation();
    const act = (run) => (_e, cx) => {
      e.focusCanvas();
      cx.spawn(async (cx) => { await run(cx); cx.notify(); });
    };
    const stack = e.size.width < STACK;
    const cancel = button("conflict-cancel", "Cancel  esc", act(() => this.no()), { solid: true });
    const words = (text) => div().text_size(12.5).text_color(t.muted).child(text);
    const part = (id, head, list, loss, btn) => v_flex().id(id).flex_1().min_w(0).p(12).gap(8).rounded(8).border(1).border_color(t.border).bg(t.background)
      .child(div().text_size(12.5).font_weight(600).child(head))
      .when(list.length > 0, (x) => x.child(v_flex().id(`${id}-list`).max_h(stack ? 90 : 150).overflow_y_scroll().children(list.map((s) => div().flex_none().text_size(12).child(s)))))
      .child(div().flex_1())
      .child(div().text_size(12).text_color(t.muted).child(loss))
      .when(Boolean(btn), (x) => x.child(h_flex().child(btn)));

    const mine = this.mine, theirs = ask.theirs, runs = e.deletes.waitingRuns();
    const also = runs.length ? ` It also deletes ${runsNamed(runs)}.` : "";
    const stay = !runs.length ? "" : runs.length === 1 ? ` Run #${runs[0].number} stays.` : ` R${runsNamed(runs.map((r) => ({ ...r, files: [] }))).slice(1)} stay.`;
    const reload = button("conflict-reload", ask.busy ? "Reading the file…" : "Reload file", act((cx) => this.reload(cx)), { disabled: ask.busy });
    const parts = [];
    if (gone) {
      const create = ask.write ? button("conflict-create", "Save as new file", act((cx) => this.replace(cx)), { danger: true }) : null;
      parts.push(part("conflict-mine", counted(mine.length, "unsaved") + " in this tab", mine, create ? `Save as new file makes ${file} again with this tab's canvas.${also}` : "Cancel keeps this tab as it is.", create));
    } else {
      parts.push(part("conflict-mine", counted(mine.length, "unsaved") + " in this tab", mine, `Reload file discards ${mine.length ? "these edits and " : ""}the Undo history.${ask.pilot ? " Then it opens the settings form." : ""}${stay}`, reload));
      const head = e.broken ? "The file can be read again" : theirs.length ? `${counted(theirs.length, "newer")} in the file` : "The file has the same canvas in another format";
      const replace = ask.write ? button("conflict-replace", "Replace file", act((cx) => this.replace(cx)), { danger: true, disabled: ask.busy }) : null;
      const loss = ask.pilot ? "Cancel keeps this tab as it is and opens the settings form. The file keeps its version." : replace ? `Replace file discards ${theirs.length ? "these edits" : "that version"}.${also}` : "This tab opened no canvas, so it cannot replace the file.";
      parts.push(part("conflict-theirs", head, theirs, loss, ask.pilot ? cancel : replace));
    }
    const title = `${gone ? "The canvas was deleted." : "The canvas file changed."} ${ask.pilot ? `${UNSAVED}.` : "Nothing was saved."}`;
    const text = gone ? `There is no ${file} now.${ask.write ? " An archived copy, if there is one, stays as it is." : ""}`
      : ask.pilot ? "Your new pilot settings stay in the settings form with both choices. Save them there again."
        : `Another tab or program wrote ${file} after this tab read it. Choose which edits to lose.`;
    return div().id("file-conflict").absolute().inset_0().bg("#00000066").on_mouse_down("left", stop).on_mouse_down("right", stop).on_mouse_down("middle", stop).on_scroll_wheel(stop)
      .child(v_flex().size_full().px(12).items_center().justify_center()
        .child(v_flex().w(WIDE).max_w_full().p(20).gap(14).rounded(10).bg(t.popover ?? t.background).border(1).border_color(t.border).shadow_lg()
          .child(div().font_weight(600).text_size(15).child(title))
          .child(words(text))
          .child((stack ? v_flex() : h_flex().items_stretch()).gap(12).children(parts))
          .when(!ask.pilot || gone, (x) => x.child(h_flex().justify_end().child(cancel)))));
  }
}
