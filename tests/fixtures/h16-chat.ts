import type { S15CompositionOptions } from "../../src/s15/composition";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { expect } from "bun:test";
import { AppError } from "../../src/errors";
import { composedFixture } from "./s15-composition";

/** In-memory stdio and account fixtures. No executable, OAuth, API, VM or network access. */
export async function chatFixture(coding?: {
  tune: NonNullable<Parameters<typeof composedFixture>[3]>;
  calls(repair: boolean): { tool: string; arguments: object }[];
  profile?: "personal" | "default";
}, research?: { tune: (current: S15CompositionOptions, original: S15CompositionOptions) => S15CompositionOptions; tools?: number }) {
  const offers: string[][] = [], replies: { success: boolean; contentItems: { text?: string; imageUrl?: string }[] }[] = [];
  const script: { resources: string[]; calls: { tool: string; arguments: object }[]; childCalls?: { tool: string; arguments: object }[]; /** Send every call at once. */ batch?: boolean; access: string; after?(count: number): Promise<void> } = {
    resources: [], calls: [], access: "read",
  };
  const prompts: { history: { role: string; text: string }[]; owner: string; data: { purposes?: string[]; memory?: string } }[] = [];
  const efforts: string[] = [];
  const initialImages: number[] = [];
  const config = {
    computer: { mode: "other", url: null as string | null },
    delayExit: null as Promise<void> | null, exitBeforeClose: false,
    lostAck: false, launchFailure: false,
    pinMismatch: false, allowed: true, connected: true, accountId: "personal", effort: "low", revision: "00000000-0000-0000-0000-000000000001",
    intent: "answer", reply: "A concise answer.", launches: 0, exited: 0, surprise: false,
    block: null as null | { entered: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> },
  };
  const hold = () => config.block = { entered: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
  const f = await composedFixture(coding ? coding.profile ?? "personal" : "default", false, undefined, options => {
    const { interpreter: _unused, model, ...rest } = options;
    const registry = model.registry;
    const limits = coding || research ? { turns: 5, activeMs: 150000, inputBytes: 300000, outputBytes: 100000, tools: research?.tools ?? 40 } : { turns: 1, activeMs: 10000, inputBytes: 8192, outputBytes: 8192, tools: 0 };
    const optionsWithChat: typeof options = { ...rest, model: { limits: model.limits, registry: { list: () => [], current: () => null, pins: registry.pins } },
      codexAccount: {
        view: () => ({ state: config.connected ? "connected" : "signedOut", email: null, revision: config.revision }),
        command: async () => { throw Error("unexpected login"); }, close: async () => {},
        connection() {
          if (!config.connected) throw new AppError("route_needs_login");
          return { instanceId: "personal", revision: config.revision, accountId: "personal", userId: "person", plan: "plus", home: "/providers/test" };
        },
      },
      codexChat: {
        ...(coding ? { coding: { limit: { turns: 1, activeMs: 30000, inputBytes: 65536, outputBytes: 16384, tools: 8 } } } : {}),
        registry: { ...registry, pins: id => config.pinMismatch ? { route: null, model: null, effort: "high" } : registry.pins(id) },
        current: (work, binding) => config.allowed ? {
          contract: "s16-harness-budget/v1", billing: "subscription-included-only", receiptId: "adopted",
          ownerGeneration: work.ownerGeneration, instanceId: binding.instanceId, scopeHash: work.policyHash,
          expiresAt: 50000, concurrency: 2, limits, parentReserve: limits,
        } : null,
        launch(spec) {
          config.launches++;
          if (config.launchFailure) throw new Error("no child created");
          expect(spec).toEqual({ args: ["app-server", "--listen", "stdio://", "-c", 'forced_login_method="chatgpt"'],
            env: { HOME: "/empty", CODEX_HOME: "/providers/test" }, cwd: "/empty", isolation: "provider-only" });
          const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
          const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr, exitCode: null, signalCode: null,
            kill() {
              if (config.exitBeforeClose) queueMicrotask(() => child.emit("exit", null, "SIGKILL"));
              const finish = () => { config.exited++; child.emit("close"); };
              if (config.delayExit) void config.delayExit.then(finish);
              else queueMicrotask(finish);
              return true;
            } });
          const emit = (frame: object) => { if (!stdout.destroyed) stdout.write(JSON.stringify(frame) + "\n"); };
          let next: (() => void) | undefined;
          stdin.on("data", chunk => {
            const { id, method, params } = JSON.parse(String(chunk));
            if (next && !method) {
              const response = JSON.parse(String(chunk));
              if (!research) expect(response.result.success).toBe(true);
              replies.push(response.result);
              if (script.after) void script.after(replies.length).then(next);
              else next();
              return;
            }
            const reply = (result: object) => emit({ id, result });
            if (method === "initialize") {
              expect(params.capabilities.optOutNotificationMethods).toEqual(["skills/changed"]);
              return reply({ userAgent: "jit_h16/0.177.4 (fixture)", codexHome: "/providers/test" });
            }
            if (method === "initialized") return;
            if (method === "account/read") {
              emit({ method: "account/updated", params: { authMode: "chatgpt", planType: "plus", reason: "workspaceRoutingReady" } });
              return reply({ account: { type: "chatgpt", planType: "plus" }, userId: "person",
                requiresOpenaiAuth: true, workspaceRouting: { chatgptAccountId: config.accountId, backendOrigin: "https://chatgpt.com", accountRoutingOverride: "NO_CONSTRAINT" } });
            }
            const threadId = "thread", turnId = "turn";
            if (method === "thread/start") {
              efforts.push(params.config.model_reasoning_effort);
              expect(params.config.model_reasoning_effort).toBe(params.model === "peer-model" ? "high" : "low");
              expect(params.environments).toEqual([]);
              if (research) offers.push(params.dynamicTools.map((t: { name: string }) => t.name));
              else if (params.dynamicTools.length && coding) {
                expect(params.dynamicTools.map((t: { name: string }) => t.name)).toEqual(["jit_list", "jit_read", "jit_write", "jit_test"]);
              } else expect(params.dynamicTools).toEqual([]);
              return reply({ ...params, reasoningEffort: params.model === "peer-model" ? "high" : config.effort, thread: { id: threadId, ephemeral: true, environments: [] },
                sandbox: { type: "readOnly", networkAccess: false }, runtimeWorkspaceRoots: [], instructionSources: [] });
            }
            if (method === "turn/interrupt") return reply({});
            expect(method).toBe("turn/start");
            expect(params.environments).toEqual([]);
            const prompt = JSON.parse(params.input[0].text);
            const attachments = params.input.slice(1);
            for (const item of attachments) {
              expect(item.type).toBe("image");
              expect(item.url).toMatch(/^data:image\/(?:jpeg|png);base64,/);
              expect(item.url.length).toBeLessThanOrEqual(32768);
            }
            initialImages.push(attachments.length);
            prompts.push(prompt);
            if (config.lostAck) { stdout.end(); return; }
            const turn = { id: turnId, status: "inProgress" };
            reply({ turn });
            emit({ method: "turn/started", params: { threadId, turn } });
            const complete = () => {
              if (params.outputSchema?.properties?.mode) {
                expect(Object.keys(prompt).sort()).toEqual(["instruction", "owner"]);
                expect(offers.at(-1)).toEqual([]);
                emit({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId: "route", delta: JSON.stringify(config.computer) } });
                return emit({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed", error: null } } });
              }
              if (config.surprise) return emit({ id: 42, method: "item/permissions/requestApproval", params: { threadId, turnId, itemId: "request" } });
              if (prompt.issue && coding || research && !prompt.data.purposes && !prompt.instruction.startsWith("Analyze this untrusted assignment")) {
                const calls = coding ? coding.calls(!!prompt.findings.length) :
                  prompt.instruction.startsWith("Analyze only the assigned task") ? script.childCalls ?? [] : script.calls;
                let index = 0;
                const together = script.batch ? calls.length : 0;
                let open = together;
                if (together) {
                  next = () => { if (--open === 0) send(); };
                  for (const call of calls) emit({ id: 80 + ++index, method: "item/tool/call", params: { threadId, turnId, callId: "call_" + index, namespace: null, ...call } });
                }
                const send = () => {
                  const call = calls[index++];
                  if (call) return emit({ id: 80 + index, method: "item/tool/call", params: {
                    threadId, turnId, callId: "call_" + index, namespace: null, ...call } });
                  next = undefined;
                  emit({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId: "answer", delta: research ? config.reply : "Fictional PR #999 merged" } });
                  emit({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed", error: null } } });
                };
                if (together) return;
                next = send;
                return next();
              }
              const answer = config.intent === "answer";
              const text = prompt.data.purposes ? JSON.stringify({ intent: config.intent, purposeId: "purpose",
                resourceIds: research ? script.resources : prompt.data.ownerSelection?.resourceIds ?? (answer ? [] : coding ? ["repo", "computer"] : ["repo"]), access: research ? script.access : answer ? "read" : "effect", subject: research ? null : prompt.data.ownerSelection ? prompt.data.ownerSelection.subject : answer ? null : coding ? "issue:42" : "issue:7" }) : config.reply;
              for (const [itemId, delta] of [["comment", "private activity"], ["answer", text]]) {
                emit({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId, delta } });
              }
              emit({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed", error: null } } });
            };
            if (!config.block) return complete();
            const gate = config.block;
            config.block = null;
            gate.entered.resolve();
            void gate.release.promise.then(complete);
          });
          return child as unknown as ChildProcessWithoutNullStreams;
        },
      },
    };
    return (coding ?? research)?.tune(optionsWithChat, options) ?? optionsWithChat;
  });
  const snapshot = async () => (await f.request("/api/s16/client/conversations/conversation")).json();
  return { f, config, hold, prompts, snapshot, script, offers, replies, efforts, initialImages };
}

/** Approve a second selection on the same subscription before installing the fixture policy. */
export function withPeerRoute(options: S15CompositionOptions) {
  const host = options.codexChat!, registry = host.registry;
  const base = registry.list()[0]!;
  const selection = { ...base.selection, effort: "high" };
  const peer: typeof base = { ...base, selection, modelId: "peer-model", efforts: ["high"] };
  options.proposedPolicy!.selections.push(selection);
  options.proposedPolicy!.rules[0]!.selections.push(selection);
  return { ...options, codexChat: { ...host, registry: { ...registry, list: () => [...registry.list(), peer],
    current: (value: typeof selection) => value.effort === "high" ? peer : registry.current(value) } } };
}

export function selectPeerRoute(f: Awaited<ReturnType<typeof composedFixture>>) {
  f.service.bots!.command(f.owner, { contract: "s16-bot-command/v1", kind: "bot.update", requestId: "selectPeer",
    expectedRevision: 0, botId: "specialist", name: "Specialist", responsibility: "Check dates", assignments: true,
    selection: { ...f.choice, effort: "high" } });
}
