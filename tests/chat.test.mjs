import { test } from "node:test";
import assert from "node:assert/strict";
import { projectDir } from "../mods/agent-flows/chat.js";

test("projectDir is the folder name Claude Code gives a working folder", () => {
  assert.equal(projectDir("/Users/me/code/acme-api"), "-Users-me-code-acme-api");
  assert.equal(projectDir("/w/.worktrees/af-feature-13"), "-w--worktrees-af-feature-13");
});

test("endedAgo and endedWords say when the runner ended an agent", async () => {
  const { endedAgo, endedWords } = await import("../mods/agent-flows/chat.js");
  const now = 10 * 24 * 3600000;
  assert.equal(endedAgo(0, now), "");
  assert.equal(endedAgo(now - 20000, now), "just now");
  assert.equal(endedAgo(now - 5 * 60000, now), "5 min ago");
  assert.equal(endedAgo(now - 2 * 3600000, now), "2 h ago");
  assert.equal(endedAgo(now - 24 * 3600000, now), "1 day ago");
  assert.equal(endedAgo(now - 3 * 24 * 3600000, now), "3 days ago");
  assert.equal(endedWords(now - 2 * 3600000, now), "■ ended 2 h ago · opened again from its session");
  assert.equal(endedWords(0, now, false), "■ ended");
});

test("inChat: a terminal that an open chat shows, or that a chat holds while it opens, by address or name", async () => {
  const { chatClosed, chatName, chatOpened, holdChat, inChat, HOLD_MS } = await import("../mods/agent-flows/chat.js");
  assert.equal(chatName({ number: 14 }, "Builder.2"), "af-14-builder-2");
  const long = ["one", "two"].map((x) => chatName({ number: 14 }, `builder-of-the-billing-service-${x}`));
  assert.ok(long.every((n) => /^[a-z0-9_-]{32}$/.test(n)), "cut to hc's 32 characters");
  assert.notEqual(long[0], long[1], "two long ids that start the same get two names");
  chatOpened("o9", "t4");
  assert.ok(inChat({ address: "t4", name: "x" }));
  chatClosed("o9");
  assert.ok(!inChat({ address: "t4", name: "x" }));
  holdChat("af-14-builder", 1000);
  assert.ok(inChat({ address: "t8", name: "af-14-builder" }, 1000 + HOLD_MS - 1));
  assert.ok(!inChat({ address: "t8", name: "af-14-builder" }, 1000 + HOLD_MS));
});
