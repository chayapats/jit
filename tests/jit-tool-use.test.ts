import { describe, expect, test } from "bun:test";
import { argumentProblem } from "../src/s15/conversation/arguments";
import { compactReads } from "../src/s16/assistant/extensions";
import { pageText, publicTools, readPublicPage } from "../src/s16/assistant/public-tools";
import { searchScope } from "../src/s16/assistant/query";
import { fitReply } from "../src/s16/harness/chat";
import type { PublicSource } from "../src/s16/assistant/web";
import type { BrowserEgress } from "../src/s15/browser/egress";
import { BrowserError } from "../src/s15/browser/validation";
import { chatFixture } from "./fixtures/h16-chat";
import { trialFixture } from "./fixtures/h16-owner-trial";

/** What a model sees when a tool call goes wrong, and what it can still do in the same turn. */
const signal = new AbortController().signal;
const context = { signal, workspace: { root: "/empty", launchCwd: "/empty", extraRoots: [] } };
const choice = { model: "gpt-6.2-sol", effort: "low" };
const source = (url: string): PublicSource => ({ url, title: "Post", excerpt: "News", published: null });

test("a wrong argument names the field and what fits, and never repeats a value", () => {
  const schema = { type: "object", additionalProperties: false, required: ["source"], properties: {
    source: { type: "integer", minimum: 1 }, focus: { type: "string", enum: ["local", "recent"] },
    to: { oneOf: [{ type: "string" }, { type: "object", additionalProperties: false, required: ["kind"], properties: { kind: { const: "harness" } } }] },
    rows: { type: "array", maxItems: 2, items: { type: "object", required: ["id"], properties: { id: { type: "string" } } } } } };
  expect(argumentProblem(schema, { source: 1, focus: "local", to: { kind: "harness" }, rows: [{ id: "a", extra: true }] })).toBeNull();
  for (const [value, message] of [
    [{ source: 1, url: "https://secret.example" }, 'Unknown argument "url". Accepted arguments: source, focus, to, rows.'],
    [{}, 'Missing argument "source" (integer, at least 1).'], [{ source: "1" }, 'Argument "source" must be integer, at least 1.'],
    [{ source: 1, focus: "secret-focus" }, 'Argument "focus" must be one of: local, recent.'],
    [{ source: 1, rows: [{ id: 5 }] }, 'Argument "rows[0].id" must be string.'], [{ source: 1, rows: [{}, {}, {}] }, "at most 2 items"],
    [{ source: 1, to: { kind: "harness", args: ["--model"] } }, 'Unknown argument "to.args"'], [null, "must be a JSON object"],
  ] as const) {
    expect(argumentProblem(schema, value)).toContain(message);
    expect(argumentProblem(schema, value)).not.toContain("secret");
  }
});

