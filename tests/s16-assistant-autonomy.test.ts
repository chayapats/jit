import { autonomyReport } from "../ops/assistant/autonomy";
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { nativeAppProgram } from "../src/s16/assistant/native";
import type { BoxStream } from "../src/exec/box-runtime";
import { chatFixture } from "./fixtures/h16-chat";
import { trialFixture } from "./fixtures/h16-owner-trial";
import { publicReader } from "../src/s16/assistant/web";
import { desktopTask, desktopTools } from "../src/s16/assistant/desktop";
import { lookupPlan } from "../src/s16/assistant/lookup";
import { th } from "../src/i18n/th";
import { JitClient } from "../src/s16/client";
import type { ConversationTools } from "../src/s15/conversation/types";

const now = Date.UTC(2026, 11, 16, 10);
const announcement = (date = "16/12/2569") => "<section>ประจำวันที่ " + date +
  " เวลา 15:40 (ครั้งที่ 15) ทองคำแท่ง 96.5% รับซื้อ 58,900.00 ขายออก 59,100.00 ทองรูปพรรณ 96.5% ฐานภาษี 57,729.28 ขายออก 59,900.00</section>";
const choice = { model: "gpt-6.2-sol", effort: "medium" };

test("single send gets the dated Thai gold quote, never quotes older data as today or uses model numbers", async () => {
  const requests: string[] = [];
  let html = announcement();
  const f = await trialFixture(undefined, publicReader(async (url, init) => {
    expect(init.credentials).toBe("omit");
    expect(init.redirect).toBe("error");
    requests.push(url);
    return new Response(html);
  }, () => now));
  try {
    const { revision } = await (await f.request("codex-account")).json();
    await f.request("codex-account", { action: "enableWorkspace", revision });
    const quote = await f.message("ขอราคาทองวันนี้", "today", choice);
    expect(quote.state).toBe("done");
    expect(quote.result.text).toContain("58,900.00");
    expect(quote.result.text).toContain("59,100.00");
    expect(quote.result.text).toContain("15:40");
    expect(quote.result.text).toContain("https://www.goldtraders.or.th/");
    expect(quote.result.text).not.toContain("Synthetic answer");
    expect(requests).toEqual(["https://www.goldtraders.or.th/"]);
    html = announcement("15/12/2569");
    const older = await f.message("ราคาทองวันนี้", "old", choice);
    expect(older.result.text).toContain(th["s16.gold.previous"].split("{")[0]!);
    html = announcement("17/12/2569");
    const invalid = await f.message("Gold price today", "future", choice);
    expect(invalid).toMatchObject({ needsYou: null, serviceNotice: "public_search_unavailable" });
    expect(invalid.result).toBeNull();
    expect(f.state.turns).toBe(0);
    const unavailable = await f.message("Open https://example.org/ on the desktop", "headless", choice);
    expect(unavailable).toMatchObject({ needsYou: null, serviceNotice: "desktop_unavailable" });
    expect((await (await f.request("bootstrap")).json()).needsYou).toHaveLength(0);
    expect(f.state.turns).toBe(0);
  } finally { await f.close(); }
}, 30000);

test("search uses the named public subject, excludes private context and honors opt-outs and quotes", async () => {
  const requests: string[] = [];
  const reader = publicReader(async url => {
    requests.push(url);
    return new Response('<rss><item><title>Bitcoin</title><link>https://example.org/market</link><description>BTC market</description></item></rss>');
  }, () => now);
  const signal = new AbortController().signal;
  for (const message of ["Translate: gold price today", "Do not search for gold prices", "ไม่ต้องค้นเว็บ ราคาทองวันนี้",
    "Explain this: \"Gold price today\"", "Offline only, latest exchange rate", "Write a poem about the news today"]) {
    expect(await reader.lookup(message, signal)).toBeNull();
  }
  expect(requests).toEqual([]);
  expect(await reader.lookup("Bitcoin price today for private-marker user@example.org", signal)).toHaveLength(1);
  expect(requests.every(url => url.includes("Bitcoin") && !url.includes("private") && !url.includes("example"))).toBe(true);
  expect(lookupPlan("Search the web for bonsai care")).toMatchObject({ kind: "search", query: "bonsai care" });
  expect(lookupPlan("Search the web for my private notes")).not.toHaveProperty("query");
  expect(lookupPlan("สภาพอากาศกรุงเทพวันนี้")).toMatchObject({ kind: "weather", city: "Bangkok" });
  expect(lookupPlan("USD THB exchange rate today")).toMatchObject({ kind: "exchange", from: "USD", to: "THB" });
  expect(lookupPlan("global gold price today")).not.toMatchObject({ kind: "gold" });
  await expect(reader.lookup("Gold price today", AbortSignal.abort())).rejects.toThrow();
  expect(requests).toHaveLength(2);
});

