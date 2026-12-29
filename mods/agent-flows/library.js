// Plain helpers for canvases: their tab, file names and folders, and the space a run goes into. No Herdr imports:
// tests load this file as it is.

/**
 * Whether a workflow's space `{name, folder}` is `here`, an open space `{name, folder}`: by name, else by folder when no
 * open space has the workflow's space name, so a renamed space keeps its workflows.
 */
export function inSpace(space, here, open = []) {
  if (!space || !here) return false;
  if (space.name === here.name) return true;
  return Boolean(space.folder) && space.folder === here.folder && !open.some((s) => s.name === space.name);
}

/** `slug`, else `slug-2`, `slug-3` and on, whichever is not in `taken`. */
export function freeSlug(slug, taken) {
  if (!taken.includes(slug)) return slug;
  for (let i = 2; ; i += 1) if (!taken.includes(`${slug}-${i}`)) return `${slug}-${i}`;
}

/**
 * The open space `{id, name, folder, tabs}` a canvas's space `{name, id}` names: the one with its id; else, of the
 * spaces with its name, the one whose folder is `folder`, else the one that has a tab called `tab`, else the first.
 * Herdr can have 2 spaces with the same name, and a space's id is the only name that does not change.
 */
export function findSpace(want, open = [], folder = "", tab = "") {
  if (!want) return null;
  const byId = want.id ? open.find((s) => s.id === want.id) : null;
  if (byId) return byId;
  const named = open.filter((s) => s.name === want.name);
  return named.find((s) => folder && s.folder === folder) ?? named.find((s) => tab && s.tabs?.some((t) => t.name === tab)) ?? named[0] ?? null;
}

/**
 * Where a run of `flow` goes: its space among the open spaces `{id, name, folder}` (id null when that space is closed),
 * or null for a workflow with no space. With `exact`, matches only by id or name so a new space on an existing folder
 * does not match another open space.
 */
export function runSpace(flow, open = [], { exact = false } = {}) {
  if (!flow?.space) return null;
  const match = findSpace(flow.space, open, flow.folder, flow.name) ?? (exact ? null : open.find((s) => inSpace({ ...flow.space, folder: flow.folder ?? flow.space.folder }, s, open)));
  return match ? { id: match.id, name: match.name, folder: match.folder ?? "" } : { id: null, name: flow.space.name, folder: flow.folder ?? flow.space.folder ?? "" };
}

/** A canvas's tabs: the tabs named after the canvas in the canvas's open space (see findSpace), in tab order. */
export function canvasTabs(open, canvas) {
  const space = findSpace(canvas?.space, open, canvas?.folder, canvas?.name);
  return space?.tabs?.filter((t) => t.name === canvas.name) ?? [];
}

/** A canvas's tab: the first of its tabs (see canvasTabs), or null. */
export const canvasTab = (open, canvas) => canvasTabs(open, canvas)[0] ?? null;

/** A file or branch name for a name: lower case letters, digits and dashes, up to 40; `fallback` when none is left. */
export const slugOf = (s, fallback = "canvas") => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || fallback;

/** Branches a run in the canvas folder never commits to: its agents make the run's own branch from them. */
export const DEFAULT_BRANCHES = ["main", "master", "develop", "dev"];

/** Whether a folder on `branch` is on no branch of its own work: a default branch, a detached HEAD, or none known. */
export const isDefaultBranch = (branch) => !branch || branch === "HEAD" || DEFAULT_BRANCHES.includes(branch);

