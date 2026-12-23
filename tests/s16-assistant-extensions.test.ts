import { expect, test } from "bun:test";
import { connect } from "node:net";
import { campaignSource } from "../examples/report-source";
import { trialFixture } from "./fixtures/h16-owner-trial";
import { chatFixture } from "./fixtures/h16-chat";
import { computerPlan } from "../src/s16/assistant/computer-plan";
import { desktopFrameKey } from "../src/s16/assistant/desktop-frame";
import { screenShortfall, visualPort, visualTools } from "../src/s16/assistant/computer-use";
import { assistantDelegation, assistantHelp, selectExtension } from "../src/s16/assistant/extensions";
import { deflateSync } from "node:zlib";

const choice = { model: "gpt-6.2-sol", effort: "low" };
async function enrolled() {
  const f = await trialFixture(undefined, { lookup: async () => null });
  const { revision } = await (await f.request("codex-account")).json();
  expect((await f.request("codex-account", { action: "enableWorkspace", revision })).ok).toBe(true);
  return f;
}

test("the report example reaches chat only through a reviewed read and loses access on removal", async () => {
  const reads: unknown[] = [];
  let broken = 0;
  using server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const rpc = await request.clone().json();
    if (rpc.method === "tools/call" && broken-- > 0) return new Response(null, { status: 503 });
    if (rpc.method === "tools/call") reads.push(rpc.params);
    return campaignSource(request);
  } });
  // Exercise the production source client with a loopback fixture at the dial boundary.
  const network = { allowHttp: true, resolve: async () => [{ address: "93.184.215.14", family: 4 as const }],
    connect: () => connect({ host: "127.0.0.1", port: server.port! }) };
  const f = await trialFixture(undefined, { lookup: async () => null }, undefined, undefined, undefined, undefined,
    { network });
  try {
    const { revision } = await (await f.request("codex-account")).json();
    expect((await f.request("codex-account", { action: "enableWorkspace", revision })).ok).toBe(true);
    const command = async (action: object) => {
      const reply = await f.request("connections/commands", {
        contract: "s16-connection-command/v1", requestId: crypto.randomUUID(), ...action,
      });
      expect(reply.ok).toBe(true);
      return reply.json();
    };
    const { source } = await command({ kind: "source.add", sourceKind: "mcp", label: "Campaign",
      endpoint: `http://campaign.example.com:${server.port}/mcp`, document: null, origin: null, auth: { kind: "none" } });
    expect(source.state).toBe("needs_review");
    const text = "Use MCP Campaign to read week 2.";
    const tool = "campaign_" + source.id.slice(4, 8) + "__campaign_week";
    f.state.calls = [{ tool, arguments: { week: 2 } }];
    expect((await f.message(text, "before_review", choice)).result).toBeNull();
    expect(reads).toHaveLength(0);
    const reviewed = await command({ kind: "source.review", sourceId: source.id, expectedRevision: source.revision,
      catalogHash: source.catalogHash, decisions: { campaign_week: "read" } });
    expect(reviewed.policy).toBe("installed");
    await f.restart();
    f.state.answer = JSON.stringify({ findings: [{ source: 1, quote: "128" }], assessment: "Week 2 had 128 saves." });
    const row = await f.message(text, "read_week", choice);
    expect(row.state).toBe("done");
    expect(row.result.text).toContain("128");
    expect(row.result.text).toContain("Campaign");
    expect(reads).toEqual([{ name: "campaign_week", arguments: { week: 2 } }]);
    // The source breaks off once. The model learns that nothing changed, reads again, and the request does not end.
    broken = 1;
    f.state.calls = [{ tool, arguments: { week: 2 } }, { tool, arguments: { week: 2 } }];
    const retried = await f.message(text, "read_retry", choice);
    expect([retried.state, retried.evidence.map((e: { isError: boolean }) => e.isError), f.state.successes.slice(-2)]).toEqual(["done", [true, false], [false, true]]);
    f.state.calls = f.state.calls.slice(1);
    reads.length = 1;
    f.state.calls.push({tool:"file_create", arguments:{findings:[{source:1,quote:"128"}],assessment:"Week 2 had 128 saves."}});
    const report = await f.message("Use MCP Campaign to read week 2 and create a report", "read_report", choice);
    expect(report.state).toBe("done");
    expect(f.state.offers.at(-1)?.toSorted()).toEqual([tool, "file_create"].sort());
    const artifact = "requests/read_report/artifacts/" + report.files.artifacts[0].id;
    expect(await (await f.request(artifact)).text()).toContain("128");
    const removed = await command({ kind: "source.remove", sourceId: source.id, expectedRevision: reviewed.source.revision });
    expect(removed.policy).toBe("installed");
    await f.restart();
    expect((await (await f.request("requests/read_week")).json()).row.result).toBeNull();
    expect((await f.message(text, "withdrawn", choice)).result).toBeNull();
    expect((await f.request(artifact)).ok).toBe(false);
    expect(reads).toHaveLength(2);
  } finally { await f.close(); }
}, 30000);

test("Codex app inventory, reviewed large MCP catalog, bound read and link drift in normal chat", async () => {
  const f = await enrolled();
  try {
    expect(await (await f.request("connections/codex-apps")).json()).toEqual({ apps: [{ name: "tracker", tools: 35, plugin: false }] });
    const command = async (action: object) => (await f.request("connections/commands", {
      contract: "s16-connection-command/v1", requestId: crypto.randomUUID(), ...action,
    })).json();
    const common = { kind: "source.add", sourceKind: "mcp", endpoint: "https://codex-apps.invalid/tracker",
      label: "Tracker", document: null, origin: null };
    expect((await command({ ...common, auth: { kind: "oauth" } })).source).toBeUndefined();
    const { source } = await command({ ...common, auth: { kind: "none" } });
    expect(source.state).toBe("needs_review");
    expect(source.tools.find((t: {name: string}) => t.name === "tracker_get_0").allowed).toEqual(["approval", "off"]);
    const before = await f.message("Use MCP Tracker to read recent events", "absent", choice);
    expect(before.result).toBeNull();
    const review = await command({ kind: "source.review", expectedRevision: source.revision, sourceId: source.id,
      catalogHash: source.catalogHash, decisions: Object.fromEntries(source.tools.map((t: {name: string; suggested: string}) => [t.name, t.suggested])) });
    expect(review.policy).toBe("installed");
    const name = "tracker_" + source.id.slice(4, 8) + "__tracker_get_1";
    f.state.calls = [{ tool: "mcp_catalog", arguments: { offset: 0 } },
      { tool: "mcp_read", arguments: { name: name.slice(0, -1) + "0", arguments: {} } },
      { tool: "mcp_read", arguments: { name, arguments: {} } }];
    f.state.answer = JSON.stringify({ findings: [{ source: 1, quote: "Observed event" }], assessment: "" });
    const r = await f.message("Use MCP Tracker to read recent events", "read", choice);
    expect({ state: r.state, code: r.code, calls: f.state.mcpCalls, successes: f.state.successes }).toMatchObject({
      state: "done", calls: 1, successes: [true, false, true],
    });
    expect(r.result.text).toContain("Observed event");
    f.state.calls = [{ tool: "mcp_read", arguments: { name, arguments: {} } }];
    expect((await f.message("Use plugin Tracker to read recent events", "alias", choice)).result.text).toContain("Observed event");
    f.state.childCalls = f.state.calls;
    f.state.calls = [{ tool: "delegate", arguments: { assignments: [{ to: "temporary", task: "Read one Tracker event" }] } }];
    const delegated = await f.message("Use a subagent to use MCP Tracker to read recent events", "delegated", choice);
    expect([delegated.state, delegated.code, f.state.offers.findLast(tools => tools.includes("jit_calculate"))]).toEqual(["done", undefined, ["jit_calculate", "mcp_catalog", "mcp_read"]]);
    expect(delegated.result.text).toContain("Observed event");
    f.state.calls = f.state.childCalls;
    f.state.appLink = "changed";
    const changed = await f.message("Use MCP Tracker to read recent events", "drift", choice);
    expect(changed.result).toBeNull();
    expect(f.state.mcpCalls).toBe(3);
  } finally { await f.close(); }
}, 30000);

