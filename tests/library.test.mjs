import { test } from "node:test";
import assert from "node:assert/strict";
import { branchOf, canvasNameProblem, canvasTab, canvasTabs, findSpace, freeSlug, inSpace, recentFolders, runSpace, slugOf, spaceDir } from "../mods/agent-flows/library.js";

const api = { name: "api", folder: "/w/acme-api" };
const web = { name: "web", folder: "/w/acme-web" };

const list = [
  { slug: "alpha", source: "yours" },
  { slug: "beta", source: "yours" },
  { slug: "fix", source: "example" },
];

test("inSpace matches by name, else by folder when no open space has the name", () => {
  assert.equal(inSpace(api, api, [api, web]), true);
  assert.equal(inSpace(api, web, [api, web]), false);
  const renamed = { name: "backend", folder: "/w/acme-api" };
  assert.equal(inSpace(api, renamed, [renamed, web]), true);
  assert.equal(inSpace(api, { name: "copy", folder: "/w/acme-api" }, [api, { name: "copy", folder: "/w/acme-api" }]), false);
  assert.equal(inSpace(null, api, [api]), false);
});

test("freeSlug adds a number when the slug is taken", () => {
  assert.equal(freeSlug("fix", []), "fix");
  assert.equal(freeSlug("fix", ["fix", "fix-2"]), "fix-3");
});

test("runSpace finds the workflow's open space, else names the closed one, else none", () => {
  const open = [{ id: "s1", name: "api", folder: "/w/acme-api" }, { id: "s2", name: "web", folder: "/w/acme-web" }];
  assert.deepEqual(runSpace({ space: api }, open), { id: "s1", name: "api", folder: "/w/acme-api" });
  assert.deepEqual(runSpace({ space: { name: "shop" }, folder: "/w/acme-shop" }, open), { id: null, name: "shop", folder: "/w/acme-shop" });
  assert.deepEqual(runSpace({ space: { name: "docs" }, folder: "/w/acme-api" }, open, { exact: true }), { id: null, name: "docs", folder: "/w/acme-api" });
  assert.equal(runSpace({}, open), null);
});

test("a canvas's tab is the tab named after it in its space", () => {
  const open = [{ name: "api", tabs: [{ id: "t1", name: "zsh" }, { id: "t2", name: "Checkout work" }] }, { name: "web", tabs: [{ id: "t3", name: "Checkout work" }] }];
  assert.equal(canvasTab(open, { name: "Checkout work", space: { name: "api" } }).id, "t2");
  assert.equal(canvasTab(open, { name: "Checkout work", space: { name: "docs" } }), null);
  assert.equal(canvasTab(open, { name: "Other", space: { name: "api" } }), null);
});

test("a canvas's tabs are all the tabs named after it in its space, in tab order", () => {
  const open = [{ name: "api", tabs: [{ id: "t1", name: "Checkout work" }, { id: "t2", name: "zsh" }, { id: "t3", name: "Checkout work" }] }, { name: "web", tabs: [{ id: "t4", name: "Checkout work" }] }];
  assert.deepEqual(canvasTabs(open, { name: "Checkout work", space: { name: "api" } }).map((t) => t.id), ["t1", "t3"]);
  assert.equal(canvasTab(open, { name: "Checkout work", space: { name: "api" } }).id, "t1");
  assert.deepEqual(canvasTabs(open, { name: "Checkout work", space: { name: "docs" } }), []);
});

test("a new canvas gets a file name, the space's folder first, and a name no tab has", () => {
  assert.equal(slugOf("Checkout work!"), "checkout-work");
  assert.equal(slugOf("***"), "canvas");
  assert.deepEqual(recentFolders("/w/acme-api", [{ folder: "/w/acme-web" }, { folder: "/w/acme-api" }, { folder: "" }]), ["/w/acme-api", "/w/acme-web"]);
  const space = { name: "api", tabs: [{ name: "zsh" }] };
  assert.equal(canvasNameProblem(" ", space), "Give the canvas a name.");
  assert.equal(canvasNameProblem("zsh", space), "A tab in api is already called zsh.");
  assert.equal(canvasNameProblem("Checkout work", space), "");
});

test("spaceDir takes the space's folder, else its first terminal's folder that is not home", () => {
  const space = { folder: "/Users/me", tabs: [{ id: "t1" }, { id: "t2" }] };
  const panes = [
    { tab: "t1", terminal: null, mod: "agent-flows", cwd: null },
    { tab: "t1", terminal: "a", cwd: "/Users/me" },
    { tab: "t2", terminal: "b", cwd: "/Users/me/code/acme-api/src" },
  ];
  assert.equal(spaceDir(space, panes, "/Users/me"), "/Users/me/code/acme-api/src");
  assert.equal(spaceDir({ ...space, folder: "/w/acme-web" }, panes, "/Users/me"), "/w/acme-web");
  assert.equal(spaceDir({ ...space, folder: "" }, [], "/Users/me"), "/Users/me");
  assert.equal(spaceDir(null, panes, "/Users/me"), "");
});

