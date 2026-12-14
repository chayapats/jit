import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { expect } from "bun:test";
import { AppError } from "../../src/errors";
import { composedFixture } from "./s15-composition";

/** In-memory stdio and account fixtures. No executable, OAuth, API, VM or network access. */
export async function chatFixture() {
  const prompts: { history: { role: string; text: string }[]; owner: string; data: { purposes?: string[]; memory?: string } }[] = [];
  const config = {
    launchFailure: false,
    pinMismatch: false, allowed: true, connected: true, accountId: "personal", effort: "low", revision: "00000000-0000-0000-0000-000000000001",
    intent: "answer", reply: "A concise answer.", launches: 0, exited: 0, surprise: false,
    block: null as null | { entered: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> },
  };
  const hold = () => config.block = { entered: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
  const f = await composedFixture("default", false, undefined, options => {
    const { interpreter: _unused, model, ...rest } = options;
    const registry = model.registry;
    const limits = { turns: 1, activeMs: 10000, inputBytes: 8192, outputBytes: 8192, tools: 0 };
    return { ...rest, model: { limits: model.limits, registry: { list: () => [], current: () => null, pins: registry.pins } },
      codexAccount: {
        view: () => ({ state: config.connected ? "connected" : "signedOut", email: null, revision: config.revision }),
        command: async () => { throw Error("unexpected login"); }, close: async () => {},
        connection() {
          if (!config.connected) throw new AppError("route_needs_login");
          return { instanceId: "personal", revision: config.revision, accountId: "personal", userId: "person", plan: "plus", home: "/providers/test" };
        },
      },
      codexChat: {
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
            kill() { config.exited++; queueMicrotask(() => child.emit("close")); return true; } });
          const emit = (frame: object) => { if (!stdout.destroyed) stdout.write(JSON.stringify(frame) + "\n"); };
          stdin.on("data", chunk => {
            const { id, method, params } = JSON.parse(String(chunk));
            const reply = (result: object) => emit({ id, result });
            if (method === "initialize") return reply({ userAgent: "jit_h16/0.177.4 (fixture)", codexHome: "/providers/test" });
            if (method === "initialized") return;
            if (method === "account/read") return reply({ account: { type: "chatgpt", planType: "plus" }, userId: "person",
              requiresOpenaiAuth: true, workspaceRouting: { chatgptAccountId: config.accountId, backendOrigin: "https://chatgpt.com", accountRoutingOverride: "NO_CONSTRAINT" } });
            const threadId = "thread", turnId = "turn";
            if (method === "thread/start") {
              expect(params.config.model_reasoning_effort).toBe("low");
              expect(params.environments).toEqual([]);
              expect(params.dynamicTools).toEqual([]);
              return reply({ ...params, reasoningEffort: config.effort, thread: { id: threadId, ephemeral: true, environments: [] },
                sandbox: { type: "readOnly", networkAccess: false }, runtimeWorkspaceRoots: [], instructionSources: [] });
            }
            if (method === "turn/interrupt") return reply({});
            expect(method).toBe("turn/start");
            expect(params.environments).toEqual([]);
            const prompt = JSON.parse(params.input[0].text);
            prompts.push(prompt);
            const turn = { id: turnId, status: "inProgress" };
            reply({ turn });
            emit({ method: "turn/started", params: { threadId, turn } });
            const complete = () => {
              if (config.surprise) return emit({ id: 42, method: "item/permissions/requestApproval", params: { threadId, turnId, itemId: "request" } });
              const answer = config.intent === "answer";
              const text = prompt.data.purposes ? JSON.stringify({ intent: config.intent, purposeId: "purpose",
                resourceIds: answer ? [] : ["repo"], access: answer ? "read" : "effect", subject: answer ? null : "issue:7" }) : config.reply;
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
  });
  const snapshot = async () => (await f.request("/api/s16/client/conversations/conversation")).json();
  return { f, config, hold, prompts, snapshot };
}
