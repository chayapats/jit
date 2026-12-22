import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { fixture } from "./fixtures/s15-policy";
import { canonical, digest } from "../src/s15/policy/validation";
import { confirmDrainedChat, openHarnessBudget, type HarnessAdoption, type HarnessLimits } from "../src/s16/harness/budget";

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); });

const unit = (): HarnessLimits => ({ turns: 1, activeMs: 5000, inputBytes: 16, outputBytes: 12, tools: 1 });
const full = { processExited: true, leaseReleased: true, effectsKnown: true, providerTokens: null };
function setup() {
  const f = fixture();
  f.install();
  const actor = f.admit().actor!;
  const workId = f.service.work.guard(actor).id;
  const adoption: HarnessAdoption = {
    contract: "s16-harness-budget/v1", billing: "subscription-included-only", receiptId: "accepted", ownerGeneration: 1,
    instanceId: "account", scopeHash: "1".repeat(64), expiresAt: 50000, concurrency: 2, parentReserve: unit(),
    limits: { turns: 4, activeMs: 20000, inputBytes: 64, outputBytes: 48, tools: 4 },
  };
  const events: string[] = [];
  let available = true, archived = false;
  const guard = () => { if (archived) throw new Error("archived"); };
  const open = (create: boolean) => openHarnessBudget({
    path: join(f.dir, "h16.sqlite"), create, installationId: "test_installation", now: () => f.now,
    current: () => available ? adoption : null, policy: f.service.work,
  });
  let ledger = open(true);
  cleanup.push(() => { ledger.close(); f.cleanup(); });
  const signal = new AbortController();
  const reserve = (attemptId: string, child: string | null = null, limit = unit()) =>
    ledger.reserve(actor, { attemptId, child, signal: signal.signal, limit, guard });
  const turn = (name: string) => ledger.inspect(workId).attempts.find(a => a.id === name)!;
  const port = (name: string) => ({
    async startTurn(_text: string) { expect(turn(name).state).toBe("running"); events.push("start"); },
    async interrupt() { expect(turn(name).fenced).toBe(true); events.push("interrupt"); },
  });
  const publish = (name: string) => ledger.publish(actor, name, guard, () => {
    expect(turn(name).publication).toBe("claimed");
    events.push("published");
  });
  return {
    f, actor, workId, adoption, signal, reserve, turn, port, events, publish,
    get ledger() { return ledger; },
    restart() { ledger.close(); ledger = open(false); },
    withdraw() { available = false; }, archive() { archived = true; },
  };
}

test("512 retained chat roots still admit work without evicting facts or resetting a lost acknowledgement", () => {
  const p = setup();
  p.adoption.limits.turns = 6;
  const db = p.ledger.maintenanceSource();
  const fixtureRoot = {pin: "a".repeat(64), stopped:false, remaining:p.adoption.limits, concurrency:2,
    parentReserve:unit(), attempts:[], children:[]};
  const insert = db.query("INSERT INTO records VALUES (?,?)");
  db.transaction(() => {
    for (let n=0;n<512;n++) {
      const id = "previous_" + n;
      insert.run(id, JSON.stringify({...fixtureRoot,id}));
    }
  })();
  p.restart();
  p.ledger.admit(p.actor);
  p.ledger.allocate(p.actor, "member", unit());
  p.reserve("pending", "member");
  p.restart();
  expect(p.turn("pending")).toMatchObject({state:"unknown",fenced:true});
  expect(() => p.reserve("again")).toThrow("reconciliation_required");
  expect(p.ledger.inspect("previous_511").remaining.turns).toBe(6);
  expect(p.ledger.maintenanceSource().query("SELECT count(*) AS n FROM records").get()).toEqual({n:513});
}, 15000);

test("six full attempts and six child allocations fit the smaller slot with publication readbacks", () => {
  const max = Number.MAX_SAFE_INTEGER, key = "x".repeat(128);
  const counters = {turns:1,activeMs:86400000,inputBytes:max,outputBytes:max,tools:max};
  const attempts = Array.from({length:6}, () => ({
    id:key,child:key,state:"reserved",limit:counters,startedAt:max,deadline:max,
    inputBytes:max,outputBytes:max,tools:max,terminal:"interrupted",fenced:false,publication:"published",
    readback:key,observation:{processExited:false,leaseReleased:false,effectsKnown:false,providerTokens:max},
  }));
  const root = {id:key,pin:key,parentReserve:counters,stopped:false,remaining:counters,
    concurrency:max,children:attempts.map(() => ({id:key,remaining:counters})),attempts};
  expect(Buffer.byteLength(canonical(root))).toBeLessThan(16384);
});

