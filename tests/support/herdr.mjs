// A stand-in for Herdr's "herdr" module. Each call is logged in `calls`; a test sets `host.<name>` to answer a call
// its own way, and `reset()` puts the defaults back.

export const host = {};
export const calls = [];
const shares = new Map();

const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });

const defaults = {
  exec: async () => ok(),
  hc: async () => ({ code: 1, stdout: "", stderr: "not found" }),
  home: () => "/home/me",
  appHome: () => "/home/me/.config/herdr-app",
  checking: () => false,
  readTextFile: async () => null,
  writeTextFile: async () => null,
  knownAgents: async () => [],
  pickFolder: async () => null,
  pickFiles: async () => null,
  playSound: () => null,
  run: () => null,
  spaces: () => [],
  panes: () => [],
  layout: () => null,
  terminals: () => [],
  agents: () => [],
  focused: () => null,
  settings: () => ({}),
  theme: () => new Proxy({}, { get: (_t, k) => (typeof k === "string" ? `#${k}` : undefined) }),
  props: () => ({}),
  shared: (key) => shares.get(key),
  setShared: (key, value) => { shares.set(key, value); return null; },
  openOverlay: () => "overlay-1",
  closeOverlay: () => null,
  notify: () => "toast-1",
  nextCommand: () => new Promise(() => {}),
  window: () => null,
  watchFolder: () => Object.assign(new Promise(() => {}), { cancel() {} }),
};

export function reset() {
  for (const k of Object.keys(host)) delete host[k];
  calls.length = 0;
  shares.clear();
}

/** The calls made to one function, each as its list of arguments. */
export const callsOf = (name) => calls.filter((c) => c[0] === name).map((c) => c.slice(1));

const stub = (name) => (...args) => {
  calls.push([name, ...args]);
  return (host[name] ?? defaults[name])(...args);
};

export const exec = stub("exec");
export const hc = stub("hc");
export const home = stub("home");
export const appHome = stub("appHome");
export const checking = stub("checking");
export const readTextFile = stub("readTextFile");
export const writeTextFile = stub("writeTextFile");
export const knownAgents = stub("knownAgents");
export const pickFolder = stub("pickFolder");
export const pickFiles = stub("pickFiles");
export const playSound = stub("playSound");
export const run = stub("run");
export const spaces = stub("spaces");
export const panes = stub("panes");
export const layout = stub("layout");
export const terminals = stub("terminals");
export const agents = stub("agents");
export const focused = stub("focused");
export const settings = stub("settings");
export const theme = stub("theme");
export const props = stub("props");
export const shared = stub("shared");
export const setShared = stub("setShared");
export const openOverlay = stub("openOverlay");
export const closeOverlay = stub("closeOverlay");
export const notify = stub("notify");
export const nextCommand = stub("nextCommand");
export const window = stub("window");
export const watchFolder = stub("watchFolder");
