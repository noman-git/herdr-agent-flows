// The chat of a run's agent: its own terminal while it runs, else its session opened again, else a text that says why
// it cannot open (its session file or its worktree is gone). It reads the run from the runner at each step, as a view
// can hold an old copy, and a new agent for the node cancels it (chatTurn in chat.js).

import { hc, knownAgents, panes, run as command } from "herdr";
import { currentRunner, terminalState } from "./runner.js";
import { DEFAULT_RUNTIME, programRow, runtimeOf, startArgv } from "./runtimes.js";
import { titleOf } from "./templates.js";
import { askChat, chatKey, chatName, chatTurn, holdChat, launchChat } from "./chat.js";
import { findTranscript, findTranscriptInfo } from "./session.js";
import { addressOf, isWorking, pathsOf, replyClosed, sessionRounds } from "./run.js";
import { isDir } from "./files.js";
import { openChat } from "./chatdialog.js";

/** How long a chat waits for the terminal of an agent that starts. */
export const CHAT_WAIT_MS = 8000;
/** How often that wait looks. */
const CHAT_POLL_MS = 250;
/** How long after a node took its terminal an agent that shows no work there still counts as starting. */
const START_MS = 10000;

/** The message of a chat whose agent still starts: not a fault, so its toast is an info. */
class Starting extends Error {
  level = "info";
}

/** The run as the runner has it now, else the copy the caller has; throws once the runner no longer has the run. */
function latest(given, runner, known) {
  const run = runner?.runs.get(given.id);
  if (!run && (known || runner?.loaded)) throw new Error(`Run #${given.number} is deleted.`);
  return run ?? given;
}

/**
 * Whether Herdr may still type the task into an agent's terminal: the node took it less than START_MS ago, and it has no
 * agent in front yet, or it is in a tab and the runner has not seen its agent at work on the round (`wake`). A chat
 * would take it out of its tab.
 */
function young(node, now) {
  if (Date.now() - (node.bound ?? 0) >= START_MS) return false;
  if (!now.agent) return true;
  return Boolean(node.wake) && (!now.status || now.status === "idle") && (panes() ?? []).some((p) => p.terminal === node.terminal);
}

/**
 * What the chat of node `id`'s agent in `given` shows: `{terminal, resumed: false}`, its own terminal while it runs;
 * `{terminal, resumed: true}`, once the runner ended it or another terminal has its address, its session opened again with --resume in the run's folder, with no pane, named
 * af-<run>-<node>; or `{gone: "worktree" | "session"}` when that folder or the session file is gone. Each has `turn`,
 * the node's chat turn it is good for. For a working node whose agent starts, it waits at most CHAT_WAIT_MS for the
 * node's own terminal, and saves its address in the run (bindOwn in runner.js); it never opens a session for such a
 * node. A node whose reply card you closed starts nothing, so with no live terminal its session opens again. Throws when the agent still starts after that, when the runtime keeps no session, or when the session does not
 * start.
 */
export async function agentChat(given, id, cx, runner = currentRunner()) {
  const key = chatKey(given, id), known = Boolean(runner?.runs.has(given.id));
  let waited = 0, binding = null;
  for (;;) {
    const turn = chatTurn(key), run = latest(given, runner, known), node = run.nodes[id];
    const now = !addressOf(node) ? null : await (runner ? runner.ownState(run, id) : terminalState(node.terminal));
    if (chatTurn(key) !== turn) continue;
    const rests = !node.start && (replyClosed(node) || Boolean(node.detached)) && !now?.live;
    const starts = isWorking(run, node) && !rests && (!now?.live || young(node, now));
    if (now?.agent && !starts) {
      holdChat(node.terminal);
      return { terminal: node.terminal, resumed: false, turn };
    }
    if (!starts) {
      const got = await openSession(run, id, turn, cx, runner, known);
      if (got) return { ...got, turn };
      continue;
    }
    if (waited >= CHAT_WAIT_MS) throw new Starting(`${titleOf(run.flow.nodes.find((d) => d.id === id))} in run #${run.number} is starting. Open its chat again in a few seconds.`);
    if (runner && !node.terminal) binding ??= runner.bindOwn(run.id, id).catch((e) => runner.problem(`chat: ${e.message}`)).finally(() => { binding = null; });
    await cx.sleep(CHAT_POLL_MS);
    waited += CHAT_POLL_MS;
  }
}

