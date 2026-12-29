import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { MOD, copyCode, modNameFrom, sharedKey } from "../mods/agent-flows/modname.js";
import { NAME_MAX, pilotName } from "../mods/agent-flows/pilot.js";
import { chatName } from "../mods/agent-flows/chat.js";

const HC_NAME = /^[a-z0-9][a-z0-9_.-]{0,31}$/;
const SHIPPED = new URL("../mods/agent-flows", import.meta.url).pathname;

/** A temporary folder, gone after the test. */
function box(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "af-modname-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("the folder name comes from a stack of Herdr and from a stack of Node", () => {
  assert.equal(modNameFrom("<anonymous>@/Users/me/.config/herdr-app/mods/flows-two/modname.js?v=1:2:31\n"), "flows-two");
  assert.equal(modNameFrom("    at <anonymous> (/Users/me/.config/herdr-app/mods/my-flows/modname.js?v=12:30:28)"), "my-flows");
  assert.equal(modNameFrom("Error\n    at file:///home/me/mods/agent-flows/modname.js:2:31\n    at ModuleJob.run (node:internal/modules/esm/module_job:1:1)"), "agent-flows");
  assert.equal(modNameFrom("Error\n    at file:///home/me/mods/my%20flows/modname.js:2:31"), "my flows", "Node writes a space as %20");
  assert.equal(modNameFrom("at /w/mods/other/mods/flows-two/modname.js:1:1"), "flows-two", "the folder that holds the file, not one above it");
});

test("a stack with no name of the folder is an error, not the name agent-flows", () => {
  for (const stack of ["", undefined, "Error\n    at main.js:1:1", "at /w/mods/flows-two/main.js:1:1", "at /w/flows/modname.js:1:1"]) assert.throws(() => modNameFrom(stack), /cannot find the name of its own folder/);
});

test("a folder name that is a path step, or that has a separator or a null byte in it, is an error", () => {
  const bad = [
    "at /a/mods/./modname.js:1:1",
    "at /a/mods/../modname.js:1:1",
    "at file:///a/mods/%2E/modname.js:1:1",
    "at file:///a/mods/%2e%2E/modname.js:1:1",
    "at file:///a/mods/..%2Fother/modname.js:1:1",
    "at file:///a/mods/x%5Cother/modname.js:1:1",
    "at file:///a/mods/x%00/modname.js:1:1",
    "at /a/mods/x\0/modname.js:1:1",
  ];
  for (const stack of bad) assert.throws(() => modNameFrom(stack), /cannot find the name of its own folder/, stack);
  assert.equal(modNameFrom("at /a/mods/..two/modname.js:1:1"), "..two", "dots in a longer name are a normal folder");
});

test("the shipped folder keeps its shared keys and its terminal names", () => {
  assert.equal(MOD, "agent-flows");
  assert.equal(sharedKey("runs"), "agent-flows.runs");
  assert.equal(copyCode(), "");
  assert.equal(pilotName("api"), "agent-flows-pilot-api");
  assert.equal(chatName({ number: 14 }, "builder"), "af-14-builder");
});

test("a copy in another folder has terminal names of its own, within hc's rule", () => {
  const slugs = ["", "api", "abcdefghij-lmnopq", "abcdefghij-lmnopqr", "acme-billing-api-payments-refunds"];
  const ids = ["builder", "builder-of-the-billing-service-one", "builder-of-the-billing-service-two"];
  const names = ["agent-flows", "flows-two", "flows-three", "Flows Two"].flatMap((mod) => [...slugs.map((s) => pilotName(s, mod)), ...ids.map((id) => chatName({ number: 14 }, id, mod))]);
  for (const name of names) assert.match(name, HC_NAME);
  assert.equal(new Set(names).size, names.length, "no 2 names are the same");
  assert.equal(pilotName("api", "flows-two"), pilotName("api", "flows-two"));
  assert.equal(pilotName("a".repeat(40), "flows-two").length, NAME_MAX);
  assert.match(chatName({ number: 14 }, "builder", "flows-two"), /^af[0-9a-z]{6}-14-builder$/);
});

