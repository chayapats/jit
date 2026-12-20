import { createHmac } from "node:crypto";
import { signedPrefix } from "../src/s16/routines/service";
import { afterEach, expect, test } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";
import { routineNotices } from "../src/s16/notifications/producers";
import { trialFixture } from "./fixtures/h16-owner-trial";

const clean: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of clean.splice(0)) await close(); });
const minute = 60000;

async function setup(maxRuns = 3, misfire: "coalesce" | "skip" = "coalesce") {
  let now = Date.now();
  const f = await trialFixture(undefined, { lookup: async () => null }, undefined, undefined, {
    now: () => now, sleep: (ms, signal) => delay(ms, undefined, { signal }),
  });
  clean.push(() => f.close());
  const advance = (minutes: number) => { now += minutes * minute; f.state.now = now; };
  const { revision } = await (await f.request("codex-account")).json();
  expect((await f.request("codex-account", { action: "enableWorkspace", revision })).ok).toBe(true);
  const opts = await (await f.request("routines/options")).json();
  const draft = { contract: "s16-routine-draft/v1", conversationId: "conversation", name: "Brief",
    instruction: "Draft a short agenda for the morning.", schedule: { kind: "interval", minutes: 15 },
    timezone: "Asia/Bangkok", misfire, quiet: true,
    limits: { maxRuns, endsAt: now + 120 * minute }, scope: { ...opts.defaults, access: "read" } };
  const proposal = await (await f.request("routines/proposals", draft)).json();
  expect(proposal.automaticSchedule).toBe(true);
  const save = { kind: "routine.confirm", requestId: "confirm", draft, proposalHash: proposal.proposalHash };
  const send = (body: object) => f.request("routines/commands", body);
  const { routine } = await (await send(save)).json();
  expect(routine?.automaticSchedule).toBe(true);
  await f.service.drain(); // Finish the command wake before advancing the test clock.
  const service = () => f.service.routines!;
  const rows = () => service().occurrences(routine.id);
  const current = () => service().routine(routine.id)!;
  const command = (kind: string, extra: object = {}) => send({ kind: "routine." + kind, routineId: routine.id,
    requestId: crypto.randomUUID().replaceAll("-", ""), expectedRevision: current().revision, ...extra });
  const notices = () => routineNotices(service().journal.db, () => now).collect(now - 60000);
  return { f, advance, current, service, rows, command, proposal, notices };
}

test("a single confirmation runs the timer with chat closed and no start badge, even across restart", async () => {
  const { f, advance, current, service, rows, command, proposal, notices } = await setup(2);
  expect(rows()).toHaveLength(0);
  advance(15);
  service().tick();
  expect(rows()).toMatchObject([{ trigger: "schedule", state: "pending", code: null }]);
  expect(current().attention).toBe(0);
  expect((await notices()).notices).toHaveLength(0);
  expect((await command("start", { occurrenceId: rows()[0]!.id, coalesced: 0 })).status).toBe(409);
  await f.restart();
  await f.service.drain();
  expect(rows()).toMatchObject([{ state: "succeeded", start: { schedule: proposal.proposalHash, dueAt: proposal.next[0].at } }]);
  expect(rows()[0]!.start).not.toHaveProperty("commandId");
  expect(current().runsUsed).toBe(1);
  const turns = f.state.turns;
  expect(turns).toBeGreaterThan(0);
  await f.restart();
  await f.service.drain();
  expect(f.state.turns).toBe(turns);
  advance(45);
  await f.service.drain();
  expect(rows().map(r => [r.state, r.coalesced])).toEqual([["succeeded", 0], ["succeeded", 2]]);
  expect(current()).toMatchObject({ runsUsed: 2, state: "ended", endedReason: "exhausted" });
  expect(f.state.turns).toBe(turns * 2);
  expect((await notices()).notices.some(n => n.kind === "needs_you")).toBe(false);
}, 30000);