test("the full slot remains reserved for large work and the journal stays finite", () => {
  const p = setup();
  p.adoption.limits.turns = 64;
  const db = p.ledger.maintenanceSource();
  const insert = db.query("INSERT INTO records VALUES (?,?)");
  db.transaction(() => {
    for (let n=0;n<512;n++) {
      const id = "large_" + n;
      insert.run(id, JSON.stringify({id,pin:"a".repeat(64),stopped:false,remaining:p.adoption.limits,
        concurrency:2,parentReserve:unit(),attempts:[],children:[]}));
    }
  })();
  expect(() => p.ledger.admit(p.actor)).toThrow("continuity_capacity");
  p.ledger.stop("large_0");
  expect(p.ledger.inspect("large_0").stopped).toBe(true);
});

test("old calls, missing owner adoption, metered billing and unbounded limits cannot reserve", () => {
  for (const patch of [{ contract: "legacy" }, { billing: "api" }, { calls: 4 }, { limits: { calls: 4 } },
    { concurrency: 0 }, { concurrency: Infinity }, { ownerGeneration: 2 }, { receiptId: "" }, { expiresAt: 1000 }]) {
    const p = setup();
    Object.assign(p.adoption, patch);
    expect(() => p.ledger.admit(p.actor)).toThrow();
    expect(p.events).toEqual([]);
  }
  const p = setup();
  p.withdraw();
  expect(() => p.ledger.admit(p.actor)).toThrow("harness_adoption_required");
});

test("race slices under one writer, preserving explicit parent headroom in every dimension", async () => {
  for (const key of ["turns", "tools", "activeMs", "inputBytes", "outputBytes"] as const) {
    const p = setup();
    p.ledger.admit(p.actor);
    const slice = unit();
    slice[key] = p.adoption.limits[key] - p.adoption.parentReserve[key]!;
    const results = await Promise.allSettled(["left", "right"].map(async child => p.ledger.allocate(p.actor, child, slice)));
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(p.ledger.inspect(p.workId).remaining[key]).toBe(unit()[key]);
    expect(() => p.ledger.allocate(p.actor, "left", unit())).toThrow("already_claimed");
    p.reserve("parent");
    expect(p.ledger.inspect(p.workId).remaining[key]).toBe(0);
  }
});

test("two child sessions cannot consume the parent slot or another child's reservation", async () => {
  const p = setup();
  p.ledger.admit(p.actor);
  p.ledger.allocate(p.actor, "left", unit());
  p.ledger.allocate(p.actor, "right", unit());
  const first = p.reserve("first", "left");
  expect(() => p.reserve("second", "right")).toThrow("parent_capacity_reserved");
  const parent = p.reserve("parent");
  expect(() => p.reserve("extra")).toThrow("capacity_busy");
  await first.start(p.port("first"), "ok");
  first.terminal("completed");
  p.ledger.settle(p.workId, "first", { ...full, leaseReleased: false }, "live");
  expect(() => p.reserve("extra")).toThrow("capacity_busy");
  p.ledger.settle(p.workId, "first", full, "live");
  expect(() => p.reserve("another", "left")).toThrow("harness_budget_exhausted");
  p.reserve("second", "right");
  parent.stop();
  expect(() => p.reserve("more")).toThrow("reconciliation_required");
});

test("every turn is charged before the write, and steering, output and tools enforce cumulative bounds", async () => {
  for (const dimension of ["input", "output", "tool", "steer", "time"]) {
    const p = setup();
    p.ledger.admit(p.actor);
    const run = p.reserve("run");
    if (dimension === "input") {
      await expect(run.start(p.port("run"), "é".repeat(9))).rejects.toThrow("harness_budget_exhausted");
      expect(p.events).toEqual([]);
    } else {
      await run.start(p.port("run"), "test");
      if (dimension === "output") {
        run.output("é".repeat(6));
        expect(() => run.output("a")).toThrow("harness_budget_exhausted");
      } else if (dimension === "tool") {
        expect(await run.tool(async () => "ok")).toBe("ok");
        await expect(run.tool(async () => p.events.push("bad"))).rejects.toThrow("harness_budget_exhausted");
      } else if (dimension === "steer") {
        await run.steer("é".repeat(6), async () => {});
        await expect(run.steer("a", async () => { p.events.push("bad"); })).rejects.toThrow("harness_budget_exhausted");
      } else {
        p.f.now = p.turn("run").deadline;
        expect(() => run.output("a")).toThrow("harness_fenced");
      }
      expect(p.events).toEqual(["start", "interrupt"]);
    }
    expect(run.signal.aborted).toBe(true);
    expect(p.turn("run").state).toBe("unknown");
    expect(p.ledger.inspect(p.workId).remaining.turns).toBe(3);
  }
});