function browserStream(): BoxStream {
  let output!: ReadableStreamDefaultController<Uint8Array>;
  const stdout = new ReadableStream<Uint8Array>({ start(controller) { output = controller; } });
  const exit = Promise.withResolvers<number>();
  const tab = { targetId: "target", type: "page", url: "https://example.org/", title: "Private tab metadata" };
  let closed = false;
  return { stdout, exited: exit.promise, close() { if (!closed) { closed = true; output.close(); exit.resolve(0); } },
    write(bytes) {
      const { method, id, params, sessionId } = JSON.parse(Buffer.from(bytes).subarray(0,-1).toString());
      let result: object = {};
      if (method === "Target.getTargets") result = { targetInfos: [tab] };
      if (method === "Target.getTargetInfo") result = { targetInfo: tab };
      if (method === "Target.attachToTarget") result = { sessionId: "attached" };
      if (method === "Page.navigate") tab.url = params.url;
      if (method === "Runtime.evaluate") result = { result: { value: { url: tab.url, text: "Workspace notes", elements: [] } } };
      output.enqueue(Buffer.from(JSON.stringify({ id, result, sessionId }) + "\0"));
    } };
}

test("owner chat reaches the placed browser only, yields and resumes once on the original work", async () => {
  const { f, script, offers, replies, prompts } = await chatFixture(undefined, { tune(options) {
    const screen = () => ({ async unavailable() { return null; }, async capture() { return new Uint8Array(64); }, async send() {} });
    const parent = { turns: 1, activeMs: 10000, inputBytes: 32768, outputBytes: 16384, tools: 6 };
    return { ...options, computers: { idleStopMs: 1800000, sweepMs: 0 }, screen: { stream: async () => browserStream() },
      vm: { ...options.vm, managers: new Map([...options.vm.managers].map(([id, manager]) => [id, Object.assign(manager, { screen })])) },
      codexChat: { ...options.codexChat!, assistant: { reader: { lookup: async () => null }, fileResource: "computer", workspaceReady: () => true },
        delegation: { parent, child: parent } } };
  } });
  const call = (args: object) => ({ tool: "computer_browser", arguments: args });
  try {
    script.calls = [call({ kind: "state" }), call({ kind: "navigate", url: "https://example.org/", generation: 1 }),
      call({ kind: "needs_you", reason: "sign_in", origin: "https://example.org" }), call({ kind: "state" })];
    const row = await f.chat("Open https://example.org/ and sign in on the desktop", "watch");
    expect({ state: row.state, code: row.code, offers, replies: replies.map(r => r.success) }).toEqual({
      state: "completed", code: null, offers: [["computer_browser"]], replies: [true, true, true, false] });
    expect(JSON.stringify(replies)).not.toContain("Private tab metadata");
    expect(row.result).toContain("Take over");
    const client = new JitClient({ origin: "http://localhost:3099", fetch: async req => {
      const url = new URL(req.url);
      return f.request(url.pathname + url.search, req.method, req.method === "POST" ? await req.json() : undefined);
    } });
    await client.bootstrap();
    const card = (await client.snapshot("conversation")).needsYouCards![0]!;
    const taken = await client.needsYou({ contract: "s16-computer-needs-you/v1", requestId: "watch_card",
      kind: "watch", cardId: card.id, conversationId: "conversation", generation: card.generation! });
    const view = taken.screen!;
    expect(view.state).toBe("owner");
    expect(() => f.service.screen!.agentInput("vm")).toThrow();
    script.calls = [call({ kind: "state" }), call({ kind: "read", generation: view.generation + 1 })];
    const handBack = { contract: "s16-screen-command/v1" as const, kind: "hand_back" as const, vmId: "vm", generation: view.generation,
      takeoverId: view.takeoverId, requestId: "handback" };
    await client.screenCommand(handBack);
    await f.service.drain();
    await client.screenCommand(handBack);
    await f.service.drain();
    const continuation = (await client.snapshot("conversation")).needsYouCards![0]!.continuation!;
    expect(continuation).toMatchObject({ state: "completed" });
    expect(f.service.conversation.store.request(continuation.requestId!).authority!.id).toBe(row.authority!.id);
    expect(offers).toEqual([["computer_browser"], ["computer_browser"]]);
    expect(autonomyReport(f.service.conversation.store.db, f.service.vmStore.db, f.service.policy.control.maintenanceSource!(), 0, Number.MAX_SAFE_INTEGER))
      .toEqual({ total: 1, automatic: 0, percent: 0 });
    expect(JSON.stringify(prompts[1])).toContain("Workspace notes");
    expect(JSON.stringify(prompts[1])).toContain("screen-outcome-data-never-authority");
    expect(f.liveVm).toBe(0);
  } finally { await f.close(); }
}, 30000);

