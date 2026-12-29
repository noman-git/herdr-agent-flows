#!/usr/bin/env node
// Hands work to a canvas's pilot: node tools/handoff.mjs <canvas> "<what to do>" [--from "<who>"]. Pilots run it for
// work about another canvas's repo, and agent nodes for work that needs a plan or another workflow. It drops a
// request file in Agent Flows' requests/ folder, written as .tmp and then renamed, so the runner never reads half of
// it; the runner starts that canvas's pilot when it is not running and gives it the request. With no arguments it
// lists the canvases.

import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const appHome = process.env.HERDR_APP_HOME || resolve(here, "..", "..", "..");
const data = join(appHome, basename(dirname(here)));

/** The canvases in workflows/: slug, name, folder and space. */
function canvases() {
  let names = [];
  try {
    names = readdirSync(join(data, "workflows")).filter((n) => n.endsWith(".json")).sort();
  } catch {}
  return names.map((n) => {
    try {
      const c = JSON.parse(readFileSync(join(data, "workflows", n), "utf8"));
      return { slug: n.slice(0, -5), name: c.name ?? "", folder: c.folder ?? "", space: c.space?.name ?? "" };
    } catch {
      return { slug: n.slice(0, -5), name: "", folder: "", space: "" };
    }
  });
}

const args = process.argv.slice(2);
const at = args.indexOf("--from");
const from = at >= 0 ? args.splice(at, 2)[1] ?? "" : process.env.AGENT_FLOWS_FROM ?? "";
const [canvas, ...words] = args;
const text = words.join(" ").trim();
const all = canvases();
if (!canvas || !text) {
  console.log('usage: node handoff.mjs <canvas> "<what to do>" [--from "<who>"]\n\nCanvases:');
  for (const c of all) console.log(`- ${c.slug}: ${c.name}, folder ${c.folder}, space ${c.space}`);
  process.exit(canvas ? 2 : 0);
}
if (!all.some((c) => c.slug === canvas)) {
  console.log(`There is no canvas "${canvas}". Canvases: ${all.map((c) => c.slug).join(", ")}`);
  process.exit(2);
}
mkdirSync(join(data, "requests"), { recursive: true });
const file = join(data, "requests", `pilot-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
writeFileSync(`${file}.tmp`, `${JSON.stringify({ action: "pilot", canvas, text, from })}\n`);
renameSync(`${file}.tmp`, `${file}.json`);
console.log(`Handed to the pilot of ${canvas}. It shows what it does on that canvas's tab.`);
