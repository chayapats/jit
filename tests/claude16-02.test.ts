import { afterAll, afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeHosts, claudeInstallation, claudeLaunchAllowed, installClaude, openClaude, openClaudeProvider, openClaudeSandbox } from "../ops/assistant/claude";
import { AppError } from "../src/errors";
import { JitClient } from "../src/s16/client";
import { claudeLaunch, type ClaudeTurn } from "../src/s16/harness/claude";
import type { ClaudeAccount } from "../src/s16/harness/claude-account";
import { claudeEnvironment, claudeVersion, type ClaudeLaunch } from "../src/s16/harness/claude-launch";
import { loadClaudeSdk } from "../src/s16/harness/claude-sdk";
import { createS16ClientHandler } from "../src/s16/http";
import { scriptedClaude } from "./fixtures/claude-account";
import { installClaudeSdk } from "./fixtures/claude-sdk";
import { composedFixture } from "./fixtures/s15-composition";

const root = mkdtempSync(join(realpathSync(tmpdir()), "jit-claude-host-"));
const sdk = await loadClaudeSdk(join(installClaudeSdk(root), "sdk.mjs"));
const { active, service } = scriptedClaude(root, sdk);
afterEach(() => { for (const child of active) child.kill("SIGKILL"); });
afterAll(() => rmSync(root, { recursive: true, force: true }));
const turn: ClaudeTurn = { home: "/providers/claude", model: "claude-opus-5-5", effort: "medium", maxTurns: 8 };
const lookup = { name: "lookup", description: "Look up one value.", inputSchema: { type: "object" } };
const auth = (args: string): ClaudeLaunch => ({ command: "/bin/claude", args: args.split(" "), cwd: "/empty", isolation: "provider-only",
  env: { ...claudeEnvironment("/providers/claude"), BROWSER: "true" } });
const needed = `claude_requires_${claudeVersion.replaceAll(".", "_")}`;

test("the launcher starts only the reviewed sign-in commands and turns", () => {
  for (const spec of [auth("auth status --json"), auth("auth login --claudeai"), auth("auth logout"), claudeLaunch(turn), claudeLaunch({ ...turn, tools: [lookup] })])
    expect(claudeLaunchAllowed(spec)).toBe(true);
  const next = claudeLaunch(turn);
  for (const spec of [auth("setup-token"), auth("auth status"), auth("auth login --console"), { ...auth("auth logout"), cwd: "/tmp" as never },
    { ...auth("auth logout"), env: claudeEnvironment("/providers/claude") }, { ...auth("auth logout"), env: { ...auth("auth logout").env, ANTHROPIC_API_KEY: "x" } },
    { ...next, args: [...next.args, "--dangerously-skip-permissions"] }, { ...next, args: next.args.filter(arg => arg !== "--strict-mcp-config") },
    { ...next, args: next.args.map(arg => arg === "--tools=" ? "--tools=Bash" : arg) }, { ...next, args: next.args.map(arg => arg.startsWith("--model=") ? "--model=opus" : arg) },
    { ...next, env: { ...next.env, HTTPS_PROXY: "http://example.com" } }, claudeLaunch({ ...turn, home: "/providers/other" })])
    expect(claudeLaunchAllowed(spec)).toBe(false);
});

test("a host without Claude keeps it off, and a different or changed copy names the needed version", async () => {
  const base = mkdtempSync(join(root, "base-")), other = join(root, "other-claude"), owner = { profiles: base, installationId: "s16_test", ownerGeneration: () => 1 };
  expect(await claudeInstallation(base)).toBe("off");
  expect(await openClaude({ base, ...owner })).toBeNull();
  writeFileSync(other, "not Claude Code", { mode: 0o755 });
  for (const source of [other, join(root, "missing"), root]) await expect(installClaude(base, source)).rejects.toThrow(needed);
  expect(readdirSync(join(base, "claude"))).toEqual([]); // A refused copy leaves nothing behind.
  mkdirSync(join(base, "claude", claudeVersion), { mode: 0o700 });
  writeFileSync(join(base, "claude", claudeVersion, "claude"), "changed", { mode: 0o500 });
  expect(await claudeInstallation(base)).toBe(needed);
  await expect(openClaude({ base, ...owner })).rejects.toThrow(needed);
  expect(existsSync(join(base, "jit-claude-s16_test"))).toBe(false);
});

