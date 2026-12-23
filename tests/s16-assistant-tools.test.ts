import { chatFixture } from "./fixtures/h16-chat";
import { cliOnly, requiresDisplay, workspaceTask } from "../src/s16/assistant/workspace";
import { expect, test } from "bun:test";
import { trialFixture } from "./fixtures/h16-owner-trial";
import { publicTools } from "../src/s16/assistant/public-tools";
import { lookupPlan } from "../src/s16/assistant/lookup";

const choice = { model: "gpt-6.2-sol", effort: "low" };

test("the normal assistant chooses multiple live searches, isolates history and binds real callbacks to receipts", async () => {
  const f = await trialFixture(undefined, { lookup: async () => null });
  try {
    const { revision } = await (await f.request("codex-account")).json();
    await f.request("codex-account", { action: "enableWorkspace", revision });
    await f.message("Remember the private-marker in this conversation", "note", choice);
    f.state.batch = true;
    f.state.calls = [
      { tool: "jit_search", arguments: { focus: "local", query: "private-marker" } },
      { tool: "jit_search", arguments: { focus: "local" } },
      { tool: "jit_search", arguments: { focus: "primary" } },
    ];
    const answer = await f.message("ราคาน้ำมันวันนี้", "fuel", choice);
    expect(answer.state).toBe("done");
    expect(answer.result?.text).toContain("https://example.org/verified");
    expect(f.state.publicQueries.length).toBe(2);
    expect(f.state.publicQueries.join(" ")).not.toContain("private-marker");
    expect(f.state.publicQueries.map(q => JSON.parse(q).subject)).toEqual(["ราคาน้ำมันวันนี้", "ราคาน้ำมันวันนี้"]);
    expect(f.state.successes).toEqual([false, true, true]);
    expect(f.state.rpcResults).toEqual([81, 82, 83]);
    expect(f.state.offers.slice(-3)).toEqual([["jit_search", "jit_open", "jit_find_in_page"], [], []]);
    expect(answer.evidence.map((e: {tool: string}) => e.tool)).toEqual(["jit_search", "jit_search", "jit_search"]);
    f.state.calls = [];
    await f.message("Do not search the web. Explain oil prices", "offline", choice);
    expect(f.state.offers.at(-1)).toEqual([]);
    expect(f.state.history.join(" ")).toContain("https://example.org/verified");
    expect(f.state.history.join(" ")).not.toContain("Sourced evidence");
    f.state.missingHost = true;
    const missing = await f.message("Check the latest news", "missing", choice);
    expect(missing.result).toBeNull();
    expect(lookupPlan("ราคาน้ำมันวันนี้")).toMatchObject({query: "oil price today"});
  } finally { await f.close(); }
}, 20000);

test("no fabricated link can stand in for an observed search", async () => {
  const f = await trialFixture(undefined, { lookup: async () => null });
  try {
    const { revision } = await (await f.request("codex-account")).json();
    await f.request("codex-account", { action: "enableWorkspace", revision });
    f.state.webEvents = "absent";
    f.state.calls = [{ tool: "jit_search", arguments: { focus: "primary" } }];
    const r = await f.message("Find recent books about astronomy", "books", choice);
    expect(f.state.successes).toEqual([false]);
    expect(r.result?.text ?? "").not.toContain("https://example.org");
    f.state.webEvents = "unfinished";
    // A search that broke off gives no source. The answer stays and says that nothing was checked.
    const bad = await f.message("Find recent books about astronomy", "invalid", choice);
    expect(f.state.successes.at(-1)).toBe(false);
    expect(bad.state).toBe("partial");
    expect(bad.result?.text).toContain("could not reach a source");
    expect(bad.result?.text).not.toContain("https://");
  } finally { await f.close(); }
}, 20000);

