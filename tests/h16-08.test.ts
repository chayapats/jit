import { afterEach, expect, test } from "bun:test";
import { chatFixture } from "./fixtures/h16-chat";
import { binaryRuntime, fixtureImage } from "./fixtures/s16-binary";
import { calendar } from "./fixtures/s15-effects";
import type { S15CompositionOptions } from "../src/s15/composition";
import type { FileUpload } from "../src/s16/files/types";

const clean: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of clean.splice(0)) await close(); });

async function setup(tune?: (options: S15CompositionOptions) => S15CompositionOptions, tools = 10) {
  const fixture = await chatFixture(undefined, { tools, tune(options) {
    const rule = options.proposedPolicy!.rules[0]!;
    if (!rule.adapters.includes("s16_files")) rule.adapters.push("s16_files");
    if (!rule.operations.includes("artifact_create")) rule.operations.push("artifact_create");
    const base = { ...options, files: { memory: true } };
    return tune?.(base) ?? base;
  } });
  const { f, config, script } = fixture;
  clean.push(() => f.close());
  const url = f.recordService.origin + "/records/document";
  const navigate = { tool: "protected_browser", arguments: { kind: "navigate", generation: 2, url } };
  const read = { tool: "protected_browser", arguments: { kind: "read", generation: 3 } };
  config.intent = "execute";
  script.access = "reversible_write";
  script.resources = ["computer", "account"];
  const findings = { findings: [{ source: 1, quote: "Before" }], assessment: "The plan is ready to review." };
  const create = { tool: "file_create", arguments: findings };
  config.reply = "I published this publicly. https://invented.invalid/";
  script.calls = [navigate, read, create];
  async function upload(text: string | Uint8Array = "Delivery: Friday.") {
    const pending = await (await f.request("/api/s16/client/conversations/conversation/uploads", "POST", {
      requestId: "upload", conversationId: "conversation", name: typeof text === "string" ? "notes.txt" : "photo.png", bytes: Buffer.byteLength(text),
      sha256: new Bun.CryptoHasher("sha256").update(text).digest("hex"),
    })).json() as FileUpload;
    const ready = await (await f.raw("/api/s16/client/uploads/" + pending.id + "/bytes", typeof text === "string" ? text : new Uint8Array(text).buffer)).json() as FileUpload;
    expect(ready.state).toBe("ready");
    const { id, sha256 } = ready.receipt!;
    const send = async (message: string) => {
      const response = await f.request("/api/s16/client/conversations/conversation/messages", "POST", {
        contract: "s16-conversation/v2", requestId: "research", conversationId: "conversation",
        continuation: null, text: message, files: [{ id, sha256 }],
      });
      expect(response.status).toBe(202);
      await f.service.conversation.drain();
      return f.service.conversation.view(f.owner, "research");
    };
    return { id, send, file: { tool: "file_read", arguments: { id, offset: 0 } } };
  }
  return { ...fixture, url, navigate, read, create, findings, upload };
}

test("protected page and selected bytes produce one real, downloadable report with guarded source links", async () => {
  const { f, script, replies, offers, prompts, snapshot, navigate, read, create, upload, url } = await setup();
  const { id, file, send } = await upload();
  create.arguments.findings.push({ source: 2, quote: "Delivery: Friday." });
  script.calls = [navigate, read, file, create];
  const row = await send("Research the plan and notes and create a downloadable report.");
  expect(row).toMatchObject({ state: "completed", code: null, toolCalls: 4 });
  expect(offers[0]).toEqual([]);
  expect(offers[1]).toEqual(["file_inputs", "file_read", "file_create", "protected_browser"]);
  expect(JSON.stringify(prompts[0])).not.toContain("Delivery: Friday.");
  expect(JSON.stringify(replies)).toContain("Delivery: Friday.");
  expect(row.result).toContain(url);
  expect(row.result).toContain("Delivery: Friday.");
  expect(row.result).not.toContain("invented");
  expect(row.evidence.find(e => e.tool === "file_read")?.content).not.toContain("Friday");
  const artifact = row.artifacts![0]!;
  const path = "/api/s16/client/requests/research/artifacts/" + artifact.id;
  const response = await f.request(path);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe(row.result!);
  expect((await snapshot()).conversation.rows[0].files.artifacts).toHaveLength(1);
  await f.reopen();
  expect((await f.request(path)).status).toBe(200);
  await f.request("/api/s16/client/uploads/" + id + "/withdraw", "POST", {});
  expect((await f.request(path)).status).toBe(409);
  expect(f.service.conversation.view(f.owner, "research")).toMatchObject({ result: null, artifacts: [], evidence: [] });
  expect(f.modelPrompts).toEqual([]);
  expect(f.vmCalls).toEqual([]);
});

