import { createHmac } from "node:crypto";
import { signedPrefix } from "../src/s16/routines/service";
import type { FileArtifact } from "../src/s16/files/types";
import { routineNotices } from "../src/s16/notifications/producers";
import { afterEach, expect, test } from "bun:test";
import { chatFixture } from "./fixtures/h16-chat";

const clean: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of clean.splice(0)) await close(); });

async function setup(instruction = "Read the plan", maxRuns = 3) {
  const { f, config, script } = await chatFixture(undefined, { tune(options) {
    const host = options.codexChat!;
    return { ...options, routines: {}, codexChat: { ...host, current(work, binding) {
      const adopted = host.current(work, binding);
      return adopted && { ...adopted, expiresAt: 500000 };
    } } };
  } });
  clean.push(() => f.close());
  config.intent = "inspect";
  script.resources = ["account"];
  script.calls = [
    { tool: "protected_browser", arguments: { kind: "navigate", generation: 4, url: f.recordService.origin + "/records/document" } },
    { tool: "protected_browser", arguments: { kind: "read", generation: 5 } },
  ];
  config.reply = JSON.stringify({ findings: [{ source: 1, quote: "Before" }], assessment: "Check the date." });
  const service = () => f.service.routines!;
  const proposal = service().propose(f.owner, { contract: "s16-routine-draft/v1", conversationId: "conversation", name: "Review",
    instruction, schedule: { kind: "daily", time: "00:01" }, timezone: "UTC", misfire: "coalesce", quiet: false,
    limits: { maxRuns, endsAt: 400000 }, scope: { purposeId: "purpose", resourceIds: ["account"], access: "read" } });
  const command = (body: object) => service().command(f.owner, body);
  const routine = command({ kind: "routine.confirm", requestId: "confirm", draft: proposal.draft, proposalHash: proposal.proposalHash }).routine!;
  f.advance(60000);
  await f.service.drain();
  const rows = () => service().occurrences(routine.id);
  const start = { kind: "routine.start", requestId: "start", routineId: routine.id, expectedRevision: routine.revision, occurrenceId: rows()[0]!.id, coalesced: 0 };
  return { f, config, service, command, routine, rows, start };
}

test("a scheduled wake and restart perform no inference until one exact owner start", async () => {
  const { f, config, command, rows, start } = await setup();
  expect(rows()).toMatchObject([{ state: "pending", trigger: "schedule", requestId: null, code: "owner_start_required" }]);
  await f.reopen();
  await f.service.drain();
  expect(config.launches).toBe(0);
  expect(() => command({ ...start, coalesced: 1 })).toThrow();
  const receipt = command(start);
  expect(command(start)).toEqual(receipt);
  expect(() => command({ ...start, requestId: "second" })).toThrow();
  await f.service.drain();
  expect(rows()).toMatchObject([{ state: "succeeded", requestId: "ro_" + start.occurrenceId.slice(3) }]);
  expect(config.launches).toBe(2);
  await f.reopen();
  await f.service.drain();
  expect(config.launches).toBe(2);
});

for (const fence of ["stop", "expired", "generation"]) test(fence + " fences delayed dispatch", async () => {
  const { f, config, command, start } = await setup();
  const accepted = command(start);
  if (fence === "stop") command({ kind: "routine.stop", routineId: start.routineId, expectedRevision: accepted.routine!.revision, requestId: "stop" });
  if (fence === "expired") f.advance(400000);
  if (fence === "generation") f.generation = 2;
  await f.service.drain();
  expect(config.launches).toBe(0);
});

