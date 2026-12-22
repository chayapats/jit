import { afterEach, expect, test } from "bun:test";
import { chatFixture } from "./fixtures/h16-chat";

const clean: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of clean.splice(0)) await close(); });
async function setup() {
  const w = await chatFixture();
  clean.push(() => w.f.close());
  return w;
}

test("one direct answer, receipt replay and a fresh follow-up after restart with an empty MODEL registry", async () => {
  const { f, config, prompts, snapshot } = await setup();
  const first = await f.chat("Hello there", "first");
  expect(first).toMatchObject({ state: "completed", code: null, result: config.reply, modelCalls: 0, interpretationCalls: 0 });
  expect(prompts).toHaveLength(1);
  expect((await f.chat("Hello there", "first")).receipt).toEqual(first.receipt);
  await f.reopen();
  expect((await snapshot()).conversation.rows).toHaveLength(1);
  expect(prompts).toHaveLength(1);
  config.reply = "More detail.";
  const next = await f.chat("Elaborate on that", "second");
  expect(next).toMatchObject({ state: "completed", code: null, result: config.reply });
  expect(prompts).toHaveLength(3);
  expect(prompts[1]?.data.purposes).toEqual(["purpose"]);
  expect(prompts[2]?.history).toEqual([{ role: "owner", text: "Hello there" }, { role: "assistant", text: first.result! }]);
  expect(JSON.stringify(await snapshot())).not.toMatch(/private activity|providers\/test|instanceId|threadId|turnId/);
  expect(config.launches).toBe(config.exited);
  expect(f.modelPrompts).toEqual([]);
  expect(f.interpreterPrompts).toEqual([]);
  expect(f.service.policy.control.reservations(first.authority!.id)).toEqual([]);
});

test("an answer that arrives while paused is kept, and published once after the owner resumes", async () => {
  const { f, config, hold, prompts } = await setup();
  const gate = hold(), app = f.service.conversation;
  const pending = f.chat("Hello there", "first");
  await gate.entered.promise;
  expect(app.controlWork(f.owner, "first", true, 0)).toEqual({ version: 1, state: "settling" });
  gate.release.resolve();
  while (!config.exited) await Bun.sleep(1);
  await Bun.sleep(20);
  const held = app.view(f.owner, "first");
  expect(held).toMatchObject({ state: "running", code: null, result: null });
  expect(app.workControl(held)).toEqual({ version: 1, state: "settling" });
  app.controlWork(f.owner, "first", false, 1);
  expect(await pending).toMatchObject({ state: "completed", code: null, result: config.reply });
  expect(prompts).toHaveLength(1);
  expect(config.launches).toBe(1);
});

test("Stop still ends an answer that is waiting under a pause", async () => {
  const { f, config, hold } = await setup();
  const gate = hold(), app = f.service.conversation;
  const pending = f.chat("Hello there", "first");
  await gate.entered.promise;
  app.controlWork(f.owner, "first", true, 0);
  gate.release.resolve();
  while (!config.exited) await Bun.sleep(1);
  app.stop(f.owner, "first");
  expect(await pending).toMatchObject({ state: "stopped", result: null });
});

test("selecting an issue stays inert and an overreaching interpretation cannot open a workspace", async () => {
  const { f, config, prompts } = await setup();
  config.intent = "execute";
  expect((await f.chat("Select issue #7")).state).toBe("accepted");
  expect(prompts).toHaveLength(0);
  const check = await f.chat("Check issue #7");
  expect(check).toMatchObject({ state: "held", code: "tool_unavailable", intent: { kind: "inspect", scope: { access: "read" } } });
  expect((await f.chat("Fix issue #7"))).toMatchObject({ state: "held", code: "tool_unavailable", result: null });
  expect(prompts).toHaveLength(2);
  expect(f.implementations).toBe(0);
  expect(f.vmCalls).toEqual([]);
  expect(f.modelPrompts).toEqual([]);
});

