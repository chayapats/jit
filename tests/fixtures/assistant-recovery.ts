// Two-process drill for synthetic controller state only. Never point this at an installation.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AssistantOperations, assertAssistantStartup, bindAssistantWriter, checkStores, fingerprint } from "../../ops/assistant/operations";
import { S14Store } from "../../src/s14/store";
import { JitClient } from "../../src/s16/client";
import { copy } from "../../src/s16/web/copy";
import { reportDefault, reportPackage } from "../../src/s16/web/ReportMethod";
import { trialFixture } from "./h16-owner-trial";

type Fixture = Awaited<ReturnType<typeof trialFixture>>;
const privateDir = (path: string) => mkdirSync(path, { mode: 0o700 });
const read = (file: string) => readFileSync(file, "utf8");
const make = (root: string, create: boolean) => trialFixture(undefined, { lookup: async () => null },
  undefined, undefined, undefined, undefined, { storage: { root, create } });
const text = "Campaign saves increased from 100 to 128.";
async function json(f: Fixture, path: string, body?: object) {
  const response = await f.request(path, body);
  assert(response.ok, path + " " + response.status);
  return response.json();
}
async function connect(f: Fixture) {
  const review = await json(f, "codex-account");
  assert.equal(review.state, "review");
  const connected = await json(f, "codex-account", { action: "enableWorkspace", revision: review.revision });
  assert.equal(connected.state, "connected");
}
async function skill(f: Fixture, name: string, revoke: boolean) {
  const send = (command: object) => json(f, "skills/commands", { contract: "s16-skill-command/v1", ...command });
  const imported = await send({ requestId: "import_" + name, kind: "skill.import", input: reportPackage("brief", "jit-report-" + name) });
  const { skillId } = imported;
  const { record } = await json(f, "skills/" + skillId);
  const pin = record.candidatePin;
  const { hash } = await json(f, "skills/" + skillId + "/review-preview", { pin, dependencies: {} });
  const review = { requestId: "review_" + name, kind: "skill.review", skillId, expectedRevision: record.revision,
    pin, availability: { kind: "bots", botIds: ["jit"] }, executable: false, dependencies: {}, recipientsHash: hash };
  const result = await send(review);
  if (revoke) await send({ kind: "skill.revoke", requestId: "remove_" + name, skillId, expectedRevision: result.revision });
  return { skillId, pin, review };
}
async function populate(f: Fixture) {
  await connect(f);
  const card = await json(f, "bots/proposals", { draft: { contract: "s16-bot-draft/v1",
    name: "Reviewer", responsibility: "Check report figures", selection: null, excluded: [], assignments: true } });
  const accept = { contract: "s16-bot-command/v1", kind: "bot.accept", requestId: "accept_reviewer",
    proposalId: card.id, proposalHash: card.proposalHash };
  const { bot } = await json(f, "bots/commands", accept);
  const { bots } = await json(f, "bots");
  assert.equal(bots.length, 2);
  assert(bot.id !== "jit" && bots.some((item: { id: string }) => item.id === bot.id));
  const active = await skill(f, "aaaaaaaaaaaa", false);
  const withdrawn = await skill(f, "bbbbbbbbbbbb", true);
  f.state.calls = [{ tool: "file_create", arguments: { name: "campaign.md", text } }];
  const row = await f.message("Create a markdown file with a campaign summary", "campaign");
  assert.equal(row.state, "done");
  const artifact = "requests/campaign/artifacts/" + row.files.artifacts[0].id;
  assert.equal(await (await f.request(artifact)).text(), text);
  f.state.calls = [];
  const options = await json(f, "routines/options");
  const draft = { contract: "s16-routine-draft/v1", conversationId: "conversation", name: "Brief",
    instruction: "Prepare the next brief", schedule: { kind: "interval", minutes: 15 },
    timezone: "Asia/Bangkok", misfire: "coalesce", quiet: true,
    limits: { maxRuns: 3, endsAt: f.state.now + 7200000 }, scope: { ...options.defaults, access: "read" } };
  const proposal = await json(f, "routines/proposals", draft);
  const send = (requestId: string, command: object) => json(f, "routines/commands", { requestId, ...command });
  const { routine } = await send("save", { kind: "routine.confirm", draft, proposalHash: proposal.proposalHash });
  const current = () => f.service.routines!.routine(routine.id)!;
  const command = (kind: string, extra: object = {}) => send(kind.replace(".", "_"), { kind: "routine." + kind,
    routineId: routine.id, expectedRevision: current().revision, ...extra });
  const created = await command("source.create", { source: { kind: "signed", events: ["brief.updated"] } });
  await command("source.revoke", { sourceId: created.source.id });
  await command("pause");
  await f.service.drain();
  assert.equal(current().state, "paused");
  return { bots, accept, reviewer: bot.id, artifact, file: row.files.artifacts[0].id, hash: row.files.artifacts[0].sha256,
    active, withdrawn, routine: routine.id, source: created.source.path, policy: options.policyRevision };
}

