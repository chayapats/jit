import { unitSummary } from "../src/s16/assistant/figures";
import { expect, test } from "bun:test";
import { trialFixture } from "./fixtures/h16-owner-trial";
import { launchPdf } from "./fixtures/s16-binary";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { publicReader, readFeed } from "../src/s16/assistant/web";

const now = Date.UTC(2026, 11, 16, 2);
const rss = (url = "https://example.org/story", at = now) => "<rss><channel><item><title><![CDATA[Technology update]]></title><link>" +
  url + "</link><description>Public excerpt</description><pubDate>" + new Date(at).toUTCString() + "</pubDate></item></channel></rss>";
const choice = { model: "gpt-6.2-sol", effort: "medium" };

test("public reader bounds time, untrusted targets, query disclosure and partial publisher failure", async () => {
  expect(readFeed(rss("http://localhost/x"), now, true)).toEqual([]);
  expect(readFeed(rss("https://127.0.0.1/"), now, true)).toEqual([]);
  expect(readFeed(rss(undefined, now - 40 * 3600000), now, true)).toEqual([]);
  expect(readFeed("<!ENTITY foo>" + rss(), now, true)).toEqual([]);
  const requests: Array<RequestInit & { url: string }> = [];
  const reader = publicReader(async (url, init) => {
    requests.push({ url, ...init });
    return new Response(rss(), { status: requests.length === 1 ? 503 : 200 });
  }, () => now);
  const signal = new AbortController().signal;
  expect(await reader.lookup("Translate this draft for me", signal)).toBeNull();
  expect(await reader.lookup("Please don't browse for the latest news", signal)).toBeNull();
  expect(requests.length).toBe(0);
  expect(await reader.lookup("Latest technology news for private-marker", signal)).toHaveLength(1);
  expect(requests.length).toBeGreaterThan(1);
  for (const request of requests) {
    expect(request.url).not.toContain("private-marker");
    expect(request.credentials).toBe("omit");
    expect(request.redirect).toBe("error");
  }
  // The reader refuses the same text as the check on a query that the model wrote.
  for (const text of ["user@example.org", "password: hunter2", "call 0812345678", "https://example.org/a"]) await expect(reader.lookup(text, signal, true)).rejects.toThrow("public_query_private");
  await reader.lookup("Bun releases", signal, true);
  expect(requests.at(-1)?.url).toContain("Bun%20releases");
});

test("one workspace review enables direct help, cited live context and follow-ups across restart", async () => {
  const reader = publicReader(async () => new Response(rss()), () => now);
  const f = await trialFixture(undefined, reader);
  try {
    const card = await (await f.request("codex-account")).json();
    expect(card).toMatchObject({ state: "review", workspace: true });
    expect((await f.request("codex-account", { action: "confirmReloadOff", revision: card.revision })).status).toBe(409);
    const response = await f.request("codex-account", { action: "enableWorkspace", revision: card.revision });
    expect(await response.json()).toMatchObject({ state: "connected", workspace: true });
    const boot = await (await f.request("bootstrap")).json();
    expect(boot.capabilities.harnessChat).toMatchObject({ assistant: true, workspace: true });
    const answer = await f.message("Give me today's tech news", "news", choice);
    expect(answer).toMatchObject({ state: "done", choice });
    expect(answer.result.text).toContain("https://example.org/story");
    expect(f.state.turns).toBe(1);
    await f.restart();
    expect((await f.message("Explain it in plain English", "followup", choice)).state).toBe("done");
    expect(f.state.turns).toBe(2);
    expect((await f.message("Select issue #42", "selected", choice)).state).toBe("received");
    expect(f.state.turns).toBe(2);
    f.state.rollingCredits = true;
    expect((await f.message("Another question", "blocked", choice)).result).toBeNull();
  } finally { await f.close(); }
}, 30000);

test("upgrade keeps the old chat grant narrow until separate, exact workspace confirmation", async () => {
  const f = await trialFixture(undefined, publicReader(async () => new Response(rss()), () => now));
  try {
    f.state.assistant = false;
    await f.restart();
    const read = async () => (await f.request("codex-account")).json();
    const card = await read();
    expect((await f.request("codex-account", { action: "confirmReloadOff", revision: card.revision })).status).toBe(200);
    f.state.assistant = true;
    await f.restart();
    expect(await read()).toMatchObject({ state: "connected", workspace: false });
    const reply = await f.message("News about technology", "public", choice);
    expect(reply.result.text).toContain("example.org");
    const connected = await read();
    const review = await (await f.request("codex-account", { action: "reviewWorkspace", revision: connected.revision })).json();
    expect(review.state).toBe("review");
    expect((await read()).workspace).toBe(false);
    expect((await f.request("codex-account", { action: "enableWorkspace", revision: connected.revision })).status).toBe(409);
    expect((await f.request("codex-account", { action: "enableWorkspace", revision: review.revision })).status).toBe(200);
    expect((await read()).workspace).toBe(true);
  } finally { await f.close(); }
}, 30000);

