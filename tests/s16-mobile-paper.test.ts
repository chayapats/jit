import { expect, test } from "bun:test";
import { trialFixture } from "./fixtures/h16-owner-trial";
import { MobileTransport, type MobileSecureStore } from "../src/s16/mobile/transport";
import { MobileSession } from "../src/s16/mobile/session";
import { MobileCommands } from "../src/s16/mobile/commands";
import { MobileDrafts, mobileIntent } from "../src/s16/mobile/drafts";
import { desktopCandidates } from "../src/s16/client/desktop-candidates";
import { mobileAppFixture } from "./fixtures/s16-mobile-app";

function memory() {
  const records = new Map<string, string>();
  return {
    async get(k) {
      return records.get(k) ?? null;
    },
    async set(k, v) {
      records.set(k, v);
    },
    async delete(k) {
      records.delete(k);
    },
  } satisfies MobileSecureStore;
}

test("Paper sends one selected assistant route and restores the original chat without sending on navigation", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => f.service.fetch(req) });
  const origin = server.url.origin,
    store = memory();
  const f = await trialFixture(origin, { lookup: async () => null });
  let posts = 0;
  const session = new MobileSession(
    new MobileTransport({
      origin,
      store,
      async fetch(url, init) {
        if (url.endsWith("/s14/login")) {
          const response = new Response(null, {
            status: 303,
            headers: { location: "/", "set-cookie": "jit_s14=" + f.cookie + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=3600" },
          });
          Object.defineProperty(response, "url", { value: url });
          return response;
        }
        if (url.endsWith("/messages")) posts++;
        return fetch(url, init);
      },
    }),
  );
  try {
    const { revision } = await (await f.request("codex-account")).json();
    await f.request("codex-account", { action: "enableWorkspace", revision });
    await session.signIn("fixture");
    const commands = new MobileCommands(session, store),
      drafts = new MobileDrafts();
    await session.selectConversation("newchat");
    const intent = mobileIntent(session);
    drafts.change(intent, () => ({ text: "Keep this draft", files: [] }));
    expect(drafts.unsent("another-scope")).toEqual([]);
    expect(drafts.unsent(intent.scope)).toEqual([{ conversationId: "newchat", firstMessage: "Keep this draft" }]);
    await session.selectConversation("another");
    await session.selectConversation("newchat");
    expect(drafts.get(intent.scope, "newchat").text).toBe("Keep this draft");
    expect(posts).toBe(0);
    const choice = { model: "gpt-6.2-sol", effort: "medium" };
    const first = commands.send("newchat", "Show trends", [], choice);
    await expect(commands.send("newchat", "Show trends", [], choice)).rejects.toMatchObject({ code: "mobile_command_busy" });
    await first;
    await f.service.drain();
    session.background();
    expect(session.projection.snapshot).toBeNull();
    await session.restore();
    expect(session.projection.snapshot?.conversation.rows[0]?.choice).toEqual(choice);
    expect(posts).toBe(1);
    expect(await commands.pending()).toEqual([]);
  } finally {
    session.retire();
    await server.stop(true);
    await f.close();
  }
});

test("A to B to A while SecureStore is writing cannot submit a command prepared by the first renderer", async () => {
  const m = await mobileAppFixture(),
    store = memory();
  const wait = Promise.withResolvers<void>(),
    entered = Promise.withResolvers<void>();
  let posts = 0;
  const session = new MobileSession(
    new MobileTransport({
      origin: m.origin,
      store,
      fetch: async (url, init) => {
        if (url.endsWith("/messages")) posts++;
        return fetch(url, init);
      },
    }),
  );
  try {
    await session.signIn(m.password);
    await session.selectConversation("a");
    const commands = new MobileCommands(session, {
      ...store,
      async set(k, v) {
        entered.resolve();
        await wait.promise;
        await store.set(k, v);
      },
    });
    const sending = commands.send("a", "No stale send");
    await entered.promise;
    await session.selectConversation("b");
    await session.selectConversation("a");
    wait.resolve();
    await expect(sending).rejects.toMatchObject({ code: "mobile_binding_changed" });
    expect(posts).toBe(0);
    expect(await commands.pending()).toHaveLength(1);
    await expect(commands.requireFreeDraft("a")).rejects.toMatchObject({ code: "mobile_command_busy" });
    await commands.requireFreeDraft("b");
  } finally {
    wait.resolve();
    session.retire();
    await m.close();
  }
});

test("native observation never takes control, and handing back keeps work paused until independent Stop", async () => {
  const inputs: string[] = [];
  const png = Uint8Array.from(
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
  );
  const device = {
    async unavailable() {
      return null;
    },
    async capture() {
      return png;
    },
    async send(input: { kind: string }) {
      inputs.push(input.kind);
    },
  };
  const m = await mobileAppFixture((o) => ({
    ...o,
    computers: { idleStopMs: 1800000, sweepMs: 0 },
    screen: {},
    vm: { ...o.vm, managers: new Map([...o.vm.managers].map(([id, v]) => [id, Object.assign(v, { screen: () => device })])) },
  }));
  const session = new MobileSession(
    new MobileTransport({ origin: m.origin, store: memory(), fetch: (url, init) => fetch(url, init) }),
  );
  try {
    await session.signIn(m.password);
    await session.selectConversation("conversation");
    m.f.service.conversation.submit(m.f.owner, {
      contract: "s15-conversation/v1",
      requestId: "paused",
      conversationId: "conversation",
      text: "Wait here",
      continuation: null,
    });
    const inventory = await session.perform((c, s) => c.computers(s));
    expect(desktopCandidates(inventory, "unregistered")).toEqual([]);
    await session.perform((c, s) => c.controlWork("paused", true, 0, s));
    const view = await session.perform((c, s) => c.screen("vm", s));
    expect(await session.perform((c, s) => c.screenBytes("vm", view.generation, s))).toEqual(png);
    expect(inputs).toEqual([]);
    const take = await session.perform((c, s) =>
      c.screenCommand(
        { contract: "s16-screen-command/v1", requestId: "take", vmId: "vm", generation: view.generation, kind: "takeover" },
        s,
      ),
    );
    expect(take.acquired).toBe(true);
    await expect(session.perform((c, s) => c.screenBytes("vm", view.generation, s))).rejects.toMatchObject({ status: 409 });
    expect(session.projection.phase).toBe("ready");
    await session.perform((c, s) =>
      c.screenCommand(
        {
          contract: "s16-screen-command/v1",
          requestId: "back",
          vmId: "vm",
          generation: take.view.generation,
          kind: "hand_back",
          takeoverId: take.view.takeoverId,
        },
        s,
      ),
    );
    await session.poll();
    expect(session.projection.snapshot?.conversation.rows[0]?.control?.state).toBe("paused");
    await session.perform((c, s) => c.stop("paused", s));
    await session.poll();
    expect(session.projection.snapshot?.conversation.rows[0]?.state).toBe("stopped");
  } finally {
    session.retire();
    await m.close();
  }
});
