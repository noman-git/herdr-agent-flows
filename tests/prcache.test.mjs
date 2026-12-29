// The shared pull request cache: how many calls it makes for the views, and what stays true when a call fails or hangs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { host, reset } from "herdr";
import { DATA, canvas, canvasView, fakeClock, loopCx, openView, runOf, wait } from "./support/canvasview.mjs";
import { fakeFiles } from "./support/fs.mjs";
import { fakeGh, prNode, reply } from "./support/github.mjs";
import { JOB_MS, POLL_MS, PrCache } from "../mods/agent-flows/prcache.js";
import { prsNow, runnerNow } from "../mods/agent-flows/main.js";

const PATH = `${DATA}/pr-cache.json`;
const REPO = "/w/acme-api";
const runWith = (n, over = {}) => ({ ...JSON.parse(runOf(n)), repo: REPO, worktree: `/w/wt/${n}`, where: "worktree", prs: [], ...over });
const pr = (number, repo = "api") => ({ owner: "acme", repo, number });

/** Puts a fake gh and git before the exec of the fake files; `log` has the git calls. */
function withGitHub(github, { origin = "git@github.com:acme/api.git" } = {}) {
  const gh = fakeGh(github), files = host.exec, git = [];
  host.exec = async (bin, args, o) => {
    if (bin === "gh") return gh.exec(args, o);
    if (bin === "git" && args.includes("get-url")) { git.push(args[1]); return origin ? { code: 0, stdout: `${origin}\n`, stderr: "" } : { code: 2, stdout: "", stderr: "error: No such remote 'origin'" }; }
    return files(bin, args, o);
  };
  return { gh, git };
}

function setup(github, options = {}) {
  reset();
  const { files } = fakeFiles(options.files), clock = fakeClock();
  const cache = new PrCache({ path: PATH, ...options.cache });
  /** Checks until no job is due at this time, as the passes of a view do. */
  const settle = async (runs, all = runs, c = cache) => {
    for (let i = 0; i < 20; i += 1) {
      const job = c.check(runs, all);
      if (!job) return;
      await job.done;
    }
    assert.fail("the jobs do not end");
  };
  return { files, clock, cache, settle, ...withGitHub(github, options) };
}
const words = (cache, runs, all = runs) => Object.fromEntries([...cache.rows(runs, all)].map(([id, list]) => [id, list.map((r) => `${r.ref} ${r.word}`)]));

test("an open pull request is read once a minute, and a merged one never again, also after a reload", async () => {
  const github = { prs: { "acme/api#42": {}, "acme/api#40": { state: "MERGED" } } };
  const { files, clock, cache, settle, gh, git } = setup(github);
  const runs = [runWith(1, { prs: [pr(42), pr(40)] })];
  await settle(runs);
  assert.deepEqual(gh.asked, [["acme/api#42", "acme/api#40"], ["acme/api:af/api-1"]]);
  assert.equal(git.length, 1);
  assert.deepEqual(words(cache, runs), { 1: ["acme/api #42 ready to merge", "acme/api #40 merged"] });
  const row = cache.rows(runs, runs).get("1")[0];
  assert.deepEqual([row.url, row.title], ["https://github.com/acme/api/pull/42", "Acme change 42"]);
  const first = gh.asked.length;
  clock.t += POLL_MS - 1;
  await settle(runs);
  assert.equal(gh.asked.length, first, "nothing is due before the minute ends");
  clock.t += 1;
  github.prs["acme/api#42"] = { state: "MERGED" };
  await settle(runs);
  assert.deepEqual(gh.asked.slice(first), [["acme/api#42"]]);
  assert.deepEqual(words(cache, runs), { 1: ["acme/api #42 merged", "acme/api #40 merged"] });
  clock.t += 100 * POLL_MS;
  await settle(runs);
  const again = new PrCache({ path: PATH });
  await settle(runs, runs, again);
  assert.equal(gh.asked.length, first + 1, "no more reads for merged ones, in this build and the next");
  assert.deepEqual(words(again, runs), words(cache, runs));
  assert.ok(files.get(PATH).includes("Acme change 42"));
});

test("a run's own branch: an empty answer stays until new work or the run's end, and what it finds joins the named ones", async () => {
  const github = { prs: { "acme/api#50": {} }, heads: {} };
  const { clock, cache, settle, gh } = setup(github);
  const run = runWith(5, { status: "running", nodes: { build: { state: "working", round: 1 } } });
  await settle([run]);
  clock.t += 60 * POLL_MS;
  await settle([run]);
  assert.deepEqual(gh.asked, [["acme/api:af/api-5"]]);
  github.heads["acme/api:af/api-5"] = [50];
  const next = { ...run, nodes: { build: { state: "done", round: 1 } } };
  await settle([next]);
  assert.deepEqual(gh.asked.slice(1), [["acme/api:af/api-5"], ["acme/api#50"]]);
  assert.deepEqual(words(cache, [next]), { 5: ["acme/api #50 ready to merge"] });
  await settle([{ ...next, status: "done" }]);
  assert.equal(gh.asked.length, 4, "the run's end looks once more");
});

