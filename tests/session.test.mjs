import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { callsOf, host, reset } from "herdr";
import { PilotSession, pilotRuntime } from "../mods/agent-flows/session.js";
import { pilotName } from "../mods/agent-flows/pilot.js";
import { fakeFiles } from "./support/fs.mjs";

const loopCx = { sleep: async () => {} };

const pilot = () => new PilotSession({ dataDir: "/d/agent-flows", modDir: "/m", canvas: "api", folder: "/w/acme-api" });

test("the pilot's state comes from terminals(), with no hc call, when its terminal is listed", async () => {
  reset();
  host.terminals = () => [{ address: "t9", name: "agent-flows-pilot-api", state: "live", status: "idle", argv: ["claude", "--session-id", "s-1"], program: { shell: false } }];
  const i = await pilot().info();
  assert.equal(i.address, "t9");
  assert.equal(i.status, "idle");
  assert.equal(callsOf("hc").length, 0);
  reset();
});

test("while the pilot starts, its state comes from hc get when terminals() does not list it yet", async () => {
  reset();
  host.hc = async () => ({ code: 0, stdout: JSON.stringify({ address: "t9", state: "live", status: { state: "working" }, argv: ["claude"] }), stderr: "" });
  const p = pilot();
  p.starting = Promise.resolve("t9");
  const i = await p.info();
  assert.equal(i.status, "working");
  assert.deepEqual(callsOf("hc")[0][0], ["get", "--json", "agent-flows-pilot-api"]);
  reset();
});

test("a pilot that Herdr brought back as a shell counts as gone, also when terminals() lists it", async () => {
  reset();
  host.terminals = () => [{ address: "t9", name: "agent-flows-pilot-api", state: "live", status: null, argv: ["zsh"], program: { shell: true } }];
  assert.equal(await pilot().info(), null);
  assert.deepEqual(callsOf("run")[0], ["terminal.kill", { terminal: "t9" }]);
  reset();
});

test("info() looks for no pilot in an old tab: it reads no spaces and no panes", async () => {
  reset();
  host.terminals = () => [];
  assert.equal(await pilot().info(), null);
  assert.deepEqual(callsOf("spaces"), []);
  assert.deepEqual(callsOf("panes"), []);
  reset();
});

test("a pilot that terminals() does not list is not there: no hc call, except while it starts", async () => {
  reset();
  host.terminals = () => [];
  const p = pilot();
  assert.equal(await p.info(), null);
  assert.equal(callsOf("hc").length, 0, "terminals() lists every terminal, so an unlisted pilot is not running");
  p.starting = Promise.resolve("t9");
  await p.info();
  assert.equal(callsOf("hc").length, 1, "right after hc run, terminals() may not list it yet");
  reset();
});

test("start() finds a live pilot under its old name agent-flows-pilot-<canvas> and starts no second one", async () => {
  reset();
  fakeFiles();
  host.terminals = () => [{ address: "t9", name: "agent-flows-pilot-api", state: "live", status: "idle", argv: ["claude", "--session-id", "s-1"], program: { shell: false } }];
  assert.equal(await pilot().start(loopCx), "t9");
  assert.equal(callsOf("hc").filter(([args]) => args[0] === "run").length, 0);
  reset();
});

test("start() runs the pilot of a canvas with a 40 character slug under a name hc takes", async () => {
  reset();
  fakeFiles();
  const slug = "acme-billing-api-payments-refunds-europe";
  let ran = null;
  host.hc = async (args) => {
    if (args[0] !== "run") return { code: 1, stdout: "", stderr: "not found" };
    ran = args[args.indexOf("--name") + 1];
    return { code: 0, stdout: JSON.stringify({ address: "t5", name: ran, state: "live" }), stderr: "" };
  };
  host.terminals = () => (ran ? [{ address: "t5", name: ran, state: "live", status: "idle", argv: ["claude"], program: { shell: false } }] : []);
  const p = new PilotSession({ dataDir: "/d/agent-flows", modDir: "/m", canvas: slug, folder: "/w/acme-api" });
  assert.equal(await p.start(loopCx), "t5");
  assert.equal(ran, pilotName(slug));
  assert.match(ran, /^af-pilot-acme-billing-ap-[0-9a-z]{7}$/);
  assert.ok(ran.length <= 32);
  reset();
});

