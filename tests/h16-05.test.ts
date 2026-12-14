import { codexDecisionChannel } from "../src/s16/harness/decision-channel";
import { childLines } from "../src/s16/harness/stdio";
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fixture, ref, selection } from "./fixtures/s15-policy";
import { zero } from "../src/s15/policy/validation";
import { ConversationApplication, ConversationStore, conversationOwnerView, createConversationPolicy,
  createConversationPolicyTools } from "../src/s15/conversation";
import { cardFacts } from "../src/s16/client/action-card";
import { createHarnessApprovalBridge, registerCodexCallback, type HarnessReviewScope } from "../src/s16/harness/approval";
import type { HarnessRequest } from "../src/s16/harness/session";
import { openCodexSession } from "../src/s16/harness/codex";

const done: (() => void)[] = [];
afterEach(() => { for (const close of done.splice(0).reverse()) close(); });
const uid = () => crypto.randomUUID();
function setup() {
  const bridge = createHarnessApprovalBridge();
  const f = fixture({ adapters: [bridge.adapter] });
  const stop = new AbortController();
  done.push(() => { stop.abort(); f.cleanup(); });
  const rule = f.input.rules[0]!;
  rule.adapters.push(bridge.adapter.id);
  rule.operations.push("harness_response");
  f.add("purpose", ref("interpret"));
  f.input.purposes.push(ref("interpret"));
  f.input.interpretationPurpose = ref("interpret");
  f.install();
  const actor = f.admit({ access: "reversible_write" }).actor!;
  const scope: HarnessReviewScope = {
    instanceId: "provider", attemptId: "attempt", threadId: "thread", turnId: "turn", itemId: "item",
    installationId: "test_installation", conversationId: "conversation", workspace: ref("repo"), leaseId: "lease",
    memberRevision: 1, recipient: ref("payee"), expiresAt: 80000,
    effect: { kind: "command", command: "pwd", cwd: "/workspace", inputsSha256: "a".repeat(64) },
  };
  const sent: string[] = [];
  let available = true, uncertain = false;
  function request(kind: HarnessRequest["kind"], callback: string, override: Record<string, unknown> = {}) {
    const value: HarnessRequest = Object.freeze({ kind, callbackId: kind === "command" ? callback : null, itemId: "item" });
    const params = { threadId: "thread", turnId: "turn", itemId: value.itemId, startedAtMs: f.now,
      ...(kind === "command" ? { approvalId: callback, kind: "command", environmentId: "guest", command: "pwd",
        cwd: "/workspace", availableDecisions: ["accept", "acceptForSession", "decline"] } : {}), ...override };
    registerCodexCallback(value, {
      instanceId: "provider", attemptId: "attempt", threadId: "thread", turnId: "turn", rpcId: callback, params, guest: true,
      live: () => available, async reply(decision) { sent.push(callback + "/" + decision); if (uncertain) throw new Error("lost"); },
    });
    return value;
  }
  function offer(value: HarnessRequest) {
    return bridge.offer({ request: value, actor, work: f.service.work, signal: stop.signal, current: () => scope, onAction() {} });
  }
  return { f, actor, bridge, stop, scope, request, offer, sent, lose() { available = false; }, uncertain() { uncertain = true; } };
}

