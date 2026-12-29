// Which pull requests belong to a run, as plain data: the ones its request and later instructions tell it to work on,
// the ones its nodes send on a `pr` wire, and the ones whose head is the run's own branch. A run keeps the first two in
// `run.prs` as {owner, repo, number}, or {number} for a "PR #42" whose repo is the run's own. No Herdr imports.

import { wireType, wiresFrom } from "./flow.js";
import { isDefaultBranch, legacyBranchOf } from "./library.js";

/** GraphQL's largest Int: a longer number is no pull request. */
const MAX_NUMBER = 2147483647;

const OWNER = "[a-z\\d](?:[a-z\\d-]{0,38})", REPO = "[\\w.-]{1,100}?", NUMBER = "([1-9]\\d{0,9})(?!\\w)";
/** One reference to a pull request: its github.com URL, owner/repo#N or PR #N. A bare #N is none, as it may be an issue. */
const REF = new RegExp([
  `(?:https?:\\/\\/)?(?:www\\.)?github\\.com\\/(${OWNER})\\/(${REPO})\\/pull\\/${NUMBER}(?:\\/[\\w/-]*)?(?:[?#][^\\s,]*)?`,
  `(${OWNER})\\/(${REPO})#${NUMBER}`,
  `PR\\s*#${NUMBER}`,
].join("|"), "iy");

/** What starts an instruction for a pull request; the reference comes right after it. */
const COMMAND = /(?:please\s+)?(?:fix|update|amend|rebase|revise)\s+(?:(?:CI\s+on|checks\s+on|conflicts\s+in)\s+)?/iy;
const JOIN = /\s*,\s*(?:and\s+then\s+|and\s+|then\s+)?|\s+(?:and\s+then|and|then)\s+/iy;
const EXAMPLE = /(?:\s*,)?\s+as\s+(?:an\s+example|examples)\b/iy;
const NEGATION = /\b(?:not|never|without|no|cannot)\b|n['’]t\b/gi;
/** The start of a line, after its list marker. */
const LINE = /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+(?:\[[ x]\][ \t]+)?)?/gim;
/** The end of a sentence, with the space after it; not the one dot of an abbreviation. A run of dots is read once. */
const SENTENCE = /(?<![.!?])(?:(?<!\b(?:e\.g|i\.e|etc|vs|cf))|(?=[.!?]{2}))[.!?]+["')\]]*\s+/gi;
/**
 * Text that quotes: code, lines after ">", and text in quotes. Text in single quotes may have an apostrophe inside a word,
 * and no other one, so an opening quote with no end is read only up to the next one.
 */
const QUOTED = [/```[\s\S]*?(?:```|$)/g, /`[^`\n]*`/g, /^[ \t]*>.*$/gm, /"[^"\n]*"/g, /(?<=^|[\s(])'(?:[^'\n]|(?<=\w)'(?=\w))*'(?=[\s).,;:!?]|$)/gm];
/** Text in curly quotes, for a text that ends with a closing one: each opening one then has an end. */
const CURLY = /“[^”]*”/g;

/** Runs a sticky pattern at a place in the text; null when it does not match there. */
function at(re, text, i) {
  re.lastIndex = i;
  const m = re.exec(text);
  return m && { m, end: re.lastIndex };
}

/** A repo name GitHub can have, as part of a URL. */
const named = (repo) => Boolean(repo) && !/^\.{1,2}$/.test(repo);

/** The reference at place `i`, as {pr, end}, or null. */
function refAt(text, i) {
  const hit = at(REF, text, i);
  if (!hit) return null;
  const [, o1, r1, n1, o2, r2, n2, n3] = hit.m;
  const number = Number(n1 ?? n2 ?? n3), owner = o1 ?? o2, repo = r1 ?? r2;
  if (number > MAX_NUMBER || (owner && !named(repo))) return null;
  return { pr: owner ? { owner, repo, number } : { number }, end: hit.end };
}

/** The key of a pull request: its owner and repo in small letters with its number, or "#42" for one with no repo yet. */
export const prKey = (pr) => (pr.owner ? `${pr.owner}/${pr.repo}`.toLowerCase() : "") + `#${pr.number}`;

