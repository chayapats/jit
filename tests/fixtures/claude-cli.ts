// Scripted stand-in for the pinned Claude Code executable. The frames follow a recording of version 2.1.348.
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [, , scenario = "normal", state = "", ...args] = process.argv;
const signedIn = join(state, "signed-in");
const write = (frame: unknown) => process.stdout.write(JSON.stringify(frame) + "\n");
const email = scenario === "other-account" ? "other@example.com" : "owner@example.com";

if (args[0] === "auth") {
  if (args[1] === "status") {
    const loggedIn = existsSync(signedIn);
    write(loggedIn ? { loggedIn, authMethod: scenario === "console" ? "console" : "claude.ai", apiProvider: "firstParty", email, orgId: "org-1", subscriptionType: "pro" }
      : { loggedIn, authMethod: "none", apiProvider: "firstParty" });
    process.exit(loggedIn ? 0 : 1);
  }
  if (args[1] === "logout") { rmSync(signedIn, { force: true }); process.exit(0); }
  if (process.env.BROWSER !== "true") process.exit(3); // A browser on the server would be a defect.
  process.stdout.write("Opening browser to sign in...\nIf the browser didn't open, visit: \u001b[1mhttps://claude.ai/oauth/auth");
  await Bun.sleep(20); // The address arrives in two parts.
  process.stdout.write("orize?code=true&state=abc\u001b[0m\n\nPaste code here if prompted > ");
  for await (const line of console) {
    if (line === "good#state") { writeFileSync(signedIn, ""); process.exit(0); }
    if (line === "hang#state") continue;
    process.exit(1);
  }
  process.exit(1);
}

/** What the scripted plan and model do in scenario "chat". A test rewrites `chat.json` between turns. */
export interface ChatScript {
  /** Answer to a turn with a fixed shape. */ intent?: object;
  answer?: string;
  calls?: { name: string; arguments: object }[];
  /** Percent of the weekly limit of each model family, or of `all`, and when it resets. */
  used?: Record<string, number>; resetsAt?: string;
  /** Usage credits are on. */ credits?: boolean;
  /** The turn ends with this error of the CLI. */ error?: string;
  /** Only a helper ends with this error. */ helperError?: string;
  /** The answer starts and never ends. */ hang?: boolean;
}
/** One line of `turns.jsonl`. */
export interface ChatTurnRecord { model: string; effort: string; shaped: boolean; tools: string[]; prompt: Record<string, any>; images: number }

const session_id = "11111111-2222-4333-8444-555555555555", model = args.find(arg => arg.startsWith("--model="))!.slice(8);
const script = (): ChatScript => scenario === "chat" ? JSON.parse(readFileSync(join(state, "chat.json"), "utf8")) : {};
const shaped = args.some(arg => arg.startsWith("--json-schema="));
let mcpId = 0, step = 0;
let next: ((reply: string) => void) | undefined;
const tools: string[] = [];
const stream = (event: object, extra = {}) => write({ type: "stream_event", event, parent_tool_use_id: null, session_id, ...extra });
const start = (id: string, name = model) => stream({ type: "message_start", message: { id, type: "message", role: "assistant", model: name, content: [] } });
const text = (value: string) => stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: value } });
const assistant = (id: string, content: object[], extra = {}) => write({ type: "assistant", message: { id, type: "message", role: "assistant", model, content }, parent_tool_use_id: null, session_id, ...extra });
const call = (toolUseId: string, name: string, input: object) => write({ type: "control_request", request_id: `mcp-${++mcpId}`,
  request: { subtype: "mcp_message", server_name: "jit", message: { jsonrpc: "2.0", id: mcpId, method: "tools/call", params: { name, arguments: input, _meta: { "claudecode/toolUseId": toolUseId } } } } });
const result = (extra = {}) => write({ type: "result", subtype: "success", is_error: false, num_turns: 1, stop_reason: "end_turn", terminal_reason: "completed", result: "", session_id, ...extra });
const limits = { status: "allowed", rateLimitType: "five_hour", overageStatus: "rejected", overageDisabledReason: "org_level_disabled", isUsingOverage: false };