test("a real presented chat card approves one live callback and a duplicate returns its receipt", async () => {
  const { f, scope, sent, bridge, request, stop } = setup();
  const policy = createConversationPolicy(f.service, {
    ownerId: "owner", ownerGeneration: () => 1, bot: ref("bot"), selection, route: { provider: "codex", model: "scripted" },
    limits: { modelCalls: 5, toolCalls: 4, outputBytes: 4096, activeMs: 60000 }, modelCallUpperBound: { ...zero(), calls: 1 },
  });
  const store = new ConversationStore(join(f.dir, "conversation.sqlite"), "test_installation", true);
  done.push(() => store.close());
  const empty = createConversationPolicyTools(f.service, []);
  const app = new ConversationApplication(store, {
    policy, nativeDirectory: join(f.dir, "native"), tools: { async open(work, input) {
      bridge.offer({ work: f.service.work, actor: work.actor, request: request("command", "chat"), current: () => scope,
        signal: stop.signal, onAction: input.onAction! });
      return empty.open(work, input);
    } },
    model: { provider: "codex", id: "scripted", async *stream(input) {
      const text = input.systemPrompt.includes("JIT_ISOLATED_INTERPRETATION_V1") ?
        JSON.stringify({ intent: "execute", purposeId: "purpose", resourceIds: ["repo"], access: "reversible_write", subject: null }) : "Pending";
      yield { type: "message_complete", message: { type: "assistant", id: uid(), content: [{ type: "text", text }] } };
    } },
    clock: { now: () => f.now, sleep: (_ms, signal) => new Promise<void>((_, reject) =>
      signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true })) },
  });
  try {
    const submit = (text: string) => app.submit(f.owner, { contract: "s15-conversation/v1", conversationId: "conversation",
      requestId: uid(), text, continuation: null });
    submit("Edit the repo");
    await app.drain();
    const slip = conversationOwnerView(app, f.owner, "conversation").needsYou[0]!.slip!;
    expect(slip.canApprove).toBe(true);
    expect(cardFacts(slip)).toMatchObject({ kind: "harness", body: "pwd", target: "/workspace", known: false });
    submit("Approve");
    await app.drain();
    expect(sent).toEqual([]);
    const { id, revision, actionHash } = slip.action;
    const press = { contract: "s15-conversation-decision/v1", requestId: uid(), conversationId: "conversation",
      decision: "approve", action: { id, revision, actionHash } };
    expect(() => app.decide(f.owner, { ...press, conversationId: "other" })).toThrow();
    const receipt = app.decide(f.owner, press);
    expect(app.decide(f.owner, press)).toEqual(receipt);
    await app.drain();
    expect(sent).toEqual(["chat/accept"]);
    expect(app.decide(f.owner, press)).toEqual(receipt);
  } finally { await app.shutdown(); }
});

test("one item with two callbacks has independent receipts, races and final sends", async () => {
  const p = setup(), { f } = p;
  const first = p.request("command", "one");
  const a = p.offer(first), b = p.offer(p.request("command", "two"));
  expect(() => p.offer(first)).toThrow();
  expect(() => p.offer({ ...first })).toThrow();
  expect(a.reference.actionHash).not.toBe(b.reference.actionHash);
  await expect(f.service.work.dispatch(p.actor, a.reference)).rejects.toThrow("approval_required");
  const outcomes = await Promise.allSettled(["approve", "deny"].map(async decision =>
    f.approve(a.reference, decision as "approve" | "deny")));
  expect(outcomes.filter(row => row.status === "fulfilled")).toHaveLength(1);
  f.approve(b.reference, "deny");
  b.check(); b.check();
  expect((await f.service.work.dispatch(p.actor, a.reference)).outcome).toBe("succeeded");
  await expect(f.service.work.dispatch(p.actor, a.reference)).rejects.toThrow("already_claimed");
  expect(p.sent).toEqual(["two/decline", "one/accept"]);
});

test("no approval for broad permission, network, stdin, root, unknown, opaque or missing patch requests", () => {
  for (const [kind, patch] of [
    ["permissions", {}], ["command", { kind: "writeStdin" }], ["command", { command: null }],
    ["command", { proposedExecpolicyAmendment: ["pwd"] }], ["command", { availableDecisions: ["acceptForSession"] }],
    ["command", { networkApprovalContext: {} }], ["command", { unknown: true }], ["command", { environmentId: "local" }],
    ["command", { additionalPermissions: {} }], ["file", { grantRoot: "/workspace" }], ["file", {}],
  ] as const) {
    const p = setup();
    if (kind === "file" && "grantRoot" in patch) p.scope.effect = { kind: "file", path: "/workspace/x", baseSha256: "0".repeat(64), patch: "+ok" };
    const { reference, check } = p.offer(p.request(kind, "blocked", patch));
    expect(p.f.service.owner.actionSlip(p.f.owner, reference).canApprove).toBe(false);
    expect(() => p.f.approve(reference)).toThrow();
    p.f.approve(reference, "deny");
    check();
    expect(p.sent).toEqual(["blocked/decline"]);
  }
});

