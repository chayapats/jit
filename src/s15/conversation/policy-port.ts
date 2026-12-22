import { AppError } from "../../errors";
import { PolicyError, type BudgetVector, type OwnerActor, type PreparedAction, type Ref, type Selection, type S15PolicyService, type WorkActor, type WorkAuthority } from "../policy";
import { canonical, digest, integer } from "./validation";
import type { ConversationAuthority, ConversationPolicy } from "./types";

/** One configured conservative physical model-call bound; no cost or allowance is invented by CHAT. */
export type ModelCallBound = BudgetVector;
/** Registered POLICY actor plus immutable data, held only by trusted CHAT/VM composition. */
export interface ConversationPolicyWork<Worker extends object = WorkActor> { actor: Worker; authority: WorkAuthority }

const known = new Set(["authentication_required", "authority_revoked", "stale_authority", "expired", "outside_scope", "finite_budget_required", "cost_unknown", "budget_exhausted", "capacity_busy", "selection_pinned", "recipient_approval_required", "lineage_withdrawn", "payload_withdrawn", "approval_reference_required", "stale_action", "already_claimed", "approval_required", "action_denied", "reconciliation_required", "read_bound_exhausted", "read_operation_unavailable", "recipient_unapproved", "classification_unknown", "recipient_unknown", "disclosure_changed", "disclosure_nonreleasable", "opaque_egress_unavailable", "quota_exceeded", "harness_billing_unproven", "route_needs_login", "route_unavailable", "route_checking"]);
function mapped(error: unknown): AppError {
  const code = (error instanceof PolicyError || error instanceof AppError) && known.has(error.code) ? error.code : "policy_match_required";
  return new AppError(code, code === "authentication_required" ? 401 : 409);
}

/**
 * Adapts the real protected POLICY15 owner/work/control ports. Inference bootstrap has no work tools
 * or resources; its separate current catalog supplies allowed interpretation choices. Work and each
 * physical model reservation have stable domain-separated IDs. A stranded POLICY admission cannot
 * dispatch without CHAT's committed queue. All numeric/cost profiles are required host configuration.
 */
