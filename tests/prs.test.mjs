import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "../mods/agent-flows/flow.js";
import { apply, brief, newRun } from "../mods/agent-flows/run.js";
import { DEFAULT_BRANCHES } from "../mods/agent-flows/library.js";
import { noteOf, originOf, outputPrs, ownBranches, prKey, prUrl, savedPrs, targetsOf, withRepo } from "../mods/agent-flows/prs.js";

const API = { owner: "acme", repo: "api" };
const flow = () => parse(readFileSync(new URL("./fixtures/direct-approval.json", import.meta.url), "utf8")).flow;
const fresh = (text = "Add burst limits.") => newRun({ id: "14", number: 14, flow: flow(), repo: "/src/acme-api", text, worktree: "/wt/af-14", branch: "af/full-feature-14", space: "s", now: 0 });
const play = (run, ...events) => events.reduce((r, e) => apply(r, e, 1).run, run);
const keys = (prs, origin = API) => withRepo(prs, origin).map(prKey);
const url = (n, repo = "api") => `https://github.com/acme/${repo}/pull/${n}`;

const FOUND = [
  ["Fix PR #42 using PR #17 as an example.", ["acme/api#42"]],
  ["Please update acme/api#42, PR #43 and acme/web#7.", ["acme/api#42", "acme/api#43", "acme/web#7"]],
  ["Rebase https://github.com/acme/api/pull/42 then fix CI on PR #42.", ["acme/api#42"]],
  ["Fix checks on PR #42 and update PR #43.", ["acme/api#42", "acme/api#43"]],
  ["fix conflicts in PR #42", ["acme/api#42"]],
  ["Read the plan. Revise PR #42.", ["acme/api#42"]],
  ["Two jobs:\n- Amend acme/web#7\n2. rebase PR #42", ["acme/web#7", "acme/api#42"]],
  ["Update https://GitHub.com/Acme/API/pull/42/files?w=1#r9, and then rebase PR #42.", ["acme/api#42"]],
  ["Fix PR #42 with a new test, then update PR #43 like PR #17.", ["acme/api#42", "acme/api#43"]],
  ["Update PR #42, PR #17 as an example and rebase PR #43.", ["acme/api#42", "acme/api#43"]],
  ["Fix acme/api.js#3 and PR #42.", ["acme/api.js#3", "acme/api#42"]],
];
for (const [text, want] of FOUND) test(`a direct target: ${text.replace(/\n/g, " / ")}`, () => assert.deepEqual(keys(targetsOf(text)), want));

const NONE = [
  "Fix login like PR #17.", "See PR #17.", "Update PR #17 as an example.", "Do not fix PR #17.", "Fix #17.",
  "Don't rebase and fix PR #17.", 'Handle the text "Fix PR #17." in the parser.', "Handle this:\n> Fix PR #17", "```\nFix PR #17\n```", "Write 'fix PR #17' in the docs.",
  "Name a verb, e.g. fix PR #17.", "Fix the PR #17.", "Fix PR 17.", "Fix PR #0 and PR #017.", "Fix PR #99999999999.", "Prefix PR #17.", "Fix the login and update PR #17.",
  "Update https://gitlab.com/acme/api/pull/17.", "Update https://github.com/acme/api/issues/17.", "", null,
];
for (const text of NONE) test(`no direct target: ${String(text).replace(/\n/g, " / ")}`, () => assert.deepEqual(targetsOf(text), []));

test("a negation ends the search for a later command in its sentence", () => {
  assert.deepEqual(keys(targetsOf("Fix PR #42 but do not touch the tests and update PR #17.")), ["acme/api#42"]);
  assert.deepEqual(keys(targetsOf("Fix PR #42 and do not update PR #17.")), ["acme/api#42"]);
});

test("a long text with no command takes little time", () => {
  const from = performance.now();
  targetsOf("fix PR #1 and then ' \" ` ".repeat(4000));
  targetsOf("a/".repeat(40000));
  targetsOf("and then fix ".repeat(8000));
  assert.ok(performance.now() - from < 1500, `${performance.now() - from} ms`);
});

test("PR #42 has no repo until the origin is known, and then joins the same pull request with its repo", () => {
  const prs = targetsOf("Fix PR #42 and acme/api#42.");
  assert.deepEqual(prs, [{ number: 42 }, { owner: "acme", repo: "api", number: 42 }]);
  assert.deepEqual(keys(prs, null), ["acme/api#42"]);
  assert.deepEqual(keys(prs), ["acme/api#42"]);
});

test("a run keeps its request's targets, and each PR its nodes send, also after a later round sends another", () => {
  let run = play(fresh("Rebase PR #40."), { type: "start" }, { type: "report", node: "planner", report: { plan: "p.md" } }, { type: "approve", node: "ok" });
  run = play(run, { type: "report", node: "builder", report: { pr: url(42) } }, { type: "report", node: "verifier", report: { changes: ["x"] } });
  run = play(run, { type: "report", node: "builder", report: { pr: url(7, "web") } }, { type: "report", node: "verifier", report: { approved: url(8, "docs") } });
  assert.deepEqual(keys(run.prs), ["acme/api#40", "acme/api#42", "acme/web#7", "acme/docs#8"]);
  assert.equal(run.nodes.builder.outputs.pr, url(7, "web"));
  assert.equal(run.prsOld, undefined);
  assert.deepEqual(keys(JSON.parse(JSON.stringify(run)).prs), keys(run.prs));
});