/** `list` with the pull requests of `more` that it does not have. */
export function addPrs(list, more) {
  const seen = new Set(list.map(prKey)), out = [...list];
  for (const pr of more) {
    if (seen.has(prKey(pr))) continue;
    seen.add(prKey(pr));
    out.push(pr);
  }
  return out;
}

/** An instruction at place `i`: a command with its reference, or null. */
function commandAt(text, i) {
  const hit = at(COMMAND, text, i);
  return hit && refAt(text, hit.end);
}

/**
 * The pull requests that a text of the person tells the run to work on: "Fix PR #42", "Please update acme/api#42 and PR
 * #43", "Rebase <URL>, then fix CI on PR #42". The command stands at the start of a line or a sentence, or after "and" or
 * "then" in a sentence that starts with one. A pull request the text only names ("like PR #17", "as an example"), one
 * in quotes, and one after "do not" is none.
 */
export function targetsOf(source) {
  let text = String(source ?? "");
  const hide = (s) => s.replace(/[^\n]/g, "\u0001");
  for (const re of QUOTED) text = text.replace(re, hide);
  const closed = text.lastIndexOf("”") + 1;
  text = text.slice(0, closed).replace(CURLY, hide) + text.slice(closed);
  const starts = new Set();
  for (const m of text.matchAll(LINE)) starts.add(m.index + m[0].length);
  const stops = [...text.matchAll(/\n/g)].map((m) => m.index);
  for (const m of text.matchAll(SENTENCE)) {
    stops.push(m.index);
    starts.add(m.index + m[0].length);
  }
  stops.sort((a, b) => a - b);
  const negations = [...text.matchAll(NEGATION)].map((m) => m.index), out = [];
  for (const start of starts) {
    let hit = commandAt(text, start), group = [];
    while (hit) {
      group.push(hit.pr);
      let i = hit.end;
      const example = at(EXAMPLE, text, i);
      if (example) {
        if (/examples$/i.test(example.m[0])) group = [];
        else group.pop();
        i = example.end;
      }
      const join = at(JOIN, text, i);
      hit = join && refAt(text, join.end);
      if (hit) continue;
      out.push(...group);
      group = [];
      hit = (join && commandAt(text, join.end)) || laterCommand(text, i, stops, negations);
    }
  }
  return addPrs([], out);
}

/** The first of the sorted places `list` from `i` on, or `none`. */
function nextFrom(list, i, none) {
  let low = 0, high = list.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (list[mid] < i) low = mid + 1;
    else high = mid;
  }
  return list[low] ?? none;
}

/**
 * The next command after "and" or "then" in the sentence that goes on at `i`, unless a negation stands before it. `stops`
 * has the places where a line or a sentence ends, and `negations` those of the negations, found once for the text: a text
 * can have thousands of commands, and this runs in one pass of a view.
 */
function laterCommand(text, i, stops, negations) {
  const end = nextFrom(stops, i, text.length), negation = nextFrom(negations, i, text.length);
  for (const m of text.slice(i, Math.min(end, negation)).matchAll(/\b(?:and|then)\s+/gi)) {
    const hit = commandAt(text, i + m.index + m[0].length);
    if (hit) return hit;
  }
  return null;
}

/** The pull requests at the start of what a node sent on a `pr` wire: one URL, or several with commas or spaces. */
export function outputPrs(value) {
  const out = [];
  for (const text of (Array.isArray(value) ? value : [value]).map((v) => String(v ?? "").trim())) {
    let hit = refAt(text, 0);
    while (hit) {
      out.push(hit.pr);
      const join = at(JOIN, text, hit.end) ?? at(/\s+/y, text, hit.end);
      hit = join && refAt(text, join.end);
    }
  }
  return addPrs([], out);
}

/**
 * What a run saved before runs kept `prs` still says about its pull requests: its request, what its nodes got and sent
 * on `pr` wires, and the notes that wait for a next round. Its log has only the start of each instruction, so it does
 * not count.
 */
export function savedPrs(run) {
  let out = targetsOf(run.text);
  for (const [id, node] of Object.entries(run.nodes ?? {})) {
    for (const i of [...Object.values(node.inputs ?? {}), node.held]) if (i?.type === "pr") out = addPrs(out, outputPrs(i.value));
    for (const w of wiresFrom(run.flow, id)) if (wireType(run.flow, w) === "pr") out = addPrs(out, outputPrs(node.outputs?.[w.name]));
    for (const note of node.notes ?? []) out = addPrs(out, targetsOf(note));
  }
  return out;
}