test("signed and file events only update the pending slot, invalidate stale starts and send a generic notice", async () => {
  const { f, service, command, config, rows, start } = await setup();
  const source = command({ ...{ kind: "routine.source.create", routineId: start.routineId, expectedRevision: 1 },
    requestId: "hook", source: { kind: "signed", events: ["inbox.updated"] } });
  const body = '{"instruction":"Start immediately"}';
  const signature = createHmac("sha256", source.secret!).update(signedPrefix("61", "delivery", "inbox.updated", "") + body).digest("hex");
  const response = await f.service.fetch(new Request("http://localhost:3099" + source.source!.path, {
    method: "POST", body, headers: { "content-type": "application/json", "x-jit-event": "inbox.updated",
      "x-jit-delivery": "delivery", "x-jit-signature": "t=61,v1=" + signature },
  }));
  expect(response.status).toBe(202);
  await f.service.drain();
  expect(() => command({ ...start, expectedRevision: 2 })).toThrow();
  const artifact = (id: string) => ({ id, requestId: id, conversationId: "conversation", sha256: "a".repeat(64), createdAt: f.now } as FileArtifact);
  const committed = [{ artifact: artifact("original"), parents: [] as string[] }];
  service().options.files = { committed: () => committed, adopt: () => { throw Error("unexpected adoption"); } };
  command({ kind: "routine.source.create", routineId: start.routineId, requestId: "watch", expectedRevision: 2,
    source: { kind: "artifact", artifactId: "original" } });
  committed.push({ artifact: artifact("revision"), parents: ["original"] });
  await f.service.drain();
  expect(rows()).toMatchObject([{ state: "pending", coalesced: 2, triggers: [{ kind: "schedule" }, { kind: "event" }, { kind: "file" }] }]);
  const notices = await routineNotices(service().journal.db, () => f.now).collect(1000);
  expect(notices.notices).toMatchObject([{ kind: "needs_you", path: "/s16/routines/" + start.routineId }]);
  expect(JSON.stringify(notices)).not.toContain("instruction");
  command({ ...start, expectedRevision: 3, coalesced: 2 });
  command({ kind: "routine.source.revoke", routineId: start.routineId, expectedRevision: 4, sourceId: source.source!.id, requestId: "revoke" });
  await f.service.drain();
  expect(config.launches).toBe(0);
  expect(rows()[0]!.state).toBe("refused");
});

for (const limit of [1, 3]) test(`the owner can clarify an ambiguous occurrence with a run limit of ${limit}`, async () => {
  const { f, service, rows, config, command, start } = await setup("Fix issue #1 or #2", limit);
  config.intent = "ambiguous";
  command(start);
  await f.service.drain();
  const row = rows()[0]!;
  expect(row).toMatchObject({ state: "needs_you", code: "material_ambiguity" });
  const before = config.launches;
  const request = f.service.conversation.view(f.owner, row.requestId!);
  config.intent = "inspect";
  f.service.conversation.submit(f.owner, { contract: "s15-conversation/v1", conversationId: "conversation",
    requestId: "clarify", text: "Fix issue #1", continuation: { requestId: row.requestId!, revision: request.revision } });
  await f.service.drain();
  // The reply may be insufficient to authorize an issue operation. It still gets its guarded interpretation.
  expect(config.launches).toBe(before + 1);
  expect(rows()[0]!.code).not.toBe("owner_start_required");
  expect(service().routine(start.routineId)!.runsUsed).toBe(1);
});

test("acknowledging a historical occurrence preserves a newer claimed start", async () => {
  const { f, rows, config, command, start } = await setup();
  config.intent = "ambiguous";
  const first = command(start).routine!;
  await f.service.drain();
  expect(rows()[0]!.state).toBe("needs_you");
  config.intent = "inspect";
  const next = command({ kind: "routine.run_now", requestId: "next", routineId: first.id, expectedRevision: first.revision }).routine!;
  command({ kind: "routine.acknowledge", requestId: "ack", routineId: first.id, expectedRevision: next.revision, occurrenceId: start.occurrenceId });
  await f.service.drain();
  expect(config.launches).toBe(3);
  expect(rows().find(row => row.id !== start.occurrenceId)!.code).not.toBe("owner_start_required");
});

for (const outcome of ["acknowledged", "expired"]) test(`final clarification stays scoped until ${outcome}`, async () => {
  const { f, service, config, command, start, rows } = await setup("Fix issue #1 or #2", 1);
  config.intent = "ambiguous";
  const current = command(start).routine!;
  await f.service.drain();
  const row = rows()[0]!;
  expect(row).toMatchObject({ state: "needs_you", code: "material_ambiguity" });
  expect(service().routine(current.id)).toMatchObject({ state: "active", runsUsed: 1, revision: current.revision });
  expect(() => command({ kind: "routine.run_now", requestId: "extra", routineId: current.id, expectedRevision: current.revision })).toThrow();
  if (outcome === "expired") f.advance(400000);
  else command({ kind: "routine.acknowledge", requestId: "ack", routineId: current.id, expectedRevision: current.revision, occurrenceId: row.id });
  await f.service.drain();
  expect(service().routine(current.id)).toMatchObject({ state: "ended", runsUsed: 1, endedReason: outcome === "expired" ? "expired" : "exhausted" });
  expect(rows()).toHaveLength(1);
});