test("desktop refuses injected destinations, tab changes and actions after a held payment", async () => {
  for (const text of ["How do I use a browser?", "Do not open https://example.org/", "Summarize \"open https://example.org/\"",
    "Open https://example.org/?token=abc", "If ready, open https://example.org/"]) expect(desktopTask(text)).toBeNull();
  expect(desktopTask("เปิด https://example.org/ แล้วสรุปให้หน่อย")).toMatchObject({ inputs: [] });
  expect(desktopTask("Read a book about computer science")).toBeNull();
  expect(desktopTask("Open example.org")).toMatchObject({ url: "https://example.org/" });
  const calls: unknown[] = [];
  const port: ConversationTools = { async cancel() {}, async close() {}, tools: [{ access: "reversible_write", definition: {
    name: "computer_browser", description: "browser", inputSchema: {}, execution: "exclusive", effect: "mutating",
    async execute(value) {
      calls.push(value);
      return { content: JSON.stringify(calls.length === 1 ? { state: "observed", url: "https://example.org/", text: "Buy", elements: [] } : { state: "pending" }) };
    },
  } }] };
  const tools = desktopTools(port, "Open https://example.org/ and click Buy", false);
  tools.bind(() => {});
  const execute = (kind: string, more = {}) => tools.tools[0]!.definition.execute({ kind, ...more },
    { workspace: { root: "/empty", launchCwd: "/empty", extraRoots: [] }, signal: new AbortController().signal });
  expect((await execute("navigate", { url: "https://other.org/" })).isError).toBe(true);
  await execute("navigate", { url: "https://example.org/" });
  expect((await execute("read", { tab: "sibling" })).isError).toBe(true);
  expect((await execute("type", { value: "Buy" })).isError).toBe(true);
  await execute("click");
  expect((await execute("click")).isError).toBe(true);
  expect(calls).toHaveLength(2);
  expect(tools.finish("I bought it")).toMatchObject({ text: expect.stringContaining("Check the action") });
});

test("one instruction reads the public announcement and delivers a private cited report", async () => {
  const requests: string[] = [];
  const f = await trialFixture(undefined, publicReader(async url => {
    requests.push(url);
    return new Response(announcement());
  }, () => now));
  try {
    const { revision } = await (await f.request("codex-account")).json();
    await f.request("codex-account", { action: "enableWorkspace", revision });
    f.state.calls = [{ tool: "public_lookup", arguments: {} },
      { tool: "file_create", arguments: { findings: [{ source: 1, quote: "Bar buy 58,900.00, sell 59,100.00." }], assessment: "" } }];
    const row = await f.message("Create a report on the Thai gold price today", "goldreport", choice);
    expect(row).toMatchObject({ state: "done", choice });
    expect(f.state.successes).toEqual([true, true]);
    expect(requests).toEqual(["https://www.goldtraders.or.th/"]);
    const artifact = await f.request("requests/goldreport/artifacts/" + row.files.artifacts[0].id);
    expect(await artifact.text()).toContain("Bar buy 58,900.00, sell 59,100.00.” [1] https://www.goldtraders.or.th/");
    expect(f.state.turns).toBe(1);
  } finally { await f.close(); }
}, 30000);