/** Answer from the script, one tool call after the other. */
function chat(content: string, images: number) {
  const { intent, answer = "Claude answer", calls = [], helperError, hang, ...rest } = script();
  const error = rest.error ?? (/^Analyze (?:only the assigned task|this untrusted assignment)/.test(JSON.parse(content).instruction) ? helperError : undefined);
  const record: ChatTurnRecord = { model, effort: args.find(arg => arg.startsWith("--effort="))!.slice(9), shaped, tools: tools.map(name => name.slice(10)), prompt: JSON.parse(content), images };
  appendFileSync(join(state, "turns.jsonl"), JSON.stringify(record) + "\n");
  if (error) { assistant("msg_x", [{ type: "text", text: "Private provider text" }], { error }); return result({ is_error: true, terminal_reason: "api_error" }); }
  start("msg_1");
  if (hang) return text("Partial");
  if (shaped) {
    const input = intent ?? { intent: "answer", purposeId: "owner_requested_work", resourceIds: [], access: "read", subject: null };
    assistant("msg_1", [{ type: "tool_use", id: "toolu_s", name: "StructuredOutput", input }]);
    return result({ stop_reason: "tool_use", structured_output: input });
  }
  let index = 0;
  const offered = calls.filter(({ name }) => record.tools.includes(name));
  next = () => {
    const item = offered[index++], id = `toolu_${index}`;
    if (!item) { next = undefined; start(`msg_${index + 1}`); text(answer); return result(); }
    assistant(`msg_${index}`, [{ type: "tool_use", id, name: `mcp__jit__${item.name}`, input: item.arguments }]);
    start(`msg_${index}b`);
    call(id, item.name, item.arguments);
  };
  next("");
}

function turn(message: string | { type: string; text?: string }[]) {
  const content = typeof message === "string" ? message : message[0]!.text!;
  if (content.includes("@") || !content.startsWith("{")) process.exit(4); // Neither a file mention nor a command may arrive.
  if (scenario === "hang-start") return;
  write({ type: "system", subtype: "init", cwd: "/empty", session_id, tools: scenario === "extra-tool" ? [...tools, "Bash"] : shaped ? ["StructuredOutput"] : tools, model: scenario === "other-model" ? "claude-other-1" : model,
    mcp_servers: tools.length ? [{ name: "jit", status: scenario === "tools-lost" ? "failed" : "connected", source: "sdk" }] : [], permissionMode: "dontAsk", apiKeySource: scenario === "api-key" ? "ANTHROPIC_API_KEY" : "none",
    claude_code_version: scenario === "other-version" ? "2.1.349" : "2.1.348", slash_commands: [], skills: [], plugins: scenario === "plugin" ? [{ name: "x", path: "/tmp/x" }] : [{ name: "cc", path: "builtin" }], output_style: "default" });
  write({ type: "system", subtype: "status", status: "requesting", session_id });
  write({ type: "rate_limit_event", rate_limit_info: scenario === "overage" ? { ...limits, isUsingOverage: true } : limits, session_id });
  if (scenario === "chat") return chat(content, typeof message === "string" ? 0 : message.length - 1);
  if (scenario === "usage-wait") return write({ type: "system", subtype: "api_retry", attempt: 1, max_retries: 10, retry_delay_ms: 1000, error_status: 429, error: "rate_limit", usage_limit: { resets_at: 1 }, session_id });
  if (scenario === "error") { assistant("msg_x", [{ type: "text", text: "Private provider text" }], { error: "server_error" }); return result({ is_error: true, terminal_reason: "api_error" }); }
  if (scenario === "refusal") { start("msg_1"); text("No"); return result({ stop_reason: "refusal" }); }
  if (scenario === "no-stream") { assistant("msg_1", [{ type: "text", text: "Whole answer" }]); return result(); }
  if (scenario === "fallback") return start("msg_1", "claude-other-1");
  if (scenario === "dated") { start("msg_1", `${model}-20261215`); text("ok"); return result(); }
  if (scenario === "unknown-type") return write({ type: "surprise", session_id });
  if (scenario === "other-session") return write({ type: "stream_event", event: { type: "ping" }, parent_tool_use_id: null, session_id: "99999999-2222-4333-8444-555555555555" });
  if (scenario === "subagent") return stream({ type: "ping" }, { parent_tool_use_id: "toolu_9" });
  if (scenario === "exit") { start("msg_1"); text("part"); process.exit(0); }
  if (scenario === "hang") { start("msg_1"); return text("part"); }
  if (scenario === "retry") { start("msg_1"); text("lost"); write({ type: "system", subtype: "api_retry", attempt: 1, max_retries: 10, retry_delay_ms: 1, error_status: 529, error: "overloaded", session_id }); start("msg_2"); text("kept"); return result(); }
  if (!tools.length) { start("msg_1"); text("caf"); text("é"); return result(); }
  start("msg_1"); text("Checking");
  if (scenario === "forged") { call("toolu_1", "lookup", { q: "x" }); return setTimeout(result, 50); }
  if (scenario === "mismatch") { call("toolu_1", "lookup", { q: "other" }); return assistant("msg_1", [{ type: "tool_use", id: "toolu_1", name: "mcp__jit__lookup", input: { q: "x" } }]); }
  if (scenario === "early-call") { call("toolu_1", "lookup", { q: "x" }); return setTimeout(() => assistant("msg_1", [{ type: "tool_use", id: "toolu_1", name: "mcp__jit__lookup", input: { q: "x" } }]), 30); }
  if (scenario === "batch") {
    const moves = [{ action: "screenshot" }, { action: "click", x: 1, y: 2 }];
    assistant("msg_1", moves.map((input, i) => ({ type: "tool_use", id: `toolu_${i + 1}`, name: "mcp__jit__computer_use", input })));
    return moves.forEach((input, i) => call(`toolu_${i + 1}`, "computer_use", input));
  }
  if (scenario === "unknown-tool") { assistant("msg_1", [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "id" } }]); start("msg_2"); text("Done"); return result(); }
  assistant("msg_1", [{ type: "tool_use", id: "toolu_1", name: "mcp__jit__lookup", input: { q: "x" } }]);
  call("toolu_1", "lookup", { q: "x" });
}

