// What differs between macOS and Linux. Without a window (`herdr-app check`, the tests) the mod acts as on macOS.

import { window } from "herdr";

export const isLinux = () => window()?.platform === "linux";

/** The chords that Linux writes with ctrl. Herdr spells the Super key `cmd` there, and the desktop takes many of those. */
const CTRL = /^ctrl-(z|shift-z|k|a|enter)$/;

/** The chord of a key event in the macOS spelling that the editor compares: on Linux ctrl-z reads as cmd-z. */
export const chordOf = (keystroke) => (isLinux() ? String(keystroke).replace(CTRL, "cmd-$1") : keystroke);
