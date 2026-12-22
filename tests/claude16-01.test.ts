import { Database } from "bun:sqlite";
import { afterAll, afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeAccountView, claudeSignInUrl } from "../src/s16/client/claude-account";
import { claudeLaunch, claudePrompt, openClaudeSession, type ClaudeAttempt, type ClaudeTurn } from "../src/s16/harness/claude";
import { openClaudeAccount } from "../src/s16/harness/claude-account";
import { claudeBinaries, claudeSdkVersion, claudeTurnLaunch, claudeVersion } from "../src/s16/harness/claude-launch";
import { claudeCode, extractClaudeSignInUrl } from "../src/s16/harness/claude-login";
import { loadClaudeSdk } from "../src/s16/harness/claude-sdk";
import { claudeLimitUpdate, claudeUsage } from "../src/s16/harness/claude-usage";
import type { HarnessEvent, HarnessSession } from "../src/s16/harness/session";
import { scriptedClaude } from "./fixtures/claude-account";
import { installClaudeSdk } from "./fixtures/claude-sdk";

const root = mkdtempSync(join(tmpdir(), "jit-claude-"));
const sdkPackage = installClaudeSdk(root), sdk = await loadClaudeSdk(join(sdkPackage, "sdk.mjs"));
const { active, cli, service } = scriptedClaude(root, sdk);
afterEach(() => { for (const child of active) child.kill("SIGKILL"); });
afterAll(() => rmSync(root, { recursive: true, force: true }));
const lookup = { name: "lookup", description: "Look up one value.", inputSchema: { type: "object" } };
const turn: ClaudeTurn = { home: "/providers/claude", model: "claude-opus-5-5", effort: "medium", maxTurns: 8 };
async function open(scenario: string, input: Partial<ClaudeAttempt> = {}) {
  const reasons: string[] = [], next = { sdk, ...turn, ...input };
  const child = cli(scenario, claudeLaunch(next).args);
  try {
    const session = await openClaudeSession({ instanceId: "claude", attemptId: "work", timeoutMs: 5000, signal: new AbortController().signal,
      verify() {}, verifyLimit(update) { if (claudeLimitUpdate(update).state !== "connected") throw new Error("hold"); },
      transportEvent: reason => reasons.push(reason), ...next, child });
    return { session, child, reasons };
  } catch (error) { throw Object.assign(error as Error, { reasons }); }
}
async function collect(session: HarnessSession, on?: (event: HarnessEvent) => void) {
  const events: HarnessEvent[] = [];
  for await (const event of session.events) { events.push(event); on?.(event); }
  return events;
}
const prompt = '{"instruction":"Answer.","quote":"owner@example.com"}';
const ask = async (scenario: string, input?: Partial<ClaudeAttempt>, on?: (event: HarnessEvent, session: HarnessSession) => void) => {
  const run = await open(scenario, input);
  const events = collect(run.session, event => on?.(event, run.session));
  events.catch(() => {});
  try {
    await run.session.startTurn(prompt);
    return { ...run, events: await events };
  } catch (error) { throw Object.assign(error as Error, { reasons: run.reasons }); }
  finally { await run.session.close(); }
};
const text = (events: HarnessEvent[]) => events.map(event => event.type === "text" ? event.delta : "").join("");
const reply = (event: HarnessEvent, session: HarnessSession) => { if (event.type === "tool") session.toolResult!(event.call, "found", true); };

test("the SDK package, its reviewed executable and the T3 Code source stay one pinned set", () => {
  const manifest = JSON.parse(readFileSync(join(sdkPackage, "manifest.json"), "utf8"));
  expect(JSON.parse(readFileSync(join(sdkPackage, "package.json"), "utf8")).version).toBe(claudeSdkVersion);
  expect(manifest.version).toBe(claudeVersion);
  for (const [platform, sha] of Object.entries(claudeBinaries)) expect(manifest.platforms[platform].checksum).toBe(sha);
  // A host gets only the SDK wrapper. The owner installs Claude Code from Anthropic.
  expect(readdirSync(join(sdkPackage, "../.."))).toEqual(["@anthropic-ai"]);
  expect(readdirSync(join(sdkPackage, ".."))).toEqual(["claude-agent-sdk"]);
  const license = readFileSync(join(import.meta.dir, "../third_party/t3code/LICENSE"));
  expect(createHash("sha256").update(license).digest("hex")).toBe("935d8f2af0c703f9c39517ee57cc4930b19d02d533be930b63f0e82f93614b43");
});

