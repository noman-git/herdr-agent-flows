// The pilot in the editor. The pilot is a Claude Code session that the chat dialog shows (see session.js and
// chatdialog.js); the person types to it there. Each second the view reads the pilot's status file. A new turn there, from a
// request typed in the pilot's terminal or sent by Agent Flows, makes the view follow it: a draft shows on the canvas
// with a mark on each change, and the canvas is read only until Keep or Discard. Keep writes the merged workflow and
// the new nodes to save; Discard deletes the draft. A request for work, not for a change, comes back as sends: each part
// with where it goes, a run's node or a new run, shown as cards under the canvas; the person can move each one to
// another place, from a dropdown of the places by name, then Send. Several canvas drafts come back as a table with a
// tick for each, Open draft to see one on the canvas, and Make to write the ticked ones and open their tabs.

import { div, image } from "gpui-kit";
import * as base from "gpui-base";
import { InputState, Scrollbar, h_flex, v_flex, v_virtual_list } from "gpui-base";
import { panes, run as command, shared } from "herdr";
import { readText, remove, writeIf, writeOver } from "./files.js";
import { canvasTabs, findSpace, freeSlug, runSpace, slugOf } from "./library.js";
import { openCanvas } from "./canvases.js";
import { UNSAVED } from "./conflict.js";
import { deleteRuns } from "./deleteflow.js";
import { keepBase, readBase, removeDraft } from "./draftbase.js";
import { rebaseFlow } from "./rebase.js";
import { check, fileProblem, parse, serialize, workflowsOf } from "./flow.js";
import { SEND_MAX, parseStatus } from "./pilot.js";
import { changeTitle, diffFlows, mergeFlows, overlay, pinless, reasonFor } from "./diff.js";
import { presetOf } from "./editing.js";
import { titleOf } from "./templates.js";
import { DEFAULT_RUNTIME, adapterOf, effortsFor, permissionsOf, runtimeOf } from "./runtimes.js";
import { pilotRuntime } from "./session.js";
import { agentIcon, button, cutLines, hintText, icon, iconButton, label, linesOf, optionRows, partAnswered, partAnswers, partReading, partTabs, pill, rowsHeight, shownOptions, tint } from "./ui.js";
import { openChat } from "./chatdialog.js";
import { isNew, noteAnswer, seeAnswer, seeShown } from "./seen.js";
import { GONE, Queue, plain } from "./queue.js";
import { TextFields, drawInput, drawTextarea, ifLive, textIn } from "./textstate.js";
import { atRest, turnOf } from "./turn.js";
import { SendAttempt } from "./sending.js";
import { ACTIVE } from "./run.js";
import { dialogOf, entries, firstLine, toolWords } from "./sessionstate.js";
import { TRY_AGAIN, agentState, isStop, limitName, shortError, transcriptSignals } from "./agentstate.js";

/** At most one screen read in this time while the pilot stopped or retries, and while it only looks quiet. */
const READ_MS = 5000;
const QUIET_READ_MS = 30000;
/** While the pilot's question stays open, its screen is read again after this time, to see the part on it. */
const ASK_READ_MS = 2000;
/** How many screen reads look for a prompt after each change while the pilot rests, for a CLI that can show one then. */
export const REST_READS = 3;
/** After a click on one part of the pilot's question, the screen is read this long after it, then as often. */
const PART_READ_MS = 300;
/** How long those reads go on; after that the panel shows the part on the screen again. */
const PART_WAIT_MS = 5000;
/** How long the panel of a part just answered stays while Herdr's status is not blocked (measured in run 93: 0 ms). */
const PART_GRACE_MS = 1000;
/** A working pilot whose transcript has not changed for this long looks stuck. */
const STUCK_MS = 60000;
/** How long after a request starts a pilot at rest may still be about to begin it. */
const END_MS = 8000;
import { MAX_IMAGES, cleanImages, coverFit, imageRel, messageText, removeImage, saveClipboardImage } from "./pasteimage.js";
import { MOD, sharedKey } from "./modname.js";


const clock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

/** The widest the prompt box gets; in a narrower canvas it takes the canvas width less 12 pixels on each side. */
const BOX_MAX = 560;
/** The narrowest prompt box that boxRow lays out: its row still holds the agent icon, the chat icon and Queue. */
const BOX_MIN = 158;
/**
 * Whether the pilot's state `live` is a prompt that the panel above the input row shows: a question with options, or a
 * wait that the runtime's adapter read from the screen, which has a note and Chat only.
 */
const openPrompt = (live) => (live?.state === "asks" && live.questions?.length > 0) || (live?.state === "waits" && Array.isArray(live.questions));
/** The most lines the prompt box shows; a longer text scrolls. */
export const MAX_LINES = 8;

/** How long the pilot settings wait for a Save, a Keep or a Discard under way: this many looks, this many ms apart. */
const WRITE_WAIT = { tries: 100, ms: 100 };

/** An image's tile in the prompt box, and how long a held ⌘V counts as one paste. */
const TILE_W = 106, TILE_H = 64, HELD_MS = 1000;

/**
 * How the review bar lays itself out in a canvas `canvasWidth` wide so it never overflows or clips Keep and Discard.
 * Gives `maxW`, how many rows the bar takes (1 to 3), whether the main row splits into title and actions (`splitMain`),
 * whether the space note sits on its own row (`noteBelow`), whether the count of kept changes, and then the check's
 * result, are left out for lack of room (`hideKept`, `hideCheck`), and the `top` offset for the change list below it.
 */
export function reviewLayout(canvasWidth, { title = "", fresh = false, note = "", kept = "", check = "", keepLabel = "Keep  ⌘↵" } = {}) {
  const maxW = Math.max(240, (canvasWidth ?? 800) - 28);
  const GAP = 10, PAD = 28;
  const headW = 16 + GAP + Math.ceil(title.length * 6.8) + (fresh ? GAP + 36 + GAP + 170 : 0);
  const btn = (s) => Math.ceil(String(s).length * 6.8) + 30;
  const checkW = Math.ceil(check.length * 6.2) + GAP + btn(keepLabel) + GAP + btn("Discard  esc");
  const actionsW = (kept ? Math.ceil(kept.length * 6.2) + GAP : 0) + checkW;
  const noteW = note ? Math.ceil(note.length * 6.2) : 0;
  const mainW = PAD + headW + GAP + actionsW;
  const oneRow = mainW + (note ? GAP + noteW : 0);
  if (oneRow <= maxW) return { maxW, mainW: oneRow, rows: 1, splitMain: false, noteBelow: false, top: 70 };
  if (mainW <= maxW) return { maxW, mainW, rows: 2, splitMain: false, noteBelow: Boolean(note), top: 96 };
  return { maxW, mainW: maxW, rows: note ? 3 : 2, splitMain: true, hideKept: PAD + actionsW > maxW, hideCheck: PAD + checkW > maxW, noteBelow: Boolean(note), top: note ? 128 : 104 };
}

/** The buttons of the review bar's message line while the canvas has unsaved edits. */
const EDIT_BUTTONS = ["Undo edits", "Save edits"];

/**
 * The message line under the review bar's buttons, in a bar at most `maxW` wide whose first row is `mainW` wide: the
 * bar's width `w`, `below` when the buttons go under the text because both do not fit in a row, and `h`, how much
 * higher the line makes the bar. `actions` asks for the 2 buttons.
 */
export function messageLayout(maxW, mainW, text, actions = false) {
  const PAD = 28, GAP = 10, textW = Math.ceil(text.length * 6.6);
  const buttonsW = actions ? EDIT_BUTTONS.reduce((n, b) => n + GAP + buttonWidth(b, { small: true }), 0) : 0;
  const w = Math.min(maxW, Math.max(mainW, PAD + textW + buttonsW));
  const inner = w - PAD, fits = textW + buttonsW <= inner, below = actions && !fits && inner - buttonsW < 260;
  const lines = linesOf(text, 6.6, below || !actions ? inner : inner - buttonsW);
  const rows = lines * 18;
  return { w, below, h: 6 + 9 + (below ? rows + 6 + 26 : Math.max(rows, actions ? 26 : 0)) };
}

/** The most lines of the bar that the pilot's "Left out" note takes; its tooltip has all of it. */
const LEFT_LINES = 3;

/**
 * The lines of the review bar that say what a new canvas is, `items` as `{text, max}`, in a bar at most `maxW` wide
 * whose other rows are `mainW` wide: the bar's width `w`, how much higher they make the bar, `h`, and `texts`, each item's
 * text cut to its `max` lines.
 */
export function aboutLayout(maxW, mainW, items) {
  const PAD = 28, PX = 6.6;
  const w = Math.min(maxW, Math.max(mainW, ...items.map((x) => PAD + Math.ceil(x.text.length * PX))));
  const texts = items.map((x) => (x.max ? cutLines(x.text, PX, w - PAD, x.max).text : x.text));
  return { w, texts, h: 6 + 9 + texts.reduce((n, x) => n + 18 * linesOf(x, PX, w - PAD), 0) + 2 * (texts.length - 1) };
}

/** The narrowest the prompt box's text field gets, and the narrowest the state text gets on the input row. */
export const FIELD_MIN = 120, STATE_MIN = 100;

/** About how wide a button with `label` is: its text, its padding and its border, with some margin. */
export const buttonWidth = (label, { small = false } = {}) => Math.ceil(String(label).length * (small ? 7 : 7.8)) + (small ? 24 : 30);

/**
 * Which parts the prompt box's input row holds in a box `width` pixels wide, so that the text field keeps FIELD_MIN
 * and no button goes past the box's edge. `pad` is the box's own padding on each side. `state` says that the pilot's
 * state text shows, with Try again (`retry`) or Stop (`stop`); `chat` asks for the Chat button, else the chat icon;
 * `send` is the label of Send or Queue, or "". `full` is false while the box is one dim line, which has no gear and
 * no chat. The state text stays on the row only when it gets STATE_MIN there; else it and its button take the line
 * above the row. When the row is still too narrow, Chat becomes the chat icon, then the gear hides, then, in a padded
 * box, which has the question panel or the route cards, the chat icon hides too. Gives `above`,
 * `stateMax` (the state text's width on the row), `gear`, `chat` ("button", "icon" or ""), `field`, the text field's
 * least width, `width`, the field's width in the row with the parts on it, and `stack`. `stack` is true when the field cannot keep FIELD_MIN in the row even with no gear, with
 * Queue, the widest send label, and with the chat icon only in a box with no padding, where it never hides: then the
 * text goes over the row at every line count, and the row has no field.
 * `stack` depends on `width` and `pad` only, so that typing, the state and Send never switch the layout.
 */
export function boxRow(width, { pad = 0, full = true, state = false, retry = false, stop = false, chat = false, send = "", wide = false } = {}) {
  const inner = width - 2 - 2 * pad;
  const GAP = 8, ICON = 28;
  const base = 14 + 5 + 16 + GAP;
  const stack = inner - base - GAP - buttonWidth("Queue") - (pad ? 0 : GAP + ICON) < FIELD_MIN;
  const fieldMin = stack ? 0 : FIELD_MIN;
  const fixed = base + (send ? GAP + buttonWidth(send) : 0);
  let gear = full, look = full ? (chat ? "button" : "icon") : "";
  const parts = () => (gear ? GAP + ICON : 0) + (look === "button" ? GAP + buttonWidth("Chat", { small: true }) : look === "icon" ? GAP + ICON : 0);
  const extra = (retry ? GAP + buttonWidth("Try again", { small: true }) : 0) + (stop ? GAP + buttonWidth("Stop", { small: true }) : 0);
  const room = () => inner - fixed - parts() - fieldMin;
  let above = false, stateMax = 0;
  if (state || extra) {
    const left = room() - GAP - extra;
    if (!send && left >= STATE_MIN) stateMax = Math.min(left, wide ? 340 : 220);
    else above = true;
  }
  if (room() < 0 && look === "button") look = "icon";
  if (room() < 0 && gear) gear = false;
  if (room() < 0 && pad) look = "";
  const onRow = above ? 0 : (state ? GAP + stateMax : 0) + extra;
  return { above, stateMax, gear, chat: look, field: Math.max(0, Math.min(fieldMin, inner - fixed - parts())), width: Math.max(fieldMin, inner - fixed - parts() - onRow), stack };
}

const listed = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/**
 * What Keep deletes, in words, for the change list's footer: `items` are `{number, status, force, folder, request}`,
 * with `request` the Request's title. "Keep deletes runs #12 (running) and #14 (with uncommitted changes) of Request
 * "Login fixes", with their worktrees and local branches." and `rest`, "Their remote branches and pull requests
 * stay."; null for no item.
 */
export function deletesWords(items) {
  if (!items?.length) return null;
  const by = new Map();
  for (const d of items) by.set(d.request, [...(by.get(d.request) ?? []), d]);
  const state = (d) => [d.status === "running" ? "running" : d.status === "needs" ? "needs you" : "", d.force ? "with uncommitted changes" : ""].filter(Boolean).join(", ");
  const parts = [...by].map(([request, list]) => `${listed(list.map((d) => `#${d.number}${state(d) ? ` (${state(d)})` : ""}`))} of Request "${request}"`);
  const trees = items.filter((d) => !d.folder);
  const one = items.length === 1;
  const with_ = !trees.length ? "" : trees.length === items.length ? (one ? ", with its worktree and local branch" : ", with their worktrees and local branches") : `, with the worktree${trees.length === 1 ? "" : "s"} and local branch${trees.length === 1 ? "" : "es"} of ${listed(trees.map((d) => `#${d.number}`))}`;
  const text = `Keep deletes run${one ? "" : "s"} ${parts.join(", and ")}${with_}.`;
  const rest = !trees.length ? "" : trees.length === 1 ? "Its remote branch and pull request stay." : "Their remote branches and pull requests stay.";
  return { text, rest };
}

/**
 * The cards of the pilot's sends: how many lines of its text a card shows until Show all, about how wide a character of
 * that 12.5 px text is, and what a card takes beside its text on each side, its padding and its border.
 */
const CARD_LINES = 3, CARD_CHAR_W = 6.3, CARD_PAD = 11;
/** The height of a card's name and of the button that goes back to the pilot's pick, and the gaps in and between cards. */
const NAME_H = 30, RESTORE_H = 26, CARD_GAP = 5, CARDS_GAP = 6;
/** What Cancel and Send again take of their row, and the least that the note beside them gets. */
const AGAIN_W = 212, NOTE_MIN_W = 180;
const CARDS_TITLE = "The pilot's instructions: where each part goes";
/** The heights of a line of 12.5 px text and of 12 px text. */
const TEXT_H = 20, SMALL_H = 19;
/** The dropdown of a card's places: a row, the heading over the finished runs, its padding with its border, and the most it takes. */
const PLACE_H = 30, HEADING_H = 26, MENU_PAD = 14, MENU_MAX = 260, MENU_MIN_W = 240;

/** The rows of the dropdown for a card's places `options`: each place, and a heading over the finished runs after the first row. */
export function placeRows(options) {
  const at = options.findIndex((o, i) => i > 0 && o.done);
  const rows = options.map((o) => ({ key: o.key, h: PLACE_H, o }));
  return at < 0 ? rows : [...rows.slice(0, at), { key: "finished", h: HEADING_H }, ...rows.slice(at)];
}

/**
 * Where the dropdown goes in a canvas of `size` for a name at `at` ({x, y, w, h}): under it, over it when it only fits
 * there, else moved until it is inside the canvas. `rows` are the rows of placeRows.
 */
export function placeBox(at, rows, size) {
  const h = Math.min(rows.reduce((a, r) => a + r.h, MENU_PAD), MENU_MAX, size.height - 16);
  const w = Math.min(Math.max(at.w, MENU_MIN_W), size.width - 16);
  const under = at.y + at.h + 4, over = at.y - 4 - h;
  const y = under + h > size.height - 8 && over >= 8 ? over : under;
  return { x: Math.max(8, Math.min(at.x, size.width - w - 8)), y: Math.max(8, Math.min(y, size.height - h - 8)), w, h };
}

/** The first words of a send's text, to name it in a note. */
export const firstWords = (text) => {
  const words = String(text ?? "").replace(/\s+/g, " ").trim().split(" ");
  return `"${words.slice(0, 6).join(" ")}${words.length > 6 ? "…" : ""}"`;
};

/** How long a send to a run's node counts as recent, for the repeat warning on a card of another turn. */
export const RECENT_MS = 60000;

/** The entries of a `recent` list that are run node sends from the last RECENT_MS. */
const recentOf = (list, now = Date.now()) => (Array.isArray(list) ? list : [])
  .filter((x) => x && typeof x.run === "string" && typeof x.node === "string" && Number.isFinite(x.at) && now - x.at < RECENT_MS)
  .map((x) => ({ run: x.run, node: x.node, at: x.at, turn: Number.isInteger(x.turn) ? x.turn : 0 }));

/** A read or a write of seen.json that failed: no part may go out until the file is read again. */
export class LedgerError extends Error {}

const ledgerPath = (s) => `${s.paths.dir}/seen.json`;

/**
 * seen.json in the pilot's folder, the ledger of what the person handled: `{turn}` when all of turn `turn` is
 * handled, `{turn, sent, trying}` while its sends go out, with the indexes of the sends that started and the one that
 * is starting. Each turn before `turn` is handled. `recent` lists the sends to a run's node that started in the last
 * minute, `{run, node, at, turn}`; each write keeps it. Only a missing file is an empty ledger: a file that cannot be
 * read, or that is not a ledger, throws a LedgerError, because its sends may have started. `text` is what the file
 * holds, null for no file: a change based on this read goes in only while the file still holds it.
 */
async function readLedger(s) {
  let text;
  try {
    text = await readText(ledgerPath(s));
  } catch (e) {
    throw new LedgerError(`seen.json could not be read: ${e.message}`);
  }
  if (text === null) return { turn: 0, sent: null, trying: null, recent: [], text };
  let j = null;
  try {
    j = JSON.parse(text);
  } catch {}
  const int = Number.isInteger;
  if (!int(j?.turn) || (j.sent !== undefined && !(Array.isArray(j.sent) && j.sent.every(int))) || (j.trying !== undefined && !int(j.trying))) {
    throw new LedgerError("seen.json is not a list of sent instructions. Repair the file, or delete it when no instruction waits.");
  }
  return { turn: j.turn, sent: j.sent ?? null, trying: j.trying ?? null, recent: recentOf(j.recent), text };
}

/** The warning line on a card whose run node got a send from another turn in the last minute. */
export const repeatText = (o, x, now = Date.now()) => `⚠ Run #${o.number} ${o.title} got a send ${Math.max(1, Math.round((now - x.at) / 1000))} s ago, from turn ${x.turn}. Send this one too only when it is new work.`;

/** The line beside Send again, after a first Send that sent nothing because of the repeat warning. */
export const againText = (places) => (places.length === 1 ? `Click again to send it to the ${places[0].title} a second time.` : "Click again to send them a second time.");

/** The line on the card of a send that parseStatus cut. */
export const cutText = (over) => `Cut: ${over} character${over === 1 ? "" : "s"} over the ${SEND_MAX} limit`;

/** The note after a send: how many parts started. */
const sentText = (n) => `Sent ${n} instruction${n === 1 ? "" : "s"}.`;

/**
 * The warning for a send that ended in the wait `stage` (see SendAttempt) while part `name` went out, or "" when the part
 * started. `refusal` is why the runner refused the part. A part that seen.json has as starting loses its card.
 */
export function stuckText(stage, name, refusal = "") {
  const late = "seen.json gave no answer for 5 seconds", gone = "If its card is gone, it is not sent again: ask the pilot for it in a new message.";
  if (stage === "read") return `${name} did not start: ${late}. Send it again.`;
  if (stage === "trying") return `${name} did not start: ${late}. ${gone}`;
  if (stage === "dispatch") return `${name} may not have started: Agent Flows got no answer for 5 minutes. It is not sent again.`;
  if (stage === "failed") return `${refusal.replace(/\.$/, "")}. Then ${late}. ${gone}`;
  return "";
}

/** Notes that the person knows what became of part `index` of `turn`, so that no note line calls it uncertain again. */
const tell = (s, turn, index) => {
  if (s.told?.turn !== turn) s.told = { turn, parts: new Set() };
  s.told.parts.add(index);
};

/**
 * Notes what this load of the mod knows of the start of part `index` of `turn`, whose text is `text`: "open" while the
 * runner gave no answer, "started", or null once the runner refused it.
 */
const noteStart = (s, turn, index, text, how) => {
  if (s.starts?.turn !== turn) s.starts = { turn, parts: new Map() };
  if (how) s.starts.parts.set(index, { text, how });
  else s.starts.parts.delete(index);
};

/** The note of noteStart for the part, or null. A turn number can come again with other parts, so the text counts too. */
const startOf = (s, turn, index, text) => {
  const start = s?.starts?.turn === turn ? s.starts.parts.get(index) : null;
  return start?.text === text ? start.how : null;
};

/**
 * What ledger `l` says of `turn`: `sent`, the parts that get no card, by index, `trying`, the part it has as starting,
 * and `listed`, its own list of sent parts; null when the whole turn is handled.
 */
function handledIn(l, turn) {
  if (turn < l.turn || (turn === l.turn && !l.sent)) return null;
  if (turn > l.turn) return { sent: new Set(), trying: null, listed: [] };
  return { sent: new Set([...l.sent, ...(l.trying === null ? [] : [l.trying])]), trying: l.trying, listed: l.sent };
}

/** How many times a change to the ledger reads the file again after another load of the mod wrote it first. */
const LEDGER_TRIES = 8;

/**
 * Makes one change to the ledger after the last one of this load, so two of its views never write it at once.
 * `change(l)` gives the new ledger for what the file holds now, or null for no change. The write goes in only while the
 * file still holds what `change` got, because another load of the mod can write it too; after a conflict the file is
 * read again and `change` decides again. Gives whether it wrote. A change that waits on a call that never settles is
 * dropped (see queue.js). A change of the send `send` marks its progress, and does nothing more once that send ended.
 */
const changeLedger = (s, change, send = null) => (s.ledger ??= new Queue()).run(async (step) => {
  const on = send ? (p) => step(p).finally(() => send.step()) : step;
  for (let tries = 0; tries < LEDGER_TRIES; tries += 1) {
    const l = await on(readLedger(s));
    const next = change(l);
    if (!next) return false;
    if (!next.recent?.length) delete next.recent;
    try {
      if (await writeIf(ledgerPath(s), `${JSON.stringify(next)}\n`, l.text, on)) return true;
    } catch (e) {
      throw e === GONE ? e : new LedgerError(`seen.json could not be written: ${e.message}`);
    }
  }
  throw new LedgerError("seen.json could not be written: another writer changed it each time.");
}, send?.live);

/** Marks all of `turn` handled; a newer turn in the ledger stays. */
const markSeen = (s, turn, send = null) => changeLedger(s, (l) => (turn > l.turn || (turn === l.turn && l.sent) ? { turn, recent: l.recent } : null), send);

/**
 * Marks send `index` of `turn` as starting ("trying"), started ("sent") or not started ("failed"). Gives whether it wrote
 * the mark. It writes none when the turn is handled or a newer turn is in the ledger.
 *
 * "trying" claims the part: only the send that got true for it may start the part. It writes no claim for a part that is
 * there as sent or as starting. Two loads of the mod can each start a part of one turn at the same time, and the ledger
 * has room for one part as starting. So a claim moves another part that is starting to `sent`, which reserves it: its
 * load takes it out again when the runner refuses it, and when nothing is left that starts it, it never goes again.
 *
 * "sent" and "failed" change part `index` only, and keep another part that is starting. A part that started at a run's
 * node (`place`, {run, node}) goes in `recent`.
 */
const markPart = (s, turn, index, how, place = null, send = null) => changeLedger(s, (l) => {
  const handled = handledIn(l, turn);
  if (!handled || (how === "trying" && handled.sent.has(index))) return null;
  const sent = new Set(handled.listed);
  let { trying } = handled;
  if (how === "trying") {
    if (trying !== null) sent.add(trying);
    trying = index;
  } else {
    if (trying === index) trying = null;
    if (how === "sent") sent.add(index);
    else sent.delete(index);
  }
  const recent = how === "sent" && place?.run ? [...l.recent, { run: String(place.run), node: String(place.node), at: Date.now(), turn }] : l.recent;
  return { turn, sent: [...sent].sort((a, b) => a - b), ...(trying === null ? {} : { trying }), recent };
}, send);

const PROMPT = "Ask the pilot · / for commands";

/**
 * The prompt box's text field: a Textarea that grows from 1 to 8 lines when Herdr has both TextareaState and Textarea,
 * else the one-line Input. `kit` is gpui-base. Make it only outside render: Herdr refuses a text state there.
 */
export function promptField(placeholder, kit = base) {
  if (kit.Textarea && kit.TextareaState) {
    const input = kit.TextareaState.new({ placeholder, rows: 1 });
    input.set_auto_grow?.(1, MAX_LINES);
    return { input, multiLine: true };
  }
  return { input: kit.InputState.new({ placeholder }), multiLine: false };
}

/** About how wide a character of the prompt box's 13 px text is, and how high one of its lines is (measured in Herdr). */
const CHAR_W = 7;
/** About how wide a character of the 12 px state text is. */
const STATE_CHAR_W = 6.5;
/** About how wide a character of the 12 px warning, or of the error over the cards, is. */
const WARNING_CHAR_W = 6.6;
export const ROW_H = 21;
/** The text field's inset when it takes the box's width, in a stacked box. */
const STACK_INSET = 26;
/** The space over and under the field's text in the row, so that 1 line is as high as the row's 42 px. */
const FIELD_PAD_Y = (42 - ROW_H) / 2;
/** What a stacked box adds to the 46 px of one row, past its lines: 12 over the text, a gap of 8, and a row of 40. */
const STACKED_EXTRA = 16;

/**
 * About how many lines `text` takes in a field `fieldWidth` wide: each line of it, and each long line once more for
 * each time it wraps, at about 7 px a character. At least 1, at most MAX_LINES: past that the field scrolls.
 */
export function textRows(text, fieldWidth) {
  const per = Math.max(1, Math.floor(fieldWidth / CHAR_W));
  const rows = String(text ?? "").split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / per)), 0);
  return Math.min(MAX_LINES, Math.max(1, rows));
}