test("a reviewed plugin loads its pinned unit without a shell, and revocation prevents reuse", async () => {
  const f = await enrolled();
  try {
    const command = async (action: object) => (await f.request("skills/commands", {
      contract: "s16-skill-command/v1", requestId: crypto.randomUUID(), ...action,
    })).json();
    const text = "---\nname: playbook\ndescription: A review guide.\n---\nCheck the result twice.";
    const { skillId } = await command({ kind: "skill.import", input: { kind: "folder", label: "Guide",
      files: [{ path: "SKILL.md", base64: Buffer.from(text).toString("base64") }] } });
    const { candidate, record } = await (await f.request("skills/" + skillId)).json();
    const { hash } = await (await f.request("skills/" + skillId + "/review-preview", { pin: candidate.pin, dependencies: {} })).json();
    const review = await command({ kind: "skill.review", skillId, expectedRevision: record.revision, pin: candidate.pin,
      availability: { kind: "team" }, executable: false, dependencies: {}, recipientsHash: hash });
    expect(review.policy).toBe("installed");
    f.state.calls = [{ tool: "skills_list", arguments: {offset: 0} },
      { tool: "skill_load", arguments: {skillId, unitId: candidate.units[0].id, offset: 0} }];
    const msg = "Use plugin " + candidate.name + " to review my plan";
    const result = await f.message(msg, "use", choice);
    expect({ state: result.state, code: result.code, successes: f.state.successes }).toMatchObject({ state: "done", successes: [true, true] });
    expect(f.state.offers.at(-1)).not.toContain("bash");
    f.state.childCalls = f.state.calls;
    f.state.calls = [{ tool: "delegate", arguments: { assignments: [{ to: "temporary", task: "Check the guide" }] } }];
    const delegated = await f.message("Ask a subagent to " + msg, "workerplugin", choice);
    expect([delegated.state, delegated.code]).toEqual(["done", undefined]);
    expect(f.state.offers.at(-1)).toContain("skill_load");
    expect(f.state.offers.at(-1)).not.toContain("skill_run");
    expect(f.state.offers.at(-1)).not.toContain("delegate");
    await command({ kind: "skill.revoke", skillId, expectedRevision: review.revision });
    expect((await f.message(msg, "after", choice)).result).toBeNull();
  } finally { await f.close(); }
}, 25000);

test("direct chat can request a bounded Codex subagent with no tools, history, guest or recursion", async () => {
  const { f, script, offers, prompts, replies } = await chatFixture(undefined, { tune(options) {
    const host = options.codexChat!;
    const parent = { turns: 1, activeMs: 30000, inputBytes: 60000, outputBytes: 16384, tools: 8 };
    return { ...options, bots: {}, codexChat: { ...host,
      assistant: { reader: { lookup: async () => null }, workspaceReady: () => true, fileResource: "computer" },
      delegation: { parent, child: { ...parent, tools: 0 } },
      current(work, binding) { const adoption = host.current(work, binding); return adoption && { ...adoption, parentReserve: parent }; },
    } };
  } });
  try {
    script.calls = [{tool: "delegate", arguments: {assignments: [{ to: "temporary", task: "Check step 1" }]}}];
    const row = await f.chat("Use a subagent to review this plan", "worker");
    expect([row.state, row.code]).toEqual(["completed", null]);
    expect(offers[0]).toContain("delegate");
    expect(offers[1]).toEqual([]);
    expect(prompts[1]).toMatchObject({ owner: "Check step 1", history: [], data: { memory: null } });
    expect(replies[0]!.contentItems[0]!.text).toContain("completed");
    expect(f.vmCalls).toHaveLength(0);
  } finally { await f.close(); }
}, 20000);

function frame(color = 0, edit?: (pixels: Buffer) => void) {
  const n = (v: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b; };
  const chunk = (id: string, bytes: Buffer) => {
    const value = Buffer.concat([Buffer.from(id), bytes]);
    return Buffer.concat([n(bytes.length), value, n(Bun.hash.crc32(value))]);
  };
  const pixels = Buffer.alloc(800 * (1 + 1280 * 3));
  pixels[1] = color;
  edit?.(pixels);
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),
    chunk("IHDR", Buffer.concat([n(1280), n(800), Buffer.from([8,2,0,0,0])])),
    chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]);
}
async function screenFixture() {
  const inputs: object[] = [];
  const fixture = await chatFixture(undefined, { tune(options) {
    const screen = () => ({ async unavailable() { return null; }, async capture() { return frame(inputs.length * 100); }, async send(v: object) { inputs.push(v); } });
    const parent = { turns: 1, activeMs: 30000, inputBytes: 100000, outputBytes: 16384, tools: 10 };
    return { ...options, computers: { idleStopMs: 1800000, sweepMs: 0 }, screen: {},
      vm: { ...options.vm, managers: new Map([...options.vm.managers].map(([id, manager]) => [id, Object.assign(manager, { screen })])) },
      codexChat: { ...options.codexChat!, assistant: { reader: { lookup: async () => null }, fileResource: "computer", workspaceReady: () => true },
        delegation: { parent, child: parent }, screenImages: () => true } };
  } });
  return { ...fixture, inputs };
}

test("ordinary replies avoid a speculative computer turn and quoted subjects stay inert", async () => {
  const { f, config, offers, inputs } = await screenFixture();
  try {
    config.computer.mode = "control";
    for (const [key, text] of [
      ["shortmath", "What is 37 times 23?"],
      ["shortdraft", "\u0e0a\u0e48\u0e27\u0e22\u0e23\u0e48\u0e32\u0e07\u0e04\u0e33\u0e02\u0e2d\u0e1a\u0e04\u0e38\u0e13\u0e2a\u0e31\u0e49\u0e19 \u0e46"],
      ["quotedonly", 'Translate "click on the screen at example.org" into French'],
    ] as const) {
      const before = config.launches;
      expect((await f.chat(text, key)).state).toBe("completed");
      expect(config.launches - before).toBe(1);
      expect(offers.at(-1)).not.toContain("computer_use");
      expect(offers.at(-1)).not.toContain("computer_browser");
    }
    expect(inputs).toEqual([]);
  } finally { await f.close(); }
}, 15000);

test("explicit command-line work skips screen selection and a missed mixed instruction never grants a shell", async () => {
  const { f, script, offers, config, inputs } = await screenFixture();
  try {
    config.computer.mode = "control";
    script.calls = [{ tool: "bash", arguments: { command: "printf composed" } }];
    for (const [key, text] of [
      ["batch", "Process a million numbers using Python in the CLI and verify the sum"],
      ["guest", "Run the tests in the working VM terminal"],
    ] as const) {
      const before = config.launches;
      const row = await f.chat(text, key);
      expect(row.state).toBe("completed");
      expect(config.launches - before).toBe(1);
      expect(offers.at(-1)).toContain("bash");
      expect(offers.at(-1)).not.toContain("computer_use");
    }
    config.computer.mode = "other";
    const missed = await f.chat("Use Python to plan then click the tiles on the working screen", "miss");
    expect(missed.code).toBe("material_ambiguity");
    expect(offers.at(-1)).toEqual([]);
    expect(f.vmCalls.filter(op => op === "spawn")).toHaveLength(2);
    expect(inputs).toEqual([]);
  } finally { await f.close(); }
}, 20000);

