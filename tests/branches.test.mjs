// The branch of each run, on real git: the names a start checks, the number it takes, and what the run saves.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { gitWorld } from "./support/gitworld.mjs";

const TEXT = "Fix the login redirect.";
const start = (r, over = {}) => r.start({ canvas: "api", text: TEXT, ...over });

test("a start makes the branch in git with the name of its work, and the run saves that it made it, also after a reload", async (t) => {
  const w = gitWorld(t);
  const run = await start(w.runner());
  assert.equal(run.branch, "fix/login-redirect-1");
  assert.equal(run.createdBranch, "fix/login-redirect-1");
  assert.equal(run.worktree, `${w.box}/w/worktrees/acme-api/af-api-1`);
  assert.equal(w.sh(run.worktree, ["rev-parse", "--abbrev-ref", "HEAD"]), run.branch);
  assert.deepEqual(w.branches(), ["fix/login-redirect-1", "main"]);
  assert.equal(w.saved(1).createdBranch, run.branch);
  assert.match(w.brief(1), /on the branch fix\/login-redirect-1\./);
  const again = w.runner();
  await again.load();
  assert.equal(again.runs.get("1").createdBranch, "fix/login-redirect-1");
  assert.equal(again.nextNumber(), 2);
});

test("a branch that is here or on origin moves the run to the next number, which it uses everywhere", async (t) => {
  const w = gitWorld(t);
  w.git("branch", "fix/login-redirect-1");
  w.git("push", "--quiet", "origin", "main:refs/heads/fix/login-redirect-2");
  w.git("update-ref", "-d", "refs/remotes/origin/fix/login-redirect-2");
  w.git("branch", "fix/login-redirect-3/part");
  const r = w.runner();
  const run = await start(r);
  assert.deepEqual([run.id, run.number, run.branch, run.createdBranch], ["4", 4, "fix/login-redirect-4", "fix/login-redirect-4"]);
  assert.equal(run.worktree, `${w.box}/w/worktrees/acme-api/af-api-4`);
  assert.equal(w.saved(4).number, 4);
  assert.match(w.brief(4), /run 4, round 1/);
  assert.equal(r.reserved.size, 0, "no number stays held");
  assert.equal(w.calls.filter((c) => c.startsWith("fetch")).length, 1, "one fetch, also with 4 checks");
});

test("a start goes on offline, with the names of the last fetch", async (t) => {
  const w = gitWorld(t);
  w.git("update-ref", "refs/remotes/origin/fix/login-redirect-1", "main");
  w.git("remote", "set-url", "origin", `${w.box}/gone.git`);
  const run = await start(w.runner());
  assert.equal(run.branch, "fix/login-redirect-2");
});

test("no matching ref is no error, and a failed read of the refs starts nothing", async (t) => {
  const w = gitWorld(t);
  w.before = (args) => (args[0] === "for-each-ref" ? { code: 0, stdout: "", stderr: "" } : null);
  assert.equal((await start(w.runner())).branch, "fix/login-redirect-1");
  w.before = (args) => (args[0] === "for-each-ref" ? { code: 128, stdout: "", stderr: "fatal: bad ref" } : null);
  const r = w.runner();
  await assert.rejects(start(r), /bad ref/);
  assert.equal(r.runs.size + r.reserved.size, 0);
});

test("a branch with the bare name of the prefix stops the start and is named, here and on origin", async (t) => {
  const w = gitWorld(t);
  w.git("branch", "fix");
  const r = w.runner();
  await assert.rejects(start(r), /the branch "fix" is in this repository or on its origin.*Rename the branch "fix" first/);
  assert.equal(r.runs.size + r.reserved.size, 0);
  w.git("branch", "-D", "fix");
  w.git("push", "--quiet", "origin", "main:refs/heads/fix");
  await assert.rejects(start(r), /the branch "fix"/);
  assert.equal((await start(r, { text: "Add a banner" })).branch, "feature/banner-1", "another prefix still starts");
});

test("starts at the same time with the same text get different numbers and branches", async (t) => {
  const w = gitWorld(t);
  w.git("branch", "fix/login-redirect-2");
  const r = w.runner();
  const runs = await Promise.all([start(r), start(r), start(r)]);
  const numbers = runs.map((x) => x.number);
  assert.equal(new Set(numbers).size, 3);
  assert.ok(!numbers.includes(2));
  for (const run of runs) assert.equal(run.branch, `fix/login-redirect-${run.number}`);
  assert.deepEqual(w.branches().filter((b) => b !== "fix/login-redirect-2" && b !== "main").sort(), runs.map((x) => x.branch).sort());
  assert.equal(r.reserved.size, 0);
});

