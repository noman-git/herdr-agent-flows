// The pull requests of the runs as every view shows them, and the reads that keep them current: one job at a time, in
// the background, for the runs of a canvas that shows. No view and no runner pass waits for a job, and a job never
// changes a run. What GitHub said is kept in <data>/pr-cache.json, so a merged or closed pull request is read once.

import { exec } from "herdr";
import { readText, writeText } from "./files.js";
import { ACTIVE, pathsOf } from "./run.js";
import { addPrs, noteOf, originOf, ownBranches, prKey, prUrl, savedPrs, targetsOf, withRepo } from "./prs.js";
import { BATCH, branchKey, lookup, prStatus } from "./prgithub.js";
import { GONE, stepsWhile } from "./queue.js";

/** How often an open pull request is read while its canvas shows. */
export const POLL_MS = 60000;
/** How long one `gh` call may take, and a job, after which its late answers count for nothing. */
const GH_MS = 30000;
export const JOB_MS = 45000;
/** The longest wait after failed reads; it starts at POLL_MS and doubles. A rate limit has its own time. */
const BACKOFF_MAX_MS = 600000;
const LIMIT_MAX_MS = 3600000;
/** How many old runs' briefs one job reads. */
const OLD_RUNS = 10;
/** The most pull requests, and branches, that the file keeps: the ones read last. */
const KEEP = 2000;

const final = (rec) => rec?.state === "MERGED" || rec?.state === "CLOSED";
const backoff = (fails) => Math.min(POLL_MS * 2 ** (fails - 1), BACKOFF_MAX_MS);
/** Whether a saved time to read again has come; one further off than any backoff is from another clock. */
const isDue = (x, now) => !x?.next || x.next <= now || x.next > now + BACKOFF_MAX_MS;

/** What a run's branch search depends on: new work, which starts or ends a round, and the run's end. */
const stampOf = (run) => `${ACTIVE.includes(run.status) ? "" : run.status}|${Object.values(run.nodes ?? {}).map((n) => `${n.round ?? 0}${n.state === "done" ? "d" : ""}`).join(",")}`;

export class PrCache {
  constructor({ path, replaced = () => false }) {
    this.path = path;
    this.replaced = replaced;
    /** Moves with each change of what the views show. */
    this.version = 0;
    this.loaded = false;
    this.clear();
    /** The GitHub repo of each folder's origin: {origin}, or {next, fails} after a read that failed. */
    this.origins = new Map();
    this.job = null;
    this.fails = 0;
    /** No GitHub read starts before this time. */
    this.pause = 0;
    /** How many pull requests and branches the next query asks for: half as many after a failed one. */
    this.size = BATCH;
    /** Why the last read failed, or "". */
    this.problem = "";
    /** The pull requests that each run object names, as runs change only by a new object. */
    this.named = new WeakMap();
  }

  clear() {
    this.prs = {};
    this.branches = {};
    this.recovered = {};
  }

  /** The pull requests of the run's own file, before their repos are known. */
  namedBy(run) {
    let list = this.named.get(run);
    if (!list) this.named.set(run, (list = run.prs ?? savedPrs(run)));
    return list;
  }

  /** The searches for a run's own branches; none while its repo is not known, or when it has no branch of its own. */
  branchOf(run, own) {
    const origin = this.origins.get(run.repo)?.origin;
    return origin ? (own.get(run.id) ?? []).map((branch) => ({ ...origin, branch })) : [];
  }

  /** The pull requests that belong to a run, as {owner, repo, number}: named, recovered from old briefs, and by branch. */
  prsOf(run, own) {
    const named = [...this.namedBy(run), ...(this.recovered[run.id] ?? [])];
    const found = this.branchOf(run, own).flatMap((search) => this.branches[branchKey(search)]?.prs ?? []);
    return addPrs(withRepo(named, this.origins.get(run.repo)?.origin ?? null), found);
  }