/** The action of Ctrl+J in the prompt box, and the key context of the box's field. */
export const NEWLINE_ACTION = "agent_flows_pilot_newline";
const FIELD_CONTEXT = "AgentFlowsPilotBox";

/**
 * The key bindings of the prompt box, for `cx.bind_keys` once: Ctrl+J puts in a new line, as in Claude Code. The
 * Textarea takes Shift+Enter by itself, but not Ctrl+J. None on a Herdr with no Textarea.
 */
export function pilotBindings(kit = base) {
  if (!kit.Textarea || !kit.TextareaState) return [];
  return [{ keystroke: "ctrl-j", action: NEWLINE_ACTION, context: `${FIELD_CONTEXT} > Input` }];
}

/**
 * Takes out the new line the Textarea put in just before the cursor for a key, or the last one when it has no cursor.
 * False when Herdr released the field.
 */
export const dropNewline = (input) => ifLive(() => {
  const v = input.value();
  const at = input.selected_range?.()?.start ?? v.length;
  if (at > 0 && v[at - 1] === "\n") {
    input.set_value(v.slice(0, at - 1) + v.slice(at));
    input.set_selected_range?.({ start: at - 1, end: at - 1 });
  } else if (v.endsWith("\n")) input.set_value(v.slice(0, -1));
  return true;
}, false);

export class PilotView {
  /** `kit` has Herdr's text states; a test gives one with no Textarea, as an older Herdr has. */
  constructor({ editor, session, kit = base }) {
    this.editor = editor;
    this.session = session;
    this.phase = "idle";
    this.turn = 0;
    this.request = "";
    this.error = "";
    this.status = null;
    this.agent = null;
    this.draft = null;
    this.base = null;
    this.slug = null;
    this.changes = [];
    this.kept = new Set();
    /**
     * For the review: the pilot's draft as its file has it (`raw`), the canvas as it was before your edits in this
     * review (`origin`), what is wrong with the record of it (`baseProblem`), the values that both you and the pilot
     * changed (`conflicts`, see rebase.js), and those where you took the pilot's (`taken`, the conflict as text by id).
     */
    this.raw = null;
    this.origin = null;
    this.baseProblem = "";
    this.conflicts = [];
    this.taken = new Map();
    /** What the last Save in the review says, `{text, bad}`, for the bar's message line, `bad` for red; else null (see message). */
    this.reviewNote = null;
    /** What a click on the review bar does now: "keep", "discard", "undo", or "". */
    this.acting = "";
    this.version = 0;
    this.handedAt = Date.now();
    this.seenTurn = null;
    /** The text states `name`, a new canvas's name in its review, and `input`, the prompt box (see textstate.js). */
    this.boxes = new TextFields(this);
    this.boxes.add("name", () => InputState.new({ placeholder: "Workflow name" }), { change: (_text, cx) => cx.notify() });
    this.boxes.add("input", () => {
      const made = promptField(PROMPT, kit);
      this.multiLine = made.multiLine;
      return made.input;
    }, {
      submit: (e, cx) => this.submitted(e, cx),
      change: (text, cx) => {
        if (!this.sending && text.trim()) this.sawAnswer();
        cx.notify();
      },
      focus: () => { this.typing = true; },
      blur: () => { this.typing = false; },
      paste_other: (_e, cx) => this.pasteKey(cx),
    });
    this.images = [];
    this.pasting = 0;
    this.imageCount = 0;
    this.pasteDown = null;
    this.cleaned = false;
    this.polls = new Queue();
    /** True when a dropped read may have changed what the view shows, until a poll ends (see poll). */
    this.undrawn = false;
    /** True from a ledger error, whose text is `ledgerError`, until a good read: no card goes out (see ledgerFailed). */
    this.sendBlocked = false;
    this.ledgerError = "";
    /**
     * The sends of turn `turn` that the last cards came from, with the turn's `status` and, in `unplaced`, the indexes
     * whose place this canvas does not have. It stays when no card is left while another load of the mod may still get
     * a refusal for a part, whose card then comes back (see refreshRoutes). Else null.
     */
    this.parts = null;
    /** The cards of the pilot's sends (see cardOf). */
    this.routes = [];
    /** The open dropdown of a card's places, `{r, turn, at}`: its card, and the place of its name on the canvas; else null (see openPlaces). */
    this.places = null;
    /** Whether another view sent the cards at the last poll. */
    this.sentElsewhere = false;
    /** The note of a part that may not have started, while the view shows it (see uncertain). */
    this.doubt = null;
    /** The warning of a send that ended with no answer that the last poll saw (see endSend): each view draws a new one. */
    this.drawnWarning = null;
    /** What the pilot's turn is now (see turnOf in turn.js), or null before the first read and with no terminal. */
    this.result = null;
    /**
     * The request whose turn ended with no result, `{turn, started, over}`, or null (see endTurn). `over` is false from
     * the box's Stop until a poll sees that end: the pilot's status and transcript can say "working" for about a second more.
     */
    this.rested = null;
  }

  /** The runtime, model and effort the canvas picked for its pilot, or null for config.json's or Claude Code. */
  get setting() { return this.editor.history.now.pilot ?? null; }

  /**
   * Changes the canvas's pilot runtime, model or effort and writes it to the saved canvas file at once, with no other
   * edit: the editor's undo steps and its unsaved edits keep it too. A runtime change clears a model and an effort it
   * does not take. It writes only over the version of the file that this tab read: for another one it asks (see
   * conflict.js), and a write that did not happen changes nothing in the tab or in the pilot's session. The form is
   * closed by then, so a failure shows in the canvas's note line (see `error`), until the next pick.
   */
  pick(change, cx) {
    const e = this.editor;
    if (this.pickError && this.error === this.pickError) this.error = "";
    const fail = (text) => { this.pickError = this.error = text; };
    if (e.source !== "yours" || !e.slug) {
      fail("Save the canvas first: its pilot setting goes in its file.");
      return cx.notify();
    }
    const was = this.setting ?? { runtime: "claude", model: "", effort: "" };
    const next = { ...was, ...change };
    if (next.effort && !effortsFor(next.runtime, next.model).includes(next.effort)) next.effort = "";
    if (next.permission && !permissionsOf(next.runtime).some((p) => p.id === next.permission)) next.permission = "";
    if (!next.permission) delete next.permission;
    if (!String(next.instructions ?? "").trim()) delete next.instructions;
    cx.spawn(async (cx) => {
      let saved = false;
      try {
        for (let i = 0; (e.saving || this.acting) && i < WRITE_WAIT.tries; i += 1) await cx.sleep?.(WRITE_WAIT.ms);
        if (e.saving || this.acting) throw new Error(`${UNSAVED}, because a Save is still under way. Try again.`);
        e.saving = true;
        try {
          const text = await readText(e.path);
          if (e.broken || text !== e.disk) return e.conflict.ask(text, next);
          const { flow } = parse(text);
          flow.pilot = next;
          const out = serialize(flow), { wrote, now } = await writeOver(e.path, out, text);
          if (!wrote) return e.conflict.ask(now, next);
          for (const f of [...e.history.past, e.history.now, ...e.history.future]) f.pilot = next;
          Object.assign(e, { saved: out, disk: out });
        } finally {
          e.saving = false;
        }
        saved = true;
        const s = this.session();
        if (s) {
          s.setting = next;
          this.restartNeeded = await s.changed();
        }
      } catch (err) {
        fail(saved || err.message.startsWith(UNSAVED) ? err.message : `${UNSAVED}: ${err.message}`);
      } finally {
        cx.notify();
      }
    });
  }

  /**
   * True while the pilot is in a turn, or work that it started still runs: by its turn (see readTurn), its status file
   * or what its terminal reports. A turn that Esc stopped is over, whatever those two say.
   */
  get working() { return this.result !== "stopped" && (this.result === "background" || this.phase === "working" || this.agent === "working"); }

  /**
   * The field's own submit. In the box of several lines, Enter, Shift+Enter and ⌘↵ each put in a new line first:
   * Shift+Enter keeps it; Enter takes it out and sends; ⌘↵ takes it out and does what ⌘↵ does on the canvas (send the
   * route cards, Keep, Make canvases), because the key does not reach the canvas from this field. In the one-line box,
   * Enter sends, and ⌘↵ goes to the canvas by itself.
   */
  submitted(e, cx) {
    if (!this.multiLine) {
      if (!e?.secondary) this.send(cx);
      return;
    }
    if (e?.shift) return;
    if (!dropNewline(this.input)) return;
    if (e?.secondary) return this.editor.commandEnter?.(cx);
    this.send(cx);
  }

  /**
   * Types the prompt box's text into the pilot's terminal, as if you typed it there: a request, a question or a slash
   * command. The first message starts the pilot with no pane. While the pilot works, Claude Code queues the text.
   */
  send(cx) {
    const text = this.boxes.read("input")?.trim();
    const images = this.images;
    const s = this.session();
    if (text === undefined || (!text && !images.length) || !s) return;
    this.boxes.set("input", "");
    this.images = [];
    this.error = "";
    s.sendWarning = null;
    this.sawAnswer();
    this.sending = true;
    cx.spawn(async (cx) => {
      try {
        if (await s.changed()) {
          await s.restart(cx);
          this.restartNeeded = false;
        }
        await s.ensure(cx);
        await s.send(messageText(text, images.map((i) => i.path)), cx);
        this.error = "";
        if (this.result === "stopped") this.result = "working";
      } catch (e) {
        this.error = `The pilot did not get it: ${e.message}`;
        this.boxes.set("input", text);
        this.images = [...images, ...this.images];
      }
      this.sending = false;
      cx.notify();
    });
    cx.notify();
  }

  /** ⌘V with no text on the clipboard: its image, once per press; the repeats of a held ⌘V paste nothing more. */
  pasteKey(cx) {
    const now = Date.now();
    const held = this.pasteDown !== null && now - this.pasteDown < HELD_MS;
    this.pasteDown = now;
    if (!held) this.paste(cx);
  }

  /**
   * Saves the clipboard's image in the pilot's images folder and adds its tile to the prompt box, up to MAX_IMAGES; a
   * paste that fails says why in the note line. Each save also removes the images older than 7 days.
   */
  paste(cx) {
    const s = this.session();
    if (!s) return;
    if (this.images.length + this.pasting >= MAX_IMAGES) {
      this.error = `The box holds ${MAX_IMAGES} images at most: remove one to paste another.`;
      return cx.notify();
    }
    this.pasting += 1;
    this.imageCount += 1;
    const n = this.imageCount;
    cx.spawn(async (cx) => {
      try {
        const saved = await saveClipboardImage(s.paths, n);
        this.images.push({ ...saved, rel: imageRel(s.paths, saved.name) });
        this.error = "";
        cleanImages(s.paths).catch(() => {});
      } catch (e) {
        this.error = e.message;
      }
      this.pasting -= 1;
      cx.notify();
    });
  }

  /** Drops an image from the prompt box and deletes its file. */
  dropImage(path, cx) {
    this.images = this.images.filter((i) => i.path !== path);
    removeImage(path);
    cx.notify();
  }

  /** A problem to show: it shows in the canvas's note line. */
  get error() { return this.problem ?? ""; }
  set error(text) {
    if (!text && this.problem && this.editor.flash === this.problem) this.editor.flash = "";
    this.problem = text;
    if (text) this.editor.flash = text;
  }

  /** True while the canvas is read only: a draft, sends or canvas drafts wait for the person. */
  get busy() { return ["review", "route", "batch", "batch-view"].includes(this.phase) || (this.phase === "working" && Boolean(this.draft)); }

  /** The workflow the editor shows, as the pilot names it: a saved file of yours, else none. */
  open() {
    const e = this.editor;
    return e.source === "yours" && e.slug ? e.slug : null;
  }

  /**
   * Reads the pilot's status and draft; true when something the view shows changed. Serialized per PilotView instance
   * so concurrent callers (such as `init()` after `editor.load()` and `pass(cx, 0)`) run in order without overlap. A
   * poll takes the place of one whose caller is no longer `live()`, or that made no step for its `limit` ms: that one
   * changes nothing more, and its promise fails with GONE when its call settles late. What it changed before that was
   * never drawn, so the first poll that ends after it is true too.
   */
  poll(live, limit) {
    return this.inTurn(async (on) => {
      const moved = await this.pollOnce(on);
      const warning = this.session()?.sendWarning ?? null;
      const redraw = this.undrawn || warning !== this.drawnWarning;
      this.undrawn = false;
      this.drawnWarning = warning;
      return moved || redraw;
    }, live, limit);
  }

  /** Reads what the session shows now (readLive) with no other read of the pilot's state, for a view that is hidden. */
  follow(s, status, live, limit) {
    return this.inTurn(async (on) => {
      const moved = await this.readLive(s, status, Boolean(status), on);
      return (await this.readTurn(s, status, on)) || moved;
    }, live, limit);
  }