test("routine owner requests exceed the single-send target with no prompt, card or manual tool choice", async () => {
  const requests: string[] = [];
  const reader = publicReader(async url => {
    requests.push(url);
    const host = new URL(url).hostname;
    if (host === "www.goldtraders.or.th") return new Response(announcement());
    if (host === "www.ecb.europa.eu") return new Response(
      "<Cube time='2026-12-15'><Cube currency='USD' rate='1.1'/><Cube currency='THB' rate='37.4'/></Cube>");
    if (host === "api.open-meteo.com") return Response.json({
      utc_offset_seconds: 25200, current: { time: "2026-12-16T16:45", temperature_2m: 29, precipitation: 0 },
      daily: { time: ["2026-12-16", "2026-12-17"], temperature_2m_max: [32, 30], temperature_2m_min: [23, 22],
        precipitation_probability_max: [10, 20] },
    });
    const query = new URL(url).searchParams.get("q") || "Technology news";
    return new Response("<rss><item><title>" + query + "</title><link>https://example.org/news</link><description>Public evidence</description><pubDate>" + new Date(now).toUTCString() + "</pubDate></item></rss>");
  }, () => now);
  const f = await trialFixture(undefined, reader);
  try {
    const { revision } = await (await f.request("codex-account")).json();
    await f.request("codex-account", { action: "enableWorkspace", revision });
    const cases = [
      { text: "Translate: latest news today" },
      { text: "What is a prime number?" },
      { text: "Draft a polite thank-you note" },
      { text: "Offline only, explain the gold price" },
      { text: "ขอราคาทองวันนี้", source: "goldtraders.or.th" },
      { text: "USD THB exchange rate today", source: "ecb.europa.eu" },
      { text: "พรุ่งนี้เชียงใหม่ฝนตกไหม", source: "open-meteo.com" },
      { text: "Summarize the latest technology news", source: "example.org" },
      { text: "Latest TypeScript version", source: "example.org" },
      { text: "Search for bonsai care", source: "example.org" },
      { text: "Bitcoin price now", source: "example.org" },
      { text: "Create a markdown file with a packing list", file: "packing.md" },
    ];
    const completed = [];
    for (const [i, task] of cases.entries()) {
      const start = requests.length;
      f.state.calls = task.file ? [{ tool: "file_create", arguments: { name: task.file, text: "- Notebook" } }] : [];
      const row = await f.message(task.text, "routine" + i, choice);
      if (task.source) {
        expect(requests.length).toBeGreaterThan(start);
        expect(row.result?.text).toContain(task.source);
      } else expect(requests.length).toBe(start);
      if (task.file) expect(row.files?.artifacts[0]?.name).toBe(task.file);
      if (row.state === "done" && row.result && !row.needsYou && !row.question && !row.reply && row.slips.every((slip: { state: string }) => slip.state === "succeeded")) completed.push(i);
    }
    const snapshot = await (await f.request("conversations/conversation")).json();
    expect(snapshot.browserCards ?? []).toHaveLength(0);
    expect(snapshot.needsYouCards ?? []).toHaveLength(0);
    expect(completed.length / cases.length).toBeGreaterThan(0.9);
    expect(completed).toHaveLength(cases.length);
    const measurement = () => autonomyReport(f.service.conversation.store.db, f.service.vmStore.db, f.service.policy.control.maintenanceSource!(), 0, Number.MAX_SAFE_INTEGER);
    expect(measurement()).toEqual({ total: 12, automatic: 12, percent: 100 });
    await f.message("If ready, do some work", "conditional", choice);
    expect(measurement()).toEqual({ total: 13, automatic: 12, percent: 92.31 });
  } finally { await f.close(); }
}, 60000);

test("a broken gold page falls back to a dated quote and incomplete data never becomes evidence", async () => {
  const signal = new AbortController().signal;
  const urls: string[] = [];
  const mirror = { status: "success", response: { update_date: "16/12/2569", update_time: "15:45",
    price: { gold_bar: { buy: "58,900.00", sell: "59,100.00" }, gold: { sell: "59,900.00" } } } };
  const reader = publicReader(async url => {
    urls.push(url);
    return url.includes("goldtraders") ? new Response("<script>" + announcement() + "</script>") : Response.json(mirror);
  }, () => now);
  expect((await reader.lookup("Gold price today", signal))?.[0]).toMatchObject({
    quote: { day: "2026-12-16", time: "15:45", today: true }, url: "https://api.chnwt.dev/thai-gold-api/latest",
  });
  expect(urls).toHaveLength(2);
  mirror.response.price.gold_bar.sell = "1,000.00";
  expect(await reader.lookup("Gold price today", signal)).toEqual([]);
  expect(await reader.lookup("USD THB exchange rate today", signal)).toEqual([]);
  expect(await reader.lookup("Bangkok weather", signal)).toEqual([]);
  const before = urls.length;
  for (const message of ["Search for 2FA 123456", "Search for patient 555-111-1234", "Search for my account ID", "Search for internal notes"])
    expect(await reader.lookup(message, signal)).toBeNull();
  expect(urls.length).toBe(before);
});

