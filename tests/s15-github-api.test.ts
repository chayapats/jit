import { afterEach, expect, test } from "bun:test";
import { GithubApiGateway, githubProtectionMatches, githubReadiness, type GithubEffect, type GithubEffectResult } from "../src/s15/github";
import type { AdapterResult } from "../src/s15/policy";
import { base, head, nextHead, repo } from "./fixtures/s15-github";
import { digest, canonical } from "../src/s15/github/validation";
import { ref } from "./fixtures/s15-policy";
const servers: ReturnType<typeof Bun.serve>[] = [];
afterEach(() => { servers.splice(0).forEach(s => s.stop(true)); });
function fixture(inventory?: (page: number) => Response, maxItems?: number) {
  const branchUrls: string[] = [];
  const state = { head, base, checks: true, reviews: true, strict: true, merged: false, writes: [] as { path: string; body: any }[], beforeMerge: null as (() => void) | null };
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const u = new URL(request.url), path = u.pathname;
    if (path.endsWith("/git/ref/heads/main")) return Response.json({ object: { sha: state.base } });
    if (path.endsWith("/protection")) return Response.json({ required_status_checks: { strict: state.strict, contexts: ["ci"] }, enforce_admins: { enabled: true }, required_pull_request_reviews: { required_approving_review_count: 1, dismiss_stale_reviews: true, require_code_owner_reviews: false }, required_conversation_resolution: { enabled: true } });
    if (path.endsWith("/issues")) return Response.json([{ number: 42, title: "Bounded fix", body: "## Deliverable\nFix the selected behavior.\n## Acceptance criteria\n- [ ] Behavior passes\n", assignees: [] }]);
    if (path.endsWith("/issues/42/comments")) return Response.json([]);
    if (path.endsWith("/branches")) return inventory?.(Number(u.searchParams.get("page") ?? 1)) ?? Response.json([{ name: "main" }, { name: "jit/issue-42" }]);
    const pull = () => ({ number: 1, title: "Fix #42", body: "Closes #42", state: "open", merged: state.merged, draft: false, mergeable: true, mergeable_state: "clean", head: { sha: state.head, ref: "jit/issue-42", repo: { full_name: repo.name } }, base: { sha: state.base, ref: "main", repo: { full_name: repo.name } } });
    if (path.endsWith("/pulls")) return Response.json(inventory ? [] : [pull()]);
    if (path.endsWith("/pulls/1")) return Response.json(pull());
    if (path.endsWith("/check-runs")) return Response.json({ total_count: 1, check_runs: [{ id: 1, name: "ci", head_sha: state.head, status: "completed", conclusion: state.checks ? "success" : "failure" }] });
    if (path.endsWith("/statuses")) return Response.json([]);
    if (path.endsWith("/reviews")) return Response.json(state.reviews ? [{ id: 1, user: { login: "reviewer" }, state: "APPROVED", commit_id: state.head, body: "Approved" }] : []);
    if (path === "/graphql") return Response.json({ data: { repository: { pullRequest: { headRefOid: state.head, baseRefOid: state.base, reviewDecision: state.reviews ? "APPROVED" : "REVIEW_REQUIRED", reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] } } } } });
    if (path.endsWith("/merge") && request.method === "PUT") {
      const body = await request.json(); state.writes.push({ path, body }); state.beforeMerge?.();
      if (body.sha !== state.head) return Response.json({ message: "Head changed" }, { status: 409 });
      if (!state.strict || !state.checks || !state.reviews || state.base !== base) return Response.json({ message: "Required server conditions failed" }, { status: 405 });
      state.merged = true; return Response.json({ merged: true, sha: nextHead });
    }
    return new Response(null, { status: 404 });
  } }); servers.push(server);
  const gateway = new GithubApiGateway({ repositories: [repo], credential: () => "api_fixture_identity", production: () => ({ consequence: "none", fence: null, evidence: [{ ref: "protected:production", observedAt: 1000 }] }), push: { async push() { throw new Error("not a push fixture"); }, async readHead() { return null; } }, now: () => 1000,
    ...(maxItems === undefined ? {} : { maxItems }), fetch: ((url, init) => {
      const u = new URL(String(url));
      if (u.pathname.endsWith("/branches")) branchUrls.push(u.href);
      return fetch(`http://127.0.0.1:${server.port}${u.pathname}${u.search}`, init);
    }) as typeof fetch });
  const effect = async (): Promise<GithubEffect> => { const snapshot = await gateway.snapshot(repo, 1); return { contract: "s15-github-effect/v1", key: "merge_42", repository: repo.name, target: "main", issue: 42, head, base, branch: "jit/issue-42", evidenceHash: digest("evidence"), snapshotVersion: snapshot.version, operation: { kind: "merge", pull: 1 }, bundle: ref("bundle"), diffHash: digest("diff"), mergeRequirements: { requiredChecks: ["ci"], requiredApprovals: 1, requireCodeOwners: false } }; };
  return { state, gateway, effect, branchUrls };
}
const names = (count: number, offset = 0) => Array.from({ length: count }, (_, i) => ({ name: "feature-" + (offset + i) }));
const link = (page: number, rel: string) => `<https://api.github.com/repositories/123/branches?per_page=100&page=${page}>; rel="${rel}"`;
const first = link(2, "next") + ", " + link(2, "last");
const last = link(1, "prev") + ", " + link(1, "first");
const rows = (list: unknown[], links: string) => Response.json(list, { headers: { link: links } });
test("a later branch alone keeps the issue owned across two consistent reads", async () => {
  const f = fixture(page => page === 1 ? rows(names(100), first) : rows([{ name: "jit/42-work" }], last));
  const s = await f.gateway.snapshot(repo, null);
  expect(s.issues[0]).toMatchObject({ branches: ["jit/42-work"], pulls: [], assignees: [] });
  expect(githubReadiness(s)[0]!.state).toBe("owned");
  expect(f.branchUrls).toEqual([1, 2, 1, 2].map(page => `https://api.github.com/repos/${repo.name}/branches?per_page=100&page=${page}`));
  expect(f.state.writes).toEqual([]);
});
test("short and full final branch pages distinguish a complete read from truncation", async () => {
  const short = fixture(() => Response.json([...names(98), { name: "feature/café" }]));
  expect(githubReadiness(await short.gateway.snapshot(repo, null))[0]!.state).toBe("ready");
  expect(short.branchUrls).toHaveLength(1);
  const full = fixture(page => Response.json(page === 1 ? names(100) : []));
  expect(githubReadiness(await full.gateway.snapshot(repo, null))[0]!.state).toBe("ready");
  expect(full.branchUrls).toHaveLength(4);
  const two = fixture(page => page === 1 ? rows(names(100), first) : rows(names(100, 100), last));
  expect(githubReadiness(await two.gateway.snapshot(repo, null))[0]!.state).toBe("ready");
  expect(two.branchUrls).toHaveLength(4);
});
test("a bounded ten-page branch read accepts 1000 distinct names and refuses more", async () => {
  const pages = (count: number) => fixture(page => {
    const links = [...(page > 1 ? [link(page - 1, "prev"), link(1, "first")] : []),
      ...(page < count ? [link(page + 1, "next"), link(count, "last")] : [])];
    return rows(names(100, (page - 1) * 100), links.join(", "));
  });
  const bound = pages(10);
  expect(githubReadiness(await bound.gateway.snapshot(repo, null))[0]!.state).toBe("ready");
  expect(bound.branchUrls).toHaveLength(20);
  const excess = pages(11);
  await expect(excess.gateway.snapshot(repo, null)).rejects.toThrow("github_read_incomplete");
  expect(excess.branchUrls).toHaveLength(1);
});
test("bad pagination cannot redirect a credential or truncate a branch inventory", async () => {
  for (const header of [first.replace("api.github.com", "elsewhere.invalid"), first.replace("page=2", "page=3"),
    first.replace("per_page=100", "per_page=1"), first + ", " + link(2, "next"), link(2, "last"), "malformed"]) {
    const f = fixture(() => rows(names(100), header));
    await expect(f.gateway.snapshot(repo, null)).rejects.toThrow("github_read_incomplete");
    expect(f.branchUrls).toEqual([`https://api.github.com/repos/${repo.name}/branches?per_page=100&page=1`]);
  }
});
test("incomplete, duplicate, invalid, inconsistent or explicitly limited data produces no readiness", async () => {
  let n = 0;
  for (const f of [
    fixture(() => rows(names(99), first)),
    fixture(() => Response.json(names(101))),
    fixture(() => Response.json(names(5)), 5),
    fixture(page => page === 1 ? rows(names(100), first) : rows(names(1, 100), last), 101),
    fixture(page => Response.json(page === 1 ? names(100) : names(1, 100))),
    fixture(page => page === 1 ? rows(names(100), first) : new Response(null, { status: 403 })),
    fixture(page => page === 1 ? rows(names(100), first) : rows([], last)),
    fixture(page => page === 1 ? rows(names(100), first) : rows(names(1), last)),
    fixture(page => page === 1 ? rows(names(100), first) : rows([{ name: null }], last)),
    fixture(page => page === 1 ? rows(names(100), first) : rows([{ name: "jit//42" }], last)),
    fixture(page => page === 1 ? rows(names(100), first) : rows(names(1, 100), link(2, "prev"))),
    fixture(page => page === 1 ? rows(names(100), first.replace('2>; rel="last"', '3>; rel="last"')) : rows(names(1, 100), last)),
    fixture(page => page === 1 ? rows(names(100), first) : rows(names(1, 100 + n++), last)),
  ]) {
    await expect(f.gateway.snapshot(repo, null)).rejects.toThrow("github_read_incomplete");
    expect(f.state.writes).toHaveLength(0);
  }
});
const dispatch = async (send: () => Promise<GithubEffectResult>): Promise<AdapterResult> => { const r = await send(); return { outcome: r.outcome === "rejected" ? "failed" : r.outcome, actual: { attempts: null, steps: null, calls: null, reads: null, outputBytes: null, activeMs: null, spendMinor: null }, transportSettled: true }; };
test("actual GitHub REST protocol reads protection and sends merge with exact sha", async () => {
  const f = fixture(), snapshot = await f.gateway.snapshot(repo, 1); expect(snapshot.issues[0]!.criteria).toHaveLength(1); expect(snapshot.protection.strict).toBe(true); expect(githubProtectionMatches(snapshot.protection, snapshot.protection)).toBe(true);
  const effect = await f.effect(); expect((await f.gateway.mutate(effect, dispatch)).outcome).toBe("succeeded"); expect(f.state.writes[0]!.body).toEqual({ sha: head, merge_method: "merge" });
});
for (const race of ["head", "base", "checks", "reviews"] as const) test(`GitHub server refuses concurrent ${race} change at merge atomically`, async () => {
  const f = fixture(), effect = await f.effect(); f.state.beforeMerge = () => { if (race === "head") f.state.head = nextHead; if (race === "base") f.state.base = nextHead; if (race === "checks") f.state.checks = false; if (race === "reviews") f.state.reviews = false; };
  expect((await f.gateway.mutate(effect, dispatch)).outcome).toBe("failed"); expect(f.state.merged).toBe(false);
});
test("missing strict protection refuses before any merge send", async () => {
  const f = fixture(), effect = await f.effect(); f.state.strict = false;
  await expect(f.gateway.mutate(effect, dispatch)).rejects.toThrow(); expect(f.state.writes).toHaveLength(0);
});

test("PR readback requires the same repository, exact payload, branch, head and base", async () => {
  const f = fixture();
  const effect: GithubEffect = { ...await f.effect(), operation: { kind: "pr_create", title: "Fix #42", body: "Closes #42" } };
  expect((await f.gateway.reconcile(effect)).outcome).toBe("succeeded");
  expect((await f.gateway.reconcile({ ...effect, branch: "other" })).outcome).toBe("unknown");
  expect((await f.gateway.reconcile({ ...effect, head: nextHead })).outcome).toBe("unknown");
  expect((await f.gateway.reconcile({ ...effect, base: nextHead })).outcome).toBe("unknown");
  expect(f.state.writes).toEqual([]);
});

test("a missing or replaced push ref prevents PR creation at the protected gateway", async () => {
  const f = fixture(), current = await f.gateway.snapshot(repo, null, 42);
  const effect: GithubEffect = { ...await f.effect(), snapshotVersion: current.version,
    operation: { kind: "pr_create", title: "Fix #42", body: "Closes #42" } };
  let sent = false;
  await expect(f.gateway.mutate(effect, send => { sent = true; return dispatch(send); })).rejects.toThrow("github_head_changed");
  expect(sent).toBe(false);
});
