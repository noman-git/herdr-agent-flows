import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { callsOf, host, reset } from "herdr";
import { findId, walk } from "gpui-kit";
import { fakeFiles } from "./support/fs.mjs";
import { NewCanvas } from "../mods/agent-flows/newcanvas.js";
import { openCanvas } from "../mods/agent-flows/canvases.js";
import { blank } from "../mods/agent-flows/editing.js";
import { parse, serialize } from "../mods/agent-flows/flow.js";

const space = { id: "s1", name: "api", folder: "/w/acme-api", machine: null, active: true, tabs: [] };

test("New canvas never overwrites a canvas file: a slug that is taken on disk gets the next free one", async () => {
  reset();
  const old = '{"version":2,"name":"Billing","nodes":[],"wires":[]}\n';
  const { files } = fakeFiles({ "/data/workflows/billing.json": old, "/w/acme-api/.keep": "" });
  host.spaces = () => [space];
  const nc = new NewCanvas({ dir: "/data/workflows", examples: "/mods/agent-flows/examples", overlay: "o1", space: "s1" });
  nc.name.set_value("Billing");
  await nc.create();
  assert.equal(files.get("/data/workflows/billing.json"), old, "the old canvas is kept");
  assert.match(files.get("/data/workflows/billing-2.json"), /"name": "Billing"/);
  reset();
});

test("Create stays off until the dialog has loaded the canvases", async () => {
  reset();
  fakeFiles({ "/w/acme-api/.keep": "" });
  host.spaces = () => [space];
  const nc = new NewCanvas({ dir: "/data/workflows", examples: "/x", overlay: "o1", space: "s1" });
  nc.name.set_value("Billing");
  const create = () => findId(nc.render(new Proxy({}, { get: () => "#000" })), "new-canvas-create");
  assert.ok(isOff(create()), "off before load");
  await nc.load();
  assert.ok(!isOff(create()), "on after load");
  reset();
});

/** Whether a button the ui.js helper made is disabled: it has no click handler then. */
function isOff(el) {
  return !el.handlers.on_click;
}

/** The dialog in a space whose folder is `folder`, on fake git and find: `repos` are the git repositories, by path. */
async function dialogIn(folder, repos, { canvases = {} } = {}) {
  reset();
  const { files } = fakeFiles(Object.fromEntries([`${folder}/notes.md`, ...repos.map((r) => `${r}/.git/HEAD`)].map((p) => [p, ""]).concat(Object.entries(canvases))));
  const fs = host.exec;
  host.exec = async (bin, args = [], opts) => {
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    if (bin === "git") {
      const repo = repos.find((r) => opts.cwd === r || opts.cwd.startsWith(`${r}/`));
      return repo ? ok(repo) : { code: 128, stdout: "", stderr: "fatal: not a git repository" };
    }
    if (bin === "/usr/bin/find") return ok(repos.filter((r) => r.startsWith(`${args[0]}/`)).map((r) => `${r}/.git`).join("\n"));
    return fs(bin, args, opts);
  };
  host.spaces = () => [{ ...space, name: "work", folder }];
  const nc = new NewCanvas({ dir: "/home/me/data/workflows", examples: "/x", overlay: "o1", space: "s1" });
  await nc.load();
  const spawns = [];
  const cx = { spawn: (body) => spawns.push(body(cx)), notify() {}, sleep: async () => {} };
  const settle = async () => { while (spawns.length) await spawns.shift(); };
  return { nc, cx, settle, files };
}

const tones = new Proxy({}, { get: () => "#000" });
const textsOf = (e) => walk(e).flatMap((x) => x.kids.filter((k) => typeof k === "string"));

test("New canvas warns under the folder row when the filled folder is not in a git repository, and a repository pill puts it in the box", async () => {
  const { nc, cx, settle, files } = await dialogIn("/home/me/acme-work", ["/home/me/acme-work/acme-api", "/home/me/acme-work/acme-web"]);
  assert.equal(nc.folder.value(), "~/acme-work");
  const block = findId(nc.render(tones), "new-canvas-git");
  assert.ok(block, "the warning shows");
  assert.ok(textsOf(block).includes("~/acme-work is not in a git repository. Runs in worktrees fail there. Pick one of its git repositories:"));
  const pills = walk(block).filter((e) => /^new-canvas-git-repo-/.test(e.$id ?? ""));
  assert.deepEqual(pills.map((e) => textsOf(e)[0]), ["~/acme-work/acme-api", "~/acme-work/acme-web"]);
  pills[1].handlers.on_click({}, cx);
  await settle();
  assert.equal(nc.folder.value(), "~/acme-work/acme-web");
  assert.equal(findId(nc.render(tones), "new-canvas-git"), null, "the warning goes for a repository");
  nc.folder.set_value("~/acme-work");
  nc.folder.handlers.change(null, cx);
  await settle();
  assert.ok(findId(nc.render(tones), "new-canvas-git"), "a typed folder is checked");
  nc.name.set_value("Acme work");
  await nc.create();
  assert.match(files.get("/home/me/data/workflows/acme-work.json"), /"folder": "\/home\/me\/acme-work"/, "Create works for a folder that is not in a repository");
  reset();
});

