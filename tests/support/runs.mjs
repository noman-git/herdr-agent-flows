// The runner as the editor reads it, for tests that give it a list of runs, and the section the canvas draws for one.

/** A runner with `runs`, whose version is a new one at each look, so that a test may change its runs in place. */
export function runnerOf(runs) {
  let version = 0;
  return { get version() { return (version += 1); }, list: () => runs, nextNumber: () => 1 };
}

/** The section of `run` on the canvas of editor `ed`, as the only run there, in the open box of its workflow. */
export function sectionFor(ed, run) {
  const only = runnerOf([Object.assign(run, { canvas: ed.canvasSlug })]);
  ed.runner = () => only;
  ed.pinned.add(run.id);
  (ed.openFlows ??= new Set()).add(run.flow.nodes.find((d) => d.kind === "request").id);
  ed.prepare();
  return ed.sectionOf(run.id);
}
