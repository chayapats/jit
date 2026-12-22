import type { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { AppError } from "../../errors";
import type { ClaudeAccountCommand, ClaudeAccountState, ClaudeAccountView } from "../client/claude-account";
import { claudeLaunch, readClaudeAccount, type ClaudeSnapshot } from "./claude";
import { checkClaudeHost, type ClaudeEffort, type ClaudeHost } from "./claude-launch";
import { claudeCode, claudeLogout, claudeSignIn, claudeStatus, type ClaudeIdentity } from "./claude-login";
import { claudeLimitUpdate, claudeRefusal, claudeReported, claudeUsage, type ClaudeUsageState } from "./claude-usage";

/** Protected, per-installation settings. The launcher is never a browser input. */
export interface ClaudeAccountOptions {
  db: Database;
  instanceId: string;
  host: ClaudeHost;
  /** Used to read limits for the settings page. No model runs. */
  model: string;
  effort: ClaudeEffort;
  ownerGeneration(): number;
  /** Test hook for the sign-in deadline. */
  signInMs?: number;
  now?(): number;
}

interface Row { revision: string; digest: string | null; generation: number; }
type Frame = Record<string, unknown>;
const record = (value: unknown): value is Frame => !!value && typeof value === "object" && !Array.isArray(value);
const id = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]{1,160}$/.test(value);
const hold = { quota: "quota_exceeded", billing: "harness_billing_unproven" } as const;
/** No model has this name, so only the limits that every model shares decide the state of the account. */
const anyModel = "claude";

/**
 * Manage one sign-in that Claude Code owns. Only a sign-in that the owner started here may bind an account.
 * Protected state keeps a scoped digest and a CAS revision. It never holds a credential, email, link or code.
 * This service reports readiness. It starts no work and gives no authority to run any.
 */
