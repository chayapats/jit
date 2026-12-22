import type { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { AppError } from "../../errors";
import type { ClaudeAccountCommand, ClaudeAccountState, ClaudeAccountView } from "../client/claude-account";
import { claudeLaunch, readClaudeAccount, type ClaudeSnapshot } from "./claude";
import { checkClaudeHost, type ClaudeEffort, type ClaudeHost } from "./claude-launch";
import { claudeCode, claudeLogout, claudeSignIn, claudeStatus, type ClaudeIdentity } from "./claude-login";
import { claudeLimitUpdate, claudeUsage, type ClaudeUsageState } from "./claude-usage";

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
}

interface Row { revision: string; digest: string | null; generation: number; }
type Frame = Record<string, unknown>;
const record = (value: unknown): value is Frame => !!value && typeof value === "object" && !Array.isArray(value);
const id = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]{1,160}$/.test(value);
const hold = { quota: "quota_exceeded", billing: "harness_billing_unproven" } as const;

/**
 * Manage one sign-in that Claude Code owns. Only a sign-in that the owner started here may bind an account.
 * Protected state keeps a scoped digest and a CAS revision. It never holds a credential, email, link or code.
 * This service reports readiness. It starts no work and gives no authority to run any.
 */
export function openClaudeAccount(options: ClaudeAccountOptions) {
  const { db, instanceId, host } = options;
  if (!id(instanceId)) throw new AppError("invalid_configuration");
  checkClaudeHost(host);
  db.run("CREATE TABLE IF NOT EXISTS h16_accounts(instance TEXT PRIMARY KEY,revision TEXT NOT NULL,digest TEXT,generation INTEGER NOT NULL)");
  // The owner's statement that usage credits are off, for one exact account. Used only when Claude Code does not report them.
  db.run("CREATE TABLE IF NOT EXISTS claude_credits_off(instance TEXT PRIMARY KEY,digest TEXT NOT NULL)");
  db.run("INSERT OR IGNORE INTO h16_accounts VALUES(?,?,NULL,0)", [instanceId, randomUUID()]);
  const read = () => db.query<Row, [string]>("SELECT revision,digest,generation FROM h16_accounts WHERE instance=?").get(instanceId)!;
  let binding = read();
  let state: ClaudeAccountState = binding.digest ? "expired" : "signedOut";
  let resetsAt: number | undefined, unreported = false, account: ClaudeIdentity | null = null;
  let login: { flow: ReturnType<typeof claudeSignIn>; generation: number } | null = null;
  let busy = false, closed = false;

  function apply(usage: ClaudeUsageState | { state: ClaudeAccountState }) {
    state = usage.state;
    resetsAt = "resetsAt" in usage ? usage.resetsAt : undefined;
    unreported = "unreported" in usage;
  }
  function drop(next: ClaudeAccountState) { account = null; apply({ state: next }); }
  function save(digest: string | null, generation: number) {
    const revision = randomUUID();
    const result = db.run("UPDATE h16_accounts SET revision=?,digest=?,generation=? WHERE instance=? AND revision=?",
      [revision, digest, generation, instanceId, binding.revision]);
    if (result.changes !== 1) throw new AppError("account_changed", 409);
    binding = { revision, digest, generation };
  }
  const digest = (generation: number, { organization, email }: ClaudeIdentity) =>
    createHash("sha256").update(JSON.stringify([instanceId, host.home, generation, organization, email])).digest("hex");

  function view(): ClaudeAccountView {
    if (read().revision !== binding.revision || binding.digest && binding.generation !== options.ownerGeneration()) drop("changed");
    return { revision: binding.revision, state, email: account?.email ?? null, ...(resetsAt ? { resetsAt } : {}),
      ...(unreported ? { confirmCredits: true as const } : {}) };
  }
  /** The process that will serve a turn must report the bound account with included usage only. */
  function judge(snapshot: ClaudeSnapshot, bound: ClaudeIdentity, model: string): ClaudeUsageState | "changed" {
    const { account: seen, usage } = snapshot;
    if (!record(seen) || seen.email !== bound.email || seen.apiProvider !== "firstParty" || seen.tokenSource === "none" ||
        seen.apiKeySource !== undefined && seen.apiKeySource !== "none") return "changed";
    const confirmed = db.query<{ digest: string }, [string]>("SELECT digest FROM claude_credits_off WHERE instance=?").get(instanceId);
    return claudeUsage(usage, model, !!binding.digest && confirmed?.digest === binding.digest);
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
    const result = judge(await readClaudeAccount(host.sdk, turn, host.launch(claudeLaunch(turn))), identity, options.model);
    guard();
    if (result === "changed") return drop("changed");
    account = identity;
    apply(result);
  }

  async function command(input: unknown, requireOwner: () => void): Promise<ClaudeAccountView> {
    const action = record(input) ? input.action as ClaudeAccountCommand : undefined;
    if (!record(input) || !id(input.revision) || !action || !["start", "code", "cancel", "refresh", "logout", "creditsOff"].includes(action) ||
        Object.keys(input).length !== (action === "code" ? 3 : 2)) throw new AppError("invalid_body");
    const generation = options.ownerGeneration();
    function guard() {
      requireOwner();
      if (generation !== options.ownerGeneration() || read().revision !== binding.revision) throw new AppError("account_changed", 409);
    }
    guard();
    if (busy || closed || binding.revision !== input.revision) throw new AppError("account_changed", 409);
    if (action === "start" && (login || binding.digest) || (action === "cancel" || action === "code") && !login ||
        action === "logout" && login || action === "creditsOff" && !(view().confirmCredits && binding.digest)) throw new AppError("account_changed", 409);
    if (action === "refresh" && login) return view(); // The owner has not pasted the code yet.
    const code = action === "code" ? claudeCode(input.code) : null;
    // A bad paste costs nothing. The same link stays valid for the next try.
    if (action === "code" && !code) throw new AppError("claude_code_incomplete");
    busy = true;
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
      drop("unavailable");
      await pending?.flow.cancel();
      if (error instanceof AppError) throw error;
      throw new AppError("claude_login_unavailable", 503);
    } finally { busy = false; }
  }

  /** Protected binding for one turn. The settings view never contains these functions. */
  function connection(model: string) {
    const current = view(), bound = account;
    if (current.state === "quota" || current.state === "billing") throw new AppError(hold[current.state]);
    if (current.state !== "connected" || !bound || busy || closed || !binding.digest) throw new AppError("route_needs_login");
    const { revision } = binding;
    function enforce(result: ClaudeUsageState | "changed") {
      if (closed || binding.revision !== revision || account !== bound) throw new AppError("account_changed", 409);
      if (result === "changed") { drop("changed"); throw new AppError("account_changed", 409); }
      if (result.state === "connected") return;
      apply(result);
      throw new AppError(hold[result.state]);
    }
    return { instanceId, revision, home: host.home, plan: bound.plan,
      verify(snapshot: ClaudeSnapshot) { enforce(judge(snapshot, bound, model)); },
      verifyLimit(update: unknown) { enforce(claudeLimitUpdate(update)); } };
  }
  return { view, command, connection, async close() {
    closed = true;
    const pending = login;
    login = null;
    drop("unavailable");
    await pending?.flow.cancel();
  } };
}

/** Only the authenticated settings handler may invoke this port. */
export type ClaudeAccount = ReturnType<typeof openClaudeAccount>;
