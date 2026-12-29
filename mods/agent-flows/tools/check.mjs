#!/usr/bin/env node
// Checks a workflow file or a saved node file the way the mod does, and prints each problem. The pilot runs it on its
// drafts: node tools/check.mjs drafts/slow-endpoint.json. A draft in <data>/drafts/[<canvas>/]<slug>.json whose
// saved file <data>/workflows/<slug>.json has the same workflow is a problem too: there is nothing to keep. A frame
// around every node of one workflow is a problem here, but not in the editor: the editor frames each workflow. Exits 1
// when a file has a problem.

import { readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { diffFlows } from "../diff.js";
import { frameProblems, parse, presetProblems } from "../flow.js";

/** The saved file of a draft, `{path, name}`, or null when the file is not in a drafts folder. */
function savedOf(file) {
  const dir = dirname(resolve(file));
  const data = basename(dir) === "drafts" ? dirname(dir) : basename(dirname(dir)) === "drafts" ? dirname(dirname(dir)) : null;
  if (!data) return null;
  const name = `workflows/${basename(file, ".json")}.json`;
  return { path: join(data, name), name };
}

/** The no-change line for a draft equal to its saved file, else "". */
function noChange(file, draft) {
  const saved = savedOf(file);
  if (!saved || !draft) return "";
  let text;
  try {
    text = readFileSync(saved.path, "utf8");
  } catch {
    return "";
  }
  const { flow } = parse(text);
  if (!flow || diffFlows(flow, draft).length) return "";
  return `${file}: no change from ${saved.name}, so there is nothing to keep`;
}

const files = process.argv.slice(2);
if (!files.length) {
  console.error("usage: node check.mjs <workflow or node file> ...");
  process.exit(2);
}
let bad = 0;
for (const file of files) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    console.log(`${file}: cannot read it: ${e.message}`);
    bad += 1;
    continue;
  }
  let problems;
  let raw = null;
  try {
    raw = JSON.parse(text);
  } catch {}
  if (raw && typeof raw === "object" && !Array.isArray(raw.nodes) && "template" in raw) problems = presetProblems(raw).map((t) => ({ text: t }));
  let same = "";
  if (!problems) {
    const parsed = parse(text);
    problems = parsed.flow ? [...parsed.problems, ...frameProblems(parsed.flow)] : parsed.problems;
    same = noChange(file, parsed.flow);
  }
  if (!problems.length && !same) console.log(`${file}: 0 problems`);
  for (const p of problems) {
    const at = p.node ? ` (node ${p.node})` : p.wire !== undefined ? ` (wire ${p.wire + 1})` : p.group ? ` (frame ${p.group})` : "";
    console.log(`${file}: ${p.text}${at}`);
  }
  if (same) console.log(same);
  if (problems.length || same) bad += 1;
}
process.exit(bad ? 1 : 0);
