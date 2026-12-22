import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

/** SHA-256 of `sdk.mjs` in the pinned Agent SDK package. It is one self-contained file. */
export const claudeSdkSha256 = "0aec5268415b2a033890baa430cb90f29528aac0a0d7d0ee351ebd2e72375c47";

type Frame = Record<string, unknown>;

/** The fields that Jit reads. Other system subtypes exist and carry no answer, tool or authority. */
export type ClaudeMessage = { session_id?: string; parent_tool_use_id?: string | null } & (
  | { type: "system"; subtype: "init"; claude_code_version: string; model: string; permissionMode: string; apiKeySource: string;
      tools: string[]; plugins: { path: string }[]; mcp_servers: { name: string; status: string }[] }
  | { type: "system"; subtype: "api_retry"; usage_limit?: { resets_at?: unknown; rate_limit_type?: unknown } }
  | { type: "system"; subtype: "status" }
  | { type: "rate_limit_event"; rate_limit_info: unknown }
  | { type: "stream_event"; event: { type: "message_start"; message: { id: string; model: string } }
      | { type: "content_block_delta"; delta: { type: "text_delta"; text: string } | { type: "input_json_delta" } } | { type: "ping" } }
  | { type: "assistant"; error?: string; message: { id: string; model: string;
      content: ({ type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: unknown })[] } }
  | { type: "user" | "tool_progress" | "tool_use_summary" }
  | { type: "result"; subtype: string; is_error: boolean; terminal_reason?: string; stop_reason: string | null; structured_output?: unknown });

/** One part of a message to Claude Code: the prepared prompt, or one screen image that Jit read for it. */
export type ClaudeContent = { type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: string; data: string } };
/** The single message that starts a turn. Plain text is the usual form. Parts are only for a turn with an image. */
export interface ClaudeUserMessage { type: "user"; message: { role: "user"; content: string | ClaudeContent[] }; parent_tool_use_id: null; session_id: string; }

/** One live process. The usage call is marked experimental by Anthropic, so its answer stays unparsed here. */
export interface ClaudeQuery extends AsyncIterable<ClaudeMessage> {
  initializationResult(): Promise<{ account: unknown; models: unknown }>;
  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(options: { skipBehaviors: true }): Promise<unknown>;
  interrupt(): Promise<unknown>;
  close(): void;
}

/** The one entry point of the Agent SDK that Jit uses. */
export interface ClaudeSdk { query(input: { prompt: AsyncIterable<ClaudeUserMessage>; options: Frame }): ClaudeQuery; }

/**
 * Load the reviewed SDK from a protected host folder. It is not a dependency of the Jit service, because an
 * installed Jit accepts an upgrade only with an unchanged lockfile (ADR 0128) and Jit may not redistribute it.
 */
export async function loadClaudeSdk(path: string): Promise<ClaudeSdk> {
  try {
    if (!isAbsolute(path) || basename(path) !== "sdk.mjs" ||
        createHash("sha256").update(readFileSync(path)).digest("hex") !== claudeSdkSha256) throw new Error("claude_unavailable");
    const { query } = await import(pathToFileURL(path).href) as ClaudeSdk;
    if (typeof query !== "function") throw new Error("claude_unavailable");
    return { query };
  } catch { throw new Error("claude_unavailable"); }
}