describe("which words may leave Jit", () => {
  const none = { memory: null, history: [] };
  test("ordinary questions may search, whatever their shape", () => {
    for (const message of ["ช่วยหาร้านกาแฟเงียบๆ แถวสยาม\nงบไม่เกิน 200 บาท", "What is the best email client for Linux?", "x".repeat(20) + " compare: A, B; C (2026)? ".repeat(9),
      "Tell me which visa my friend needs for Japan"]) expect(searchScope(message)).not.toBeNull();
    for (const message of ["Hello again", "Translate this to Thai: good morning", "Do not browse. Tell me a story.", "Read the active tab", "Search for my private patient address", "> forwarded text only"])
      expect(searchScope(message)).toBeNull();
  });
  test("a private sentence, memory and private history give no words, and a public one still does", () => {
    const scope = searchScope("My patient Somsri Jaidee has fever. What is the usual adult dose of paracetamol?")!;
    expect(scope.check("paracetamol adult dose", none)).toBeNull();
    expect(scope.check("Somsri paracetamol", none)).toContain("somsri");
    const memory = JSON.stringify({ authority: "none", claims: [{ text: "Owner lives in Chiang Mai and holds AAPL. Likes short answers about oil prices." }, { text: "ลูกชายชื่อ ธนกฤต อายุ 9 ขวบ" }] });
    const history = [{ role: "owner", text: "ราคาน้ำมันวันนี้" }, { role: "assistant", text: "Shell V-Power 45.10 [1]" },
      { role: "owner", text: "จำไว้ว่ารหัสประตูบ้านผมคือ 4481" }, { role: "assistant", text: "จำแล้ว Baan-Suan 4481" }];
    const plain = searchScope("แล้ววันหยุดยาวเที่ยวไหนดี")!, known = { memory, history };
    for (const query of ["Chiang Mai cafe", "AAPL news", "aapl news", "oil prices Thailand", "โรงเรียน ธนกฤต", "4481", "Baan-Suan"]) expect(plain.check(query, known)).toContain("private context");
    for (const query of ["ที่เที่ยววันหยุดยาว 2569", "ราคาน้ำมัน Shell", "Thailand long weekend 2026-12-31"]) expect(plain.check(query, known)).toBeNull();
    for (const text of ["จำไว้ว่ารหัสประตูบ้านผมคือ 4481", "ที่อยู่ใหม่ของฉันคือซอยลาซาล"]) expect(searchScope(text)?.subject ?? null).toBeNull();
    expect(searchScope("ที่อยู่ร้านตัดผมแถวสยาม\nขอแบบเปิดวันอาทิตย์: ราคาไม่แพง")).not.toBeNull();
    // The same word is public once the owner types it in this message.
    expect(searchScope("What is new at AAPL this week?")!.check("AAPL news", known)).toBeNull();
    for (const query of ["sk-abc123 leak", "a@b.example", "https://evil.example/?q=1", "call 0812345678", "081-234-5678"]) expect(plain.check(query, none)).not.toBeNull();
  });
});

describe("exact private words", () => {
  const claims = (...texts: string[]) => JSON.stringify({ authority: "none", claims: texts.map(text => ({ text })) });
  const plain = searchScope("Which hiking boots are good for wet weather?")!;
  test("a lowercase word from memory is refused, and general search words are not", () => {
    const memory = claims("met somchai and his dog biscuit", "the owner likes the latest reviews and good prices", "ออกกำลังกายกับพี่แดงทุกเช้า");
    for (const query of ["somchai hiking", "biscuit boots", "SOMCHAI", "ออกกำลังกาย กลางแจ้ง"]) expect(plain.check(query, { memory, history: [] })).toContain("private context");
    expect(plain.check("best hiking boots reviews price 2026", { memory, history: [] })).toBeNull();
  });
  test("an earlier exchange that mixes a public topic with private details lends only its public words", () => {
    const history = [{ role: "owner", text: "Latest META stock news. My broker is somchai at bluelake." }, { role: "assistant", text: "somchai holds 40 shares at bluelake. META rose." }];
    for (const query of ["somchai", "bluelake broker", "META shares"]) expect(plain.check(query, { memory: null, history })).toContain("private context");
    expect(plain.check("META stock news", { memory: null, history })).toBeNull();
    // One private sentence with a public topic in it gives the topic that Jit chose, and nothing else.
    const single = [{ role: "owner", text: "Latest META stock news for my private account at bluelake" }, { role: "assistant", text: "bluelake shows a loss" }];
    expect(plain.check("bluelake loss", { memory: null, history: single })).toContain("bluelake");
    expect(plain.check("META stock news", { memory: null, history: single })).toBeNull();
  });
  test("a follow-up can use the words of an earlier public question, and work on a private text lends none", () => {
    const search = [{ role: "owner", text: "Find quiet cafes around Siam\nBudget 200 baht: open late" }, { role: "assistant", text: "Paper Lane is quiet [1]" }];
    expect(plain.check("quiet cafes Siam late night", { memory: null, history: search })).toBeNull();
    const draft = [{ role: "owner", text: "Rewrite: dear somchai, the bluelake deal is off" }, { role: "assistant", text: "Dear Somchai, we end the bluelake deal." }];
    for (const query of ["somchai", "bluelake deal"]) expect(plain.check(query, { memory: null, history: draft })).toContain("private context");
  });
});

