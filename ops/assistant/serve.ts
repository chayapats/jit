import { existsSync, mkdirSync, readFileSync, writeFileSync, lstatSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve, join } from "node:path";
import { S14Store } from "../../src/s14/store";
import { S14Application } from "../../src/s14/application";
import { createS14Handler } from "../../src/s14/web";
import { createS14Auth } from "../../src/s14/web-first-run";
import { renderS14 } from "../../src/s14/web-pages";
import { createS14Product } from "../../src/s14/web-product";
import { lookupS14Asset } from "../../src/s14/web-assets";
import { openS14BootstrapStore, printS14OwnerSetupLink } from "../../src/s14/owner-bootstrap";
import { composeS15, type S15CompositionOptions } from "../../src/s15/composition";
import { ConnectionVault } from "../../src/exec/connections";
import { s15DefaultCatalog, s15SubscriptionModels } from "../../src/s15/policy/defaults";
import { s15InstallerConfig } from "../package/installer/s15";
import { entryPage, entryPath, entrySheet } from "../../src/s16/web/entry";
import { openAssistant, assistantDisclosure, assistantRoutes, workspaceBudget } from "../../src/s16/assistant/account";
import { claudePolicy, claudeRoutes, openClaudeChat, withoutClaude } from "../../src/s16/assistant/claude";
import { publicReader } from "../../src/s16/assistant/web";
import { binaryFileRuntime, validateBinaryFileConfig } from "../../src/s16/files/runtime";
import { validateVmm } from "../../src/s15/vm/vmm";
import { githubConnectionRuntime } from "../../src/s15/github/runtime";
import { s15GithubRecipient } from "../../src/s15/github/connection";
import { assertAssistantStartup, bindAssistantWriter, workspaceIdentity } from "./operations";
import { openProvider } from "./provider";
import { openClaude } from "./claude";
import { webhookHandler, webhookOrigin } from "./webhook";
import { routineLimits } from "../../src/s16/routines/service";
import { AppError } from "../../src/errors";

process.umask(0o077);
const [mode, location, profiles, listenPort] = process.argv.slice(2);
if (process.getuid!() === 0 || !location || !profiles || !["open", "serve"].includes(mode!))
  throw Error("assistant_mode");
const base = resolve(location);
// An offline recovery handoff must never trigger first-run initialization or dispatch.
assertAssistantStartup(base);
const root = join(base, "trial"),
  port = Number(listenPort ?? 3016);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("assistant_port");
const mobileOrigin = join(base, "https-origin");
const origin = readFileSync(mobileOrigin, "utf8").trim();
const canonical = new URL(origin);
if (
  canonical.origin !== origin ||
  canonical.protocol !== "https:" ||
  !canonical.hostname.includes(".") ||
  !/^[a-z0-9.-]+$/.test(canonical.hostname) ||
  lstatSync(mobileOrigin).mode & 0o077 ||
  !lstatSync(mobileOrigin).isFile() ||
  lstatSync(base).mode & 0o077 ||
  !lstatSync(base).isDirectory()
)
  throw Error("assistant_origin_invalid");
const host = canonical.host;
const hooks = webhookOrigin(base, origin);
const tlsDir = join(base, "mobile", "live");
const tls = { cert: readFileSync(join(tlsDir, "tls.crt")), key: readFileSync(join(tlsDir, "tls.key")) };
const create = !existsSync(root);
const ownerFile = join(root, "owner", "owner.sqlite");
if (mode === "open") {
  if (!process.stdout.isTTY || !process.stdin.isTTY || !existsSync(ownerFile)) process.exit(2);
  const store = await openS14BootstrapStore(ownerFile);
  try {
    if (store.read((tx) => tx.get("SELECT id FROM owner"))) process.stdout.write(origin + "/\n");
    else printS14OwnerSetupLink(store, origin);
  } finally {
    store.close();
  }
  process.exit(0);
}
if (create) {
  mkdirSync(root, { mode: 0o700 });
  mkdirSync(join(root, "owner"), { mode: 0o700 });
  writeFileSync(join(root, "id"), "s16_" + randomUUID().replaceAll("-", ""), { flag: "wx", mode: 0o600 });
} else if (!existsSync(join(root, "complete")) || !existsSync(ownerFile)) throw Error("incomplete_installation");
if (lstatSync(root).mode & 0o077 || !lstatSync(root).isDirectory()) throw Error("assistant_private");
bindAssistantWriter(base, readFileSync("/etc/machine-id", "utf8").trim());
const installationId = readFileSync(join(root, "id"), "utf8");
const vmm = existsSync(join(base, "vmm.json"))
  ? validateVmm(JSON.parse(readFileSync(join(base, "vmm.json"), "utf8")))
  : null;
