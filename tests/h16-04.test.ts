import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { openCodexAccount, type CodexAccount } from "../src/s16/harness/account";
import type { CodexLoginHost } from "../src/s16/harness/account-protocol";
import { JitClient } from "../src/s16/client";
import { accountView, type CodexAccountCommand } from "../src/s16/client/codex-account";
import { createS16ClientHandler } from "../src/s16/http";
import { AppError } from "../src/errors";
import { composedFixture } from "./fixtures/s15-composition";

let accounts: CodexAccount[] = [], stores: Database[] = [];
afterEach(async () => {
  for (const service of accounts) await service.close();
  for (const db of stores) db.close();
  accounts = []; stores = [];
});

function fixture() {
  const db = new Database(":memory:");
  stores.push(db);
  const config = {
    generation: 1, immediate: false, signedIn: false, included: true, user: "person", workspace: "personal",
    billingWorkspace: "personal", paid: false, quota: false, api: false, failedRenewal: false, code: "TEST-0000",
    browser: false, mixedOrigin: false, revoked: false, platform: "linux", quotaUnknown: false, routingPlan: null as string | null,
  };
  const methods: string[] = [];
  const expiries: (() => Promise<void>)[] = [];
  let notify!: (method: string, params: object) => void;
  const host: CodexLoginHost = {
    sha256: "3a06dba71debee8e224a2456767df20081b94478eae5341af05a8ba5f132885f", home: "/providers/test",
    launch(spec) {
      expect(spec).toEqual({ isolation: "provider-only", cwd: "/empty", env: { HOME: "/empty", CODEX_HOME: host.home },
        args: ["app-server", "--listen", "stdio://", "-c", 'forced_login_method="chatgpt"'] });
      const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
      const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr, exitCode: null, signalCode: null,
        kill() { queueMicrotask(() => child.emit("close")); return true; } });
      const emit = (frame: object) => stdout.write(JSON.stringify(frame) + "\n");
      notify = (method, params) => { emit({ method, params }); };
      stdin.on("data", chunk => {
        const { id, method, params } = JSON.parse(String(chunk));
        methods.push(method);
        const reply = (result: object) => emit({ id, result });
        switch (method) {
          case "initialize":
            expect(params.capabilities).toEqual({ experimentalApi: true, optOutNotificationMethods: ["skills/changed"] });
            return reply({ userAgent: "jit_h16/0.177.4 (fixture)", codexHome: host.home, platformOs: config.platform });
          case "initialized": return;
          case "account/read":
            if (config.routingPlan) notify("account/updated", { authMode: "chatgpt", planType: config.routingPlan, reason: "workspaceRoutingReady" });
            if (config.failedRenewal && params.refreshToken) return emit({ id, error: { message: "private-peer-message" } });
            return reply({ account: !config.signedIn || config.revoked ? null : config.api ? { type: "apiKey" } :
              { type: "chatgpt", email: "owner@example.test", planType: "plus" }, userId: config.user,
              workspaceRouting: { backendOrigin: "https://chatgpt.com", accountRoutingOverride: "NO_CONSTRAINT",
                chatgptAccountId: config.workspace }, requiresOpenaiAuth: true });
          case "account/login/start":
            expect(params).toEqual({ type: "chatgptDeviceCode" });
            if (config.browser) return reply({ type: "chatgpt", loginId: "flow", authUrl: "https://example.test/private" });
            reply({ type: "chatgptDeviceCode", userCode: config.code, loginId: "flow",
              verificationUrl: config.mixedOrigin ? "https://example.test/device" : "https://auth.openai.com/codex/device" });
            if (config.immediate) complete();
            return;
          case "account/login/cancel":
            expect(params).toEqual({ loginId: "flow" });
            return reply({ status: "canceled" });
          case "account/logout": config.signedIn = false; return reply({});
          case "account/rateLimits/read":
            return reply({ accountId: config.billingWorkspace, ordinaryUsageAllowed: config.quotaUnknown ? null : !config.quota,
              rateLimits: { planType: "plus", limitId: "codex", credits: { hasCredits: config.paid, unlimited: false },
                primary: { usedPercent: 25 }, secondary: null, rateLimitReachedType: null, spendControlReached: false } });
          default: throw new Error("unexpected_provider_call");
        }
      });
      return child as unknown as ChildProcessWithoutNullStreams;
    },
  };
  async function open(launcher = host) {
    const service = await openCodexAccount({ db, host: launcher, instanceId: "personal",
      scheduleExpiry(ms, fire) { expect(ms).toBe(600000); expiries.push(fire); return () => {}; },
      ownerGeneration: () => config.generation, includedOnly: () => config.included });
    accounts.push(service);
    return service;
  }
  function complete(success = true, loginId = "flow") {
    config.signedIn = success;
    notify("account/login/completed", { loginId, success, error: success ? null : "private-peer-message" });
    notify("account/updated", { authMode: success ? "chatgpt" : null });
  }
  return { config, open, host, db, complete, methods, expiries, notify: (method: string, params: object) => notify(method, params),
    warning(params: object) { notify("configWarning", params); },
    external() { notify("account/updated", { authMode: "chatgptAuthTokens" }); }, revoke() { config.revoked = true; notify("account/updated", { authMode: null }); } };
}
const command = (service: CodexAccount, action: CodexAccountCommand) =>
  service.command({ action, revision: service.view().revision }, () => {});

