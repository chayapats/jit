import type { HostClock, HostRunUsage, Model, ToolDefinition } from "schway/host";
import type { ActionRef, ActionSlip, ApprovalInput, Observation, PendingDecisionInput } from "../policy";
import type { FileArtifact, FileReceipt, FileReference } from "../../s16/files/types";
import type { FileSourcePin } from "../file-lineage";
import type { ModelStepSteering } from "../model/types";

/** Authenticated ordinary text only. Attachments/history are data supplied separately by trusted adapters. */
export interface ConversationTextCommand {
  contract: "s15-conversation/v1";
  requestId: string;
  conversationId: string;
  text: string;
  continuation: { requestId: string; revision: number } | null;
  /** The model provider that the owner confirmed for this conversation's earlier messages, in the press that sent this one. */
  reviewed?: "codex" | "claude";
}
/** Explicit file-bearing ingress. Only immutable ready receipts are accepted; bytes confer no authority. */
export interface ConversationFileCommand extends Omit<ConversationTextCommand, "contract" | "continuation"> {
  contract: "s16-conversation/v2"; continuation: null; choice?: import("../../s16/client/chat-models").ChatChoice; files: readonly FileReference[];
}
/** A per-message narrowing of an already approved S16 subscription. Never a Bot or standing-policy edit. */
export interface SelectedChatCommand extends Omit<ConversationTextCommand, "contract" | "continuation"> {
  contract: "s16-selected-chat/v1"; continuation: null; web?: "public-query/v1"; choice: import("../../s16/client/chat-models").ChatChoice;
}
export type ConversationCommand = ConversationTextCommand | ConversationFileCommand | SelectedChatCommand;
/**
 * `s16-conversation-steer/v1` (CHAT16-02): authenticated owner text that steers one unfinished request (`target`, its
 * root request ID) in the same conversation. It is owner input inside that request's frozen scope and never decides a
 * held action.
 */
export interface ConversationSteerCommand { contract: "s16-conversation-steer/v1"; requestId: string; conversationId: string; target: string; text: string }
/**
 * Durable steer lifecycle. `queued`: stored, not yet handed to the live run. `sent`: accepted by the run, waiting for its
 * next boundary. `applied`: committed into the run's native history. `resubmitted`: delivered instead as exactly one
 * ordinary follow-up message (`followUp`). `unapplied`: never applied and not resubmitted (no live owner registration,
 * for example after a restart); the owner can send it again. `uncertain`: the run may have recorded it, so it is never
 * resubmitted automatically.
 */
export type ConversationSteerState = "queued" | "sent" | "applied" | "resubmitted" | "unapplied" | "uncertain";
/** Current disposition of one steer command; a repeated request ID returns the same steer's current state. */
export interface ConversationSteerReceipt { contract: "s16-conversation-steer-receipt/v1"; requestId: string; conversationId: string; target: string; state: ConversationSteerState; followUp: string | null }
/** Owner projection of one steer: the owner's own text and its current disposition. */
export interface ConversationSteer { id: string; target: string; text: string; state: ConversationSteerState; followUp: string | null; at: number }
/** Exact owner decision posted from a reviewed slip. It names one action revision and hash; it is never model output. */
export interface ConversationDecisionCommand {
  contract: "s15-conversation-decision/v1";
  requestId: string;
  conversationId: string;
  action: ActionRef;
  decision: "approve" | "deny";
}
/** Grounded in original owner bytes before any model call; acceptance and proposals confer no work authority. */
export interface ConversationIntent {
  kind: "answer" | "accept" | "inspect" | "execute" | "ambiguous";
  subject: string | null;
  instruction: string;
  /** Frozen before tools; later model/tool/source output can only narrow this ceiling. */
  scope?: ConversationScope;
  /** Known owner condition/mixed scope permits evaluation reads only, pending an explicit owner start. */
  hold?: "conditional" | "mixed_scope";
}
/** Structured isolated interpretation is an untrusted proposal within the current approved catalog. */
export interface ConversationScope { purposeId: string; resourceIds: string[]; access: "read" | "reversible_write" | "effect" }
/**
 * `s16-routine-run/v1`: protected routine occurrence pin, set only by the routine service through
 * `ConversationApplication.submitRoutine`. Interpretation is narrowed to this owner-confirmed purpose,
 * resources and access ceiling; the occurrence text never decides a held action. It confers no authority:
 * admission still runs under current standing policy.
 */
