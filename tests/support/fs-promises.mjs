// A stand-in for Herdr's "fs/promises": each call is logged in the herdr stub's `calls` as "fs.<name>", and answered
// by `host.fs.<name>`, which fakeFiles sets; with none, every path is missing.

import { calls, host } from "herdr";

const missing = (path) => Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
const defaults = {
  readdir: async (path) => { throw missing(path); },
  exists: async () => false,
  mkdir: async () => {},
  readFile: async (path) => { throw missing(path); },
  writeFile: async () => {},
  unlink: async (path) => { throw missing(path); },
  rmdir: async (path) => { throw missing(path); },
};
const stub = (name) => (...args) => {
  calls.push([`fs.${name}`, ...args]);
  return (host.fs?.[name] ?? defaults[name])(...args);
};

export const readdir = stub("readdir");
export const exists = stub("exists");
export const mkdir = stub("mkdir");
export const readFile = stub("readFile");
export const writeFile = stub("writeFile");
export const unlink = stub("unlink");
export const rmdir = stub("rmdir");
