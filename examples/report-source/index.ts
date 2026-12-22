/** A stateless read-only MCP endpoint over two synthetic rows. No host paths or arbitrary queries. */
export const rows = [{ week: 1, views: 1200, saves: 100 }, { week: 2, views: 1500, saves: 128 }] as const;
const tool = {
  name: "campaign_week", description: "Read one week of the example campaign report.",
  inputSchema: { type: "object", additionalProperties: false, properties: { week: { type: "integer", enum: [1, 2] } }, required: ["week"] },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};

/** Mount this handler behind the operator's HTTPS access controls. The example has no credentials. */
export async function campaignSource(req: Request) {
  if (req.method !== "POST" || new URL(req.url).pathname !== "/mcp") return new Response(null, { status: 405 });
  const data = await req.json().catch(() => null);
  if (data?.jsonrpc !== "2.0") return new Response(null, { status: 400 });
  const ok = (result: unknown) => Response.json({ jsonrpc: "2.0", id: data.id, result });
  if (data.method === "initialize") return ok({ protocolVersion: "2025-06-18", serverInfo: { name: "campaign", version: "1.0.0" }, capabilities: { tools: {} } });
  if (data.method === "notifications/initialized") return new Response(null, { status: 202 });
  if (data.method === "tools/list") return ok({ tools: [tool] });
  if (data.method === "tools/call" && data.params?.name === tool.name) {
    const args = data.params.arguments;
    const row = args && Object.keys(args).length === 1 && rows.find(item => item.week === args.week);
    return ok({ isError: !row, content: [{ type: "text", text: row ? JSON.stringify(row) : "Choose week 1 or 2." }] });
  }
  return Response.json({ jsonrpc: "2.0", id: data.id, error: { code: -32601, message: "Unknown method or tool" } });
}

if (import.meta.main) Bun.serve({ hostname: "127.0.0.1", port: 3307, fetch: campaignSource, maxRequestBodySize: 16384 });