/** Produce only new synthetic data, park the real composition and keep the source fenced. */
export async function seedRecovery(path: string) {
  privateDir(path);
  const base = realpathSync(path), root = join(base, "trial"), hold = join(base, "recovery.hold");
  privateDir(root); privateDir(join(root, "owner"));
  writeFileSync(join(root, "id"), "trial_fixture");
  new S14Store(join(root, "owner/owner.sqlite")).close();
  bindAssistantWriter(base, "1".repeat(32));
  const f = await make(root, true);
  let stopped = false;
  try {
    writeFileSync(join(root, "complete"), "s16-owner\n");
    const expected = await populate(f);
    const ops = new AssistantOperations(base, {
      release: () => "fixture1", binding: () => "source", held: () => existsSync(hold), stopped: () => stopped,
      healthy: async () => !stopped && (await f.request("bootstrap")).ok,
      async stop() { await f.close(); stopped = true; },
      fence(value) { assert(value); writeFileSync(hold, "paused\n", { flag: "wx" }); },
      start() { throw Error("source_must_stay_parked"); }, select() { throw Error("unexpected_update"); },
    });
    const { point } = await ops.maintain("park");
    assert(stopped && existsSync(hold));
    assert.throws(() => assertAssistantStartup(base), /recovery_hold/);
    const image = join(ops.store, point);
    writeFileSync(join(image, "fixture.json"), JSON.stringify(expected), { mode: 0o600, flag: "wx" });
    return image;
  } finally { if (!stopped) await f.close(); }
}

