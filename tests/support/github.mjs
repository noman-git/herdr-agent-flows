// Fake replies of `gh api graphql -i`, with acme data.

/** A check run of a workflow, and a commit status. */
export const run = (databaseId, name, conclusion, status = conclusion ? "COMPLETED" : "IN_PROGRESS", workflow = "CI") => ({ __typename: "CheckRun", databaseId, name, status, conclusion, checkSuite: { workflowRun: { workflow: { name: workflow } } } });
export const context = (name, state) => ({ __typename: "StatusContext", context: name, state });

/** A pull request as GitHub answers it: open, approved and green unless `over` says else. */
export const prNode = (number, over = {}, { checks = [run(1, "test", "SUCCESS")], next = null } = {}) => ({
  number, title: `Acme change ${number}`, state: "OPEN", isDraft: false, reviewDecision: "APPROVED", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", baseRefName: "main",
  commits: { nodes: [{ commit: { oid: "c0ffee", statusCheckRollup: { state: "SUCCESS", contexts: { pageInfo: { hasNextPage: Boolean(next), endCursor: next }, nodes: checks } } } }] }, ...over,
});

export const reply = (data, { errors, code = 0, remaining = 4999, reset = 9999999999 } = {}) => ({
  code, stderr: errors ? `gh: ${errors[0].message}` : "",
  stdout: `HTTP/2.0 200 OK\r\nX-Ratelimit-Remaining: ${remaining}\r\nX-Ratelimit-Reset: ${reset}\r\n\r\n${JSON.stringify({ data, ...(errors ? { errors } : {}) })}`,
});

/**
 * A fake `gh` over `github`: `{prs: {"acme/api#42": over}, heads: {"acme/api:af/x-1": [42]}}`, where `over` also takes
 * `checks`. It reads the variables of each query and logs one entry for each call in `asked`: the pull requests and
 * branches it asked for. A test sets `gh.answer` to answer a call its own way.
 */
export function fakeGh(github) {
  const gh = { asked: [], answer: null };
  gh.exec = async (args) => {
    const vars = {};
    for (let i = 7; i < args.length; i += 2) { const [k, ...v] = args[i + 1].split("="); vars[k] = v.join("="); }
    const parts = [...args[6].matchAll(/ ([pb])(\d+): repository\(owner: \$o(\d+)/g)].map(([, kind, n, at]) => ({ as: `${kind}${n}`, repo: `${vars[`o${at}`]}/${vars[`r${at}`]}`, number: Number(vars[`n${at}`]), head: vars[`h${at}`] }));
    gh.asked.push(parts.map((p) => (p.head ? `${p.repo}:${p.head}` : `${p.repo}#${p.number}`)));
    if (gh.answer) return gh.answer(parts);
    const data = {};
    for (const p of parts) {
      if (p.head) {
        data[p.as] = { nameWithOwner: p.repo, parent: null, pullRequests: { nodes: (github.heads?.[`${p.repo}:${p.head}`] ?? []).map((number) => ({ number, headRefName: p.head, headRepository: { nameWithOwner: p.repo } })) } };
        continue;
      }
      const over = github.prs[`${p.repo}#${p.number}`];
      if (!over) { data[p.as] = null; continue; }
      const { checks, ...rest } = over;
      data[p.as] = { nameWithOwner: p.repo, pullRequest: prNode(p.number, rest, checks ? { checks } : {}) };
    }
    return reply(data);
  };
  return gh;
}
