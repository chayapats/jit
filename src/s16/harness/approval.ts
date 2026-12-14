import { randomUUID } from "node:crypto";
import type { ActionAdapter, ActionRef, JsonValue, PreparedAction, Ref, WorkActor, WorkPort } from "../../s15/policy";
import { canonical, digest, equal, fail, hash, id, nat, ref, string, unknownUsage, zero } from "../../s15/policy/validation";
import type { HarnessRequest } from "./session";

type Callback = {
  instanceId: string; attemptId: string; threadId: string; turnId: string; rpcId: string | number;
  params: Record<string, unknown>;
  /** The negotiated guest selection is necessary but cannot prove current control of that guest. */
  guest: boolean;
  live(): boolean;
  reply(value: "accept" | "decline"): Promise<void>;
};
const callbacks = new WeakMap<HarnessRequest, Callback>();

/** Protected transport ingress. A copied request, RPC number or saved action cannot recreate the channel. */
export function registerCodexCallback(request: HarnessRequest, callback: Callback): void {
  if (callbacks.has(request)) fail("already_claimed");
  callbacks.set(request, { ...callback, params: structuredClone(callback.params) });
}

type Effect =
  | { kind: "command"; command: string; cwd: string; inputsSha256: string }
  | { kind: "file"; path: string; baseSha256: string; patch: string };

/**
 * The protected host must establish the exact guest-only effect independently of provider text.
 * Return null for opaque inputs, external authority, unverified paths, mutable inputs or a lost lease.
 * A file proof comes from the corresponding fileChange item and an independently observed base.
 */
export interface HarnessReviewScope {
  installationId: string;
  instanceId: string;
  attemptId: string;
  threadId: string;
  turnId: string;
  itemId: string;
  conversationId: string;
  memberRevision: number;
  workspace: Ref;
  leaseId: string;
  recipient: Ref;
  expiresAt: number;
  effect: Effect | null;
}

const commandFields = new Set(["threadId", "turnId", "itemId", "approvalId", "startedAtMs", "kind", "environmentId",
  "command", "cwd", "reason", "commandActions", "availableDecisions", "additionalPermissions",
  "networkApprovalContext", "proposedExecpolicyAmendment", "proposedNetworkPolicyAmendments"]);
const fileFields = new Set(["threadId", "turnId", "itemId", "startedAtMs", "reason", "grantRoot"]);
function exactEffect(request: HarnessRequest, cb: Callback, effect: Effect | null): Effect | null {
  const p = cb.params;
  if (!effect || !cb.guest || p.threadId !== cb.threadId || p.turnId !== cb.turnId || p.itemId !== request.itemId ||
      (p.approvalId ?? null) !== request.callbackId || request.kind !== effect.kind) return null;
  if (effect.kind === "command") {
    if (Object.keys(p).some(key => !commandFields.has(key)) || p.kind !== "command" || p.environmentId !== "guest" ||
        p.command !== effect.command || p.cwd !== effect.cwd || effect.cwd !== "/workspace" ||
        p.networkApprovalContext != null || p.additionalPermissions != null || p.proposedExecpolicyAmendment != null ||
        p.proposedNetworkPolicyAmendments != null || !Array.isArray(p.availableDecisions) ||
        !p.availableDecisions.includes("accept") || !p.availableDecisions.includes("decline") ||
        !/^[a-zA-Z0-9_./-]+(?: [a-zA-Z0-9_./-]+)*$/.test(effect.command)) return null;
    string(effect.command, 4096);
    hash(effect.inputsSha256);
    return { kind: "command", command: effect.command, cwd: effect.cwd, inputsSha256: effect.inputsSha256 };
  }
  if (Object.keys(p).some(key => !fileFields.has(key)) || p.grantRoot != null ||
      !effect.path.startsWith("/workspace/") || effect.path.slice(11).split("/").some(part => !part || part === "." || part === "..") ||
      !effect.patch.trim()) return null;
  hash(effect.baseSha256);
  string(effect.path, 1024);
  string(effect.patch, 16384);
  return { kind: "file", path: effect.path, baseSha256: effect.baseSha256, patch: effect.patch };
}

interface Held {
  workId: string;
  key: string;
  cb: Callback;
  snapshot: () => JsonValue;
  payload: JsonValue;
  resource: Ref;
  recipient: Ref;
  expiry: number;
  blocked: boolean;
  declineOnly: boolean;
  remove(): void;
}

