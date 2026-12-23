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

const claims = (...texts: string[]) => JSON.stringify({ authority: "none", claims: texts.map(text => ({ text })) });
const talk = (...texts: string[]) => texts.map((text, i) => ({ role: i % 2 ? "assistant" : "owner", text }));
type Known = { memory?: string; history?: ReturnType<typeof talk> };
/** Null when the query may leave. */
const refusal = (message: string, query: string, { memory = undefined, history = [] }: Known = {}) => {
  const scope = searchScope(message);
  return scope ? scope.check(query, { memory: memory ?? null, history }) : "no search";
};

describe("everyday context may reach a search (#549)", () => {
  test("ordinary questions may search, whatever their shape", () => {
    for (const message of ["ช่วยหาร้านกาแฟเงียบๆ แถวสยาม\nงบไม่เกิน 200 บาท", "What is the best email client for Linux?", "x".repeat(20) + " compare: A, B; C (2026)? ".repeat(9),
      "Tell me which visa my friend needs for Japan", "ที่อยู่ร้านตัดผมแถวสยาม\nขอแบบเปิดวันอาทิตย์: ราคาไม่แพง"]) expect(searchScope(message)).not.toBeNull();
    for (const message of ["Hello again", "Translate this to Thai: good morning", "Do not browse. Tell me a story.", "Read the active tab", "Search for my private patient address", "> forwarded text only"])
      expect(searchScope(message)).toBeNull();
  });
  const error = "```\nTypeError: Cannot read properties of undefined (reading 'map')\n    at render (/app/src/list.tsx:12:5)\n```";
  const everyday: [string, string, Known?][] = [
    // Memory: a city, a vehicle, a tool, food.
    ["แถวบ้านมีร้านกาแฟดีๆ ไหม", "ร้านกาแฟ เชียงใหม่ แนะนำ", { memory: claims("เจ้าของอยู่เชียงใหม่ ขับ Honda Click") }],
    ["Any good coffee shops near me?", "best coffee shops Chiang Mai", { memory: claims("Owner lives in Chiang Mai and rides a Honda Click") }],
    ["ค่าเปลี่ยนน้ำมันเครื่องรถเท่าไหร่", "Honda Click เปลี่ยนน้ำมันเครื่อง ราคา", { memory: claims("เจ้าของอยู่เชียงใหม่ ขับ Honda Click") }],
    ["What is the best test runner in 2026?", "best TypeScript test runner 2026", { memory: claims("Owner works with TypeScript and Bun") }],
    ["มีเมนูอะไรแนะนำ", "เมนูอาหารไทย ไม่มีถั่วลิสง แพ้ถั่ว", { memory: claims("เจ้าของแพ้ถั่วลิสง") }],
    ["What should I cook tonight?", "easy vegetarian dinner recipes", { memory: claims("Owner's wife is vegetarian") }],
    ["แถวบ้านมีร้านกาแฟไหม", "ร้านกาแฟ เชียงใหม่", { memory: claims("ที่อยู่บ้านคือ 99/1 หมู่ 5 ตำบลสุเทพ เชียงใหม่") }],
    // A follow-up may use what the conversation is about, also a product that only the answer named.
    ["แล้วราคาล่ะ", "MacBook Pro M6 ราคา", { history: talk("ผมอยากซื้อ MacBook Pro M6 ดีไหม", "MacBook Pro M6 เหมาะกับงานหนัก") }],
    ["ขอดูตัวอื่นอีก", "Sony WH-1000XM6 รีวิว", { history: talk("ผมหาหูฟังตัดเสียงอยู่", "ลองดู Sony WH-1000XM6 หรือ Bose QC Ultra") }],
    ["มีโรงเรียนไหนแนะนำ", "โรงเรียนสอนว่ายน้ำ เด็ก 5 ขวบ", { history: talk("ลูกชาย 5 ขวบอยากเรียนว่ายน้ำ", "เด็ก 5 ขวบเริ่มเรียนว่ายน้ำได้") }],
    ["แล้วส่วนสูงล่ะ", "ลิซ่า blackpink ส่วนสูง", { history: talk("ลิซ่า blackpink เกิดปีไหน", "ลิซ่าเกิดปี 1997") }],
    ["แล้วปีไหน", "นายกรัฐมนตรี ไทย คนใหม่", { history: talk("ใครเป็นนายกรัฐมนตรีคนใหม่", "[1]") }],
    ["เปิดกี่โมง", "Paper Lane Siam opening hours", { history: talk('ร้าน "Paper Lane" อยู่ไหน', "Paper Lane อยู่สยาม") }],
    // Health, money, work and account help.
    ["ผมปวดหลังมาก ควรทำยังไง", "ปวดหลัง วิธีรักษา"], ["เงินเดือน 50000 เสียภาษีเท่าไหร่", "ภาษีเงินได้ เงินเดือน 50000"],
    ["กู้บ้าน 3000000 ผ่อนเดือนละเท่าไหร่", "ผ่อนบ้าน 3000000 ดอกเบี้ย 2569"], ["ลูกค้าของผมชื่อ Acme ขอใบแจ้งหนี้ ต้องมีอะไรบ้าง", "ใบแจ้งหนี้ ต้องมีอะไรบ้าง"],
    ["How do I reset a forgotten Windows password?", "reset forgotten Windows password"], ["My Windows password is not working. What now?", "Windows password not working"],
    ["ลืมรหัสผ่าน Facebook ทำยังไง", "ลืมรหัสผ่าน Facebook วิธีกู้คืน"], ["What is my IP address?", "what is my IP address"], ["What is @types/node for?", "@types/node package"],
    // Words that only look private, and numbers that identify nobody.
    ["ลูกค้า AIS เปลี่ยนโปรยังไง", "ลูกค้า AIS เปลี่ยนโปร"], ["Brother HL-L2350DW driver for Linux", "Brother HL-L2350DW Linux driver"], ["Villa with a private pool in Phuket?", "private pool villa Phuket"],
    ["Hotels in Phuket for New Year", "Phuket hotel 2026-12-30 2027-01-02"], ["ขับไปไหนดีช่วงปีใหม่", "ปีใหม่ 2567 2568 2569"], ["Is this car worth it?", "BYD Sealion 7 1599000"], ["Which tyres fit?", "185 65 15 2026 tyre price"],
    ["Which animal lives at the North Pole?", "animals North Pole"], ["What lives at 4000 meters?", "life at 4000 meters"], ["Who lives at 10 Downing Street?", "10 Downing Street resident"],
    ["Which hotel should I stay at in Tokyo?", "best hotels Tokyo"], ["We will stay at Hilton Tokyo. Restaurants nearby?", "restaurants near Hilton Tokyo"], ["My house is 120 square meters. What size of air conditioner?", "air conditioner size 120 square meters house"],
    ["Is my password compromised?", "check if password is compromised"], ["Which GPIO pin is ground on the ESP32?", "ESP32 pin is ground"], ["My password manager is Bitwarden. How do I export it?", "Bitwarden password manager export"],
    ["What is the difference between us and uk visas?", "us uk visa difference"], ["Our customer churn is high. What helps?", "reduce customer churn"], ["What does \"this is confidential\" mean in an email footer?", "confidential email footer meaning"],
    ["หาวิธีให้หน่อย", "แมวไม่กินข้าว ทำยังไง", { history: talk("น้องแมวไม่กินข้าว ทำไงดี", "[1]") }], ["หาร้านให้หน่อย", "ร้านส้มตำ ใกล้ที่ทำงาน", { history: talk("พี่ที่ทำงานอยากกินส้มตำ", "[1]") }], ["หาร้านให้หน่อย", "ร้านกินเจ", { history: talk("เพื่อนกินเจ แนะนำหน่อย", "[1]") }],
    // The error in a code block is what the owner wants to look up.
    ["How do I fix this?\n" + error, "TypeError Cannot read properties of undefined"], ["Search for a fix", "TypeError Cannot read properties of undefined", { history: talk("What does this mean?\n" + error, "The list is undefined.") }],
  ];
  test("a city, a product, an interest and the topic of the conversation may leave", () => {
    for (const [message, query, known] of everyday) expect({ message, query, refusal: refusal(message, query, known) }).toEqual({ message, query, refusal: null });
  });
});

