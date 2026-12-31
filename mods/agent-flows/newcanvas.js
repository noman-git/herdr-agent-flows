// The New canvas dialog: the canvas's name, the folder where its agents work, and what it starts from. Create writes
// the canvas file and opens its tab in the space. The + menu and the palette open it as an Agent Flows overlay. A
// folder that is not in a git repository gets a warning under the folder row, with the git repositories below it. The
// title, an error and the buttons stay in view at each window height; the content between them scrolls.

import { div } from "gpui-kit";
import { InputState, h_flex, v_flex } from "gpui-base";
import { closeOverlay, exec, home, panes, run as command, spaces } from "herdr";
import { pickFolderAt } from "./folderpick.js";
import { listCanvases } from "./canvases.js";
import { blank } from "./editing.js";
import { isDir, listDir, readText, writeOver } from "./files.js";
import { parse, serialize } from "./flow.js";
import { canvasNameProblem, freeSlug, recentFolders, slugOf, spaceDir } from "./library.js";
import { gitPlace } from "./runner.js";
import { button, field, gitWarning, label, pill } from "./ui.js";
import { MOD } from "./modname.js";
import { TextFields } from "./textstate.js";

/** How long the dialog waits after the folder box changes before it checks the folder. */
export const FOLDER_WAIT_MS = 400;
const NAME_HINT = "Canvas name";
const NOT_READY = "The Name and Folder boxes were not ready. Try again.";
const FOLDER_HINT = "~/code/acme-api";

const expand = (p) => (p === "~" ? home() : p.startsWith("~/") ? `${home()}${p.slice(1)}` : p);
const short = (p) => {
  const h = home();
  return h && p && (p === h || p.startsWith(`${h}/`)) ? `~${p.slice(h.length)}` : p;
};

export class NewCanvas {
  constructor({ dir, examples, overlay, space }) {
    Object.assign(this, { dir, examples, overlay, spaceId: space ?? null });
    /** The text states `name` and `folder` (see textstate.js). */
    this.fields = new TextFields(this);
    this.fields.add("name", () => InputState.new({ placeholder: NAME_HINT }));
    this.fields.add("folder", () => InputState.new({ placeholder: FOLDER_HINT }), { change: (_text, cx) => { this.lookFolder(cx, FOLDER_WAIT_MS); cx.notify(); } });
    /** gitPlace's answer for the folder checked last, `{folder, place}`, and the number of the newest check. */
    this.place = null;
    this.folderSeq = 0;
    this.from = "";
    this.templates = [];
    this.canvases = [];
    this.error = "";
    this.shownDir = "";
    this.filled = "";
    this.loaded = false;
    this.fill();
  }

  /**
   * Puts the space's folder in the folder box while the person has not changed it: the space's folder, else its first
   * terminal's folder, moved up to its git root. Spaces and panes can come in after the dialog opens, so load and
   * render call this again.
   */
  fill(dir = spaceDir(this.space, panes(), home())) {
    if (!dir || dir === this.shownDir) return;
    const now = this.typedFolder();
    if (now && now !== this.filled) return;
    this.shownDir = dir;
    this.filled = short(dir);
    this.fields.set("folder", this.filled);
  }

  /** Frees the dialog's text states, when its view goes. */
  release() {
    this.fields.release();
  }

  /** The folder in the box, or the last one that was in it when Herdr released the box. */
  typedFolder() { return this.fields.last("folder").trim(); }

  get space() {
    const all = (spaces() ?? []).filter((s) => !s.machine);
    return all.find((s) => s.id === this.spaceId) ?? all.find((s) => s.active) ?? null;
  }