test("the whole mod in a renamed folder uses the new name for its data, its assets and its keys", (t) => {
  const mods = join(box(t), "mods"), copy = join(mods, "flows-two");
  cpSync(SHIPPED, copy, { recursive: true });
  const at = (name) => JSON.stringify(pathToFileURL(join(copy, name)).href);
  const script = `
    const { host, calls, callsOf } = await import("herdr");
    const main = await import(${at("main.js")}), notices = await import(${at("notices.js")}), dialogs = await import(${at("dialogs.js")});
    const { imageRel } = await import(${at("pasteimage.js")}), { pilotPaths, pilotName } = await import(${at("pilot.js")});
    const { RUN_DIR } = await import(${at("run.js")}), { NODE_ACT } = await import(${at("nodedialog.js")});
    dialogs.dialogClosed("api");
    console.log(JSON.stringify({ data: main.dataDir(), open: notices.OPEN, show: notices.SHOW, closed: dialogs.DIALOG_CLOSED, act: NODE_ACT, action: notices.canvasAction("api"),
      image: imageRel(pilotPaths(main.dataDir(), "api"), "a.png"), run: RUN_DIR, pilot: pilotName("api"), shared: callsOf("setShared").map((c) => c[0]) }));`;
  const register = new URL("./support/register.mjs", import.meta.url).href;
  const out = JSON.parse(execFileSync(process.execPath, ["--import", register, "--input-type=module", "-e", script], { encoding: "utf8" }));
  assert.equal(out.data, "/home/me/.config/herdr-app/flows-two");
  assert.deepEqual([out.open, out.show, out.closed, out.act], ["flows-two.open", "flows-two.show", "flows-two.dialog.closed", "flows-two.node.act"]);
  assert.deepEqual(out.shared, ["flows-two.dialog.closed"]);
  assert.equal(out.action.args.mod, "flows-two");
  assert.match(out.image, /^flows-two\/pilot\/api\/images\/a\.png$/);
  assert.equal(out.run, ".flows-two");
  assert.match(out.pilot, /^af[0-9a-z]{6}-pilot-api$/);
});

test("no runtime file but modname.js has the mod's folder name as a value", () => {
  const files = readdirSync(SHIPPED, { recursive: true }).filter((n) => /\.m?js$/.test(n) && n !== "modname.js");
  assert.ok(files.length > 40);
  for (const name of files) {
    const code = readFileSync(join(SHIPPED, name), "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
    // The guard's words in a tab's command line and the name of the shipped folder's pilot terminal are not mod names.
    const found = code.match(/["'`/]\.?agent-flows(?!-start"|-cancel"|-pilot")[^\s]*/g) ?? [];
    assert.deepEqual(found, [], name);
  }
});

test("handoff.mjs of a renamed copy reads and writes that copy's data folder", (t) => {
  const home = box(t), copy = join(home, "mods", "flows-two");
  cpSync(SHIPPED, copy, { recursive: true });
  mkdirSync(join(home, "flows-two", "workflows"), { recursive: true });
  writeFileSync(join(home, "flows-two", "workflows", "api.json"), '{"name":"API"}');
  const { HERDR_APP_HOME: _, ...env } = process.env;
  const r = spawnSync(process.execPath, [join(copy, "tools", "handoff.mjs"), "api", "Fix the typo"], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.equal(readdirSync(join(home, "flows-two", "requests")).length, 1);
  assert.ok(!existsSync(join(home, "agent-flows")));
});

test("the mod folder itself says that its files are ES modules, as Node before 20.19 does not find that out for the tools", () => {
  assert.equal(JSON.parse(readFileSync(join(SHIPPED, "package.json"), "utf8")).type, "module");
});

const install = (home) => spawnSync("/bin/sh", [new URL("../scripts/install.sh", import.meta.url).pathname], { env: { ...process.env, HERDR_APP_HOME: home }, encoding: "utf8" });

test("install.sh installs in an empty Herdr home, and updates an Agent Flows that is there", (t) => {
  const home = box(t), dir = join(home, "mods", "agent-flows");
  assert.equal(install(home).status, 0);
  assert.ok(existsSync(join(dir, "main.js")));
  writeFileSync(join(dir, "old.js"), "");
  writeFileSync(join(dir, "mod.json"), '{"version":"0.0.1","title":"Agent Flows"}');
  const again = install(home);
  assert.equal(again.status, 0, again.stderr);
  assert.ok(!existsSync(join(dir, "old.js")), "a file of the old version is gone");
  assert.equal(readFileSync(join(dir, "mod.json"), "utf8"), readFileSync(join(SHIPPED, "mod.json"), "utf8"));
});

test("install.sh changes nothing when another mod has the folder", (t) => {
  for (const manifest of ['{"title":"Acme Flows","palette":[{"title":"Agent Flows"}]}', '{"version":"1.0.0"}', "not json", "", "[]", '"Agent Flows"', null]) {
    const home = box(t), dir = join(home, "mods", "agent-flows");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "main.js"), "theirs");
    if (manifest !== null) writeFileSync(join(dir, "mod.json"), manifest);
    const r = install(home);
    assert.equal(r.status, 1, String(manifest));
    assert.match(r.stderr, /holds another mod, so nothing was changed/);
    assert.equal(readFileSync(join(dir, "main.js"), "utf8"), "theirs");
    assert.ok(!existsSync(join(dir, "ui.js")));
  }
});

test("install.sh reads mod.json as a file, also when Herdr's folder has a name that Perl can take for a command", (t) => {
  const dir = box(t), home = "|touch ran;", mod = join(dir, home, "mods", "agent-flows");
  mkdirSync(mod, { recursive: true });
  writeFileSync(join(mod, "mod.json"), '{"title": "Agent Flows"}');
  const r = spawnSync("/bin/sh", [new URL("../scripts/install.sh", import.meta.url).pathname], { cwd: dir, env: { ...process.env, HERDR_APP_HOME: home }, encoding: "utf8" });
  assert.ok(!existsSync(join(dir, "ran")), "no command ran");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(mod, "main.js")), "the mod is updated");
});