test("the login-only channel refuses sandbox warnings and unexpected config fields", async () => {
  const expected = { summary: "Codex's Linux sandbox uses bubblewrap and needs access to create user namespaces.", details: null };
  for (const warning of [expected, { ...expected, details: "untrusted" }, { ...expected, extra: true }, { ...expected, summary: "other" }]) {
    const f = fixture(), service = await f.open();
    f.warning(warning);
    expect(service.view().state).toBe("unavailable");
    expect(f.methods).toEqual(["initialize", "initialized"]);
  }
});

test("empty setup, private handoff, verified restart and durable logout with no inference", async () => {
  const f = fixture(), service = await f.open();
  expect(service.view().state).toBe("signedOut");
  const start = await command(service, "start");
  expect(start.code).toBe("TEST-0000");
  expect(service.view()).not.toHaveProperty("code");
  expect((await command(service, "refresh")).state).toBe("pending");
  f.complete();
  expect(await command(service, "refresh")).toMatchObject({ state: "connected", email: "owner@example.test" });
  expect(service.connection()).toMatchObject({ userId: "person", accountId: "personal", plan: "plus", home: "/providers/test" });
  f.config.included = false;
  expect(() => service.connection()).toThrow("harness_billing_unproven");
  f.config.included = true;
  const stored = JSON.stringify(f.db.query("SELECT * FROM h16_accounts").all());
  for (const privateValue of ["TEST-0000", "flow", "owner@example.test", '"person"']) expect(stored).not.toContain(privateValue);
  await service.close();
  const restored = await f.open();
  expect(restored.view().state).toBe("expired");
  expect(() => restored.connection()).toThrow("route_needs_login");
  expect((await command(restored, "refresh")).state).toBe("connected");
  expect(f.methods.filter(m => m === "account/login/start")).toHaveLength(1);
  const previous = restored.view().revision;
  expect((await command(restored, "logout")).state).toBe("signedOut");
  await expect(restored.command({ action: "logout", revision: previous }, () => {})).rejects.toMatchObject({ code: "account_changed" });
  await restored.close();
  expect((await f.open()).view().state).toBe("signedOut");
  expect(f.methods.some(name => /thread|turn|credits/i.test(name))).toBe(false);
});

test("cancel, stale completion, failed login and unsolicited existing credentials never create a binding", async () => {
  const f = fixture(), service = await f.open();
  await command(service, "start");
  expect((await command(service, "cancel")).state).toBe("signedOut");
  f.complete();
  expect((await command(service, "refresh")).state).toBe("signedOut");
  expect((await command(service, "start")).state).toBe("changed");
  await command(service, "logout");
  await command(service, "start");
  f.complete(false);
  expect((await command(service, "refresh")).state).toBe("expired");
  await command(service, "start");
  f.complete(true, "foreign");
  expect((await command(service, "refresh")).state).not.toBe("connected");
  expect(f.methods).not.toContain("account/rateLimits/read");
});