test("archive, changed disclosure, owner, quota, scope expiry or stop during a tool withholds its result", async () => {
  for (const change of ["archive", "scope", "owner", "quota", "expiry", "lease", "stop"]) {
    const p = setup();
    p.ledger.admit(p.actor);
    const run = p.reserve("turn");
    await run.start(p.port("turn"), "hello");
    const barrier = Promise.withResolvers<string>();
    const result = run.tool(() => barrier.promise);
    if (change === "scope") p.adoption.scopeHash = "2".repeat(64);
    if (change === "archive") p.archive();
    if (change === "owner") p.f.ownerGeneration++;
    if (change === "quota") p.withdraw();
    if (change === "expiry") p.f.now = p.adoption.expiresAt;
    if (change === "lease") p.signal.abort();
    if (change === "stop") p.ledger.stop(p.workId);
    barrier.resolve("withheld");
    await expect(result).rejects.toThrow();
    expect(p.turn("turn").fenced).toBe(true);
    expect(p.events).toEqual(["start", "interrupt"]);
    await expect(p.publish("turn")).rejects.toThrow();
  }
});

test("accepted, interrupted and settled records re-open without replacing an attempt or refunding it", async () => {
  const p = setup();
  p.ledger.admit(p.actor);
  p.restart();
  expect(p.ledger.admit(p.actor)).toBe(p.workId);
  await p.reserve("lost").start(p.port("lost"), "hello");
  p.restart();
  expect(p.turn("lost")).toMatchObject({ state: "unknown", fenced: true });
  expect(() => p.reserve("lost")).toThrow("already_claimed");
  expect(() => p.reserve("new")).toThrow("reconciliation_required");
  expect(() => p.ledger.settle(p.workId, "lost", full, "live")).toThrow();
  p.ledger.settle(p.workId, "lost", { ...full, effectsKnown: false }, "remote_verified");
  expect(() => p.reserve("new")).toThrow("reconciliation_required");
  p.ledger.settle(p.workId, "lost", full, "remote_verified");
  await expect(p.publish("lost")).rejects.toThrow("publication_withheld");
  const next = p.reserve("new");
  await next.start(p.port("new"), "ok");
  next.output("proof");
  next.terminal("completed");
  p.ledger.settle(p.workId, "new", full, "live");
  p.restart();
  expect(p.turn("new").observation.providerTokens).toBeNull();
  expect(p.ledger.inspect(p.workId).remaining.turns).toBe(2);
  await p.publish("new");
  p.restart();
  await expect(p.publish("new")).rejects.toThrow("publication_withheld");
  expect(p.events.filter(s => s === "published")).toHaveLength(1);
  expect(JSON.stringify(p.ledger.inspect(p.workId))).not.toContain("proof");
});

test("a lost send or publication acknowledgement stays charged and cannot be replayed", async () => {
  const p = setup();
  p.ledger.admit(p.actor);
  const run = p.reserve("one");
  await expect(run.start({ ...p.port("one"), async startTurn() { throw new Error("lost"); } }, "ok")).rejects.toThrow();
  expect(() => p.reserve("one")).toThrow("already_claimed");
  p.ledger.settle(p.workId, "one", full, "remote_verified");
  const second = p.reserve("two");
  await second.start(p.port("two"), "hi");
  second.terminal("completed");
  p.ledger.settle(p.workId, "two", { ...full, providerTokens: 9 }, "live");
  await expect(p.ledger.publish(p.actor, "two", () => {}, () => { throw new Error("lost"); })).rejects.toThrow();
  p.restart();
  await expect(p.publish("two")).rejects.toThrow("publication_withheld");
  expect(p.turn("two").publication).toBe("claimed");
  expect(p.turn("two").observation.providerTokens).toBe(9);
  p.ledger.reconcilePublication(p.workId, "two", { basis: "remote_verified", result: "published", evidenceId: "receipt" });
  expect(p.turn("two").readback).toBe("receipt");
  await expect(p.publish("two")).rejects.toThrow("publication_withheld");
});