test("workspace delivers original private files and selected-file reports with the chosen effort", async () => {
  const f = await trialFixture(undefined, publicReader());
  try {
    const card = await (await f.request("codex-account")).json();
    expect((await f.request("codex-account", { action: "enableWorkspace", revision: card.revision })).status).toBe(200);
    const text = "# Packing\n- Notebook";
    f.state.calls = [{ tool: "file_create", arguments: { name: "packing.md", text } }];
    const created = await f.message("Create a markdown file with a packing list", "packing", choice);
    expect(created).toMatchObject({ state: "done", choice });
    expect(f.state.successes).toEqual([true]);
    const receipt = created.files.artifacts[0];
    expect(receipt.name).toBe("packing.md");
    expect(await (await f.request("requests/packing/artifacts/" + receipt.id)).text()).toBe(text);
    const note = "Delivery: Friday.";
    const pending = await (await f.request("conversations/conversation/uploads", { requestId: "upload", conversationId: "conversation",
      name: "notes.txt", bytes: Buffer.byteLength(note), sha256: new Bun.CryptoHasher("sha256").update(note).digest("hex") })).json();
    const ready = await f.upload(pending.id, note);
    expect(ready.state).toBe("ready");
    const { id, sha256 } = ready.receipt;
    f.state.calls = [{ tool: "file_read", arguments: { id, offset: 0 } },
      { tool: "file_create", arguments: { findings: [{ source: 1, quote: note }], assessment: "Allow one day." } }];
    const response = await f.request("conversations/conversation/messages", { contract: "s16-conversation/v2", choice, requestId: "notes",
      conversationId: "conversation", text: "Create a short report from these notes", continuation: null, files: [{ id, sha256 }] });
    expect(response.status).toBe(202);
    await f.service.conversation.drain();
    const row = (await (await f.request("conversations/conversation")).json()).conversation.rows.at(-1);
    expect(row).toMatchObject({ state: "done", choice });
    expect(f.state.successes).toEqual([true,true,true]);
    expect(row.result.text).toContain(note);
    expect(f.state.choices).toEqual(["gpt-6.2-sol/medium", "gpt-6.2-sol/medium"]);
    const correction = { contract: "s16-conversation-steer/v1", conversationId: "conversation", requestId: "correction",
      target: "notes", text: "Keep the summary short" };
    f.state.calls = [];
    const steer = await (await f.request("conversations/conversation/steers", correction)).json();
    expect(steer.state).toBe("resubmitted");
    await f.service.conversation.drain();
    const followUp = (await (await f.request("conversations/conversation")).json()).conversation.rows.at(-1);
    expect(followUp).toMatchObject({ requestId: steer.followUp, state: "done", choice });
    expect(f.state.choices.at(-1)).toBe("gpt-6.2-sol/medium");
    const path = "requests/notes/artifacts/" + row.files.artifacts[0].id;
    await f.restart();
    expect(await (await f.request(path)).text()).toContain(note);
    await f.request("uploads/" + id + "/withdraw", {});
    expect((await f.request(path)).status).toBe(409);
  } finally { await f.close(); }
}, 30000);

