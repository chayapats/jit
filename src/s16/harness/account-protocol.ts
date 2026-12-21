import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { childLines } from "./stdio";

type Frame = Record<string, unknown>;
type Request = { method: "account/read"; params: { refreshToken: boolean } }
  | { method: "model/list"; params: { limit: 64; includeHidden: false } }
  | { method: "account/login/start"; params: { type: "chatgptDeviceCode" } }
  | { method: "account/login/cancel"; params: { loginId: string } }
  | { method: "account/logout" | "account/rateLimits/read"; params: Record<string, never> };

/** Protected launcher contract. Only the service can measure and start the approved, isolated executable. */
export interface CodexLoginHost {
  readonly sha256: string;
  readonly home: string;
  launch(spec: {
    args: readonly string[];
    cwd: "/empty";
    env: { HOME: "/empty"; CODEX_HOME: string };
    isolation: "provider-only";
  }, screenTurn?: boolean): ChildProcessWithoutNullStreams;
}

function object(value: unknown): Frame {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid_account_frame");
  return value as Frame;
}

/** The harness supplies its own tools. Decline only upstream skill cache invalidations. */
export function codexInitialization() {
  return { clientInfo: { name: "jit_h16", title: "Jit", version: "0.1.0" },
    capabilities: { experimentalApi: true, optOutNotificationMethods: ["skills/changed"] } };
}

/** Initial routing discovery is informational. It cannot stand in for the guarded account/read result. */
export function initialRoutingPlan(value: Frame): string | null {
  return value.authMode === "chatgpt" && value.reason === "workspaceRoutingReady" &&
    typeof value.planType === "string" && value.planType.length > 0 && Object.keys(value).length === 3 ? value.planType : null;
}

/** Dedicated managed-auth channel. No inference, token import, browser callback or external credential RPC. */
export async function openAccountChannel(host: CodexLoginHost, observe: (method: string, params: Frame) => void) {
  if (host.sha256 !== "3a06dba71debee8e224a2456767df20081b94478eae5341af05a8ba5f132885f" ||
      !/^\/providers\/[a-zA-Z0-9_-]{1,80}$/.test(host.home)) throw new Error("codex_login_unavailable");
  const child = host.launch({
    args: ["app-server", "--listen", "stdio://", "-c", 'forced_login_method="chatgpt"'],
    env: { HOME: "/empty", CODEX_HOME: host.home }, cwd: "/empty", isolation: "provider-only",
  });
  let id = 0, stopped = false;
  let pending: PromiseWithResolvers<Frame> | undefined;
  function fail() {
    if (stopped) return;
    stopped = true;
    pending?.reject(new Error("codex_login_unavailable"));
    pending = undefined;
    void pipe.close();
    observe("closed", {});
  }
  const pipe = childLines(child, raw => {
    const frame = object(raw);
    if ("method" in frame) {
      if ("id" in frame || "result" in frame || "error" in frame || typeof frame.method !== "string") return fail();
      if (frame.method === "remoteControl/status/changed") return;
      if (!["account/login/completed", "account/updated", "account/rateLimits/updated"].includes(frame.method)) return fail();
      observe(frame.method, object(frame.params));
    } else {
      if (!pending || frame.id !== id || "error" in frame) return fail();
      pending.resolve(object(frame.result));
      pending = undefined;
    }
  }, fail);
  async function rpc(method: string, params: object) {
    if (pending || stopped) throw new Error("codex_login_unavailable");
    const response = pending = Promise.withResolvers<Frame>();
    const timeout = setTimeout(fail, 15000);
    try {
      try { pipe.write({ id: ++id, method, params }); } catch { fail(); }
      return await response.promise;
    } finally { clearTimeout(timeout); }
  }
  try {
    const init = await rpc("initialize", codexInitialization());
    if (typeof init.userAgent !== "string" || !init.userAgent.startsWith("jit_h16/0.177.4 ") ||
        init.codexHome !== host.home || init.platformOs !== "linux") throw new Error();
    pipe.write({ method: "initialized" });
  } catch {
    fail();
    await pipe.close();
    throw new Error("codex_login_unavailable");
  }
  return {
    request(input: Request) { return rpc(input.method, input.params); },
    close() { fail(); return pipe.close(); },
  };
}