/**
 * Opens the ended agent's session again in its chat terminal, or gives the one that runs. Null when a new agent took
 * the node, or the run was deleted, meanwhile: a terminal that started too late for that is ended here.
 */
async function openSession(run, id, turn, cx, runner, known) {
  const key = chatKey(run, id), node = run.nodes[id];
  const still = () => chatTurn(key) === turn && (!known || runner.runs.has(run.id));
  const def = run.flow.nodes.find((d) => d.id === id);
  const rt = runtimeOf(def?.runtime || DEFAULT_RUNTIME);
  let sessionId = node?.session || "";
  if (!sessionId && rt?.resume && rt?.hasTranscript && run.worktree) {
    for (const r of sessionRounds(run, id)) {
      const found = await findTranscriptInfo([run.worktree, run.folder], "", { runtime: rt.id, matchText: `${run.worktree}/${pathsOf(run, id, r).brief}` }).catch(() => null);
      if (found?.sessionId) {
        sessionId = found.sessionId;
        break;
      }
    }
  }
  if (!still()) return null;
  if (!sessionId || !rt?.resume) throw new Error(`${titleOf(def)} in run #${run.number} has ended, and its runtime keeps no session to open again.`);
  const name = chatName(run, id);
  holdChat(name);
  return launchChat(key, async () => {
    const was = await terminalState(name);
    if (!still()) return null;
    if (was.agent) return { terminal: was.address, resumed: true };
    if (!(await isDir(run.worktree))) return { gone: "worktree" };
    if (!(await findTranscript([run.worktree, run.folder], sessionId, { runtime: rt.id }).catch(() => null))) return { gone: "session" };
    if (was.live) {
      command("terminal.kill", { terminal: was.address });
      for (let waited = 0; waited < 3000 && (await terminalState(name)).live; waited += 250) await cx.sleep(250);
    }
    await hc(["rm", name]);
    const base = programRow(await knownAgents().catch(() => []), rt.id)?.run ?? null;
    const argv = startArgv(def, base, { session: sessionId, resume: true });
    if (!still()) return null;
    const r = await hc(["run", "--json", "--bg", "--name", name, "--no-parent", "--cwd", run.worktree, "--", ...argv]);
    let address = null;
    try {
      address = JSON.parse(r.stdout || "null")?.address ?? null;
    } catch {}
    if (r.code !== 0 || !address) throw new Error(`${titleOf(def)} did not open again: ${(r.stderr || r.stdout || "").trim() || "hc run failed"}`);
    if (!still()) {
      await runner.endTerminal(address);
      return null;
    }
    await cx.sleep(300);
    return { terminal: address, resumed: true };
  });
}

/**
 * Opens the chat dialog of node `id`'s agent in run `given`, from the canvas `canvas` (see agentChat). When a new agent
 * takes the node before the dialog is there, it starts again, for the new agent. Null when the person opened the same
 * chat again meanwhile: that one opens the dialog.
 */
export async function openAgentChat(given, id, canvas, cx, runner = currentRunner()) {
  const key = chatKey(given, id), newest = askChat(key);
  for (;;) {
    let got;
    try {
      got = await agentChat(given, id, cx, runner);
    } catch (e) {
      if (!newest()) return null;
      throw e;
    }
    if (!newest()) return null;
    const run = runner?.runs.get(given.id) ?? given, node = run.nodes[id];
    const def = run.flow.nodes.find((d) => d.id === id);
    const still = () => newest() && chatTurn(key) === got.turn;
    const overlay = await openChat({
      terminal: got.terminal ?? null,
      gone: got.gone ?? null,
      ended: got.resumed || got.gone ? node.ended ?? 0 : null,
      title: titleOf(def),
      sub: `Run #${run.number} · ${run.text}`,
      runtime: def?.runtime,
      canvas,
      run: run.id,
      number: run.number,
      node: id,
      worktree: run.worktree,
      branch: run.branch ?? "",
      where: run.where ?? "worktree",
    }, cx, still);
    if (overlay || still() || !newest()) return overlay;
  }
}