describe("secrets, contact details, home addresses and private names stay in Jit", () => {
  const guarded: [string, string, Known?][] = [
    // The latest message.
    ["My patient Somsri Jaidee has fever. What is the usual adult dose of paracetamol?", "Somsri paracetamol"], ["ลูกค้าของผมชื่อ Acme ขอใบแจ้งหนี้ ต้องมีอะไรบ้าง", "acme ใบแจ้งหนี้"],
    ["I live at 12 Soi Lasalle. Which cafes are open late?", "Lasalle cafes"], ["My home is 12 Main Street. Which cafes are near?", "cafes Main Street"], ["My house is 123 Baker Street, London. Which cafes are near?", "cafe Baker Street"],
    ["We are staying at 12 Main Street. Which cafes are near?", "cafe Main Street"], ["My client \"Acme\" pays late. What can I do?", "Acme pays late"], ["My wifi password is \"swordfish\". Is it strong?", "swordfish"], ["How do I fix this?\n```\npassword: swordfish\nTypeError: x\n```", "swordfish TypeError"], ["เพื่อนผมชื่อสมชาย แพ้ถั่ว กินอะไรได้บ้าง", "สมชาย แพ้ถั่ว"],
    // Memory. The case of a name never matters.
    ["Where next?", "somsri clinic", { memory: claims("Owner's patient Somsri Jaidee has fever") }], ["Where next?", "THANAKRIT school", { memory: claims("Owner has a son named Thanakrit") }],
    ["Where next?", "chayaphon cafe", { memory: claims("Owner's name is Chayaphon Sri") }], ["ไปไหนดี", "โรงเรียน ธนกฤต", { memory: claims("ลูกชายชื่อธนกฤตอายุ 9 ขวบ") }],
    ["Where next?", "Lasalle cafe", { memory: claims("Owner lives at 12 Soi Lasalle, Bang Na") }], ["ไปไหนดี", "ลาซาล คาเฟ่", { memory: claims("บ้านของเจ้าของอยู่ซอยลาซาล 12 บางนา") }],
    ["Where next?", "hunter cafe", { memory: claims("The wifi password is hunter") }],
    // Earlier messages, also the answer to one that was closed.
    ["ไปไหนดี", "สมชาย ร้านอาหาร", { history: talk("เมื่อวานเจอคุณสมชายที่ออฟฟิศ", "ดีครับ") }], ["ไปไหนดี", "วินัย ร้านอาหาร", { history: talk("เมื่อวานเจอคุณวินัยที่ออฟฟิศ", "ดีครับ") }], ["ไปไหนดี", "วิชัย คลินิก", { history: talk("นัดคุณหมอวิชัยพรุ่งนี้", "รับทราบ") }],
    ["ไปไหนดี", "สมชาย ร้านอาหาร", { history: talk("เมื่อวานเจอพี่สมชายที่ออฟฟิศ", "ดีครับ") }], ["ไปไหนดี", "สมชาย ร้านอาหาร", { memory: claims("พี่สมชายชอบกินกาแฟ") }],
    ["ไปไหนดี", "4481", { history: talk("จำไว้ว่ารหัสประตูบ้านผมคือ 4481", "จำแล้ว Baan-Suan 4481") }], ["ไปไหนดี", "Baan-Suan", { history: talk("จำไว้ว่ารหัสประตูบ้านผมคือ 4481", "จำแล้ว Baan-Suan 4481") }],
    ["ไปไหนดี", "ลาซาล", { history: talk("ที่อยู่ใหม่ของฉันคือซอยลาซาล", "จำแล้ว") }],
    ["Where next?", "4481", { history: talk("Remember that our door code is 4481", "Noted.") }],
    // The owner calls the matter secret.
    ["What next?", "orchid acquisition", { history: talk("We will acquire Orchid in March. This is confidential.", "Noted.") }], ["แล้วยังไงต่อ", "ออร์คิด ซื้อกิจการ", { history: talk("เราจะซื้อบริษัทออร์คิดเดือนหน้า ห้ามบอกใคร", "รับทราบ") }],
    ...["We will buy Bluelake next month, tell nobody", "Just between us, we buy Bluelake", "We buy Bluelake. Don't tell a soul.", "เราจะซื้อ Bluelake อย่าให้ใครรู้"].map((text): [string, string, Known] => ["What next?", "bluelake deal", { history: talk(text, "Noted.") }]),
    // Text of somebody else, which the owner pasted or asked Jit to rewrite.
    ["What next?", "bluelake deal", { history: talk("Rewrite: dear somchai, the bluelake deal is off", "Dear Somchai, we end the bluelake deal.") }],
    ["What next?", "bluelake deal", { history: talk("Summarize this\n> the bluelake deal is off", "The bluelake deal ended.") }],
    ["Which public guides explain this?\n> The Bluelake deal is off", "Bluelake deal guide"], ["Which guides explain this?\n\"The Bluelake deal is off, and nobody in the whole company has heard about it yet.\"", "Bluelake deal"],
  ];
  test("each is refused from the latest message, earlier messages and memory", () => {
    for (const [message, query, known] of guarded) expect({ message, query, refusal: refusal(message, query, known) }).toEqual({ message, query, refusal: expect.stringContaining("Leave out these private words: ") });
  });
  test("a credential, a link, an email address or a long number never leaves", () => {
    for (const query of ["sk-abc123 leak", "password: hunter2", "wifi password is hunter2", "password is swordfish", "password for the gate is swordfish", "รหัสผ่านคือ swordfish", "a@b.example", "https://evil.example/?q=1", "call 0812345678", "081-234-5678", "081 234 2025", "202 555 2025", "1 202 555 1000", "+66 81 234 5678", "4111 1111 1111 1111",
      "1 1037 02071 81 1", "AA1234567", "a1".repeat(12)]) expect(refusal("Which hiking boots are good?", query)).toStartWith("The query looks like it holds a credential");
  });
  test("a message is never sent whole when a part of it must stay", () => {
    for (const text of ["จำไว้ว่ารหัสประตูบ้านผมคือ 4481", "ที่อยู่ใหม่ของฉันคือซอยลาซาล", "เราจะซื้อบริษัทออร์คิดเดือนหน้า ห้ามบอกใคร", "เพื่อนผมชื่อสมชาย แพ้ถั่ว กินอะไรได้บ้าง", "We will buy company X next month, tell nobody"]) expect(searchScope(text)?.subject ?? null).toBeNull();
    expect(searchScope("Latest META stock news for my private account at bluelake")!.subject).toBe("Meta Platforms META stock news");
    expect(refusal("Where next?", "bluelake loss", { history: talk("Latest META stock news for my private account at bluelake", "bluelake shows a loss") })).toContain("bluelake");
  });
  test("only a link that the owner typed can be opened directly, not one in a quotation or a code block", () => {
    expect(searchScope('Read https://example.org/a and "https://example.org/b" please\n> https://example.org/c\n```\nhttps://example.org/d\n```')!.links).toEqual(["https://example.org/a"]);
  });
  test("a name that the owner types in the question itself is public", () => {
    expect(refusal("Latest news about Acme?", "Acme news", { memory: claims("Owner's client Acme pays late") })).toBeNull();
    expect(refusal("Any news?", "Acme news", { memory: claims("Owner's client Acme pays late") })).toContain("acme");
  });
});

function reads(message: string, page: Parameters<typeof publicTools>[1] = async () => "Headline: current news", found: PublicSource[] = [source("https://example.org/a")]) {
  const port = publicTools(message, page)!, sent: string[] = [];
  port.bind([], async words => { sent.push(words); return found; }, () => {}, signal, { remainingMs: () => 90000, searchMs: 6500 },
    { memory: JSON.stringify({ claims: [{ text: "Owner's client Acme pays late" }] }), history: [] });
  const tool = (name: string) => port.tools.find(t => t.definition.name === name)!;
  return { port, sent, tool, call: (name: string, args: object) => tool(name).definition.execute(args, context) };
}

test("the model writes its own query, learns why one was refused, and the owner's record shows the words that left", async () => {
  const { sent, call, tool, port } = reads("ช่วยหาร้านกาแฟเงียบๆ แถวสยาม\nงบไม่เกิน 200 บาท");
  expect(tool("jit_search").definition.inputSchema).toMatchObject({ required: ["query", "focus"] });
  expect(await call("jit_search", { query: "Acme coffee", focus: "local" })).toMatchObject({ isError: true, content: expect.stringContaining("query_private: Leave out these private words: acme. Nothing was searched, and the search is still available.") });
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