test("only the owner reaches the Claude account, and only the start reply holds the link", async () => {
  const run = service(), composition = await composedFixture(), origin = "http://localhost:3099", sent: string[] = [];
  try {
    const handle = createS16ClientHandler(composition.service.conversation, {
      origin, cookieName: "owner", claudeAccount: run.account,
      authentication: {
        authenticate(token) {
          if (token !== "owner-session") throw new AppError("authentication_required", 401);
          return { actor: composition.owner, csrf: "test-csrf" };
        },
        verifyCsrf(expected, supplied) { if (expected !== supplied) throw new AppError("csrf_rejected", 403); },
      },
    });
    const url = origin + "/api/s16/client/claude-account", owner = { cookie: "owner=owner-session", origin, "x-csrf-token": "test-csrf", "content-type": "application/json" };
    const post = (body: unknown, headers: Record<string, string> = owner) => handle(new Request(url, { method: "POST", headers, body: JSON.stringify(body) }));
    const { revision } = run.account.view();
    expect((await handle(new Request(url))).status).toBe(401);
    expect((await post({ action: "start", revision }, { ...owner, cookie: "" })).status).toBe(401);
    expect((await post({ action: "start", revision }, { ...owner, "x-csrf-token": "wrong" })).status).toBe(403);
    expect((await post({ action: "start", revision }, { ...owner, origin: "https://other.example.test" })).status).toBe(403);
    expect((await handle(new Request(url + "?x=1", { headers: owner }))).status).toBe(400);
    for (const [body, status] of [[{ action: "start", revision: crypto.randomUUID() }, 409], [{ action: "start", revision, home: "/tmp" }, 400],
      [{ action: "token", revision }, 400], [{ action: "code", revision, code: "a#b" }, 409], [{ action: "code", revision, code: "x".repeat(6000) }, 413]] as const)
      expect((await post(body)).status).toBe(status);
    expect(run.launches).toEqual([]);

    const client = new JitClient({ origin, fetch: async request => {
      request.headers.set("cookie", "owner=owner-session");
      request.headers.set("origin", origin);
      const response = await handle(request);
      expect(response.headers.get("cache-control")).toContain("no-store");
      sent.push(await response.clone().text());
      return response;
    } });
    expect((await client.bootstrap()).capabilities.claudeAccount).toEqual({ available: true, state: "signedOut" });
    const started = await client.claudeAccount({ action: "start", revision });
    expect(started.signInUrl).toStartWith("https://claude.ai/");
    sent.length = 0;
    expect(await client.claudeAccount()).toEqual({ state: "pending", revision: started.revision, email: null });
    expect((await client.bootstrap()).capabilities.claudeAccount).toEqual({ available: true, state: "pending" });
    await expect(client.claudeAccount({ action: "code", revision: started.revision, code: "half" })).rejects.toMatchObject({ code: "claude_code_incomplete", status: 400 });
    expect(await client.claudeAccount({ action: "code", revision: started.revision, code: "good#state" })).toMatchObject({ state: "connected", email: "owner@example.com" });
    expect(sent.join()).not.toContain("https://claude.ai/");
    expect(sent.join()).not.toContain("good#state");
    expect(composition.vmCalls).toEqual([]);
  } finally {
    await run.account.close();
    await composition.close();
  }
}, 20_000);

test("without Claude on the host there is no capability and no route", async () => {
  const composition = await composedFixture(), origin = "http://localhost:3099";
  try {
    const handle = createS16ClientHandler(composition.service.conversation, { origin, cookieName: "owner",
      authentication: { authenticate: () => ({ actor: composition.owner, csrf: "test-csrf" }), verifyCsrf() {} } });
    const read = (path: string) => handle(new Request(origin + "/api/s16/client/" + path, { headers: { cookie: "owner=x" } }));
    expect((await (await read("bootstrap")).json()).capabilities).not.toHaveProperty("claudeAccount");
    expect((await read("claude-account")).status).toBe(503);
  } finally { await composition.close(); }
});

// The real sandbox needs Linux x64 with bubblewrap. CI sets this on its x64 runners.
const linux = process.env.JIT_BWRAP_TESTS === "1" ? test : test.skip;
let compiled: string | undefined;
/** One executable that needs the same system libraries as Claude Code. */
function standIn() {
  if (compiled) return compiled;
  const file = join(root, "claude"), built = Bun.spawnSync([process.execPath, "build", "--compile", join(import.meta.dir, "fixtures/claude-sandboxed.ts"), "--outfile", file], { stderr: "pipe" });
  if (!built.success) throw new Error("fixture_build_failed: " + built.stderr.toString().slice(-400));
  chmodSync(file, 0o500);
  return compiled = file;
}
/** Every allowed connection ends at a local server that hangs up. Nothing reaches Anthropic. */
async function offline() {
  const server = createServer(socket => { socket.on("error", () => {}); socket.end(); });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number }, dialled: string[] = [];
  return { dialled, close: () => server.close(), network: { resolve: async (host: string) => { dialled.push(host); return [{ address: "93.184.215.14", family: 4 }]; },
    connect: () => connect({ host: "127.0.0.1", port }) } };
}
const running = (text: string) => readdirSync("/proc").filter(name => {
  try { return /^\d+$/.test(name) && readFileSync(`/proc/${name}/cmdline`, "utf8").includes(text); } catch { return false; }
});

