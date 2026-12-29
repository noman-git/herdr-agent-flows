// Public entrypoint for runtime adapters and command-line helpers.
// Each CLI lives in its own module under ./runtimes/ (claude.js, antigravity.js, generic.js).

export {
  DEFAULT_RUNTIME,
  MODEL_NAME,
  RUNTIMES,
  adapterOf,
  agentArgv,
  badgeOf,
  effortsFor,
  isShell,
  permissionsOf,
  pilotRuntimeArgv,
  programRow,
  runtimeOf,
  runtimeProblems,
  startArgv,
} from "./runtimes/index.js";
