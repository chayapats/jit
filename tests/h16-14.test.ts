import { afterEach, expect, test } from "bun:test";
import { chatFixture, withPeerRoute, selectPeerRoute } from "./fixtures/h16-chat";
import type { GroupChange } from "../src/s16/bots/groups";

const clean: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of clean.splice(0)) await close(); });

async function setup(peer = false) {
  const fixture = await chatFixture(undefined, { tune(options) {
    if (peer) options = withPeerRoute(options);
    const host = options.codexChat!;
    const parent = { turns: 1, activeMs: 30000, inputBytes: 65536, outputBytes: 32768, tools: 10 };
    return { ...options, bots: {}, conversation: { ...options.conversation, limits: { ...options.conversation.limits, modelCalls: 12 } },
      codexChat: { ...host, delegation: { parent, child: { ...parent, tools: 0, inputBytes: 8192, outputBytes: 8192 } },
        current(work, binding) {
          const adopted = host.current(work, binding);
          return adopted && { ...adopted, parentReserve: parent };
        } } };
  } });
  const { f } = fixture;
  clean.push(() => f.close());
  const group = f.service.bots!.groups!;
  const create: GroupChange = { id: null, revision: 0, name: "Editors", members: ["bot", "specialist"], lead: "bot", archived: false, share: null };
  const commit = (change: GroupChange) => group.confirm(f.owner, {
    change, hash: group.preview(f.owner, change).hash, requestId: "change" + change.revision,
  });
  const room = commit(create);
  const say = async (text: string, requestId: string) => {
    f.service.conversation.submit(f.owner, { contract: "s15-conversation/v1", requestId, conversationId: room.id, text, continuation: null });
    await f.service.conversation.drain();
    return f.service.conversation.view(f.owner, requestId);
  };
  return { ...fixture, room, say, commit, create };
}

test("direct owner address selects one member, quoted addresses stay inert and ambiguity starts nothing", async () => {
  const { say, config, offers } = await setup();
  expect(await say("@specialist Hello?", "address")).toMatchObject({ state: "completed", group: { botId: "specialist" } });
  expect(offers.every(list => list.length === 0)).toBe(true);
  expect(await say('"@specialist" Hello?', "quoted")).toMatchObject({ state: "completed", group: { botId: "bot" } });
  const before = config.launches;
  for (const [i, text] of ["@unknown Hello?", "@bot @specialist Hello?"].entries()) {
    expect(await say(text, "ambiguous" + i)).toMatchObject({ state: "held", code: "material_ambiguity" });
  }
  expect(config.launches).toBe(before);
});

test("lead delegates only within membership, then publishes once and reconnects without replay", async () => {
  const { say, f, config, script, replies, offers, room } = await setup();
  script.calls = [{ tool: "delegate", arguments: { assignments: [
    { to: "specialist", task: "Review the choice" }, { to: "temporary", task: "Invalid helper" },
  ] } }];
  const result = await say("Which option is better?", "choice");
  expect(result).toMatchObject({ state: "completed", group: { botId: "bot" }, result: config.reply });
  expect(offers.some(list => list.includes("delegate"))).toBe(true);
  expect(JSON.parse(replies[0]!.contentItems[0]!.text!).assignments).toMatchObject([
    { state: "completed", result: config.reply }, { state: "not_started", code: "outside_scope" },
  ]);
  const count = config.launches;
  await f.reopen();
  await f.service.drain();
  expect(f.service.bots!.groups!.entries(f.owner, room.id)).toHaveLength(1);
  expect(config.launches).toBe(count);
});

test("removal fences the selected member while its reply is pending", async () => {
  const { say, commit, room, create, hold } = await setup();
  const gate = hold(), pending = say("@specialist Hello?", "late");
  await gate.entered.promise;
  commit({ ...create, id: room.id, revision: 1, members: ["bot"] });
  gate.release.resolve();
  expect(await pending).toMatchObject({ state: "stopped", result: null });
});

test("a cancelled member cannot erase its sibling's contribution", async () => {
  const { f, say, script, replies, commit, create, room, config } = await setup();
  const bots = f.service.bots!;
  const proposal = bots.propose(f.owner, { contract: "s16-bot-draft/v1", name: "Reviewer", responsibility: "Review", selection: null, excluded: [], assignments: true });
  const peer = bots.command(f.owner, { contract: "s16-bot-command/v1", kind: "bot.accept", requestId: "peer", proposalId: proposal.id, proposalHash: proposal.proposalHash }).bot!;
  commit({ ...create, id: room.id, revision: 1, members: [...create.members, peer.id] });
  script.calls = [{ tool: "delegate", arguments: { assignments: [
    { to: "specialist", task: "First" }, { to: peer.id, task: "Second" },
  ] } }];
  const store = f.service.conversation.store;
  const waiting = say("Which option is better?", "two");
  const second = store.db.query<{ id: string }, []>("SELECT id FROM requests WHERE json_extract(record_json,'$.delegation.ordinal')=2");
  for (let n = 0; n < 150 && !second.get(); n++) await Bun.sleep(5);
  f.service.conversation.stop(f.owner, second.get()!.id);
  expect((await waiting).state).toBe("completed");
  expect(JSON.parse(replies[0]!.contentItems[0]!.text!).assignments).toMatchObject([
    { state: "completed", result: config.reply }, { state: "stopped", result: null },
  ]);
});

test("group peers retain an independent selection on the same account", async () => {
  const { f, efforts, script, say, replies } = await setup(true);
  selectPeerRoute(f);
  script.calls = [{ tool: "delegate", arguments: { assignments: [{ to: "specialist", task: "Check dates" }] } }];
  expect((await say("Check the date?", "choice")).state).toBe("completed");
  expect(efforts).toEqual(["low", "low", "high"]);
  expect(JSON.parse(replies[0]!.contentItems[0]!.text!).assignments[0].state).toBe("completed");
});