export function openClaudeAccount(options: ClaudeAccountOptions) {
  const { db, instanceId, host, now = Date.now } = options;
  if (!id(instanceId)) throw new AppError("invalid_configuration");
  checkClaudeHost(host);
  db.run("CREATE TABLE IF NOT EXISTS h16_accounts(instance TEXT PRIMARY KEY,revision TEXT NOT NULL,digest TEXT,generation INTEGER NOT NULL)");
  // The owner's statement that usage credits are off, for one exact account. Used only when Claude Code does not report them.
  db.run("CREATE TABLE IF NOT EXISTS claude_credits_off(instance TEXT PRIMARY KEY,digest TEXT NOT NULL)");
  // The owner's consent to send Jit's work to Anthropic under one exact account. Another account asks again.
  db.run("CREATE TABLE IF NOT EXISTS claude_chat(instance TEXT PRIMARY KEY,digest TEXT NOT NULL)");
  db.run("INSERT OR IGNORE INTO h16_accounts VALUES(?,?,NULL,0)", [instanceId, randomUUID()]);
  const read = () => db.query<Row, [string]>("SELECT revision,digest,generation FROM h16_accounts WHERE instance=?").get(instanceId)!;
  let binding = read();
  let state: ClaudeAccountState = binding.digest ? "expired" : "signedOut";
  let resetsAt: number | undefined, unreported = false, account: ClaudeIdentity | null = null;
  // The last complete report of this account. It is never stored.
  let report: { usage: unknown; models: ReturnType<typeof claudeReported>; at: number } | null = null;
  // Limits of one model that a live turn reported after that report.
  const limited = new Map<string, Extract<ClaudeUsageState, { state: "quota" }>>();
  let login: { flow: ReturnType<typeof claudeSignIn>; generation: number } | null = null;
  // A refresh only reads the account, so work that already runs keeps its connection meanwhile.
  let busy = false, reading = false, closed = false;

  function apply(usage: ClaudeUsageState | { state: ClaudeAccountState }) {
    state = usage.state;
    resetsAt = "resetsAt" in usage ? usage.resetsAt : undefined;
    unreported = "unreported" in usage;
  }
  function drop(next: ClaudeAccountState) { account = report = null; limited.clear(); apply({ state: next }); }
  function save(digest: string | null, generation: number) {
    const revision = randomUUID();
    const result = db.run("UPDATE h16_accounts SET revision=?,digest=?,generation=? WHERE instance=? AND revision=?",
      [revision, digest, generation, instanceId, binding.revision]);
    if (result.changes !== 1) throw new AppError("account_changed", 409);
    binding = { revision, digest, generation };
  }
  const digest = (generation: number, { organization, email }: ClaudeIdentity) =>
    createHash("sha256").update(JSON.stringify([instanceId, host.home, generation, organization, email])).digest("hex");

  const creditsOff = () => !!binding.digest &&
    db.query<{ digest: string }, [string]>("SELECT digest FROM claude_credits_off WHERE instance=?").get(instanceId)?.digest === binding.digest;
  const consent = () => db.query<{ digest: string }, [string]>("SELECT digest FROM claude_chat WHERE instance=?").get(instanceId)?.digest;
  const past = (usage: ClaudeUsageState) => usage.state === "quota" && !!usage.resetsAt && usage.resetsAt <= now();
  /** The last known answer for one model. A turn still checks again in its own process before it sends anything. */
  function known(model: string): ClaudeUsageState {
    const usage = limited.get(model) ?? claudeUsage(report?.usage, model, creditsOff());
    return past(usage) ? { state: "connected" } : usage;
  }
  function view(): ClaudeAccountView {
    if (read().revision !== binding.revision || binding.digest && binding.generation !== options.ownerGeneration()) drop("changed");
    if (state === "quota" && resetsAt && resetsAt <= now()) apply({ state: "connected" });
    return { revision: binding.revision, state, email: account?.email ?? null, ...(resetsAt ? { resetsAt } : {}),
      ...(unreported ? { confirmCredits: true as const } : {}),
      ...(state === "connected" || state === "quota" ? { chat: !!binding.digest && consent() === binding.digest } : {}) };
  }
  /** The process that will serve a turn must report the bound account with included usage only. */
  function judge(snapshot: ClaudeSnapshot, bound: ClaudeIdentity, model: string): ClaudeUsageState | "changed" {
    const { account: seen, usage } = snapshot;
    if (!record(seen) || seen.email !== bound.email || seen.apiProvider !== "firstParty" || seen.tokenSource === "none" ||
        seen.apiKeySource !== undefined && seen.apiKeySource !== "none") return "changed";
    return claudeUsage(usage, model, creditsOff());
  }
  function remember({ usage, models }: ClaudeSnapshot) {
    limited.clear();
    report = { usage, models: claudeReported(models), at: now() };
  }
  async function refresh(guard: () => void, generation: number, signedIn: boolean) {
    if (!signedIn && !binding.digest) return drop("signedOut");
    const status = await claudeStatus(host);
    guard();
    if (!status.signedIn) return drop(signedIn ? "signedOut" : "expired");
    const { identity } = status;
    if (!identity) return drop("changed");
    const next = digest(generation, identity);
    if (signedIn) save(next, generation);
    else if (binding.digest !== next) return drop("changed");
    const turn = { home: host.home, model: options.model, effort: options.effort, maxTurns: 1 };
    const snapshot = await readClaudeAccount(host.sdk, turn, host.launch(claudeLaunch(turn))), result = judge(snapshot, identity, anyModel);
    guard();
    if (result === "changed") return drop("changed");
    if (!isDeepStrictEqual(account, identity)) account = identity;
    remember(snapshot);
    apply(result);
  }

  async function command(input: unknown, requireOwner: () => void): Promise<ClaudeAccountView> {
    const action = record(input) ? input.action as ClaudeAccountCommand : undefined;
    if (!record(input) || !id(input.revision) || !action || !["start", "code", "cancel", "refresh", "logout", "creditsOff", "enableChat"].includes(action) ||
        Object.keys(input).length !== (action === "code" ? 3 : 2)) throw new AppError("invalid_body");
    const generation = options.ownerGeneration();
    function guard() {
      requireOwner();
      if (generation !== options.ownerGeneration() || read().revision !== binding.revision) throw new AppError("account_changed", 409);
    }
    guard();
    if (busy || closed || binding.revision !== input.revision) throw new AppError("account_changed", 409);
    if (action === "start" && (login || binding.digest) || (action === "cancel" || action === "code") && !login ||
        action === "logout" && login || action === "creditsOff" && !(view().confirmCredits && binding.digest) ||
        action === "enableChat" && view().chat === undefined) throw new AppError("account_changed", 409);
    if (action === "refresh" && login) return view(); // The owner has not pasted the code yet.
    if (action === "enableChat") {
      db.run("INSERT OR REPLACE INTO claude_chat VALUES(?,?)", [instanceId, binding.digest]);
      return view();
    }
    const code = action === "code" ? claudeCode(input.code) : null;
    // A bad paste costs nothing. The same link stays valid for the next try.
    if (action === "code" && !code) throw new AppError("claude_code_incomplete");
    busy = true;
    reading = action === "refresh";
    try {
      if (action === "start") {
        save(null, generation);
        if ((await claudeStatus(host)).signedIn) { drop("changed"); return view(); }
        guard();
        const flow = claudeSignIn(host, options.signInMs), current = login = { flow, generation };
        void flow.finished.then(() => { if (login === current && !busy) { login = null; drop("signedOut"); } });
        const signInUrl = await flow.url;
        guard();
        drop("pending");
        return { ...view(), signInUrl };
      }
      if (action === "code") {
        const pending = login!;
        if (pending.generation !== generation) throw new AppError("account_changed", 409);
        pending.flow.submit(code!);
        // Claude Code keeps waiting after a code that it cannot read. Do not wait with it.
        const deadline = setTimeout(() => void pending.flow.cancel(), 60_000);
        const accepted = await pending.flow.finished;
        clearTimeout(deadline);
        login = null;
        guard();
        if (accepted) await refresh(guard, generation, true);
        else drop("signedOut");
      } else if (action === "creditsOff") {
        db.run("INSERT OR REPLACE INTO claude_credits_off VALUES(?,?)", [instanceId, binding.digest]);
        await refresh(guard, generation, false);
      } else if (action === "refresh") await refresh(guard, generation, false);
      else {
        const pending = login;
        login = null;
        drop("expired");
        save(null, generation); // Fence reuse durably before the CLI removes its own copy.
        db.run("DELETE FROM claude_credits_off WHERE instance=?", [instanceId]);
        if (pending) await pending.flow.cancel();
        // A sign-in can finish while it is cancelled, so remove any result in both cases.
        if ((await claudeStatus(host)).signedIn) await claudeLogout(host);
        guard();
        drop("signedOut");
      }
      guard();
      return view();
    } catch (error) {
      const pending = login;
      login = null;
      // A check that failed says nothing about the sign-in. New work waits for the next check, and a running turn keeps
      // its account, because its own process already confirmed it.
      if (action === "refresh" && account) apply({ state: "unavailable" });
      else drop("unavailable");
      await pending?.flow.cancel();
      if (error instanceof AppError) throw error;
      throw new AppError("claude_login_unavailable", 503);
    } finally { busy = reading = false; }
  }

  /** Protected binding for one turn. The settings view never contains these functions. */
  function connection(model: string) {
    const current = view(), bound = account;
    if (current.state === "quota" || current.state === "billing") throw new AppError(hold[current.state]);
    if (current.state !== "connected" || !bound || busy && !reading || closed || !binding.digest) throw new AppError("route_needs_login");
    const usage = known(model);
    if (usage.state !== "connected") throw new AppError(hold[usage.state]);
    const { revision } = binding;
    function live() { if (closed || binding.revision !== revision || account !== bound) throw new AppError("account_changed", 409); }
    /** A limit that only this model has leaves the other models usable. */
    function enforce(result: ClaudeUsageState, shared: boolean) {
      if (result.state === "connected") return;
      if (result.state === "quota" && !shared) limited.set(model, result);
      else apply(result);
      throw new AppError(hold[result.state]);
    }
    return { instanceId, revision, host, plan: bound.plan,
      verify(snapshot: ClaudeSnapshot) {
        live();
        const result = judge(snapshot, bound, model);
        if (result === "changed") { drop("changed"); throw new AppError("account_changed", 409); }
        remember(snapshot);
        const all = claudeUsage(snapshot.usage, anyModel, creditsOff());
        enforce(all, true);
        enforce(result, false);
      },
      verifyLimit(update: unknown) {
        live();
        enforce(claudeLimitUpdate(update), !(record(update) && /^seven_day_(?!overage)/.test(String(update.rateLimitType))));
      },
      /** Called with the CLI's fixed error name after Anthropic refused a request. Returns the hold, if it is one. */
      refused(error: string): string | null {
        const result = claudeRefusal(error);
        if (!result) return null;
        live();
        if (result.state === "expired") { drop("expired"); return "route_needs_login"; }
        if (result.state === "connected") return null;
        apply(result);
        return hold[result.state];
      } };
  }
  /** Protected facts for the model list. `digest` names the bound account without revealing it. */
  function offered() {
    const { state, resetsAt, chat } = view(), consented = consent();
    return { state, digest: binding.digest, checking: busy, checkedAt: report?.at ?? 0,
      /** The owner has enabled Claude here at least once, so Jit's rules may name Anthropic. */
      known: !!consented,
      /** The owner enabled it for the account that is signed in now. A sign-out or an outage does not withdraw that. */
      enabled: chat ?? (!!binding.digest && consented === binding.digest),
      models: chat === undefined ? new Map<string, readonly string[]>() : report?.models ?? new Map<string, readonly string[]>(),
      usage: (model: string): ClaudeUsageState => state === "quota" ? { state, ...(resetsAt ? { resetsAt } : {}) } : known(model) };
  }
  return { view, command, connection, offered, async close() {
    closed = true;
    const pending = login;
    login = null;
    drop("unavailable");
    await pending?.flow.cancel();
  } };
}

export type ClaudeAccount = ReturnType<typeof openClaudeAccount>;
/** Only the authenticated settings handler may invoke this port. */
export interface ClaudeSettings extends Pick<ClaudeAccount, "view" | "command"> {
  /** Present when Jit can use this sign-in for chat. The owner's press adds Anthropic to the standing rules. */
  approveChat?(input: unknown, actor: unknown, guard: () => void): Promise<ClaudeAccountView>;
}
