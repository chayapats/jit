import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeLaunch, openClaudeSession } from "../src/s16/harness/claude";
import { loadClaudeSdk } from "../src/s16/harness/claude-sdk";
import { openCodexSession } from "../src/s16/harness/codex";
import type { HarnessEvent, HarnessSession } from "../src/s16/harness/session";
import { scriptedClaude } from "./fixtures/claude-account";
import { installClaudeSdk } from "./fixtures/claude-sdk";

const root = mkdtempSync(join(tmpdir(), "jit-contract-")), sdk = await loadClaudeSdk(join(installClaudeSdk(root), "sdk.mjs"));
const claude = scriptedClaude(root, sdk), codex = new Set<ChildProcessWithoutNullStreams>();
afterEach(() => { for (const child of [...claude.active, ...codex]) child.kill("SIGKILL"); });
afterAll(() => rmSync(root, { recursive: true, force: true }));

type Case = "text" | "tool" | "batch" | "hang" | "lost" | "failed" | "silent";
interface Options { signal?: AbortSignal; startupMs?: number }
const scope = { instanceId: "service", attemptId: "work", timeoutMs: 5000 };
/** The same behavior from the scripted peer of each provider. */
const providers = {
  codex: {
    prompt: "hello", running: codex,
    open(name: Case, { signal = new AbortController().signal, startupMs }: Options = {}) {
      const scenario = { text: "normal", tool: "screen-read", batch: "screen-batch", hang: "interrupt", lost: "eof", failed: "failed", silent: "hang" }[name];
      const child = spawn(process.execPath, [join(import.meta.dir, "fixtures/h16-stdio.ts"), scenario], { stdio: "pipe", env: {}, cwd: import.meta.dir });
      codex.add(child);
      child.on("exit", () => codex.delete(child));
      return openCodexSession({ ...scope, child, signal, cwd: "/sandbox", userId: "user", model: "fixture-model", transportEvent() {}, ...(startupMs ? { startupMs } : {}),
        ...(name === "tool" || name === "batch" ? { connection: { accountId: "test", home: "/test", plan: "plus", effort: "high" }, tools: [{ name: "computer_use", description: "Look", inputSchema: {} }] } : {}) });
    },
  },
  claude: {
    prompt: '{"instruction":"Answer."}', running: claude.active,
    open(name: Case, { signal = new AbortController().signal, startupMs }: Options = {}) {
      const scenario = { text: "normal", tool: "normal", batch: "batch", hang: "hang", lost: "exit", failed: "error", silent: "hang-init" }[name];
      const turn = { sdk, home: "/providers/claude", model: "claude-opus-5-5", effort: "medium" as const, maxTurns: 4,
        ...(name === "tool" || name === "batch" ? { tools: [{ name: name === "tool" ? "lookup" : "computer_use", description: "Look", inputSchema: { type: "object" } }] } : {}) };
      return openClaudeSession({ ...scope, ...turn, child: claude.cli(scenario, claudeLaunch(turn).args), signal, ...(startupMs ? { startupMs } : {}), verify() {}, verifyLimit() {} });
    },
  },
};
async function collect(session: HarnessSession, on?: (event: HarnessEvent) => void) {
  const events: HarnessEvent[] = [];
  for await (const event of session.events) if (event.type !== "reconnecting") { events.push(event); on?.(event); }
  return events;
}

// Chat, coding, delegation, pause and restart are written once against this behavior.
for (const [provider, { open, prompt, running }] of Object.entries(providers)) describe(`session contract: ${provider}`, () => {
  const ended = async () => { for (let i = 0; i < 200 && running.size; i++) await Bun.sleep(5); expect(running.size).toBe(0); };

  test("one turn has one ordered text and one terminal, and never a second start", async () => {
    const session = await open("text"), events = collect(session);
    await session.startTurn(prompt);
    await expect(session.startTurn(prompt)).rejects.toThrow("turn_refused");
    const seen = await events;
    expect(seen.filter(event => event.type !== "text").map(event => event.type)).toEqual(["started", "terminal"]);
    expect(seen.map(event => event.sequence)).toEqual(seen.map((_, index) => index + 1));
    expect(seen.map(event => event.type === "text" ? event.delta : "").join("")).toBe("café");
    expect(seen.at(-1)).toMatchObject({ status: "completed", instanceId: "service", attemptId: "work" });
    expect(new Set(seen.map(event => event.threadId + " " + event.turnId)).size).toBe(1);
    await session.close();
    await session.close();
    await ended();
  });

  test("a tool call is answered once, by the host, for exactly that call", async () => {
    const session = await open("tool"), refused: unknown[] = [];
    const events = collect(session, event => {
      if (event.type !== "tool") return;
      const answer = (call: typeof event.call, text: string) => { try { session.toolResult!(call, text, true); } catch (error) { refused.push((error as Error).message); } };
      answer({ ...event.call }, "copied call");
      answer(event.call, "x".repeat(16385));
      answer(event.call, "found");
      answer(event.call, "found twice");
    });
    await session.startTurn(prompt);
    const seen = await events;
    expect(seen.filter(event => event.type === "tool")).toHaveLength(1);
    expect(refused).toEqual(["tool_reply_refused", "tool_reply_refused", "tool_reply_refused"]);
    expect(seen.slice(-2).map(event => event.type)).toEqual(["text", "terminal"]);
    expect(seen.at(-1)).toMatchObject({ status: "completed" });
    await session.close();
    await ended();
  });

  test("a second call beside an open screen action is marked for refusal and does not end the turn", async () => {
    const session = await open("batch"), calls: { queued?: true }[] = [];
    const events = collect(session, event => {
      if (event.type !== "tool" || calls.push(event.call) < 2) return;
      for (const call of calls) session.toolResult!(call as typeof event.call, call.queued ? "Not run" : "A frame", !call.queued);
    });
    await session.startTurn(prompt);
    const seen = await events;
    expect(calls.map(call => call.queued)).toEqual([undefined, true]);
    expect(seen.at(-1)).toMatchObject({ status: "completed" });
    await session.close();
    await ended();
  });

  test("an interrupt ends the turn once as interrupted", async () => {
    const session = await open("hang"), begun = Promise.withResolvers<void>();
    await expect(session.interrupt()).rejects.toThrow("interrupt_refused");
    const events = collect(session, event => { if (event.type === "started") begun.resolve(); });
    await session.startTurn(prompt);
    await begun.promise;
    await session.interrupt();
    expect((await events).at(-1)).toMatchObject({ type: "terminal", status: "interrupted" });
    await session.close();
    await ended();
  });

  test("a lost process after the start has an unknown outcome", async () => {
    const session = await open("lost"), events = collect(session);
    events.catch(() => {});
    await session.startTurn(prompt);
    await expect(events).rejects.toThrow("harness_outcome_unknown");
    await session.close();
    await ended();
  });

  test("a provider failure ends as failed without provider text", async () => {
    const session = await open("failed"), events = collect(session);
    await session.startTurn(prompt);
    const seen = await events;
    expect(seen.at(-1)).toMatchObject({ type: "terminal", status: "failed" });
    expect(JSON.stringify(seen)).not.toContain("Private");
    await session.close();
    await ended();
  });

  test("a silent process or an owner stop before the start leaves nothing behind", async () => {
    await expect(open("silent", { startupMs: 200 })).rejects.toThrow("harness_unavailable");
    await expect(open("text", { signal: AbortSignal.abort() })).rejects.toThrow("harness_unavailable");
    await ended();
  });
});
