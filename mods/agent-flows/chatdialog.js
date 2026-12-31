// The chat dialog: an agent's real terminal, a node's or the pilot's, in a Herdr dialog centered on the window under a
// header this mod draws. A click beside the dialog or the header's close button closes it; the agent keeps running,
// except an ended agent's session that its chat opened again: the runner ends it again once the dialog is closed and
// it rests. Herdr closes the dialog when the terminal ends. Esc goes to the terminal, as Claude Code uses it. When an
// ended agent's session file or worktree is gone, the dialog shows why in place of the terminal.

import { div } from "gpui-kit";
import { InputState, h_flex, v_flex } from "gpui-base";
import { closeOverlay, openOverlay, panes, run as command, setShared, terminals, window as appWindow } from "herdr";
import { runtimeOf } from "./runtimes.js";
import { chatClosed, chatKey, chatOpened, endedWords } from "./chat.js";
import { agentIcon, button, field, iconButton, oneLine } from "./ui.js";
import { dialogClosed } from "./dialogs.js";
import { TextFields } from "./textstate.js";
import { MOD, sharedKey } from "./modname.js";

/**
 * What a chat dialog asks the canvas to do: `{canvas, action, at}`, with action "pilot-settings" (open the pilot's
 * settings), "continue" (`run`, `node`, `text`: continue the run at that node) or "reopen" (`run`, `node`: make the
 * run's worktree again, then open the node's chat).
 */
export const CHAT_ASK = sharedKey("chat.ask");
const HEAD_H = 52;

/** The words and color key for an agent's status, as Herdr reports it. */
const STATUS = {
  working: { text: "◐ working", ink: "working" },
  blocked: { text: "● needs you", ink: "blocked" },
  idle: { text: "Idle", ink: "muted" },
  done: { text: "Done", ink: "muted" },
};

/**
 * Opens the chat dialog of the terminal `spec.terminal`: `{terminal, title, sub, runtime, pilot, canvas}`, and for a
 * run's agent `{run, number, node, worktree, branch, where, ended}`, where `ended` is when the runner ended it (0 when
 * not known) and is set only for a session opened again. A terminal that has a pane is parked first, so that it shows
 * in one place; one that is starting gets up to 5 seconds to run. With `spec.gone` ("session" or "worktree") and no
 * terminal, the dialog says why the session cannot open. `still` says whether the dialog is still wanted: once it is
 * false, no dialog opens and the answer is null.
 */
export async function openChat(spec, cx, still = () => true) {
  if (!still()) return null;
  if (spec.gone) return openOverlay({ kind: "dialog", width: 640, height: 0.5, mod: MOD, props: { chat: spec } });
  const address = spec.terminal;
  if (!address) return null;
  for (let waited = 0; waited < 5000 && still() && !(terminals() ?? []).some((t) => t.address === address && t.state === "live"); waited += 250) await cx.sleep(250);
  if (!still()) return null;
  if ((panes() ?? []).some((p) => p.terminal === address)) {
    command("terminal.park", { terminal: address });
    await cx.sleep(300);
    if (!still()) return null;
  }
  const overlay = openOverlay({
    kind: "dialog",
    width: 0.8,
    height: 0.8,
    layout: {
      id: "af-chat",
      type: "column",
      children: [
        { id: "af-chat-head", type: "block", size: { px: HEAD_H }, content: { mod: MOD, props: { chat: spec } } },
        { id: "af-chat-term", type: "block", size: { weight: 1 }, content: { terminal: address } },
      ],
    },
  });
  chatOpened(overlay, address, keyOf(spec));
  return overlay;
}

/** The node a chat dialog is for, as a chatKey; "" for a pilot. */
const keyOf = (spec) => (spec.run && spec.node ? chatKey({ id: spec.run }, spec.node) : "");

/**
 * The chat dialog's header: the agent's icon, name, what it works on and its status, the pilot's gear, and close. For
 * an ended agent whose session or worktree is gone, the whole dialog: the header, then why, and what to do.
 */
export class ChatHead {
  constructor(spec, overlay) {
    this.spec = spec;
    this.overlay = overlay;
    this.note = null;
    this.noteHint = `New instructions for the ${spec.title}`;
    this.fields = new TextFields(this);
  }

  /**
   * Records the terminal this dialog shows, so the runner does not end it, also after a reload of the mod. Herdr draws
   * the header again when terminals() changes, which carries the agent's status.
   */
  init(_cx) {
    if (this.spec.terminal) chatOpened(this.overlay, this.spec.terminal, keyOf(this.spec));
    if (this.spec.gone === "session") {
      this.fields.add("note", () => InputState.new({ placeholder: this.noteHint }), { change: (_text, cx) => cx.notify(), submit: () => this.continueRun() });
    }
  }

  /**
   * Herdr calls this when the dialog goes: the runner may end its terminal again, and the canvas tab hears that the
   * dialog closed, once, and for the pilot's chat which terminal it showed until now. The pilot's gear opens the
   * pilot's settings next.
   */
  release() {
    chatClosed(this.overlay);
    this.fields.release();
    if (this.closed) return;
    this.closed = true;
    dialogClosed(this.spec.canvas, this.next, this.spec.pilot ? { pilot: this.spec.terminal, visible: appWindow()?.visible === true } : null);
  }

