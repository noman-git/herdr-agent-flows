// Delete workflow, from the menu of a workflow's title. A workflow with runs asks first, and its runs go with it: the
// dialog lists them with their states, and a second question names each worktree with uncommitted changes. The yes takes
// the workflow off the canvas as one edit and keeps the runs it was for beside that edit, so Undo and Redo take both.
// Save checks the runs and worktrees again, asks again when they changed, writes the canvas, and only then deletes the
// runs, one at a time. The checks only read (worktreeState in runner.js).

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { home } from "herdr";
import { removeNodes } from "./editing.js";
import { tildeOf } from "./fields.js";
import { workflowsOf } from "./flow.js";
import { ACTIVE } from "./run.js";
import { CHANGED_SHOWN, worktreeState } from "./runner.js";
import { titleOf } from "./templates.js";
import { button, oneLine } from "./ui.js";

/** How long the delete waits for the runner to read the saved runs: this many looks, this many ms apart. */
const LOAD = { tries: 50, ms: 200 };
/** How many worktrees are checked at the same time. */
const LOOKS = 4;
const STATES = { running: ["◐ running", "working"], needs: ["● needs you", "blocked"], done: ["✓ done", "done"], stopped: ["■ stopped", "muted"] };

const plural = (n, one, many = `${one}s`) => (n === 1 ? one : many);
const listed = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
/** `runs` `{number, files}` in words: "runs #12 and #14 (with uncommitted changes)". */
export const runsNamed = (runs) => `${plural(runs.length, "run")} ${listed(runs.map((r) => `#${r.number}${r.files.length ? " (with uncommitted changes)" : ""}`))}`;
const requestOf = (run) => run.request ?? run.flow.nodes.find((n) => n.kind === "request")?.id ?? null;

/** Each run of `runs` with its worktreeState: `{run, tree, there, changed}`. */
async function look(runs) {
  const out = [];
  for (let i = 0; i < runs.length; i += LOOKS) {
    out.push(...await Promise.all(runs.slice(i, i + LOOKS).map(async (run) => ({ run, ...(await worktreeState(run)) }))));
  }
  return out;
}

/** What Save does with `runs`, in words, for the first question. */
export function runsWords(runs) {
  const one = runs.length === 1, trees = runs.filter((r) => r.where !== "folder");
  const own = !trees.length ? "" : trees.length === runs.length ? (one ? " with its worktree and local branch" : " with their worktrees and local branches")
    : `, with the ${plural(trees.length, "worktree")} and local ${plural(trees.length, "branch", "branches")} of ${listed(trees.map((r) => `#${r.number}`))}`;
  const active = runs.filter((r) => ACTIVE.includes(r.status)).length;
  const stops = !active ? "" : one ? ", and stops it first" : `, and stops the ${plural(active, "run")} that ${active === 1 ? "is" : "are"} not done`;
  return [
    `It has ${runs.length} ${plural(runs.length, "run")}. Save deletes ${one ? "it" : "them"}${own}${stops}.`,
    !trees.length ? "" : trees.length === 1 ? "Its remote branch and pull request stay." : "Their remote branches and pull requests stay.",
    `An Undo before Save keeps ${one ? "it" : "them"}.`,
  ].filter(Boolean).join(" ");
}

/**
 * Deletes `runs`, `[{run, force}]`, one at a time through `route` (see main.js). Returns the sentences to show after
 * it: which runs are deleted, then for each other run its number and why. `failed` has the numbers of those.
 */
export async function deleteRuns(route, runs) {
  const gone = [], notes = [], failed = [];
  for (const { run, force } of runs) {
    try {
      await route({ action: "delete", run: run.id, force });
      gone.push(`#${run.number}`);
    } catch (err) {
      const why = String(err?.message ?? err);
      failed.push(run.number);
      notes.push(why.startsWith(`Run #${run.number} `) ? why : `Run #${run.number} is not deleted: ${why}`);
    }
  }
  return { words: [gone.length ? `Deleted ${plural(gone.length, "run")} ${gone.join(", ")}.` : "", ...notes].filter(Boolean), failed };
}

