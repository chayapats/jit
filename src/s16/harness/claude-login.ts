/*
 * Adapted from T3 Code: apps/server/src/provider/ClaudeAuth.ts at ad007308c53b465ae9aaf6830f1a558f1bf11217
 * https://github.com/pingdotgg/t3code
 * Copyright (c) 2026 T3 Tools Inc. MIT License, included at third_party/t3code/LICENSE.
 * Modified for Jit: plain Bun code without Effect, one sign-in method, a launcher-owned sandbox,
 * a code check that lets the owner correct a bad paste, and an account identity read from `claude auth status`.
 */
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { claudeSignInUrl } from "../client/claude-account";
import { claudeEnvironment, type ClaudeHost } from "./claude-launch";

// Terminal colour and link sequences surround the printed address.
const ansiEscape = /\u001b(?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\[[0-9;?]*[ -/]*[@-~])/gu;
const httpsToken = /https:\/\/\S+/gu;
const trailingPunctuation = /[.,;:!?)>\]"']+$/u;

/** The first Anthropic sign-in link in the CLI's own output. Ignore every other address. */
export function extractClaudeSignInUrl(text: string): string | null {
  for (const [token] of text.replace(ansiEscape, "").matchAll(httpsToken)) {
    const url = token.replace(trailingPunctuation, "");
    if (claudeSignInUrl(url)) return url;
  }
  return null;
}

/** Claude's page shows two parts joined by a number sign. An incomplete paste leaves the CLI waiting. */
export function claudeCode(value: unknown): string | null {
  const code = typeof value === "string" ? value.trim() : "";
  return code.length <= 4096 && /^[^\s#]+#[^\s#]+$/.test(code) ? code : null;
}

function start(host: ClaudeHost, args: readonly string[]): ChildProcessWithoutNullStreams {
  // BROWSER=true makes the CLI print its link. No browser opens on the server.
  const child = host.launch({ command: "/bin/claude", args, cwd: "/empty", isolation: "provider-only",
    env: { ...claudeEnvironment(host.home), BROWSER: "true" } });
  child.stderr.resume();
  for (const source of [child.stdin, child.stdout, child.stderr]) source.on("error", () => {});
  return child;
}
/** Resolves with the exit code, or null for a failed start, a signal or a deadline. */
function exited(child: ChildProcessWithoutNullStreams, timeoutMs: number): Promise<number | null> {
  return new Promise(resolve => {
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(null); }, timeoutMs);
    const done = (code: number | null) => { clearTimeout(timer); resolve(code); };
    child.once("error", () => done(null));
    child.once("close", done);
  });
}
async function command(host: ClaudeHost, args: readonly string[]) {
  const child = start(host, args), chunks: Buffer[] = [];
  let size = 0;
  child.stdout.on("data", (chunk: Buffer) => {
    if ((size += chunk.length) > 64 * 1024) child.kill("SIGKILL");
    else chunks.push(chunk);
  });
  child.stdin.end();
  return { code: await exited(child, 30_000), text: () => Buffer.concat(chunks).toString("utf8") };
}

export interface ClaudeIdentity { readonly organization: string; readonly email: string; readonly plan: string; }
export type ClaudeStatus = { signedIn: false } | { signedIn: true; identity: ClaudeIdentity | null };

/** `identity` is null when the CLI holds any other credential than a personal plan sign-in. */
export async function claudeStatus(host: ClaudeHost): Promise<ClaudeStatus> {
  const { code, text } = await command(host, ["auth", "status", "--json"]);
  if (code !== 0 && code !== 1) throw new Error("claude_unavailable");
  const value = JSON.parse(text()) as Record<string, unknown>;
  if (value?.loggedIn === false && code === 1) return { signedIn: false };
  if (value?.loggedIn !== true || code !== 0) throw new Error("claude_unavailable");
  const { authMethod, apiProvider, orgId, email, subscriptionType } = value;
  const named = (field: unknown): field is string => typeof field === "string" && /^[A-Za-z0-9_-]{1,160}$/.test(field);
  return { signedIn: true, identity: authMethod === "claude.ai" && apiProvider === "firstParty" && named(orgId) && named(subscriptionType) &&
    typeof email === "string" && /^[^\s@]{1,100}@[^\s@]{1,150}$/.test(email) ? { organization: orgId, email, plan: subscriptionType } : null };
}

export async function claudeLogout(host: ClaudeHost): Promise<void> {
  if ((await command(host, ["auth", "logout"])).code !== 0) throw new Error("claude_unavailable");
}

/**
 * Run the unmodified `claude auth login` and pass only the one-time code to its input. Claude Code exchanges
 * the code with Anthropic and keeps the result. Jit never receives, reads or stores a Claude credential.
 */
export function claudeSignIn(host: ClaudeHost, timeoutMs = 10 * 60_000) {
  const child = start(host, ["auth", "login", "--claudeai"]);
  const link = Promise.withResolvers<string>();
  link.promise.catch(() => {});
  const late = setTimeout(() => child.kill("SIGKILL"), Math.min(30_000, timeoutMs));
  let output = "", sent = false, ended = false;
  child.stdout.on("data", (chunk: Buffer) => {
    if (output.length > 64 * 1024) return void child.kill("SIGKILL");
    output += chunk.toString("utf8");
    // Wait for the line to end. A partial address can already look valid.
    const url = extractClaudeSignInUrl(output.slice(0, output.lastIndexOf("\n") + 1));
    if (url) { clearTimeout(late); link.resolve(url); }
  });
  const finished = exited(child, timeoutMs).then(code => {
    ended = true;
    clearTimeout(late);
    output = "";
    link.reject(new Error("claude_unavailable"));
    return sent && code === 0;
  });
  return {
    url: link.promise,
    /** True only when the CLI itself accepted the code. Read the account afterwards. */
    finished,
    /** The argument is a one-time secret. Never log it. It is sent once. */
    submit(code: string) {
      if (sent || ended || claudeCode(code) !== code) throw new Error("claude_code_refused");
      sent = true;
      child.stdin.write(`${code}\n`);
    },
    async cancel() { if (!ended) child.kill("SIGKILL"); await finished; },
  };
}
