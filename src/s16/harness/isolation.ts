import { isDeepStrictEqual } from "node:util";
import type { VmSession } from "../../s15/vm/types";

const binary = "3a06dba71debee8e224a2456767df20081b94478eae5341af05a8ba5f132885f";
const executor = "91440e8db05c79252bc38ecc991b327db5c84f632afc64fd1024b13e8a74e059";

/** Offline evidence cannot qualify an installed route. No caller-supplied feature flag can grant access. */
export function codexIsolationReadiness(version: string, sha256: string, executorSha256?: string) {
  const pinned = version === "0.177.4" && sha256 === binary &&
    (executorSha256 === undefined || executorSha256 === executor);
  return { available: false, reason: pinned ? "isolation_unqualified" : "unsupported_binary" } as const;
}

type Profile = "interpret" | "guest-canary";

/** One fresh process and dedicated VM per probe. An empty list is significant even on turn/start. */
export function codexEnvironments(profile: Profile) {
  if (profile === "interpret") return [];
  if (profile !== "guest-canary") throw new Error("unsupported_profile");
  return [{ environmentId: "guest", cwd: "/workspace", runtimeWorkspaceRoots: ["/workspace"] }];
}

/** Explicit selection for experimental app-server 0.177.4. The guest profile is only for offline qualification. */
export function codexIsolationProfile(profile: Profile) {
  const guest = profile === "guest-canary";
  return {
    environments: codexEnvironments(profile),
    dynamicTools: [],
    allowProviderModelFallback: false,
    config: {
      project_doc_max_bytes: 0,
      web_search: "disabled",
      agents: { enabled: false },
      tools: { experimental_request_user_input: { enabled: false }, update_plan: { enabled: false } },
      features: {
        shell_tool: guest, goals: false, hooks: false, view_image: false, shell_snapshot: false,
        plugins: false, apps: false, image_generation: false, browser_use: false, computer_use: false,
      },
    },
  };
}

/** Compare the loaded thread, independently of connection readiness. Missing or extra roots fail closed. */
export function checkCodexSelection(profile: Profile, environments: unknown, roots: unknown): void {
  const expected = codexEnvironments(profile);
  if (!isDeepStrictEqual(environments, expected) || !isDeepStrictEqual(roots, expected.flatMap(e => e.runtimeWorkspaceRoots))) {
    throw new Error("unproven_environment");
  }
}

/**
 * Bind one dedicated VM15 lease. Use the returned signal for the provider process and check before
 * each input and result. The host supplies revocation signals even when the provider stops responding.
 * A failed cancellation stays observable via close() and never permits reuse.
 */
export function fenceCodexGuest(
  vm: Pick<VmSession, "id" | "cancel">,
  authority: { workspace: AbortSignal; quota: AbortSignal; connection: AbortSignal; currentLease: () => string },
) {
  const id = vm.id;
  const stopped = new AbortController();
  let cleanup: Promise<void> | undefined;
  function stop() {
    if (stopped.signal.aborted) return;
    for (const signal of signals) signal.removeEventListener("abort", stop);
    cleanup = Promise.resolve().then(() => vm.cancel());
    void cleanup.catch(() => {});
    stopped.abort();
  }
  const signals = [authority.workspace, authority.quota, authority.connection];
  for (const signal of signals) signal.addEventListener("abort", stop, { once: true });
  if (!id || signals.some(signal => signal.aborted)) stop();
  return {
    signal: stopped.signal,
    check(status: unknown, environments: unknown, roots: unknown) {
      try {
        if (stopped.signal.aborted || status !== "ready" || authority.currentLease() !== id) throw new Error();
        checkCodexSelection("guest-canary", environments, roots);
        if (stopped.signal.aborted) throw new Error();
      } catch {
        stop();
        throw new Error("guest_lease_unavailable");
      }
    },
    close() { stop(); return cleanup!; },
  };
}