/** Delete workflow for one canvas: its question while one is open, and the deletes that wait for Save. */
export class WorkflowDelete {
  constructor(editor) {
    this.editor = editor;
    /**
     * The open question: `{request, title, stage, busy, runs, found, dirty, entry}`. `stage` is "load" while the
     * runner still reads the runs, "runs" for the first question and "dirty" for the second; `busy` while it checks the
     * worktrees. `entry` is the delete that Save asks about again, null for a new one, and `over` the file version that
     * this Save replaces.
     */
    this.open = null;
    /** The deletes whose runs go now, or whose runs did not all go. */
    this.held = new Set();
    /** How many runs the last Save could not delete. */
    this.unsent = 0;
  }

  /**
   * The deletes in the canvas's edits that wait for Save: `{request, title, runs, sent}`. `runs` has each run you said
   * yes to, by id: `{number, active, files}`, with the files of its worktree you said yes to.
   */
  get pending() { return this.editor.history.deletes.filter((d) => !d.sent); }

  /**
   * The Request ids that no new node may take: a new Request with the id of a deleted one would have its runs. An id is
   * free again once Save deleted all runs of it.
   */
  get reserved() { return new Set([...this.pending, ...this.held].map((d) => d.request)); }

  /** Every run of the canvas that started from Request `request`, newest first, also those that its box does not show. */
  runsOf(request) { return this.editor.canvasRuns().filter((r) => requestOf(r) === request); }

  /** The run as the runner has it now; the one given when it is gone. */
  now(run) { return this.editor.index.items.get(run.id)?.run ?? run; }

  /** Waits until the runner has read the saved runs, then reads them; false once `wanted()` is. */
  async loaded(cx, wanted = () => true) {
    const e = this.editor;
    for (let i = 0; !e.runsLoaded(); i += 1) {
      if (i >= LOAD.tries || !cx?.sleep) throw new Error("the runs are not read yet. Try again in a moment.");
      await cx.sleep(LOAD.ms);
      if (!wanted()) return false;
    }
    e.prepare();
    return true;
  }

  /**
   * Delete workflow in the title's menu: takes the workflow away at once when it has no runs, else opens the first
   * question. Refuses one that shares a node with another workflow, which check() reports as a problem.
   */
  async start(request, cx) {
    const e = this.editor, w = e.workflowAt(request);
    if (!w || e.locked) return;
    const others = workflowsOf(e.history.now).filter((x) => x.request !== request);
    const shared = w.nodes.find((id) => others.some((x) => x.nodes.includes(id)));
    if (shared) {
      const node = e.history.now.nodes.find((n) => n.id === shared);
      e.flash = `"${w.title}" is not deleted: its node "${titleOf(node)}" is also in "${others.find((x) => x.nodes.includes(shared)).title}". Remove the wire that joins them first.`;
      return;
    }
    const ask = this.open = { request, title: w.title, stage: "load", busy: false, runs: [], found: [], dirty: [], entry: null };
    try {
      if (!(await this.loaded(cx, () => this.open === ask)) || this.open !== ask) return;
      ask.runs = this.runsOf(request);
      if (ask.runs.length) ask.stage = "runs";
      else {
        this.open = null;
        this.remove(request, new Map());
      }
    } catch (err) {
      this.fail(ask, err);
    }
  }

  /** Ends question `ask` after an error, with nothing deleted. */
  fail(ask, err) {
    if (this.open !== ask) return;
    this.open = null;
    this.editor.say(ask.entry ? `Not saved: ${err.message}` : `"${ask.title}" is not deleted: ${err.message}`, true);
  }

  /** The runs of `found` with a changed file you did not say yes to, by the yeses in `runs`. */
  risky(found, runs) { return found.filter((x) => x.changed.some((f) => !runs?.get(x.run.id)?.files.includes(f))); }

  /**
   * The yes of the open question. The first one checks the worktrees, and asks the second question when one has
   * changes; the last one takes the workflow away, or saves again when Save asked.
   */
  async yes(cx) {
    const ask = this.open;
    if (!ask || ask.busy || ask.stage === "load") return;
    if (ask.stage === "runs") {
      ask.busy = true;
      cx?.notify?.();
      try {
        this.editor.prepare();
        const found = await look(ask.runs.map((r) => this.now(r)));
        if (this.open !== ask) return;
        Object.assign(ask, { busy: false, found, dirty: this.risky(found, ask.entry?.runs) });
      } catch (err) {
        return this.fail(ask, err);
      }
      if (ask.dirty.length) {
        ask.stage = "dirty";
        return;
      }
    }
    this.open = null;
    const runs = new Map(ask.found.map(({ run, changed }) => [run.id, { number: run.number, active: ACTIVE.includes(run.status), files: changed }]));
    if (!ask.entry) return this.remove(ask.request, runs);
    ask.entry.runs = new Map([...ask.entry.runs, ...runs]);
    await this.editor.saveAndSay(cx, ask.over);
  }

