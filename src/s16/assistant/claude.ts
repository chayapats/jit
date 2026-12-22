import { AppError } from "../../errors";
import type { RecipientApproval } from "../../s15/disclosure";
import type { ApprovedModelRoute } from "../../s15/model/types";
import type { ControlPort, OwnerActor, OwnerPort, Ref, Selection } from "../../s15/policy";
import { s15DefaultRefs, s15DefaultRuleId, s15PolicyProvider } from "../../s15/policy/defaults";
import { contains, digest, equal, PolicyError } from "../../s15/policy/validation";
import { claudeRouteId } from "../client/chat-models";
import type { ClaudeAccountView } from "../client/claude-account";
import type { HarnessLimits } from "../harness/budget";
import type { CodexChatHost, ModelHold } from "../harness/chat";
import type { ClaudeAccount } from "../harness/claude-account";
import { claudeEfforts } from "../harness/claude-launch";
import { claudeProvider } from "../harness/provider";

const ref = (id: string): Ref => ({ id, revision: 1, generation: 1 });
/** Exact names only. An alias such as "opus" could start another model after an update. */
const modelIds = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"];
/** Anthropic, as the recipient that the owner reviews. */
export const claudeRecipient = ref("anthropic_provider");
/** A report of the account this recent is enough to start automatic work. The turn still checks in its own process. */
const freshMs = 60_000;

/** Every pair that Jit can offer. The list is the same on every host. A row is not authority to run it. */
export function claudeRoutes(): ApprovedModelRoute[] {
  return modelIds.flatMap((modelId, rank) => claudeEfforts.map((effort): ApprovedModelRoute => ({
    selection: { route: ref(claudeRouteId), model: ref(modelId.replaceAll("-", "_")), effort }, provider: "claude", modelId,
    account: ref("claude_account"), billing: ref("claude_subscription"), recipient: { ...claudeRecipient }, charge: "subscription",
    availability: "unavailable", efforts: [...claudeEfforts], effortEvidence: "requested_only",
    upperBound: { attempts: 1, steps: 1, calls: 1, reads: 0, outputBytes: 32768, activeMs: 30000, spendMinor: "0" }, rank: { ordinary: rank, difficult: rank },
  })));
}
/** What the standing rules name after the owner enables Claude. */
export const claudePolicy = (): { recipient: Ref; selections: Selection[] } =>
  ({ recipient: { ...claudeRecipient }, selections: claudeRoutes().map(r => r.selection) });

const partners = [{ recipient: claudeRecipient, route: ref(claudeRouteId) }];
/**
 * The Codex chat host of an installation where Claude is off, for example because an upgrade needs another Claude Code.
 * The rules, a Bot or a routine may still name Claude. That work waits, and Codex work keeps its scope.
 */
export function withoutClaude(chat: CodexChatHost): CodexChatHost {
  const off = (selection: Selection) => equal(selection.route, partners[0]!.route) ? { code: "route_unavailable" } : null;
  return { ...chat, partners, hold: selection => off(selection) ?? chat.hold?.(selection) ?? null, preflight: off };
}

/**
 * Join the owner's Claude sign-in to the assistant that already runs Codex. Each provider keeps its own account,
 * consent and hold. Neither ever stands in for the other.
 */
