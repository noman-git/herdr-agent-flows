// Reads pull requests from GitHub with the person's `gh` login, read only: the GraphQL queries, what a reply says, and
// the one status word of a pull request, with the words, the order and the colors of its line. A reply that
// is not complete gives "unknown" for the pull requests it leaves out. No Herdr imports: `call` runs the queries.

import { addPrs, prKey } from "./prs.js";

/** How many pull requests and branches one query asks for: GitHub cuts off a query that takes 10 seconds. */
export const BATCH = 10;
/** The most pages of 100 checks read for one commit; a commit with more shows as unknown. */
const CHECK_PAGES = 10;
/** How many pull requests of one branch are read. */
const PER_BRANCH = 20;

const CHECKS = `pageInfo { hasNextPage endCursor } nodes { __typename ... on CheckRun { databaseId name status conclusion checkSuite { workflowRun { workflow { name } } } } ... on StatusContext { context state } }`;
const PR = `number title state isDraft reviewDecision mergeable mergeStateStatus baseRefName commits(last: 1) { nodes { commit { oid statusCheckRollup { state contexts(first: 100) { ${CHECKS} } } } } }`;
const HEADS = `nameWithOwner pullRequests(headRefName: $h, first: ${PER_BRANCH}, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { number headRefName headRepository { nameWithOwner } } }`;

/** One query with a field for each part, `{as, types, vars, body}`; a "$x" in a part's body and names becomes "$x<n>". */
function join(parts) {
  const types = [], vars = {}, fields = [];
  parts.forEach((p, i) => {
    for (const [name, type] of Object.entries(p.types)) types.push(`$${name}${i}: ${type}`);
    for (const [name, value] of Object.entries(p.vars)) vars[`${name}${i}`] = value;
    fields.push(`${p.as}: ${p.body.replace(/\$([a-z])\b/g, `$$$1${i}`)}`);
  });
  return { query: `query(${types.join(", ")}) { ${fields.join(" ")} }`, vars };
}

const REPO = { o: "String!", r: "String!" };
const prPart = (pr, i) => ({ as: `p${i}`, types: { ...REPO, n: "Int!" }, vars: { o: pr.owner, r: pr.repo, n: pr.number }, body: `repository(owner: $o, name: $r) { nameWithOwner pullRequest(number: $n) { ${PR} } }` });
const checksPart = (pr, i, after) => ({ as: `p${i}`, types: { ...REPO, n: "Int!", c: "String!" }, vars: { o: pr.owner, r: pr.repo, n: pr.number, c: after }, body: `repository(owner: $o, name: $r) { pullRequest(number: $n) { commits(last: 1) { nodes { commit { oid statusCheckRollup { contexts(first: 100, after: $c) { ${CHECKS} } } } } } } }` });
const branchPart = (b, i) => ({ as: `b${i}`, types: { ...REPO, h: "String!" }, vars: { o: b.owner, r: b.repo, h: b.branch }, body: `repository(owner: $o, name: $r) { ${HEADS} parent { ${HEADS} } }` });

/** The arguments of `gh` for a query: -f sends a text as it is, -F a number; -i prints the headers with the rate limit. */
export function ghArgs({ query, vars }) {
  const args = ["api", "graphql", "--hostname", "github.com", "-i", "-f", `query=${query}`];
  for (const [k, v] of Object.entries(vars)) args.push(typeof v === "number" ? "-F" : "-f", `${k}=${v}`);
  return args;
}

/**
 * What `gh api -i` printed, as `{data, bad, problem, until}`: the data, the fields with an error (`all` for an error of
 * the whole query), why there is no data, and until when the rate limit asks to wait (ms since 1970, 0 for none).
 */