const config = s15InstallerConfig({ installationId, origin, vmm });
config.models[0]!.modelId = config.conversation.route.model = "gpt-6.2-sol";
config.models[0]!.selection.effort = config.conversation.selection.effort = "low";
config.models[0]!.efforts = ["low"];
const store = new S14Store(ownerFile);
const owner = new S14Application(store, {
  policy: { tools: [], routes: [], resources: [] },
  chat: {
    async reply() {
      throw new AppError("route_unavailable");
    },
  },
});
const generation = () =>
  store.read((tx) => tx.get<{ generation: number }>("SELECT generation FROM owner")?.generation ?? 1);
const auth = createS14Handler(owner, origin, renderS14, createS14Product(owner), createS14Auth(owner));
const vault = new ConnectionVault(join(root, "vault"), { forbidden: [join(root, "owner"), join(root, "runtime")] });
// The Claude rows are fixed too. Listing them grants nothing: the owner's sign-in, consent and rules decide.
const claudeRows = claudeRoutes();
const routes = [...assistantRoutes(config.models[0]!), ...claudeRows];
const rows = [
  ...config.catalog,
  ...s15DefaultCatalog(routes),
  { kind: "route" as const, ref: claudeRows[0]!.selection.route, active: true },
  ...routes.map((r) => ({ kind: "model" as const, ref: r.selection.model, active: true })),
];
const catalogs: S15CompositionOptions["catalogs"] = {
  current: (kind, id) => rows.find((row) => row.kind === kind && row.ref.id === id) ?? null,
  allows: (work, action) =>
    (action?.resources ?? work.request.resources).every(
      (resource) =>
        !config.resourceBots.some(
          (item) => item.resourceId === resource.id && !item.botIds.includes(work.request.bot.id),
        ),
    ),
};
const fileProfile = join(base, "files.json");
function binaryFiles() {
  if (!existsSync(fileProfile)) return {};
  const stat = lstatSync(fileProfile);
  if (!stat.isFile() || stat.mode & 0o077 || stat.size > 65536) throw Error("assistant_files_invalid");
  const settings: unknown = JSON.parse(readFileSync(fileProfile, "utf8"));
  validateBinaryFileConfig(settings);
  return {
    parserRuntime: binaryFileRuntime(settings, installationId, process.env),
    imageProbes: settings.imageProbes,
  };
}
// Claude is optional. A missing or different Claude Code leaves it off and never stops Jit or Codex.
// Its checksum takes a moment, so it runs while Codex starts.
const openingClaude = openClaude({ base, profiles: resolve(profiles), installationId, ownerGeneration: generation }).catch((error) => {
  console.warn("Claude is off:", error instanceof Error && /^claude_[a-z0-9_]+$/.test(error.message) ? error.message : "claude_unavailable");
  return null;
});
const provider = await openProvider(join(base, "bin", "codex"), generation, join(root, "owner"), resolve(profiles)).catch(async (error) => {
  await (await openingClaude)?.close();
  throw error;
});
const pins = () => ({ route: null, model: null, effort: null });
let ports: import("../../src/s15/policy").OwnerPort;
const assistant = await openAssistant({
  ...provider,
  assistant: { reader: publicReader(), identity: workspaceIdentity(join(root, "owner")), computer: config.vm.resource, team: () => service.team, partner: claudePolicy(), skills: () => service.skills?.records() ?? [] },
  route: config.models[0]!,
  installationId,
  bot: config.conversation.bot,
  owner: () => ports,
  generation,
  now: Date.now,
});
const codexAccount = assistant.account;
const claudeAccount = await openingClaude;
const claude = claudeAccount && openClaudeChat({ account: claudeAccount, codex: assistant, owner: () => ports, rules: () => service.policy.control, computer: config.vm.resource,
  limits: workspaceBudget, generation, now: Date.now });
