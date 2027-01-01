import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { callsOf, host, reset, shared } from "herdr";
import { PROBLEMS_KEPT, Runner, foundBase, gitPlace } from "../mods/agent-flows/runner.js";
import { agentOf } from "./support/claims.mjs";
import { DATA, WT, looksForSession, startWorld } from "./support/startworld.mjs";

/** A cx whose sleep does not keep the test process alive. */
const sleeper = { sleep: (ms) => new Promise((ok) => setTimeout(ok, ms).unref()) };

function fresh() {
  const r = new Runner({ dataDir: "/data/agent-flows", modDir: "/mods/agent-flows" });
  r.cx = sleeper;
  return r;
}

test("a hand-off goes to the pilot with the runner loop's own cx, not the cx of the view that started the runner", async () => {
  reset();
  const r = fresh();
  const loop = { name: "loop", sleep: async () => {} };
  r.cx = loop;
  const got = [];
  r.onPilot = async (h, cx) => { got.push([h.text, cx]); return true; };
  await r.act({ action: "pilot", canvas: "api", text: "Fix the typo", from: "run 3" });
  await r.passHandoffs();
  assert.deepEqual(got, [["Fix the typo", loop]]);
  assert.equal(r.handoffs.length, 0);
});

test("a hand-off that fails stays for the next pass, and goes after 3 failed tries with a toast", async () => {
  reset();
  const r = fresh();
  r.cx = {};
  let tries = 0;
  r.onPilot = async () => { tries += 1; if (tries < 3) throw new Error("the view closed"); return true; };
  await r.act({ action: "pilot", canvas: "api", text: "Fix the typo" });
  await r.passHandoffs();
  assert.equal(r.handoffs.length, 1, "kept after the first failure");
  await r.passHandoffs();
  assert.equal(r.handoffs.length, 1, "kept after the second failure");
  await r.passHandoffs();
  assert.equal(r.handoffs.length, 0, "given on the third try");
  assert.equal(tries, 3);

  r.onPilot = async () => { throw new Error("no canvas"); };
  await r.act({ action: "pilot", canvas: "gone", text: "x" });
  for (let i = 0; i < 3; i += 1) await r.passHandoffs();
  assert.equal(r.handoffs.length, 0, "dropped after 3 failures");
  reset();
});

test("a run start with a slow fetch does not delay a tick queued after it", async () => {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  const quick = JSON.parse(readFileSync(new URL("../mods/agent-flows/examples/quick-fix.json", import.meta.url), "utf8"));
  const canvas = { ...quick, name: "API", folder: "/w/acme-api", space: { name: "api", id: "s1" } };
  const { files } = fakeFiles({
    "/data/agent-flows/workflows/api.json": JSON.stringify(canvas),
    "/data/agent-flows/requests/a.json": JSON.stringify({ canvas: "api", text: "Fix the login redirect." }),
    "/w/acme-api/.git/info/exclude": "",
  });
  const fs = host.exec;
  let release;
  const fetched = new Promise((r) => { release = r; });
  host.exec = async (bin, args, opts) => {
    if (bin !== "git") return fs(bin, args, opts);
    if (args[0] === "fetch") { await fetched; return { code: 0, stdout: "", stderr: "" }; }
    if (args.includes("--show-toplevel")) return { code: 0, stdout: "/w/acme-api\n", stderr: "" };
    if (args.includes("--git-common-dir")) return { code: 0, stdout: "/w/acme-api/.git\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  host.spaces = () => [{ id: "s1", name: "api", folder: "/w/acme-api", machine: null, active: true, tabs: [] }];
  const r = fresh();
  r.tick();
  const next = r.tick().then(() => "tick");
  const after = await Promise.race([next, new Promise((ok) => setTimeout(() => ok("waiting"), 300))]);
  release();
  assert.equal(after, "tick", "the second tick waited for the first tick's fetch");
  for (let i = 0; i < 20 && !r.runs.size; i += 1) await new Promise((ok) => setTimeout(ok, 10));
  assert.deepEqual(r.problems, []);
  const run = r.runs.get("1");
  assert.equal(run.branch, "fix/login-redirect-1");
  assert.ok(files.has("/data/agent-flows/runs/1.json"));
  reset();
});

test("a tick that does not settle ends at the time limit, and the next tick runs", async () => {
  reset();
  const r = fresh();
  r.tickLimit = 50;
  let lists = 0;
  host.exec = async (bin) => {
    if (bin.endsWith("ls")) {
      lists += 1;
      if (lists === 1) return new Promise(() => {});
    }
    return { code: 1, stdout: "", stderr: "" };
  };
  const first = r.tick();
  const second = r.tick();
  const out = await Promise.race([second.then(() => "next tick ran"), new Promise((ok) => setTimeout(() => ok("stuck"), 500))]);
  assert.equal(out, "next tick ran");
  await first;
  assert.equal(lists, 2);
  assert.match(r.problems.join("\n"), /tick 1 took more than/);
  reset();
});

test("the runner waits for a new space with cx.sleep, not a sleep process", async () => {
  reset();
  const r = fresh();
  let slept = 0, shown = false;
  r.cx = { sleep: async () => { slept += 1; shown = true; } };
  host.spaces = () => (shown ? [{ id: "s9", name: "API #1", tabs: [] }] : []);
  assert.equal(await r.waitForSpace({ space: "API #1" }), "s9");
  assert.equal(slept, 1);
  assert.equal(callsOf("exec").length, 0);
  reset();
});

test("a runner toast is a Herdr notification", () => {
  reset();
  fresh().toast("Run #3 needs you", "warning");
  assert.deepEqual(callsOf("notify"), [[{ title: "Run #3 needs you", level: "warning" }]]);
  reset();
});

/** A runner whose canvas `api` is in the repo /w/acme-api with the remote branches `refs`; it records `git worktree add`. */
async function startIn({ refs, canvasBase = "", requestBase = "" }) {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  const canvas = {
    version: 2, name: "API", folder: "/w/acme-api", space: { name: "api" }, ...(canvasBase ? { base: canvasBase } : {}),
    nodes: [{ id: "request", kind: "request", x: 0, y: 0, ...(requestBase ? { base: requestBase } : {}) }, { id: "builder", kind: "agent", template: "builder", x: 1, y: 0 }],
    wires: [{ id: "w1", from: "request", to: "builder", name: "request", type: "text" }],
  };
  fakeFiles({ "/data/agent-flows/workflows/api.json": JSON.stringify(canvas) });
  const files = host.exec;
  const added = [];
  host.exec = async (bin, args = [], opts) => {
    if (bin !== "git") return files(bin, args, opts);
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    if (args[0] === "rev-parse" && args[1] === "--show-toplevel") return ok("/w/acme-api");
    if (args[0] === "rev-parse" && args.includes("--git-common-dir")) return ok("/w/acme-api/.git");
    if (args[0] === "rev-parse" && args[1] === "--verify") return refs.includes(args.at(-1)) ? ok("abc") : { code: 1, stdout: "", stderr: "" };
    if (args[0] === "worktree") added.push(args);
    return ok();
  };
  host.spaces = () => [{ id: "s1", name: "api", folder: "/w/acme-api", tabs: [] }];
  const r = fresh();
  r.save = async () => {};
  r.dispatch = async () => {};
  const run = await r.start({ canvas: "api", text: "Fix the login redirect." });
  reset();
  return { added: added.map((a) => a.at(-1)), run };
}

test("a run's worktree starts from the repo's work branch: origin/develop before origin/HEAD", async () => {
  const { added, run } = await startIn({ refs: ["origin/HEAD", "origin/develop", "HEAD"] });
  assert.deepEqual(added, ["origin/develop"]);
  assert.equal(run.base, "origin/develop");
  assert.deepEqual((await startIn({ refs: ["origin/HEAD", "origin/dev", "HEAD"] })).added, ["origin/dev"]);
  assert.deepEqual((await startIn({ refs: ["origin/HEAD", "HEAD"] })).added, ["origin/HEAD"]);
  assert.deepEqual((await startIn({ refs: ["HEAD"] })).added, ["HEAD"]);
});

test("a run's worktree starts from the branch the Request names, else the one the canvas names", async () => {
  assert.deepEqual((await startIn({ refs: ["origin/HEAD", "origin/develop", "origin/release"], canvasBase: "origin/release" })).added, ["origin/release"]);
  assert.deepEqual((await startIn({ refs: ["origin/HEAD", "origin/develop", "origin/release", "origin/hotfix"], canvasBase: "origin/release", requestBase: "origin/hotfix" })).added, ["origin/hotfix"]);
  await assert.rejects(startIn({ refs: ["origin/HEAD", "origin/develop"], canvasBase: "origin/gone" }), /origin\/gone is not a branch of \/w\/acme-api; change `base` of the Request node or of the canvas file, or ask the canvas's pilot to change it/);
});

/** foundBase on a fake repo at /w/acme with the refs `refs`, origin/HEAD pointing to `points`; null `refs`: not a repo. */
async function findIn(refs, { points = "origin/main", head = "main" } = {}) {
  reset();
  const calls = [];
  host.exec = async (bin, args = [], opts) => {
    calls.push([bin, ...args, opts?.cwd]);
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    const no = { code: 128, stdout: "", stderr: "fatal: not a git repository" };
    if (bin !== "git" || !refs) return no;
    if (args[0] === "rev-parse" && args[1] === "--show-toplevel") return ok("/w/acme");
    if (args[0] === "rev-parse" && args[1] === "--verify") return refs.includes(args.at(-1)) ? ok("abc") : { code: 1, stdout: "", stderr: "" };
    if (args[0] === "rev-parse" && args[1] === "--abbrev-ref") return ok(args[2] === "origin/HEAD" ? points : head);
    return ok();
  };
  const found = await foundBase("/w/acme/src");
  reset();
  return { found, calls };
}

test("foundBase finds the repo's work branch, else the branch origin/HEAD names, else the checked-out branch", async () => {
  assert.deepEqual((await findIn(["origin/HEAD", "origin/main", "origin/develop"])).found, { ref: "origin/develop", why: "work", name: "origin/develop" });
  assert.deepEqual((await findIn(["origin/HEAD", "origin/main", "origin/dev"])).found, { ref: "origin/dev", why: "work", name: "origin/dev" });
  assert.deepEqual((await findIn(["origin/HEAD", "origin/main"])).found, { ref: "origin/HEAD", why: "default", name: "origin/main" });
  assert.deepEqual((await findIn(["HEAD"])).found, { ref: "HEAD", why: "head", name: "main" });
  assert.deepEqual((await findIn(["HEAD"], { head: "HEAD" })).found, { ref: "HEAD", why: "head", name: "HEAD" });
});

test("foundBase gives null for a folder that is not in a git repository, and asks git nothing for no folder", async () => {
  const { found, calls } = await findIn(null);
  assert.equal(found, null);
  assert.deepEqual(calls, [["git", "rev-parse", "--show-toplevel", "/w/acme/src"]]);
  assert.equal(await foundBase(""), null);
});

/**
 * gitPlace on an in-memory fs with the files `files`; a folder with `<folder>/.git` is a repo, and the folders under it
 * are in it. `find` lists the `.git` entries 2 levels below its folder, as /usr/bin/find does.
 */
async function placeOf(folder, files) {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  const { dirs } = fakeFiles(files);
  const all = () => [...Object.keys(files), ...dirs];
  const fs = host.exec;
  const calls = [];
  host.exec = async (bin, args = [], opts) => {
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    if (bin === "git") {
      calls.push(["git", ...args]);
      for (let at = opts.cwd; at; at = at.slice(0, at.lastIndexOf("/"))) if (all().includes(`${at}/.git`)) return ok(at);
      return { code: 128, stdout: "", stderr: "fatal: not a git repository" };
    }
    if (bin === "/usr/bin/find") {
      calls.push(["find", args[0]]);
      const dir = args[0];
      return ok(all().filter((p) => p.startsWith(`${dir}/`) && p.slice(dir.length + 1).split("/").length === 2 && p.endsWith("/.git")).join("\n"));
    }
    return fs(bin, args, opts);
  };
  const place = await gitPlace(folder);
  reset();
  return { place, calls };
}

test("gitPlace gives the repo of a folder in a git repository, and asks no find", async () => {
  const files = { "/w/acme-api/.git/HEAD": "ref: refs/heads/main", "/w/acme-api/src/app.js": "" };
  assert.deepEqual((await placeOf("/w/acme-api", files)).place, { root: "/w/acme-api" });
  const { place, calls } = await placeOf("/w/acme-api/src", files);
  assert.deepEqual(place, { root: "/w/acme-api" });
  assert.deepEqual(calls.map((c) => c[0]), ["git"]);
});

test("gitPlace names the git repositories one level below a folder that is not in one", async () => {
  const files = {
    "/w/acme/acme-gateway/.git/HEAD": "",
    "/w/acme/web/.git": "gitdir: /w/repos/web/.git/worktrees/web",
    "/w/acme/.hidden/.git/HEAD": "",
    "/w/acme/notes/todo.md": "",
    "/w/acme/deep/inner/.git/HEAD": "",
  };
  assert.deepEqual((await placeOf("/w/acme", files)).place, { root: null, below: ["/w/acme/acme-gateway", "/w/acme/web"] });
  assert.deepEqual((await placeOf("/w/acme/", files)).place, { root: null, below: ["/w/acme/acme-gateway", "/w/acme/web"] });
  const many = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`/w/many/r${i}/.git/HEAD`, ""]));
  const cut = (await placeOf("/w/many", many)).place;
  assert.equal(cut.below.length, 8);
  assert.equal(cut.more, 2);
});

test("gitPlace gives no repos for a folder with none below, and null for a missing folder or no folder", async () => {
  assert.deepEqual((await placeOf("/w/plain", { "/w/plain/a/readme.md": "" })).place, { root: null, below: [] });
  const { place, calls } = await placeOf("/w/gone", { "/w/plain/a/readme.md": "" });
  assert.equal(place, null);
  assert.deepEqual(calls, []);
  assert.equal(await gitPlace(""), null);
});

test("a run with no base starts from the ref foundBase gives, so the dialog's hint and the run agree", async () => {
  const refs = ["origin/HEAD", "origin/main"];
  assert.deepEqual((await startIn({ refs })).added, [(await findIn(refs)).found.ref]);
});

test("a tick that settles after the limit takes no request file once the next tick has run", async () => {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  fakeFiles({ "/data/agent-flows/requests/a.json": JSON.stringify({ action: "pilot", canvas: "api", text: "Fix the typo" }) });
  const fs = host.exec;
  let lists = 0;
  host.exec = async (bin, args, opts) => {
    if (bin.endsWith("ls") && args.at(-1).endsWith("/requests")) {
      lists += 1;
      if (lists === 1) {
        const out = await fs(bin, args, opts);
        await new Promise((ok) => setTimeout(ok, 150));
        return out;
      }
    }
    return fs(bin, args, opts);
  };
  const r = fresh();
  r.tickLimit = 50;
  const given = [];
  r.onPilot = async (h) => { given.push(h.text); return true; };
  const first = r.tick();
  await r.tick();
  assert.deepEqual(given, ["Fix the typo"], "the second tick gave the hand-off");
  await first;
  await new Promise((ok) => setTimeout(ok, 200));
  assert.deepEqual(given, ["Fix the typo"], "the late tick gave nothing");
  assert.deepEqual(r.problems.filter((p) => !/^tick \d+ took/.test(p)), [], "the late tick read no deleted file");
  reset();
});

test("a tick that settles after the limit saves no run", async () => {
  reset();
  const { readFileSync } = await import("node:fs");
  const { parse } = await import("../mods/agent-flows/flow.js");
  const { newRun, apply } = await import("../mods/agent-flows/run.js");
  const { fakeFiles } = await import("./support/fs.mjs");
  const { files } = fakeFiles({ "/data/agent-flows/runs/.keep": "" });
  const flow = parse(readFileSync(new URL("../mods/agent-flows/examples/quick-fix.json", import.meta.url), "utf8")).flow;
  let run = newRun({ id: "7", number: 7, flow, repo: "/r", text: "x", worktree: "/wt", branch: "b", space: "api", now: 0 });
  run = apply(run, { type: "start" }, 1).run;
  run = apply(run, { type: "started", node: "builder", tab: "#7 Builder", terminal: "t5" }, 1).run;
  run = apply(run, { type: "status", node: "builder", status: "working" }, 1).run;
  const r = fresh();
  r.tickLimit = 50;
  r.runs.set("7", run);
  r.gone.set("7:builder:t5", 1);
  let slow = true;
  host.hc = async () => {
    if (slow) { slow = false; await new Promise((ok) => setTimeout(ok, 150)); }
    return { code: 1, stdout: "", stderr: "not found" };
  };
  const before = JSON.stringify(r.runs.get("7"));
  await r.tick();
  await new Promise((ok) => setTimeout(ok, 250));
  assert.equal(JSON.stringify(r.runs.get("7")), before, "the late tick changed no run");
  assert.ok(!files.has("/data/agent-flows/runs/7.json"), "the late tick wrote no run file");
  reset();
});

/**
 * A runner with one pilot hand-off in requests/a.json, and one slow host call (150 ms, the tick limit is 50 ms): `slow`
 * picks the call. Runs tick 1, which goes late in that call, then ticks 2 and 3, and answers what the pilot got.
 */
async function lateIn(slow) {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  const { files } = fakeFiles({ "/data/agent-flows/requests/a.json": JSON.stringify({ action: "pilot", canvas: "api", text: "Fix it" }) });
  const exec = host.exec, read = host.readTextFile;
  let slowed = false;
  const wait = () => new Promise((ok) => setTimeout(ok, 150));
  host.exec = async (bin, args, opts) => {
    const out = await exec(bin, args, opts);
    if (!slowed && slow(bin.split("/").pop(), args)) { slowed = true; await wait(); }
    return out;
  };
  host.readTextFile = async (path) => {
    const out = await read(path);
    if (!slowed && slow("read", [path])) { slowed = true; await wait(); }
    return out;
  };
  const r = fresh();
  r.tickLimit = 50;
  const delivered = [];
  r.onPilot = async (h) => { delivered.push(h.text); return true; };
  const first = r.tick();
  await r.tick();
  await first;
  await new Promise((ok) => setTimeout(ok, 200));
  await r.tick();
  const out = { delivered, problems: r.problems.filter((p) => !/^tick \d+ took/.test(p)), left: [...files.keys()].filter((k) => k.includes("/requests/")) };
  reset();
  return out;
}

test("a tick that goes late in the claim of a request file still gives it: the hand-off reaches the pilot once", async () => {
  const out = await lateIn((bin, args) => bin === "mv" && args.some((a) => /\/requests\/a\.json$/.test(a)));
  assert.deepEqual(out, { delivered: ["Fix it"], problems: [], left: [] });
});

test("a tick that goes late after the claim, in the read or the remove, still gives it once", async () => {
  assert.deepEqual(await lateIn((bin, args) => bin === "read" && /\/requests\/a\.(json|taken)$/.test(args[0])), { delivered: ["Fix it"], problems: [], left: [] });
  assert.deepEqual(await lateIn((bin, args) => bin === "rm" && args.some((a) => /\/requests\/a\.(json|taken)$/.test(a))), { delivered: ["Fix it"], problems: [], left: [] });
});

test("a tick that goes late before the claim takes nothing: the next tick claims the file", async () => {
  const out = await lateIn((bin, args) => bin === "ls" && args.at(-1).endsWith("/requests"));
  assert.deepEqual(out, { delivered: ["Fix it"], problems: [], left: [] });
});

test("a request file that reads null after its claim is skipped with no problem", async () => {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  fakeFiles({ "/data/agent-flows/requests/a.json": "{}" });
  const read = host.readTextFile;
  host.readTextFile = async (path) => (path.endsWith("/requests/a.taken") ? null : read(path));
  const r = fresh();
  await r.tick();
  assert.deepEqual(r.problems, []);
  assert.deepEqual(callsOf("notify"), []);
  reset();
});

test("load() puts back a request file that a stopped mod had claimed, and the next tick takes it", async () => {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  const { files } = fakeFiles({ "/data/agent-flows/runs/.keep": "", "/data/agent-flows/requests/b.taken": JSON.stringify({ action: "pilot", canvas: "api", text: "Fix the typo" }) });
  const r = fresh();
  const delivered = [];
  r.onPilot = async (h) => { delivered.push(h.text); return true; };
  await r.load();
  assert.ok(files.has("/data/agent-flows/requests/b.json"));
  await r.tick();
  assert.deepEqual(delivered, ["Fix the typo"]);
  reset();
});

test("a runner is loaded only once load() has read every saved run", async () => {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  const run = { id: "7", number: 7, canvas: "api", status: "done", flow: { version: 2, nodes: [], wires: [] }, nodes: {} };
  fakeFiles({ "/data/agent-flows/runs/7.json": JSON.stringify(run), "/data/agent-flows/requests/.keep": "" });
  const read = host.readTextFile;
  let release;
  const held = new Promise((ok) => { release = ok; });
  host.readTextFile = async (path) => { if (path.endsWith("/runs/7.json")) await held; return read(path); };
  const r = fresh();
  assert.equal(r.loaded, false, "a new runner");
  const loading = r.load();
  await new Promise((ok) => setTimeout(ok, 10));
  assert.equal(r.loaded, false, "while it reads the runs");
  assert.equal(r.list().length, 0);
  release();
  await loading;
  assert.equal(r.loaded, true);
  assert.deepEqual(r.list().map((x) => x.id), ["7"]);
  reset();
});

test("a load again keeps a run that a start added, and a load that a later load replaced changes nothing", async () => {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  const saved = (status) => JSON.stringify({ id: "7", number: 7, status, flow: { version: 2, nodes: [], wires: [] }, nodes: {} });
  const { files } = fakeFiles({ "/data/agent-flows/runs/7.json": saved("done"), "/data/agent-flows/requests/c.taken": "{}" });
  const read = host.readTextFile;
  let release;
  const held = new Promise((ok) => { release = ok; });
  let first = true;
  host.readTextFile = async (path) => {
    if (first && path.endsWith("/runs/7.json")) { first = false; await held; }
    return read(path);
  };
  const r = fresh();
  const old = r.load();
  await new Promise((ok) => setTimeout(ok, 10));
  r.runs.set("8", { id: "8", number: 8, status: "running", nodes: {} });
  files.set("/data/agent-flows/runs/8.json", saved("done").replace(/"7"|7,/g, (m) => (m === "7," ? "8," : '"8"')));
  await r.load();
  assert.equal(r.loaded, true);
  assert.equal(r.runs.get("8").status, "running", "the run the start added keeps its state");
  assert.deepEqual(r.list().map((x) => x.id), ["8", "7"]);
  files.set("/data/agent-flows/requests/d.taken", "{}");
  r.runs.get("7").status = "stopped";
  release();
  await old;
  assert.equal(r.runs.get("7").status, "stopped", "the replaced load did not read run 7 over it");
  assert.ok(files.has("/data/agent-flows/requests/d.taken"), "the replaced load put back no claim");
  reset();
});

test("restart() frees the queue from a tick that a reload stranded, and that tick acts on nothing if it settles", async () => {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  const { files } = fakeFiles({ "/data/agent-flows/requests/.keep": "" });
  const exec = host.exec;
  let release;
  const held = new Promise((ok) => { release = ok; });
  let first = true;
  host.exec = async (bin, args, opts) => {
    if (first && bin.endsWith("/ls")) { first = false; await held; }
    return exec(bin, args, opts);
  };
  const r = fresh();
  r.tickLimit = 3600000;
  const stuck = r.tick();
  await new Promise((ok) => setTimeout(ok, 10));
  r.restart();
  const next = await Promise.race([r.tick().then(() => "ran"), new Promise((ok) => setTimeout(() => ok("waiting"), 200))]);
  assert.equal(next, "ran", "the next tick does not wait for the stranded one");
  files.set("/data/agent-flows/requests/e.json", JSON.stringify({ action: "pilot", canvas: "api", text: "x" }));
  release();
  await stuck;
  assert.ok(files.has("/data/agent-flows/requests/e.json"), "the stranded tick took no request file");
  assert.equal(r.handoffs.length, 0);
  reset();
});

/** What a reply card shows of a node's reply, without the id that a close names. */
const shown = (reply) => {
  assert.ok(reply.id, "each reply has an id");
  return { text: reply.text, asks: reply.asks };
};

