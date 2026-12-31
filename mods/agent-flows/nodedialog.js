// The node dialog: one node of a run, in a Herdr dialog centered on the window like the settings dialog. An Approval
// shows the plan it holds as Markdown, with a box for changes, Chat, Send changes and Approve. After the approval it
// shows the text you approved, which the run keeps, with the round and the time; when a new round comes, that text has
// its own tab. Approve closes the dialog once the run has the approval; when the plan changed since the dialog drew it,
// the dialog stays open with the new text and says so. An agent shows its round, what it got and what it reported, with
// Chat, and One more loop and Stop when its loop is at its limit. An agent that rests with no report, because you closed
// its reply card or its background work runs, also shows its last message, a reply field and Ask for the report. Escape
// or its close button closes it; it is modal, so a click beside it does not. The dialog is its own view: what you
// click goes to the canvas tab as a shared value (NODE_ACT), and the canvas tab hands it to the runner.

import { div } from "gpui-kit";
import { InputState, TextView, h_flex, v_flex } from "gpui-base";
import { closeOverlay, notify, openOverlay, setShared, shared, theme } from "herdr";
import { wireType, wiresFrom } from "./flow.js";
import { readText } from "./files.js";
import { ACTIVE, approvedAt, asText, heldStamp, keptText, loopAtLimit, readHeld, replyClosed, reportAsk, stateOf, upgradeRun, upstreamAgent } from "./run.js";
import { runtimeOf } from "./runtimes.js";
import { titleOf } from "./templates.js";
import { openAgentChat } from "./pane.js";
import { agentIcon, button, field, iconButton, label, oneLine, pill } from "./ui.js";
import { dialogClosed } from "./dialogs.js";
import { TextFields } from "./textstate.js";
import { MOD, sharedKey } from "./modname.js";

/** The shared key the node dialog writes for the canvas tab: `{canvas, act: {action, run, node, text}, at}`. */
export const NODE_ACT = sharedKey("node.act");

/** The shared key the canvas tab answers an Approve on: `{at, error, changed}`, with the `at` of the click. */
export const NODE_DID = sharedKey("node.did");

