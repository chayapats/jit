import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createBoxBackend } from "../src/exec/box-backend";
import type { BotComputer, ComputerHandle } from "../src/s14/computer-types";
import { boundedText, content } from "../src/s15/conversation/validation";
import { createGithubVmWorkspace } from "../src/s15/github/workspace";
import { CodingRuntimeFixture } from "./fixtures/s14-coding";
import { ref } from "./fixtures/s15-policy";
import { chatFixture } from "./fixtures/h16-chat";

const clean: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of clean.splice(0).reverse()) await close(); });
const command = "Fix issue #42 in fixture/sandbox and open a PR";
const follow = command + " and follow CI and fix failures";
async function setup(profile: "personal" | "default" = "personal", multiple = false) {
  const runtime = new CodingRuntimeFixture();
  clean.push(async () => rmSync(runtime.root, { recursive: true, force: true }));
  await runtime.seed();
  let source = "/workspace/repositories/repo";
  writeFileSync(runtime.local(source + "/behavior.test.ts"), 'import {test,expect} from "bun:test"; test("acceptance",()=>expect(Bun.file("answer.txt").text()).resolves.toBe("fixed\\n"));\n');
  writeFileSync(runtime.local(source + "/example.txt"), "before\n");
  await runtime.git("add", ".");
  await runtime.git("commit", "-qm", "Add real Bun acceptance test");
  const base = await runtime.git("rev-parse", "HEAD");
  const additional: { path: string; text: string }[] = [];
  const state = { workId: "", opened: 0, closed: 0, tests: 0, bundles: [] as string[], file: "answer.txt", value: "fixed\n", tool: "jit_write", beforeTest: () => {} };
  runtime.beforeSpawn = async command => { if (command === "bun test") { state.tests++; state.beforeTest(); } };
  const w = await chatFixture({ profile, calls: repair => [
    { tool: "jit_list", arguments: {} },
    { tool: "jit_read", arguments: { path: "answer.txt" } },
    { tool: state.tool, arguments: { path: repair ? "repair.txt" : state.file, text: state.value } },
    ...additional.map(args => ({ tool: "jit_write", arguments: args })),
    { tool: "jit_test", arguments: { index: 0 } },
  ], tune: options => {
    options.conversation.limits.toolCalls = 64;
    if (multiple) options.github = { ...options.github!, repositories: [...options.github!.repositories,
      { name: "other/approved", target: "main", resource: ref("account") }] };
    options.github!.workspace = ({ policy }) => createGithubVmWorkspace({
      vm: { async openAttempt(_actor, lease) {
        state.workId = lease.workId;
        const actor = policy.control.bindWork(lease.workId);
        state.opened++;
        const handle = { computerId: "fixture", generation: 1 } as ComputerHandle;
        runtime.handles.set(handle, {} as BotComputer);
        const backend = createBoxBackend({ exec: (_h, request) => runtime.exec(handle, request, () => policy.work.guard(actor)) },
          { projectId: "fixture", name: "fixture", mode: "workspace", profile: false, workspaceRoot: "/workspace", temporaryDirectory: "/tmp" });
        return { backend, definitions: [], evidence: () => [{ transport: "closed", execution: "guest_scope_empty" }],
          async cancel() {}, async close() { state.closed++; runtime.handles.delete(handle); } };
      } }, vmId: "vm", policy, nativeDirectory: runtime.root, route: options.conversation.route,
      modelCallUpperBound: options.conversation.modelCallUpperBound, maxTurns: 1, activeMs: 30000, maxBundleBytes: 1000000,
      tests: [{ command: "bun test", timeoutMs: 10000 }],
      async preload(b, selection, guard) {
        guard();
        const path = "/workspace/coding/" + selection.id;
        const r = await b.spawn({ cwd: "/workspace", command: "mkdir -p /workspace/coding && git -c core.hooksPath=/dev/null clone --no-local --template= " + source + " " + path, timeoutMs: 10000 });
        if (r.exitCode !== 0) throw Error("fixture clone failed");
        source = path;
        return path;
      },
      capture(bytes, hash) {
        expect(hash).toBe(createHash("sha256").update(bytes).digest("hex"));
        state.bundles.push(hash);
        return ref("bundle");
      },
      verifyCriteria({ criteria, evidence }) {
        return criteria.map(c => ({ id: c.id, passed: evidence.tests.every(t => t.exitCode === 0), evidence: [evidence.source] }));
      },
    });
    return options;
  } });
  clean.push(() => w.f.close());
  w.f.protocol.value.base = base;
  w.config.intent = "execute";
  return { ...w, state, runtime, additional, read: (path: string) => readFileSync(runtime.local(source + "/" + path), "utf8"), gateway: w.f.protocol, operations: () => w.f.protocol.calls.map(c => c.operation.kind) };
}