test("an input sent beside an open screen look is answered without running, and the next one works", async () => {
  const { f, script, replies, config, inputs } = await screenFixture();
  try {
    config.computer.mode = "control";
    const click = { tool: "computer_use", arguments: { action: "click", x: 480, y: 300, frame: 1 } };
    script.calls = [{ tool: "computer_use", arguments: { action: "screenshot" } }, click];
    script.batch = true;
    const row = await f.chat("Look at the working screen and click the button", "together");
    expect(row.state).toBe("completed");
    expect(inputs).toEqual([]);
    expect(replies.map(r => r.success)).toEqual([true, false]);
    expect(replies[1]!.contentItems[0]!.text).toContain("Not run. Another call was still open.");
    // The same two calls in order do the work.
    script.batch = false;
    const next = await f.chat("Look at the working screen and click the button", "ordered");
    expect([next.state, next.code, inputs.length]).toEqual(["completed", null, 1]);
  } finally { await f.close(); }
}, 20000);

test("computer use sees transient images and accepts one in-bounds action per current frame", async () => {
  const { f, script, offers, replies, config, prompts, inputs } = await screenFixture();
  const shot = { tool: "computer_use", arguments: { action: "screenshot" } };
  const click = { tool: "computer_use", arguments: { action: "click", x: 480, y: 300, frame: 1 } };
  try {
    config.computer.mode = "control";
    script.calls = [click, shot, { ...click, arguments: { ...click.arguments, x: 10000 } }, click, click, shot,
      { ...click, arguments: { ...click.arguments, frame: 2 } }];
    const row = await f.chat("Look at the working screen and click the button", "picture");
    // A rejected final action cannot inherit the earlier successful click as its own proof.
    expect([row.state, row.code, offers]).toEqual(["completed", "partial_result", [[], ["computer_use"]]]);
    expect(inputs).toEqual([{kind:"click", x:548, y:342, button:"left", double:false}]);
    expect(replies.map(r=>r.success)).toEqual([false,true,false,true,false,true,false]);
    expect(JSON.stringify(prompts.at(-1))).toContain("image output helper");
    expect(JSON.stringify(prompts.at(-1))).toContain("one small reusable helper");
    expect(JSON.stringify(prompts.at(-1))).toContain("No loops, batching, blind sequences");
    expect(JSON.stringify(prompts.at(-1))).toContain("Never repeat input to recover an image");
    expect(JSON.stringify(prompts[0])).not.toContain("image output helper");
    expect(replies[1]!.contentItems[1]!.imageUrl).toStartWith("data:image/jpeg;base64,");
    expect(replies[2]!.contentItems[0]!.text).toContain("integer x (0..1119)");
    expect(JSON.stringify(row)).not.toContain("base64");
    expect(row.checks).toBeUndefined();
    const before = config.launches;
    script.calls = [];
    const greeting = await f.chat("สวัสดีครับ", "hello");
    expect(prompts.at(-1)?.history).toEqual([]);
    expect(greeting.state).toBe("completed");
    expect(config.launches - before).toBe(1);
    script.calls = [shot,click,{ ...click, arguments:{...click.arguments,frame:2} }];
    const game = await f.chat("Play the game on the desktop and retry if you lose", "again");
    expect(game).toMatchObject({state:"completed",code:null, checks:["screen_change"]});
    expect(inputs).toHaveLength(3);
  } finally { await f.close(); }
}, 20000);

test("old messages, sensitive operations and ambiguous plugins cannot confer authority", () => {
  expect(assistantDelegation("Do not use subagents")).toBe(false);
  expect(assistantDelegation("What is a subagent?")).toBe(false);
  const plan = (url: string) => computerPlan(JSON.stringify({ mode: "browse", url }), "Open https://example.org/");
  expect(plan("https://example.org")?.url).toBe("https://example.org/");
  expect(() => plan("https://other.org")).toThrow();
  expect(() => plan("example.org")).toThrow();
  expect(() => plan("https://example.org/reset")).toThrow();
  expect(() => selectExtension("Use plugin missing", () => [])).toThrow();
});

test("a changed guest frame consumes the observation without sending an input", async () => {
  const image = frame();
  let sent = 0, tickets = 0;
  const port = visualPort({ unavailable: async () => null, capture: async () => image, send: async () => { sent++; } }, {
    ticket() { tickets++; return { current() {}, end() { tickets--; } }; },
    signal: new AbortController().signal, check() {}, input() {}, output() {},
  });
  const input = { kind: "key" as const, keys: ["tab"] };
  await port.frame();
  image[40] = image[40]! ^ 1;
  expect(await port.send(input)).toBe(false);
  expect(await port.send(input)).toBe(false);
  expect([sent, tickets]).toEqual([0, 0]);
  await port.frame();
  await port.send(input);
  expect([sent, tickets]).toEqual([1, 0]);
});

const worker = { tool: "delegate", arguments: { assignments: [{ to: "temporary", task: "Check 137 times 13." }] } };
test("the enrolled helper uses arithmetic offline and only searches the owner's screened public topic", async () => {
  const seen: string[] = [];
  const f = await trialFixture(undefined, { lookup: async (subject, _signal, explicit) => {
    if (explicit) seen.push(subject);
    return explicit ? [{ title: "Headline", url: "https://example.org/news", excerpt: "Observed news", published: null }] : null;
  } });
  try {
    const { revision } = await (await f.request("codex-account")).json();
    expect((await f.request("codex-account", { action: "enableWorkspace", revision })).ok).toBe(true);
    f.state.calls = [worker];
    f.state.childCalls = [{ tool: "jit_calculate", arguments: { operation: "multiply", a: 137, b: 13 } }];
    const row = await f.message("Use a subagent to check 137 times 13 offline", "offline", choice);
    expect([row.state,row.code??null,f.state.offers.slice(-2),f.state.successes]).toEqual(["done",null,[["delegate"],["jit_calculate"]],[true,true]]);
    expect(f.state.turns).toBe(2);
    expect(seen).toEqual([]);
    f.state.childCalls = [{ tool: "jit_search", arguments: { focus: "primary" } }];
    const next = await f.message("Use a subagent to research the latest technology news", "public", choice);
    expect([next.state,next.code??null]).toEqual(["done",null]);
    expect(f.state.offers.at(-1)).toEqual(["jit_calculate","jit_search","jit_open","jit_find_in_page"]);
    expect(f.state.turns).toBe(4);
    expect(f.state.publicQueries).toEqual([]);
    expect(seen).toEqual(["research the latest technology news"]);
    expect(f.state.successes).toEqual([true, true, true, true]);
  } finally { await f.close(); }
}, 30000);

test("workspace delegation uses the current guest's scoped reads and does not offer writes or recursion", async () => {
  const { f, script, offers, replies } = await chatFixture(undefined, { tune(options) {
    const host = options.codexChat!;
    const parent = { turns: 1, activeMs: 20000, inputBytes: 60000, outputBytes: 16384, tools: 8 };
    return { ...options, bots: {}, codexChat: { ...host,
      assistant: { reader: { lookup: async () => null }, workspaceReady: () => true, fileResource: "computer" },
      delegation: { parent, child: { ...parent, tools: 0 }, reader: { ...parent, tools: 3 } },
      current(work, binding) { const adoption = host.current(work, binding); return adoption && { ...adoption, parentReserve: parent }; },
    } };
  } });
  try {
    script.calls = [{ tool: "delegate", arguments: { assignments: [{ to: "temporary", task: "List files" }] } }];
    script.childCalls = [{ tool: "ls", arguments: { path: "." } }];
    const result = await f.chat("Use a subagent to list files in the workspace", "subfiles");
    expect({ state: result.state, code: result.code, offers: offers.at(-1)?.toSorted(), results: replies.map(r => r.success) })
      .toEqual({ state: "completed", code: null, offers: ["find", "grep", "jit_calculate", "ls", "read"], results: [true, true] });
    expect(f.vmCalls.filter(op => op === "list")).toHaveLength(1);
    expect(f.vmCalls).not.toContain("spawn");
    script.childCalls = [{ tool: "bash", arguments: { command: "echo forbidden" } }];
    const denied = await f.chat("Use a subagent to list files in the workspace", "subrefused");
    expect(denied.result).toBeNull();
    expect(f.vmCalls).not.toContain("spawn");
  } finally { await f.close(); }
}, 30000);

