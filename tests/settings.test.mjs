import { test } from "node:test";
import assert from "node:assert/strict";
import { callsOf, host, reset } from "herdr";
import { walk } from "gpui-kit";
import { BASE_NOTE, Settings, baseHint } from "../mods/agent-flows/settings.js";

const t = new Proxy({}, { get: () => "#000" });
const texts = (e) => walk(e).flatMap((x) => x.kids.filter((k) => typeof k === "string"));
const develop = { ref: "origin/develop", why: "work", name: "origin/develop" };
const main = { ref: "origin/HEAD", why: "default", name: "origin/main" };

test("the hint of an empty Runs start from names the branch a run starts from then", () => {
  assert.equal(baseHint("canvas", develop), "origin/develop, the repo's work branch");
  assert.equal(baseHint("canvas", main), "origin/main, the repo's default branch");
  assert.equal(baseHint("canvas", { ref: "HEAD", why: "head", name: "main" }), "main, the branch the repo has checked out");
  assert.equal(baseHint("canvas", { ref: "HEAD", why: "head", name: "HEAD" }), "HEAD, the commit the repo has checked out");
  assert.equal(baseHint("canvas", null), "the canvas folder is not in a git repository");
  assert.equal(baseHint("canvas", { why: "no-folder" }), "the canvas has no folder yet");
  assert.equal(baseHint("canvas", undefined), "Looking for the repo's branch");
  assert.equal(baseHint("node", develop, "origin/release"), "the canvas's: origin/release");
  assert.equal(baseHint("node", undefined, "origin/release"), "the canvas's: origin/release");
  assert.equal(baseHint("node", develop, ""), "the canvas's: origin/develop");
  assert.equal(baseHint("node", main), "the canvas's: origin/main");
  assert.equal(baseHint("node", null), "the canvas folder is not in a git repository");
});

/** A dialog for `spec`, its init's spawns run at once; git answers as a repo whose refs are `refs`, origin/HEAD names origin/main. */
async function dialogOf(spec, refs) {
  reset();
  host.exec = async (bin, args = []) => {
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    if (!refs) return { code: 128, stdout: "", stderr: "not a git repository" };
    if (args[1] === "--show-toplevel") return ok("/w/acme-web");
    if (args[1] === "--verify") return refs.includes(args.at(-1)) ? ok("abc") : { code: 1, stdout: "", stderr: "" };
    if (args[1] === "--abbrev-ref") return ok("origin/main");
    return ok();
  };
  host.knownAgents = () => [];
  const spawns = [];
  const d = new Settings(spec, "o1");
  d.init({ spawn: (body) => spawns.push(body({ notify() {} })), notify() {} });
  await Promise.all(spawns);
  return d;
}

test("Canvas settings look up the canvas folder's branch and show it as the hint of the empty field", async () => {
  const d = await dialogOf({ kind: "canvas", id: "canvas", baseFolder: "/w/acme-web", values: { name: "Acme Web", description: "", folder: "/w/acme-web", base: "" } }, ["origin/HEAD", "origin/main"]);
  assert.equal(d.f.base.options.placeholder, "origin/main, the repo's default branch");
  assert.equal(d.f.base.value(), "");
  const shown = texts(d.render(t));
  assert.ok(shown.includes("Runs start from"));
  assert.ok(shown.includes(BASE_NOTE.canvas));
  d.release();
  reset();
});

test("a field with a value keeps its state when the lookup ends, and a text that is not a branch name shows a line", async () => {
  const d = await dialogOf({ kind: "canvas", id: "canvas", baseFolder: "/w/acme-web", values: { name: "Acme Web", description: "", folder: "/w/acme-web", base: "origin/release" } }, ["origin/develop"]);
  assert.equal(d.f.base.value(), "origin/release");
  d.f.base.set_value("origin/my branch");
  d.f.base.handlers.change(null, { notify() {} });
  assert.equal(d.v.base, "origin/my branch");
  assert.ok(texts(d.render(t)).includes("origin/my branch is not a branch name, so Save leaves the field empty."));
  d.close("save");
  assert.equal(callsOf("setShared").at(-1)[1].values.base, "origin/my branch");
  d.release();
  reset();
});