test("a continued folder run shows the merged pull request of its deleted af/ branch and the new one, also after a reload", async () => {
  const github = { prs: { "acme/api#50": { state: "MERGED" }, "acme/api#51": {} }, heads: { "acme/api:af/api-5": [50] } };
  const { cache, settle, gh } = setup(github);
  const old = runWith(5, { where: "folder", worktree: REPO, branch: "main" });
  await settle([old]);
  assert.deepEqual(words(cache, [old]), { 5: ["acme/api #50 merged"] });
  const next = { ...old, createdBranch: null, plannedBranch: "fix/login-5", legacyBranch: "af/api-5", nodes: { build: { state: "working", round: 2 } } };
  github.heads["acme/api:fix/login-5"] = [51, 50];
  const first = gh.asked.length;
  await settle([next]);
  assert.deepEqual(gh.asked[first].sort(), ["acme/api:af/api-5", "acme/api:fix/login-5"]);
  assert.deepEqual(words(cache, [next]), { 5: ["acme/api #51 ready to merge", "acme/api #50 merged"] });
  const again = new PrCache({ path: PATH });
  const run = JSON.parse(JSON.stringify(next));
  await settle([run], [run], again);
  assert.deepEqual(words(again, [run]), { 5: ["acme/api #51 ready to merge", "acme/api #50 merged"] });
});

test("a run's worktree branch with the name of its work finds its pull request, and a head is asked once", async () => {
  const github = { prs: { "acme/api#60": {} }, heads: { "acme/api:fix/login-6": [60] } };
  const { cache, settle, gh } = setup(github);
  const run = runWith(6, { branch: "fix/login-6", createdBranch: "fix/login-6" });
  await settle([run]);
  assert.deepEqual(gh.asked, [["acme/api:fix/login-6"], ["acme/api#60"]]);
  assert.deepEqual(words(cache, [run]), { 6: ["acme/api #60 ready to merge"] });
});

test("a short number in the text gets the origin's repo, and a folder with no GitHub origin gives none", async () => {
  const github = { prs: { "acme/api#7": {} } };
  const a = setup(github);
  const runs = [runWith(1, { prs: [{ number: 7 }] })];
  assert.deepEqual(words(a.cache, runs), {});
  await a.settle(runs);
  assert.deepEqual(words(a.cache, runs), { 1: ["acme/api #7 ready to merge"] });
  const b = setup(github, { origin: null });
  await b.settle(runs);
  b.clock.t += 60 * POLL_MS;
  await b.settle(runs);
  assert.deepEqual([b.gh.asked.length, b.git.length], [0, 1], "the origin is read once");
});

test("an old run's briefs are read once, only the person's notes in them, and a brief that is gone is skipped", async () => {
  const github = { prs: { "acme/api#31": {}, "acme/api#32": {} } };
  const note = (n) => `# Brief\n\n## The request\n\nWork\n\n## Note from the person\n\nUpdate https://github.com/acme/api/pull/${n} please.\n\n## When you finish\n\nWrite the report. See https://github.com/acme/api/pull/99\n`;
  const t = setup(github);
  const agent = canvas.nodes.find((n) => n.kind === "agent").id;
  const run = runWith(9, { prs: undefined, nodes: { [agent]: { state: "done", round: 3, inputs: {}, outputs: {} } } });
  t.files.set(`/w/wt/9/.agent-flows/9/${agent}-3.md`, note(31));
  t.files.set(`/w/wt/9/.agent-flows/9/${agent}-1.md`, note(32));
  const read = [], text = host.readTextFile;
  host.readTextFile = (p) => { read.push(p); return text(p); };
  await t.settle([run]);
  assert.deepEqual(words(t.cache, [run])[9].sort(), ["acme/api #31 ready to merge", "acme/api #32 ready to merge"]);
  assert.equal(read.filter((p) => p.startsWith("/w/wt/")).length, 3);
  await t.settle([run], [run], new PrCache({ path: PATH }));
  assert.equal(read.filter((p) => p.startsWith("/w/wt/")).length, 3, "not again after a reload");
});

