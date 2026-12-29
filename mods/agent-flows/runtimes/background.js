// The work that an agent left running in the background, from the start and end records of its transcript. An adapter
// reads its runtime's records into a state (applyBackgroundEntries), and runningWork counts what still runs.
// No Herdr imports: tests load this file as it is.

/** How long work with no time limit of its own counts as running while the transcript gets nothing new. */
export const WORK_CAP_MS = 30 * 60 * 1000;
/**
 * How long work that ended, or came to its time limit, still counts: its end wakes the agent, which starts a new turn a
 * moment later, so no card shows in between.
 */
export const WAKE_AGENT_MS = 5000;

/** The state of one transcript: its open work by id, `{at, until, label, ended}`, and the steps that started a daemon. */
export const newWork = () => ({ tasks: new Map(), daemons: new Set(), daemonsLeft: 0 });

/** Adds work `id` that started at `at` (ms), and ends by itself at `until` when it has a time limit. */
export function startWork(state, id, at, { until = null, label = "" } = {}) {
  if (id) state.tasks.set(String(id), { at, until, label: String(label ?? "").split("\n")[0].trim().slice(0, 80), ended: null });
}

/** Ends work `id`. With `at`, the end wakes the agent, so the work counts for WAKE_AGENT_MS more; with none it goes at once. */
export function endWork(state, id, at = null) {
  const task = state.tasks.get(String(id));
  if (!task) return;
  if (Number.isFinite(at)) task.ended ??= at;
  else state.tasks.delete(String(id));
}

/**
 * The work that runs at `now` and started at `since` or later, as `{count, label}`, where label is the newest one's.
 * `grewAt` is when the transcript last got something new. Work with no known start does not count.
 */
export function runningWork(state, { now = Date.now(), since = 0, grewAt = 0 } = {}) {
  const open = [];
  for (const [id, t] of state?.tasks ?? []) {
    if (t.ended !== null && now - t.ended >= WAKE_AGENT_MS) state.tasks.delete(id);
    else if (!Number.isFinite(t.at) || t.at < since) continue;
    else if (t.ended !== null || (t.until !== null ? now < t.until + WAKE_AGENT_MS : now - Math.max(t.at, grewAt) < WORK_CAP_MS)) open.push(t);
  }
  return { count: open.length, label: open.at(-1)?.label ?? "" };
}