test("pages use only turn-local source numbers. Find stays local and never follows instructions", async () => {
  const visited: string[] = [];
  const port = publicTools("Today's headlines", async url => { visited.push(url); return "Headline: current news"; })!;
  expect(publicTools("Do not browse. Tell me a story.")).toBeUndefined();
  expect(publicTools("Search for my private patient address")).toBeUndefined();
  port.bind([{ url: "https://example.org/post", title: "Post", excerpt: "News", published: null }], async () => [], () => {}, new AbortController().signal,
    { remainingMs: () => 90000, searchMs: 60000 });
  const call = (name: string, args: object) => port.tools.find(t => t.definition.name === name)!.definition.execute(args, {
    signal: new AbortController().signal, workspace: { root: "/empty", launchCwd: "/empty", extraRoots: [] },
  });
  expect((await call("jit_open", { source: 2, offset: 0 })).isError).toBe(true);
  expect((await call("jit_open", { source: 1, offset: 0, url: "https://other.test" })).isError).toBe(true);
  expect(visited).toEqual([]);
  expect((await call("jit_open", { source: 1, offset: 0 })).content).toContain("current news");
  expect((await call("jit_find_in_page", { source: 1, phrase: "current" })).content).toContain("Headline");
  expect(visited).toEqual(["https://example.org/post"]);
});

test("slow research leaves time to answer without launching another search or page read", async () => {
  let remaining = 90000, searches = 0, pages = 0;
  const port = publicTools("Today's headlines", async () => { pages++; return "News"; })!;
  const signal = new AbortController().signal;
  port.bind([], async () => {
    searches++;
    remaining -= 40000;
    return [{ url: "https://example.org/post", title: "Post", excerpt: "News", published: null }];
  }, () => {}, signal, { remainingMs: () => remaining, searchMs: 60000 });
  const call = (name: string, args: object) => port.tools.find(t => t.definition.name === name)!.definition.execute(args, {
    signal, workspace: { root: "/empty", launchCwd: "/empty", extraRoots: [] },
  });
  expect((await call("jit_search", { focus: "local" })).content).toContain("News");
  expect((await call("jit_search", { focus: "primary" })).content).toContain("Answer now");
  remaining = 15000;
  expect((await call("jit_open", { source: 1, offset: 0 })).isError).toBe(true);
  expect({ searches, pages }).toEqual({ searches: 1, pages: 0 });
});

test("workspace tasks run shell and filesystem tools only on the admitted working computer", async () => {
  for (const text of ['Explain "run python" in the VM', "Do not run python", "ห้ามรันคำสั่ง", "ถ้าว่างช่วยรัน python", "How do I run Python?", "> run python"]) {
    expect(workspaceTask(text)).toBeNull();
  }
  expect(workspaceTask("ช่วยรัน Python คำนวณ 12345 * 54321")).toBe("execute");
  // The place may come before the verb. Everything that is refused in one word order is refused in the other.
  for (const [text, expected] of [
    ["In the working VM, create slug.py and run it.", "execute"], ["Create slug.py in the working VM and run it.", "execute"],
    ["ใน VM ช่วยสร้างไฟล์ slug.py แล้วรัน", "execute"], ["ช่วยสร้างไฟล์ slug.py ใน VM แล้วรัน", "execute"],
    ["Please, on my working computer run the tests", "execute"], ["บนเครื่องทำงานของผม ช่วยรัน pytest", "execute"],
    ["In the VM, list the files", "inspect"], ["ใน VM ช่วยดูไฟล์", "inspect"], ["List the files in the VM", "inspect"],
    ["In the VM, how do I run Python?", null], ["ใน VM รัน Python ยังไง อธิบายหน่อย", null],
    ["In the VM, do not run python", null], ["ใน VM ห้ามรันคำสั่ง", null], ["ใน VM ไม่ต้องรัน python", null],
    ["In the VM, if you have time run python", null], ["ใน VM ถ้าว่างช่วยรัน python", null],
    ['"In the VM, run python"', null], ["> In the VM, run python", null], ["```\nIn the VM, run python\n```", null],
    ["In the report, create a table", null], ["ในรายงาน ช่วยสร้างตาราง", null], ["In the VM of my friend python is installed", null],
  ] as const) expect([text, workspaceTask(text)]).toEqual([text, expected]);
  // The rules about a screen already read the whole text, so the word order never changed them.
  for (const [first, last, screen] of [
    ["In the working VM, create slug.py and run it", "Create slug.py and run it in the working VM", false],
    ["ใน VM ช่วยสร้างไฟล์ slug.py แล้วรัน", "ช่วยสร้างไฟล์ slug.py แล้วรันใน VM", false],
    ["In the VM, open the game on the screen and click start", "Open the game on the screen and click start in the VM", true],
  ] as const) expect([first, last].map(text => [cliOnly(text), requiresDisplay(text)])).toEqual([[!screen, screen], [!screen, screen]]);
  const { f, script, offers, replies } = await chatFixture(undefined, { tune(options) {
    const parent = { turns: 1, activeMs: 20000, inputBytes: 65536, outputBytes: 16384, tools: 8 };
    return { ...options, codexChat: { ...options.codexChat!, assistant: {
      reader: { lookup: async () => null }, fileResource: "computer", workspaceReady: () => true },
      delegation: { parent, child: parent } } };
  } });
  try {
    script.calls = [{ tool: "bash", arguments: { command: "printf first" } }];
    expect(await f.chat("In the working VM, run a shell command that prints composed", "place")).toMatchObject({ state: "completed", code: null, toolCalls: 1 });
    f.vmCalls.length = offers.length = 0;
    script.calls = [{ tool: "bash", arguments: { command: "printf composed" } }];
    const row = await f.chat("Run a shell command in the VM to print composed", "guest");
    expect({ state: row.state, code: row.code, tools: row.toolCalls }).toEqual({ state: "completed", code: null, tools: 1 });
    expect(offers[0]?.toSorted()).toEqual(["bash", "edit", "find", "grep", "ls", "read", "write"]);
    expect(f.vmCalls).toContain("spawn");
    expect(JSON.stringify(replies)).toContain("composed");
    script.calls = [{ tool: "bash", arguments: { command: "echo unexpected" } }];
    const held = await f.chat("List files in the workspace", "inspect");
    expect(offers.at(-1)?.toSorted()).toEqual(["find", "grep", "ls", "read"]);
    expect(held.result).toBeNull();
    expect(f.vmCalls.filter(s => s === "spawn")).toHaveLength(1);
  } finally { await f.close(); }
}, 20000);

