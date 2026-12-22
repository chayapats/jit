import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { ClaudeSdk } from "./claude-sdk";

/** The Agent SDK and the Claude Code executable are one matched, reviewed pair. */
export const claudeVersion = "2.1.348";
export const claudeSdkVersion = "0.3.348";
/** Anthropic's own checksums, from manifest.json in the pinned Agent SDK package. */
export const claudeBinaries = {
  "linux-x64": "4b9d91c439fe61367d06c797a894a59838b82b8b381425660361cf04cfcc5257",
  "linux-arm64": "e39ac5dcb574a0bb2055c2e1b192f9ec81e4a2b9d42fd07e7fa119d04f06f8ee",
} as const;

export const claudeEfforts = ["low", "medium", "high", "xhigh", "max"] as const;
export type ClaudeEffort = typeof claudeEfforts[number];

/** One exact process request. The launcher starts these bytes in the provider sandbox and nothing else. */
export interface ClaudeLaunch {
  readonly command: "/bin/claude";
  readonly args: readonly string[];
  readonly cwd: "/empty";
  readonly env: Readonly<Record<string, string>>;
  readonly isolation: "provider-only";
}

/**
 * Protected launcher contract. The owner installs the unmodified executable. The launcher checks its
 * checksum, then runs it with a private configuration directory that no other process can read.
 */
export interface ClaudeHost {
  readonly sha256: string;
  readonly home: string;
  /** The matching Agent SDK, loaded with `loadClaudeSdk` from the same protected host folder. */
  readonly sdk: ClaudeSdk;
  launch(spec: ClaudeLaunch): ChildProcessWithoutNullStreams;
}

/**
 * Attachments are off because Claude Code expands `@path` in any prompt text, including untrusted
 * quotes, into the content of that local file. The client name is Jit's own, as Anthropic asks.
 */
export function claudeEnvironment(home: string): Record<string, string> {
  if (!/^\/providers\/[a-zA-Z0-9_-]{1,80}$/.test(home)) throw new Error("claude_unavailable");
  return {
    HOME: "/empty", PATH: "/bin", CLAUDE_CONFIG_DIR: home,
    CLAUDE_AGENT_SDK_CLIENT_APP: "jit/0.1.0",
    CLAUDE_CODE_DISABLE_ATTACHMENTS: "1", ENABLE_TOOL_SEARCH: "false",
    DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1",
  };
}

/** Fail closed before any process starts when the installed pair is not the reviewed one. */
export function checkClaudeHost(host: Pick<ClaudeHost, "sha256" | "home">): void {
  if (!Object.values(claudeBinaries).some(sha => sha === host.sha256)) throw new Error("claude_unavailable");
  claudeEnvironment(host.home);
}

const tool = /^[A-Za-z0-9_-]{1,54}$/;
/** A rule for every tool of the one server. Claude Code reports the exact set before a turn may use it. */
export const claudeAllowed = "mcp__jit";

function schemaText(text: string): boolean {
  try { return text.length <= 4096 && JSON.stringify(JSON.parse(text)) === text && JSON.parse(text).type === "object"; }
  catch { return false; }
}

/**
 * The exact request that the pinned SDK makes for one Jit turn. The adapter compares both before use.
 * It names Jit's server and none of its tools, because the process starts before Jit records that disclosure.
 */
export function claudeTurnLaunch(input: {
  home: string; model: string; effort: ClaudeEffort; tools: readonly string[]; maxTurns: number;
  /** Fixed answer shape, as JSON text. Only a turn without tools may have one. */
  schema?: string | undefined;
}): ClaudeLaunch {
  const { model, effort, tools, maxTurns, schema } = input;
  if (!/^claude-[a-z0-9-]{1,60}$/.test(model) || !claudeEfforts.includes(effort) || tools.length > 32 ||
      new Set(tools).size !== tools.length || tools.some(name => !tool.test(name)) ||
      !Number.isSafeInteger(maxTurns) || maxTurns < 1 || maxTurns > 128 ||
      schema !== undefined && (tools.length || !schemaText(schema))) throw new Error("claude_unavailable");
  return {
    command: "/bin/claude", cwd: "/empty", isolation: "provider-only",
    args: ["--output-format", "stream-json", "--verbose", "--input-format", "stream-json",
      `--effort=${effort}`, `--max-turns=${maxTurns}`, `--model=${model}`,
      ...(schema === undefined ? [] : [`--json-schema=${schema}`]),
      ...(tools.length ? [`--allowedTools=${claudeAllowed}`] : []),
      "--tools=", "--setting-sources=", "--strict-mcp-config", "--permission-mode=dontAsk",
      "--include-partial-messages", "--await-initialize", "--no-session-persistence", "--initialize-fields=settings"],
    env: { ...claudeEnvironment(input.home), CLAUDE_CODE_ENTRYPOINT: "sdk-ts", CLAUDE_AGENT_SDK_VERSION: claudeSdkVersion,
      CLAUDE_CODE_SDK_READS_SESSION_STATE: "1", BUN_ENABLE_CRASH_REPORTING: "0" },
  };
}

/**
 * No built-in tool is offered at all. These settings also refuse the file reads that Claude Code makes for
 * itself. `disallowedTools` hides a tool but does not stop those reads (checked against the pinned binary).
 */
export const claudeSettings = { permissions: { deny: ["Read", "Edit", "Bash", "WebFetch", "WebSearch"] } };
