import { AppError } from "../../errors";
import { digest, equal } from "../../s15/policy/validation";
import type { McpHttpSession, McpHttpTool, McpHttpResult, McpCallOutcome } from "../connections/mcp";
import { connectionLimits } from "../connections/types";
import type { CodexChatHost } from "./chat";
import { codexIdentity, type CodexAccount } from "./account";
import { codexInitialization, initialRoutingPlan } from "./account-protocol";
import { codexIsolationProfile, checkCodexSelection } from "./isolation";
import { childLines } from "./stdio";

type Frame = Record<string, unknown>;
function fail(): never { throw new AppError("source_unavailable", 503); }
const record = (x: unknown): Frame => x && typeof x === "object" && !Array.isArray(x) ? x as Frame : fail();
const list = (x: unknown) => Array.isArray(x) ? x.map(record) : fail();
const valid = (name: unknown): name is string => typeof name === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(name);
const marketplace = "openai-curated-remote";

/** No credential, native thread ID or connector metadata is part of the public inventory. */
export type AppEntry = { name: string; tools: number; plugin: boolean };
/** Same per-work source contract as HTTP MCP, with an opaque connection pin for the owner review. */
export type AppSession = Pick<McpHttpSession, "server" | "listTools" | "read" | "call" | "close"> & { binding?: string };
/** Controller-only access to the isolated subscription app-server. */
export interface AppDirectory {
  list(): Promise<AppEntry[]>;
  open(name: string): Promise<AppSession>;
}

