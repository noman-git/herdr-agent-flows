import { test } from "node:test";
import assert from "node:assert/strict";
import { ciOf, ghArgs, lookup, prStatus, readReply } from "../mods/agent-flows/prgithub.js";
import { reply, prNode, run, context } from "./support/github.mjs";

const pr = (number, repo = "api") => ({ owner: "acme", repo, number });
const OPEN = { state: "OPEN", draft: false, review: "APPROVED", mergeable: "MERGEABLE", merge: "CLEAN", base: "main", ci: "SUCCESS", failed: [] };
const word = (x) => { const s = prStatus({ ...OPEN, ...x }); return `${s.glyph} ${s.word} ${s.tone}`; };

test("each status and its color", () => {
  assert.equal(word({ state: "MERGED" }), "✓ merged muted");
  assert.equal(word({ state: "CLOSED" }), "■ closed muted");
  assert.equal(word({ merge: "DIRTY" }), "✕ conflict fail");
  assert.equal(word({ mergeable: "CONFLICTING" }), "✕ conflict fail");
  assert.equal(word({ ci: "FAILURE", failed: ["lint"] }), "✕ lint failed fail");
  assert.equal(word({ ci: "FAILURE", failed: ["integration tests on postgres"] }), "✕ integration tests… failed fail");
  assert.equal(word({ ci: "FAILURE", failed: ["lint", "test"] }), "✕ 2 checks failed fail");
  assert.equal(word({ ci: "ERROR" }), "✕ checks failed fail");
  assert.equal(word({ review: "CHANGES_REQUESTED" }), "✕ changes asked fail");
  assert.equal(word({ ci: "PENDING" }), "◐ CI running run");
  assert.equal(word({ ci: "EXPECTED" }), "◐ CI running run");
  assert.equal(word({ draft: true }), "◌ draft muted");
  assert.equal(word({ review: "REVIEW_REQUIRED" }), "○ needs review muted");
  assert.equal(word({ review: null }), "○ needs review muted");
  assert.equal(word({ merge: "BEHIND", base: "develop" }), "○ behind develop muted");
  assert.equal(word({ merge: "BLOCKED" }), "○ blocked by rules muted");
  assert.equal(word({}), "✓ ready to merge ok");
  assert.equal(word({ merge: "UNSTABLE" }), "✓ ready to merge ok");
  assert.equal(prStatus(null).word, "unknown");
  assert.equal(word({ unknown: true }), "? unknown muted");
});

test("the first status that holds wins", () => {
  const all = [["merge", "BEHIND", "behind main"], ["review", null, "needs review"], ["draft", true, "draft"], ["ci", "PENDING", "CI running"], ["review", "CHANGES_REQUESTED", "changes asked"], ["ci", "FAILURE", "checks failed"], ["mergeable", "CONFLICTING", "conflict"], ["state", "CLOSED", "closed"]];
  const x = { ...OPEN };
  for (const [key, value, want] of all) {
    x[key] = value;
    assert.equal(prStatus(x).word, want);
  }
});

test("an unknown merge field: never ready, and what holds without it still shows", () => {
  for (const x of [{ mergeable: "UNKNOWN" }, { merge: "UNKNOWN" }, { mergeable: "UNKNOWN", merge: "UNKNOWN" }, { merge: "" }, { mergeable: undefined }, { mergeable: "UNKNOWN", merge: "BLOCKED" }, { mergeable: "UNKNOWN", merge: "BEHIND" }]) {
    assert.equal(prStatus({ ...OPEN, ...x }).word, "unknown", JSON.stringify(x));
    assert.equal(prStatus({ ...OPEN, ...x, ci: "FAILURE", failed: ["test"] }).word, "test failed");
  }
  assert.equal(word({ mergeable: "UNKNOWN", merge: "DIRTY" }), "✕ conflict fail");
  assert.equal(word({ mergeable: "CONFLICTING", merge: "UNKNOWN" }), "✕ conflict fail");
  assert.equal(word({ mergeable: "UNKNOWN", ci: "PENDING" }), "◐ CI running run");
  assert.equal(word({ merge: "UNKNOWN", draft: true }), "◌ draft muted");
  assert.equal(word({ merge: "UNKNOWN", review: null }), "○ needs review muted");
});