test("a report from an observed page needs no dummy attachment and loses access on source withdrawal", async () => {
  const { f, url } = await setup();
  const row = await f.chat("Research the plan and create a report.", "web");
  expect(row).toMatchObject({ state: "completed", code: null });
  const path = "/api/s16/client/requests/web/artifacts/" + row.artifacts![0]!.id;
  expect(await (await f.request(path)).text()).toContain(url);
  await f.reopen();
  f.dataSources.find(source => source.resource.id === "account")!.active = false;
  expect((await f.request(path)).status).toBe(409);
  expect(f.service.conversation.view(f.owner, "web").result).toBeNull();
});

test("page navigation alone and invented quotes cannot ground a claim", async () => {
  for (const quote of ["Before", "invented text"]) {
    const { f, config, script, navigate, read } = await setup();
    config.intent = "inspect"; script.resources = ["account"]; script.access = "read";
    script.calls = quote === "Before" ? [navigate] : [navigate, read];
    config.reply = JSON.stringify({ findings: [{ source: 1, quote }], assessment: "" });
    expect(await f.chat("Read the plan")).toMatchObject({ state: "held", result: null });
  }
});

test("a held calendar disclosure keeps the report and an exact separate card without a provider success claim", async () => {
  const { f, script, upload, snapshot } = await setup();
  const { file, send } = await upload();
  f.recipientApprovals.splice(f.recipientApprovals.findIndex(a => a.recipient.id === "google_service"), 1);
  script.resources = ["computer", "repo"]; script.access = "effect";
  script.calls = [file, { tool: "file_create", arguments: { findings: [{ source: 1, quote: "Friday" }], assessment: "" } },
    { tool: "calendar_edit", arguments: calendar() }];
  const row = await send("Turn these notes into a brief and update my calendar.");
  expect(row).toMatchObject({ state: "completed", code: "partial_result" });
  expect(row.artifacts).toHaveLength(1);
  expect(row.result).toContain("Waiting for your review");
  expect(row.result).not.toContain("published");
  expect(row.slips.find(s => s.state === "pending")!.action.disclosure?.recipients[0]?.id).toBe("google_service");
  expect((await snapshot()).conversation.rows[0].state).toBe("partial");
  expect(f.google.mutationCalls).toBe(0);
  const pending = row.slips.find(s => s.state === "pending")!.action;
  await f.reopen();
  await f.request("/api/s16/client/uploads/" + row.fileInputs![0]!.id + "/withdraw", "POST", {});
  expect(f.service.conversation.view(f.owner, "research").slips).toEqual([]);
  await f.request("/api/s16/client/conversations/conversation/decisions", "POST", {
    contract: "s15-conversation-decision/v1", conversationId: "conversation", requestId: "late",
    decision: "approve", action: { id: pending.id, revision: pending.revision, actionHash: pending.actionHash },
  });
  await f.service.conversation.drain();
  expect(f.google.mutationCalls).toBe(0);
});

