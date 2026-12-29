// A runner on real files and real git in a temporary folder, for the tests of the runs' branches: a repository of the
// acme API at `<box>/w/acme-api` with one commit on main, and its origin, a bare repository. No agent program starts.

import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { host, reset } from "herdr";
import { Runner } from "../../mods/agent-flows/runner.js";

const quick = JSON.parse(readFileSync(new URL("../../mods/agent-flows/examples/quick-fix.json", import.meta.url), "utf8"));
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "Acme", GIT_AUTHOR_EMAIL: "dev@acme.test", GIT_COMMITTER_NAME: "Acme", GIT_COMMITTER_EMAIL: "dev@acme.test" };
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[name];

/**
 * The world of one test. `git(...args)` runs git in the repository; `calls` has each git call of the runner, as its
 * arguments joined by spaces. `before(args)`, when a test sets it, runs before each of them, and may give the answer.
 */
export function gitWorld(t) {
  reset();
  const box = realpathSync(mkdtempSync(`${tmpdir()}/agent-flows-git-`));
  t.after(() => { reset(); rmSync(box, { recursive: true, force: true }); });
  const repo = `${box}/w/acme-api`, origin = `${box}/origin.git`, data = `${box}/data`;
  const sh = (cwd, args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  mkdirSync(repo, { recursive: true });
  mkdirSync(`${data}/workflows`, { recursive: true });
  mkdirSync(`${data}/runs`, { recursive: true });
  sh(box, ["init", "--quiet", "--bare", "-b", "main", origin]);
  sh(repo, ["init", "--quiet", "-b", "main"]);
  sh(repo, ["commit", "--quiet", "--allow-empty", "-m", "Add the API"]);
  sh(repo, ["remote", "add", "origin", origin]);
  sh(repo, ["push", "--quiet", "-u", "origin", "main"]);
  const w = { box, repo, origin, data, calls: [], before: null, git: (...args) => sh(repo, args), sh };
  w.canvas = (over = {}) => {
    const canvas = { ...quick, name: "API", folder: repo, space: { name: "api", id: "s1" }, ...over };
    writeFileSync(`${data}/workflows/api.json`, JSON.stringify(canvas));
    return canvas;
  };
  w.canvas();
  host.home = () => `${box}/home`;
  host.spaces = () => [{ id: "s1", name: "api", folder: repo, machine: null, active: true, tabs: [] }];
  host.readTextFile = async (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);
  host.writeTextFile = async (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); return null; };
  host.exec = async (bin, args = [], opts = {}) => {
    if (bin === "git") {
      w.calls.push(args.join(" "));
      const answer = await w.before?.(args);
      if (answer) return answer;
    }
    return new Promise((ok) => execFile(bin, args, { cwd: opts.cwd, env, encoding: "utf8" }, (e, stdout, stderr) => ok({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, stdout, stderr: stderr || (e && !stdout ? e.message : "") })));
  };
  w.runner = () => Object.assign(new Runner({ dataDir: data, modDir: `${box}/mod` }), { cx: { sleep: () => new Promise((ok) => setImmediate(ok)) } });
  w.saved = (id) => JSON.parse(readFileSync(`${data}/runs/${id}.json`, "utf8"));
  w.save = (run) => writeFileSync(`${data}/runs/${run.id}.json`, JSON.stringify(run));
  w.brief = (id, round = 1, at = null) => readFileSync(`${at ?? w.saved(id).worktree}/.agent-flows/${id}/builder-${round}.md`, "utf8");
  w.branches = () => sh(repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads/"]).split("\n").filter(Boolean);
  return w;
}
