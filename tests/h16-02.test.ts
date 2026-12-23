import { afterEach, expect, test } from "bun:test";
import { once } from "node:events";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { openCodexSession } from "../src/s16/harness/codex";
import type { HarnessEvent, HarnessSession } from "../src/s16/harness/session";

const active = new Set<ChildProcessWithoutNullStreams>();
afterEach(() => { for (const child of active) child.kill("SIGKILL"); });
function open(scenario: string, timeoutMs = 5000, signal = new AbortController().signal, startupMs?: number, events?: string[], reads?: string[]) {
  const child = spawn(process.execPath, [join(import.meta.dir, "fixtures/h16-stdio.ts"), scenario],
    { stdio: "pipe", env: {}, cwd: import.meta.dir });
  active.add(child);
  child.on("close", () => active.delete(child));
  return openCodexSession({ child, instanceId: "service", attemptId: "work", cwd: "/sandbox", userId: "user",
    ...(scenario.startsWith("screen-") ? {connection:{accountId:"test",home:"/test",plan:"plus",effort:"high"},tools:[{name:scenario === "screen-lookup" ? "lookup" : "computer_use",description:"Observe a fixture",inputSchema:{}}]} : {}),
    ...(reads ? {reads} : {}),
    ...(events ? {transportEvent:(event:string)=>events.push(event)} : {}),
    model: "fixture-model", timeoutMs, signal, ...(startupMs ? { startupMs } : {}) });
}
async function collect(session: HarnessSession) {
  const events: HarnessEvent[] = [];
  for await (const event of session.events) events.push(event);
  return events;
}
async function lose(session: HarnessSession) {
  try {
    await session.startTurn("hello");
    await collect(session);
  } finally { await session.close(); }
}

test("pinned generated protocol types and license notices match the reviewed files", () => {
  const dir = join(import.meta.dir, "../third_party/codex");
  const hashes = readFileSync(join(dir, "SHA256SUMS"), "utf8").trimEnd().split("\n");
  const paths = ["LICENSE", "NOTICE", ...readdirSync(join(dir, "types"), { recursive: true, encoding: "utf8" })
    .filter(p => p.endsWith(".ts")).map(p => "types/" + p)].sort();
  expect(hashes.map(line => line.slice(66)).sort()).toEqual(paths);
  for (const name of paths) {
    const sha = createHash("sha256").update(readFileSync(join(dir, name))).digest("hex");
    expect(hashes).toContain(sha + "  " + name);
  }
});

for (const scenario of ["normal", "early", "failed"]) {
  test("reassembles split UTF-8 and correlates a single terminal turn: " + scenario, async () => {
    const session = await open(scenario);
    expect(session.capabilities.decisions).toEqual(["decline"]);
    await expect(session.startTurn("x".repeat(8193))).rejects.toThrow("turn_refused");
    await session.startTurn("hello");
    await expect(session.startTurn("hello")).rejects.toThrow("turn_refused");
    const events = await collect(session);
    expect(events.map(e => e.type)).toEqual(["started", "text", "terminal"]);
    expect(events.map(e => e.sequence)).toEqual([1, 2, 3]);
    expect(events[1]).toEqual({ instanceId: "service", attemptId: "work", threadId: "thread-a", turnId: "turn-a",
      type: "text", itemId: "shared", delta: "café", sequence: 2 });
    expect(events[2]).toMatchObject({ status: scenario === "failed" ? "failed" : "completed" });
    await session.close();
    await session.close();
  });
}

test("bad negotiation fails before the task and never propagates peer text", async () => {
  for (const mode of ["bad-version", "duplicate-reply", "rpc-error", "bad-json", "invalid-utf8", "lost-init",
    "oversize", "unknown-rpc", "api", "switch", "instructions", "hidden-env", "implicit-env", "extra-root", "full", "auto", "network"]) {
    await expect(open(mode)).rejects.toThrow("harness_unavailable");
  }
  expect(active.size).toBe(0);
});

test("timeout and owner stop before handshake reap the child", async () => {
  await expect(open("hang", 100)).rejects.toThrow("harness_unavailable");
  await expect(open("hang", 5000, AbortSignal.abort())).rejects.toThrow("harness_unavailable");
  expect(active.size).toBe(0);
});

test("deny only the live callback, correlate string and number IDs, refuse forged or replayed input", async () => {
  const session = await open("callbacks");
  await session.startTurn("hello");
  const events = session.events[Symbol.asyncIterator]();
  expect((await events.next()).value.type).toBe("started");
  async function request() {
    const event = await events.next();
    if (event.done || event.value.type !== "request") throw new Error("missing_request");
    return event.value.request;
  }
  const first = await request(), second = await request(), permissions = await request();
  expect(first.callbackId).toBe("first");
  expect(second.callbackId).toBe("second");
  expect(permissions.kind).toBe("permissions");
  expect(() => session.respond({ ...first }, "decline")).toThrow("decision_refused");
  expect(() => session.respond(first, "acceptForSession" as never)).toThrow("decision_refused");
  session.respond(second, "decline");
  expect(() => session.respond(second, "decline")).toThrow("decision_refused");
  session.respond(permissions, "decline");
  session.respond(first, "decline");
  expect((await events.next()).value).toMatchObject({ type: "terminal", status: "completed" });
  expect((await events.next()).done).toBe(true);
  await session.close();
});

test("a lost response is never replayed or reported as successful", async () => {
  const session = await open("lost-reply");
  await session.startTurn("hello");
  const consume = async () => {
    for await (const event of session.events) {
      if (event.type !== "request") continue;
      session.respond(event.request, "decline");
      expect(() => session.respond(event.request, "decline")).toThrow("decision_refused");
    }
  };
  await expect(consume()).rejects.toThrow("harness_outcome_unknown");
  await session.close();
});