  /** The no of the open question: nothing changes. */
  no() {
    const ask = this.open;
    this.open = null;
    if (ask?.entry) this.editor.flash = `Not saved. Undo brings "${ask.title}" back with its runs.`;
  }

  /** Takes the workflow of `request` off the canvas in one edit, and keeps the yes for its `runs` with that edit. */
  remove(request, runs) {
    const e = this.editor, w = e.workflowAt(request);
    if (!w) return;
    if (e.locked) {
      e.flash = `"${w.title}" is not deleted: the pilot's work is open on the canvas.`;
      return;
    }
    e.edit(removeNodes(e.history.now, w.nodes), [...this.pending, { request, title: w.title, runs, sent: false }]);
    e.frameSel = null;
    e.selectNodes([]);
    e.flash = "";
  }

  /**
   * The check before Save writes the canvas: `{entries, runs}`, the deletes that wait and what to delete, each `{entry,
   * run, force}`. Null when it asked again instead: for a run that you did not say yes to, or that works again, or for a
   * changed file that you did not say yes to. `over` is the file version that this Save replaces (see save() in
   * editor.js): the yes saves over the same one.
   */
  async recheck(cx, over = null) {
    try {
      return await this.check(this.pending, cx, over);
    } catch (err) {
      throw new Error(`Not saved: ${err.message}`);
    }
  }

  /** recheck() for the deletes `entries`. */
  async check(entries, cx, over = null) {
    const out = [];
    if (entries.length) await this.loaded(cx);
    for (const entry of entries) {
      const runs = this.runsOf(entry.request);
      const ask = { request: entry.request, title: entry.title, busy: false, runs, found: [], dirty: [], entry, over };
      if (runs.some((r) => !entry.runs.has(r.id) || (ACTIVE.includes(r.status) && !entry.runs.get(r.id).active))) {
        this.open = { ...ask, stage: "runs" };
        return null;
      }
      const found = await look(runs), dirty = this.risky(found, entry.runs);
      if (dirty.length) {
        this.open = { ...ask, stage: "dirty", found, dirty };
        return null;
      }
      out.push(...found.map(({ run, changed }) => ({ entry, run, force: changed.length > 0 })));
    }
    return { entries, runs: out };
  }

  /**
   * What Save deletes now that the canvas is written, of what recheck() gave: the runs of each delete that an Undo did
   * not take back meanwhile. Each delete goes once: it does not wait for Save any more.
   */
  take({ entries, runs }) {
    this.unsent = 0;
    const waits = new Set(this.pending.filter((d) => entries.includes(d)));
    for (const d of waits) {
      d.sent = true;
      if (runs.some((x) => x.entry === d)) this.held.add(d);
    }
    return runs.filter((x) => waits.has(x.entry));
  }

  /** Deletes the runs that take() gave, and returns what happened in sentences. A Request id with a run left stays taken. */
  async send(runs) {
    const { words, failed } = await deleteRuns((x) => this.editor.act(x), runs);
    this.unsent = failed.length;
    for (const entry of new Set(runs.map((x) => x.entry))) {
      if (!runs.some((x) => x.entry === entry && failed.includes(x.run.number))) this.held.delete(entry);
    }
    return words;
  }

  /** The runs of the deletes that wait for Save, by number. */
  waitingRuns() { return this.pending.flatMap((d) => [...d.runs.values()]).sort((a, b) => a.number - b.number); }

  /** A line for each delete that waits: "Save deletes runs #12 and #14 (with uncommitted changes) of "Login fixes". Undo keeps them." */
  lines() {
    return this.pending.filter((d) => d.runs.size).map((d) => {
      const runs = [...d.runs.values()];
      return `Save deletes ${runsNamed(runs)} of "${d.title}". Undo keeps ${runs.length === 1 ? "it" : "them"}.`;
    });
  }