test("Request settings show the canvas's base with no git lookup, else the branch the canvas folder finds", async () => {
  const request = (canvasBase) => ({ kind: "node", id: "request", badge: "IN", baseFolder: "/w/acme-api", canvasBase, values: { title: "", folder: "", base: "", waits: {} } });
  let d = await dialogOf(request("origin/release"), ["origin/develop"]);
  assert.equal(d.f.base.options.placeholder, "the canvas's: origin/release");
  assert.equal(callsOf("exec").length, 0);
  assert.ok(texts(d.render(t)).includes(BASE_NOTE.node));
  d.release();
  d = await dialogOf(request(""), ["origin/HEAD", "origin/develop"]);
  assert.equal(d.f.base.options.placeholder, "the canvas's: origin/develop");
  d.release();
  d = await dialogOf(request(""), null);
  assert.equal(d.f.base.options.placeholder, "the canvas folder is not in a git repository");
  d.release();
  reset();
});

test("a dialog closed before the lookup ends makes no new state", async () => {
  reset();
  const answers = [];
  host.exec = () => new Promise((ok) => { answers.push(ok); });
  const spawns = [];
  const d = new Settings({ kind: "canvas", id: "canvas", baseFolder: "/w/x", values: { name: "X", description: "", folder: "/w/x", base: "" } }, "o1");
  d.init({ spawn: (body) => spawns.push(body({ notify() {} })), notify() {} });
  d.release();
  let over = false;
  Promise.all(spawns).then(() => { over = true; });
  while (!over) {
    for (const answer of answers.splice(0)) answer({ code: 128, stdout: "", stderr: "" });
    await new Promise((ok) => setTimeout(ok, 0));
  }
  assert.equal(d.f.base, undefined);
  reset();
});

test("a node's dialog opened from a run's node shows its note above the fields, and one opened from the recipe has none", async () => {
  const note = ["You change the Builder of the workflow Full feature. A change applies to the next run.", "Run #14 keeps the copy it started with: Claude Code · sonnet · high."];
  const spec = { kind: "node", id: "ok", badge: "OK", values: { title: "", waits: {} }, inputs: [], outputs: [] };
  let d = await dialogOf({ ...spec, note });
  const box = walk(d.render(t)).find((x) => x.$id === "settings-note");
  assert.ok(box, "the note shows");
  assert.deepEqual(texts(box), note);
  d.release();
  d = await dialogOf(spec);
  assert.equal(walk(d.render(t)).find((x) => x.$id === "settings-note"), undefined);
  d.release();
  reset();
});

/** Canvas settings for the folder `folder`, on fake git and find: `repos` are the git repositories, by path. */
async function canvasDialog(folder, repos) {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  fakeFiles(Object.fromEntries([`${folder}/notes.md`, ...repos.map((r) => `${r}/.git/HEAD`)].map((p) => [p, ""])));
  const fs = host.exec;
  host.exec = async (bin, args = [], opts) => {
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    if (bin === "git") {
      const repo = repos.find((r) => opts.cwd === r || opts.cwd.startsWith(`${r}/`));
      if (!repo) return { code: 128, stdout: "", stderr: "fatal: not a git repository" };
      if (args[1] === "--show-toplevel") return ok(repo);
      if (args[1] === "--verify") return args.at(-1) === "origin/develop" ? ok("abc") : { code: 1, stdout: "", stderr: "" };
      return ok();
    }
    if (bin === "/usr/bin/find") return ok(repos.filter((r) => r.startsWith(`${args[0]}/`)).map((r) => `${r}/.git`).join("\n"));
    return fs(bin, args, opts);
  };
  host.knownAgents = () => [];
  const spawns = [];
  const cx = { spawn: (body) => spawns.push(body(cx)), notify() {}, sleep: async () => {} };
  const d = new Settings({ kind: "canvas", id: "canvas", baseFolder: folder, values: { name: "Acme work", description: "", folder, base: "" } }, "o1");
  d.init(cx);
  const settle = async () => { while (spawns.length) await spawns.shift(); };
  await settle();
  return { d, cx, settle };
}