test("the SDK stays out of Jit's lockfile, and a changed copy never loads", async () => {
  // An installed Jit refuses an upgrade whose lockfile differs from the running release (ADR 0128).
  for (const name of ["package.json", "bun.lock"]) expect(readFileSync(join(import.meta.dir, "..", name), "utf8")).not.toContain("claude-agent-sdk");
  const changed = join(mkdtempSync(join(root, "changed-")), "sdk.mjs");
  copyFileSync(join(sdkPackage, "sdk.mjs"), changed);
  appendFileSync(changed, "\n");
  for (const path of [changed, join(root, "missing/sdk.mjs"), join(sdkPackage, "core.mjs"), "sdk.mjs"]) await expect(loadClaudeSdk(path)).rejects.toThrow("claude_unavailable");
});

test("the launch offers only Jit tools, reads no local settings and carries no credential", () => {
  const spec = claudeLaunch({ ...turn, tools: [lookup] });
  for (const flag of ["--tools=", "--setting-sources=", "--strict-mcp-config", "--permission-mode=dontAsk", "--no-session-persistence",
    "--allowedTools=mcp__jit"]) expect(spec.args).toContain(flag);
  expect(JSON.stringify(spec)).not.toContain("lookup");
  expect(spec.env).toMatchObject({ CLAUDE_CODE_DISABLE_ATTACHMENTS: "1", CLAUDE_AGENT_SDK_CLIENT_APP: "jit/0.1.0", CLAUDE_CONFIG_DIR: "/providers/claude" });
  expect(Object.keys(spec.env).filter(key => /TOKEN|KEY|SECRET/.test(key))).toEqual([]);
  // The authentication choice stays with the owner and Claude Code.
  expect(JSON.stringify(spec)).not.toMatch(/forceLogin|dangerously|bypass/i);
  for (const bad of [{ model: "opus" }, { effort: "auto" as never }, { maxTurns: 0 }, { home: "/home/me/.claude" }, { tools: ["a", "a"] }, { tools: ["a b"] }])
    expect(() => claudeTurnLaunch({ ...turn, tools: [], ...bad })).toThrow("claude_unavailable");
});

test("a prompt is one JSON object that cannot name a local file or a command", () => {
  const value = { instruction: "Answer.", quote: "see @/etc/hosts and @~/.claude/.credentials.json" };
  const sent = claudePrompt(JSON.stringify(value));
  expect(sent).not.toContain("@");
  expect(JSON.parse(sent)).toEqual(value);
  for (const bad of ["/login", '"text"', "[1]", "null", "{"]) expect(() => claudePrompt(bad)).toThrow();
});

test("one turn keeps text order, exact tool calls and one terminal result", async () => {
  const { events, child } = await ask("normal", { tools: [lookup] }, reply);
  expect(events.map(event => event.type)).toEqual(["started", "text", "tool", "text", "terminal"]);
  expect(events.map(event => event.sequence)).toEqual([1, 2, 3, 4, 5]);
  expect(events[2]).toMatchObject({ call: { name: "lookup", arguments: { q: "x" } }, instanceId: "claude", attemptId: "work" });
  expect(events[3]).toMatchObject({ itemId: "msg_2", delta: "Tool said found" });
  expect(events[4]).toMatchObject({ status: "completed" });
  expect(new Set(events.map(event => event.threadId + event.turnId)).size).toBe(1);
  expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
});

test("text without tools is joined, and a second or malformed turn is refused", async () => {
  const { session } = await open("normal");
  await expect(session.startTurn("hello")).rejects.toThrow("turn_refused");
  await expect(session.startTurn(JSON.stringify({ text: "x".repeat(8192) }))).rejects.toThrow("turn_refused");
  const events = collect(session);
  await session.startTurn(prompt);
  await expect(session.startTurn(prompt)).rejects.toThrow("turn_refused");
  expect(text(await events)).toBe("café");
  await session.close();
});

test("a relayed call waits for the message that announces it", async () => {
  const { events } = await ask("early-call", { tools: [lookup] }, reply);
  expect(events.map(event => event.type)).toEqual(["started", "text", "tool", "text", "terminal"]);
});