function reads(message: string, page: Parameters<typeof publicTools>[1] = async () => "Headline: current news", found: PublicSource[] = [source("https://example.org/a")]) {
  const port = publicTools(message, page)!, sent: string[] = [];
  port.bind([], async words => { sent.push(words); return found; }, () => {}, signal, { remainingMs: () => 90000, searchMs: 6500 },
    { memory: JSON.stringify({ claims: [{ text: "Owner works at Acme" }] }), history: [] });
  const tool = (name: string) => port.tools.find(t => t.definition.name === name)!;
  return { port, sent, tool, call: (name: string, args: object) => tool(name).definition.execute(args, context) };
}

test("the model writes its own query, learns why one was refused, and the owner's record shows the words that left", async () => {
  const { sent, call, tool, port } = reads("ช่วยหาร้านกาแฟเงียบๆ แถวสยาม\nงบไม่เกิน 200 บาท");
  expect(tool("jit_search").definition.inputSchema).toMatchObject({ required: ["query", "focus"] });
  expect(await call("jit_search", { query: "Acme coffee", focus: "local" })).toMatchObject({ isError: true, content: expect.stringContaining("query_private: These words come from private context: acme.") });
  expect(tool("jit_search").evidenceContent!("")).toBe("Public read: jit_search (query_private)");
  expect(port.unanswered()).toBe(true);
  expect((await call("jit_search", { query: "quiet cafe Siam", focus: "local" })).content).toContain('"source":1');
  expect(tool("jit_search").evidenceContent!("")).toBe("Public search: quiet cafe Siam");
  expect(port.unanswered()).toBe(false);
  expect((await call("jit_search", { query: "quiet cafe Siam", focus: "local" })).content).toContain("search_repeated");
  await call("jit_search", { query: "ร้านกาแฟ สยาม เงียบ", focus: "local" });
  await call("jit_search", { query: "quiet cafe Siam", focus: "recent" });
  expect((await call("jit_search", { query: "study cafe Bangkok", focus: "local" })).content).toContain("search_limit");
  expect(sent).toEqual(["quiet cafe Siam", "ร้านกาแฟ สยาม เงียบ", "quiet cafe Siam"]);
  // A short public question can still go as it is.
  const short = reads("Latest Bun release");
  expect(short.tool("jit_search").definition.inputSchema).toMatchObject({ required: ["focus"] });
  await short.call("jit_search", { focus: "primary" });
  expect(short.sent).toEqual(["Latest Bun release"]);
});

test("a search that returned nothing still records the words that left, and one that never ran does not", async () => {
  const { call, tool, sent } = reads("Latest Bun release", undefined, []);
  expect((await call("jit_search", { query: "bun runtime changelog", focus: "primary" })).content).toStartWith("search_empty:");
  expect(tool("jit_search").evidenceContent!("")).toBe("Public search: bun runtime changelog (search_empty)");
  await call("jit_search", { query: "Acme bun", focus: "primary" });
  expect(tool("jit_search").evidenceContent!("")).toBe("Public read: jit_search (query_private)");
  expect(sent).toEqual(["bun runtime changelog"]);
});

test("a link that did not open never becomes a source", async () => {
  const link = "https://example.com/article", port = publicTools(`Summarize ${link} for me`, async () => { throw Error("lost"); })!, sources: PublicSource[] = [];
  port.bind(sources, async () => [], () => {}, signal, { remainingMs: () => 90000, searchMs: 6500 });
  const open = () => port.tools.find(t => t.definition.name === "jit_open")!.definition.execute({ url: link, offset: 0 }, context);
  expect((await open()).content).toStartWith("page_failed:");
  expect((await open()).content).toStartWith("page_failed:");
  expect((await open()).content).toStartWith("page_retired:");
  expect(sources).toEqual([]);
  expect(port.unanswered()).toBe(true);
});

test("a result without room is replaced by a notice that fits", () => {
  expect(fitReply("short", 10)).toBe("short");
  for (const room of [40, 511, 512, 9000]) {
    const text = fitReply("ก".repeat(9000), room);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(room);
    expect(text).toContain("Answer now.");
  }
});

