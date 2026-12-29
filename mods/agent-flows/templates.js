// The node kinds and the built-in agent templates: their instructions, the wires a template's node starts with (its
// outputs), and the report an agent writes, one key per wire it sends. A node's own instructions come after its
// template's. No Herdr imports.

/** What flows along a wire. `any` takes and gives whatever is wired in. */
export const PORT_TYPES = ["text", "plan", "pr", "changes", "any"];

/**
 * The kinds of node. `needs` is the type a node must get along one of its wires: the End marks a pull request ready,
 * so it takes a pr. A gate passes on what it holds once you approve it.
 */
export const KINDS = {
  request: { title: "Request", needs: null },
  gate: { title: "Approval", needs: null },
  end: { title: "Ready for review", needs: "pr" },
  agent: null,
};

const out = (name, type, send, when = "") => ({ name, type, send, when });

const PLANNER = `You plan and scope a change. You do not change code.
1. Read the request and the code it touches.
2. Read the code to find where the problem may be. A quick check is fine: a log line, one query, one command. Do not run long measurements, profiles or benchmarks; write them in the plan as steps for the Builder, with what to measure and how.
3. Write the plan to .plans/<short-name>.md in this worktree: the goal in two lines, numbered steps as "- [ ] 1 <step>", what is out of scope, and the risks.
4. Keep the plan small. Each step is one result someone can check.`;

const BUILDER = `You build a change in this worktree.
1. Work on the branch this worktree has.
2. When you have a plan, check its steps against real data before you start, update the plan where the data disagrees, and say why. Then work through it step by step.
3. Run the tests and the linters the repo has.
4. Push the branch and open a draft pull request, against the branch the brief names when it names one.
When you get changes from a reviewer, fix each item, push, and report again.`;

const VERIFIER = `You review a pull request. You do not push to its branch.
1. Read the pull request, and the plan when there is one.
2. Run the repo's own review skills or commands when it has them.
3. Check the change against real data: the plan's assumptions, the queries it runs, the logs it writes.
4. Run the tests, and measure the speed of the code paths it changes.
5. When the plan has numbered steps, check that each approved step is done and checked in the plan. For each open step, send a change in place of an approval.
6. Check the security of the code and the design in the diff, and of each dependency it adds or updates and each library or framework it touches.
   - Send each confirmed security issue, such as a missing tenant check, sensitive data in a log or an unbounded request, as its own item on "changes": its location, the risk and the fix for the Builder. Leave out secret values and sensitive data.
   - Search the latest published CVEs and security advisories for those packages. For each affected package or insecure version, send an item on "changes": the package, the CVE or advisory ID, and the safe target version.
   - For a confirmed issue with no published fix, send an item on "changes": the package, the advisory ID, the words "no fixed version published", and the mitigation or replacement the Builder must apply.
   - When the advisory search fails, name the packages you did not check in a comment on the pull request. Do not send the failed search on "changes", and do not make up an ID or a safe version. "approved" carries only the URL of the pull request.
Approve only when nothing must change. Otherwise list each change: what, where, why, and how you found it.`;

/**
 * The built-in agent templates. `outputs` are the wires a new wire from the node takes, in order: name, type, what to
 * send and when; a wire with an output's name has that output's type. `needs` is the type one of its wires must bring.
 */
export const TEMPLATES = {
  planner: {
    title: "Planner", needs: null, instructions: PLANNER,
    outputs: [out("plan", "plan", "The path of the plan file, from the worktree root.")],
  },
  builder: {
    title: "Builder", needs: null, instructions: BUILDER,
    outputs: [out("pr", "pr", "The URL of the pull request.")],
  },
  verifier: {
    title: "Verifier", needs: "pr", instructions: VERIFIER,
    outputs: [
      out("approved", "pr", "The URL of the pull request you approve.", "you approve"),
      out("changes", "changes", "Each change: what, where, why, and how you found it.", "you ask for changes"),
    ],
  },
  custom: { title: "Agent", needs: null, instructions: "", outputs: [] },
};

/** The outputs a node's template gives its wires, or none. */
export const outputsOf = (node) => (node?.kind === "agent" ? TEMPLATES[node.template]?.outputs ?? [] : []);

/** The type a node must get along one of its wires: its template's or its kind's, else null. */
export const needsOf = (node) => (node?.kind === "agent" ? TEMPLATES[node.template]?.needs ?? null : KINDS[node?.kind]?.needs ?? null);

