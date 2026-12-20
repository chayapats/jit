# Extend Jit with a read-only weekly report

This TypeScript example is an ordinary streamable HTTP MCP server. It uses the same two synthetic weeks as the browser test. Jit uses built-in discovery and review. No change to its dispatch code is needed.

1. Run `bun test tests/s16-connections-import.test.ts tests/s16-assistant-extensions.test.ts -t "report example"`. The client test covers discovery, review, week 2 and invalid input. The chat test runs this server on loopback with a scripted model and a disposable account. It checks that review is required, the read survives restart and removing the connection blocks both the previous result and new reads.
2. Adapt `campaign_week` and its handler in [index.ts](index.ts). Keep the schema narrow. Use a separate read-only service account and enforce the same checks in the handler. Do not put credentials in a tool description or a result.
3. `bun examples/report-source/index.ts` binds loopback for development. For an installation, put the handler behind an operator-controlled authenticated public HTTPS endpoint at `/mcp`. Jit blocks private network targets. The fixture needs no public deployment.
4. In Settings → Advanced → Connections, add the MCP endpoint with label `Campaign`. Check its host, schema, exact catalog and permissions. Select **Read** for `campaign_week` only. A read hint alone grants nothing. Re-review after any catalog change.
5. In an enrolled workspace ask **Use MCP Campaign to read week 2.** The fixture returns 1,500 views and 128 saves. Revoke the connection to stop access.

The instruction-only skill in chat stores a method. It cannot install this server or authorize it to read data. Keep external credentials in the connection's protected flow.

When adapting the example, change the tool name, arguments and expected
observations in both tests. Assert the server receives exactly the allowed
arguments once. Keep the test network override in the fixture. Production
discovery and dispatch use the same reviewed catalog for every tool.