test("a sixth helper tool attempt cannot spend the parent reserve or dispatch another call", async () => {
  const f = await enrolled();
  try {
    f.state.calls = [worker];
    f.state.childCalls = Array.from({ length: 6 }, () => ({
      tool: "jit_calculate", arguments: { operation: "multiply", a: 137, b: 13 },
    }));
    const row = await f.message("Use a subagent to check 137 times 13 offline", "bounded", choice);
    const db = f.service.conversation.store.db;
    const attempts = db.query(`SELECT tool FROM tool_calls WHERE request_id IN
      (SELECT id FROM requests WHERE json_type(record_json, '$.delegation')='object')`).all();
    expect(attempts).toHaveLength(5);
    expect(f.state.successes).toEqual([true, true, true, true, true, false, true]);
    expect(row.state).toBe("done");
    expect(db.query("SELECT state FROM requests WHERE json_type(record_json, '$.delegation')='object'").get()).toEqual({ state: "completed" });
    expect(f.state.turns).toBe(2);
  } finally { await f.close(); }
}, 20000);

test("automatic help considers only the current task and distinguishes standing work from one-off requests", () => {
  for (const text of ["Hi", "What is a subagent?", "Explain how to create an assistant", "Do not delegate. Compare costs",
    "Compare options yourself", "Summarize this yourself", '> Create a research assistant', '"Review the accounts every week"']) {
    expect(assistantHelp(text)).toBeNull();
  }
  expect(assistantHelp("Review two independent proposals")).toBe("optional");
  expect(assistantHelp("Please polish this paragraph")).toBe("optional");
  expect(assistantHelp("Summarize this bot guide")).toBe("optional");
  expect(assistantHelp("Create an assistant for my accounts")).toBe("ongoing");
  expect(assistantHelp("Review my accounts every month")).toBe("ongoing");
  expect(assistantHelp("Remind me to review my expenses weekly")).not.toBe("ongoing");
});

test("Jit can use a temporary reader without a command, and simple or solo requests start no helper", async () => {
  const f = await enrolled();
  try {
    const catalog = async () => (await (await f.request("bots")).json()).bots;
    const before = await catalog();
    f.state.calls = [worker];
    f.state.childCalls = [{ tool: "jit_calculate", arguments: { operation: "multiply", a: 137, b: 13 } }];
    const row = await f.message("Compare two offline estimates and verify 137 times 13", "compare", choice);
    expect([row.state, row.code ?? null, row.children?.[0]?.state]).toEqual(["done", null, "done"]);
    expect(row.children[0].kind).toBe("temporary");
    expect(f.state.offers.at(-2)).toContain("delegate");
    expect(f.state.offers.at(-2)).not.toContain("propose_bot");
    expect(f.state.offers.at(-1)).toEqual(["jit_calculate"]);
    expect(f.state.successes).toEqual([true,true]);
    expect(await catalog()).toEqual(before);
    f.state.calls = [];
    for (const [id,text] of [["hello", "Hi"], ["solo", "Review this yourself"], ["plain", "Compare the two colors"]] as const) {
      expect((await f.message(text, id, choice)).state).toBe("done");
      expect(f.state.offers.at(-1)?.includes("delegate")).toBe(id === "plain");
    }
    expect(f.state.turns).toBe(5);
  } finally { await f.close(); }
}, 30000);

test("a standing role is drafted in chat, accepted once and reused from the original Jit conversation", async () => {
  const f = await enrolled();
  try {
    const catalog = async () => (await (await f.request("bots")).json());
    const initial = await catalog();
    f.state.calls = [{ tool: "propose_bot", arguments: { name: "Proofreader", responsibility: "Review my copy" } }];
    const draft = await f.message("Review my writing every week", "weekly", choice);
    expect([draft.state, draft.code ?? null, draft.evidence.map((e: { tool: string }) => e.tool)]).toEqual(["done", null, ["propose_bot"]]);
    const pending = await catalog();
    expect(pending.bots).toEqual(initial.bots);
    expect(pending.proposals).toHaveLength(1);
    const card = pending.proposals[0];
    expect(card.source).toEqual({ kind: "chat", conversationId: "conversation", requestId: "weekly" });
    const accepted = await f.request("bots/commands", { contract: "s16-bot-command/v1", requestId: "acceptreviewer",
      kind: "bot.accept", proposalId: card.id, proposalHash: card.proposalHash });
    expect(accepted.ok).toBe(true);
    const peer = (await accepted.json()).bot;
    f.state.calls = [{ tool: "delegate", arguments: { assignments: [{ to: peer.id, task: "Check the opening paragraph" }] } }];
    const result = await f.message("Please polish this paragraph", "review", choice);
    expect([result.state, result.code ?? null, result.children?.[0]?.state, result.children?.[0]?.code ?? null]).toEqual(["done",null,"done",null]);
    expect(result.children[0]).toMatchObject({ kind: "peer", botId: peer.id });
    expect(f.state.offers.at(-1)).toEqual([]);
    expect((await catalog()).proposals).toHaveLength(0);
    expect((await catalog()).bots).toHaveLength(initial.bots.length + 1);
  } finally { await f.close(); }
}, 30000);

test("an unchanged view, stale input or a lost acknowledgement cannot certify a visual task", async () => {
  for (const mode of ["unchanged", "stale", "lost"] as const) {
    let sends = 0;
    const port = visualTools({ tools: [], async close() {}, async cancel() {}, visual: {
      async frame() { return frame(); },
      async send() {
        sends++;
        if (mode === "lost") throw Error("disconnected");
        if (mode === "stale") return false as const;
      },
    } }, {mode:"control",url:null}, "Click the button on the working screen");
    port.bind(() => {});
    port.screenBudget!(5, 300000, () => 40000);
    const call = (args: object) => port.tools[0]!.definition.execute(args, {
      workspace:{root:"/empty",launchCwd:"/empty",extraRoots:[]}, signal:new AbortController().signal,
    });
    await call({action:"screenshot"});
    port.images();
    const input = {action:"click",frame:1,x:10,y:10};
    if (mode === "lost") {
      await expect(call(input)).rejects.toThrow();
      expect(() => port.finish("Done")).toThrow("reconciliation_required");
      expect((await call(input)).isError).toBe(true);
    } else {
      const result = JSON.parse((await call(input)).content);
      if (mode === "unchanged") {
        expect(result).toMatchObject({ status: "sent", changeUnconfirmed: true, guidance: expect.stringContaining("Never repeat") });
        expect((await call({...input, frame:2})).isError).toBe(true);
      } else expect(result.guidance).toBeUndefined();
      expect(port.finish("Done")).toEqual({text:expect.not.stringContaining("Done"),partial:true});
    }
    expect(sends).toBe(1);
    await port.close();
  }
});

