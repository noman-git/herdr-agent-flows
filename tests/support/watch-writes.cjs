// Preloaded with `node --require` into tools/handoff.mjs: logs each file write and rename to stderr as "write <path>"
// or "rename <from> <to>", so a test sees in which order the tool makes its files.
const fs = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");
const write = fs.writeFileSync, rename = fs.renameSync;
fs.writeFileSync = (p, ...rest) => { process.stderr.write(`write ${p}\n`); return write(p, ...rest); };
fs.renameSync = (a, b) => { process.stderr.write(`rename ${a} ${b}\n`); return rename(a, b); };
syncBuiltinESMExports();
