import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RUNTIMES, adapterOf } from "../mods/agent-flows/runtimes.js";
import { CHAT_NOTE, statusFrom } from "../mods/agent-flows/runtimes/base.js";

const fx = (name) => readFileSync(new URL(`./fixtures/ask-screens/${name}.txt`, import.meta.url), "utf8");
const claudeStatus = JSON.parse(readFileSync(new URL("./fixtures/ask-screens/status.json", import.meta.url), "utf8"));
const claude = adapterOf("claude");

test("each adapter has every prompt hook", () => {
  for (const r of RUNTIMES) {
    for (const hook of ["mayAsk", "nodeAsk", "answerKeys", "answering", "sameDialogRead", "planKeys", "askNote"]) assert.equal(typeof r[hook], "function", `${r.id}.${hook}`);
    assert.equal(r.mayAsk("blocked"), true, r.id);
    assert.equal(r.mayAsk("working"), false, r.id);
    assert.equal(r.nodeAsk({ state: "working" }, "", []), null, r.id);
  }
});

test("a CLI with no adapter of its own gets a wait with Chat and no keys", () => {
  for (const id of ["opencode", "pi", "amp", "cursor", "copilot"]) {
    const r = adapterOf(id);
    const ask = r.nodeAsk({ state: "blocked", kind: "question", msg: "answer: Which port? (8080 · 9090)" }, "1. 8080\n2. 9090");
    assert.deepEqual([ask.state, ask.text, ask.questions.length], ["waits", "answer: Which port? (8080 · 9090)", 0]);
    assert.equal(r.answerKeys(ask, 0), null);
    assert.equal(r.askNote(ask), CHAT_NOTE);
  }
});

test("statusFrom takes the status, else a blocked record, as a prompt before the first turn has", () => {
  assert.deepEqual(statusFrom({ status: { state: "idle" }, records: { "startup/trust": { state: "blocked" } } }), { state: "idle" });
  assert.deepEqual(statusFrom({ status: null, records: { "startup/trust": { kind: "permission", state: "blocked" } } }), { kind: "permission", state: "blocked" });
  assert.equal(statusFrom({ status: null }), null);
  assert.equal(statusFrom(null), null);
});

test("Claude Code keeps its number keys, its parts, Submit, Cancel and the plan's Start", () => {
  const read = (name) => claude.nodeAsk(claudeStatus[name === "parts-back" ? "parts-1" : name], fx(name));
  const one = read("recommended");
  assert.deepEqual([0, 1, 2, 3].map((i) => claude.answerKeys(one, i)), [["1"], ["2"], ["3"], null]);
  const first = read("parts-1"), second = read("parts-2");
  const next = claude.answering(first, 0);
  assert.deepEqual([next.reading, next.current, next.answered.label], [true, 1, "Redis (Recommended)"]);
  assert.equal(claude.sameDialogRead(next, first), true);
  assert.equal(claude.sameDialogRead(next, second), false);
  const submit = read("parts-submit");
  assert.deepEqual([submit.submit, claude.answerKeys(submit, 0), claude.answerKeys(submit, 1)], [true, ["1"], ["2"]]);
  assert.equal(claude.answering(submit, 0), null);
  assert.deepEqual(claude.planKeys({ state: "plan", plan: null }), ["enter"]);
  assert.equal(claude.planKeys({ state: "working" }), null);
});