test("a signed reaction cannot start on a timer or block a separate clock occurrence", async () => {
  const { f, advance, service, rows, current, command, notices } = await setup();
  const source = await (await command("source.create", { source: { kind: "signed", events: ["inbox.updated"] } })).json();
  const body = '{"instruction":"ignored"}';
  const at = String(Math.floor(f.state.now / 1000));
  const signature = createHmac("sha256", source.secret).update(signedPrefix(at, "delivery", "inbox.updated", "") + body).digest("hex");
  const response = await f.service.fetch(new Request("http://localhost:3099" + source.source.path, {
    method: "POST", body, headers: { "content-type": "application/json", "x-jit-event": "inbox.updated",
      "x-jit-delivery": "delivery", "x-jit-signature": "t=" + at + ",v1=" + signature },
  }));
  expect(response.status).toBe(202);
  await f.service.drain();
  expect(rows()).toMatchObject([{ state: "pending", trigger: "event", code: "owner_start_required" }]);
  expect(f.state.turns).toBe(0);
  expect((await notices()).notices).toMatchObject([{ kind: "needs_you" }]);
  advance(15);
  await f.service.drain();
  expect(rows()).toMatchObject([{ state: "pending", trigger: "event", requestId: null, code: "owner_start_required" },
    { state: "succeeded", trigger: "schedule", input: null, coalesced: 0 }]);
  expect(current().runsUsed).toBe(1);
  expect(f.state.lastInput).toBe("Draft a short agenda for the morning.");
  const first = rows()[0]!;
  expect((await command("start", { occurrenceId: first.id, coalesced: first.coalesced })).ok).toBe(true);
  await f.service.drain();
  expect(rows()[0]!.state).toBe("succeeded");
  expect(rows()[0]!.start).toHaveProperty("commandId");
  expect(service().journal.db.query("PRAGMA user_version").get()).toEqual({ user_version: 3 });
  expect(current().runsUsed).toBe(2);
}, 30000);

test("a submitted schedule restarts once, reusing the original request ID and debit", async () => {
  const { f, advance, current, service, rows } = await setup(1);
  advance(15);
  service().tick();
  expect(service().dispatch()).toBe(1);
  const id = rows()[0]!.requestId;
  expect(id).toMatch(/^ro_/);
  expect(service().dispatch()).toBe(0);
  await f.restart();
  await f.service.drain();
  expect(rows()).toMatchObject([{ requestId: id, state: "succeeded" }]);
  expect(current().runsUsed).toBe(1);
  const row = (await (await f.request("requests/" + id)).json()).row;
  expect(row.result.text).toBe("Synthetic answer");
  expect(row.slips).toEqual([]);
  expect((await (await f.request("bootstrap")).json()).needsYou).toHaveLength(0);
}, 30000);

for (const fence of ["pause", "stop", "expired", "owner", "policy", "quota"] as const)
  test(fence + " prevents the scheduled answer before inference", async () => {
    const { f, advance, service, command, rows } = await setup();
    advance(15);
    service().tick();
    if (fence === "pause" || fence === "stop") expect((await command(fence)).ok).toBe(true);
    if (fence === "expired") advance(121);
    if (fence === "owner") f.state.generation++;
    if (fence === "quota") f.state.quota = true;
    if (fence === "policy") {
      const options = service().options, original = options.catalog;
      options.catalog = actor => {
        const current = original(actor);
        return current && { ...current, policyRevision: current.policyRevision + 1 };
      };
    }
    await f.service.drain();
    expect(f.state.turns).toBe(0);
    expect(rows()[0]!.state).not.toBe("succeeded");
    if (fence === "pause") {
      advance(30);
      expect((await command("resume")).ok).toBe(true);
      await f.service.drain();
      expect(f.state.turns).toBe(0);
      advance(15);
      await f.service.drain();
      expect(rows().map(row => row.state)).toEqual(["dropped", "succeeded"]);
    }
  }, 30000);

test("skip does not replay missed work and a saved schedule can still run now", async () => {
  const { f, advance, current, command, rows } = await setup(2, "skip");
  advance(29);
  await f.service.drain();
  expect(rows()).toHaveLength(0);
  expect(current().skipped).toBe(1);
  expect((await command("run_now")).ok).toBe(true);
  await f.service.drain();
  expect(rows()[0]!.start).toHaveProperty("commandId");
  advance(1);
  await f.service.drain();
  expect(rows().map(r => r.state)).toEqual(["succeeded", "succeeded"]);
  expect(current().runsUsed).toBe(2);
}, 30000);