test("only a link that the owner typed opens by address, and phrases report every match", async () => {
  const opened: string[] = [];
  const text = "Intro. " + "word ".repeat(400) + "The fee is 120 baht. " + "word ".repeat(400) + "The fee was 90 baht.";
  const { call, tool } = reads("สรุป https://example.com/article?id=1 ให้หน่อย", async url => { opened.push(url); return text; });
  expect(tool("jit_open").definition.inputSchema).toMatchObject({ required: ["offset"], properties: { url: { enum: ["https://example.com/article?id=1"] } } });
  expect((await call("jit_open", { url: "https://example.com/other", offset: 0 })).content).toContain("link_unknown");
  expect(JSON.parse((await call("jit_open", { url: "https://example.com/article?id=1", offset: 0 })).content)).toMatchObject({ source: 1, length: text.length });
  const found = JSON.parse((await call("jit_find_in_page", { source: 1, phrase: "the fee" })).content);
  expect(found).toMatchObject({ source: 1, matches: 2 });
  expect(found.text).toContain("120 baht");
  expect(found.text).toContain("90 baht");
  expect((await call("jit_find_in_page", { source: 1, phrase: "refund" })).content).toContain("phrase_missing");
  expect((await call("jit_open", { source: 4, offset: 0 })).content).toContain("source_unknown");
  expect(opened).toEqual(["https://example.com/article?id=1"]);
});

/** Scripted sites behind the pinned egress. Each route must be opened for exactly the URL that is then fetched. */
function sites(pages: Record<string, () => Response>, closed: string[] = []) {
  const routed: string[] = [];
  const egress = (): BrowserEgress => ({ close() { closed.push("closed"); }, async route(url) {
    routed.push(url);
    if (!pages[url]) throw new BrowserError("website_address_not_public");
    return { destination: { host: "", port: 443, address: "" }, close() {}, async fetch(target, init) {
      expect(target).toBe(url);
      expect(init).toMatchObject({ redirect: "manual", credentials: "omit" });
      return pages[url]!();
    } };
  } });
  return { routed, closed, read: (url: string) => readPublicPage(url, signal, () => {}, egress) };
}
const html = (body: string, status = 200, headers: Record<string, string> = {}) => () => new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", ...headers } });

test("a page read follows checked redirects, keeps the start of a large page and names every failure", async () => {
  const moved = (location: string) => html("", 301, { location });
  const web = sites({
    "https://example.org/": moved("https://www.example.org/home"), "https://www.example.org/home": html("<p>Welcome</p>"),
    "https://example.org/inside": moved("https://intranet.example/x"), "https://example.org/plain": moved("http://example.org/x"), "https://example.org/loop": moved("/loop"),
    "https://example.org/large": html("<p>Start of the article.</p>" + "<p>filler</p>".repeat(400_000)), "https://example.org/login": html("no", 403),
    "https://example.org/gone": html("no", 404), "https://example.org/pdf": html("%PDF", 200, { "content-type": "application/pdf" }), "https://example.org/app": html("<script>run()</script>"),
  });
  expect(await web.read("https://example.org/")).toBe("Welcome");
  expect(web.routed).toEqual(["https://example.org/", "https://www.example.org/home"]);
  expect(await web.read("https://example.org/large")).toStartWith("Start of the article.");
  for (const [path, reason] of [["inside", "page_moved"], ["plain", "page_moved"], ["loop", "page_moved"], ["login", "page_blocked"], ["gone", "page_missing"], ["pdf", "page_type"], ["app", "page_empty"]] as const)
    await expect(web.read("https://example.org/" + path)).rejects.toThrow(reason);
  expect(web.routed).not.toContain("http://example.org/x");
  expect(web.closed).toHaveLength(9);
  // A refusal that cannot change is not tried again. The model still gets the reason each time.
  const { call } = reads("Latest news", web.read, [source("https://example.org/login")]);
  await call("jit_search", { focus: "recent" });
  const before = web.routed.length;
  expect((await call("jit_open", { source: 1, offset: 0 })).content).toStartWith("page_blocked: The site refuses automated reads.");
  expect((await call("jit_open", { source: 1, offset: 0 })).content).toStartWith("page_retired:");
  expect(web.routed).toHaveLength(before + 1);
});

