import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { chatFixture, withPeerRoute, selectPeerRoute } from "./fixtures/h16-chat";

const clean: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of clean.splice(0)) await close(); });
const target = { contract: "s16-target/v1", kind: "harness" };
async function setup(assignments: unknown[], turns = 5, peer = false) {
  const fixture = await chatFixture(undefined, { tune(options) {
    if (peer) options = withPeerRoute(options);
    const host = options.codexChat!;
    const parent = { turns: 1, activeMs: 30000, inputBytes: 65536, outputBytes: 32768, tools: 10 };
    return { ...options, bots: {}, conversation: { ...options.conversation, limits: { ...options.conversation.limits, modelCalls: 12 } },
      codexChat: { ...host, delegation: { parent, child: { ...parent, tools: 0, inputBytes: 8192, outputBytes: 8192 } },
        current(work, binding) {
          const adopted = host.current(work, binding);
          return adopted && { ...adopted, limits: { ...adopted.limits, turns }, parentReserve: parent };
        } } };
  } });
  const { f, config, script } = fixture;
  clean.push(() => f.close());
  config.intent = "inspect";
  script.resources = ["account"];
  script.calls = [
    { tool: "protected_browser", arguments: { kind: "navigate", generation: 2, url: f.recordService.origin + "/records/document" } },
    { tool: "protected_browser", arguments: { kind: "read", generation: 3 } },
    { tool: "delegate", arguments: { assignments } },
  ];
  config.reply = JSON.stringify({ findings: [{ source: 1, quote: "Before" }], assessment: "Check the date." });
  return fixture;
}

test("the typed target is distinct from a peer ID and returns evidence without nested tools", async () => {
  const { f, offers, prompts, replies, config } = await setup([{ to: "harness", task: "Peer" }, { to: target, task: "Review this date" }]);
  const row = await f.chat("Read the plan", "plan");
  expect(row).toMatchObject({ state: "completed", code: null });
  expect(replies[2]!.contentItems[0]!.text).toContain("bot_unavailable");
  expect(replies[2]!.contentItems[0]!.text).toContain("Check the date.");
  expect(offers[2]).toEqual([]);
  expect(prompts[2]).toMatchObject({ history: [], owner: "Review this date", data: { memory: null } });
  expect(f.vmCalls).toEqual([]);
  await f.reopen();
  await f.service.conversation.drain();
  expect(config.launches).toBe(3);
  expect(f.service.conversation.view(f.owner, "plan").result).toBe(row.result);
  expect(charges(f.directory)).toEqual([{ publication: "published", state: "settled" }]);
});

function charges(directory: string) {
  const db = new Database(directory + "/harness-budget.sqlite", { readonly: true });
  try {
    return db.query(`SELECT json_extract(a.value,'$.publication') AS publication, json_extract(a.value,'$.state') AS state
      FROM records r, json_each(r.json,'$.attempts') a WHERE json_extract(a.value,'$.child') IS NOT NULL`).all();
  } finally { db.close(); }
}

test("one available child turn cannot be spent twice and a denied sibling preserves the first result", async () => {
  const { f, replies, config } = await setup([{ to: target, task: "First" }, { to: "temporary", task: "Second" }], 3);
  expect(await f.chat("Read the plan")).toMatchObject({ state: "completed" });
  const result = JSON.parse(replies[2]!.contentItems[0]!.text!);
  expect(result.assignments).toMatchObject([{ state: "completed", result: config.reply }, { code: "harness_budget_exhausted", result: null }]);
  expect(charges(f.directory)).toHaveLength(1);
  expect(config.launches).toBe(3);
});

test("provider options cannot enter a typed assignment", async () => {
  const { f, config, replies } = await setup([{ to: { ...target, args: ["--model", "other"] }, task: "Bad pin" }]);
  await f.chat("Read the plan");
  // The model learns why, and no helper, charge or provider process exists.
  expect(replies.at(-1)).toMatchObject({ success: false, contentItems: [{ text: expect.stringContaining("Nothing ran") }] });
  expect(config.launches).toBe(2);
  expect(charges(f.directory)).toEqual([]);
});

test("stop during child execution fences late results and restart cannot retry the charge", async () => {
  const { f, config, script, hold } = await setup([{ to: target, task: "Pause" }]);
  const entered = Promise.withResolvers<void>();
  let gate: ReturnType<typeof hold>;
  script.after = async count => {
    if (count === 2) { gate = hold(); void gate.entered.promise.then(entered.resolve); }
  };
  const pending = f.chat("Read the plan", "paused");
  await entered.promise;
  f.service.conversation.stop(f.owner, "paused");
  gate!.release.resolve();
  expect(await pending).toMatchObject({ state: "stopped", result: null });
  await f.reopen();
  await f.service.conversation.drain();
  expect(config.launches).toBe(3);
  expect(charges(f.directory)).toMatchObject([{ publication: "none" }]);
});

