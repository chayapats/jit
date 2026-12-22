import type { DynamicToolCallResponse } from "../../../third_party/codex/types/v2/DynamicToolCallResponse";
import { codexDecisionChannel } from "./decision-channel";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { RequestId } from "../../../third_party/codex/types/RequestId";
import type { ApprovalsReviewer } from "../../../third_party/codex/types/v2/ApprovalsReviewer";
import type { AskForApproval } from "../../../third_party/codex/types/v2/AskForApproval";
import type { SandboxMode } from "../../../third_party/codex/types/v2/SandboxMode";
import type { PermissionGrantScope } from "../../../third_party/codex/types/v2/PermissionGrantScope";
import type { TurnInterruptParams } from "../../../third_party/codex/types/v2/TurnInterruptParams";
import type { TurnStatus } from "../../../third_party/codex/types/v2/TurnStatus";
import type { HarnessEvent, HarnessObservation, HarnessRequest, HarnessScope, HarnessSession, HarnessToolCall } from "./session";
import { checkCodexSelection, codexEnvironments, codexIsolationProfile } from "./isolation";
import { childLines } from "./stdio";
import { codexInitialization, initialRoutingPlan } from "./account-protocol";

type RecordValue = Record<string, unknown>;
const object = (value: unknown): RecordValue => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid_object");
  return value as RecordValue;
};
const id = (value: unknown) => {
  if (typeof value !== "string" || !/^[A-Za-z0-9_.:-]{1,160}$/.test(value)) throw new Error("invalid_id");
  return value;
};
const rpcId = (value: unknown): RequestId => typeof value === "number" && Number.isSafeInteger(value) ? value : id(value);
const policy = {
  approvalPolicy: "on-request" satisfies AskForApproval,
  approvalsReviewer: "user" satisfies ApprovalsReviewer,
  sandbox: "read-only" satisfies SandboxMode,
};
const ignored = new Set([
  "configWarning", "remoteControl/status/changed", "thread/started", "thread/status/changed",
  "thread/readState/changed", "account/rateLimits/updated", "thread/tokenUsage/updated",
  "item/reasoning/summaryTextDelta", "item/reasoning/summaryPartAdded", "item/reasoning/textDelta",
]);
// Older text-only installations can answer without a Code Mode host. Never ignore its loss on a tool turn.
const absentCodeHost = "Code Mode is unavailable because failed to spawn code-mode host /bin/codex-code-mode-host: host executable was not found. Code mode will fail closed; enable `features.code_mode_host` and install `codex-code-mode-host`.";

/** Only the pinned server can reconnect a live turn. Neither error text nor
 * a response from a different thread is evidence of a safe continuation. */
function transientNotice(params: RecordValue) {
  if (params.willRetry !== true || Object.keys(params).length !== 4) return false;
  const error = object(params.error);
  if (typeof error.message !== "string" || error.misalignment != null ||
      error.additionalDetails != null && typeof error.additionalDetails !== "string") return false;
  const info = error.codexErrorInfo;
  if (info === "serverOverloaded" || info === "internalServerError") return true;
  if (!info || typeof info !== "object" || Array.isArray(info)) return false;
  const [key] = Object.keys(info);
  if (!key || Object.keys(info).length !== 1 ||
      !["responseStreamDisconnected", "responseStreamConnectionFailed", "httpConnectionFailed"].includes(key)) return false;
  const details = object(object(info)[key]);
  const status = details.httpStatusCode;
  return Object.keys(details).length === 1 && (status === null || status === 408 ||
    typeof status === "number" && [500, 502, 503, 504].includes(status));
}

// The saved instruction may ask for a literal answer. Keep that text out of
// the classification response until CHAT has checked the proposal and scope.
const interpretationSchema = {
  type: "object", additionalProperties: false,
  properties: {
    intent: { type: "string", enum: ["answer", "accept", "inspect", "execute", "ambiguous"] },
    purposeId: { type: "string" },
    resourceIds: { type: "array", items: { type: "string" } },
    access: { type: "string", enum: ["read", "reversible_write", "effect"] },
    subject: { type: ["string", "null"] },
  },
  required: ["intent", "purposeId", "resourceIds", "access", "subject"],
};