test("a classifier cannot upgrade observation, authorize an unrelated task or perform login", () => {
  const control = JSON.stringify({mode:"control",url:null});
  expect(computerPlan(control, "Look at the working screen")?.mode).toBe("observe");
  expect(computerPlan(control, "Do not click on the screen")).toBeNull();
  expect(computerPlan(control, 'Translate "click on the screen"')).toBeNull();
  expect(computerPlan(control, "Hello")).toBeNull();
  expect(computerPlan(control, "Sign in on the working browser")?.mode).toBe("browse");
  expect(computerPlan(control, "Play the game on the desktop")?.mode).toBe("control");
  expect(computerPlan(control, "Play the game if you have permission")).toBeNull();
  expect(computerPlan(control, "เล่นเกมบนหน้าจอ ถ้าแพ้ให้เริ่มใหม่")?.mode).toBe("control");
});

test("an independent check needs a published contribution and cannot spend twice on a duplicate assignment", async () => {
  const f = await enrolled();
  try {
    const task = "Use a subagent to check 137 times 13 offline";
    f.state.calls = [];
    await f.message(task, "omitted", choice);
    const request = (id: string) => f.service.conversation.store.request(id);
    expect(request("omitted").code).toBe("partial_result");
    expect(request("omitted").result).not.toContain("Synthetic answer");
    const assignment = worker.arguments.assignments[0]!;
    f.state.calls = [worker, {tool:"delegate", arguments:{assignments:[{...assignment,task:assignment.task + " "}]}}];
    await f.message(task, "twice", choice);
    expect(request("twice").code).toBe("partial_result");
    expect(f.state.turns).toBe(3);
    expect(f.service.conversation.store.db.query("SELECT count(*) AS n FROM requests WHERE json_type(record_json, '$.delegation')='object'").get()).toEqual({n:1});
  } finally { await f.close(); }
}, 20000);

test("a ticking toolbar permits application input only, never evidence of progress", async () => {
  const display = (tick: number, change = 0, clock = true) => frame(change, pixels => {
    const green = (x: number, y: number) => y * 3841 + 2 + x * 3;
    if (clock) for (const x of [288, 289, 311, 312])
      for (const y of [783, 785, 789, 790, 794]) pixels[green(x, y)] = 170;
    for (const x of [267, 286, 290, 309, 313, 325, 332]) pixels[green(x, 788)] = tick;
  });
  expect(desktopFrameKey(display(1))).toBe(desktopFrameKey(display(2)));
  expect(desktopFrameKey(display(1))).not.toBe(desktopFrameKey(display(2, 1)));
  expect(desktopFrameKey(display(1, 0, false))).not.toBe(desktopFrameKey(display(2, 0, false)));
  let ticks = 0, sent = 0;
  const port = visualPort({ unavailable: async () => null, capture: async () => display(++ticks), send: async () => { sent++; } }, {
    ticket: () => ({ current() {}, end() {} }), signal: new AbortController().signal, check() {}, input() {}, output() {},
  });
  const first = await port.frame();
  expect(port.frameKey!(first)).toBe(desktopFrameKey(first));
  expect(port.frameKey!(display(3, 1))).not.toBe(desktopFrameKey(first));
  await port.send({kind:"move",x:100,y:425});
  await port.frame();
  expect(await port.send({kind:"move",x:324,y:788})).toBe(false);
  expect(sent).toBe(1);
});

test("a post-input frame is consumed once and an unmet goal stays partial", async () => {
  let frames = 0;
  const tools = visualTools({ tools: [], async close() {}, async cancel() {}, visual: {
    async frame() { frames++; return frame(); },
    async send() { return { sent: true, frame: frame(40) }; },
  } }, {mode:"control",url:null}, "Move on the desktop");
  tools.bind(() => {});
  tools.screenBudget!(6, 200000, () => 30000);
  const call = (args: object) => tools.tools[0]!.definition.execute(args,
    { workspace:{root:"/empty",launchCwd:"/empty",extraRoots:[]}, signal:new AbortController().signal });
  await call({action:"screenshot"}); tools.images();
  const reply = await call({action:"scroll",frame:1,x:100,y:100,delta:4});
  expect(JSON.parse(reply.content)).toMatchObject({action:"scroll",status:"sent",frame:2,changeUnconfirmed:false});
  expect(frames).toBe(1);
  expect(tools.finish("Goal: No")).toEqual({text:"Goal: No",partial:true});
  expect(tools.finish("[PARTIAL] Two moves left.")).toEqual({text:"Two moves left.",partial:true});
  expect(screenShortfall("Goal achieved: yes")).toBeUndefined();
  await tools.close();
});

test("a static read uses a journalled initial image and keeps the image out of text and evidence", async () => {
  const {f, config, script, prompts, initialImages, replies, inputs} = await screenFixture();
  const bash = { tool: "bash", arguments: { command: "printf composed" } };
  const shot = { tool: "computer_use", arguments: { action: "screenshot" } };
  const read = "Use CLI and Computer Use to read the visible screen then calculate the total using Python.";
  try {
    config.computer.mode = "observe";
    script.calls = [bash];
    const row = await f.chat(read, "attached");
    expect(row).toMatchObject({ state: "completed", code: null, toolCalls: 2, checks: ["command_exit"] });
    expect(initialImages).toEqual([0,1]);
    expect(prompts.at(-1)).toMatchObject({instruction: expect.stringContaining("Frame 1 is attached")});
    expect(JSON.stringify([prompts,row,f.service.conversation.store.evidence(row.receipt.requestId)])).not.toContain("base64");
    expect(replies.length).toBe(1);
    script.calls = [shot,bash];
    expect((await f.chat(read, "redundant")).toolCalls).toBe(3);
    expect(replies.at(-2)!.contentItems).toHaveLength(1);
    expect(JSON.parse(replies.at(-2)!.contentItems[0]!.text!)).toMatchObject({frame:2,reuseImageFromFrame:1});
    script.calls = [bash,shot];
    expect((await f.chat("Use CLI and Computer Use to read the visible screen after computing the total with Python.", "ordered")).code).toBeNull();
    expect(initialImages.slice(-2)).toEqual([0,0]);
    expect(replies.at(-1)!.contentItems).toHaveLength(2);
    script.calls = [];
    expect((await f.chat(read, "uncomputed")).code).toBe("partial_result");
    expect(inputs).toHaveLength(0);
  } finally { await f.close(); }
},20000);

test("a passive duplicate is checked afresh, advances the frame and never suppresses a changed image or an input receipt", async () => {
  let color = 0, captures = 0, inputs = 0;
  const port = visualTools({ tools: [], async close() {}, async cancel() {}, visual: {
    frameKey: () => "application-only",
    async frame() { captures++; return frame(color); }, async send() { inputs++; },
  } }, { mode: "control", url: null }, "Click the displayed item.");
  port.bind(() => {});
  port.screenBudget!(7, 500000, () => 90000);
  const call = async (args: object) => {
    const r = await port.tools[0]!.definition.execute(args,
      {workspace:{root:"/empty",launchCwd:"/empty",extraRoots:[]},signal:new AbortController().signal});
    return {value:r.isError ? null : JSON.parse(r.content as string), count:port.images().length};
  };
  try {
    const shot = { action:"screenshot" };
    expect((await call(shot)).count).toBe(1);
    expect(await call(shot)).toMatchObject({count:0,value:{frame:2,reuseImageFromFrame:1}});
    expect(await call(shot)).toMatchObject({count:0,value:{frame:3,reuseImageFromFrame:1}});
    const click = { action:"click", x:3, y:5, frame:1 };
    expect((await call(click)).value).toBeNull();
    expect(inputs).toBe(0);
    color = 100;
    expect(await call(shot)).toMatchObject({count:1,value:{frame:4}});
    expect(await call({...click,frame:4})).toMatchObject({count:1,value:{status:"sent",frame:5}});
    expect(await call(shot)).toMatchObject({count:0,value:{frame:6,reuseImageFromFrame:5}});
    expect((await call(shot)).value).toBeNull();
    expect([captures,inputs]).toEqual([6,1]);
    expect(port.finish("Done").partial).toBe(true);
  } finally { await port.close(); }
});