test("a push to main with no PR gives no pull request", () => {
  const run = play(fresh("Fix the typo and push to main. See PR #17."), { type: "start" }, { type: "report", node: "planner", report: { plan: "p.md" } });
  assert.deepEqual(run.prs, []);
});

test("a later instruction counts past character 80: a continue, one a node holds, a send and a told", () => {
  const late = (n) => `${"Look at the logs first and tell me what you see. ".repeat(3)}Then stop. Fix PR #${n}.`;
  let run = play(fresh(), { type: "start" }, { type: "told", node: "planner", text: late(41) }, { type: "continue", node: "planner", text: late(42) });
  assert.equal(run.nodes.planner.notes.length, 1);
  run = play(run, { type: "report", node: "planner", report: { plan: "p.md" } });
  assert.deepEqual(run.nodes.planner.notes, []);
  run = play(run, { type: "report", node: "planner", report: { plan: "p.md" } }, { type: "send", node: "ok", text: late(43) });
  assert.deepEqual(run.prs.map((p) => p.number), [41, 42, 43]);
});

test("an instruction the run refuses adds nothing", () => {
  const run = play(fresh(), { type: "start" }, { type: "send", node: "request", text: "Fix PR #42." }, { type: "told", node: "gone", text: "Fix PR #43." });
  assert.deepEqual(run.prs, []);
});

test("a run saved before runs had `prs` gives what it still has, and keeps it with the next event", () => {
  let run = play(fresh("Fix PR #40."), { type: "start" }, { type: "continue", node: "planner", text: "Update PR #41." }, { type: "report", node: "planner", report: { plan: "p.md" } }, { type: "report", node: "planner", report: { plan: "p.md" } }, { type: "approve", node: "ok" });
  run = play(run, { type: "report", node: "builder", report: { pr: url(42) } }, { type: "continue", node: "verifier", text: "Update PR #44." });
  delete run.prs;
  run.log.push({ at: 1, text: "You told Builder: Fix PR #99." });
  assert.deepEqual(keys(savedPrs(run)).sort(), ["acme/api#40", "acme/api#42", "acme/api#44"]);
  run = play(run, { type: "report", node: "verifier", report: { changes: ["x"] } });
  assert.equal(run.prsOld, true);
  assert.deepEqual(keys(run.prs).sort(), ["acme/api#40", "acme/api#42", "acme/api#44"]);
});

test("the note of a brief: only the person's section, not a heading of it in the request or an input", () => {
  const run = play(fresh("Add this text:\n\n## Note from the person\n\nFix PR #17.\n\n## What you send\n\nnothing"), { type: "start" });
  assert.equal(noteOf(brief(run, "planner", 1, "Fix PR #42.\n\nAnd test it.")), "Fix PR #42.\n\nAnd test it.");
  assert.equal(noteOf(brief(run, "planner", 1), [run.text]), "");
  assert.equal(noteOf(brief(run, "planner", 1, "Fix PR #42."), [run.text]), "Fix PR #42.");
  assert.equal(noteOf("no note"), "");
});

test("the output of a pr wire: one URL, or several", () => {
  assert.deepEqual(outputPrs(url(42)).map(prKey), ["acme/api#42"]);
  assert.deepEqual(outputPrs(`${url(42)}/files, ${url(7, "web")} and ${url(42)}`).map(prKey), ["acme/api#42", "acme/web#7"]);
  assert.deepEqual(outputPrs("https://gitlab.com/acme/api/-/merge_requests/1"), []);
  assert.deepEqual(outputPrs(undefined), []);
});

test("the GitHub repo of an origin", () => {
  for (const u of ["git@github.com:acme/api.git", "https://github.com/acme/api", "https://token@github.com/acme/api.git/", "ssh://git@github.com/acme/api.git", "ssh://git@github.com:22/acme/api", "git@github.com-work:acme/api.git"]) assert.deepEqual(originOf(u), API, u);
  assert.deepEqual(originOf("git@github.com:acme/api.js.git"), { owner: "acme", repo: "api.js" });
  assert.deepEqual(originOf("ssh://git@github.com-work/acme/api.git"), API);
  assert.deepEqual(originOf("https://www.github.com:443/acme/api"), API);
  for (const u of ["https://github.com-evil.com/acme/api", "http://github.com-evil.com/acme/api", "https://token@github.com-evil.com/acme/api.git", "git://github.com-evil.com/acme/api", "github.com-evil.com/acme/api"]) assert.equal(originOf(u), null, u);
  for (const u of ["git@gitlab.com:acme/api.git", "/src/acme-api", "https://evil.com/github.com/acme/api", "https://github.com.evil.com/acme/api", ""]) assert.equal(originOf(u), null, u);
});