const SHAPE = { text: '"<text>"', plan: '"<path of the plan file>"', pr: '"<URL of the pull request>"', changes: '["<one item>"]', any: '"<text>"' };

/**
 * The report a node's agent writes: one key per wire it sends, `wires` being its wires out, each `{name, type, when}`
 * with its type. A wire with a condition is in the report only when the condition holds.
 */
export function reportOf(wires) {
  if (!wires.length) return "{}";
  const keys = wires.map((w) => `  ${JSON.stringify(w.name)}: ${SHAPE[w.type] ?? SHAPE.text}`).join(",\n");
  const some = wires.some((w) => w.when);
  return `{\n${keys}\n}${some ? "\n\nLeave out a wire whose condition does not hold." : ""}`;
}

/**
 * What a report sends: `{fired: [{name, value}]}` with a value of each wire's type, or `{problem}`. A wire with no
 * condition must be in the report; a list for `changes`, a URL for `pr`, else a text. A report may send none of its
 * wires when each has a condition, but a report whose keys are none of the wires' names is a problem.
 */
export function fireReport(report, wires) {
  if (!report || typeof report !== "object" || Array.isArray(report)) return { problem: "The report is not a JSON object." };
  const fired = [];
  for (const w of wires) {
    const v = report[w.name];
    if (v === undefined || v === null || v === "") {
      if (!w.when) return { problem: `The report has no "${w.name}".` };
      continue;
    }
    if (w.type === "changes") {
      const items = (Array.isArray(v) ? v : [v]).filter((i) => typeof i === "string" && i.trim()).map((i) => i.trim());
      if (!items.length) return { problem: `"${w.name}" has no items.` };
      fired.push({ name: w.name, value: items });
    } else if (typeof v !== "string" || !v.trim()) {
      return { problem: `"${w.name}" is not a text.` };
    } else if (w.type === "pr" && !/^https?:\/\/\S+$/.test(v.trim())) {
      return { problem: `"${w.name}" is not the URL of a pull request.` };
    } else {
      fired.push({ name: w.name, value: v.trim() });
    }
  }
  const strange = Object.keys(report).filter((k) => !wires.some((w) => w.name === k));
  if (wires.length && !fired.length && strange.length) return { problem: `The report names none of the wires: ${wires.map((w) => `"${w.name}"`).join(", ")}.` };
  return { fired };
}

const LEGACY = {
  request: { inputs: [], outputs: [{ name: "text", type: "text" }] },
  gate: { inputs: [{ name: "in", type: "any", required: true }], outputs: [{ name: "out", type: "any" }] },
  end: { inputs: [{ name: "pr", type: "pr", required: true }], outputs: [] },
  planner: { inputs: [{ name: "request", type: "any", required: true }], outputs: [{ name: "plan", type: "plan" }] },
  builder: { inputs: [{ name: "task", type: "any", required: true }, { name: "changes", type: "changes", required: false }], outputs: [{ name: "pr", type: "pr" }] },
  verifier: { inputs: [{ name: "pr", type: "pr", required: true }], outputs: [{ name: "approved", type: "pr" }, { name: "changes", type: "changes" }] },
  custom: { inputs: [{ name: "in", type: "any", required: true }], outputs: [{ name: "out", type: "text" }] },
};

/** A version 1 node's ports, to turn its wires into version 2 wires: its kind's or template's, or a custom agent's own. */
export function legacyPorts(node) {
  if (node?.kind === "agent") {
    if (node.template === "custom" && Array.isArray(node.inputs) && Array.isArray(node.outputs)) {
      return {
        inputs: node.inputs.map((p) => ({ name: String(p?.name ?? ""), type: String(p?.type ?? "any"), required: p?.required !== false })),
        outputs: node.outputs.map((p) => ({ name: String(p?.name ?? ""), type: String(p?.type ?? "text") })),
      };
    }
    return LEGACY[node.template] ?? null;
  }
  return LEGACY[node?.kind] ?? null;
}

/** A node's title: its own, else its template's or kind's. */
export function titleOf(node) {
  if (node?.title) return node.title;
  return (node?.kind === "agent" ? TEMPLATES[node.template]?.title : KINDS[node?.kind]?.title) ?? node?.id ?? "";
}