test("only a verified launcher can start and only the fixed device flow can leave protected settings", async () => {
  const f = fixture();
  for (const patch of [{ sha256: "unknown" }, { home: "/providers/../operator" }]) {
    await expect(f.open({ ...f.host, ...patch })).rejects.toThrow("codex_login_unavailable");
  }
  expect(f.methods).toEqual([]);
  for (const issue of ["mixedOrigin", "browser"] as const) {
    const g = fixture();
    g.config[issue] = true;
    await expect(command(await g.open(), "start")).rejects.toMatchObject({ code: "codex_login_unavailable" });
  }
  expect(accountView({ state: "pending", revision: crypto.randomUUID(), email: null, code: "TEST-0000" }, false)).toBeNull();
  expect(accountView({ state: "connected", revision: crypto.randomUUID(), email: null, accessToken: "private" }, false)).toBeNull();
});

test("account, workspace, owner, quota or billing drift holds work without a paid fallback", async () => {
  for (const [patch, expected] of [
    [{ user: "other" }, "changed"], [{ workspace: "other" }, "changed"], [{ api: true }, "changed"],
    [{ generation: 2 }, "changed"], [{ billingWorkspace: "other" }, "changed"], [{ quota: true }, "quota"],
    [{ paid: true }, "billing"], [{ included: false }, "billing"], [{ quotaUnknown: true }, "billing"],
  ] as const) {
    const f = fixture(), service = await f.open();
    await command(service, "start");
    f.complete();
    expect((await command(service, "refresh")).state).toBe("connected");
    Object.assign(f.config, patch);
    expect((await command(service, "refresh")).state).toBe(expected);
    expect(f.methods.some(name => /thread|turn|credits/i.test(name))).toBe(false);
  }
});

test("revocation and renewal failure fence the session and withhold raw peer data", async () => {
  const f = fixture(), service = await f.open();
  await command(service, "start");
  f.complete();
  await command(service, "refresh");
  f.revoke();
  expect(service.view()).toMatchObject({ state: "expired", email: null });
  expect((await command(service, "refresh")).state).toBe("expired");
  f.config.failedRenewal = true;
  await expect(command(service, "refresh")).rejects.toMatchObject({ code: "codex_login_unavailable" });
  expect(service.view()).toMatchObject({ state: "unavailable", email: null });
});

test("the S16 client requires an owner and CSRF and never places the code in bootstrap or GET", async () => {
  const f = fixture(), service = await f.open(), composition = await composedFixture();
  f.config.code = "TEST-12ABC";
  const origin = "http://localhost:3099";
  try {
    const handle = createS16ClientHandler(composition.service.conversation, {
      origin, cookieName: "owner", codexAccount: service,
      authentication: {
        authenticate(token) {
          if (token !== "owner-session") throw new AppError("authentication_required", 401);
          return { actor: composition.owner, csrf: "test-csrf" };
        },
        verifyCsrf(expected, supplied) { if (expected !== supplied) throw new AppError("csrf_rejected", 403); },
      },
    });
    const url = origin + "/api/s16/client/codex-account";
    expect((await handle(new Request(url))).status).toBe(401);
    expect((await handle(new Request(url, { method: "POST", headers: { origin, cookie: "owner=owner-session" } }))).status).toBe(403);
    for (const source of [undefined, "null", "https://other.example.test"]) {
      const headers = new Headers({ cookie: "owner=owner-session", "x-csrf-token": "test-csrf" });
      if (source) headers.set("origin", source);
      const denied = await handle(new Request(url, { method: "POST", headers }));
      expect(denied.status).toBe(403);
      expect(await denied.json()).toEqual({ error: "origin_rejected" });
    }
    const client = new JitClient({ origin, fetch: async request => {
      request.headers.set("cookie", "owner=owner-session");
      request.headers.set("origin", origin);
      const result = await handle(request);
      expect(result.headers.get("cache-control")).toContain("no-store");
      return result;
    } });
    expect((await client.bootstrap()).capabilities.codexAccount).toEqual({ available: true, state: "signedOut" });
    const initial = await client.codexAccount();
    const login = await client.codexAccount({ action: "start", revision: initial.revision });
    expect(login.code).toBe(f.config.code);
    for (const code of ["TEST-123", "TEST-123456", "TEST-ABCDE\n", "test-12345", "TEST-AB CD"]) {
      expect(accountView({ ...login, code }, true)).toBeNull();
    }
    expect(accountView(login, false)).toBeNull();
    expect(await client.codexAccount()).not.toHaveProperty("code");
    const pending = await client.bootstrap();
    expect(pending.capabilities.codexAccount).toEqual({ available: true, state: "pending" });
    expect(JSON.stringify(pending)).not.toContain(login.code!);
    for (const extra of [{ state: "unknown" }, { email: "private@example.test" }, { code: login.code }, { revision: login.revision }]) {
      const invalid = new JitClient({ origin, fetch: async request => {
        request.headers.set("cookie", "owner=owner-session");
        const response = await handle(request);
        const body = await response.json();
        Object.assign(body.capabilities.codexAccount, extra);
        return Response.json(body);
      } });
      await expect(invalid.bootstrap()).rejects.toMatchObject({ code: "client_protocol_invalid" });
    }
    f.complete();
    expect((await client.codexAccount({ action: "refresh", revision: login.revision })).state).toBe("connected");
    expect(composition.vmCalls).toEqual([]);
  } finally { await composition.close(); }
});