test("repeated screenshots expose unchanged pixels and measured time capacity without granting extra calls", async () => {
  let ms = 90000;
  const port = visualTools({ tools: [], async close() {}, async cancel() {}, visual: {
    async frame() { return frame(); }, async send() { throw Error("observation only"); },
  } }, { mode: "observe", url: null }, "Read the working screen");
  port.bind(() => {});
  port.screenBudget!(8, 500000, () => ms);
  const shot = async () => {
    const result = await port.tools[0]!.definition.execute({action:"screenshot"},
      { workspace:{root:"/empty",launchCwd:"/empty",extraRoots:[]}, signal:new AbortController().signal });
    port.images();
    return JSON.parse(result.content);
  };
  expect((await shot()).estimatedSteps).toBeUndefined();
  ms = 70000;
  expect(await shot()).toMatchObject({unchanged:true,remaining:6,secondsLeft:55,estimatedSteps:2});
  ms = 30000;
  expect(await shot()).toMatchObject({remaining:5,estimatedSteps:0});
  expect(port.checks?.()).toEqual([]);
  await port.close();
});

test("a stop condition cannot turn a start condition into screen authority or public research", async () => {
  const control = JSON.stringify({ mode: "control", url: null });
  expect(computerPlan(control, "Play this game on the desktop. Stop when you win.")?.mode).toBe("control");
  for (const text of ["Play this game when ready and stop when you win", "Play the game and stop when you have permission",
    "Play the game if authorized. Stop when you lose.", "Play the game. Stop when you win, then click a link."]) {
    expect(computerPlan(control, text)).toBeNull();
  }
  let searches = 0;
  const { f, config } = await chatFixture(undefined, { tune(options) {
    return { ...options, computers: { idleStopMs: 1800000, sweepMs: 0 }, screen: {}, codexChat: { ...options.codexChat!, screenImages: () => true,
      assistant: { reader: { lookup: async () => { searches++; return null; } }, fileResource: "computer", workspaceReady: () => true } } };
  } });
  try {
    config.computer.mode = "control";
    const row = await f.chat("Play the game on the working computer when I approve. Use the latest screenshot.", "conditional");
    expect(row).toMatchObject({ state: "held", code: "owner_start_required", result: null });
    expect([config.launches, searches, f.vmCalls.length]).toEqual([0, 0, 0]);
  } finally { await f.close(); }
});

test("read-only screen text retains native detail within the provider image ceiling", async () => {
  const image = frame(0, pixels => {
    for (let y = 0; y < 800; y++) for (let x = 0; x < 1280; x++) {
      const i = y * (1280 * 3 + 1) + 1 + x * 3;
      const ink = y % 16 < 9 && (x % 9 === 3 || x % 9 === 6);
      pixels[i] = pixels[i + 1] = pixels[i + 2] = ink ? 0 : 255;
    }
  });
  const port = visualTools({ tools: [], async close() {}, async cancel() {},
    visual: { async frame() { return image; }, async send() { throw Error("unexpected input"); } },
  }, { mode: "observe", url: null }, "Read the text on this screen");
  port.bind(() => {});
  port.screenBudget!(2, 40000, () => 40000);
  try {
    const reply = await port.tools[0]!.definition.execute({ action: "screenshot" }, {
      workspace: { root: "/empty", launchCwd: "/empty", extraRoots: [] }, signal: new AbortController().signal,
    });
    expect(JSON.parse(reply.content as string)).toMatchObject({ width: 1280, height: 800, exactColors: false });
    const [url] = port.images();
    expect(url).toStartWith("data:image/png;base64,");
    expect(url!.length).toBeLessThanOrEqual(32768);
    expect(Buffer.from(url!.split(",")[1]!, "base64").readUInt32BE(16)).toBe(1280);
    expect(port.images()).toEqual([]);
    expect(reply.content).not.toContain("base64");
  } finally { await port.close(); }
});

test("mixed calculations preserve small text and bind the next click to the returned native dimensions", async () => {
  const sent: unknown[] = [];
  const port = visualTools({ tools: [], async close() {}, async cancel() {},
    visual: { async frame() { return frame(sent.length * 100); }, async send(input) { sent.push(input); } },
  }, { mode: "control", url: null }, "Use CLI and Computer Use to check prices and click the selected row.", true);
  port.bind(() => {});
  port.screenBudget!(3, 100000, () => 50000);
  try {
    for (const args of [{ action: "screenshot" }, { action: "click", frame: 1, x: 1205, y: 720 }]) {
      const reply = await port.tools[0]!.definition.execute(args, {
        workspace: { root: "/empty", launchCwd: "/empty", extraRoots: [] }, signal: new AbortController().signal,
      });
      expect(JSON.parse(reply.content as string)).toMatchObject({ width: 1280, height: 800 });
      const [url] = port.images();
      expect(url).toStartWith("data:image/png;base64,");
      expect(url!.length).toBeLessThanOrEqual(32768);
      expect(reply.content).not.toContain("base64");
    }
    expect(sent).toEqual([expect.objectContaining({ kind: "click", x: 1205, y: 720 })]);
  } finally { await port.close(); }
});

test("one personal request plans in the placed guest and acts through a fresh visual receipt", async () => {
  const { f, script, offers, config, replies, inputs, prompts } = await screenFixture();
  try {
    config.computer.mode = "control";
    const shot = { tool: "computer_use", arguments: { action: "screenshot" } };
    const click = { tool: "computer_use", arguments: { action: "click", x: 200, y: 220, frame: 1 } };
    const compute = { tool: "python_plan", arguments: { frame: 1, source: "print('left')" } };
    script.calls = [compute, shot, click, compute, click];
    const row = await f.chat("Use Python to plan on the working screen. Click only one numbered tile per step.", "mixed");
    expect([row.state, row.code, row.checks]).toEqual(["completed", null, ["command_exit", "screen_change"]]);
    expect(offers).toEqual([[], ["computer_use", "python_plan"]]);
    expect(JSON.stringify(prompts.at(-1))).toContain("same task");
    expect(replies.map(r => r.success)).toEqual([false, true, false, true, true]);
    expect(replies[3]!.contentItems[0]!.text).toContain('"proposal":"composed"');
    expect(f.vmCalls.filter(op => op === "init" || op === "spawn")).toEqual(["init", "spawn"]);
    expect(inputs).toHaveLength(1);
    script.calls = [shot, click];
    const skipped = await f.chat("Play the game on the screen using Python to plan", "skipped");
    expect(skipped.code).toBe("partial_result");
    expect(inputs).toHaveLength(1);
    await f.chat("Play the puzzle game on the screen using clicks only, no scripts", "manual");
    expect(offers.at(-1)).toEqual(["computer_use"]);
    expect(inputs).toHaveLength(2);
    config.computer.mode = "observe";
    script.calls = [shot];
    await f.chat("Read the Python text on the working screen", "watch");
    expect(offers.at(-1)).toEqual(["computer_use"]);
  } finally { await f.close(); }
}, 20000);

