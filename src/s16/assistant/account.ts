import { randomUUID } from "node:crypto";
import type { Database } from "bun:sqlite";
import { AppError } from "../../errors";
import { runtimeDisclosure, type RuntimeDisclosureConfig } from "../../s15/disclosure/runtime";
import type { ApprovedModelRoute } from "../../s15/model/types";
import type { OwnerActor, OwnerPort, PolicyInput, Ref } from "../../s15/policy";
import type { TeamService, TeamResource } from "../../s15/team";
import type { PublicReader } from "./web";
import { s15DefaultRefs, s15DefaultPolicy, s15PolicyProvider } from "../../s15/policy/defaults";
import { digest, equal, PolicyError } from "../../s15/policy/validation";
import { chatEfforts, chatModels, type ChatModel } from "../client/chat-models";
import { accountView, type CodexAccountView } from "../client/codex-account";
import { codexEntitlement, codexIdentity, type CodexAccount } from "../harness/account";
import { openAccountChannel, initialRoutingPlan, type CodexLoginHost } from "../harness/account-protocol";
import type { CodexChatHost } from "../harness/chat";
import { openCodexSession } from "../harness/codex";

type Identity = NonNullable<ReturnType<typeof codexIdentity>>;
type Frame = Record<string, unknown>;
type Observation = { choices: ChatModel[]; identity: Identity; email: string; generation: number; profileRevision: string };
type Offer = Observation & { revision: string; expiresAt: number };
type Grant = { workspace?: true; receiptId: string; scopeHash: string; expiresAt: number; revision: string; binding: string };
const textPeriod = 8 * 3600_000;
const workspacePeriod = 30 * 86400_000;
const parent = { turns: 1, activeMs: 90000, inputBytes: 196608, outputBytes: 65536, tools: 16 };
const child = { turns: 1, activeMs: 60000, inputBytes: 8192, outputBytes: 32768, tools: 0 };
const workspaceLimits = { turns: 6, activeMs: 540000, inputBytes: 1179648, outputBytes: 393216, tools: 96 };
const limits = { turns: 1, activeMs: 90000, inputBytes: 8192, outputBytes: 32768, tools: 0 };
const object = (x: unknown): x is Frame => !!x && typeof x === "object" && !Array.isArray(x);
const zero = (x: unknown) => typeof x === "string" && /^0(?:\.0+)?$/.test(x);
const holdCode = (state: CodexAccountView["state"]) => state === "quota" ? "quota_exceeded" : "harness_billing_unproven";
function requireCurrent(ok: unknown): asserts ok { if (!ok) throw new AppError("account_changed", 409); }

const modelIds = ["gpt-6.2-sol", "gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6.1-sol",
  "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna"];

/** Register only standard, finite text controls. A catalog entry is not authority to run it. */
export function assistantRoutes(base: ApprovedModelRoute): ApprovedModelRoute[] {
  return modelIds.flatMap(modelId => {
    const efforts = chatEfforts.filter(effort => effort !== "ultra" || !modelId.endsWith("-luna"));
    const model = modelId === base.modelId ? base.selection.model :
      { ...base.selection.model, id: "trial_" + modelId.replaceAll(/[.-]/g, "_") };
    return efforts.map(effort => ({ ...structuredClone(base), modelId, efforts,
      selection: { route: base.selection.route, model, effort } }));
  });
}

/** The bounds of one owner request. Every provider gets the same ones. */
export const workspaceBudget = { work: workspaceLimits, parent };

/** One disclosure destination per model. Recheck every field including the effort before resolving that destination.
 * `others` are the fixed rows of further providers. They follow the Codex rows, so earlier destination ids stay the same. */