for (const [scenario, reason] of [["forged", "protocol_terminal"], ["mismatch", "protocol_callback"], ["extra-tool", "protocol"], ["tools-lost", "protocol"],
  ["other-model", "protocol"], ["fallback", "protocol"], ["other-version", "protocol"], ["api-key", "protocol"], ["plugin", "protocol"],
  ["overage", "protocol"], ["usage-wait", "provider_error"], ["unknown-type", "protocol_method"], ["other-session", "protocol_identity"],
  ["subagent", "protocol_identity"], ["exit", "stream_lost"]] as const) {
  test("an unexpected turn has an unknown outcome and never reaches a tool: " + scenario, async () => {
    let calls = 0;
    const failure = await ask(scenario, { tools: scenario === "exit" ? [] : [lookup] }, event => { if (event.type === "tool") calls++; }).catch(error => error);
    expect(failure.message).toBe("harness_outcome_unknown");
    expect(failure.reasons).toEqual([reason]);
    expect(calls).toBe(0);
    expect(active.size).toBe(0);
  });
}

test("provider errors and refusals end as failed without their text", async () => {
  const failed = await ask("error");
  expect(failed.events.at(-1)).toMatchObject({ type: "terminal", status: "failed" });
  expect(JSON.stringify(failed.events)).not.toContain("Private provider text");
  expect((await ask("refusal")).events.at(-1)).toMatchObject({ status: "failed" });
});

test("an answer that did not stream, a dated model name and an unknown tool name still work", async () => {
  expect(text((await ask("no-stream")).events)).toBe("Whole answer");
  expect((await ask("dated")).events.at(-1)).toMatchObject({ status: "completed" });
  const unknown = await ask("unknown-tool", { tools: [lookup] });
  expect(unknown.events.some(event => event.type === "tool")).toBe(false);
  expect(unknown.events.at(-1)).toMatchObject({ status: "completed" });
});

test("a retry reports reconnecting before the replacement answer", async () => {
  const { events, reasons } = await ask("retry");
  expect(events.map(event => event.type)).toEqual(["started", "text", "reconnecting", "text", "terminal"]);
  expect(reasons).toEqual(["reconnecting"]);
});

test("interrupt ends the turn once, and late replies are refused", async () => {
  const { session } = await open("hang");
  await expect(session.interrupt()).rejects.toThrow("interrupt_refused");
  const seen = Promise.withResolvers<void>();
  const events = collect(session, event => { if (event.type === "text") seen.resolve(); });
  await session.startTurn(prompt);
  await seen.promise;
  await session.interrupt();
  await expect(session.interrupt()).rejects.toThrow("interrupt_refused");
  expect((await events).at(-1)).toMatchObject({ type: "terminal", status: "interrupted" });
  expect(() => session.toolResult!({ name: "lookup", arguments: {} }, "late", true)).toThrow("tool_reply_refused");
  await session.close();
  expect(active.size).toBe(0);
});

test("deadlines, an owner stop and a refused account leave no process behind", async () => {
  await expect(open("hang-init", { startupMs: 200 })).rejects.toThrow("harness_unavailable");
  await expect(open("hang-init", { timeoutMs: 200 })).rejects.toThrow("harness_unavailable");
  await expect(open("normal", { signal: AbortSignal.abort() })).rejects.toThrow("harness_unavailable");
  await expect(open("normal", { verify() { throw new Error("private reason"); } })).rejects.toThrow("harness_unavailable");
  const stop = new AbortController();
  const { session } = await open("hang-start", { signal: stop.signal });
  const events = collect(session);
  events.catch(() => {});
  const started = session.startTurn(prompt);
  stop.abort();
  await expect(started).rejects.toThrow("harness_outcome_unknown");
  await expect(events).rejects.toThrow("harness_outcome_unknown");
  await session.close();
  expect(active.size).toBe(0);
}, 20_000);

