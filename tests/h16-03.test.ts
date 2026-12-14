import { expect, test } from "bun:test";
import { checkCodexSelection, codexEnvironments, codexIsolationProfile, codexIsolationReadiness,
  fenceCodexGuest } from "../src/s16/harness/isolation";

const binary = "3a06dba71debee8e224a2456767df20081b94478eae5341af05a8ba5f132885f";
const server = "91440e8db05c79252bc38ecc991b327db5c84f632afc64fd1024b13e8a74e059";
const guest = { environmentId: "guest", cwd: "/workspace", runtimeWorkspaceRoots: ["/workspace"] };
const root = ["/workspace"];

test("even the measured pair cannot authorize a live launch", () => {
  for (const executor of [server, undefined]) {
    expect(codexIsolationReadiness("0.177.4", binary, executor))
      .toEqual({ available: false, reason: "isolation_unqualified" });
  }
  for (const [version, sha, executor] of [["0.177.40", binary, server], ["0.177.4", "", server], ["0.177.4", binary, "other"]] as const) {
    expect(codexIsolationReadiness(version, sha, executor)).toEqual({ available: false, reason: "unsupported_binary" });
  }
});

test("no default selection, hosted tools, user prompts, project docs, hooks or subagents", () => {
  const params = codexIsolationProfile("interpret");
  expect(params).toEqual({
    environments: [], dynamicTools: [], allowProviderModelFallback: false,
    config: {
      project_doc_max_bytes: 0, web_search: "disabled", agents: { enabled: false },
      tools: { experimental_request_user_input: { enabled: false }, update_plan: { enabled: false } },
      features: { shell_tool: false, goals: false, hooks: false, view_image: false, shell_snapshot: false,
        plugins: false, apps: false, image_generation: false, browser_use: false, computer_use: false },
    },
  });
  params.config.features.hooks = true;
  expect(codexIsolationProfile("guest-canary").config.features.hooks).toBe(false);
  expect(codexEnvironments("guest-canary")).toEqual([guest]);
  expect(() => codexIsolationProfile("resume" as never)).toThrow("unsupported_profile");
  for (const bad of [undefined, null, {}, [guest], ["local"]]) {
    expect(() => checkCodexSelection("interpret", bad, [])).toThrow("unproven_environment");
  }
  expect(() => checkCodexSelection("interpret", [], root)).toThrow("unproven_environment");
});

function probe(cancel?: () => Promise<void>) {
  const workspace = new AbortController(), quota = new AbortController(), connection = new AbortController();
  const calls = { cancelled: 0, lease: "lease-1", sent: 0, released: 0 };
  const fence = fenceCodexGuest({
    id: calls.lease, async cancel() { calls.cancelled++; await cancel?.(); },
  }, { workspace: workspace.signal, quota: quota.signal, connection: connection.signal, currentLease: () => calls.lease });
  function send(status: unknown, selection: unknown, roots: unknown) {
    fence.check(status, selection, roots);
    calls.sent++;
    return () => { fence.check(status, selection, roots); calls.released++; };
  }
  return { workspace, quota, connection, calls, fence, send };
}

test("the guest must be the only selected environment and ready for this exact workspace", async () => {
  for (const args of [
    ["ready", null, root], ["ready", [], root], ["ready", [guest, { environmentId: "local" }], root],
    ["ready", [{ ...guest, cwd: "/other" }], root], ["ready", [{ ...guest, runtimeWorkspaceRoots: ["/"] }], root],
    ["ready", [guest], [...root, "/other"]], ["ready", [guest], undefined], ["ready", [{ ...guest, environmentId: "other" }], root],
    ["unknown", [guest], root], ["disconnected", [guest], root], [undefined, [guest], root],
  ] as const) {
    const { send, calls, fence } = probe();
    expect(() => send(args[0], args[1], args[2])).toThrow("guest_lease_unavailable");
    expect(fence.signal.aborted).toBe(true);
    expect(() => send("ready", [guest], root)).toThrow("guest_lease_unavailable");
    expect(calls.sent).toBe(0);
    await fence.close();
    expect(calls.cancelled).toBe(1);
  }
});

for (const loss of ["workspace", "quota", "connection", "replacement"] as const) {
  test("fence pending results and new dispatch on " + loss, async () => {
    const p = probe();
    const release = p.send("ready", [guest], root);
    if (loss === "replacement") p.calls.lease = "lease-2";
    else {
      p[loss].abort();
      expect(p.fence.signal.aborted).toBe(true);
    }
    expect(release).toThrow("guest_lease_unavailable");
    p.calls.lease = "lease-1";
    expect(() => p.send("ready", [guest], root)).toThrow("guest_lease_unavailable");
    await Promise.all([p.fence.close(), p.fence.close()]);
    expect(p.calls).toEqual({ cancelled: 1, lease: "lease-1", sent: 1, released: 0 });
  });
}

test("a failed guest shutdown stays fenced and reports uncertainty", async () => {
  const p = probe(async () => { throw new Error("unsettled"); });
  p.send("ready", [guest], root)();
  expect(p.calls.released).toBe(1);
  p.connection.abort();
  await expect(p.fence.close()).rejects.toThrow("unsettled");
  expect(p.fence.signal.aborted).toBe(true);
});
