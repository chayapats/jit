import { afterEach, expect, test } from "bun:test";
import { chatFixture } from "./fixtures/h16-chat";
import type { BotProposal } from "../src/s16/bots/types";

const clean: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of clean.splice(0)) await close(); });

async function setup() {
  const fixture = await chatFixture(undefined, { tune: options => ({ ...options, bots: {} }) });
  const { f } = fixture;
  clean.push(() => f.close());
  const draft = { contract: "s16-bot-draft/v1", name: "Ledger", responsibility: "Check totals", selection: null, excluded: [], assignments: true };
  const edit = (change: object = {}) => f.service.bots!.proposeEdit(f.owner, "bot", 0, { ...draft, ...change });
  const accept = (p: BotProposal, requestId: string) => f.service.bots!.command(f.owner, {
    contract: "s16-bot-command/v1", kind: "bot.accept", requestId, proposalId: p.id, proposalHash: p.proposalHash,
  });
  return { ...fixture, edit, accept, draft };
}

test("an exact edit is inert, revision bound, replayable and keeps identity after restart", async () => {
  const { f, edit, accept, draft } = await setup();
  const competing = edit({ name: "Other" });
  const response = await f.request("/api/s16/client/bots/proposals", "POST", { botId: "bot", expectedRevision: 0,
    draft: { ...draft, picture: "🌙", memory: false, excluded: ["repo"] } });
  expect(response.status).toBe(201);
  const proposal = await response.json() as BotProposal;
  expect(proposal.edit).toMatchObject({ botId: "bot", revision: 0, restricts: true });
  expect(f.service.bots!.profile("bot")!.revision).toBe(0);
  expect(() => accept({ ...proposal, proposalHash: competing.proposalHash }, "changed")).toThrow();
  const receipt = accept(proposal, "save");
  expect(receipt.bot).toMatchObject({ id: "bot", name: "Ledger", revision: 1, memory: false, picture: "🌙" });
  expect(() => accept(competing, "race")).toThrow();
  await f.reopen();
  expect(accept(proposal, "save")).toEqual(receipt);
  expect(f.service.bots!.duplicate(f.owner, "bot", "Copy").draft).toMatchObject({ picture: "🌙", memory: false });
  const exported = f.service.bots!.exportBot(f.owner, "bot");
  expect(f.service.bots!.importBot(f.owner, exported).draft).toMatchObject({ picture: "🌙", memory: false });
  expect(exported).not.toHaveProperty("history");
});

test("unsafe avatars, invented grants and stale policy cannot be confirmed", async () => {
  const { f, edit, accept, draft } = await setup();
  for (const picture of ["https://example.invalid/avatar", "<svg/>", "data:image/svg+xml,evil", {}]) expect(() => edit({ picture })).toThrow();
  expect(() => edit({ tools: ["shell"] })).toThrow();
  const proposal = edit();
  accept(f.service.bots!.propose(f.owner, draft), "another");
  expect(() => accept(proposal, "stale")).toThrow();
});

test("a restrictive edit stops active work while the reviewed role applies to new work", async () => {
  const { f, hold, edit, accept, prompts } = await setup();
  const stale = edit();
  const gate = hold();
  const pending = f.chat("Hello", "inflight");
  await gate.entered.promise;
  expect(() => accept(stale, "old")).toThrow();
  expect(accept(edit({ memory: false }), "restrict").stopped).toBe(1);
  gate.release.resolve();
  expect((await pending).state).toBe("stopped");
  await f.chat("Hello again", "fresh");
  expect(prompts.at(-1)).toMatchObject({ history: [], data: { memory: null, profile: { responsibility: "Check totals" } } });
});

test("an exact restrictive edit survives a crash between a stop and the profile commit", async () => {
  const { f, hold, edit, accept } = await setup();
  const gate = hold(), running = f.chat("Hello", "active");
  await gate.entered.promise;
  const proposal = edit({ memory: false });
  const port = f.service.bots!.options.conversations, stop = port.stop;
  port.stop = (...args) => { stop(...args); throw Error("interrupted"); };
  expect(() => accept(proposal, "restrict")).toThrow("interrupted");
  gate.release.resolve();
  expect((await running).state).toBe("stopped");
  await f.reopen();
  expect(() => accept(proposal, "different")).toThrow("stale_proposal");
  const result = accept(proposal, "restrict");
  expect(result).toMatchObject({ stopped: 1, bot: { memory: false, revision: 1 } });
  expect(accept(proposal, "restrict")).toEqual(result);
});

test("validate the serialized profile before committing an oversized role", async () => {
  const { edit, accept, f } = await setup();
  expect(() => edit({ responsibility: "🌙".repeat(2000) })).toThrow("invalid_bot_responsibility");
  accept(edit({ responsibility: "ก".repeat(1000) }), "ok");
  expect((await f.chat("Hi")).state).toBe("completed");
});