test("tool metadata reaches the process only after its disclosure is recorded", async () => {
  const run = async (refuse: boolean) => {
    const child = cli("normal", claudeLaunch({ ...turn, tools: [lookup] }).args), order: string[] = [], sent: string[] = [];
    const write = child.stdin.write.bind(child.stdin) as (...args: unknown[]) => boolean;
    child.stdin.write = ((chunk: unknown, ...rest: unknown[]) => { sent.push(String(chunk)); return write(chunk, ...rest); }) as typeof child.stdin.write;
    const session = openClaudeSession({ sdk, ...turn, tools: [lookup], child, instanceId: "claude", attemptId: "work", timeoutMs: 5000, signal: new AbortController().signal,
      beforeRegister() { order.push("disclosed after " + sent.length); if (refuse) throw new Error("private reason"); },
      verify() { order.push("verified"); }, verifyLimit() {} });
    return { session, order, sent };
  };
  const refused = await run(true);
  await expect(refused.session).rejects.toThrow("harness_unavailable");
  expect(refused.order).toEqual(["disclosed after 0"]);
  expect(refused.sent).toEqual([]);
  const allowed = await run(false);
  await (await allowed.session).close();
  expect(allowed.order).toEqual(["disclosed after 0", "verified"]);
  expect(allowed.sent[0]).toContain(lookup.description);
  expect(active.size).toBe(0);
});

test("tool replies keep the shared limits", async () => {
  let checked = false;
  await ask("normal", { tools: [lookup] }, (event, session) => {
    if (event.type !== "tool") return;
    expect(() => session.toolResult!({ ...event.call }, "found", true)).toThrow("tool_reply_refused");
    expect(() => session.toolResult!(event.call, "x".repeat(16385), true)).toThrow("tool_reply_refused");
    expect(() => session.toolResult!(event.call, "found", true, ["https://example.com/a.png"])).toThrow("tool_reply_refused");
    session.toolResult!(event.call, "found", false);
    checked = true;
  });
  expect(checked).toBe(true);
  await expect(open("normal", { tools: [{ ...lookup, description: "x".repeat(2049) }] })).rejects.toThrow("harness_unavailable");
});

const usage = (limits: object) => ({ subscription_type: "pro", rate_limits_available: true, rate_limits: { extra_usage: { is_enabled: false }, ...limits } });
test("usage passes only inside the plan and with usage credits off", () => {
  const model = "claude-opus-5-5", at = (utilization: unknown, resets_at: unknown = null) => ({ utilization, resets_at });
  expect(claudeUsage(usage({ five_hour: at(99), seven_day: at(null), seven_day_sonnet: at(100) }), model, false)).toEqual({ state: "connected" });
  expect(claudeUsage(usage({ five_hour: at(100, "2026-12-22T10:00:00Z"), seven_day_opus: at(100, "2026-12-24T10:00:00Z") }), model, false))
    .toEqual({ state: "quota", resetsAt: Date.parse("2026-12-24T10:00:00Z") });
  expect(claudeUsage(usage({ model_scoped: [{ display_name: "Fable", ...at(100) }] }), model, false)).toEqual({ state: "connected" });
  expect(claudeUsage(usage({ model_scoped: [{ display_name: "Fable", ...at(100) }] }), "claude-fable-5-2", false)).toEqual({ state: "quota" });
  // An absent report needs the owner's own confirmation. An enabled one is never overruled.
  expect(claudeUsage(usage({ extra_usage: null }), model, false)).toEqual({ state: "billing", unreported: true });
  expect(claudeUsage(usage({ extra_usage: null }), model, true)).toEqual({ state: "connected" });
  for (const bad of [null, {}, usage({ extra_usage: { is_enabled: true } }), usage({ extra_usage: {} }), usage({ five_hour: at("12") }), usage({ five_hour: 3 }),
    { ...usage({}), subscription_type: null }, { ...usage({}), rate_limits_available: false }, { ...usage({}), rate_limits: null }])
    expect(claudeUsage(bad, model, true)).toEqual({ state: "billing" });
  expect(claudeLimitUpdate({ status: "allowed_warning", overageStatus: "rejected" })).toEqual({ state: "connected" });
  expect(claudeLimitUpdate({ status: "rejected", resetsAt: 1766400000 })).toEqual({ state: "quota", resetsAt: 1766400000000 });
  for (const paid of [null, { status: "new" }, { status: "allowed", isUsingOverage: true }, { status: "allowed", overageStatus: "allowed" },
    { status: "rejected", errorCode: "credits_required" }]) expect(claudeLimitUpdate(paid)).toEqual({ state: "billing" });
});