/**
 * A runner with run 7 of Quick fix, its Builder working in terminal t5 with Claude Code session s1 in /wt, and stubs:
 * `world.transcript` is the Builder's transcript text, `world.status` Herdr's status word, `world.msg` its text,
 * `world.screen` what hc read gives. Answers the runner, the world, the hc calls and the clock (`world.now`).
 */
async function stuckWorld({ runtime = "claude" } = {}) {
  reset();
  const { parse } = await import("../mods/agent-flows/flow.js");
  const { newRun, apply } = await import("../mods/agent-flows/run.js");
  const { fakeFiles } = await import("./support/fs.mjs");
  const path = "/home/me/.claude/projects/-wt/s1.jsonl";
  fakeFiles({ "/data/agent-flows/runs/.keep": "", [path]: "" });
  const flow = parse(readFileSync(new URL("../mods/agent-flows/examples/quick-fix.json", import.meta.url), "utf8")).flow;
  flow.nodes.find((n) => n.id === "builder").runtime = runtime;
  let run = newRun({ id: "7", number: 7, flow, repo: "/r", text: "x", worktree: "/wt", branch: "b", space: "api", now: 0 });
  run = apply(run, { type: "start" }, 1).run;
  run = apply(run, { type: "started", node: "builder", tab: "#7 Builder", terminal: "t5", session: "s1" }, 1).run;
  run = apply(run, { type: "status", node: "builder", status: "working" }, 1).run;
  run.spaceId = "sp1";
  const world = { transcript: "", status: "working", msg: "", screen: "❯ \n", now: 1_000_000, turn: 1 };
  const fsExec = host.exec;
  host.exec = async (bin, args, opts) => {
    if (bin === "/bin/sh" && /AFEND/.test(args[1])) {
      // scanBackgroundGrowth: tests/background.test.mjs runs the real script.
      world.scans = (world.scans ?? 0) + 1;
      if (world.noScan) return { code: null, stdout: "", stderr: "timeout" };
      const got = Buffer.from(world.transcript).subarray(Number(args[4])).toString(), end = got.lastIndexOf("\n") + 1;
      const lines = got.slice(0, end).split("\n").filter((l) => new RegExp(args[5]).test(l) && new RegExp(args[6]).test(l));
      return { code: 0, stdout: [`${Buffer.byteLength(world.transcript)} ${Math.floor(world.now / 1000)} ${args[4]}`, ...lines.map((l) => `0:${l}`), `${Buffer.byteLength(got.slice(0, end))}:\u0001AFEND`, ""].join("\n"), stderr: "" };
    }
    if (bin === "/bin/sh" && /stat -f/.test(args[1])) {
      world.growths = (world.growths ?? 0) + 1;
      const bytes = Number(args[3]);
      let out = "";
      for (let i = 4; i < args.length; i += 2) {
        const file = args[i], from = Number(args[i + 1]);
        if (file !== path) { out += "\u0001AF -1\n"; continue; }
        const size = Buffer.byteLength(world.transcript);
        out += `\u0001AF ${size}\n${size > from ? Buffer.from(world.transcript).subarray(from).subarray(-bytes).toString() : ""}`;
      }
      return { code: 0, stdout: out, stderr: "" };
    }
    return fsExec(bin, args, opts);
  };
  host.spaces = () => [{ id: "sp1", name: "api", tabs: [] }];
  host.terminals = () => [{ address: "t5", state: "live", status: world.status, turn: world.turn, argv: ["claude"] }];
  const hcCalls = [];
  host.hc = async (args) => {
    hcCalls.push(args.join(" "));
    if (args[0] === "read") return { code: 0, stdout: world.screen, stderr: "" };
    if (args[0] === "get") return { code: 0, stdout: JSON.stringify({ address: "t5", state: "live", foreground: { argv: world.front ?? ["claude"] }, status: { state: world.status, ...(world.msg ? { msg: world.msg } : {}) } }), stderr: "" };
    if (args[0] === "send") return { code: 0, stdout: "{}", stderr: "" };
    return { code: 1, stdout: "", stderr: "not found" };
  };
  const realNow = Date.now;
  Date.now = () => world.now;
  const r = fresh();
  r.runs.set("7", run);
  const done = () => { Date.now = realNow; reset(); };
  return { r, world, hcCalls, done, line: (e) => { world.transcript += `${JSON.stringify(e)}\n`; } };
}

const userLine = (text) => ({ type: "user", message: { role: "user", content: text } });
const request = { type: "api-request", querySource: "repl_main_thread" };
const said = (text) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });
const fixture = (name) => readFileSync(new URL(`./fixtures/agent-states/${name}`, import.meta.url), "utf8");

test("the runner reads no screen for a node that writes to its transcript", async () => {
  const { r, world, hcCalls, done, line } = await stuckWorld();
  try {
    line(userLine("Read and follow the brief."));
    for (let i = 0; i < 30; i += 1) {
      line(request);
      line(said(`step ${i}`));
      world.now += 3000;
      await r.tick();
    }
    assert.deepEqual(hcCalls.filter((c) => c.startsWith("read")), []);
    assert.equal(r.runs.get("7").nodes.builder.agent, null);
  } finally { done(); }
});

test("a node whose transcript shows a retry gets one screen read in 5 seconds, and a status event with the retry", async () => {
  const { r, world, hcCalls, done, line } = await stuckWorld();
  try {
    line(userLine("Read and follow the brief."));
    await r.tick();
    line(request); line(request); line(request);
    world.screen = fixture("screens/retry-529.txt");
    await r.tick();
    assert.equal(hcCalls.filter((c) => c.startsWith("read")).length, 1);
    assert.deepEqual(r.runs.get("7").nodes.builder.agent, { kind: "retrying", attempt: 7, max: 10, wait: 32, text: "529 Overloaded", tries: 7, at: world.now });
    assert.equal(r.runs.get("7").nodes.builder.state, "working");
    world.now += 3000;
    await r.tick();
    assert.equal(hcCalls.filter((c) => c.startsWith("read")).length, 1, "no second read within 5 seconds");
    world.now += 3000;
    world.screen = world.screen.replace("retrying in 32s", "retrying in 26s");
    await r.tick();
    assert.equal(hcCalls.filter((c) => c.startsWith("read")).length, 2);
    assert.equal(r.runs.get("7").nodes.builder.agent.wait, 26);
  } finally { done(); }
});

test("a stop on an API error makes the node need you with one notification, from the transcript and Herdr, with no screen read", async () => {
  const { r, world, hcCalls, done, line } = await stuckWorld();
  try {
    line(userLine("Read and follow the brief."));
    await r.tick();
    for (const e of fixture("transcripts/500.jsonl").trim().split("\n").slice(1)) world.transcript += `${e}\n`;
    world.status = "error";
    await r.tick();
    const n = r.runs.get("7").nodes.builder;
    assert.equal(n.state, "needs");
    assert.equal(n.agent.kind, "error");
    assert.match(n.agent.text, /^API Error: 500 Internal server error/);
    assert.deepEqual(hcCalls.filter((c) => c.startsWith("read")), []);
    const notes = callsOf("notify").map(([x]) => x);
    assert.equal(notes.length, 1);
    assert.equal(notes[0].title, "Quick fix #7: Builder stopped on an API error");
    assert.equal(notes[0].level, "error");
    assert.match(notes[0].body, /^API Error: 500/);
    for (let i = 0; i < 5; i += 1) { world.now += 3000; await r.tick(); }
    assert.equal(callsOf("notify").length, 1, "one notification for the stop");
  } finally { done(); }
});

test("Try again reads the status again, types the message into the agent's terminal, and the node works again", async () => {
  const { r, world, hcCalls, done, line } = await stuckWorld();
  try {
    line(userLine("Read and follow the brief."));
    await r.tick();
    line(request);
    line({ type: "assistant", isApiErrorMessage: true, error: "server_error", apiErrorStatus: 529, message: { role: "assistant", content: [{ type: "text", text: "API Error: 529 Overloaded." }] } });
    world.status = "error";
    await r.tick();
    assert.equal(r.runs.get("7").nodes.builder.state, "needs");
    hcCalls.length = 0;
    await r.act({ action: "retry", run: "7", node: "builder" });
    assert.deepEqual(hcCalls, ["get --json t5", "send t5 Try again: the last API call failed. Carry on with this round."]);
    const n = r.runs.get("7").nodes.builder;
    assert.equal(n.state, "working");
    assert.equal(n.agent, null);
  } finally { done(); }
});

test("Try again types nothing into the shell that a stopped agent left", async () => {
  const { r, world, hcCalls, done, line } = await stuckWorld();
  try {
    line(userLine("Read and follow the brief."));
    await r.tick();
    line(request);
    line({ type: "assistant", isApiErrorMessage: true, error: "server_error", apiErrorStatus: 529, message: { role: "assistant", content: [{ type: "text", text: "API Error: 529 Overloaded." }] } });
    world.status = "error";
    await r.tick();
    world.front = ["/bin/zsh", "-li"];
    hcCalls.length = 0;
    await assert.rejects(r.act({ action: "retry", run: "7", node: "builder" }), /The agent is no longer stopped/);
    assert.ok(!hcCalls.some((c) => c.startsWith("send")));
    assert.equal(r.runs.get("7").nodes.builder.state, "needs");
  } finally { done(); }
});

test("Try again sends nothing when the agent works again", async () => {
  const { r, world, hcCalls, done, line } = await stuckWorld();
  try {
    line(userLine("Read and follow the brief."));
    await r.tick();
    line(request);
    line({ type: "assistant", isApiErrorMessage: true, error: "server_error", apiErrorStatus: 529, message: { role: "assistant", content: [{ type: "text", text: "API Error: 529 Overloaded." }] } });
    world.status = "error";
    await r.tick();
    line(userLine("carry on"));
    line(request);
    world.status = "working";
    hcCalls.length = 0;
    await assert.rejects(r.act({ action: "retry", run: "7", node: "builder" }), /The agent is no longer stopped/);
    assert.ok(!hcCalls.some((c) => c.startsWith("send")));
    assert.equal(r.runs.get("7").nodes.builder.state, "working");
  } finally { done(); }
});

test("a limit that Claude Code waits out keeps the node working, with no notification", async () => {
  const { r, world, done, line } = await stuckWorld();
  try {
    line(userLine("Read and follow the brief."));
    await r.tick();
    for (const e of fixture("transcripts/limit-cancelled.jsonl").trim().split("\n").slice(1, 4)) world.transcript += `${e}\n`;
    world.status = "error";
    world.msg = "You've hit your 5-hour limit · resets 4:10am (UTC)";
    world.screen = fixture("screens/limit-waits.txt");
    await r.tick();
    const n = r.runs.get("7").nodes.builder;
    assert.equal(n.state, "working");
    assert.deepEqual({ kind: n.agent.kind, waits: n.agent.waits, resets: n.agent.resets }, { kind: "limit", waits: true, resets: "4:10am" });
    assert.equal(callsOf("notify").length, 0);
  } finally { done(); }
});

test("a node with no new transcript line for 10 minutes reads its screen at most every 30 seconds, then shows no output", async () => {
  const { r, world, hcCalls, done, line } = await stuckWorld();
  try {
    line(userLine("Read and follow the brief."));
    line({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "b1", name: "Bash", input: { command: "npm test" } }] } });
    await r.tick();
    line(request);
    await r.tick();
    for (let i = 0; i < 190; i += 1) {
      world.now += 3000;
      world.screen = `✻ Running… (${i * 3}s)\n❯ \n`;
      await r.tick();
    }
    const reads = hcCalls.filter((c) => c.startsWith("read")).length;
    assert.ok(reads <= 19 && reads >= 15, `${reads} reads in 9.5 minutes`);
    assert.equal(r.runs.get("7").nodes.builder.agent, null, "9 minutes is not quiet yet");
    world.now += 60000;
    await r.tick();
    assert.deepEqual(r.runs.get("7").nodes.builder.agent, { kind: "quiet", minutes: 10, last: "Bash: npm test", at: world.now });
    assert.equal(r.runs.get("7").nodes.builder.state, "working");
    line(said("The tests pass."));
    world.now += 3000;
    await r.tick();
    assert.equal(r.runs.get("7").nodes.builder.agent, null, "new output clears it");
  } finally { done(); }
});

test("another runtime counts Herdr's turn as new output, and Herdr's error with its msg as a stop", async () => {
  const { r, world, hcCalls, done } = await stuckWorld({ runtime: "codex" });
  try {
    for (let i = 0; i < 10; i += 1) { world.turn += 1; world.now += 3000; await r.tick(); }
    assert.deepEqual(hcCalls.filter((c) => c.startsWith("read")), []);
    world.status = "error";
    world.msg = "stream disconnected before completion";
    await r.tick();
    const n = r.runs.get("7").nodes.builder;
    assert.equal(n.state, "needs");
    assert.deepEqual({ kind: n.agent.kind, text: n.agent.text }, { kind: "error", text: "stream disconnected before completion" });
  } finally { done(); }
});

test("4 runs of 3 working Claude Code agents cost one transcript command a tick, and stuck nodes one screen read each in 5 seconds", async () => {
  reset();
  const { parse } = await import("../mods/agent-flows/flow.js");
  const { newRun } = await import("../mods/agent-flows/run.js");
  const { fakeFiles } = await import("./support/fs.mjs");
  const flow = parse(readFileSync(new URL("../mods/agent-flows/examples/full-feature.json", import.meta.url), "utf8")).flow;
  Object.assign(flow.nodes.find((n) => n.id === "planner"), { runtime: "claude", model: "claude-opus-5-6", effort: "high", permission: "" });
  const files = { "/data/agent-flows/runs/.keep": "" };
  const r = fresh();
  const terms = [];
  let t = 0;
  for (let k = 1; k <= 4; k += 1) {
    const run = newRun({ id: String(k), number: k, flow, repo: "/r", text: "x", worktree: `/wt${k}`, branch: "b", space: "api", now: 0 });
    run.spaceId = "sp1";
    for (const id of ["planner", "builder", "verifier"]) {
      t += 1;
      run.nodes[id] = { ...run.nodes[id], state: "working", round: 1, terminal: `t${t}`, session: `s${t}`, seen: "working" };
      files[`/home/me/.claude/projects/-wt${k}/s${t}.jsonl`] = "";
      terms.push({ address: `t${t}`, state: "live", status: "working", turn: 1, argv: ["claude"] });
    }
    r.runs.set(run.id, run);
  }
  fakeFiles(files);
  const fsExec = host.exec;
  let stuck = 0, first = true;
  host.exec = async (bin, args, opts) => {
    if (bin !== "/bin/sh" || !/stat -f/.test(args[1])) return fsExec(bin, args, opts);
    let out = "";
    for (let i = 4, n = 0; i < args.length; i += 2, n += 1) {
      const line = first ? '{"type":"user","message":{"role":"user","content":"go"}}' : n < stuck ? '{"type":"api-request","querySource":"repl_main_thread"}' : '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"x"}]}}';
      out += `\u0001AF ${Number(args[i + 1]) + 100}\n${line}\n`;
    }
    return { code: 0, stdout: out, stderr: "" };
  };
  host.spaces = () => [{ id: "sp1", name: "api", tabs: [] }];
  host.terminals = () => terms;
  host.hc = async (args) => (args[0] === "read" ? { code: 0, stdout: "✻ 529 Overloaded · retrying in 20s · attempt 3/10\n❯ \n", stderr: "" } : { code: 1, stdout: "", stderr: "x" });
  const realNow = Date.now;
  let now = 5_000_000;
  Date.now = () => now;
  const count = (name, test = () => true) => callsOf(name).filter(test).length;
  const growth = (args) => args[0] === "/bin/sh" && /stat -f/.test(args[1][1]);
  try {
    await r.tick();
    first = false;
    const reading = ([a]) => a[0] !== "server";
    for (let i = 0; i < 4; i += 1) {
      const execs = count("exec", growth), hcs = count("hc", reading);
      now += 3000;
      await r.tick();
      assert.equal(count("exec", growth) - execs, 1, "one command reads every transcript");
      assert.equal(count("hc", reading) - hcs, 0, "no hc call for agents that write to their transcripts");
    }
    stuck = 4;
    const reads = () => count("hc", ([a]) => a[0] === "read");
    const before = reads();
    for (let i = 0; i < 10; i += 1) { now += 3000; await r.tick(); }
    const got = reads() - before;
    assert.ok(got <= 4 * Math.ceil(30000 / 5000), `${got} screen reads for 4 stuck nodes in 30 seconds`);
    assert.ok(got >= 4, "each stuck node's screen was read");
  } finally {
    Date.now = realNow;
    reset();
  }
});

test("a retry that stops within 5 seconds of the last screen read gets the stop's own text, in the node and the notification", async () => {
  const { r, world, done, line } = await stuckWorld();
  try {
    line(userLine("Read and follow the brief."));
    await r.tick();
    line(request); line(request); line(request);
    world.screen = fixture("screens/retry-529.txt");
    await r.tick();
    assert.equal(r.runs.get("7").nodes.builder.agent.kind, "retrying");
    world.now += 1000;
    line({ type: "assistant", isApiErrorMessage: true, error: "server_error", apiErrorStatus: 529, message: { role: "assistant", content: [{ type: "text", text: "API Error: 529 Overloaded. This is a server-side issue." }] } });
    world.status = "error";
    await r.tick();
    const n = r.runs.get("7").nodes.builder;
    assert.equal(n.state, "needs");
    assert.equal(n.agent.text, "API Error: 529 Overloaded. This is a server-side issue.");
    assert.equal(n.agent.tries, 7);
    assert.equal(callsOf("notify")[0][0].body, "API Error: 529 Overloaded. This is a server-side issue.");
  } finally { done(); }
});

test("after a run stops, and after a run ends, the runner watches none of its nodes and runs no transcript command", async () => {
  for (const end of ["stop", "report"]) {
    const { r, world, done, line } = await stuckWorld();
    // The person has the agent in front, so it keeps working after the stop, and no pass waits for its terminal to end.
    host.focused = () => ({ space: "sp1", terminal: "t5", shown: null });
    try {
      line(userLine("Read and follow the brief."));
      for (let i = 0; i < 3; i += 1) { line(request); line(said(`step ${i}`)); world.now += 3000; await r.tick(); }
      assert.equal(r.watch.size, 1, "the working Builder is watched");
      if (end === "stop") await r.act({ action: "stop", run: "7" });
      else await r.dispatch(r.runs.get("7"), { type: "report", node: "builder", report: { pr: "https://github.com/acme/api/pull/9" } });
      assert.equal(r.runs.get("7").status, end === "stop" ? "stopped" : "done");
      const before = world.growths ?? 0;
      for (let i = 0; i < 20; i += 1) { line(said("x".repeat(50000))); world.now += 3000; await r.tick(); }
      assert.equal(r.watch.size, 0, `${end}: nothing is watched`);
      assert.equal((world.growths ?? 0) - before, 0, `${end}: no transcript command after it`);
    } finally { done(); }
  }
});

/**
 * A runner with run 7 of Quick fix, whose Builder works in the parked terminal t5 of space "api", where the canvas
 * "API" has its tab c1. `hc get` gives `status()` and `hc read` the screen `screen`.
 */
async function asking({ status, screen = "" }) {
  reset();
  const { parse } = await import("../mods/agent-flows/flow.js");
  const { newRun, apply } = await import("../mods/agent-flows/run.js");
  const flow = parse(readFileSync(new URL("../mods/agent-flows/examples/quick-fix.json", import.meta.url), "utf8")).flow;
  let run = newRun({ id: "7", number: 7, flow, repo: "/r", text: "x", worktree: "/wt", branch: "b", space: "api", now: 0 });
  run = { ...apply(run, { type: "start" }, 1).run, canvas: "api", canvasName: "API" };
  run = apply(run, { type: "started", node: "builder", terminal: "t5" }, 1).run;
  run = apply(run, { type: "status", node: "builder", status: "working" }, 1).run;
  host.spaces = () => [{ id: "s1", name: "api", folder: "/w/acme-api", tabs: [{ id: "c1", name: "API" }] }];
  host.terminals = () => [{ address: "t5", name: "t5", state: "live", status: "blocked", program: { shell: false } }];
  host.hc = async (args) => {
    if (args[0] === "get") return { code: 0, stdout: JSON.stringify({ address: "t5", state: "live", status: status() }), stderr: "" };
    if (args[0] === "read") return { code: 0, stdout: screen, stderr: "" };
    if (args[0] === "keys") return { code: 0, stdout: "{}", stderr: "" };
    return { code: 1, stdout: "", stderr: "not found" };
  };
  const r = fresh();
  r.save = async (x) => { r.runs.set(x.id, x); };
  r.runs.set("7", run);
  return r;
}

test("a turn that ends with no report reads the last answer from the transcript, and a reply goes into the agent's terminal", async () => {
  const { r, world, hcCalls, done, line } = await stuckWorld();
  try {
    line(userLine("Read and follow the brief."));
    await r.tick();
    line(request);
    line(said("I added the per-key limiter.\n\nShould the daily limit reset at midnight UTC?"));
    world.status = "idle";
    world.now += 3000;
    await r.tick();
    let n = r.runs.get("7").nodes.builder;
    assert.equal(n.state, "needs");
    assert.deepEqual(shown(n.reply), { text: "I added the per-key limiter.\n\nShould the daily limit reset at midnight UTC?", asks: true });
    await r.act({ action: "tell", run: "7", node: "builder", text: "UTC" });
    assert.ok(hcCalls.includes("send t5 UTC"), "the reply is typed into the agent's terminal");
    n = r.runs.get("7").nodes.builder;
    assert.equal(n.state, "working");
    assert.equal(n.round, 1, "no new round");
    assert.equal(n.reply, undefined);
  } finally { done(); }
});

test("a reply whose turn ends before the next pass still shows the new message: Herdr's turn count moved", async () => {
  const { r, world, done, line } = await stuckWorld();
  try {
    line(userLine("Read and follow the brief."));
    await r.tick();
    line(said("Should the daily limit reset at midnight UTC?"));
    world.status = "done";
    world.now += 3000;
    await r.tick();
    assert.equal(r.runs.get("7").nodes.builder.reply.text, "Should the daily limit reset at midnight UTC?");
    await r.act({ action: "tell", run: "7", node: "builder", text: "UTC" });
    line(userLine("UTC"));
    line(said("Done. The limit resets at midnight UTC."));
    world.turn += 1;
    world.now += 3000;
    await r.tick();
    const n = r.runs.get("7").nodes.builder;
    assert.equal(n.state, "needs");
    assert.deepEqual(shown(n.reply), { text: "Done. The limit resets at midnight UTC.", asks: false });
  } finally { done(); }
});

test("after a reply, the last turn's idle shows no reply card, and 20 s with no work and no new turn reads the report", async () => {
  const { r, world, done, line } = await stuckWorld();
  try {
    line(userLine("Read and follow the brief."));
    await r.tick();
    line(said("Should the daily limit reset at midnight UTC?"));
    world.status = "done";
    world.now += 3000;
    await r.tick();
    assert.ok(r.runs.get("7").nodes.builder.reply);
    const sent = world.now;
    await r.act({ action: "tell", run: "7", node: "builder", text: "UTC" });
    world.status = "idle";
    world.now += 3000;
    await r.tick();
    let n = r.runs.get("7").nodes.builder;
    assert.equal(n.state, "working", "Herdr's done that turns idle is still the last turn");
    assert.equal(n.reply, undefined);
    assert.equal(n.seen, "idle");
    world.now = sent + 19000;
    await r.tick();
    assert.equal(r.runs.get("7").nodes.builder.state, "working");
    world.now = sent + 20000;
    await r.tick();
    n = r.runs.get("7").nodes.builder;
    assert.equal(n.state, "needs", "the same idle 20 s after the reply reads the report");
    assert.equal(n.reply.text, "Should the daily limit reset at midnight UTC?");
    assert.equal(n.wake, undefined);
    assert.equal(r.runs.get("7").log.filter((l) => /waits for your reply/.test(l.text)).length, 2);
  } finally { done(); }
});

test("an answer typed in the agent's own tab, whose turn ends before the next pass, shows the agent's new message", async () => {
  const { r, world, done, line } = await stuckWorld();
  try {
    line(userLine("Read and follow the brief."));
    await r.tick();
    line(said("Should the daily limit reset at midnight UTC?"));
    world.status = "done";
    world.now += 3000;
    await r.tick();
    assert.ok(r.runs.get("7").nodes.builder.reply);
    line(userLine("UTC"));
    line(said("Should I also add a test for it?"));
    world.turn += 1;
    world.now += 3000;
    await r.tick();
    const n = r.runs.get("7").nodes.builder;
    assert.equal(n.state, "needs");
    assert.equal(n.round, 1);
    assert.deepEqual(shown(n.reply), { text: "Should I also add a test for it?", asks: true });
  } finally { done(); }
});