test("owner selects without starting, then one official protocol turn edits, tests and publishes a verified PR", async () => {
  const { f, state, gateway, operations, config } = await setup();
  expect((await f.chat("Select issue #42")).state).toBe("accepted");
  expect(state.opened).toBe(0);
  expect(gateway.reads).toBe(0);
  const row = await f.chat("Fix that issue, open a PR", "start");
  expect({ state: row.state, code: row.code, vm: state.closed, tests: state.tests, ops: operations() }).toEqual({
    state: "completed", code: null, vm: 1, tests: 2, ops: ["push", "pr_create"] });
  expect(row.result).toBe("[PR #1](https://github.com/fixture/sandbox/pull/1)");
  expect(state.bundles).toHaveLength(1);
  expect(gateway.value.pull?.head).toBe(gateway.calls[0]!.head);
  expect(config.launches).toBe(2);
  expect(config.exited).toBe(config.launches);
  expect(f.modelPrompts).toEqual([]);
  expect(f.interpreterPrompts).toEqual([]);
  expect(f.implementations).toBe(0);
});

test("pending CI releases the VM, survives restart, repairs on a new lease and stops before merge", async () => {
  const { f, state, operations, gateway, config, snapshot } = await setup();
  const row = await f.chat(follow, "follow");
  expect({ code: row.code, result: row.result }).toEqual({ code: null, result: "[PR #1](https://github.com/fixture/sandbox/pull/1)" });
  await f.service.drain();
  const progress = () => f.service.github!.chatProgress(row.authority!.id);
  expect(progress()).toMatchObject({ state: "waiting_ci", attempts: 0, checks: ["ci"] });
  expect(state.closed).toBe(1);
  expect((await snapshot()).conversation.rows[0].github).toMatchObject({ state: "waiting_ci", tests: 1, checks: ["ci"] });
  await f.reopen();
  expect((await f.chat(follow, "follow")).receipt).toEqual(row.receipt);
  expect(operations()).toEqual(["push", "pr_create"]);
  gateway.green();
  const before = gateway.value.pull!.head;
  gateway.value.pull!.checks[0]!.state = "failure";
  f.advance(12);
  await f.service.drain();
  expect({ progress: progress(), operations: operations() }).toMatchObject({ progress: { state: "active", attempts: 1 }, operations: ["push", "pr_create", "push"] });
  expect(gateway.calls[2]?.operation).toMatchObject({ previous: before });
  expect(gateway.value.pull!.head).not.toBe(before);
  expect(state.opened).toBe(2);
  expect(state.closed).toBe(2);
  expect(state.tests).toBe(4);
  expect(new Set(state.bundles).size).toBe(2);
  expect(config.exited).toBe(config.launches);
  expect(config.launches).toBe(3);
  gateway.green();
  const approved = gateway.value.pull!.reviews;
  gateway.value.pull!.reviews = [];
  f.advance(12);
  await f.service.drain();
  expect(progress()).toMatchObject({ state: "waiting_review", checks: [], needsReview: true });
  gateway.value.pull!.reviews = approved;
  gateway.bump();
  f.advance(12);
  await f.service.drain();
  expect(progress()).toMatchObject({ state: "reviewed", checks: [], needsReview: false });
  expect(gateway.value.pull?.state).toBe("open");
  expect(operations()).toEqual(["push", "pr_create", "push"]);
  expect(JSON.stringify(await snapshot())).not.toMatch(/Fictional|999 merged|jit_test|fixture_gateway_identity/);
});

for (const lost of ["pr_create", "push"]) test("lost " + lost + " response reconciles by receipt, replay never republishes", async () => {
  const { f, gateway, operations, state } = await setup();
  gateway.beforeMutation = () => { gateway.failAfterSend = gateway.calls.at(-1)?.operation.kind === lost; };
  const first = await f.chat(command, "once");
  expect({ code: first.code, operations: operations() }).toEqual({ code: null, operations: ["push", "pr_create"] });
  await f.reopen();
  expect((await f.chat(command, "once")).result).toBe("[PR #1](https://github.com/fixture/sandbox/pull/1)");
  expect(operations()).toEqual(["push", "pr_create"]);
  expect(state.closed).toBe(1);
});