test("coalesced login completion is correlated, then foreign auth invalidates the account", async () => {
  const f = fixture(), service = await f.open();
  f.config.immediate = true;
  await command(service, "start");
  expect((await command(service, "refresh")).state).toBe("connected");
  f.external();
  expect(service.view().state).toBe("changed");
  expect((await command(service, "refresh")).state).toBe("changed");
});

test("a late owner change withholds the handoff and a parallel command cannot reuse the old revision", async () => {
  const f = fixture(), service = await f.open();
  const input = { action: "start", revision: service.view().revision };
  let valid = true;
  const attempt = service.command(input, () => { if (!valid) throw new AppError("authentication_required", 401); });
  const duplicate = service.command(input, () => {});
  valid = false;
  await expect(duplicate).rejects.toMatchObject({ code: "account_changed" });
  await expect(attempt).rejects.toMatchObject({ code: "codex_login_unavailable" });
  expect(f.methods).not.toContain("account/login/start");
  expect(service.view().email).toBeNull();
});


test("an expired device handoff cancels only its own login and the same service can retry", async () => {
  const f = fixture(), service = await f.open();
  const first = await command(service, "start");
  await f.expiries[0]!();
  expect(service.view().state).toBe("signedOut");
  expect(f.methods.filter(x => x === "account/login/cancel")).toHaveLength(1);
  const next = await command(service, "start");
  expect(next.state).toBe("pending");
  expect(next.revision).not.toBe(first.revision);
  await f.expiries[0]!();
  expect(service.view().state).toBe("pending");
  f.complete();
  expect((await command(service, "refresh")).state).toBe("connected");
  await f.expiries[1]!();
  expect(service.view().state).toBe("connected");
});

test("the initial routing notice during a cold read cannot replace or invalidate matching account proof", async () => {
  const f = fixture(), initial = await f.open();
  await command(initial, "start");
  f.complete();
  expect((await command(initial, "refresh")).state).toBe("connected");
  await initial.close();
  f.config.routingPlan = "plus";
  const restored = await f.open();
  expect((await command(restored, "refresh")).state).toBe("connected");
  f.notify("account/updated", { authMode: "chatgpt", planType: "plus", reason: "workspaceRoutingReady" });
  expect(() => restored.connection()).toThrow("route_needs_login");
  await restored.close();
  f.config.routingPlan = "pro";
  expect((await command(await f.open(), "refresh")).state).toBe("changed");
  expect(f.methods.filter(m => m === "account/login/start")).toHaveLength(1);
});

test("an initial routing notice cannot adopt a different workspace or grant spending", async () => {
  const f = fixture(), initial = await f.open();
  await command(initial, "start");
  f.complete();
  f.config.included = false;
  expect((await command(initial, "refresh")).state).toBe("billing");
  await initial.close();
  f.config.routingPlan = "plus";
  const reopened = await f.open();
  expect((await command(reopened, "refresh")).state).toBe("billing");
  expect(() => reopened.connection()).toThrow("harness_billing_unproven");
  await reopened.close();
  f.config.workspace = "other";
  expect((await command(await f.open(), "refresh")).state).toBe("changed");
  expect(f.methods.filter(name => name === "account/rateLimits/read")).toHaveLength(2);
});