test("a private Markdown report recomputes unit totals and leaders from the complete cited ledger", async () => {
  const f = await trialFixture(undefined, publicReader());
  try {
    const { revision } = await (await f.request("codex-account")).json();
    expect((await f.request("codex-account", { action: "enableWorkspace", revision })).status).toBe(200);
    const note = "Region ledger. East shipped 35 units. South shipped 47 units. West shipped 9 units.";
    const pending = await (await f.request("conversations/conversation/uploads", { requestId: "ledger_upload", conversationId: "conversation",
      name: "regions.txt", bytes: Buffer.byteLength(note), sha256: new Bun.CryptoHasher("sha256").update(note).digest("hex") })).json();
    const { receipt: { id, sha256 } } = await f.upload(pending.id, note);
    const text = "Read the attached notes and create a downloadable Markdown report with total units and the leading region. Cite the attachment.";
    f.state.calls = [
      { tool: "file_read", arguments: { id: "foreign", offset: 0 } },
      { tool: "file_read", arguments: { offset: Buffer.byteLength(note) } },
      { tool: "file_read", arguments: { offset: 0 } },
      { tool: "file_create", arguments: { findings: [{source: 1, quote: "East shipped 35 units."}], assessment: "East leads at 998." } }];
    expect((await f.request("conversations/conversation/messages", { contract: "s16-conversation/v2", choice, requestId: "ledger",
      conversationId: "conversation", text, continuation: null, files: [{ id, sha256 }] })).status).toBe(202);
    await f.service.conversation.drain();
    const row = (await (await f.request("conversations/conversation")).json()).conversation.rows.at(-1);
    expect(row.state).toBe("done");
    const artifact = row.files.artifacts[0];
    expect(artifact.name).toBe("report.md");
    expect(f.state.successes.slice(-4)).toEqual([false, false, true, true]);
    const body = await (await f.request("requests/ledger/artifacts/" + artifact.id)).text();
    for (const word of ["regions.txt","91","Leader: South","35","47","9"]) expect(body).toContain(word);
    expect(body).not.toContain("998");
    for (const variant of ["Total", "East", "Other"]) expect(unitSummary(text, note.replace("West",variant))).toBeUndefined();
    for (const variant of ["sold 9 units","shipped 9 boxes","shipped -9 units","shipped 9 units yesterday"])
      expect(unitSummary(text, note.replace("shipped 9 units",variant))).toBeUndefined();
    expect(unitSummary(text + " Exclude East.", note)).toBeUndefined();
    expect(unitSummary(text, note.replace("35","47"))?.[0]).toContain("Joint leaders: East, South");
    const ranking = "Create a report with total units and the top three regions in order. Cite the attachment.";
    expect(unitSummary(ranking, note)?.[1]).toBe("Ranking: 1) South (47), 2) East (35), 3) West (9). [1]");
    expect(unitSummary(ranking, note.replace("35","47"))?.[1]).toBe("Ranking: 1) East (47), 1) South (47), 3) West (9). [1]");
    expect(unitSummary(text, note)?.join()).not.toContain("Ranking");
    expect(unitSummary(ranking + " Sort ascending.", note)).toBeUndefined();
  } finally { await f.close(); }
}, 15000);

test("a separate attachment instruction requires the cited download and keeps quoted markup inert", async () => {
  const f = await trialFixture(undefined, publicReader());
  try {
    const { revision } = await (await f.request("codex-account")).json();
    expect((await f.request("codex-account", { action: "enableWorkspace", revision })).status).toBe(200);
    const quote = "4,2000,174,![external](https://example.org/img)<img>";
    const csv = "week,views,saves,note\n" + quote + "\n";
    const pending = await (await f.request("conversations/conversation/uploads", { requestId: "csv_upload", conversationId: "conversation",
      name: "campaign.csv", bytes: Buffer.byteLength(csv), sha256: new Bun.CryptoHasher("sha256").update(csv).digest("hex") })).json();
    const { receipt: { id, sha256 } } = await f.upload(pending.id, csv);
    const ask = async (requestId: string, text: string, create: boolean) => {
      const findings = [{ source: 1, quote }], assessment = "Week 4 had 174 saves.";
      f.state.answer = JSON.stringify({ findings, assessment });
      f.state.calls = [{ tool: "file_read", arguments: { id, offset: 0 } }];
      if (create) f.state.calls.push({ tool: "file_create", arguments: { findings, assessment } });
      expect((await f.request("conversations/conversation/messages", { contract: "s16-conversation/v2", choice, requestId,
        conversationId: "conversation", text, continuation: null, files: [{ id, sha256 }] })).status).toBe(202);
      await f.service.conversation.drain();
      return (await (await f.request("conversations/conversation")).json()).conversation.rows.at(-1);
    };
    const text = "Read the attached CSV. Create a downloadable Markdown report about views and saves in week 4. Cite the data and use this attachment only. Offline only.";
    const row = await ask("csv_report", text, true);
    expect(row.state).toBe("done");
    expect(row.files.artifacts).toHaveLength(1);
    const artifact = row.files.artifacts[0];
    expect(artifact.name).toBe("report.md");
    const body = await (await f.request("requests/csv_report/artifacts/" + artifact.id)).text();
    expect(new Bun.CryptoHasher("sha256").update(body).digest("hex")).toBe(artifact.sha256);
    expect(body).toContain("4,2000,174");
    expect(body).toContain("campaign.csv");
    expect(body).not.toContain("![external]");
    expect(body).not.toContain("<img>");
    for (const [index, phrase] of ['"Create a report."', 'Do not create a report.', 'Create a report only if asked.'].entries()) {
      const read = await ask("read_" + index, "Read the attached CSV. " + phrase, false);
      expect(read.files?.artifacts ?? []).toHaveLength(0);
      expect(f.state.offers.at(-1)).not.toContain("file_create");
    }
    const missing = await ask("incomplete", text, false);
    expect(missing.state).not.toBe("done");
    expect(missing.files?.artifacts ?? []).toHaveLength(0);
  } finally { await f.close(); }
}, 30000);