async function connected(padding = "") {
  const methods: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    methods.push(request.method);
    if (request.method === "POST") return new Response("not accepted", { status: 422 });
    return Response.json({ result: "Jasper launches in March" + padding });
  } });
  clean.push(async () => { server.stop(true); });
  const { connect } = await import("node:net");
  const w = await setup(options => ({ ...options, connections: { vault: options.vm.managementVault!, network: {
    allowHttp: true, resolve: async () => [{ address: "93.184.215.14", family: 4 }],
    connect: () => connect({ host: "127.0.0.1", port: server.port! }),
  } } }));
  const { f, script, config } = w;
  async function command(value: object) {
    const response = await f.request("/api/s16/client/connections/commands", "POST", {
      contract: "s16-connection-command/v1", requestId: crypto.randomUUID(), ...value,
    });
    const body = await response.json() as import("../src/s16/connections/types").ConnectionReceipt;
    expect(response.status).toBe(200);
    return body.source!;
  }
  const document = JSON.stringify({ openapi: "3.0.3", info: { title: "Catalog", version: "1" },
    servers: [{ url: "http://catalog.example.com:" + server.port + "/v1" }], paths: {
      "/search": { get: { operationId: "search", parameters: [{ name: "q", in: "query", required: true, schema: { type: "string" } }] } },
      "/entries": { post: { operationId: "createEntry", requestBody: { required: true, content: { "application/json": {
        schema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
      } } } } },
      "/off": { get: { operationId: "off" } },
    } });
  const added = await command({ kind: "source.add", sourceKind: "openapi", label: "Catalog", endpoint: "",
    auth: { kind: "none" }, document, origin: null });
  const review = (expectedRevision: number) => command({ kind: "source.review", sourceId: added.id,
    expectedRevision, catalogHash: added.catalogHash, decisions: { search: "read", createEntry: "change", off: "off" } });
  const source = await review(added.revision);
  const record = f.service.connections!.record(source.id)!;
  const policy = structuredClone(f.policyInput);
  policy.resources.push(record.resource); policy.recipients.push(record.recipient);
  const rule = policy.rules[0]!;
  rule.resources.push(record.resource); rule.recipients.push(record.recipient);
  rule.adapters.push("s16_source"); rule.operations.push("source_call");
  f.service.policy.owner.install(f.owner, "connect", 1, policy);
  f.service.team.register(f.owner, "source", 0, { ...record.resource, contract: "s15-team-resource/v1", label: "Catalog",
    kind: "account", scope: { kind: "team" }, purposes: ["purpose"], allowedBots: null, deniedBots: [],
    operations: ["read", "write"], active: true, coordinationKey: source.id });
  for (const approval of f.recipientApprovals) if (approval.recipient.id === "provider") approval.resources = policy.resources;
  f.recipientApprovals.push({ recipient: record.recipient, purpose: policy.purposes[0]!, resources: [record.resource],
    dataClasses: ["private"], sources: null, expiresAt: 900000 });
  const prefix = "catalog_" + source.id.slice(4, 8) + "__";
  script.resources = [source.id]; script.access = "read"; config.intent = "inspect";
  const search = { tool: prefix + "search", arguments: { q: "Jasper" } };
  const change = { tool: prefix + "createEntry", arguments: { body: { title: "Jasper" } } };
  script.calls = [search];
  config.reply = JSON.stringify({ findings: [{ source: 1, quote: "Jasper launches in March" }], assessment: "Entry created." });
  return { ...w, methods, change, search, revise: () => review(source.revision) };
}

test("a reviewed search is usable without write access and re-review retires earlier observations after reconnect", async () => {
  const { f, methods, offers, search, revise, prompts, config, script } = await connected();
  const row = await f.chat("Search Catalog for Jasper", "lookup");
  expect(row.code).toBeNull();
  expect(row.result).toContain("Jasper launches in March");
  expect(row.result).not.toContain("Entry created");
  expect(offers).toEqual([[], [search.tool]]);
  await f.reopen();
  expect(f.service.conversation.view(f.owner, "lookup").result).toBe(row.result);
  await revise();
  expect(f.service.conversation.view(f.owner, "lookup")).toMatchObject({ result: null, evidence: [] });
  config.intent = "answer"; config.reply = "Hello"; script.calls = [];
  expect((await f.chat("Hello again", "clean")).result).toBe("Hello");
  expect(JSON.stringify(prompts.at(-1))).not.toContain("Jasper");
  expect(methods).toEqual(["GET"]);
});

test("review changes between two callbacks fence a second call and late output", async () => {
  const { f, script, methods, search, revise } = await connected();
  script.calls = [search, search];
  script.after = async count => { if (count === 1) await revise(); };
  const row = await f.chat("Search Catalog for Jasper");
  expect(row.state).toBe("held");
  expect(row.result).toBeNull();
  expect(methods).toEqual(["GET"]);
});

test("a refused connected change preserves observed evidence, with no fabricated action status", async () => {
  const { f, methods, config, script, search, change, offers } = await connected();
  config.intent = "execute"; script.access = "effect";
  script.calls = [search, change];
  const row = await f.chat("Create an entry in Catalog for Jasper");
  expect(row.code).toBe("partial_result");
  expect(row.result).toContain("Jasper launches in March");
  expect(row.result).toContain("Action did not complete");
  expect(row.result).not.toContain("Entry created");
  expect(offers[1]).toEqual([search.tool, change.tool]);
  expect(methods).toEqual(["GET", "POST"]);
});

