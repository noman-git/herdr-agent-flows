import { test } from "node:test";
import assert from "node:assert/strict";
import { TEMPLATES, fireReport, legacyPorts, needsOf, outputsOf, reportOf, titleOf } from "../mods/agent-flows/templates.js";

const wires = (verifier = TEMPLATES.verifier) => verifier.outputs.map((o) => ({ name: o.name, type: o.type, when: o.when }));

test("a Verifier's report sends the wire whose condition holds: the PR on approval, the items on changes", () => {
  assert.deepEqual(fireReport({ approved: "https://github.com/acme/api/pull/482" }, wires()), { fired: [{ name: "approved", value: "https://github.com/acme/api/pull/482" }] });
  assert.deepEqual(fireReport({ changes: [" Add a test for 429 ", ""] }, wires()), { fired: [{ name: "changes", value: ["Add a test for 429"] }] });
  assert.deepEqual(fireReport({ changes: "One fix" }, wires()), { fired: [{ name: "changes", value: ["One fix"] }] });
});

test("a report that does not give what its wires carry is a problem, not a value", () => {
  assert.match(fireReport({ changes: [] }, wires()).problem, /"changes" has no items/);
  assert.match(fireReport({ other: 1 }, wires()).problem, /none of the wires: "approved", "changes"/);
  assert.match(fireReport({ pr: "acme#482" }, [{ name: "pr", type: "pr", when: "" }]).problem, /not the URL of a pull request/);
  assert.match(fireReport({}, [{ name: "plan", type: "plan", when: "" }]).problem, /no "plan"/);
  assert.match(fireReport([], []).problem, /not a JSON object/);
  assert.deepEqual(fireReport({}, []), { fired: [] });
});

test("a wire with no condition must be in the report; one with a condition only when it holds", () => {
  const two = [{ name: "plan", type: "plan", when: "" }, { name: "api notes", type: "text", when: "the plan changes an endpoint" }];
  assert.deepEqual(fireReport({ plan: ".plans/x.md" }, two), { fired: [{ name: "plan", value: ".plans/x.md" }] });
  assert.match(fireReport({ "api notes": "GET /v1/limits" }, two).problem, /no "plan"/);
});

test("the report form has one key per wire, and says to leave out a wire whose condition does not hold", () => {
  assert.equal(reportOf([{ name: "pr", type: "pr", when: "" }]), '{\n  "pr": "<URL of the pull request>"\n}');
  assert.equal(reportOf(wires()), '{\n  "approved": "<URL of the pull request>",\n  "changes": ["<one item>"]\n}\n\nLeave out a wire whose condition does not hold.');
  assert.equal(reportOf([]), "{}");
});

test("each node has its template's outputs, what it needs, and its title", () => {
  assert.deepEqual(outputsOf({ kind: "agent", template: "verifier" }).map((o) => [o.name, o.type, o.when]), [["approved", "pr", "you approve"], ["changes", "changes", "you ask for changes"]]);
  assert.deepEqual(outputsOf({ kind: "gate" }), []);
  assert.equal(needsOf({ kind: "agent", template: "verifier" }), "pr");
  assert.equal(needsOf({ kind: "end" }), "pr");
  assert.equal(needsOf({ kind: "agent", template: "builder" }), null);
  assert.equal(titleOf({ kind: "agent", template: "verifier" }), "Verifier");
  assert.equal(titleOf({ kind: "gate", title: "Lead's OK" }), "Lead's OK");
});

test("a version 1 node's ports come from its template, or from a custom agent's own list", () => {
  assert.deepEqual(legacyPorts({ kind: "agent", template: "builder" }).inputs.map((p) => [p.name, p.required]), [["task", true], ["changes", false]]);
  assert.deepEqual(legacyPorts({ kind: "agent", template: "custom", inputs: [{ name: "x", type: "pr", required: false }], outputs: [{ name: "y", type: "text" }] }), { inputs: [{ name: "x", type: "pr", required: false }], outputs: [{ name: "y", type: "text" }] });
  assert.equal(legacyPorts({ kind: "agent", template: "nope" }), null);
});