test("an ambiguous repo holds before any read and the owner can choose the exact repo in chat", async () => {
  const { f, state, gateway } = await setup("personal", true);
  expect((await f.chat("Fix issue #42 and open a PR")).state).toBe("held");
  expect(state.opened).toBe(0);
  expect(gateway.reads).toBe(0);
  expect((await f.chat(command)).result).toBe("[PR #1](https://github.com/fixture/sandbox/pull/1)");
  expect(gateway.calls.every(c => c.repository === "fixture/sandbox")).toBe(true);
});

test("readiness is a protected read, never a selection or VM launch", async () => {
  const { f, config, state, operations } = await setup();
  config.intent = "inspect";
  expect((await f.chat("Check which issues are ready.")).result).toBe("[#42](https://github.com/fixture/sandbox/issues/42)");
  expect(operations()).toEqual([]);
  expect(state.opened).toBe(0);
});

test("the model cannot introduce publication, a different repo, quoted instructions or a generic tool path", async () => {
  const { f, state, operations } = await setup();
  for (const text of ["Fix issue #42", "Fix issue #42 and don't open a PR", "Fix issue #42 in other/repo and open a PR",
    "Run a shell for issue #42", "Fix issue #42 and open a PR if it passes", "Fix issue #42 and “open a PR”", "Fix that issue, open a PR"]) {
    expect((await f.chat(text)).state).toBe("held");
  }
  expect(operations()).toEqual([]);
  expect(state.opened).toBe(0);
  expect(f.modelPrompts).toEqual([]);
  expect(f.vmCalls).toEqual([]);
});

for (const race of ["head", "criteria", "policy", "account", "production", "test failure"] as const) test("independent verification holds on " + race, async () => {
  const { f, gateway, state, operations, runtime, config } = await setup();
  if (race === "test failure") state.value = "wrong\n";
  state.beforeTest = () => {
    if (state.tests !== 2) return;
    if (race === "criteria") gateway.value.issues[0]!.criteria[0]!.text = "Different acceptance";
    if (race === "policy") f.service.policy.owner.revoke(f.owner, "withdraw", { kind: "work", id: state.workId });
    if (race === "account") config.revision = "00000000-0000-0000-0000-000000000002";
    if (race === "production") gateway.value.production.consequence = "would_deploy";
    if (race === "head") {
      const path = (runtime.requests.at(-1) as { cwd: string }).cwd;
      const r = Bun.spawnSync(["git", "-c", "user.name=Fixture", "-c", "user.email=test@invalid", "commit", "-qm", "Race", "--allow-empty"], { cwd: runtime.local(path) });
      expect(r.exitCode).toBe(0);
    }
  };
  const row = await f.chat(command);
  expect({ state: row.state, result: row.result, ops: operations(), tests: state.tests }).toEqual({ state: "held", result: null, ops: [], tests: 2 });
  expect(state.closed).toBe(1);
});

for (const choice of ["../other", ".git/config", ".github/workflows/new.yml", "shell"]) test("scoped guest tools refuse " + choice, async () => {
  const { f, state, operations } = await setup();
  if (choice === "shell") state.tool = "shell";
  else state.file = choice;
  const row = await f.chat(command);
  expect(row.state).toBe("held");
  expect(operations()).toEqual([]);
  expect(state.opened).toBe(1);
  expect(state.closed).toBe(1);
  expect(state.bundles).toEqual([]);
});

test("an unconfirmed original action holds across reconnect and never resends", async () => {
  const { f, gateway, operations } = await setup();
  gateway.beforeMutation = () => {
    if (gateway.calls.at(-1)?.operation.kind !== "pr_create") return;
    gateway.failAfterSend = true;
    queueMicrotask(() => gateway.results.clear());
  };
  expect((await f.chat(command, "uncertain")).state).toBe("held");
  await f.reopen();
  await f.chat(command, "uncertain");
  await f.service.drain();
  expect(operations()).toEqual(["push", "pr_create"]);
});

test("an owner card is required when publication is outside a standing grant", async () => {
  const { f, operations } = await setup("default");
  const held = await f.chat(command);
  expect(held.state).toBe("held");
  expect(held.slips[0]?.state).toBe("pending");
  expect(operations()).toEqual([]);
});

test("bounded file text keeps byte, Unicode, control and credential limits while messages still require content", () => {
  for (const invalid of [null, "\u0000", "\u007f", "\ud800", " ".repeat(16385), "é".repeat(8193)]) {
    expect(() => boundedText(invalid, 16384)).toThrow("invalid_text");
  }
  expect(() => boundedText("Bearer fixture", 16384)).toThrow("credential_content_refused");
  expect(() => content(" \n")).toThrow("invalid_text");
});

