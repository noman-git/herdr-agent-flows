// A folder picker that opens at a folder. Herdr's pickFolder takes no start folder: on macOS the start folder goes in
// the app's preferences first; on Linux zenity or kdialog opens, and on Windows a PowerShell dialog, with Herdr's picker
// as the fallback.

import { exec, pickFolder, window } from "herdr";

const WAIT = 30 * 60 * 1000;

/**
 * Herdr's own picker, with the start folder set first: the macOS open panel starts at NSNavLastRootDirectory from the
 * app's preferences when nobody gives it a folder. The app's id comes from __CFBundleIdentifier, which macOS gives the
 * programs an app starts.
 */
async function macos(dir, prompt) {
  if (dir) {
    const id = await exec("/bin/sh", ["-c", "printf %s \"$__CFBundleIdentifier\""], { timeout: 5000 }).then((r) => r.stdout.trim(), () => "");
    await exec("/usr/bin/defaults", ["write", id || "dev.herdr.app", "NSNavLastRootDirectory", "-string", dir], { timeout: 5000 }).catch(() => {});
  }
  return pickFolder({ prompt });
}

async function linux(dir, prompt) {
  const z = await exec("zenity", ["--file-selection", "--directory", `--title=${prompt}`, ...(dir ? [`--filename=${dir}/`] : [])], { timeout: WAIT }).catch(() => null);
  if (z && z.code === 0) return z.stdout.trim();
  if (z && z.code === 1) return null;
  const k = await exec("kdialog", ["--getexistingdirectory", dir || ".", "--title", prompt], { timeout: WAIT }).catch(() => null);
  if (k && k.code === 0) return k.stdout.trim();
  if (k && k.code === 1) return null;
  throw new Error("neither zenity nor kdialog works");
}

async function windows(dir, prompt) {
  const ps = [
    "Add-Type -AssemblyName System.Windows.Forms",
    "$d = New-Object System.Windows.Forms.FolderBrowserDialog",
    `$d.Description = '${String(prompt).replace(/'/g, "''")}'`,
    dir ? `$d.SelectedPath = '${String(dir).replace(/'/g, "''")}'` : "",
    "if ($d.ShowDialog() -eq 'OK') { $d.SelectedPath } else { exit 1 }",
  ].filter(Boolean).join("; ");
  const r = await exec("powershell", ["-NoProfile", "-STA", "-Command", ps], { timeout: WAIT });
  if (r.code === 0) return r.stdout.trim();
  if (r.code === 1) return null;
  throw new Error(r.stderr.trim() || "powershell failed");
}

/** Asks for a folder, starting at `dir`. Resolves with the folder, or null when the person cancels. */
export async function pickFolderAt(dir, prompt = "Choose") {
  const platform = window()?.platform;
  if (platform === "macos") return macos(dir, prompt);
  const pick = platform === "linux" ? linux : platform === "windows" ? windows : null;
  if (pick) {
    try {
      return await pick(dir, prompt);
    } catch {}
  }
  return pickFolder({ prompt });
}