test("CI: only the newest run of a check counts, whatever the rollup says", () => {
  assert.deepEqual(ciOf("FAILURE", [run(1, "test", "FAILURE"), run(9, "test", "SUCCESS"), run(2, "lint", "SUCCESS")]), { ci: "SUCCESS", failed: [] });
  assert.deepEqual(ciOf("FAILURE", [run(9, "test", null, "QUEUED"), run(1, "test", "FAILURE")]), { ci: "PENDING", failed: [] });
  assert.deepEqual(ciOf("SUCCESS", [run(1, "test", "SUCCESS"), run(9, "test", "FAILURE")]), { ci: "FAILURE", failed: ["test"] });
  assert.deepEqual(ciOf("FAILURE", [run(1, "test", "FAILURE"), run(9, "test", "SUCCESS", "COMPLETED", "Nightly")]), { ci: "FAILURE", failed: ["test"] });
  for (const c of ["ERROR", "TIMED_OUT", "CANCELLED", "STARTUP_FAILURE"]) assert.equal(ciOf("SUCCESS", [run(1, "test", c)]).ci, "FAILURE", c);
  for (const c of ["NEUTRAL", "SKIPPED"]) assert.equal(ciOf("SUCCESS", [run(1, "test", c)]).ci, "SUCCESS", c);
  assert.deepEqual(ciOf("PENDING", [context("build", "PENDING"), run(1, "test", "FAILURE")]), { ci: "FAILURE", failed: ["test"] });
  assert.equal(ciOf("PENDING", [context("build", "EXPECTED")]).ci, "PENDING");
  assert.deepEqual(ciOf("FAILURE", [context("build", "ERROR")]), { ci: "FAILURE", failed: ["build"] });
  assert.equal(ciOf("FAILURE", []).ci, "FAILURE");
  assert.equal(ciOf(null, []).ci, "");
});

test("one call reads several pull requests and branches, with every value as a variable", async () => {
  const calls = [];
  const got = await lookup(async (args) => {
    calls.push(args);
    return reply({ p0: { nameWithOwner: "acme/api", pullRequest: prNode(42) }, p1: { nameWithOwner: "acme/web", pullRequest: prNode(7, { state: "MERGED" }) }, b2: null, b0: { nameWithOwner: "acme/api", parent: null, pullRequests: { nodes: [{ number: 43, headRefName: "af/x-1", headRepository: { nameWithOwner: "Acme/API" } }] } } });
  }, { prs: [pr(42), pr(7, "web")], branches: [{ owner: "acme", repo: "api", branch: "af/x-1" }] });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 6), ["api", "graphql", "--hostname", "github.com", "-i", "-f"]);
  assert.ok(calls[0][6].startsWith("query=query($o0: String!, $r0: String!, $n0: Int!, $o1: String!"));
  assert.ok(!/mutation|acme|af\/x/.test(calls[0][6]));
  assert.deepEqual(calls[0].slice(7), ["-f", "o0=acme", "-f", "r0=api", "-F", "n0=42", "-f", "o1=acme", "-f", "r1=web", "-F", "n1=7", "-f", "o2=acme", "-f", "r2=api", "-f", "h2=af/x-1"]);
  assert.equal(prStatus(got.prs.get("acme/api#42")).word, "ready to merge");
  assert.equal(got.prs.get("acme/api#42").title, "Acme change 42");
  assert.equal(prStatus(got.prs.get("acme/web#7")).word, "merged");
  assert.deepEqual(got.branches.get("acme/api:af/x-1"), [{ owner: "acme", repo: "api", number: 43 }]);
});

test("a branch matches only its exact head repo and name, also in the parent of a fork", async () => {
  const node = (number, head, name = "af/x-1") => ({ number, headRefName: name, headRepository: head && { nameWithOwner: head } });
  const got = await lookup(async () => reply({ b0: { nameWithOwner: "me/api", pullRequests: { nodes: [node(1, "me/api"), node(2, "other/api"), node(3, null), node(4, "me/api", "af/x-12")] }, parent: { nameWithOwner: "acme/api", pullRequests: { nodes: [node(5, "me/api"), node(6, "other/api"), node(7, "acme/api")] } } } }), { branches: [{ owner: "me", repo: "api", branch: "af/x-1" }] });
  assert.deepEqual(got.branches.get("me/api:af/x-1"), [{ owner: "me", repo: "api", number: 1 }, { owner: "acme", repo: "api", number: 5 }]);
});