test("a worktree that git does not make leaves no run and holds no number", async (t) => {
  const w = gitWorld(t);
  w.before = (args) => (args[0] === "worktree" && args[1] === "add" ? { code: 128, stdout: "", stderr: "fatal: no space left" } : null);
  const r = w.runner();
  await assert.rejects(start(r), /no space left/);
  assert.equal(r.runs.size + r.reserved.size, 0);
  assert.ok(!existsSync(`${w.data}/runs/1.json`));
});

const inFolder = { where: "folder" };

test("a run in the canvas folder on a default branch or a detached HEAD saves the branch its agents make, and makes none", async (t) => {
  const w = gitWorld(t);
  const places = [...["main", "master", "develop", "dev"].map((b) => () => w.git("checkout", "--quiet", "-B", b)), () => w.git("checkout", "--quiet", "--detach")];
  let number = 0;
  for (const go of places) {
    go();
    const r = w.runner();
    const run = await start(r, inFolder);
    number += 1;
    assert.deepEqual([run.number, run.createdBranch, run.plannedBranch, run.worktree], [number, null, `fix/login-redirect-${number}`, w.repo]);
    assert.equal(w.saved(number).createdBranch, null);
    assert.match(w.brief(number), new RegExp(`make the branch fix/login-redirect-${number} and work on it`));
  }
  assert.ok(!w.branches().some((b) => b.startsWith("fix/")), "the agents make it");
});

test("a run in the canvas folder checks its planned branch as a worktree's: a taken name, a blocked prefix, offline", async (t) => {
  const w = gitWorld(t);
  w.git("push", "--quiet", "origin", "main:refs/heads/fix/login-redirect-1");
  w.git("update-ref", "-d", "refs/remotes/origin/fix/login-redirect-1");
  const run = await start(w.runner(), inFolder);
  assert.deepEqual([run.number, run.plannedBranch], [2, "fix/login-redirect-2"]);
  w.git("remote", "set-url", "origin", `${w.box}/gone.git`);
  assert.equal((await start(w.runner(), inFolder)).plannedBranch, "fix/login-redirect-3");
  w.git("branch", "chore");
  const r = w.runner();
  await assert.rejects(start(r, { ...inFolder, text: "Update the docs" }), /the branch "chore"/);
  assert.equal(r.runs.size + r.reserved.size, 0);
});

test("a run in the canvas folder on a work branch has no plan, and one outside git no branch at all", async (t) => {
  const w = gitWorld(t);
  w.git("checkout", "--quiet", "-b", "feature/quota");
  w.calls.length = 0;
  const run = await start(w.runner(), inFolder);
  assert.deepEqual([run.branch, run.createdBranch, "plannedBranch" in run], ["feature/quota", null, false]);
  assert.match(w.brief(1), /Continue that branch/);
  assert.ok(!w.calls.some((c) => c.startsWith("fetch") || c.startsWith("for-each-ref")));
  mkdirSync(`${w.box}/notes`);
  w.canvas({ folder: `${w.box}/notes` });
  const plain = await start(w.runner(), inFolder);
  assert.deepEqual([plain.branch, plain.createdBranch, "plannedBranch" in plain], ["", null, false]);
  assert.doesNotMatch(w.brief(2).split("## Your job")[0], /branch|commit/);
});

/** Run 1 in the canvas folder on main, as a build before `createdBranch` saved it, with `status`; its nodes are done. */
async function oldRun(w, { status = "done", ...over } = {}) {
  const run = await start(w.runner(), inFolder);
  const old = { ...w.saved(1), status, ...over };
  delete old.createdBranch;
  delete old.plannedBranch;
  for (const n of Object.values(old.nodes)) Object.assign(n, { state: status === "running" ? n.state : "done", start: undefined, tab: null });
  w.save(old);
  w.calls.length = 0;
  return run;
}
const fields = (run) => ["createdBranch", "plannedBranch", "legacyBranch"].map((k) => run[k]);
/** The git calls that read or change branches, without those of the run folder's own checks. */
const refCalls = (w) => w.calls.filter((c) => /^(for-each-ref|fetch|branch|checkout|switch)/.test(c));

test("a load gives an active old folder run its branch, with no fetch, and saves it", async (t) => {
  const w = gitWorld(t);
  await oldRun(w, { status: "running" });
  const r = w.runner();
  await r.load();
  assert.deepEqual(r.problems, []);
  assert.deepEqual(fields(r.runs.get("1")), [null, "fix/login-redirect-1", "af/api-1"]);
  assert.deepEqual(fields(w.saved(1)), [null, "fix/login-redirect-1", "af/api-1"]);
  assert.equal(refCalls(w).length, 1);
  await w.runner().load();
  assert.equal(refCalls(w).length, 1, "the next load has it");
});