test("recheck patch, base, command input, directory, policy, membership, lease, expiry and callback after approval", async () => {
  for (const change of ["patch", "base", "inputs", "directory", "policy", "membership", "lease", "expiry", "lost", "stop", "thread", "item", "attempt"]) {
    const p = setup();
    const file = change === "patch" || change === "base";
    if (file) p.scope.effect = { kind: "file", path: "/workspace/x", baseSha256: "a".repeat(64), patch: "+ok" };
    const { reference } = p.offer(p.request(file ? "file" : "command", "live"));
    p.f.approve(reference);
    if (p.scope.effect?.kind === "file") {
      if (change === "base") p.scope.effect.baseSha256 = "b".repeat(64);
      else p.scope.effect.patch = "+changed";
    }
    if (p.scope.effect?.kind === "command") {
      if (change === "directory") p.scope.effect.cwd = "/other";
      if (change === "inputs") p.scope.effect.inputsSha256 = "b".repeat(64);
    }
    if (change === "policy") p.f.install();
    if (change === "membership") p.scope.memberRevision++;
    if (change === "lease") p.scope.leaseId = "other";
    if (change === "expiry") p.f.now = p.scope.expiresAt;
    if (change === "thread") p.scope.threadId = "foreign";
    if (change === "item") p.scope.itemId = "other";
    if (change === "attempt") p.scope.attemptId = "later";
    if (change === "lost") p.lose();
    if (change === "stop") p.stop.abort();
    await expect(p.f.service.work.dispatch(p.actor, reference)).rejects.toThrow();
    expect(p.sent).not.toContain("live/accept");
  }
});

test("missing live callback or loss after the write never replays across restart", async () => {
  const p = setup(), { f } = p;
  const { reference } = p.offer(p.request("command", "uncertain"));
  f.approve(reference);
  p.uncertain();
  const observation = await f.service.work.dispatch(p.actor, reference);
  expect(observation).toMatchObject({ outcome: "unknown", transportSettled: false });
  f.reopen();
  const old = f.service.owner.actionSlip(f.service.owner.authenticate("fixture_owner_session"), reference);
  await expect(f.service.work.dispatch(f.service.control.bindWork(old.action.workId), reference)).rejects.toThrow();
  expect(p.sent).toEqual(["uncertain/accept"]);
});

test("claim committed before a disconnect cannot be repeated even if the reply never began", async () => {
  const p = setup(), { f } = p, original = p.bridge.adapter.perform;
  const { reference } = p.offer(p.request("command", "claimed"));
  f.approve(reference);
  p.bridge.adapter.perform = async () => { throw new Error("after_claim"); };
  expect((await f.service.work.dispatch(p.actor, reference)).outcome).toBe("not_dispatched");
  p.bridge.adapter.perform = original;
  f.reopen();
  const before = f.service.owner.actionSlip(f.service.owner.authenticate("fixture_owner_session"), reference);
  await expect(f.service.work.dispatch(f.service.control.bindWork(before.action.workId), reference)).rejects.toThrow("already_claimed");
  expect(p.sent).toEqual([]);
});

