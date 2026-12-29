// The settings of a canvas, a node, a wire and the pilot: the key each one has in the canvas file, its label in the
// settings dialog, and what it does. The settings dialog takes its labels and choices from here, and the pilot's brief
// lists them from here, so a new setting goes in this file once. tests/pilot.test.mjs fails when a key that flow.js
// keeps is not here.

/** The keys that place and join things, which the brief's example file shows and which no dialog sets. */
export const STRUCTURE = {
  canvas: ["version", "nodes", "wires", "groups"],
  node: ["id", "kind", "x", "y"],
  wire: ["id", "from", "to"],
  pilot: [],
};

/** The words for each choice of a setting with fixed choices. */
export const CHOICES = {
  start: { together: "When the inputs it waits for arrive", each: "As each input arrives" },
  busy: { hold: "Hold it for the next round", now: "Give it now, in the running chat" },
  loop: { variable: "Variable", fixed: "Fixed" },
};

const choices = (key) => Object.entries(CHOICES[key]).map(([id, text]) => `"${id}" (${text})`).join(" or ");

/** `{key, label, about}` for each setting, by what has it. */
export const FIELDS = {
  canvas: [
    { key: "name", label: "Name", about: "the canvas's name, which its tab has" },
    { key: "description", label: "Description", about: "one or two sentences on what the canvas is for" },
    { key: "folder", label: "Folder", about: "where the canvas's agents work: a folder in a git repository when runs use worktrees" },
    { key: "base", label: "Runs start from", about: "the branch a new run's worktree starts from, such as `origin/release`. Empty is the branch the dialog shows as the field's hint: the repo's work branch, origin/develop, else origin/dev; else the repo's default branch, the one origin/HEAD names; else the branch checked out" },
    { key: "space", label: "Space", about: "the Herdr space of the canvas's tab, `{name, id}`; the dialog shows it and does not change it" },
    { key: "pilot", label: "Pilot", about: "the canvas's pilot: its settings, below" },
  ],
  node: [
    { key: "title", label: "Title", about: "the name on the node; empty is the template's name" },
    { key: "template", label: "Template", about: "the agent's job and the outputs its wires start with" },
    { key: "runtime", label: "Agent", about: "the program the agent runs in; empty is `claude`" },
    { key: "model", label: "Model", about: "one of the agent's models, or any model name it takes; empty is its default" },
    { key: "effort", label: "Effort", about: "one of the effort levels the agent takes with that model, a slider in the dialog; empty is its default" },
    { key: "permission", label: "Permissions", about: "one of the agent's permission modes; it replaces the permission flags of the command Herdr starts the agent with. Empty is the agent's own setting" },
    { key: "tools", label: "Tools and MCP servers", about: "names of tools and MCP servers the brief tells the agent to use" },
    { key: "instructions", label: "Additional instructions", about: "your text, which the brief puts after the template's instructions" },
    { key: "start", label: "Starts", about: `${choices("start")}: it starts once each wire into it with \`wait\` has arrived, or on any wire. After its first round, each wire that arrives starts a round` },
    { key: "busy", label: "An input while it works", about: `${choices("busy")}: what happens with a wire that arrives while the agent works` },
    { key: "folder", label: "Folder for runs in the canvas folder", about: "Request nodes only: a folder of the canvas's repo, such as a worktree, where this workflow's runs in the canvas folder work" },
    { key: "base", label: "Runs start from", about: "Request nodes only: the branch this workflow's new run worktrees start from; empty is the canvas's `base`, else the branch the canvas finds, which the dialog shows as \"the canvas's: origin/develop\"" },
  ],
  wire: [
    { key: "name", label: "Name", about: "the key the sender's report gives the wire, and its label on the canvas. Two wires out of one node have different names" },
    { key: "type", label: "Type", about: "what the wire carries. A wire with the name of one of its sender template's outputs keeps that output's type, and the dialog locks it" },
    { key: "send", label: "What to send", about: "what the sender puts on the wire; it goes into the sender's brief" },
    { key: "when", label: "Condition", about: "Always (empty) or Custom, \"only when ...\" in words: the sender sends the wire only when it holds" },
    { key: "use", label: "How to use it", about: "what the receiver does with the wire; it goes into the receiver's brief" },
    { key: "wait", label: "Waits for it", about: "a switch in the receiver's Inputs table: the receiver waits for this wire before its first round" },
    { key: "loop", label: "Loop", about: `only on a wire that goes back to an earlier node: \`{"mode": ${choices("loop")}, "max": n}\`. Variable runs again while the condition holds, at most n times, then the run asks the person; fixed runs exactly n times, and while it has rounds left its sender sends only that wire. The canvas labels it "<name> · n times (max)" or "<name> · n times"` },
  ],
  pilot: [
    { key: "runtime", label: "Agent", about: "the program the pilot runs in; empty is config.json's, else `claude`" },
    { key: "model", label: "Model", about: "as for a node" },
    { key: "effort", label: "Effort", about: "as for a node" },
    { key: "permission", label: "Permissions", about: "as for a node; for Claude Code, empty is config.json's `permissionMode`, else `auto`" },
    { key: "instructions", label: "Additional instructions", about: "the person's text, which goes at the end of this brief" },
  ],
};

/** The dialog label of `key` on `kind`. */
export const labelOf = (kind, key) => FIELDS[kind].find((f) => f.key === key)?.label ?? key;

/** A folder with the home folder `home` as "~". */
export const tildeOf = (path, home = "") => (home && path && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path);

/**
 * The warning for a canvas folder that is not in a git repository, which the canvas, the canvas settings, the New canvas
 * dialog and the pilot's brief show: `place` is gitPlace's answer, `{root: null, below, more}`. With `list` false it
 * leaves out the repositories below, for a place that shows them as buttons.
 */
export function notGitText(folder, place, { home = "", list = true } = {}) {
  const below = place?.below ?? [];
  const head = `${tildeOf(folder, home)} is not in a git repository. Runs in worktrees fail there.`;
  if (!below.length) return `${head} No folder one level below it is a git repository; pick a folder in one.`;
  if (!list) return `${head} Pick one of its git repositories:`;
  const more = place.more ? `, and ${place.more} more` : "";
  return `${head} Git repositories in it: ${below.map((p) => tildeOf(p, home)).join(", ")}${more}.`;
}