  /**
   * Runs one read of the pilot's state after the ones before it. The read after a dropped one first clears what that
   * one left half done: pending() runs again, and so does the read of the transcript's end.
   */
  inTurn(read, live, limit) {
    return this.polls.run(async (on) => {
      if (this.unfinished) {
        this.undrawn = true;
        if (this.pendingOpen) this.pendingChecked = false;
        this.pendingOpen = false;
        const s = this.session();
        if (s) s.tailSize = undefined;
      }
      this.unfinished = true;
      try {
        const out = await read(on);
        this.unfinished = false;
        return out;
      } catch (e) {
        if (e !== GONE) this.unfinished = false;
        throw e;
      }
    }, live, limit);
  }

  async pollOnce(on = plain) {
    const s = this.session();
    const moved = await on(this.pollState(s, on));
    if (!s) return moved;
    if (!this.cleaned) {
      this.cleaned = true;
      cleanImages(s.paths).catch(() => {});
    }
    const i = await on(s.info(undefined, null, on).catch(() => null));
    const live = i?.state === "live";
    let changed = false;
    const agent = live ? i.status : null;
    if (this.phase !== "working" && agent !== this.agent) {
      this.agent = agent;
      changed = true;
    }
    if (await on(this.readLive(s, live ? i.statusInfo : null, live, on))) changed = true;
    if (await on(this.readTurn(s, live ? i.statusInfo : null, on))) changed = true;
    return moved || changed;
  }

  /**
   * Reads what the pilot's turn is now into `this.result` (see turnOf), after readLive; true when it changed. The
   * background work is read for a turn that Esc stopped, and for a request whose turn ended: again when the turn
   * changed, and in each poll while some of it runs. A request whose turn is over with no result in status.json ends
   * here (see endTurn).
   */
  async readTurn(s, status, on = plain) {
    const state = status?.state ?? null, live = this.live;
    const stop = live?.state === "stopped" ? { id: live.id, at: live.at } : null;
    const open = this.phase === "working" && Date.now() - (this.started ?? 0) > END_MS;
    let work = null;
    if (s.work && (stop || (atRest(state) && (open || this.result === "background")))) {
      const key = `${stop?.id ?? ""}:${state}:${this.tailRead?.size ?? ""}`;
      work = key === this.workKey && !this.work?.count ? this.work : await on(s.work(on).catch(() => null));
      this.workKey = key;
    } else this.workKey = null;
    this.work = work;
    const was = this.result;
    this.result = status || stop ? turnOf({ state, stop, work, sentAt: s.sentAt }) : null;
    if (this.rested && ["stopped", "background", "rests"].includes(this.result)) this.rested.over = true;
    if (this.phase === "working" && this.turn && status && !s.starting && (this.result === "stopped" || (this.result === "rests" && open))) return this.endTurn();
    return this.result !== was;
  }

  /**
   * Ends the clock of a request whose turn ended with no result in status.json, after Esc or by itself: a draft it wrote
   * goes to the review, else the box takes a new message. The request stays open in `rested`, so that a result that
   * comes later, or the pilot's next work on it, shows (see lateTurn).
   */
  endTurn() {
    this.rested = { turn: this.turn, started: this.started, over: true };
    if (this.draft) this.review();
    else this.phase = "idle";
    return true;
  }

  /** Whether status.json `st` says something new about the request that endTurn left open: its result, or that the pilot works on it again. */
  lateTurn(st) {
    if (!st || !this.rested || this.rested.turn !== this.turn || st.turn !== this.turn) return false;
    return st.state !== "working" || (this.phase !== "review" && this.rested.over && this.result === "working");
  }

  /**
   * Reads what the pilot's session shows now (see sessionstate.js) from the end of its transcript and Herdr's status
   * for its terminal, again only when one of them changed; true when the state changed. The transcript's end that
   * another view of the canvas read counts too. While the pilot is blocked, the end of its
   * screen is read for each new status, after each answer, and every ASK_READ_MS: the screen has the part of a question
   * that shows now, and for Codex the whole prompt. A CLI whose adapter says that a rest may show a prompt too
   * (`mayAsk`) gets REST_READS reads after each change while it rests, and one every ASK_READ_MS while a prompt is open.
   * Another terminal or runtime starts with no prompt, and stops the reads of the last one. The canvas's session keeps
   * its answer until this read ends, as another view may have read it from that terminal. A `running` pilot with no
   * status and no record in Herdr's list may still have a prompt from before its first turn, such as Codex's folder
   * trust: hc get is asked for its record every ASK_READ_MS while such a CLI has no status. `on` waits for each call
   * (see queue.js); what a read changes is set after its calls, so that a dropped read leaves nothing half done.
   */
  async readLive(s, status, running = Boolean(status), on = plain) {
    const adapter = adapterOf(await on(pilotRuntime(s, this.setting?.runtime)));
    const liveKey = `${s.terminal ?? ""}:${adapter.id}`;
    if (this.liveSource !== undefined && liveKey !== this.liveSource) {
      this.liveEntries = [];
      this.liveStatus = null;
      this.screenText = null;
      this.detail = null;
      Object.assign(this, { live: null, partPress: null, detailAt: 0, askFor: null, askText: "", askReadAt: 0, restReads: 0 });
    }
    this.liveSource = liveKey;
    this.liveAdapter = adapter;
    if (!adapter.hasTranscript) this.liveEntries = [];
    if (running && !status && adapter.mayAsk(null) && s.statusDetail) {
      if (Date.now() - (this.detailAt ?? 0) >= ASK_READ_MS) {
        this.detail = await on(s.statusDetail().catch(() => null));
        this.detailAt = Date.now();
      }
      if (this.detail?.state === "blocked") status = this.detail;
    } else if (status?.state === "blocked" && !status.kind && s.statusDetail) {
      if (!this.detail || Date.now() - this.detailAt > 5000) {
        this.detail = await on(s.statusDetail().catch(() => null));
        this.detailAt = Date.now();
      }
      if (this.detail?.state === "blocked") status = { ...status, ...this.detail };
    } else this.detail = null;
    const key = JSON.stringify([status?.state ?? null, status?.kind ?? null, status?.msg ?? null]);
    const grown = adapter.hasTranscript && s.transcriptTail ? await on(s.transcriptTail(undefined, on).catch(() => null)) : null;
    const tail = grown ?? (adapter.hasTranscript && s.tail && s.tail !== this.tailRead ? s.tail : null);
    if (tail) this.tailRead = tail;
    const now = Date.now();
    if (tail || this.grewAt === undefined) this.grewAt = now;
    if (tail) this.liveEntries = adapter.parseEntries(tail.text);
    let asked = false;
    const blocked = status?.state === "blocked";
    if (status && adapter.mayAsk(status.state ?? null) && s.screen) {
      const cue = this.askCue(status);
      const fresh = this.askFor !== cue || (Boolean(tail) && !blocked);
      const reads = fresh ? 0 : this.restReads ?? 0;
      const open = blocked || ["asks", "waits"].includes(this.live?.state) || reads < REST_READS;
      if (fresh || (open && now - (this.askReadAt ?? 0) >= ASK_READ_MS)) {
        const was = this.askReadAt;
        const text = await on(s.screen().catch(() => ""));
        this.askFor = cue;
        if (this.askReadAt === was) this.askReadAt = now;
        this.restReads = blocked ? reads : reads + 1;
        asked = text !== this.askText;
        this.askText = text;
      }
    } else {
      this.askFor = null;
      this.askText = "";
    }
    const screen = await on(this.stuckScreen(s, status, now, adapter, on));
    if (!tail && key === this.liveStatus && screen === null && !asked) return false;
    this.liveStatus = key;
    let next = adapter.sessionState(this.liveEntries ?? [], status, this.askText ?? "");
    if (screen !== null && (next.state === "working" || next.state === "idle" || next.state === "answered" || next.state === "stuck")) {
      const api = adapter.agentState({ status, screen, entries: this.liveEntries ?? [], quietFor: now - Math.max(this.grewAt, this.screenAt ?? 0) });
      if (api) next = { state: isStop(api) ? "error" : "stuck", agent: api };
    }
    if (this.keepsPart(next, now)) return false;
    this.partPress = null;
    const changed = JSON.stringify(next) !== JSON.stringify(this.live ?? null);
    this.setLive(s, next);
    return changed;
  }

  /** What a change of Herdr's status shows, for a new read of the screen. */
  askCue(status) {
    return JSON.stringify([status?.state ?? null, status?.kind ?? null, status?.msg ?? null]);
  }

  /** The adapter of the runtime that the pilot runs now, else of the one its settings pick. */
  adapter() {
    return this.liveAdapter ?? adapterOf(this.setting?.runtime || DEFAULT_RUNTIME);
  }

  /**
   * Reads the pilot's state again right before a click presses keys: its status, its new transcript lines and its
   * screen. Null when another terminal or runtime took the place of the one that `this.live` is from.
   */
  async readNow(s) {
    const adapter = adapterOf(await pilotRuntime(s, this.adapter().id));
    const source = this.liveSource;
    const status = await this.statusNow(s);
    if (adapter.id !== this.adapter().id || (source !== undefined && source !== `${s.terminal ?? ""}:${adapter.id}`)) return null;
    const tail = adapter.hasTranscript && s.transcriptTail ? await s.transcriptTail().catch(() => null) : null;
    if (tail) {
      this.liveEntries = adapter.parseEntries(tail.text);
      this.grewAt = Date.now();
      this.liveStatus = null;
    }
    const screen = adapter.mayAsk(status?.state ?? null) && s.screen ? await s.screen().catch(() => "") : "";
    if (this.liveSource !== source) return null;
    return { adapter, status, screen, live: adapter.sessionState(this.liveEntries ?? [], status, screen) };
  }

  /**
   * True when read `next` should not take the place of the panel's answering state (see `answering` in
   * runtimes/base.js) after a click on one part or one of several picks, `this.partPress`: a read that sameDialogRead
   * drops, or a read with no question in the first PART_GRACE_MS, until PART_WAIT_MS after the click.
   */
  keepsPart(next, now = Date.now()) {
    const press = this.partPress;
    if (!press || !(this.live?.reading || this.live?.picked) || this.live.id !== press.id) return false;
    const since = now - press.at;
    if (since >= PART_WAIT_MS) return false;
    return next.state === "asks" ? this.adapter().sameDialogRead(this.live, next) : since < PART_GRACE_MS;
  }

  /** Herdr's full status for the pilot's terminal (hc get), else its status from the list of terminals. */
  async statusNow(s) {
    const detail = s.statusDetail ? await s.statusDetail().catch(() => null) : null;
    const info = detail ? null : await s.info().catch(() => null);
    return detail ?? (info?.state === "live" ? info.statusInfo : null);
  }

  /**
   * Reads the pilot's question after a click on one part (`press`): PART_READ_MS after the click, then every
   * PART_READ_MS until a read gives another part, another question or none (see keepsPart), or PART_WAIT_MS passes.
   * A later click, or a poll that showed the next part first, stops it.
   */
  async readPart(s, press, cx) {
    for (;;) {
      await cx.sleep(PART_READ_MS);
      if (this.partPress !== press) return;
      const status = await this.statusNow(s);
      const screen = s.screen ? await s.screen().catch(() => "") : "";
      if (this.partPress !== press) return;
      const next = this.adapter().sessionState(this.liveEntries ?? [], status, screen);
      if (this.keepsPart(next)) continue;
      this.partPress = null;
      Object.assign(this, { askFor: this.askCue(status), askReadAt: Date.now(), askText: screen, liveStatus: null });
      this.setLive(s, next);
      cx.notify();
      return;
    }
  }

  /**
   * The pilot's screen (hc read) while it looks stuck: Herdr says error, its transcript shows a retry, or it works with
   * no new transcript line for STUCK_MS; at most every READ_MS, or QUIET_READ_MS while it only looks quiet. Null at
   * other times, and between reads. Notes when the screen, with its digits taken out, last changed.
   */
  async stuckScreen(s, status, now, adapter = adapterOf(this.setting?.runtime || DEFAULT_RUNTIME), on = plain) {
    const state = status?.state ?? null;
    const errorish = state === "error" || (state === "working" && adapter.transcriptSignals(this.liveEntries ?? []).tries >= 2);
    const quietish = state === "working" && now - this.grewAt >= STUCK_MS;
    if ((!errorish && !quietish) || !s.screen) {
      this.screenText = null;
      return null;
    }
    if (now - (this.screenReadAt ?? 0) < (errorish ? READ_MS : QUIET_READ_MS)) return null;
    const screen = await on(s.screen().catch(() => ""));
    this.screenReadAt = now;
    const flat = screen.replace(/\d+/g, "#");
    if (this.screenText != null && flat !== this.screenText) this.screenAt = now;
    this.screenText = flat;
    return screen;
  }

  /**
   * Try again for a pilot that stopped on an API error: reads its state again right before it types TRY_AGAIN into
   * the pilot's session, and types only when it is still stopped.
   */
  tryAgain(cx) {
    const s = this.session();
    if (!s) return;
    cx.spawn(async (cx) => {
      try {
        const adapter = adapterOf(await pilotRuntime(s, this.setting?.runtime));
        const status = s.statusDetail ? await s.statusDetail().catch(() => null) : null;
        const tail = adapter.hasTranscript && s.transcriptTail ? await s.transcriptTail().catch(() => null) : null;
        if (tail) this.liveEntries = adapter.parseEntries(tail.text);
        const now = adapter.sessionState(this.liveEntries ?? [], status);
        if (now.state !== "error") {
          this.setLive(s, now);
          throw new Error("The pilot is no longer stopped.");
        }
        await s.send(TRY_AGAIN, cx);
        this.setLive(s, { state: "working", text: "" });
        this.liveStatus = null;
      } catch (e) {
        this.editor.flash = e.message;
      }
      cx.notify();
    });
  }

  /** Sets what the pilot's session shows now, and keeps the time of its answer for every view of the canvas. */
  setLive(s, next) {
    this.live = next;
    noteAnswer(s, next);
  }

  /**
   * True when the pilot rests on an answer you have not seen. You have seen an answer once you open the chat, its open
   * chat shows it in a visible window, you type or send a message to the pilot, or you press Send on its cards. The
   * canvas's session keeps this for all its views (see seen.js), so a view that is behind marks nothing as new again.
   */
  get unread() {
    return this.live?.state === "answered" && isNew(this.session(), this.live.at);
  }

  /**
   * Counts the pilot's answer as seen, as you act on it, and shares that at once: the one this view shows, and the one
   * another view of the canvas read last, which this view may not have read yet.
   */
  sawAnswer() {
    const s = this.session();
    const own = this.live?.state === "answered" && seeAnswer(s, this.live.at);
    if (seeAnswer(s, s?.answerAt) || own) this.editor.sharePilot?.();
  }

  /** Counts what the pilot's chat dialog showed as seen (see seeShown in seen.js). */
  seeShown(visible, closed = null) {
    seeShown(this.session(), visible, closed);
  }

  /** Presses Esc in the pilot's terminal, which stops its turn; nothing when it rests or asks by then. */
  stopTurn(cx) {
    const s = this.session();
    if (!s) return;
    cx.spawn(async (cx) => {
      try {
        const status = await this.statusNow(s);
        if (["idle", "done", "blocked"].includes(status?.state)) this.editor.flash = "The pilot does not work now.";
        else await s.keys("esc");
      } catch (e) {
        this.editor.flash = e.message;
      }
      cx.notify();
    });
  }

  /** Start for a plan that waits: presses the keys of the pilot's runtime for it, only while the same plan still waits. */
  startPlan(cx) {
    const s = this.session();
    const asked = this.live;
    if (!s || asked?.state !== "plan") return;
    cx.spawn(async (cx) => {
      try {
        const now = await this.readNow(s);
        const keys = now?.live.state === "plan" && (now.live.plan ?? null) === (asked.plan ?? null) ? now.adapter.planKeys(now.live) : null;
        if (keys?.length) await s.keys(...keys);
        else this.editor.flash = "The plan no longer waits for Start.";
      } catch (e) {
        this.editor.flash = e.message;
      }
      cx.notify();
    });
  }

  /**
   * Answers the pilot's open prompt with option `i`, as a person does in its terminal: presses the keys that the
   * runtime's adapter gives for the option, in one call. Right before the press it reads the prompt again (readNow),
   * and presses only when the same prompt, with the same part, choices and picks, is still on the screen. A click on
   * one part of a question, or on one of several picks, shows the adapter's `answering` state at once, and readPart
   * reads the screen again; the next poll reads it too.
   */
  answer(i, cx) {
    const s = this.session();
    const asked = this.live;
    if (!s || asked?.state !== "asks") return;
    cx.spawn(async (cx) => {
      let press = null;
      try {
        const now = await this.readNow(s);
        const keys = now?.live.state === "asks" && now.live.id === asked.id ? now.adapter.answerKeys(now.live, i) : null;
        if (keys?.length) {
          await s.keys(...keys);
          const next = now.adapter.answering(now.live, i);
          if (next) {
            press = { at: Date.now(), id: next.id };
            this.partPress = press;
            this.setLive(s, next);
          }
        } else this.editor.flash = "The question changed before the click. Look at it again.";
        this.askReadAt = 0;
        this.detailAt = 0;
      } catch (e) {
        this.editor.flash = e.message;
      }
      cx.notify();
      if (press && cx.sleep) await this.readPart(s, press, cx).catch(() => {});
    });
  }

  /** True once the canvas tab has its canvas file open, or knows there is none: the sends need its Requests. */
  get canvasReady() {
    const e = this.editor;
    return !e.canvasSlug || Boolean(e.slug) || Boolean(e.missing);
  }

  /** True once the runner has read the saved runs: before that, a send to a run's node finds no run. */
  get runsReady() {
    return this.editor.runsLoaded?.() ?? true;
  }