linux("the process sees one private folder, an exact environment and three hosts", async () => {
  const config = mkdtempSync(join(root, "config-")), net = await offline(), secret = join(root, "jit-secret");
  writeFileSync(secret, "protected");
  writeFileSync(join(config, "probe"), JSON.stringify({ paths: [secret, root, process.cwd(), process.env.HOME, "/etc/passwd", "/etc/machine-id", "/home", "/usr/bin", "/run", "/sys", "/var"],
    hosts: [...claudeHosts, "example.com", "chatgpt.com", "downloads.claude.ai", "127.0.0.1"] }));
  process.env.JIT_TEST_SECRET = "must not be inherited";
  const sandbox = await openClaudeSandbox({ executable: standIn(), config, network: net.network });
  try {
    const child = sandbox.launch(auth("auth status --json"));
    child.stdin.end();
    const seen = JSON.parse(await new Response(child.stdout as never).text());
    expect(seen).toMatchObject({ args: ["auth", "status", "--json"], cwd: "/empty", direct: "refused", bin: ["claude"], providers: ["claude"], etc: ["ssl"],
      interfaces: ["lo"], visible: [], writable: ["/tmp/x", "/providers/claude/x"] });
    expect(seen.env).toEqual(auth("auth status --json").env);
    expect(seen.root).toEqual(["bin", "dev", "empty", "etc", "lib", "lib64", "proc", "providers", "runtime", "tmp"]);
    expect(seen.processes).toBeLessThanOrEqual(3);
    expect(seen.hosts).toEqual({ "api.anthropic.com": "200", "claude.ai": "200", "platform.claude.com": "200",
      "example.com": "403", "chatgpt.com": "403", "downloads.claude.ai": "403", "127.0.0.1": "403" });
    expect(net.dialled.sort()).toEqual([...claudeHosts].sort());
    expect(() => sandbox.launch(auth("setup-token"))).toThrow("claude_unavailable");
    chmodSync(config, 0o755);
    expect(() => sandbox.launch(auth("auth logout"))).toThrow("claude_unavailable");
  } finally {
    delete process.env.JIT_TEST_SECRET;
    await sandbox.close();
    net.close();
  }
  expect(() => sandbox.launch(auth("auth logout"))).toThrow("claude_unavailable");
}, 60_000);

linux("a sign-in survives a restart, a lost one asks again, and closing leaves no process", async () => {
  const directory = join(mkdtempSync(join(root, "profiles-")), "jit-claude-test"), net = await offline(), logged: string[] = [], original = console.log;
  console.log = (...values) => { logged.push(values.join(" ")); };
  const open = () => openClaudeProvider({ executable: standIn(), sdk, directory, instanceId: "claude-test", ownerGeneration: () => 1, network: net.network });
  const act = (account: ClaudeAccount, action: string, extra = {}) => account.command({ action, revision: account.view().revision, ...extra }, () => {});
  let account = await open();
  try {
    expect((await act(account, "start")).signInUrl).toStartWith("https://claude.ai/");
    expect(running(directory).length).toBeGreaterThan(0);
    await account.close(); // The service stops while the owner is on Anthropic's page.
    await Bun.sleep(100);
    expect(running(directory)).toEqual([]);

    account = await open();
    await act(account, "start");
    expect(await act(account, "code", { code: "good#state" })).toMatchObject({ state: "connected", email: "owner@example.com" });
    const { revision } = account.view();
    for (const path of [directory, join(directory, "private")]) expect(statSync(path).mode & 0o777).toBe(0o700);
    expect(statSync(join(directory, "access.sqlite")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(directory, "access.sqlite")).includes("good#state")).toBe(false);
    await account.close();

    account = await open();
    for (let i = 0; i < 100 && account.view().state !== "connected"; i++) await Bun.sleep(100); // The restart checks it without the owner.
    expect(account.view()).toMatchObject({ state: "connected", revision });
    await account.close();

    rmSync(join(directory, "private/signed-in"));
    account = await open();
    expect(await act(account, "refresh")).toMatchObject({ state: "expired", email: null });
    expect(await act(account, "logout")).toMatchObject({ state: "signedOut" });
    expect((await act(account, "start")).state).toBe("pending");
    expect(logged).toEqual([]);
  } finally {
    console.log = original;
    await account.close();
    net.close();
  }
}, 90_000);