export function openClaudeChat(options: {
  account: ClaudeAccount;
  codex: { chat: CodexChatHost; approvals(): RecipientApproval[] };
  owner(): Pick<OwnerPort, "current" | "install">;
  rules(): Pick<ControlPort, "namesRecipient">;
  computer: Ref;
  /** The same bounds as Codex work. */
  limits: { work: HarnessLimits; parent: HarnessLimits };
  generation(): number; now(): number;
}) {
  const { account, codex, computer, limits, generation, now } = options, base = codex.chat, routes = claudeRoutes();
  const signedIn = ({ state }: { state: string }) => state === "connected" || state === "quota";
  type Offered = ReturnType<ClaudeAccount["offered"]>;
  /** The consent needs both halves: this account's record and the installed rules. Either can be older than the other. */
  function named() {
    try { return options.rules().namesRecipient(claudeRecipient); }
    catch { return true; } // Jit is still starting. The rules check each piece of work themselves.
  }

  /** Null when the choice can start now. Any other answer names what the owner has to do or wait for. */
  function hold({ modelId, selection }: ApprovedModelRoute, offered: Offered = account.offered()): ModelHold | null {
    const { state, enabled, checking } = offered;
    if (state === "billing") return { code: "harness_billing_unproven" };
    // Jit confirms a kept sign-in right after it starts. An owner's message waits for that check inside its own turn.
    if (!signedIn(offered) && checking && enabled) return null;
    if (!signedIn(offered)) return { code: checking ? "route_checking" : state === "unavailable" ? "route_unavailable" : "route_needs_login" };
    if (!enabled || !named()) return { code: "recipient_approval_required" };
    const usage = offered.usage(modelId);
    if (usage.state === "quota") return { code: "quota_exceeded", ...(usage.resetsAt ? { resetsAt: usage.resetsAt } : {}) };
    if (usage.state === "billing") return { code: "harness_billing_unproven" };
    return offered.models.get(modelId)?.includes(selection.effort) ? null : { code: "route_unavailable" };
  }
  function row(route: ApprovedModelRoute, offered?: Offered): ApprovedModelRoute {
    const held = hold(route, offered);
    return { ...structuredClone(route), availability: !held ? "available" : held.code === "quota_exceeded" ? "quota" : "unavailable" };
  }
  const find = (selection: Selection) => routes.find(r => equal(r.selection, selection));
  const ready = () => { const offered = account.offered(); return offered.enabled && signedIn(offered) && named(); };

  function view(): ClaudeAccountView {
    const current = account.view();
    if (!current.chat) return current;
    if (!named()) return { ...current, chat: false };
    const offered = account.offered();
    const choices = modelIds.flatMap(model => {
      const efforts = claudeEfforts.filter(effort => offered.models.get(model)?.includes(effort));
      return efforts.length ? [{ model, efforts: [...efforts] }] : [];
    });
    const limited = current.state === "quota" ? [] : choices.flatMap(({ model }) => {
      const usage = offered.usage(model);
      return usage.state === "quota" ? [{ model, ...(usage.resetsAt ? { resetsAt: usage.resetsAt } : {}) }] : [];
    });
    return { ...current, ...(choices.length ? { choices } : {}), ...(limited.length ? { limited } : {}) };
  }

  const chat: CodexChatHost = {
    ...base, partners,
    ...(base.assistant ? { assistant: { ...base.assistant, workspaceReady: () => base.assistant!.workspaceReady() || ready() } } : {}),
    ...(base.screenImages ? { screenImages: (instanceId, route) => route.provider === "claude" ? ready() : base.screenImages!(instanceId, route) } : {}),
    registry: {
      // The rules may name Anthropic only after the owner enabled it once, so the rows appear then and stay.
      list() { const offered = account.offered(); return [...base.registry.list(), ...(offered.known ? routes.map(r => row(r, offered)) : [])]; },
      current(selection) { const own = find(selection); return own ? row(own) : base.registry.current(selection); },
      pins: workId => base.registry.pins(workId),
    },
    current(work, selected) {
      if (selected.route.provider !== "claude") return base.current(work, selected);
      const own = find(work.request.selection), { digest: owner, enabled } = account.offered();
      if (!own || !enabled || work.ownerGeneration !== generation() || !equal(selected.route, row(own)) || selected.route.availability !== "available") return null;
      // POLICY separately checks the Bot, resources, recipients and each action of this work.
      return { contract: "s16-harness-budget/v1", billing: "subscription-included-only", receiptId: digest("s16.claude.consent.v1", { account: owner, computer, limits }),
        instanceId: selected.instanceId, ownerGeneration: work.ownerGeneration, scopeHash: work.policyHash, expiresAt: work.expiresAt,
        concurrency: 2, limits: { ...limits.work }, parentReserve: { ...limits.parent } };
    },
    hold(selection) { const own = find(selection); return own ? hold(own) : base.hold?.(selection) ?? null; },
    /** The same pairs as in the owner's model picker: only what the signed-in Claude Code reports, also while its plan is used up. */
    offers(selection) { const own = find(selection); return !own || ready() && !!account.offered().models.get(own.modelId)?.includes(selection.effort); },
    preflight(selection) {
      const own = find(selection);
      if (!own) return null;
      const held = hold(own), offered = account.offered();
      // A limit without a reset time ends only when a new report says so.
      const unknownEnd = held?.code === "quota_exceeded" && !held.resetsAt;
      if (held && !unknownEnd || offered.checkedAt > now() - (held ? 15 * freshMs : freshMs)) return held;
      // Reading the account runs no model. The next check sees the answer.
      if (!offered.checking) void account.command({ action: "refresh", revision: account.view().revision }, () => {}).catch(() => {});
      return held ?? { code: "route_checking" };
    },
  };

  return {
    chat, provider: claudeProvider(account),
    account: {
      ...account, view,
      async command(input: unknown, guard: () => void) {
        // Only the reply that started a sign-in carries its link. A later view never repeats it.
        const { signInUrl } = await account.command(input, guard);
        return { ...view(), ...(signInUrl ? { signInUrl } : {}) };
      },
      /** One press in the owner's settings. It adds Anthropic to the installed rules, then records the consent for this account. */
      async approveChat(input: unknown, actor: unknown, guard: () => void): Promise<ClaudeAccountView> {
        guard();
        const current = account.view(), command = input as { action?: unknown; revision?: unknown } | null;
        if (!command || typeof command !== "object" || Object.keys(command).length !== 2 || command.action !== "enableChat" ||
            command.revision !== current.revision || current.chat === undefined || account.offered().checking) throw new AppError("account_changed", 409);
        const owner = options.owner(), principal = actor as OwnerActor;
        let standing;
        try { standing = owner.current(principal, { requireUsable: true }); }
        catch (error) { if (!(error instanceof PolicyError) || error.code === "authentication_required") throw error; }
        // Claude joins rules that the owner already reviewed. It never installs the first ones.
        if (!standing?.rules.some(rule => rule.id === s15DefaultRuleId && contains(rule.resources, computer))) throw new AppError("workspace_required", 409);
        const { contract: _contract, ownerGeneration: _generation, revision, ...policy } = standing, next = s15PolicyProvider(policy, claudePolicy(), true);
        if (!equal(next, policy)) owner.install(principal, digest("s16.claude.enable.v1", { account: current.revision, revision }), revision, next);
        await account.command({ action: "enableChat", revision: current.revision }, guard);
        return view();
      },
    },
    /** The provider half of a private-data release. The standing rules and each source's own review decide the rest. */
    approvals(): RecipientApproval[] {
      return [...codex.approvals(), ...(!account.offered().enabled ? [] : [s15DefaultRefs.interpretation, s15DefaultRefs.work].map((purpose): RecipientApproval => ({
        recipient: { ...claudeRecipient }, purpose, resources: [computer], dataClasses: ["private"], sources: null, expiresAt: now() + 86_400_000 })))];
    },
  };
}