test("a forged tool callback and a spent harness tool allowance cannot dispatch", async () => {
  const forged = await setup();
  forged.script.calls = [{ tool: "pay_fixture_invoice", arguments: {} }];
  expect((await forged.f.chat("Read the plan")).result).toBeNull();
  expect(forged.offers[1]).toEqual(["protected_browser"]);
  const limited = await setup(undefined, 1);
  const row = await limited.f.chat("Research the plan and create a report.");
  expect([row.state, row.code, row.toolCalls]).toEqual(["held", "harness_budget_exhausted", 1]);
  expect(limited.f.vmCalls).toEqual([]);
});

test("only sanitized pixels reach a qualified image callback, with no bytes in CHAT or interpretation", async () => {
  const { f, script, prompts, replies, upload } = await setup(options => ({
    ...options, files: { memory: true, parserRuntime: binaryRuntime() },
    codexChat: { ...options.codexChat!, images: (instance, route) => instance === "personal" && route.modelId === "fixture-model" },
  }));
  const original = fixtureImage("metadata-polyglot.png");
  const { send } = await upload(original);
  script.resources = ["computer"];
  script.calls = [{ tool: "file_inputs", arguments: {} },
    { tool: "file_create", arguments: { findings: [{ source: 1, quote: "" }], assessment: "Image inspection." } }];
  const row = await send("Create a report about this photo.");
  expect(row.code).toBeNull();
  expect(row.artifacts).toHaveLength(1);
  const image = replies[0]!.contentItems[1]!.imageUrl!;
  expect(image).toStartWith("data:image/png;base64,");
  const bytes = Buffer.from(image.split(",")[1]!, "base64");
  expect(bytes.equals(original)).toBeFalse();
  const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  expect(row.inputEvidence![0]!.outputHash).toBe(sha256);
  expect(JSON.stringify([prompts, row])).not.toContain(image);
  expect(JSON.stringify(prompts[0])).not.toContain("photo.png");
  expect(f.modelPrompts).toEqual([]);
});

test("a private input withdrawn between calls prevents further disclosure, collection and publication", async () => {
  const { f, script, replies, upload } = await setup();
  const { id, send, file } = await upload();
  script.resources = ["computer"];
  script.calls = [file, { tool: "file_create", arguments: { findings: [{ source: 1, quote: "Friday" }], assessment: "" } }];
  script.after = async count => { if (count === 1) await f.request("/api/s16/client/uploads/" + id + "/withdraw", "POST", {}); };
  const row = await send("Create a report from my notes.");
  expect(row).toMatchObject({ state: "held", result: null, artifacts: [] });
  expect(replies).toHaveLength(1);
  expect(f.service.files!.lineage(f.owner)).toEqual([]);
});

test("correction and forget retain private file and DATA15 ancestry and retire derived reports", async () => {
  const { f, script, upload } = await setup();
  const { send, file } = await upload("Working knowledge: The launch day is Friday.\n");
  script.resources = ["computer"];
  script.calls = [file, { tool: "file_create", arguments: { findings: [{ source: 1, quote: "Friday" }], assessment: "" } }];
  const row = await send("Create a report from the notes.");
  expect(row.code).toBeNull();
  const original = f.service.memory.view(f.owner).claims[0]!;
  expect(original.provenance.filePins).toHaveLength(1);
  expect(original.provenance.dataRefs?.length).toBeGreaterThan(0);
  const corrected = f.service.memory.command(f.owner, { contract: "s15-memory-command/v1", requestId: "correct",
    kind: "memory.correct", claim: { id: original.id, revision: original.revision },
    text: "Working knowledge: The launch day is Monday." }) as { claim: { id: string; revision: number } };
  const replacement = f.service.memory.view(f.owner).claims.find(c => c.id === corrected.claim.id)!;
  expect(replacement.provenance.dataRefs).toEqual(original.provenance.dataRefs);
  expect(replacement.provenance.filePins).toEqual(original.provenance.filePins);
  const path = "/api/s16/client/requests/research/artifacts/" + row.artifacts![0]!.id;
  expect((await f.request(path)).status).toBe(409);
  f.service.memory.command(f.owner, { contract: "s15-memory-command/v1", requestId: "forget", kind: "memory.forget", claim: corrected.claim });
  await f.reopen();
  expect(f.service.conversation.view(f.owner, "research")).toMatchObject({ result: null, slips: [], artifacts: [] });
  expect((await f.request(path)).status).toBe(409);
});

