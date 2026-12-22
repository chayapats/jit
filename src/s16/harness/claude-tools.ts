import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";

type Frame = Record<string, unknown>;
const record = (value: unknown): value is Frame => !!value && typeof value === "object" && !Array.isArray(value);

/** One live call. The identity comes from the model's own tool_use block, never from the tool's arguments. */
export interface ClaudeToolRequest {
  readonly toolUseId: string;
  readonly name: string;
  readonly arguments: Frame;
  reply: (text: string, success: boolean, images: readonly string[]) => void;
}

/** Same bounds as every other Jit provider reply. */
export function checkToolReply(text: string, images: readonly string[]): void {
  if (typeof text !== "string" || Buffer.byteLength(text) > 16384 || images.length > 8 || images.join("").length > 32768 ||
      images.some(url => !/^data:image\/(png|jpeg);base64,[a-zA-Z0-9+/]+=*$/.test(url))) throw new Error("tool_reply_refused");
}

/**
 * Jit's tools as the single in-process MCP server that the Agent SDK connects over the CLI's own pipe.
 * It opens no port and starts no process. It only relays: the host decides and runs every call.
 */
export function claudeToolServer(
  tools: readonly { name: string; description: string; inputSchema: object }[],
  receive: (request: ClaudeToolRequest) => void,
  fail: () => void,
): McpSdkServerConfigWithInstance {
  // Claude Code cuts longer descriptions. Refuse them instead of showing the model a partial contract.
  if (tools.some(tool => Buffer.byteLength(tool.description) > 2048)) throw new Error("invalid_tools");
  const definitions = tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
  interface Transport { onmessage?: (message: unknown) => void; start?(): Promise<void>; send(message: unknown): Promise<void>; }
  const server = {
    async connect(transport: Transport) {
      transport.onmessage = message => {
        if (!record(message) || message.id === undefined) return; // Notifications need no answer.
        const { id, method } = message, params = record(message.params) ? message.params : {};
        const send = (body: Frame) => { void transport.send({ jsonrpc: "2.0", id, ...body }).catch(fail); };
        if (method === "initialize") return send({ result: { protocolVersion: params.protocolVersion,
          capabilities: { tools: {} }, serverInfo: { name: "jit", version: "0.1.0" } } });
        if (method === "tools/list") return send({ result: { tools: definitions } });
        if (method === "ping") return send({ result: {} });
        if (method !== "tools/call") return send({ error: { code: -32601, message: "Not available" } });
        const meta = record(params._meta) ? params._meta : {}, toolUseId = meta["claudecode/toolUseId"];
        const input = params.arguments ?? {};
        if (typeof toolUseId !== "string" || !tools.some(tool => tool.name === params.name) || !record(input)) return fail();
        receive({ toolUseId, name: params.name as string, arguments: input, reply(text, success, images) {
          send({ result: { isError: !success, content: [{ type: "text", text }, ...images.map(url => {
            const [, mimeType, data] = /^data:([^;]+);base64,(.+)$/.exec(url)!;
            return { type: "image", mimeType, data };
          })] } });
        } });
      };
      await transport.start?.();
    },
    async close() {},
  };
  // The SDK uses only connect and close here. Its class type would pull in the full MCP package.
  return { type: "sdk", name: "jit", instance: server as unknown as McpSdkServerConfigWithInstance["instance"] };
}