test("a message that asks nothing gives asks false, and a runtime with no transcript gives no text", async () => {
  for (const [runtime, said1, want] of [["claude", "Done. npm test passes.", { text: "Done. npm test passes.", asks: false }], ["codex", "Done.", { text: "", asks: false }]]) {
    const { r, world, done, line } = await stuckWorld({ runtime });
    try {
      line(userLine("Read and follow the brief."));
      await r.tick();
      line(said(said1));
      world.status = "idle";
      world.now += 3000;
      await r.tick();
      assert.deepEqual(shown(r.runs.get("7").nodes.builder.reply), want, runtime);
    } finally { done(); }
  }
});

const QUESTION = { app: "claude-code", kind: "question", state: "blocked", msg: "answer: Where should the 429 test go? (tests/limits.test.ts · tests/burst.test.ts · A new file)" };

test("a blocked agent's question goes into the run, and the notification has its text and opens the node on the canvas", async () => {
  const r = await asking({ status: () => QUESTION, screen: "  Ask · Test file\n  Where should the 429 test go?\n  ↑/↓ to navigate · enter to select · esc to cancel\n" });
  await r.observe(r.runs.get("7"));
  const node = r.runs.get("7").nodes.builder;
  assert.equal(node.ask.text, "Where should the 429 test go?");
  assert.equal(node.ask.header, "Test file");
  assert.deepEqual(node.ask.questions[0].options.map((o) => o.label), ["tests/limits.test.ts", "tests/burst.test.ts", "A new file"]);
  assert.deepEqual(callsOf("notify"), [[{ title: "Quick fix #7: Builder asks", level: "warning", body: "Where should the 429 test go?\ntests/limits.test.ts · tests/burst.test.ts · A new file", action: { name: "tab.new", args: { name: "API", mod: "agent-flows", props: { canvas: "api" } }, share: { key: "agent-flows.open", value: { canvas: "api", run: "7", node: "builder" } } } }]]);
  assert.deepEqual(callsOf("hc").map((c) => c[0][0]), ["get", "read"]);
  reset();
});

test("a run's notification finds the canvas in its own space, though the run works in another one", async () => {
  const r = await asking({ status: () => QUESTION });
  const saved = JSON.parse(readFileSync(new URL("../mods/agent-flows/examples/quick-fix.json", import.meta.url), "utf8"));
  const { fakeFiles } = await import("./support/fs.mjs");
  fakeFiles({ [`${r.workflowsDir}/api.json`]: JSON.stringify({ ...saved, name: "API work", space: { name: "web", id: "s2" } }) });
  host.spaces = () => [{ id: "s1", name: "api", folder: "/w/acme-api", tabs: [{ id: "c1", name: "API" }] }, { id: "s2", name: "web", folder: "/w/acme-web", tabs: [{ id: "c2", name: "API work" }] }];
  await r.effect(r.runs.get("7"), { kind: "notify", level: "warning", text: "Quick fix #7: Builder asks", run: "7", node: "builder" });
  assert.deepEqual(callsOf("notify")[0][0].action, { name: "tab.select", args: { id: "c2" }, share: { key: "agent-flows.open", value: { canvas: "api", run: "7", node: "builder" } } });
  reset();
});

test("a notification that Herdr refuses leaves its node as it is", async () => {
  const r = await asking({ status: () => QUESTION });
  let tries = 0;
  host.notify = () => { tries += 1; if (tries === 1) throw new Error("no window"); return "toast-1"; };
  await r.observe(r.runs.get("7"));
  assert.equal(tries, 2, "a toast says why");
  assert.equal(r.runs.get("7").nodes.builder.state, "working");
  assert.equal(r.runs.get("7").nodes.builder.asks, true);
  reset();
});

test("the runner reads a blocked agent's question again only after 5 seconds, and dispatches a new one", async () => {
  let status = QUESTION;
  const r = await asking({ status: () => status });
  await r.observe(r.runs.get("7"));
  status = { ...QUESTION, msg: "answer: Keep the old limit? (yes · no)" };
  await r.observe(r.runs.get("7"));
  assert.equal(callsOf("hc").filter((c) => c[0][0] === "get").length, 1, "no read within 5 seconds");
  assert.equal(r.runs.get("7").nodes.builder.ask.text, "Where should the 429 test go?");
  r.askAt.set("7:builder", Date.now() - 6000);
  await r.observe(r.runs.get("7"));
  assert.equal(r.runs.get("7").nodes.builder.ask.text, "Keep the old limit?");
  assert.deepEqual(callsOf("notify").map((c) => c[0].body), ["Where should the 429 test go?\ntests/limits.test.ts · tests/burst.test.ts · A new file", "Keep the old limit?\nyes · no"]);
  reset();
});

test("a blocked agent with no choices on its screen gets Herdr's text, after one read of the screen", async () => {
  const r = await asking({ status: () => ({ app: "codex", state: "blocked", msg: "Approve the patch to src/limits.ts?" }) });
  await r.observe(r.runs.get("7"));
  const ask = r.runs.get("7").nodes.builder.ask;
  assert.deepEqual([ask.state, ask.text, ask.questions.length], ["waits", "Approve the patch to src/limits.ts?", 0]);
  assert.deepEqual(callsOf("hc").map((c) => c[0][0]), ["get", "read"]);
  assert.equal(callsOf("notify")[0][0].body, "Approve the patch to src/limits.ts?");
  reset();
});

test("an answer presses the option's number in the node's terminal when the same question is still open", async () => {
  const r = await asking({ status: () => QUESTION, screen: "  Ask · Test file\n  ↑/↓ to navigate · enter to select · esc to cancel\n" });
  await r.observe(r.runs.get("7"));
  await r.act({ action: "answer", run: "7", node: "builder", option: 1 });
  assert.deepEqual(callsOf("hc").filter((c) => c[0][0] === "keys"), [[["keys", "t5", "2"]]]);
  assert.equal(r.runs.get("7").nodes.builder.ask, null);
  assert.equal(r.runs.get("7").nodes.builder.seen, "working");
  reset();
});

test("an answer presses no key when the question changed or closed", async () => {
  let status = QUESTION;
  const r = await asking({ status: () => status });
  await r.observe(r.runs.get("7"));
  status = { ...QUESTION, msg: "answer: Keep the old limit? (yes · no)" };
  await assert.rejects(r.act({ action: "answer", run: "7", node: "builder", option: 0 }), /no longer open/);
  status = { app: "claude-code", state: "working" };
  await assert.rejects(r.act({ action: "answer", run: "7", node: "builder", option: 0 }), /no longer open/);
  assert.equal(callsOf("hc").filter((c) => c[0][0] === "keys").length, 0);
  reset();
});

test("an answer presses no key for a question with several parts or several picks", async () => {
  const r = await asking({ status: () => QUESTION, screen: "  Ask  Test file   Suites   Submit\n  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel\n" });
  await r.observe(r.runs.get("7"));
  assert.equal(r.runs.get("7").nodes.builder.ask.several, true);
  await assert.rejects(r.act({ action: "answer", run: "7", node: "builder", option: 0 }), /in the chat/);
  assert.equal(callsOf("hc").filter((c) => c[0][0] === "keys").length, 0);
  reset();
});

const askFx = (name) => readFileSync(new URL(`./fixtures/ask-screens/${name}.txt`, import.meta.url), "utf8");
const PARTS_STATUS = JSON.parse(readFileSync(new URL("./fixtures/ask-screens/status.json", import.meta.url), "utf8"))["parts-1"];

/**
 * A run whose Builder asks the 3 part question of tests/fixtures/ask-screens. `screens` gives the screen for each read
 * in turn (the last one again after), from the press on; before the first press the screen is parts-1. The runner's
 * sleep moves a fake clock, which Date.now gives, so the reads after a press take no real time. `settle` waits until
 * the read loop has ended.
 */
async function partsWorld({ word = () => "blocked" } = {}) {
  let screens = ["parts-1"], read = 0, status = () => PARTS_STATUS;
  const r = await asking({ status: () => status() });
  const real = Date.now;
  let now = real();
  Date.now = () => now;
  r.cx = { sleep: async (ms) => { if (ms >= 5000) return new Promise(() => {}); now += ms; await new Promise((ok) => setImmediate(ok)); } };
  host.terminals = () => [{ address: "t5", name: "t5", state: "live", status: word(), program: { shell: false } }];
  host.hc = async (args) => {
    if (args[0] === "get") return { code: 0, stdout: JSON.stringify({ address: "t5", state: "live", status: status() }), stderr: "" };
    if (args[0] === "read") {
      const name = screens[Math.min(read, screens.length - 1)];
      read += 1;
      return { code: 0, stdout: name ? askFx(name) : "", stderr: "" };
    }
    if (args[0] === "keys") return { code: 0, stdout: "{}", stderr: "" };
    return { code: 1, stdout: "", stderr: "not found" };
  };
  const press = async (option, after) => {
    screens = [screens[Math.min(read, screens.length - 1)], ...after];
    read = 0;
    await r.act({ action: "answer", run: "7", node: "builder", option });
  };
  const settle = async () => { for (let i = 0; i < 400; i += 1) await new Promise((ok) => setImmediate(ok)); };
  const node = () => r.runs.get("7").nodes.builder;
  const done = () => { Date.now = real; reset(); };
  return { r, press, settle, node, done, setStatus: (f) => { status = f; }, wait: (ms) => { now += ms; }, reads: () => read };
}

test("a click on a part keeps the card, marks the part answered and reads the next part about 300 ms later, with no notification", async () => {
  const w = await partsWorld();
  try {
    await w.r.observe(w.r.runs.get("7"));
    assert.equal(w.node().ask.current, 0);
    await w.press(0, ["parts-2"]);
    const reading = w.node().ask;
    assert.deepEqual([reading.reading, reading.current, w.node().asks, w.node().seen], [true, 1, true, "blocked"]);
    assert.deepEqual(reading.answered, { part: 0, header: "Store", label: "Redis (Recommended)" });
    assert.deepEqual(callsOf("hc").filter((c) => c[0][0] === "keys").at(-1)[0], ["keys", "t5", "1"]);
    await w.settle();
    assert.equal(w.node().ask.reading, undefined);
    assert.equal(w.node().ask.current, 1, "part 2 shows");
    assert.equal(w.node().ask.text, "Which limit (per key) comes first?");
    for (const [option, after, want] of [[1, ["parts-3"], 2], [0, ["parts-submit"], 3]]) {
      await w.press(option, after);
      assert.equal(w.node().ask.reading, true);
      await w.settle();
      assert.equal(w.node().ask.current, want);
    }
    assert.equal(w.node().ask.submit, true);
    assert.equal(callsOf("notify").length, 1, "only the question's first part notified");
    w.setStatus(() => ({ app: "claude-code", state: "working" }));
    await w.r.act({ action: "answer", run: "7", node: "builder", option: 0 }).catch(() => {});
    w.setStatus(() => PARTS_STATUS);
    await w.press(0, []);
    assert.deepEqual([w.node().ask, w.node().seen], [null, "working"], "Submit answers ends the card as today");
    assert.deepEqual(callsOf("hc").filter((c) => c[0][0] === "keys").at(-1)[0], ["keys", "t5", "1"]);
  } finally { w.done(); }
});

test("while it reads, a read with no tab row or with the part just answered is dropped, and the next part is taken", async () => {
  const w = await partsWorld();
  try {
    await w.r.observe(w.r.runs.get("7"));
    await w.press(0, [null, "parts-1", "parts-2"]);
    await w.settle();
    assert.equal(w.node().ask.current, 1);
    assert.equal(w.node().ask.reading, undefined);
    assert.equal(w.reads(), 4, "the check before the press, then 3 reads");
    assert.equal(callsOf("notify").length, 1);
  } finally { w.done(); }
});

test("when the next part does not come in 5 seconds, the card shows the part on the screen again, not answered", async () => {
  const w = await partsWorld();
  try {
    await w.r.observe(w.r.runs.get("7"));
    await w.press(0, ["parts-1"]);
    await w.settle();
    const ask = w.node().ask;
    assert.equal(ask.reading, undefined);
    assert.equal(ask.current, 0);
    assert.equal(ask.parts[0].answered, false);
    assert.deepEqual(ask.questions[0].options.map((o) => o.label), ["Redis (Recommended)", "Memory"]);
    assert.ok(w.reads() >= 16 && w.reads() <= 19, `about one read each 300 ms for 5 s, got ${w.reads()}`);
    assert.equal(callsOf("notify").length, 1, "no notification for the same part again");
  } finally { w.done(); }
});

test("the card stays while the status leaves blocked for less than 1 second after a press, and goes after that", async () => {
  let word = "blocked";
  const w = await partsWorld({ word: () => word });
  try {
    await w.r.observe(w.r.runs.get("7"));
    w.r.cx = { sleep: () => new Promise(() => {}) };
    await w.press(0, ["parts-2"]);
    word = "working";
    await w.r.observe(w.r.runs.get("7"));
    assert.equal(w.node().ask.reading, true, "the card stays in the grace");
    w.wait(1200);
    await w.r.observe(w.r.runs.get("7"));
    assert.deepEqual([w.node().ask, w.node().asks, w.node().seen], [null, false, "working"]);
  } finally { w.done(); }
});

test("a card that still reads with no press, as after a reload, gets its question read again at once", async () => {
  const w = await partsWorld();
  try {
    await w.r.observe(w.r.runs.get("7"));
    w.r.cx = { sleep: () => new Promise(() => {}) };
    await w.press(0, ["parts-2"]);
    w.r.parts.clear();
    w.r.askAt.set("7:builder", Date.now());
    await w.r.observe(w.r.runs.get("7"));
    assert.equal(w.node().ask.reading, undefined);
    assert.equal(w.node().ask.current, 1);
    assert.equal(callsOf("notify").length, 1);
  } finally { w.done(); }
});

test("a read that ends after a newer press or after the card changed writes nothing", async () => {
  const w = await partsWorld();
  try {
    await w.r.observe(w.r.runs.get("7"));
    const hold = [];
    w.r.cx = { sleep: () => new Promise((ok) => hold.push(ok)) };
    await w.press(0, ["parts-2"]);
    const { apply } = await import("../mods/agent-flows/run.js");
    w.r.runs.set("7", apply(w.r.runs.get("7"), { type: "status", node: "builder", status: "working" }, 2).run);
    hold.forEach((ok) => ok());
    await w.settle();
    assert.equal(w.node().ask, null, "the read did not bring the card back");
  } finally { w.done(); }
});

test("an answer request file in requests/ presses the option's number in the node's terminal", async () => {
  const r = await asking({ status: () => QUESTION, screen: "  Ask · Test file\n  ↑/↓ to navigate · enter to select · esc to cancel\n" });
  await r.observe(r.runs.get("7"));
  const { fakeFiles } = await import("./support/fs.mjs");
  const { files } = fakeFiles({ "/data/agent-flows/requests/a.json": JSON.stringify({ action: "answer", run: "7", node: "builder", option: 2 }) });
  await r.takeRequests();
  assert.deepEqual(callsOf("hc").filter((c) => c[0][0] === "keys"), [[["keys", "t5", "3"]]]);
  assert.deepEqual(r.problems, []);
  assert.ok(![...files.keys()].some((k) => k.includes("/requests/")), "the request file is gone");
  reset();
});

test("after an answer, a tick that still sees blocked with the same question notifies nothing and shows no card", async () => {
  let status = QUESTION;
  const r = await asking({ status: () => status, screen: "  Ask · Test file\n  ↑/↓ to navigate · enter to select · esc to cancel\n" });
  await r.observe(r.runs.get("7"));
  await r.act({ action: "answer", run: "7", node: "builder", option: 0 });
  await r.observe(r.runs.get("7"));
  r.askAt.set("7:builder", Date.now() - 6000);
  await r.observe(r.runs.get("7"));
  const node = r.runs.get("7").nodes.builder;
  assert.equal(callsOf("notify").length, 1, "one notification, for the question before the answer");
  assert.deepEqual([node.ask, node.asks, node.seen], [null, false, "working"]);
  status = { ...QUESTION, msg: "answer: Keep the old limit? (yes · no)" };
  r.askAt.set("7:builder", Date.now() - 6000);
  await r.observe(r.runs.get("7"));
  assert.equal(r.runs.get("7").nodes.builder.ask.text, "Keep the old limit?", "a new question shows");
  assert.equal(callsOf("notify").length, 2, "and notifies");
  reset();
});

test("the answered question shows again once the status left blocked and the same question opens again", async () => {
  let word = "blocked";
  const r = await asking({ status: () => QUESTION });
  host.terminals = () => [{ address: "t5", name: "t5", state: "live", status: word, program: { shell: false } }];
  await r.observe(r.runs.get("7"));
  await r.act({ action: "answer", run: "7", node: "builder", option: 0 });
  word = "working";
  await r.observe(r.runs.get("7"));
  assert.equal(r.answered.size, 0, "the status left blocked");
  word = "blocked";
  await r.observe(r.runs.get("7"));
  assert.equal(r.runs.get("7").nodes.builder.ask.text, "Where should the 429 test go?");
  assert.equal(callsOf("notify").length, 2);
  reset();
});

/**
 * A runner with run 14 of the fixture direct-approval (the Planner wired direct to the Approval), done: the Planner and the Builder have Claude Code sessions and live
 * terminals t1 and t2, the Verifier (codex) t3. The fake hc ends a terminal on kill; `live` holds the live ones.
 */