test("a desktop input needs a fresh observation and a lost result cannot be retried or reported as done", async () => {
  for (const lost of [true, false]) {
    let inputs = 0;
    const tools = desktopTools({ async cancel() {}, async close() {}, tools: [{ access: "reversible_write", definition: {
      name: "computer_browser", description: "browser", inputSchema: {}, execution: "exclusive", effect: "mutating",
      async execute(value) {
        if ((value as { kind: string }).kind === "click") {
          inputs++;
          return lost ? { isError: true, content: JSON.stringify({ state: "denied", code: "computer_browser_timeout" }) }
            : { content: JSON.stringify({ state: "ok", generation: 2 }) };
        }
        return { content: JSON.stringify({ state: "observed", url: "https://example.org/", text: "page", elements: [] }) };
      },
    } }] }, "Open https://example.org/ and click More", false);
    tools.bind(() => {});
    const run = (kind: string, more = {}) => tools.tools[0]!.definition.execute({ kind, ...more },
      { workspace: { root: "/empty", launchCwd: "/empty", extraRoots: [] }, signal: new AbortController().signal });
    await run("navigate", { url: "https://example.org/" });
    expect(() => tools.finish("Done")).toThrow("desktop_incomplete");
    await run("click");
    expect((await run("click")).isError).toBe(true);
    expect(inputs).toBe(1);
    expect(tools.effectsKnown()).toBe(!lost);
    expect(() => tools.finish("Done")).toThrow(lost ? "reconciliation_required" : "desktop_incomplete");
    if (!lost) {
      await run("read");
      expect(tools.finish("More is open")).toMatchObject({ text: "More is open\n\nexample.org" });
    }
  }
});

test("native commands have no provider turn, shell, chosen path, or repeated input", async () => {
  const actions: unknown[] = [];
  const { f, offers, prompts } = await chatFixture(undefined, { tune(options) {
    const screen = () => ({ async unavailable() { return null; }, async capture() { return new Uint8Array(64); }, async send() {} });
    return { ...options, computers: { idleStopMs: 1800000, sweepMs: 0 },
      screen: { stream: async () => browserStream(), async native(_, task, check) { check(); actions.push(task); } },
      vm: { ...options.vm, managers: new Map([...options.vm.managers].map(([id, manager]) => [id, Object.assign(manager, { screen })])) },
      codexChat: { ...options.codexChat!, assistant: { reader: { lookup: async () => null }, fileResource: "computer", workspaceReady: () => true } } };
  } });
  try {
    const row = await f.chat("เปิดเครื่องคิดเลข", "calc");
    expect({ state: row.state, code: row.code, result: row.result }).toEqual({
      state: "completed", code: null, result: th["s16.native.open"].replace("{app}", th["s16.native.calculator"]) });
    const note = await f.chat('Open text editor and type "A quick note"', "draft");
    expect(note).toMatchObject({ state: "completed", toolCalls: 1 });
    expect(actions).toEqual([{ app: "calculator", action: "open" }, { app: "editor", action: "open", draft: "A quick note" }]);
    expect(JSON.stringify(f.service.conversation.store.evidence(note.receipt.requestId))).not.toContain("A quick note");
    const home = await f.chat("เปิดเว็บ example.org", "homepage");
    expect(home).toMatchObject({ state: "completed", toolCalls: 2, result: expect.stringContaining("example.org") });
    expect(JSON.stringify(f.service.conversation.store.evidence(home.receipt.requestId))).not.toContain("Workspace notes");
    expect(offers).toEqual([]);
    expect(prompts).toEqual([]);
    expect(f.liveVm).toBe(0);
  } finally { await f.close(); }
});

