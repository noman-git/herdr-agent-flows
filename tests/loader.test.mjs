import { test } from "node:test";
import assert from "node:assert/strict";
import { calls, reset } from "herdr";

test("the Herdr-facing files load in Node, with the stubs in place of Herdr's own modules", async () => {
  for (const name of ["files", "session", "runner", "nodedialog", "newcanvas", "chatdialog", "editor", "settings", "pilotview", "main"]) {
    const mod = await import(`../mods/agent-flows/${name}.js`);
    assert.ok(Object.keys(mod).length, `${name}.js exports nothing`);
  }
});

test("the herdr stub logs each call and takes a test's answer", async () => {
  const { host, exec } = await import("herdr");
  reset();
  host.exec = async () => ({ code: 3, stdout: "", stderr: "" });
  assert.equal((await exec("/bin/true", [])).code, 3);
  assert.deepEqual(calls, [["exec", "/bin/true", []]]);
  reset();
});