/** Separate ephemeral app-server for a single reviewed tool source. Never accepts turn/start, ambient MCP or approvals. */
export function codexApps(host: CodexChatHost, account: Pick<CodexAccount, "connection">): AppDirectory {
  async function connect() {
    const bound = account.connection();
    const guard = () => {
      if (!host.assistant?.workspaceReady() || !host.verifyUsage || !equal(account.connection(), bound)) fail();
    };
    guard();
    const child = host.launch({ args: ["app-server", "--listen", "stdio://", "-c", 'forced_login_method="chatgpt"'],
      cwd: "/empty", env: { HOME: "/empty", CODEX_HOME: bound.home }, isolation: "provider-only" });
    let id = 0, closed = false, routed = false;
    let pending: PromiseWithResolvers<Frame> | undefined;
    function stop() {
      if (closed) return;
      closed = true;
      pending?.reject(new AppError("source_unavailable", 503));
      void pipe.close();
    }
    const pipe = childLines(child, raw => {
      const frame = record(raw);
      if (typeof frame.method === "string") {
        if ("id" in frame || "result" in frame || "error" in frame) return stop();
        if (frame.method === "account/updated") {
          if (routed || initialRoutingPlan(record(frame.params)) !== bound.plan) return stop();
          routed = true;
        } else if (frame.method === "account/rateLimits/updated") host.verifyUsage!(bound, record(frame.params), true);
        else if (!["thread/started", "thread/status/changed", "remoteControl/status/changed", "skills/changed",
          "mcpServer/startupStatus/updated", "app/list/updated"].includes(frame.method)) stop();
        return;
      }
      if (!pending || frame.id !== id || "error" in frame) return stop();
      pending.resolve(record(frame.result));
      pending = undefined;
    }, stop, "directory");
    const close = () => { stop(); return pipe.close(); };
    async function rpc(method: string, params: object, signal?: AbortSignal) {
      guard();
      if (closed || pending || signal?.aborted) fail();
      const reply = pending = Promise.withResolvers<Frame>();
      const timeout = setTimeout(stop, 30000);
      signal?.addEventListener("abort", stop, { once: true });
      try {
        try { pipe.write({ id: ++id, method, params }); } catch { stop(); }
        const result = await reply.promise;
        guard();
        if (closed) fail();
        return result;
      } finally { clearTimeout(timeout); signal?.removeEventListener("abort", stop); }
    }
    try {
      const init = await rpc("initialize", codexInitialization());
      if (init.codexHome !== bound.home || typeof init.userAgent !== "string" || !init.userAgent.startsWith("jit_h16/0.177.4 ")) fail();
      pipe.write({ method: "initialized" });
      const identity = codexIdentity(await rpc("account/read", { refreshToken: false }));
      if (!identity || identity.accountId !== bound.accountId || identity.userId !== bound.userId || identity.plan !== bound.plan) fail();
      host.verifyUsage!(bound, await rpc("account/rateLimits/read", {}), false);
      const installed = await rpc("plugin/installed", { cwds: [] });
      const plugins = new Map<string, Frame>();
      for (const market of list(installed.marketplaces)) if (market.name === marketplace) {
        for (const plugin of list(market.plugins)) if (plugin.installed === true && plugin.enabled === true && valid(plugin.name)) {
          plugins.set(plugin.name.replaceAll("-", "_"), plugin);
        }
      }
      const profile = codexIsolationProfile("interpret");
      profile.config.features.apps = true;
      const result = await rpc("thread/start", { ...profile, cwd: "/empty", ephemeral: true, model: "gpt-6.2-sol",
        modelProvider: "openai", approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: "read-only" });
      const thread = record(result.thread), threadId = thread.id, sandbox = record(result.sandbox);
      if (typeof threadId !== "string" || !threadId || thread.ephemeral !== true || result.serviceTier !== null ||
          result.approvalPolicy !== "on-request" || result.approvalsReviewer !== "user" ||
          result.cwd !== "/empty" || result.model !== "gpt-6.2-sol" || result.modelProvider !== "openai" ||
          sandbox.type !== "readOnly" || sandbox.networkAccess !== false || list(result.instructionSources).length) fail();
      checkCodexSelection("interpret", thread.environments, result.runtimeWorkspaceRoots);
      const inventory = await rpc("mcpServerStatus/list", { threadId, serverName: "codex_apps", limit: 20 });
      const servers = list(inventory.data), server = servers[0];
      if (!server || servers.length !== 1 || inventory.nextCursor != null || server.name !== "codex_apps" ||
          server.runtimeStatus !== "connected" || server.httpOrigin !== "https://chatgpt.com" ||
          server.environmentId != null || server.toolsError != null) fail();
      const groups = new Map<string, Frame[]>();
      for (const [name, raw] of Object.entries(record(server.tools)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
        const tool = record(raw), prefix = name.split(".")[0];
        if (!valid(prefix) || !name.includes(".") || tool.name !== name) continue;
        if (!groups.has(prefix)) groups.set(prefix, []);
        groups.get(prefix)!.push(tool);
      }
      return { rpc, close, threadId, groups, plugins, identity };
    } catch { await close(); return fail(); }
  }
  return {
    async list() {
      const channel = await connect();
      try {
        return [...new Set([...channel.groups.keys(), ...channel.plugins.keys()])].sort().map(name => ({
          name, tools: channel.groups.get(name)?.length ?? 0, plugin: channel.plugins.has(name),
        }));
      } finally { await channel.close(); }
    },
    async open(name) {
      if (!valid(name)) return fail();
      const ch = await connect();
      try {
        const plugin = ch.plugins.get(name);
        const native = ch.groups.get(name) ?? [];
        const names = new Set(native.map(t => t.name));
        const tools: McpHttpTool[] = native.map(t => ({ name: t.name, description: t.description, title: t.title,
          inputSchema: t.inputSchema, annotations: t.annotations }));
        const skills = new Map<string, string>();
        if (plugin && typeof plugin.remotePluginId === "string") {
          const detail = record((await ch.rpc("plugin/read", { remoteMarketplaceName: marketplace, pluginName: plugin.name })).plugin);
          const summary = record(detail.summary);
          if (summary.remotePluginId !== plugin.remotePluginId || summary.version !== plugin.version) fail();
          for (const skill of list(detail.skills)) {
            if (skill.enabled !== true || !valid(skill.name)) continue;
            const key = "skill." + skill.name;
            if (names.has(key) || skills.has(key)) fail();
            skills.set(key, skill.name);
            tools.push({ name: key, title: skill.name, description: skill.description,
              annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: {}, additionalProperties: false } });
          }
        }
        if (!tools.length || tools.length > connectionLimits.toolsPerSource) fail();
        const binding = digest("jit.codex.app.v1", { account: ch.identity, plugin: plugin ? [plugin.remotePluginId ?? null, plugin.version ?? null] : null,
          links: [...new Set(native.map(t => {
            const meta = record(t._meta);
            return digest("jit.codex.link.v1", [meta.connector_id ?? null, meta.link_id ?? null]);
          }))].sort() });
        async function invoke(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpHttpResult> {
          const skillName = skills.get(tool);
          if (skillName) {
            if (Object.keys(args).length) fail();
            const value = await ch.rpc("plugin/skill/read", { remoteMarketplaceName: marketplace, remotePluginId: plugin!.remotePluginId, skillName }, signal);
            if (typeof value.contents !== "string") fail();
            return { content: [{ type: "text", text: value.contents }] };
          }
          if (!names.has(tool)) return fail();
          const result = await ch.rpc("mcpServer/tool/call", { threadId: ch.threadId, server: "codex_apps", tool, arguments: args }, signal);
          if (!Array.isArray(result.content) || result.isError != null && typeof result.isError !== "boolean") fail();
          return { content: result.content, structuredContent: result.structuredContent, isError: !!result.isError };
        }
        return { binding, close: ch.close, server: { name, version: "0.177.4", protocol: "codex_apps" },
          listTools: async () => ({ tools, truncated: false }), read: invoke,
          async call(tool, args, signal): Promise<McpCallOutcome> {
            try {
              const result = await invoke(tool, args, signal);
              return { outcome: result.isError ? "failed" : "succeeded", code: result.isError ? "source_tool_failed" : null, result };
            } catch { return { outcome: "unknown", result: null, code: "source_unreachable" }; }
          } };
      } catch { await ch.close(); return fail(); }
    },
  };
}