  /**
   * The rows a view shows, by run id, for `runs` of `all`: {key, url, ref, title, glyph, word, tone, tip}. A run with no
   * pull request has no entry. It reads nothing, and a view calls it outside its draw.
   */
  rows(runs, all) {
    const own = ownBranches(all), out = new Map();
    for (const run of runs) {
      const list = new Map();
      for (const pr of this.prsOf(run, own)) {
        // GitHub answers with the repo's name now, so 2 names of a renamed repo are one pull request.
        const rec = this.prs[prKey(pr)] ?? null, at = rec?.title === undefined ? pr : { owner: rec.owner, repo: rec.repo, number: pr.number };
        if (list.has(prKey(at))) continue;
        const status = prStatus(rec), title = rec?.title ?? "", ref = `${at.owner}/${at.repo} #${at.number}`;
        const checks = status.tone === "fail" && rec.failed?.length ? `Failed: ${rec.failed.join(", ")}` : "";
        const why = status.word === "unknown" && this.problem ? `Not read: ${this.problem}` : "";
        list.set(prKey(at), { key: prKey(at), url: prUrl(at), ref, title, ...status, tip: [`${ref} ${title}`.trim(), checks, why, "Opens in the browser"].filter(Boolean).join("\n") });
      }
      if (list.size) out.set(run.id, [...list.values()]);
    }
    return out;
  }

  /**
   * Starts the next job when one is due and none runs: the saved file first, then the origins, old briefs, pull requests
   * and branches that `runs` need, the runs of a canvas whose tab shows now. `all` has every run. It waits for nothing. A
   * job that takes longer than JOB_MS, such as one whose call Herdr canceled, counts as a failed read.
   */
  check(runs, all, now = Date.now()) {
    if (this.replaced()) return null;
    if (this.job) {
      if (now - this.job.at < JOB_MS) return null;
      const { needs } = this.job;
      this.job = null;
      this.failed(needs, "gh did not answer in time", now);
    }
    if (!this.loaded) return this.start(null, (on) => this.load(on), now);
    const needs = this.needs(runs, all, now);
    return needs ? this.start(needs, (on) => this.work(needs, all, on), now) : null;
  }

  /** Runs `work` as the job. Once a newer job took its place, or a newer build of the mod, its next step ends it. */
  start(needs, work, now) {
    const job = (this.job = { at: now, needs, done: null });
    const live = () => this.job === job && !this.replaced();
    job.done = work(stepsWhile(live)).catch((e) => {
      if (e !== GONE && live()) this.failed(needs, e.message, Date.now());
    }).then(() => { if (this.job === job) this.job = null; });
    return job;
  }

  /** Takes a job that gave no answer as a failed read of all it asked for. */
  failed(needs, problem, now) {
    if (needs?.reads) this.took(needs, { prs: new Map(), branches: new Map(), problem, until: 0 }, now);
  }

  /**
   * What is due for `runs`, or null. An open pull request that is due while no read may start turns to unknown, as the
   * state it had may be an old one.
   */
  needs(runs, all, now) {
    const own = ownBranches(all), prs = new Map(), branches = new Map();
    const repos = [...new Set(runs.map((r) => r.repo).filter(Boolean))].filter((repo) => this.origins.get(repo)?.origin === undefined && isDue(this.origins.get(repo), now));
    const old = runs.filter((r) => (!r.prs || r.prsOld) && !this.recovered[r.id]).slice(0, OLD_RUNS);
    const waits = now < this.pause;
    for (const run of runs) {
      for (const pr of this.prsOf(run, own)) {
        const rec = this.prs[prKey(pr)];
        if (final(rec) || !isDue(rec, now)) continue;
        if (!waits) prs.set(prKey(pr), pr);
        else if (rec && !rec.unknown) {
          rec.unknown = true;
          this.version += 1;
        }
      }
      if (!waits) {
        const stamp = stampOf(run);
        for (const search of this.branchOf(run, own)) {
          const was = this.branches[branchKey(search)];
          if ((was?.stamp !== stamp || was.fails) && isDue(was?.fails ? was : null, now)) branches.set(branchKey(search), { ...search, stamp });
        }
      }
    }
    const ask = { prs: [...prs.values()].slice(0, this.size), branches: [] };
    ask.branches = [...branches.values()].slice(0, this.size - ask.prs.length);
    const reads = ask.prs.length + ask.branches.length;
    return repos.length || old.length || reads ? { ...ask, repos, old, reads } : null;
  }