/** Words that say what kind of work a request asks for, for the prefix of its branch. */
const KIND_WORDS = {
  fix: "fix fixes fixed fixing repair repairs repaired repairing bug bugs crash crashes crashed crashing fail fails failed failing failure failures broken wrong incorrect error errors regression regressions stop stops stopped stopping prevent prevents prevented preventing".split(" "),
  chore: "chore chores doc docs documentation readme test tests testing dependency dependencies ci lint linting refactor refactors refactored refactoring cleanup maintenance".split(" "),
};
/** A request that starts with one of these asks for something new, also when it names an error or a stop. */
const NEW_WORDS = ["add", "create", "implement", "enable", "support", "let", "show"];
/** The first word that only repeats the prefix. */
const LEAD_WORDS = { fix: ["fix", "repair"], chore: [], feature: ["add", "create"] };
/** A word of a request that is no name for its work: a path, an address, or a long id with letters and digits. */
const isNoise = (token) => /[/\\@]/.test(token) || token.startsWith("www.") || (token.match(/[a-z0-9]{20,}/g) ?? []).some((x) => /[a-z]/.test(x) && /[0-9]/.test(x));

/** The branch prefix and the words that name the work in one line of a request, from its first sentence only. */
function workIn(line) {
  const sentence = line.split(/[.?!](?=\s|$)/)[0].toLowerCase();
  const said = sentence.split(/\s+/).filter((x) => x && !isNoise(x)).join(" ").replace(/^(?:[^a-z0-9]*(?:please|can you)(?![a-z0-9]))+/, "");
  const label = /^[^a-z0-9]*(fix|chore|feature):/.exec(said);
  const all = (label ? said.slice(label[0].length) : said).match(/[a-z0-9]+/g) ?? [];
  const has = (kind) => all.some((w) => KIND_WORDS[kind].includes(w));
  const kind = label?.[1] ?? (!NEW_WORDS.includes(all[0]) && has("fix") ? "fix" : has("chore") ? "chore" : "feature");
  const words = (LEAD_WORDS[kind].includes(all[0]) ? all.slice(1) : all).filter((w) => !["a", "an", "the"].includes(w));
  return { kind, name: words.slice(0, 6).join("-").slice(0, 40).replace(/-+$/, "") };
}

/**
 * The branch of a new run, from its request's text: fix/, chore/ or feature/, up to 6 words of the first line that names
 * its work, and the run's number. "" for a blank text, which starts no run.
 */
export function branchOf(text, number) {
  const lines = String(text ?? "").split(/\r?\n/);
  if (!lines.some((l) => l.trim())) return "";
  const { kind, name } = lines.map(workIn).find((w) => w.name) ?? { kind: "feature", name: "request" };
  return `${kind}/${name}-${number}`;
}

/** The branch that a run got before branches named their work: af/<workflow>-<number>. No new run gets one. */
export const legacyBranchOf = (workflow, number) => `af/${String(workflow ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${number}`;

/** A random session id in the form Claude Code takes. */
export const uuid = () => "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
  const r = Math.floor(Math.random() * 16);
  return (c === "x" ? r : (r % 4) + 8).toString(16);
});

/** The folders to offer for a new canvas: the space's folder first, then the canvases' folders, each once, 4 at most. */
export function recentFolders(spaceFolder, canvases) {
  return [...new Set([spaceFolder, ...canvases.map((c) => c.folder)].filter(Boolean))].slice(0, 4);
}

/** What is wrong with a new canvas's name in a space, or "". */
export function canvasNameProblem(name, space) {
  if (!name.trim()) return "Give the canvas a name.";
  if (space?.tabs?.some((t) => t.name === name.trim())) return `A tab in ${space.name} is already called ${name.trim()}.`;
  return "";
}

/**
 * The folder a space works in: its folder, unless that is empty or the home folder; then the live folder of its first
 * terminal, by tab order, that is not the home folder; else its folder. Herdr names an unnamed space after that
 * terminal's folder, so this is the folder its name shows.
 */
export function spaceDir(space, panes, home) {
  if (!space) return "";
  const own = space.folder || "";
  if (own && own !== home) return own;
  for (const tab of space.tabs ?? []) {
    const p = (panes ?? []).find((x) => x.tab === tab.id && x.terminal && x.cwd && x.cwd !== home);
    if (p) return p.cwd;
  }
  return own || home || "";
}