/** Closed diagnostics, independent of the remote exception and any private text. */
export type TransportEvent = "reconnecting" | "provider_error" | "protocol" | "protocol_identity" | "protocol_callback" |
  "protocol_item" | "protocol_terminal" | "protocol_method" | "protocol_reply" | "stream_lost" | "deadline" | "aborted";

/** Trusted host inputs only. The launcher owns qualification of the binary, account and isolated environment. */
export interface CodexAttempt extends HarnessScope {
  readonly child: ChildProcessWithoutNullStreams;
  readonly model: string;
  /** Fixed output shape for the tool-free working-screen selector. */
  readonly computerSelection?: true;
  /** A larger owner message requires a connected workspace with an independently reserved input budget. */
  readonly promptBytes?: 8192 | 24576;
  /** Only for the tool-free proposal before a routine can be admitted. */
  readonly routineInterpretation?: true;
  /** Protected host registrations only. Native execution environments remain empty. */
  readonly tools?: readonly { name: string; description: string; inputSchema: object }[];
  /** One host-guarded, charged observation for an explicitly requested screen read. */
  readonly initialScreen?: () => Promise<string>;
  /** Only a separate, public-only research turn can use the provider's hosted search. */
  readonly publicSearch?: { observed(): void };
  /** Revalidate tool metadata after asynchronous account negotiation, immediately before registration. */
  readonly beforeRegister?: () => void;
  /** Check the same child before each turn. A later account or usage change fences that session. */
  readonly verifyUsage?: (snapshot: RecordValue, rolling: boolean) => void;
  readonly userId: string;
  /** Required by connected chat. Offline protocol canaries may have no workspace binding. */
  readonly connection?: { accountId: string; plan: string; home: string; effort: string };
  readonly cwd: string;
  readonly timeoutMs: number;
  /** Independent startup/acknowledgement deadline, always inside the admitted attempt. */
  readonly startupMs?: number;
  /** Opt-in for the enrolled assistant only. No provider payload crosses this boundary. */
  readonly transportEvent?: (event: TransportEvent) => void;
  readonly onHandshake?: () => void;
  readonly signal: AbortSignal;
}

/**
 * Take ownership of one freshly isolated process. No ambient launcher or model route is installed here.
 * This transport checks the negotiated read-only profile. It cannot certify tool isolation or billing.
 */