export function readReply(r, now = Date.now()) {
  const out = String(r?.stdout ?? ""), err = String(r?.stderr ?? "");
  const cut = /\r?\n\r?\n/.exec(out);
  const head = cut ? out.slice(0, cut.index) : "", text = cut ? out.slice(cut.index + cut[0].length) : "";
  const header = (name) => new RegExp(`^${name}:\\s*(\\S+)`, "im").exec(head)?.[1] ?? null;
  const http = Number(/^HTTP\/\S+\s+(\d+)/.exec(head)?.[1] ?? 0);
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {}
  const errors = Array.isArray(body?.errors) ? body.errors : [];
  const said = `${err} ${body?.message ?? ""} ${errors.map((e) => `${e?.type} ${e?.message}`).join(" ")}`;
  const spent = header("x-ratelimit-remaining") === "0";
  const limited = http === 429 || header("retry-after") !== null || /rate.?limit/i.test(said);
  const reset = Number(header("x-ratelimit-reset")) * 1000, after = Number(header("retry-after")) * 1000;
  const until = after > 0 ? now + after : (spent || limited) && reset > now ? reset : 0;
  const data = body?.data && typeof body.data === "object" ? body.data : null;
  const problem = data ? "" : limited ? "GitHub's rate limit is used up" : r?.code === 4 || http === 401 ? "gh is signed out: run gh auth login" : (err.trim().split("\n")[0] || "gh gave no answer").slice(0, 200);
  return { data, bad: new Set(errors.map((e) => (Array.isArray(e?.path) && e.path.length ? String(e.path[0]) : "all"))), problem, until };
}

const FAILED = ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "STARTUP_FAILURE"];
const nameOf = (c) => c.name ?? c.context ?? "?";
/** Only the newest run of each check, by its workflow and name: a rerun leaves the older ones on the commit. */
function newest(checks) {
  const kept = new Map();
  for (const c of checks) {
    const key = JSON.stringify([c.checkSuite?.workflowRun?.workflow?.name ?? "", nameOf(c)]), was = kept.get(key);
    if (!was || (c.databaseId ?? -1) > (was.databaseId ?? -1)) kept.set(key, c);
  }
  return [...kept.values()];
}
const isDone = (c) => (c.context !== undefined ? !["PENDING", "EXPECTED"].includes(c.state) : c.status === "COMPLETED");

/** The CI of a commit from its rollup state and all its checks: `{ci, failed}`, from its latest try of each check. */
export function ciOf(state, all) {
  const checks = newest(all), failed = checks.filter((c) => FAILED.includes(c.conclusion ?? c.state)).map(nameOf);
  if (!checks.length) return { ci: state ?? "", failed };
  return { ci: failed.length ? "FAILURE" : checks.every(isDone) ? "SUCCESS" : "PENDING", failed };
}

/** A check's name, cut so that "failed" after it still fits in its column; the line's tooltip has it in full. */
const short = (name) => (name.length > 18 ? `${name.slice(0, 17).trimEnd()}…` : name);

/**
 * The status of a pull request that `lookup` read, the first that holds, as `{glyph, word, tone}`; the tone is a key of
 * prInk in ui.js. While GitHub still works out the merge state, only what holds without it shows, else "unknown".
 */
export function prStatus(pr) {
  const unknown = { glyph: "?", word: "unknown", tone: "muted" };
  if (pr?.state === "MERGED") return { glyph: "✓", word: "merged", tone: "muted" };
  if (pr?.state === "CLOSED") return { glyph: "■", word: "closed", tone: "muted" };
  if (pr?.state !== "OPEN" || pr.unknown) return unknown;
  const failed = pr.failed ?? [];
  if (pr.merge === "DIRTY" || pr.mergeable === "CONFLICTING") return { glyph: "✕", word: "conflict", tone: "fail" };
  if (["FAILURE", "ERROR"].includes(pr.ci)) return { glyph: "✕", word: failed.length === 1 ? `${short(failed[0])} failed` : failed.length ? `${failed.length} checks failed` : "checks failed", tone: "fail" };
  if (pr.review === "CHANGES_REQUESTED") return { glyph: "✕", word: "changes asked", tone: "fail" };
  if (["PENDING", "EXPECTED"].includes(pr.ci)) return { glyph: "◐", word: "CI running", tone: "run" };
  if (pr.draft) return { glyph: "◌", word: "draft", tone: "muted" };
  if (pr.review !== "APPROVED") return { glyph: "○", word: "needs review", tone: "muted" };
  if (pr.mergeable !== "MERGEABLE" || !pr.merge || pr.merge === "UNKNOWN") return unknown;
  if (pr.merge === "BEHIND") return { glyph: "○", word: `behind ${pr.base || "base"}`, tone: "muted" };
  if (pr.merge === "BLOCKED") return { glyph: "○", word: "blocked by rules", tone: "muted" };
  return { glyph: "✓", word: "ready to merge", tone: "ok" };
}

/** GitHub's "owner/name" as {owner, repo}, or null when it is not one. */
function repoOf(name) {
  const m = /^([a-z\d][a-z\d-]*)\/([\w.-]+)$/i.exec(String(name ?? ""));
  return m && { owner: m[1], repo: m[2] };
}