export function assistantDisclosure(config: RuntimeDisclosureConfig, base: ApprovedModelRoute, others: readonly ApprovedModelRoute[],
  catalogs: Parameters<typeof runtimeDisclosure>[2], githubRecipient?: Ref, approvals?: Parameters<typeof runtimeDisclosure>[5]) {
  const registered = [...assistantRoutes(base), ...others];
  const destinations = registered.filter(r => r.selection.effort === "low");
  const disclosure = runtimeDisclosure(config, destinations, catalogs, [], githubRecipient, approvals);
  return { ...disclosure, modelRoute(candidate: ApprovedModelRoute) {
    const exact = registered.find(r => equal(r.selection, candidate.selection));
    if (!exact || !equal({ ...exact, availability: candidate.availability }, candidate)) throw new AppError("route_unknown");
    return disclosure.modelRoute(destinations.find(r => r.modelId === exact.modelId)!);
  } };
}

function catalog(frame: Frame, registered: ApprovedModelRoute[]) {
  requireCurrent(Array.isArray(frame.data) && frame.data.length <= 64 && frame.nextCursor === null);
  const choices: ChatModel[] = [];
  for (const model of modelIds) {
    const matches = frame.data.filter(r => object(r) && r.model === model);
    const item = matches[0];
    if (matches.length !== 1 || !object(item) || item.hidden !== false || item.defaultServiceTier !== null ||
        !Array.isArray(item.inputModalities) || !item.inputModalities.includes("text") ||
        !Array.isArray(item.supportedReasoningEfforts)) continue;
    const allowed = item.supportedReasoningEfforts.map(e => object(e) ? e.reasoningEffort : null);
    const efforts = registered.filter(r => r.modelId === model && allowed.includes(r.selection.effort)).map(r => r.selection.effort);
    if (efforts.length) choices.push({ model, efforts });
  }
  requireCurrent(chatModels(choices) && choices[0]?.model === modelIds[0] && choices[0]?.efforts[0] === "low");
  return choices;
}

/** A full read must positively show a zero balance. Sparse events may only invalidate an earlier full read. */
export function trialUsage(identity: Identity, frame: Frame, rolling = false) {
  const bucket = frame.rateLimits;
  if (!object(bucket)) return "billing";
  if (!rolling) {
    const status = codexEntitlement(frame, identity);
    if (status !== "connected") return status;
    if (bucket.spendControlReached !== false || !object(bucket.credits) || !zero(bucket.credits.balance)) return "billing";
  } else {
    if (frame.accountId != null && frame.accountId !== identity.accountId ||
        bucket.planType != null && bucket.planType !== identity.plan) return "changed";
    if (bucket.limitId != null && bucket.limitId !== "codex" || bucket.rateLimitReachedType != null ||
        bucket.spendControlReached === true || frame.ordinaryUsageAllowed === false) return "quota";
    if (bucket.credits != null && (!object(bucket.credits) || bucket.credits.hasCredits !== false ||
        bucket.credits.unlimited !== false || bucket.credits.balance != null && !zero(bucket.credits.balance))) return "billing";
    for (const window of [bucket.primary, bucket.secondary]) if (window != null && (!object(window) ||
        typeof window.usedPercent !== "number" || !(window.usedPercent >= 0 && window.usedPercent < 100))) return "quota";
  }
  return "connected";
}

/**
 * One protected provider account for chat and owner-approved workspace operations. The launcher must
 * match the initiating device profile and owner generation, and give chat only a read-only managed login.
 * An observed login cannot dispatch. Only a fresh owner confirmation of the external reload setting and
 * the exact bounded policy creates a receipt. A previous text receipt never becomes a workspace grant.
 */