export async function openCodexSession(input: CodexAttempt): Promise<HarnessSession> {
  const { signal, instanceId, attemptId, model, userId, cwd, timeoutMs } = input;
  let threadId = "", turnId = "", sequence = 0;
  let dispatched = false, acknowledged = false, started = false, interrupted = false, closed = false;
  let expected = 0, routingReady = false, hostNotice = false;
  let observationsOnly = true;
  let pending: PromiseWithResolvers<void> | undefined;
  const callbacks = new Map<HarnessRequest, RequestId>();
  const seen = new Set<RequestId>();
  const tools = new Set(input.tools?.map(tool => tool.name));
  const calls = new Set<string>();
  const searches = new Map<string, boolean>();
  // Code Mode may issue several independent calls before the first response. Retain
  // exact RPC identities and serialize host dispatch through the event consumer.
  const awaiting: { call: HarnessToolCall; id: RequestId }[] = [];
  const decisions = codexDecisionChannel({ instanceId, attemptId }, send);
  let stream!: ReadableStreamDefaultController<HarnessEvent>;
  const events = new ReadableStream<HarnessEvent>({
    start(controller) { stream = controller; },
    cancel() { return stop(false); },
  }, { highWaterMark: 64 });
  let rejection: TransportEvent = "protocol";
  const channel = childLines(input.child, raw => {
    // Only closed host categories may reach the phase timer. Never log
    // provider methods, arguments, exception strings or identifiers.
    rejection = "protocol";
    try { receive(raw); } catch { fail(); }
    finally { rejection = "protocol"; }
  }, () => fail("stream_lost"));
  let startup = input.startupMs ? setTimeout(() => fail("deadline"), input.startupMs) : undefined;
  const timer = setTimeout(() => fail("deadline"), timeoutMs > 0 && timeoutMs <= 3_600_000 ? timeoutMs : 1);
  const aborted = () => fail("aborted");
  signal.addEventListener("abort", aborted, { once: true });

  let closing: Promise<void> | undefined;
  function stop(complete: boolean) {
    if (!closed) {
      closed = true;
      clearTimeout(timer);
      clearTimeout(startup);
      clearTimeout(flushTimer);
      pendingText = undefined;
      signal.removeEventListener("abort", aborted);
      callbacks.clear();
      const error = new Error(dispatched ? "harness_outcome_unknown" : "harness_unavailable");
      decisions.close(error);
      pending?.reject(error);
      pending = undefined;
      if (complete) stream.close();
      else stream.error(error);
    }
    // A broken child can fail to emit close even after SIGKILL. Returning from
    // cleanup never proves exit. CHAT checks independent process events.
    const exit = channel.close();
    if (!input.startupMs) return exit;
    return closing ??= new Promise<void>(resolve => {
      const wait = setTimeout(resolve, 2000);
      void exit.then(() => { clearTimeout(wait); resolve(); });
    });
  }
  function fail(reason: TransportEvent = rejection) {
    if (!closed) input.transportEvent?.(reason);
    void stop(false);
  }
  function send(frame: unknown) {
    try { channel.write(frame); }
    catch { fail(); }
  }
  function call(n: number, method: string, params: object): Promise<void> {
    if (closed || pending) throw new Error("harness_unavailable");
    const response = Promise.withResolvers<void>();
    pending = response;
    expected = n;
    send({ id: n, method, params });
    return response.promise;
  }
  // A native read can contain hundreds of tiny deltas. Charge contiguous text
  // in bounded chunks before the consumer journals it, preserving item order,
  // callback boundaries and the existing queue limit for distinct events.
  let pendingText: Extract<HarnessObservation, { type: "text" }> | undefined;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let textBytes = 0;
  function flushText() {
    clearTimeout(flushTimer);
    flushTimer = undefined;
    const chunk = pendingText;
    pendingText = undefined;
    textBytes = 0;
    if (chunk && !closed) enqueue(chunk);
  }
  function emit(data: HarnessObservation) {
    if (data.type !== "text") {
      flushText();
      enqueue(data);
      return;
    }
    if (!data.delta.isWellFormed()) throw new Error("invalid_text");
    const size = Buffer.byteLength(data.delta);
    if (pendingText && (pendingText.itemId !== data.itemId || textBytes + size > 2048)) flushText();
    if (!pendingText) {
      pendingText = data;
      flushTimer = setTimeout(() => { try { flushText(); } catch { fail(); } }, 16);
    } else pendingText.delta += data.delta;
    textBytes += size;
    if (textBytes >= 2048) flushText();
  }
  function enqueue(data: HarnessObservation) {
    if ((stream.desiredSize ?? 0) < 1) throw new Error("overflow");
    stream.enqueue({ ...data, instanceId, attemptId, sequence: ++sequence, threadId, turnId });
  }
  function bindTurn(turn: RecordValue) {
    const nativeId = id(turn.id);
    if (!dispatched || (turnId && turnId !== nativeId) || turn.status !== "inProgress") throw new Error("wrong_turn");
    turnId = nativeId;
  }
  function reply(frame: RecordValue) {
    if (!pending || frame.id !== expected || "error" in frame) return fail();
    const value = object(frame.result);
    switch (expected) {
      case 1:
        if (input.connection && value.codexHome !== input.connection.home) return fail();
        if (typeof value.userAgent !== "string" || !value.userAgent.startsWith("jit_h16/0.177.4 ")) return fail();
        break;
      case 2:
        if (input.connection) {
          const routing = object(value.workspaceRouting);
          if (routing.backendOrigin !== "https://chatgpt.com" || routing.accountRoutingOverride !== "NO_CONSTRAINT" ||
              routing.chatgptAccountId !== input.connection.accountId || object(value.account).planType !== input.connection.plan) return fail();
        }
        if (object(value.account).type !== "chatgpt" || value.userId !== userId || value.requiresOpenaiAuth !== true) return fail();
        break;
      case 6:
        if (!input.verifyUsage) return fail();
        input.verifyUsage(value, false);
        break;
      case 3: {
        const thread = object(value.thread), sandbox = object(value.sandbox);
        decisions.select(thread.environments, value.runtimeWorkspaceRoots);
        if (input.verifyUsage && value.serviceTier !== null) return fail();
        if (input.connection && value.reasoningEffort !== input.connection.effort) return fail();
        if (thread.ephemeral !== true || value.model !== model || value.modelProvider !== "openai" ||
            value.cwd !== cwd || value.approvalPolicy !== policy.approvalPolicy ||
            value.approvalsReviewer !== policy.approvalsReviewer || sandbox.type !== "readOnly" ||
            sandbox.networkAccess !== false || !Array.isArray(value.instructionSources) || value.instructionSources.length) return fail();
        checkCodexSelection("interpret", thread.environments, value.runtimeWorkspaceRoots);
        threadId = id(thread.id);
        break;
      }
      case 4:
        bindTurn(object(value.turn));
        acknowledged = true;
        break;
      case 5:
        if (Object.keys(value).length) return fail();
        break;
      default: return fail();
    }
    pending.resolve();
    pending = undefined;
  }
  function receive(raw: unknown) {
    if (closed) return;
    const frame = object(raw);
    if (!("method" in frame)) { rejection = "protocol_reply"; return reply(frame); }
    if (typeof frame.method !== "string" || "result" in frame || "error" in frame) return fail();
    const params = object(frame.params);
    if (input.verifyUsage && frame.method === "account/rateLimits/updated") {
      if ("id" in frame || !dispatched) return fail();
      // Updates within a turn are informational only if they still describe included usage.
      input.verifyUsage(params, true);
      return;
    }
    if (!("id" in frame) && ignored.has(frame.method)) return;
    if (!("id" in frame) && frame.method === "account/updated" && !routingReady && input.connection &&
        (expected === 1 || expected === 2 && pending) && initialRoutingPlan(params) === input.connection.plan) {
      routingReady = true;
      return; // The account reply must still prove the exact user, workspace, plan and origin.
    }
    if (!threadId || params.threadId !== threadId) return fail("protocol_identity");

    if ("id" in frame) {
      rejection = "protocol_callback";
      const kind = frame.method === "item/commandExecution/requestApproval" ? "command" :
        frame.method === "item/fileChange/requestApproval" ? "file" :
        frame.method === "item/permissions/requestApproval" ? "permissions" : null;
      const requestId = rpcId(frame.id);
      if (!started || interrupted || params.turnId !== turnId || seen.has(requestId) || seen.size >= 64 || awaiting.length >= 16 || (awaiting.length && frame.method !== "item/tool/call")) return fail();
      if (frame.method === "item/tool/call") {
        const name = id(params.tool), callId = id(params.callId);
        if (params.namespace !== null || !tools.has(name) || calls.has(callId)) return fail();
        // A move must follow its observation. Do not queue guessed future frame numbers.
        if (tools.has("computer_use") && awaiting.length) return fail();
        seen.add(requestId);
        calls.add(callId);
        const call = Object.freeze({ name, arguments: object(params.arguments) });
        if (name !== "computer_use" || call.arguments.action !== "screenshot" ||
            Object.keys(call.arguments).length !== 1) observationsOnly = false;
        awaiting.push({ call, id: requestId });
        emit({ type: "tool", call });
        return;
      }
      if (!kind) return fail();
      seen.add(requestId);
      observationsOnly = false;
      const request: HarnessRequest = Object.freeze({
        kind, itemId: id(params.itemId), callbackId: params.approvalId == null ? null : id(params.approvalId),
      });
      callbacks.set(request, requestId);
      const live = () => !closed && !interrupted && callbacks.get(request) === requestId;
      decisions.bind(request, requestId, params, threadId, turnId, live, () => callbacks.delete(request));
      emit({ type: "request", request });
      return;
    }
    switch (frame.method) {
      case "error":
        // Native reconnect is informational. Keep the original attempt, clock,
        // usage proof, callback identities and process. Never issue turn/start again.
        if (!input.transportEvent || !acknowledged || !started || interrupted || pending ||
            params.turnId !== turnId || !observationsOnly || awaiting.length || callbacks.size ||
            !transientNotice(params)) return fail("provider_error");
        input.transportEvent("reconnecting");
        emit({ type: "reconnecting" });
        return;
      case "warning":
        // Never suppress an unrelated warning or accept a request as a notification.
        if (tools.size || input.publicSearch || hostNotice || !input.verifyUsage || !dispatched || started || interrupted ||
            Object.keys(params).length !== 2 || params.message !== absentCodeHost) return fail();
        hostNotice = true;
        return;
      case "turn/started":
        if (started) return fail();
        bindTurn(object(params.turn));
        started = true;
        emit({ type: "started" });
        return;
      case "serverRequest/resolved": {
        const resolved = rpcId(params.requestId);
        if (!seen.has(resolved) || awaiting.some(entry => entry.id === resolved)) return fail();
        decisions.resolved(resolved);
        for (const [request, n] of callbacks) if (n === resolved) callbacks.delete(request);
        return;
      }
      case "item/started":
      case "item/completed":
        rejection = "protocol_item";
        if (object(params.item).type === "webSearch") {
          if (!input.publicSearch || !started || interrupted || params.turnId !== turnId) return fail();
          const key = id(object(params.item).id);
          if (frame.method === "item/started") {
            if (searches.has(key) || searches.size >= 16) return fail();
            searches.set(key, false);
          } else {
            if (searches.get(key) !== false) return fail();
            searches.set(key, true);
            input.publicSearch.observed();
          }
          return;
        }
        if (object(params.item).type === "dynamicToolCall") {
          const item = object(params.item);
          if (!started || params.turnId !== turnId || item.namespace !== null || !tools.has(id(item.tool))) return fail();
          return;
        }
        if (!started || params.turnId !== turnId || !["userMessage", "agentMessage", "reasoning"].includes(id(object(params.item).type))) return fail();
        return;
      case "item/agentMessage/delta":
        if (!started || params.turnId !== turnId || typeof params.delta !== "string") return fail();
        if (!interrupted) emit({ type: "text", itemId: id(params.itemId), delta: params.delta });
        return;
      case "turn/moderationMetadata":
        // Provider metadata can follow the last delta. Only turn/completed decides the outcome.
        if (!started || params.turnId !== turnId || Object.keys(params).length !== 3 || !("metadata" in params)) return fail();
        return;
      case "turn/completed": {
        rejection = "protocol_terminal";
        const turn = object(params.turn);
        if (!started || !acknowledged || turn.id !== turnId || callbacks.size || awaiting.length) return fail();
        const status = turn.status;
        if (status !== "completed" && status !== "failed" && status !== "interrupted") return fail();
        if (status === "completed" && (interrupted || turn.error != null || [...searches.values()].includes(false))) return fail();
        emit({ type: "terminal", status: status satisfies TurnStatus });
        // An interrupted terminal for this turn can race ahead of the empty RPC acknowledgement.
        if (status === "interrupted" && interrupted && expected === 5 && pending) {
          pending.resolve();
          pending = undefined;
        }
        void stop(true);
        return;
      }
      default: fail("protocol_method");
    }
  }

  try {
    id(instanceId); id(attemptId); id(model); id(userId);
    if (signal.aborted ||
        !cwd.startsWith("/") || cwd.includes("\0") || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 3_600_000) {
      throw new Error("invalid_attempt");
    }
    input.onHandshake?.();
    await call(1, "initialize", codexInitialization());
    send({ method: "initialized" });
    await call(2, "account/read", { refreshToken: false });
    if (tools.size > 32 || tools.size !== (input.tools?.length ?? 0) || tools.size && !input.connection) throw new Error("invalid_tools");
    if (input.computerSelection && (tools.size || input.publicSearch || !input.connection)) throw new Error("invalid_computer_scope");
    if (input.initialScreen && (!tools.has("computer_use") || !input.connection || input.routineInterpretation))
      throw new Error("invalid_computer_scope");
    if (input.publicSearch && (tools.size || !input.connection || !input.verifyUsage)) throw new Error("invalid_search_scope");
    const profile = codexIsolationProfile("interpret");
    if (input.publicSearch) profile.config.web_search = "live";
    input.beforeRegister?.();
    await call(3, "thread/start", { ...policy, ...profile, dynamicTools: (input.tools ?? []).map(tool => ({
      type: "function", name: id(tool.name), description: tool.description, inputSchema: tool.inputSchema,
    })), cwd, model, modelProvider: "openai", ephemeral: true,
      ...(input.connection ? { config: { ...profile.config, model_reasoning_effort: input.connection.effort } } : {}) });
    if (input.verifyUsage) await call(6, "account/rateLimits/read", {});
    if (closed) throw new Error("harness_unavailable");
    clearTimeout(startup);
  } catch {
    await stop(false);
    throw new Error("harness_unavailable");
  }

  return {
    capabilities: { interrupt: true, decisions: ["decline"] },
    events,
    async startTurn(text) {
      const limit = input.connection && input.promptBytes === 24576 ? 24576 : 8192;
      if (closed || dispatched || typeof text !== "string" || !text.trim() || Buffer.byteLength(text) > limit) {
        throw new Error("turn_refused");
      }
      dispatched = true;
      const image = input.initialScreen ? await input.initialScreen() : undefined;
      if (closed || interrupted || signal.aborted || input.initialScreen &&
          (!image || image.length > 32768 || !/^data:image\/(png|jpeg);base64,[a-zA-Z0-9+/]+=*$/.test(image)))
        throw new Error("turn_refused");
      if (input.startupMs) startup = setTimeout(() => fail("deadline"), input.startupMs);
      await call(4, "turn/start", { threadId, environments: codexEnvironments("interpret"),
        ...(input.routineInterpretation ? { outputSchema: interpretationSchema } : {}),
        ...(input.computerSelection ? { outputSchema: { type: "object", additionalProperties: false, required: ["mode", "url"],
          properties: { mode: { type: "string", enum: ["other", "observe", "control", "browse", "operate", "app"] },
            url: { type: ["string", "null"] } } } } : {}),
        input: [{ type: "text", text, text_elements: [] }, ...(image ? [{type: "image", url: image}] : [])] });
      clearTimeout(startup);
    },
    toolResult(call, text, success, images = []) {
      if (closed || interrupted || signal.aborted || awaiting[0]?.call !== call ||
          typeof text !== "string" || Buffer.byteLength(text) > 16384) throw new Error("tool_reply_refused");
      if (images.length > 8 || images.some(url => !/^data:image\/(png|jpeg);base64,[a-zA-Z0-9+/]+=*$/.test(url)) ||
          images.join("").length > 32768) throw new Error("tool_reply_refused");
      if (!success) observationsOnly = false;
      const response: DynamicToolCallResponse = { success, contentItems: [{ type: "inputText", text },
        ...images.map(imageUrl => ({ type: "inputImage" as const, imageUrl }))] };
      const request = awaiting.shift()!;
      send({ id: request.id, result: response });
    },
    respond(request, decision) {
      const n = callbacks.get(request);
      if (closed || interrupted || decision !== "decline" || n === undefined) throw new Error("decision_refused");
      callbacks.delete(request);
      send({ id: n, result: request.kind === "permissions" ? { permissions: {}, scope: "turn" satisfies PermissionGrantScope } : { decision } });
      if (closed) throw new Error("harness_outcome_unknown");
    },
    async interrupt() {
      if (closed || !dispatched || interrupted) throw new Error("interrupt_refused");
      interrupted = true;
      callbacks.clear();
      if (!acknowledged) {
        await stop(false);
        throw new Error("harness_outcome_unknown");
      }
      await call(5, "turn/interrupt", { threadId, turnId } satisfies TurnInterruptParams);
    },
    close() { return stop(false); },
  };
}