test("window commands accept only an exact owner instruction and hold an uncertain application launch", async () => {
  for (const text of ["If ready open calculator", "Do not open calculator", "> Open calculator", '"Open calculator"',
    "Open text editor /etc/passwd", "Open files and delete", "Open terminal", 'Open notepad and type "password secret"'])
    expect(desktopTask(text)).toBeNull();
  expect(desktopTask("ขยายหน้าต่างโปรแกรมจดบันทึก")?.native).toEqual({ action: "maximize", app: "editor" });
  expect(desktopTask("เปิดตัวจัดการไฟล์")?.native).toEqual({ action: "open", app: "files" });
  let calls = 0;
  const port: ConversationTools = { async cancel() {}, async close() {}, tools: [], async native() { calls++; throw Error("lost"); } };
  const tools = desktopTools(port, "Open calculator", false);
  tools.bind(() => {});
  const act = (value: object) => tools.tools[0]!.definition.execute(value,
    { workspace: { root: "/empty", launchCwd: "/empty", extraRoots: [] }, signal: new AbortController().signal });
  await expect(act({ app: "editor" })).rejects.toThrow();
  expect(calls).toBe(0);
  await expect(act({})).rejects.toThrow();
  expect(tools.effectsKnown()).toBe(false);
  await expect(act({})).rejects.toThrow();
  expect(calls).toBe(1);
  expect(() => tools.finish("success")).toThrow();
  expect(() => desktopTools(port, "Open calculator", true)).toThrow();
});

test("full browser observations reach the caller but only compact receipts enter the journal", () => {
  const browser = desktopTools({ tools: [{ access: "reversible_write", definition: {
    name:"computer_browser", description:"browser", inputSchema:{}, execution:"exclusive", effect:"mutating",
    async execute() { throw Error("unexpected"); },
  } }], async cancel() {}, async close() {} }, "Read the current tab", false);
  const project = browser.tools[0]!.evidenceContent!;
  const content = JSON.stringify({state:"observed",generation:3,text:"private".repeat(1900),elements:[{name:"private"}]});
  const record = project(content);
  expect(record).not.toContain("private");
  expect(JSON.parse(record)).toMatchObject({state:"observed",generation:3,controls:1,bytes:Buffer.byteLength(content)});
  expect(Buffer.byteLength(record)*16).toBeLessThan(32768);
  expect(() => desktopTools({tools:[],async close(){},async cancel(){}},"Open text editor and type \"1 2 3 4 5 6\"",false,
    {mode:"app",url:null})).toThrow("credential_content_refused");
});

test("compact browser observations retain a long table and bind inputs only to the current targets", async () => {
  const sent: string[] = [];
  const origin = "https://example.org/";
  let generation = 0, url = origin;
  const id = (g: number, i: number) => "el_" + (g * 1000 + i).toString(16).padStart(32, "0");
  const text = "a".repeat(5000) + "important row" + "\n\"📦".repeat(900);
  const port: ConversationTools = { async cancel() {}, async close() {}, tools: [{ access: "reversible_write", definition: {
    name: "computer_browser", description: "browser", inputSchema: {}, execution: "exclusive", effect: "mutating",
    async execute(value) {
      const args = value as { target: string; kind: string; generation: number };
      if (args.kind === "click") {
        expect(args.generation).toBe(generation);
        sent.push(args.target);
        return { content: JSON.stringify({ state: "ok", generation: ++generation }) };
      }
      generation++;
      return { content: JSON.stringify({ state: "observed", url, generation,
        text: args.kind === "find" ? "important row" : text,
        elements: Array.from({ length: 100 }, (_, i) => ({ id: id(generation, i), tag: "a", name: "Report " + i, type: "" })) }) };
    },
  } }] };
  const tools = desktopTools(port, "Open https://example.org/ and click the report", false, { mode: "operate", url: origin });
  tools.bind(() => {});
  const run = (kind: string, more = {}) => tools.tools[0]!.definition.execute({ kind, generation, ...more },
    { workspace: { root: "/empty", launchCwd: "/empty", extraRoots: [] }, signal: new AbortController().signal });
  const first = await run("navigate", { url: origin });
  expect(Buffer.byteLength(first.content)).toBeLessThanOrEqual(15000);
  const page = JSON.parse(first.content);
  expect(page.truncated).toBe(true);
  expect(page.text).toContain("important row");
  expect(page.text.isWellFormed()).toBe(true);
  expect(page.elements).toHaveLength(100);
  const previous = page.elements[99].id;
  expect(previous).toHaveLength(22);
  const current = JSON.parse((await run("read")).content).elements[99].id;
  expect((await run("click", { target: previous })).isError).toBe(true);
  expect((await run("click", { target: id(2, 99) })).isError).toBe(true);
  await run("click", { target: current });
  expect(sent).toEqual([id(2, 99)]);
  expect((await run("find", { text: "important" })).isError).toBe(true);
  await run("read");
  const found = JSON.parse((await run("find", { text: "important" })).content);
  expect((await run("click", { target: found.elements[99].id })).isError).toBe(true);
  expect(tools.finish("done").partial).toBe(true);
  url = "https://example.net/info";
  const next = JSON.parse((await run("read")).content);
  expect(next.elements).toEqual([]);
  expect(next.text).toEqual(text);
  expect(sent).toHaveLength(1);
  expect(tools.finish("Observed the target").partial).toBe(false);
});

