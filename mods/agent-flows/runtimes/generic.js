// Generic CLI adapters for runtimes that use Herdr status and terminal scrollback until a dedicated adapter is added.
// No Herdr imports: tests load this file as it is.

import { defineAdapter, perm } from "./base.js";

export const opencodeAdapter = defineAdapter({
  id: "opencode",
  name: "OpenCode",
  bin: "opencode",
  aliases: ["open-code"],
  badge: "OC",
  model: (m) => ["-m", m],
});

export const piAdapter = defineAdapter({
  id: "pi",
  name: "Pi",
  bin: "pi",
  aliases: [],
  badge: "PI",
  model: (m) => ["--model", m],
  effort: (e) => ["--thinking", e],
  efforts: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
});

export const ampAdapter = defineAdapter({
  id: "amp",
  name: "Amp",
  bin: "amp",
  aliases: [],
  badge: "AM",
  model: (m) => ["--model", m],
});

export const cursorAdapter = defineAdapter({
  id: "cursor",
  name: "Cursor Agent",
  bin: "cursor-agent",
  aliases: ["cursor-agent"],
  badge: "CU",
  model: (m) => ["--model", m],
});

export const copilotAdapter = defineAdapter({
  id: "copilot",
  name: "GitHub Copilot CLI",
  bin: "copilot",
  aliases: ["github-copilot"],
  badge: "CP",
  model: (m) => [`--model=${m}`],
  models: ["auto"],
  effort: (e) => ["--effort", e],
  efforts: ["low", "medium", "high", "xhigh", "max"],
  permissions: [
    perm("plan", "Plan only", ["--mode", "plan"]),
    perm("allow-tools", "Allow all tools", ["--allow-all-tools"]),
    perm("autopilot", "Autopilot", ["--mode", "autopilot"]),
    perm("allow-all", "Skip all checks", ["--allow-all"]),
  ],
  permissionFlags: ["--mode", "--plan", "--autopilot", "--allow-all-tools", "--allow-all", "--yolo"],
});
