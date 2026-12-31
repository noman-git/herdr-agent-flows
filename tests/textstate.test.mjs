// What the mod does with a text state that Herdr released (see textstate.js).

import { test } from "node:test";
import assert from "node:assert/strict";
import { Input, InputState, Textarea, TextareaState } from "gpui-base";
import { TextFields, drawInput, drawTextarea, ifLive, isDead, isReleased, setText, textIn } from "../mods/agent-flows/textstate.js";

const errorOf = (use) => { try { use(); } catch (e) { return e; } return null; };

for (const [kind, State, Field] of [["input", InputState, Input], ["textarea", TextareaState, Textarea]]) {
  test(`each call on a released ${kind} throws Herdr's text, which the mod knows, and a second release gives false`, () => {
    const st = State.new({});
    assert.equal(st.release(), true);
    assert.equal(st.release(), false);
    const short = `${kind} state has been released`;
    const calls = {
      new: [() => Field.new(st), `this ${short} and can no longer be rendered`],
      value: [() => st.value(), `this ${short}`],
      set_value: [() => st.set_value("x"), `this ${short}`],
      on: [() => st.on("change", () => {}), `this ${short}`],
      focus: [() => st.focus(), `this ${short}`],
      replace: [() => st.replace("x"), short],
      selected_range: [() => st.selected_range(), short],
    };
    for (const [name, [use, text]] of Object.entries(calls)) {
      const e = errorOf(use);
      assert.deepEqual([name, e?.constructor, e?.message], [name, TypeError, text]);
      assert.equal(isReleased(e), true);
      assert.equal(ifLive(use, "other"), "other");
    }
  });
}

test("another error of a text state goes on", () => {
  const odd = new TypeError("the runtime has shut down"), st = { value() { throw odd; }, set_value() { throw odd; } };
  assert.equal(isReleased(new Error("this input state has been released")), false, "Herdr throws a TypeError");
  for (const use of [() => ifLive(() => { throw odd; }), () => isDead(st), () => textIn(st), () => setText(st, "x")]) assert.equal(errorOf(use), odd);
});

test("a field that lives reads, writes and draws; a released one gives the other value", () => {
  const st = InputState.new({}), area = TextareaState.new({});
  assert.deepEqual([setText(st, "acme"), textIn(st), isDead(st)], [true, "acme", false]);
  assert.equal(drawInput(st, () => "hint").kind, "input");
  assert.equal(drawTextarea(area, () => "hint").kind, "textarea");
  st.release();
  area.release();
  assert.deepEqual([setText(st, "acme"), textIn(st), isDead(st), drawInput(st, () => "hint"), drawTextarea(area, () => "hint")], [false, "", true, "hint", "hint"]);
});

test("mend() makes only the released field again, with its last text and its handlers, and the old state's handlers do nothing", () => {
  const at = {}, fields = new TextFields(at), said = [];
  fields.add("name", () => InputState.new({ placeholder: "Name" }), { change: (text) => said.push(text), submit: () => said.push("submit") }, "acme");
  fields.add("note", () => InputState.new({ placeholder: "Note" }));
  const { name, note } = at;
  name.set_value("acme-api");
  name.handlers.change(null, {});
  assert.deepEqual([fields.mend(), fields.read("name")], [[], "acme-api"]);
  name.release();
  said.length = 0;
  assert.doesNotThrow(() => name.handlers.change(null, {}), "a change between the release and the repair");
  assert.deepEqual([said, fields.dead(), fields.read("name"), fields.last("name")], [[], ["name"], null, "acme-api"]);
  assert.deepEqual(fields.mend(), ["name"]);
  assert.deepEqual([at.name === name, at.note === note, at.name.value()], [false, true, "acme-api"]);
  said.length = 0;
  name.handlers.submit();
  name.handlers.change(null, {});
  assert.deepEqual(said, []);
  at.name.handlers.submit();
  assert.deepEqual(said, ["submit"]);
  fields.set("name", "web");
  at.name.release();
  fields.mend();
  assert.equal(at.name.value(), "web");
  fields.release();
  assert.deepEqual([at.name.released, at.note.released, fields.mend()], [true, true, []]);
});