export interface ConversationRoutinePin { contract: "s16-routine-run/v1"; routineId: string; occurrenceId: string; purposeId: string; resourceIds: string[]; access: ConversationScope["access"]; quiet: boolean }
/**
 * `s16-delegation-run/v1` (DELEG16-01, ADR 0088): protected pin of one Bot-to-Bot assignment, set only by
 * `ConversationApplication.submitDelegation`. The child runs inside its parent's frozen purpose, resources and access
 * ceiling with the finite slice charged to the parent; the task text was written by the assigning Bot, so it is data
 * inside that scope and never decides a held action. A child has no interpretation call, no memory and no further
 * delegation. `peer` runs as another enabled persistent Bot; `temporary` runs as the assigning Bot and is not kept.
 */
export interface ConversationDelegationPin {
  contract: "s16-delegation-run/v1";
  parentRequestId: string; parentConversationId: string; ordinal: number;
  kind: "peer" | "temporary" | "harness"; botId: string; fromBotId: string;
  purposeId: string; resourceIds: string[]; access: ConversationScope["access"];
  limits: { modelCalls: number; toolCalls: number };
  /** Temporary worker only: the parent work's route, kept even if the Bot's route changes meanwhile. */
  selection?: import("../policy").Selection;
  /** TEAM source holding the task text and its privacy ancestry; handed off to the child before its model sends. */
  sourceId: string | null;
}
/** Exact current owner identity returned by the protected authentication service, never by a client body. */
export interface ConversationOwner { id: string; generation: number }
/** Persisted authority reference is data. Only the owning policy service can open a live work context. */
export interface ConversationAuthority {
  id: string;
  purposeId: string;
  policyRevision: number;
  resources: readonly string[];
  route: { provider: import("../model/types").ApprovedModelRoute["provider"]; model: string };
  limits: { modelCalls: number; toolCalls: number; outputBytes: number; activeMs: number };
}
/** Policy-only consumer seam. Implementations authenticate/revalidate and reserve finite costs outside the guest. */
export interface ConversationPolicy<OwnerActor, WorkContext> {
  requireOwner(actor: OwnerActor): ConversationOwner;
  /** Preapproved inference-only scope, before any retrieval or tools. Missing finite authority holds. */
  prepareInterpretation(actor: OwnerActor, request: ConversationCommand, /** A routine keeps the model of its own review. */ routine?: boolean):
    | { state: "admitted"; authority: ConversationAuthority; purposes: readonly string[]; resources: readonly string[] }
    | { state: "held"; code: string };
  /** Synchronous idempotent admission under current policy. Reads is a trusted accepted-image count
   * for capacity calculation, not model input, new permission or an override of the owner ceiling. */
  admit(actor: OwnerActor, request: ConversationCommand, intent: ConversationIntent, reads?: { imageInputs: number; workingScreen?: boolean; /** AUTH16-01: true only for a live owner message (not a routine occurrence). */ ownerMessage?: boolean; /** A routine keeps the model of its own review. */ routine?: boolean;
    /** DELEG16-01: the finite slice a delegated child was charged to its parent; it caps the child's own limits. */ delegation?: { modelCalls: number; toolCalls: number; /** A temporary worker's parent route. */ selection?: import("../policy").Selection } }):
    | { state: "admitted"; authority: ConversationAuthority }
    | { state: "held" | "proposed"; code: string };
  /** Reopens work authority only; it cannot reconstruct a claimed model/tool dispatch after process loss. */
  open(authority: ConversationAuthority): WorkContext;
  guard(work: WorkContext, stage: "model" | "tool" | "publication"): void;
  /** Charge each actual physical stream, including Schway retries/compaction; never refund unknown usage. */
  reserveModel(work: WorkContext, slot: string): { settle(): void };
  /** Protected owner projections/decisions only. Models and tool closures never receive these methods. */
  actionSlips?(actor: OwnerActor, actions: readonly ActionRef[]): ActionSlip[];
  decidePending?(actor: OwnerActor, input: PendingDecisionInput): void;
  decideAction?(actor: OwnerActor, input: ApprovalInput): void;
  dispatchAction?(authority: ConversationAuthority, action: ActionRef): Promise<Observation>;
  stopWork?(actor: OwnerActor, authority: ConversationAuthority, requestId: string): void;
}
/** A registry entry authored by trusted host code. Model tool hints cannot set its access class. */
export interface ConversationTool {
  access: "read" | "reversible_write" | "effect";
  /** The protected source permits a same-Bot helper to borrow this read while its parent is waiting. */
  delegateRead?: true;
  definition: ToolDefinition;
  /** Host-owned bounded evidence projection; outputHash still binds the complete actual tool response. */
  evidenceContent?: (content: string) => string;
}
/** Work-scoped VM/broker session. Its tools must guard actual I/O after waits and retain their own effect claims. */
export interface ConversationTools {
  /** Optional placement snapshot for the first owner-bound S16 navigation only. */
  initialBrowserGeneration?: number;
  /** Optional host-only dispatcher bound to this exact enrolled guest. Never in the provider catalog. */
  visual?: import("../../s16/assistant/computer-use").VisualPort;
  native?(task: import("../../s16/assistant/native").NativeTask): Promise<void | "draft_unfocused">;
  tools: readonly ConversationTool[];
  /** Host-observed routine handoff; model text and tool-result JSON cannot set this hold. */
  completionHold?(): string | null;
  /** Narrow cleanup only; return does not certify VM/process/effect settlement. */
  cancel(): Promise<void>;
  close(): Promise<void>;
}
/** Trusted VM/broker factory; there is no host-local backend fallback or dynamically installed model tool. */
export interface ConversationToolPort<WorkContext> {
  open(work: WorkContext, input: { request?: { requestId: string; conversationId: string; routine?: boolean }; mode: "inspect" | "execute"; signal: AbortSignal; guard: () => void; onAction?: (action: ActionRef) => void }): Promise<ConversationTools>;
}
/** Stable receipt acknowledges one durable ingress identity, independently of execution or completion. */
export interface ConversationReceipt { contract: "s15-conversation-receipt/v1"; requestId: string; rootRequestId: string; conversationId: string; receivedAt: number }
/** One protected continuation attempt of existing work, never a new owner message or another work grant. */
export interface ConversationComputerContinuation {
  contract: "s16-computer-continuation/v1"; cardId: string; sourceRequestId: string; originalRequestId: string;
  vmId: string; generation: number;
  /** Exact earlier request contexts whose evidence may enter this attempt; checked again before each send. */
  evidenceRequests: string[];
}
/** Control events contain no model/tool payload; result content is read through a fresh publication guard. */
export interface ConversationEvent {
  sequence: number; requestId: string; conversationId: string; at: number;
  kind: "received" | "admitted" | "progress" | "needs_me" | "evidence" | "result" | "stopped" | "decision" | "steer";
  code: string | null;
}
/** A service-observed tool invocation, never a model-authored citation or claim of success. */
export interface ConversationEvidence { kind?: "input"; id: string; tool: string; inputHash: string; outputHash: string; content: string; isError: boolean; at: number }
/** Durable request lifecycle. Claimed interrupted work is reconcile-only and is never automatically replayed. */
export interface ConversationRequest {
  /** Monotonic owner control revision, independent of progress events. No owner proof is persisted. */
  control?: { version: number; paused: boolean };
  group?: { revision: number; botId: string; dependencies: string[] };
  /** A snapshot of the owner's explicit choice. It confers no execution or publication authority. */
  githubTarget?: { repository: import("../github/types").GithubRepository; issue: number | null;
    mode: "select" | "inspect" | "pr"; follow: boolean; vm: string };
  /** Guarded imported know-how dependencies; no pin is owner or execution authority. */
  skillUses?: import("../../s16/skills/types").SkillUse[];
  receipt: ConversationReceipt; command: ConversationCommand; owner: ConversationOwner;
  /** Latest immutable owner command, distinct from the root command when filling a material hold. */
  interpretationRequest: ConversationCommand;
  revision: number; intent: ConversationIntent;
  state: "accepted" | "proposed" | "held" | "queued" | "running" | "completed" | "blocked" | "reconcile_only" | "stopped";
  code: string | null; authority: ConversationAuthority | null;
  phase: "interpretation" | "work" | "decision";
  interpretation: { authority: ConversationAuthority; purposes: readonly string[]; resources: readonly string[] } | null;
  interpretationCalls: number;
  /** At most four owner clarification continuations; absent fields denote an older retained request. */
  clarifications?: number;
  /** Each admitted interpretation has one fresh native session and one physical model-call claim. */
  interpretationAttempt?: number;
  interpretationCallAttempt?: number;
  /** Durable ingress event sequence: interpretation cannot use subsequently authored context. */
  contextSequence?: number;
  memory?: { retained: { id: string; kind: "fact" | "inference"; category: string; source: { kind: string; id: string; conversationId: string | null; at: number } }[] };
  inputEvidence?: ConversationEvidence[];
  /** ADR 0092: the exact outcome cards carried by this run, saved before its model call. */
  screenOutcomeCards?: string[];
  /** CONT16-01: fresh request/attempt under the original work authority, affinity and charged allowance. */
  computerContinuation?: ConversationComputerContinuation;
  /** Finite diagnostic markers only. Never record a prompt, remote identifier or provider error. */
  harnessStage?: HarnessStage;
  harnessTiming?: import("../../s16/assistant/timing").HarnessTiming;
  /** Public scalar rows only, under this published request's memory lineage. */
  parameters?: import("../../s16/assistant/analysis-context").ParametersState;
  publicTable?: import("../../s16/assistant/series").PublicTable;
  launchRetries?: number;
  /** The specific observation verified by the host. Never a judgment of overall task correctness. */
  checks?: HarnessCheck[];
  /** The research profile also depends on current DATA15 observations when file memory is off. */
  research?: { report: boolean; desktop?: true; mixed?: true; computer?: import("../../s16/assistant/computer-plan").ComputerPlan; workspace?: "inspect" | "execute" };
  fileInputs?: FileReceipt[];
  /** Frozen ingress semantics; enabling memory later never promotes previously accepted file work. */
  fileMemory?: "s16-file-memory/v1";
  artifacts?: FileArtifact[];
  /** Present only on a routine occurrence; the original pin is immutable for the request's lifetime. */
  routine?: ConversationRoutinePin;
  /** Present only on a delegated child; immutable for the request's lifetime. */
  delegation?: ConversationDelegationPin;
  /** Cosmetic owner choice on this turn. A later message makes the conversation recent again. */
  hiddenFromRecent?: true;
  /** UTF-16 boundary of host-verified excerpts in a completed read-only file summary. */
  excerptStart?: number;
  modelCalls: number; toolCalls: number; result: string | null; usage: HostRunUsage | null;
  /** Usage evidence of the latest interpretation run, kept on failure too. Absent before MODEL15-02. */
  interpretationUsage?: HostRunUsage;
  actions: ActionRef[];
  /** Owner-only exact decision/dispatch. It cannot resume a model loop or grant another purpose. */
  decision: { action: ActionRef; decision: "approve" | "deny"; expiresAt: number; observation: Observation | null } | null;
  /** Full typed decision fingerprint; retries cannot reinterpret a changed revision/hash as the old vote. */
  decisionCommandHash?: string;
}
/** Optional protected sourced-memory integration. Model/retrieval data can never enter interpretation authority. */
export interface ConversationMemoryPort<WorkContext> {
  fileContract?: "s16-file-memory/v1";
  dataContract?: "s16-data-memory/v1";
  prepare(work: WorkContext, request: ConversationRequest, ingress?: { receivedAt: number; personalAssistant?: true; priorRequests?: readonly ConversationRequest[] }): { section: string; retained: NonNullable<ConversationRequest["memory"]>["retained"] };
  guard(work: WorkContext, requestId: string): void;
  observe?(work: WorkContext, request: ConversationRequest, evidence: ConversationEvidence, observations?: readonly ConversationEvidence[]): NonNullable<ConversationRequest["memory"]>["retained"];
  complete(work: WorkContext, requestId: string, text: string, method?: string): NonNullable<ConversationRequest["memory"]>["retained"] | void;
  artifacts?(work: WorkContext, requestId: string, artifacts: readonly FileArtifact[]): void;
  allowHistory(requestId: string, originalText: string): boolean;
  /** Pure preflight on the narrower work actor, before any selected history enters the work turn. */
  canCarry?(work: WorkContext, requestId: string): boolean;
  history?(work: WorkContext, requestId: string, originalText: string): boolean;
  guardDataHistory?(work: WorkContext, fragments: readonly { id: string; text: string }[]): import("../policy").Ref[];
  guardHistory?(work: WorkContext, fragments: readonly { id: string; text: string }[]): FileSourcePin[];
  release(requestId: string): void;
}
/** A per-work collection of protected observations. No provider JSON can add a tool. */
export interface ResearchTools extends ConversationTools {
  /** Optional exact desktop operation. Call only via the admitted, receipt-recording tool. */
  localDesktop?(call: (args: Record<string, unknown>) => Promise<string>): Promise<void>;
  bind(guard: () => void): void;
  /** Remaining per-turn allowance after registration and prompt, before any screen operations. */
  screenBudget?(calls: number, bytes: number, remainingMs: () => number): void;
  /** Only validated, selected pixels may accompany a tool response. */
  images(): readonly string[];
  /** Only queried after finish, before the guarded publication commit. */
  checks?(): HarnessCheck[];
  /** Optional owner-named target for the already admitted write and read tools. */
  csvOutput?: string;
  snapshot?(): import("../../s16/assistant/series").PublicTable | undefined;
  /** Host-generated results cite actual observations and distinguish held and failed effects. */
  finish(raw: string): { text: string; partial: boolean; excerptStart?: number };
  effectsKnown(): boolean;
}

