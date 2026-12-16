import { Database } from "bun:sqlite";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTrialChat, trialDisclosure, trialModelRoutes } from "../../ops/evidence/h16-trial-chat";
import { s15InstallerConfig } from "../../ops/package/installer/s15";
import { AppError } from "../../src/errors";
import { ConnectionVault } from "../../src/exec/connections";
import { composeS15, type S15CompositionOptions } from "../../src/s15/composition";
import { s15DefaultCatalog, s15SubscriptionModels } from "../../src/s15/policy/defaults";
import type { CodexLoginHost } from "../../src/s16/harness/account-protocol";

/** Real owner route, policy, chat, budget and reload with an in-memory scripted app-server and a disposable store. */
export async function trialFixture(origin = "http://localhost:3099", reader?: import("../../src/s16/assistant/web").PublicReader,
  parserRuntime?: import("../../src/attachments/sanitizer-runtime").AttachmentSanitizerRuntime) {
  const root = mkdtempSync(join(tmpdir(), "h16-chat-"));
  const db = new Database(":memory:");
  const proof = {}, revision = crypto.randomUUID(), cookie = crypto.randomUUID(), csrf = crypto.randomUUID();
  const config = s15InstallerConfig({ installationId: "trial_fixture", origin, vmm: null });
  const route = config.models[0]!;
  route.modelId = config.conversation.route.model = "gpt-6.2-sol";
  route.selection.effort = config.conversation.selection.effort = "low";
  route.efforts = ["low"];
  const routes = trialModelRoutes(route);
  const rows = [...config.catalog, ...s15DefaultCatalog(routes),
    ...routes.map(r => ({ kind: "model" as const, ref: r.selection.model, active: true }))];
  const catalogs: S15CompositionOptions["catalogs"] = {
    current: (kind, id) => rows.find(row => row.kind === kind && row.ref.id === id) ?? null, allows: () => true,
  };
  const vault = new ConnectionVault(join(root, "vault"), { forbidden: [join(root, "runtime")] });
  const state = { generation: 1, now: Date.now(), balance: "0.00", account: "personal", user: "person",
    quota: false, matched: true, negotiated: true, rollingCredits: false, checks: 0, turns: 0, choices: [] as string[], drop: false, downgrade: false, lost: false,
    assistant: !!reader, lastInput: "", calls: [] as { tool: string; arguments: object }[], successes: [] as boolean[], warning: {} as Record<string, unknown>, moderation: {} as Record<string, unknown> };
  const host: CodexLoginHost = {
    home: "/providers/qualification", sha256: "3a06dba71debee8e224a2456767df20081b94478eae5341af05a8ba5f132885f",
    launch() {
      const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
      const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr, exitCode: null, signalCode: null,
        kill() { queueMicrotask(() => child.emit("close")); return true; } });
      const emit = (frame: object) => stdout.write(JSON.stringify(frame) + "\n");
      let next: (() => void) | undefined;
      let checked = false, selected = "";
      stdin.on("data", chunk => {
        const { id, method, params } = JSON.parse(String(chunk));
        if (!method && next) { state.successes.push(JSON.parse(String(chunk)).result.success); next(); return; }
        const reply = (result: object) => emit({ id, result });
        if (method === "initialize") return reply({ userAgent: "jit_h16/0.177.4 (fixture)", codexHome: host.home, platformOs: "linux" });
        if (method === "initialized") return;
        if (method === "account/read") {
          emit({ method: "account/updated", params: { authMode: "chatgpt", reason: "workspaceRoutingReady", planType: "plus" } });
          return reply({ account: { type: "chatgpt", planType: "plus", email: "owner@example.test" }, userId: state.user,
            requiresOpenaiAuth: true, workspaceRouting: { chatgptAccountId: state.account, backendOrigin: "https://chatgpt.com", accountRoutingOverride: "NO_CONSTRAINT" } });
        }
        if (method === "model/list") return reply({ nextCursor: null, data: [...new Set(routes.map(r => r.modelId))]
          .filter(m => !state.drop || m !== "gpt-6.3-astra").map(model => ({ model, defaultServiceTier: null, hidden: false, inputModalities: ["text"],
            supportedReasoningEfforts: routes.find(r => r.modelId === model)!.efforts.map(reasoningEffort => ({ reasoningEffort })) })) });
        if (method === "account/rateLimits/read") {
          checked = true;
          state.checks++;
          return reply({ accountId: state.account, ordinaryUsageAllowed: !state.quota,
            rateLimits: { limitId: "codex", planType: "plus", rateLimitReachedType: null, spendControlReached: false,
              primary: { usedPercent: 8 }, secondary: null, credits: { unlimited: false, hasCredits: false, balance: state.balance } } });
        }
        const threadId = "thread", turnId = "turn";
        if (method === "thread/start") selected = params.model + "/" + params.config.model_reasoning_effort;
        if (method === "thread/start") return reply({ ...params, serviceTier: null, reasoningEffort: state.downgrade ? "low" : params.config.model_reasoning_effort,
          thread: { id: threadId, ephemeral: true, environments: state.negotiated ? [] : ["local"] },
          sandbox: { type: "readOnly", networkAccess: false }, runtimeWorkspaceRoots: [], instructionSources: [] });
        if (method !== "turn/start" || !checked) throw new Error("unverified_send");
        state.turns++; state.choices.push(selected);
        // The pinned CLI reports its unavailable optional host before acknowledging turn/start.
        emit({ method: "warning", params: { threadId,
          message: "Code Mode is unavailable because failed to spawn code-mode host /bin/codex-code-mode-host: host executable was not found. Code mode will fail closed; enable `features.code_mode_host` and install `codex-code-mode-host`.",
          ...state.warning } });
        const turn = { id: turnId, status: "inProgress" };
        reply({ turn });
        emit({ method: "turn/started", params: { threadId, turn } });
        emit({ method: "account/rateLimits/updated", params: { rateLimits: { limitId: "codex",
          credits: state.rollingCredits ? { hasCredits: true } : null, primary: { usedPercent: 10 } } } });
        const prompt = JSON.parse(params.input[0].text);
        if (!prompt.data.purposes) state.lastInput = prompt.owner;
        const delta = prompt.data.purposes ? JSON.stringify({ intent: "answer", purposeId: "owner_requested_work",
          resourceIds: [], access: "read", subject: null }) : "Synthetic answer";
        let index = 0;
        next = () => {
          const invocation = !prompt.data.purposes && state.calls[index++];
          if (invocation) {
            emit({ id: 80 + index, method: "item/tool/call", params: { threadId, turnId, callId: "call_" + index, namespace: null, ...invocation } });
            return;
          }
          next = undefined;
        emit({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId: "a", delta } });
        emit({ method: "turn/moderationMetadata", params: { threadId, turnId, metadata: { text: "Never project this" }, ...state.moderation } });
        emit({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed", error: null } } });
        };
        next();
      });
      return child as unknown as ChildProcessWithoutNullStreams;
    },
  };
  async function start(create: boolean) {
    const trial = await openTrialChat({ host, db, ...(state.assistant && reader ? { assistant: { reader, computer: config.vm.resource, team: () => service.team } } : {}), installationId: config.installationId, bot: config.conversation.bot, route,
      owner: () => service.policy.owner, generation: () => state.generation, now: () => state.now,
      matches: (identity, g) => state.matched && g === 1 && identity.userId === "person" && identity.accountId === "personal",
      account: {
        view: () => ({ state: state.lost ? "signedOut" : "billing", revision, email: null }),
        connection() { throw new Error("no grant"); }, async close() {},
        async command(input, guard) {
          guard();
          if ((input as { action: string }).action === "logout") state.lost = true;
          return this.view();
        },
      },
    });
    return composeS15({
      runtime: "s15", installationId: config.installationId, origin, create, directory: join(root, "runtime"),
      owner: { authenticate(token) { if (token !== cookie) throw new AppError("authentication_required", 401); return { proof, csrf }; },
        verifyOwner: p => p === proof ? { id: "owner", generation: state.generation, expiresAt: Date.now() + 3600000 } : null,
        generation: () => state.generation, verifyCsrf(expected, actual) { if (expected !== actual) throw new AppError("csrf_rejected", 403); } },
      catalogs, conversation: config.conversation, model: { limits: config.modelLimits, registry: { list: () => [], current: () => null, pins: trial.chat.registry.pins } },
      disclosure: trialDisclosure(config.disclosure!, route, catalogs, undefined, trial.approvals),
      codexAccount: trial.account, codexChat: trial.chat, proposedPolicy: null, ...(reader ? { defaultPolicy: { concurrency: 2 } } : {}),
      subscriptionModels: s15SubscriptionModels(trial.chat.registry.list, state.assistant ? 2 : 1), team: { maxConcurrentOperations: 1, retention: () => null },
      files: { memory: true, ...(parserRuntime ? { parserRuntime, imageProbes: [] } : {}) }, bots: {}, skills: {}, connections: { vault }, routines: {}, notifications: {}, computers: { idleStopMs: 1800000 },
      vm: { id: config.vm.id, resource: config.vm.resource, managers: new Map(), managementVault: vault,
        upperBound: () => config.vm.upperBound, destination: () => null },
    });
  }
  let service: Awaited<ReturnType<typeof composeS15>> = await start(true);
  const request = (path: string, body?: unknown, headers?: Record<string, string>) => service.fetch(new Request(origin + "/api/s16/client/" + path, {
    method: body ? "POST" : "GET", headers: { cookie: "jit_s14=" + cookie, origin, "x-csrf-token": csrf, "content-type": "application/json", ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }));
  return { state, request, cookie, get service() { return service; },
    async upload(id: string, body: string | Buffer<ArrayBuffer>) {
      const response = await service.fetch(new Request(origin + "/api/s16/client/uploads/" + id + "/bytes", { method: "POST",
        headers: { cookie: "jit_s14=" + cookie, origin, "x-csrf-token": csrf, "content-type": "application/octet-stream" }, body }));
      return response.json();
    },
    async restart() { await service.close(); service = await start(false); },
    async close() { await service.close(); db.close(); rmSync(root, { recursive: true, force: true }); },
    async message(text: string, requestId: string, choice?: { model: string; effort: string }) {
      const response = await request("conversations/conversation/messages", { ...(choice ? { contract: "s16-selected-chat/v1", choice } : { contract: "s15-conversation/v1" }), requestId, conversationId: "conversation", text, continuation: null });
      if (!response.ok) throw new Error(JSON.stringify(await response.json()));
      for (let i = 0; i < 100; i++) {
        await service.drain();
        const data = await (await request("conversations/conversation")).json();
        const row = data.conversation.rows.find((r: { requestId: string }) => r.requestId === requestId);
        if (row && !row.progress.active) return row;
        await Bun.sleep(5);
      }
      throw Error("message_stalled");
    },
  };
}
