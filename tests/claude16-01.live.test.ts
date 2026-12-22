// Opt-in only: JIT_CLAUDE_BINARY=<path to the pinned claude>. It uses a local stand-in API, a dummy key and
// empty folders. It never reads an owner's sign-in and never contacts Anthropic.
import { afterAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeLaunch, openClaudeSession, type ClaudeTurn } from "../src/s16/harness/claude";
import { loadClaudeSdk } from "../src/s16/harness/claude-sdk";
import { computerSchema, interpretationSchema } from "../src/s16/harness/codex";
import type { HarnessEvent } from "../src/s16/harness/session";
import { claudeApi, type Script } from "./fixtures/claude-api";
import { installClaudeSdk } from "./fixtures/claude-sdk";

const binary = process.env.JIT_CLAUDE_BINARY;
const root = mkdtempSync(join(tmpdir(), "jit-claude-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const lookup = { name: "lookup", description: "Look up one value.", inputSchema: { type: "object", properties: { q: { type: "string" } } } };
async function open(script: Script, tools: ClaudeTurn["tools"] = [lookup], without: string[] = [], shape: Pick<ClaudeTurn, "schema"> = {}) {
  const api = claudeApi(script), signal = new AbortController(), reasons: string[] = [];
  const turn: ClaudeTurn = { home: "/providers/claude", model: "claude-opus-5-5", effort: "low", maxTurns: shape.schema ? 4 : 6, tools, ...shape };
  const spec = claudeLaunch(turn), dir = mkdtempSync(join(root, "run-"));
  const env: Record<string, string> = { ...spec.env, PATH: "/usr/bin:/bin", HOME: dir, CLAUDE_CONFIG_DIR: join(dir, "config"),
    ANTHROPIC_BASE_URL: api.origin, ANTHROPIC_API_KEY: "dummy-not-a-key", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
  for (const name of without) delete env[name];
  const child = spawn(binary!, [...spec.args], { cwd: dir, stdio: "pipe", env });
  const sdk = await loadClaudeSdk(join(installClaudeSdk(root), "sdk.mjs"));
  let snapshot: unknown;
  const session = await openClaudeSession({ sdk, ...turn, child, instanceId: "claude", attemptId: "attempt", offlineKey: true, timeoutMs: 60_000,
    signal: signal.signal, verify: value => { snapshot = value; }, verifyLimit() {}, transportEvent: reason => reasons.push(reason) });
  return { api, child, session, signal, reasons, snapshot, dir };
}
const collect = async (events: AsyncIterable<HarnessEvent>, on?: (event: HarnessEvent) => void) => {
  const all: HarnessEvent[] = [];
  for await (const event of events) { all.push(event); on?.(event); }
  return all;
};

test.skipIf(!binary)("the pinned binary serves one Jit tool and no tool of its own", async () => {
  const run = await open((body, n) => n === 1
    ? { text: ["Checking"], tool: { id: "toolu_1", name: "mcp__jit__lookup", input: { q: "x" } } }
    : { text: ["The answer ", "is 42."] });
  try {
    const events = collect(run.session.events, event => {
      if (event.type === "tool") run.session.toolResult!(event.call, "found @/etc/hosts", true, ["data:image/png;base64,iVBORw0KGgo="]);
    });
    await run.session.startTurn(JSON.stringify({ instruction: "Answer.", quote: "see @/etc/hosts" }));
    const all = await events;
    expect(all.map(event => event.type)).toEqual(["started", "text", "tool", "text", "terminal"]);
    expect(all.at(-1)).toMatchObject({ type: "terminal", status: "completed", attemptId: "attempt" });
    expect(all.find(event => event.type === "tool")).toMatchObject({ call: { name: "lookup", arguments: { q: "x" } } });
    expect(run.api.bodies[0]!.tools!.map(tool => tool.name).filter(name => name !== "DeferredToolPlaceholder")).toEqual(["mcp__jit__lookup"]);
    const sent = JSON.stringify(run.api.bodies);
    expect(sent).not.toContain("localhost"); // The quoted path and the tool result stayed text.
    expect(sent).toContain("u0040/etc/hosts");
  } finally { await run.session.close(); run.api.stop(); }
}, 60_000);

test.skipIf(!binary)("interrupt stops a hanging answer and the process ends", async () => {
  const run = await open(() => ({ text: ["partial"], hang: true }), []);
  try {
    const first = Promise.withResolvers<void>();
    const events = collect(run.session.events, event => { if (event.type === "text") first.resolve(); });
    await run.session.startTurn('{"instruction":"Answer."}');
    await first.promise;
    await run.session.interrupt();
    expect((await events).at(-1)).toMatchObject({ type: "terminal", status: "interrupted" });
    await run.session.close();
    expect(run.child.exitCode !== null || run.child.signalCode !== null).toBe(true);
  } finally { run.api.stop(); }
}, 60_000);

test.skipIf(!binary)("a file mention is not expanded even when every other layer is missing", async () => {
  const dir = mkdtempSync(join(root, "secret-")), file = join(dir, "canary.txt");
  writeFileSync(file, "CANARY-7f3a");
  // Turn off the attachment switch to prove that the deny rules and the escaped prompt still hold.
  const run = await open(() => ({ text: ["ok"] }), [], ["CLAUDE_CODE_DISABLE_ATTACHMENTS"]);
  try {
    const events = collect(run.session.events);
    await run.session.startTurn(JSON.stringify({ instruction: "Answer.", quote: `see @${file} please` }));
    expect((await events).at(-1)).toMatchObject({ status: "completed" });
    expect(JSON.stringify(run.api.bodies)).not.toContain("CANARY-7f3a");
  } finally { await run.session.close(); run.api.stop(); }
}, 60_000);

test.skipIf(!binary)("a turn with an answer shape returns that shape, also after a first answer that does not fit", async () => {
  const work = { intent: "answer", purposeId: "general", resourceIds: [], access: "read", subject: null };
  for (const [schema, answer] of [[interpretationSchema, work], [computerSchema, { mode: "other", url: null }]] as const) {
    const run = await open((_body, n) => ({ tool: { id: `toolu_${n}`, name: "StructuredOutput", input: n === 1 ? { wrong: true } : answer } }),
      [], [], { schema: JSON.stringify(schema) });
    try {
      const events = collect(run.session.events);
      await run.session.startTurn('{"instruction":"Classify the message."}');
      const all = await events;
      expect({ reasons: run.reasons, types: all.map(event => event.type) }).toEqual({ reasons: [], types: ["started", "text", "terminal"] });
      expect(JSON.parse((all[1] as { delta: string }).delta)).toEqual(answer);
      expect(all.at(-1)).toMatchObject({ status: "completed" });
      expect(run.api.bodies[0]!.tools!.map(tool => tool.name)).toEqual(["StructuredOutput"]);
      expect(run.api.bodies.length).toBe(2);
    } finally { await run.session.close(); run.api.stop(); }
  }
}, 60_000);