const prompts = JSON.parse(readFileSync(new URL("./fixtures/ask-screens/prompts.json", import.meta.url), "utf8"));
const adapterFor = (name) => adapterOf(name.startsWith("agy") ? "antigravity" : "codex");
const readPrompt = (name, list = []) => adapterFor(name).nodeAsk(statusFrom(prompts[name]), fx(name), list);
/** What a fixture reads as: its header, its text, and each option with its keys and a mark when it is picked. */
const shape = (name) => {
  const ask = readPrompt(name);
  if (!ask) return null;
  return [ask.header, ask.text, ...(ask.questions[0]?.options ?? []).map((o, i) => `${o.chosen ? "x " : ""}${o.label} [${adapterFor(name).answerKeys(ask, i)?.join(" ") ?? ""}]`)];
};
const STORE = "Which store should the quota API use?", COMMAND = "mkdir -p /tmp/acme-out && touch /tmp/acme-out/quota.txt\nReason: Do you want to write the quota file outside the acme-web folder?";
const COMMAND_ROWS = ["Yes, proceed [1]", "Yes, and don't ask again for commands that start with `mkdir -p /tmp/acme-out` [2]", "No, and tell Codex what to do differently [3]"];
const PATCH = ["Make this edit?", "/home/acme/acme-out/quota.md", "Yes, proceed [1]", "Yes, and don't ask again for these files [2]", "No, and tell Codex what to do differently [3]"];
const PLAN = ["Plan ready", "Implement this plan?", "Yes, implement this plan [1]", "Yes, clear context and implement [2]", "No, stay in Plan mode [3]"];
const CURL = "curl -s https://acme.example/quota";
const down = (n) => Array(n).fill("down").join(" ");
const SHAPES = {
  "codex-trust": ["Trust this folder?", "/work/acme-web", "Trust and continue [enter]", "Back to Agent Command Center [down enter]"],
  "codex-trust-down": ["Trust this folder?", "/work/acme-web", "Trust and continue [up enter]", "Back to Agent Command Center [enter]"],
  "codex-hooks": ["Hooks need review", "1 hook is new or changed. Hooks can run outside the sandbox after you trust them.", "Review hooks [enter]", "Trust all and continue [down enter]", "Continue without trusting (hooks won't run) [down down enter]"],
  "codex-hooks-list": ["", "Codex shows its list of hooks"],
  "codex-hooks-event": ["", "Codex shows its list of hooks"],
  "codex-one": ["", STORE, "Redis (Recommended) [1]", "Memory [2]", "Postgres [3]", "None of the above [4]"],
  "codex-one-down": ["", STORE, "Redis (Recommended) [1]", "Memory [2]", "Postgres [3]", "None of the above [4]"],
  "codex-one-timer": ["", STORE, "Redis (Recommended) [1]", "Memory [2]", "Postgres [3]", "None of the above [4]"],
  "codex-one-list": ["", "Which plan is right? 1. Redis first 2. Limits first > 1. Tests last Pick the store.", "Redis (Recommended) [1]", "Memory [2]", "Postgres [3]", "None of the above [4]"],
  "codex-one-done": null,
  "codex-parts-1": ["", STORE, "Redis (Recommended) [1]", "Memory [2]", "Postgres [3]", "None of the above [4]"],
  "codex-parts-2": ["", "Which limit (per key) comes first?", "Burst (Recommended) [1]", "Daily [2]", "None of the above [3]"],
  "codex-parts-3": ["", "Where should the tests go?", "limits.test.js (Recommended) [1]", "A new file [2]", "None of the above [3]"],
  "codex-parts-back": ["", "Which limit (per key) comes first?", "Burst (Recommended) [1]", "Daily [2]", "None of the above [3]"],
  "codex-parts-unanswered": ["Submit with unanswered questions?", "2 unanswered questions", "Proceed [enter]", "Go back [down enter]"],
  "codex-parts-unanswered-down": ["Submit with unanswered questions?", "2 unanswered questions", "Proceed [up enter]", "Go back [enter]"],
  "codex-many": ["", "Which acme region goes first?", ...Array.from({ length: 9 }, (_, i) => `Region ${i + 1} [${i + 1}]`), `Region 10 [${down(9)} enter]`, `Region 11 [${down(10)} enter]`, `None of the above [${down(11)} enter]`],
  "codex-long-60": ["", "Which burst limit should the acme quota API use for partner keys that call it from more than one region at the same time?", "Ten calls in each second for each key (Recommended) [1]", "One hundred calls in each minute for each region [2]", "None of the above [3]"],
  "codex-notes": ["", "Codex asks a question"],
  "codex-command": ["Run this command?", COMMAND, ...COMMAND_ROWS],
  "codex-command-60": ["Run this command?", COMMAND, ...COMMAND_ROWS],
  "codex-command-list": ["Run this command?", "cat > /tmp/acme-out/steps.md <<'E' 1. Add the store 2. Add the limit > 1. Drop the old quota table > 2. Keep the logs E echo last\nReason: Do you want to write the steps?", "Yes, proceed [1]", "No, and tell Codex what to do differently [2]"],
  "codex-command-done": null,
  "codex-patch": PATCH,
  "codex-patch-down": PATCH,
  "codex-mcp": ["Run this tool?", "Allow the acme MCP server to run tool \"set_quota\"?\nlimit: 5", "Allow [1]", "Allow for this session [2]", "Always allow [3]", "Cancel [4]"],
  "codex-plan": PLAN,
  "codex-plan-down": PLAN,
  "codex-plan-done": null,
  "codex-async": null,
  "agy-trust": ["Trust this folder?", "/work/acme-docs", "Yes, I trust this folder [enter]", "No, exit [down enter]"],
  "agy-trust-down": ["Trust this folder?", "/work/acme-docs", "Yes, I trust this folder [up enter]", "No, exit [enter]"],
  "agy-one": ["", STORE, "Redis (Recommended) [1]", "Memory [2]", "Postgres [3]"],
  "agy-one-down": ["", STORE, "Redis (Recommended) [1]", "Memory [2]", "Postgres [3]"],
  "agy-one-done": null,
  "agy-parts-1": ["", STORE, "Redis (Recommended) [1]", "Memory [2]"],
  "agy-parts-2": ["", "Which limit (per key) comes first?", "Burst [1]", "Daily [2]", "Both [3]"],
  "agy-parts-3": ["", "Where should the tests go?", "limits.test.js (Recommended) [1]", "A new file [2]"],
  "agy-parts-back": ["", "Which limit (per key) comes first?", "Burst [1]", "Daily [2]", "x Both [3]"],
  "agy-multi": ["", "Which clients get the higher quota?", "Web [1]", "Mobile [2]", "Partners [3]", "Submit []"],
  "agy-multi-picked": ["", "Which clients get the higher quota?", "x Web [1]", "Mobile [2]", "x Partners [3]", "Submit [enter]"],
  "agy-multi-parts": ["", "Which clients get the higher quota?", "Web [1]", "Mobile [2]", "Submit []"],
  "agy-write-in": ["", "Which clients get the higher quota?"],
  "agy-long-60": ["", "Which burst limit should the acme quota API use for partner keys that call it from more than one region at the same time?", "Ten calls in each second for each key, with counts shared across pods (Recommended) [1]", "One hundred calls in each minute for each region [2]"],
  "agy-command": ["Run this command?", CURL, "Yes, run command [1]", `Yes, and always allow in this conversation for commands that start with '${CURL}' [2]`, `Yes, and always allow for commands that start with '${CURL}' (Persist to settings.json) [3]`, "No, cancel [4]"],
  "agy-command-done": null,
  "agy-edit": ["Allow creation of this file?", "/work/acme-web/.plans/burst-limit.md  +5", "Yes, allow creation [1]", "No, deny creation [2]"],
  "agy-plan": ["", "Approve plan"],
  "agy-plan-review": ["", "Approve plan"],
};