  /** Reads what the pilot's turn is now, after it ended a send that waits too long (see endSend). */
  async pollState(s, on = plain) {
    this.countSend();
    if (s?.sendingParts?.expired) this.endSend(s, s.sendingParts);
    const elsewhere = Boolean(s?.sendingParts) && !this.routing, closed = Boolean(this.places) && !this.openMenu();
    if (closed || elsewhere !== this.sentElsewhere) this.undrawn = true;
    this.sentElsewhere = elsewhere;
    /** Whether pending() looks again on the next poll: seen.json gave an error, or another view still sends the cards. */
    let unread = false;
    if (s && !this.pendingChecked && this.phase === "idle" && this.canvasReady && this.runsReady) {
      this.pendingChecked = true;
      this.pendingOpen = true;
      const shown = await on(this.pending(s, on).catch((e) => {
        if (e === GONE) throw e;
        this.pendingOpen = false;
        this.ledgerFailed(e);
        this.pendingChecked = false;
        unread = true;
      }));
      this.pendingOpen = false;
      if (shown) return true;
      if (s.sendingParts) {
        this.pendingChecked = false;
        unread = true;
      }
    }
    const handed = this.editor.canvasSlug ? shared(sharedKey(`pilot.${this.editor.canvasSlug}`)) : null;
    if (s && handed && handed.at > (this.handedAt ?? 0) && (this.phase === "idle" || this.phase === "failed")) {
      this.handedAt = handed.at;
      Object.assign(this, { phase: "working", turn: handed.turn, replaced: null, request: `From ${handed.from}: ${handed.request}`, error: "", status: null, draft: null, base: null, slug: null, changes: [], kept: new Set(), started: Date.now() });
      return true;
    }
    if (s && this.rested && (this.phase === "idle" || this.phase === "review")) {
      const st = parseStatus(await on(readText(s.paths.status)));
      if (this.lateTurn(st)) {
        const over = st.state !== "working";
        Object.assign(this, { phase: "working", error: "", status: null, started: over ? this.rested.started : Date.now(), rested: null });
        if (!over) return true;
      }
    }
    if (s && (this.phase === "idle" || this.phase === "failed")) {
      const st = parseStatus(await on(readText(s.paths.status)));
      const last = Math.max(this.turn, this.seenTurn ?? 0);
      if (this.seenTurn === null) {
        if (this.pendingChecked || unread) this.seenTurn = st?.turn ?? 0;
      } else if (st?.turn > last) {
        Object.assign(this, { phase: "working", turn: st.turn, replaced: null, request: "", error: "", status: null, draft: null, base: null, slug: null, changes: [], kept: new Set(), started: Date.now() });
        s.turn = Math.max(s.turn, st.turn);
      }
    }
    if (s && (this.phase === "idle" || this.phase === "failed") && this.parts?.turn === this.turn && (await this.refreshRoutes(s, on))) return true;
    if (s && this.phase === "route" && !this.routing && !s.sendingParts) {
      const st = parseStatus(await on(readText(s.paths.status)));
      if (st?.turn > this.turn) {
        await on(markSeen(s, this.turn).catch((e) => {
          if (e === GONE) throw e;
          this.ledgerFailed(e);
        }));
        Object.assign(this, { phase: "working", replaced: { from: this.turn, to: st.turn }, turn: st.turn, request: "", error: "", status: null, draft: null, base: null, slug: null, changes: [], kept: new Set(), routes: [], routeNote: "", started: Date.now() });
        if (this.sendBlocked) this.error = this.ledgerError;
        s.turn = Math.max(s.turn, st.turn);
        await this.pollState(s, on);
        return true;
      }
    }
    if (s && this.phase === "route") return this.refreshRoutes(s, on);
    if (!s || this.phase !== "working") return false;
    const before = JSON.stringify([this.status, this.agent, this.phase, this.changes.length]);
    const r = await on(s.read(on));
    this.agent = r.agent;
    if (!this.turn) return before !== JSON.stringify([this.status, this.agent, this.phase, this.changes.length]);
    if (!r.live) {
      if (s.starting) return before !== JSON.stringify([this.status, this.agent, this.phase, this.changes.length]);
      Object.assign(this, { phase: this.draft ? "review" : "failed", error: "The pilot's terminal ended." });
      return true;
    }
    if ((r.status?.steps.length ?? 0) !== (this.status?.steps.length ?? 0) && this.editor.autoFit) this.editor.needFit = true;
    if (r.status?.turn !== this.turn) {
      // readTurn, which comes next, ends a request whose turn is over: background work can still run, and its result can come later.
      return before !== JSON.stringify([this.status, this.agent, this.phase, this.changes.length]);
    }
    this.status = r.status;
    if (r.status.state === "done" && r.status.drafts.length && !r.status.workflow) {
      await this.loadBatch(r.status.drafts, on);
      return true;
    }
    if (r.status.state === "done" && r.status.sends.length && !r.status.workflow) {
      if (!this.runsReady) return before !== JSON.stringify([this.status, this.agent, this.phase, this.changes.length]);
      await this.routeSends(r.status.sends, s, on);
      return true;
    }
    if (r.status.workflow) await this.loadDraft(r.status.workflow, on);
    if (r.status.state === "done") this.review();
    if (r.status.state === "failed") Object.assign(this, { phase: this.draft ? "review" : "failed", error: r.status.problem || "The pilot could not do it." });
    return true;
  }

  async loadDraft(slug, on = plain) {
    const { flow } = parse((await on(this.session().draft(slug))) ?? "");
    if (flow) await this.compareWith(slug, flow, on);
  }

  /**
   * Compares draft `raw` of canvas `slug` with the canvas file as it is now. The record beside the draft says how the
   * canvas was before your edits in the review; with none, the canvas is as this review first read it, and a record is
   * made as soon as the file differs. A canvas file that is gone leaves the original as it was. A record that cannot be read or made goes in `baseProblem`, which stops Keep.
   */
  async compareWith(slug, raw, on = plain) {
    const { paths } = this.session();
    const same = slug === this.slug;
    const saved = await on(readText(`${this.editor.dir}/${slug}.json`));
    const base = saved === null ? null : parse(saved).flow;
    let origin = (same && this.origin) || base, baseProblem = "";
    if (base) {
      try {
        const kept = await on(readBase(paths, slug));
        origin = kept ?? origin;
        if (!kept && serialize(origin) !== serialize(base)) origin = await on(keepBase(paths, slug, origin));
      } catch (err) {
        if (err === GONE) throw err;
        baseProblem = err.message;
      }
    }
    if (!same) Object.assign(this, { taken: new Map(), changes: [] });
    Object.assign(this, { slug, raw, base, origin, baseProblem });
    if (baseProblem) this.error = baseProblem;
    this.compare();
  }

  /** Reads the canvas file and the record again for the draft in review, and compares again. */
  refresh() { return this.compareWith(this.slug, this.raw ?? this.draft); }

  /**
   * Makes the draft to review out of `raw`, with your saved edits in it, and its changes from the saved canvas. A new
   * change is kept, and one that was there keeps its Keep or Drop. A conflict you took stays taken while it is the same.
   */
  compare() {
    const e = this.editor;
    const { conflicts } = rebaseFlow(this.origin, this.base, this.raw);
    for (const [id, text] of this.taken) if (!conflicts.some((c) => c.id === id && JSON.stringify(c) === text)) this.taken.delete(id);
    const { flow } = rebaseFlow(this.origin, this.base, this.raw, new Set(this.taken.keys()));
    if (flow.nodes.length !== (this.draft?.nodes.length ?? -1)) e.needFit = true;
    this.draft = flow;
    this.conflicts = conflicts.filter((c) => !this.taken.has(c.id));
    const was = new Set(this.changes.map((c) => c.id));
    this.changes = diffFlows(this.base, flow, e.presets);
    this.kept = new Set(this.changes.filter((c) => !was.has(c.id) || this.kept.has(c.id)).map((c) => c.id));
  }

  /** Takes the pilot's value of conflict `c`: it becomes a change of the list, which is kept. */
  take(c) {
    this.taken.set(c.id, JSON.stringify(c));
    this.compare();
    if (this.changes.some((x) => x.id === c.target)) this.kept.add(c.target);
  }

  /**
   * Keeps the canvas as it was before your edits on disk, before a Save in the review writes over it. Throws when it
   * cannot, and then nothing may be saved: the draft would undo the edits after a reload.
   */
  async beforeSave() {
    if (this.phase !== "review" || !(this.base ?? this.origin) || this.slug !== this.editor.slug) return;
    try {
      this.origin = await keepBase(this.session().paths, this.slug, this.origin ?? this.base);
    } catch (err) {
      throw new Error(`Not saved. ${err.message}`);
    }
  }

  /** After Reload file opened the canvas file again: compares the draft of this canvas that is open with it. */
  async reloaded() {
    if (!this.draft || !this.raw || this.slug !== this.editor.slug) return;
    try {
      await this.refresh();
    } catch (err) {
      throw new Error(`The canvas file is open, but the pilot's draft could not be compared with it: ${err.message}`);
    }
  }

  /** After a Save wrote the canvas: compares the draft in review with it again, and shows what the Save says, `text`. */
  async afterSave(text, bad = false) {
    if (this.phase !== "review" || !(this.base ?? this.origin)) return;
    try {
      await this.refresh();
    } catch (err) {
      this.reviewNote = { text: `${text} The changes could not be compared again: ${err.message}`, bad: true };
      return;
    }
    const none = !this.changes.length && !this.conflicts.length;
    this.reviewNote = { text: none ? `${text} The draft has no other change: Discard closes the review.` : text, bad };
  }

  review() {
    if (!this.draft) {
      this.phase = "idle";
      return;
    }
    this.phase = "review";
    if (this.editor.autoFit) this.editor.needFit = true;
    this.kept = new Set(this.changes.map((c) => c.id));
    this.boxes.set("name", this.draft.name || "");
  }

  stop(cx) {
    const s = this.session();
    cx.spawn(async (cx) => {
      await s?.stop().catch(() => {});
      if (this.phase === "working" && this.turn) this.rested = { turn: this.turn, started: this.started, over: false };
      if (this.phase === "working") Object.assign(this, this.draft ? { phase: "review" } : { phase: "idle", error: "You stopped the pilot." });
      if (this.phase === "review") this.review();
      cx.notify();
    });
  }

  /** Whether a draft shows on the canvas in place of the saved flow. */
  get drafting() { return Boolean(this.busy && this.draft); }

  /** What the canvas draws: the draft with its marks, while there is one. */
  display() {
    if (!this.drafting) return null;
    return overlay(this.base, this.draft, this.changes, this.phase === "review" ? this.kept : new Set(this.changes.map((c) => c.id)));
  }

  merged() {
    const flow = mergeFlows(this.base, this.draft, this.changes, this.kept);
    if (!this.base) flow.name = this.boxes.last("name").trim() || flow.name;
    return flow;
  }

  /**
   * Keeps the changes `ids` and drops the others, for a click in the list. When that brings or takes away the bar's line
   * of a new canvas with nothing kept (see about), the canvas fits itself again under the bar, if you have not moved it.
   */
  keepOnly(ids) {
    const none = !this.kept.size;
    this.kept = new Set(ids);
    if (!this.base && none !== !this.kept.size && this.editor.autoFit) this.editor.needFit = true;
  }

  toggle(id) {
    if (this.kept.has(id)) this.kept.delete(id);
    else this.kept.add(id);
  }

  /**
   * The runs that Keep deletes with the changes kept now: each entry of the status's `deletes` whose run is a run of
   * this saved canvas, of a Request that the kept canvas no longer has. `[{run, force}]`, with each run as the runner
   * has it now. When the person drops the removal of a Request, its runs stay.
   */
  deletesFor(flow = null) {
    if (!this.base || !this.draft || !this.status?.deletes?.length) return [];
    flow ??= this.merged();
    const runs = this.editor.runs();
    const out = [];
    for (const d of this.status.deletes) {
      const run = runs.find((r) => r.id === d.run && r.canvas === this.slug);
      if (!run?.request || flow.nodes.some((n) => n.id === run.request && n.kind === "request")) continue;
      out.push({ run, force: d.force });
    }
    return out;
  }

  /**
   * The line in the change list's footer that says what Keep deletes with the changes kept now (deletesFor), with each
   * run's state now; null when Keep deletes no run.
   */
  deleteLine() {
    const list = this.deletesFor();
    if (!list.length) return null;
    const titles = new Map(workflowsOf(this.base).map((w) => [w.request, w.title]));
    return deletesWords(list.map(({ run, force }) => ({ number: run.number, status: run.status, force, folder: run.where === "folder", request: titles.get(run.request) || run.request })));
  }

  /**
   * The canvas file's text when it still has the canvas of this review, which is the one version that Keep may write
   * over; else null. When another tab, or a Save, changed it, this compares again and says so on the bar, and Keep
   * writes nothing: the next Keep takes the new changes. It throws when the record of your edits cannot be read, as
   * Keep could then lose them.
   */
  async current() {
    const text = await readText(`${this.editor.dir}/${this.slug}.json`);
    const now = text === null || fileProblem(text) ? null : parse(text).flow;
    if (!this.baseProblem && now && serialize(now) === serialize(this.base)) return text;
    await this.changedNow(text);
    return null;
  }

  /** Compares the draft with the canvas file, which now has `text`, and says on the bar that it changed. */
  async changedNow(text) {
    const why = text === null ? "" : fileProblem(text);
    if (why) throw new Error(`Not kept: ${this.slug}.json cannot be read as a canvas, because ${why}. The file and the draft stay as they are.`);
    await this.refresh();
    if (this.baseProblem) throw new Error(this.baseProblem);
    if (!this.base) {
      await this.editor.load();
      this.boxes.set("name", this.draft.name || "");
    }
    this.error = !this.base ? "The canvas was deleted since this review opened. Save canvas makes it again from the draft, and Discard closes the review."
      : this.changes.length || this.conflicts.length ? "The canvas changed since this review opened. Check the changes, then press Keep again."
        : "The canvas changed since this review opened, and it has every change of this draft. Discard closes the review.";
  }

  /**
   * Writes the merged workflow and the kept nodes the pilot marked to save, then opens the workflow. Then it deletes
   * the runs of each Request the kept canvas no longer has (deletesFor), one at a time; a delete that fails or is
   * refused goes in the flash after "Saved <canvas>", with the run's number and the reason. It writes only over the
   * version of the file in this review: when the file changes meanwhile, the draft and the runs stay, and it compares
   * the draft again.
   */
  async keep(cx) {
    const e = this.editor;
    if (this.unsaved || (e.dirty && this.base)) throw new Error("Save or undo your edits first: Keep writes the pilot's draft over the saved canvas.");
    const prev = this.base, reviewed = prev ? await this.current() : null;
    if (prev && reviewed === null) return;
    const flow = this.merged();
    e.prepare();
    const deletes = this.deletesFor(flow);
    const slug = this.base ?? this.origin ? this.slug : slugOf(flow.name, "workflow");
    if (!this.base && slug === e.slug && (e.dirty || e.deletes?.pending.length)) throw new Error("Save or undo your edits first: Save canvas makes this canvas again from the pilot's draft.");
    if (!this.base && e.list.some((w) => w.slug === slug && w.source === "yours")) throw new Error(`You have a workflow file called ${slug}.json. Give this one another name.`);
    const other = slug !== e.slug;
    const movedSpace = Boolean(prev && !other && this.changes.some((c) => c.id === "flow:space") && this.kept.has("flow:space"));
    const at = runSpace(flow, e.spaces, { exact: movedSpace || other });
    const willOpen = Boolean((other || movedSpace) && at);
    if (at && !at.id) {
      if (!at.folder) throw new Error(`The pilot gave the new space ${at.name} no folder. Ask it for one.`);
    }
    const prevSpaceId = prev ? findSpace(prev.space, e.spaces, prev.folder, prev.name)?.id ?? prev.space?.id ?? null : null;
    const oldTabs = movedSpace && at ? (() => {
      const tabs = canvasTabs(e.spaces, prev);
      const all = panes() ?? [];
      return all.some((p) => tabs.some((t) => t.id === p.tab))
        ? tabs.filter((t) => all.some((p) => p.tab === t.id && p.mod === MOD))
        : tabs;
    })() : [];
    if (at?.id && flow.space) flow.space = { name: at.name, id: at.id };
    const { wrote, now } = await writeOver(`${e.dir}/${slug}.json`, serialize(flow), reviewed);
    if (!wrote) {
      if (prev) return this.changedNow(now);
      await e.load();
      throw new Error(`You have a workflow file called ${slug}.json. Give this one another name.`);
    }
    if (at && !at.id && !willOpen) command("space.new", { name: at.name, folder: at.folder, focus: false });
    /** What failed after the write: the canvas is saved, so Keep goes on and says it at the end. */
    const trouble = [];
    const saved = [];
    for (const id of this.status?.saveNodes ?? []) {
      const n = flow.nodes.find((x) => x.id === id && x.kind === "agent");
      if (n && !e.presets.some((p) => p.name === titleOf(n))) {
        try {
          await e.savePreset(presetOf(n, titleOf(n)));
          saved.push(titleOf(n));
        } catch (err) {
          trouble.push(`${titleOf(n)} is not in Your nodes: ${err.message}`);
        }
      }
    }
    const session = this.session();
    await removeDraft(session.paths, this.slug).catch((err) => { trouble.push(`The draft file could not be removed: ${err.message}`); });
    this.reset();
    let openedSpace = null;
    let openErr = "";
    if (willOpen) {
      try {
        openedSpace = await openCanvas({ slug, name: flow.name, folder: flow.folder ?? "", space: flow.space?.name ?? "", flow }, e.dir, cx);
      } catch (err) {
        openErr = err.message;
      }
    }
    await e.load();
    const closingOld = Boolean(movedSpace && openedSpace && openedSpace.id !== prevSpaceId && oldTabs.length);
    if (!other && !closingOld) {
      const item = e.list.find((w) => w.slug === slug && w.source === "yours");
      if (item) await e.open(item);
    }
    if (!other && session) {
      session.folder = flow.folder ?? "";
      session.canvasName = flow.name || slug;
      if (openedSpace) session.spaceId = openedSpace.id;
      else if (!flow.space) session.spaceId = null;
      else if (at?.id) session.spaceId = at.id;
    }
    const done = `Saved ${flow.name}${saved.length ? `, and ${saved.join(", ")} to Your nodes` : ""}.${[openErr, ...trouble].filter(Boolean).map((x) => ` ${x}`).join("")}`;
    e.flash = deletes.length ? `${done} Deleting run${deletes.length === 1 ? "" : "s"} ${deletes.map((d) => `#${d.run.number}`).join(", ")}…` : done;
    if (deletes.length) {
      cx?.notify?.();
      const { words } = await deleteRuns((x) => e.route(x), deletes);
      e.prepare();
      e.flash = [done, ...words].join(" ");
    }
    if (closingOld) {
      for (const tab of oldTabs) command("tab.close", { id: tab.id, confirmed: true });
    }
  }

  /** Removes the draft and ends the review. When the file is not removed, the review stays open, so that it can go again. */
  async discard() {
    if (this.slug) await removeDraft(this.session().paths, this.slug).catch((e) => { throw new Error(`Not discarded: the draft file could not be removed. ${e.message}`); });
    this.reset();
    this.editor.flash = "Dropped the pilot's draft.";
  }

  /** Loads the pilot's canvas drafts for the table: each with its space, its problems, and a tick when it has none. */
  async loadBatch(slugs, on = plain) {
    const e = this.editor, s = this.session();
    const taken = e.list.map((w) => w.slug);
    const items = [];
    for (const slug of slugs) {
      const { flow, problems } = parse((await on(s.draft(slug))) ?? "");
      if (!flow) continue;
      const at = runSpace(flow, e.spaces);
      const open = at?.id ? e.spaces.find((x) => x.id === at.id) : null;
      const issue = problems.length || check(flow).length ? `${check(flow).length || problems.length} problem${(check(flow).length || problems.length) === 1 ? "" : "s"}`
        : !flow.folder ? "no folder" : !at ? "no space" : open?.tabs?.some((t) => t.name === flow.name) ? `a tab in ${at.name} is already called ${flow.name}` : "";
      items.push({ slug, file: freeSlug(slug, [...taken, ...items.map((i) => i.file)]), flow, at, issue, keep: !issue });
    }
    this.batch = items;
    this.error = "";
    this.phase = items.length ? "batch" : "failed";
    if (!items.length) this.error = "The pilot wrote no canvas draft.";
  }

  /** Shows one draft of the table on the canvas, with Back to list. */
  preview(item) {
    Object.assign(this, { draft: item.flow, base: null, slug: item.slug, changes: diffFlows(null, item.flow, this.editor.presets), phase: "batch-view" });
    this.editor.needFit = true;
  }

