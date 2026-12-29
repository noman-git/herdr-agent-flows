// The Processes section under a run's row in the Agent Flows tab: the run's total memory and marks, the tree of each
// node's terminal, what the run left behind, Stop chat on each chat terminal that no dialog shows, also while the run
// works, and End processes for a done or stopped run. Both ask first.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { button, tint } from "./ui.js";
import { isLinux } from "./platform.js";
import { ageText, shortCommand, sizeText } from "./procs.js";

/** A process at or over this memory shows in the blocked color. */
export const HEAVY_BYTES = 2 * 1073741824;

/** Whether End processes shows for a run: only for a done or stopped one. */
export const endable = (entry) => entry.status === "done" || entry.status === "stopped";

/** How many processes End processes ends for a run, and their memory. */
export function endCount(entry) {
  const list = [...entry.groups.flatMap((g) => g.procs), ...entry.orphans];
  return { count: list.length, bytes: list.reduce((n, p) => n + (p.mem ?? p.rss), 0) };
}

const some = (n, word) => `${n} ${word}${n === 1 ? "" : word.endsWith("s") ? "es" : "s"}`;

/** What End processes ends, in words: "3 processes", and the terminals whose process is not found, "1 terminal". */
function endWords(entry) {
  const { count } = endCount(entry), bare = entry.groups.filter((g) => !g.procs.length).length;
  return [count || !bare ? some(count, "process") : "", bare ? some(bare, "terminal") : ""].filter(Boolean).join(" and ");
}

/** The question of Stop chat for the chat terminal `g` of `entry`. */
export function stopChatAsk(entry, g) {
  const bytes = g.procs.reduce((n, p) => n + (p.mem ?? p.rss), 0);
  const what = g.procs.length ? `, ${some(g.procs.length, "process")}, ${sizeText(bytes)}` : "";
  const own = entry.groups.some((x) => x.node === g.node && x.kind === "own");
  return `End this chat${what}? ${own ? `The ${g.title}'s own terminal and run #${entry.number} go on.` : `Run #${entry.number} stays as it is.`}`;
}

function row(t, p, now) {
  const bytes = p.mem ?? p.rss, heavy = bytes >= HEAVY_BYTES;
  return h_flex().h(26).gap(12).items_center().text_size(12.5)
    .child(div().w(58).flex_none().text_right().text_size(11.5).text_color(t.muted).child(String(p.pid)))
    .child(div().flex_1().min_w(0).pl(p.depth * 16).whitespace_nowrap().overflow_hidden().text_ellipsis().text_color(t.foreground)
      .child(`${p.depth ? "└ " : ""}${shortCommand(p.command)}${p.cwd ? `  in ${p.cwd}` : ""}`))
    .child(div().w(64).flex_none().text_right().font_weight(heavy ? 600 : 400).text_color(heavy ? t.blocked : t.foreground).child(sizeText(bytes)))
    .child(div().w(52).flex_none().text_right().text_color(t.muted).child(ageText(now - p.start)));
}

function groupHead(t, title, kind, action = null) {
  return h_flex().min_h(action ? 28 : 24).mt(6).gap(8).items_center().text_size(12)
    .child(div().font_weight(600).text_color(t.foreground).child(title))
    .child(div().text_color(t.muted).child(kind))
    .when(Boolean(action), (x) => x.child(div().flex_1()).child(action));
}

/** A question in the section, with Cancel and the button that does it. */
function askBox(t, text, cancel, yes) {
  return v_flex().mt(8).px(12).py(8).gap(8).rounded(8).bg(tint(t.blocked, "1f"))
    .child(div().min_w(0).text_size(12.5).text_color(t.foreground).child(text))
    .child(h_flex().gap(8).justify_end().child(cancel).child(yes));
}

function mark(t, text) {
  return div().flex_none().h(20).px(8).rounded(10).border(1).border_color(t.border).text_size(11).flex().items_center()
    .text_color(text === "terminal gone" ? t.blocked : t.muted).child(text);
}

/**
 * The section for one run's `entry` from readProcesses. `confirming` shows the ask before End processes, `ending` while
 * it works. `onEnd` asks, `onConfirm` ends, `onCancel` drops the ask; each gets `(event, cx)`. `chat` is the same for
 * Stop chat: `{asking, ending}`, the address of the chat terminal it asks about or ends, and `onStop`, `onConfirm` and
 * `onCancel`, each with `(group, cx)`.
 */
export function processSection(t, entry, { now = Date.now(), confirming = false, ending = false, onEnd, onConfirm, onCancel, chat = null } = {}) {
  const head = h_flex().min_h(30).py(2).gap(8).items_center().flex_wrap()
    .child(div().text_size(12).font_weight(600).text_color(t.muted).child("Processes"))
    .child(div().text_size(12).font_weight(600).text_color(t.foreground).child(sizeText(entry.total)));
  for (const m of entry.marks) head.child(mark(t, m));
  head.child(div().flex_1());
  if (onEnd && endable(entry) && !confirming) head.child(button(`procs-end-${entry.id}`, ending ? "Ending…" : "End processes", onEnd, { small: true, danger: true, disabled: ending }));
  const box = v_flex().id(`procs-${entry.id}`).ml(38).mr(12).mb(8).px(14).pt(6).pb(10).rounded(10).border(1).border_color(t.border).bg(t.surface ?? t.background)
    .child(head)
    .child(h_flex().h(20).gap(12).items_center().text_size(11).text_color(t.muted).border_b(1).border_color(t.border)
      .child(div().w(58).text_right().child("pid")).child(div().flex_1().child("command"))
      .child(div().w(64).text_right().child("memory")).child(div().w(52).text_right().child("age")));
  for (const g of entry.groups) {
    const asks = Boolean(chat) && g.parked && chat.asking === g.address, ends = Boolean(chat) && chat.ending === g.address;
    const stop = chat && g.parked && !asks ? button(`procs-chat-${g.address}`, ends ? "Stopping…" : "Stop chat", (_e, cx) => chat.onStop(g, cx), { small: true, danger: true, disabled: ends }) : null;
    box.child(groupHead(t, g.title, g.kind !== "chat" ? "own terminal" : g.parked ? "chat, no dialog open" : "chat", stop));
    for (const p of g.procs) box.child(row(t, p, now));
    if (!g.procs.length) box.child(div().h(26).pl(70).text_size(12.5).text_color(t.muted).child(`Terminal ${g.address}, its process is not found`));
    if (asks) {
      box.child(askBox(t, stopChatAsk(entry, g),
        button(`procs-chat-no-${g.address}`, "Cancel", (_e, cx) => chat.onCancel(g, cx), { small: true }),
        button(`procs-chat-yes-${g.address}`, "Stop chat", (_e, cx) => chat.onConfirm(g, cx), { small: true, alert: true })));
    }
  }
  if (entry.orphans.length) {
    box.child(groupHead(t, "Left behind", isLinux() ? "parent ended, folder in the run's worktree" : "ppid 1, folder in the run's worktree"));
    for (const p of entry.orphans) box.child(row(t, p, now));
  }
  if (confirming) {
    const { count, bytes } = endCount(entry), what = endWords(entry);
    box.child(askBox(t, `End ${what} of run #${entry.number}${count ? `, ${sizeText(bytes)}` : ""}? Each process gets SIGTERM, then SIGKILL after 2 s.`,
      button(`procs-cancel-${entry.id}`, "Cancel", onCancel, { small: true }),
      button(`procs-yes-${entry.id}`, `End ${what}`, onConfirm, { small: true, alert: true })));
  }
  return box;
}