async function doneRun() {
  const { parse } = await import("../mods/agent-flows/flow.js");
  const { newRun } = await import("../mods/agent-flows/run.js");
  const flow = parse(readFileSync(new URL("./fixtures/direct-approval.json", import.meta.url), "utf8")).flow;
  Object.assign(flow.nodes.find((n) => n.id === "planner"), { runtime: "claude", model: "claude-opus-5-6", effort: "high", permission: "" });
  flow.nodes.find((n) => n.id === "verifier").runtime = "opencode";
  const run = newRun({ id: "14", number: 14, flow, repo: "/r", text: "x", worktree: "/wt", branch: "b", space: "api", now: 0 });
  for (const [id, t] of [["planner", "t1"], ["builder", "t2"], ["verifier", "t3"]]) Object.assign(run.nodes[id], { state: "done", round: 1, terminal: t, session: `s-${id}` });
  for (const id of ["request", "ok", "ready"]) run.nodes[id].state = "done";
  run.status = "done";
  const live = new Map([["t1", { name: "t1", status: "idle" }], ["t2", { name: "t2", status: "done" }], ["t3", { name: "t3", status: "idle" }]]);
  host.terminals = () => [...live].map(([address, t]) => ({ address, ...t, state: "live", program: { shell: false } }));
  host.hc = async (args) => {
    if (args[0] === "kill") live.delete(args[1]);
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const r = fresh();
  r.save = async (x) => { r.runs.set(x.id, x); };
  r.runs.set("14", run);
  return { r, live };
}
/** The hc kill and hc rm calls, as "kill t1": the hc get between them waits for the terminal to finish. */
const hcVerbs = () => callsOf("hc").map((c) => c[0]).filter((a) => a[0] === "kill" || a[0] === "rm").map((a) => a.slice(0, 2).join(" "));

test("endAgents ends each Claude Code agent of a done run once, with hc kill then hc rm, and keeps its session", async () => {
  reset();
  const { r, live } = await doneRun();
  await r.endAgents();
  assert.deepEqual(hcVerbs(), ["kill t1", "rm t1", "kill t2", "rm t2"]);
  const run = r.runs.get("14");
  for (const id of ["planner", "builder"]) {
    assert.equal(typeof run.nodes[id].ended, "number");
    assert.equal(run.nodes[id].session, `s-${id}`);
  }
  assert.equal(run.nodes.verifier.ended, undefined, "the opencode agent keeps no session, so it keeps running");
  assert.deepEqual([...live.keys()], ["t3"]);
  await r.endAgents();
  assert.equal(hcVerbs().filter((v) => v.startsWith("kill")).length, 2, "a second pass kills nothing");
  reset();
});

test("endAgents leaves a terminal that an open chat shows, or that works, and ends it once the chat closes and it rests", async () => {
  reset();
  const { chatOpened, chatClosed } = await import("../mods/agent-flows/chat.js");
  const { r, live } = await doneRun();
  live.get("t2").status = "working";
  chatOpened("o1", "t1");
  await r.endAgents();
  assert.deepEqual(hcVerbs(), [], "t1 is in an open chat, t2 works for the person");
  chatClosed("o1");
  live.get("t2").status = "idle";
  await r.endAgents();
  assert.deepEqual(hcVerbs(), ["kill t1", "rm t1", "kill t2", "rm t2"]);
  reset();
});

test("endAgents ends a chat terminal af-<run>-<node> once its dialog is closed and it rests, and leaves the node unmarked", async () => {
  reset();
  const { chatOpened, chatClosed } = await import("../mods/agent-flows/chat.js");
  const { r, live } = await doneRun();
  live.delete("t1");
  live.delete("t2");
  live.set("t9", { name: "af-14-builder", status: "idle" });
  chatOpened("o2", "t9");
  await r.endAgents();
  assert.deepEqual(hcVerbs(), []);
  chatClosed("o2");
  await r.endAgents();
  assert.deepEqual(hcVerbs(), ["kill t9", "rm t9"]);
  assert.equal(r.runs.get("14").nodes.builder.ended, undefined);
  reset();
});

test("stop ends the run's agents, also one that works, and the toast says so", async () => {
  reset();
  const { r, live } = await doneRun();
  const run = r.runs.get("14");
  run.status = "running";
  Object.assign(run.nodes.builder, { state: "working" });
  live.get("t2").status = "working";
  run.nodes.planner.terminal = null;
  run.spaceId = "s1";
  host.spaces = () => [{ id: "s1", name: "api", tabs: [] }];
  await r.command("stop:14");
  assert.equal(r.runs.get("14").status, "stopped");
  assert.deepEqual(hcVerbs(), ["kill t2", "rm t2"]);
  assert.deepEqual(callsOf("notify").at(-1), [{ title: "Full feature #14 stopped. Its agents end; their chats open again from their sessions.", level: "info" }]);
  reset();
});

test("new work that starts a node's agent again ends its chat terminal first, so one session never runs twice", async () => {
  reset();
  const { r, live } = await doneRun();
  live.clear();
  live.set("t9", { name: "af-14-builder", status: "idle" });
  host.spaces = () => [{ id: "s1", name: "api", tabs: [] }];
  const run = Object.assign(r.runs.get("14"), { spaceId: "s1", status: "running" });
  Object.assign(run.nodes.builder, { state: "working", terminal: null, tab: null });
  host.readTextFile = async () => null;
  host.exec = async (bin, args = []) => ({ code: 0, stdout: bin.endsWith("find") ? "/home/me/.claude/projects/-wt/s-builder.jsonl\n" : "", stderr: "" });
  const out = (await r.dispatch(run, { type: "restart", node: "builder", text: "Read the brief." })).nodes.builder;
  assert.deepEqual(hcVerbs(), ["kill t9", "rm t9"]);
  assert.equal(out.session, "s-builder");
  const tab = callsOf("run").find((c) => c[0] === "tab.new");
  assert.ok(tab[1].argv.includes("--resume"));
  reset();
});

test("new work for an agent whose session file is gone starts a new session, not claude --resume, and the run keeps its id", async () => {
  reset();
  const { r } = await doneRun();
  host.spaces = () => [{ id: "s1", name: "api", tabs: [] }];
  host.exec = async () => ({ code: 0, stdout: "", stderr: "" });
  const run = Object.assign(r.runs.get("14"), { spaceId: "s1", status: "running" });
  Object.assign(run.nodes.builder, { state: "working", terminal: null, tab: null });
  const out = (await r.dispatch(run, { type: "restart", node: "builder", text: "Read the brief." })).nodes.builder;
  assert.notEqual(out.session, "s-builder");
  assert.match(out.session, /^[0-9a-f-]{36}$/);
  const argv = callsOf("run").find((c) => c[0] === "tab.new")[1].argv;
  assert.ok(!argv.includes("--resume"), "no --resume of a gone session");
  assert.deepEqual(argv.slice(argv.indexOf("--session-id"), argv.indexOf("--session-id") + 2), ["--session-id", out.session]);
  assert.equal(r.runs.get("14").nodes.builder.session, out.session);
  reset();
});

test("a node that worked when its run stopped starts again with a note after a continue at another node, not in needs", async () => {
  reset();
  const { REVIVE } = await import("../mods/agent-flows/run.js");
  const { r, live } = await doneRun();
  const run = r.runs.get("14");
  run.flow.nodes.find((d) => d.id === "verifier").runtime = "claude";
  Object.assign(run, { status: "running", spaceId: "s1" });
  Object.assign(run.nodes.verifier, { state: "working", seen: "working" });
  run.nodes.ready.state = "idle";
  live.get("t3").status = "working";
  host.spaces = () => [{ id: "s1", name: "api", tabs: [] }];
  const kill = host.hc;
  host.hc = async (args) => (args[0] === "get" ? { code: 3, stdout: "", stderr: "not_found" } : kill(args));
  await r.act({ action: "stop", run: "14" });
  assert.equal(r.runs.get("14").status, "stopped");
  assert.equal(typeof r.runs.get("14").nodes.verifier.ended, "number");
  assert.ok(!live.has("t3"), "stop ended the working Verifier");
  await r.act({ action: "continue", run: "14", node: "builder", text: "Resolve the conflict with main." });
  assert.equal(r.runs.get("14").status, "running");
  await r.checkEnded(r.runs.get("14"));
  await r.checkEnded(r.runs.get("14"));
  const v = r.runs.get("14").nodes.verifier;
  assert.notEqual(v.state, "needs", v.problem);
  assert.equal(v.state, "working");
  assert.equal(v.round, 2);
  const brief = callsOf("writeTextFile").map((c) => c[1]).find((t) => String(t).startsWith("# Verifier") && String(t).includes("round 2"));
  assert.ok(brief?.includes(REVIVE), "the Verifier's new round carries the note to carry on");
  reset();
});

/**
 * Run 14 of doneRun, with its run file, its worktree /wt on branch af/full-feature-14 of repo /r, and a fake git:
 * `dirty` is what git status prints. Each git call is in `git`, as its arguments joined by spaces.
 */
async function deleteRun({ status = "done", where = "worktree", dirty = "", ownSpace = false } = {}) {
  const { r, live } = await doneRun();
  const { fakeFiles } = await import("./support/fs.mjs");
  const run = r.runs.get("14");
  const folder = where === "folder";
  Object.assign(run, { status, where, repo: "/r", folder: "/r", worktree: folder ? "/r" : "/wt", branch: folder ? "fix-login" : "af/full-feature-14", canvas: "api", request: "request", spaceId: "s1", ...(ownSpace ? { ownSpace } : {}) });
  const initial = { "/data/agent-flows/runs/14.json": JSON.stringify(run), "/data/agent-flows/runs/9.json": "{}", "/r/.agent-flows/14/builder-1.json": "{}", "/data/agent-flows/requests/.keep": "", "/w/acme-api/.git/info/exclude": "" };
  if (!folder) initial["/wt/.agent-flows/14/builder-1.json"] = "{}";
  const { files, dirs } = fakeFiles(initial);
  const fs = host.exec;
  const git = [];
  host.exec = async (bin, args = [], opts = {}) => {
    if (bin !== "git") return fs(bin, args, opts);
    git.push(args.join(" "));
    if (args[0] === "status") return { code: 0, stdout: dirty, stderr: "" };
    if (args[0] === "worktree" && args[1] === "remove") {
      for (const d of [...dirs]) if (d === "/wt" || d.startsWith("/wt/")) dirs.delete(d);
      for (const f of [...files.keys()]) if (f.startsWith("/wt/")) files.delete(f);
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  host.spaces = () => [{ id: "s1", name: "api", tabs: [] }];
  return { r, live, run, files, git };
}

test("delete of an active run stops it, ends every terminal of it, removes its worktree, its branch and its run file", async () => {
  reset();
  const { r, live, files, git } = await deleteRun({ status: "running" });
  const run = r.runs.get("14");
  Object.assign(run.nodes.builder, { state: "working" });
  Object.assign(run.nodes.planner, { state: "needs", ask: { id: "q" } });
  live.get("t2").status = "working";
  live.set("t9", { name: "af-14-verifier", status: "idle" });
  r.watch.set("14:builder", {});
  r.answered.set("14:planner", {});
  r.looks.set("14:builder", "turn 1");
  r.gone.set("14:builder:t2", 1);
  await r.act({ action: "delete", run: "14" });
  assert.deepEqual(hcVerbs().filter((v) => v.startsWith("kill")).sort(), ["kill t1", "kill t2", "kill t3", "kill t9"], "a node that needs you, a working one, a codex agent and a chat terminal");
  assert.deepEqual(git, ["status --porcelain", "worktree remove /wt", "rev-parse --verify --quiet refs/heads/af/full-feature-14", "branch -D af/full-feature-14"]);
  assert.equal(r.runs.has("14"), false);
  assert.ok(!files.has("/data/agent-flows/runs/14.json"));
  assert.equal(r.watch.size + r.answered.size + r.gone.size + r.looks.size, 0);
  const list = JSON.parse(files.get("/data/agent-flows/deleted-runs.json"));
  assert.deepEqual(list.map(({ at, ...d }) => d), [{ id: "14", number: 14, canvas: "api", request: "request", name: "Full feature", text: "x", branch: "af/full-feature-14" }]);
  assert.equal(callsOf("run").filter((c) => c[0] === "space.close").length, 0, "the canvas's space stays");
  assert.ok(!callsOf("run").some((c) => c[0] === "push") && !git.some((g) => g.startsWith("push")), "no push");
  reset();
});

test("delete of a done run removes it, closes the space it made, and the next run never gets its number", async () => {
  reset();
  const { r, files, git } = await deleteRun({ ownSpace: true });
  await r.act({ action: "delete", run: "14" });
  assert.ok(git.includes("branch -D af/full-feature-14"));
  assert.deepEqual(callsOf("run").filter((c) => c[0] === "space.close"), [["space.close", { id: "s1", confirmed: true }]]);
  assert.ok(!files.has("/data/agent-flows/runs/14.json"));
  const prepared = [];
  r.workflow = async () => ({ name: "API", folder: "/w/acme-api", space: { name: "api" }, nodes: [{ id: "request", kind: "request" }], wires: [] });
  const before = host.exec;
  host.exec = async (bin, args = [], opts) => {
    if (bin !== "git") return before(bin, args, opts);
    prepared.push(args.join(" "));
    return { code: 0, stdout: args.includes("--show-toplevel") ? "/w/acme-api" : args.includes("--git-common-dir") ? "/w/acme-api/.git" : "", stderr: "" };
  };
  r.runs.clear();
  const ready = await r.prepare({ canvas: "api", text: "Fix the login redirect." });
  assert.equal(ready.number, 15, "14 is deleted, and 9 is the highest run file");
  assert.equal(ready.branch, "fix/login-redirect-15");
  reset();
});

test("delete of a folder run ends its terminals and removes its run file, with no git call, and its report folder stays", async () => {
  reset();
  const { r, files, git } = await deleteRun({ where: "folder", ownSpace: true });
  await r.act({ action: "delete", run: "14" });
  assert.deepEqual(git, []);
  assert.deepEqual(hcVerbs().filter((v) => v.startsWith("kill")).sort(), ["kill t1", "kill t2", "kill t3"]);
  assert.ok(files.has("/r/.agent-flows/14/builder-1.json"));
  assert.ok(!files.has("/data/agent-flows/runs/14.json"));
  assert.equal(callsOf("run").filter((c) => c[0] === "space.close").length, 0);
  assert.equal(JSON.parse(files.get("/data/agent-flows/deleted-runs.json"))[0].branch, "");
  reset();
});

test("delete of a run whose worktree has changes changes nothing, throws with the files and hands it to the pilot; force deletes it", async () => {
  reset();
  const dirty = Array.from({ length: 12 }, (_, i) => `${i % 2 ? "??" : " M"} src/f${i}.js`).join("\n");
  const { r, files, git } = await deleteRun({ status: "running", dirty });
  await assert.rejects(r.act({ action: "delete", run: "14" }), (e) => {
    assert.equal(e.message, "Run #14 is not deleted: its worktree /wt has uncommitted changes in src/f0.js, src/f1.js, src/f2.js, src/f3.js, src/f4.js, src/f5.js, src/f6.js, src/f7.js, src/f8.js, src/f9.js, and 2 more. A delete with force loses them.");
    return true;
  });
  assert.deepEqual(git, ["status --porcelain"]);
  assert.deepEqual(hcVerbs(), []);
  assert.equal(r.runs.get("14").status, "running");
  assert.ok(files.has("/data/agent-flows/runs/14.json"));
  assert.deepEqual(r.handoffs, [{ canvas: "api", from: "Agent Flows", text: r.handoffs[0].text }]);
  assert.match(r.handoffs[0].text, /^Run #14 is not deleted: its worktree \/wt has uncommitted changes/);
  await r.act({ action: "delete", run: "14", force: true });
  assert.ok(git.includes("worktree remove --force /wt"));
  assert.equal(r.runs.has("14"), false);
  reset();
});

test("worktreeState names a run's worktree and its changed files, and stops nothing, deletes nothing and tells no pilot", async () => {
  reset();
  const { worktreeState } = await import("../mods/agent-flows/runner.js");
  const { r, run, files, git } = await deleteRun({ status: "running", dirty: " M src/a.js\n?? src/b.js\n" });
  const before = [...files.keys()].sort();
  assert.deepEqual(await worktreeState(run), { tree: "/wt", there: true, changed: ["src/a.js", "src/b.js"] });
  assert.deepEqual(git, ["status --porcelain"]);
  assert.deepEqual(await worktreeState(run, { files: false }), { tree: "/wt", there: true, changed: [] });
  assert.deepEqual(await worktreeState({ ...run, worktree: "/gone" }), { tree: "/gone", there: false, changed: [] });
  assert.deepEqual(await worktreeState({ ...run, where: "folder" }), { tree: null, there: false, changed: [] });
  assert.deepEqual(git, ["status --porcelain"], "no git call for a folder run or a worktree that is gone");
  assert.deepEqual(hcVerbs(), []);
  assert.deepEqual(r.handoffs ?? [], []);
  assert.equal(r.runs.get("14").status, "running");
  assert.deepEqual([...files.keys()].sort(), before);
  reset();
});

test("a delete request file in requests/ deletes the run, and a git step that fails keeps the run file and shows the error", async () => {
  reset();
  const { r, files, git } = await deleteRun();
  const fs = host.exec;
  host.exec = async (bin, args = [], opts) => (bin === "git" && args[1] === "remove" ? { code: 128, stdout: "", stderr: "fatal: '/wt' is locked" } : fs(bin, args, opts));
  files.set("/data/agent-flows/requests/d.json", JSON.stringify({ action: "delete", run: "14" }));
  await r.takeRequests();
  assert.ok(files.has("/data/agent-flows/runs/14.json"));
  assert.match(r.problems.join("\n"), /d\.json: fatal: '\/wt' is locked/);
  host.exec = fs;
  files.set("/data/agent-flows/requests/e.json", JSON.stringify({ action: "delete", run: "14" }));
  await r.takeRequests();
  assert.ok(!files.has("/data/agent-flows/runs/14.json"));
  assert.ok(git.includes("branch -D af/full-feature-14"));
  reset();
});

test("the next run's number is above the deleted runs' numbers, for the Run dialog and for prepare", async () => {
  reset();
  const { r, files } = await deleteRun();
  r.runs.set("5", { ...r.runs.get("14"), id: "5", number: 5 });
  assert.equal(r.nextNumber(), 15);
  await r.act({ action: "delete", run: "14" });
  assert.equal(r.nextNumber(), 15, "the deleted run 14 still counts");
  assert.ok(files.has("/data/agent-flows/deleted-runs.json"));
  r.reserved.add(16);
  assert.equal(r.nextNumber(), 17);
  assert.equal(r.nextNumber([20]), 21);
  reset();
});

/**
 * Run 14 whose Planner's round 2 started a new tab "#14 Planner" with no terminal known yet, as a continue at an ended
 * agent leaves it. `panes` gives the panes of each look, then the last one.
 */
async function startingTab(panesByLook) {
  const { r, live } = await doneRun();
  const run = r.runs.get("14");
  Object.assign(run, { status: "running", spaceId: "s1" });
  Object.assign(run.nodes.planner, { state: "working", round: 2, tab: "#14 Planner", terminal: null });
  host.spaces = () => [{ id: "s1", name: "api", tabs: [{ id: "tab7", name: "#14 Planner" }] }];
  let looks = 0;
  host.panes = () => panesByLook[Math.min(looks++, panesByLook.length - 1)];
  live.set("t7", { name: "t7", status: "working" });
  let slept = 0;
  r.cx = { sleep: async () => { slept += 1; } };
  return { r, run, slept: () => slept };
}

test("a send to a tab whose agent still starts waits for its terminal, sends to it, and keeps it on the node", async () => {
  reset();
  const pane = { tab: "tab7", terminal: "t7", status: "working" };
  const { r, run, slept } = await startingTab([[], [{ tab: "tab7", terminal: null }], [pane]]);
  const out = await r.effect(run, { kind: "send", node: "planner", text: "Read and follow the brief in /wt/.agent-flows/14/planner-3.md." });
  assert.deepEqual(out, { type: "started", node: "planner", terminal: "t7" });
  assert.equal(slept(), 2, "two looks found no terminal");
  assert.deepEqual(callsOf("hc").map((c) => c[0]).filter((a) => a[0] === "send"), [["send", "t7", "Read and follow the brief in /wt/.agent-flows/14/planner-3.md."]]);
  reset();
});

test("a send to a tab with no terminal fails with the old error only after 10 seconds of looks", async () => {
  reset();
  const { r, run, slept } = await startingTab([[]]);
  await assert.rejects(r.effect(run, { kind: "send", node: "planner", text: "x" }), /its terminal is not found yet/);
  assert.equal(slept(), 40);
  assert.ok(!callsOf("hc").some((c) => c[0][0] === "send"));
  reset();
});

test("a send waits while the terminal in the tab is still a shell, and sends once the agent is in front", async () => {
  reset();
  const pane = { tab: "tab7", terminal: "t7", status: "idle" };
  const { r, run, slept } = await startingTab([[pane]]);
  let looks = 0;
  host.terminals = () => [{ address: "t7", name: "t7", state: "live", program: { shell: looks++ < 3 } }];
  const out = await r.effect(run, { kind: "send", node: "planner", text: "x" });
  assert.equal(out.terminal, "t7");
  assert.equal(slept(), 3);
  reset();
});

test("the runner reads the report of an open round while the last round failed, and the Approval gets its plan", async () => {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  const { r, live } = await doneRun();
  const run = r.runs.get("14");
  Object.assign(run, { status: "needs", spaceId: "s1" });
  Object.assign(run.nodes.planner, { state: "failed", round: 3, open: [2], tab: "#14 Planner", terminal: "t1", problem: "Planner: its terminal is not found yet" });
  run.nodes.ok.state = "idle";
  for (const id of ["builder", "verifier", "ready"]) Object.assign(run.nodes[id], { state: "idle", round: 0 });
  host.spaces = () => [{ id: "s1", name: "api", tabs: [] }];
  live.get("t1").status = "working";
  fakeFiles({ "/wt/.agent-flows/14/planner-2.json": JSON.stringify({ plan: ".plans/quota-gaps.md" }) });
  await r.observe(run);
  assert.equal(r.runs.get("14").nodes.planner.state, "failed", "no read while round 2's agent works");
  live.get("t1").status = "idle";
  await r.observe(r.runs.get("14"));
  const after = r.runs.get("14");
  assert.equal(after.nodes.planner.state, "done");
  assert.equal(after.nodes.ok.state, "waiting");
  assert.equal(after.nodes.ok.held.value, ".plans/quota-gaps.md");
  reset();
});

test("the runner reads an open round's report also for a node with no terminal, and reads none for a failed node with no open round", async () => {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  const { r } = await doneRun();
  const run = r.runs.get("14");
  Object.assign(run, { status: "needs", spaceId: "s1" });
  Object.assign(run.nodes.planner, { state: "failed", round: 3, open: [], tab: null, terminal: null, problem: "Planner: its terminal is not found yet" });
  run.nodes.ok.state = "idle";
  host.spaces = () => [{ id: "s1", name: "api", tabs: [] }];
  fakeFiles({ "/wt/.agent-flows/14/planner-2.json": JSON.stringify({ plan: ".plans/quota-gaps.md" }) });
  await r.observe(run);
  assert.equal(r.runs.get("14").nodes.planner.state, "failed");
  r.runs.get("14").nodes.planner.open = [2];
  await r.observe(r.runs.get("14"));
  assert.equal(r.runs.get("14").nodes.ok.state, "waiting");
  reset();
});

test("a late report with a missing wire is skipped with no save, and a later open round's good report is used", async () => {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  const { r, live } = await doneRun();
  const run = r.runs.get("14");
  Object.assign(run, { status: "needs", spaceId: "s1" });
  Object.assign(run.nodes.planner, { state: "failed", round: 4, open: [2, 3], tab: "#14 Planner", terminal: "t1", seen: "idle", problem: "Planner: its terminal is not found yet" });
  run.nodes.ok.state = "idle";
  for (const id of ["builder", "verifier", "ready"]) Object.assign(run.nodes[id], { state: "idle", round: 0 });
  host.spaces = () => [{ id: "s1", name: "api", tabs: [] }];
  live.get("t1").status = "idle";
  const { files } = fakeFiles({ "/wt/.agent-flows/14/planner-2.json": JSON.stringify({ note: "no plan wire" }) });
  let saves = 0;
  const save = r.save;
  r.save = async (x) => { saves += 1; return save(x); };
  await r.observe(r.runs.get("14"));
  saves = 0;
  await r.observe(r.runs.get("14"));
  await r.observe(r.runs.get("14"));
  assert.equal(saves, 0, "the report that does not fit saves nothing");
  assert.equal(r.runs.get("14").nodes.planner.state, "failed");
  files.set("/wt/.agent-flows/14/planner-3.json", JSON.stringify({ plan: ".plans/quota-gaps.md" }));
  await r.observe(r.runs.get("14"));
  const after = r.runs.get("14");
  assert.equal(after.nodes.planner.state, "done");
  assert.equal(after.nodes.ok.held.value, ".plans/quota-gaps.md");
  assert.ok(after.log.some((l) => l.text === "Planner used its round 3 report; round 4 failed"));
  reset();
});

test("the runner keeps its newest 50 problems", () => {
  reset();
  const r = fresh();
  for (let i = 1; i <= 120; i += 1) r.failed(`r${i}.json`, new Error("bad"));
  assert.equal(PROBLEMS_KEPT, 50);
  assert.equal(r.problems.length, 50);
  assert.equal(r.problems[0], "r71.json: bad");
  assert.equal(r.problems.at(-1), "r120.json: bad");
  reset();
});

/** Run 14 of doneRun, running, with its Builder ("My Builder") working in the state the node is given. */
async function workingBuilder(node) {
  const { r, live } = await doneRun();
  const run = r.runs.get("14");
  run.flow.nodes.find((d) => d.id === "builder").title = "My Builder";
  Object.assign(run, { status: "running", spaceId: "s1" });
  Object.assign(run.nodes.builder, { state: "working", round: 2, seen: null }, node);
  run.nodes.verifier.state = "idle";
  run.nodes.ready.state = "idle";
  return { r, live };
}

test("a working node with no terminal and no tab, as run 78's after a restart, needs you after 2 ticks", async () => {
  reset();
  const { r } = await workingBuilder({ terminal: null, tab: null });
  host.spaces = () => [{ id: "s1", name: "api", tabs: [{ id: "tab-1", name: "#14 Planner" }] }];
  await r.checkEnded(r.runs.get("14"));
  assert.equal(r.runs.get("14").nodes.builder.state, "working", "one tick is not enough");
  await r.checkEnded(r.runs.get("14"));
  const b = r.runs.get("14").nodes.builder;
  assert.equal(b.state, "needs");
  assert.match(b.problem, /Continue the run at My Builder to start it again/);
  assert.equal(r.runs.get("14").status, "needs");
  reset();
});

test("a working node whose tab is still opening, or whose space is not listed, stays working", async () => {
  reset();
  const { r } = await workingBuilder({ terminal: null, tab: "#14 Builder" });
  let tabs = [{ id: "tab-2", name: "#14 Builder" }];
  host.spaces = () => [{ id: "s1", name: "api", tabs }];
  for (let i = 0; i < 3; i += 1) await r.checkEnded(r.runs.get("14"));
  assert.equal(r.runs.get("14").nodes.builder.state, "working", "the tab is listed");
  host.spaces = () => [];
  for (let i = 0; i < 3; i += 1) await r.checkEnded(r.runs.get("14"));
  assert.equal(r.runs.get("14").nodes.builder.state, "working", "no space is listed yet");
  tabs = [];
  host.spaces = () => [{ id: "s1", name: "api", tabs }];
  await r.checkEnded(r.runs.get("14"));
  await r.checkEnded(r.runs.get("14"));
  assert.equal(r.runs.get("14").nodes.builder.state, "needs", "the space lists no such tab");
  reset();
});

test("a node whose address now names a terminal made after the node took it loses the address and needs you", async () => {
  reset();
  const { r } = await workingBuilder({ terminal: "t2", bound: 1000 });
  let made = 500;
  host.hc = async (args) => (args[0] === "get" ? { code: 0, stdout: JSON.stringify({ address: args[2], created_ms: made, state: "live" }), stderr: "" } : { code: 0, stdout: "", stderr: "" });
  await r.checkEnded(r.runs.get("14"));
  assert.equal(r.runs.get("14").nodes.builder.state, "working", "its own terminal, made before it took the address");
  const gets = () => callsOf("hc").filter((c) => c[0][0] === "get").length;
  const before = gets();
  made = 5000;
  await r.checkEnded(r.runs.get("14"));
  assert.equal(gets(), before, "no second hc get within a minute");
  r.born.clear();
  await r.checkEnded(r.runs.get("14"));
  const b = r.runs.get("14").nodes.builder;
  assert.equal(b.state, "needs");
  assert.equal(b.terminal, null, "no send, status or end reaches the other terminal");
  assert.equal(b.bound, undefined);
  assert.match(b.problem, /Continue the run at My Builder/);
  reset();
});

test("a node keeps when it took its terminal address, and forgets it with the address", async () => {
  const { apply } = await import("../mods/agent-flows/run.js");
  const { r } = await workingBuilder({ terminal: null, tab: "#14 Builder" });
  let run = apply(r.runs.get("14"), { type: "started", node: "builder", terminal: "t9" }, 4242).run;
  assert.equal(run.nodes.builder.bound, 4242);
  run = apply(run, { type: "started", node: "builder", terminal: "t9" }, 9999).run;
  assert.equal(run.nodes.builder.bound, 4242, "the same address keeps its time");
  run = apply(run, { type: "started", node: "builder", terminal: null }, 9999).run;
  assert.equal(run.nodes.builder.bound, undefined);
  reset();
});

/**
 * A runner whose ps answers in turn from `reads` (the last one again after), with terminal t2 at pid 600 of the fixture,
 * and hc kill and hc rm that end nothing. The kill calls are in `kills`, as "-TERM 603 610".
 */
async function treeEnd(reads) {
  reset();
  const { forgetProcs } = await import("../mods/agent-flows/procs.js");
  forgetProcs();
  const base = readFileSync(new URL("./fixtures/procs/ps.txt", import.meta.url), "utf8");
  const texts = reads.map((f) => f(base));
  let n = 0;
  const kills = [];
  host.exec = async (bin, args) => {
    if (bin === "/bin/ps") return { code: 0, stdout: texts[Math.min(n++, texts.length - 1)], stderr: "" };
    if (bin === "/bin/kill") kills.push(args.join(" "));
    return { code: 0, stdout: "", stderr: "" };
  };
  host.hc = async (args) => (args[0] === "get" ? { code: 0, stdout: JSON.stringify({ address: "t2", pid: 600, state: "finished" }), stderr: "" } : { code: 0, stdout: "", stderr: "" });
  const r = fresh();
  r.cx = { sleep: async () => {} };
  await r.endTerminal("t2");
  return { kills, reads: n };
}
const without = (...pids) => (text) => text.split("\n").filter((l) => !pids.some((p) => l.startsWith(`${String(p).padStart(5)} `))).join("\n");

test("ending a terminal ends what is left of its tree after hc rm: SIGTERM, then SIGKILL to what stays", async () => {
  const keep = (t) => t;
  const { kills } = await treeEnd([keep, without(600, 601, 602), without(600, 601, 602)]);
  assert.deepEqual(kills, ["-TERM 603 610", "-KILL 603 610"]);
  const quiet = await treeEnd([keep, without(600, 601, 602), without(600, 601, 602, 603, 610)]);
  assert.deepEqual(quiet.kills, ["-TERM 603 610"], "no SIGKILL once they are gone");
  const none = await treeEnd([keep, without(600, 601, 602, 603, 610)]);
  assert.deepEqual(none.kills, [], "hc kill ended the whole tree");
  reset();
});

test("ending a terminal never ends a pid that a new process took, or a pid outside the terminal's tree", async () => {
  const keep = (t) => t;
  const reused = (t) => without(600, 601, 602)(t).replace("  603   602   602   501 ttys010 4194304 Mon Dec 21 10:05:01 2026", "  603     1   603   501 ??      4194304 Mon Dec 21 10:09:00 2026");
  const { kills } = await treeEnd([keep, reused, reused]);
  assert.deepEqual(kills, ["-TERM 610", "-KILL 610"], "603 started again as another process");
  const renamed = (t) => without(600, 601, 602)(t).replace("node /tmp/wt-14/node_modules/vue-tsc/bin/vue-tsc.js --noEmit --incremental", "vim notes.md");
  assert.deepEqual((await treeEnd([keep, renamed, renamed])).kills, ["-TERM 610", "-KILL 610"], "603 runs another command");
  const all = (await treeEnd([keep, keep, keep])).kills.join(" ").split(" ").filter((x) => /^\d+$/.test(x));
  for (const pid of ["1", "500", "615", "700", "701", "800", "801", "810", "820", "830", "840", "850", "860"]) assert.ok(!all.includes(pid), `pid ${pid} is not in t2's tree`);
  reset();
});

/** A runner with run 14 (worktree /tmp/wt-14, its Builder on t2 at pid 600 of the fixture ps), in `status` and `where`. */
async function endRun(status, where = "worktree") {
  reset();
  const { forgetProcs } = await import("../mods/agent-flows/procs.js");
  forgetProcs();
  const ps = readFileSync(new URL("./fixtures/procs/ps.txt", import.meta.url), "utf8");
  const lsof = readFileSync(new URL("./fixtures/procs/lsof.txt", import.meta.url), "utf8");
  const kills = [];
  host.exec = async (bin, args) => {
    if (bin === "/bin/kill") kills.push(args.join(" "));
    return { code: 0, stdout: bin === "/bin/ps" ? ps : bin === "/usr/bin/id" ? "501\n" : bin === "/usr/sbin/lsof" ? lsof : "", stderr: "" };
  };
  const { r } = await workingBuilder({ state: "done", terminal: "t2" });
  let state = "live";
  host.hc = async (args) => {
    if (args[0] === "kill") state = "finished";
    return { code: 0, stdout: args[0] === "get" ? JSON.stringify({ address: "t2", pid: 600, state: "finished" }) : "", stderr: "" };
  };
  host.terminals = () => [{ address: "t2", name: "#14 Builder", state }];
  Object.assign(r.runs.get("14"), { status, where, worktree: where === "folder" ? "/w/acme-web" : "/tmp/wt-14" });
  r.cx = { sleep: async () => {} };
  return { r, kills };
}

test("End processes ends a done run's terminals with their trees, and its orphans in its worktree", async () => {
  const { r, kills } = await endRun("done");
  assert.equal(await r.endProcesses("14"), 2);
  assert.deepEqual(callsOf("hc").map((c) => c[0]).filter((a) => a[0] === "kill" || a[0] === "rm").map((a) => a.join(" ")), ["kill t2", "rm t2"]);
  assert.deepEqual(kills, ["-TERM 600 601 602 603 610", "-KILL 600 601 602 603 610", "-TERM 800 801", "-KILL 800 801"], "the fixture's processes never end, so each gets SIGKILL");
  assert.equal(typeof r.runs.get("14").nodes.builder.ended, "number");
  reset();
});

test("End processes refuses a run that works, and ends no orphan of a run in the canvas folder", async () => {
  const running = await endRun("running");
  await assert.rejects(running.r.endProcesses("14"), /Run #14 works: its processes end once it is done or stopped/);
  assert.deepEqual(running.kills, []);
  const folder = await endRun("stopped", "folder");
  assert.equal(await folder.r.endProcesses("14"), 0);
  assert.ok(!folder.kills.some((k) => /\b80[01]\b/.test(k)), "no orphan of a folder run");
  assert.ok(!callsOf("exec").some((c) => c[0] === "/usr/sbin/lsof"), "no lsof for a folder run");
  reset();
});

test("switch action moves a rate-limited Claude node to Antigravity with a local handoff file, and also switches Antigravity back to Claude via hc read", async () => {
  reset();
  const { r } = await workingBuilder({ state: "needs", terminal: "t2", session: "s-2" });
  const run = r.runs.get("14");
  run.status = "needs";
  run.base = "origin/develop";
  run.nodes.builder.agent = { kind: "limit", resets: "5pm", waits: false, text: "You've hit your 5-hour limit" };
  run.nodes.builder.problem = "You've hit your 5-hour limit";
  run.nodes.planner.outputs.plan = ".plans/limits.md";
  run.nodes.builder.inputs.w3 = { name: "plan", type: "plan", value: ".plans/limits.md", from: "ok", round: 1 };
  const live = new Map([["t2", { address: "t2", name: "#14 Builder", state: "live", status: "error", program: { shell: false } }]]);
  host.terminals = () => [...live.values()];
  host.spaces = () => [{ id: "sp1", name: "api", folder: "/r", tabs: [] }];
  host.knownAgents = async () => [
    { key: "claude", run: ["claude"], installed: true },
    { key: "antigravity", run: ["agy"], installed: true },
  ];
  const writes = new Map();
  host.writeTextFile = async (p, text) => { writes.set(p, text); };
  host.exec = async (bin, args) => {
    if (bin === "/bin/test" && args[0] === "-d") return { code: 0, stdout: "", stderr: "" };
    if (bin === "/usr/bin/find" && args.includes("s-2.jsonl")) return { code: 0, stdout: "/home/.claude/projects/-wt/s-2.jsonl\n", stderr: "" };
    if (bin === "/bin/sh" && String(args[1]).includes("AF")) {
      const line = JSON.stringify({ type: "assistant", message: { role: "assistant", content: "Implemented step 1 and ran tests." } }) + "\n";
      return { code: 0, stdout: `\u0001AF ${line.length}\n${line}`, stderr: "" };
    }
    if (bin === "git" && args[0] === "log") return { code: 0, stdout: "deadbee Add burst limiter", stderr: "" };
    if (bin === "git" && args[0] === "status") return { code: 0, stdout: " M src/limits.ts", stderr: "" };
    if (bin === "git" && args[0] === "diff") return { code: 0, stdout: " src/limits.ts | 10 +++++", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  host.hc = async (args) => {
    if (args[0] === "kill") live.delete(args[1]);
    if (args[0] === "read") return { code: 0, stdout: "\x1b[32mAntigravity finished step 2.\x1b[0m\nEdited src/docs.md", stderr: "" };
    return { code: 0, stdout: "{}", stderr: "" };
  };
  r.cx = { sleep: async () => {} };

  await r.act({ action: "switch", run: "14", node: "builder", runtime: "antigravity", model: "gemini-4-neon", effort: "high", permission: "auto" });
  assert.ok(!live.has("t2"), "old Claude terminal ended");
  const handoff3 = writes.get("/wt/.agent-flows/14/builder-handoff-3.md");
  assert.ok(handoff3, "handoff file written");
  assert.match(handoff3, /Switched from Claude Code .* to Antigravity \(gemini-4-neon, high\)\. Reason: previous agent stopped on a usage limit\./);
  assert.match(handoff3, /deadbee Add burst limiter/);
  assert.match(handoff3, /Implemented step 1 and ran tests\./);
  const startAgy = callsOf("run").filter((c) => c[0] === "tab.new").at(-1)[1];
  assert.deepEqual(agentOf(startAgy.argv), ["agy", "--model", "gemini-4-neon", "--effort", "high", "--mode", "auto", "-i"]);

  // Now switch back from Antigravity to Claude Code: captures terminal scrollback via hc read.
  const updated = r.runs.get("14");
  updated.nodes.builder.terminal = "t9";
  delete updated.nodes.builder.start;
  live.set("t9", { address: "t9", name: "#14 Builder", state: "live", status: "working", program: { shell: false } });
  await r.act({ action: "switch", run: "14", node: "builder", runtime: "claude", model: "opus", effort: "high", permission: "" });
  assert.ok(!live.has("t9"), "old Antigravity terminal ended");
  const handoff4 = writes.get("/wt/.agent-flows/14/builder-handoff-4.md");
  assert.ok(handoff4, "handoff file written for Antigravity to Claude switch");
  assert.match(handoff4, /Switched from Antigravity \(gemini-4-neon, high\) to Claude Code \(opus, high\)/);
  assert.match(handoff4, /Antigravity finished step 2\./);
  const startClaude = callsOf("run").filter((c) => c[0] === "tab.new").at(-1)[1];
  assert.equal(agentOf(startClaude.argv)[0], "claude");
  assert.ok(startClaude.argv.includes("opus"));
  reset();
});

test("cleanupDone releases done runs after 15 min (capturing Antigravity sessions, ending terminals, closing ownSpace) and leaves stopped or recent done runs alone", async () => {
  reset();
  const { r, live } = await doneRun();
  const T = Date.now();
  const oldDone = r.runs.get("14");
  oldDone.flow.nodes.find((d) => d.id === "builder").runtime = "antigravity";
  oldDone.nodes.builder.session = null;
  oldDone.nodes.builder.round = 1;
  oldDone.doneAt = T - 20 * 60 * 1000;
  oldDone.activeAt = T - 20 * 60 * 1000;
  oldDone.ownSpace = true;
  oldDone.spaceId = "sp-14";

  // Recent done run (< 15 min) and old stopped run must NOT be released.
  const recentDone = JSON.parse(JSON.stringify(oldDone));
  recentDone.id = "15";
  recentDone.number = 15;
  recentDone.doneAt = T - 5 * 60 * 1000;
  recentDone.activeAt = T - 5 * 60 * 1000;
  recentDone.nodes.builder.terminal = "t15";
  live.set("t15", { address: "t15", name: "#15 Builder", state: "live", status: "done" });

  const oldStopped = JSON.parse(JSON.stringify(oldDone));
  oldStopped.id = "16";
  oldStopped.number = 16;
  oldStopped.status = "stopped";
  oldStopped.updated = T - 5 * 24 * 60 * 60 * 1000;
  oldStopped.activeAt = T - 5 * 24 * 60 * 60 * 1000;
  oldStopped.nodes.builder.terminal = "t16";
  live.set("t16", { address: "t16", name: "#16 Builder", state: "live", status: "done" });

  r.runs.set("15", recentDone);
  r.runs.set("16", oldStopped);
  r.cx = { sleep: async () => {} };
  host.spaces = () => [{ id: "sp-14", name: "api", tabs: [] }];
  host.exec = async (bin, args) => {
    if (bin === "/bin/sh" && String(args[1] ?? "").includes("head -n 1") && String(args[4] ?? "").includes("builder-1.md")) {
      return { code: 0, stdout: "/u/.gemini/antigravity-cli/brain/agy-conv-14/.system_generated/logs/transcript.jsonl\n", stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };

  const count = await r.cleanupDone(null, { now: T, limit: 10 });
  assert.equal(count, 1, "only the 20-minute-old done run is released");
  const after14 = r.runs.get("14");
  assert.ok(after14.releasedAt, "run #14 marked released");
  assert.equal(after14.nodes.builder.session, "agy-conv-14", "Antigravity session ID captured before killing terminal");
  assert.equal(after14.nodes.planner.session, "s-planner", "Claude session ID kept");
  assert.ok(!live.has("t1") && !live.has("t2") && !live.has("t3"), "all terminals of run #14 ended");
  assert.ok(callsOf("run").some((c) => c[0] === "space.close" && c[1]?.id === "sp-14"), "temporary ownSpace closed");
  assert.equal(r.runs.get("15").releasedAt, undefined, "recent done run stays warm");
  assert.ok(live.has("t15"));
  assert.equal(r.runs.get("16").releasedAt, undefined, "stopped run is not auto-released");
  assert.ok(live.has("t16"));

  // Reopening run #14 clears releasedAt and bumps activeAt.
  host.spaces = () => [{ id: "sp-14-new", name: after14.space, tabs: [] }];
  await r.reopen(after14);
  const reopened = r.runs.get("14");
  assert.equal(reopened.releasedAt, undefined);
  assert.equal(reopened.nodes.builder.session, "agy-conv-14");
  reset();
});

test("cleanupDone expires clean done runs after 3 days and spares dirty worktrees and stopped runs", async () => {
  reset();
  const { r } = await doneRun();
  const T = Date.now();
  const fourDaysAgo = T - 4 * 24 * 60 * 60 * 1000;

  const clean = r.runs.get("14");
  Object.assign(clean, { worktree: "/wt/clean-14", repo: "/repo", branch: "af/clean-14", where: "worktree", doneAt: fourDaysAgo, activeAt: fourDaysAgo, releasedAt: fourDaysAgo + 900000 });

  const dirty = JSON.parse(JSON.stringify(clean));
  Object.assign(dirty, { id: "15", number: 15, worktree: "/wt/dirty-15", branch: "af/dirty-15" });

  const stopped = JSON.parse(JSON.stringify(clean));
  Object.assign(stopped, { id: "16", number: 16, status: "stopped", worktree: "/wt/stopped-16", branch: "af/stopped-16" });

  r.runs.set("15", dirty);
  r.runs.set("16", stopped);
  r.cx = { sleep: async () => {} };
  const deleted = [];
  r.deleteRun = async (run, force) => {
    assert.equal(force, false, "auto-expiry never force-deletes");
    if (run.id === "15") throw new Error("Run #15 is not deleted: its worktree /wt/dirty-15 has uncommitted changes in src/a.js.");
    deleted.push(run.id);
    r.runs.delete(run.id);
  };

  await r.cleanupDone(null, { now: T, limit: 10 });
  assert.deepEqual(deleted, ["14"], "only clean expired done run #14 deleted");
  assert.equal(r.runs.has("14"), false);
  assert.equal(r.runs.has("15"), true, "dirty done run kept intact");
  assert.ok(r.runs.get("15").expireBlockedAt, "dirty run flagged so it is not retried every sweep");
  assert.equal(r.runs.has("16"), true, "stopped run never auto-expired");
  reset();
});

test("switch and 15-minute release work end to end for Codex nodes with rollout session capture", async () => {
  reset();
  const { r, live } = await doneRun();
  const T = Date.now();
  const run = r.runs.get("14");
  run.status = "running";
  run.nodes.builder.state = "working";
  run.nodes.builder.round = 1;
  run.nodes.builder.terminal = "t2";
  run.nodes.builder.session = null;
  run.flow.nodes.find((d) => d.id === "builder").runtime = "codex";
  const writes = new Map();
  const { fakeFiles } = await import("./support/fs.mjs");
  const { files } = fakeFiles({});
  const origWrite = host.exec;
  r.cx = { sleep: async () => {} };
  host.exec = async (bin, args) => {
    if (bin === "/bin/sh" && String(args[1] ?? "").includes("head -n 30")) {
      return { code: 0, stdout: "/u/.codex/sessions/2026/12/22/rollout-2026-12-22T12-30-00-019a1234-5678-7abc-def0-1234567890ab.jsonl\n", stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  run.status = "done";
  run.nodes.builder.state = "done";
  run.doneAt = T - 20 * 60 * 1000;
  run.activeAt = T - 20 * 60 * 1000;
  await r.cleanupDone(null, { now: T, limit: 10 });
  const after = r.runs.get("14");
  assert.ok(after.releasedAt);
  assert.equal(after.nodes.builder.session, "019a1234-5678-7abc-def0-1234567890ab", "Codex rollout session ID captured before release");
  assert.ok(!live.has("t2"));
  assert.ok(files && writes && origWrite !== undefined);
  reset();
});

test("hand-offs persist in handoffs.json with {canvas, text, from} shape, recover across Runner.load(), and clear on completion or retry exhaustion", async () => {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  const { files } = fakeFiles({ "/data/agent-flows/runs/.keep": "", "/data/agent-flows/requests/.keep": "" });
  const r1 = fresh();
  await r1.act({ action: "pilot", canvas: "api", text: "Fix billing timeout", from: "run 4 Builder" });
  assert.deepEqual(r1.handoffs, [{ canvas: "api", text: "Fix billing timeout", from: "run 4 Builder" }]);
  assert.deepEqual(JSON.parse(files.get("/data/agent-flows/handoffs.json")), [{ canvas: "api", text: "Fix billing timeout", from: "run 4 Builder" }]);

  // Simulate one failed attempt before a mod reload
  r1.onPilot = async () => { throw new Error("temporary failure"); };
  await r1.passHandoffs();
  assert.deepEqual(r1.handoffs, [{ canvas: "api", text: "Fix billing timeout", from: "run 4 Builder" }]);
  assert.deepEqual(JSON.parse(files.get("/data/agent-flows/handoffs.json")), [{ canvas: "api", text: "Fix billing timeout", from: "run 4 Builder", tries: 1 }]);

  // Reload into a new Runner instance: restores the entry and retry count cleanly
  const r2 = fresh();
  await r2.load();
  assert.deepEqual(r2.handoffs, [{ canvas: "api", text: "Fix billing timeout", from: "run 4 Builder" }]);
  const got = [];
  r2.onPilot = async (h) => { got.push({ ...h }); return true; };
  await r2.passHandoffs();
  assert.deepEqual(got, [{ canvas: "api", text: "Fix billing timeout", from: "run 4 Builder" }]);
  assert.equal(r2.handoffs.length, 0);
  assert.deepEqual(JSON.parse(files.get("/data/agent-flows/handoffs.json")), []);

  // Retry exhaustion clears handoffs.json and posts an error toast
  await r2.act({ action: "pilot", canvas: "web", text: "Broken target", from: "run 5" });
  r2.onPilot = async () => { throw new Error("no canvas"); };
  for (let i = 0; i < 3; i += 1) await r2.passHandoffs();
  assert.equal(r2.handoffs.length, 0);
  assert.deepEqual(JSON.parse(files.get("/data/agent-flows/handoffs.json")), []);
  assert.ok(callsOf("notify").some(([n]) => n.level === "error" && /hand-off to web failed: no canvas/.test(n.title)));
  reset();
});

test("slow hand-off delivery runs outside TICK_LIMIT_MS, serializes per canvas without duplicating, and does not block other canvases", async () => {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  const { files } = fakeFiles({ "/data/agent-flows/runs/.keep": "", "/data/agent-flows/requests/.keep": "" });
  const r = fresh();
  r.tickLimit = 40;
  let releaseApi1;
  const api1Hold = new Promise((ok) => { releaseApi1 = ok; });
  const started = [];
  r.onPilot = async (h) => {
    started.push(`${h.canvas}:${h.text}`);
    if (h.canvas === "api" && h.text === "first") await api1Hold;
    return true;
  };
  await r.act({ action: "pilot", canvas: "api", text: "first", from: "run 1" });
  await r.act({ action: "pilot", canvas: "api", text: "second", from: "run 2" });
  await r.act({ action: "pilot", canvas: "web", text: "parallel", from: "run 3" });

  // First tick launches api:first and web:parallel without waiting for api:first to settle
  await r.tick();
  assert.deepEqual(started, ["api:first", "web:parallel"]);
  assert.equal(r.problems.length, 0, "slow pilot start did not trip TICK_LIMIT_MS");
  assert.ok(r.handoffActive.has("api"), "api delivery is tracked in-flight");

  // Second tick while api:first is still in flight does not duplicate api:first or start api:second yet
  await r.tick();
  assert.deepEqual(started, ["api:first", "web:parallel"]);

  // Release api:first; next tick delivers api:second and clears handoffs.json
  releaseApi1();
  await r.handoffActive.get("api");
  assert.equal(r.handoffActive.has("api"), false);
  await r.tick();
  await r.handoffActive.get("api");
  assert.deepEqual(started, ["api:first", "web:parallel", "api:second"]);
  assert.equal(r.handoffs.length, 0);
  assert.deepEqual(JSON.parse(files.get("/data/agent-flows/handoffs.json")), []);
  reset();
});

const PROMPTS = JSON.parse(readFileSync(new URL("./fixtures/ask-screens/prompts.json", import.meta.url), "utf8"));

/**
 * A run whose Builder is Codex or Antigravity, by the name of the fixture that its terminal shows. `show(name, word)`
 * changes the screen, with Herdr's status word when it is not the fixture's; "" is a screen with no prompt. Time moves
 * only with `wait` and the runner's sleep. `pass` is one observe.
 */
async function promptWorld(first) {
  let name = first, word, turn = 1, dead = false;
  const got = () => PROMPTS[name] ?? { status: { state: word ?? "working" }, records: null };
  const w = await asking({ status: () => null });
  const r = w, real = Date.now;
  let now = real();
  Date.now = () => now;
  const def = r.runs.get("7").flow.nodes.find((d) => d.id === "builder");
  def.runtime = first.startsWith("agy") ? "antigravity" : "codex";
  delete r.runs.get("7").nodes.builder.wake;
  r.agentOf = async () => null;
  r.cx = { sleep: async (ms) => { if (ms >= 5000) return new Promise(() => {}); now += ms; await new Promise((ok) => setImmediate(ok)); } };
  let next = null;
  host.terminals = () => [{ address: "t5", name: "t5", state: "live", status: word === undefined ? got().status?.state ?? null : word, turn, program: { shell: false } }];
  host.hc = async (args) => {
    if (args[0] === "get") return dead ? { code: 1, stdout: "", stderr: "no answer" } : { code: 0, stdout: JSON.stringify({ address: "t5", state: "live", ...got() }), stderr: "" };
    if (args[0] === "read") return { code: 0, stdout: PROMPTS[name] ? askFx(name) : "", stderr: "" };
    if (args[0] === "keys") { if (next !== null) { [name, word] = next; next = null; } return { code: 0, stdout: "{}", stderr: "" }; }
    return { code: 1, stdout: "", stderr: "not found" };
  };
  const count = (what) => callsOf("hc").filter((c) => c[0][0] === what).length;
  return {
    r, count,
    show: (n, x) => { name = n; word = x; },
    afterKey: (n, x) => { next = [n, x]; },
    answer: (option, ask) => r.act({ action: "answer", run: "7", node: "builder", option, ...(ask ? { ask } : {}) }),
    pass: async (ms = 3000) => { now += ms; await r.observe(r.runs.get("7")); },
    wait: (ms) => { now += ms; }, turn: (n) => { turn = n; }, dead: (x) => { dead = x; },
    settle: async () => { for (let i = 0; i < 200; i += 1) await new Promise((ok) => setImmediate(ok)); },
    node: () => r.runs.get("7").nodes.builder,
    keys: () => callsOf("hc").filter((c) => c[0][0] === "keys").map((c) => c[0].slice(1)),
    notes: () => callsOf("notify").map((c) => c[0].title),
    done: () => { Date.now = real; reset(); },
  };
}

test("each recorded prompt of Codex and Antigravity shows on the card, and a click sends its keys once, in order", async () => {
  for (const [name, option, keys] of [
    ["codex-trust-down", 0, ["up", "enter"]], ["codex-hooks", 2, ["down", "down", "enter"]], ["codex-one", 1, ["2"]], ["codex-command", 0, ["1"]], ["codex-patch", 2, ["3"]],
    ["codex-mcp", 0, ["1"]], ["codex-plan", 0, ["1"]], ["codex-parts-unanswered", 1, ["down", "enter"]],
    ["agy-trust", 1, ["down", "enter"]], ["agy-one", 2, ["3"]], ["agy-command", 3, ["4"]], ["agy-edit", 0, ["1"]], ["agy-multi-picked", 3, ["enter"]],
  ]) {
    const w = await promptWorld(name);
    try {
      await w.pass();
      assert.deepEqual([w.node().asks, w.node().seen, w.node().ask.state, w.node().state], [true, "blocked", "asks", "working"], name);
      assert.deepEqual(w.notes(), ["Quick fix #7: Builder asks"], name);
      await w.answer(option, w.node().ask.id);
      assert.deepEqual(w.keys(), [["t5", ...keys]], name);
      assert.deepEqual([w.node().ask, w.node().seen], [null, "working"], name);
    } finally { w.done(); }
  }
});

test("a click on an old prompt, or on one whose command changed, sends no keys", async () => {
  const w = await promptWorld("agy-command");
  try {
    await w.pass();
    const id = w.node().ask.id;
    w.show("agy-edit");
    await assert.rejects(w.answer(0, id), /no longer open/);
    await w.pass(6000);
    assert.equal(w.node().ask.header, "Allow creation of this file?");
    await assert.rejects(w.answer(0, id), /no longer open/, "the card moved on while the click waited");
    w.show("agy-write-in");
    await assert.rejects(w.answer(0), /no longer open/);
    w.dead(true);
    await assert.rejects(w.answer(0), /no longer open/, "hc cannot tell");
    assert.deepEqual(w.keys(), []);
  } finally { w.done(); }
});

test("Codex's plan prompt shows on the card while Codex rests, and its report is read once the prompt closes", async () => {
  const w = await promptWorld("codex-plan");
  try {
    const reads = [];
    const effect = w.r.effect.bind(w.r);
    w.r.effect = async (run, fx, ...rest) => { if (fx.kind === "read-report") { reads.push(fx.node); return null; } return effect(run, fx, ...rest); };
    await w.pass();
    assert.equal(w.node().ask.header, "Plan ready");
    for (let i = 0; i < 10; i += 1) await w.pass(1000);
    assert.equal(w.count("read"), 3, "one read, then one each 5 seconds");
    assert.deepEqual([w.node().seen, w.notes().length, reads], ["blocked", 1, []]);
    w.dead(true);
    await w.pass(6000);
    assert.equal(w.node().asks, true, "the card stays when hc cannot tell");
    w.dead(false);
    w.show("codex-plan-done");
    await w.pass(6000);
    assert.deepEqual([w.node().ask, w.node().seen, reads], [null, "idle", ["builder"]]);
  } finally { w.done(); }
});

test("a Codex that works has no screen read, and one that rests with no prompt has one read and then its report", async () => {
  const w = await promptWorld("codex-one-done");
  try {
    w.show("", "working");
    for (let i = 0; i < 5; i += 1) await w.pass();
    assert.deepEqual([w.count("get"), w.count("read")], [0, 0]);
    w.r.effect = async () => null;
    w.show("codex-one-done");
    await w.pass();
    assert.deepEqual([w.count("read"), w.node().seen, w.node().ask], [1, "done", null]);
  } finally { w.done(); }
});

test("a Claude Code agent that rests has no prompt read", async () => {
  const w = await promptWorld("codex-one-done");
  try {
    w.r.runs.get("7").flow.nodes.find((d) => d.id === "builder").runtime = "claude";
    w.r.effect = async () => null;
    await w.pass();
    assert.deepEqual([w.count("get"), w.count("read")], [0, 0]);
  } finally { w.done(); }
});

test("a folder trust before the first turn keeps the wait for that turn after the answer", async () => {
  const w = await promptWorld("codex-trust");
  try {
    w.turn(0);
    await w.pass();
    assert.equal(w.node().ask.text, "/work/acme-web");
    const reads = [];
    w.r.effect = async (run, fx) => { reads.push(fx.kind); return null; };
    await w.answer(0);
    w.show("", "idle");
    await w.pass();
    assert.deepEqual([reads, w.node().state], [[], "working"], "idle before the first turn reads no report");
    w.show("", "working");
    w.turn(1);
    await w.pass();
    w.show("", "idle");
    await w.pass();
    assert.deepEqual(reads, ["read-report"]);
  } finally { w.done(); }
});

test("a click on a part of a Codex or Antigravity question shows the next part with no second notification", async () => {
  for (const cli of ["codex", "agy"]) {
    const w = await promptWorld(`${cli}-parts-1`);
    try {
      await w.pass();
      w.afterKey(`${cli}-parts-2`);
      await w.answer(0);
      assert.deepEqual([w.node().ask.reading, w.node().ask.current], [true, 1], cli);
      await w.settle();
      assert.deepEqual([w.node().ask.reading, w.node().ask.text], [undefined, "Which limit (per key) comes first?"], cli);
      w.afterKey(`${cli}-parts-3`);
      await w.answer(1);
      await w.settle();
      assert.equal(w.node().ask.current, 2, cli);
      w.afterKey("", "working");
      await w.answer(0);
      assert.deepEqual([w.node().ask, w.keys(), w.notes().length], [null, [["t5", "1"], ["t5", "2"], ["t5", "1"]], 1], cli);
    } finally { w.done(); }
  }
});

test("picks of several change the card with no notification, and a second click needs the new picks", async () => {
  const w = await promptWorld("agy-multi");
  try {
    await w.pass();
    const id = w.node().ask.id;
    await assert.rejects(w.answer(3), /in the chat/, "Submit with nothing picked");
    await w.answer(0, id);
    assert.deepEqual([w.node().ask.picked, w.node().ask.questions[0].options[0].chosen], [true, true]);
    await assert.rejects(w.answer(0, id), /no longer open/, "a click on the card from before the pick");
    w.show("agy-multi-picked");
    await w.settle();
    assert.deepEqual([w.node().ask.picked, w.node().ask.questions[0].options.map((o) => o.chosen)], [undefined, [true, false, true, false]]);
    assert.deepEqual([w.keys(), w.notes().length], [[["t5", "1"]], 1]);
  } finally { w.done(); }
});

test("Antigravity's sign in at start is no question", async () => {
  const w = await promptWorld("agy-one");
  try {
    const hcOf = host.hc;
    host.terminals = () => [{ address: "t5", name: "t5", state: "live", status: "blocked", turn: 0, program: { shell: false } }];
    host.hc = async (args) => (args[0] === "get" ? { code: 0, stdout: JSON.stringify({ status: { kind: "auth", msg: "Sign in required", state: "blocked" } }), stderr: "" }
      : args[0] === "read" ? { code: 0, stdout: " Welcome to the Antigravity CLI. You are currently not signed in.\n\n ⣽  Signing in...\n", stderr: "" } : hcOf(args));
    await w.pass();
    assert.deepEqual([w.node().asks, w.notes()], [false, []]);
  } finally { w.done(); }
});

test("retrying Runner.load() after a stalled load before loaded becomes true does not duplicate handoffs.json entries", async () => {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  const savedRun = JSON.stringify({ id: "9", number: 9, canvas: "api", status: "done", flow: { version: 2, nodes: [], wires: [] }, nodes: {} });
  const { files } = fakeFiles({
    "/data/agent-flows/runs/9.json": savedRun,
    "/data/agent-flows/requests/.keep": "",
    "/data/agent-flows/handoffs.json": JSON.stringify([{ canvas: "api", text: "Fix burst test", from: "run 4" }]),
  });
  const read = host.readTextFile;
  let releaseRun;
  const holdRun = new Promise((ok) => { releaseRun = ok; });
  let stalledOnce = false;
  host.readTextFile = async (path) => {
    if (!stalledOnce && path.endsWith("/runs/9.json")) {
      stalledOnce = true;
      await holdRun;
    }
    return read(path);
  };

  const r = fresh();
  const firstLoad = r.load();
  for (let i = 0; i < 20 && !stalledOnce; i += 1) await new Promise((ok) => setTimeout(ok, 5));
  assert.equal(r.loaded, false, "first load stalled before finishing runs");
  assert.equal(r.handoffs.length, 1, "first load restored handoffs.json once");

  // Retry load() on the same Runner instance before this.loaded becomes true (as startRunner does on stall)
  await r.load();
  releaseRun();
  await firstLoad;

  assert.equal(r.loaded, true);
  assert.deepEqual(r.handoffs, [{ canvas: "api", text: "Fix burst test", from: "run 4" }]);
  assert.deepEqual(JSON.parse(files.get("/data/agent-flows/handoffs.json")), [{ canvas: "api", text: "Fix burst test", from: "run 4" }]);
  reset();
});

/**
 * A runner on fake files with a clock the test moves. `loop()` starts its tick loop in a tab of its own, as a view does;
 * `end()` of that tab stops the loop's timers and leaves what it waits on, as Herdr does when the tab closes.
 */
async function handoffLoop() {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  const { steppedClock } = await import("./support/canvasview.mjs");
  const { files } = fakeFiles({ "/data/agent-flows/runs/.keep": "", "/data/agent-flows/requests/.keep": "" });
  const now = Date.now;
  const clock = steppedClock();
  const r = fresh();
  r.loaded = true;
  r.handoffsLoaded = true;
  const loop = () => {
    const tab = clock.tab();
    const mine = (r.loop = (r.loop ?? 0) + 1);
    r.restart();
    r.cx = tab;
    (async () => {
      while (r.loop === mine) {
        await r.tick();
        await tab.sleep(3000);
      }
    })();
    return tab;
  };
  const saved = () => JSON.parse(files.get("/data/agent-flows/handoffs.json") ?? "null");
  const toasts = () => callsOf("notify").map(([n]) => n.title);
  return { r, clock, files, loop, saved, toasts, done() { Date.now = now; r.loop = -1; reset(); } };
}

test("a hand-off whose pilot call never settles after its tab closed is tried again, and the next hand-off of that canvas goes", async () => {
  const w = await handoffLoop();
  try {
    const got = [];
    let release;
    w.r.onPilot = async (h) => {
      got.push(`${h.canvas}:${h.text}`);
      if (got.length === 1) await new Promise((ok) => { release = ok; });
      return true;
    };
    const tab = w.loop();
    await w.r.act({ action: "pilot", canvas: "api", text: "first", from: "run 1" });
    await w.clock.advance(3000);
    assert.deepEqual(got, ["api:first"]);
    tab.end();
    w.loop();
    await w.r.act({ action: "pilot", canvas: "api", text: "second", from: "run 2" });
    await w.r.act({ action: "pilot", canvas: "web", text: "other", from: "run 3" });
    await w.clock.advance(30000);
    assert.deepEqual(got, ["api:first", "web:other"], "the other canvas goes on while the call may still settle");
    await w.clock.advance(60000);
    assert.deepEqual(got, ["api:first", "web:other", "api:first", "api:second"]);
    assert.deepEqual([w.r.handoffs, w.saved()], [[], []]);
    await w.r.act({ action: "pilot", canvas: "api", text: "third", from: "run 4" });
    w.r.onPilot = async () => false;
    release();
    await w.clock.advance(6000);
    assert.deepEqual(w.saved(), [{ canvas: "api", text: "third", from: "run 4" }], "the late result takes nothing from the queue");
    assert.equal(w.r.handoffActive.size, 0);
    assert.deepEqual(w.toasts(), []);
  } finally { w.done(); }
});

test("a save of handoffs.json that never settles blocks neither the next hand-off nor the next save", async () => {
  const w = await handoffLoop();
  try {
    const got = [];
    w.r.onPilot = async (h) => { got.push(`${h.canvas}:${h.text}`); return true; };
    const write = host.writeTextFile;
    let release;
    host.writeTextFile = async (path, text, now) => {
      if (!release && text === "[]\n") await new Promise((ok) => { release = ok; });
      return write(path, text, now);
    };
    const tab = w.loop();
    await w.r.act({ action: "pilot", canvas: "api", text: "first", from: "run 1" });
    await w.clock.advance(3000);
    assert.deepEqual(got, ["api:first"]);
    assert.ok(release, "the save after the delivery waits");
    tab.end();
    w.loop();
    w.r.act({ action: "pilot", canvas: "api", text: "second", from: "run 2" });
    w.r.act({ action: "pilot", canvas: "web", text: "other", from: "run 3" });
    await w.clock.advance(90000);
    assert.deepEqual([...got].sort(), ["api:first", "api:second", "web:other"]);
    assert.deepEqual([w.r.handoffs, w.saved()], [[], []]);
    release();
    await w.clock.advance(6000);
    assert.deepEqual(w.saved(), [], "the late save does not put an old list back");
  } finally { w.done(); }
});

// Whose terminal it is: Herdr gives short addresses again, so a node of a done, active or stopped run can keep an
// address that now names a terminal of other work.

const MIN = 60 * 1000;
/** The fake clock's start; the run was last active then. */
const START = Date.UTC(2026, 11, 23, 9, 0, 0);
/** When a node of ownRun took its address, with a terminal made before it and one made after it. */
const BOUND = 5000, OWN_MADE = 4000, LATER = 9000;

/**
 * A runner with run 14 of doneRun, in `status`, last active at START on a fake clock. `nodes` are the fields of its
 * agent nodes (a node not named has no terminal), and `terms` the live terminals by address: `{made, name, status, cwd,
 * argv}`. Each terminal has a process and a child that hc kill leaves, so an end of the wrong tree shows in `signals`.
 * `tabs` are the tabs of the run's space, `{id, name, terminal}`; the space is the run's own (`ownSpace`).
 */
async function ownRun(t, { status = "done", nodes = {}, terms = {}, tabs = [], ownSpace = false } = {}) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: START });
  t.after(() => reset());
  reset();
  const { forgetProcs } = await import("../mods/agent-flows/procs.js");
  const { chatClosed } = await import("../mods/agent-flows/chat.js");
  forgetProcs();
  chatClosed("o1");
  const { r } = await doneRun();
  const run = r.runs.get("14");
  Object.assign(run, { status, ownSpace, spaceId: "sp-14", activeAt: START, doneAt: START, updated: START });
  for (const id of ["planner", "builder", "verifier"]) Object.assign(run.nodes[id], { terminal: null, bound: undefined, tab: `#14 ${id}` }, nodes[id]);
  const live = new Map(Object.entries(terms).map(([address, x], i) => [address, { status: "idle", made: OWN_MADE, pid: 1000 + 10 * i, ...x }]));
  const procs = new Map(), signals = [];
  for (const x of live.values()) procs.set(x.pid, 500).set(x.pid + 1, x.pid);
  const line = ([pid, ppid]) => `${pid} ${ppid} ${pid} 501 ttys${pid} 1024 Wed Dec 23 08:00:00 2026 fake-${pid}`;
  host.terminals = () => [...live].map(([address, x]) => ({ address, name: x.name ?? address, status: x.status, state: "live", program: { shell: false } }));
  host.spaces = () => [{ id: "sp-14", name: "api", tabs: tabs.map(({ id, name }) => ({ id, name })) }];
  host.panes = () => tabs.map((x) => ({ pane: `p-${x.id}`, tab: x.id, terminal: live.has(x.terminal) ? x.terminal : null }));
  host.exec = async (bin, args) => {
    if (bin === "/bin/kill") for (const pid of args.slice(1).map(Number)) { signals.push(pid); procs.delete(pid); }
    return { code: 0, stdout: bin === "/bin/ps" ? [...procs].map(line).join("\n") : "", stderr: "" };
  };
  host.hc = async (args) => {
    const address = args[0] === "get" ? args.at(-1) : args[1], x = live.get(address);
    if (args[0] === "kill" && x) { live.delete(address); procs.delete(x.pid); }
    if (args[0] !== "get") return { code: 0, stdout: "", stderr: "" };
    if (!x) return { code: 3, stdout: "", stderr: "not_found" };
    return { code: 0, stdout: JSON.stringify({ address, state: "live", pid: x.pid, created_ms: x.made, cwd: x.cwd, argv: x.argv }), stderr: "" };
  };
  r.cx = { sleep: async () => {} };
  return {
    r, live, tabs, signals,
    node: (id) => r.runs.get("14").nodes[id],
    run: () => r.runs.get("14"),
    closes: () => callsOf("run").filter((c) => c[0] === "space.close"),
    release: () => { t.mock.timers.setTime(START + 15 * MIN); return r.cleanupDone(); },
  };
}

/** Calls `change` once, while the runner reads the process tree of a terminal: at its ps number `nth`. */
function duringTree(change, nth = 1) {
  const exec = host.exec;
  let reads = 0;
  host.exec = async (bin, args, opts) => {
    const out = await exec(bin, args, opts);
    if (bin === "/bin/ps" && (reads += 1) === nth) change();
    return out;
  };
}

/** Each cleanup that ends a run's agents, by name: `[run status, what runs it]`. */
const CLEANUPS = {
  "endAgents on a done run": ["done", (w) => w.r.endAgents()],
  "endAgents on an active run": ["running", (w) => w.r.endAgents()],
  "End processes on a done run": ["done", (w) => w.r.endProcesses("14")],
  "End processes on a stopped run": ["stopped", (w) => w.r.endProcesses("14")],
  "the release after 15 minutes": ["done", (w) => w.release()],
};
/** The cleanups that also look at the terminal a node's tab shows. */
const WITH_TABS = Object.entries(CLEANUPS).filter(([what]) => !what.startsWith("endAgents"));

for (const [what, [status, clean]] of Object.entries(CLEANUPS)) {
  test(`${what} leaves another terminal at a node's old address, and ends the run's own terminal once`, async (t) => {
    const w = await ownRun(t, { status, nodes: { planner: { terminal: "t1", bound: BOUND } }, terms: { t1: { made: LATER } } });
    await clean(w);
    assert.deepEqual(hcVerbs(), [], "no hc kill and no hc rm");
    assert.deepEqual(w.signals, [], "no signal to its processes");
    assert.ok(w.live.has("t1"));
    assert.equal(w.node("planner").ended, undefined, "the node is not marked");

    const own = await ownRun(t, { status, nodes: { planner: { terminal: "t1", bound: BOUND } }, terms: { t1: {} } });
    await clean(own);
    await clean(own);
    assert.deepEqual(hcVerbs(), ["kill t1", "rm t1"], "its own terminal ends once");
    assert.deepEqual(own.signals, [1001], "with what is left of its tree");
    assert.equal(typeof own.node("planner").ended, "number");
    assert.equal(own.node("planner").session, "s-planner", "its session stays");
  });

  test(`${what} goes by the session or the folder for a node with no bound time`, async (t) => {
    const ends = async (runtime, term) => {
      const w = await ownRun(t, { status, nodes: { planner: { terminal: "t1" } }, terms: { t1: { made: LATER, ...term } } });
      w.run().flow.nodes.find((d) => d.id === "planner").runtime = runtime;
      await clean(w);
      assert.equal(typeof w.node("planner").ended === "number", !w.live.has("t1"), "marked only when it ended");
      return !w.live.has("t1");
    };
    assert.equal(await ends("claude", { argv: ["claude", "--session-id", "s-planner"], cwd: "/wt" }), true, "its session");
    assert.equal(await ends("claude", { argv: ["claude", "--session-id", "s-99"], cwd: "/wt" }), false, "another session");
    assert.equal(await ends("codex", { cwd: "/wt" }), true, "its folder");
    assert.equal(await ends("codex", { cwd: "/w/other" }), false, "another folder");
  });

  test(`${what} ends nothing when the address names another terminal while it reads the process tree`, async (t) => {
    const w = await ownRun(t, { status, nodes: { planner: { terminal: "t1", bound: BOUND } }, terms: { t1: {} } });
    let changed = false;
    duringTree(() => { changed = true; w.live.set("t1", { ...w.live.get("t1"), made: LATER }); });
    await clean(w);
    assert.ok(changed);
    assert.deepEqual(hcVerbs(), []);
    assert.deepEqual(w.signals, []);
    assert.equal(w.node("planner").ended, undefined);
  });

  test(`${what} leaves a terminal that hc get says nothing about`, async (t) => {
    const w = await ownRun(t, { status, nodes: { planner: { terminal: "t1", bound: BOUND } }, terms: { t1: {} } });
    const hc = host.hc;
    host.hc = async (args) => (args[0] === "get" ? { code: 1, stdout: "", stderr: "busy" } : hc(args));
    await clean(w);
    assert.deepEqual(hcVerbs(), []);
  });
}

for (const [what, [status, clean]] of WITH_TABS) {
  test(`${what} ends the terminal in the node's tab, also one made after the bound time, and not the one at the old address`, async (t) => {
    const w = await ownRun(t, {
      status,
      nodes: { builder: { terminal: "t2", bound: BOUND } },
      terms: { t2: { made: LATER }, t7: { made: LATER } },
      tabs: [{ id: "b1", name: "#14 builder", terminal: "t7" }],
    });
    await clean(w);
    assert.deepEqual(hcVerbs(), ["kill t7", "rm t7"]);
    assert.deepEqual([...w.live.keys()], ["t2"]);
    assert.equal(typeof w.node("builder").ended, "number", "the node's own terminal ended");
  });

  test(`${what} leaves another terminal at the old address when the node's tab shows that one too`, async (t) => {
    const w = await ownRun(t, { status, nodes: { builder: { terminal: "t2", bound: BOUND } }, terms: { t2: { made: LATER } }, tabs: [{ id: "b1", name: "#14 builder", terminal: "t2" }] });
    await clean(w);
    assert.deepEqual(hcVerbs(), []);
    assert.equal(w.node("builder").ended, undefined);
  });

  test(`${what} ends nothing when the node's tab shows another terminal while it reads the process tree`, async (t) => {
    const w = await ownRun(t, { status, nodes: { builder: { terminal: null } }, terms: { t7: {}, t8: {} }, tabs: [{ id: "b1", name: "#14 builder", terminal: "t7" }] });
    let changed = false;
    duringTree(() => { changed = true; w.tabs[0].terminal = "t8"; });
    await clean(w);
    assert.ok(changed);
    assert.deepEqual(hcVerbs(), []);
    assert.equal(w.node("builder").ended, undefined);
  });

  test(`${what} ends a node's chat terminal by its name, and not once another terminal has its address`, async (t) => {
    const chat = { name: "af-14-builder", made: LATER };
    const w = await ownRun(t, { status, terms: { c9: chat } });
    duringTree(() => { w.live.set("c9", { ...w.live.get("c9"), name: "notes" }); });
    await clean(w);
    assert.deepEqual(hcVerbs(), [], "the address names another terminal now");
    const own = await ownRun(t, { status, nodes: { builder: { terminal: "c9", bound: BOUND } }, terms: { c9: chat } });
    await clean(own);
    assert.deepEqual(hcVerbs(), ["kill c9", "rm c9"], "also when the chat got the node's old address");
    assert.equal(own.node("builder").ended, undefined, "a chat does not mark the node");
  });
}

test("End processes ends a stopped run's agent that waits for you, with no bound time", async (t) => {
  const w = await ownRun(t, { status: "stopped", nodes: { planner: { state: "needs", terminal: "t1" } }, terms: { t1: {} } });
  await w.r.endAgents();
  assert.deepEqual(hcVerbs(), [], "the cleanup of a stopped run leaves it");
  await w.r.endProcesses("14");
  assert.deepEqual(hcVerbs(), ["kill t1", "rm t1"]);
  assert.equal(typeof w.node("planner").ended, "number");
});

test("the release leaves a working terminal at an old address, ends the run's other terminal and releases the run", async (t) => {
  const w = await ownRun(t, { nodes: { planner: { terminal: "t1", bound: BOUND }, builder: { terminal: "t2", bound: BOUND } }, terms: { t1: { made: LATER, status: "working" }, t2: {} } });
  t.mock.timers.setTime(START + 15 * MIN - 1);
  assert.equal(await w.r.cleanupDone(), 0, "not before 15 minutes");
  assert.deepEqual(hcVerbs(), []);
  w.r.looks.set("14:builder", "turn 1").set("99:builder", "turn 1");
  assert.equal(await w.release(), 1);
  assert.deepEqual(hcVerbs(), ["kill t2", "rm t2"]);
  assert.equal(w.run().releasedAt, START + 15 * MIN);
  assert.deepEqual([...w.r.looks.keys()], ["99:builder"], "only the entry of another run stays");
  assert.equal(w.node("planner").ended, undefined);
});

test("the release waits while the run's own terminal works, is in front or is in an open chat", async (t) => {
  const { chatOpened } = await import("../mods/agent-flows/chat.js");
  const { chatClosed } = await import("../mods/agent-flows/chat.js");
  const guards = {
    works: [(w) => { w.live.get("t1").status = "working"; }, (w) => { w.live.get("t1").status = "idle"; }],
    "in front": [() => { host.focused = () => ({ terminal: "t1", shown: null }); }, () => { host.focused = () => null; }],
    "open chat": [() => chatOpened("o1", "t1"), () => chatClosed("o1")],
  };
  for (const [what, [guard, free]] of Object.entries(guards)) {
    const at = { nodes: { planner: { terminal: "t1", bound: BOUND } }, terms: { t1: {} } };
    const w = await ownRun(t, at);
    guard(w);
    assert.equal(await w.release(), 0, what);
    assert.equal(w.run().releasedAt, undefined, what);
    const late = await ownRun(t, { ...at, ownSpace: true, tabs: [{ id: "x1", name: "#14 planner", terminal: "t1" }] });
    duringTree(() => guard(late));
    assert.equal(await late.release(), 0, `${what}, while the release reads the process tree`);
    assert.deepEqual([hcVerbs(), late.closes(), late.run().releasedAt], [[], [], undefined], what);
    free(late);
    assert.equal(await late.r.cleanupDone(), 1, `${what}: the next check releases it`);
    assert.deepEqual([hcVerbs(), late.closes().length], [["kill t1", "rm t1"], 1], what);
  }
});

test("the release closes the run's own space once, and leaves it open while a tab shows a terminal it left", async (t) => {
  const at = (made) => ({ ownSpace: true, nodes: { planner: { terminal: "t1", bound: BOUND } }, terms: { t1: { made } }, tabs: [{ id: "x1", name: "notes", terminal: "t1" }] });
  const other = await ownRun(t, at(LATER));
  await other.release();
  assert.deepEqual(other.closes(), []);
  assert.equal(typeof other.run().releasedAt, "number", "the run is released");

  const parked = await ownRun(t, { ...at(LATER), tabs: [] });
  await parked.release();
  assert.equal(parked.closes().length, 1, "no tab of the space shows the terminal it left");

  const moved = await ownRun(t, { ...at(LATER), tabs: [] });
  moved.live.set("t5", { status: "idle", made: OWN_MADE, pid: 2000 });
  moved.node("builder").terminal = "t5";
  duringTree(() => moved.tabs.push({ id: "x1", name: "notes", terminal: "t1" }));
  await moved.release();
  assert.deepEqual(moved.closes(), [], "a tab that shows it since the release started");

  const reused = await ownRun(t, at(OWN_MADE));
  duringTree(() => { reused.live.get("t1").made = LATER; });
  await reused.release();
  assert.deepEqual([hcVerbs(), reused.closes()], [[], []], "its address names another terminal since the release started");
  assert.equal(typeof reused.run().releasedAt, "number");

  const own = await ownRun(t, at(OWN_MADE));
  await own.release();
  assert.deepEqual(own.closes(), [["space.close", { id: "sp-14", confirmed: true }]]);

  const front = await ownRun(t, at(OWN_MADE));
  host.focused = () => ({ space: "sp-14", terminal: null, shown: null });
  await front.release();
  assert.deepEqual([front.closes(), hcVerbs()], [[], []], "not while its space is in front");
});

test("a run that goes on while its terminals end keeps its other terminals, its space and its state", async (t) => {
  for (const [what, [status, clean]] of WITH_TABS) {
    const w = await ownRun(t, { status, ownSpace: true, nodes: { planner: { terminal: "t1", bound: BOUND } }, terms: { t1: {} } });
    duringTree(() => w.r.runs.set("14", { ...w.run(), status: "running" }));
    await clean(w).catch(() => {});
    assert.deepEqual([hcVerbs(), w.closes()], [[], []], what);
    assert.equal(w.run().releasedAt, undefined, what);
  }
});

// What the runner shares as `agent-flows.runs`, which another mod's spaces list can count: after each action, with no other pass.

/** The statuses of the shared runs, by run id, and the agents of run 7. */
const sharedNow = () => {
  const list = shared("agent-flows.runs") ?? [];
  return { status: Object.fromEntries(list.map((x) => [x.run, x.status])), agents: (list.find((x) => x.run === "7")?.agents ?? []).map((a) => a.terminal) };
};

test("an answer on a node's card takes the run's wait out of the shared runs at once", async () => {
  const r = await asking({ status: () => QUESTION });
  r.loaded = true;
  await r.observe(r.runs.get("7"));
  assert.equal(sharedNow().status["7"], "needs");
  const stale = r.act({ action: "answer", run: "7", node: "builder", option: 0, ask: "another question" });
  await assert.rejects(stale, /no longer open/);
  assert.equal(sharedNow().status["7"], "needs", "a choice for an older question changes nothing");
  await r.act({ action: "answer", run: "7", node: "builder", option: 1 });
  assert.equal(sharedNow().status["7"], "running");
  reset();
});

test("a reply that the terminal refuses keeps the wait, and one that goes takes it out at once", async () => {
  const { r, world, done, line } = await stuckWorld();
  try {
    r.loaded = true;
    line(userLine("Read and follow the brief."));
    await r.tick();
    line(said("Should the daily limit reset at midnight UTC?"));
    world.status = "done";
    world.now += 3000;
    await r.tick();
    assert.equal(sharedNow().status["7"], "needs");
    const hc = host.hc;
    host.hc = async (args) => (args[0] === "send" ? { code: 1, stdout: "", stderr: "no such terminal" } : hc(args));
    await assert.rejects(r.act({ action: "tell", run: "7", node: "builder", text: "UTC" }), /no such terminal/);
    assert.equal(sharedNow().status["7"], "needs");
    host.hc = hc;
    await r.act({ action: "tell", run: "7", node: "builder", text: "UTC" });
    assert.deepEqual(sharedNow(), { status: { 7: "running" }, agents: ["t5"] });
  } finally { done(); }
});

test("Try again takes the stopped agent's wait out of the shared runs at once", async () => {
  const { r, world, done, line } = await stuckWorld();
  try {
    r.loaded = true;
    line(userLine("Read and follow the brief."));
    await r.tick();
    line(request);
    line({ type: "assistant", isApiErrorMessage: true, error: "server_error", apiErrorStatus: 529, message: { role: "assistant", content: [{ type: "text", text: "API Error: 529 Overloaded." }] } });
    world.status = "error";
    await r.tick();
    assert.equal(sharedNow().status["7"], "needs");
    await r.act({ action: "retry", run: "7", node: "builder" });
    assert.equal(sharedNow().status["7"], "running");
  } finally { done(); }
});

test("Approve takes the Approval out of the shared runs before the next agent starts, and an agent that asks keeps the run", async () => {
  const { parse } = await import("../mods/agent-flows/flow.js");
  const { newRun } = await import("../mods/agent-flows/run.js");
  for (const asks of [false, true]) {
    reset();
    const r = fresh();
    r.loaded = true;
    r.save = async (x) => { r.runs.set(x.id, x); };
    host.spaces = () => [{ id: "sp1", name: "api", tabs: [] }];
    const flow = parse(readFileSync(new URL("./fixtures/direct-approval.json", import.meta.url), "utf8")).flow;
    const run = newRun({ id: "7", number: 7, flow, repo: "/r", text: "x", worktree: "/wt", branch: "b", space: "api", now: 0 });
    run.nodes.request.state = "done";
    Object.assign(run.nodes.planner, { state: asks ? "working" : "done", round: 1, asks });
    Object.assign(run.nodes.ok, { state: "waiting", held: { name: "plan", value: "p.md" } });
    run.status = "needs";
    r.runs.set("7", run);
    r.shareTabs();
    assert.equal(sharedNow().status["7"], "needs");
    const at = [];
    r.effect = async () => { at.push(sharedNow().status["7"]); return null; };
    await r.act({ action: "approve", run: "7", node: "ok" });
    assert.equal(r.runs.get("7").nodes.ok.state, "done");
    assert.ok(at.length > 0, "the Builder starts");
    assert.deepEqual([...new Set(at)], [asks ? "needs" : "running"], "shared before the effects; one of two waits left keeps the run");
  }
  reset();
});

test("a runner that reads the saved runs still, or that a newer build replaced, shares nothing after an action", async () => {
  for (const [loaded, replaced] of [[false, false], [true, true]]) {
    const r = await asking({ status: () => QUESTION });
    Object.assign(r, { loaded, replaced: () => replaced });
    await r.dispatch(r.runs.get("7"), { type: "status", node: "builder", status: "working" });
    assert.equal(shared("agent-flows.runs"), undefined);
    reset();
  }
});

/** A run whose Builder starts in its tab: `tab` has its terminal t5 with `status`, or none yet. */
async function startingWorld() {
  const w = await stuckWorld();
  const run = structuredClone(w.r.runs.get("7"));
  Object.assign(run.nodes.builder, { terminal: null, seen: null });
  w.r.runs.set("7", run);
  w.r.loaded = true;
  const tab = { terminal: null };
  host.spaces = () => [{ id: "sp1", name: "api", tabs: [{ id: "b1", name: "#7 Builder" }] }];
  host.panes = () => (tab.terminal ? [{ pane: "p1", tab: "b1", terminal: tab.terminal, status: w.world.status }] : []);
  host.terminals = () => [{ address: "t5", state: "live", status: w.world.status, turn: w.world.turn, program: { shell: Boolean(tab.shell) } }];
  w.r.shareTabs();
  return { ...w, tab };
}

test("an agent in its tab is one of the run's shared agents before the next pass, so an early finish is not another agent's", async () => {
  const { r, world, tab, done } = await startingWorld();
  try {
    await r.look();
    assert.deepEqual(sharedNow().agents, [], "its tab has no terminal yet");
    Object.assign(tab, { terminal: "t5", shell: true });
    await r.look();
    assert.deepEqual(sharedNow().agents, [], "a shell is not the agent");
    tab.shell = false;
    world.status = "done";
    await r.look();
    assert.deepEqual(sharedNow().agents, ["t5"]);
    assert.equal(r.runs.get("7").nodes.builder.state, "working", "the pass reads its report");
    assert.deepEqual(callsOf("notify"), []);
  } finally { done(); }
});

test("a look that a reload stranded does not keep the next one from saving the terminal", async () => {
  const { r, tab, done } = await startingWorld();
  try {
    tab.terminal = "t5";
    const bind = r.bindOwn.bind(r);
    let tries = 0;
    r.bindOwn = (...a) => { tries += 1; return tries === 1 ? new Promise(() => {}) : bind(...a); };
    r.look();
    r.look();
    assert.equal(tries, 1, "one at a time for each node");
    r.restart();
    await r.look();
    assert.deepEqual([tries, sharedNow().agents], [2, ["t5"]]);
  } finally { done(); }
});

test("the look saves no terminal for a node that a newer round took", async () => {
  const { r, tab, done } = await startingWorld();
  try {
    tab.terminal = "t5";
    let go;
    r.serial(() => new Promise((ok) => { go = ok; }));
    const looked = r.look();
    await new Promise((ok) => setImmediate(ok));
    const next = structuredClone(r.runs.get("7"));
    next.nodes.builder.round += 1;
    r.runs.set("7", next);
    go();
    await looked;
    assert.deepEqual([r.runs.get("7").nodes.builder.terminal, sharedNow().agents], [null, []]);
  } finally { done(); }
});

test("a question answered in the chat dialog leaves the shared runs before the next pass, and typing keeps it", async () => {
  const r = await asking({ status: () => QUESTION });
  r.loaded = true;
  await r.observe(r.runs.get("7"));
  assert.equal(sharedNow().status["7"], "needs");
  const asked = callsOf("hc").length;
  await r.look();
  assert.deepEqual([sharedNow().status["7"], callsOf("hc").length], ["needs", asked], "a question that still waits costs no process");
  host.terminals = () => [{ address: "t5", name: "t5", state: "live", status: "working", program: { shell: false } }];
  await r.look();
  assert.equal(sharedNow().status["7"], "running");
  reset();
});

test("a reply typed in the chat dialog takes the wait out before the next pass; a reused address changes nothing", async () => {
  for (const other of [false, true]) {
    const { r, world, done, line } = await stuckWorld();
    try {
      r.loaded = true;
      line(userLine("Read and follow the brief."));
      await r.tick();
      line(said("Should the daily limit reset at midnight UTC?"));
      world.status = "done";
      world.now += 3000;
      await r.tick();
      assert.equal(sharedNow().status["7"], "needs");
      await r.look();
      assert.equal(sharedNow().status["7"], "needs");
      if (other) r.isOther = () => true;
      world.status = "working";
      await r.look();
      assert.equal(sharedNow().status["7"], other ? "needs" : "running");
    } finally { done(); }
  }
});

const briefWrite = (name) => (path) => path.endsWith(`/${name}.md`);
const runWrite = (n) => (path) => path.endsWith(`/runs/${n}.json`);
/** Each call that can block the start of the Builder's round after an approval, as what it does and how the test blocks it. */
const BLOCKS = [
  ["the save of the approval", (w) => w.block("writeTextFile", runWrite(14))],
  ["the write of the brief", (w) => w.block("writeTextFile", briefWrite("builder-1"))],
  ["the look for the node's chat", (w) => w.block("hc", (args) => args[0] === "get" && args.at(-1) === "af-14-builder")],
  ["the list of installed agents", (w) => w.block("knownAgents")],
];

for (const [what, block] of BLOCKS) {
  test(`${what} never settles after an approval: one agent starts in that round, another run goes on, and the late call changes nothing`, async (t) => {
    const w = startWorld();
    t.after(w.end);
    w.approval(14);
    w.approval(15);
    await w.load();
    w.loop();
    const blocked = block(w);
    w.approve(14);
    w.approve(15);
    await w.advance(240000);
    assert.equal(blocked.waits, 1);
    assert.equal(w.started(15).length, 1, "the other run's Builder started");
    assert.equal(w.started(14).length, 1, "one agent for the round");
    assert.deepEqual(w.briefs(14), ["builder-1.md"]);
    assert.match(w.files.get(`${WT}/.agent-flows/14/builder-1.md`), /The plan: \.plans\/burst\.md/);
    assert.equal(w.node().state, "working");
    assert.equal(w.node().round, 1);
    assert.equal(w.node().terminal, w.started(14)[0].address);
    const before = [w.saved(14).nodes, w.saved(14).log.length, w.agents.length, w.tabs.length, w.sent.length];
    blocked.release();
    await w.advance(30000);
    assert.deepEqual([w.saved(14).nodes, w.saved(14).log.length, w.agents.length, w.tabs.length, w.sent.length], before, "the late call changed nothing");
  });
}

test("a tab that Herdr never opens is opened again, in the same round and with the same brief", async (t) => {
  const w = startWorld();
  t.after(w.end);
  w.approval(14);
  await w.load();
  w.loop();
  w.modes.push("drop");
  w.approve(14);
  await w.advance(5000);
  assert.equal(w.agents.length, 0);
  const brief = w.files.get(`${WT}/.agent-flows/14/builder-1.md`);
  await w.advance(30000);
  assert.equal(w.started(14).length, 1);
  assert.equal(w.files.get(`${WT}/.agent-flows/14/builder-1.md`), brief);
  assert.equal(w.node().round, 1);
  assert.equal(w.node().terminal, w.agents[0].address);
  assert.equal(w.log().filter((l) => l === "Builder started round 1").length, 1);
});

/** Run 14 with its Builder done after round 1, whose agent had session s-b14 in terminal old-b14, which is gone. */
const built = (change = () => {}) => (run) => {
  for (const id of ["ok", "builder", "verifier"]) run.nodes[id].state = "done";
  Object.assign(run.nodes.ok, { held: null });
  Object.assign(run.nodes.builder, { round: 1, terminal: "old-b14", tab: "#14 Builder", session: "s-b14", sessionRound: 1 });
  run.status = "needs";
  change(run);
};
const text = "Resolve the conflict with main.";

test("the start of a run whose brief write never settles still starts the first agent, once", async (t) => {
  const w = startWorld();
  t.after(w.end);
  const quick = JSON.parse(readFileSync(new URL("../mods/agent-flows/examples/quick-fix.json", import.meta.url), "utf8"));
  w.files.set(`${DATA}/workflows/api.json`, JSON.stringify({ ...quick, name: "API", folder: WT, space: { name: "api", id: "s1" } }));
  await w.load();
  w.loop();
  const blocked = w.block("writeTextFile", briefWrite("builder-1"));
  w.r.start({ canvas: "api", text: "Fix the login redirect.", where: "folder" }).catch((e) => w.errors.push(e.message));
  await w.advance(120000);
  assert.equal(blocked.waits, 1);
  assert.equal(w.started(1).length, 1);
  assert.equal(w.node("builder", 1).terminal, w.agents[0].address);
});

test("a wire that starts the next agent: a brief write that never settles still gives that agent its round, once", async (t) => {
  const w = startWorld();
  t.after(w.end);
  w.approval(14);
  await w.load();
  w.loop();
  w.approve(14);
  await w.advance(10000);
  const blocked = w.block("writeTextFile", briefWrite("verifier-1"));
  w.files.set(`${WT}/.agent-flows/14/builder-1.json`, JSON.stringify({ pr: "https://github.com/acme/api/pull/7" }));
  w.terms.get(w.node().terminal).status = "done";
  await w.advance(180000);
  assert.equal(blocked.waits, 1);
  assert.equal(w.started(14, "verifier").length, 1);
  assert.equal(w.node("verifier").round, 1);
});

for (const [what, request] of [
  ["a continue", { action: "continue", run: "14", node: "builder", text }],
  ["a switch", { action: "switch", run: "14", node: "builder", runtime: "claude", model: "opus", restart: true }],
]) {
  test(`${what} whose brief write never settles starts one agent, with its note in the brief`, async (t) => {
    const w = startWorld();
    t.after(w.end);
    w.approval(14, built());
    await w.load();
    w.loop();
    const blocked = w.block("writeTextFile", briefWrite("builder-2"));
    w.act(request);
    await w.advance(180000);
    assert.equal(blocked.waits, 1);
    assert.equal(w.started(14).length, 1);
    assert.match(w.files.get(`${WT}/.agent-flows/14/builder-2.md`), /## Note from the person/);
    assert.equal(w.node().round, 2);
  });
}

test("the look for a session to resume never settles: one agent starts, in the same round", async (t) => {
  const w = startWorld();
  t.after(w.end);
  w.approval(14, built());
  w.sessions.add("s-b14");
  await w.load();
  w.loop();
  const blocked = w.block("exec", (bin, args) => looksForSession(bin, args));
  w.act({ action: "continue", run: "14", node: "builder", text });
  await w.advance(180000);
  assert.equal(blocked.waits, 1);
  assert.equal(w.started(14).length, 1);
  assert.ok(w.agents[0].argv.includes("--resume") && w.agents[0].argv.includes("s-b14"), "it opens its own session again");
  assert.equal(w.node().round, 2);
});

test("a chat message to an agent whose terminal is gone, and whose new tab Herdr drops, starts one agent with that message", async (t) => {
  const w = startWorld();
  t.after(w.end);
  w.approval(14, (run) => { run.flow.nodes.find((d) => d.id === "builder").busy = "now"; });
  await w.load();
  w.loop();
  w.approve(14);
  await w.advance(10000);
  const first = w.node().terminal;
  w.kill(first);
  w.modes.push("drop");
  w.act({ action: "continue", run: "14", node: "builder", text });
  await w.advance(30000);
  assert.equal(w.agents.length, 2, "the agent that ended, and one new agent");
  assert.equal(w.agents[1].argv.at(-1), text);
  assert.equal(w.node().round, 1);
  assert.equal(w.node().terminal, w.agents[1].address);
});

for (const [what, node] of [["that the runner ended", { ended: 1 }], ["that is gone", {}]]) {
  test(`round 2, whose brief write never settles, at a node with the old address of a terminal ${what}: one start, no carry-on note and no round 3`, async (t) => {
    const w = startWorld();
    t.after(w.end);
    const { REVIVE } = await import("../mods/agent-flows/run.js");
    w.approval(14, built((run) => Object.assign(run.nodes.builder, node)));
    await w.load();
    w.loop();
    const blocked = w.block("writeTextFile", briefWrite("builder-2"));
    w.act({ action: "continue", run: "14", node: "builder", text });
    await w.advance(180000);
    assert.equal(blocked.waits, 1);
    assert.equal(w.started(14).length, 1);
    assert.deepEqual(w.briefs(14), ["builder-2.md"]);
    assert.ok(!w.files.get(`${WT}/.agent-flows/14/builder-2.md`).includes(REVIVE));
    assert.equal(w.node().round, 2);
    assert.equal(w.node().state, "working");
    assert.ok(!w.log().some((l) => /terminal/.test(l)), w.log().join("\n"));
  });
}

/** A Quick fix run whose Builder works in terminal t2, on a runner that saves it, and what Herdr was told. */
async function quickRun() {
  reset();
  const { fakeFiles } = await import("./support/fs.mjs");
  const { parse } = await import("../mods/agent-flows/flow.js");
  const { apply, newRun } = await import("../mods/agent-flows/run.js");
  fakeFiles({ "/data/agent-flows/runs/.keep": "" });
  const { flow } = parse(readFileSync(new URL("../mods/agent-flows/examples/quick-fix.json", import.meta.url), "utf8"));
  const r = fresh();
  r.cx = { sleep: async () => {} };
  const fresh14 = Object.assign(newRun({ id: "14", number: 14, flow, repo: "/r", text: "Fix the login redirect", worktree: "/home/me/wt", branch: "b", space: "api", now: 1 }), { spaceId: "sp1" });
  const run = apply(fresh14, { type: "start" }, 1).run;
  host.spaces = () => [{ id: "sp1", name: "api", folder: "/r", tabs: [] }];
  return { r, run, fresh14, apply };
}

test("an End node with no gh on the computer fails with a text that names gh, and no toast says ready for review", async () => {
  const { r, run: first, apply } = await quickRun();
  const run = apply(first, { type: "started", node: "builder", terminal: "t2", tab: "#14 Builder", session: "s-2" }, 1).run;
  r.runs.set("14", run);
  const exec = host.exec;
  host.exec = async (bin, args, opts) => {
    if (bin === "gh") throw new Error("`herdr.exec`: cannot run gh: No such file or directory (os error 2)");
    return exec(bin, args, opts);
  };
  await r.dispatch(run, { type: "report", node: "builder", report: { pr: "https://github.com/acme/api/pull/42" } });
  const { ready } = r.runs.get("14").nodes;
  assert.equal(ready.state, "failed");
  assert.match(ready.problem, /gh, the GitHub CLI, did not run: cannot run gh: No such file or directory/);
  assert.match(ready.problem, /https:\/\/github\.com\/acme\/api\/pull\/42 is still a draft\. Mark it ready on GitHub, then stop this run\./);
  assert.match(ready.problem, /install gh from https:\/\/cli\.github\.com and sign in with "gh auth login"/);
  assert.deepEqual(callsOf("notify").map(([n]) => [n.level, n.title]), [["error", "Quick fix #14: Ready for review failed."]]);
  reset();
});

test("an End node whose gh works is done, with the toast that the pull request is ready", async () => {
  const { r, run: first, apply } = await quickRun();
  const run = apply(first, { type: "started", node: "builder", terminal: "t2", tab: "#14 Builder", session: "s-2" }, 1).run;
  r.runs.set("14", run);
  await r.dispatch(run, { type: "report", node: "builder", report: { pr: "https://github.com/acme/api/pull/42" } });
  assert.equal(r.runs.get("14").nodes.ready.state, "done");
  assert.deepEqual(callsOf("notify").map(([n]) => [n.level, n.title]), [["success", "Quick fix #14: ready for review."]]);
  reset();
});

test("an End node whose wire of the type any brings no URL fails, and gh does not run", async () => {
  for (const value of ["--undo", "--repo=other/api", "-R other/api", "42", "the pull request https://github.com/acme/api/pull/42", "https://github.com/acme/api/pull/42 --undo"]) {
    const { r, run: first, apply } = await quickRun();
    const run = apply(first, { type: "started", node: "builder", terminal: "t2", tab: "#14 Builder", session: "s-2" }, 1).run;
    for (const w of run.flow.wires) if (w.to === "ready") w.type = "any";
    r.runs.set("14", run);
    await r.dispatch(run, { type: "report", node: "builder", report: { pr: value } });
    const { ready } = r.runs.get("14").nodes;
    assert.equal(ready.state, "failed", value);
    assert.match(ready.problem, /is not the URL of a pull request, so gh did not run/, value);
    assert.deepEqual(callsOf("exec").filter(([bin]) => bin === "gh"), [], value);
    assert.deepEqual(callsOf("notify").map(([n]) => n.level), ["error"], value);
    reset();
  }
});

test("a node whose agent is not installed fails with the agent's name and opens no tab", async () => {
  for (const [rows, opens] of [[[{ key: "claude", run: ["claude"], installed: false }], false], [[{ key: "claude", run: ["claude"], installed: true }], true], [[], true]]) {
    const { r, fresh14 } = await quickRun();
    r.runs.set("14", fresh14);
    host.knownAgents = async () => rows;
    await r.dispatch(fresh14, { type: "start" });
    const { builder } = r.runs.get("14").nodes;
    assert.deepEqual([builder.state, builder.problem ?? ""], opens ? ["working", ""] : ["failed", "Builder: Claude Code is not installed on this computer. Install it and ask the pilot to continue the run at this node, or click the node and pick another agent with Switch agent."]);
    assert.equal(callsOf("run").filter(([name]) => name === "tab.new").length, opens ? 1 : 0);
  }
  reset();
});

/** A runner with run 7, whose Approval waits on .plans/a.md (or `held`), over files in memory; its agents do not start. */
async function approvals(held = {}, files = { "/wt/.plans/a.md": "# A" }) {
  const { parse } = await import("../mods/agent-flows/flow.js");
  const { newRun } = await import("../mods/agent-flows/run.js");
  const { fakeFiles } = await import("./support/fs.mjs");
  reset();
  const { files: disk, dirs } = fakeFiles(files);
  dirs.add("/data/agent-flows/requests");
  const r = fresh();
  r.loaded = true;
  r.effect = async () => null;
  const flow = parse(readFileSync(new URL("./fixtures/direct-approval.json", import.meta.url), "utf8")).flow;
  const run = newRun({ id: "7", number: 7, flow, repo: "/r", text: "x", worktree: "/wt", branch: "b", space: "api", now: 0 });
  Object.assign(run.nodes.planner, { state: "done", round: 1 });
  Object.assign(run.nodes.ok, { state: "waiting", round: 1, held: { name: "plan", type: "plan", value: ".plans/a.md", from: "planner", round: 1, ...held } });
  run.status = "needs";
  r.runs.set("7", run);
  return { r, disk, ok: () => r.runs.get("7").nodes.ok };
}

test("Approve with the stamp of another round, value or text changes nothing in the run, and the right stamp saves the text", async () => {
  const { heldStamp } = await import("../mods/agent-flows/run.js");
  const { r, disk, ok } = await approvals();
  const A = heldStamp(1, ".plans/a.md", { text: "# A" });
  disk.set("/wt/.plans/a.md", "# B");
  const before = JSON.stringify(r.runs.get("7"));
  const changed = (e) => e.changed === true && e.message === "The plan changed. Read it again before you approve.";
  for (const seen of [A, heldStamp(2, ".plans/a.md", { text: "# B" }), heldStamp(1, ".plans/b.md", { text: "# B" }), heldStamp(1, ".plans/a.md", { missing: true })]) {
    await assert.rejects(r.act({ action: "approve", run: "7", node: "ok", seen }), changed);
    assert.equal(JSON.stringify(r.runs.get("7")), before);
  }
  assert.ok(!disk.has("/data/agent-flows/runs/7.json"), "nothing was saved");
  const B = heldStamp(1, ".plans/a.md", { text: "# B" });
  await r.act({ action: "approve", run: "7", node: "ok", seen: B });
  assert.equal(ok().state, "done");
  assert.equal(ok().approval.text, "# B");
  assert.equal(JSON.parse(disk.get("/data/agent-flows/runs/7.json")).nodes.ok.approval.text, "# B");
  const at = ok().approval.at, version = r.version;
  await r.act({ action: "approve", run: "7", node: "ok", seen: B });
  assert.equal(ok().approval.at, at, "a second click on the same plan does nothing");
  assert.equal(r.version, version);
  await assert.rejects(r.act({ action: "approve", run: "7", node: "ok", seen: A }), changed);
});

test("an approval of a plan file near Herdr's 1 MiB limit leaves a run file that Herdr can read again", async () => {
  const { heldStamp } = await import("../mods/agent-flows/run.js");
  const text = 'Set "burst" to 20.\n'.repeat(52000), file = "/data/agent-flows/runs/7.json";
  assert.ok(Buffer.byteLength(text) > 900000 && Buffer.byteLength(text) < 1048576);
  const { r, disk, ok } = await approvals();
  disk.set("/wt/.plans/a.md", text);
  const seen = heldStamp(1, ".plans/a.md", { text });
  await r.act({ action: "approve", run: "7", node: "ok", seen });
  assert.ok(Buffer.byteLength(disk.get(file)) < 400000, `${Buffer.byteLength(disk.get(file))} bytes`);
  const saved = JSON.parse(disk.get(file)).nodes.ok.approval, at = saved.at;
  assert.ok(text.startsWith(saved.text) && saved.kept < saved.size);
  assert.equal(saved.size, Buffer.byteLength(text));
  await r.act({ action: "approve", run: "7", node: "ok", seen });
  assert.equal(ok().approval.at, at, "a second click on the same long plan does nothing");
  await assert.rejects(r.act({ action: "approve", run: "7", node: "ok", seen: heldStamp(1, ".plans/a.md", { text: saved.text }) }), (e) => e.changed);
});

test("a request file and the palette command read no file outside the worktree", async () => {
  for (const held of [{ value: "../secret.md" }, { type: "text", value: "../secret.md" }, { value: ".plans/../../secret.md" }]) {
    const { r, disk, ok } = await approvals(held);
    disk.set("/secret.md", "SECRET");
    disk.set("/wt/../secret.md", "SECRET");
    disk.set("/wt/.plans/../../secret.md", "SECRET");
    await r.command("approve:7");
    assert.equal(ok().state, "done");
    assert.ok(!disk.get("/data/agent-flows/runs/7.json").includes("SECRET"), held.value);
  }
});

test("Approve from the dialog of a run that stopped meanwhile changes nothing", async () => {
  const { heldStamp } = await import("../mods/agent-flows/run.js");
  const { r, ok } = await approvals();
  r.runs.get("7").status = "stopped";
  await assert.rejects(r.act({ action: "approve", run: "7", node: "ok", seen: heldStamp(1, ".plans/a.md", { text: "# A" }) }), (e) => e.changed);
  assert.equal(ok().state, "waiting");
});

test("a palette command and a request file approve the file as it is then, by the file rule", async () => {
  const first = await approvals();
  first.disk.set("/wt/.plans/a.md", "# Now");
  await first.r.command("approve:7");
  assert.equal(first.ok().approval.text, "# Now");
  const cases = [
    [{}, "# A", undefined],
    [{ type: "text" }, "# A", undefined],
    [{ value: ".plans/gone.md" }, undefined, true],
    [{ type: "text", value: "Use a token bucket." }, undefined, undefined],
    [{ type: "changes", value: [".plans/a.md"] }, undefined, undefined],
    [{ type: "pr", value: ".plans/a.md" }, undefined, undefined],
  ];
  for (const [held, text, missing] of cases) {
    const { r, disk, ok } = await approvals(held);
    disk.set("/data/agent-flows/requests/ok.json", JSON.stringify({ action: "approve", run: "7", node: "ok" }));
    await r.takeRequests();
    assert.deepEqual(r.problems, []);
    assert.equal(ok().state, "done", JSON.stringify(held));
    assert.deepEqual([ok().approval.text, ok().approval.missing], [text, missing], JSON.stringify(held));
    assert.deepEqual(ok().approval.value, held.value ?? ".plans/a.md");
    assert.equal(ok().approval.round, 1);
    assert.deepEqual(Object.values(r.runs.get("7").nodes.builder.inputs)[0].value, held.value ?? ".plans/a.md", "the wire carries the value");
  }
});

/** The transcript entries of background command `id`: its start, and its end as Claude Code tells the agent. */
const bgStart = (id, now) => ({ type: "user", timestamp: new Date(now).toISOString(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "b1", content: "Command running in background" }] }, toolUseResult: { stdout: "", backgroundTaskId: id } });
const bgEnd = (id, now) => ({ type: "queue-operation", operation: "enqueue", timestamp: new Date(now).toISOString(), content: `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n</task-notification>` });

/** stuckWorld, after the Builder started background command `b1` and ended its turn with `text`. */
async function backgroundWorld(text = "The load test runs in the background.", { asks = false, ...opts } = {}) {
  const w = await stuckWorld(opts);
  w.r.loaded = true;
  w.line(userLine("Read and follow the brief."));
  await w.r.tick();
  w.line(bgStart("b1", w.world.now));
  w.line(said(text));
  w.world.status = "idle";
  w.world.now += 3000;
  w.builder = () => w.r.runs.get("7").nodes.builder;
  w.pass = async (ms = 3000) => { w.world.now += ms; await w.r.tick(); };
  return w;
}

test("a turn that ends while background work runs shows no card and no red; the card shows once the work ends", async () => {
  const { r, world, done, line, builder, pass } = await backgroundWorld();
  try {
    await pass(0);
    assert.equal(builder().state, "working");
    assert.deepEqual(builder().bg, { count: 1, label: "command" });
    assert.equal(sharedNow().status["7"], "running");
    const saved = JSON.stringify(r.runs.get("7"));
    await pass();
    assert.equal(JSON.stringify(r.runs.get("7")), saved, "the same work changes nothing");
    line(bgEnd("b1", world.now));
    await pass(1000);
    assert.ok(builder().bg, "the end wakes the agent, so the node waits 5 seconds for its new turn");
    assert.equal(callsOf("notify").length, 0);
    await pass(5000);
    assert.equal(builder().state, "needs");
    assert.equal(builder().bg, undefined);
    assert.equal(sharedNow().status["7"], "needs");
    assert.equal(callsOf("notify").length, 1);
  } finally { done(); }
});

test("an end that starts a new turn shows no card between, and the report of that turn counts", async () => {
  const { world, done, line, builder, pass } = await backgroundWorld();
  try {
    await pass(0);
    line(bgEnd("b1", world.now + 2000));
    world.status = "working";
    await pass();
    assert.equal(builder().bg, undefined);
    assert.equal(builder().state, "working");
    await host.exec("/bin/mkdir", ["-p", "/wt/.agent-flows/7"]);
    await host.writeTextFile("/wt/.agent-flows/7/builder-1.json", JSON.stringify({ pr: "https://github.com/acme/api/pull/482" }), null);
    world.status = "idle";
    world.turn += 1;
    await pass();
    assert.equal(builder().state, "done");
    assert.ok(!callsOf("notify").some(([n]) => /waits for your reply/.test(JSON.stringify(n))));
  } finally { done(); }
});

test("the card shows when the message asks, when the transcript cannot be read, and for work of an earlier round", async () => {
  const cases = [
    ["asks", "Should I wait for the load test?", () => {}],
    ["no read", undefined, (w) => { w.world.noScan = true; }],
    ["earlier round", undefined, (w) => { w.builder().roundAt = w.world.now; }],
  ];
  for (const [name, text, set] of cases) {
    const w = await backgroundWorld(text);
    try {
      set(w);
      await w.pass(0);
      assert.equal(w.builder().state, "needs", name);
      assert.ok(w.builder().reply, name);
    } finally { w.done(); }
  }
});

/** Claude Code's entry for an Esc at `now`. */
const escLine = (now, uuid = "esc-1") => ({ type: "user", uuid, timestamp: new Date(now).toISOString(), message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } });

test("Esc while background work runs keeps the node in the background; the stop shows once when that work ends, with no change in Herdr", async () => {
  for (const [status, how] of [["idle", "ends"], ["working", "ends"], ["working", "canceled"]]) {
    const { world, done, line, builder, pass } = await backgroundWorld();
    try {
      world.status = status;
      line(escLine(world.now));
      await pass(0);
      assert.deepEqual(builder().bg, { count: 1, label: "command", stop: "s1:esc-1" }, status);
      assert.equal(builder().state, "working");
      await pass();
      assert.equal(callsOf("notify").length, 0);
      if (how === "ends") {
        line(bgEnd("b1", world.now));
        await pass(1000);
        assert.ok(builder().bg, "the end may start a new turn");
        await pass(5000);
      } else {
        line({ type: "user", timestamp: new Date(world.now).toISOString(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "k1", content: "stopped" }] }, toolUseResult: { task_id: "b1" } });
        await pass(1000);
      }
      assert.equal(builder().state, "needs", `${status}, ${how}`);
      assert.equal(builder().reply.interrupted, true);
      assert.equal(builder().bg, undefined);
      for (let i = 0; i < 3; i += 1) await pass();
      assert.equal(callsOf("notify").length, 1, "one alert");
    } finally { done(); }
  }
});

test("background work whose end starts a new turn after Esc shows no stop, also while Herdr says working all the time", async () => {
  const { world, done, line, builder, pass } = await backgroundWorld();
  try {
    world.status = "working";
    line(escLine(world.now));
    await pass(0);
    assert.ok(builder().bg.stop);
    line(bgEnd("b1", world.now));
    line(userLine("<task-notification>b1 completed</task-notification>"));
    await pass(1000);
    assert.equal(builder().bg, undefined);
    assert.equal(builder().state, "working");
    line(said("The load test passed."));
    await pass(6000);
    assert.equal(builder().state, "working", "Herdr still says working");
    world.status = "done";
    world.turn += 1;
    await pass();
    assert.equal(builder().state, "needs");
    assert.equal(builder().reply.interrupted, undefined, "this turn ended by itself");
    assert.equal(callsOf("notify").length, 1);
  } finally { done(); }
});

/** A Builder at work whose transcript ends with an Esc, with `status` from Herdr after it. */
async function escWorld(status = "idle", { text = "" } = {}) {
  const w = await stuckWorld();
  w.r.loaded = true;
  w.line(userLine("Read and follow the brief."));
  if (text) w.line(said(text));
  await w.r.tick();
  w.node = () => w.r.runs.get("7").nodes.builder;
  w.pass = async (ms = 3000) => { w.world.now += ms; await w.r.tick(); };
  w.esc = (uuid) => { w.world.now += 1000; w.line(escLine(w.world.now, uuid)); };
  w.titles = () => callsOf("notify").map(([n]) => `${n.level}: ${n.title}`);
  w.act = (event) => w.r.dispatch(w.r.runs.get("7"), event);
  w.esc();
  w.world.status = status;
  if (status !== "working") w.world.turn += 1;
  return w;
}
const ESC_NOTE = "warning: Quick fix #7: Builder was interrupted";

test("Esc in a node gives one card and one alert, over many passes, a late idle and a mod reload, whatever Herdr says", async () => {
  for (const status of ["idle", "working"]) {
    const w = await escWorld(status);
    try {
      await w.pass();
      assert.equal(w.node().state, "needs", status);
      assert.equal(w.node().problem, "Builder was interrupted");
      assert.equal(w.node().reply.interrupted, true);
      assert.equal(w.node().interrupted, "s1:esc-1");
      const card = JSON.stringify(w.node().reply);
      for (let i = 0; i < 3; i += 1) await w.pass();
      w.world.status = "idle";
      w.world.turn += 1;
      await w.pass();
      w.world.status = "working";
      await w.pass();
      w.world.status = "done";
      w.world.turn += 1;
      await w.pass();
      assert.equal(JSON.stringify(w.node().reply), card, "an old working and a late idle change nothing");
      w.r.watch.clear();
      w.r.tasks.clear();
      w.r.runs.set("7", JSON.parse(JSON.stringify(w.r.runs.get("7"))));
      for (let i = 0; i < 3; i += 1) await w.pass();
      assert.equal(JSON.stringify(w.node().reply), card, "a reload changes nothing");
      assert.deepEqual(w.titles(), [ESC_NOTE]);
      assert.equal(w.node().round, 1);
    } finally { w.done(); }
  }
});

test("typing in an interrupted node's chat takes its card away in the same round, while Herdr says working with the same turn", async () => {
  const w = await escWorld("working");
  try {
    await w.pass();
    assert.equal(w.node().state, "needs");
    w.world.now += 60000;
    await w.pass();
    w.line(userLine("Go on."));
    await w.pass();
    assert.equal(w.node().state, "working");
    assert.equal(w.node().reply, undefined);
    assert.equal(w.node().round, 1);
    await w.pass();
    assert.equal(w.node().state, "working");
    w.esc("esc-2");
    await w.pass();
    await w.pass();
    assert.equal(w.node().interrupted, "s1:esc-2");
    assert.deepEqual(w.titles(), [ESC_NOTE, ESC_NOTE], "a new Esc is a new alert");
    w.line(userLine("Go on."));
    w.esc("esc-3");
    await w.pass();
    assert.equal(w.node().interrupted, "s1:esc-3", "a message and an Esc between two passes");
    assert.equal(w.titles().length, 3);
  } finally { w.done(); }
});

test("a message resumes an interrupted node also when its transcript grows by more than one read between two passes", async () => {
  const w = await escWorld("working");
  try {
    await w.pass();
    assert.equal(w.node().state, "needs");
    w.line(userLine("Go on."));
    for (let i = 0; i < 4; i += 1) w.line({ type: "api-request-blob", message: { content: "x".repeat(30000) } });
    await w.pass();
    assert.equal(w.node().state, "working");
    assert.equal(w.node().reply, undefined);
    assert.equal(w.node().round, 1);
  } finally { w.done(); }
});

test("a reply or Ask for the report resumes an interrupted node, before its transcript has the message, with an empty last message or a question", async () => {
  for (const text of ["", "Should I use Redis?"]) for (const status of ["idle", "working"]) {
    const w = await escWorld(status, { text });
    try {
      await w.pass();
      assert.equal(w.node().reply.text, text);
      await w.r.tell(w.r.runs.get("7"), "builder", "Write your report.");
      assert.equal(w.node().state, "working", `${text} ${status}`);
      for (let i = 0; i < 2; i += 1) await w.pass(2000);
      assert.equal(w.node().state, "working", "the old Esc opens no card");
      w.line(userLine("Write your report."));
      w.world.status = "working";
      await w.pass();
      assert.equal(w.node().round, 1);
      assert.deepEqual(w.titles(), [ESC_NOTE]);
    } finally { w.done(); }
  }
});

test("a closed card of an interrupted node stays closed for the same Esc, and a new round does not count the old one", async () => {
  const w = await escWorld("working");
  try {
    await w.pass();
    await w.act({ type: "dismiss-reply", node: "builder", reply: w.node().reply.id });
    for (let i = 0; i < 3; i += 1) await w.pass();
    w.world.status = "idle";
    w.world.turn += 1;
    for (let i = 0; i < 3; i += 1) await w.pass();
    assert.equal(w.node().reply.closed, true);
    assert.deepEqual(w.titles(), [ESC_NOTE]);
    w.line(userLine("Go on."));
    w.line(said("Done, with no report."));
    await w.pass();
    assert.equal(w.node().state, "working");
    await w.pass(21000);
    assert.equal(w.node().problem, "Builder waits for your reply", "a turn after the Esc gives its own card");
  } finally { w.done(); }
  const n = await escWorld("working");
  try {
    n.r.runs.get("7").nodes.builder.roundAt = n.world.now + 1;
    for (let i = 0; i < 3; i += 1) await n.pass();
    assert.equal(n.node().state, "working");
    assert.deepEqual(n.titles(), []);
  } finally { n.done(); }
});

test("an Esc that reaches the transcript after Herdr's idle changes the words of the card and gives no second alert", async () => {
  const w = await stuckWorld();
  try {
    w.r.loaded = true;
    w.line(userLine("Read and follow the brief."));
    w.line(said("I read the brief."));
    await w.r.tick();
    const node = () => w.r.runs.get("7").nodes.builder;
    w.world.now += 1000;
    const at = w.world.now;
    w.world.status = "idle";
    w.world.turn += 1;
    await w.r.tick();
    assert.equal(node().problem, "Builder waits for your reply");
    w.line(escLine(at));
    w.world.now += 3000;
    await w.r.tick();
    assert.equal(node().problem, "Builder was interrupted");
    assert.equal(node().reply.interrupted, true);
    assert.equal(callsOf("notify").length, 1);
  } finally { w.done(); }
});

test("an ordinary reply card leaves the transcript watch after a while; an interrupted one stays in it", async () => {
  const w = await escWorld("idle");
  try {
    await w.pass();
    w.world.now += 3_600_000;
    await w.pass();
    assert.ok(w.r.watch.has("7:builder"));
    w.r.runs.get("7").nodes.builder.reply.interrupted = false;
    await w.pass();
    assert.equal(w.r.watch.has("7:builder"), false);
  } finally { w.done(); }
});

test("a failed read while a node waits for background work ends the wait and shows the card", async () => {
  const { world, done, builder, pass } = await backgroundWorld();
  try {
    await pass(0);
    assert.ok(builder().bg);
    world.noScan = true;
    await pass();
    assert.equal(builder().state, "needs");
  } finally { done(); }
});

test("work that shows no end counts for 30 minutes after the transcript's last line", async () => {
  const { world, done, builder, pass } = await backgroundWorld();
  try {
    await pass(0);
    const { backgroundOf } = Runner.prototype;
    assert.equal(typeof backgroundOf, "function");
    const last = world.now, exec = host.exec;
    host.exec = async (bin, args, opts) => {
      const out = await exec(bin, args, opts);
      return /AFEND/.test(args?.[1] ?? "") ? { ...out, stdout: out.stdout.replace(/^(\d+) \d+ /, `$1 ${Math.floor(last / 1000)} `) } : out;
    };
    await pass(29 * 60000);
    assert.ok(builder().bg);
    await pass(61000);
    assert.equal(builder().state, "needs");
  } finally { done(); }
});

/** stuckWorld with the reply card of the Builder open. */
async function cardWorld() {
  const w = await stuckWorld();
  w.r.loaded = true;
  w.line(userLine("Read and follow the brief."));
  await w.r.tick();
  w.line(said("The limiter is in src/limits.js."));
  w.world.status = "idle";
  w.world.now += 3000;
  await w.r.tick();
  w.builder = () => w.r.runs.get("7").nodes.builder;
  w.pass = async (ms = 3000) => { w.world.now += ms; await w.r.tick(); };
  w.close = (reply = w.builder().reply.id) => w.r.act({ action: "dismiss-reply", run: "7", node: "builder", reply });
  return w;
}

test("a close of the reply card takes the run's wait out of the shared runs at once, and holds over ticks and a reload", async () => {
  const { r, world, done, line, builder, pass, close } = await cardWorld();
  try {
    assert.equal(sharedNow().status["7"], "needs");
    await close("another message");
    assert.equal(sharedNow().status["7"], "needs", "a click for another message changes nothing");
    await close();
    assert.deepEqual(sharedNow(), { status: { 7: "running" }, agents: ["t5"] });
    const notes = callsOf("notify").length;
    await pass();
    builder().seen = null;
    await pass();
    await pass(3600000);
    assert.equal(builder().reply.closed, true);
    assert.equal(builder().state, "working");
    assert.equal(callsOf("notify").length, notes);
    line(said("Should I add a test for it?"));
    world.turn += 1;
    await pass();
    assert.equal(builder().state, "needs", "a new turn with no report shows a new card");
    assert.equal(sharedNow().status["7"], "needs");
    assert.equal(r.runs.get("7").status, "needs");
  } finally { done(); }
});

test("a closed node whose terminal is gone changes the run once, sends nothing, and takes the report that comes later", async () => {
  const { r, done, builder, pass, close } = await cardWorld();
  try {
    await close();
    const notes = callsOf("notify").length;
    host.terminals = () => [];
    host.hc = async () => ({ code: 1, stdout: "", stderr: "not found" });
    for (let i = 0; i < 5; i += 1) await pass();
    assert.equal(builder().terminal ?? null, null);
    assert.equal(builder().session, "s1");
    assert.equal(builder().reply.closed, true);
    const saved = JSON.stringify(r.runs.get("7"));
    for (let i = 0; i < 5; i += 1) await pass();
    assert.equal(JSON.stringify(r.runs.get("7")), saved, "no event repeats");
    assert.equal(callsOf("notify").length, notes);
    await host.exec("/bin/mkdir", ["-p", "/wt/.agent-flows/7"]);
    await host.writeTextFile("/wt/.agent-flows/7/builder-1.json", JSON.stringify({ pr: "https://github.com/acme/api/pull/482" }), null);
    await pass();
    assert.equal(builder().state, "done");
  } finally { done(); }
});