test("a failed read keeps the link and the title, says why, and waits longer each time", async () => {
  const github = { prs: { "acme/api#42": {} } };
  const { clock, cache, settle, gh } = setup(github);
  const runs = [runWith(1, { status: "running", prs: [pr(42)], where: "folder", branch: "fix/x" })];
  await settle(runs);
  gh.answer = () => ({ code: 4, stdout: "", stderr: "To get started with GitHub CLI, please run:  gh auth login" });
  const at = [];
  for (let s = 0; s < 40 * 60; s += 5) {
    clock.t += 5000;
    const n = gh.asked.length;
    await settle(runs);
    if (gh.asked.length > n) at.push(clock.t);
  }
  const waits = at.slice(1).map((x, i) => Math.round((x - at[i]) / 60000));
  assert.deepEqual(waits.slice(0, 5), [1, 2, 4, 8, 10]);
  const row = cache.rows(runs, runs).get("1")[0];
  assert.deepEqual([row.word, row.title, row.url], ["unknown", "Acme change 42", "https://github.com/acme/api/pull/42"]);
  assert.match(row.tip, /Not read: gh is signed out/);
  gh.answer = null;
  clock.t += 600000;
  await settle(runs);
  assert.deepEqual(words(cache, runs), { 1: ["acme/api #42 ready to merge"] });
});

test("one pull request that GitHub cannot give does not hold the others back", async () => {
  const github = { prs: { "acme/api#42": {} } };
  const { clock, cache, settle, gh } = setup(github);
  const runs = [runWith(1, { prs: [pr(42), pr(404)], where: "folder", branch: "fix/x" })];
  await settle(runs);
  assert.deepEqual(words(cache, runs), { 1: ["acme/api #42 ready to merge", "acme/api #404 unknown"] });
  for (let i = 0; i < 10; i += 1) { clock.t += POLL_MS; await settle(runs); }
  const count = (key) => gh.asked.flat().filter((k) => k === key).length;
  assert.equal(count("acme/api#42"), 11);
  assert.equal(count("acme/api#404"), 4, "reads at 0, 1, 3 and 7 minutes");
});

test("the rate limit: no read before its reset, also after a reload, and an open state from before shows as unknown once due", async () => {
  const github = { prs: { "acme/api#42": {} } };
  const { clock, cache, settle, gh } = setup(github);
  const runs = [runWith(1, { prs: [pr(42)], where: "folder", branch: "fix/x" })];
  const reset = Math.ceil(clock.t / 1000) + 1800;
  gh.answer = () => reply({ p0: { nameWithOwner: "acme/api", pullRequest: prNode(42) } }, { remaining: 0, reset });
  await settle(runs);
  assert.deepEqual(words(cache, runs), { 1: ["acme/api #42 ready to merge"] });
  clock.t += POLL_MS;
  await settle(runs);
  assert.deepEqual(words(cache, runs), { 1: ["acme/api #42 unknown"] });
  const again = new PrCache({ path: PATH });
  clock.t = reset * 1000 - 1000;
  await settle(runs);
  await settle(runs, runs, again);
  assert.equal(gh.asked.length, 1);
  clock.t += 1000;
  gh.answer = null;
  await settle(runs);
  assert.equal(gh.asked.length, 2);
  assert.deepEqual(words(cache, runs), { 1: ["acme/api #42 ready to merge"] });
});

test("many pull requests go in batches, one call at a time", async () => {
  const github = { prs: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`acme/api#${i + 1}`, {}])) };
  const { cache, settle, gh } = setup(github);
  const runs = [runWith(1, { prs: Array.from({ length: 25 }, (_, i) => pr(i + 1)), where: "folder", branch: "fix/x" })];
  let now = 0, most = 0;
  const one = gh.exec;
  gh.exec = async (args) => { most = Math.max(most, (now += 1)); const r = await one(args); now -= 1; return r; };
  await settle(runs);
  assert.deepEqual(gh.asked.map((a) => a.length), [10, 10, 5]);
  assert.equal(most, 1);
  assert.ok(words(cache, runs)[1].every((w) => w.endsWith("ready to merge")));
});

test("a stalled read: its late answer changes nothing, and the next read starts after the wait", async () => {
  const github = { prs: { "acme/api#42": {} } };
  const { clock, cache, settle, gh } = setup(github);
  const runs = [runWith(1, { prs: [pr(42)], where: "folder", branch: "fix/x" })];
  await settle(runs.map((r) => ({ ...r, prs: [] })));
  let release;
  gh.answer = () => new Promise((ok) => { release = ok; });
  const job = cache.check(runs, runs);
  await wait(5);
  for (let s = 0; s < JOB_MS - 1000; s += 1000) { clock.t += 1000; assert.equal(cache.check(runs, runs), null); }
  assert.equal(gh.asked.length, 1);
  clock.t += 1000;
  assert.equal(cache.check(runs, runs), null);
  assert.match(cache.rows(runs, runs).get("1")[0].tip, /did not answer in time/);
  gh.answer = null;
  const version = cache.version;
  release(reply({ p0: { nameWithOwner: "acme/api", pullRequest: prNode(42, { state: "CLOSED" }) } }));
  await job.done;
  assert.equal(cache.version, version);
  assert.deepEqual(words(cache, runs), { 1: ["acme/api #42 unknown"] });
  clock.t += POLL_MS;
  await settle(runs);
  assert.deepEqual(words(cache, runs), { 1: ["acme/api #42 ready to merge"] });
});