test("a pause during child execution holds both results until the owner resumes", async () => {
  const { f, config, script, hold, replies } = await setup([{ to: target, task: "Pause" }]);
  const entered = Promise.withResolvers<void>();
  let gate: ReturnType<typeof hold>;
  script.after = async count => {
    if (count === 2) { gate = hold(); void gate.entered.promise.then(entered.resolve); }
  };
  const pending = f.chat("Read the plan", "paused");
  await entered.promise;
  expect(f.service.conversation.controlWork(f.owner, "paused", true, 0).state).toBe("settling");
  const exited = config.exited;
  gate!.release.resolve();
  while (config.exited === exited) await Bun.sleep(1);
  await Bun.sleep(20);
  expect(replies).toHaveLength(2);
  expect(f.service.conversation.view(f.owner, "paused")).toMatchObject({ state: "running", code: null, result: null });
  f.service.conversation.controlWork(f.owner, "paused", false, 1);
  expect(await pending).toMatchObject({ state: "completed", code: null });
  expect(config.launches).toBe(3);
  expect(charges(f.directory)).toEqual([{ publication: "published", state: "settled" }]);
});

test("a pause between two tool calls starts neither the next tool nor a second turn", async () => {
  const { f, config, script, replies } = await setup([{ to: target, task: "Check" }]);
  const reached = Promise.withResolvers<void>();
  script.after = async count => {
    if (count === 1) { f.service.conversation.controlWork(f.owner, "paused", true, 0); reached.resolve(); }
  };
  const pending = f.chat("Read the plan", "paused");
  await reached.promise;
  await Bun.sleep(20);
  expect(replies).toHaveLength(1);
  expect(f.service.conversation.view(f.owner, "paused")).toMatchObject({ state: "running", code: null });
  f.service.conversation.controlWork(f.owner, "paused", false, 1);
  expect(await pending).toMatchObject({ state: "completed", code: null });
  expect(replies).toHaveLength(3);
  expect(config.launches).toBe(3);
});

test("withdrawal while the child is running fences both publications", async () => {
  const { f, script, hold } = await setup([{ to: target, task: "Check" }]);
  script.after = async count => {
    if (count !== 2) return;
    const gate = hold();
    void gate.entered.promise.then(() => {
      f.dataSources.find(source => source.resource.id === "account")!.active = false;
      gate.release.resolve();
    });
  };
  expect(await f.chat("Read the plan")).toMatchObject({ result: null });
  expect(charges(f.directory)).toMatchObject([{ publication: "none" }]);
});

test("a research peer uses its own approved model and effort", async () => {
  const { f, efforts, replies } = await setup([{ to: "specialist", task: "Check dates" }], 5, true);
  selectPeerRoute(f);
  expect((await f.chat("Read the plan")).state).toBe("completed");
  expect(efforts).toEqual(["low", "low", "high"]);
  expect(JSON.parse(replies[2]!.contentItems[0]!.text!).assignments[0].state).toBe("completed");
});

test("a stopped running child holds the parent until its process exits", async () => {
  const { f, script, hold, config, replies } = await setup([{ to: target, task: "Pause" }]);
  const ready = Promise.withResolvers<void>(), exit = Promise.withResolvers<void>();
  let gate: ReturnType<typeof hold>;
  script.after = async count => {
    if (count === 2) { gate = hold(); void gate.entered.promise.then(ready.resolve); }
  };
  const pending = f.chat("Read the plan", "parent");
  await ready.promise;
  const child = f.service.conversation.store.db.query<{ id: string }, []>("SELECT id FROM requests WHERE json_extract(record_json,'$.delegation.ordinal')=1").get()!;
  config.delayExit = exit.promise;
  f.service.conversation.stop(f.owner, child.id);
  try {
    await Bun.sleep(75);
    expect(charges(f.directory)).toMatchObject([{ state: "unknown" }]);
    expect(replies).toHaveLength(2);
  } finally { exit.resolve(); gate!.release.resolve(); }
  expect((await pending).state).toBe("completed");
  expect(charges(f.directory)).toMatchObject([{ state: "settled", publication: "none" }]);
});

test("late provider exit releases only the fenced charge without replay or publication", async () => {
  const { f, config } = await chatFixture(undefined, { tune(options) {
    return { ...options, codexChat: { ...options.codexChat!,
      assistant: { reader: { lookup: async () => null }, fileResource: "computer", workspaceReady: () => true } } };
  } });
  clean.push(() => f.close());
  const exit = Promise.withResolvers<void>();
  config.delayExit = exit.promise;
  const inspect = () => {
    const db = new Database(f.directory + "/harness-budget.sqlite", { readonly: true });
    try {
      return db.query(`SELECT json_extract(a.value,'$.publication') AS publication, json_extract(a.value,'$.state') AS state,
        json_extract(a.value,'$.fenced') AS fenced FROM records r, json_each(r.json,'$.attempts') a`).all();
    } finally { db.close(); }
  };
  try {
    expect(await f.chat("What is 1 + 1?", "slow")).toMatchObject({ state: "held", code: "settlement_pending", result: null });
    expect(config.exited).toBe(0);
    expect(inspect()).toEqual([{ publication: "none", state: "unknown", fenced: 1 }]);
  } finally { exit.resolve(); }
  await Bun.sleep(10);
  expect(inspect()).toEqual([{ publication: "none", state: "settled", fenced: 1 }]);
  const close = Promise.withResolvers<void>();
  config.delayExit = close.promise;
  config.exitBeforeClose = true;
  try {
    expect((await f.chat("What is 2 + 1?", "next")).state).toBe("completed");
    expect(config.exited).toBe(1);
  } finally { close.resolve(); }
  expect(f.service.conversation.view(f.owner, "slow")).toMatchObject({ state: "held", result: null });
  expect(config.launches).toBe(2);
}, 12000);