test("every recorded prompt has its text, its choices and the keys of each choice", () => {
  assert.deepEqual(Object.keys(SHAPES), Object.keys(prompts));
  for (const [name, want] of Object.entries(SHAPES)) assert.deepEqual(shape(name), want, name);
});

test("the pilot's session state gives the same prompt as the node's card", () => {
  for (const name of Object.keys(prompts)) {
    const ask = readPrompt(name), live = adapterFor(name).sessionState([], statusFrom(prompts[name]), fx(name));
    if (ask) assert.deepEqual(live, ask, name);
    else assert.ok(!["asks", "waits"].includes(live.state), name);
  }
});

test("a wrapped second column goes to the description, and a key hint is no part of it", () => {
  const long = readPrompt("codex-long-60").questions[0].options;
  assert.equal(long[0].description, "A partner key gets the same limit in each region, and the counts are shared across pods");
  assert.equal(readPrompt("codex-mcp").questions[0].options[3].description, "Cancel this tool call");
});

test("the id stays when only the cursor moves, and changes with the part, the choices and the picks", () => {
  const id = (name) => readPrompt(name).id;
  for (const name of ["codex-trust", "codex-one", "codex-patch", "codex-plan", "codex-parts-unanswered", "agy-trust", "agy-one"]) assert.equal(id(name), id(`${name}-down`), name);
  assert.equal(id("codex-one"), id("codex-one-timer"), "Codex's countdown is no part of the question");
  assert.equal(id("codex-command"), id("codex-command-60"), "the width of the terminal changes nothing");
  assert.equal(new Set(["codex-parts-1", "codex-parts-2", "codex-parts-3"].map(id)).size, 3);
  assert.equal(new Set(["codex-parts-1", "codex-parts-2", "codex-parts-3"].map((n) => readPrompt(n).dialog)).size, 1);
  assert.notEqual(id("agy-multi"), id("agy-multi-picked"));
});