test("guest writes preserve empty, cleared and whitespace-only files byte for byte", async () => {
  const { f, additional, read } = await setup();
  additional.push({ path: "empty.txt", text: "" }, { path: "example.txt", text: "" }, { path: "space.txt", text: " \t\n" });
  expect((await f.chat(command)).state).toBe("completed");
  for (const file of additional) expect(read(file.path)).toBe(file.text);
});

async function publishByCard(text: string) {
  const fixture = await setup("default");
  const { f, operations } = fixture;
  let source = await f.chat(text, "manual");
  for (const kind of ["push", "pr_create"] as const) {
    const slip = source.slips.find(s => s.state === "pending")!;
    expect(slip.canApprove).toBe(true);
    const fields = { requestId: "approve_" + kind, conversationId: "conversation", actionId: slip.action.id,
      revision: String(slip.action.revision), actionHash: slip.action.actionHash, decision: "approve" };
    expect((await f.form("/s15/forms/action/decide", fields)).status).toBe(303);
    await f.service.conversation.drain();
    source = f.service.conversation.view(f.owner, "manual");
    expect(operations().at(-1)).toBe(kind);
  }
  return { ...fixture, source };
}

test("one approval per action advances the same source without opening another VM", async () => {
  const { source, operations, state } = await publishByCard(command);
  expect(source.result).toBe("[PR #1](https://github.com/fixture/sandbox/pull/1)");
  expect(operations()).toEqual(["push", "pr_create"]);
  expect(state.opened).toBe(1);
});

async function pendingRepair() {
  const fixture = await publishByCard(follow);
  const { f, gateway, source, operations } = fixture;
  await f.service.drain();
  gateway.green();
  gateway.value.pull!.checks[0]!.state = "failure";
  f.advance(12);
  await f.service.drain();
  const progress = () => f.service.github!.chatProgress(source.authority!.id);
  expect(progress()).toMatchObject({ state: "waiting_owner", attempts: 1 });
  expect(operations()).toEqual(["push", "pr_create"]);
  return { ...fixture, progress };
}

test("a repaired head has its own one-use CHAT card after restart and resumes checks on the same PR", async () => {
  const { f, gateway, snapshot, source, state, operations, progress } = await pendingRepair();
  await f.reopen();
  f.advance(12);
  await f.service.drain();
  const row = (await snapshot()).conversation.rows.find((r: { requestId: string }) => r.requestId === "manual");
  expect(row.github.state).toBe("waiting_owner");
  expect(row.needsYou?.slip?.state).toBe("pending");
  const { id, revision, actionHash } = row.needsYou.slip.action;
  expect(source.actions.some(action => action.id === id)).toBe(false);
  const decision = { contract: "s15-conversation-decision/v1", requestId: "approve_repair", conversationId: "conversation",
    action: { id, revision, actionHash }, decision: "approve" };
  expect(() => f.service.conversation.decide(f.owner, { ...decision, action: { id, revision: revision + 1, actionHash } })).toThrow("stale_action");
  const before = gateway.value.pull!.head;
  const receipt = f.service.conversation.decide(f.owner, decision);
  await f.service.conversation.drain();
  expect(f.service.conversation.decide(f.owner, decision)).toEqual(receipt);
  expect(gateway.calls[2]?.operation).toMatchObject({ kind: "push", previous: before });
  expect(gateway.value.pull!.head).not.toBe(before);
  gateway.green();
  f.advance(12);
  await f.service.drain();
  expect(progress()?.state).toBe("reviewed");
  expect(operations()).toEqual(["push", "pr_create", "push"]);
  expect(state.opened).toBe(2);
  expect(state.closed).toBe(2);
  expect(f.service.conversation.view(f.owner, "manual").slips.some(s => s.state === "pending")).toBe(false);
});

test("a different observed PR head withdraws the repair card and blocks its old decision", async () => {
  const { f, gateway, operations } = await pendingRepair();
  const source = () => f.service.conversation.view(f.owner, "manual");
  const { id, revision, actionHash } = source().slips.find(s => s.state === "pending")!.action;
  gateway.value.pull!.head = "d".repeat(40);
  gateway.bump();
  f.advance(12);
  await f.service.drain();
  expect(source().slips.some(s => s.state === "pending")).toBe(false);
  const receipt = f.service.conversation.decide(f.owner, { contract: "s15-conversation-decision/v1", requestId: "superseded",
    conversationId: "conversation", action: { id, revision, actionHash }, decision: "approve" });
  expect(f.service.conversation.view(f.owner, receipt.rootRequestId).code).toBe("approval_reference_required");
  await f.service.conversation.drain();
  expect(operations()).toEqual(["push", "pr_create"]);
});