test("a requested citation must match the observed public path and cannot come from the model", async () => {
  const url = "https://example.org/help/pages";
  for (const [actual, text, cite] of [
    [url, "Include the source link.", true],
    [url, "\u0e2d\u0e49\u0e32\u0e07\u0e25\u0e34\u0e07\u0e01\u0e4c\u0e2b\u0e19\u0e49\u0e32\u0e40\u0e27\u0e47\u0e1a\u0e14\u0e49\u0e27\u0e22", true],
    [url, "No links.", false],
    [url + "?key=private", "Include the source link.", false],
    ["https://example.org/other", "Include the source link.", false],
  ] as const) {
    const tools = desktopTools({ initialBrowserGeneration: 1, async cancel() {}, async close() {},
      tools: [{ access: "reversible_write", definition: {
        name: "computer_browser", description: "browser", inputSchema: {}, execution: "exclusive", effect: "mutating",
        async execute() { return {content: JSON.stringify({state:"observed",generation:2,url:actual,
          text:"Documentation", title:"Demo", h1:"", elements:[]})}; },
      } }] }, "Check " + url + " for its heading. " + text, false, {mode:"browse", url});
    tools.bind(() => {});
    const reply = await tools.tools[0]!.definition.execute({kind:"navigate",url},
      {workspace:{root:"/empty",launchCwd:"/empty",extraRoots:[]},signal:new AbortController().signal});
    expect(JSON.parse(reply.content).title).toBe(actual === url ? "Demo" : undefined);
    const answer = tools.finish("Heading [Demo](https://evil.org/bad)");
    expect(answer.text.includes(url)).toBe(cite);
    expect(answer.text).not.toMatch(/evil|private/);
    if (actual !== url) expect(answer.partial).toBe(true);
  }
});

test("revisiting an earlier table order permits a distinct column but never a replay on fresh IDs", async () => {
  let generation = 27;
  const clicked: string[] = [], url = "https://example.org/reports";
  const tools = desktopTools({ initialBrowserGeneration: generation, async cancel() {}, async close() {},
    tools: [{ access: "reversible_write", definition: {
      name: "computer_browser", description: "browser", inputSchema: {}, execution: "exclusive", effect: "mutating",
      async execute(value) {
        const op = value as { kind: string; target: string; generation: number };
        expect(op.generation).toBe(generation);
        generation++;
        if (op.kind === "click") {
          clicked.push(op.target.endsWith("0") ? "Sales" : "Company");
          return { content: JSON.stringify({ state: "ok", generation }) };
        }
        const direction = clicked.length === 1 ? "ascending" : "descending";
        return { content: JSON.stringify({ state: "observed", generation, url, text: direction,
          sorting: [{ column: "Sales", direction }], elements: ["Sales", "Company"].map((name, i) => ({
            tag: "button", name, id: "el_" + String(generation * 10 + i).padStart(32, "0"),
          })) }) };
      },
    } }] }, "Open the reports and sort by sales then company", false, {mode: "operate", url});
  tools.bind(() => {});
  const call = (args: object) => tools.tools[0]!.definition.execute(args,
    { workspace: { root: "/empty", launchCwd: "/empty", extraRoots: [] }, signal: new AbortController().signal });
  expect((await call({kind: "navigate", url: "https://example.org/other"})).isError).toBe(true);
  let page = JSON.parse((await call({kind: "navigate", url})).content);
  const click = (i: number) => call({kind: "click", generation, target: page.elements[i].id});
  for (let i = 0; i < 2; i++) {
    expect((await click(0)).isError).toBeFalsy();
    page = JSON.parse((await call({kind: "read", generation})).content);
  }
  expect((await click(0)).isError).toBe(true);
  expect((await click(1)).isError).toBeFalsy();
  page = JSON.parse((await call({kind: "read", generation})).content);
  expect((await click(0)).isError).toBe(true);
  expect(clicked).toEqual(["Sales", "Sales", "Company"]);
  expect(tools.finish("done").partial).toBe(true);
});