/** Protected tools selected for non-coding harness work. Never opens the legacy tool catalog. */
export interface ResearchPort<WorkContext> {
  /** A separate read-then-report instruction requires a selected personal attachment. */
  report(text: string, attached?: boolean): boolean;
  extension?(text: string): (import("../../s16/assistant/extensions").Extension & { run: boolean }) | null;
  connected?(text: string): boolean;
  requiresEvidence(text: string): boolean;
  guard(work: WorkContext): void;
  open(work: WorkContext, request: ConversationRequest, input: Parameters<ConversationToolPort<WorkContext>["open"]>[1],
    observe: (evidence: ConversationEvidence) => void,
    analysis?: import("../../s16/assistant/analysis-context").AnalysisContext): Promise<ResearchTools>;
}

/** Closed vocabulary for concrete evidence, independent of model-authored answer text. */
export type HarnessCheck = "python_exit" | "command_exit" | "test_exit" | "file_readback" | "artifact_readback" | "page_observed" |
  "screen_change" | "exact_quotes" | "cited_figures" | "decimal_comparison" | "dated_quote";

/** Last boundary reached before a hold, process loss or publication. */
export type HarnessStage = "sources" | "launch" | "handshake" | "turn_ack" | "response" | "tool" | "settlement" | "verification" | "publication";