  /** Fills the folder box and loads the canvases and the examples; Create is on once it ends, also after a failure. */
  async load() {
    try {
      const dir = spaceDir(this.space, panes(), home());
      if (dir) {
        const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: dir, timeout: 5000 }).catch(() => null);
        this.fill(r?.code === 0 && r.stdout.trim() ? r.stdout.trim() : dir);
      }
      await this.check(this.typedFolder(), ++this.folderSeq);
      this.canvases = await listCanvases(this.dir).catch(() => []);
      const out = [];
      for (const file of (await listDir(this.examples)).filter((n) => n.endsWith(".json")).sort()) {
        const { flow } = parse((await readText(`${this.examples}/${file}`)) ?? "");
        if (flow) out.push({ slug: file.slice(0, -5), name: flow.name, flow });
      }
      this.templates = out;
    } finally {
      this.loaded = true;
    }
  }

  /** Checks `folder` with gitPlace for the warning, unless a newer check (`seq`) started. */
  async check(folder, seq) {
    const place = folder ? await gitPlace(folder).catch(() => null) : null;
    if (seq === this.folderSeq) this.place = { folder, place };
  }

  /** Checks the folder in the box after `wait` ms: after a typed change, Choose…, a Recent folder or a repository pill. */
  lookFolder(cx, wait) {
    const seq = ++this.folderSeq;
    cx.spawn(async (cx) => {
      if (wait) await cx.sleep(wait);
      if (seq !== this.folderSeq) return;
      await this.check(this.typedFolder(), seq);
      cx.notify();
    });
  }

  /** Puts `folder` in the box and checks it. */
  setFolder(folder, cx) {
    this.fields.set("folder", folder);
    this.lookFolder(cx, 0);
    cx.notify();
  }

  /** Whether the folder in the box was checked and is not in a git repository. */
  notGit() {
    const p = this.place;
    return Boolean(p && p.folder === this.typedFolder() && p.place && !p.place.root);
  }

  async create() {
    const space = this.space;
    if (!space) throw new Error("No space shows. Open a space first.");
    if (this.fields.dead().length) throw new Error(NOT_READY);
    const name = this.name.value().trim();
    const problem = canvasNameProblem(name, space);
    if (problem) throw new Error(problem);
    const folder = expand(this.typedFolder());
    if (!folder) throw new Error("Choose the folder where its agents work.");
    if (!(await isDir(folder))) throw new Error(`There is no folder ${short(folder)}.`);
    const from = this.templates.find((x) => x.slug === this.from)?.flow ?? blank(name);
    const text = serialize({ ...from, name, folder, space: { name: space.name, id: space.id } });
    const taken = this.canvases.map((c) => c.slug);
    const base = slugOf(name);
    let slug = freeSlug(base, taken);
    while (!(await writeOver(`${this.dir}/${slug}.json`, text, null)).wrote) {
      taken.push(slug);
      slug = freeSlug(base, taken);
    }
    command("tab.new", { space: space.id, name, mod: MOD, props: { canvas: slug } });
    closeOverlay(this.overlay);
  }

  render(t, cx) {
    const space = this.space;
    const body = v_flex().id("new-canvas-body").flex_1().min_h(0).gap(12).overflow_y_scroll();
    // flex_none keeps each row at its own height: without it, a short body makes the Name field lower before it scrolls.
    const add = (el) => body.child(el.flex_none());
    add(label("Name"));
    add(field("new-canvas-name", this.name, { height: 34, hint: this.fields.last("name") || NAME_HINT }));
    add(label("Folder: where its agents and sessions work"));
    add(h_flex().gap(8).items_center()
      .child(div().flex_1().min_w(0).child(field("new-canvas-folder", this.folder, { height: 34, hint: this.fields.last("folder") || FOLDER_HINT })))
      .child(button("new-canvas-choose", "Choose…", (_e, cx) => cx.spawn(async (cx) => {
        const start = expand(this.typedFolder()) || this.shownDir || home();
        const dir = await pickFolderAt(start, "Where the canvas's agents work");
        if (dir) this.setFolder(short(dir), cx);
        if (dir && !this.fields.last("name").trim()) this.fields.set("name", dir.split("/").filter(Boolean).pop() ?? "");
        cx.notify();
      }))));
    if (this.notGit()) add(gitWarning(t, "new-canvas-git", this.typedFolder(), this.place.place, (folder, cx) => this.setFolder(folder, cx)));
    if (!this.shownDir) this.fill();
    const recent = recentFolders(this.shownDir || space?.folder || "", this.canvases);
    if (recent.length) {
      add(h_flex().gap(6).flex_wrap().items_center().child(div().text_size(12).text_color(t.muted).child("Recent"))
        .children(recent.map((f, i) => pill(`new-canvas-recent-${i}`, short(f), expand(this.typedFolder()) === f, (_e, cx) => this.setFolder(short(f), cx)))));
    }
    add(label("Start from"));
    add(h_flex().gap(6).flex_wrap()
      .child(pill("new-canvas-blank", "Blank", !this.from, (_e, cx) => { this.from = ""; cx.notify(); }))
      .children(this.templates.map((x) => pill(`new-canvas-from-${x.slug}`, x.name, this.from === x.slug, (_e, cx) => { this.from = x.slug; cx.notify(); }, { note: "example" }))));
    add(div().text_size(12).text_color(t.muted).child("The space's folder is picked first: its own, else the git repository of its first terminal. A git repository lets each run work in its own worktree."));
    const foot = v_flex().id("new-canvas-foot").flex_none().gap(12);
    if (this.error) foot.child(div().id("new-canvas-error").text_size(12.5).text_color(t.blocked).child(this.error));
    foot.child(h_flex().justify_end().gap(8)
      .child(button("new-canvas-cancel", "Cancel", () => closeOverlay(this.overlay)))
      .child(button("new-canvas-create", "Create canvas", (_e, cx) => cx.spawn(async (cx) => {
        this.error = "";
        await this.create().catch((e) => { this.error = e.message; });
        cx.notify();
      }), { solid: true, disabled: !this.loaded || this.fields.dead().length > 0 })));
    return v_flex().id("new-canvas").size_full().p(22).gap(12).bg(t.popover ?? t.background).text_color(t.foreground)
      .child(div().id("new-canvas-title").flex_none().font_weight(600).text_size(16).child(`New canvas in ${space?.name ?? "this space"}`))
      .child(body).child(foot);
  }
}
