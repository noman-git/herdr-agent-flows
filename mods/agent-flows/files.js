// File access through Herdr's own calls (readTextFile, writeTextFile, exec), which reach any path the person can, so
// the runner can write into each run's worktree without a manifest grant per folder. Under the home folder, folders
// are listed and tested with Herdr's fs/promises, which starts no process; elsewhere (such as a sandbox's data folder
// in /tmp), and when fs/promises refuses a path, with a process, about 100 ms each.

import { exec, home, readTextFile, writeTextFile } from "herdr";
import { exists, readdir } from "fs/promises";
import { GONE, plain } from "./queue.js";

async function run(bin, args) {
  const r = await exec(bin, args, { timeout: 30000 });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `${bin} failed`);
  return r.stdout;
}

/** Whether Herdr's fs/promises reaches a path: it reads only under the home folder. */
const reachable = (path) => {
  const h = home();
  return Boolean(h) && path.startsWith(`${h}/`);
};

const parentOf = (path) => path.slice(0, path.lastIndexOf("/"));

/** A call to Herdr's fs/promises, or null when it fails: it throws at once for a path outside its read roots. */
async function tryFs(call) {
  try {
    return await call();
  } catch {
    return null;
  }
}

/** The folders made or found since the mod loaded, so that a write makes its folder once, not each time. */
const made = new Set();

export const readText = (path) => readTextFile(path);

/** Makes a folder and its parents, once: a folder made before is not made again. */
export async function makeDir(dir) {
  if (made.has(dir)) return;
  await run("/bin/mkdir", ["-p", dir]);
  made.add(dir);
}

/**
 * Writes a file whole, making its folder first (once); replaces whatever is there now. A write that fails makes the
 * folder again, as someone may have removed it. Writes nothing once `live()` is false. `on` waits for each call (see
 * queue.js): replaced work writes nothing more. Gives whether it wrote.
 */
export async function writeText(path, text, live = () => true, on = plain) {
  const dir = parentOf(path);
  await on(makeDir(dir));
  for (let tries = 0; ; tries += 1) {
    const now = await on(readTextFile(path));
    if (!live()) return false;
    try {
      await on(writeTextFile(path, text, now));
      return true;
    } catch (e) {
      if (e === GONE || tries >= 2) throw e;
      made.delete(dir);
      await on(makeDir(dir));
    }
  }
}

/**
 * The program of writeIf. Arguments: the file, "1" when the caller read a file there or "0" when none was there, the
 * text it read, the new text. It holds an exclusive lock on a file beside it ("seen.lock" for "seen.json", which stays
 * there) while it compares the file with that text and puts the new text in its place by a rename. The system frees the
 * lock when the program ends in any way. The temporary file has one name, as only the holder of the lock writes it.
 */
const WRITE_IF = String.raw`
use strict;
use Fcntl qw(:DEFAULT :flock);
use Errno qw(ENOENT);
my ($path, $there, $old, $new) = @ARGV;
my $temp = "$path.tmp";
my $done = eval {
  die "it needs 4 arguments
" unless @ARGV == 4 and $there =~ /\A[01]\z/;
  (my $lock = $path) =~ s/\.json\z//;
  sysopen(my $held, "$lock.lock", O_RDWR | O_CREAT, 0644) or die "the lock file did not open: $!
";
  local $SIG{ALRM} = sub { die "the lock was not free for 3 seconds
" };
  alarm 3;
  flock($held, LOCK_EX) or die "the lock failed: $!
";
  alarm 0;
  my ($now, $found) = ("", 0);
  if (open(my $in, "<:raw", $path)) {
    $found = 1;
    while (1) {
      my $n = sysread($in, $now, 65536, length $now);
      die "it could not be read: $!
" unless defined $n;
      last unless $n;
    }
    close $in;
  } elsif ($! != ENOENT) {
    die "it could not be read: $!
";
  }
  return "conflict" if $found != $there or ($found and $now ne $old);
  my $made = eval {
    open(my $out, ">:raw", $temp) or die "the temporary file did not open: $!
";
    print {$out} $new or die "the temporary file was not written: $!
";
    close $out or die "the temporary file was not written: $!
";
    rename $temp, $path or die "the rename failed: $!
";
    1;
  };
  unless ($made) {
    my $why = $@;
    unlink $temp;
    die $why;
  }
  return "written";
};
if (defined $done) {
  print $done;
  exit 0;
}
print STDERR $@;
print "error";
exit 1;
`;