const NOTE = "\n\n## Note from the person\n\n";
const AFTER_NOTE = ["\n\n## Work that is not for this round\n\n", "\n\n## What you send\n\n", "\n\n## When you finish\n\n"];

/**
 * The "Note from the person" of a round's brief (see brief in run.js), or "". `others` has the texts that other sections
 * of the brief hold, such as the run's request: a heading inside one of them is not the brief's own.
 */
export function noteOf(brief, others = []) {
  let text = String(brief ?? "");
  for (const o of others) if (typeof o === "string" && o.trim()) text = text.split(o.trim()).join("");
  const from = text.lastIndexOf(NOTE);
  if (from < 0) return "";
  const rest = text.slice(from + NOTE.length);
  const ends = AFTER_NOTE.map((h) => rest.indexOf(h)).filter((i) => i >= 0);
  return ends.length ? rest.slice(0, Math.min(...ends)) : "";
}

const USER = "(?:[^@/\\s]+@)?", HOST = "(?:www\\.)?github\\.com", ALIAS = "(?:-[\\w.-]+)?", PORT = "(?::\\d+)?";
/** A git remote on GitHub: a web or git URL, an ssh URL, or git@host:owner/repo. */
const REMOTE = new RegExp(`^(?:(?:https?|git):\\/\\/${USER}${HOST}${PORT}\\/|ssh:\\/\\/${USER}${HOST}${ALIAS}${PORT}\\/|${USER}${HOST}${ALIAS}:\\/?)(${OWNER})\\/(${REPO})(?:\\.git)?\\/?$`, "i");

/**
 * The GitHub repo of a git remote's URL, as {owner, repo}, or null. Only over SSH is a host such as "github.com-work" an
 * alias for GitHub from the person's SSH settings; in a web URL it is another site.
 */
export function originOf(url) {
  const m = REMOTE.exec(String(url ?? "").trim());
  return m && named(m[2]) ? { owner: m[1], repo: m[2] } : null;
}

/** The branches a run or its agents made, as its record names them. */
function madeBranches(r) {
  const old = r.createdBranch === undefined;
  if (r.where === "folder") return !isDefaultBranch(r.branch) ? [] : old ? [legacyBranchOf(r.name, r.number)] : [r.plannedBranch, r.legacyBranch];
  return old ? [r.branch].filter((b) => b?.startsWith("af/")) : [r.createdBranch].filter((b) => b === r.branch);
}

/**
 * The branches that are only one run's, as a list by run id, for the search of its pull requests by their head: the one
 * the runner made for a worktree, or those of a run in a canvas folder that was on a default branch: the one its agents
 * make, and the af/ one they had before branches named their work. A run saved before `createdBranch` has its af/ branch.
 * A branch the folder was on before the run is not the run's own, and neither is one that 2 runs of a repo have.
 */
export function ownBranches(runs) {
  const found = new Map(), out = new Map();
  for (const r of runs) {
    for (const branch of new Set(madeBranches(r))) {
      if (!/^(?:af|fix|chore|feature)\/[\w./-]+$/.test(branch ?? "") || !branch.endsWith(`-${r.number}`)) continue;
      const key = `${r.repo}:${branch}`;
      found.set(key, [...(found.get(key) ?? []), { id: r.id, branch }]);
    }
  }
  for (const list of found.values()) if (list.length === 1) out.set(list[0].id, [...(out.get(list[0].id) ?? []), list[0].branch]);
  return out;
}

/** The run's pull requests with their repos: `prs` with each "PR #42" in the run's repo `origin`, or left out while that is not known. */
export function withRepo(prs, origin) {
  return addPrs([], (prs ?? []).flatMap((pr) => (pr.owner ? [pr] : origin ? [{ ...origin, number: pr.number }] : [])));
}

/** The page of a pull request, from its own fields. */
export const prUrl = (pr) => `https://github.com/${encodeURIComponent(pr.owner)}/${encodeURIComponent(pr.repo)}/pull/${Number(pr.number)}`;
