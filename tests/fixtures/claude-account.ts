import { Database } from "bun:sqlite";
import { expect } from "bun:test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { openClaudeAccount } from "../../src/s16/harness/claude-account";
import { claudeBinaries, type ClaudeHost } from "../../src/s16/harness/claude-launch";
import type { ClaudeSdk } from "../../src/s16/harness/claude-sdk";

/** Real account code over the scripted CLI. `active` holds the processes that have not exited. */
export function scriptedClaude(root: string, sdk: ClaudeSdk) {
  const active = new Set<ChildProcessWithoutNullStreams>();
  function cli(scenario: string, args: readonly string[], state = "", env: Record<string, string> = {}) {
    const child = spawn(process.execPath, [join(import.meta.dir, "claude-cli.ts"), scenario, state, ...args], { stdio: "pipe", env, cwd: import.meta.dir });
    active.add(child);
    child.on("exit", () => active.delete(child));
    return child;
  }
  function service(scenario = "normal", options: { db?: Database; state?: string; signInMs?: number; now?: () => number } = {}) {
    const db = options.db ?? new Database(":memory:"), state = options.state ?? mkdtempSync(join(root, "state-"));
    const mode = { scenario }, owner = { generation: 1, present: true }, launches: string[][] = [];
    const host: ClaudeHost = { sha256: claudeBinaries["linux-x64"], home: "/providers/claude", sdk, launch(spec) {
      expect(spec).toMatchObject({ command: "/bin/claude", cwd: "/empty", isolation: "provider-only" });
      launches.push([...spec.args]);
      return cli(mode.scenario, spec.args, state, spec.env.BROWSER ? { BROWSER: spec.env.BROWSER } : {});
    } };
    const account = openClaudeAccount({ db, instanceId: "claude", host, model: "claude-opus-5-5", effort: "medium", ownerGeneration: () => owner.generation,
      ...(options.signInMs ? { signInMs: options.signInMs } : {}), ...(options.now ? { now: options.now } : {}) });
    const guard = () => { if (!owner.present) throw new Error("owner_left"); };
    const act = (action: string, extra = {}) => account.command({ action, revision: account.view().revision, ...extra }, guard);
    const connect = async () => { await act("start"); return act("code", { code: "good#state" }); };
    return { db, state, account, act, connect, mode, owner, launches };
  }
  return { active, cli, service };
}
