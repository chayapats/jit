import { afterEach, expect, test } from "bun:test";
import { chatFixture } from "./fixtures/h16-chat";
import type { GroupChange } from "../src/s16/bots/groups";

const clean: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of clean.splice(0)) await close(); });
async function setup() {
  const fixture = await chatFixture(undefined, { tune: options => ({ ...options, bots: {}, files: {} }) });
  const { f } = fixture;
  clean.push(() => f.close());
  const groups = () => f.service.bots!.groups!;
  const create: GroupChange = { id: null, revision: 0, name: "Review", members: ["bot"], lead: "bot", share: null, archived: false };
  let sequence = 0;
  const commit = (change: GroupChange) => {
    const { hash } = groups().preview(f.owner, change);
    return groups().confirm(f.owner, { change, hash, requestId: "cmd" + ++sequence });
  };
  const room = commit(create);
  const update = (fields: Partial<GroupChange>) => {
    const current = groups().get(room.id)!;
    return commit({ ...create, id: room.id, revision: current.revision, lead: current.lead,
      members: current.intervals.filter(item => item.left === null).map(item => item.botId), ...fields });
  };
  const say = async (text: string, requestId: string) => {
    f.service.conversation.submit(f.owner, { contract: "s15-conversation/v1", requestId, conversationId: room.id, text, continuation: null });
    await f.service.conversation.drain();
    return f.service.conversation.view(f.owner, requestId);
  };
  return { ...fixture, groups, room, update, say, create };
}

test("a new interval excludes old direct and group history including derived replies", async () => {
  const { f, room, update, say, prompts, groups, config } = await setup();
  await f.chat("Private direct note", "direct");
  config.reply = "Earlier answer";
  expect(await say("Earlier question?", "earlier")).toMatchObject({ state: "completed" });
  expect(prompts.at(-1)!.history).toEqual([]);
  update({ members: ["bot", "specialist"] });
  config.reply = "Derived answer";
  await say("Newer question?", "newer");
  const context = () => groups().context(f.owner, room.id, "specialist").messages;
  expect(context()).toEqual([{ role: "owner", text: "Newer question?" }]);
  update({ share: { botId: "specialist", requestIds: ["earlier"] } });
  expect(context().map(row => row.text)).toEqual(["Earlier question?", "Earlier answer", "Newer question?", "Derived answer"]);
  update({ members: ["bot"] });
  expect(context).toThrow();
  update({ members: ["bot", "specialist"], lead: "specialist" });
  await f.reopen();
  expect(context()).toEqual([]);
  await say("Hello again?", "latest");
  expect(prompts.at(-1)!.history).toEqual([]);
  expect(f.service.bots!.conversationBot("conversation")).toBe("bot");
  expect(f.service.bots!.conversationBot(room.id)).toBe("specialist");
  expect(f.vmCalls).toEqual([]);
});

test("exact owner preview, replay, stale roster, direct references and archive", async () => {
  const { f, groups, room, create, say, update } = await setup();
  await f.chat("Private question?", "direct");
  const change = { ...create, id: room.id, revision: 1, members: ["bot", "specialist"] };
  expect(() => groups().preview(f.owner, { ...change, share: { botId: "specialist", requestIds: ["direct"] } })).toThrow();
  const response = await f.request("/api/s16/client/groups/preview", "POST", change);
  expect(response.status).toBe(200);
  const input = { change, hash: (await response.json()).hash, requestId: "join" };
  const post = (value: object) => f.request("/api/s16/client/groups/confirm", "POST", value);
  expect((await post({ ...input, change: { ...change, name: "Changed" } })).status).toBe(409);
  expect((await post(input)).status).toBe(200);
  expect((await post(input)).status).toBe(200);
  expect((await post({ ...input, requestId: "replay" })).status).toBe(409);
  update({ archived: true });
  await expect(say("Hello?", "late")).rejects.toThrow();
  expect(groups().get(room.id)!.intervals.every(item => item.left !== null)).toBe(true);
});

test("changing lead fences a pending answer even after reconnect", async () => {
  const { f, say, update, hold } = await setup();
  const gate = hold();
  const pending = say("What is next?", "held");
  await gate.entered.promise;
  update({ members: ["bot", "specialist"], lead: "specialist" });
  gate.release.resolve();
  expect(await pending).toMatchObject({ state: "stopped", result: null });
  await f.reopen();
  expect(f.service.conversation.view(f.owner, "held").result).toBeNull();
});

test("group files require the current interval or an exact share, and withdrawal wins", async () => {
  const { f, room, config, script, groups, update, offers } = await setup();
  const text = "Delivery Friday";
  const sha256 = new Bun.CryptoHasher("sha256").update(text).digest("hex");
  const upload = await (await f.request("/api/s16/client/conversations/" + room.id + "/uploads", "POST", {
    requestId: "upload", conversationId: room.id, name: "notes.txt", bytes: text.length, sha256,
  })).json();
  const id = upload.id;
  await f.raw("/api/s16/client/uploads/" + id + "/bytes", text);
  config.intent = "inspect";
  script.resources = ["computer"];
  script.calls = [{ tool: "file_read", arguments: { id, offset: 0 } }];
  config.reply = JSON.stringify({ findings: [{ source: 1, quote: text }], assessment: "" });
  const send = async (requestId: string) => {
    f.service.conversation.submit(f.owner, { contract: "s16-conversation/v2", conversationId: room.id,
      requestId, continuation: null, text: "Read the file", files: [{ id, sha256 }] });
    await f.service.conversation.drain();
    return f.service.conversation.view(f.owner, requestId);
  };
  expect(await send("first")).toMatchObject({ state: "completed" });
  expect(offers[1]).toEqual(["file_inputs", "file_read"]);
  update({ members: ["bot", "specialist"], lead: "specialist" });
  await expect(send("unshared")).rejects.toThrow();
  update({ share: { botId: "specialist", requestIds: ["first"] } });
  expect(await send("shared")).toMatchObject({ state: "completed" });
  await f.request("/api/s16/client/uploads/" + id + "/withdraw", "POST", {});
  expect(groups().entries(f.owner, room.id)).toEqual([]);
  await expect(send("withdrawn")).rejects.toThrow();
});

test("completed derived replies survive a roster edit but disappear when their source is stopped", async () => {
  const { f, say, update, groups, room } = await setup();
  await say("Original question?", "original");
  await say("Dependent question?", "dependent");
  update({ members: ["bot", "specialist"] });
  const read = () => f.service.conversation.view(f.owner, "dependent").result;
  expect(read()).toBeTruthy();
  f.service.conversation.stop(f.owner, "original");
  expect(read()).toBeNull();
  expect(groups().entries(f.owner, room.id)).toEqual([]);
});