test("a long multilingual message stays intact within the workspace grant only", async () => {
  const f = await trialFixture(undefined, publicReader());
  try {
    const read = async () => (await f.request("codex-account")).json();
    const text = "Summarize this passage.\n" + "Café. ".repeat(1650) + "End of passage.";
    f.state.assistant = false;
    await f.restart();
    expect((await f.request("codex-account", { action: "confirmReloadOff", revision: (await read()).revision })).status).toBe(200);
    f.state.assistant = true;
    await f.restart();
    expect((await f.message(text, "longtrial", choice)).needsYou.code).toBe("harness_input_limit");
    expect(f.state.turns).toBe(0);
    const review = await (await f.request("codex-account", { action: "reviewWorkspace", revision: (await read()).revision })).json();
    expect((await f.request("codex-account", { action: "enableWorkspace", revision: review.revision })).status).toBe(200);
    expect((await f.message(text, "longchat", choice)).state).toBe("done");
    expect(f.state.turns).toBe(1);
    expect(f.state.lastInput).toBe(text);
  } finally { await f.close(); }
}, 30000);

test("PDF page separators survive guarded reading, citation, restart and withdrawal", async () => {
  const f = await trialFixture(undefined, publicReader(), {
    s16: { contract: "s16-isolated-file/v1", generation: "fixture" },
    async available() { return true; }, async reset() {},
    async run(job) {
      expect(job.kind).toBe("pdf");
      const info = { ok: true, validation: "s16-isolated-file/v1", encrypted: false, pages: 1, truncated: false };
      writeFileSync(join(job.output, "result.json"), JSON.stringify(info), { mode: 0o600 });
      writeFileSync(join(job.output, "text.txt"), "Launch: Friday.\n\f", { mode: 0o600 });
    },
  });
  try {
    const { revision } = await (await f.request("codex-account")).json();
    expect((await f.request("codex-account", { action: "enableWorkspace", revision })).status).toBe(200);
    const body = Buffer.from(launchPdf());
    const pending = await (await f.request("conversations/conversation/uploads", { requestId: "pdf_upload", conversationId: "conversation",
      name: "notes.pdf", bytes: body.length, sha256: new Bun.CryptoHasher("sha256").update(body).digest("hex") })).json();
    const { receipt } = await f.upload(pending.id, body);
    expect(receipt.representation.bytes).toBe(Buffer.byteLength("Launch: Friday.\n\f"));
    const { id, sha256 } = receipt;
    f.state.calls = [{ tool: "file_read", arguments: { id, offset: 0 } },
      { tool: "file_create", arguments: { findings: [{ source: 1, quote: "Launch: Friday." }], assessment: "" } }];
    expect((await f.request("conversations/conversation/messages", { contract: "s16-conversation/v2", choice, requestId: "pdf",
      conversationId: "conversation", text: "Create a report from this PDF", continuation: null, files: [{ id, sha256 }] })).status).toBe(202);
    await f.service.conversation.drain();
    const row = (await (await f.request("conversations/conversation")).json()).conversation.rows.at(-1);
    expect(row.state).toBe("done");
    const path = "requests/pdf/artifacts/" + row.files.artifacts[0].id;
    await f.restart();
    expect(await (await f.request(path)).text()).toContain("Launch: Friday.");
    await f.request("uploads/" + id + "/withdraw", {});
    expect((await f.request(path)).status).toBe(409);
  } finally { await f.close(); }
}, 30000);

test("a failed cold preflight suspends access without spending or extending the original grant", async () => {
  const f = await trialFixture(undefined, publicReader());
  try {
    const read = async () => (await f.request("codex-account")).json();
    const card = await read();
    const current = await (await f.request("codex-account", { action: "enableWorkspace", revision: card.revision })).json();
    f.state.negotiated = false;
    await f.restart();
    expect((await read()).state).toBe("unavailable");
    f.state.negotiated = true;
    await f.restart();
    expect(await read()).toMatchObject({ state: "connected", workspace: true, revision: current.revision, trialUntil: current.trialUntil });
    expect(f.state.turns).toBe(0);
    f.state.now = current.trialUntil + 1;
    expect((await read()).state).toBe("review");
  } finally { await f.close(); }
},30000);