/** The time for writeIf's program: past its 3 seconds for the lock, and under CALL_MS, after which its caller gives up. */
const WRITE_IF_MS = 4000;

/**
 * Writes a file whole only when it still is `expected`, the text its caller read (null: no file). The comparison and the
 * write are one step for every process that uses this function on the file, also another load of the mod. True when it
 * wrote, false when the file is another one now: read it again before any new write. It throws when it is not known
 * that the write went well, and then the new text may be in the file all the same. It never tries again by itself.
 */
export async function writeIf(path, text, expected, on = plain) {
  const dir = parentOf(path);
  await on(makeDir(dir));
  const r = await on(exec("/usr/bin/perl", ["-e", WRITE_IF, "--", path, expected === null ? "0" : "1", expected ?? "", text], { timeout: WRITE_IF_MS }));
  if (r.code === 0 && r.stdout === "written") return true;
  if (r.code === 0 && r.stdout === "conflict") return false;
  made.delete(dir);
  throw new Error((r.stderr || "").trim() || "the write gave no result");
}

/**
 * Writes canvas file `path` only while it still is `expected`, the text its caller read (null: no file). `{wrote, now}`:
 * `wrote` is false when another tab or program changed the file, and `now` is the text the file has then (null when it
 * is gone). A refused write reads the file again, as Herdr gives no reason: a file that still is `expected` had a write
 * error, which this throws, and one that is `text` counts as written. It never writes over a text that nobody read. Only
 * a new file is tried twice, as its folder may have gone since it was made.
 */
export async function writeOver(path, text, expected, on = plain) {
  const dir = parentOf(path);
  for (let tries = 0; ; tries += 1) {
    await on(makeDir(dir));
    try {
      await on(writeTextFile(path, text, expected));
      return { wrote: true, now: text };
    } catch (e) {
      if (e === GONE) throw e;
      const now = await on(readTextFile(path));
      if (now !== expected) return { wrote: now === text, now };
      if (expected !== null || tries) throw e;
      made.delete(dir);
    }
  }
}

/** Writes a new file, making its folder first; false, and no write, when a file is there already. */
export async function writeNew(path, text) {
  await makeDir(parentOf(path));
  if ((await readTextFile(path)) !== null) return false;
  return writeTextFile(path, text, null).then(() => true, () => false);
}

/** The names in a folder, sorted, or none when it is not there. */
export async function listDir(dir) {
  if (reachable(dir)) {
    const names = await tryFs(() => readdir(dir));
    if (names) return [...names].sort();
    if ((await tryFs(() => exists(dir))) === false) return [];
  }
  const r = await exec("/bin/ls", ["-1", dir], { timeout: 30000 });
  return r.code === 0 ? r.stdout.split("\n").filter(Boolean) : [];
}

/** Whether a folder is there. */
export async function isDir(path) {
  if (reachable(path)) {
    const there = await tryFs(() => exists(path));
    if (there === false) return false;
    if (there) return (await tryFs(() => readdir(path))) !== null;
  }
  return (await exec("/bin/test", ["-d", path], { timeout: 5000 })).code === 0;
}

/** Whether a file (not a folder) is there. */
export async function isFile(path) {
  if (reachable(path)) {
    const there = await tryFs(() => exists(path));
    if (there === false) return false;
    if (there) return (await tryFs(() => readdir(path))) === null;
  }
  return (await exec("/bin/test", ["-f", path], { timeout: 5000 })).code === 0;
}

/** Removes files; one that is not there is no error. The "--" keeps rm from reading a path as an option. */
export const remove = (...paths) => run("/bin/rm", ["-f", "--", ...paths]);

/** Renames a file in one step; false when it fails, such as when the file is gone. Two callers never both succeed. */
export const rename = async (from, to) => (await exec("/bin/mv", ["-f", from, to], { timeout: 30000 })).code === 0;

/**
 * Moves a file into a folder, making the folder first (once); replaces a file of the same name there. A move that
 * fails makes the folder again and tries once more, as someone may have removed it.
 */
export async function moveInto(path, dir) {
  const to = `${dir}/${path.slice(path.lastIndexOf("/") + 1)}`;
  await makeDir(dir);
  try {
    await run("/bin/mv", ["-f", path, to]);
  } catch {
    made.delete(dir);
    await makeDir(dir);
    await run("/bin/mv", ["-f", path, to]);
  }
}