test("transcript uses the active runtime adapter and never reads another runtime's saved session", async () => {
  reset();
  const oldUuid = "527b256c-2c71-497d-954c-2bb2274350b8";
  const agyId = "d20f1a6f-1dc7-4488-9743-f507cd24fe97";
  host.readTextFile = async (p) => (p.endsWith("session.json")
    ? JSON.stringify({ runtime: "antigravity", model: "gemini-4-neon", effort: "high", permission: "auto", session: null, claude: oldUuid, terminal: "t134" })
    : null);
  host.exec = async (bin, args = []) => {
    if (bin === "/usr/bin/find" && args.includes(`${oldUuid}.jsonl`)) return { code: 0, stdout: `/home/me/.claude/projects/-w-shop/${oldUuid}.jsonl\n`, stderr: "" };
    if (bin === "/bin/sh" && args[4]?.includes("pilot/shop/brief.md")) return { code: 0, stdout: `/home/me/.gemini/antigravity-cli/brain/${agyId}/.system_generated/logs/transcript.jsonl\n`, stderr: "" };
    return { code: 1, stdout: "", stderr: "" };
  };
  const p = new PilotSession({ dataDir: "/d/agent-flows", modDir: "/m", canvas: "shop", folder: "/w/shop" });
  const active = await p.transcript();
  assert.match(active, new RegExp(`brain/${agyId}/\\.system_generated/logs/transcript\\.jsonl$`), "Antigravity pilot discovers its own transcript, not Claude's");
  assert.match(await p.transcript({ runtime: "claude" }), new RegExp(`${oldUuid}\\.jsonl$`), "saved Claude session is still found when looking up Claude");
  reset();
});