test("page text leaves menus and markup out when an article remains", () => {
  const article = "The council approved the plan. ".repeat(20);
  expect(pageText(`<nav>Home Sport</nav><!-- note --><main>${article}Tom &amp; Ann&#39;s &lt;b&gt;</main><footer>Terms</footer>`)).toBe(article + "Tom & Ann's <b>");
  expect(pageText("<nav>Only a menu</nav>")).toBe("Only a menu");
});

test("a long catalog can be searched by words, and a wrong name or argument is explained", async () => {
  const tool = (name: string, description: string) => ({ access: "read" as const, definition: { name, description, inputSchema: { type: "object", required: ["day"], additionalProperties: false, properties: { day: { type: "string" } } },
    effect: "read-only" as const, execution: "exclusive" as const, execute: async () => ({ content: "observed " + name }) } });
  const [catalog, read] = compactReads([...Array.from({ length: 30 }, (_, i) => tool("tracker_get_" + i, "Look up a record")), tool("calendar_list_events", "List events of one day")], () => {});
  const ask = async (args: object) => JSON.parse((await catalog!.definition.execute(args, context)).content);
  expect((await ask({ offset: 0 })).page).toHaveLength(16);
  expect((await ask({ offset: 0, query: "list events" })).page.map((row: { name: string }) => row.name)).toEqual(["calendar_list_events"]);
  const call = (args: object) => read!.definition.execute(args, context);
  expect(await call({ name: "calendar_events", arguments: { day: "2026-12-23" } })).toMatchObject({ isError: true, content: expect.stringContaining("Similar names: calendar_list_events.") });
  expect(await call({ name: "calendar_list_events", arguments: { date: "2026-12-23" } })).toMatchObject({ isError: true, content: expect.stringContaining('Unknown argument "date". Accepted arguments: day.') });
  expect(await call({ name: "calendar_list_events", arguments: { day: "2026-12-23" } })).toEqual({ content: "observed calendar_list_events" });
});

/** The real owner route with a scripted provider. */
async function chat(reader: Parameters<typeof trialFixture>[1], run: (f: Awaited<ReturnType<typeof trialFixture>>) => Promise<void>) {
  const f = await trialFixture(undefined, reader);
  try {
    const { revision } = await (await f.request("codex-account")).json();
    await f.request("codex-account", { action: "enableWorkspace", revision });
    await run(f);
  } finally { await f.close(); }
}

test("a long question with several lines gets the web tools, and one wrong call does not end the answer", async () => {
  await chat({ lookup: async () => null }, async f => {
    f.state.answer = "Two quiet places fit [1].";
    f.state.calls = [{ tool: "jit_search", arguments: { words: "quiet cafe" } }, { tool: "jit_search", arguments: { query: "quiet cafe Siam", focus: "local" } }];
    const row = await f.message("ช่วยหาร้านกาแฟเงียบๆ แถวสยาม\nงบไม่เกิน 200 บาท\nขอสองร้านพอ", "cafe", choice);
    expect(f.state.offers.find(list => list.length)).toEqual(expect.arrayContaining(["jit_search", "jit_open", "jit_find_in_page"]));
    expect(f.state.successes).toEqual([false, true]);
    expect(f.state.publicQueries.map(q => JSON.parse(q).subject)).toEqual(["quiet cafe Siam"]);
    expect(row.state).toBe("done");
    expect(row.evidence.map((e: { content: string }) => e.content)).toEqual([expect.stringContaining('Unknown argument "words"'), "Public search: quiet cafe Siam"]);
  });
}, 20000);