test("opaque protocol rejection categories preserve the unknown-outcome fence", async () => {
  for (const [mode, failure] of [
    ["wrong-thread", "protocol_identity"], ["wrong-turn", "protocol_terminal"], ["unsupported", "protocol_callback"],
  ] as const) {
    const codes: string[] = [];
    await expect(lose(await open(mode,5000,undefined,undefined,codes))).rejects.toThrow("harness_outcome_unknown");
    expect(codes).toEqual([failure]);
  }
});

test("invalid or lost frames after write are uncertain, including an unconsumed event backlog", async () => {
  for (const mode of ["duplicate", "lost-start", "eof", "wrong-thread", "wrong-turn", "unsupported", "reroute"]) {
    await expect(lose(await open(mode))).rejects.toThrow("harness_outcome_unknown");
  }
  const full = await open("flood");
  const stopped = once(Array.from(active)[0]!, "close");
  await full.startTurn("hello");
  await stopped;
  await expect(collect(full)).rejects.toThrow("harness_outcome_unknown");
  await full.close();
  expect(active.size).toBe(0);
});

test("interrupt waits for a correlated terminal and fences late success", async () => {
  for (const mode of ["interrupt", "terminal-first", "late-complete"]) {
    const session = await open(mode);
    await session.startTurn("hello");
    await session.interrupt();
    if (mode !== "late-complete") expect((await collect(session)).at(-1)).toMatchObject({ type: "terminal", status: "interrupted" });
    else await expect(collect(session)).rejects.toThrow("harness_outcome_unknown");
    await session.close();
  }
});

test("abort while waiting for a start acknowledgement fences further submission", async () => {
  const controller = new AbortController();
  const session = await open("blocked-start", 5000, controller.signal);
  const started = session.startTurn("hello");
  controller.abort();
  await expect(started).rejects.toThrow("harness_outcome_unknown");
  await expect(session.startTurn("hello")).rejects.toThrow("turn_refused");
  await session.close();
  expect(active.size).toBe(0);
});

test("a burst of short Unicode deltas preserves exact message boundaries and bytes", async () => {
  const session = await open("burst");
  try {
    await session.startTurn("hello");
    const events = await collect(session);
    expect(events.at(-1)).toMatchObject({ type: "terminal", status: "completed" });
    const text = events.filter(event => event.type === "text");
    expect(text.filter(event => event.itemId === "intro").map(event => event.delta).join("")).toBe("café ".repeat(80));
    expect(text.filter(event => event.itemId === "answer").map(event => event.delta).join("")).toBe("café ".repeat(240));
    expect(events.map(e => e.sequence)).toEqual(events.map((_, i) => i + 1));
  } finally { await session.close(); }
});

test("assistant startup deadlines independently fence stalled negotiation and a missing turn acknowledgement", async () => {
  await expect(open("hang", 30000, undefined, 100)).rejects.toThrow("harness_unavailable");
  const session = await open("blocked-start", 30000, undefined, 700);
  try {
    await expect(session.startTurn("hello")).rejects.toThrow();
    await expect(session.startTurn("hello")).rejects.toThrow("turn_refused");
  } finally { await session.close(); }
  expect(active.size).toBe(0);
}, 5000);

test("a native reconnect keeps a single acknowledged turn and never dispatches the observation again", async () => {
  const signals: string[] = [];
  const session = await open("screen-read",5000,undefined,undefined,signals);
  await session.startTurn("hello");
  const events: string[] = [];
  for await (const event of session.events) {
    events.push(event.type);
    if (event.type === "tool") session.toolResult!(event.call,"observed",true);
  }
  await session.close();
  expect(events).toEqual(["started","tool","reconnecting","text","terminal"]);
  expect(signals).toEqual(["reconnecting"]);
});

test("only the enrolled matching turn can accept an explicit transient retry before input", async () => {
  const codes: string[] = [];
  const ok = await open("retry-ok",5000,undefined,undefined,codes);
  await ok.startTurn("hello");
  expect((await collect(ok)).map(e=>e.type)).toEqual(["started","reconnecting","text","terminal"]);
  await ok.close();
  expect(codes).toEqual(["reconnecting"]);
  await expect(lose(await open("retry-ok"))).rejects.toThrow("harness_outcome_unknown");
  for (const mode of ["retry-wrong","retry-false","retry-quota","retry-denied","screen-pending","screen-input"]) {
    const reasons: string[] = [];
    const session = await open(mode,5000,undefined,undefined,reasons);
    const run = async () => {
      await session.startTurn("hello");
      for await (const e of session.events) {
        if (e.type === "tool" && mode === "screen-input") session.toolResult!(e.call,"sent",true);
      }
    };
    await expect(run()).rejects.toThrow("harness_outcome_unknown");
    await session.close();
    expect(reasons).toEqual(["provider_error"]);
  }
});

test("a transient reconnect is possible after a pure read, also a failed one, and never after another call", async () => {
  const run = async (reads: string[], success: boolean) => {
    const session = await open("screen-lookup", 5000, undefined, undefined, [], reads), seen: string[] = [];
    try {
      await session.startTurn("hello");
      for await (const event of session.events) {
        seen.push(event.type);
        if (event.type === "tool") session.toolResult!(event.call, "found", success);
      }
    } finally { await session.close(); }
    return seen;
  };
  for (const success of [true, false]) expect(await run(["lookup"], success)).toEqual(["started", "tool", "reconnecting", "text", "terminal"]);
  await expect(run([], true)).rejects.toThrow("harness_outcome_unknown");
});