test("a build that a newer one replaced starts nothing and writes nothing", async () => {
  let old = false;
  const { cache, settle, gh, files } = setup({ prs: { "acme/api#42": {} } }, { cache: { replaced: () => old } });
  const runs = [runWith(1, { prs: [pr(42)], where: "folder", branch: "fix/x" })];
  await settle(runs.map((r) => ({ ...r, prs: [] })));
  let release;
  gh.answer = () => new Promise((ok) => { release = ok; });
  const job = cache.check(runs, runs);
  await wait(5);
  old = true;
  release(reply({ p0: { nameWithOwner: "acme/api", pullRequest: prNode(42) } }));
  await job.done;
  assert.equal(files.has(PATH), false);
  assert.equal(cache.check(runs, runs), null);
});

test("a cache file that is broken counts as none", async () => {
  for (const text of ["{", "[]", '{"prs": 3, "branches": {"x": 1}, "recovered": {"1": "x"}, "pause": 9999999999999999}', '{"prs": {"acme/api#42": {"state": "MERGED"}}}']) {
    const { cache, settle, gh } = setup({ prs: { "acme/api#42": {} } }, { files: { [PATH]: text } });
    const runs = [runWith(1, { prs: [pr(42)], where: "folder", branch: "fix/x" })];
    await settle(runs);
    assert.equal(gh.asked.length, 1, text);
    assert.deepEqual(words(cache, runs), { 1: ["acme/api #42 ready to merge"] });
  }
});

/** The canvas's tab in front, or another tab of its space. */
function show(front, visible = true) {
  const tabs = [{ id: "tb1", name: "API", active: front }, { id: "tb2", name: "zsh", active: !front }];
  host.spaces = () => [{ id: "s1", name: "api", active: true, folder: REPO, tabs }];
  host.panes = () => [{ pane: "p1", tab: "tb1", mod: "agent-flows", terminal: null }];
  host.window = () => ({ visible });
}

test("two views share the reads, hidden ones start none, and no read changes a run", async () => {
  reset();
  const saved = `${DATA}/runs/7.json`, file = JSON.stringify(runWith(7, { prs: [pr(42)] }));
  const { view, cx, loops, files } = await canvasView({ [saved]: file });
  const github = { prs: { "acme/api#42": {} } };
  const { gh } = withGitHub(github);
  const clock = fakeClock();
  loops()[0]?.body(loopCx);
  for (let i = 0; i < 100 && !runnerNow().loaded; i += 1) await wait(2);
  assert.equal(runnerNow().loaded, true);
  let notes = 0;
  const cxs = [cx, { ...cx, notify() { notes += 1; } }];
  const second = openView();
  await second.view.editor.load();
  second.view.first = null;
  const pass = async (n = 1) => { for (let i = 0; i < n; i += 1) { await view.pass(cxs[0], 1); await second.view.pass(cxs[1], 1); await wait(1); } };
  show(false);
  await pass(5);
  show(true, false);
  await pass(5);
  host.spaces = () => [];
  host.window = () => ({ visible: true });
  assert.equal(view.shown(), true, "shown() takes a missing tab as shown");
  await pass(5);
  assert.deepEqual(gh.asked, [], "hidden views and a missing tab read nothing");
  const before = JSON.stringify(runnerNow().list()), text = files.get(saved);
  show(true);
  await pass(8);
  const first = gh.asked.length;
  assert.equal(gh.asked.flat().filter((k) => k === "acme/api#42").length, 1);
  await pass(20);
  assert.equal(gh.asked.length, first);
  for (const v of [view, second.view]) assert.deepEqual(v.editor.index.items.get("7").prs.map((r) => r.word), ["ready to merge"]);
  github.prs["acme/api#42"] = { state: "MERGED" };
  clock.t += POLL_MS;
  notes = 0;
  await pass(4);
  assert.equal(gh.asked.length, first + 1);
  for (const v of [view, second.view]) assert.deepEqual(v.editor.index.items.get("7").prs.map((r) => r.word), ["merged"], "a done run's pull request");
  assert.ok(notes > 0, "the view draws again");
  clock.t += 10 * POLL_MS;
  await pass(4);
  assert.equal(gh.asked.length, first + 1);
  assert.ok(prsNow().loaded);
  assert.equal(JSON.stringify(runnerNow().list()), before, "the runs, and so idleSince, release and expiry, are as before");
  assert.equal(files.get(saved), text);
  reset();
});