const { chat, approvals } = claude ?? { ...assistant, chat: withoutClaude(assistant.chat) };
const options: S15CompositionOptions = {
  runtime: "s15",
  installationId,
  origin,
  create,
  directory: join(root, "runtime"),
  owner: {
    authenticate(token) {
      const a = owner.authenticate(token);
      return { proof: a.actor, csrf: a.csrf };
    },
    verifyOwner(proof) {
      try {
        store.read((tx) => owner.requireOwner(tx, proof as import("../../src/s14/types").OwnerActor));
        return { id: "owner", generation: generation(), expiresAt: Date.now() + 1000 };
      } catch {
        return null;
      }
    },
    verifyCsrf: (a, b) => owner.verifyCsrf(a, b),
    generation,
  },
  catalogs,
  conversation: { ...config.conversation, ...(vmm ? { screenToolCalls: 64 } : {}) },
  model: { limits: config.modelLimits, registry: { list: () => [], current: () => null, pins } },
  codexAccount,
  ...(claude ? { claudeAccount: claude.account, chatProviders: { claude: claude.provider } } : {}),
  codexChat: chat,
  disclosure: assistantDisclosure(config.disclosure!, config.models[0]!, claudeRows, catalogs, { ...s15GithubRecipient }, approvals),
  proposedPolicy: null,
  defaultPolicy: { concurrency: 2 },
  subscriptionModels: s15SubscriptionModels(chat.registry.list, 2),
  team: { maxConcurrentOperations: 2, retention: work => chat.assistant?.workspaceReady()
    ? { kind: "bot", botId: work.request.bot.id, origin: "s15" } : null },
  files: { memory: true, ...binaryFiles() },
  skills: {},
  bots: {},
  connections: { vault },
  routines: hooks ? { webhookOrigin: hooks } : {},
  notifications: {},
  computers: { idleStopMs: 1800000 },
  ...(vmm ? { screen: {} } : {}),
  vm: {
    id: config.vm.id,
    resource: config.vm.resource,
    managers: new Map(),
    managementVault: vault,
    ...(vmm ? { local: { directory: join(base, "vm"), vmm, desktop: true } } : {}),
    upperBound: () => config.vm.upperBound,
    destination: () => null,
  },
  githubWeb: {
    vault,
    runtime: (input) =>
      githubConnectionRuntime({
        directory: root,
        vmId: config.vm.id,
        route: config.conversation.route,
        modelCallUpperBound: config.conversation.modelCallUpperBound,
        ...input,
      }),
  },
};
const service: Awaited<ReturnType<typeof composeS15>> = await composeS15(options).catch(async (err) => {
  await codexAccount.close();
  await claudeAccount?.close();
  throw err;
});
ports = service.policy.owner;
const redirect = (location: string) =>
  new Response(null, {
    status: 303,
    headers: { Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  tls,
  idleTimeout: 120,
  async fetch(request) {
    try {
      if (request.headers.get("host") !== host) return new Response(null, { status: 403 });
      const url = new URL(request.url),
        p = url.pathname;
      if (url.origin !== origin || request.headers.get("host") !== url.host) return new Response(null, { status: 403 });
      if (request.method === "GET" && p === entryPath && !url.search) return entrySheet();
      if (lookupS14Asset(p)) return auth(request);
      if (p === "/s14/login" || p === "/owner/setup" || p === "/s14/logout") return entryPage(await auth(request));
      const oldChat = /^\/chats\/([A-Za-z0-9_-]{1,128})$/.exec(p);
      if (request.method === "GET" && (oldChat || ["/", "/setup", "/work", "/needs"].includes(p))) {
        const s = await service.fetch(new Request(origin + "/api/s16/client/session", { headers: request.headers }));
        await s.body?.cancel();
        if (!s.ok) return redirect("/s14/login");
        return redirect(oldChat ? "/s16/chat/" + oldChat[1] : "/s16");
      }
      if (
        p === "/s16" ||
        p.startsWith("/s16/") ||
        p.startsWith("/assets/") ||
        p === "/s15/forms/rules/review" ||
        p === "/s15/forms/rules/install" ||
        p.startsWith("/api/s16/client/") ||
        (request.method === "POST" && /^\/hooks\/s16\/routines\/rs_[a-f0-9]{32}$/.test(p)) ||
        (request.method === "GET" && p === "/rules")
      ) {
        const response = await service.fetch(request);
        if (
          response.status === 401 &&
          request.method === "GET" &&
          request.headers.get("sec-fetch-dest") === "document" &&
          p.startsWith("/s16")
        )
          return redirect("/s14/login");
        return p === "/rules" || p.startsWith("/s15/forms/rules/") ? entryPage(response) : response;
      }
      return new Response(null, { status: 404 });
    } catch {
      return new Response(null, { status: 503 });
    }
  },
});
// Tunnel connections terminate on a separate loopback socket with no owner routes.
const hookServer = hooks ? Bun.serve({
  hostname: "127.0.0.1",
  port: 3017,
  idleTimeout: 10,
  maxRequestBodySize: routineLimits.hookBodyBytes,
  fetch: webhookHandler(hooks, (id, request) => service.routines!.receive(id, request), () => service.drain()),
}) : null;
if (create) writeFileSync(join(root, "complete"), "s16-owner\n", { flag: "wx" });
// Provision the default computer only after explicit workspace enrollment. A failed setup
// stays visible for review. Neither a page read nor a model response triggers a retry.
// A transient upstream failure can clear after startup. Keep local readiness current
// without logging any account, connection or conversation data or dispatching work.
let readiness = codexAccount.view().state;
console.log("S16 assistant ready", readiness);
let workspaceStarted = false;
const drain = setInterval(() => {
  if (readiness === "unavailable") {
    const current = codexAccount.view().state;
    if (current !== readiness) {
      readiness = current;
      console.log("S16 assistant ready", current);
    }
  }
  if (!workspaceStarted && service.provisioning && chat.assistant?.workspaceReady()) {
    workspaceStarted = true;
    try { service.provisioning.ensure(); } catch { console.warn("workspace_provisioning_unavailable"); }
  }
  void service.drain().catch(() => {});
}, 1000);
async function shutdown() {
  clearInterval(drain);
  await hookServer?.stop(false);
  await server.stop(false);
  await service.close();
  await owner.signIns.close();
  store.close();
}
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    void shutdown().finally(() => process.exit(0));
  });
