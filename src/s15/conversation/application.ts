import { phaseTimer } from "../../s16/assistant/timing";
import { analysisParameters, freshTopic, namesSnapshot, previousAnalysis, recalculate, type AnalysisContext } from "../../s16/assistant/analysis-context";
import { analysisInput } from "../../s16/assistant/series";
import { assignmentSubject, assistantDelegation, assistantHelp, joinTools } from "../../s16/assistant/extensions";
import { previousTable, compactReference, methodObservation, taskReference } from "../../s16/assistant/continuity";
import { argumentProblem } from "./arguments";
import { cliOnly, requiresDisplay, workspaceTask } from "../../s16/assistant/workspace";
import { mixedTask, vmDeliverable } from "../../s16/assistant/mixed";
import { statusChoice, gameContinuation, computerCandidate, computerPlan, type ComputerPlan } from "../../s16/assistant/computer-plan";
import { lookupPlan, referencesWorkingView } from "../../s16/assistant/lookup";
import { nativeTask } from "../../s16/assistant/native";
import { desktopTask } from "../../s16/assistant/desktop";
import { computerContinuationSection } from "../../s16/computers/continuation-source";
import type { HostClock, HostSteerInput, HostSteerResult, HostSteeringReport, ToolDefinition } from "schway/host";
import type { ModelStepSteering } from "../model/types";
import { AppError } from "../../errors";
import { PolicyError, type ActionRef, type ActionSlip } from "../policy";
import { applyOwnerDecision, currentActions, rememberActionPresentation, type OwnerDecisionInput } from "./decisions";
import { ConversationStore } from "./store";
import { groundConversationIntent, ownerInstructionText } from "./intent";
import { runConversation } from "./schway";
import { freezeInterpretation } from "./interpretation";
import { canonical, command, content, digest, exact, identity, integer } from "./validation";
import type { ConversationAuthority, ConversationCommand, ConversationDecisionCommand, ConversationEvent, ConversationIntent, ConversationOptions, ConversationReceipt, ConversationDelegationPin, ConversationRequest, ConversationRoutinePin, ConversationSteerCommand, ConversationSteerReceipt, ConversationSteerState, ConversationTools } from "./types";

const safeCodes = new Set(["desktop_unavailable", "desktop_incomplete", "public_search_unavailable", "public_query_private", "skill_private_computer_required", "skill_computer_use_disabled", "skill_computer_unavailable", "skill_session_conflict", "skill_staging_failed", "skill_unit_user_only", "skill_resource_unavailable", "skill_resource_binary", "data_lineage_required", "skills_required", "skill_unavailable", "skill_review_required", "skill_dependency_unavailable", "skill_dependency_outside_scope", "skill_unit_unavailable", "skill_runtime_unavailable", "skill_execution_unsupported", "computer_continuation_unavailable", "computer_needs_you", "computer_yielded", "bot_archived", "bot_unavailable", "delegation_unavailable", "private_context", "context_lost", "parent_unavailable", "material_ambiguity", "owner_start_required", "outside_scope", "authority_revoked", "stale_authority", "expired", "lineage_withdrawn", "selection_pinned", "budget_exhausted", "finite_budget_required", "cost_unknown", "route_unavailable", "capacity_busy", "approval_required", "recipient_approval_required", "merge_authority_required", "production_approval_required", "owner_direction_required", "policy_match_required", "adapter_unproven", "aborted", "tool_unavailable", "result_unavailable", "conversation_run_incomplete", "credential_content_refused", "authentication_required", "output_limit", "context_lost", "conversation_unavailable", "settlement_pending", "approval_reference_required", "stale_action", "already_claimed", "action_denied", "reconciliation_required", "payload_withdrawn", "read_bound_exhausted", "read_operation_unavailable", "recipient_unapproved", "classification_unknown", "recipient_unknown", "disclosure_changed", "disclosure_nonreleasable", "opaque_egress_unavailable", "memory_context_stale", "resource_busy", "stale_lease",
  "harness_adoption_required", "harness_fenced", "harness_billing_unproven", "harness_budget_exhausted",
  "github_issue_not_ready", "github_selection_changed", "github_changed_during_tests", "github_evidence_required",
  "github_pull_changed", "github_issue_already_selected", "github_reconciliation_required", "github_follow_unavailable",
  "harness_input_limit", "harness_permission_blocked", "harness_unavailable",
  // MODEL15-02: honest route status and per-send dispatch outcomes.
  "route_needs_login", "route_checking", "recipient_review_required", "route_store_unavailable", "route_store_invalid", "route_rejected", "route_integration_unavailable", "route_renewal_timeout", "route_choice_refused", "quota_exceeded", "auth_retry_refused",
  "images_unsupported", "images_unavailable", "file_validation_failed", "file_extraction_incomplete", "sanitizer_unavailable", "sanitizer_busy", "sanitizer_cleanup_failed", "effort_unsupported", "effort_unproven", "cost_bound_unknown", "route_control_refused", "dispatch_refused", "usage_invalid", "file_unavailable", "file_integrity_failed", "file_read_required", "artifact_required", "file_work_required"]);
const accessRank = { read: 0, reversible_write: 1, effect: 2 } as const;
const safeCode = (error: unknown): string => (error instanceof AppError || error instanceof PolicyError) && safeCodes.has(error.code) ? error.code : "conversation_unavailable";
/** A failure of the read itself, for example a lost connection. Every other error keeps its own handling. */
const interruptedRead = (error: unknown): boolean => error instanceof AppError ? recoverableReads.has(error.code) :
  !(error instanceof PolicyError) && error instanceof Error && error.name !== "AbortError";
const recoverableReads = new Set(["source_unavailable", "source_unreachable", "source_protocol_error", "source_request_refused", "source_tool_error", "source_tool_failed",
  "source_session_expired", "source_response_too_large", "source_arguments_invalid", "source_arguments_too_large", "public_search_unavailable", "public_query_private", "resource_busy"]);
/** The start of a long result, with its real size. The last kilobyte stays free, so each later call can still say how much it returned. */
function shortRecord(text: string, room: number): string {
  const note = `[Record shortened: ${Buffer.byteLength(text)} bytes were returned.]`;
  if (note.length > room) return "";
  return Buffer.from(text).subarray(0, Math.max(0, room - 1024 - note.length)).toString("utf8").replace(/\uFFFD+$/, "") + note;
}
const clock: HostClock = { now: Date.now, sleep: (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(new AppError("aborted")); return; }
  const abort = () => { clearTimeout(timer); reject(new AppError("aborted")); };
  const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, ms);
  signal?.addEventListener("abort", abort, { once: true });
}) };

function authority(value: ConversationAuthority): ConversationAuthority {
  canonical(value); identity(value.id); identity(value.purposeId); integer(value.policyRevision, 1);
  exact(value, ["id", "purposeId", "policyRevision", "resources", "route", "limits"]);
  exact(value.route, ["provider", "model"]); exact(value.limits, ["modelCalls", "toolCalls", "outputBytes", "activeMs"]);
  if (!Array.isArray(value.resources) || value.resources.length > 64 || new Set(value.resources).size !== value.resources.length) throw new AppError("outside_scope");
  value.resources.forEach(identity);
  if (!["codex", "grok", "claude"].includes(value.route.provider)) throw new AppError("route_unavailable");
  content(value.route.model, 128);
  integer(value.limits.modelCalls, 1, 64); integer(value.limits.toolCalls, 0, 64);
  integer(value.limits.outputBytes, 1, 32768); integer(value.limits.activeMs, 1, 3600000);
  return structuredClone(value);
}

/**
 * Explicit S15 server-side conversation path. S14 message.post/work.start remain unchanged. Trusted
 * owner admission precedes the Schway loop; only policy-approved scoped tools are supplied to it.
 * Receipt/queue/claim/result transitions commit before acknowledgement and never replay a claimed run.
 */