  /** The open question as a dialog in the middle of the canvas tab. */
  dialog(t) {
    const ask = this.open, stop = (_e, cx) => cx.stop_propagation();
    const act = (run) => (_e, cx) => {
      this.editor.focusCanvas();
      cx.spawn(async (cx) => { await run(cx); cx.notify(); });
    };
    const again = Boolean(ask.entry), dirty = ask.stage === "dirty";
    const { title, body, text } = ask.stage === "load" ? { title: `Delete the workflow "${ask.title}"?`, body: null, text: "Reading its runs…" } : dirty ? this.dirtyPart(t, ask) : this.runsPart(t, ask);
    const yes = ask.busy ? "Checking the worktrees…" : dirty ? "Delete with the changes" : "Delete it and its runs";
    return div().id("workflow-delete").absolute().inset_0().bg("#00000066").on_mouse_down("left", stop).on_mouse_down("right", stop).on_mouse_down("middle", stop).on_scroll_wheel(stop)
      .child(v_flex().size_full().items_center().justify_center()
        .child(v_flex().w(440).max_w_full().p(20).gap(14).rounded(10).bg(t.popover ?? t.background).border(1).border_color(t.border).shadow_lg()
          .child(div().font_weight(600).text_size(15).child(title))
          .when(Boolean(body), (x) => x.child(body))
          .child(div().text_size(12.5).text_color(t.muted).child(text))
          .child(h_flex().justify_end().gap(8)
            .child(button("workflow-keep", again ? "Do not save" : "Keep it", act(() => this.no())))
            .when(ask.stage !== "load", (x) => x.child(button("workflow-delete-yes", yes, act((cx) => this.yes(cx)), { danger: true, disabled: ask.busy }))))));
  }

  /** The first question: each run with its number, its request and its state now. */
  runsPart(t, ask) {
    const runs = ask.runs.map((r) => this.now(r));
    const body = v_flex().id("workflow-runs").max_h(220).overflow_y_scroll().px(10).py(6).rounded(8).border(1).border_color(t.border)
      .children(runs.map((r) => {
        const [word, tone] = STATES[r.status] ?? [r.status, "muted"];
        return h_flex().h(22).flex_none().gap(8).items_center().text_size(12.5)
          .child(div().w(38).flex_none().font_weight(600).child(`#${r.number}`))
          .child(div().flex_1().min_w(0).text_color(t.muted).whitespace_nowrap().overflow_hidden().text_ellipsis().child(oneLine(r.text)))
          .child(div().flex_none().text_color(t[tone] ?? t.muted).whitespace_nowrap().child(word));
      }));
    const again = ask.entry ? "Its runs changed after you deleted it. " : "";
    return { title: ask.entry ? `Delete the runs of "${ask.title}"?` : `Delete the workflow "${ask.title}"?`, body, text: `${again}${runsWords(runs)}` };
  }

  /** The second question: each worktree with uncommitted changes, and its files. */
  dirtyPart(t, ask) {
    const list = ask.dirty, one = list.length === 1, files = one ? list[0].changed.length : 0;
    const line = (text, ink = t.foreground) => div().text_size(12).text_color(ink).child(text);
    const body = v_flex().id("workflow-dirty").max_h(260).overflow_y_scroll().px(10).py(8).gap(10).rounded(8).border(1).border_color(t.border)
      .children(list.map(({ run, tree, changed }) => v_flex().flex_none().gap(2)
        .child(line(one ? tildeOf(tree, home()) : `#${run.number} · ${tildeOf(tree, home())}`, t.muted))
        .children(changed.slice(0, CHANGED_SHOWN).map((f) => line(f)))
        .children(changed.length > CHANGED_SHOWN ? [line(`and ${changed.length - CHANGED_SHOWN} more`, t.muted)] : [])));
    return {
      title: one ? `Run #${list[0].run.number} has uncommitted changes` : `Runs ${listed(list.map((x) => `#${x.run.number}`))} have uncommitted changes`,
      body,
      text: one ? `Save deletes this worktree with its ${files} changed ${plural(files, "file")}. ${files === 1 ? "It" : "They"} cannot come back.` : "Save deletes these worktrees with their changed files. The files cannot come back.",
    };
  }
}