/** Separately admitted interpretation and work on the protected provider. */
export interface ConversationHarness<WorkContext> {
  readonly selectable?: boolean;
  /** Direct replies cannot acquire work resources, even when a model proposes an action. */
  readonly assistant?: boolean;
  workspaceReady?(): boolean;
  /** False while no provider slot is free for a helper. Checked before a helper's request exists. */
  helperSlot?(): boolean;
  /** Isolated interpretation is available on the enrolled assistant with a working screen. */
  readonly computerRouting?: boolean;
  /** Optional, read-only tools for an enrolled direct answer. No work resources or VM lease. */
  publicTools?(message: string): import("../../s16/assistant/public-tools").PublicTools | undefined;
  /** Borrow only the live parent's admitted reads. Child calls still pass through CHAT's own journal. */
  assignmentReads?(request: ConversationRequest, work: WorkContext): readonly ConversationTool[];
  /** Pin an explicit workspace request to the same model before the independent work admission. */
  workspaceScope?(work: WorkContext): { resource: string; pin: string };
  run(input: {
    work: WorkContext; request: ConversationRequest; signal: AbortSignal;
    history: readonly { role: "owner" | "assistant"; text: string }[];
    memory?: string | undefined;
    /** Authority check for this turn. It keeps passing while a sent turn settles under an owner pause. */
    guard(payload: string): void;
    /** Waits while the owner holds this work. Await it before a provider turn starts. */
    resume?(): Promise<void>;
    transportEvent?(event: import("../../s16/harness/session").TransportEvent): void;
    stage?(value: HarnessStage, retry?: boolean): void;
    computerSelection?: true;
    previousPin?: string | undefined;
    previousAnalysis?: Omit<import("../../s16/assistant/analysis-context").AnalysisContext,"table">;
    priorTable?: ReturnType<typeof import("../../s16/assistant/continuity").previousTable>;
    continuationSection?: string | undefined;
    screenOutcomes?: readonly import("../../s16/computers/needs-you-types").ComputerScreenOutcome[] | undefined;
    tools?: { definitions: readonly ToolDefinition[]; research?: ResearchTools; public?: import("../../s16/assistant/public-tools").PublicTools };
  }): Promise<{ text: string; pin: string; partial?: boolean; /** Host text to show before the result of the tool port. */ note?: string; checks?: HarnessCheck[]; publish(write: () => undefined): Promise<void> }>;
}

