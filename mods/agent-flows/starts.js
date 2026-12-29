// The claim of a node's start. Each try to start an agent opens its own tab, and Herdr can open a tab late or never, so
// the runner may try again while the first tab is still on its way. The command of each tab first makes the claim file
// of that start, in one step: the tab that made it runs the agent, each other tab ends with code 0. The runner makes the
// same file to cancel a start that no agent took. No Herdr imports: tests load this file as it is.

/** What a claim file has in its first line when the runner canceled the start before an agent took it. */
export const CANCELED = "canceled";
/** What a claim file has when an agent took the start and its run was then stopped or switched: its tab closes. */
export const STOPPED = "stopped";
/** The name of the guard in a tab's command line. The claim file, the try's id and the tab's name come after it. */
export const GUARD = "agent-flows-start";
const CANCEL = "agent-flows-cancel";

/** How many times the runner tries to start one round's agent: the first try and two more. */
export const START_TRIES = 3;

/**
 * Makes the claim file $1 with the lines $2 (who) and $3 (the tab's name): written beside it first, then linked to its
 * name, which fails when the file is there. `won` is 1 when this program made it.
 */
const CLAIM = `f=$1; mine=$2; tab=$3; won=
/bin/mkdir -p "\${f%/*}"
t="$f.$mine.$$"
printf '%s\\n%s\\n' "$mine" "$tab" >"$t" && /bin/ln "$t" "$f" 2>/dev/null && won=1
/bin/rm -f "$t"`;

/** `exec` keeps the agent as the program in front, with its own arguments, so Herdr sees the same agent. */
const RUN = `${CLAIM}
if [ -n "$won" ]; then shift 3; exec "$@"; fi
[ -s "$f" ] && exit 0
echo "Agent Flows could not write $f, so this agent did not start." >&2
exit 1`;

const END = `${CLAIM}
/bin/cat "$f" || exit 1
if [ -z "$won" ] && [ -n "$4" ] && ! /usr/bin/grep -qx ${CANCELED} "$f"; then
  printf '%s\\n\\n' ${STOPPED} >"$t" && /bin/mv -f "$t" "$f"
fi
exit 0`;

/** The command line of one try's tab: `argv` runs only when this try makes the claim file `file`. */
export const guarded = (file, { id, tab }, argv) => ["/bin/sh", "-c", RUN, GUARD, file, id, tab, ...argv];

/**
 * The command that cancels the start of claim file `file` and prints what the file had: CANCELED when no agent took it,
 * else the agent's claim. With `stop`, the claim of an agent that took it becomes STOPPED.
 */
export const cancelArgv = (file, stop = false) => ["/bin/sh", ["-c", END, CANCEL, file, CANCELED, "", stop ? "1" : ""]];

/** The claim file of start `start` of node `id`, under `dir`. */
export const claimPath = (dir, runId, id, start) => `${dir}/${runId}/${id}-${start.round}-${start.no}`;

/** Whether `file` is a claim file that claimPath can give under `dir`: one folder for the run, and no way out of `dir`. */
export const isClaimPath = (dir, file) => file.startsWith(`${dir}/`) && /^[A-Za-z0-9_-]+\/[a-z][a-z0-9-]*-\d+-\d+$/.test(file.slice(dir.length + 1));

/** Whether a claim says that an agent took the start and still has it. */
export const isTaken = (claim) => Boolean(claim) && claim.id !== CANCELED && claim.id !== STOPPED;

/** What a claim file says, `{id, tab}`; null when there is none. Throws for an empty one. */
export function parseClaim(text) {
  if (text === null || text === undefined) return null;
  const [id, tab] = String(text).split("\n");
  if (!id) throw new Error("the claim file is empty");
  return { id, tab: tab ?? "" };
}

/** The claim file and the try's id in the command line of a terminal that the guard started, or null. */
export function guardOf(argv) {
  const list = Array.isArray(argv) ? argv : [];
  const at = list.indexOf(GUARD);
  return at >= 0 && list[at + 2] ? { file: String(list[at + 1]), id: String(list[at + 2]) } : null;
}

/** The name of one try's tab: the node's title and the first characters of the try's id, so no two tries share it. */
export const tryTab = (title, id) => `${title.replace(/\s+/g, " ")} ${id.slice(0, 4)}`;

/** Whether a tab has a name that tryTab gives. */
export const isTryTab = (name) => /^#\d+ .+ [0-9a-f]{4}$/.test(String(name ?? ""));