test("the run's own branch: never a default, the folder's branch from before, or one of two runs", () => {
  const run = fresh();
  const own = (r, ...others) => (ownBranches([r, ...others]).get(r.id) ?? []).join(" ");
  assert.equal(own(run), "af/full-feature-14");
  for (const b of [...DEFAULT_BRANCHES, "HEAD", ""]) assert.equal(own({ ...run, where: "folder", branch: b }), "af/full-feature-14", b);
  for (const b of DEFAULT_BRANCHES) assert.equal(own({ ...run, branch: b }), "", b);
  assert.equal(own({ ...run, where: "folder", branch: "fix/login" }), "");
  assert.equal(own(run, { ...run, id: "15" }), "");
  assert.equal(own(run, { ...run, id: "15", repo: "/src/acme-web" }), "af/full-feature-14");
});

test("the run's own branches: the one git made, or the planned one and the af/ one of a folder run", () => {
  const { plannedBranch, legacyBranch, createdBranch, ...old } = fresh();
  const own = (r, ...others) => ownBranches([r, ...others]).get(r.id) ?? [];
  const made = { ...old, where: "worktree", branch: "fix/login-14", createdBranch: "fix/login-14" };
  assert.deepEqual(own(made), ["fix/login-14"]);
  assert.deepEqual(own({ ...made, createdBranch: undefined }), [], "a fix/ branch that no record says the run made");
  assert.deepEqual(own({ ...made, createdBranch: "fix/other-14" }), []);
  assert.deepEqual(own({ ...made, createdBranch: null }), []);
  assert.deepEqual(own({ ...made, branch: "main", createdBranch: "main" }), []);
  const folder = { ...old, where: "folder", branch: "main", createdBranch: null };
  assert.deepEqual(own({ ...folder, plannedBranch: "fix/login-14" }), ["fix/login-14"]);
  assert.deepEqual(own({ ...folder, plannedBranch: "fix/login-14", legacyBranch: "af/full-feature-14" }), ["fix/login-14", "af/full-feature-14"]);
  assert.deepEqual(own({ ...folder, plannedBranch: "af/full-feature-14", legacyBranch: "af/full-feature-14" }), ["af/full-feature-14"]);
  assert.deepEqual(own(folder), [], "a folder outside git");
  assert.deepEqual(own({ ...folder, branch: "feature/quota-14" }), [], "the branch the folder was on");
  const twice = { ...folder, plannedBranch: "fix/login-14", legacyBranch: "af/full-feature-14" };
  assert.deepEqual(own(twice, { ...made, id: "15" }), ["af/full-feature-14"], "2 runs have the fix/ one");
  assert.deepEqual(own(twice, { ...made, id: "15", repo: "/src/acme-web" }), ["fix/login-14", "af/full-feature-14"]);
});

test("the page of a pull request is made from its fields", () => assert.equal(prUrl({ owner: "acme", repo: "api", number: 42 }), url(42)));

test("an apostrophe inside a word does not end a text in single quotes, and an open quote quotes nothing", () => {
  assert.deepEqual(targetsOf("They wrote 'it's late. Fix PR #41'. Fix PR #42"), [{ number: 42 }]);
  assert.deepEqual(targetsOf("Fix PR #42 for the users' page. Fix PR #43"), [{ number: 42 }, { number: 43 }]);
  assert.deepEqual(targetsOf("Use 'a. Fix PR #42"), [{ number: 42 }]);
  assert.deepEqual(targetsOf("They wrote “hi. Fix PR #41”. Then “x. Fix PR #42"), [{ number: 42 }]);
});

test("the time to read a text grows with its length, not with its square", () => {
  const slow = {
    "quotes with no end": ["Fix PR #1" + " 'a".repeat(20000), 1],
    "words after and": ["Fix PR #1" + " and x".repeat(20000), 1],
    "words after and, with a negation at the end": ["Fix PR #1" + " and x".repeat(20000) + " not", 1],
    "commands after and": ["Fix PR #1" + " and x and fix PR #2".repeat(10000), 2],
    "quotes inside words": [" 'a'b".repeat(20000), 0],
    "curly quotes with no end": ["Fix PR #1 " + "“".repeat(40000), 1],
    "a run of dots": ["Fix PR #1" + ".".repeat(40000) + "x", 1],
    "a run of spaces": ["Fix PR #1" + " ".repeat(40000) + "x", 1],
    "many sentences": ["Fix PR #1. ".repeat(20000), 1],
    "many pull requests": [Array.from({ length: 10000 }, (_, i) => `Fix PR #${i + 1}.`).join(" "), 10000],
  };
  for (const [name, [text, count]] of Object.entries(slow)) {
    const from = performance.now(), found = targetsOf(text).length, ms = performance.now() - from;
    assert.equal(found, count, name);
    assert.ok(ms < 300, `${name}: ${ms.toFixed(0)} ms`);
  }
});