test("slow Antigravity startup reports startup trust block via onBlocked, sends startMessage with --wait, and tracks sentAt on non-wait send", async () => {
  reset();
  fakeFiles({ "/w/acme-api/.keep": "" });
  const fsExec = host.exec;
  let step = 0;
  let ran = null;
  const sends = [];
  const blocked = [];
  host.exec = async (bin, args = [], opts) => {
    if (bin === "/bin/test" && args[0] === "-d") return { code: 0, stdout: "", stderr: "" };
    return fsExec(bin, args, opts);
  };
  host.hc = async (args) => {
    if (args[0] === "run") {
      ran = args[args.indexOf("--name") + 1];
      return { code: 0, stdout: JSON.stringify({ address: "t77", name: ran, state: "live" }), stderr: "" };
    }
    if (args[0] === "get") {
      if (!ran) return { code: 1, stdout: "", stderr: "not found" };
      return { code: 0, stdout: JSON.stringify({ address: "t77", name: ran, state: "live", status: { state: "blocked", msg: "" } }), stderr: "" };
    }
    if (args[0] === "read") {
      return { code: 0, stdout: "Do you trust the contents of this project?\n1. Yes\n2. No\n", stderr: "" };
    }
    if (args[0] === "send") {
      sends.push(args);
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  host.terminals = () => {
    if (!ran) return [];
    step += 1;
    const status = step <= 2 ? "blocked" : "idle";
    return [{ address: "t77", name: ran, state: "live", status, argv: ["agy", "--mode", "auto"], program: { shell: false } }];
  };
  const p = new PilotSession({ dataDir: "/d/agent-flows", modDir: "/m", canvas: "api", folder: "/w/acme-api" });
  p.setting = { runtime: "antigravity", model: "gemini-4-neon", effort: "high", permission: "auto" };

  const turn = await p.ask("From run 9: Add a test", "api", loopCx, false, null, "# API\n", {
    onBlocked: (ev) => blocked.push(ev),
  });
  assert.equal(turn, 1);
  assert.equal(blocked.length, 1, "onBlocked fires once for the startup trust prompt");
  assert.equal(blocked[0].runtime, "antigravity", "onBlocked includes the launching runtime");
  assert.match(blocked[0].screen, /Do you trust the contents of this project\?/);
  assert.equal(sends.length, 2, "startMessage (--wait) then the hand-off request");
  assert.ok(sends[0].includes("--wait"), "Antigravity startMessage uses --wait");
  assert.match(sends[0].at(-1), /Read and follow the brief/);
  assert.ok(!sends[1].includes("--wait"), "request send is non-blocking");
  assert.ok(p.sentAt > 0, "sentAt is recorded after non-wait send");

  await p.restart(loopCx);
  assert.equal(p.sentAt, 0, "restart clears sentAt");
  reset();
});

test("start() tracks startingRuntime over stale session.json during a runtime switch and pilotRuntime() falls back to config.json", async () => {
  reset();
  const { files } = fakeFiles({
    "/w/acme-api/.keep": "",
    "/d/agent-flows/config.json": JSON.stringify({ pilot: { runtime: "codex" } }),
  });
  const fsExec = host.exec;
  host.exec = async (bin, args = [], opts) => {
    if (bin === "/bin/test" && args[0] === "-d") return { code: 0, stdout: "", stderr: "" };
    return fsExec(bin, args, opts);
  };

  // Before session.json exists, pilotRuntime falls back to config.json
  const p = new PilotSession({ dataDir: "/d/agent-flows", modDir: "/m", canvas: "api", folder: "/w/acme-api" });
  assert.equal(await pilotRuntime(p), "codex");

  // Simulate a switched pilot where old session.json still says claude during startup wait
  files.set(p.paths.session, JSON.stringify({ runtime: "claude", session: "old-s1", sessions: { claude: "old-s1" } }));
  p.setting = { runtime: "antigravity", model: "gemini-4-neon", effort: "high", permission: "auto" };

  let step = 0;
  let ran = null;
  let seenDuringBlock = null;
  const blocked = [];
  host.hc = async (args) => {
    if (args[0] === "run") {
      ran = args[args.indexOf("--name") + 1];
      return { code: 0, stdout: JSON.stringify({ address: "t81", name: ran, state: "live" }), stderr: "" };
    }
    if (args[0] === "get") {
      if (!ran) return { code: 1, stdout: "", stderr: "not found" };
      return { code: 0, stdout: JSON.stringify({ address: "t81", name: ran, state: "live", status: { state: "blocked", msg: "" } }), stderr: "" };
    }
    if (args[0] === "read") return { code: 0, stdout: "Do you trust the contents of this project?\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  host.terminals = () => {
    if (!ran) return [];
    step += 1;
    const status = step <= 1 ? "blocked" : "idle";
    return [{ address: "t81", name: ran, state: "live", status, argv: ["agy"], program: { shell: false } }];
  };

  await p.ensure(loopCx, {
    onBlocked: async (ev) => {
      blocked.push(ev);
      seenDuringBlock = await pilotRuntime(p);
    },
  });
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].runtime, "antigravity");
  assert.equal(seenDuringBlock, "antigravity", "startingRuntime beats stale session.json while starting");
  assert.equal(p.startingRuntime, null, "startingRuntime clears after start finishes");
  assert.equal(await pilotRuntime(p), "antigravity");
  reset();
});

const screenOf = (name) => readFileSync(new URL(`./fixtures/ask-screens/${name}.txt`, import.meta.url), "utf8");

/**
 * A Codex pilot at its start: `steps` are what each poll of the start sees, as a status word, null for none, "trust"
 * for a terminal with no status whose record only hc get has, or "hooks" for Codex's list of hooks, which it shows at
 * idle. Gives the hc calls, the files and the sleeps.
 */
function codexStart(steps) {
  reset();
  const { files } = fakeFiles({ "/w/acme-api/.keep": "" });
  const fsExec = host.exec;
  host.exec = async (bin, args = [], opts) => (bin === "/bin/test" && args[0] === "-d" ? { code: 0, stdout: "", stderr: "" } : fsExec(bin, args, opts));
  const at = { files, ran: null, slept: 0, sends: [], blocked: [] };
  const now = () => steps[Math.min(at.slept, steps.length - 1)];
  const word = () => ({ trust: null, hooks: "idle" })[now()] ?? (["trust", "hooks"].includes(now()) ? null : now());
  const row = (status) => ({ address: "t90", name: at.ran, state: "live", status, argv: ["codex"], program: { shell: false } });
  const screens = { trust: screenOf("codex-trust"), hooks: screenOf("codex-hooks-list"), plan: screenOf("codex-plan") };
  host.hc = async (args) => {
    if (args[0] === "run") at.ran = args[args.indexOf("--name") + 1];
    if (args[0] === "send") at.sends.push([at.slept, args]);
    if (args[0] === "get" && !at.ran) return { code: 1, stdout: "", stderr: "not found" };
    const got = { ...row(word() && { state: word() }), ...(now() === "trust" ? { records: { "startup/trust": { app: "codex", kind: "permission", state: "blocked" } } } : {}) };
    return { code: 0, stdout: args[0] === "read" ? screens[at.screen ?? now()] ?? "" : JSON.stringify(got), stderr: "" };
  };
  host.terminals = () => (at.ran ? [row(word())] : []);
  at.p = pilot();
  at.p.setting = { runtime: "codex", model: "", effort: "", permission: "" };
  files.set(at.p.paths.session, JSON.stringify({ runtime: "claude", session: "old-s1", sessions: { claude: "old-s1" } }));
  at.cx = { sleep: async () => { at.slept += 1; } };
  return at;
}

test("a Codex pilot at its folder trust reports it, gets 10 minutes, and its first message waits for the answer", async () => {
  const at = codexStart([null, ...Array(200).fill("trust"), null, null, "idle"]);
  let runtime = null;
  await at.p.ensure(at.cx, { onBlocked: async (ev) => {
    at.blocked.push(ev);
    runtime = (await new PilotSession({ dataDir: "/d/agent-flows", modDir: "/m", canvas: "api", folder: "/w/acme-api" }).running()).runtime;
  } });
  assert.equal(at.blocked.length, 1);
  assert.deepEqual([at.blocked[0].status.kind, at.blocked[0].info.status], ["permission", "blocked"]);
  assert.equal(runtime, "codex", "session.json has the new runtime while the pilot waits, also for a session made after a reload");
  assert.deepEqual(JSON.parse(at.files.get(at.p.paths.session)).sessions, { claude: "old-s1" }, "the other runtime keeps its chat");
  assert.equal(at.sends.length, 1);
  assert.equal(at.sends[0][0], 203, "100 s of waiting, then the first message once Codex rests");
  reset();
});

test("after the answer to a start prompt the program gets 30 s to get ready, not the rest of the 10 minutes", async () => {
  const at = codexStart(["trust", "trust", null]);
  await at.p.ensure(at.cx);
  assert.deepEqual([at.sends.length, at.sends[0][0]], [1, 62]);
  reset();
});

test("a start prompt with no answer in 10 minutes ends the start with an error, and nothing is typed into it", async () => {
  const at = codexStart(["trust"]);
  await assert.rejects(at.p.ensure(at.cx), /still waits for your answer/);
  assert.deepEqual([at.slept, at.sends.length, at.p.starting], [1200, 0, null]);
  assert.equal(JSON.parse(at.files.get(at.p.paths.session)).waiting, true, "the next message goes on from there");
  reset();
});

test("a pilot that ended has no terminal, and New chat then still forgets its session", async () => {
  reset();
  fakeFiles({ "/w/acme-api/.keep": "" });
  let state = "live";
  host.terminals = () => (state ? [{ address: "t9", name: "agent-flows-pilot-api", state, status: "idle", argv: ["claude", "--session-id", "s-1"], program: { shell: false } }] : []);
  const p = pilot();
  for (const next of ["exited", ""]) {
    state = "live";
    await p.info();
    assert.equal(p.terminal, "t9");
    state = next;
    await p.info();
    assert.equal(p.terminal, null, next || "not listed");
  }
  await p.newChat(loopCx);
  assert.equal(p.sessionId, null);
  assert.deepEqual(callsOf("run"), [], "no terminal is ended");
  reset();
});

test("a rest of Codex with its list of hooks open is no rest yet: the first message waits until the list closes", async () => {
  const at = codexStart(["trust", "hooks", "hooks", "hooks", "idle"]);
  await at.p.ensure(at.cx);
  assert.deepEqual([at.sends.length, at.sends[0][0]], [1, 4]);
  reset();
});

test("after a reload of the mod, a pilot whose start was not done gets its first message once its prompts are answered", async () => {
  for (const [steps, at0] of [[["trust", "trust", "idle"], 2], [["hooks", "hooks", "hooks", "idle"], 3], [["idle"], 0]]) {
    const at = codexStart(steps);
    at.ran = "agent-flows-pilot-api";
    at.files.set(at.p.paths.session, JSON.stringify({ runtime: "codex", session: null, sessions: { claude: "old-s1" }, terminal: "t90", waiting: true }));
    at.p.setting = { runtime: "claude" };
    await at.p.ask("Add a daily quota", "api", at.cx, false, null, "", { onBlocked: (ev) => at.blocked.push(ev.runtime) });
    assert.deepEqual(at.blocked, at0 ? ["codex"] : [], "the runtime that runs, not the one picked now");
    assert.deepEqual(at.sends.map(([t, a]) => [t, a.includes("--wait")]), [[at0, true], [at0, false]], "the first message, then the request");
    assert.equal(callsOf("hc").some(([a]) => a[0] === "run"), false, "the same terminal");
    assert.deepEqual(JSON.parse(at.files.get(at.p.paths.session)), { runtime: "codex", session: null, sessions: { claude: "old-s1" }, terminal: "t90" });
    at.sends.length = 0;
    await at.p.ask("And a burst limit", "api", at.cx);
    assert.equal(at.sends.length, 1, "a pilot that is ready gets the request alone");
  }
  reset();
});

test("no message is typed into an open prompt of Codex, also when Herdr does not call it blocked", async () => {
  for (const [step, screen] of [["trust", undefined], ["hooks", undefined], ["done", "plan"]]) {
    const at = codexStart([step]);
    Object.assign(at, { ran: "agent-flows-pilot-api", screen });
    at.files.set(at.p.paths.session, JSON.stringify({ runtime: "codex", sessions: {}, terminal: "t90" }));
    await at.p.info();
    await assert.rejects(at.p.send("Go on", at.cx), /waits for your answer/, step);
    assert.equal(at.sends.length, 0, step);
    at.screen = "none";
    if (step === "done") await at.p.send("Go on", at.cx);
    assert.equal(at.sends.length, step === "done" ? 1 : 0);
  }
  reset();
});

test("a start prompt that terminals() has as a record needs no hc get", async () => {
  reset();
  host.terminals = () => [{ address: "t9", name: "agent-flows-pilot-api", state: "live", status: null, records: { "startup/trust": { app: "codex", kind: "permission", state: "blocked" } }, argv: ["codex"], program: { shell: false } }];
  const i = await pilot().info(true);
  assert.deepEqual([i.status, i.statusInfo.kind], ["blocked", "permission"]);
  assert.equal(callsOf("hc").length, 0);
  reset();
});