/** Exercise an isolated scripted reader with a fresh provider profile, never the installed launcher. */
export async function drillRecovery(image: string, path: string) {
  assert.equal(read(join(image, "trial/id")), "trial_fixture");
  const manifest = JSON.parse(read(join(image, "manifest.json")));
  assert.equal(manifest.binding, "source");
  const expected: Awaited<ReturnType<typeof populate>> = JSON.parse(read(join(image, "fixture.json")));
  assert.equal(await fingerprint(join(image, "trial")), manifest.digest);
  privateDir(path);
  const base = realpathSync(path), root = join(base, "trial");
  cpSync(join(image, "trial"), root, { recursive: true });
  assert.equal(await fingerprint(root), manifest.digest);
  assert.throws(() => bindAssistantWriter(base, "2".repeat(32)), /installation_changed/);
  const stores = checkStores(root);
  const f = await make(root, false);
  try {
    const inspect = async () => {
      assert.deepEqual((await json(f, "bots")).bots, expected.bots);
      assert.equal((await json(f, "requests/campaign")).row.state, "done");
      assert.equal(await (await f.request(expected.artifact)).text(), text);
      const { record } = await json(f, "skills/" + expected.active.skillId);
      assert.equal(record.activePin, expected.active.pin);
      assert.equal(record.review.executable, false);
      assert.equal((await json(f, "skills/" + expected.withdrawn.skillId)).record.state, "revoked");
      const routine = f.service.routines!.routine(expected.routine)!;
      assert.equal(routine.state, "paused");
      assert.equal(routine.runsUsed, 0);
      assert.equal((await f.service.fetch(new Request("http://localhost:3099" + expected.source, { method: "POST", body: "{}" }))).status, 404);
    };
    assert.equal((await json(f, "routines/options")).policyRevision, expected.policy);
    await f.service.drain();
    await inspect();
    assert.equal(f.state.turns, 0);
    const skills = f.service.skills!, records = skills.records.bind(skills);
    const { revision } = await json(f, "codex-account");
    try {
      skills.records = () => records().filter(item => item.id !== expected.active.skillId);
      assert.equal((await f.request("codex-account", { action: "enableWorkspace", revision })).status, 409);
    } finally { skills.records = records; }
    await connect(f);
    assert.equal((await json(f, "routines/options")).policyRevision, expected.policy);
    // The original successful receipt is historical, not a fresh grant.
    assert.equal((await json(f, "bots/commands", expected.accept)).bot.id, expected.reviewer);
    await json(f, "skills/commands", { contract: "s16-skill-command/v1", ...expected.withdrawn.review });
    await inspect();
    // Read the reviewed format through the same client as the composer. The
    // second Bot survived recovery but was never included in this review.
    const client = new JitClient({ origin: "http://localhost:3099", fetch(request) {
      const headers = new Headers(request.headers);
      headers.set("cookie", "jit_s14=" + f.cookie);
      if (request.method === "POST") headers.set("origin", new URL(request.url).origin);
      return f.service.fetch(new Request(request, { headers }));
    } });
    await client.bootstrap();
    const method = await reportDefault(client, "jit", copy("en"));
    assert.equal(method, copy("en")("s16.report.brief"));
    assert.equal(await reportDefault(client, expected.reviewer, copy("en")), null);
    assert.equal(f.state.turns, 0);
    const adopted = await json(f, "artifacts/" + expected.file + "/inputs", {
      requestId: "adopt", conversationId: "conversation", sha256: expected.hash });
    const { id, sha256 } = adopted.receipt;
    const request = { contract: "s16-conversation/v2", requestId: "next", conversationId: "conversation",
      text: "Create a short report from these notes. " + method, continuation: null, files: [{ id, sha256 }] };
    const send = () => json(f, "conversations/conversation/messages", request);
    f.state.calls = [{ tool: "file_read", arguments: { id, offset: 0 } },
      { tool: "file_create", arguments: { findings: [{ source: 1, quote: text }], assessment: "Saves grew by 28%." } }];
    await send(); await f.service.drain();
    const result = async () => (await json(f, "requests/next")).row;
    const first = await result();
    assert.equal(first.state, "done");
    assert.equal(f.state.lastInput, request.text);
    assert(first.result.text.includes(text));
    assert.equal(first.files.artifacts.length, 1);
    await f.restart();
    await send(); await f.service.drain(); await inspect();
    assert.deepEqual((await result()).files.artifacts, first.files.artifacts);
    assert.equal(f.state.turns, 1);
    return { stores, sourceWriterRejected: true, reconnected: true, bots: expected.bots.length,
      methodReused: true, revoked: true, paused: true, turns: f.state.turns };
  } finally { await f.close(); }
}

if (import.meta.main) {
  process.umask(0o077);
  const [action, dir, dest] = process.argv.slice(2);
  if (action === "seed" && dir && !dest) console.log(await seedRecovery(dir));
  else if (action === "check" && dir && dest) console.log(JSON.stringify(await drillRecovery(dir, dest)));
  else throw Error("expected seed NEW_SOURCE or check FIXTURE_POINT NEW_DESTINATION");
}