/** The last commit of a pull request in a reply, or null. */
const commitOf = (node) => node?.commits?.nodes?.[0]?.commit ?? null;
const isPage = (c) => Array.isArray(c?.nodes) && typeof c.pageInfo?.hasNextPage === "boolean" && c.nodes.every((n) => n && typeof n === "object");

/** What a reply says about a pull request with all its `checks`, or null when a field it needs is not there. */
function recordOf(pr, field, checks) {
  const node = field?.pullRequest, at = repoOf(field?.nameWithOwner), commit = commitOf(node);
  if (!at || node?.number !== pr.number || typeof node.title !== "string" || !["OPEN", "MERGED", "CLOSED"].includes(node.state)) return null;
  const out = { ...at, number: pr.number, title: node.title, state: node.state };
  if (node.state !== "OPEN") return out;
  if (!commit) return null;
  return { ...out, draft: node.isDraft === true, review: node.reviewDecision ?? null, mergeable: node.mergeable ?? "UNKNOWN", merge: node.mergeStateStatus ?? "UNKNOWN", base: node.baseRefName ?? "", ...ciOf(commit.statusCheckRollup?.state, checks) };
}

/**
 * Reads pull requests and the ones of branches, at most BATCH of both, with `call(args)`, which gives what `gh` printed.
 * Gives `{prs, branches, problem, until}`: `prs` by key (prKey) and `branches` by "owner/repo:branch", with null for one
 * the replies do not tell completely. A branch has the pull requests, in any state, whose head is that branch of that
 * very repo, in the repo itself or, for a fork, in its parent.
 */
export async function lookup(call, { prs = [], branches = [] }) {
  const out = { prs: new Map(prs.map((p) => [prKey(p), null])), branches: new Map(branches.map((b) => [branchKey(b), null])), problem: "", until: 0 };
  const ask = async (parts) => {
    const reply = readReply(await call(ghArgs(join(parts))));
    out.until = Math.max(out.until, reply.until);
    if (!reply.data) out.problem = reply.problem;
    return (as) => (reply.data && !reply.bad.has("all") && !reply.bad.has(as) ? reply.data[as] ?? null : null);
  };
  if (!prs.length && !branches.length) return out;
  const get = await ask([...prs.map(prPart), ...branches.map(branchPart)]);
  branches.forEach((b, i) => {
    const field = get(`b${i}`), head = field?.nameWithOwner;
    const lists = [field, field?.parent].filter(Boolean);
    if (!repoOf(head) || !lists.every((l) => repoOf(l.nameWithOwner) && Array.isArray(l.pullRequests?.nodes))) return;
    const mine = lists.flatMap((l) => l.pullRequests.nodes
      .filter((n) => Number.isInteger(n?.number) && n.headRefName === b.branch && String(n.headRepository?.nameWithOwner ?? "").toLowerCase() === head.toLowerCase())
      .map((n) => ({ ...repoOf(l.nameWithOwner), number: n.number })));
    out.branches.set(branchKey(b), addPrs([], mine));
  });
  let open = [];
  prs.forEach((pr, i) => {
    const field = get(`p${i}`), rollup = commitOf(field?.pullRequest)?.statusCheckRollup;
    if (!field || (rollup && !isPage(rollup.contexts))) return;
    const checks = rollup?.contexts.nodes ?? [], page = rollup?.contexts.pageInfo;
    if (page?.hasNextPage && field.pullRequest.state === "OPEN") open.push({ pr, field, checks, after: page.endCursor });
    else out.prs.set(prKey(pr), recordOf(pr, field, checks));
  });
  for (let n = 1; open.length && n < CHECK_PAGES; n += 1) {
    const more = await ask(open.map((x, i) => checksPart(x.pr, i, String(x.after))));
    open = open.filter((x, i) => {
      const commit = commitOf(more(`p${i}`)?.pullRequest), page = commit?.statusCheckRollup?.contexts;
      if (!isPage(page) || commit.oid !== commitOf(x.field.pullRequest).oid) return false;
      x.checks.push(...page.nodes);
      x.after = page.pageInfo.endCursor;
      if (page.pageInfo.hasNextPage) return true;
      out.prs.set(prKey(x.pr), recordOf(x.pr, x.field, x.checks));
      return false;
    });
  }
  return out;
}

/** The key of a branch of a repo: "owner/repo:branch", the repo in small letters. */
export const branchKey = (b) => `${`${b.owner}/${b.repo}`.toLowerCase()}:${b.branch}`;