export interface ConversationOptions<OwnerActor, WorkContext> {
  /** Selected S16 composition. Owns both phases and never hands off to the legacy tool loop. */
  harness?: ConversationHarness<WorkContext>;
  research?: ResearchPort<WorkContext>;
  /** Explicit owner-selected repository work. No generic tool loop is opened on this path. */
  coding?: {
    target(text: string, prior?: ConversationRequest["githubTarget"]): ConversationRequest["githubTarget"];
    progress(workId: string): ReturnType<import("../github/service").GithubService["chatProgress"]>;
    repairAction(workId: string): ActionRef | null;
    run(input: { owner: OwnerActor; work: WorkContext; request: ConversationRequest; signal: AbortSignal;
      approved?: ActionRef; previousPin: string | undefined; guard(): void; onAction(ref: ActionRef): void;
    }): Promise<{ text: string; follow?(): Promise<void> }>;
  };
  policy: ConversationPolicy<OwnerActor, WorkContext>;
  tools: ConversationToolPort<WorkContext>;
  nativeDirectory: string;
  memory?: ConversationMemoryPort<WorkContext>;
  files?: ConversationFilePort<OwnerActor, WorkContext>;
  clock?: HostClock;
  model?: Model;
  /** Optional separate scripted interpreter; production uses the preapproved public host auth route. */
  interpreterModel?: Model;
  /** Credential owner for CHAT's route hosts: the composition passes its one process credential lifecycle, so CHAT
   * and MODEL15 renewals on the same store share one single-flight token request. */
  routeAuth?: Pick<import("schway/host").HostAuthSelection, "store" | "lifecycle" | "fetch">;
  /** Privacy-only check before the public interpreter stream; it grants no tools or execution scope. */
  guardInterpretation?: (work: WorkContext, request: unknown, files?: readonly FileSourcePin[], data?: readonly import("../policy").Ref[]) => void;
  /** Protected MODEL15 composition for work execution. Interpretation remains isolated and tool-free. */
  /** `countModelCall` must run before every model stream: it enforces and durably counts `limits.modelCalls`. */
  runWork?: (input: { work: WorkContext; request: ConversationRequest; definitions: readonly ToolDefinition[]; memorySection: string | undefined; continuationSection?: string | undefined; screenOutcomes?: readonly import("../../s16/computers/needs-you-types").ComputerScreenOutcome[] | undefined; signal: AbortSignal; guard(): void; countModelCall(): void; observeInput(evidence: ConversationEvidence): void; steering: ModelStepSteering }) => Promise<{ text: string; usage: HostRunUsage | null }>;
  /** Picks one carried set before the send; delivery shares only the committed result-publication transaction. */
  /** Every use, later send/tool and publication reacquires the owning imported-data fences. */
  skills?: { guard(work: WorkContext, request: ConversationRequest): void };
  screenOutcomes?: { prepare(request: ConversationRequest): import("../../s16/computers/needs-you-types").ComputerScreenOutcome[]; delivered(request: ConversationRequest): void;
    /** Host scheduling proof. The composition also confirms the original work's durable VM affinity. */
    resumption?(cardId: string): import("../../s16/computers/needs-you-types").ComputerScreenResumption | null };
  /** Most requests that run at once (default 2); one conversation never runs two requests at the same time. */
  maxConcurrentRuns?: number;
  /** DELEG16-01: delegated children run in their own finite pool (default 3) so a waiting parent cannot starve them. */
  maxDelegatedRuns?: number;
  /** DELEG16-01: work sessions of the working computer, read on every scheduling pass. Children run only in sessions
   * no running ordinary request (a waiting parent included) may hold; with none free a new assignment is refused. */
  delegationSessions?: () => number;
  /** BOT16-01 ingress fence: throws when the conversation's Bot is archived or unavailable. Called for every new request. */
  groupTools?: ConversationToolPort<WorkContext>;
  groups?: import("../../s16/bots/groups").GroupDirectory<OwnerActor>;
  useMemory?: (conversationId: string) => boolean;
  admitConversation?: (conversationId: string) => void;
  /** Commit-fault seam for deterministic rollback tests; production leaves it absent. */
  beforeCommit?: () => void;
}
/** Protected file integration. First-slice file work does not retain/retrieve memory or interpreter history. */
export interface ConversationFilePort<OwnerActor, WorkContext> {
  accept(actor: OwnerActor, command: ConversationFileCommand): FileReceipt[];
  guard(work: WorkContext, request: ConversationRequest): void;
  open(work: WorkContext, request: ConversationRequest, input: Parameters<ConversationToolPort<WorkContext>["open"]>[1]): Promise<ConversationTools>;
  complete(work: WorkContext, request: ConversationRequest, evidence: readonly ConversationEvidence[]): FileArtifact[];
}
