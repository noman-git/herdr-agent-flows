import { host } from "herdr";
import { GUARD } from "../../mods/agent-flows/starts.js";

/**
 * The claim files that the guards of a test's tabs make. `claim(argv)` does what the guard of that command line does,
 * and gives the agent's own command line, or null when another tab has the start. Call it after the test set its host.
 */
export function claims() {
  const files = new Map(), read = host.readTextFile;
  host.readTextFile = async (path) => files.get(path) ?? (read ? read(path) : null);
  const claim = (argv) => {
    const at = argv.indexOf(GUARD), [file, id, tab] = argv.slice(at + 1);
    if (files.has(file)) return null;
    files.set(file, `${id}\n${tab}\n`);
    return argv.slice(at + 4);
  };
  return { files, claim };
}

/** The agent's own command line in the command line of a tab. */
export const agentOf = (argv) => argv.slice(argv.indexOf(GUARD) + 4);