  /**
   * Writes each ticked draft as a new canvas and opens each canvas's tab (making its space). A draft goes from the table
   * and from the disk as soon as its canvas is written, so that no later Make writes it again. When one is not written,
   * the others go on, and it stays in the table with the reason in `error` and with a free file name for the next Make.
   * Once all ticked drafts are canvases, the drafts with no tick go too.
   */
  async makeCanvases(cx) {
    if (this.making) return;
    this.making = true;
    this.error = "";
    try {
      const e = this.editor, s = this.session();
      const made = [], failed = [], trouble = [];
      const drop = (item) => remove(`${s.paths.drafts}/${item.slug}.json`);
      for (const item of this.batch.filter((i) => i.keep)) {
        const flow = item.at?.id ? { ...item.flow, space: { name: item.at.name, id: item.at.id } } : item.flow;
        try {
          const { wrote } = await writeOver(`${e.dir}/${item.file}.json`, serialize(flow), null);
          if (!wrote) throw new Error(`there is a canvas file called ${item.file}.json now`);
        } catch (err) {
          failed.push(`${flow.name} is not made: ${err.message}.`);
          continue;
        }
        made.push({ slug: item.file, name: flow.name, folder: flow.folder ?? "", space: flow.space?.name ?? "", flow });
        this.batch = this.batch.filter((x) => x !== item);
        await drop(item).catch((err) => { trouble.push(`The draft of ${flow.name} could not be removed: ${err.message}`); });
      }
      if (!failed.length) {
        for (const item of this.batch) await drop(item).catch(() => {});
        this.reset();
      }
      await e.load();
      if (failed.length) {
        const names = e.list.map((w) => w.slug);
        for (const item of this.batch) names.push(item.file = freeSlug(item.slug, names));
        this.error = [...failed, "Press Make again to try again."].join(" ");
      }
      for (const c of made) await openCanvas(c, e.dir, cx).catch((err) => { trouble.push(err.message); });
      e.flash = [`Made ${made.length} canvas${made.length === 1 ? "" : "es"}.`, ...trouble].join(" ");
    } finally {
      this.making = false;
    }
  }

  /** The table of canvas drafts (P2): a tick, name, space, folder, workflows, Open draft; Discard all and Make. */
  batchDialog(t) {
    const n = this.batch.filter((i) => i.keep).length;
    const cell = (w, child) => div().w(w).flex_none().min_w(0).overflow_hidden().text_ellipsis().whitespace_nowrap().child(child);
    const box = v_flex().w(860).p(20).gap(10).rounded(12).bg(t.popover ?? t.background).border(1).border_color(t.border).shadow_lg()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_scroll_wheel((_e, cx) => cx.stop_propagation())
      .child(div().text_size(16).font_weight(600).child(`The pilot drafted ${this.batch.length} canvas${this.batch.length === 1 ? "" : "es"}`))
      .child(div().text_size(12.5).text_color(t.muted).child("Tick the ones to make. Open draft shows one on this canvas for a closer look."))
      .child(h_flex().gap(10).text_size(11.5).text_color(t.muted).child(cell(24, "")).child(cell(200, "Canvas")).child(cell(140, "Space")).child(cell(220, "Folder")).child(cell(130, "Workflows")).child(div().flex_1()));
    this.batch.forEach((item, i) => {
      const flows = workflowsOf(item.flow).length;
      box.child(h_flex().id(`batch-${i}`).gap(10).items_center().text_size(12.5)
        .child(cell(24, div().id(`batch-tick-${i}`).w(15).h(15).rounded(3).border(1.5).border_color(item.keep ? t.accent : t.border).bg(item.keep ? t.accent : t.background).cursor_pointer()
          .on_click((_e, cx) => { if (!item.issue) item.keep = !item.keep; cx.notify(); })))
        .child(cell(200, div().font_weight(600).child(item.flow.name)))
        .child(cell(140, h_flex().gap(4).child(item.at?.name ?? "none").when(Boolean(item.at && !item.at.id), (x) => x.child(div().text_color(t.blocked).child("new")))))
        .child(cell(220, div().text_color(t.muted).child(item.flow.folder ?? "")))
        .child(cell(130, div().text_color(item.issue ? t.blocked : t.muted).child(item.issue || `${flows} workflow${flows === 1 ? "" : "s"} · ${item.flow.nodes.length} nodes`)))
        .child(div().flex_1())
        .child(button(`batch-open-${i}`, "Open draft ▸", (_e, cx) => { this.preview(item); cx.notify(); })));
    });
    if (this.error) box.child(div().id("batch-error").text_size(12.5).text_color(t.blocked).child(this.error));
    box.child(h_flex().gap(8).justify_end().pt(6)
      .child(button("batch-discard", "Discard all", (_e, cx) => cx.spawn(async (cx) => { for (const item of this.batch) await remove(`${this.session().paths.drafts}/${item.slug}.json`).catch(() => {}); this.reset(); cx.notify(); })))
      .child(button("batch-make", `Make ${n} canvas${n === 1 ? "" : "es"}  ⌘↵`, (_e, cx) => cx.spawn(async (cx) => { await this.makeCanvases(cx).catch((err) => { this.error = err.message; }); cx.notify(); }), { solid: true, disabled: !n })));
    return div().id("batch-dialog").absolute().inset_0().bg("#00000066").child(v_flex().size_full().items_center().justify_center().child(box));
  }

  /** The bar over a draft from the table while it shows on the canvas. */
  previewBar(t) {
    const f = this.draft;
    const flows = workflowsOf(f).length;
    return h_flex().absolute().left(0).right(0).top(10).justify_center()
      .child(h_flex().gap(12).px(14).py(8).rounded(10).bg(t.popover ?? t.background).border(1).border_color(t.accent).shadow_lg().items_center()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(agentIcon(t, this.setting?.runtime, 16))
        .child(div().text_size(13).font_weight(600).child(`Draft: ${f.name}`))
        .child(div().text_size(12.5).text_color(t.muted).child(`${f.space?.name ?? "no space"} · ${f.folder ?? "no folder"} · ${flows} workflow${flows === 1 ? "" : "s"}`))
        .child(button("batch-back", "Back to list", (_e, cx) => { this.phase = "batch"; this.draft = null; cx.notify(); }, { solid: true })));
  }

  /**
   * Where each send can go, in the order of the dropdown: the pilot's own pick, a new run of each workflow, the agent
   * nodes of the active runs of this canvas, then those of its finished runs (`done`). The newest run is first, and its
   * nodes are in the order of its flow. A stopped run is not in it. Each place has a key, `run:<id>:<node>` or
   * `request:<id>`, its full name in `label`, and the two parts that a card shows: `name` and `about`.
   */
  targets(send) {
    const e = this.editor, flow = e.history.now;
    const runs = e.runs().filter((r) => r.canvas === e.canvasSlug);
    const nodes = (r, done) => r.flow.nodes.filter((d) => d.kind === "agent").map((d) => ({
      key: `run:${r.id}:${d.id}`, run: r.id, node: d.id, number: r.number, title: titleOf(d), done, label: `${r.name} · #${r.number} → ${titleOf(d)}`,
      name: `#${r.number} → ${titleOf(d)}`, about: r.name.startsWith(`${flow.name} · `) ? r.name.slice(flow.name.length + 3) : r.name,
    }));
    const out = [
      ...workflowsOf(flow).map((w) => ({ key: `request:${w.request}`, request: w.request, label: `${w.title} → new run`, name: "New run", about: w.title })),
      ...runs.filter((r) => ACTIVE.includes(r.status)).flatMap((r) => nodes(r, false)),
      ...runs.filter((r) => r.status === "done").flatMap((r) => nodes(r, true)),
    ];
    const first = out.findIndex((o) => o.key === this.givenKey(send));
    if (first > 0) out.unshift(...out.splice(first, 1));
    return out;
  }

  /** The key of the place the pilot gave a send: a run's node (its Builder when it names no node), or a Request. */
  givenKey(send) {
    if (!send.run) return `request:${send.request}`;
    const run = this.editor.runs().find((r) => r.id === send.run);
    const node = send.node || run?.flow.nodes.find((d) => d.template === "builder")?.id || run?.flow.nodes.find((d) => d.kind === "agent")?.id || "";
    return `run:${send.run}:${node}`;
  }

  /** The place the pilot gave a send, in words, for a note. */
  givenText(send) {
    return send.run ? `run ${send.run}${send.node ? `, node ${send.node}` : ""}` : `Request ${send.request}`;
  }

  /**
   * Makes a card for each send of the turn that is not handled yet: seen.json in the pilot's folder lists the ones
   * that started. A send the mod was starting when it stopped is not sent again; the note line names it. When seen.json
   * gives an error, a card shows for each send, and none goes out until a good read (see refreshRoutes). With no card,
   * the turn stays open in seen.json: another load of the mod may still start a part.
   */
  async routeSends(sends, s = this.session(), on = plain) {
    let handled = { sent: new Set(), trying: null, listed: [] };
    this.recent = [];
    this.doubt = null;
    if (s) {
      try {
        const l = await this.ledgerNow(s, on);
        handled = handledIn(l, this.turn);
        this.recent = l.recent;
      } catch (e) {
        this.ledgerFailed(e);
      }
    }
    this.again = false;
    if (!handled) {
      Object.assign(this, { phase: "idle", routes: [], parts: null });
      return;
    }
    const dropped = this.status?.dropped ?? [];
    const notes = dropped.length ? [`${dropped.length} send${dropped.length === 1 ? " was" : "s were"} not shown: ${dropped.map(firstWords).join(", ")}.`] : [];
    notes.push(...(this.status?.cuts ?? []).filter((c) => !/^Send \d+ is cut/.test(c)));
    if (this.replaced?.to === this.turn) notes.unshift(`The pilot changed its sends in turn ${this.turn}: these cards replace the cards of turn ${this.replaced.from} that were not sent.`);
    this.replaced = null;
    this.parts = { turn: this.turn, sends, unplaced: new Set(), status: this.status };
    this.routes = [];
    const gone = [];
    sends.forEach((x, index) => {
      if (handled.sent.has(index)) return;
      const r = this.cardOf(x, index);
      if (r.options.some((o) => o.key === r.given)) this.routes.push(r);
      else {
        this.parts.unplaced.add(index);
        gone.push(`${firstWords(x.text)} is not sent: the pilot sent it to ${this.givenText(x)}, which this canvas does not have.`);
      }
    });
    if (this.routes.length) this.phase = "route";
    else if (s?.sendingParts || handled.sent.size) this.leaveRoutes(s);
    else {
      this.phase = "failed";
      gone.push("The pilot named no workflow or run of this canvas.");
    }
    notes.push(...this.uncertain(s, handled), ...gone);
    this.routeNote = this.phase === "route" ? notes.join(" ") : "";
    if (this.sendBlocked && this.phase === "failed") notes.push(this.ledgerError);
    if (notes.length && !(this.sendBlocked && this.phase === "route")) this.error = notes.join(" ");
  }

  /** The card of part `index`, the pilot's send `x`, at the place that the pilot gave it. */
  cardOf(x, index) {
    const given = this.givenKey(x);
    return { index, text: x.text, send: x, given, pick: given, options: this.targets(x) };
  }

  /**
   * The note for the part that the ledger has as starting, with nothing in this load that starts it; none once the
   * person knows. With no card left, each part gets it once in each load of the mod.
   */
  uncertain(s, handled) {
    const index = handled.trying, part = this.parts?.sends[index];
    if (!s || !part || s.sendingParts || (s.told?.turn === this.turn && s.told.parts.has(index))) return [];
    if (!this.routes.length) tell(s, this.turn, index);
    const text = `${firstWords(part.text)} may not have started: Agent Flows stopped while it started it. It is not sent again.`;
    this.doubt = { turn: this.turn, index, text, listed: handled.listed };
    return [text];
  }

  /**
   * Takes the note of uncertain() away when ledger `l` shows what became of its part, because another load of the mod got
   * the runner's answer: the part is free again, the turn is handled, or the part alone went from starting to sent. A
   * part that went to sent as another one was claimed keeps its note. True when it took the note away.
   */
  settleDoubt(l) {
    const d = this.doubt;
    if (!d || l.turn < d.turn || (l.turn === d.turn && l.trying === d.index)) return false;
    if (l.turn === d.turn && l.sent?.includes(d.index)) {
      if (l.trying !== null || l.sent.some((x) => x !== d.index && !d.listed?.includes(x))) d.listed = null;
      if (!d.listed) return false;
    }
    this.doubt = null;
    for (const key of ["error", "routeNote"]) this[key] = this[key].split(d.text).map((x) => x.trim()).filter(Boolean).join(" ");
    return true;
  }

  /**
   * Compares the cards with the ledger: a part that another view or another load of the mod sent loses its card, and a
   * part that the runner refused there gets it back, also after the last card went. Builds each card's places again from
   * the runs there are now. A card keeps its place; when that place is gone it goes back to the pilot's, and when that
   * is gone too, the card goes and the note line names it. With no card left, the view goes back to idle, with no write
   * to seen.json. True when something changed. An error of seen.json leaves the cards as they are and stops Send; the
   * next good read lets it go.
   */
  async refreshRoutes(s, on = plain) {
    if (this.routing || s.sendingParts) return false;
    const { phase } = this, shown = phase === "route";
    if (shown && !this.routes.length) {
      this.leaveRoutes(s);
      return true;
    }
    if (!this.runsReady) return false;
    const unread = this.sendBlocked;
    let l;
    try {
      l = await this.ledgerNow(s, on);
    } catch (e) {
      if (e === GONE) throw e;
      this.ledgerFailed(e);
      return false;
    }
    if (this.routing || s.sendingParts || this.phase !== phase) return false;
    const settled = this.settleDoubt(l);
    const handled = handledIn(l, this.turn);
    if (!handled) {
      if (shown) this.leaveRoutes(s);
      this.parts = null;
      return shown || settled;
    }
    const warned = this.repeats().length;
    this.recent = l.recent;
    const look = () => JSON.stringify(this.routes.map((r) => [r.index, r.pick, r.options.map((o) => o.key)]));
    const before = look();
    const known = new Map(this.routes.map((r) => [r.index, r])), left = [], gone = [];
    const { sends, unplaced } = this.parts;
    sends.forEach((x, index) => {
      if (handled.sent.has(index) || unplaced.has(index) || (!known.has(index) && startOf(s, this.turn, index, x.text))) return;
      const r = known.get(index) ?? this.cardOf(x, index);
      r.options = this.targets(x);
      if (!r.options.some((o) => o.key === r.pick)) r.pick = r.given;
      if (r.options.some((o) => o.key === r.pick)) left.push(r);
      else {
        unplaced.add(index);
        gone.push(`${firstWords(r.text)} is not sent: ${this.givenText(x)} is gone.`);
      }
    });
    this.routes = left;
    if (left.length && !shown) Object.assign(this, { phase: "route", status: this.parts.status, again: false, routeNote: "" });
    else if (!left.length && shown && gone.length) this.phase = "failed";
    else if (!left.length && shown) this.leaveRoutes(s);
    const stopped = !left.length || (unread && known.has(handled.trying)) ? this.uncertain(s, handled) : [];
    const said = [...stopped, ...gone].join(" ");
    if (said && this.phase === "route") this.routeNote = [this.routeNote, said].filter(Boolean).join(" ");
    if (said) this.error = shown ? said : [this.error, said].filter(Boolean).join(" ");
    return Boolean(said) || settled || before !== look() || this.repeats().length > 0 || warned > 0;
  }

  /**
   * Sends each part to the place picked for it: a run's node (told now, or a new round), or a new run in a worktree.
   * Each part once: one view of the canvas sends at a time, and a part starts only after this send wrote its claim in
   * seen.json, so a second click, ⌘↵, another view of the canvas, another load of the mod or a reload does not start it
   * again. The button counts the parts sent; `cx` draws the count after each part. A part that fails stays on the cards
   * with the parts after it. The whole turn counts as handled only when this load started each of its parts: another
   * load may still get a refusal for a part that it starts. A send whose wait takes too long ends (see endSend), and its
   * calls that settle after that change nothing. The press that starts the send counts the pilot's answer as seen, before
   * the first read of seen.json; a first press on the repeat warning does not.
   */
  async sendAll(cx = null) {
    this.places = null;
    const s = this.session();
    if (this.routing || !s || s.sendingParts || this.sendBlocked) return;
    if (this.repeats().length && !this.again) {
      this.again = true;
      cx?.notify();
      return;
    }
    const e = this.editor, turn = this.turn;
    const routing = (this.routing = { done: 0, of: this.routes.length });
    const send = (s.sendingParts = new SendAttempt(s, this, turn, routing));
    const { on } = send;
    send.part = this.routes[0] ?? null;
    s.sendWarning = null;
    this.sawAnswer();
    cx?.notify();
    try {
      const handled = handledIn(await on(readLedger(s)), turn);
      this.routes = handled ? this.routes.filter((r) => !handled.sent.has(r.index)) : [];
      routing.of = this.routes.length;
      for (const r of [...this.routes]) {
        const o = r.options.find((x) => x.key === r.pick);
        if (!o) throw new Error(`${firstWords(r.text)} did not start: its place is gone. Move it to another place.`);
        send.part = r;
        send.wait("trying");
        if (!(await on(markPart(s, turn, r.index, "trying", null, send)))) throw new Error(`${firstWords(r.text)} did not start: seen.json lists it as handled.`);
        send.wait("dispatch");
        noteStart(s, turn, r.index, r.text, "open");
        try {
          if (o.run) await on(e.route({ action: "tell", run: o.run, node: o.node, text: r.text }));
          else await on(e.route({ start: { canvas: e.canvasSlug, request: o.request, text: r.text, where: "worktree" } }));
        } catch (err) {
          if (err === GONE) throw err;
          noteStart(s, turn, r.index, r.text, null);
          send.refusal = this.error = `${firstWords(r.text)} did not start: ${err.message}`;
          send.wait("failed");
          await on(markPart(s, turn, r.index, "failed", null, send)).catch((e) => {
            if (e === GONE) throw e;
            tell(s, turn, r.index);
            this.ledgerFailed(e);
            throw new Error(`${send.refusal} ${e.message}`);
          });
          throw new Error(send.refusal);
        } finally {
          e.prepare();
        }
        noteStart(s, turn, r.index, r.text, "started");
        tell(s, turn, r.index);
        this.routes = this.routes.filter((x) => x !== r);
        routing.done += 1;
        send.wait("sent");
        await on(markPart(s, turn, r.index, "sent", o.run ? o : null, send));
        cx?.notify();
      }
      if (this.startedAll(s)) {
        send.wait("handled");
        await on(markSeen(s, turn, send));
      }
      this.leaveRoutes(s);
      if (routing.done) e.flash = sentText(routing.done);
    } catch (err) {
      if (err === GONE) {
        if (send.live()) this.endSend(s, send);
        return;
      }
      if (err instanceof LedgerError) this.ledgerFailed(err);
      if (!this.routes.length) this.leaveRoutes(s);
      throw err;
    } finally {
      if (send.live()) this.closeSend(s, send);
    }
  }

  /**
   * Shows ledger error `e` once and stops Send, until a good read of seen.json compares the cards with it. The cards and
   * their places stay. Any other error is thrown.
   */
  ledgerFailed(e) {
    if (!(e instanceof LedgerError)) throw e;
    if (!this.sendBlocked || this.ledgerError !== e.message || !this.error) {
      this.undrawn = true;
      if (this.ledgerError !== e.message || !this.error) this.error = e.message;
    }
    this.sendBlocked = true;
    this.places = null;
    this.ledgerError = e.message;
  }

  /** Reads the ledger for the view, and lets Send go again after an error. */
  async ledgerNow(s, on = plain) {
    const l = await on(readLedger(s));
    if (this.sendBlocked) {
      this.sendBlocked = false;
      this.undrawn = true;
      if (this.error === this.ledgerError) this.error = "";
      this.ledgerError = "";
    }
    return l;
  }

  /** Counts the time that a send of this canvas waits, from any view's watch and from each poll (see sending.js). */
  countSend(now = Date.now()) {
    this.session()?.sendingParts?.count?.(now);
  }

  /** Takes the send `send` off the session and off the view that owns it, and off nothing newer. */
  closeSend(s, send) {
    if (s.sendingParts === send) s.sendingParts = null;
    if (send.owner.routing === send.routing) send.owner.routing = null;
  }