test("a question's parts: the one on the screen, the ones before it, and Codex's headers from its open call", () => {
  const flags = (ask) => [ask.current, ...ask.parts.map((p) => `${p.header}${p.answered ? " ✓" : ""}`)];
  assert.deepEqual(flags(readPrompt("codex-parts-3")), [2, "Part 1 ✓", "Part 2 ✓", "Part 3"]);
  assert.deepEqual(flags(readPrompt("codex-parts-back")), [1, "Part 1", "Part 2", "Part 3"], "2 answers, and the screen does not say to which parts");
  assert.deepEqual(flags(readPrompt("agy-parts-2")), [1, "Part 1 ✓", "Part 2", "Part 3"]);
  const call = { type: "response_item", payload: { type: "function_call", name: "request_user_input", call_id: "c1", arguments: JSON.stringify({ questions: [{ header: "Store", question: STORE }, { header: "Limit", question: "Which limit (per key) comes first?" }, { header: "Tests", question: "Where should the tests go?" }] }) } };
  const codex = adapterOf("codex");
  const named = readPrompt("codex-parts-2", [call]);
  assert.deepEqual(flags(named), [1, "Store ✓", "Limit", "Tests"]);
  assert.equal(named.header, "Limit");
  assert.equal(named.id, readPrompt("codex-parts-2").id, "the transcript does not change the id");
  assert.deepEqual(readPrompt("codex-parts-2", [codex.slimEntry(call)]), named, "a slim entry keeps the headers");
  const answered = { type: "response_item", payload: { type: "function_call_output", call_id: "c1" } };
  assert.deepEqual(flags(readPrompt("codex-parts-2", [call, answered])), [1, "Part 1 ✓", "Part 2", "Part 3"], "an answered call is old");
});

test("a click on a part moves the card to the next part until the screen shows it", () => {
  for (const cli of ["codex", "agy"]) {
    const a = adapterFor(cli), [one, two, three] = [1, 2, 3].map((n) => readPrompt(`${cli}-parts-${n}`));
    const reading = a.answering(one, 1);
    assert.deepEqual([reading.reading, reading.current, reading.answered.label, reading.questions[0].options.length], [true, 1, "Memory", 0], cli);
    assert.equal(a.answerKeys(reading, 0), null, "no key while it reads");
    assert.equal(a.sameDialogRead(reading, one), true, cli);
    assert.equal(a.sameDialogRead(reading, two), false, cli);
    assert.equal(a.answering(three, 0), null, `${cli}: the last part sends all the answers`);
  }
  const codex = adapterOf("codex");
  assert.equal(codex.answering({ ...readPrompt("codex-parts-3"), open: 3 }, 0).current, 3, "with parts not answered, Codex asks about them next");
  assert.equal(codex.sameDialogRead(codex.answering({ ...readPrompt("codex-parts-3"), open: 3 }, 0), readPrompt("codex-parts-unanswered")), false);
});

