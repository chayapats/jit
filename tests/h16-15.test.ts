import { afterEach, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chatFixture } from "./fixtures/h16-chat";
import type { GroupChange } from "../src/s16/bots/groups";
import { s16RuntimeReaders } from "../src/s16/operations/runtime-readers";
import { validateOwnerExport } from "../src/s16/client/owner-export";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
const id = "a".repeat(32), pkg = "b".repeat(64);
async function setup(legacy = false) {
  const mode = { legacy, directory: "" };
  const fixture = await chatFixture(undefined, { tune: (options, original) => ({
    ...(mode.legacy ? original : options), bots: {}, directory: mode.directory || options.directory,
  }) });
  const { f } = fixture;
  cleanup.push(() => f.close());
  const directory = join(f.parent, "points");
  mkdirSync(directory, { mode: 0o700 });
  const point = (key = id, sha = pkg) => f.service.harnessRecovery(f.owner, directory, key, sha);
  const change = (value: GroupChange) => {
    const groups = f.service.bots!.groups!;
    return groups.confirm(f.owner, { change: value, hash: groups.preview(f.owner, value).hash, requestId: "edit" + value.revision });
  };
  return { ...fixture, mode, point, change, directory };
}

test("mixed CHAT readers preserve history, withdrawn membership and usage in a fresh isolated directory", async () => {
  const { f, mode, config, change, point, directory } = await setup(true);
  await f.chat("Earlier owner message", "historical");
  expect(s16RuntimeReaders["conversation.sqlite"]!.formats).toContain(1);
  mode.legacy = false;
  await f.reopen();
  expect(f.service.conversation.view(f.owner, "historical").command.text).toBe("Earlier owner message");
  const input = { id: null, revision: 0, name: "Review", members: ["bot", "specialist"], lead: "bot", share: null, archived: false };
  const room = change(input);
  f.service.conversation.submit(f.owner, { contract: "s15-conversation/v1", requestId: "question", conversationId: room.id, text: "Review this", continuation: null });
  await f.service.conversation.drain();
  const first = point().capture();
  point().assertCurrent(first);
  const latest = change({ ...input, id: room.id, revision: 1, members: ["bot"] });
  expect(() => point().assertCurrent(first)).toThrow();
  const key = "c".repeat(32), receipt = point(key).capture(), staged = join(directory, key);
  const scope = { contract: "s16-owner-export-request/v1" as const, sections: ["group" as const], conversationId: room.id, from: null, to: null };
  const response = await f.request("/api/s16/client/export", "POST", scope);
  const output = await response.json();
  validateOwnerExport(output, scope);
  expect(output.records[0]).toMatchObject({ configuration: { name: "Review", members: ["bot"], lead: "bot" } });
  expect(JSON.stringify(output)).not.toMatch(/specialist|intervals|shares|providers|revision/);
  point(key).assertCurrent(receipt);
  const calls = config.launches, usage = f.service.policy.control.usage();
  mode.directory = join(f.parent, "restored");
  mkdirSync(mode.directory, { mode: 0o700 });
  copyFileSync(join(f.directory, "composition.json"), join(mode.directory, "composition.json"));
  for (const name of readdirSync(staged)) {
    const bytes = readFileSync(join(staged, name));
    expect(bytes.includes("/providers/test") || bytes.includes(config.revision)).toBe(false);
    if (name.endsWith(".sqlite")) copyFileSync(join(staged, name), join(mode.directory, name));
  }
  config.connected = false;
  await f.reopen();
  expect(f.service.bots!.groups!.get(room.id)).toEqual(latest);
  expect(() => f.service.bots!.groups!.context(f.owner, room.id, "specialist")).toThrow();
  expect(f.service.policy.control.usage()).toEqual(usage);
  await f.service.drain();
  expect(config.launches).toBe(calls);
  expect(f.service.conversation.view(f.owner, "historical").command.text).toBe("Earlier owner message");
});

test("partial staging resumes against current bytes and activation refuses account, package, receipt or image drift", async () => {
  const { f, config, point, directory } = await setup();
  await f.chat("A question", "one");
  const receipt = point().capture();
  const path = join(directory, id, "manifest.json");
  unlinkSync(path);
  f.advance(1000);
  expect(() => point().capture({ ...receipt, capturedAt: f.now })).toThrow();
  expect(existsSync(path)).toBe(false);
  expect(() => point().assertCurrent(receipt)).toThrow();
  config.connected = false;
  expect(() => point().capture(receipt)).toThrow();
  config.connected = true;
  expect(point().capture(receipt)).toEqual(receipt);
  point().assertCurrent(receipt);
  expect(() => point(id, "0".repeat(64)).assertCurrent(receipt)).toThrow();
  expect(() => point().assertCurrent({ ...receipt, manifestSha256: "0".repeat(64) })).toThrow();
  config.connected = false;
  expect(() => point().assertCurrent(receipt)).toThrow();
  config.connected = true;
  config.revision = "00000000-0000-0000-0000-000000000002";
  expect(() => point().assertCurrent(receipt)).toThrow();
  config.revision = "00000000-0000-0000-0000-000000000001";
  writeFileSync(join(directory, id, "harness-budget.sqlite"), "damaged");
  expect(() => point().assertCurrent(receipt)).toThrow();
});

test("failed upgrade retains the old manifest and a missing used budget cannot become fresh", async () => {
  const { f, mode } = await setup(true);
  const path = join(f.directory, "composition.json"), old = readFileSync(path);
  const budget = join(f.directory, "harness-budget.sqlite");
  mode.legacy = false;
  writeFileSync(budget, "damaged", { mode: 0o600 });
  await expect(f.reopen()).rejects.toThrow();
  expect(readFileSync(path)).toEqual(old);
  unlinkSync(budget);
  mode.legacy = true;
  await f.reopen();
  mode.legacy = false;
  await f.reopen();
  await f.chat("Hello", "one");
  await f.service.close();
  unlinkSync(budget);
  writeFileSync(path, old);
  await expect(f.reopen()).rejects.toThrow();
  expect(existsSync(budget)).toBe(false);
});