test("a partial reply: what it has stays, what it leaves out is unknown", async () => {
  const some = await lookup(async () => reply({ p0: { nameWithOwner: "acme/api", pullRequest: prNode(1) }, p1: null, p2: { nameWithOwner: "acme/api", pullRequest: prNode(3) }, p3: { nameWithOwner: "acme/api", pullRequest: { number: 4 } } }, { errors: [{ type: "NOT_FOUND", path: ["p1"], message: "no" }, { path: ["p2", "pullRequest", "commits"], message: "Something went wrong" }], code: 1 }), { prs: [pr(1), pr(2), pr(3), pr(4), pr(5)] });
  assert.deepEqual([...some.prs].map(([k, v]) => [k, v ? prStatus(v).word : null]), [["acme/api#1", "ready to merge"], ["acme/api#2", null], ["acme/api#3", null], ["acme/api#4", null], ["acme/api#5", null]]);
  const all = await lookup(async () => reply({ p0: { nameWithOwner: "acme/api", pullRequest: prNode(1) } }, { errors: [{ message: "timeout" }], code: 1 }), { prs: [pr(1)] });
  assert.equal(all.prs.get("acme/api#1"), null);
});

test("a commit with over 100 checks: every page counts, and a page of another commit or none gives unknown", async () => {
  const first = prNode(1, {}, { checks: [run(1, "a", "SUCCESS")], next: "c1" });
  const page = (checks, next, oid = "c0ffee") => reply({ p0: { pullRequest: { commits: { nodes: [{ commit: { oid, statusCheckRollup: { contexts: { pageInfo: { hasNextPage: Boolean(next), endCursor: next }, nodes: checks } } } }] } } } });
  const read = async (...pages) => {
    const list = [reply({ p0: { nameWithOwner: "acme/api", pullRequest: structuredClone(first) } }), ...pages];
    let n = 0;
    const got = await lookup(async () => list[Math.min(n++, list.length - 1)], { prs: [pr(1)] });
    return [n, got.prs.get("acme/api#1") && prStatus(got.prs.get("acme/api#1")).word];
  };
  assert.deepEqual(await read(page([run(2, "b", "SUCCESS")], "c2"), page([run(3, "c", "FAILURE")])), [3, "c failed"]);
  assert.deepEqual(await read(page([run(2, "b", "SUCCESS")], null, "other")), [2, null]);
  assert.deepEqual(await read({ code: 1, stdout: "", stderr: "timeout" }), [2, null]);
  assert.deepEqual(await read(page([run(2, "b", "SUCCESS")], "again")), [10, null]);
});

test("why there is no data, and how long to wait", () => {
  assert.match(readReply({ code: 4, stdout: "", stderr: "To get started with GitHub CLI, please run:  gh auth login" }).problem, /signed out/);
  assert.match(readReply({ code: 1, stdout: 'HTTP/2.0 401 Unauthorized\r\nServer: x\r\n\r\n{"message":"Bad credentials"}', stderr: "gh: Bad credentials" }).problem, /signed out/);
  assert.match(readReply({ code: 127, stdout: "", stderr: "gh: command not found" }).problem, /not found/);
  assert.equal(readReply({ code: 1, stdout: "", stderr: "" }).problem, "gh gave no answer");
  const limit = readReply(reply(null, { errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }], code: 1, remaining: 0, reset: 5000 }), 1000000);
  assert.match(limit.problem, /rate limit/);
  assert.equal(limit.until, 5000000);
  assert.equal(readReply(reply({}, { remaining: 0, reset: 5000 }), 1000000).until, 5000000);
  assert.equal(readReply(reply({}, { remaining: 10, reset: 5000 }), 1000000).until, 0);
  assert.equal(readReply({ code: 1, stdout: 'HTTP/2.0 403 Forbidden\r\nRetry-After: 60\r\n\r\n{"message":"You have exceeded a secondary rate limit"}', stderr: "" }, 1000000).until, 1060000);
});

test("gh gets texts with -f, so that a value cannot name a file", () => assert.deepEqual(ghArgs({ query: "q", vars: { a: "@/etc/passwd", n: 1 } }).slice(5), ["-f", "query=q", "-f", "a=@/etc/passwd", "-F", "n=1"]));