test("planning shares screen time and slots, ignores raw stdout claims and invalidates stale proposals", async () => {
  const ctx = { workspace: { root: "/empty", launchCwd: "/empty", extraRoots: [] }, signal: new AbortController().signal };
  let ms = 60000, commands = 0, inputs = 0;
  const port = visualTools({ tools: [{ access: "reversible_write", definition: {
    name: "bash", effect: "mutating", execution: "exclusive", description: "fixture", inputSchema: {},
    async execute(value) {
      expect(value).toMatchObject({ timeout: 5000, command: expect.stringContaining("/usr/bin/python3 -ISBu") });
      commands++;
      return { content: "Exit code: 0", details: { exitCode: commands === 1 ? 1 : 0, stdout: "right", stderr: "", truncated: false } };
    },
  } }], async close() {}, async cancel() {}, visual: {
    async frame() { return frame(); }, async send() { inputs++; return { sent: false, frame: frame(11) }; },
  } }, { mode: "control", url: null }, "Play the game on the working screen using Python to plan");
  port.bind(() => {});
  port.screenBudget!(12, 300000, () => ms);
  const screen = (args: object) => port.tools[0]!.definition.execute(args, ctx);
  const plan = (args: object) => port.tools[1]!.definition.execute(args, ctx);
  const one = { frame: 1, source: "print(1)" }, two = { frame: 1, source: "print(2)" };
  const action = { frame: 1, action: "key", key: "right" };
  await screen({ action: "screenshot" }); port.images();
  for (const invalid of [{ ...one, command: "bad" }, { ...one, frame: 2 }, { ...one, source: "x".repeat(6145) }])
    expect((await plan(invalid)).isError).toBe(true);
  expect(commands).toBe(0);
  expect((await plan(one)).isError).toBe(true);
  expect((await plan(one)).isError).toBe(true);
  expect((await screen(action)).isError).toBe(true);
  expect(inputs).toBe(0);
  expect((await plan(two)).isError).toBe(false);
  const stale = await screen(action);
  expect(JSON.parse(stale.content)).toMatchObject({ status: "stale, input NOT sent", next: "python_plan", remaining: 3 });
  expect((await screen({ ...action, frame: 2 })).isError).toBe(true);
  ms = 13000;
  expect((await plan({ ...two, frame: 2 })).isError).toBe(true);
  expect([commands, inputs]).toEqual([2, 1]);
  expect(port.finish("Done").partial).toBe(true);
  expect(port.checks!()).toEqual([]);
  await port.close();
});

test("an unsettled guest computation cannot be replayed or followed by screen input", async () => {
  let calls = 0;
  const port = visualTools({ tools: [{ access: "reversible_write", definition: {
    name: "bash", effect: "mutating", execution: "exclusive", description: "fixture", inputSchema: {},
    async execute() { calls++; throw Error("disconnect"); },
  } }], async close() {}, async cancel() {}, visual: {
    async frame() { return frame(); }, async send() { throw Error("unexpected input"); },
  } }, { mode: "control", url: null }, "Solve the puzzle on the screen");
  port.bind(() => {});
  port.screenBudget!(8, 300000, () => 60000);
  const ctx = { workspace: { root: "/empty", launchCwd: "/empty", extraRoots: [] }, signal: new AbortController().signal };
  await port.tools[0]!.definition.execute({ action: "screenshot" }, ctx);
  const compute = () => port.tools[1]!.definition.execute({ frame: 1, source: "print(1)" }, ctx);
  await expect(compute()).rejects.toThrow("disconnect");
  expect((await compute()).isError).toBe(true);
  expect((await port.tools[0]!.definition.execute({ action: "key", frame: 1, key: "right" }, ctx)).isError).toBe(true);
  expect(calls).toBe(1);
  expect(port.effectsKnown()).toBe(false);
  expect(() => port.finish("Done")).toThrow("reconciliation_required");
  await port.close();
});

test("a single admitted turn alternates a guest command, verified UI input and CSV readback", async () => {
  const { f, script, offers, config, prompts, replies, inputs } = await screenFixture();
  const bash = { tool:"bash", arguments:{command:"printf composed"} };
  const shot = {tool:"computer_use",arguments:{action:"screenshot"}};
  const click = {tool:"computer_use",arguments:{action:"click",frame:1,x:100,y:100}};
  const write = {tool:"write",arguments:{path:"orders.csv",content:"orders\n12"}};
  const read = {tool:"read",arguments:{path:"orders.csv"}};
  const task = "Run Python in the VM CLI, use Computer Use to click the working screen, then run Python again and create file orders.csv. Read it back.";
  try {
    config.computer.mode = "control";
    script.calls = [bash,shot,click,{tool:"bash",arguments:{command:"printf verified"}},write,read];
    const row = await f.chat(task, "both");
    expect([row.state,row.code]).toEqual(["completed",null]);
    expect(new Set(row.checks)).toEqual(new Set(["command_exit","screen_change","file_readback"]));
    expect(replies.map(r=>r.success)).toEqual([true,true,true,true,true,true]);
    expect(offers[0]).toEqual([]);
    expect(offers[1]).toContain("bash");
    expect(offers[1]).not.toContain("computer_browser");
    expect(offers[1]).not.toContain("file_create");
    expect(f.vmCalls.filter(op=>op==="init"||op==="spawn")).toEqual(["init","spawn","spawn"]);
    expect(inputs).toHaveLength(1);
    expect(prompts.at(-1)?.history).toEqual([]);
    expect(prompts).toHaveLength(2);
    script.calls = [bash,shot,click,write];
    expect((await f.chat(task, "missingread")).code).toBe("partial_result");
    script.calls = [bash];
    expect((await f.chat(task, "missingui")).code).toBe("partial_result");
    script.calls = [shot,click];
    expect((await f.chat(task, "missingcli")).code).toBe("partial_result");
    config.computer.mode = "other";
    expect((await f.chat(task, "missboth")).code).toBe("material_ambiguity");
    expect(offers.at(-1)).toEqual([]);
  } finally { await f.close(); }
},30000);

test("a conditional result label permits only the explicit literal and End, not arbitrary input", async () => {
  const { f, script, offers, config, inputs, replies } = await screenFixture();
  try {
    config.computer.mode = "control";
    const message = 'Use Computer Use on the working screen. Press End and append only "HOLD" after STATE= if any SKU falls below reserve, otherwise append only "READY".';
    script.calls = [
      {tool:"computer_use",arguments:{action:"screenshot"}},
      {tool:"computer_use",arguments:{action:"click",frame:1,x:100,y:100}},
      {tool:"computer_use",arguments:{action:"type",frame:1,text:"READY"}},
    ];
    const result = await f.chat(message,"label");
    expect([result.state,result.code]).toEqual(["completed",null]);
    expect(replies.map(r=>r.success)).toEqual([true,false,true]);
    expect(offers.at(-1)).toEqual(["computer_use"]);
    expect(inputs).toHaveLength(1);
    for (const condition of ["If I approve, ", "When the owner is ready, "]) {
      expect(computerPlan(JSON.stringify(config.computer),condition+message)).toBeNull();
    }
  } finally { await f.close(); }
},20000);

test("explicit owner data can be reused in the same VM scope without replaying a command", async () => {
  const { f, script, prompts, offers } = await screenFixture();
  try {
    script.calls = [{tool:"bash",arguments:{command:"printf computed"}}];
    const source = "Run Python in the VM CLI for R19. Read input (A,B,cost) in order: (1,2,5) (2,3,4). One-time fee per used group: 8 for rows 1-2. Source-only instruction.";
    expect((await f.chat(source,"table")).code).toBeNull();
    const follow = "Run Python in the VM CLI using the previous R19 rows and rates with a new limit.";
    expect((await f.chat(follow,"recalc")).code).toBeNull();
    const info = prompts.at(-1)!;
    expect(info.history).toEqual([]);
    expect(info.data).toMatchObject({priorTable:{authority:"none",rows:[[1,2,5],[2,3,4]],rates:[{amount:8,firstRow:1,lastRow:2}],perUsedGroup:true}});
    expect(JSON.stringify(info)).not.toContain("Source-only");
    await f.chat("Run Python in the working VM CLI and create file check.csv using write. Read it back.","vmcsv");
    expect(offers.at(-1)).toContain("write");
    expect(offers.at(-1)).not.toContain("file_create");
    expect(prompts.at(-1)!.data).not.toHaveProperty("priorTable");
  } finally { await f.close(); }
},20000);