  async load(on) {
    let saved = null;
    try {
      saved = JSON.parse((await on(readText(this.path))) ?? "null");
    } catch (e) {
      if (e === GONE) throw e;
    }
    const table = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});
    const ids = (list) => (Array.isArray(list) ? list.filter((p) => p && Number.isInteger(p.number)) : null);
    this.clear();
    for (const [key, rec] of Object.entries(table(saved?.prs))) if (typeof rec?.owner === "string" && typeof rec.repo === "string" && Number.isInteger(rec.number)) this.prs[key] = rec;
    for (const [key, b] of Object.entries(table(saved?.branches))) if (ids(b?.prs)) this.branches[key] = { ...b, prs: ids(b.prs) };
    for (const [id, list] of Object.entries(table(saved?.recovered))) if (ids(list)) this.recovered[id] = ids(list);
    // GitHub's limits last an hour at most, so a saved time further off is from another clock.
    this.pause = saved?.pause < Date.now() + LIMIT_MAX_MS ? saved.pause : 0;
    this.loaded = true;
    this.version += 1;
  }

  async work(needs, all, on) {
    for (const repo of needs.repos) await this.readOrigin(repo, on);
    for (const run of needs.old) this.recovered[run.id] = await this.readBriefs(run, on);
    if (needs.repos.length || needs.old.length) this.version += 1;
    if (needs.reads) {
      const call = async (args) => {
        try {
          return await on(exec("gh", args, { timeout: GH_MS }));
        } catch (e) {
          if (e === GONE) throw e;
          return { code: 1, stdout: "", stderr: `gh did not run: ${e?.message ?? e}` };
        }
      };
      this.took(needs, await lookup(call, needs), Date.now());
    }
    if (needs.reads || needs.old.length) await this.save(all, on).catch(() => {});
  }

  /** Reads the origin of a repo's folder, once; a call that fails, not one that finds no origin, is tried again. */
  async readOrigin(repo, on) {
    const r = await on((async () => exec("git", ["-C", repo, "remote", "get-url", "origin"], { timeout: 10000 }))().catch(() => null));
    const fails = (this.origins.get(repo)?.fails ?? 0) + 1;
    this.origins.set(repo, r ? { origin: r.code === 0 ? originOf(r.stdout) : null } : { fails, next: Date.now() + backoff(fails) });
  }

  /**
   * The pull requests that the person's notes in an old run's briefs name: its log has only the start of each. A brief
   * that is gone counts for nothing.
   */
  async readBriefs(run, on) {
    let out = [];
    const others = [run.text, ...Object.values(run.nodes ?? {}).flatMap((n) => Object.values(n.inputs ?? {}).map((i) => i?.value))];
    for (const def of run.flow.nodes) {
      for (let round = def.kind === "agent" ? run.nodes?.[def.id]?.round ?? 0 : 0; round > 0; round -= 1) {
        const text = await on(readText(`${run.worktree}/${pathsOf(run, def.id, round).brief}`).catch(() => null));
        if (text) out = addPrs(out, targetsOf(noteOf(text, others)));
      }
    }
    return out;
  }

  /** Takes the answer of a job that asked for `needs`. A failed read keeps the link and the title, and says "unknown". */
  took(needs, got, now) {
    const failed = (was) => { const fails = (was?.fails ?? 0) + 1; return { fails, next: now + backoff(fails) }; };
    for (const pr of needs.prs) {
      const key = prKey(pr), rec = got.prs.get(key);
      this.prs[key] = rec ? { ...rec, at: now, next: now + POLL_MS } : { ...pr, ...this.prs[key], unknown: true, ...failed(this.prs[key]) };
    }
    for (const b of needs.branches) {
      const key = branchKey(b), prs = got.branches.get(key);
      this.branches[key] = prs ? { prs, stamp: b.stamp, at: now } : { ...this.branches[key], prs: this.branches[key]?.prs ?? [], ...failed(this.branches[key]) };
    }
    this.problem = got.problem || (got.until > now ? "GitHub's rate limit is used up" : "");
    this.fails = got.problem ? this.fails + 1 : 0;
    this.size = got.problem ? Math.max(1, Math.floor(this.size / 2)) : BATCH;
    this.pause = Math.max(got.until, got.problem ? now + backoff(this.fails) : 0);
    this.version += 1;
  }

  /** Saves the cache, without the old runs that are gone. A save that fails is done again with the next read. */
  async save(all, on) {
    const ids = new Set(all.map((r) => r.id));
    for (const id of Object.keys(this.recovered)) if (!ids.has(id)) delete this.recovered[id];
    const last = (table) => Object.fromEntries(Object.entries(table).sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0)).slice(0, KEEP));
    const text = `${JSON.stringify({ prs: last(this.prs), branches: last(this.branches), recovered: this.recovered, pause: this.pause }, null, 2)}\n`;
    await on(writeText(this.path, text, undefined, on));
  }
}