/** How often the dialog reads the run and the plan, also while it waits for the answer to Approve, and how long that wait is. */
const HINTS = { note: "Changes for the plan, if any", reply: "Reply to the agent" };
const POLL_MS = 1000, ANSWER_POLL_MS = 150, ANSWER_MS = 15000;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A time as "Dec 28, 17:14", with the year when it is not this one. */
export function dateOf(ms, now = Date.now()) {
  const d = new Date(ms), year = d.getFullYear();
  return `${MONTHS[d.getMonth()]} ${d.getDate()}${year === new Date(now).getFullYear() ? "" : ` ${year}`}, ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Why a plan file that is there gives no text (see readHeld). */
const NO_TEXT = {
  outside: "The path does not name a file in the run's worktree.",
  unreadable: "Herdr reads only text files of up to 1 MiB. The dialog tries again each second.",
};

const kb = (bytes) => `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** A value that is one HTTP or HTTPS address, with no space around it; null for all else, which never opens on a click. */
const webUrl = (value) => (typeof value === "string" && /^https?:\/\/\S+$/.test(value.trim()) ? value.trim() : null);

/** Opens the dialog of node `node` of run `run`: `{run, node, canvas, runsDir}`. */
export function openNodeDialog(spec) {
  openOverlay({ mod: MOD, props: { node: spec }, kind: "dialog", modal: true, width: 760, height: 0.8 });
}

const MARK = { request: "IN", gate: "OK", end: "PR" };

export class NodeDialog {
  constructor(spec, overlay) {
    this.spec = spec;
    this.overlay = overlay;
    /** The text states `note` and `reply` (see textstate.js). */
    this.fields = new TextFields(this);
    this.run = null;
    /** What the Approval's input is now (see readHeld), or null when the dialog needs no file. */
    this.content = null;
    /** The stamp of the round on the screen, and how much of its text an approval keeps (see keptText). */
    this.seen = null;
    this.kept = null;
    this.drawn = null;
    this.reads = 0;
    /** The tab you picked, "now" or "approved", when a new round came after an approval. */
    this.tab = "now";
    /** The time of an Approve with no answer yet, and why the last one did not count. */
    this.clicked = null;
    this.warn = "";
  }

  init(cx) {
    const change = (_text, cx) => cx.notify();
    this.fields.add("note", () => InputState.new({ placeholder: HINTS.note }), { change, submit: (_e, cx) => this.sendChanges(cx) });
    this.fields.add("reply", () => InputState.new({ placeholder: HINTS.reply }), { change, submit: (_e, cx) => this.sendReply(cx) });
    cx.spawn(async (cx) => {
      for (;;) {
        if (await this.load().catch(() => false)) cx.notify();
        await cx.sleep(POLL_MS);
      }
    });
  }

  /**
   * Reads the run's file, and the file an Approval holds while it waits, or after an approval whose text the run does
   * not have; true when the dialog must draw again. The run and the text change together, so Approve never sends the
   * stamp of a text that is not on the screen. A read that a newer one overtook counts for nothing.
   */
  async load() {
    const no = (this.reads += 1), answered = this.answer();
    const text = await readText(`${this.spec.runsDir}/${this.spec.run}.json`);
    if (!text) return answered;
    const run = upgradeRun(JSON.parse(text)), def = run.flow.nodes.find((d) => d.id === this.spec.node), n = run.nodes[def?.id];
    const reads = def?.kind === "gate" && n?.held && (n.state === "waiting" || (n.state === "done" && !n.approval));
    const content = reads ? await readHeld(run, def.id, readText) : null;
    if (no !== this.reads) return answered;
    this.run = run;
    this.content = content;
    const seen = content && heldStamp(n.round, n.held.value, content);
    if (seen !== this.seen) this.kept = content && keptText(run, content.text ?? asText(n.held.value));
    this.seen = seen;
    if (n?.state !== "waiting") this.warn = "";
    if (this.clicked && n?.state === "done") {
      this.clicked = null;
      closeOverlay(this.overlay);
    }
    const drawn = JSON.stringify([run.updated, run.status, this.seen]);
    const changed = answered || drawn !== this.drawn;
    this.drawn = drawn;
    return changed;
  }

  /** Takes the canvas tab's answer to Approve; true when there was one, or when none came in ANSWER_MS. */
  answer() {
    if (!this.clicked) return false;
    const did = shared(NODE_DID);
    if (did?.at !== this.clicked) {
      if (Date.now() - this.clicked < ANSWER_MS) return false;
      this.warn = "No answer from the canvas yet. Open its tab, then approve again.";
    } else if (did.error) {
      this.warn = did.error;
    } else {
      closeOverlay(this.overlay);
    }
    this.clicked = null;
    return true;
  }

  def() {
    return this.run?.flow.nodes.find((d) => d.id === this.spec.node) ?? null;
  }

  /** Sends what you clicked to the canvas tab, which hands it to the runner. */
  act(action, text = "", more = {}) {
    const at = Date.now();
    setShared(NODE_ACT, { canvas: this.spec.canvas, act: { action, run: this.spec.run, node: this.spec.node, text, ...more }, at });
    return at;
  }

  /** Approves the plan with stamp `seen`, the one on the screen, and stays open until the canvas tab answers. */
  approve(seen, cx) {
    if (this.clicked) return;
    this.warn = "";
    this.clicked = this.act("approve", "", { seen });
    cx.notify();
    cx.spawn(async (cx) => {
      while (this.clicked && !this.closed) {
        await cx.sleep(ANSWER_POLL_MS);
        if (await this.load().catch(() => false)) cx.notify();
      }
    });
  }

  /** The text of field `key`, or "" when Herdr released it: then nothing goes out. */
  typed(key) { return this.fields.read(key)?.trim() ?? ""; }

  /** The field `key`, or its last text or hint while Herdr has released it. */
  box(id, key, opts = {}) { return field(id, this[key], { ...opts, hint: this.fields.last(key) || HINTS[key] }); }

  sendChanges(cx) {
    const text = this.typed("note");
    if (!text) return;
    this.fields.set("note", "");
    this.warn = "";
    this.act("send", text);
    cx.notify();
  }

  /** Types your reply into the terminal of the agent, which then works again. */
  sendReply(cx) {
    const text = this.typed("reply");
    if (!text) return;
    this.fields.set("reply", "");
    this.act("tell", text);
    cx.notify();
  }

  /** Opens the chat of agent `id` of the run: this dialog closes, the chat dialog opens. */
  chat(id, cx) {
    const run = this.run, def = run?.flow.nodes.find((d) => d.id === id);
    if (!def) return;
    this.next = true;
    closeOverlay(this.overlay);
    cx.spawn(async (cx) => {
      try {
        await openAgentChat(run, id, this.spec.canvas, cx);
      } catch (e) {
        notify({ title: "Agent Flows", body: e.message, level: e.level ?? "error" });
      }
    });
  }

  /** Frees the note and the reply when the view goes, and tells the canvas tab that the dialog closed, once; Chat and Switch agent open another dialog next. */
  release() {
    this.fields.release();
    if (this.closed) return;
    this.closed = true;
    dialogClosed(this.spec.canvas, this.next);
  }

  render(t) {
    const run = this.run, def = this.def();
    const root = v_flex().id("node-dialog").size_full().bg(t.popover ?? t.background).text_color(t.foreground).rounded(16).overflow_hidden();
    if (!run || !def) return root.child(div().p(24).text_color(t.muted).child("Reading the run…"));
    const n = run.nodes[def.id] ?? {}, live = ACTIVE.includes(run.status);
    const left = def.kind === "gate" && n.state === "idle" ? n.cleared : null;
    const st = left ? { text: left.action === "send" ? "Changes sent" : "Run continued", ink: live ? "accent" : "muted" } : stateOf(def, n, run.status);
    const lead = def.kind === "agent" ? agentIcon(t, def.runtime, 22)
      : div().w(30).h(30).rounded(8).bg(t.hover).flex().items_center().justify_center().text_size(11).font_weight(700).text_color(t.blocked).child(MARK[def.kind] ?? "");
    root.child(h_flex().id("node-dialog-head").flex_none().px(20).py(14).gap(12).items_center().border_b(1).border_color(t.border)
      .child(lead)
      .child(v_flex().min_w(0).child(div().text_size(15).font_weight(600).child(titleOf(def)))
        .child(div().text_size(12).text_color(t.muted).whitespace_nowrap().overflow_hidden().text_ellipsis().child(oneLine(`Run #${run.number} · ${run.text}`))))
      .child(div().flex_none().text_size(12.5).text_color(t[st.ink] ?? t.muted).child(st.text))
      .child(div().flex_1())
      .child(iconButton("node-dialog-close", "close", "Close", () => closeOverlay(this.overlay))));
    const body = v_flex().id("node-dialog-body").flex_1().min_h(0).px(22).py(18).gap(12).overflow_y_scroll();
    // A stopped or done run waits for nobody: of its problems, only why a node failed still counts.
    if (n.problem && (live ? n.reply && n.state === "needs" : n.state === "failed")) body.child(div().p(10).rounded(8).border(1).border_color(t.border).text_size(12.5).text_color(t.foreground).child(n.problem));
    else if (n.problem && live) body.child(div().p(10).rounded(8).border(1).border_color(t.blocked).text_size(12.5).text_color(t.blocked).child(n.problem));
    const foot = [];
    if (def.kind === "gate") this.gate(t, run, def, n, body, foot, live);
    if (def.kind === "agent") this.agent(t, run, def, n, body, foot, live);
    if (def.kind === "request") body.child(div().text_size(13.5).child(run.text));
    if (def.kind === "end") {
      const pr = Object.values(n.inputs ?? {}).find((i) => i?.type === "pr" || webUrl(i?.value));
      if (pr) body.children(this.plain(t, "node-pr", pr.type, pr.value));
      else body.child(div().text_size(13).text_color(t.muted).child(st.text || "Nothing has reached it yet."));
    }
    root.child(body);
    if (foot.length) root.child(h_flex().id("node-dialog-foot").flex_none().px(20).py(14).gap(8).items_center().justify_end().border_t(1).border_color(t.border).children(foot));
    return root;
  }

  /**
   * An Approval: the round that waits, the text you approved, or where the last round went. When there is an approval
   * and a newer round, each has a tab. The box for changes and Approve are there only for a round that waits now.
   */
  gate(t, run, def, n, body, foot, live) {
    const agent = upstreamAgent(run, def.id), who = agent ? `The ${titleOf(run.flow.nodes.find((d) => d.id === agent))}` : "";
    const waits = n.state === "waiting", left = n.state === "idle" ? n.cleared : null, over = run.status === "stopped" ? "stopped" : "ended";
    const two = Boolean(n.approval) && (waits || Boolean(left));
    const old = n.approval && (!two || this.tab === "approved");
    if (two) {
      const now = left ? (left.action === "send" ? "changes sent" : "run continued") : live ? "waits for you" : over;
      const tab = (id, text) => pill(`node-tab-${id}`, text, (id === "approved") === Boolean(old), (_e, cx) => { this.tab = id; cx.notify(); }, { small: true });
      body.child(h_flex().gap(6).flex_wrap().child(tab("now", `Round ${left?.round ?? n.round} · ${now}`)).child(tab("approved", `Round ${n.approval.round} · approved`)));
    }
    if (old) this.approved(t, run, def, n.approval, body);
    else if (waits) this.waiting(t, run, def, n, who, over, body, live);
    else if (n.state === "done") this.unsaved(t, run, def, n, body);
    else if (left) this.left(t, run, def, left, over, body, live);
    else body.child(div().text_size(13).text_color(t.muted).child(`Nothing has reached it yet.${who && live ? ` ${who} sends ${this.what(run, def)}.` : ""}`));
    const chat = agent ? button("node-chat", "Chat", (_e, cx) => this.chat(agent, cx)) : null;
    if (!live || !waits || old) {
      if (chat) foot.push(chat);
      return;
    }
    const { seen } = this, row = h_flex().gap(8).justify_end();
    if (chat) row.child(chat);
    row.child(button("node-send", "Send changes", (_e, cx) => this.sendChanges(cx), { disabled: !this.typed("note") }));
    row.child(button("node-approve", "Approve", (_e, cx) => this.approve(seen, cx), { solid: true, disabled: Boolean(this.clicked) }));
    foot.push(v_flex().w_full().gap(10)
      .when(Boolean(this.warn), (x) => x.child(div().id("node-warn").text_size(12.5).text_color(t.blocked).child(this.warn)))
      .child(this.box("node-note", "note", { height: 40 })).child(row));
  }

  /** What the agent before the Approval sends, by its wire: "the plan", else the wire's name in quotes. */
  what(run, def) {
    const w = run.flow.wires.find((x) => x.to === def.id && !x.loop);
    return w && wireType(run.flow, w) !== "plan" ? `"${w.name}"` : "the plan";
  }

  /** A box with a line and, under it, a note on what the dialog shows; `alert` gives it the color of a problem. */
  strip(t, head, sub = "", alert = false) {
    return v_flex().flex_none().p(10).gap(3).rounded(8).border(1).border_color(alert ? t.blocked : t.border)
      .child(div().text_size(12.5).font_weight(500).child(head))
      .when(Boolean(sub), (x) => x.child(div().text_size(12).text_color(t.muted).child(sub)));
  }

  /** The text of a file as Markdown that you can select. */
  text(id, text) {
    return text.trim() ? div().text_size(13.5).child(TextView.markdown(id, text).selectable(true)) : div().text_size(13).text_color(theme().muted).child("The file is empty.");
  }

  /** The approval the run keeps: the text as it was, with the round and the time. */
  approved(t, run, def, a, body) {
    const id = `node-approved-${run.id}-${def.id}`, file = typeof a.text === "string";
    body.child(this.strip(t, `You approved round ${a.round} · ${dateOf(a.at)}`,
      a.size ? `The run keeps the first ${kb(a.kept)} of the ${kb(a.size)} you approved.${file ? ` File: ${a.value}` : ""}`
        : file ? `This is the text you approved, saved with the run. File: ${a.value}`
          : a.missing ? `The plan file ${a.reason ? "could not be read" : "was missing"} when you approved: ${a.value}` : ""));
    if (file) body.child(this.text(id, a.text));
    else if (!a.missing) body.children(this.plain(t, id, a.type, a.value));
  }

  /** The round that waits, or that waited when the run stopped. */
  waiting(t, run, def, n, who, over, body, live) {
    const c = this.content ?? {}, file = typeof c.text === "string", plan = file || c.missing;
    if (!live) body.child(this.strip(t, `The run ${over} before you approved round ${n.round || 1}.`));
    if (!n.held) return;
    const name = n.held?.type && n.held.type !== "plan" ? n.held.name : "plan";
    body.child(label([`${who ? `${who}'s` : "The"} ${name}`, `round ${n.round || 1}`, file ? n.held.value : ""].filter(Boolean).join(" · ")));
    const { kept, size } = this.kept ?? {};
    if (live && kept < size) body.child(this.strip(t, `This text has ${kb(size)}. When you approve it, the run keeps the first ${kb(kept)}.`));
    if (c.missing) body.child(this.strip(t, `The plan file ${c.reason ? "cannot be read" : "is missing"}: ${n.held.value}`, NO_TEXT[c.reason] ?? "The dialog looks for it again each second.", true));
    else if (file) body.child(this.text(`node-plan-${run.id}-${def.id}`, c.text));
    else body.children(this.plain(t, `node-plan-${run.id}-${def.id}`, n.held?.type, n.held?.value ?? ""));
  }

  /** An approval from before runs kept the text: the file as it is now, which may be another text. */
  unsaved(t, run, def, n, body) {
    const c = this.content ?? {}, at = approvedAt(run, def.id), file = typeof c.text === "string";
    const head = [n.round ? `You approved round ${n.round}` : "You approved it", at ? dateOf(at) : ""].filter(Boolean).join(" · ");
    body.child(this.strip(t, head, file ? "This file may differ from the plan you approved." : c.missing ? `The plan file ${c.reason ? "cannot be read" : "is missing"} now: ${n.held.value}` : "", file || Boolean(c.missing)));
    if (file) body.child(this.text(`node-plan-${run.id}-${def.id}`, c.text));
    else if (!c.missing && n.held) body.children(this.plain(t, `node-plan-${run.id}-${def.id}`, n.held.type, n.held.value ?? ""));
  }

  /** A round that no longer waits: you sent changes, or the run continued at the agent before the Approval. */
  left(t, run, def, left, over, body, live) {
    const to = `the ${titleOf(run.flow.nodes.find((d) => d.id === left.agent) ?? {})}`, next = `The next ${this.what(run, def).replace(/^the /, "")} comes here as round ${left.round + 1}.`;
    const sub = left.action === "send" ? `${to[0].toUpperCase()}${to.slice(1)} has them.` : `Round ${left.round} no longer waits for you.`;
    body.child(this.strip(t, left.action === "send" ? `You sent changes for round ${left.round} · ${dateOf(left.at)}` : `The run continued at ${to} · ${dateOf(left.at)}`,
      live ? `${sub} ${next}` : `The run ${over} before the next round came.`));
  }

  agent(t, run, def, n, body, foot, live) {
    const r = runtimeOf(def.runtime || "claude");
    body.child(div().text_size(12.5).text_color(t.muted).child([r?.name, def.model || "default model", def.effort, n.round ? `round ${n.round}` : "", run.branch].filter(Boolean).join(" · ")));
    const closed = live && replyClosed(n), rests = closed || (live && n.state === "working" && Boolean(n.bg));
    if (rests) this.resting(run, def, n, body, closed);
    const outputs = Object.entries(n.outputs ?? {});
    const inputs = Object.entries(n.inputs ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== "");
    if (outputs.length) {
      const types = Object.fromEntries(wiresFrom(run.flow, def.id).map((w) => [w.name, wireType(run.flow, w)]));
      body.child(label(`Report${n.round ? ` of round ${n.round}` : ""}`));
      for (const [port, value] of outputs) body.child(this.value(t, `out-${port}`, port, types[port], value));
    }
    if (inputs.length) {
      body.child(label(`What round ${n.round || 1} got`));
      for (const [port, value] of inputs) body.child(this.value(t, `in-${port}`, run.flow.wires.find((w) => w.id === port)?.name ?? port, value?.type, value?.value ?? value));
    }
    if (!outputs.length && !inputs.length) body.child(div().text_size(13).text_color(t.muted).child(n.round ? "No report yet." : "It has not started yet."));
    if (run.worktree) body.child(div().text_size(12).text_color(t.muted).child(`Branch ${run.branch || "none"} · ${run.worktree}`));
    if (live && loopAtLimit(run, def.id)) {
      foot.push(button("node-stop", "Stop", (_e, cx) => { this.act("stop"); closeOverlay(this.overlay); cx.notify(); }, { danger: true }));
      foot.push(button("node-more", "One more loop", (_e, cx) => { this.act("more"); closeOverlay(this.overlay); cx.notify(); }, { solid: true }));
    }
    foot.push(button("node-switch", "Switch agent", (_e, cx) => { this.next = true; this.act("open-switch"); closeOverlay(this.overlay); cx.notify(); }));
    if (rests) foot.push(button("node-report", "Ask for the report", (_e, cx) => { this.act("tell", reportAsk(run, def.id)); cx.notify(); }));
    if (n.round || n.terminal) foot.push(button("node-chat", "Chat", (_e, cx) => this.chat(def.id, cx), { solid: !(live && loopAtLimit(run, def.id)) }));
  }

  /** What an agent that rests with no report shows: its last message or its background work, and a field for your reply. */
  resting(run, def, n, body, closed) {
    if (closed) {
      body.child(label("Last message · you closed its card"));
      body.child(div().text_size(13).child(n.reply.text ? TextView.markdown(`node-reply-${run.id}-${def.id}`, String(n.reply.text)).selectable(true) : "It gave no message."));
    } else {
      body.child(label("In the background"));
      body.child(div().text_size(13).child(`${n.bg.count} task${n.bg.count === 1 ? "" : "s"} still run${n.bg.count === 1 ? "s" : ""}${n.bg.label ? `: ${n.bg.label}` : ""}`));
    }
    body.child(h_flex().w_full().gap(8).items_center()
      .child(div().flex_1().min_w(0).child(this.box("node-reply", "reply")))
      .child(button("node-reply-send", "Send", (_e, cx) => this.sendReply(cx), { disabled: !this.typed("reply") })));
  }

  /** One input or output: a web address as a link, changes as a numbered list, other text as Markdown. */
  value(t, id, port, type, value) {
    const row = v_flex().gap(4).child(div().text_size(11.5).text_color(t.dim ?? t.muted).child(`${port}${type ? ` · ${type}` : ""}`));
    return row.children(this.plain(t, `node-${id}`, type, value, 4000));
  }

  /** The elements that show a value: a web address as a link, changes as a numbered list, other text as Markdown, cut at `max`. */
  plain(t, id, type, value, max = Infinity) {
    if (Array.isArray(value)) return value.map((v, i) => div().text_size(13).child(`${i + 1}. ${typeof v === "string" ? v : JSON.stringify(v)}`));
    const url = webUrl(value);
    if (url) return [this.link(t, id, url)];
    return [div().text_size(13).child(TextView.markdown(id, asText(value).slice(0, max)).selectable(true))];
  }

  link(t, id, url) {
    return div().id(id).text_size(13).text_color(t.accent).cursor_pointer().child(url).on_click((_e, cx) => cx.open_url(url));
  }
}