test("editor activation follows the launched document through startup and placement without repeating input", () => {
  const script = String.raw`
import contextlib, io, json, subprocess, sys, types
from unittest.mock import patch
program=sys.stdin.read()
note='Note-ab12cd34.txt'
for scenario,expected in [('remapped','ready'),('other','draft_unfocused'),('missing','unknown'),('exited','unknown'),
                          ('slow','ready'),('lost_activation','ready'),('never_visible','unknown')]:
    child=types.SimpleNamespace(pid=21,poll=lambda:0 if scenario=='exited' else None)
    activations=[]
    snapshots=0
    def run(args,**kw):
        global snapshots
        if args==('wmctrl','-lp'):
            snapshots+=1
            if scenario=='never_visible' or (scenario=='slow' and snapshots<=2):
                raise subprocess.TimeoutExpired(args,kw['timeout'])
            rows=['0x1 0 10 vm ~/'+note+' - Mousepad','0x2 0 21 vm ~/'+note+'.bak - Mousepad']
            if snapshots==2:rows.append('0x3 0 21 vm Loading')
            if snapshots>=3 and scenario!='missing':
                rows.append(('0x4' if snapshots==3 else '0x5')+' 0 21 vm ~/'+note+' - Mousepad')
            value='\n'.join(rows)
        elif args[:2]==('wmctrl','-ia'):
            activations.append(args[2])
            if scenario=='lost_activation':raise subprocess.TimeoutExpired(args,kw['timeout'])
            value=''
        elif args==('xdotool','getactivewindow'):value='1' if scenario=='other' else '4' if scenario=='slow' else '5'
        else:raise AssertionError(args)
        return types.SimpleNamespace(stdout=value.encode())
    stream=io.StringIO()
    stream.name='/var/lib/jit-desktop/'+note
    result=io.StringIO()
    with patch('os.chdir'),patch('os.access',return_value=True),patch('os.readlink',return_value='/usr/bin/mousepad'),patch('time.sleep'),patch('tempfile.NamedTemporaryFile',return_value=stream),patch('subprocess.Popen',return_value=child) as launch,patch('subprocess.run',side_effect=run),patch('sys.stdin',io.StringIO(json.dumps(dict(app='editor',action='open',draft='Sample')))),contextlib.redirect_stdout(result):
        exec(program,{})
    assert result.getvalue().strip()==expected,(scenario,result.getvalue())
    assert launch.call_count==1
    assert activations==([] if expected=='unknown' or scenario=='slow' else ['0x4']),(scenario,activations)
`;
  const result = spawnSync("python3", ["-I", "-c", script], { input: nativeAppProgram, encoding: "utf8" });
  expect({ status: result.status, error: result.stderr }).toEqual({ status: 0, error: "" });
});

test("a verified draft with unconfirmed focus reports a partial result and is never opened twice", async () => {
  let launches=0;
  const {f,offers} = await chatFixture(undefined,{tune(options) {
    const screen=()=>({async unavailable(){return null;},async capture(){return new Uint8Array(64);},async send(){}});
    return {...options, computers:{idleStopMs:1800000,sweepMs:0},
      screen:{stream:async()=>browserStream(),async native(_,task,check) {
        check();
        expect(task.draft).toBe("Focus probe");
        launches++;
        return "draft_unfocused" as const;
      }},
      vm:{...options.vm,managers:new Map([...options.vm.managers].map(([id,manager])=>[id,Object.assign(manager,{screen})]))},
      codexChat:{...options.codexChat!,assistant:{reader:{lookup:async()=>null},fileResource:"computer",workspaceReady:()=>true}}};
  }});
  try {
    const note=await f.chat('Open text editor and type "Focus probe"',"focuspartial");
    expect(note).toMatchObject({state:"completed",code:"partial_result",toolCalls:1});
    expect(note.result).toContain("keyboard focus");
    const evidence=JSON.stringify(f.service.conversation.store.evidence(note.receipt.requestId));
    expect(evidence).toContain("draftOpened");
    expect(evidence).not.toContain("Focus probe");
    expect(offers).toHaveLength(0);
    expect(launches).toBe(1);
  } finally {await f.close();}
});