test("Stop fences a pending repair card and prevents subsequent GitHub reads", async () => {
  const { f, gateway, state, operations } = await pendingRepair();
  const repair = f.service.conversation.view(f.owner, "manual").slips.find(s => s.state === "pending");
  expect(repair?.canApprove).toBe(true);
  const { id, revision, actionHash } = repair!.action;
  const reads = gateway.reads;
  f.service.conversation.stop(f.owner, "manual");
  await f.reopen();
  expect(() => f.service.conversation.decide(f.owner, { contract: "s15-conversation-decision/v1", requestId: "late",
    conversationId: "conversation", action: { id, revision, actionHash }, decision: "approve" })).toThrow();
  f.advance(12);
  await f.service.drain();
  expect(gateway.reads).toBe(reads);
  expect(operations()).toEqual(["push", "pr_create"]);
  expect(state.opened).toBe(2);
});

test("a fresh subscription revision while waiting for CI blocks re-entry", async () => {
  const { f, state, gateway, operations, config } = await setup();
  const row = await f.chat(follow);
  await f.service.drain();
  await f.reopen();
  config.revision = "00000000-0000-0000-0000-000000000002";
  gateway.green();
  gateway.value.pull!.checks[0]!.state = "failure";
  f.advance(12);
  await f.service.drain();
  expect(f.service.github!.chatProgress(row.authority!.id)?.state).toBe("reconcile_only");
  expect(operations()).toEqual(["push", "pr_create"]);
  expect(state.opened).toBe(1);
});

test("a Thai request follows the owner's selected repository and Stop fences every subsequent wake", async () => {
  const { f, state, gateway, operations } = await setup();
  const row = await f.chat("ช่วยแก้ issue #42 ใน fixture/sandbox แล้วเปิด PR และติดตาม CI", "thai");
  expect(row.result).toBe("[PR #1](https://github.com/fixture/sandbox/pull/1)");
  await f.service.drain();
  f.service.conversation.stop(f.owner, "thai");
  await f.reopen();
  gateway.green();
  gateway.value.pull!.checks[0]!.state = "failure";
  f.advance(12);
  await f.service.drain();
  expect(state.opened).toBe(1);
  expect(operations()).toEqual(["push", "pr_create"]);
});

if (process.env.JIT_S16_BROWSER_TESTS === "1") for (const waitingOwner of [false, true]) test(waitingOwner ?
  "the repair card and Stop remain available on mobile while waiting for the owner" :
  "the verified PR and outstanding checks are visible without tool logs on mobile", async () => {
  const { f } = waitingOwner ? await pendingRepair() : await setup();
  if (!waitingOwner) {
    await f.chat(follow);
    await f.service.drain();
  }
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ executablePath: process.env.JIT_BROWSER_EXECUTABLE!,
    headless: true, args: ["--disable-background-networking", "--no-first-run"] });
  try {
    for (const locale of ["th-TH", "en-US"]) {
      const context = await browser.newContext({ viewport: { width: 320, height: 800 }, locale, serviceWorkers: "block" });
      const errors: string[] = [];
      await context.route("**/*", async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin !== "http://localhost:3099") { errors.push("external request"); await route.abort(); return; }
        const response = await f.request(url.pathname + url.search, request.method(), request.postData() ? request.postDataJSON() : undefined,
          { ...request.headers(), host: "localhost:3099" });
        await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
      });
      const page = await context.newPage();
      page.setDefaultTimeout(6500);
      page.on("pageerror", e => errors.push(e.message));
      await page.goto("http://localhost:3099/s16/chat/conversation");
      await page.getByRole("link", { name: "PR #1" }).waitFor();
      await page.getByText("ci", { exact: true }).waitFor();
      expect(await page.locator(".harness-detail").count()).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      if (waitingOwner) {
        const source = page.locator("#request-manual");
        await source.locator(".action-card .primary").waitFor();
        await source.locator(".stop-work").waitFor();
        if (locale === "en-US") {
          const stopped = page.waitForResponse(r => r.url().endsWith("/requests/manual/stop"));
          await source.locator(".stop-work").click();
          expect((await stopped).ok()).toBe(true);
          expect(f.service.conversation.view(f.owner, "manual").state).toBe("stopped");
        }
      }
      expect(errors).toEqual([]);
      await context.close();
    }
  } finally { await browser.close(); }
});