test("an authorized CLI can compute a literal status, while unrelated file readback or encoded pixels cannot certify a result", async () => {
  const {f,script,config,offers,inputs}=await screenFixture();
  const shot={tool:"computer_use",arguments:{action:"screenshot"}};
  const type={tool:"computer_use",arguments:{action:"type",frame:1,text:"HIGH"}};
  const bash={tool:"bash",arguments:{command:"printf composed"}};
  try {
    config.computer.mode="control";
    script.calls=[shot,bash,type];
    const status='Use Computer Use and CLI on the working screen. Type "HIGH" if total exceeds 20, otherwise type "LOW".';
    const result=await f.chat(status,"mixedlabel");
    expect([result.state,result.code]).toEqual(["completed",null]);
    expect(offers.at(-1)).toContain("bash");
    expect(offers.at(-1)).not.toContain("write");
    expect(inputs).toHaveLength(1);
    script.calls=[shot,bash,type,{tool:"write",arguments:{path:"other.csv",content:"wrong"}},{tool:"read",arguments:{path:"other.csv"}}];
    expect((await f.chat('Use CLI and Computer Use on the working screen. Type "HIGH" and write total.csv in the VM.',"wrongname")).code).toBe("partial_result");
    config.reply="data:image/png;base64,"+"a".repeat(700);
    script.calls=[shot,bash,type];
    const block=await f.chat(status,"encoded");
    expect(block.code).toBe("disclosure_nonreleasable");
    expect(block.result).toBeFalsy();
  } finally {await f.close();}
},20000);

test("current CSV rows reach one CLI command or a combined turn without changing the next offer", async () => {
  const { f, script, offers, config, prompts, inputs } = await screenFixture();
  const csv = "Run Python in the VM CLI to sum the n column in this CSV.\n```csv\nsku,n\nA,3\nB,9\n```";
  const calculate = {tool:"python_table",arguments:{source:"print(sum(int(r['n']) for r in rows))"}};
  try {
    config.computer.mode = "control";
    script.calls = [calculate];
    expect(await f.chat(csv, "tablecli")).toMatchObject({
      state:"completed", code:null, checks:["command_exit"], toolCalls:1,
    });
    expect(offers.at(-1)).toContain("python_table");
    expect(offers.at(-1)).not.toContain("computer_use");
    expect(JSON.stringify(prompts.at(-1))).toContain("bound to rows");
    expect(JSON.stringify(prompts.at(-1))).toContain("Use python_table first");
    script.calls = [calculate, {tool:"computer_use",arguments:{action:"screenshot"}},
      {tool:"computer_use",arguments:{action:"click",frame:1,x:100,y:100}}];
    const row = await f.chat("Use CLI and Computer Use to click the working screen. " + csv, "tableboth");
    expect([row.state, row.code, row.toolCalls]).toEqual(["completed", null, 3]);
    const instructions = JSON.stringify(prompts.at(-1));
    expect(instructions).toContain("read those values before computing");
    expect(instructions).toContain("unless the owner specified another order");
    expect(instructions).not.toContain("Use python_table first");
    expect(new Set(row.checks)).toEqual(new Set(["command_exit", "screen_change"]));
    expect(inputs).toHaveLength(1);
    expect(f.vmCalls.filter(op => op === "spawn")).toHaveLength(2);
    script.calls = [{tool:"bash",arguments:{command:"printf done"}}];
    await f.chat("Run Python in the VM CLI to compute 3 + 7", "plaincli");
    expect(offers.at(-1)).not.toContain("python_table");
    expect(offers.at(-1)).toContain("bash");
  } finally { await f.close(); }
}, 20000);

test("an affirmative read can forbid changes without admitting any input", async () => {
  const {f, config, script, initialImages, inputs, offers} = await screenFixture();
  try {
    config.computer.mode = "observe";
    script.calls = [];
    for (const [key, text] of [
      ["observeonly", "\u0e14\u0e39\u0e2b\u0e19\u0e49\u0e32\u0e08\u0e2d VM \u0e43\u0e2b\u0e49\u0e2b\u0e19\u0e48\u0e2d\u0e22 \u0e23\u0e27\u0e21\u0e01\u0e35\u0e48\u0e0a\u0e34\u0e49\u0e19 \u0e44\u0e21\u0e48\u0e15\u0e49\u0e2d\u0e07\u0e41\u0e01\u0e49\u0e2b\u0e19\u0e49\u0e32\u0e08\u0e2d"],
      ["readstill", "Read the VM screen. Do not change the screen."],
    ] as const) {
      const row = await f.chat(text, key);
      expect(row).toMatchObject({ state: "completed", code: null, toolCalls: 1 });
      expect(initialImages.slice(-2)).toEqual([0,1]);
    }
    for (const text of ["Do not read the VM screen", "Read the screen only after approval. Do not change the screen.", "\u0e44\u0e21\u0e48\u0e15\u0e49\u0e2d\u0e07\u0e14\u0e39\u0e2b\u0e19\u0e49\u0e32\u0e08\u0e2d VM"]) {
      await f.chat(text, "negative" + initialImages.length);
      expect(offers.at(-1)).not.toContain("computer_use");
    }
    expect(inputs).toEqual([]);
  } finally { await f.close(); }
}, 15000);

test("screen reads retain the full instruction and preserve uncertainty about required identifiers", async () => {
  const {f, config, script, prompts, inputs, initialImages} = await screenFixture();
  try {
    config.computer.mode = "observe";
    script.calls = [];
    const read = "Read the VM screen and total the visible itinerary costs. Reply here. [OPS R12]";
    expect((await f.chat(read, "tracking")).code).toBeNull();
    expect(prompts.at(-1)).toMatchObject({owner: read, instruction: expect.stringContaining("detached tracking tag")});
    config.reply = "[PARTIAL] The requested reference is not visible.";
    const exact = "Read the VM screen and total the costs on itinerary [OPS R12].";
    expect((await f.chat(exact, "required")).code).toBe("partial_result");
    expect(prompts.at(-1)).toMatchObject({owner: exact, instruction: expect.stringContaining("require that exact identifier")});
    expect(initialImages).toEqual([0,1,0,1]);
    expect(inputs).toEqual([]);
  } finally { await f.close(); }
}, 15000);

test("an actual screen read plus owner data needs no terminal vocabulary or ambient guest tools",async()=>{
  const {f,script,offers,config,inputs,initialImages}=await screenFixture();
  try {
    config.computer.mode="observe";
    script.calls=[{tool:"python_table",arguments:{source:"print(len(rows))"}}];
    const task="Read the working screen and compare the total with this CSV.\n\x60\x60\x60csv\nitem,n\nA,3\nB,9\n\x60\x60\x60";
    const row=await f.chat(task,"readcompare");
    expect(offers.at(-1)?.toSorted()).toEqual(["computer_use","python_table"]);
    expect(row).toMatchObject({state:"completed",code:null,toolCalls:2});
    const inventory = task.replace("working screen and compare the total with this CSV", "VM screen and calculate stock after these shipments. Use this CSV");
    expect(await f.chat(inventory,"stock")).toMatchObject({state:"completed",code:null,toolCalls:2});
    expect(initialImages.slice(-2)).toEqual([0,1]);
    expect(inputs.length).toBe(0);
  } finally {await f.close()}
},15000);
