// A file system in memory behind the herdr stub's readTextFile, writeTextFile and exec (mkdir, ls, test, rm, mv, and
// perl for writeIf), so that a test sees what the mod writes and how many processes it starts.

import { host } from "herdr";

/** Herdr's fs/promises reads only under the home folder; the stub's home is /home/me. */
const HOME = "/home/me";
const denied = (path) => Object.assign(new Error(`outside the home folder: ${path}`), { code: "EACCES" });

export function fakeFiles(initial = {}) {
  const files = new Map(Object.entries(initial));
  const dirs = new Set();
  const addDirs = (path) => {
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) dirs.add(path.slice(0, at));
  };
  for (const p of files.keys()) addDirs(p);
  const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
  const fail = (stderr) => ({ code: 1, stdout: "", stderr });
  host.readTextFile = async (path) => files.get(path) ?? null;
  host.writeTextFile = async (path, text, expected) => {
    const now = files.get(path) ?? null;
    if (now !== expected) throw new Error(expected === null ? "the file is there" : "stale snapshot");
    if (!dirs.has(path.slice(0, path.lastIndexOf("/")))) throw new Error("no such folder");
    files.set(path, text);
    return null;
  };
  host.exec = async (bin, args = []) => {
    const name = bin.split("/").pop();
    if (name === "mkdir") {
      for (const d of args.filter((a) => !a.startsWith("-"))) { dirs.add(d); addDirs(d); }
      return ok();
    }
    if (name === "ls") {
      const dir = args.at(-1);
      if (!dirs.has(dir)) return fail("no such folder");
      const names = new Set();
      for (const p of [...files.keys(), ...dirs]) if (p.startsWith(`${dir}/`)) names.add(p.slice(dir.length + 1).split("/")[0]);
      return ok([...names].sort().join("\n"));
    }
    if (name === "test") return args[0] === "-d" ? (dirs.has(args[1]) ? ok() : fail("")) : files.has(args[1]) ? ok() : fail("");
    if (name === "perl") {
      // writeIf's program (files.js), one step here: tests/files.test.mjs runs the real one.
      const [path, there, old, text] = args.slice(args.indexOf("--") + 1);
      if (!dirs.has(path.slice(0, path.lastIndexOf("/")))) return { code: 1, stdout: "error", stderr: "the lock file did not open: No such file or directory" };
      const now = files.get(path);
      if ((now === undefined ? "0" : "1") !== there || (now !== undefined && now !== old)) return ok("conflict");
      files.set(path, text);
      return ok("written");
    }
    if (name === "rm") { for (const p of args.filter((a) => !a.startsWith("-"))) files.delete(p); return ok(); }
    if (name === "mv") {
      const [from, to] = args.filter((a) => !a.startsWith("-"));
      if (!files.has(from)) return fail(`mv: ${from}: No such file or directory`);
      files.set(to, files.get(from));
      files.delete(from);
      return ok();
    }
    return ok();
  };
  const inHome = (path) => path.startsWith(`${HOME}/`);
  const namesIn = (dir) => {
    const names = new Set();
    for (const p of [...files.keys(), ...dirs]) if (p.startsWith(`${dir}/`)) names.add(p.slice(dir.length + 1).split("/")[0]);
    return [...names].sort();
  };
  host.fs = {
    readdir: async (dir) => {
      if (!inHome(dir)) throw denied(dir);
      if (!dirs.has(dir)) throw Object.assign(new Error(`ENOENT: ${dir}`), { code: files.has(dir) ? "ENOTDIR" : "ENOENT" });
      return namesIn(dir);
    },
    exists: async (path) => {
      if (!inHome(path)) throw denied(path);
      return dirs.has(path) || files.has(path);
    },
    mkdir: async (dir) => {
      if (!inHome(dir)) throw denied(dir);
      dirs.add(dir);
      addDirs(dir);
    },
  };
  return { files, dirs };
}