test("withdrawal before a reserved turn prevents the first send and a late transport settlement cannot publish", async () => {
  const p = setup();
  p.ledger.admit(p.actor);
  const run = p.reserve("first");
  p.withdraw();
  await expect(run.start(p.port("first"), "test")).rejects.toThrow("harness_adoption_required");
  expect(p.events).toEqual([]);
  const ready = setup();
  ready.ledger.admit(ready.actor);
  const late = ready.reserve("late");
  await late.start(ready.port("late"), "text");
  late.terminal("completed");
  ready.f.now = ready.turn("late").deadline;
  ready.ledger.settle(ready.workId, "late", full, "live");
  await expect(ready.publish("late")).rejects.toThrow("publication_withheld");
});

test("stopping a settled work root survives restart and leaves the original call ledger alone", async () => {
  const p = setup();
  p.ledger.admit(p.actor);
  const first = p.reserve("first");
  await first.start(p.port("first"), "text");
  first.terminal("completed");
  p.ledger.settle(p.workId, "first", full, "live");
  p.ledger.stop(p.workId);
  p.restart();
  await expect(p.publish("first")).rejects.toThrow("harness_fenced");
  expect(() => p.ledger.admit(p.actor)).toThrow("harness_fenced");
  expect(p.f.service.control.reservations(p.workId)).toHaveLength(0);
});

test("a delayed publisher cannot start a write after stop or account withdrawal", async () => {
  for (const change of ["stop", "withdraw"]) {
    const p = setup();
    p.ledger.admit(p.actor);
    const run = p.reserve("first");
    await run.start(p.port("first"), "text");
    run.terminal("completed");
    p.ledger.settle(p.workId, "first", full, "live");
    const gate = Promise.withResolvers<void>();
    const delayed = async () => { await gate.promise; p.events.push("late"); };
    // @ts-expect-error Also reject an untyped asynchronous caller before it can enqueue a write.
    const pending = p.ledger.publish(p.actor, "first", () => {}, delayed);
    if (change === "stop") p.ledger.stop(p.workId);
    else p.withdraw();
    gate.resolve();
    await expect(pending).rejects.toThrow("synchronous_publisher_required");
    expect(p.events).toEqual(["start"]);
    expect(p.turn("first").publication).toBe("none");
    await expect(p.publish("first")).rejects.toThrow();
  }
});

test("cold drain proves only exit for one fenced chat of this generation", async () => {
  for (const proof of [full, { ...full, leaseReleased: false }, { ...full, effectsKnown: false }]) {
    const p = setup();
    p.ledger.admit(p.actor);
    const key = digest("h16.chat.attempt", { workId: p.workId, phase: "work" });
    const run = p.reserve(key);
    await run.start(p.port(key), "test");
    run.terminal("completed");
    p.ledger.settle(p.workId, key, { ...proof, processExited: false }, "live");
    run.stop();
    const before = p.ledger.inspect(p.workId);
    const input = {
      path: join(p.f.dir, "h16.sqlite"), installationId: "test_installation", attemptId: key,
      serviceStartedAt: p.turn(key).startedAt, assertDrained() {},
    };
    expect(() => confirmDrainedChat(input)).toThrow();
    p.ledger.close();
    expect(() => confirmDrainedChat({ ...input, serviceStartedAt: input.serviceStartedAt + 1 })).toThrow("settlement_required");
    expect(() => confirmDrainedChat({ ...input, attemptId: "f".repeat(64) })).toThrow("attempt_context_lost");
    if (proof === full) {
      let checks = 0;
      expect(() => confirmDrainedChat({ ...input, assertDrained() {
        if (++checks > 1) throw new Error("service restarted");
      } })).toThrow("service restarted");
      confirmDrainedChat(input);
      before.attempts[0]!.state = "settled";
      before.attempts[0]!.observation.processExited = true;
    }
    expect(() => confirmDrainedChat(input)).toThrow("settlement_required");
    p.restart();
    expect(p.ledger.inspect(p.workId)).toEqual(before);
    await expect(p.publish(key)).rejects.toThrow("publication_withheld");
  }
});

test("a single tool result charges both its text and its image bytes before disclosure", async () => {
  const p = setup();
  p.ledger.admit(p.actor);
  const run = p.reserve("image");
  await run.start(p.port("image"), "ok");
  run.toolInput("meta", "image");
  expect(p.turn("image").inputBytes).toBe(11);
  expect(() => run.toolInput("ok", "more")).toThrow("harness_budget_exhausted");
  expect(p.turn("image").fenced).toBe(true);
});