test("findSpace picks the space by id, then the one of that name with the canvas folder or its tab, then the first", () => {
  const open = [
    { id: "s1", name: "api", folder: "/w/old-api", tabs: [{ name: "zsh" }] },
    { id: "s2", name: "api", folder: "/w/acme-api", tabs: [{ name: "Checkout work" }] },
    { id: "s3", name: "web", folder: "/w/acme-web", tabs: [] },
  ];
  assert.equal(findSpace({ name: "api", id: "s1" }, open, "/w/acme-api").id, "s1");
  assert.equal(findSpace({ name: "api", id: "gone" }, open, "/w/acme-api").id, "s2");
  assert.equal(findSpace({ name: "api" }, open, "/w/other", "Checkout work").id, "s2");
  assert.equal(findSpace({ name: "api" }, open).id, "s1");
  assert.equal(findSpace({ name: "docs" }, open), null);
  assert.equal(canvasTab(open, { name: "Checkout work", folder: "/w/other", space: { name: "api" } })?.name, "Checkout work");
});

test("one slugOf with the fallback as an argument, and one uuid in the form Claude Code takes", async () => {
  const { slugOf, uuid } = await import("../mods/agent-flows/library.js");
  assert.equal(slugOf("Acme API!"), "acme-api");
  assert.equal(slugOf("★★★"), "canvas");
  assert.equal(slugOf("★★★", "run"), "run");
  assert.match(uuid(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const { readFileSync, readdirSync } = await import("node:fs");
  const dir = new URL("../mods/agent-flows/", import.meta.url);
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".js") && n !== "library.js")) {
    const text = readFileSync(new URL(name, dir), "utf8");
    assert.doesNotMatch(text, /const (slugOf|uuid) =/, `${name} has its own copy`);
  }
});

test("a run's branch names the work in its request, with the run's number", () => {
  const plan = {
    "The login page crashes on an empty password": "fix/login-page-crashes-on-empty-password-42",
    "Bugs in the login redirect": "fix/bugs-in-login-redirect-42",
    "The login test is failing": "fix/login-test-is-failing-42",
    "The quota API returns the wrong limit": "fix/quota-api-returns-wrong-limit-42",
    "Stop Acme from sending two emails": "fix/stop-acme-from-sending-two-emails-42",
    "Let users export a report as CSV": "feature/let-users-export-report-as-csv-42",
    "Show the plan name in the header": "feature/show-plan-name-in-header-42",
    "Remove the old login banner": "feature/remove-old-login-banner-42",
    "Update the API docs": "chore/update-api-docs-42",
    "Fix the account password limit": "fix/account-password-limit-42",
    "Add a stop button to the run card": "feature/stop-button-to-run-card-42",
    "Add a CSV export to the reports page. The button goes next to Print. When the export fails, show a toast.": "feature/csv-export-to-reports-page-42",
  };
  for (const [text, branch] of Object.entries(plan)) assert.equal(branchOf(text, 42), branch, text);
});

test("the prefix of a run's branch: a label sets it, and only the first sentence counts", () => {
  const rows = {
    "fix: login redirect": "fix/login-redirect-42",
    "chore: fix the build": "chore/fix-build-42",
    "Feature: Fix button": "feature/fix-button-42",
    "Please can you fix: the login page": "fix/login-page-42",
    "Can you please add a banner?": "feature/banner-42",
    "- Repair the login page": "fix/login-page-42",
    "Create a report": "feature/report-42",
    "Rename the plan": "feature/rename-plan-42",
    "Add error tests": "chore/add-error-tests-42",
    "Export CSV. Fix login.": "feature/export-csv-42",
    "Fixture data for the plan": "feature/fixture-data-for-plan-42",
    "Move to v1.2 of the API": "feature/move-to-v1-2-of-api-42",
  };
  for (const [text, branch] of Object.entries(rows)) assert.equal(branchOf(text, 42), branch, text);
});

test("a run's branch leaves out paths, addresses and long ids, and goes to the next line that names work", () => {
  const rows = {
    "Fix src/login.js redirect for ann@acme.test at www.acme.test": "fix/redirect-for-at-42",
    "Use C:\\acme\\app key sk1234567890abcdefghijkl now": "feature/use-key-now-42",
    "Keep abcdefghijklmnopqrstuvwxyz and 12345678901234567890": "feature/keep-abcdefghijklmnopqrstuvwxyz-and-1234-42",
    "https://acme.test/1\n\nThe login page crashes": "fix/login-page-crashes-42",
    "Fix\nAdd a banner": "feature/banner-42",
    "Fix.\r\nUpdate the docs\r\n": "chore/update-docs-42",
    "★★★": "feature/request-42",
    "https://acme.test/fix": "feature/request-42",
  };
  for (const [text, branch] of Object.entries(rows)) assert.equal(branchOf(text, 42), branch, text);
  const long = branchOf("Synchronize organization subscription entitlements everywhere immediately", 42);
  assert.equal(long, "feature/synchronize-organization-subscription-en-42");
  assert.equal(branchOf("Aaaaaaaaaaaaa bbbbbbbbbbbbb ccccccccccc dddd", 42), "feature/aaaaaaaaaaaaa-bbbbbbbbbbbbb-ccccccccccc-42", "no hyphen is left at the cut");
  for (const blank of ["", " \n\t", null, undefined]) assert.equal(branchOf(blank, 42), "");
  assert.notEqual(branchOf("Fix the login", 42), branchOf("Fix the login", 43), "the same title twice");
});