  /**
   * Ends a send whose wait took too long, from any view of the canvas: what its calls give later changes nothing, and the
   * parts after it wait for a new Send. A part that may not have started gets a warning that every view shows. A part
   * that started gets none, and neither does the mark of the whole turn at the end.
   */
  endSend(s, send) {
    const { owner, stage, part, turn, routing } = send;
    this.closeSend(s, send);
    owner.undrawn = true;
    const text = stuckText(stage, part ? firstWords(part.text) : "The pilot's instructions", send.refusal);
    if (text) {
      s.sendWarning = { turn, part: part?.text ?? "", text };
      if (part && stage !== "read") tell(s, turn, part.index);
    }
    if (owner.turn === turn && owner.phase === "route" && !owner.routes.length) owner.leaveRoutes(s);
    if (!text && routing.done) owner.editor.flash = sentText(routing.done);
  }

  /**
   * The send from another turn in the last minute to the run node a card goes to now, or null: the card then shows the
   * repeat warning, and Send asks for a second click.
   */
  repeatOf(r) {
    const o = r.options?.find((x) => x.key === r.pick);
    if (!o?.run) return null;
    return (this.recent ?? []).filter((x) => x.run === o.run && x.node === o.node && x.turn !== this.turn && Date.now() - x.at < RECENT_MS).sort((a, b) => b.at - a.at)[0] ?? null;
  }

  /** The cards that show the repeat warning. */
  repeats() {
    return (this.routes ?? []).filter((r) => this.repeatOf(r));
  }

  /** Whether no card can go to another place now: a view of the canvas sends the cards, or seen.json gave an error. */
  get cardsFixed() {
    return Boolean(this.routing || this.session()?.sendingParts || this.sendBlocked);
  }

  /** The open dropdown (see `places`), or null. It closes when its card goes, a new turn comes, or the cards are fixed. */
  openMenu() {
    const m = this.places;
    if (m && (this.phase !== "route" || m.turn !== this.turn || !this.routes.includes(m.r) || this.cardsFixed)) this.places = null;
    return this.places;
  }

  /** Opens the dropdown of card `r` at its name, from the press `e` on it. The keys go to the canvas, for Escape, unless you type in the box. */
  openPlaces(r, e) {
    if (this.cardsFixed || !this.routes.includes(r)) return;
    const b = e.bounds ?? { ...e.position, width: 0, height: 0 };
    const from = this.editor.local({ position: b }), to = this.editor.local({ position: { x: b.x + b.width, y: b.y + b.height } });
    this.places = { r, turn: this.turn, at: { ...from, w: to.x - from.x, h: to.y - from.y } };
    if (!this.typing) this.editor.focusCanvas();
  }

  /** Closes the dropdown, with no change to its card. True when there was one. */
  closePlaces() {
    const open = Boolean(this.places);
    this.places = null;
    return open;
  }

  /**
   * Moves card `r` of turn `turn` to the place `key`, and closes the dropdown. A press on what an older draw showed
   * changes nothing: the card or the place is gone, the turn is another one, or the cards are fixed. A move puts Send
   * back, so that the repeat warning asks again.
   */
  moveTo(r, turn, key) {
    this.places = null;
    if (this.phase !== "route" || turn !== this.turn || !this.routes.includes(r) || this.cardsFixed || !r.options.some((o) => o.key === key)) return;
    if (r.pick !== key) this.again = false;
    r.pick = key;
  }

  /** The most that the list of cards takes; past that it scrolls. */
  get cardsMax() {
    return Math.max(160, (this.editor.size?.height ?? 600) * 0.5);
  }

  /** The width of a card's text, in the prompt box of the canvas. */
  cardWidth() {
    return this.boxWidth(this.editor.size ?? { width: 800 }) - 26 - 2 * CARD_PAD;
  }

  /** The text that card `r` shows, `{text, cut}`: its first CARD_LINES lines, or all of it after Show all. */
  cardText(r) {
    const short = cutLines(r.text, CARD_CHAR_W, this.cardWidth(), CARD_LINES);
    return short.cut && r.open ? { text: r.text, cut: true } : short;
  }

  /** The place that the pilot gave card `r`, when the card is at another one: `{text, key}`, with no `key` once that place is gone. */
  movedFrom(r) {
    if (r.pick === r.given) return null;
    const o = r.options.find((x) => x.key === r.given);
    return { text: `The pilot sent it to ${o?.label ?? this.givenText(r.send)}`, key: o?.key ?? null };
  }

  /** About how tall card `r` is, as routeCards draws it. */
  cardHeight(r) {
    const width = this.cardWidth(), lines = (text) => SMALL_H * linesOf(text, WARNING_CHAR_W, width), { text, cut } = this.cardText(r);
    const o = r.options.find((x) => x.key === r.pick), repeat = this.repeatOf(r), moved = this.movedFrom(r);
    const parts = [NAME_H, repeat && lines(repeatText(o, repeat)), moved && (moved.key ? RESTORE_H : SMALL_H), r.send.cut && lines(cutText(r.send.cut)), TEXT_H * linesOf(text, CARD_CHAR_W, width), cut && SMALL_H].filter(Boolean);
    return 18 + parts.reduce((a, h) => a + h, CARD_GAP * (parts.length - 1));
  }

