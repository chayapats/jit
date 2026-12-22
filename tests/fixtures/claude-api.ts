/** Offline stand-in for the Messages API. It lets a real Claude Code binary run without an account or a network. */
export type Script = (body: { model: string; messages: { role: string; content: unknown }[]; tools?: { name: string }[] }, request: number) =>
  { text?: string[]; tool?: { id: string; name: string; input: object }; hang?: true; status?: number };

export function claudeApi(script: Script) {
  const bodies: Parameters<Script>[0][] = [];
  const usage = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (!new URL(request.url).pathname.endsWith("/v1/messages")) return new Response("{}", { status: 404 });
    const body = await request.json() as Parameters<Script>[0];
    bodies.push(body);
    const step = script(body, bodies.length);
    if (step.status) return Response.json({ type: "error", error: { type: "api_error", message: "scripted" } }, { status: step.status });
    const events: object[] = [{ type: "message_start", message: { id: `msg_${bodies.length}`, type: "message", role: "assistant",
      model: body.model, content: [], stop_reason: null, stop_sequence: null, usage } }];
    let index = 0;
    if (step.text) {
      events.push({ type: "content_block_start", index, content_block: { type: "text", text: "" } },
        ...step.text.map(text => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })));
      if (!step.hang) events.push({ type: "content_block_stop", index: index++ });
    }
    if (step.tool) events.push({ type: "content_block_start", index, content_block: { type: "tool_use", id: step.tool.id, name: step.tool.name, input: {} } },
      { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(step.tool.input) } },
      { type: "content_block_stop", index });
    if (!step.hang) events.push({ type: "message_delta", delta: { stop_reason: step.tool ? "tool_use" : "end_turn", stop_sequence: null }, usage },
      { type: "message_stop" });
    const encoder = new TextEncoder();
    return new Response(new ReadableStream({ start(controller) {
      for (const event of events) controller.enqueue(encoder.encode(`event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`));
      if (!step.hang) controller.close();
    } }), { headers: { "content-type": "text/event-stream" } });
  } });
  return { origin: server.url.origin, bodies, stop: () => server.stop(true) };
}