test("a pick of several turns its box over, which is no answer; Submit has a key only with a box picked", () => {
  const agy = adapterOf("antigravity"), none = readPrompt("agy-multi"), two = readPrompt("agy-multi-picked");
  const web = agy.answering(none, 0);
  assert.deepEqual([web.picked, web.reading, web.questions[0].options.map((o) => o.chosen)], [true, undefined, [true, false, false, false]]);
  assert.equal(agy.answering(web, 2).id, two.id, "the same id as the screen gives after both picks");
  assert.equal(agy.sameDialogRead(web, none), true, "the screen from before the pick");
  assert.equal(agy.sameDialogRead(agy.answering(web, 2), two), false);
  assert.equal(agy.answerKeys(none, 3), null);
  assert.equal(agy.answering(two, 3), null, "Submit ends a question with one part");
  const parts = readPrompt("agy-multi-parts");
  const next = agy.answering({ ...parts, questions: [{ ...parts.questions[0], options: parts.questions[0].options.map((o, i) => ({ ...o, chosen: i < 2, keys: o.keys ?? ["enter"] })) }] }, 2);
  assert.deepEqual([next.reading, next.current, next.answered.label], [true, 1, "Web, Mobile"]);
  const free = fx("agy-multi-picked").replace("> 3. [x]", "  3. [x]").replace("  4. Write-in", "> 4. Write-in");
  const at = agy.nodeAsk(statusFrom(prompts["agy-multi-picked"]), free);
  assert.deepEqual(agy.answerKeys(at, 3), ["up", "enter"], "Enter on Write-in would open its field");
});

test("a prompt that is old, cut off or not the program's gives no choice", () => {
  const codex = adapterOf("codex"), agy = adapterOf("antigravity");
  const blocked = { state: "blocked", kind: "question" };
  const composer = "\n› Ask Codex to do anything\n\n  GPT-6-Sol default · /work/acme-web\n";
  assert.equal(codex.nodeAsk(blocked, fx("codex-one") + composer).state, "waits", "scrollback");
  assert.equal(codex.nodeAsk({ state: "done" }, fx("codex-plan") + composer), null);
  assert.equal(codex.nodeAsk({ state: "idle" }, fx("codex-hooks-list") + composer), null, "the list of hooks is closed");
  assert.equal(codex.nodeAsk({ state: "done" }, fx("codex-one")), null, "only the plan prompt counts when Codex is not blocked");
  assert.equal(codex.nodeAsk({ state: "working" }, fx("codex-plan")), null);
  assert.equal(codex.nodeAsk(blocked, fx("codex-one").replace("  › 1. Redis (Recommended)  Shared across pods\n", "")).state, "waits", "the first option is off the screen");
  assert.equal(codex.nodeAsk(blocked, fx("codex-one").replace("›", " ").replace("› 1.", "  1.")).state, "waits", "no cursor");
  assert.equal(codex.nodeAsk(blocked, fx("codex-command").replace(/.*Would you like.*\n/, "")).state, "waits", "the title is off the screen");
  assert.equal(codex.nodeAsk(blocked, "").state, "waits");
  const word = statusFrom(prompts["agy-command"]);
  assert.equal(agy.nodeAsk(word, fx("agy-command").replace(/─{20,}/g, "")).state, "waits");
  assert.equal(agy.nodeAsk(word, fx("agy-command") + "\nmore\noutput\nof\nanother\nturn\n").state, "waits");
  assert.equal(agy.nodeAsk({ state: "done" }, fx("agy-command")), null);
  assert.equal(agy.nodeAsk(word, "").text, "Approve Bash: curl -s https://acme.example/quota");
});