test("only Anthropic's own sign-in page and a complete code are accepted", () => {
  expect(extractClaudeSignInUrl("visit: \u001b[1mhttps://claude.ai/oauth/authorize?a=b\u001b[0m.")).toBe("https://claude.ai/oauth/authorize?a=b");
  expect(extractClaudeSignInUrl("see https://example.com/x then https://platform.claude.com/oauth?x=1)")).toBe("https://platform.claude.com/oauth?x=1");
  for (const bad of ["http://claude.ai/x", "https://claude.ai.example.com/x", "https://user@claude.ai/x", "https://claude.ai:8443/x", "https://notclaude.ai/x", "javascript:alert(1)"])
    expect(claudeSignInUrl(bad)).toBe(false);
  expect(claudeCode("  abc#def \n")).toBe("abc#def");
  for (const bad of ["", "abc", "abc#", "#def", "a b#c", "a#b#c", null, "x".repeat(4096) + "#y"]) expect(claudeCode(bad)).toBeNull();
  const revision = crypto.randomUUID(), view = { state: "pending", revision, email: null, signInUrl: "https://claude.ai/x" };
  expect(claudeAccountView(view, true)).not.toBeNull();
  expect(claudeAccountView(view, false)).toBeNull();
  for (const bad of [{ signInUrl: "https://example.com/x" }, { state: "connected" }, { token: "x" }, { resetsAt: 5 }, { confirmCredits: true }]) expect(claudeAccountView({ ...view, ...bad }, true)).toBeNull();
});

test("the owner signs in through Claude Code's own page, and Jit keeps no email, link or code", async () => {
  const run = service();
  expect(run.account.view()).toMatchObject({ state: "signedOut", email: null });
  const started = await run.act("start");
  expect(started).toMatchObject({ state: "pending", signInUrl: "https://claude.ai/oauth/authorize?code=true&state=abc" });
  expect(claudeAccountView(started, true)).not.toBeNull();
  expect(run.account.view()).not.toHaveProperty("signInUrl");
  await expect(run.act("code", { code: "only-half" })).rejects.toThrow("claude_code_incomplete");
  expect(await run.act("refresh")).toMatchObject({ state: "pending" });
  const connected = await run.act("code", { code: " good#state " });
  expect(connected).toMatchObject({ state: "connected", email: "owner@example.com" });
  expect(claudeAccountView(connected, false)).not.toBeNull();
  expect(run.account.connection(turn.model)).toMatchObject({ instanceId: "claude", host: { home: "/providers/claude" }, plan: "pro" });
  const saved = JSON.stringify(run.db.query("SELECT * FROM h16_accounts").all());
  for (const secret of ["owner@example.com", "good", "state=abc", "org-1"]) expect(saved).not.toContain(secret);
  expect(JSON.stringify(run.launches)).not.toContain("good#state");
  expect(await run.act("logout")).toMatchObject({ state: "signedOut", email: null });
  expect(existsSync(join(run.state, "signed-in"))).toBe(false);
  expect(() => run.account.connection(turn.model)).toThrow("route_needs_login");
}, 20_000);

test("a restart keeps the binding, and another account or owner never inherits it", async () => {
  const first = service();
  await first.connect();
  await first.account.close();
  const again = service("normal", { db: first.db, state: first.state });
  expect(again.account.view().state).toBe("expired");
  expect(await again.act("refresh")).toMatchObject({ state: "connected" });
  again.mode.scenario = "other-account";
  expect(await again.act("refresh")).toMatchObject({ state: "changed", email: null });
  expect(() => again.account.connection(turn.model)).toThrow("route_needs_login");
  again.mode.scenario = "normal";
  await again.act("refresh");
  again.owner.generation++;
  expect(again.account.view()).toMatchObject({ state: "changed" });
}, 20_000);

test("a refused code, a cancelled sign-in and an expired link leave the owner signed out", async () => {
  const refused = service();
  await refused.act("start");
  expect(await refused.act("code", { code: "wrong#state" })).toMatchObject({ state: "signedOut" });
  await refused.act("start");
  expect(await refused.act("cancel")).toMatchObject({ state: "signedOut" });
  const late = service("normal", { signInMs: 400 });
  await late.act("start");
  await Bun.sleep(600);
  expect(late.account.view().state).toBe("signedOut");
  await expect(late.act("code", { code: "good#state" })).rejects.toThrow("account_changed");
  expect(active.size).toBe(0);
}, 20_000);