test("New canvas checks a typed folder after the box changes, and shows no warning for a repository", async () => {
  const { nc, cx, settle } = await dialogIn("/home/me/acme-work/acme-api", ["/home/me/acme-work/acme-api"]);
  assert.equal(nc.folder.value(), "~/acme-work/acme-api");
  assert.equal(findId(nc.render(tones), "new-canvas-git"), null);
  nc.folder.set_value("~/acme-work");
  nc.folder.handlers.change(null, cx);
  assert.equal(findId(nc.render(tones), "new-canvas-git"), null, "no warning while the check waits");
  await settle();
  const block = findId(nc.render(tones), "new-canvas-git");
  assert.ok(textsOf(block).includes("~/acme-work is not in a git repository. Runs in worktrees fail there. Pick one of its git repositories:"));
  reset();
});

test("New canvas takes 80% of the window height, and only its body scrolls: the title, an error and the buttons stay beside it", async () => {
  const { overlay } = JSON.parse(readFileSync(new URL("../mods/agent-flows/mod.json", import.meta.url), "utf8"));
  assert.deepEqual(overlay, { kind: "dialog", width: 520, height: 0.8 });
  const { nc, cx, settle } = await dialogIn("/home/me/acme-work", ["/home/me/acme-work/acme-api"]);
  const has = (el, ...call) => el.calls.some((c) => JSON.stringify(c) === JSON.stringify(call));
  findId(nc.render(tones), "new-canvas-create").handlers.on_click({}, cx);
  await settle();
  assert.ok(nc.error, "Create with no name gives an error");
  const root = nc.render(tones), body = findId(root, "new-canvas-body");
  assert.deepEqual(walk(root).filter((e) => has(e, "overflow_y_scroll")).map((e) => e.$id), ["new-canvas-body"]);
  assert.ok(has(body, "flex_1") && has(body, "min_h", 0));
  assert.ok(findId(body, "new-canvas-git"), "the warning is in the body");
  for (const row of body.kids) assert.ok(has(row, "flex_none"), `${row.$id ?? textsOf(row)[0]} keeps its height`);
  const name = body.kids.find((e) => e.$id === "new-canvas-name");
  assert.ok(has(name, "h", 34), "the Name field is a row of the body with its own height");
  assert.deepEqual(root.kids.map((e) => e.$id), ["new-canvas-title", "new-canvas-body", "new-canvas-foot"]);
  for (const id of ["new-canvas-title", "new-canvas-foot"]) assert.ok(has(findId(root, id), "flex_none"), `${id} does not shrink`);
  const foot = findId(root, "new-canvas-foot");
  assert.deepEqual(textsOf(findId(foot, "new-canvas-error")), [nc.error]);
  assert.ok(findId(foot, "new-canvas-cancel") && findId(foot, "new-canvas-create"));
  reset();
});

test("New canvas shows a disk error and tries no other name", async () => {
  reset();
  const { files } = fakeFiles({ "/w/acme-api/.keep": "" });
  host.spaces = () => [space];
  const paths = new Set();
  host.writeTextFile = async (path) => { paths.add(path); throw new Error("disk full"); };
  const nc = new NewCanvas({ dir: "/data/workflows", examples: "/mods/agent-flows/examples", overlay: "o1", space: "s1" });
  nc.name.set_value("Billing");
  await assert.rejects(nc.create(), /disk full/);
  assert.deepEqual([...paths], ["/data/workflows/billing.json"]);
  assert.equal(callsOf("run").length, 0, "no tab opens");
  assert.equal([...files.keys()].some((p) => p.includes("workflows")), false);
  reset();
});

test("openCanvas writes the space's id only over the file it read, and only while the file names the same space", async () => {
  const path = "/data/workflows/api.json", flow = (more) => parse(serialize({ ...blank("API"), folder: "/w/acme-api", ...more })).flow;
  const cx = { sleep: async () => {} };
  const open = async (disk, race = null) => {
    reset();
    const { files } = fakeFiles({ [path]: serialize(disk) });
    host.spaces = () => [space];
    const write = host.writeTextFile;
    if (race) host.writeTextFile = async (...x) => { files.set(path, serialize(race)); return write(...x); };
    const c = flow({ space: { name: "api" } });
    await openCanvas({ slug: "api", name: "API", folder: "/w/acme-api", space: "api", flow: c }, "/data/workflows", cx);
    assert.equal(callsOf("run").filter(([n]) => n === "tab.new").length, 1, "the tab opens in each case");
    return files.get(path);
  };
  assert.equal(await open(flow({ space: { name: "api" } })), serialize(flow({ space: { name: "api", id: "s1" } })));
  const moved = flow({ space: { name: "web", id: "s2" } });
  assert.equal(await open(moved), serialize(moved), "a canvas that moved to another space keeps it");
  const late = flow({ space: { name: "api" }, description: "Late edit" });
  assert.equal(await open(flow({ space: { name: "api" } }), late), serialize(late), "a change during the update stays");
  reset();
});