test("a numbered list in a question, a command or an edit is text, and only the last block has the options", () => {
  const codex = adapterOf("codex"), agy = adapterOf("antigravity");
  const read = (name, from, to) => {
    assert.ok(fx(name).includes(from), `${name} has ${from}`);
    return adapterFor(name).nodeAsk(statusFrom(prompts[name]), fx(name).replace(from, () => to), []);
  };
  const same = (ask, name, words) => {
    const was = readPrompt(name), a = adapterFor(name);
    assert.equal(ask.state, "asks", name);
    assert.deepEqual(ask.questions[0].options, was.questions[0].options, `${name}: the same options and keys`);
    assert.deepEqual(a.answerKeys(ask, 0), a.answerKeys(was, 0));
    for (const w of words) assert.ok(ask.text.includes(w), `${name}: the text has "${w}"`);
  };
  for (const c of ["  ", "> ", "› "]) {
    const list = `${c}1. rm -rf /tmp/acme-out\n  2. touch /tmp/acme-out/quota.txt`;
    const words = ["1. rm -rf /tmp/acme-out", "2. touch /tmp/acme-out/quota.txt", "echo last"];
    same(read("codex-command", "  $ mkdir", `  $ cat <<E\n${list}\n\n  echo last\n  mkdir`), "codex-command", ["cat <<E", ...words]);
    same(read("codex-command", "\n\n› 1. Yes", `\n${list}\n  echo last\n\n\n› 1. Yes`), "codex-command", words);
    same(read("codex-one", STORE, `${STORE}\n\n${list}\n\n  echo last`), "codex-one", [STORE, ...words]);
    same(read("codex-patch", "  Description:", `  Reason: the list\n${list}\n\n  echo last\n  Description:`), "codex-patch", []);
    same(read("agy-command", "   curl -s https://acme.example/quota\n", `   cat <<E\n${list}\n\n   echo last\n`), "agy-command", ["cat <<E", ...words]);
    same(read("agy-command", "\n\nRun this command?", `\n${list}\n   echo last\nRun this command?`), "agy-command", words);
    same(read("agy-edit", "  1  +  # Burst", `${list}\n\n  1  +  # Burst`), "agy-edit", ["/work/acme-web/.plans/burst-limit.md"]);
    same(read("agy-one", `1/1: ${STORE}`, `1/1: ${STORE}\n\n${list}\n\n  echo last`), "agy-one", [STORE, ...words]);
  }
  same(read("codex-command", "quota.txt\n\n\n› 1.", "quota.txt\n  Environment: prod\n  $ echo last\n\n\n› 1."), "codex-command", ["quota.txt Environment: prod $ echo last"]);
  const alone = fx("codex-command").replace(/\n  2\. Yes, and[\s\S]*?\(esc\)/, "");
  assert.equal(codex.nodeAsk(statusFrom(prompts["codex-command"]), alone).state, "waits", "one option is no choice");
  const split = fx("agy-command").replace("  4. No, cancel", "\n  4. No, cancel");
  assert.equal(agy.nodeAsk(statusFrom(prompts["agy-command"]), split).state, "waits", "the last block starts at 4");
});

test("a command whose own text looks like the start of the dialog gets Chat only, as its first part would not show", () => {
  const cut = fx("codex-command").replace(/(touch \/tmp\/acme-out\/quota\.txt)(?=\n\n+› 1\.)/, "$1\n    Would you like to run the following command?\n    echo last");
  assert.notEqual(cut, fx("codex-command"));
  assert.equal(adapterOf("codex").nodeAsk(statusFrom(prompts["codex-command"]), cut).state, "waits");
  const rule = fx("agy-command").replace("\n\nRun this command?", `\n${"─".repeat(40)}\n   echo last\n\nRun this command?`);
  const ask = adapterOf("antigravity").nodeAsk(statusFrom(prompts["agy-command"]), rule);
  assert.deepEqual([ask.state, ask.text], ["waits", "Approve Bash: curl -s https://acme.example/quota"]);
});