test("a cited figure that no source shows keeps the answer with a warning, while a live price stays withheld", async () => {
  await chat({ lookup: async () => null }, async f => {
    f.state.calls = [{ tool: "jit_search", arguments: { query: "bonsai watering", focus: "primary" } }];
    f.state.answer = "Water it every 3 days [1].\nMost owners need 2 pots.";
    const care = await f.message("How often should somebody water a bonsai tree?\nIt stands inside.", "care", choice);
    expect(care.state).toBe("partial");
    expect(care.result?.text).toContain("could not verify these figures");
    expect(care.result?.text).toContain("every 3 days");
    f.state.answer = "Two pots help. Most owners use 2 of them.\nMore is on the page [1].";
    expect((await f.message("Which pots suit a bonsai tree?\nIt stands inside.", "pots", choice)).state).toBe("done");
    f.state.calls = [{ tool: "jit_search", arguments: { focus: "local" } }];
    f.state.answer = "Diesel is 31.94 baht [1].";
    expect((await f.message("ราคาน้ำมันวันนี้", "fuel", choice)).result).toBeNull();
  });
}, 20000);

test("a search that finds no free slot or breaks off falls back to Jit's own index", async () => {
  const asked: string[] = [];
  await chat({ async lookup(message, _signal, exact) { if (!exact) return null; asked.push(message); return [source("https://example.org/index")]; } }, async f => {
    f.state.webEvents = "absent";
    f.state.answer = "It is on the index page [1].";
    f.state.calls = [{ tool: "jit_search", arguments: { query: "bonsai soil mix", focus: "primary" } }];
    const row = await f.message("Which soil mix suits a bonsai tree?\nIt stands inside.", "soil", choice);
    expect(asked).toEqual(["bonsai soil mix"]);
    expect(row.state).toBe("done");
    expect(row.result?.text).toContain("https://example.org/index");
  });
}, 20000);

/** An enrolled working computer in memory. */
async function workspace(tools = 8) {
  return chatFixture(undefined, { tune(options) {
    const parent = { turns: 1, activeMs: 20000, inputBytes: 65536, outputBytes: 16384, tools };
    return { ...options, codexChat: { ...options.codexChat!, assistant: { reader: { lookup: async () => null }, fileResource: "computer", workspaceReady: () => true }, delegation: { parent, child: parent } } };
  } });
}

test("the call limit is answered once per call, keeps the work and marks the result as partial", async () => {
  const { f, script, replies } = await workspace(3);
  try {
    script.calls = Array.from({ length: 5 }, (_, i) => ({ tool: "bash", arguments: { command: "echo " + i } }));
    const row = await f.chat("Run five shell commands in the VM", "limit");
    expect(f.vmCalls.filter(call => call === "spawn")).toHaveLength(3);
    expect(replies.map(reply => reply.success)).toEqual([true, true, true, false, false]);
    expect(replies.at(-1)!.contentItems[0]!.text).toContain("Tool limit reached. No tool was run.");
    expect(row).toMatchObject({ state: "completed", code: "partial_result", result: expect.stringContaining("I reached the limit of tool calls") });
    // A model that never stops still ends, and nothing more runs.
    script.calls = Array.from({ length: 20 }, (_, i) => ({ tool: "bash", arguments: { command: "echo again " + i } }));
    expect(await f.chat("Run twenty shell commands in the VM", "loop")).toMatchObject({ state: "held", code: "harness_budget_exhausted", result: null });
    expect(f.vmCalls.filter(call => call === "spawn")).toHaveLength(6);
  } finally { await f.close(); }
}, 20000);

test("a request that names the working computer first gets the same tools", async () => {
  const { f, script, offers } = await workspace();
  try {
    for (const [id, text] of [["en", "In the working VM, run a shell command that prints composed"], ["th", "ใน VM ช่วยรันคำสั่งที่พิมพ์คำว่า composed"]] as const) {
      script.calls = [{ tool: "bash", arguments: { command: "printf composed" } }];
      expect(await f.chat(text, id)).toMatchObject({ state: "completed", code: null, toolCalls: 1 });
      expect(offers.at(-1)?.toSorted()).toEqual(["bash", "edit", "find", "grep", "ls", "read", "write"]);
    }
    script.calls = [];
    await f.chat("In the VM, list the files", "list");
    expect(offers.at(-1)?.toSorted()).toEqual(["find", "grep", "ls", "read"]);
  } finally { await f.close(); }
}, 20000);