  close() {
    if (this.overlay) closeOverlay(this.overlay);
  }

  /** Asks the canvas to do `action` for this chat's run and node, then closes the dialog. */
  ask(action, extra = {}) {
    setShared(CHAT_ASK, { canvas: this.spec.canvas ?? "", action, run: this.spec.run ?? null, node: this.spec.node ?? null, ...extra, at: Date.now() });
    this.close();
  }

  /** The new instructions, or "" when there is no field for them or Herdr released it. */
  noteText() { return (this.note && this.fields.read("note")?.trim()) ?? ""; }

  continueRun() {
    const text = this.noteText();
    if (text) this.ask("continue", { text });
  }

  /** The status in the header: Herdr's for a running agent; for an ended agent's session that rests, when it ended. */
  status(term) {
    const s = this.spec;
    const st = STATUS[term?.status] ?? null;
    if (s.gone) return { text: endedWords(s.ended, Date.now(), false), ink: "muted" };
    if (s.ended != null && (!st || st.ink === "muted")) return { text: endedWords(s.ended), ink: "muted" };
    return st;
  }

  head(t) {
    const s = this.spec;
    const term = s.terminal ? (terminals() ?? []).find((x) => x.address === s.terminal) : null;
    const st = this.status(term);
    const row = h_flex().id("chat-head").w_full().h(HEAD_H).flex_none().pl(16).pr(10).gap(10).items_center().bg(t.popover ?? t.background).border_b(1).border_color(t.border)
      .text_color(t.foreground)
      .child(agentIcon(t, s.runtime, 18))
      .child(div().flex_none().text_size(14).font_weight(600).child(s.title))
      .child(div().min_w(0).flex_shrink(1).text_size(12.5).text_color(t.muted).whitespace_nowrap().overflow_hidden().text_ellipsis()
        .child(oneLine(s.sub ?? runtimeOf(s.runtime || "claude")?.name ?? "")))
      .when(Boolean(st), (x) => x.child(div().flex_none().text_size(12).text_color(t[st.ink] ?? t.muted).child(st.text)))
      .child(div().flex_1());
    if (s.pilot) {
      row.child(iconButton("chat-pilot-gear", "gear", "The pilot's settings", () => {
        this.next = true;
        setShared(CHAT_ASK, { canvas: s.canvas ?? "", action: "pilot-settings", at: Date.now() });
        this.close();
      }));
    }
    const tip = s.gone ? "Close" : s.ended != null ? "Close; the agent ends again once it rests" : "Close; the agent keeps running";
    return row.child(iconButton("chat-close", "close", tip, () => this.close()));
  }

  /**
   * Why an ended agent's chat cannot open, and what to do: continue the run, or make its worktree again. The text and
   * the note scroll; the buttons below them stay in view.
   */
  gone(t) {
    const s = this.spec;
    const p = (text) => div().text_size(13.5).line_height(1.5).text_color(t.muted).flex_none().child(text);
    const title = (text) => div().text_size(15).font_weight(600).flex_none().child(text);
    const body = v_flex().id("chat-gone").flex_1().min_h(0).px(24).pt(20).gap(10).overflow_y_scroll();
    const row = h_flex().id("chat-gone-actions").flex_none().px(24).pt(16).pb(20).gap(8);
    if (s.gone === "session") {
      body.child(title(`${s.title}'s session is gone`))
        .child(p("Claude Code deletes a session some days after its last change (cleanupPeriodDays in its settings, 30 by default), so this chat cannot open again."))
        .child(p(`The run's ${s.branch ? `branch ${s.branch}, its ` : ""}briefs and reports are still there. Give the ${s.title} new instructions to start a new agent with a new brief.`))
        .child(field("chat-gone-note", this.note, { height: 36, hint: this.fields.last("note") || this.noteHint }).flex_none());
      row.child(button("chat-gone-continue", `Continue at ${s.title}`, () => this.continueRun(), { solid: true, disabled: !this.noteText() }));
    } else if (s.where === "folder") {
      body.child(title(`Run #${s.number}'s folder is gone`))
        .child(p(`${s.worktree} is not there, and the session opens only in its own folder.`));
    } else {
      body.child(title(`Run #${s.number}'s worktree is gone`))
        .child(p(`${s.worktree} is not there, and the session opens only in its own folder.`))
        .child(p(`Make the worktree again from the branch ${s.branch}, then the session opens.`));
      row.child(button("chat-gone-reopen", "Make the worktree again and open", () => this.ask("reopen"), { solid: true }));
    }
    return [body, row.child(button("chat-gone-close", "Close", () => this.close()))];
  }

  render(t) {
    if (!this.spec.gone) return this.head(t);
    return v_flex().id("chat-dialog").size_full().bg(t.background).text_color(t.foreground).child(this.head(t)).children(this.gone(t));
  }
}