test("a coding task with two files and a test run fits the read bound of its tool calls", async () => {
  const { f, script } = await chatFixture(undefined, { tune(options) {
    const parent = { turns: 1, activeMs: 20000, inputBytes: 65536, outputBytes: 16384, tools: 8 };
    return { ...options, codexChat: { ...options.codexChat!, assistant: {
      reader: { lookup: async () => null }, fileResource: "computer", workspaceReady: () => true },
      delegation: { parent, child: parent } } };
  } });
  try {
    const files = ["slug.py", "test_slug.py"];
    script.calls = [...files.map(path => ({ tool: "write", arguments: { path, content: "pass" } })), ...files.map(path => ({ tool: "read", arguments: { path } })),
      { tool: "bash", arguments: { command: "python3 -m unittest" } }];
    const row = await f.chat("Create slug.py and test_slug.py in the VM, then run the unit tests", "coding");
    expect(row.evidence.map(item => [item.tool, item.isError])).toEqual([["write", false], ["write", false], ["read", false], ["read", false], ["bash", false]]);
    expect({ state: row.state, code: row.code }).toEqual({ state: "completed", code: null });
    // Every physical read still counts, and the bound stays finite.
    const work = f.service.policy.work.guard(f.service.policy.control.bindWork(row.authority!.id)), calls = row.authority!.limits.toolCalls;
    expect(f.vmCalls.filter(op => !["write", "spawn"].includes(op)).length).toBeGreaterThan(calls);
    expect(work.readLimit).toBe(calls * 7);
  } finally { await f.close(); }
}, 20000);

test("freshness of the working display is not a request to search or disclose it", () => {
  for (const message of [
    "Read the latest screenshot on the working computer and tell me the score",
    "Check this tab for the latest technology update",
    "Show the current window with today's headlines",
    "Read the active tab",
  ]) {
    expect(lookupPlan(message)).toBeNull();
    expect(publicTools(message)).toBeUndefined();
  }
  expect(lookupPlan("Latest computer news")).toMatchObject({ kind: "feed", topic: "technology" });
  expect(publicTools("Search for screenshot software")).toBeDefined();
});