test("Canvas settings warn under Folder when the folder is not in a git repository, and a repository pill puts it in the box", async () => {
  const { d, cx, settle } = await canvasDialog("/home/me/acme-work", ["/home/me/acme-work/acme-api", "/home/me/acme-work/acme-web"]);
  let root = d.render(t);
  const block = walk(root).find((e) => e.$id === "settings-git");
  assert.ok(block, "the warning shows under Folder");
  assert.ok(texts(block).includes("~/acme-work is not in a git repository. Runs in worktrees fail there. Pick one of its git repositories:"));
  const pills = walk(block).filter((e) => /^settings-git-repo-/.test(e.$id ?? ""));
  assert.deepEqual(pills.map((e) => texts(e)[0]), ["~/acme-work/acme-api", "~/acme-work/acme-web"]);
  assert.equal(d.f.base.options.placeholder, "the canvas folder is not in a git repository");
  pills[0].handlers.on_click({}, cx);
  await settle();
  assert.equal(d.f.folder.value(), "~/acme-work/acme-api");
  assert.equal(d.v.folder, "~/acme-work/acme-api");
  assert.equal(d.f.base.options.placeholder, "origin/develop, the repo's work branch", "the hint names the picked repository's branch");
  root = d.render(t);
  assert.ok(!walk(root).some((e) => e.$id === "settings-git"), "the warning goes for a repository");
  assert.ok(texts(root).includes("Where the canvas's agents work: a folder in a git repository when runs use worktrees."));
  d.close("save");
  assert.equal(callsOf("setShared").at(-1)[1].values.folder, "~/acme-work/acme-api");
  d.release();
  reset();
});

test("Canvas settings check the folder again after the Folder box changes, and show no warning for a repository", async () => {
  const { d, cx, settle } = await canvasDialog("/home/me/acme-work/acme-api", ["/home/me/acme-work/acme-api"]);
  assert.ok(!walk(d.render(t)).some((e) => e.$id === "settings-git"));
  d.f.folder.set_value("/home/me/acme-work");
  d.f.folder.handlers.change(null, cx);
  await settle();
  assert.ok(walk(d.render(t)).some((e) => e.$id === "settings-git"), "the typed folder is checked");
  assert.equal(d.f.base.options.placeholder, "the canvas folder is not in a git repository", "the hint follows the typed folder");
  d.f.folder.set_value("/home/me/acme-work/acme-api");
  d.f.folder.handlers.change(null, cx);
  await settle();
  assert.ok(!walk(d.render(t)).some((e) => e.$id === "settings-git"));
  assert.equal(d.f.base.options.placeholder, "origin/develop, the repo's work branch");
  d.release();
  reset();
});

test("a node's dialog opened with runScope shows scope radios, hides workflow buttons in run-only mode, and saves run id", async () => {
  const spec = {
    kind: "node", id: "builder", agent: true, canvas: "api",
    runScope: { run: "14", number: 14, active: true, defaultScope: "run", hasWorkflow: true },
    values: { title: "Builder", template: "builder", runtime: "claude", model: "opus", effort: "high", permission: "", tools: [], instructions: "", start: "together", busy: "hold", waits: {} },
    inputs: [], outputs: [],
  };
  const d = await dialogOf(spec);
  let root = d.render(t);
  assert.ok(walk(root).find((x) => x.$id === "settings-scope"), "scope bar shows");
  assert.equal(walk(root).find((x) => x.$id === "set-delete"), undefined, "Delete hidden in run-only scope");
  assert.deepEqual(texts(walk(root).find((x) => x.$id === "set-save")), ["Switch & continue"]);
  walk(root).find((x) => x.$id === "radio-scope-both").handlers.on_click({}, { notify() {} });
  root = d.render(t);
  assert.ok(walk(root).find((x) => x.$id === "set-delete"), "workflow buttons show in both scope");
  assert.deepEqual(texts(walk(root).find((x) => x.$id === "set-save")), ["Switch & save"]);
  d.close("save");
  const saved = callsOf("setShared").at(-1)[1];
  assert.equal(saved.run, "14");
  assert.equal(saved.values.scope, "both");
  d.release();
  reset();
});