export async function openAssistant(options: {
  account: CodexAccount; host: CodexLoginHost; db: Database; installationId: string;
  owner(): Pick<OwnerPort, "current" | "install">; generation(): number; now(): number;
  matches(identity: Identity, generation: number): boolean;
  route: ApprovedModelRoute; bot: Ref;
  assistant?: {
    reader: PublicReader; computer: Ref; team(): TeamService;
    skills?(): readonly import("../skills/types").SkillRecord[];
    identity?: { matches(binding: string): boolean; remember(binding: string): void };
    /** The other provider that the owner may have added to the same rules. Codex renewal neither adds nor removes it. */
    partner?: Parameters<typeof s15PolicyProvider>[1];
  };
}) {
  const { host, account, db, installationId, now, generation } = options;
  const { assistant } = options;
  const workspace: TeamResource | null = assistant ? { ...assistant.computer, contract: "s15-team-resource/v1",
    label: "Workspace", kind: "workspace", scope: { kind: "team" }, purposes: [s15DefaultRefs.work.id],
    allowedBots: null, deniedBots: [], operations: ["read", "write", "input"], active: true, coordinationKey: assistant.computer.id } : null;
  const period = assistant ? workspacePeriod : textPeriod;
  const route = structuredClone(options.route);
  requireCurrent(route.provider === "codex" && route.charge === "subscription" && route.modelId === "gpt-6.2-sol" &&
    route.selection.effort === "low" && equal(route.efforts, ["low"]) && options.bot.id === "jit");
  route.availability = "available";
  const registered = assistantRoutes(route);
  const offered = (choices: ChatModel[]) => registered.filter(r =>
    choices.some(c => c.model === r.modelId && c.efforts.includes(r.selection.effort)));
  db.run("CREATE TABLE IF NOT EXISTS trial_grant (installation TEXT PRIMARY KEY, receipt TEXT NOT NULL)");
  const row = db.query<{ receipt: string }, [string]>("SELECT receipt FROM trial_grant WHERE installation=?").get(installationId);
  let grant: Grant | null = row ? JSON.parse(row.receipt) : null;
  const screenModels = new Set<string>();
  let observed: Observation | undefined, offer: Offer | undefined;
  let hold: CodexAccountView["state"] = "billing", busy = false, closed = false;
  let refresh: ReturnType<typeof setInterval> | undefined;
  const binding = (o: Observation, workspace = false) => digest(workspace ? "s16.assistant.binding.v1" : "h16.trial.binding.v1", {
    ...(workspace ? { computer: assistant?.computer, parent, child, workspaceLimits } : {}),
    installationId, cli: host.sha256, home: host.home, identity: o.identity, generation: o.generation, choices: o.choices, route, limits, bot: options.bot,
  });
  function clear() {
    grant = null;
    offer = undefined;
    db.run("DELETE FROM trial_grant WHERE installation=?", [installationId]);
  }
  function eligible(o: Observation) {
    const base = account.view();
    return !closed && o.generation === generation() && base.revision === o.profileRevision &&
      base.state === "billing" && options.matches(o.identity, o.generation);
  }
  function active() {
    return observed && grant && eligible(observed) && (!grant.workspace || assistant) && grant.binding === binding(observed, grant.workspace) &&
      grant.expiresAt > now() && grant.expiresAt <= now() + (grant.workspace ? workspacePeriod : textPeriod) ? grant : null;
  }
  function view(review = false): CodexAccountView {
    const base = account.view();
    if (closed || base.state === "connected") return { state: "unavailable", email: null, revision: base.revision };
    if (base.state !== "billing") return base;
    if (!observed) return { ...base, state: hold, email: null };
    if (!eligible(observed)) return { ...base, state: "changed", email: null };
    const valid = active();
    if (valid && !review) return { ...(assistant ? { workspace: !!valid.workspace } : {}), state: "connected", email: observed.email, revision: valid.revision, trialUntil: valid.expiresAt, choices: structuredClone(observed.choices) };
    if (!offer || offer.expiresAt - period + 600000 <= now()) offer = { ...observed, revision: randomUUID(), expiresAt: now() + period };
    return { ...(assistant ? { workspace: true } : {}), state: "review", email: offer.email, revision: offer.revision, trialUntil: offer.expiresAt, choices: structuredClone(offer.choices) };
  }
  /** The hold for a sign-in that is not ready. A used-up plan keeps its own reason, so the owner knows to wait. */
  const stopped = (state: typeof hold) => state === "quota" ? "quota" : "billing";
  function holdAt(state: typeof hold) {
    observed = undefined;
    hold = state;
    // A transport outage suspends dispatch. Preserve the original expiry for a fresh identity,
    // entitlement, model list and protocol check. Definitive account or billing changes revoke it.
    if (state === "unavailable" && assistant) offer = undefined;
    else clear();
  }
  async function inspect(guard: () => void) {
    guard();
    const profile = account.view(), g = generation();
    if (profile.state !== "billing") return holdAt(profile.state === "unavailable" || profile.state === "expired" ? "unavailable" : stopped(profile.state));
    let routed: string | null = null, read = false, invalid = false;
    const channel = await openAccountChannel(host, (method, params) => {
      if (method === "account/updated" && !read && !routed && initialRoutingPlan(params)) routed = initialRoutingPlan(params);
      else invalid = true;
    });
    try {
      const raw = await channel.request({ method: "account/read", params: { refreshToken: false } });
      read = true;
      guard();
      const identity = codexIdentity(raw);
      const email = object(raw.account) ? raw.account.email : null;
      if (invalid || !identity || routed !== null && routed !== identity.plan || typeof email !== "string" ||
          !accountView({ ...profile, email }, false) || !options.matches(identity, g)) return holdAt("changed");
      const snapshot = await channel.request({ method: "account/rateLimits/read", params: {} });
      guard();
      const status = trialUsage(identity, snapshot);
      if (status !== "connected") return holdAt(status);
      const models = await channel.request({ method: "model/list", params: { limit: 64, includeHidden: false } });
      const choices = catalog(models, registered);
      screenModels.clear();
      for (const model of models.data as Frame[]) if (Array.isArray(model.inputModalities) &&
        model.inputModalities.includes("image") && typeof model.model === "string") screenModels.add(model.model);
      guard();
      const next = { identity, email, choices, generation: g, profileRevision: profile.revision };
      if (offer && !equal(offer.choices, choices)) offer = undefined;
      requireCurrent(!invalid && eligible(next));
      if (grant && binding(next, grant.workspace) !== grant.binding) clear();
      if (!observed || !equal(observed, next)) {
        await probe(identity);
        guard();
        requireCurrent(!invalid && eligible(next));
      }
      observed = next;
    } finally { await channel.close(); }
  }
  function policyFor(expiresAt: number, choices: ChatModel[], workspace = !!assistant, extraBots: Ref[] = []): PolicyInput {
    if (workspace && assistant) {
      const policy = s15DefaultPolicy({ now: 0, lifetimeMs: expiresAt, bot: options.bot, extraBots, budget: null,
        resources: [{ ref: assistant.computer, kind: "computer", label: "Workspace", adapters: [{ id: "s16_files", operations: ["artifact_create"] }, { id: "working_vm", operations: ["vm_write", "vm_shell", "vm_system_admin", "vm_snapshot", "vm_acquire"] }, { id: "private_disclosure", operations: ["disclose"] }] }],
        selections: offered(choices).map(r => ({ selection: r.selection, recipient: r.recipient, charge: "subscription", label: r.modelId })) });
      requireCurrent(policy);
      return policy;
    }
    return { purposes: [s15DefaultRefs.work, s15DefaultRefs.interpretation], interpretationPurpose: s15DefaultRefs.interpretation,
      resources: [], rules: [], budget: null, recipients: [route.recipient], bots: [options.bot], selections: offered(choices).map(r => r.selection), expiresAt };
  }
  function connection() {
    const receipt = active();
    if (!observed || !receipt) throw new AppError(holdCode(hold));
    return { ...observed.identity, instanceId: "qualification", home: host.home, revision: receipt.revision };
  }
  const chat: CodexChatHost = {
    selectable: true,
    ...(assistant ? {
      assistant: { reader: assistant.reader, fileResource: assistant.computer.id, workspaceReady: () => !!active()?.workspace },
      screenImages: (instanceId: string, route: ApprovedModelRoute) =>
        instanceId === "qualification" && !!active()?.workspace && screenModels.has(route.modelId),
      coding: { limit: parent }, delegation: { parent, child,
        // A read-only helper receives a slice of the workspace budget. Isolated search
        // and other text-only children keep their original ceiling and no tool access.
        reader: { ...child, inputBytes: 49152, tools: 5 } },
    } : {}),
    registry: {
      list() {
        const available = active() ? offered(observed!.choices) : [];
        return registered.map(r => ({ ...structuredClone(r), availability: available.includes(r) ? "available" : "unavailable" }));
      },
      current(selection) {
        const item = registered.find(r => equal(r.selection, selection));
        if (!item) return null;
        const available = active() && offered(observed!.choices).includes(item);
        return { ...structuredClone(item), availability: available ? "available" : "unavailable" };
      },
      pins: () => ({ route: null, model: null, effort: null }),
    },
    current(work, selected) {
      const receipt = active();
      if (!receipt || selected.instanceId !== "qualification" || selected.revision !== receipt.revision ||
          !equal(selected.route, chat.registry.current(work.request.selection)) || selected.route.availability !== "available" ||
          work.ownerGeneration !== generation()) return null;
      // The per-work policy guard separately verifies active Bot membership, resources, recipients,
      // fences and each specific action. A workspace receipt bounds the provider independently of those approvals.
      if (assistant && receipt.workspace) {
        return { contract: "s16-harness-budget/v1", billing: "subscription-included-only", receiptId: receipt.receiptId,
          instanceId: selected.instanceId, ownerGeneration: work.ownerGeneration, scopeHash: work.policyHash,
          expiresAt: receipt.expiresAt, concurrency: 2, limits: { ...workspaceLimits }, parentReserve: { ...parent } };
      }
      if (work.policyHash !== receipt.scopeHash ||
          !equal(work.request.bot, options.bot) || work.request.resources.length || work.request.access !== "read" ||
          work.request.intent !== "inspect") return null;
      return { contract: "s16-harness-budget/v1", billing: "subscription-included-only", receiptId: receipt.receiptId,
        instanceId: selected.instanceId, ownerGeneration: work.ownerGeneration, scopeHash: receipt.scopeHash,
        expiresAt: receipt.expiresAt, concurrency: 1, limits: { ...limits }, parentReserve: { ...limits } };
    },
    verifyUsage(bound, snapshot, rolling) {
      requireCurrent(equal(bound, connection()));
      const state = trialUsage(bound, snapshot, rolling);
      if (state !== "connected") { holdAt(state); throw new AppError(holdCode(state)); }
    },
    /** Only a used-up plan has its own reason here. The ordinary checks name every other one. */
    hold: selection => hold === "quota" && !active() && registered.some(r => equal(r.selection, selection)) ? { code: holdCode(hold) } : null,
    launch(spec, screenTurn) { connection(); return host.launch(spec, screenTurn); },
  };
  const managed: CodexAccount = {
    view, connection,
    async command(input, guard) {
      guard();
      requireCurrent(!busy && !closed && object(input) && Object.keys(input).length === 2 && input.revision === view().revision);
      if (input.action === "reviewWorkspace") {
        requireCurrent(assistant && active() && !grant?.workspace);
        return view(true);
      }
      busy = true;
      try {
        if (input.action === "logout" || input.action === "cancel" || input.action === "start") holdAt("billing");
        const result = await account.command({ ...input, revision: account.view().revision }, guard);
        guard();
        if (result.state !== "billing") { holdAt(stopped(result.state)); return result; }
        await inspect(guard);
        guard();
        return view();
      } catch (error) { holdAt("unavailable"); throw error; }
      finally { busy = false; }
    },
    async approveChat(input, actor, guard) {
      guard();
      requireCurrent(!closed && !busy && object(input) && Object.keys(input).length === 2 && input.action === (assistant ? "enableWorkspace" : "confirmReloadOff"));
      if (grant && !!grant.workspace === !!assistant && active() && input.revision === grant.revision) return view();
      const reviewed = offer;
      requireCurrent(reviewed && input.revision === reviewed.revision && eligible(reviewed) && view(true).revision === input.revision);
      const owner = options.owner(), principal = actor as OwnerActor;
      const previous = owner.current(principal), partner = assistant?.partner;
      const alone = (policy: PolicyInput) => partner ? s15PolicyProvider(policy, partner, false) : policy;
      const joined = !!previous && !!partner && previous.recipients.some(r => equal(r, partner.recipient));
      const carried = (policy: PolicyInput) => joined ? s15PolicyProvider(policy, partner!, true) : policy;
      // A Bot explicitly added under these rules stays registered across a provider renewal.
      // A restricted Bot, non-default rule or extra destination still requires separate policy review.
      const extraBots = assistant && previous ? previous.bots.filter(bot => !equal(bot, options.bot)) : [];
      // Only retain memberships already on this policy. A profile reconnect cannot select
      // a candidate, install a new resource, restore a revoked pin or add an adapter.
      const workspacePolicy = (expiresAt: number) => {
        const proposed = policyFor(expiresAt, reviewed.choices, !!assistant, extraBots);
        if (!assistant || !previous) return proposed;
        const skills = previous.resources.filter(ref => /^skr_[a-f0-9]{24}$/.test(ref.id));
        if (!skills.length) return proposed;
        const records = assistant.skills?.() ?? [];
        for (const ref of skills) {
          const record = records.find(item => equal(item.resource, ref));
          const member = assistant.team().resourceRecord(ref.id);
          requireCurrent(record && record.ownerGeneration === generation() && record.state === "active" &&
            record.activePin && record.review?.pin === record.activePin && !record.review.executable &&
            !Object.keys(record.review.dependencies).length && member?.active && member.kind === "data" &&
            member.revision === ref.revision && member.generation === ref.generation);
        }
        return { ...proposed, resources: [...proposed.resources, ...skills] };
      };
      if (previous) {
        const { contract, ownerGeneration, revision, ...standing } = previous, prior = alone(standing);
        // ChatGPT may offer other models than last time. A rule that the owner limited to some models still needs a separate review.
        const apart = (policy: PolicyInput) => ({ ...policy, selections: [],
          rules: policy.rules.map(rule => equal(rule.selections, policy.selections) ? { ...rule, selections: [] } : rule) });
        requireCurrent(ownerGeneration === generation() && (equal(apart(prior), apart(workspacePolicy(previous.expiresAt))) ||
          !!assistant && equal(apart(prior), apart(policyFor(previous.expiresAt, reviewed.choices, false)))) &&
          prior.selections.every(selection => registered.some(r => equal(r.selection, selection))));
      }
      busy = true;
      try {
        await inspect(guard);
        guard();
        requireCurrent(offer === reviewed && observed && equal(observed.identity, reviewed.identity) &&
          observed.email === reviewed.email && eligible(reviewed) && view(true).revision === reviewed.revision);
        const { expiresAt, revision } = reviewed;
        const receiptId = digest(assistant ? "s16.assistant.reload-off.v1" : "h16.trial.reload-off.v1", {
          binding: binding(reviewed, !!assistant), expiresAt, revision, concurrency: assistant ? 2 : 1, limits: assistant ? workspaceLimits : limits });
        // Recheck after provider I/O. Revocation does not change the revision number.
        requireCurrent(equal(owner.current(principal), previous));
        if (previous) {
          try { owner.current(principal, { requireUsable: true }); }
          catch (error) { requireCurrent(error instanceof PolicyError && error.code === "expired"); }
        }
        // A fresh profile has no receipt. Only after explicit confirmation of the same identity can it retain the expiry,
        // and with the full live scope also the revision, that protects file history and earlier answers.
        // The receipt also covers the offered models, so it is compared with the models that the earlier rules name.
        const identity = binding(reviewed, !!assistant), earlier: ChatModel[] = [];
        for (const { modelId, selection } of registered) if (previous?.selections.some(s => equal(s, selection))) {
          const model = earlier.find(item => item.model === modelId);
          if (model) model.efforts.push(selection.effort); else earlier.push({ model: modelId, efforts: [selection.effort] });
        }
        const same = !!previous && previous.expiresAt > now() && !!assistant?.identity?.matches(binding({ ...reviewed, choices: earlier }, true));
        const proposed = carried(workspacePolicy(same ? previous.expiresAt : expiresAt));
        if (workspace && assistant) {
          // Never revive a disabled resource or overwrite a narrower Bot restriction. A registration
          // has no execution power on its own. Only a current policy and a matching grant can run work.
          const team = assistant.team(), existing = team.resourceRecord(workspace.id);
          if (!existing) team.register(principal, "workspace_" + receiptId.slice(0,40), 0, workspace);
          else requireCurrent(existing.active && existing.kind === "workspace" && existing.revision === workspace.revision &&
            existing.generation === workspace.generation);
          guard();
        }
        const unchanged = same && equal(previous, { ...proposed, contract: previous.contract, revision: previous.revision, ownerGeneration: generation() });
        const standing = unchanged ? previous : owner.install(principal, receiptId, previous?.revision ?? 0, proposed);
        guard();
        requireCurrent(eligible(reviewed) && standing.ownerGeneration === generation());
        const next = { ...(assistant ? { workspace: true as const } : {}), binding: identity, receiptId, scopeHash: digest("s15.policy.v1", standing), expiresAt: Math.min(expiresAt, standing.expiresAt), revision };
        assistant?.identity?.remember(identity);
        db.run("INSERT OR REPLACE INTO trial_grant VALUES (?,?)", [installationId, JSON.stringify(next)]);
        grant = next;
        offer = undefined;
        return view();
      } catch (error) {
        offer = undefined;
        throw error;
      } finally { busy = false; }
    },
    async close() { closed = true; clearInterval(refresh); await account.close(); },
  };
  // Negotiate the real, ephemeral, tool-free thread before offering any action. Never start a turn here.
  async function probe(identity: Identity) {
    const child = host.launch({ args: ["app-server", "--listen", "stdio://", "-c", 'forced_login_method="chatgpt"'],
      cwd: "/empty", env: { HOME: "/empty", CODEX_HOME: host.home }, isolation: "provider-only" });
    const session = await openCodexSession({ instanceId: "qualification", attemptId: "preflight", child, cwd: "/empty",
      userId: identity.userId, model: route.modelId, connection: { ...identity, effort: route.selection.effort, home: host.home },
      timeoutMs: 20000, signal: new AbortController().signal, verifyUsage(snapshot, rolling) {
        requireCurrent(trialUsage(identity, snapshot, rolling) === "connected");
      } });
    await session.close();
  }
  try { await inspect(() => {}); } catch { holdAt("unavailable"); }
  const existing = active();
  if (existing?.workspace) assistant?.identity?.remember(existing.binding);
  // Recheck a temporarily unavailable profile with the original receipt only. Never sign in,
  // extend its lifetime or retry a message in the background.
  if (assistant) {
    refresh = setInterval(() => {
      if (busy || closed || !grant || grant.expiresAt <= now() || account.view().state !== "billing" ||
          observed && eligible(observed)) return;
      busy = true;
      void inspect(() => requireCurrent(!closed)).catch(() => { if (!closed) holdAt("unavailable"); })
        .finally(() => { busy = false; });
    }, 60000);
    refresh.unref();
  }
  // The additional destination exists only during the exact, active workspace grant. File lineage,
  // Bot scope, source withdrawal and model identity are independently checked on every disclosure.
  function approvals(): import("../../s15/disclosure").RecipientApproval[] {
    const current = active();
    return !current?.workspace || !assistant ? [] : [s15DefaultRefs.interpretation, s15DefaultRefs.work].map(purpose => ({
      recipient: route.recipient, purpose, resources: [assistant.computer], dataClasses: ["private"], sources: null,
      expiresAt: current.expiresAt,
    }));
  }
  return { account: managed, chat, approvals };
}