  /**
   * The cards of the sends in the prompt bar: the name of the place where each part goes, which opens the dropdown of
   * the other places, the way back to the pilot's own pick once the card moved, the part's text, and Send.
   */
  routeCards(t) {
    const list = v_flex().id("pilot-routes").gap(CARDS_GAP).max_h(this.cardsMax).overflow_y_scroll();
    const fixed = this.cardsFixed, open = this.openMenu(), turn = this.turn;
    const line = (text, ink) => div().text_size(12).text_color(ink).child(text);
    this.routes.forEach((r, i) => {
      const o = r.options.find((x) => x.key === r.pick) ?? r.options[0];
      const repeat = this.repeatOf(r), moved = this.movedFrom(r), { text, cut } = this.cardText(r);
      const on = open?.r === r, off = fixed || r.options.length < 2;
      const name = h_flex().id(`pilot-route-place-${i}`).w_full().h(NAME_H).flex_none().px(10).gap(8).items_center().rounded(8).border(1)
        .border_color(on ? t.accent : t.border).bg(on ? t.hover : t.background).tooltip(o.label)
        .child(this.placeName(t, o, 600, this.cardWidth() - 40)).child(div().flex_none().text_size(12).text_color(t.muted).child("▾"));
      if (off) name.opacity(0.5);
      else name.cursor_pointer().hover((x) => x.bg(t.hover)).on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.openPlaces(r, e); cx.notify(); });
      list.child(v_flex().id(`pilot-route-${i}`).flex_none().gap(CARD_GAP).px(10).py(8).rounded(8).border(1).border_color(repeat ? t.blocked : t.border)
        .child(name)
        .when(Boolean(repeat), (x) => x.child(line(repeatText(o, repeat), t.blocked)))
        .when(Boolean(moved), (x) => x.child(h_flex().gap(10).items_center()
          .child(div().id(`pilot-route-given-${i}`).flex_1().min_w(0).text_size(12).text_color(t.blocked).whitespace_nowrap().overflow_hidden().text_ellipsis().tooltip(moved?.text ?? "").child(moved?.text ?? ""))
          .when(Boolean(moved?.key), (y) => y.child(button(`pilot-route-restore-${i}`, "Use the pilot's pick", (_e, cx) => { this.moveTo(r, turn, r.given); cx.notify(); }, { small: true, disabled: fixed, tooltip: "Move it back to the place that the pilot gave it" })))))
        .when(Boolean(r.send.cut), (x) => x.child(line(cutText(r.send.cut), t.blocked)))
        .child(div().text_size(12.5).text_color(t.muted).child(text))
        .when(cut, (x) => x.child(h_flex().child(div().id(`pilot-route-text-${i}`).text_size(12).text_color(t.accent).cursor_pointer().child(r.open ? "Show less" : "Show all")
          .on_click((_e, cx) => { r.open = !r.open; cx.notify(); })))));
    });
    const box = v_flex().gap(8).child(list);
    const note = this.againNote(), again = Boolean(note);
    const words = () => div().min_w(0).text_size(12).text_color(t.blocked).child(note.text);
    const label = this.routing ? `Sending ${Math.min(this.routing.done + 1, this.routing.of)} of ${this.routing.of}…` : again ? "Send again  ⌘↵" : `Send ${this.routes.length === 1 ? "it" : this.routes.length === 2 ? "both" : `all ${this.routes.length}`}  ⌘↵`;
    if (note?.own) box.child(words());
    box.child(h_flex().gap(8).justify_end().items_center()
      .when(Boolean(note && !note.own), (x) => x.child(words().flex_1()))
      .child(button("pilot-route-cancel", "Cancel", (_e, cx) => { this.cancelRoutes(); cx.notify(); }, { disabled: Boolean(this.routing) }))
      .child(button("pilot-route-send", label, (_e, cx) => cx.spawn(async (cx) => { await this.sendAll(cx).catch((err) => { this.error = err.message; }); cx.notify(); }), { solid: !again, alert: again, disabled: Boolean(this.routing) || this.sendBlocked, tooltip: this.sendBlocked ? "Send waits until seen.json can be read" : undefined })));
    return box;
  }

  /**
   * The note with Send again, null while Send is not that: `{text, own, h}`. It is beside the buttons, or on its `own`
   * line over them where they leave it less than NOTE_MIN_W. `h` is what it adds to the height of the buttons' row.
   */
  againNote() {
    const repeats = this.repeats();
    if (!this.again || !repeats.length || this.routing) return null;
    const text = againText(repeats.map((r) => r.options.find((o) => o.key === r.pick)));
    const width = this.boxWidth(this.editor.size ?? { width: 800 }) - 26, beside = width - AGAIN_W, own = beside < NOTE_MIN_W;
    const h = SMALL_H * linesOf(text, CARD_CHAR_W, own ? width : beside);
    return { text, own, h: own ? h + 8 : Math.max(0, h - 32) };
  }

  /**
   * The name of place `o` on one line of `width`: the run number and the node, the workflow, which is cut first, and with
   * `tag` "finished" for a finished run, unless that leaves the first part less than 100 px. The first part does not shrink, only stops at the width: Herdr gave a part that
   * may shrink an ellipsis when it had the room.
   */
  placeName(t, o, weight, width, tag = true) {
    const finished = Boolean(tag && o.done && width >= 164), most = width - (finished ? 64 : 0);
    const part = () => div().min_w(0).whitespace_nowrap().overflow_hidden().text_ellipsis().text_size(12.5);
    return h_flex().flex_1().min_w(0).gap(6).items_center()
      .child(part().flex_none().max_w(most).font_weight(weight).child(o.name))
      .child(part().flex_shrink(1).text_color(t.muted).child(o.about))
      .when(finished, (x) => x.child(div().flex_none().text_size(12.5).text_color(t.muted).child("· finished")));
  }

  /**
   * The dropdown of a card's places over the canvas, null while none is open: the pilot's pick first, with a mark, ✓ at
   * the place the card has now, and the finished runs last under a heading. Herdr asks only for the rows on the screen,
   * so its work does not grow with the runs. A press outside only closes it.
   */
  placeMenu(t, size) {
    const m = this.openMenu();
    if (!m) return null;
    const { r, turn } = m, rows = placeRows(r.options), box = placeBox(m.at, rows, size), tall = rows.reduce((a, x) => a + x.h, 0), room = box.h - MENU_PAD;
    const row = ({ key, h, o }) => {
      if (!o) return h_flex().w_full().h(h).px(10).items_center().text_size(11).text_color(t.muted).child("Finished runs");
      return h_flex().w_full().h(h).px(10).gap(8).items_center().rounded(6).cursor_pointer().when(key === r.pick, (x) => x.bg(t.hover)).hover((x) => x.bg(t.hover)).tooltip(o.label)
        .child(div().w(12).flex_none().text_size(12).child(key === r.pick ? "✓" : ""))
        .child(this.placeName(t, o, 500, box.w - 54 - (key === r.given ? 70 : 0), key === r.given))
        .when(key === r.given, (x) => x.child(div().flex_none().text_size(11).text_color(t.accent).child("Pilot's pick")));
    };
    const list = this.editor.popup(t, "pilot-places", box, box.w, box.h).h(box.h)
      .child(div().relative().w_full().h(room)
        .child(v_virtual_list("pilot-places-list", rows.length, rows.map((x) => x.h), (i) => rows[i].key, (range) => rows.slice(range.start, range.end).map(row)).size_full()
          .on_item_click((key, cx) => { if (key !== "finished") this.moveTo(r, turn, key); cx.notify(); }))
        .when(tall > room, (x) => x.child(Scrollbar.vertical("pilot-places-list").absolute().inset_0())));
    const close = (_e, cx) => { cx.stop_propagation(); this.closePlaces(); cx.notify(); };
    return div().id("pilot-places-out").absolute().inset_0().on_mouse_down("left", close).on_mouse_down("right", close).on_scroll_wheel((_e, cx) => cx.stop_propagation()).child(list);
  }

  /**
   * Shows the pilot's last result or resumes tracking an in-progress turn when nobody handled it yet: a finished turn
   * from while no tab followed it, an active live `status.json` `state: "working"` turn, or an unhandled hand-off
   * share (`agent-flows.pilot.<canvas>`, checked via `seen.json` rather than `handedAt`). A handled turn is in
   * `seen.json` in the pilot's folder.
   */
  async pending(s, on = plain) {
    const st = parseStatus(await on(readText(s.paths.status)));
    if (st?.state === "done" && st.turn && handledIn(await this.ledgerNow(s, on), st.turn)) {
      Object.assign(this, { turn: st.turn, status: st, request: "The pilot's last result", error: "", started: Date.now() });
      this.seenTurn = Math.max(this.seenTurn ?? 0, st.turn);
      if (st.drafts.length && !st.workflow) {
        await this.loadBatch(st.drafts, on);
        return true;
      }
      if (st.sends.length && !st.workflow) {
        await this.routeSends(st.sends, s, on);
        return this.phase !== "idle";
      }
      if (st.workflow && (await on(s.draft(st.workflow))) !== null) {
        await this.loadDraft(st.workflow, on);
        this.review();
        return true;
      }
    }
    const info = s.info ? await on(s.info(false, null, on).catch(() => null)) : null;
    const live = info?.state === "live";
    const handed = this.editor.canvasSlug ? shared(sharedKey(`pilot.${this.editor.canvasSlug}`)) : null;
    if (st?.state === "working" && st.turn && live && handledIn(await this.ledgerNow(s, on), st.turn)) {
      const active = info.status === "working" || info.status === "blocked" || info.status === null || (s.sentAt && Date.now() - s.sentAt < 10000);
      if (active) {
        const req = handed?.turn === st.turn ? `From ${handed.from}: ${handed.request}` : "";
        if (handed?.turn === st.turn && handed.at) this.handedAt = Math.max(this.handedAt ?? 0, handed.at);
        Object.assign(this, { phase: "working", turn: st.turn, replaced: null, request: req, error: "", status: st, draft: null, base: null, slug: null, changes: [], kept: new Set(), started: Date.now() });
        this.seenTurn = Math.max(this.seenTurn ?? 0, st.turn);
        s.turn = Math.max(s.turn ?? 0, st.turn);
        this.pendingOpen = false;
        if (st.workflow) await this.loadDraft(st.workflow, on);
        return true;
      }
      Object.assign(this, { turn: st.turn, rested: { turn: st.turn, started: null, over: true } });
    }
    if (handed && Number.isInteger(handed.turn) && handed.turn > 0 && handledIn(await this.ledgerNow(s, on), handed.turn)) {
      if (live || s.starting) {
        const still = Boolean(s.starting) || info.status === "working" || info.status === "blocked" || info.status === null || (s.sentAt && Date.now() - s.sentAt < 10000) || (Date.now() - (handed.at ?? 0) < 10000);
        if (still) {
          this.handedAt = Math.max(this.handedAt ?? 0, handed.at ?? 0);
          Object.assign(this, { phase: "working", turn: handed.turn, replaced: null, request: `From ${handed.from}: ${handed.request}`, error: "", status: null, draft: null, base: null, slug: null, changes: [], kept: new Set(), started: handed.at || Date.now() });
          this.seenTurn = Math.max(this.seenTurn ?? 0, handed.turn);
          s.turn = Math.max(s.turn ?? 0, handed.turn);
          return true;
        }
      }
    }
    return false;
  }

  reset() {
    const s = this.session();
    if (s && this.turn) {
      this.pendingChecked = true;
      markSeen(s, this.turn).catch((e) => { if (e instanceof LedgerError) this.ledgerFailed(e); });
    }
    this.toIdle();
  }

  /** What Cancel and Esc do on the cards: the turn counts as handled with no send, and the warning of an ended send goes. */
  cancelRoutes() {
    const s = this.session();
    if (s) s.sendWarning = null;
    this.reset();
  }

  /** True when the runner started each part of the turn for this load of the mod. */
  startedAll(s) {
    return Boolean(this.parts) && this.parts.sends.every((x, i) => startOf(s, this.turn, i, x.text) === "started");
  }

  /**
   * Puts the view back to idle when no card is left, with no write to seen.json. The polls go on to compare the parts
   * with the ledger (see refreshRoutes), unless this load started them all: then none can come back.
   */
  leaveRoutes(s) {
    const parts = this.startedAll(s) ? null : this.parts;
    this.toIdle();
    this.parts = parts;
    this.pendingChecked = true;
  }

  /** Puts the view back to idle, with no write to seen.json. */
  toIdle() {
    Object.assign(this, { phase: "idle", status: null, draft: null, base: null, slug: null, changes: [], kept: new Set(), error: "", routes: [], batch: [], routeNote: "", replaced: null, rested: null, parts: null, doubt: null, places: null, reviewNote: null, raw: null, origin: null, baseProblem: "", conflicts: [], taken: new Map() });
  }

  // ---- drawing ----------------------------------------------------------------------------------------------------

  /** The pilot's state in a few words, its color, and whether it needs a dot on the Pilot tab and button. */
  stateWords(t) {
    const live = this.live;
    if (live?.state === "asks") return { text: "Waits for you · a question", ink: t.blocked, dot: true };
    if (live?.state === "plan") return { text: "A plan waits for Start", ink: t.blocked, dot: true };
    if (openPrompt(live)) return { text: "Waits for you", ink: t.blocked, dot: true, chat: true };
    if (live?.state === "waits") return { text: `Waits for you${live.text ? ` · ${live.text}` : ""}`, ink: t.blocked, dot: true, chat: true };
    const api = this.apiWords(t);
    if (api) return api;
    if (this.agent === "blocked") return { text: "Waits for you", ink: t.blocked, dot: true, chat: true };
    if (this.sending || this.session()?.starting) return { text: "Starting the pilot", ink: t.working ?? t.blocked, dot: true };
    if (this.restartNeeded) return { text: "The new pilot starts with your next message", ink: t.accent, dot: true };
    const tool = live?.state === "working" && live.text ? ` · ${live.text}` : "";
    if (this.phase === "review") return { text: "A draft waits for you on the canvas", ink: t.accent, dot: true };
    if (this.phase === "route") return { text: "Instructions wait for you to send them", ink: t.accent, dot: true };
    if (this.phase === "batch" || this.phase === "batch-view") return { text: "Canvas drafts wait for you", ink: t.accent, dot: true };
    if (this.result === "stopped") return { text: "Stopped", ink: t.muted, dot: true };
    if (this.result === "background") {
      const from = this.phase === "working" ? this.started : this.rested?.turn === this.turn ? this.rested.started : null;
      return { text: `Working in background${from ? ` · ${clock(Date.now() - from)}` : ""}`, ink: t.working ?? t.blocked, dot: true };
    }
    if (this.phase === "working") return this.turn ? { text: `Working · ${clock(Date.now() - (this.started ?? Date.now()))}${tool}`, ink: t.working ?? t.blocked, dot: true } : { text: "Starting", ink: t.working ?? t.blocked, dot: true };
    if (this.agent === "working" || live?.state === "working") return { text: `Working${tool}`, ink: t.working ?? t.blocked, dot: true };
    if (this.unread) return { text: `New answer · ${firstLine(live.text)}`, ink: t.accent, dot: true, chat: true };
    if (this.phase === "failed") return { text: "The last request failed", ink: t.blocked, dot: false };
    return { text: this.session()?.terminal ? "Idle" : "Not started", ink: t.muted, dot: false };
  }

  /**
   * The pilot's state when it waits on the API: "↻ Retrying 3/10 in 20s · API Error 529 Overloaded", "◷ Limit reached ·
   * resets 9:20am, then the pilot goes on", "✕ Stopped on an API error · <error>", "✕ Weekly limit reached · resets
   * Dec 24 at 5pm", "◌ No output for 14 min · last: Bash: npm test". A stop gets Try again (`retry`), a retry and no
   * output get Stop (`stop`). Null for any other state.
   */
  apiWords(t) {
    const live = this.live, a = live?.agent;
    if ((live?.state !== "error" && live?.state !== "stuck") || !a) return null;
    const working = t.working ?? t.blocked;
    if (a.kind === "error") return { text: `✕ Stopped on an API error · ${shortError(a.text)}`, ink: t.blocked, dot: true, retry: true, wide: true };
    if (a.kind === "limit" && !a.waits) return { text: `✕ ${limitName(a.text)}${a.resets ? ` · resets ${a.resets}` : ""}`, ink: t.blocked, dot: true, retry: true, wide: true };
    if (a.kind === "limit") return { text: `◷ Limit reached${a.resets ? ` · resets ${a.resets}, then the pilot goes on` : ""}`, ink: working, dot: true, wide: true };
    if (a.kind === "retrying") {
      const what = /^api/i.test(a.text) ? a.text : `API Error ${a.text}`;
      return { text: `↻ Retrying ${a.attempt}${a.max ? `/${a.max}` : ""}${a.wait != null ? ` in ${a.wait}s` : ""} · ${what}`, ink: working, dot: true, stop: true, wide: true };
    }
    if (a.kind === "quiet") return { text: `◌ No output for ${a.minutes} min${a.last ? ` · last: ${a.last}` : ""}`, ink: working, dot: true, stop: true, wide: true };
    return null;
  }

  /**
   * The tabs of this canvas that draw it: its tabs (see canvasTabs) with a pane of this mod. A view cannot read its
   * own pane, so with 2 tabs of one canvas in its space, this view is in one of them.
   */
  modTabs() {
    const e = this.editor, all = panes() ?? [];
    return canvasTabs(e.spaces, e.history.now).filter((t) => all.some((p) => p.tab === t.id && p.mod === MOD));
  }

  /** The canvas's pane in the first of its tabs (see modTabs), or null. */
  modPane() {
    const tab = this.modTabs()[0];
    return tab ? (panes() ?? []).find((p) => p.tab === tab.id && p.mod === MOD)?.pane ?? null : null;
  }

  /** Opens the pilot's chat dialog, starting the pilot first when it is not running. */
  showTerminal(cx) {
    this.sawAnswer();
    cx.spawn(async (cx) => {
      try {
        const s = this.session();
        const rt = this.setting?.runtime || "claude";
        if (s) await openChat({ terminal: await s.launch(cx), title: "Pilot", sub: `${runtimeOf(rt)?.name ?? "Claude Code"}${this.setting?.model ? ` · ${this.setting.model}` : ""} · this canvas's pilot`, runtime: rt, pilot: true, canvas: this.editor.canvasSlug ?? "" }, cx);
      } catch (e) {
        this.editor.flash = `The pilot did not show: ${e.message}`;
      }
      cx.notify();
    });
  }


  /** The space note for the review bar from `merged`, `{text, color}`, or null when no space note applies. */
  reviewSpaceNote(t, merged = this.merged()) {
    const other = this.slug !== this.editor.slug;
    const moved = Boolean(this.base && !other && this.changes.some((c) => c.id === "flow:space") && this.kept.has("flow:space"));
    const at = runSpace(merged, this.editor.spaces, { exact: moved || other });
    if (!at) return { text: "no space: it saves as a template", color: t.blocked };
    if (!at.id) return { text: `Makes the space ${at.name} in ${at.folder || "no folder"}${moved ? ", and moves the canvas tab there" : other ? ", and a canvas tab there" : ""}`, color: t.accent };
    if (other) return { text: `New canvas in ${at.name}, folder ${merged.folder || at.folder}`, color: t.accent };
    if (moved) return { text: `Moves the canvas tab to ${at.name}`, color: t.accent };
    return null;
  }

  /** Layout geometry for the review bar and the top offset of the change list below it. */
  reviewBarLayout(t, problems, size = this.editor.size ?? { width: 800, height: 600 }, merged = this.merged()) {
    const fresh = !this.base;
    const title = fresh ? "Pilot draft: new canvas" : `Pilot draft for ${this.base.name}`;
    const note = this.reviewSpaceNote(t, merged);
    const kept = this.hasList ? `${this.kept.size} of ${this.changes.length} kept` : "";
    const checkText = problems.length ? `${problems.length} problem${problems.length === 1 ? "" : "s"}` : "check passes";
    const keepLabel = `${fresh ? "Save canvas" : "Keep"}  ⌘↵`;
    const bar = reviewLayout(size?.width, { title, fresh, note: note?.text ?? "", kept, check: checkText, keepLabel });
    const items = this.about(t, problems, merged), message = this.message(t);
    let width = items.length ? aboutLayout(bar.maxW, bar.mainW, items).w : bar.mainW;
    if (message) {
      Object.assign(message, messageLayout(bar.maxW, width, message.text, message.actions));
      width = message.w;
    }
    const about = items.length ? { items, ...aboutLayout(bar.maxW, width, items) } : null;
    return { fresh, title, note, kept, checkText, keepLabel, ...bar, about, message, top: bar.top + (about?.h ?? 0) + (message?.h ?? 0) };
  }

  /** Whether the review shows the list of changes: a new canvas with nothing but Requests has no change to list. */
  get hasList() { return this.phase === "review" && Boolean(this.base || this.changes.length); }

  /**
   * What the bar says about a new canvas with no kept change, as `[{text, color, max}]`. With no change to list: what
   * the canvas is, or its problems, and what the pilot left out. After Drop all: what Save canvas saves. Else empty.
   */
  about(t, problems, merged = this.merged()) {
    if (this.base || this.kept.size) return [];
    const n = merged.nodes.filter((x) => x.kind === "request").length;
    if (this.changes.length) {
      return [{ text: `Nothing is kept. ${problems.length ? "Save canvas is off until the check passes." : `Save canvas saves only the ${n === 1 ? "Request" : `${n} Requests`}.`}`, color: t.foreground }];
    }
    const out = problems.length ? problems.slice(0, 3).map((p) => ({ text: `▲ ${p.text}`, color: t.blocked }))
      : [{ text: n === 1 ? "New blank canvas" : `New canvas with ${n} Requests`, color: t.foreground }];
    if (this.status?.leftOut) out.push({ text: `Left out: ${this.status.leftOut}`, color: t.muted, max: LEFT_LINES });
    return out;
  }

  /** The room that the editor's fit() leaves at the top: in a review, for all rows of the bar and the pins over the nodes. */
  barBottom() {
    if (this.phase !== "review") return 70;
    const merged = this.merged();
    return this.reviewBarLayout({}, check(merged), undefined, merged).top + 8;
  }

  /**
   * Whether this is a review of a saved canvas while the editor has edits, or workflow deletes, that wait for Save. Keep
   * writes the draft over the canvas file and opens it again, which would lose them.
   */
  get unsaved() {
    const e = this.editor;
    return this.phase === "review" && Boolean(this.base) && Boolean(e.dirty || e.deletes?.pending.length);
  }

  /** Whether a Save, one of its questions, Keep or Discard is under way: the bar's buttons wait for it. */
  get held() {
    const e = this.editor;
    return Boolean(this.acting || e.saves || e.saving || e.deletes?.open || e.conflict?.open);
  }

  /**
   * Whether the review has something to write: a change you keep, or a new canvas that passes the check, which is
   * saved with only its Requests when no change is kept. The Save canvas button and ⌘↵ both ask this.
   */
  get hasKeep() {
    if (this.kept.size) return true;
    return this.phase === "review" && !this.base && Boolean(this.draft) && !check(this.merged()).length;
  }

  /** Whether Keep may run now: the button and ⌘↵ do nothing else. */
  get canKeep() { return this.hasKeep && !this.unsaved && !this.held; }

  /**
   * The message line of the review bar, `{text, color, actions}`, or null: why Keep, Discard or Save failed, then
   * the Save under way, then the unsaved edits, then what the last Save says. `actions` is true while there are unsaved
   * edits: the line then has Undo edits and Save edits.
   */
  message(t) {
    const e = this.editor, actions = this.unsaved;
    const problem = this.error || (this.reviewNote?.bad ? this.reviewNote.text : "");
    if (problem) return { text: `▲ ${problem}`, color: t.blocked, actions };
    if (e.saves || e.saving) return { text: e.flash.startsWith("Saved.") ? e.flash : "Saving…", color: t.muted, actions: false };
    if (actions) return { text: ["▲ You have unsaved edits on this canvas.", ...(e.deletes?.lines() ?? []), "Save or undo them, then Keep works."].join(" "), color: t.foreground, actions };
    if (this.reviewNote?.text) return { text: this.reviewNote.text, color: t.muted, actions: false };
    return null;
  }

  /** The element of the bar's lines about a new canvas, `a`, as reviewBarLayout measured them. */
  aboutLines(t, a) {
    return v_flex().id("pilot-review-about").w_full().min_w(0).pt(8).border_t(1).border_color(t.border).gap(2)
      .children(a.items.map((x, i) => {
        const line = div().id(`pilot-review-about-${i}`).w_full().min_w(0).text_size(12.5).line_height(1.44).text_color(x.color).child(a.texts[i]);
        return a.texts[i] === x.text ? line : line.tooltip(x.text);
      }));
  }

  /** The element of the bar's message line `m`, as reviewBarLayout measured it. */
  messageLine(t, m) {
    const words = div().min_w(0).text_size(12.5).line_height(1.44).text_color(m.color).child(m.text);
    const line = (m.below ? v_flex() : h_flex().items_center()).id("pilot-review-message").w_full().min_w(0).pt(8).border_t(1).border_color(t.border).gap(m.below ? 6 : 10)
      .child(m.below ? words.w_full() : words.flex_1());
    if (!m.actions) return line;
    const [undo, save] = EDIT_BUTTONS, disabled = this.held;
    return line.child(h_flex().gap(10).flex_none().justify_end()
      .child(button("pilot-undo-edits", undo, (_e, cx) => this.doUndo(cx), { small: true, disabled, tooltip: "Puts the canvas back as it was saved" }))
      .child(button("pilot-save-edits", save, (_e, cx) => this.doSave(cx), { small: true, disabled, tooltip: "Saves your edits, then compares the draft with them again" })));
  }

  /** The bar over the canvas during the review: what the draft is, how many changes you keep, Keep and Discard. */
  reviewBar(t, problems, size = this.editor.size ?? { width: 800, height: 600 }) {
    const L = this.reviewBarLayout(t, problems, size);
    const head = h_flex().gap(10).items_center().min_w(0)
      .child(agentIcon(t, this.setting?.runtime, 16))
      .child(div().min_w(0).overflow_hidden().text_ellipsis().whitespace_nowrap().tooltip(L.title).text_size(13).font_weight(600).child(L.title));
    if (L.fresh) {
      head.child(div().flex_none().text_size(12.5).text_color(t.muted).child("Name"))
        .child(h_flex().w(170).h(28).px(8).flex_none().items_center().rounded(6).bg(t.canvas ?? t.background).border(1).border_color(t.border).text_size(13).child(drawInput(this.name, () => hintText(this.boxes.last("name") || this.draft?.name))));
    }
    const noteEl = L.note
      ? div().id("pilot-review-note").min_w(0).overflow_hidden().text_ellipsis().whitespace_nowrap().tooltip(L.note.text).text_size(12.5).text_color(L.note.color).child(L.note.text)
      : null;
    const actions = h_flex().gap(10).items_center().flex_none()
      .children(L.hideKept || !L.kept ? [] : [div().whitespace_nowrap().text_size(12.5).text_color(t.muted).child(L.kept)])
      .children(L.hideCheck ? [] : [div().whitespace_nowrap().text_size(12.5).text_color(problems.length ? t.blocked : t.ansi2 ?? t.done).child(L.checkText)])
      .child(button("pilot-keep", L.keepLabel, (_e, cx) => this.doKeep(cx), { solid: true, disabled: !this.canKeep, tooltip: this.unsaved ? "Save or undo your edits first" : undefined }))
      .child(button("pilot-discard", "Discard  esc", (_e, cx) => this.doDiscard(cx), { disabled: this.held }));
    let bar;
    if (L.rows === 1 && !L.message && !L.about) {
      bar = h_flex().id("pilot-review-bar").gap(10).px(14).py(8).max_w(L.maxW).min_w(0).overflow_hidden().rounded(10).bg(t.popover ?? t.background).border(1).border_color(t.accent).shadow_lg().items_center()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(head);
      if (noteEl) bar.child(noteEl);
      bar.child(actions);
    } else {
      bar = v_flex().id("pilot-review-bar").gap(6).px(14).py(8).max_w(L.maxW).min_w(0).overflow_hidden().rounded(10).bg(t.popover ?? t.background).border(1).border_color(t.accent).shadow_lg()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation());
      if (L.message || L.about) bar.w((L.message ?? L.about).w);
      if (L.rows === 1) bar.child(h_flex().gap(10).items_center().min_w(0).child(head).children(noteEl ? [noteEl] : []).child(div().flex_1()).child(actions));
      else if (L.splitMain) {
        bar.child(head);
        if (noteEl) bar.child(noteEl);
        bar.child(h_flex().justify_end().child(actions));
      } else {
        bar.child(h_flex().gap(10).items_center().min_w(0).child(head.flex_1()).child(actions));
        if (noteEl) bar.child(noteEl);
      }
      if (L.about) bar.child(this.aboutLines(t, L.about));
      if (L.message) bar.child(this.messageLine(t, L.message));
    }
    return h_flex().absolute().left(0).right(0).top(10).px(14).justify_center().child(bar);
  }

  /** Runs Keep or Discard for a click, one at a time: the bar's old message goes, and an error shows there. */
  act(name, work, cx) {
    if (this.held) return;
    this.acting = name;
    this.error = "";
    this.reviewNote = null;
    cx.notify?.();
    cx.spawn(async (cx) => {
      try {
        await work(cx);
      } catch (e) {
        this.error = e.message;
      } finally {
        this.acting = "";
      }
      cx.notify();
    });
  }

  doKeep(cx) {
    if (this.canKeep) this.act("keep", (cx) => this.keep(cx), cx);
  }

  /** Undo edits on the bar: the canvas goes back to its saved state, and the draft stays. */
  doUndo(cx) { this.act("undo", () => this.editor.restoreSaved(), cx); }

  /** Save edits on the bar: the editor's own Save, with its questions. */
  doSave(cx) {
    this.act("save", (cx) => {
      this.acting = "";
      return this.editor.saveAndSay(cx);
    }, cx);
  }

  doDiscard(cx) { this.act("discard", () => this.discard(), cx); }

  /** The list of changes on the right: a numbered pin, what changed and why, and Keep or Drop for each. */
  changeList(t, size, problems, top = 70) {
    const shown = this.display();
    const col = v_flex().id("pilot-changes").absolute().right(14).top(top).w(Math.max(240, Math.min(370, size.width - 28))).max_h(Math.max(200, size.height - top - this.boxHeight() - 30)).overflow_y_scroll()
      .p(12).gap(0).rounded(10).bg(t.popover ?? t.background).border(1).border_color(t.border).shadow_lg()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_scroll_wheel((_e, cx) => cx.stop_propagation());
    const all = this.kept.size === this.changes.length;
    col.child(h_flex().items_center().pb(8)
      .child(div().flex_1().text_size(13).font_weight(600).child(`${this.changes.length} change${this.changes.length === 1 ? "" : "s"}`))
      .child(button("pilot-all", all ? "Drop all" : "Keep all", (_e, cx) => { this.keepOnly(all ? [] : this.changes.map((c) => c.id)); cx.notify(); })));
    this.changes.forEach((c, i) => {
      const on = this.kept.has(c.id);
      const mark = (c.node ? shown?.nodes.get(c.node) : shown?.wires.get(c.wire)) ?? null;
      const ink = on ? PilotView.markStyle(t, mark?.mark ?? (pinless(c) ? "changed" : null))?.ink ?? t.muted : t.dim ?? t.muted;
      const why = reasonFor(c, this.status?.reasons);
      const save = c.kind === "add-node" && this.status?.saveNodes.includes(c.node) ? " Keep also saves it to Your nodes." : "";
      col.child(h_flex().id(`pilot-change-${i}`).gap(10).py(10).items_start().border_t(1).border_color(t.border).opacity(on ? 1 : 0.65)
        .child(div().w(22).h(22).flex_none().rounded(11).bg(ink).text_color(t.background).text_size(11.5).font_weight(700).flex().items_center().justify_center().child(pinless(c) ? "·" : String(shown?.pins.get(c.id) ?? "")))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().text_size(12.5).font_weight(500).child(changeTitle(c, this.base, this.draft)))
          .when(Boolean(why || save), (x) => x.child(div().text_size(12).text_color(t.muted).child(`${why}${save}`))))
        .child(h_flex().flex_none()
          .child(button(`pilot-keep-${i}`, "Keep", (_e, cx) => { this.keepOnly([...this.kept, c.id]); cx.notify(); }, { solid: on }))
          .child(button(`pilot-drop-${i}`, "Drop", (_e, cx) => { this.keepOnly([...this.kept].filter((id) => id !== c.id)); cx.notify(); }, { solid: !on, danger: on }))));
    });
    this.conflicts.forEach((c, i) => {
      col.child(h_flex().id(`pilot-conflict-${i}`).gap(10).py(10).items_start().border_t(1).border_color(t.border).opacity(0.65)
        .child(div().w(22).h(22).flex_none().rounded(11).bg(t.dim ?? t.muted).text_color(t.background).text_size(11.5).font_weight(700).flex().items_center().justify_center().child("·"))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().text_size(12.5).font_weight(500).child(changeTitle(c.change, this.base, this.raw)))
          .child(div().text_size(12).text_color(t.muted).child("You saved something else here, so yours stays. Keep takes the pilot's.")))
        .child(h_flex().flex_none()
          .child(button(`pilot-take-${i}`, "Keep", (_e, cx) => { this.take(c); cx.notify(); }))
          .child(button(`pilot-leave-${i}`, "Drop", () => {}, { solid: true }))));
    });
    const foot = v_flex().gap(4).pt(10).border_t(1).border_color(t.border).text_size(12);
    if (problems.length) problems.slice(0, 3).forEach((p) => foot.child(div().text_color(t.blocked).child(`▲ ${p.text}`)));
    else foot.child(div().text_color(t.muted).child("✓ Check passes."));
    if (this.status?.leftOut) foot.child(div().text_color(t.muted).child(`Left out: ${this.status.leftOut}`));
    const gone = this.deleteLine();
    if (gone) {
      const red = PilotView.markStyle(t, "removed").ink;
      foot.child(h_flex().id("pilot-deletes").gap(6).items_start().mt(4).px(10).py(8).rounded(8).border(1).border_color(red)
        .child(div().flex_none().text_color(red).child("▲"))
        .child(v_flex().flex_1().min_w(0).gap(2).child(div().text_color(red).child(gone.text)).when(Boolean(gone.rest), (x) => x.child(div().text_color(t.muted).child(gone.rest)))));
    }
    return col.child(foot);
  }

  /** What the view draws over the canvas. */
  overlays(t, size) {
    const out = [];
    if (this.phase === "batch-view") out.push(this.previewBar(t));
    if (this.phase === "review") {
      const merged = this.merged();
      const problems = check(merged);
      const { top } = this.reviewBarLayout(t, problems, size, merged);
      out.push(this.reviewBar(t, problems, size));
      if (this.hasList) out.push(this.changeList(t, size, problems, top));
    }
    if (this.phase === "batch") out.push(this.batchDialog(t));
    if (this.phase !== "batch") out.push(this.promptBox(t, this.boxWidth(size)));
    const places = this.placeMenu(t, size);
    if (places) out.push(places);
    return out;
  }

  /**
   * The prompt box under the canvas: the instructions to send when the pilot wrote some, the pilot's state with Chat,
   * which opens or hides its session on the right, the images pasted with ⌘V as tiles, and the input with Send, or
   * Queue while the pilot works. Send gives the pilot the text, then each image's path.
   */
  /**
   * True while the prompt box shows in full: under the pointer, while you type, while it holds text or an image, while
   * the pilot works or needs you, and while a draft or instructions wait for you. Otherwise it is one dim line.
   */
  boxFull(st) {
    return Boolean(this.boxHover || this.typing || textIn(this.input).trim() || this.images.length || st.dot || this.phase === "failed" || this.error || this.warning);
  }

  /** The warning of a send that ended with no answer, or "": each view of the canvas shows it until the next Send or Cancel. */
  get warning() { return this.session()?.sendWarning?.text ?? ""; }

  /**
   * The error that the cards' box shows, or "": the canvas draws no note line while the cards lock it. None when the
   * box's note or the warning has the same text.
   */
  get routeError() {
    const said = this.error.replace(/\.$/, "");
    return this.phase === "route" && said && !`${this.routeNote ?? ""} ${this.warning}`.includes(said) ? this.error : "";
  }

  promptBox(t, width) {
    const st = this.stateWords(t);
    const full = this.boxFull(st);
    const box = v_flex().id("pilot-box").w_full().max_w(BOX_MAX).min_w(0).overflow_hidden().gap(8).p(this.phase === "route" ? 12 : 0).rounded(this.phase === "route" || this.images.length ? 14 : 22)
      .bg(t.popover ?? t.background).border(1).border_color(this.phase === "route" ? t.accent : t.border).when(full, (x) => x.shadow_lg()).opacity(full ? 1 : 0.5)
      .on_hover((h, cx) => { this.boxHover = h; cx.notify(); })
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_scroll_wheel((_e, cx) => cx.stop_propagation());
    const warning = this.warning;
    if (warning) {
      box.rounded(14).child(div().id("pilot-send-warning").text_size(12).text_color(t.blocked).when(!this.boxPad(), (x) => x.px(14).pt(10)).child(warning));
    }
    if (this.phase === "route") {
      box.child(div().text_size(13).font_weight(600).child(CARDS_TITLE));
      if (this.routeNote) box.child(div().text_size(12).text_color(t.blocked).child(this.routeNote));
      if (this.routeError) box.child(div().id("pilot-route-error").text_size(12).text_color(t.blocked).child(this.routeError));
      box.child(this.routeCards(t));
    }
    const ask = this.phase !== "route" ? this.askPanel(t, width - 26) : null;
    if (ask) box.p(12).rounded(14).border_color(t.blocked).child(ask);
    else if (st.retry) box.border_color(t.blocked);
    if (this.images.length) box.child(this.imageTiles(t, !ask && this.phase !== "route"));
    const name = `${runtimeOf(this.setting?.runtime ?? "claude")?.name ?? "Claude Code"}${this.setting?.model ? ` · ${this.setting.model}` : ""}`;
    const typed = this.boxes.read("input");
    const send = typed !== null && (typed.trim() || this.images.length) ? (this.working ? "Queue" : "Send") : "";
    const shows = full && Boolean(st.text) && (st.dot || this.phase === "failed");
    const fit = boxRow(width, { pad: ask || this.phase === "route" ? 12 : 0, full, state: shows, retry: full && st.retry, stop: full && st.stop, chat: (st.chat || st.retry) && !ask, send, wide: st.wide });
    const stacked = this.multiLine && fit.stack;
    const stateFree = shows && !fit.above ? fit.stateMax - Math.min(fit.stateMax, Math.ceil(String(st.text).length * STATE_CHAR_W)) : 0;
    this.lastRow = { box: width, field: fit.width + stateFree };
    this.boxLine = fit.above;
    if (fit.above || stacked) box.rounded(14);
    const stateParts = [];
    if (shows) stateParts.push(div().id("pilot-state").tooltip(st.text).min_w(0).text_size(12).text_color(st.ink).whitespace_nowrap().overflow_hidden().text_ellipsis()
      .when(fit.above, (x) => x.flex_1()).when(!fit.above, (x) => x.flex_none().max_w(fit.stateMax)).child(st.text));
    if (full && st.retry) stateParts.push(button("pilot-try-again", "Try again", (_e, cx) => this.tryAgain(cx), { down: true, small: true, tooltip: "Type a message that asks the pilot to try the API again" }));
    if (full && st.stop) stateParts.push(button("pilot-stop", "Stop", (_e, cx) => this.stopTurn(cx), { down: true, small: true, tooltip: "Press Esc in the pilot's terminal" }));
    if (fit.above && stateParts.length) {
      const line = h_flex().id("pilot-state-line").h(34).pt(8).pl(14).pr(6).gap(8).items_center().min_w(0);
      if (shows) line.child(div().w(6).h(6).flex_none().rounded(3).bg(st.ink));
      stateParts.forEach((p) => line.child(p));
      box.child(line);
    }
    if (stacked) box.child(this.field(0).w_full().pl(14).pr(10).pt(12));
    const band = () => h_flex().flex_none().h(stacked ? 40 : 42).gap(8).items_center().min_w(0);
    const row = h_flex().pl(14).pr(5).gap(8).items_end().min_w(0)
      .child(band().id("pilot-agent").self_start().tooltip(`Pilot · ${name}`).child(agentIcon(t, this.setting?.runtime, 16)));
    if (!stacked) row.child(this.field(fit.field).py(FIELD_PAD_Y));
    if (stacked) row.child(div().id("pilot-row-gap").flex_1());
    const buttons = band().id("pilot-buttons");
    if (!fit.above) stateParts.forEach((p) => buttons.child(p));
    if (fit.gear) buttons.child(iconButton("pilot-gear", "gear", "The pilot's settings", () => this.editor.openPilotSettings()));
    if (fit.chat === "button") buttons.child(button("pilot-chat-now", "Chat", (_e, cx) => this.showTerminal(cx), { down: true, small: true }));
    else if (fit.chat === "icon") buttons.child(iconButton("pilot-chat", "chat", "Chat", (_e, cx) => this.showTerminal(cx)));
    if (send) buttons.child(button("pilot-send", send, (_e, cx) => this.send(cx), { solid: true, down: true, tooltip: this.working ? "The pilot reads it when this turn ends" : "Send it to the pilot (Enter)" }));
    box.child(row.child(buttons));
    return v_flex().absolute().left(0).right(0).bottom(14).px(12).items_center().gap(8).child(box);
  }

  /**
   * True when the text takes the full width of the box, over a row with the agent icon, the state and the buttons: in a
   * box `width` wide that is too narrow for the field in the row (boxRow's `stack`), at every line count. Else the field
   * grows up beside the buttons, which stay on its last line, and the agent icon stays on its first line.
   */
  stacked(width) {
    return this.multiLine && boxRow(width, { pad: this.boxPad() }).stack;
  }

  /** The prompt box's padding on each side: 12 with the question panel, the plan's Start or the route cards. */
  boxPad() {
    const live = this.live;
    return this.phase === "route" || live?.state === "plan" || openPrompt(live) ? 12 : 0;
  }

  /**
   * How many lines the prompt box's text takes, 1 to MAX_LINES, in a box `width` wide: at the box's width less its
   * inset when stacked, else at the field's width in the row, as the last render of a box that wide had it.
   */
  rows(width) {
    const text = textIn(this.input);
    if (!this.multiLine) return 1;
    if (this.stacked(width)) return textRows(text, width - STACK_INSET);
    const field = this.lastRow?.box === width ? this.lastRow.field : boxRow(width, { pad: this.boxPad(), send: text.trim() ? "Queue" : "" }).width;
    return textRows(text, field);
  }

  /** The text field of the prompt box, at least `minW` wide. In the Textarea, Ctrl+J puts a new line at the cursor. */
  field(minW) {
    const el = div().id("pilot-field").flex_1().min_w(minW).overflow_hidden().text_size(13);
    const hint = () => hintText(PROMPT);
    if (!this.multiLine) return el.child(drawInput(this.input, hint));
    return el.key_context(FIELD_CONTEXT).on_action(NEWLINE_ACTION, (_e, cx) => { if (ifLive(() => { this.input.replace("\n"); return true; })) cx.notify(); }).child(drawTextarea(this.input, hint));
  }

  /** Makes the prompt box and the name field again when Herdr released them, with their text; true when it made one. */
  mend() {
    const made = this.boxes.mend();
    if (made.includes("input")) this.typing = false;
    return made.length > 0;
  }

  /** Frees the prompt box and the name field, when the canvas's view goes. */
  release() {
    this.boxes.release();
    this.typing = false;
  }

  /**
   * A tile for each image in the prompt box: a picture of it, cut to the tile, with ✕ in its corner, which drops it and
   * deletes its file, and its name under it. `pad` sets the row in from the box's edge when the box has no padding.
   */
  imageTiles(t, pad) {
    const row = h_flex().gap(8).flex_wrap().when(pad, (x) => x.px(12).pt(10));
    this.images.forEach((img, i) => {
      const fit = coverFit(img.w, img.h, TILE_W, TILE_H);
      row.child(v_flex().id(`pilot-image-${i}`).w(TILE_W + 6).gap(4).flex_none().tooltip(img.path)
        .child(div().relative().p(2).rounded(6).border(1).border_color(t.border).bg(t.hover)
          .child(div().w(TILE_W).h(TILE_H).rounded(4).overflow_hidden().child(image(img.rel).w(fit.w).h(fit.h)))
          .child(div().absolute().top(4).right(4).rounded(12).bg(t.popover ?? t.background).border(1).border_color(t.border)
            .child(iconButton(`pilot-image-drop-${i}`, "close", `Remove ${img.name}`, (_e, cx) => this.dropImage(img.path, cx), { small: true }))))
        .child(div().text_size(10.5).text_color(t.muted).whitespace_nowrap().overflow_hidden().text_ellipsis().child(img.name)));
    });
    return row;
  }

  /**
   * The open question of the pilot's session, or its plan that waits for Start, above the prompt box's line: the
   * question and a button, or a row for picks and long labels (see shownOptions), for each option, which presses that
   * option's keys in the pilot's terminal; Chat opens the terminal for an answer that no click can give, and with no
   * option at all a note says so. An option button is at most `maxW` wide, the panel's width, and its
 * tooltip has the full label. Right after a click on one part, while the next part is read, the panel shows the part
 * just answered with the chosen option and "◐ Reading part <n>" in place of the options. Null when the session asks
 * nothing.
   */
  askPanel(t, maxW) {
    const live = this.live;
    if (live?.state === "plan") {
      return v_flex().gap(8)
        .child(h_flex().gap(8).items_center().child(div().w(8).h(8).rounded(4).bg(t.blocked)).child(div().text_size(13).font_weight(600).child("A plan waits for Start")))
        .child(h_flex().gap(8).child(button("pilot-plan-start", "Start", (_e, cx) => this.startPlan(cx), { solid: true, small: true })).child(button("pilot-plan-chat", "Chat", (_e, cx) => this.showTerminal(cx), { small: true })));
    }
    if (!openPrompt(live)) return null;
    const q = live.questions[0] ?? { header: live.header, question: live.text, options: [] };
    const parts = live.parts?.length ? live.parts : [];
    const title = parts.length
      ? `The pilot asks · ${live.submit || live.current >= parts.length ? "Submit" : live.current >= 0 ? `part ${live.current + 1} of ${parts.length}` : `${parts.length} parts`}`
      : `${q.header || "The pilot asks"}${live.questions.length > 1 ? ` · ${live.questions.length} questions` : ""}`;
    const room = this.steadyAsk() - PilotView.askHeight(live, this.adapter(), this.askWidth()) - 8;
    const keep = (el) => el.when(room > 0, (x) => x.child(div().id("pilot-ask-room").flex_none().h(room)));
    if (live.reading && parts.length) {
      return keep(v_flex().gap(8)
        .child(h_flex().gap(8).items_center().child(div().w(8).h(8).rounded(4).bg(t.blocked)).child(div().text_size(13).font_weight(600).child(title)))
        .child(partTabs(t, "pilot-ask-tabs", live))
        .child(partAnswered(t, "pilot-ask-answered", live))
        .child(h_flex().gap(8).items_center().justify_between().child(partReading(t, "pilot-ask-reading", live))
          .child(button("pilot-ask-chat", "Chat", (_e, cx) => this.showTerminal(cx), { small: true }))));
    }
    const opts = h_flex().gap(8).flex_wrap();
    const adapter = this.adapter();
    const { picks, send, rows } = shownOptions(live, adapter);
    if (!rows) picks.forEach(({ o, i }) => {
      const solid = live.submit && i === 0;
      opts.child(button(`pilot-opt-${i}`, o.label, (_e, cx) => this.answer(i, cx), { small: true, solid, tooltip: maxW && buttonWidth(o.label, { small: true }) > maxW ? [o.label, o.description].filter(Boolean).join(" · ") : o.description || o.label, maxW }));
    });
    if (send) opts.child(button(`pilot-opt-${send.i}`, send.o.label, (_e, cx) => this.answer(send.i, cx), { small: true, solid: true, disabled: send.off, tooltip: send.off ? "Pick one or more first" : send.o.description }));
    opts.child(button("pilot-ask-chat", "Chat", (_e, cx) => this.showTerminal(cx), { small: true }));
    const note = picks.length ? "" : adapter.askNote(live);
    return v_flex().gap(8)
      .child(h_flex().gap(8).items_center().child(div().w(8).h(8).rounded(4).bg(t.blocked)).child(div().text_size(13).font_weight(600).child(title)))
      .when(parts.length > 0, (x) => x.child(partTabs(t, "pilot-ask-tabs", live)))
      .when(Boolean(q.question) && !live.submit, (x) => x.child(div().text_size(13).child(q.question)))
      .when(Boolean(live.submit), (x) => x.child(partAnswers(t, "pilot-ask-answers", live)))
      .when(Boolean(note), (x) => x.child(div().id("pilot-ask-note").text_size(12).text_color(t.muted).child(note)))
      .when(rows, (x) => x.child(optionRows(t, picks, (i) => `pilot-opt-${i}`, (i, cx) => this.answer(i, cx))))
      .child(opts)
      .when(room > 0, (x) => x.child(div().id("pilot-ask-room").flex_none().h(room)));
  }

  /** The width of the panel of the pilot's open question, inside the prompt box's border and padding. */
  askWidth() {
    return this.boxWidth(this.editor.size ?? { width: 800 }) - 26;
  }

  /**
   * About how tall the panel of the pilot's open question `live` makes the prompt box, for one part: what it needs at
   * `width` for the question, the options that `adapter` can answer (see shownOptions) and Chat.
   */
  static askHeight(live, adapter = adapterOf(), width = BOX_MAX - 26) {
    const parts = live.parts?.length ?? 0;
    if (live.reading && parts) return 110 + 34 + 30;
    const { picks, send, rows } = shownOptions(live, adapter);
    const more = (text, px) => linesOf(text, px, width) - 1;
    let lines = 1, x = 0;
    for (const label of [...(rows ? [] : picks.map((p) => p.o.label)), ...(send ? [send.o.label] : []), "Chat"]) {
      const w = Math.min(width, buttonWidth(label, { small: true }));
      if (x && x + w > width) { lines += 1; x = 0; }
      x += w + 8;
    }
    return 110 + 34 * lines + (rows ? 8 + rowsHeight(picks, width) : 0) + (picks.length ? 0 : 25 + 17 * more(adapter.askNote(live), 6.6))
      + (live.submit ? 0 : 19 * more(live.questions?.[0]?.question ?? live.text, 7.2)) + (parts ? 30 : 0) + (live.submit ? 21 * parts - 20 : 0);
  }

  /**
   * About how tall the panel of the pilot's open question makes the prompt box: the largest PilotView.askHeight of each
   * part of the same question seen so far, so the box keeps its size from part to part until the question closes.
   */
  steadyAsk() {
    const live = this.live;
    const h = PilotView.askHeight(live, this.adapter(), this.askWidth());
    const dialog = live.parts?.length ? dialogOf(live) : null;
    if (!dialog || this.askTall?.dialog !== dialog) this.askTall = { dialog, h };
    else this.askTall.h = Math.max(this.askTall.h, h);
    return this.askTall.h;
  }

  /** The prompt box's width for a canvas of `size`. */
  boxWidth(size) {
    return Math.max(BOX_MIN, Math.min(BOX_MAX, size.width - 24));
  }

  /** About how tall the prompt box is, so that a fit keeps the nodes above it. */
  boxHeight() {
    const live = this.live;
    const ask = openPrompt(live) ? this.steadyAsk() : live?.state === "plan" ? 80 : 0;
    const perRow = Math.max(1, Math.floor((this.boxWidth(this.editor.size ?? { width: 800 }) - 16) / (TILE_W + 14)));
    const tiles = this.images.length ? 98 * Math.ceil(this.images.length / perRow) : 0;
    const width = this.boxWidth(this.editor.size ?? { width: 800 });
    const text = this.stacked(width) ? STACKED_EXTRA + this.rows(width) * ROW_H : (this.rows(width) - 1) * ROW_H;
    const pad = this.boxPad();
    const warning = this.warning ? 19 * linesOf(this.warning, WARNING_CHAR_W, width - 2 - 2 * (pad || 14)) + 8 + (pad ? 0 : 10) : 0;
    const error = this.routeError ? 19 * linesOf(this.routeError, WARNING_CHAR_W, width - 2 - 2 * pad) + 8 : 0;
    return 46 + text + (this.boxLine ? 42 : 0) + ask + tiles + warning + error + (this.phase === "route" ? Math.min(this.routes.reduce((h, r) => h + this.cardHeight(r), CARDS_GAP * Math.max(0, this.routes.length - 1)), this.cardsMax) + 100 + ROW_H * (linesOf(CARDS_TITLE, 7.2, width - 26) - 1) + (this.againNote()?.h ?? 0) + (this.routeNote ? 18 * Math.ceil(this.routeNote.length / 90) : 0) : 0);
  }

  /** The words and colors for a mark on the canvas. */
  static markStyle(t, mark) {
    const green = t.ansi2 ?? t.done, red = t.ansi1 ?? t.blocked;
    return {
      reuse: { ink: t.accent, tag: "saved node", dashed: true },
      new: { ink: green, tag: "new", dashed: true },
      changed: { ink: t.blocked, tag: "changed", dashed: false },
      removed: { ink: red, tag: "removed", dashed: true },
      dropped: { ink: t.dim ?? t.muted, tag: "dropped", dashed: true },
    }[mark] ?? null;
  }
}