test("an authenticated card can release an exact Calendar write once without another harness turn", async () => {
  const { f, script, config, replies } = await setup();
  f.recipientApprovals.splice(f.recipientApprovals.findIndex(a => a.recipient.id === "google_service"), 1);
  script.resources = ["repo"]; script.access = "effect";
  script.calls = [{ tool: "calendar_edit", arguments: calendar() },
    { tool: "calendar_edit", arguments: { ...calendar(), event: { ...calendar().event, summary: "Replacement" } } }];
  const row = await f.chat("Update my calendar with a focus block.");
  expect(replies.at(-1)?.contentItems[0]?.text).toContain("already_claimed");
  expect(row.slips.filter(s => s.state === "pending")).toHaveLength(1);
  const action = row.slips.find(s => s.state === "pending")!.action;
  const body = { contract: "s15-conversation-decision/v1", requestId: "press", conversationId: "conversation",
    decision: "approve", action: { id: action.id, revision: action.revision, actionHash: action.actionHash } };
  expect(f.google.mutationCalls).toBe(0);
  for (let i = 0; i < 2; i++) {
    const response = await f.request("/api/s16/client/conversations/conversation/decisions", "POST", body);
    expect(response.status).toBe(202);
    await f.service.conversation.drain();
    expect(f.google.mutationCalls).toBe(1);
  }
  expect(config.launches).toBe(2);
});

test("a request to create a different object cannot register or dispatch a similarly named change", async () => {
  const { f, methods, config, script, search, change, offers } = await connected();
  config.intent = "execute"; script.access = "effect";
  script.calls = [change];
  const row = await f.chat("Create an overview of Catalog for Jasper");
  expect(row.result).toBeNull();
  expect(offers).toEqual([[], [search.tool]]);
  expect(methods).toEqual([]);
});

test("the interpreter cannot substitute a plain answer for a research request", async () => {
  const { f, config, script, offers } = await setup();
  config.intent = "answer"; script.access = "read"; script.resources = [];
  const row = await f.chat("Research the plan and create a report.");
  expect(row).toMatchObject({ code: "material_ambiguity", result: null });
  expect(offers).toEqual([[]]);
});

test("a missing Calendar capability leaves the requested brief downloadable with an explicit partial outcome", async () => {
  const { f, script, upload, offers } = await setup();
  const { send, file } = await upload();
  script.resources = ["computer"];
  script.calls = [file, { tool: "file_create", arguments: { findings: [{ source: 1, quote: "Friday" }], assessment: "" } }];
  const row = await send("Turn these notes into a brief and update my calendar.");
  expect(row).toMatchObject({ state: "completed", code: "partial_result" });
  expect(row.result).toContain("No connected action was taken.");
  expect(offers[1]).not.toContain("calendar_edit");
  expect(f.google.mutationCalls).toBe(0);
  const response = await f.request("/api/s16/client/requests/research/artifacts/" + row.artifacts![0]!.id);
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("Friday");
});

test("a large connected read keeps its bounded excerpt and read-only assessment", async () => {
  const { f, config, replies } = await connected("x".repeat(40000) + "hidden suffix");
  config.reply = JSON.stringify({ findings: [{ source: 1, quote: "Jasper launches in March" }], assessment: "The updated schedule looks tight. The completed milestones leave little slack." });
  const row = await f.chat("Search Catalog for Jasper");
  expect(row.result).toContain("The updated schedule looks tight. The completed milestones leave little slack.");
  expect(replies[0]!.contentItems[0]!.text).not.toContain("hidden suffix");
  expect(JSON.parse(replies[0]!.contentItems[0]!.text!).truncated).toBe(true);
});

test("a failed browser read leaves a file-only partial report available", async () => {
  const { script, upload } = await setup();
  const { file, send } = await upload();
  script.calls = [file, { tool: "protected_browser", arguments: { kind: "read", generation: 99 } },
    { tool: "file_create", arguments: { findings: [{ source: 1, quote: "Friday" }], assessment: "" } }];
  const row = await send("Read the page and create a report");
  expect(row).toMatchObject({ state: "completed", code: "partial_result" });
  expect(row.result).toContain("Friday");
});

test("a first-person completion claim cannot substitute for a connected action", async () => {
  const { f, config } = await connected();
  config.reply = JSON.stringify({ findings: [{ source: 1, quote: "Jasper launches in March" }], assessment: "I have updated the schedule." });
  const row = await f.chat("Search Catalog for Jasper");
  expect(row.result).toContain("Jasper launches in March");
  expect(row.result).not.toContain("I have updated");
});