test("a load leaves done and stopped old folder runs as they are, and their new work gets the branch", async (t) => {
  for (const [status, act] of [["done", { action: "tell", text: "Add a test" }], ["stopped", { action: "continue", text: "Add a test" }], ["done", { action: "send", text: "Add a test" }]]) {
    const w = gitWorld(t);
    await oldRun(w, { status });
    const r = w.runner();
    await r.load();
    assert.deepEqual(fields(r.runs.get("1")), [undefined, undefined, undefined]);
    assert.equal(refCalls(w).length, 0);
    await r.act({ run: "1", node: "builder", ...act });
    assert.deepEqual(fields(w.saved(1)), [null, "fix/login-redirect-1", "af/api-1"], act.action);
    if (act.action !== "send") assert.match(w.brief(1, 2), /make the branch fix\/login-redirect-1 and work on it/);
    assert.ok(!w.calls.some((c) => c.startsWith("fetch")), "no fetch");
    assert.equal(w.calls.filter((c) => c.startsWith("for-each-ref")).length, 1);
  }
});

test("an old folder run continues its af/ branch when that is here or on origin", async (t) => {
  for (const ref of ["refs/heads/af/api-1", "refs/remotes/origin/af/api-1"]) {
    const w = gitWorld(t);
    await oldRun(w);
    w.git("update-ref", ref, "main");
    const r = w.runner();
    await r.load();
    await r.act({ action: "tell", run: "1", node: "builder", text: "Add a test" });
    assert.deepEqual(fields(w.saved(1)), [null, "af/api-1", "af/api-1"], ref);
    assert.match(w.brief(1, 2), /already has the branch af\/api-1: switch to it/);
  }
});

