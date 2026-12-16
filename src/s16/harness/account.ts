import type { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { AppError } from "../../errors";
import { accountView, type CodexAccountCommand, type CodexAccountState, type CodexAccountView } from "../client/codex-account";
import { initialRoutingPlan, openAccountChannel, type CodexLoginHost } from "./account-protocol";

/** Protected, per-installation settings. The launcher and independent billing verifier are never browser inputs. */
export interface CodexAccountOptions {
  db: Database;
  instanceId: string;
  host: CodexLoginHost;
  ownerGeneration(): number;
  /** Host clock hook for deterministic expiration. Returns a cancellation function. */
  scheduleExpiry?(ms: number, expire: () => Promise<void>): () => void;
  includedOnly(account: { userId: string; accountId: string; plan: string }): boolean;
}

interface Row { revision: string; digest: string | null; generation: number; }
type Frame = Record<string, unknown>;
const record = (v: unknown): v is Frame => !!v && typeof v === "object" && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === "string" && /^[a-zA-Z0-9_-]{1,160}$/.test(v);
const personal = new Set(["free", "go", "plus", "pro", "prolite", "promax"]);

/** Extract only the verified personal workspace identity for the protected host. */
export function codexIdentity(value: Frame) {
  const { account, userId, workspaceRouting: route } = value;
  if (!record(account) || !record(route) || !id(userId) || !id(route.chatgptAccountId) || account.type !== "chatgpt" ||
      value.requiresOpenaiAuth !== true || route.backendOrigin !== "https://chatgpt.com" ||
      route.accountRoutingOverride !== "NO_CONSTRAINT" || !id(account.planType) || !personal.has(account.planType)) return null;
  return { userId, accountId: route.chatgptAccountId, plan: account.planType };
}

/** Check ordinary usage. A passing snapshot still needs independent account controls. */
export function codexEntitlement(result: Frame, account: NonNullable<ReturnType<typeof codexIdentity>>): CodexAccountState {
  if (result.accountId !== account.accountId) return "changed";
  if (result.ordinaryUsageAllowed === false) return "quota";
  const limit = result.rateLimits;
  if (result.ordinaryUsageAllowed !== true || !record(limit) || limit.planType !== account.plan ||
      limit.limitId !== "codex" || !record(limit.primary)) return "billing";
  if (limit.rateLimitReachedType !== null || limit.spendControlReached === true) return "quota";
  for (const window of [limit.primary, limit.secondary]) {
    if (window === null) continue;
    if (!record(window) || typeof window.usedPercent !== "number" || !Number.isFinite(window.usedPercent) ||
        window.usedPercent < 0) return "billing";
    if (window.usedPercent >= 100) return "quota";
  }
  // A positive included-usage snapshot alone cannot exclude overage later in a turn.
  if (!record(limit.credits) || limit.credits.hasCredits !== false || limit.credits.unlimited !== false) return "billing";
  return "connected";
}

/**
 * Manage exactly one Codex-owned login. Only a successful, correlated device flow may bind a new identity.
 * Store a scoped digest and a CAS revision in protected state. No credential, email or device code is stored.
 * This service reports account readiness only. It offers no model dispatch or authority to run work.
 */
export async function openCodexAccount(options: CodexAccountOptions) {
  const { db, instanceId, host } = options;
  if (!id(instanceId)) throw new AppError("invalid_configuration");
  db.run("CREATE TABLE IF NOT EXISTS h16_accounts(instance TEXT PRIMARY KEY,revision TEXT NOT NULL,digest TEXT,generation INTEGER NOT NULL)");
  db.run("INSERT OR IGNORE INTO h16_accounts VALUES(?,?,NULL,0)", [instanceId, randomUUID()]);
  const read = () => db.query<Row, [string]>("SELECT revision,digest,generation FROM h16_accounts WHERE instance=?").get(instanceId)!;
  let binding = read();
  let verified: ReturnType<typeof codexIdentity> = null;
  let state: CodexAccountState = binding.digest ? "expired" : "signedOut";
  let email: string | null = null, busy = false, closed = false, epoch = 0;
  let awaitingFirstRead = true, firstReadPlan: string | null = null;
  let starting = false, earlyCompletion: Frame | undefined, foreignAuth = false;
  let login: { id: string; generation: number; result: boolean | null; cancelTimer: () => void } | null = null;
  function clearLogin() {
    login?.cancelTimer();
    login = null;
  }
  function invalidate(next: CodexAccountState) { verified = null; epoch++; email = null; state = next; }
  function save(digest: string | null, generation: number) {
    const revision = randomUUID();
    const result = db.run("UPDATE h16_accounts SET revision=?,digest=?,generation=? WHERE instance=? AND revision=?",
      [revision, digest, generation, instanceId, binding.revision]);
    if (result.changes !== 1) throw new AppError("account_changed", 409);
    binding = { revision, digest, generation };
  }
  function complete(value: Frame) {
    if (!login || login.id !== value.loginId) return;
    if (login.result !== null) { invalidate("expired"); clearLogin(); return; }
    login.result = value.success === true && value.error === null;
  }
  const channel = await openAccountChannel(host, (method, value) => {
    if (method === "closed") { closed = true; clearLogin(); invalidate("unavailable"); }
    else if (method === "account/login/completed") {
      if (starting) {
        if (earlyCompletion) throw new Error("duplicate_login");
        earlyCompletion = value;
      } else complete(value);
    } else if (method === "account/updated" && value.authMode !== null && value.authMode !== "chatgpt") {
      foreignAuth = true;
      clearLogin();
      invalidate("changed");
    } else if (method === "account/updated" && awaitingFirstRead && firstReadPlan === null && initialRoutingPlan(value)) {
      // On a cold restart Codex reports discovery just before returning the account. Check both against the saved binding.
      firstReadPlan = initialRoutingPlan(value);
    } else if (!login && binding.digest) {
      invalidate(method === "account/updated" ? "expired" : "billing");
    }
  });
  const schedule = options.scheduleExpiry ?? ((ms, expire) => {
    const timer = setTimeout(() => { void expire(); }, ms);
    timer.unref();
    return () => clearTimeout(timer);
  });
  async function expire(loginId: string, revision: string) {
    if (closed || !login || login.id !== loginId || binding.revision !== revision) return;
    busy = true;
    clearLogin();
    invalidate("expired");
    try {
      save(null, binding.generation);
      const result = await channel.request({ method: "account/login/cancel", params: { loginId } });
      if (!closed && result.status === "canceled") invalidate("signedOut");
      // A login that already completed cannot be adopted after the handoff expired.
      else if (!closed) invalidate("expired");
    } catch { invalidate("unavailable"); }
    finally { busy = false; }
  }
  function view(): CodexAccountView {
    if (read().revision !== binding.revision || binding.digest && binding.generation !== options.ownerGeneration()) invalidate("changed");
    return { revision: binding.revision, state, email };
  }
  async function refresh(guard: () => void, generation: number) {
    if (foreignAuth) { invalidate("changed"); return; }
    const pending = login;
    if (pending?.result === null) return;
    clearLogin();
    invalidate("expired");
    if (pending && (!pending.result || pending.generation !== generation)) return;
    if (!pending && !binding.digest) { state = "signedOut"; return; }
    const start = epoch;
    const raw = await channel.request({ method: "account/read", params: { refreshToken: true } });
    awaitingFirstRead = false;
    const reportedPlan = firstReadPlan;
    firstReadPlan = null;
    guard();
    if (start !== epoch || !raw.account) return;
    const account = codexIdentity(raw);
    if (!account || reportedPlan !== null && account.plan !== reportedPlan) { invalidate("changed"); return; }
    const digest = createHash("sha256").update(JSON.stringify([instanceId, host.home, generation, account])).digest("hex");
    if (binding.digest && binding.digest !== digest) { invalidate("changed"); return; }
    if (pending) save(digest, generation);
    const limits = await channel.request({ method: "account/rateLimits/read", params: {} });
    guard();
    if (epoch !== start || closed || binding.digest !== digest) return;
    const result = codexEntitlement(limits, account);
    state = result === "connected" && options.includedOnly(account) !== true ? "billing" : result;
    if (state === "connected") verified = account;
    if (state !== "changed" && record(raw.account) && typeof raw.account.email === "string" &&
        accountView({ revision: binding.revision, state, email: raw.account.email }, false)) email = raw.account.email;
  }

  async function command(input: unknown, requireOwner: () => void): Promise<CodexAccountView> {
    if (!record(input) || Object.keys(input).length !== 2 || !id(input.revision) ||
        !["start", "cancel", "refresh", "logout"].includes(input.action as string)) throw new AppError("invalid_body");
    const action = input.action as CodexAccountCommand;
    const generation = options.ownerGeneration();
    function guard() {
      requireOwner();
      if (generation !== options.ownerGeneration() || read().revision !== binding.revision) throw new AppError("account_changed", 409);
    }
    guard();
    if (busy || closed || binding.revision !== input.revision) throw new AppError("account_changed", 409);
    if (action === "start" && (login || binding.digest) || action === "cancel" && !login ||
        action === "logout" && login) throw new AppError("account_changed", 409);
    busy = true;
    try {
      if (action === "start") {
        save(null, generation);
        const current = await channel.request({ method: "account/read", params: { refreshToken: false } });
        guard();
        awaitingFirstRead = false;
        if (firstReadPlan !== null || current.account !== null || current.requiresOpenaiAuth !== true) { invalidate("changed"); return view(); }
        starting = true;
        const reply = await channel.request({ method: "account/login/start", params: { type: "chatgptDeviceCode" } });
        guard();
        starting = false;
        if (foreignAuth || closed) throw new Error();
        const result = accountView({ revision: binding.revision, state: "pending", email: null, code: reply.userCode }, true);
        if (!result || !result.code || !id(reply.loginId) || reply.type !== "chatgptDeviceCode" ||
            reply.verificationUrl !== "https://auth.openai.com/codex/device") throw new Error();
        state = "pending";
        const loginId = reply.loginId, revision = binding.revision;
        const cancelTimer = schedule(10 * 60_000, () => expire(loginId, revision));
        login = { id: loginId, generation, result: null, cancelTimer };
        if (earlyCompletion) { complete(earlyCompletion); earlyCompletion = undefined; }
        return login ? result : view();
      }
      if (action === "refresh") await refresh(guard, generation);
      else {
        const pending = login;
        clearLogin();
        invalidate("expired");
        save(null, generation); // Fence reuse durably before any logout or cancellation RPC.
        if (pending) {
          const reply = await channel.request({ method: "account/login/cancel", params: { loginId: pending.id } });
          if (reply.status !== "canceled") throw new Error();
        } else {
          const result = await channel.request({ method: "account/logout", params: {} });
          if (Object.keys(result).length) throw new Error();
          foreignAuth = false; firstReadPlan = null;
        }
        guard();
        state = "signedOut";
      }
      guard();
      return view();
    } catch {
      clearLogin();
      invalidate("unavailable");
      await channel.close();
      throw new AppError("codex_login_unavailable", 503);
    } finally { busy = false; }
  }
  // Protected session binding only. The settings projection never contains these identifiers.
  function connection() {
    const { state, revision } = view();
    if (state === "quota") throw new AppError("quota_exceeded");
    if (state === "billing") throw new AppError("harness_billing_unproven");
    if (state !== "connected" || !verified || busy || closed || !binding.digest) throw new AppError("route_needs_login");
    if (options.includedOnly({ ...verified }) !== true) throw new AppError("harness_billing_unproven");
    return { ...verified, instanceId, revision, home: host.home };
  }
  return { view, command, connection, close: channel.close };
}

/** Only the authenticated settings handler may invoke this port. */
export type CodexAccount = Awaited<ReturnType<typeof openCodexAccount>> & {
  /** Optional isolated trial only. A session read, login or refresh never installs chat authority. */
  approveChat?(input: unknown, actor: unknown, guard: () => void): Promise<CodexAccountView>;
};