export function createConversationPolicy(host: S15PolicyService, input: {
  ownerId: string;
  select?(choice: import("../../s16/client/chat-models").ChatChoice, base: Selection): { selection: Selection; route: ConversationAuthority["route"] };
  /** Why the owner's own sign-in for this selection cannot start work now. Null leaves the ordinary admission to decide. */
  hold?(selection: Selection): { code: string } | null;
  /** The same protected current-generation source used by PolicyOptions, independent of an old installed policy. */
  ownerGeneration: () => number;
  bot: Ref; selection: Selection;
  route: ConversationAuthority["route"]; limits: ConversationAuthority["limits"];
  modelCallUpperBound: ModelCallBound;
  /** Optional controller limit for interactive screens only, still subject to the enrolled harness budget. */
  screenToolCalls?: number;
  /**
   * The working computer, and how many physical reads one tool call on it may need. A guest tool resolves its path and
   * checks the file in separate reads before it acts, so one read for each tool call would end small tasks early.
   */
  guest?: { resourceId: string; readsPerCall: number };
  /** Protected repository catalog distinguishes the selected issue resource from an accompanying VM. */
  subjectResourceIds?: readonly string[];
  /** AUTH16-01: binds the recipients one live owner message names (S16 recipient directory). Never called for a routine. */
  namedRecipients?: (text: string) => Ref[];
  /** AUTH16-01 (S16-D07 g): called after POLICY recorded an exact owner approval, with the approved revision. A failure
   * here never undoes or blocks that decision. */
  onApproved?: (action: PreparedAction) => void;
  /**
   * BOT16-01 (ADR 0088): the conversation's persistent Bot, its route and the team resources it may not use. Absent,
   * every conversation talks to `bot` with `selection`. An archived Bot throws, refusing interpretation and admission.
   */
  bots?: { /** Route of an approved selection, for a temporary worker's pinned parent selection. */ route?(selection: Selection): ConversationAuthority["route"] | null; resolve(conversationId: string, selections: readonly Selection[], address: string): { bot: Ref; selection: Selection; route: ConversationAuthority["route"]; pinned?: boolean; excluded: readonly string[] } };
}): ConversationPolicy<OwnerActor, ConversationPolicyWork> {
  const config = structuredClone({ ownerId: input.ownerId, bot: input.bot, selection: input.selection, route: input.route, limits: input.limits, modelCallUpperBound: input.modelCallUpperBound });
  const screenToolCalls = input.screenToolCalls ?? config.limits.toolCalls;
  integer(screenToolCalls, 0, 64);
  const invoke = <T>(call: () => T): T => { try { return call(); } catch (error) { throw mapped(error); } };
  const current = (actor: OwnerActor) => invoke(() => { const policy = host.owner.current(actor); if (!policy) throw new AppError("policy_match_required"); return policy; });
  // DELEG16-01: a delegated child runs inside the slice its parent was charged for, never above the configured limits.
  const limitsFor = (slice?: { modelCalls: number; toolCalls: number }) => ({ ...config.limits, ...(slice ? { modelCalls: Math.min(config.limits.modelCalls, slice.modelCalls), toolCalls: Math.min(config.limits.toolCalls, slice.toolCalls) } : {}) });
  const snapshot = (work: WorkAuthority, interpretation = false, slice?: { modelCalls: number; toolCalls: number }, route: ConversationAuthority["route"] = config.route): ConversationAuthority => ({ id: work.id, purposeId: work.request.purpose.id, policyRevision: work.policyRevision, resources: work.request.resources.map(resource => resource.id), route: { ...route }, limits: { ...limitsFor(slice), ...(interpretation ? { modelCalls: 1, toolCalls: 0, activeMs: Math.min(config.limits.activeMs, 30000) } : {}) } });
  function resolve(request: import("./types").ConversationCommand, policy: { selections: Selection[] }, routine = false) {
    const resolved = choose(request, policy, routine), held = input.hold?.(resolved.selection);
    if (held) throw new AppError(held.code, 409);
    return resolved;
  }
  function choose(request: import("./types").ConversationCommand, policy: { selections: Selection[] }, routine: boolean) {
    const bot = input.bots ? invoke(() => input.bots!.resolve(request.conversationId, policy.selections, request.text)) :
      { bot: config.bot, selection: config.selection, route: config.route, excluded: [] as readonly string[] };
    // CLAUDE16-03: a routine uses the model that the owner reviewed with it. Without one it stays with Jit's default
    // provider, so changing the Bot's model never sends the routine's data to another company.
    if (routine && (!("choice" in request) || !request.choice)) return bot.route.provider === config.route.provider ? bot : { ...bot, selection: config.selection, route: config.route };
    if (!("choice" in request) || !request.choice) return bot;
    if (routine && input.select) {
      const picked = input.select(request.choice, config.selection);
      if (!policy.selections.some(value => canonical(value) === canonical(picked.selection))) throw new AppError("selection_pinned", 409);
      return { ...bot, ...picked };
    }
    if (!input.select || bot.pinned || canonical(bot.bot) !== canonical(config.bot) || canonical(bot.selection) !== canonical(config.selection))
      throw new AppError("selection_pinned", 409);
    const picked = input.select(request.choice, bot.selection);
    if (!policy.selections.some(value => canonical(value) === canonical(picked.selection))) throw new AppError("selection_pinned", 409);
    return { ...bot, ...picked };
  }
  return {
    // Reading the owner's own conversations needs an authenticated owner, not a standing policy: a fresh install
    // with no policy yet must still render its pages (POLICY15-02). Admission keeps requiring the policy.
    requireOwner(actor) { invoke(() => host.owner.current(actor)); const generation = input.ownerGeneration(); integer(generation, 1); return { id: config.ownerId, generation }; },
    prepareInterpretation(actor, request, routine) {
      try {
        // The standing expiry is stable across an interrupted local ingress commit; local phase deadlines stay finite.
        const policy = current(actor), bot = resolve(request, policy, routine);
        const prepared = invoke(() => host.owner.prepareInterpretation(actor, { requestId: `ci_${digest(request.requestId)}`, selection: bot.selection, bot: bot.bot, expiresAt: Math.min(policy.expiresAt, policy.budget?.expiresAt ?? policy.expiresAt) }));
        return { state: "admitted", authority: snapshot(prepared.authority, true, undefined, bot.route), purposes: prepared.purposes.map(purpose => purpose.id), resources: policy.resources.map(resource => resource.id).filter(id => !bot.excluded.includes(id)) };
      } catch (error) { return { state: "held", code: mapped(error).code }; }
    },
    admit(actor, request, intent, reads) {
      try {
        const policy = current(actor), scope = intent.scope, bot = resolve(request, policy, reads?.routine);
        if (!scope) throw new AppError("outside_scope");
        if (scope.resourceIds.some(id => bot.excluded.includes(id))) throw new AppError("outside_scope");
        const purpose = policy.purposes.find(purpose => purpose.id === scope.purposeId);
        const resources = scope.resourceIds.map(id => { const resource = policy.resources.find(resource => resource.id === id); if (!resource) throw new AppError("outside_scope"); return resource; });
        if (!purpose) return { state: "proposed", code: "outside_scope" };
        const subjects = input.subjectResourceIds ? resources.filter(r => input.subjectResourceIds!.includes(r.id)) : resources;
        if (intent.subject && subjects.length !== 1) return { state: "held", code: "material_ambiguity" };
        const images = reads?.imageInputs ?? 0;
        if (!Number.isSafeInteger(images) || images < 0 || images > 8) throw new AppError("outside_scope");
        // Every model send can also read each selected image; this requests finite capacity only.
        // Current POLICY and the owner's read ceiling still authorize every physical read.
        const limits = limitsFor(reads?.delegation);
        if (reads?.workingScreen && reads.ownerMessage && !reads.delegation && intent.kind === "execute" &&
            scope.access === "reversible_write") limits.toolCalls = screenToolCalls;
        const guestReads = input.guest && resources.some(r => r.id === input.guest!.resourceId) ? limits.toolCalls * input.guest.readsPerCall : 0;
        const readLimit = Math.min(limits.toolCalls + images * limits.modelCalls + guestReads, policy.budget?.ceiling.reads ?? host.control.subscriptionLimits()?.tools?.reads ?? 0);
        // S16-D07 b: only the owner's own message names recipients, and only under a policy the owner accepted with that rule.
        // DELEG16-01: a temporary worker keeps the route its parent was admitted with.
        const selection = reads?.delegation?.selection ?? bot.selection;
        const named = reads?.ownerMessage === true && input.namedRecipients && policy.rules.some(rule => rule.mode === "owner_named_send") ? invoke(() => input.namedRecipients!(request.text)) : [];
        const recipients = [...policy.recipients, ...named.filter(n => !policy.recipients.some(r => r.id === n.id))];
        const admitted = invoke(() => host.owner.admit(actor, { requestId: `cw_${digest(request.requestId)}`, intent: intent.kind === "execute" ? "execute" : "inspect", access: scope.access, purpose, bot: bot.bot, resources, recipients, ...(named.length ? { named } : {}), selection, selectionPin: selection, expiresAt: Math.min(policy.expiresAt, policy.budget?.expiresAt ?? policy.expiresAt), readLimit, subject: intent.subject ? { resource: subjects[0]!, issue: Number(intent.subject.slice(6)) } : null }));
        if (!admitted.work) throw new AppError("outside_scope");
        return { state: "admitted", authority: { ...snapshot(admitted.work, false, reads?.delegation, reads?.delegation?.selection ? input.bots?.route?.(reads.delegation.selection) ?? bot.route : bot.route), limits } };
      } catch (error) { const code = mapped(error).code; return { state: code === "outside_scope" ? "proposed" : "held", code }; }
    },
    open(reference) {
      return invoke(() => {
        const actor = host.control.bindWork(reference.id), work = host.work.guard(actor);
        // With persistent Bots each work keeps the route its Bot had at admission; POLICY pins it (`selectionPin`).
        if (work.policyRevision !== reference.policyRevision || !input.bots && canonical(work.request.selection) !== canonical(config.selection) || work.request.purpose.id !== reference.purposeId || canonical(work.request.resources.map(resource => resource.id)) !== canonical(reference.resources)) throw new AppError("stale_authority");
        return { actor, authority: work };
      });
    },
    guard(work) { invoke(() => host.work.guard(work.actor)); },
    actionSlips(actor, actions) { return invoke(() => actions.map(action => host.owner.actionSlip(actor, action))); },
    decidePending(actor, input) { invoke(() => host.owner.decidePending(actor, input)); },
    decideAction(actor, decision) {
      invoke(() => host.owner.decide(actor, decision));
      // The exact approval is already recorded and must still queue its action. Remembering the recipient is a
      // convenience only: if it fails (for example a full list), the next first disclosure simply asks again.
      if (decision.decision === "approve" && input.onApproved) { try { input.onApproved(host.owner.actionSlip(actor, decision.action).action); } catch { /* narrows only */ } }
    },
    dispatchAction(reference, action) { return host.work.dispatch(invoke(() => host.control.bindWork(reference.id)), action).catch(error => { throw mapped(error); }); },
    stopWork(actor, reference, requestId) { invoke(() => host.owner.revoke(actor, `cs_${digest(requestId)}`, { kind: "work", id: reference.id })); },
    reserveModel(work, slot) {
      const reservation = invoke(() => host.work.reserveModelCall(work.actor, { requestId: `cm_${digest(slot)}`, selection: input.bots ? work.authority.request.selection : config.selection, upperBound: config.modelCallUpperBound }));
      invoke(() => host.work.guardReservation(work.actor, reservation.id));
      let settled = false;
      return { settle() {
        if (settled) return; settled = true;
        // Iterator completion proves transport return, not known token/spend usage or an effect outcome.
        invoke(() => host.control.settleReservation(reservation.id, { attempts: null, steps: null, calls: null, reads: null, outputBytes: null, activeMs: null, spendMinor: null }, true));
      } };
    },
  };
}