test("a taken name gets a counter before an old run's number, and a blocked prefix is an error", async (t) => {
  const w = gitWorld(t);
  await oldRun(w);
  w.git("branch", "fix/login-redirect-1");
  w.git("update-ref", "refs/remotes/origin/fix/login-redirect-2-1", "main");
  const r = w.runner();
  await r.load();
  await r.act({ action: "tell", run: "1", node: "builder", text: "Add a test" });
  assert.equal(w.saved(1).plannedBranch, "fix/login-redirect-3-1");

  const b = gitWorld(t);
  await oldRun(b);
  b.git("branch", "fix");
  const blocked = b.runner();
  await blocked.load();
  await assert.rejects(blocked.act({ action: "tell", run: "1", node: "builder", text: "Add a test" }), /run #1 has no branch for new work: the branch "fix" is in/);
  assert.equal(b.saved(1).status, "done", "no work started");
});

test("a failed read of the refs is reported for its run, the other runs load, and new work tries again", async (t) => {
  const w = gitWorld(t);
  await oldRun(w, { status: "running" });
  w.save({ ...w.saved(1), id: "2", number: 2, status: "done" });
  w.before = (args) => (args[0] === "for-each-ref" ? { code: 128, stdout: "", stderr: "fatal: bad ref" } : null);
  const r = w.runner();
  await r.load();
  assert.equal(r.loaded, true);
  assert.deepEqual([...r.runs.keys()].sort(), ["1", "2"]);
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /run #1 has no branch for new work: fatal: bad ref/);
  await assert.rejects(r.act({ action: "tell", run: "2", node: "builder", text: "Add a test" }), /run #2 .*bad ref/);
  assert.equal(r.runs.get("2").status, "done");
  w.before = null;
  await r.act({ action: "tell", run: "2", node: "builder", text: "Add a test" });
  assert.equal(w.saved(2).plannedBranch, "fix/login-redirect-2");
});

test("an old folder run outside git, or on a work branch, or in a worktree, gets no plan", async (t) => {
  const w = gitWorld(t);
  mkdirSync(`${w.box}/notes`);
  await oldRun(w);
  const base = w.saved(1);
  w.save({ ...base, branch: "", repo: `${w.box}/notes`, folder: `${w.box}/notes`, worktree: `${w.box}/notes` });
  w.save({ ...base, id: "2", number: 2, branch: "feature/quota" });
  const r = w.runner();
  await r.load();
  await r.act({ action: "tell", run: "1", node: "builder", text: "Add a test" });
  assert.deepEqual(fields(w.saved(1)), [null, undefined, undefined]);
  assert.doesNotMatch(w.brief(1, 2).split("## Your job")[0], /branch|commit/);
  await r.act({ action: "tell", run: "2", node: "builder", text: "Add a test" });
  assert.deepEqual(fields(w.saved(2)), [undefined, undefined, undefined]);
  assert.match(w.brief(2, 2), /on the branch feature\/quota\. Continue that branch/);
});

/** Run `n` of `w`, done, with its worktree on `branch`, which is in git, and the fields `over` in its run file. */
async function doneRun(w, n, branch, over) {
  const worktree = `${w.box}/w/worktrees/acme-api/af-api-${n}`;
  w.git("worktree", "add", "--quiet", "--no-track", "-b", branch, worktree, "main");
  const run = { ...w.saved(1), id: String(n), number: n, worktree, branch, status: "done", createdBranch: undefined, ...over };
  for (const node of Object.values(run.nodes)) Object.assign(node, { state: "done", start: undefined, tab: null });
  w.save(run);
}

test("a delete removes only the branch the runner made: a new one, or an af/ one of an old run file", async (t) => {
  const w = gitWorld(t);
  await start(w.runner());
  await doneRun(w, 14, "af/full-feature-14", {});
  await doneRun(w, 42, "fix/login-42", {});
  await doneRun(w, 43, "fix/login-43", { createdBranch: null });
  await doneRun(w, 44, "fix/login-44", { createdBranch: "fix/logout-44" });
  await doneRun(w, 45, "fix/login-46", { createdBranch: "fix/login-46" });
  await doneRun(w, 47, "team/login-47", { createdBranch: "team/login-47" });
  await doneRun(w, 48, "af/api-48", { createdBranch: null });
  await doneRun(w, 49, "chore/docs-49", { createdBranch: "chore/docs-49" });
  const r = w.runner();
  await r.load();
  const made = { 1: "fix/login-redirect-1", 14: "af/full-feature-14", 49: "chore/docs-49" };
  for (const id of ["1", "14", "42", "43", "44", "45", "47", "48", "49"]) {
    const { worktree } = r.runs.get(id);
    writeFileSync(`${worktree}/note.txt`, "acme");
    await assert.rejects(r.act({ action: "delete", run: id }), /uncommitted changes/);
    await r.act({ action: "delete", run: id, force: true });
    assert.ok(!existsSync(worktree), id);
    assert.equal(r.deleted.at(-1).branch, made[id] ?? "", id);
  }
  assert.deepEqual(w.branches(), ["af/api-48", "fix/login-42", "fix/login-43", "fix/login-44", "fix/login-46", "main", "team/login-47"]);
});

test("a delete with force of a folder run keeps its folder and its branches", async (t) => {
  const w = gitWorld(t);
  const r = w.runner();
  await start(r, inFolder);
  w.git("branch", "fix/login-redirect-1");
  w.git("branch", "af/api-1");
  await r.act({ action: "delete", run: "1", force: true });
  assert.ok(existsSync(w.repo));
  assert.deepEqual(w.branches(), ["af/api-1", "fix/login-redirect-1", "main"]);
  assert.equal(r.runs.size, 0);
});

test("the expiry of a done run deletes its own branch in both formats, and keeps one that no record owns", async (t) => {
  const w = gitWorld(t);
  await start(w.runner());
  const old = Date.now() - 4 * 86400000, done = { doneAt: old, activeAt: old, updated: old, releasedAt: old };
  await doneRun(w, 14, "af/full-feature-14", done);
  await doneRun(w, 15, "feature/quota-15", { ...done, createdBranch: "feature/quota-15" });
  await doneRun(w, 42, "fix/login-42", done);
  rmSync(`${w.data}/runs/1.json`);
  const r = w.runner();
  await r.load();
  await r.cleanupDone(null, { limit: 10 });
  assert.deepEqual(r.problems, []);
  assert.equal(r.runs.size, 0);
  assert.deepEqual(w.branches(), ["fix/login-42", "fix/login-redirect-1", "main"]);
});

test("the expiry of a done run with no pull request keeps a branch whose commits are nowhere else", async (t) => {
  const w = gitWorld(t);
  await start(w.runner());
  const old = Date.now() - 4 * 86400000, done = { doneAt: old, activeAt: old, updated: old, releasedAt: old };
  await doneRun(w, 14, "feature/local-14", { ...done, createdBranch: "feature/local-14" });
  await doneRun(w, 15, "feature/merged-15", { ...done, createdBranch: "feature/merged-15" });
  await doneRun(w, 16, "feature/pushed-16", { ...done, createdBranch: "feature/pushed-16" });
  for (const [n, branch] of [[14, "feature/local-14"], [15, "feature/merged-15"], [16, "feature/pushed-16"]]) w.git("-C", w.saved(n).worktree, "commit", "--quiet", "--allow-empty", "-m", `Work of ${branch}`);
  w.git("merge", "--quiet", "--no-edit", "feature/merged-15");
  w.git("push", "--quiet", "origin", "feature/pushed-16");
  rmSync(`${w.data}/runs/1.json`);
  const r = w.runner();
  await r.load();
  await r.cleanupDone(null, { limit: 10 });
  assert.deepEqual(r.problems, []);
  assert.equal(r.runs.size, 0);
  assert.deepEqual(w.branches(), ["feature/local-14", "fix/login-redirect-1", "main"]);
  assert.ok(!existsSync(w.repo.replace("acme-api", "worktrees/acme-api/af-api-14")));
});