/** Use the existing POLICY ledger for owner receipts, a durable single-use claim and uncertain delivery. */
export function createHarnessApprovalBridge() {
  const held = new Map<string, Held>();
  function match(action: PreparedAction): Held | null {
    const live = held.get(action.id);
    try {
      if (live && !live.blocked && live.workId === action.workId && live.cb.live() &&
          equal(action.payload, live.payload) && equal(action.payload, live.snapshot())) return live;
    } catch { /* A failed observation can never reopen a decision. */ }
    if (live) live.blocked = true;
    return null;
  }
  // prepare() receives a one-use handle synchronously during offer(). No model-addressable proposals.
  let preparing: Held | null = null;
  const adapter: ActionAdapter = {
    id: "s16_harness", version: 1,
    prepare(input, { work, now }) {
      const live = preparing;
      if (!live || work.id !== live.workId || input !== live.key) fail("adapter_unproven");
      preparing = null;
      return { operation: "harness_response", classes: ["ordinary_edit"], resources: [live.resource],
        recipients: [live.recipient], payload: live.payload, fences: [], expiresAt: Math.min(live.expiry, now + 600_000),
        upperBound: { ...zero(), calls: 1 }, impact: "reversible", transaction: null, github: null };
    },
    ownerReview(action) {
      // The first evaluation runs synchronously before prepare() returns an action ID.
      const item = held.get(action.id);
      if (item?.declineOnly && item.cb.live()) return "blocked";
      return match(action) ? "required" : "lost";
    },
    async perform(action, context) {
      const live = match(action);
      if (!live) fail("stale_action");
      return context.commit(live.snapshot(), async () => {
        live.remove();
        await live.cb.reply("accept");
        // This is evidence of a resolved permission request only. Work needs separate effect evidence.
        return { outcome: "succeeded", transportSettled: true, actual: { ...unknownUsage(), calls: 1 },
          evidence: { permissionRequestResolved: true } };
      });
    },
  };

  function offer(input: {
    work: WorkPort; actor: WorkActor; request: HarnessRequest; signal: AbortSignal;
    current(): HarnessReviewScope;
    onAction(ref: ActionRef): void;
  }) {
    const { request, work, actor, signal } = input;
    const callback = callbacks.get(request);
    if (!callback || !callback.live() || signal.aborted || held.size >= 64 || preparing) fail("adapter_unproven");
    const cb = callback;
    callbacks.delete(request);
    const key = randomUUID(), authority = work.guard(actor);
    const scope = structuredClone(input.current());
    function project(s: HarnessReviewScope) {
      id(s.installationId); id(s.conversationId); id(s.leaseId); nat(s.memberRevision); nat(s.expiresAt, true);
      ref(s.workspace); ref(s.recipient);
      const same = cb.instanceId === s.instanceId && cb.attemptId === s.attemptId &&
        cb.threadId === s.threadId && cb.turnId === s.turnId && s.itemId === request.itemId;
      const effect = same ? exactEffect(request, cb, s.effect) : null;
      // Keep arbitrary provider metadata out of the card. Correlate the exact complete request by digest.
      return {
        contract: "s16-harness-review/v1", installationId: s.installationId, conversationId: s.conversationId,
        memberRevision: s.memberRevision, bot: authority.request.bot.id, workspace: s.workspace.id,
        workspaceGeneration: s.workspace.generation, workspaceRevision: s.workspace.revision, leaseId: s.leaseId,
        recipient: s.recipient.id, recipientGeneration: s.recipient.generation, recipientRevision: s.recipient.revision,
        instanceId: cb.instanceId, attemptId: cb.attemptId, threadId: cb.threadId, turnId: cb.turnId,
        itemId: request.itemId, rpcId: cb.rpcId, callbackId: request.callbackId, kind: request.kind,
        expiresAt: s.expiresAt, requestHash: digest("h16.callback.v1", cb.params), effect,
      };
    }
    const payload = project(scope);
    canonical(payload);
    let refId: string | undefined, timer: ReturnType<typeof setInterval> | undefined;
    const remove = () => {
      if (refId) held.delete(refId);
      signal.removeEventListener("abort", decline);
      clearInterval(timer);
    };
    const decline = () => {
      remove();
      if (cb.live()) void cb.reply("decline").catch(() => {});
    };
    const live: Held = {
      workId: authority.id, key, cb, snapshot: () => project(input.current()), payload, blocked: !payload.effect, declineOnly: !payload.effect,
      resource: scope.workspace, recipient: scope.recipient, expiry: scope.expiresAt, remove,
    };
    try {
      preparing = live;
      const { action } = work.prepare(actor, { slot: key, adapter: adapter.id, proposal: key });
      refId = action.id;
      held.set(action.id, live);
      const reference = { id: action.id, actionHash: action.actionHash, revision: action.revision };
      function check() {
        if (!held.has(action.id)) return;
        if (!cb.live()) return remove();
        if (signal.aborted) return decline();
        try {
          const result = work.evaluate(actor, reference);
          if (result.state === "deny" || result.state === "unsupported") decline();
        } catch { decline(); }
      }
      signal.addEventListener("abort", decline, { once: true });
      timer = setInterval(check, 500);
      timer.unref();
      input.onAction(reference);
      return { reference, check };
    } catch (error) {
      decline();
      throw error;
    } finally { preparing = null; }
  }
  return { adapter, offer };
}