export class ConversationApplication<OwnerActor, WorkContext> {
  readonly clock: HostClock;
  #draining: Promise<void> | null = null;
  #closing = false;
  #pauseWaiters = new Set<() => void>();
  #running = new Map<string, AbortController>();
  #owners = new Map<string, { actor: OwnerActor; commandId: string }>();
  /** Live steer sinks of running requests: the run's Schway steer function once its first send is authorized. */
  #steerSinks = new Map<string, { steer: ((input: HostSteerInput) => HostSteerResult) | null }>();
  /** Process-local owner of each steer that may still need one ordinary follow-up; never rebuilt from storage. */
  #steerActors = new Map<string, OwnerActor>();
  #wake: (() => void) | null = null;
  constructor(readonly store: ConversationStore, readonly options: ConversationOptions<OwnerActor, WorkContext>) {
    if (!options.research && store.db.query("SELECT 1 FROM requests WHERE json_type(record_json,'$.research')='object' LIMIT 1").get()) throw new AppError("data_lineage_required", 503);
    if (options.memory?.dataContract && !options.guardInterpretation) throw new AppError("data_lineage_required", 503);
    if (options.memory?.fileContract && (!store.fileMemory || !options.guardInterpretation)) throw new AppError("file_memory_required", 503);
    if (!options.memory?.fileContract && store.db.query("SELECT 1 FROM requests WHERE json_type(record_json,'$.fileMemory')='text' LIMIT 1").get()) throw new AppError("file_memory_required", 503);
    if (options.skills && !store.skillContract || !options.skills && (store.db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version === 5 || store.db.query("SELECT 1 FROM requests WHERE json_array_length(record_json,'$.skillUses')>0 LIMIT 1").get())) throw new AppError("skills_required", 503);
    this.clock = options.clock ?? clock;
    if (!options.memory && store.db.query("SELECT 1 FROM requests WHERE json_type(record_json,'$.memory')='object' LIMIT 1").get()) throw new AppError("memory_required", 503);
    if (!options.files && store.db.query("SELECT 1 FROM requests WHERE json_type(record_json,'$.fileInputs')='array' LIMIT 1").get()) throw new AppError("files_required", 503);
    // Store lifetime holds the exclusive process lock; another live worker cannot be declared lost.
    this.store.transaction(() => {
      // A steer handed to a lost run may be in its native history; one never handed has no live owner to resubmit it.
      for (const row of this.store.db.query<{ id: string; request_id: string; state: ConversationSteerState }, []>("SELECT id,request_id,state FROM steers WHERE state IN ('queued','sent')").all()) {
        const next = row.state === "sent" ? "uncertain" : "unapplied"; this.store.setSteer(row.id, next);
        this.store.event(this.store.request(row.request_id), "steer", this.clock.now(), `steer_${next}`);
      }
      // A delegated child that never started has no live owner registration and its parent is reconcile-only now.
      for (const row of this.store.db.query<{ id: string }, []>("SELECT id FROM requests WHERE state='queued' AND json_type(record_json,'$.delegation')='object' AND json_type(record_json,'$.computerContinuation') IS NULL").all()) {
        const request = this.store.request(row.id); request.state = "blocked"; request.code = "context_lost"; request.revision++;
        this.store.save(request); this.store.event(request, "stopped", this.clock.now(), request.code);
      }
      for (const row of this.store.db.query<{ id: string }, []>("SELECT id FROM requests WHERE state='running'").all()) {
        const request = this.store.request(row.id); request.state = "reconcile_only"; request.code = "context_lost"; request.revision++;
        this.store.save(request); this.store.event(request, "needs_me", this.clock.now(), request.code);
      }
    });
  }
  /** Ordinary authenticated text starts clear work immediately; duplicate ingress returns its original receipt. */
  submit(actor: OwnerActor, value: unknown): ConversationReceipt { return this.#submit(actor, value, null); }
  /**
   * Protected CONT16-01 ingress. A committed hand-back schedules a fresh attempt of the existing work, with
   * its original authority/affinity and remaining allowance. It creates no owner message, policy admission,
   * interpretation or approval. `bound` commits the per-card job alongside the request. A duplicate may
   * re-register an unclaimed queued request after restart; claimed/terminal attempts are never replayed.
   */
  resumeComputer(actor: OwnerActor, cardId: string, bound?: (receipt: ConversationReceipt) => void): ConversationReceipt {
    identity(cardId); this.options.policy.requireOwner(actor);
    const proof = this.options.screenOutcomes?.resumption?.(cardId);
    if (!proof || proof.cardId !== cardId) throw new AppError("computer_continuation_unavailable", 409);
    const requestId = `cc_${digest(`s16.computer.continuation.v1\n${cardId}`).slice(0, 40)}`;
    const hash = digest(`s16.computer.continuation.command.v1\n${canonical(proof)}`);
    const receipt = this.store.transaction(() => {
      const source = this.store.request(proof.requestId); this.owner(actor, source);
      const originalId = source.computerContinuation?.originalRequestId ?? source.receipt.rootRequestId;
      const original = this.store.request(originalId); this.owner(actor, original);
      if (source.routine || original.routine || source.receipt.conversationId !== proof.conversationId || original.receipt.conversationId !== proof.conversationId || original.owner.generation !== proof.ownerGeneration) throw new AppError("outside_scope");
      if (!source.authority || !original.authority || source.authority.id !== original.authority.id || !original.intent.scope || original.phase !== "work") throw new AppError("outside_scope");
      if ([source.state, original.state].includes("stopped")) throw new AppError("aborted");
      if ([source.state, original.state].includes("reconcile_only")) throw new AppError("reconciliation_required");
      if (["running", "queued"].includes(source.state)) throw new AppError("capacity_busy");
      if (source.state !== "completed" && source.code !== "computer_yielded") throw new AppError("computer_continuation_unavailable");
      this.options.admitConversation?.(proof.conversationId);
      const prior = this.store.db.query<{ payload_hash: string; receipt_json: string }, [string]>("SELECT payload_hash,receipt_json FROM commands WHERE id=?").get(requestId);
      if (prior) {
        if (prior.payload_hash !== hash) throw new AppError("request_id_conflict", 409);
        const receipt = JSON.parse(prior.receipt_json) as ConversationReceipt;
        const request = this.store.request(receipt.rootRequestId); this.owner(actor, request);
        if (request.state === "queued") this.guardComputerContinuation(this.options.policy.open(request.authority!), request);
        bound?.(receipt); this.options.beforeCommit?.(); return receipt;
      }
      if (this.#closing) throw new AppError("conversation_unavailable", 503);
      this.store.capacity();
      const limits = this.computerAllowance(original, requestId);
      const recent = this.store.db.query<{ id: string }, [string]>("SELECT id FROM requests WHERE json_extract(record_json,'$.computerContinuation.originalRequestId')=? ORDER BY rowid DESC LIMIT 62").all(originalId).map(row => row.id);
      const history = [...new Set([originalId, ...recent.reverse()])].filter(id => id !== source.receipt.rootRequestId).concat(source.receipt.rootRequestId);
      const command = { ...structuredClone(original.command), requestId, continuation: null };
      const receipt: ConversationReceipt = { contract: "s15-conversation-receipt/v1", requestId, rootRequestId: requestId, conversationId: proof.conversationId, receivedAt: this.clock.now() };
      const request: ConversationRequest = { receipt, command, interpretationRequest: command, owner: { ...original.owner }, revision: 1, intent: structuredClone(original.intent), state: "queued", code: null,
        authority: { ...structuredClone(original.authority), limits }, phase: "work", interpretation: null, interpretationCalls: 0, modelCalls: 0, toolCalls: 0, result: null, usage: null, actions: [], decision: null,
        computerContinuation: { contract: "s16-computer-continuation/v1", cardId, sourceRequestId: source.receipt.rootRequestId, originalRequestId: originalId, vmId: proof.vmId, generation: proof.generation, evidenceRequests: history } };
      if (this.options.harness) {
        if (!original.research?.desktop || !this.options.harness.assistant || !this.options.research) throw new AppError("computer_continuation_unavailable");
        request.research = structuredClone(original.research);
      }
      if (original.delegation) request.delegation = structuredClone(original.delegation);
      if (command.contract === "s16-conversation/v2") {
        if (!this.options.files) throw new AppError("files_required");
        request.fileInputs = this.options.files.accept(actor, command); request.artifacts = [];
        if (original.fileMemory) request.fileMemory = original.fileMemory;
      }
      this.guardComputerContinuation(this.options.policy.open(request.authority!), request);
      if (this.options.harness) this.store.requireHarnessContract();
      this.store.db.query("INSERT INTO requests VALUES (?,?,?,?)").run(requestId, proof.conversationId, request.state, canonical(request));
      this.store.db.query("INSERT INTO commands VALUES (?,?,?,?,?)").run(requestId, hash, requestId, canonical(receipt), canonical(command));
      this.store.event(request, "received", this.clock.now(), "computer_continuation");
      request.contextSequence = this.store.db.query<{ sequence: number }, []>("SELECT last_insert_rowid() AS sequence").get()!.sequence;
      this.store.save(request); this.store.event(request, "admitted", this.clock.now(), "computer_continuation");
      bound?.(receipt); this.options.beforeCommit?.(); return receipt;
    });
    if (this.store.request(receipt.rootRequestId).state === "queued") this.#owners.set(receipt.rootRequestId, { actor, commandId: receipt.requestId });
    this.#wakeDrain(); return receipt;
  }
  /** Protected tool ingress: persist exact current imported-data dependencies before releasing any of their bytes. */
  recordSkillUse(requestId: string, use: import("../../s16/skills/types").SkillUse): void {
    identity(requestId); canonical(use); exact(use, ["skillId", "pin", "unitId", "resource"]); identity(use.skillId);
    if (typeof use.pin !== "string" || !/^[a-f0-9]{64}$/.test(use.pin)) throw new AppError("invalid_data");
    if (use.unitId !== null) identity(use.unitId); exact(use.resource, ["id", "revision", "generation"]); identity(use.resource.id); integer(use.resource.revision, 1); integer(use.resource.generation, 1);
    if (!this.options.skills) throw new AppError("skills_required", 503);
    this.store.transaction(() => {
      const current = this.store.request(requestId);
      if (current.state !== "running" || current.phase !== "work" || !current.authority) throw new AppError("outside_scope");
      const work = this.options.policy.open(current.authority); this.options.policy.guard(work, "tool");
      const pins = current.skillUses ?? []; if (!pins.some(pin => canonical(pin) === canonical(use))) pins.push(structuredClone(use));
      if (pins.length > 64) throw new AppError("output_limit"); current.skillUses = pins;
      this.options.skills!.guard(work, current); this.store.requireSkillContract(); this.store.save(current); this.store.event(current, "progress", this.clock.now(), "skill_used"); this.options.beforeCommit?.();
    });
  }
  /** Remaining caller ceilings of the original logical task, including all earlier continuation attempts. */
  private computerAllowance(original: ConversationRequest, requestId: string): ConversationAuthority["limits"] {
    if (!original.authority) throw new AppError("outside_scope");
    const used = this.store.db.query<{ models: number; tools: number }, [string, string, string]>("SELECT coalesce(sum(json_extract(record_json,'$.modelCalls')),0) AS models,coalesce(sum(json_extract(record_json,'$.toolCalls')),0) AS tools FROM requests WHERE id<>? AND (id=? OR json_extract(record_json,'$.computerContinuation.originalRequestId')=?)").get(requestId, original.receipt.rootRequestId, original.receipt.rootRequestId)!;
    integer(used.models); integer(used.tools);
    const limits = { ...original.authority.limits, modelCalls: original.authority.limits.modelCalls - used.models, toolCalls: original.authority.limits.toolCalls - used.tools };
    if (limits.modelCalls < 1 || original.intent.kind !== "answer" && limits.toolCalls < 1) throw new AppError("budget_exhausted");
    return limits;
  }
  /** The continuation's original grant and every earlier context remain current throughout execution. */
  private guardComputerContinuation(work: WorkContext, request: ConversationRequest): void {
    const pin = request.computerContinuation; if (!pin) return;
    const proof = this.options.screenOutcomes?.resumption?.(pin.cardId);
    const original = this.store.request(pin.originalRequestId), source = this.store.request(pin.sourceRequestId);
    if (!proof || proof.requestId !== pin.sourceRequestId || proof.conversationId !== request.receipt.conversationId || proof.vmId !== pin.vmId || proof.generation !== pin.generation || proof.ownerGeneration !== request.owner.generation) throw new AppError("computer_continuation_unavailable");
    if (original.routine || source.routine || original.owner.generation !== request.owner.generation || original.authority?.id !== request.authority?.id || original.receipt.conversationId !== request.receipt.conversationId) throw new AppError("outside_scope");
    if ([original.state, source.state].includes("stopped")) throw new AppError("aborted");
    if ([original.state, source.state].includes("reconcile_only")) throw new AppError("reconciliation_required");
    if (original.delegation && this.store.request(original.delegation.parentRequestId).state !== "running") throw new AppError("parent_unavailable");
    if (canonical(original.intent.scope) !== canonical(request.intent.scope)) throw new AppError("outside_scope");
    this.options.admitConversation?.(request.receipt.conversationId); this.options.policy.guard(work, "model");
    for (const id of pin.evidenceRequests) {
      const prior = this.store.request(id);
      if (prior.owner.generation !== request.owner.generation || prior.authority?.id !== request.authority?.id) throw new AppError("outside_scope");
      if (prior.skillUses?.length) { if (!this.options.skills) throw new AppError("skills_required", 503); this.options.skills.guard(work, prior); }
      if (prior.memory) { if (!this.options.memory) throw new AppError("memory_context_stale"); this.options.memory.guard(work, id); }
      if (prior.fileInputs) { if (!this.options.files) throw new AppError("file_unavailable"); this.options.files.guard(work, prior); }
      const unknown = this.store.db.query<{ tool: string }, [string]>("SELECT tool FROM tool_calls WHERE request_id=? AND state IN ('claimed','unknown')").all(id);
      if (unknown.length) throw new AppError("reconciliation_required");
    }
  }
  /**
   * Protected routine occurrence ingress (`s16-routine-run/v1`). Only the routine service calls this, with the
   * owner-confirmed pin of one occurrence. The pin narrows interpretation to its purpose, resources and access
   * ceiling and is part of the request identity: the same request ID with another pin or as an ordinary
   * message is a conflict. The text never decides a held action and cannot continue a clarification.
   */
  submitRoutine(actor: OwnerActor, value: unknown, pin: ConversationRoutinePin): ConversationReceipt {
    canonical(pin); exact(pin, ["contract", "routineId", "occurrenceId", "purposeId", "resourceIds", "access", "quiet"]);
    if (pin.contract !== "s16-routine-run/v1" || !Array.isArray(pin.resourceIds) || !pin.resourceIds.length || pin.resourceIds.length > 64 || new Set(pin.resourceIds).size !== pin.resourceIds.length || !["read", "reversible_write", "effect"].includes(pin.access) || typeof pin.quiet !== "boolean") throw new AppError("invalid_data");
    [pin.routineId, pin.occurrenceId, pin.purposeId, ...pin.resourceIds].forEach(identity);
    if (!value || typeof value !== "object" || (value as { continuation?: unknown }).continuation !== null) throw new AppError("invalid_data");
    return this.#submit(actor, value, structuredClone(pin));
  }
  /**
   * DELEG16-01 protected assignment ingress. Only the trusted delegation tool calls this, while the parent request is
   * running. In one transaction it charges the child's finite slice to the parent's own model/tool counters (never
   * refunded), checks the per-request and concurrent bounds and records the queued child with its immutable pin. The
   * child inherits the parent's frozen purpose, resources and access, never more. `bind` records the child
   * conversation's Bot before the child exists. Children are numbered per parent, so a repeated call never doubles.
   */
  submitDelegation(actor: OwnerActor, input: { parentRequestId: string; kind: ConversationDelegationPin["kind"]; botId: string; fromBotId: string; task: string; selection?: import("../policy").Selection; sourceId: string | null; bind(conversationId: string): void }, bounds: { perRequest: number; concurrent: number }): ConversationReceipt {
    this.options.policy.requireOwner(actor); identity(input.parentRequestId); identity(input.botId); identity(input.fromBotId); content(input.task, 16384);
    if (input.sourceId !== null) identity(input.sourceId);
    if (!(this.options.harness ? ["peer", "temporary", "harness"] : ["peer", "temporary"]).includes(input.kind)) throw new AppError("invalid_data");
    const receipt = this.store.transaction(() => {
      const parent = this.store.request(input.parentRequestId); this.owner(actor, parent);
      if (this.isWorkPaused(parent)) throw new AppError("work_paused", 409);
      if (this.#closing) throw new AppError("conversation_unavailable", 503);
      if (parent.state !== "running" || parent.phase !== "work" || !parent.authority || !parent.intent.scope || parent.delegation || parent.code) throw new AppError("delegation_unavailable", 409);
      const children = this.store.db.query<{ state: string }, [string]>("SELECT state FROM requests WHERE json_extract(record_json,'$.delegation.parentRequestId')=?").all(parent.receipt.rootRequestId);
      if (children.length >= bounds.perRequest) throw new AppError("budget_exhausted", 409);
      if (children.filter(child => child.state === "queued" || child.state === "running").length >= bounds.concurrent) throw new AppError("capacity_busy", 409);
      // No computer session can be free for a child while ordinary work (waiting parents included) holds them all.
      if (this.#delegationCapacity() === 0) throw new AppError("capacity_busy", 409);
      const limits = parent.authority.limits, slice = { modelCalls: Math.max(2, Math.floor(limits.modelCalls / 3)), toolCalls: Math.max(1, Math.floor(limits.toolCalls / 3)) };
      // Shared finite budget: the parent keeps at least one model call to report; the slice is never refunded.
      if (parent.modelCalls + slice.modelCalls >= limits.modelCalls || parent.toolCalls + slice.toolCalls > limits.toolCalls) throw new AppError("budget_exhausted", 409);
      this.store.capacity();
      const ordinal = children.length + 1, key = digest(`s16.delegation.child.v1\n${parent.receipt.rootRequestId}\n${ordinal}`);
      const childId = `dl_${key.slice(0, 40)}`, conversationId = `dc_${key.slice(0, 40)}`;
      input.bind(conversationId);
      this.options.admitConversation?.(conversationId);
      parent.modelCalls += slice.modelCalls; parent.toolCalls += slice.toolCalls; parent.revision++; this.store.save(parent);
      const scope = this.options.harness ? { ...parent.intent.scope, access: "read" as const } : parent.intent.scope, command: ConversationCommand = { contract: "s15-conversation/v1", requestId: childId, conversationId, text: input.task, continuation: null };
      const pin: ConversationDelegationPin = { contract: "s16-delegation-run/v1", parentRequestId: parent.receipt.rootRequestId, parentConversationId: parent.receipt.conversationId, ordinal, kind: input.kind, botId: input.botId, fromBotId: input.fromBotId, purposeId: scope.purposeId, resourceIds: [...scope.resourceIds], access: scope.access, limits: slice, ...(input.kind !== "peer" && input.selection ? { selection: structuredClone(input.selection) } : {}), sourceId: input.sourceId };
      const intent: ConversationIntent = { kind: scope.access === "read" ? "inspect" : "execute", subject: null, instruction: input.task, scope: { purposeId: scope.purposeId, resourceIds: [...scope.resourceIds], access: scope.access } };
      const receipt: ConversationReceipt = { contract: "s15-conversation-receipt/v1", requestId: childId, rootRequestId: childId, conversationId, receivedAt: this.clock.now() };
      const request: ConversationRequest = { receipt, command, interpretationRequest: command, owner: { ...parent.owner }, revision: 1, intent, state: "queued", code: null, authority: null, phase: "work", interpretation: null, interpretationCalls: 0, modelCalls: 0, toolCalls: 0, result: null, usage: null, actions: [], decision: null, delegation: pin };
      if (this.options.harness) this.store.requireHarnessContract();
      this.store.db.query("INSERT INTO requests VALUES (?,?,?,?)").run(childId, conversationId, request.state, canonical(request));
      this.store.db.query("INSERT INTO commands VALUES (?,?,?,?,?)").run(childId, digest(`s16.delegation.command.v1\n${canonical({ command, pin })}`), childId, canonical(receipt), canonical(command));
      this.store.event(request, "received", this.clock.now());
      this.store.event(request, "admitted", this.clock.now());
      this.options.beforeCommit?.();
      return receipt;
    });
    this.#owners.set(receipt.rootRequestId, { actor, commandId: receipt.requestId });
    this.#wakeDrain();
    return receipt;
  }
  /** Children that may run now: the pool, bounded by computer sessions that no running ordinary request may hold. */
  #delegationCapacity(): number {
    const pool = Math.max(1, Math.min(this.options.maxDelegatedRuns ?? 3, 8));
    // Codex children never acquire another guest lease. The workspace receipt permits
    // two providers including the parent, so run sibling assignments in order.
    if (this.options.harness?.workspaceReady?.()) return this.options.harness.helperSlot?.() === false ? 0 : 1;
    if (!this.options.delegationSessions) return pool;
    const sessions = this.options.delegationSessions(), ordinary = this.store.db.query<{ n: number }, []>("SELECT count(*) AS n FROM requests WHERE state='running' AND json_type(record_json,'$.delegation') IS NULL").get()!.n;
    return Math.max(0, Math.min(pool, (Number.isSafeInteger(sessions) ? sessions : 0) - ordinary));
  }
  /** `decision` comes only from the exact one-press decision command (`decide`); typed text never decides. */
  #submit(actor: OwnerActor, value: unknown, pin: ConversationRoutinePin | null, decision: OwnerDecisionInput | null = null): ConversationReceipt {
    this.options.policy.requireOwner(actor); command(value);
    const input = structuredClone(value), hash = pin ? digest(`s16.routine.command.v1\n${canonical({ input, pin })}`) : digest(`s15.chat.command.v1\n${canonical(input)}`);
    const receipt = this.store.transaction(() => {
      const owner = this.options.policy.requireOwner(actor);
      const prior = this.store.db.query<{ payload_hash: string; receipt_json: string; root_id: string }, [string]>("SELECT payload_hash,receipt_json,root_id FROM commands WHERE id=?").get(input.requestId);
      if (prior) {
        this.owner(actor, this.store.request(prior.root_id));
        if (prior.payload_hash !== hash) throw new AppError("request_id_conflict", 409);
        return JSON.parse(prior.receipt_json) as ConversationReceipt;
      }
      if (this.#closing) throw new AppError("conversation_unavailable", 503);
      // BOT16-01: an archived Bot's conversation accepts nothing new (messages, clarifications, routine runs).
      this.options.admitConversation?.(input.conversationId);
      const group = this.options.groups?.get(input.conversationId);
      if (("choice" in input && input.choice) && (!this.options.harness || group || decision || !this.options.harness.selectable)) {
        throw new AppError("outside_scope", 409);
      }
      if (("web" in input || input.contract === "s16-conversation/v2" && input.choice) && !this.options.harness?.assistant)
        throw new AppError("outside_scope", 409);
      const responder = group && this.options.groups!.responder(group, input.text);
      if (group) {
        if (group.generation !== owner.generation || decision || pin || input.continuation)
          throw new AppError("outside_scope", 409);
        if (responder) this.options.groups!.member(group, responder);
        if (input.contract === "s16-conversation/v2") this.options.groups!.checkFiles(actor, group, responder ?? group.lead, input.files.map(file => file.id));
      }
      this.store.capacity();
      let intent = groundConversationIntent(input.text, { fileOutput: input.contract === "s16-conversation/v2" ||
        !!this.options.research?.report(input.text) });
      let request: ConversationRequest;
      const receipt: ConversationReceipt = { contract: "s15-conversation-receipt/v1", requestId: input.requestId, rootRequestId: input.continuation?.requestId ?? input.requestId, conversationId: input.conversationId, receivedAt: this.clock.now() };
      if (input.continuation) {
        request = this.store.request(input.continuation.requestId); this.owner(actor, request);
        if (request.receipt.conversationId !== input.conversationId || request.revision !== input.continuation.revision || request.state !== "held" || request.code !== "material_ambiguity" || request.phase !== "interpretation") throw new AppError("stale_revision", 409);
        if ((request.clarifications ?? 0) >= 4) throw new AppError("budget_exhausted", 409);
        request.clarifications = (request.clarifications ?? 0) + 1;
        intent = this.clarification(request.command, input, intent);
      } else {
        request = { receipt, command: input, interpretationRequest: input, owner, revision: 0, intent, state: "held", code: null, authority: null, phase: "interpretation", interpretation: null, interpretationCalls: 0, modelCalls: 0, toolCalls: 0, result: null, usage: null, actions: [], decision: null };
        if (group) request.group = { revision: group.revision, botId: responder ?? group.lead, dependencies: [] };
        if (pin) request.routine = pin;
        if (!group && !pin && !decision && this.options.coding && (input.contract === "s15-conversation/v1" || input.contract === "s16-selected-chat/v1" && !input.web)) {
          // Only the immediately preceding accepted choice in this owner's room can resolve "that issue".
          const last = this.store.db.query<{ id: string }, [string]>("SELECT id FROM requests WHERE conversation_id=? ORDER BY rowid DESC LIMIT 1").get(input.conversationId);
          const previous = last ? this.store.request(last.id) : null;
          const choice = previous?.state === "accepted" && previous.owner.generation === owner.generation &&
            previous.githubTarget?.mode === "select" ? previous.githubTarget : undefined;
          const target = this.options.coding.target(input.text, choice);
          if (target) request.githubTarget = target;
        }
        if (input.contract === "s16-conversation/v2") {
          if (!this.options.files) throw new AppError("upload_unavailable", 503);
          this.store.requireFileContract();
          request.fileInputs = this.options.files.accept(actor, input);
          if (request.fileInputs.some(file => file.contract === "s16-file-receipt/v2")) this.store.requireFileContract(3); request.artifacts = [];
          if (this.options.memory?.fileContract) { this.store.requireFileContract(4); request.fileMemory = this.options.memory.fileContract; }
          if (input.text === "") intent = { kind: "accept", subject: null, instruction: "" };
        }
        if (this.options.harness) this.store.requireHarnessContract();
        this.store.db.query("INSERT INTO requests VALUES (?,?,?,?)").run(input.requestId, input.conversationId, request.state, canonical(request));
      }
      // "Keep it short" and "choose a title" are ordinary requests for an answer.
      // Never convert a task selection, file receipt or a proposed action into a grant.
      if (this.options.harness?.assistant && intent.kind === "accept" && !intent.subject &&
          !request.githubTarget && !request.routine && !decision && !request.fileInputs &&
          !this.options.research?.connected?.(input.text) && !this.options.research?.report(input.text) &&
          !/(?:\b(?:issue|task|accept)\b|#\d|ยอมรับ|งานที่)/iu.test(input.text))
        intent = { kind: "answer", subject: null, instruction: input.text };
      request.intent = intent; request.interpretationRequest = input; request.revision++;
      // S16-D08 (ADR 0084): typed text never decides a held action, not even "approve" or "อนุมัติ" from the owner;
      // only the one-press exact decision command does. Any other text is an ordinary message.
      if (group && !responder) { request.state = "held"; request.code = "material_ambiguity"; }
      else if (decision && !pin && input.continuation === null && !request.fileInputs) {
        try { applyOwnerDecision(this, actor, request, decision); }
        catch (error) { request.state = "held"; request.code = safeCode(error); }
      }
      else if (intent.kind === "ambiguous" && !intent.hold && new Set([...input.text.matchAll(/(?:issue\s*|#)(\d+)/gi)].map(match => match[1])).size > 1) { request.state = "held"; request.code = "material_ambiguity"; }
      else if (intent.kind === "accept") { request.state = "accepted"; request.code = null; }
      else {
        // Inference-only authority exists before interpretation; no tool/retrieval path is open yet.
        // A clarification inherits the original choice. The reply cannot reset the model before interpretation.
        const selectionInput = input.continuation && "choice" in request.command && request.command.choice ?
          { ...input, contract: "s16-selected-chat/v1" as const, choice: request.command.choice, continuation: null } : input;
        const decision = this.options.policy.prepareInterpretation(actor, selectionInput, !!request.routine);
        this.owner(actor, request);
        if (decision.state === "admitted") {
          // A routine never carries messages to another provider. See `interpretationContext`.
          if (!request.routine) this.#checkRecipient(input, decision.authority.route.provider, !!group);
          if (!decision.purposes.length || decision.purposes.length > 64) throw new AppError("outside_scope");
          if (decision.resources.length > 64) throw new AppError("outside_scope");
          decision.purposes.forEach(identity); decision.resources.forEach(identity);
          request.interpretationAttempt = (request.interpretationAttempt ?? (request.interpretation ? 1 : 0)) + 1;
          request.interpretation = { authority: authority(decision.authority), purposes: [...decision.purposes], resources: [...decision.resources] }; request.state = "queued"; request.code = null;
        }
        else { request.state = decision.state; request.code = safeCodes.has(decision.code) ? decision.code : "policy_match_required"; }
      }
      this.store.save(request);
      this.store.db.query("INSERT INTO commands VALUES (?,?,?,?,?)").run(input.requestId, hash, receipt.rootRequestId, canonical(receipt), canonical(input));
      this.store.event(request, "received", this.clock.now());
      request.contextSequence = this.store.db.query<{ sequence: number }, []>("SELECT last_insert_rowid() AS sequence").get()!.sequence;
      this.store.save(request);
      this.store.event(request, request.decision ? "decision" : request.state === "queued" ? "admitted" : "needs_me", this.clock.now(), request.code);
      this.options.beforeCommit?.();
      return receipt;
    });
    // Process-local actor registration is never reconstructed from a serialized owner identity.
    if (this.store.request(receipt.rootRequestId).state === "queued") this.#owners.set(receipt.rootRequestId, { actor, commandId: this.store.request(receipt.rootRequestId).interpretationRequest.requestId });
    return receipt;
  }
  /**
   * CLAUDE16-03 (ADR 0150): a message sends the earlier messages of its conversation with it. When they go to another
   * provider than before, the owner confirms that first. The refusal rolls the whole command back, so nothing is stored
   * or sent. In a group each Bot has its own provider, so only the first use of a provider there asks.
   */
  #checkRecipient(input: ConversationCommand, provider: string, group: boolean): void {
    const providers = ["codex", "claude"];
    if (input.reviewed === provider || !providers.includes(provider)) return;
    const used = "coalesce(json_extract(record_json,'$.authority.route.provider'),json_extract(record_json,'$.interpretation.authority.route.provider'))";
    const messages = "conversation_id=? AND json_type(record_json,'$.routine') IS NULL AND json_type(record_json,'$.delegation') IS NULL";
    const last = this.store.db.query<{ provider: string }, [string]>(`SELECT ${used} AS provider FROM requests WHERE ${messages} AND ${used} IS NOT NULL ORDER BY rowid DESC LIMIT 1`).get(input.conversationId);
    if (!last || last.provider === provider || !providers.includes(last.provider)) return;
    if (group && this.store.db.query(`SELECT 1 FROM requests WHERE ${messages} AND ${used}=? LIMIT 1`).get(input.conversationId, provider)) return;
    // The code names the company, because in a group only the service knows which Bot would answer.
    throw new AppError(provider === "claude" ? "anthropic_review_required" : "openai_review_required", 409);
  }
  /**
   * `s16-conversation-steer/v1` (CHAT16-02): authenticated owner text that steers one unfinished request of this
   * conversation. It is owner input inside that request's frozen scope: tools, resources and access stay as admitted,
   * and it never decides a held action. While the request runs, the text is handed to its live Schway run
   * (`schway.host.steering/v1`), which applies it at the next tool boundary. Whatever that run reports unapplied becomes
   * exactly one ordinary follow-up message; a steer the run may have recorded stays `uncertain` and is never resent. A
   * request that is no longer running (held, settled, stopped) receives the text at once as one ordinary follow-up,
   * except a stopped request, whose steers are only recorded. A repeated request ID returns the same steer's state.
   */
  steer(actor: OwnerActor, value: unknown): ConversationSteerReceipt {
    this.options.policy.requireOwner(actor); canonical(value);
    exact(value, ["contract", "requestId", "conversationId", "target", "text"]);
    const input = structuredClone(value) as unknown as ConversationSteerCommand;
    if (input.contract !== "s16-conversation-steer/v1") throw new AppError("invalid_contract");
    identity(input.requestId); identity(input.conversationId); identity(input.target); content(input.text);
    const hash = digest(`s16.chat.steer.v1\n${canonical(input)}`);
    const live = this.store.transaction(() => {
      const prior = this.store.db.query<{ payload_hash: string; root_id: string }, [string]>("SELECT payload_hash,root_id FROM commands WHERE id=?").get(input.requestId);
      if (prior) { this.owner(actor, this.store.request(prior.root_id)); if (prior.payload_hash !== hash) throw new AppError("request_id_conflict", 409); return null; }
      if (this.#closing) throw new AppError("conversation_unavailable", 503);
      this.store.capacity();
      const target = this.store.request(input.target); this.owner(actor, target);
      if (this.isWorkPaused(target)) throw new AppError("work_paused", 409);
      if (target.receipt.conversationId !== input.conversationId || target.receipt.rootRequestId !== input.target) throw new AppError("outside_scope", 403);
      const receipt: ConversationReceipt = { contract: "s15-conversation-receipt/v1", requestId: input.requestId, rootRequestId: input.target, conversationId: input.conversationId, receivedAt: this.clock.now() };
      this.store.db.query("INSERT INTO commands VALUES (?,?,?,?,?)").run(input.requestId, hash, input.target, canonical(receipt), canonical(input));
      this.store.db.query("INSERT INTO steers VALUES (?,?,?,NULL,?)").run(input.requestId, input.target, "queued", receipt.receivedAt);
      this.store.event(target, "steer", receipt.receivedAt, "steer_queued");
      this.options.beforeCommit?.();
      // Only a request this process will still run can take the steer; its work phase opens the live sink.
      return target.phase !== "decision" && (this.#steerSinks.has(input.target) || target.state === "queued" && this.#owners.has(input.target));
    });
    if (live !== null) {
      this.#steerActors.set(input.requestId, actor);
      if (!live) this.#followUp(input.requestId);
      else this.#deliverSteers(input.target);
    }
    return this.steerReceipt(actor, input.requestId);
  }
  /** Current owner-checked disposition of one steer command. */
  steerReceipt(actor: OwnerActor, steerId: string): ConversationSteerReceipt {
    this.options.policy.requireOwner(actor); identity(steerId);
    const row = this.store.db.query<{ request_id: string }, [string]>("SELECT request_id FROM steers WHERE id=?").get(steerId);
    if (!row) throw new AppError("not_found", 404);
    const target = this.store.request(row.request_id); this.owner(actor, target);
    const steer = this.store.steers(row.request_id).find(item => item.id === steerId)!;
    return { contract: "s16-conversation-steer-receipt/v1", requestId: steerId, conversationId: target.receipt.conversationId, target: row.request_id, state: steer.state, followUp: steer.followUp };
  }
  /** Hands every still-queued steer of a live run to it, in acceptance order. */
  #deliverSteers(requestId: string): void {
    if (this.isWorkPaused(this.store.request(requestId))) return;
    for (const row of this.store.steers(requestId)) {
      const sink = this.#steerSinks.get(requestId);
      if (!sink?.steer) return;
      if (row.state !== "queued") continue;
      let result: HostSteerResult;
      try { result = sink.steer({ id: row.id, text: row.text }); } catch { result = { kind: "rejected", id: row.id, reason: "limit" }; }
      if (result.kind === "queued" || result.kind === "applied") this.#setSteer(row.id, result.kind === "queued" ? "sent" : "applied");
      else if (result.kind === "rejected" && result.reason === "uncertain") this.#setSteer(row.id, "uncertain");
      else this.#followUp(row.id);
    }
  }
  #setSteer(steerId: string, state: ConversationSteerState, followUp: string | null = null): void {
    this.store.transaction(() => {
      const row = this.store.db.query<{ request_id: string; state: ConversationSteerState }, [string]>("SELECT request_id,state FROM steers WHERE id=?").get(steerId);
      if (!row || row.state === state || ["applied", "resubmitted", "unapplied", "uncertain"].includes(row.state)) return;
      this.store.setSteer(steerId, state, followUp);
      this.store.event(this.store.request(row.request_id), "steer", this.clock.now(), `steer_${state}`);
    });
    if (state !== "queued" && state !== "sent") this.#steerActors.delete(steerId);
  }
  /** Resends one never-applied steer as exactly one ordinary message, or records it unapplied without a live owner. */
  #followUp(steerId: string): void {
    const actor = this.#steerActors.get(steerId);
    const row = this.store.db.query<{ request_id: string; state: ConversationSteerState }, [string]>("SELECT request_id,state FROM steers WHERE id=?").get(steerId);
    if (!row || (row.state !== "queued" && row.state !== "sent")) return;
    if (!actor || this.isWorkPaused(this.store.request(row.request_id)) || this.store.request(row.request_id).state === "stopped" || this.#closing) { this.#setSteer(steerId, "unapplied"); return; }
    const followUp = `${steerId.slice(0, 100)}_f${digest(`s16.chat.steer.follow-up.v1\n${steerId}`).slice(0, 16)}`;
    try {
      this.store.transaction(() => {
        const steer = this.store.steers(row.request_id).find(item => item.id === steerId)!, target = this.store.request(row.request_id);
        // Keep the owner's model preference, but never repeat a file grant or a public search.
        const choice = "choice" in target.command ? target.command.choice : undefined;
        this.#submit(actor, { ...(choice ? { contract: "s16-selected-chat/v1", choice } : { contract: "s15-conversation/v1" }),
          requestId: followUp, conversationId: target.receipt.conversationId, text: steer.text, continuation: null }, null);
        this.store.setSteer(steerId, "resubmitted", followUp);
        this.store.event(target, "steer", this.clock.now(), "steer_resubmitted");
      });
      this.#steerActors.delete(steerId);
      this.#wakeDrain();
    } catch { this.#setSteer(steerId, "unapplied"); }
  }
  /** Settles a finished run's steers from its exact Schway report; anything handed without a report is uncertain. */
  #closeSteers(requestId: string, report: HostSteeringReport | null | undefined): void {
    this.#steerSinks.delete(requestId);
    const applied = new Set(report?.applied.map(item => item.id) ?? []), unapplied = new Set(report?.unapplied.map(item => item.id) ?? []);
    for (const row of this.store.steers(requestId)) {
      if (row.state === "queued") this.#followUp(row.id);
      else if (row.state !== "sent") continue;
      else if (applied.has(row.id)) this.#setSteer(row.id, "applied");
      else if (unapplied.has(row.id)) this.#followUp(row.id);
      else this.#setSteer(row.id, "uncertain");
    }
  }
  /**
   * Typed exact owner decision from an authenticated slip form (`s15-conversation-decision/v1`). The posted
   * revision and hash must equal both the revision last presented to this owner in this conversation and the
   * current pending, approvable POLICY slip; a changed, expired or settled action refuses with `stale_action`.
   * It then records one ordinary explicit decision command through the same ingress writer and dedupe path as
   * a typed `approve <id>`, so a replayed request ID returns the original receipt and never decides twice.
   */
  decide(actor: OwnerActor, value: unknown): ConversationReceipt {
    this.options.policy.requireOwner(actor); canonical(value);
    exact(value, ["contract", "requestId", "conversationId", "action", "decision"]);
    const input = value as unknown as ConversationDecisionCommand;
    if (input.contract !== "s15-conversation-decision/v1" || (input.decision !== "approve" && input.decision !== "deny")) throw new AppError("invalid_contract");
    identity(input.requestId); identity(input.conversationId); exact(input.action, ["id", "revision", "actionHash"]); identity(input.action.id); integer(input.action.revision, 1);
    if (typeof input.action.actionHash !== "string" || !/^[a-f0-9]{64}$/.test(input.action.actionHash)) throw new AppError("invalid_body");
    const text = `${input.decision} ${input.action.id}`;
    const fingerprint = digest(`s15.chat.decision.v1\n${canonical(input)}`);
    return this.store.transaction(() => {
      const prior = this.store.db.query<{ root_id: string }, [string]>("SELECT root_id FROM commands WHERE id=?").get(input.requestId);
      if (prior) {
        const retained = this.store.request(prior.root_id); this.owner(actor, retained);
        const same = retained.decision?.decision === input.decision && retained.decision.action.id === input.action.id && retained.decision.action.revision === input.action.revision && retained.decision.action.actionHash === input.action.actionHash;
        // Old successful typed decisions retained the exact action but predate the full command hash.
        if (retained.decisionCommandHash ? retained.decisionCommandHash !== fingerprint : !same) throw new AppError("request_id_conflict", 409);
      } else {
        const principal = this.options.policy.requireOwner(actor);
        const presented = this.store.db.query<{ record_json: string }, [string, string, number]>("SELECT record_json FROM presentations WHERE conversation_id=? AND action_id=? AND owner_generation=?").get(input.conversationId, input.action.id, principal.generation);
        const same = (a: ActionRef) => a.id === input.action.id && a.revision === input.action.revision && a.actionHash === input.action.actionHash;
        if (!presented || !same((JSON.parse(presented.record_json) as { action: ActionRef }).action)) throw new AppError("stale_action", 409);
        const current = this.options.policy.actionSlips?.(actor, [input.action]) ?? [];
        // Approval needs an approvable revision; a denial (which only narrows authority) needs only a pending one.
        if (!current.some(slip => same(slip.action) && slip.state === "pending" && (slip.canApprove || input.decision === "deny"))) throw new AppError("stale_action", 409);
      }
      const receipt = this.#submit(actor, { contract: "s15-conversation/v1", requestId: input.requestId, conversationId: input.conversationId, text, continuation: null }, null, { decision: input.decision, actionId: input.action.id });
      const retained = this.store.request(receipt.rootRequestId);
      retained.decisionCommandHash = fingerprint; this.store.save(retained);
      return receipt;
    });
  }
  private owner(actor: OwnerActor, request: ConversationRequest): void {
    const current = this.options.policy.requireOwner(actor);
    if (current.id !== request.owner.id || current.generation !== request.owner.generation) throw new AppError("authentication_required", 401);
  }
  /** Current owner/generation guard for bounded conversation metadata admission. This does not
   * publish content: result/evidence consumers must still use the guarded view/publish surfaces. */
  requireConversationOwner(actor: OwnerActor, conversationId: string): void {
    this.options.policy.requireOwner(actor); identity(conversationId);
    const rows = this.store.db.query<{ id: string }, [string]>("SELECT id FROM requests WHERE conversation_id=? ORDER BY rowid DESC LIMIT 32").all(conversationId);
    for (const row of rows) this.owner(actor, this.store.request(row.id));
  }
  private clarification(original: ConversationCommand, next: ConversationCommand, intent: ConversationIntent): ConversationIntent {
    // This slice resolves a selected issue only. Other material changes use a distinct clear request.
    const candidates = [...original.text.matchAll(/(?:issue\s*|#)(\d+)/gi)].map(match => `issue:${match[1]}`);
    const selected = [...next.text.matchAll(/(?:issue\s*|#)(\d+)/gi)].map(match => `issue:${match[1]}`);
    if (selected.length !== 1 || !candidates.includes(selected[0]!) || !/^(?:please\s+)?(?:implement|fix|start|ทำ|แก้|เริ่ม)/iu.test(original.text.trim()) || !["execute", "accept", "ambiguous"].includes(intent.kind)) throw new AppError("outside_scope", 403);
    if (!/^(?:(?:implement|fix|start|select|choose|เลือก|ทำ|แก้|เริ่ม)\s*)?(?:issue\s*)?#?\d+[.!\s]*$/iu.test(next.text.trim())) throw new AppError("outside_scope", 403);
    return { kind: "execute", subject: selected[0]!, instruction: `${original.text}\nOwner selected only ${selected[0]}.` };
  }
  /** Recover exact committed ingress metadata under its original owner; a clarification names its root work. */
  receipt(actor: OwnerActor, commandId: string): ConversationReceipt {
    this.options.policy.requireOwner(actor); identity(commandId);
    const command = this.store.db.query<{ receipt_json: string; root_id: string }, [string]>("SELECT receipt_json,root_id FROM commands WHERE id=?").get(commandId);
    if (!command) throw new AppError("not_found", 404);
    this.owner(actor, this.store.request(command.root_id));
    return JSON.parse(command.receipt_json) as ConversationReceipt;
  }
  /**
   * Protected current content read without action presentation, receipt refresh or journal writes.
   * Expected current withdrawal returns null; corrupt/missing continuity and authentication still throw.
   * Callers must allowlist ordinary content fields rather than export this protected request object.
   */
  readContent(actor: OwnerActor, requestId: string): ConversationRequest | null {
    const request = this.store.request(requestId); this.owner(actor, request); canonical(request);
    if (request.receipt?.contract !== 's15-conversation-receipt/v1' || request.receipt.rootRequestId !== requestId ||
      typeof request.command?.text !== 'string' || request.result !== null && typeof request.result !== 'string' ||
      !['queued', 'running', 'held', 'proposed', 'accepted', 'completed', 'reconcile_only', 'stopped', 'blocked'].includes(request.state)) throw new AppError('conversation_content_invalid', 409);
    try {
      if (request.result !== null) this.publication(request);
      if (request.delegation) {
        if (!request.authority) throw new AppError('outside_scope');
        this.options.policy.guard(this.options.policy.open(request.authority), 'publication');
      }
    } catch (error) {
      if ((error instanceof AppError || error instanceof PolicyError) && ['authority_revoked', 'stale_authority', 'expired', 'outside_scope', 'lineage_withdrawn', 'payload_withdrawn', 'private_context', 'memory_context_stale', 'file_unavailable', 'computer_continuation_unavailable', 'bot_archived', 'parent_unavailable', 'disclosure_changed', 'disclosure_nonreleasable', 'recipient_unapproved', 'recipient_unknown', 'classification_unknown', 'policy_required', 'result_unavailable', 'skill_unavailable', 'skill_review_required', 'skill_dependency_unavailable', 'skill_dependency_outside_scope', 'skill_resource_unavailable', 'skill_private_computer_required', 'computer_needs_you', 'vm_fenced'].includes(error.code)) return null;
      throw error;
    }
    return structuredClone(request);
  }
  /** Read-only current request projection; a stale/revoked authority withholds result and evidence bodies. */
  view(actor: OwnerActor, requestId: string): ConversationRequest & { evidence: ReturnType<ConversationStore["evidence"]>; slips: ActionSlip[] } {
    const request = this.store.request(requestId); this.owner(actor, request);
    request.actions = currentActions(this, request);
    const projected = structuredClone(request);
    delete projected.publicTable;
    delete projected.parameters;
    delete projected.harnessTiming;
    let slips: ActionSlip[] = [];
    try {
      if (request.actions.length) this.guardResearchActions(request);
      slips = this.options.policy.actionSlips?.(actor, request.actions) ?? [];
      // A re-prepared action keeps its id in the same protected slot. Follow POLICY's own `replacement`
      // reference so the owner sees (and can decide on) the current revision, never a model-chosen one.
      for (let hop = 0; hop < 8 && request.phase === "work" && request.actions.length < 64; hop++) {
        const known = (ref: ActionRef) => request.actions.some(a => a.id === ref.id && a.revision === ref.revision && a.actionHash === ref.actionHash);
        const missing = slips.filter(slip => slip.state === "changed" && slip.replacement && slip.replacement.id === slip.action.id && !known(slip.replacement)).map(slip => slip.replacement!);
        if (!missing.length) break;
        const next = (this.options.policy.actionSlips?.(actor, missing) ?? []).filter(slip => missing.some(ref => ref.id === slip.action.id && ref.revision === slip.action.revision && ref.actionHash === slip.action.actionHash));
        if (!next.length) break;
        this.store.transaction(() => {
          const current = this.store.request(requestId);
          for (const slip of next) if (!current.actions.some(a => a.id === slip.action.id && a.revision === slip.action.revision)) current.actions.push({ id: slip.action.id, revision: slip.action.revision, actionHash: slip.action.actionHash });
          this.store.save(current); request.actions = current.actions;
        });
        slips = [...slips, ...next];
      }
      rememberActionPresentation(this, request, slips);
    } catch (error) { return { ...projected, ...(request.fileInputs ? { artifacts: [] } : {}), result: null, code: safeCode(error), evidence: [], slips: [] }; }
    if (projected.decision && projected.decision.observation === null) {
      const exact = projected.decision.action;
      const observed = slips.find(slip => slip.action.id === exact.id && slip.action.revision === exact.revision && slip.action.actionHash === exact.actionHash)?.observation;
      // POLICY may have committed before CHAT lost its process. Project known facts without clearing
      // the stored interrupted claim or reconstructing a dispatch/model context.
      if (observed) {
        projected.decision.observation = observed;
        if (projected.state !== "stopped" && observed.outcome !== "unknown") { projected.state = "accepted"; projected.code = observed.code ?? `action_${observed.outcome}`; }
      }
    }
    if (request.result !== null) {
      try { this.publication(request); }
      catch (error) { return { ...projected, ...(request.fileInputs ? { artifacts: [] } : {}), result: null, code: safeCode(error), evidence: [], slips }; }
    }
    return { ...projected, evidence: request.state === "completed" ? this.store.evidence(requestId) : [], slips };
  }
  /** Bounded conversation-bound cursor; reconnect never starts a model, tool, queue or remote delivery. */
  events(actor: OwnerActor, conversationId: string, after = 0): { events: ConversationEvent[]; cursor: number } {
    this.options.policy.requireOwner(actor); identity(conversationId); integer(after, 0, Number.MAX_SAFE_INTEGER);
    if (after) {
      const cursor = this.store.db.query<{ conversation_id: string }, [number]>("SELECT conversation_id FROM events WHERE sequence=?").get(after);
      if (!cursor || cursor.conversation_id !== conversationId) throw new AppError("cursor_invalid", 409);
    }
    const events = this.store.db.query<ConversationEvent, [string, number]>("SELECT sequence,request_id AS requestId,conversation_id AS conversationId,at,kind,code FROM events WHERE conversation_id=? AND sequence>? ORDER BY sequence LIMIT 64").all(conversationId, after);
    for (const event of events) this.owner(actor, this.store.request(event.requestId));
    return { events, cursor: events.at(-1)?.sequence ?? after };
  }
  /** An exact card can contain derived text. Recheck its original work before presentation and use. */
  guardResearchActions(request: ConversationRequest): void {
    if (!this.options.research || !request.authority) return;
    let source = request;
    if (request.decision) {
      const row = this.store.db.query<{ id: string }, [string]>(
        "SELECT id FROM requests WHERE json_extract(record_json,'$.authority.id')=? AND json_type(record_json,'$.research')='object' LIMIT 1",
      ).get(request.authority.id);
      if (!row) return;
      source = this.store.request(row.id);
    }
    if (source.research) this.guardSources(source);
  }
  /** Final synchronous publication guard; no model/tool work or effect approval occurs on result reads. */
  publish(actor: OwnerActor, requestId: string, consume: (text: string) => void): void {
    const request = this.store.request(requestId); this.owner(actor, request); this.publication(request);
    consume(request.result!);
  }
  private publication(request: ConversationRequest): void {
    if (request.state !== "completed" || request.result === null || !request.authority) throw new AppError("result_unavailable", 409);
    this.guardSources(request);
    this.guardGroupHistory(request);
  }
  /** Dependencies include transitive answer sources. Revalidate each once without requiring old roster revisions. */
  private guardGroupHistory(request: ConversationRequest): void {
    for (const key of request.group?.dependencies ?? []) {
      const prior = this.store.request(key);
      if (!prior.group || prior.receipt.conversationId !== request.receipt.conversationId ||
          !this.options.memory?.allowHistory(key, prior.command.text) || prior.state !== "completed" ||
          prior.result === null || !prior.authority) throw new AppError("memory_context_stale");
      this.guardSources(prior);
    }
  }
  private guardSources(request: ConversationRequest): void {
    const work = this.options.policy.open(request.authority!);
    this.options.policy.guard(work, "publication");
    this.guardComputerContinuation(work, request);
    if (request.research) this.options.research!.guard(work);
    if (request.skillUses?.length) { if (!this.options.skills) throw new AppError("skills_required", 503); this.options.skills.guard(work, request); }
    if (request.fileInputs) { if (!this.options.files) throw new AppError("file_unavailable"); this.options.files.guard(work, request); }
    if (request.memory) { if (!this.options.memory) throw new AppError("memory_context_stale", 409); this.options.memory.guard(work, request.receipt.rootRequestId); }
  }
  /** A delegated run cannot outlive a pause on its parent. Delegation depth is bounded on ingress. */
  isWorkPaused(request: ConversationRequest): boolean {
    for (let depth = 0; depth < 16; depth++) {
      if (request.control?.paused) return true;
      if (!request.delegation) return false;
      request = this.store.request(request.delegation.parentRequestId);
    }
    throw new AppError("outside_scope");
  }
  /** Only owner CHAT work has a resumable registration. A lost attempt is review-only. */
  workControl(request: ConversationRequest) {
    if (request.phase === "decision" || request.delegation || request.computerContinuation || request.routine) return;
    const paused = !!request.control?.paused;
    if (!paused && !["queued", "running"].includes(request.state)) return;
    const state = !paused ? "available" : request.state === "queued" ? "paused" :
      request.state === "running" && this.#running.has(request.receipt.rootRequestId) ? "settling" : "review";
    return { version: request.control?.version ?? 0, state } as const;
  }
  /** Change navigation only. This never acknowledges work, removes history, or suppresses an inbox item. */
  setRecent(actor: OwnerActor, id: string, visible: boolean) {
    identity(id);
    return this.store.transaction(() => {
      const request = this.store.request(id);
      this.owner(actor, request);
      const latest = this.store.db.query<{ id: string }, [string]>(
        "SELECT id FROM requests WHERE conversation_id=? ORDER BY rowid DESC LIMIT 1").get(request.receipt.conversationId);
      if (this.#closing || typeof visible !== "boolean" || request.delegation || latest?.id !== id ||
          request.actions.length || request.control?.paused || request.routine || request.githubTarget ||
          !(request.state === "completed" && !request.code || request.state === "held" &&
            request.code === "harness_unavailable" && request.intent.scope?.access === "read" &&
            (request.intent.kind === "answer" || request.fileInputs?.length)))
        throw new AppError("conversation_changed", 409);
      if (visible) delete request.hiddenFromRecent;
      else request.hiddenFromRecent = true;
      this.store.save(request);
      return { visible };
    });
  }
  /** Exact owner intent. A duplicate transition is inert and an old resume cannot release a later pause. */
  controlWork(actor: OwnerActor, id: string, paused: boolean, version: number) {
    identity(id); integer(version, 0);
    const result = this.store.transaction(() => {
      const request = this.store.request(id); this.owner(actor, request);
      const current = this.workControl(request);
      if (this.#closing || !current || current.version !== version || current.state === "review" ||
          paused === !!request.control?.paused || typeof paused !== "boolean") throw new AppError("work_control_changed", 409);
      if (!paused) {
        const grant = request.phase === "work" ? request.authority : request.interpretation?.authority;
        if (!grant) throw new AppError("outside_scope", 409);
        this.options.policy.guard(this.options.policy.open(grant), "model");
      }
      request.control = { paused, version: version + 1 }; request.revision++;
      this.store.save(request); this.store.event(request, "progress", this.clock.now(), paused ? "owner_paused" : "owner_resumed");
      return request;
    });
    if (!paused) {
      if (result.state === "queued") this.#owners.set(id, { actor, commandId: result.interpretationRequest.requestId });
      for (const wake of this.#pauseWaiters) wake();
      this.#deliverSteers(id);
      this.#wakeDrain();
    }
    return this.workControl(result)!;
  }
  /** A live continuation can wait only within its original time budget. Never replay a lost call. */
  async #checkpoint(id: string, signal: AbortSignal) {
    while (this.isWorkPaused(this.store.request(id))) {
      if (signal.aborted) throw new AppError("aborted");
      await new Promise<void>(resolve => {
        const wake = () => { this.#pauseWaiters.delete(wake); signal.removeEventListener("abort", wake); resolve(); };
        this.#pauseWaiters.add(wake); signal.addEventListener("abort", wake, { once: true });
      });
    }
  }
  /** Stops only this request. Unknown guest/effect claims remain retained by their owning service. */
  stop(actor: OwnerActor, requestId: string): void {
    this.store.transaction(() => {
      const request = this.store.request(requestId); this.owner(actor, request);
      if (request.state === "stopped") return;
      // Versioned file publication is already delivered if its commit won this race. Source withdrawal
      // has its own explicit lifecycle; a late stop must not erase the earlier committed deliverable.
      if (request.fileInputs && request.state === "completed") return;
      if (request.authority) this.options.policy.stopWork?.(actor, request.authority, requestId);
      delete request.control;
      request.state = "stopped"; request.code = "aborted"; request.revision++;
      this.store.save(request); this.store.event(request, "stopped", this.clock.now(), "aborted");
    });
    this.#running.get(requestId)?.abort();
    // DELEG16-01: stopping the originating request stops its unfinished children; a child's stop leaves its siblings.
    for (const child of this.store.db.query<{ id: string }, [string]>("SELECT id FROM requests WHERE json_extract(record_json,'$.delegation.parentRequestId')=? AND state IN ('queued','running','held','proposed')").all(requestId)) {
      try { this.stop(actor, child.id); } catch { /* Settled meanwhile. */ }
    }
  }
  /** Protected scheduler fact: only a live run or a queued request with this process's owner can block work. */
  hasScheduledWork(conversationId: string): boolean {
    identity(conversationId);
    return [...this.#running.keys()].some(id => this.store.request(id).receipt.conversationId === conversationId) ||
      [...this.#owners.keys()].some(id => { const row = this.store.request(id); return row.receipt.conversationId === conversationId && ["queued", "running"].includes(row.state); });
  }
  /**
   * Wakes the local durable queue drain. Concurrent callers share it; a claim is committed before I/O. Up to
   * `maxConcurrentRuns` requests (default 2) run at once, never two of one conversation, so an independent
   * conversation proceeds while another waits or works. The promise settles once nothing runnable remains.
   */
  drain(): Promise<void> {
    if (this.#draining) { this.#wakeDrain(); return this.#draining; }
    const done = Promise.withResolvers<void>(); this.#draining = done.promise;
    const max = Math.max(1, Math.min(this.options.maxConcurrentRuns ?? 2, 8));
    const delegatedPool = () => this.#delegationCapacity();
    void (async () => {
      const active = new Map<string, Promise<void>>(), children = new Set<string>();
      let failure: unknown = null;
      try {
        while (!this.#closing) {
          const busy = new Set([...active.keys()].map(id => this.store.request(id).receipt.conversationId));
          // Only process-local authenticated registrations are runnable after restart. Delegated children use their own
          // finite pool: a parent waiting on its children holds an ordinary slot and must not starve them.
          const delegated = delegatedPool();
          const runnable = (id: string) => { const request = this.store.request(id); return !active.has(id) && request.state === "queued" && !this.isWorkPaused(request) && !busy.has(request.receipt.conversationId) && (request.delegation ? children.size < delegated : active.size - children.size < max); };
          const id = [...this.#owners.keys()].find(runnable);
          if (id) {
            if (this.store.request(id).delegation) children.add(id);
            const run = (this.store.request(id).phase === "decision" ? this.runDecision(id) : this.run(id)).catch(error => { failure ??= error; }).finally(() => { active.delete(id); children.delete(id); });
            active.set(id, run); continue;
          }
          if (!active.size) break;
          const woken = new Promise<void>(resolve => { this.#wake = resolve; });
          await Promise.race([...active.values(), woken]);
          this.#wake = null;
        }
        await Promise.all(active.values());
        if (failure) done.reject(failure); else done.resolve();
      } catch (error) { await Promise.allSettled(active.values()); done.reject(error); }
      finally { this.#draining = null; this.#wake = null; }
    })();
    return done.promise;
  }
  #wakeDrain(): void { this.#wake?.(); }
  private async runCoding(owner: OwnerActor, work: WorkContext, request: ConversationRequest, signal: AbortSignal,
      guard: (stage?: "tool" | "publication") => void, previousPin?: string, approved?: ActionRef) {
    if (!this.options.coding) throw new AppError("tool_unavailable");
    const id = request.receipt.rootRequestId;
    const result = await this.options.coding.run({ owner, work, request, previousPin, signal, guard, ...(approved ? { approved } : {}),
      onAction: ref => this.store.transaction(() => {
        guard();
        const current = this.store.request(id);
        if (current.actions.length >= 2 || current.actions.some(a => a.id === ref.id)) throw new AppError("already_claimed");
        current.actions.push(structuredClone(ref)); this.store.save(current);
      }) });
    this.store.transaction(() => {
      guard("publication");
      const current = this.store.request(id);
      this.owner(owner, current);
      content(result.text, current.authority!.limits.outputBytes);
      current.state = "completed"; current.code = null; current.result = result.text; current.revision++;
      this.store.save(current); this.store.event(current, "result", this.clock.now());
      this.options.beforeCommit?.();
    });
    // WORK only accepts completed CHAT sources. A scheduling hold preserves the verified PR link.
    if (result.follow) try { await result.follow(); }
    catch {
      this.store.transaction(() => {
        const current = this.store.request(id);
        if (current.state !== "completed") return;
        current.code = "github_follow_unavailable"; current.revision++;
        this.store.save(current); this.store.event(current, "needs_me", this.clock.now(), current.code);
      });
    }
  }
  private async continueCoding(owner: OwnerActor, decision: ConversationRequest) {
    const ref = decision.decision!.action;
    const row = this.store.db.query<{ id: string }, [string, string]>(
      "SELECT id FROM requests WHERE conversation_id=? AND state='held' AND json_extract(record_json,'$.authority.id')=? AND json_extract(record_json,'$.githubTarget.mode')='pr'"
    ).get(decision.receipt.conversationId, decision.authority!.id);
    if (!row) return;
    const original = this.store.request(row.id);
    if (canonical(original.actions.at(-1) ?? null) !== canonical(ref)) return;
    const work = this.options.policy.open(original.authority!);
    const signal = AbortSignal.timeout(original.authority!.limits.activeMs);
    try {
      await this.runCoding(owner, work, original, signal, (stage = "tool") => {
        const current = this.store.request(row.id);
        this.owner(owner, current);
        if (signal.aborted || current.state !== "held") throw new AppError("aborted");
        this.options.policy.guard(work, stage);
      }, undefined, ref);
    } catch (error) {
      this.store.transaction(() => {
        const current = this.store.request(row.id);
        if (current.state !== "held") return;
        current.code = safeCode(error); current.revision++;
        this.store.save(current); this.store.event(current, "needs_me", this.clock.now(), current.code);
      });
    }
  }
  private async runDecision(id: string): Promise<void> {
    try {
      const request = this.store.transaction(() => {
        const current = this.store.request(id);
        if (current.state !== "queued" || !current.decision || !current.authority || !this.options.policy.dispatchAction) throw new AppError("approval_reference_required");
        current.state = "running"; current.revision++; this.store.save(current); this.options.beforeCommit?.(); return current;
      });
      this.guardResearchActions(request);
      const observation = await this.options.policy.dispatchAction!(request.authority!, request.decision!.action);
      this.store.transaction(() => {
        const current = this.store.request(id); current.decision!.observation = observation;
        if (current.state !== "stopped") { current.state = observation.outcome === "unknown" ? "reconcile_only" : "accepted"; current.code = observation.code ?? `action_${observation.outcome}`; }
        current.revision++; this.store.save(current); this.store.event(current, "decision", this.clock.now(), current.code);
      });
      const owner = this.#owners.get(id)?.actor;
      if (this.options.coding && owner && observation.outcome === "succeeded" && observation.transportSettled) {
        await this.continueCoding(owner, request);
      }
    } catch (error) {
      this.store.transaction(() => { const current = this.store.request(id); if (current.state !== "stopped") { current.state = "held"; current.code = safeCode(error); current.revision++; this.store.save(current); this.store.event(current, "needs_me", this.clock.now(), current.code); } });
    } finally { this.#owners.delete(id); }
  }
  private async run(id: string): Promise<void> {
    const registration = this.#owners.get(id);
    const abort = new AbortController(); this.#running.set(id, abort);
    // CHAT16-02: steers wait here until the work run's first authorized send opens its live Schway sink.
    this.#steerSinks.set(id, { steer: null });
    let steerReport: HostSteeringReport | null | undefined;
    const steering: ModelStepSteering = {
      open: steer => { const sink = this.#steerSinks.get(id); if (sink && !abort.signal.aborted) { sink.steer = steer; this.#deliverSteers(id); } },
      settle: report => { const sink = this.#steerSinks.get(id); if (sink) sink.steer = null; steerReport = report; },
    };
    let research: import("./types").ResearchTools | undefined;
    let tools: ConversationTools | undefined, cancel: Promise<void> | undefined;
    let startedAt = this.clock.now();
    const timing = this.options.harness?.assistant ? phaseTimer(() => Math.floor(this.clock.monotonicNow?.() ?? this.clock.now())) : undefined;
    let limited = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let work: WorkContext;
    const guard = (stage: "model" | "tool" | "publication" = "tool", settling = false) => {
      const current = this.store.request(id);
      if (abort.signal.aborted || current.state !== "running") throw new AppError("aborted");
      if (!settling && this.isWorkPaused(current)) throw new AppError("work_paused", 409);
      if (current.code) throw new AppError(current.code);
      if (this.clock.now() - startedAt >= (current.phase === "interpretation" ? current.interpretation!.authority : current.authority!).limits.activeMs) throw new AppError("expired");
      this.options.policy.guard(work, stage);
      if (current.computerContinuation) {
        if (!registration?.actor) throw new AppError("authentication_required", 401);
        this.owner(registration.actor, current); this.guardComputerContinuation(work, current);
      }
      if (current.group) {
        this.options.groups!.guard(current);
        this.guardGroupHistory(current);
      }
      if (current.research) this.options.research!.guard(work);
      if (current.phase === "work" && current.skillUses?.length) { if (!this.options.skills) throw new AppError("skills_required", 503); this.options.skills.guard(work, current); }
      if (current.phase === "work" && current.fileInputs) { if (!this.options.files) throw new AppError("file_unavailable"); this.options.files.guard(work, current); }
      if (current.phase === "work" && current.memory) { if (!this.options.memory) throw new AppError("memory_context_stale", 409); this.options.memory.guard(work, id); }
    };
    // Pause is not Stop. A sent turn or a started tool may settle; the next dispatch waits in `resume`.
    // Refusing its remaining output instead would fence the attempt and leave nothing for the owner to resume.
    const settle = (stage?: "model" | "tool" | "publication") => guard(stage, true);
    const resume = async () => { if (this.isWorkPaused(this.store.request(id))) await this.#checkpoint(id, abort.signal); };
    const cancelTools = () => { if (tools && !cancel) cancel = Promise.resolve().then(() => tools!.cancel()).catch(() => {}); };
    abort.signal.addEventListener("abort", cancelTools, { once: true });
    try {
      let request: ConversationRequest;
      const harness = this.options.harness;
      const stage = (value: import("./types").HarnessStage, retry = false) => {
        if (!harness?.assistant) return;
        timing?.mark(value);
        this.store.transaction(() => {
          const current = this.store.request(id);
          if (current.state !== "running" || current.harnessStage === value && !retry) return;
          current.harnessStage = value;
          if (retry) current.launchRetries = (current.launchRetries ?? 0) + 1;
          this.store.save(current);
        });
      };
      let history: readonly { role: "owner" | "assistant"; text: string }[] = [];
      let prior: ConversationRequest[] = [];
      const historyOrigin = new Map<object, string>();
      let historySent = false;
      let previousPin: string | undefined;
      let previous: AnalysisContext | undefined;
      let previousId: string | undefined;
      let omitMemory = false;
      if (harness) {
        const queued = this.store.request(id);
        if (queued.computerContinuation && !queued.research?.desktop || queued.fileInputs && !this.options.research) throw new AppError("tool_unavailable");
      }
      // DELEG16-01: a delegated child has no interpretation call; its pin already fixes the narrowed scope.
      if (this.store.request(id).computerContinuation) request = this.store.transaction(() => {
        const current = this.store.request(id), actor = registration?.actor;
        if (current.state !== "queued" || !current.authority || !current.computerContinuation) throw new AppError("already_claimed");
        if (!actor) throw new AppError("authentication_required", 401); this.owner(actor, current);
        const remaining = this.computerAllowance(this.store.request(current.computerContinuation.originalRequestId), id);
        current.authority.limits = { ...remaining, modelCalls: Math.min(remaining.modelCalls, current.authority.limits.modelCalls), toolCalls: Math.min(remaining.toolCalls, current.authority.limits.toolCalls) };
        this.guardComputerContinuation(this.options.policy.open(current.authority), current);
        current.state = "running"; current.revision++; this.store.save(current); this.store.event(current, "admitted", this.clock.now(), "computer_continuation"); this.options.beforeCommit?.(); return current;
      });
      else if (this.store.request(id).delegation) request = this.store.transaction(() => this.admitDelegation(id, registration?.actor));
      else {
      request = this.store.transaction(() => {
        const request = this.store.request(id);
        if (request.state !== "queued" || !request.interpretation) throw new AppError("already_claimed", 409);
        const actor = registration?.actor; if (!actor) throw new AppError("authentication_required", 401);
        this.owner(actor, request);
        work = this.options.policy.open(request.interpretation.authority); this.options.policy.guard(work, "model");
        request.state = "running"; request.revision++;
        this.store.save(request); this.store.event(request, "progress", this.clock.now());
        this.options.beforeCommit?.(); return request;
      });
      timer = setTimeout(() => abort.abort(), request.interpretation!.authority.limits.activeMs);
      const shared = request.group && registration?.actor ? this.options.groups!.context(registration.actor, request.receipt.conversationId, request.group.botId) : null;
      if (shared) this.store.transaction(() => {
        const current = this.store.request(id);
        current.group!.dependencies = shared.dependencies;
        this.store.save(current);
      });
      const reset = harness?.assistant && !request.group && !request.routine && !request.delegation && freshTopic(request.command.text);
      omitMemory = !!reset;
      const interpretationContext = shared ? { messages: shared.messages, fragments: [] } : reset || this.options.useMemory?.(request.receipt.conversationId) === false
        ? { messages: [], fragments: [] } : this.interpretationContext(request, work!, historyOrigin);
      // The personal assistant can answer directly, without an intent-model round trip or any
      // external action capability. Explicit integrations and artifacts still require separate admission.
      const extension = harness?.assistant && !request.group && !request.githubTarget && !request.routine &&
        !request.fileInputs && !request.clarifications && !request.intent.hold && !request.intent.subject &&
        !("web" in request.command) && request.interpretation!.purposes.length === 1
        ? this.options.research?.extension?.(request.command.text) : null;
      // A watched revision is an exact, adopted input. Use the same bounded file path as a chat attachment.
      const personal = !!harness?.assistant && !request.githubTarget && (!request.routine || !!request.fileInputs?.length) && !request.intent.subject &&
        request.interpretation!.purposes.length === 1 && !this.options.research?.connected?.(request.command.text);
      const workspaceRequest = !extension && personal && !("web" in request.command) && !request.group;
      const attached = workspaceRequest && !!request.fileInputs?.length && !request.routine && !request.intent.hold && !request.clarifications;
      const literalChoice = request.intent.hold === "conditional" && !!statusChoice(request.command.text);
      const mixed = workspaceRequest && harness?.computerRouting && harness.workspaceReady?.() && (!request.intent.hold || literalChoice) &&
        !request.fileInputs && !request.clarifications && mixedTask(request.command.text);
      const vmOutput = workspaceRequest && harness?.workspaceReady?.() && !request.fileInputs && !request.clarifications &&
        !request.intent.hold && (mixed || vmDeliverable(request.command.text) && workspaceTask(request.command.text) === "execute");
      const reportRequested = !vmOutput && !!this.options.research?.report(request.command.text, attached);
      // The exact named connector supplies reads only. A separately requested private
      // deliverable adds the reviewed file resource, never a connected write.
      const connectedReport = extension?.kind === "mcp" && !extension.run && reportRequested;
      const eligible = workspaceRequest && !request.fileInputs && !request.clarifications && !reportRequested;
      // Keep action-free greetings and fully bound desktop commands out of the classifier.
      // They need no model decision. Any other control still requires a separate tool-free selection.
      const routing = eligible && harness?.computerRouting && harness.workspaceReady?.();
      const inTaskChoice = literalChoice || request.intent.hold === "conditional" && gameContinuation(request.command.text);
      const guest = eligible && !request.intent.hold ? workspaceTask(assignmentSubject(request.command.text)) : null;
      const series = analysisInput(request.command.text);
      const reuse = eligible && !guest && !mixed && !request.intent.hold && harness?.workspaceReady?.() &&
        recalculate(request.command.text) && "predecessor" in interpretationContext && interpretationContext.predecessor;
      const analysis = eligible && harness?.workspaceReady?.() && !request.intent.hold && !guest && !mixed &&
        (series || reuse);
      // An earlier result named as the data wins over a source named beside it. Never download a replacement.
      const snapshot = series !== "inline" && namesSnapshot(request.command.text);
      if (analysis && snapshot && !reuse) throw new AppError("material_ambiguity");
      if (reuse && (!series || snapshot)) previousId = reuse;
      // A grounded data calculation has its own narrow port. A structured
      // quote or public read needs no speculative screen classifier either.
      const preferCli = !mixed && (analysis || guest && cliOnly(request.command.text));
      const publicOnly = !guest && !mixed && cliOnly(request.command.text) && lookupPlan(request.command.text);
      const native = eligible && !request.intent.hold && nativeTask(request.command.text);
      const chooseComputer = routing && !preferCli && !publicOnly && (!request.intent.hold || inTaskChoice) && !native &&
        (mixed || inTaskChoice || computerCandidate(request.command.text)) &&
        !/^(?:hi|hello|thanks|thank you|สวัสดี|ขอบคุณ)(?:ครับ|ค่ะ)?[!. ]*$/iu.test(request.command.text.trim());
      let computer: ComputerPlan | null = null;
      if (chooseComputer && ownerInstructionText(request.command.text)) {
        // Isolate the choice from history, memory, page content and tools. Only the controller
        // can resolve a workspace, request policy admission and bind the actual computer below.
        const selection = await harness.run({ stage, ...(timing ? {transportEvent:timing.transportEvent} : {}), work: work!, request, signal: abort.signal,
          computerSelection: true, history: [], resume, guard: payload => {
            settle("model");
            if (!this.options.guardInterpretation) throw new AppError("disclosure_changed");
            this.options.guardInterpretation(work!, payload, [], []);
          } });
        await resume();
        guard("model");
        previousPin = selection.pin;
        computer = computerPlan(selection.text, request.command.text);
        if (inTaskChoice && computer?.mode !== "control") computer = null;
      }
      if (mixed && (!computer || computer.url || !["control","observe"].includes(computer.mode)))
        throw new AppError("material_ambiguity");
      const desktop = chooseComputer ? !!computer : !preferCli && eligible && (!routing || !!native) && !request.intent.hold && !!desktopTask(request.command.text);
      if (routing && !desktop && guest && requiresDisplay(request.command.text)) throw new AppError("material_ambiguity");
      const workspace = desktop ? null : analysis ? "execute" : guest;
      if ((workspace === "execute" || extension?.run) && assistantDelegation(request.command.text)) throw new AppError("outside_scope");
      const selectedWorkspace = workspaceRequest && harness?.workspaceReady?.() &&
        (request.fileInputs?.length || reportRequested || desktop || workspace) ? harness.workspaceScope?.(work!) : undefined;
      if (previousPin && selectedWorkspace && previousPin !== selectedWorkspace.pin) throw new AppError("selection_pinned");
      if ((desktop || workspace) && !selectedWorkspace) throw new AppError("desktop_unavailable");
      if (selectedWorkspace) {
        if (!request.interpretation!.resources.includes(selectedWorkspace.resource)) throw new AppError("outside_scope");
        previousPin = selectedWorkspace.pin;
      }
      const extensionResources = extension ? [extension.resource.id, ...extension.dependencies.map(ref => ref.id)] : [];
      if (extension) {
        const bound = harness?.workspaceReady?.() && harness.workspaceScope?.(work!);
        if (!bound) throw new AppError("tool_unavailable");
        if (extension.run || connectedReport) extensionResources.push(bound.resource);
        if (extensionResources.some(id => !request.interpretation!.resources.includes(id))) throw new AppError("outside_scope");
        previousPin = bound.pin;
      }
      const direct = !extension && personal && !desktop && !workspace && !request.fileInputs && ("web" in request.command || !reportRequested);
      // A conditional personal screen request that did not qualify for control must
      // not lose its hold when the general answer path replaces the interpreted intent.
      if (direct && routing && request.intent.hold && referencesWorkingView(ownerInstructionText(request.command.text)))
        throw new AppError("owner_start_required");
      let interpreted: { text: string };
      if (harness) {
        history = interpretationContext.messages;
        prior = interpretationContext.fragments.map(fragment => this.store.request(fragment.id));
        const { purposes } = request.interpretation!;
        // A directly grounded question with one eligible purpose needs no extra classification turn.
        if (extension || selectedWorkspace || direct || request.intent.kind === "answer" && !request.intent.subject && purposes.length === 1 && !request.fileInputs && !request.githubTarget) {
          interpreted = { text: JSON.stringify({ intent: "answer", purposeId: purposes[0], resourceIds: [], access: "read", subject: null }) };
        } else {
          historySent = true;
          const result = await harness.run({ stage, ...(timing ? {transportEvent:timing.transportEvent} : {}), work: work!, request, signal: abort.signal, history, resume, guard: payload => {
            settle("model");
            const files = this.options.memory?.guardHistory?.(work!, interpretationContext.fragments) ?? [];
            const data = this.options.memory?.guardDataHistory?.(work!, interpretationContext.fragments) ?? [];
            if (!this.options.guardInterpretation) throw new AppError("disclosure_changed");
            this.options.guardInterpretation(work!, payload, files, data);
          } });
          previousPin = result.pin;
          interpreted = result;
        }
      } else interpreted = await runConversation({ directory: this.options.nativeDirectory, request, definitions: [], signal: abort.signal, clock: this.clock, scripted: this.options.interpreterModel ?? this.options.model, ...(this.options.routeAuth ? { routeAuth: this.options.routeAuth } : {}),
        interpretation: { ...request.interpretation!, context: interpretationContext.messages }, guard: () => { guard("model"); this.options.memory?.guardHistory?.(work!, interpretationContext.fragments); },
        onUsage: usage => this.store.transaction(() => { const current = this.store.request(id); current.interpretationUsage = usage; this.store.save(current); }),
        ...(this.options.guardInterpretation ? { guardContext: (payload: unknown) => { const pins = this.options.memory?.guardHistory?.(work!, interpretationContext.fragments) ?? []; const data = this.options.memory?.guardDataHistory?.(work!, interpretationContext.fragments) ?? []; this.options.guardInterpretation!(work!, payload, pins, data); } } : {}),
        reserveModel: () => this.store.transaction(() => {
          guard("model"); const current = this.store.request(id);
          const attempt = current.interpretationAttempt ?? 1;
          if (current.interpretationCallAttempt === attempt || !current.interpretationAttempt && current.interpretationCalls !== 0) throw new AppError("budget_exhausted");
          const reservation = this.options.policy.reserveModel(work!, `${id}_interpretation_${attempt}`);
          current.interpretationCallAttempt = attempt; current.interpretationCalls++; this.store.save(current); return reservation;
        }), correlated: (sessionId, branchId) => { this.store.db.query("INSERT INTO native_sessions VALUES (?,?,?,?)").run(id, `interpretation_${request.interpretationAttempt ?? 1}`, sessionId, branchId); },
      });
      await resume();
      request = this.store.transaction(() => {
        guard("model"); const current = this.store.request(id), actor = registration!.actor;
        this.owner(actor, current);
        const selectedSubjects = interpretationContext.messages.filter(message => message.role === "owner").map(message => groundConversationIntent(message.text)).filter(intent => intent.kind === "accept" || intent.kind === "execute").flatMap(intent => intent.subject ? [intent.subject] : []);
        if (current.githubTarget?.issue) selectedSubjects.push("issue:" + current.githubTarget.issue);
        // A routine occurrence may only interpret within its owner-confirmed pin; it can narrow, never broaden.
        const pin = current.routine, purposes = pin ? current.interpretation!.purposes.filter(purpose => purpose === pin.purposeId) : current.interpretation!.purposes;
        const resources = pin ? current.interpretation!.resources.filter(resource => pin.resourceIds.includes(resource)) : current.interpretation!.resources;
        if (pin && (!purposes.length || !resources.length || selectedWorkspace && !resources.includes(selectedWorkspace.resource))) throw new AppError("outside_scope");
        current.intent = extension ? {
          kind: extension.run || connectedReport ? "execute" : "inspect", instruction: current.command.text, subject: null,
          scope: { purposeId: purposes[0]!, resourceIds: [...new Set(extensionResources)], access: extension.run || connectedReport ? "reversible_write" : "read" },
        } : selectedWorkspace ? {
          kind: reportRequested || desktop || workspace === "execute" ? "execute" : "inspect", instruction: current.command.text, subject: null,
          scope: { purposeId: purposes[0]!, resourceIds: [selectedWorkspace.resource], access: reportRequested || desktop || workspace === "execute" ? "reversible_write" : "read" },
        } : direct ? { kind: "answer", instruction: current.command.text, subject: null, scope: { purposeId: purposes[0]!, resourceIds: [], access: "read" } } : freezeInterpretation(interpreted.text, current.intent, { purposes, resources, selectedSubjects, fileOutput: current.command.contract === "s16-conversation/v2" || !!this.options.research?.report(current.interpretationRequest.text) });
        if (current.group && current.intent.kind !== "answer" &&
            !(current.fileInputs?.length && current.intent.kind === "inspect" && current.intent.scope?.access === "read" &&
              current.intent.scope.resourceIds.length === 1 && current.intent.scope.resourceIds[0] === this.options.groups!.transcript.fileResource))
          throw new AppError("outside_scope");
        if (!direct && current.intent.kind === "answer" && (current.githubTarget || this.options.research?.requiresEvidence(current.interpretationRequest.text))) throw new AppError("material_ambiguity");
        if (harness && current.intent.kind === "answer" && current.intent.scope?.resourceIds.length) throw new AppError("outside_scope");
        if (pin && current.intent.scope && accessRank[current.intent.scope.access] > accessRank[pin.access]) throw new AppError("outside_scope");
        if (current.fileInputs && current.intent.kind === "answer") throw new AppError("file_work_required");
        if (current.intent.kind === "ambiguous" || current.intent.kind === "accept") {
          current.state = current.intent.kind === "accept" ? "accepted" : "held"; current.code = current.intent.kind === "accept" ? null : "material_ambiguity";
        } else {
          const imageInputs = current.fileInputs?.filter(file => file.contract === "s16-file-receipt/v2" && file.representation.mime !== "text/plain").length ?? 0;
          const decision = this.options.policy.admit(actor, current.command, current.intent, { imageInputs, ownerMessage: !current.routine, routine: !!current.routine,
            ...(computer?.mode === "control" || computer?.mode === "observe" ? { workingScreen: true } : {}) });
          this.owner(actor, current);
          if (decision.state !== "admitted") { current.state = decision.state; current.code = safeCodes.has(decision.code) ? decision.code : "policy_match_required"; }
          else {
            const admitted = authority(decision.authority), scope = current.intent.scope!;
            // The owner may change a Bot's model while its message is being read. The answer never goes to another provider.
            if (current.interpretation && current.interpretation.authority.route.provider !== admitted.route.provider) throw new AppError("recipient_review_required");
            if (admitted.purposeId !== scope.purposeId || admitted.resources.some(resource => !scope.resourceIds.includes(resource))) throw new AppError("outside_scope");
            current.authority = admitted; current.phase = "work";
            if (harness && current.intent.kind !== "answer" && !current.githubTarget && !current.intent.subject) {
              if (!this.options.research) throw new AppError("tool_unavailable");
              const report = !vmOutput && (!extension || connectedReport) && current.intent.kind === "execute" && this.options.research.report(current.interpretationRequest.text, attached && !!selectedWorkspace);
              if (report && !current.fileInputs) {
                if (!this.options.files) throw new AppError("tool_unavailable");
                this.store.requireFileContract();
                current.fileInputs = []; current.artifacts = [];
                if (harness.assistant && this.options.memory?.fileContract) {
                  this.store.requireFileContract(4);
                  current.fileMemory = this.options.memory.fileContract;
                }
              }
              this.store.requireResearchContract();
              current.research = { report, ...(mixed ? { mixed: true as const } : {}), ...(desktop ? { desktop: true as const } : {}), ...(computer ? { computer } : {}), ...(workspace ? { workspace } : {}) };
            }
          }
        }
        current.revision++; this.store.save(current);
        this.store.event(current, current.state === "running" ? "admitted" : "needs_me", this.clock.now(), current.code);
        this.options.beforeCommit?.(); return current;
      });
      }
      if (request.state !== "running") return;
      timing?.mark("preparation");
      work = this.options.policy.open(request.authority!); guard("model");
      clearTimeout(timer); startedAt = this.clock.now(); timer = setTimeout(() => abort.abort(), request.authority!.limits.activeMs);
      if (harness && request.computerContinuation) {
        if (!request.research?.desktop || !harness.workspaceReady?.()) throw new AppError("desktop_unavailable");
        previousPin = harness.workspaceScope?.(work!).pin;
      }
      if (harness && !request.delegation && request.intent.kind !== "answer" && !request.research) {
        const owner = registration?.actor;
        if (!owner) throw new AppError("authentication_required");
        await this.runCoding(owner, work!, request, abort.signal, guard, previousPin);
        return;
      }
      // Standing resources can exceed the final work scope. Omit the whole exchange before first
      // use, never its ancestry alone. Already disclosed history must still pass all original guards.
      if (harness?.assistant && !historySent && prior.length && this.options.memory?.canCarry) {
        const omitted = new Set(prior.filter(row => !this.options.memory!.canCarry!(work!, row.receipt.rootRequestId))
          .map(row => row.receipt.rootRequestId));
        history = history.filter(item => !omitted.has(historyOrigin.get(item)!));
        prior = prior.filter(row => !omitted.has(row.receipt.rootRequestId));
      }
      // Without file memory there is no derivative on which to pin prior context.
      if (request.fileInputs?.length && !request.fileMemory) history = [];
      // Persist continuity dependency before MEM can retain/withdraw anything. A later boot without
      // that protected service must refuse rather than replay raw owner/history or publish old data.
      const useMemory = this.options.useMemory?.(request.receipt.conversationId) !== false;
      if (useMemory && this.options.memory && !request.delegation && (!request.fileInputs?.length || request.fileMemory)) this.store.transaction(() => { const current = this.store.request(id); current.memory = { retained: [] }; this.store.save(current); });
      const ingress = this.store.db.query<{ receipt_json: string }, [string]>("SELECT receipt_json FROM commands WHERE id=?").get(request.interpretationRequest.requestId)!;
      // A delegated child works from its assignment only: no sourced memory is retrieved or retained for it.
      const memory = !useMemory || request.delegation || request.fileInputs?.length && !request.fileMemory ? undefined : this.options.memory?.prepare(work!, request, { ...(harness?.assistant ? { personalAssistant: true as const } : {}), receivedAt: (JSON.parse(ingress.receipt_json) as ConversationReceipt).receivedAt, ...(request.computerContinuation ? { priorRequests: request.computerContinuation.evidenceRequests.map(id => this.store.request(id)) } : harness ? { priorRequests: prior } : {}) });
      if (memory) {
        this.store.transaction(() => { const current = this.store.request(id); current.memory = { retained: memory.retained }; this.store.save(current); });
        request = this.store.request(id); guard("model");
      }
      if (previousId) {
        const row = prior.find(item => item.receipt.rootRequestId === previousId);
        if (!row || !memory || !this.options.memory?.canCarry) throw new AppError("context_lost");
        this.publication(row);
        previous = previousAnalysis(request,row,this.clock.now());
        if (!previous) throw new AppError("context_lost");
      }
      const observeInput = (evidence: import("./types").ConversationEvidence) => this.store.transaction(() => {
        settle("model"); canonical(evidence); content(evidence.content, 4096); const current = this.store.request(id);
        if (!current.fileInputs || evidence.kind !== "input" || evidence.isError) throw new AppError("outside_scope");
        current.inputEvidence ??= []; if (current.inputEvidence.some(row => row.id === evidence.id)) return;
        if (current.inputEvidence.length >= 64) throw new AppError("output_limit"); current.inputEvidence.push(evidence); this.store.save(current); this.store.event(current, "evidence", this.clock.now());
      });
      const mode: "inspect" | "execute" = request.intent.kind === "inspect" ? "inspect" : "execute";
      const personalAssignment = harness?.workspaceReady?.() && !request.group && !request.delegation &&
        !request.routine && !request.githubTarget && !request.fileInputs && !request.research && !request.intent.hold &&
        !("web" in request.command) && !request.authority!.resources.length && request.authority!.limits.toolCalls > 0 && assistantHelp(request.command.text);
      const coordinate = request.intent.kind === "answer" && (personalAssignment ||
        request.group && this.options.groups!.get(request.receipt.conversationId)?.lead === request.group.botId) && this.options.groupTools;
      const publicTools = harness?.workspaceReady?.() && request.intent.kind === "answer" && !request.intent.hold &&
        !request.group && !request.routine && !request.delegation && !request.githubTarget && !request.fileInputs && !request.research &&
        !("web" in request.command) && !request.authority!.resources.length && request.authority!.limits.toolCalls > 0
        ? harness.publicTools?.(request.command.text) : undefined;
      const borrowed = request.delegation && harness?.assignmentReads?.(request, work!);
      if (borrowed?.length) tools = { tools: borrowed, async cancel() {}, async close() {} };
      if (publicTools) tools = publicTools;
      if (coordinate) {
        const workers = await coordinate.open(work!, { request: { requestId: id, conversationId: request.receipt.conversationId, routine: false },
          mode: "inspect", signal: abort.signal, guard: settle, onAction() { throw new AppError("outside_scope"); } });
        const selected = { ...workers, tools: workers.tools.filter(tool => tool.definition.name === "delegate" ||
          personalAssignment === "ongoing" && tool.definition.name === "propose_bot") };
        tools = publicTools ? joinTools(publicTools, selected) : selected;
      } else if (request.intent.kind !== "answer" && !(harness && request.delegation)) {
        const toolInput = { request: { requestId: id, conversationId: request.receipt.conversationId, routine: !!request.routine }, mode, signal: abort.signal, guard: settle, onAction: (action: ActionRef) => this.store.transaction(() => {
          settle(); exact(action, ["id", "revision", "actionHash"]); identity(action.id); integer(action.revision, 1);
          if (!/^[a-f0-9]{64}$/.test(action.actionHash)) throw new AppError("invalid_data");
          const current = this.store.request(id);
          if (current.actions.some(ref => ref.id === action.id && ref.revision === action.revision && ref.actionHash === action.actionHash)) return;
          if (current.actions.length >= 64) throw new AppError("output_limit");
          current.actions.push(structuredClone(action)); this.store.save(current);
        }) };
        if (request.research) {
          research = await this.options.research!.open(work!, request, toolInput, observeInput, previous);
          tools = research;
        } else tools = request.fileInputs ? await this.options.files!.open(work!, request, toolInput) : await this.options.tools.open(work!, toolInput);
        if (abort.signal.aborted) cancelTools();
        await resume();
        guard();
      }
      // Screen outcomes belong to the actual placed computer, not every member of its logical resource pool.
      const continuationSection = request.computerContinuation ? computerContinuationSection(request.computerContinuation.originalRequestId, request.computerContinuation.evidenceRequests.map(id => ({ request: this.store.request(id), evidence: this.store.evidence(id) }))) : undefined;
      const screenOutcomes = this.options.screenOutcomes?.prepare(request);
      if (screenOutcomes?.length) {
        this.store.transaction(() => { const current = this.store.request(id); current.screenOutcomeCards = screenOutcomes.map(card => card.cardId); this.store.save(current); });
        request = this.store.request(id); guard("model");
      }
      const admitted = (tools?.tools ?? []).filter(tool => tool.access === "read" || mode === "execute" && (request.intent.scope!.access === "effect" || tool.access === "reversible_write" && request.intent.scope!.access === "reversible_write"));
      if (request.intent.kind !== "answer" && !(harness && request.delegation) && !admitted.length) throw new AppError("tool_unavailable");
      if (admitted.length > 64 || new Set(admitted.map(tool => tool.definition.name)).size !== admitted.length) throw new AppError("tool_unavailable");
      const readFailures = new Map<string, number>();
      const definitions: ToolDefinition[] = admitted.map(tool => {
        const definition = tool.definition;
        identity(definition.name); content(definition.description, 4096); content(canonical(definition.inputSchema), 16384);
        return { name: definition.name, description: definition.description, inputSchema: structuredClone(definition.inputSchema), execution: "exclusive", effect: tool.access === "read" ? "read-only" : "mutating",
          execute: async (input, context) => {
            let slot: string | undefined;
            try {
              await resume();
              guard(); const inputHash = digest(canonical(input));
              slot = this.store.transaction(() => {
                guard(); const current = this.store.request(id);
                if (current.toolCalls >= current.authority!.limits.toolCalls) throw new AppError("budget_exhausted");
                const slot = `${id}_tool_${current.toolCalls + 1}`;
                current.toolCalls++; this.store.save(current);
                this.store.db.query("INSERT INTO tool_calls VALUES (?,?,?,?,?,NULL)").run(slot, id, definition.name, inputHash, "claimed");
                this.options.beforeCommit?.(); return slot;
              });
              // Adapter receives no raw progress callback, host env or authority-bearing model fields.
              // A fresh callback costs a receipt even when a repeated failed read is refused.
              // Give the model a way to change course inside the already admitted catalog.
              const readKey = harness?.assistant && tool.access === "read" && definition.effect === "read-only" &&
                !["delegate", "propose_bot"].includes(definition.name) ? definition.name + "/" + inputHash : undefined;
              const failures = readKey ? readFailures.get(readKey) ?? 0 : 0;
              // The model corrects a wrong field itself when the reply names it. An adapter's own refusal would end the request.
              const problem = harness ? argumentProblem(definition.inputSchema, input) : null;
              const own = failures >= 2 ? "Same read failed twice. No dispatch. Change the source or arguments, use another offered read, or report the gap." :
                problem ? problem + " Nothing ran. Correct the arguments and call the tool again." : null;
              const result = own ? { isError: true, content: own } :
                await definition.execute(input, { workspace: context.workspace, signal: abort.signal }).catch((error: unknown) => {
                  // A read that broke off changed nothing. Authority, abort and unknown effects still end the request.
                  if (!readKey || abort.signal.aborted || !interruptedRead(error)) throw error;
                  guard();
                  return { isError: true, content: "The read did not finish. Nothing changed. Try once more, use another offered read, or report the gap." };
                });
              if (readKey) {
                if (result.isError) readFailures.set(readKey, failures + 1);
                else readFailures.delete(readKey);
              }
              content(result.content, request.authority!.limits.outputBytes);
              let evidenceContent = own ?? tool.evidenceContent?.(result.content) ?? result.content;
              content(evidenceContent, request.authority!.limits.outputBytes);
              const room = request.authority!.limits.outputBytes - this.store.evidence(id).reduce((bytes, evidence) => bytes + Buffer.byteLength(evidence.content), 0);
              if (Buffer.byteLength(evidenceContent) > room) {
                // The record is a copy for the owner. Its hash still binds the complete result that the model received.
                if (!harness?.assistant || tool.evidenceContent) throw new AppError("output_limit");
                evidenceContent = shortRecord(evidenceContent, room);
              }
              const evidence = { id: slot, tool: definition.name, inputHash, outputHash: digest(result.content), content: evidenceContent, isError: result.isError === true, at: this.clock.now() };
              this.store.transaction(() => {
                this.store.db.query("UPDATE tool_calls SET state='returned',evidence_json=? WHERE id=?").run(canonical(evidence), slot!);
                this.store.event(this.store.request(id), "evidence", this.clock.now());
              });
              // The result is recorded. It reaches the model, and so starts more work, only after a resume.
              await resume();
              guard();
              if (request.memory && this.options.memory?.observe) {
                const retained = this.options.memory.observe(work!, request, evidence, this.store.evidence(id));
                if (retained.length) this.store.transaction(() => { const current = this.store.request(id); current.memory!.retained.push(...retained); this.store.save(current); });
              }
              return { content: result.content, isError: evidence.isError };
            } catch (error) {
              const code = safeCode(error);
              this.store.transaction(() => {
                if (slot) this.store.db.query("UPDATE tool_calls SET state='unknown' WHERE id=? AND state='claimed'").run(slot);
                const current = this.store.request(id);
                if (current.state === "running") { current.code = code; this.store.save(current); this.store.event(current, "needs_me", this.clock.now(), code); }
              });
              throw new AppError(code);
            }
          } };
      });
      // The conversation's own durable per-call ceiling applies on every path; MODEL/POLICY limits are separate and also apply.
      const countModelCall = () => this.store.transaction(() => {
        guard("model"); const current = this.store.request(id);
        if (current.modelCalls >= current.authority!.limits.modelCalls) throw new AppError("budget_exhausted");
        current.modelCalls++; this.store.save(current);
      });
      // Only history already included by MEM can contribute data. Recheck
      // publication and require the same protected placement resource and owner.
      const priorTable = !previous && memory && harness?.assistant && this.options.memory?.canCarry &&
          (request.research?.workspace || request.research?.mixed) && !request.computerContinuation ?
        previousTable(ownerInstructionText(request.command.text), prior.flatMap(row => {
          if (!row.memory || !row.authority || !row.result || row.state !== "completed" || row.code ||
              !(row.research?.workspace || row.research?.mixed) || row.fileInputs || row.group || row.routine || row.delegation ||
              row.actions.length || row.clarifications || row.skillUses?.length || row.githubTarget ||
              row.authority.policyRevision !== request.authority!.policyRevision || row.authority.purposeId !== request.authority!.purposeId ||
              canonical(row.authority.resources) !== canonical(request.authority!.resources)) return [];
          try { this.publication(row); return [ownerInstructionText(row.command.text)]; } catch { return []; }
        })) : undefined;
      const answer = harness ? await harness.run({ stage, ...(timing ? {transportEvent:timing.transportEvent} : {}), work: work!, request, history, priorTable, memory: omitMemory ? undefined : memory?.section,
        ...(previous ? { previousAnalysis: {parameters:previous.parameters, observed:previous.observed} } : {}),
        ...(publicTools ? { tools: { definitions, public: publicTools } } : research ? { tools: { definitions, research } } : (coordinate || borrowed?.length) && definitions.length ? { tools: { definitions } } : {}),
        signal: abort.signal, previousPin, continuationSection, screenOutcomes, resume, guard: () => settle("model") }) : null;
      limited = !!answer?.note;
      stage("verification");
      const findings = research?.finish(answer!.text);
      const output = harness ? { text: [answer!.note, findings?.text ?? answer!.text].filter(Boolean).join("\n\n"), usage: null } : this.options.runWork ? await this.options.runWork({ work: work!, request, definitions, memorySection: memory?.section, continuationSection, screenOutcomes, signal: abort.signal, guard: () => guard("model"), countModelCall, observeInput, steering }) : await runConversation({ directory: this.options.nativeDirectory, request, definitions, memorySection: memory?.section, continuationSection, screenOutcomes, signal: abort.signal, clock: this.clock, scripted: this.options.model, steering, ...(this.options.routeAuth ? { routeAuth: this.options.routeAuth } : {}),
        guard: () => guard("model"),
        // Usage evidence is kept on a failed run too; publication below still requires completion.
        onUsage: usage => this.store.transaction(() => { const current = this.store.request(id); current.usage = usage; this.store.save(current); }),
        reserveModel: () => this.store.transaction(() => {
          guard("model"); const current = this.store.request(id);
          if (current.modelCalls >= current.authority!.limits.modelCalls) throw new AppError("budget_exhausted");
          const reservation = this.options.policy.reserveModel(work!, `${id}_model_${current.modelCalls + 1}`);
          current.modelCalls++; this.store.save(current); return reservation;
        }), correlated: (sessionId, branchId) => {
          this.store.db.query("INSERT INTO native_sessions VALUES (?,?,?,?)").run(id, "work", sessionId, branchId);
        } });
      await resume();
      stage("publication");
      const publish = (): undefined => this.store.transaction(() => {
        guard("publication"); const current = this.store.request(id), evidence = this.store.evidence(id);
        if (current.code) throw new AppError(current.code);
        const completionHold = tools?.completionHold?.(); if (completionHold) throw new AppError(completionHold);
        if (findings) content(output.text, current.authority!.limits.outputBytes);
        if (findings?.excerptStart && !findings.partial && current.fileInputs?.length &&
            current.intent.scope?.access === "read" && !current.actions.length)
          current.excerptStart = findings.excerptStart;
        if (!(harness && current.delegation) && current.intent.kind !== "answer" && !evidence.some(item => !item.isError)) throw new AppError("result_unavailable");
        if (current.fileInputs) current.artifacts = this.options.files!.complete(work!, current, evidence);
        if (harness?.assistant) {
          const checks = [...answer?.checks ?? [], ...research?.checks?.() ?? []];
          if (current.artifacts?.length) checks.push("artifact_readback");
          if (checks.length) current.checks = checks;
          if (current.memory && !findings?.partial && !answer?.partial) {
            const table = research?.snapshot?.();
            if (table) {
              current.publicTable = table;
              current.parameters = analysisParameters(current.command.text, previous?.parameters);
            }
          }
        }
        if (current.memory) {
          const lesson = harness?.assistant ? methodObservation(current, evidence, !!(findings?.partial || answer?.partial)) : undefined;
          const retained = this.options.memory?.complete(work!, id, output.text, lesson);
          if (retained?.length) current.memory.retained.push(...retained);
        }
        if (current.memory && current.artifacts?.length) this.options.memory?.artifacts?.(work!, id, current.artifacts);
        if (timing) current.harnessTiming = timing.finish();
        current.state = "completed"; current.code = current.intent.hold ? "owner_start_required" : findings?.partial || answer?.partial ? "partial_result" : null; current.result = output.text; current.usage = output.usage; current.revision++;
        this.store.save(current); this.options.screenOutcomes?.delivered(current); this.store.event(current, "result", this.clock.now());
        if (current.code) this.store.event(current, "needs_me", this.clock.now(), current.code);
        this.options.beforeCommit?.();
        return undefined;
      });
      if (harness) await answer!.publish(publish);
      else publish();
    } catch (error) {
      this.store.transaction(() => {
        const current = this.store.request(id);
        if (current.state === "stopped" || current.state === "completed") return;
        current.state = "held";
        if (timing) current.harnessTiming = timing.finish();
        current.code = this.options.harness?.assistant && research && !research.effectsKnown()
          ? "reconciliation_required" : current.code ?? (limited ? "harness_budget_exhausted" : safeCode(error));
        current.revision++;
        this.store.save(current); this.store.event(current, "needs_me", this.clock.now(), current.code);
      });
      abort.abort();
    } finally {
      if (timer) clearTimeout(timer);
      abort.signal.removeEventListener("abort", cancelTools);
      await cancel;
      try { await tools?.close(); } catch { /* Adapter retains unsettled capacity; no retries or raw diagnostics. */ }
      this.options.memory?.release(id);
      this.#running.delete(id);
      try { this.#closeSteers(id, steerReport); } catch { /* Steers keep their stored state; a later boot settles them. */ }
      if (this.#owners.get(id)?.commandId === registration?.commandId) this.#owners.delete(id);
    }
  }
  /** Claims one queued delegated child and admits it under current policy inside its pin; a refusal blocks it. */
  private admitDelegation(id: string, actor: OwnerActor | undefined): ConversationRequest {
    const current = this.store.request(id);
    if (current.state !== "queued" || !current.delegation) throw new AppError("already_claimed", 409);
    if (!actor) throw new AppError("authentication_required", 401);
    this.owner(actor, current);
    const pin = current.delegation;
    let code: string | null = null;
    try {
      if (this.store.request(pin.parentRequestId).state !== "running") throw new AppError("parent_unavailable", 409);
      this.options.admitConversation?.(current.receipt.conversationId);
      const decision = this.options.policy.admit(actor, current.command, current.intent, { imageInputs: 0, ownerMessage: false, delegation: { ...pin.limits, ...(pin.selection ? { selection: pin.selection } : {}) } });
      if (decision.state !== "admitted") code = safeCodes.has(decision.code) ? decision.code : "policy_match_required";
      else {
        const admitted = authority(decision.authority);
        if (admitted.purposeId !== pin.purposeId || admitted.resources.some(resource => !pin.resourceIds.includes(resource))) throw new AppError("outside_scope");
        current.authority = admitted; current.state = "running";
      }
    } catch (error) { code = safeCode(error); }
    if (code) { current.state = "blocked"; current.code = code; }
    current.revision++; this.store.save(current);
    this.store.event(current, current.state === "running" ? "progress" : "stopped", this.clock.now(), current.code);
    this.options.beforeCommit?.();
    return current;
  }
  private interpretationContext(request: ConversationRequest, work: WorkContext, origin: Map<object, string>): { messages: { role: "owner" | "assistant"; text: string }[]; fragments: { id: string; text: string }[]; predecessor?: string } {
    const context: { role: "owner" | "assistant"; text: string }[] = []; let bytes = 0;
    const fragments: { id: string; text: string }[] = [];
    if (request.interpretationRequest.requestId !== request.command.requestId) context.push({ role: "owner", text: request.command.text });
    const cutoff = request.contextSequence ?? this.store.db.query<{ sequence: number }, [string]>("SELECT min(sequence) AS sequence FROM events WHERE request_id=? AND kind='received'").get(request.receipt.rootRequestId)!.sequence;
    const prior = this.store.db.query<{ id: string; command_json: string }, [string, string, string]>(`SELECT r.id,c.command_json FROM commands c JOIN requests r ON r.id=c.root_id
      WHERE json_type(r.record_json,'$.computerContinuation') IS NULL AND r.conversation_id=? AND c.rowid<(SELECT rowid FROM commands WHERE id=?) AND r.id<>? ORDER BY c.rowid DESC LIMIT 8`).all(request.receipt.conversationId, request.interpretationRequest.requestId, request.receipt.rootRequestId);
    let predecessor: string | undefined, boundary = false;
    const provider = (value: ConversationRequest) => (value.authority ?? value.interpretation?.authority)?.route.provider;
    for (const row of prior) {
      if (boundary) break;
      const value = this.store.request(row.id);
      // CLAUDE16-03: nobody confirms a recipient at each run of a routine. It reads only what its own provider already had.
      if (request.routine && provider(value) !== provider(request)) continue;
      boundary = !!this.options.harness?.assistant && freshTopic(value.command.text);
      if (value.owner.id !== request.owner.id || value.owner.generation !== request.owner.generation) continue;
      // Older file commands keep their frozen memory/history fence. New file-aware history is admitted
      // only with an existing current packet, precise ancestry and a final per-send disclosure check.
      if (value.fileInputs && (!value.fileMemory || !this.options.memory?.fileContract)) continue;
      // A fresh harness answer may consume only history whose original memory dependency we can carry.
      const personal = this.options.harness?.assistant && !request.group && !request.delegation && !request.routine;
      if (personal && (value.group || value.delegation || value.routine || value.decision || value.githubTarget)) continue;
      const sameFiles = personal && value.fileMemory && (!value.fileInputs?.length || request.fileMemory &&
        canonical(value.fileInputs) === canonical(request.fileInputs ?? []));
      if (this.options.harness && (!value.memory || !this.options.memory?.guardHistory || value.fileInputs && !sameFiles)) continue;
      const ownerCommand = JSON.parse(row.command_json) as ConversationCommand;
      if (this.options.memory && (!this.options.memory.allowHistory(ownerCommand.requestId, ownerCommand.text) || !this.options.memory.allowHistory(row.id, ownerCommand.text))) continue;
      if (value.memory && this.options.memory?.history && !this.options.memory.history(work, row.id, ownerCommand.text)) continue;
      if (value.fileInputs && !value.memory) continue;
      const next: { role: "owner" | "assistant"; text: string }[] = [{ role: "owner", text: ownerCommand.text }];
      // Only a published answer may enter context. A public lookup contributes its
      // final answer, never the raw page, research prompt or an execution receipt.
      const answeredBefore = this.store.db.query<{ sequence: number }, [string, number]>("SELECT sequence FROM events WHERE request_id=? AND kind='result' AND sequence<? LIMIT 1").get(row.id, cutoff);
      const reads = value.toolCalls > 0 && value.intent.kind === "answer" && !value.group && !value.delegation &&
        !value.routine && !value.authority?.resources.length && this.options.harness?.publicTools ? this.store.evidence(row.id) : [];
      const publicOnly = reads.length === value.toolCalls && reads.every(item => ["jit_search", "jit_open", "jit_find_in_page"].includes(item.tool));
      if (value.intent.kind === "answer" && publicOnly && value.result && answeredBefore) {
        try { this.publication(value); next.push({ role: "assistant", text: value.result }); }
        catch { /* Withdrawn/unpublishable retained answers are not interpretation context. */ }
      }
      if (personal && value.state === "completed" && answeredBefore && value.research &&
          (!value.actions.length || value.research.report && value.artifacts?.length) &&
          !value.skillUses?.length && (!value.code || value.code === "partial_result")) {
        try {
          this.publication(value);
          // Keep detailed observations inside the original resource boundary.
          // A follow-up can refer to the delivered artifact, never open or re-send it from history.
          if (row === prior[0] && value.research.workspace === "execute") predecessor = row.id;
          const summary = taskReference(value, this.store.evidence(row.id));
          next.push({role:"assistant", text:summary});
        } catch { continue; }
      }
      if (personal) for (const item of next) item.text = compactReference(item.text, item.role === "owner" ? 720 : 1500);
      const size = Buffer.byteLength(JSON.stringify(next));
      // Leave room for the owner message and sourced memory in a bounded stdio prompt.
      if (bytes + size > (this.options.harness ? 4096 : 16384)) continue;
      bytes += size; context.unshift(...next);
      for (const item of next) origin.set(item, row.id);
      if (value.memory && this.options.memory?.guardHistory) fragments.push({ id: row.id, text: ownerCommand.text });
    }
    return { messages: context, fragments, ...(predecessor && fragments[0]?.id === predecessor ? {predecessor} : {}) };
  }
  /** Graceful stop fences late publication and waits before closing the protected store. */
  async shutdown(): Promise<void> {
    this.#closing = true;
    for (const abort of this.#running.values()) abort.abort();
    await this.#draining;
  }
}