test("equity news starts with a company-specific public query and screens out private context", async () => {
  const { hasNewsEvidence } = await import("../src/s16/assistant/figures");
  const th = "\u0e2b\u0e32\u0e02\u0e48\u0e32\u0e27\u0e40\u0e01\u0e35\u0e48\u0e22\u0e27\u0e01\u0e31\u0e1a\u0e2b\u0e38\u0e49\u0e19 META";
  expect(lookupPlan(th)).toEqual({ kind: "search", query: "Meta Platforms META stock news", dated: true });
  expect(lookupPlan("Stock news for NVDA in my private account")).toMatchObject({ query: "NVIDIA NVDA stock news" });
  expect(lookupPlan("Latest META stock news on the current screen")).toBeNull();
  expect(lookupPlan('Explain the phrase "META stock news"')).toBeNull();
  expect(lookupPlan("No web search for META stock news")).toBeNull();
  const source = { url: "https://example.org/story", summary: true as const, title: "Example", excerpt: "A headline", published: null };
  expect(hasNewsEvidence("Example [1]", [source], new Map())).toBe(false);
  expect(hasNewsEvidence("Example [1]", [source], new Map([[1, ["article"]]]))).toBe(true);
  expect(hasNewsEvidence("Example [1] [2]", [source,source], new Map([[1, ["article"]]]))).toBe(false);
  expect(hasNewsEvidence("Example [1]", [{title: source.title, excerpt: source.excerpt, url: source.url, published: 1}], new Map())).toBe(true);
});

test("stock news with only hosted summaries stays partial and never acquires a computer", async () => {
  const f = await trialFixture(undefined, { lookup: async () => [] });
  try {
    const { revision } = await (await f.request("codex-account")).json();
    await f.request("codex-account", { action: "enableWorkspace", revision });
    f.state.answer = "Recent headline [1]";
    f.state.calls = [{ tool: "jit_search", arguments: { focus: "recent" } }];
    const row = await f.message("Latest META stock news", "market", choice);
    expect(row.state).toBe("partial");
    expect(row.result?.text).toContain("could not verify");
    expect(row.result?.text).toContain("example.org");
    expect(row.evidence.map((e: {tool: string}) => e.tool)).toEqual(["jit_search"]);
    expect(f.state.offers.flat()).not.toContain("computer_use");
  } finally { await f.close(); }
}, 20000);

test("stock feeds exclude unrelated, duplicate and stale titles before the source limit", async () => {
  const { publicReader } = await import("../src/s16/assistant/web");
  const now = Date.parse("2026-08-21T12:00:00Z");
  const items = ["Meta rises - Wire", "Meta rises - Agency", ...Array(6).fill("Other stock - Meta"),
    "META update - Local", "Meta old news"].map((title, index) =>
      `<item><title>${title}</title><link>https://example.org/${index}</link><pubDate>${new Date(now - (index === 9 ? 40 : index) * 3600000).toUTCString()}</pubDate></item>`);
  const reader = publicReader(async url => {
    expect(new URL(url).searchParams.get("q")).toBe("Meta Platforms META stock news when:1d");
    return new Response("<rss>" + items.join("") + "</rss>");
  }, () => now);
  const rows = await reader.lookup("Latest META stock news", new AbortController().signal);
  expect(rows?.map(row => row.title)).toEqual(["Meta rises - Wire", "META update - Local"]);
});

test("an unsupported stock figure discards the draft and publishes only safe dated titles as partial", async () => {
  const item = { title: "META announces a launch", excerpt: "A launch", url: "https://example.org/read", published: Date.parse("2026-08-21T12:00:00Z") };
  const f = await trialFixture(undefined, { lookup: async () => [
    { ...item, title: "META [8](https://wrong.example.org/)" }, item,
    { ...item, title: "META unconfirmed", summary: true }, { ...item, title: "Unrelated stock" },
  ] });
  try {
    const { revision } = await (await f.request("codex-account")).json();
    await f.request("codex-account", { action: "enableWorkspace", revision });
    f.state.answer = "Invented price 55555 [2].";
    const row = await f.message("META stock news", "unverified", choice);
    expect(row.state).toBe("partial");
    expect(row.result?.text).toContain("META announces a launch [2]");
    expect(row.result?.text).toContain("https://example.org/read");
    expect(row.result?.text).not.toMatch(/55555|Invented|wrong|unconfirmed|Unrelated/);
    expect(row.evidence).toEqual([]);
  } finally { await f.close(); }
}, 20000);