test("login, owner adoption, disclosure and provider pins all fail closed without a second model", async () => {
  const { f, config, prompts } = await setup();
  config.connected = false;
  expect((await f.chat("Hi")).code).toBe("route_needs_login");
  config.connected = true;
  config.allowed = false;
  expect((await f.chat("Hi")).code).toBe("harness_adoption_required");
  config.allowed = true;
  config.pinMismatch = true;
  expect((await f.chat("Hi")).code).toBe("selection_pinned");
  config.pinMismatch = false;
  f.route.charge = "metered";
  expect((await f.chat("Hi")).code).toBe("route_unavailable");
  f.route.charge = "subscription";
  expect(config.launches).toBe(0);
  config.effort = "high";
  expect((await f.chat("Hi")).code).toBe("harness_unavailable");
  config.effort = "low";
  config.accountId = "different";
  expect((await f.chat("Hi")).code).toBe("harness_unavailable");
  expect(config.exited).toBe(2);
  expect(prompts).toEqual([]);
  config.accountId = "personal";
  f.recipientApprovals.splice(0);
  expect(await f.chat("How are you?")).toMatchObject({ state: "held", code: "recipient_unapproved", result: null });
  expect(config.launches).toBe(2);
  expect(f.modelPrompts).toEqual([]);
  expect(f.interpreterPrompts).toEqual([]);
});

test("stop fences a late response and a repeated steer follows up only once", async () => {
  const { f, hold, prompts, snapshot } = await setup();
  const gate = hold();
  const stopped = f.chat("Hello", "stopme");
  await gate.entered.promise;
  const active = await snapshot();
  expect(active.conversation.rows[0].progress.active).toBe(true);
  f.service.conversation.stop(f.owner, "stopme");
  gate.release.resolve();
  expect(await stopped).toMatchObject({ state: "stopped", result: null });
  const wait = hold();
  const running = f.chat("How are you?", "current");
  await wait.entered.promise;
  const steer = { contract: "s16-conversation-steer/v1", requestId: "adjust", target: "current", conversationId: "conversation", text: "How about tomorrow?" };
  const app = f.service.conversation;
  expect(app.steer(f.owner, steer).state).toBe("queued");
  expect(app.steer(f.owner, steer).state).toBe("queued");
  wait.release.resolve();
  await running;
  await app.drain();
  expect(app.steer(f.owner, steer).state).toBe("resubmitted");
  expect(prompts.filter(p => p.owner === steer.text)).toHaveLength(1);
  expect((await snapshot()).conversation.rows).toHaveLength(3);
});

test("forget fences in-flight use of prior chat and excludes withdrawn history after restart", async () => {
  const { f, hold, prompts } = await setup();
  const first = await f.chat("I prefer concise replies.", "preference");
  expect(first.result).toBeTruthy();
  const item = f.service.memory.view(f.owner).claims.find(c => c.category === "preference")!;
  const gate = hold();
  const next = f.chat("How should replies look?", "later");
  await gate.entered.promise;
  expect(JSON.stringify(prompts.at(-1))).toContain("concise replies");
  const response = await f.request("/api/s16/client/memory/commands", "POST", { contract: "s15-memory-command/v1",
    requestId: "forget", kind: "memory.forget", claim: { id: item.id, revision: item.revision } });
  gate.release.resolve();
  expect(response.status).toBe(200);
  expect((await next).result).toBeNull();
  await f.reopen();
  expect((await f.chat("Hello again")).state).toBe("completed");
  expect(JSON.stringify(prompts.at(-1))).not.toContain("concise replies");
});

test("a changed account during a turn or an unexpected tool request never publishes", async () => {
  const { f, hold, config } = await setup();
  const gate = hold();
  const request = f.chat("Hello");
  await gate.entered.promise;
  config.revision = "two";
  gate.release.resolve();
  expect(await request).toMatchObject({ state: "held", result: null, code: "harness_fenced" });
  config.surprise = true;
  expect(await f.chat("Hello")).toMatchObject({ state: "held", result: null, code: "harness_permission_blocked" });
  expect(config.exited).toBe(2);
});

test("pre-launch failures consume their own allowance and leave no concurrency held across restart", async () => {
  const { f, config } = await setup();
  config.launchFailure = true;
  expect((await f.chat("Hello", "launch_one")).code).toBe("harness_unavailable");
  expect((await f.chat("Hi", "launch_two")).code).toBe("harness_unavailable");
  expect(config.exited).toBe(0);
  await f.reopen();
  config.launchFailure = false;
  expect((await f.chat("Hello again", "after_launch")).result).toBe(config.reply);
  expect(config.exited).toBe(1);
});
