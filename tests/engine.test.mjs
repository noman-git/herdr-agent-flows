import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("../mods/agent-flows/", import.meta.url);

test("the mod's files use no Node-only globals, which Herdr's engine does not have", () => {
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".js"))) {
    const text = readFileSync(new URL(name, dir), "utf8");
    for (const word of ["structuredClone", "require(", "process.env", "setTimeout", "Buffer."]) assert.ok(!text.includes(word), `${name} uses ${word}`);
  }
});