test("a real stdio callback from an unqualified profile gets a blocked card and only a denial", async () => {
  const p = setup();
  const child = spawn(process.execPath, [join(import.meta.dir, "fixtures/h16-stdio.ts"), "callbacks"], { stdio: "pipe", env: {} });
  const session = await openCodexSession({ child, instanceId: "provider", attemptId: "attempt", cwd: "/sandbox",
    userId: "user", model: "fixture-model", timeoutMs: 5000, signal: p.stop.signal });
  try {
    await session.startTurn("hello");
    const requests: HarnessRequest[] = [];
    for await (const event of session.events) {
      if (event.type === "request") {
        requests.push(event.request);
        if (requests.length !== 3) continue;
        for (const index of [1, 2, 0]) {
          const card = p.offer(requests[index]!);
          expect(p.f.service.owner.actionSlip(p.f.owner, card.reference).canApprove).toBe(false);
          p.f.approve(card.reference, "deny");
          card.check();
        }
      }
      if (event.type === "terminal") expect(event.status).toBe("completed");
    }
    expect(requests).toHaveLength(3);
  } finally { await session.close(); }
});

test("observed scope drift burns the card even if the old values later reappear", () => {
  const p = setup();
  const { reference } = p.offer(p.request("command", "one"));
  p.scope.memberRevision++;
  expect(p.f.service.owner.actionSlip(p.f.owner, reference).canApprove).toBe(false);
  p.scope.memberRevision--;
  expect(() => p.f.approve(reference)).toThrow();
  expect(p.sent).toEqual([]);
});

test("drift after approval declines the live request once without consuming initially blocked cards", () => {
  const p = setup();
  const approved = p.offer(p.request("command", "ok"));
  const blocked = p.offer(p.request("permissions", "wide"));
  p.f.approve(approved.reference);
  p.scope.leaseId = "other";
  approved.check();
  approved.check();
  blocked.check();
  expect(p.sent).toEqual(["ok/decline"]);
  expect(p.f.service.owner.actionSlip(p.f.owner, approved.reference).state).toBe("unsupported");
  expect(p.f.service.owner.actionSlip(p.f.owner, blocked.reference)).toMatchObject({ state: "pending", canApprove: false });
  p.f.approve(blocked.reference, "deny");
  blocked.check();
  expect(p.sent).toEqual(["ok/decline", "wide/decline"]);
});

for (const mode of ["ack", "lost"]) {
  test("qualified stdio replies accept once and waits for native resolution: " + mode, async () => {
    const p = setup();
    const child = spawn(process.execPath, [join(import.meta.dir, "fixtures/h16-decisions.ts"), mode], { stdio: "pipe", env: {} });
    const requested = Promise.withResolvers<HarnessRequest>(), sent = Promise.withResolvers<void>();
    let live = true, finished = false;
    const decisions = codexDecisionChannel({ instanceId: "provider", attemptId: "attempt" }, frame => pipe.write(frame));
    const pipe = childLines(child, raw => {
      const frame = raw as { id: string; method: string; params: Record<string, string> };
      if (frame.method === "thread/started") decisions.select(frame.params.environments, frame.params.roots);
      else if (frame.method === "item/commandExecution/requestApproval") {
        const request = Object.freeze({ kind: "command" as const, callbackId: null, itemId: "item" });
        decisions.bind(request, frame.id, frame.params, "thread", "turn", () => live, () => { live = false; });
        requested.resolve(request);
      } else if (frame.method === "fixture/writeObserved") sent.resolve();
      else if (frame.method === "serverRequest/resolved") decisions.resolved(frame.params.requestId!);
    }, () => decisions.close(new Error("lost")));
    try {
      const { reference } = p.offer(await requested.promise);
      p.f.approve(reference);
      const receipt = p.f.service.work.dispatch(p.actor, reference).finally(() => { finished = true; });
      await sent.promise;
      expect(finished).toBe(false);
      await expect(p.f.service.work.dispatch(p.actor, reference)).rejects.toThrow("already_claimed");
      pipe.write({ method: "fixture/finish" });
      expect((await receipt).outcome).toBe(mode === "ack" ? "succeeded" : "unknown");
    } finally { await pipe.close(); }
  });
}