// Far ahead, because the account under test reads the real clock and drops a limit whose reset has passed.
const { used = {}, resetsAt = "2099-12-22T18:00:00Z", credits = scenario === "credits" } = args.length ? script() : {};
const window = (utilization: number) => ({ utilization, resets_at: resetsAt });
const levels = ["low", "medium", "high", "xhigh", "max"];
const models = Object.entries({ opus: "claude-opus-5-5", sonnet: "claude-sonnet-5-5", haiku: "claude-haiku-5-5" }).map(([value, resolvedModel]) =>
  ({ value, resolvedModel, supportsEffort: true, supportedEffortLevels: value === "haiku" ? levels.slice(0, 3) : levels }));
for await (const line of console) {
  const frame = JSON.parse(line);
  if (frame.type === "user") { turn(frame.message.content); continue; }
  if (frame.type === "control_response") {
    const reply = frame.response.response.mcp_response;
    if (next) { next(reply.result.content[0].text); continue; }
    if (step++ !== (scenario === "batch" ? 1 : 0)) continue;
    start("msg_2"); text(`Tool said ${reply.result.content[0].text}${reply.result.isError ? " (error)" : ""}`); result();
    continue;
  }
  const { request, request_id } = frame;
  if (scenario === "hang-init") continue;
  if (scenario === "exit-init") process.exit(1);
  const answer = (response: unknown) => write({ type: "control_response", response: { subtype: "success", request_id, response } });
  if (request.subtype === "initialize") {
    if (!request.settings?.permissions?.deny?.includes("Read")) process.exit(5);
    tools.push(...(request.sdkMcpServerManifests?.jit?.toolsListResult.tools ?? []).map((tool: { name: string }) => `mcp__jit__${tool.name}`));
    answer({ commands: [], agents: [], output_style: "default", available_output_styles: [], models, settings_applied: true,
      account: { email, subscriptionType: "pro", tokenSource: "claude.ai", apiProvider: "firstParty", ...(scenario === "key" ? { apiKeySource: "ANTHROPIC_API_KEY" } : {}) } });
  } else if (request.subtype === "get_usage") answer({ session: {}, subscription_type: "pro", rate_limits_available: true, behaviors: null,
    rate_limits: { five_hour: window(scenario === "full" ? 100 : used.all ?? 12), seven_day: window(40), seven_day_opus: used.opus ? window(used.opus) : null,
      extra_usage: scenario === "unreported" ? null : { is_enabled: credits, monthly_limit: null, used_credits: null, utilization: null } } });
  else if (request.subtype === "interrupt") { answer({}); result({ subtype: "error_during_execution", is_error: true, terminal_reason: "aborted_streaming", errors: [] }); }
  else answer({});
}