test("a stale page, a foreign sign-in and unexpected input never change the account", async () => {
  const run = service();
  const { revision } = run.account.view();
  await run.connect();
  await expect(run.account.command({ action: "logout", revision }, () => {})).rejects.toThrow("account_changed");
  for (const input of [null, {}, { action: "logout" }, { action: "token", revision }, { action: "start", revision, code: "a#b" }, { action: "code", revision }])
    await expect(run.account.command(input, () => {})).rejects.toThrow("invalid_body");
  run.owner.present = false;
  await expect(run.act("logout")).rejects.toThrow("owner_left");
  expect(existsSync(join(run.state, "signed-in"))).toBe(true);
  const foreign = service("console", { state: run.state });
  expect(await foreign.act("start")).toMatchObject({ state: "changed" });
}, 20_000);

test("a check that fails holds new work and leaves a running turn alone", async () => {
  const run = service();
  await run.connect();
  const bound = run.account.connection(turn.model), allowed = { status: "allowed", rateLimitType: "five_hour", utilization: 0.1, isUsingOverage: false };
  bound.verifyLimit(allowed);
  run.mode.scenario = "exit-init";
  await expect(run.act("refresh")).rejects.toThrow();
  expect(run.account.view()).toMatchObject({ state: "unavailable" });
  expect(() => run.account.connection(turn.model)).toThrow("route_needs_login");
  bound.verifyLimit(allowed);
  run.mode.scenario = "normal";
  expect(await run.act("refresh")).toMatchObject({ state: "connected" });
  bound.verifyLimit(allowed);
  await run.act("logout");
  expect(() => bound.verifyLimit(allowed)).toThrow("account_changed");
}, 30_000);

test("quota, paid credits, an API key and an unreported balance hold the account", async () => {
  for (const [scenario, state, code] of [["full", "quota", "quota_exceeded"], ["credits", "billing", "harness_billing_unproven"],
    ["unreported", "billing", "harness_billing_unproven"], ["key", "changed", "route_needs_login"]] as const) {
    const run = service(scenario);
    const view = await run.connect();
    expect(view.state).toBe(state);
    expect(claudeAccountView(view, false)).not.toBeNull();
    if (state === "quota") expect(view.resetsAt).toBe(Date.parse("2026-12-22T18:00:00Z"));
    expect(() => run.account.connection(turn.model)).toThrow(code);
  }
}, 30_000);

test("the owner confirms unreported credits once for one account, and never overrides a report", async () => {
  const run = service("unreported");
  expect(await run.connect()).toMatchObject({ state: "billing", confirmCredits: true });
  expect(await run.act("creditsOff")).toMatchObject({ state: "connected" });
  const again = service("unreported", { db: run.db, state: run.state });
  expect(await again.act("refresh")).toMatchObject({ state: "connected" });
  // A report that credits are on wins over the earlier confirmation, and cannot be confirmed away.
  again.mode.scenario = "credits";
  const reported = await again.act("refresh");
  expect(reported.state).toBe("billing");
  expect(reported).not.toHaveProperty("confirmCredits");
  await expect(again.act("creditsOff")).rejects.toThrow("account_changed");
  again.mode.scenario = "unreported";
  await again.act("logout");
  expect(await again.connect()).toMatchObject({ state: "billing", confirmCredits: true });
}, 30_000);

test("the serving process is checked again, and an overage update holds the next turn", async () => {
  const run = service();
  await run.connect();
  const connection = run.account.connection(turn.model);
  expect((await ask("normal", { verify: connection.verify, verifyLimit: connection.verifyLimit })).events.at(-1)).toMatchObject({ status: "completed" });
  const failure = await ask("overage", { verify: connection.verify, verifyLimit: connection.verifyLimit }).catch(error => error);
  expect(failure.message).toBe("harness_outcome_unknown");
  expect(run.account.view().state).toBe("billing");
  await run.act("refresh");
  await expect(open("other-account", { verify: run.account.connection(turn.model).verify })).rejects.toThrow("harness_unavailable");
  expect(run.account.view()).toMatchObject({ state: "changed", email: null });
}, 20_000);

test("an executable or folder outside the reviewed pair never starts", () => {
  const options = { db: new Database(":memory:"), instanceId: "claude", model: turn.model, effort: turn.effort, ownerGeneration: () => 1 };
  const launch = () => { throw new Error("started"); };
  for (const host of [{ sha256: "0".repeat(64), home: "/providers/claude" }, { sha256: claudeBinaries["linux-x64"], home: "/home/owner/.claude" }])
    expect(() => openClaudeAccount({ ...options, host: { ...host, sdk, launch } })).toThrow("claude_unavailable");
});
