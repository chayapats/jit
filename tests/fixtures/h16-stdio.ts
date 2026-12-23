import { createInterface } from "node:readline";

// Deliberately scripted peer. No provider SDK, credentials, network or shell.
const scenario = process.argv[2] ?? "";
const lines = createInterface({ input: process.stdin });
const emit = (frame: unknown) => process.stdout.write(JSON.stringify(frame) + "\n");
const threadId = "thread-a", turnId = "turn-a";
const scope = { threadId, turnId, itemId: "shared" };
const notify = (method: string, params: object) => emit({ method, params });
const completed = (status = "completed") => notify("turn/completed", { threadId, turn: { id: turnId, status, error: null } });
const turn = { id: turnId, status: "inProgress" };
function reconnect() {
  const detail = { responseStreamDisconnected: { httpStatusCode: scenario === "retry-denied" ? 401 : null } };
  notify("error", { threadId, turnId: scenario === "retry-wrong" ? "unrelated" : turnId,
    willRetry: scenario !== "retry-false",
    error: {message:"private-detail", additionalDetails:null, misalignment:null,
      codexErrorInfo:scenario === "retry-quota" ? "usageLimitExceeded" : detail} });
}

let initialized = false, phase = 0;
function check(ok: boolean) { if (!ok) process.exit(4); }

for await (const line of lines) {
  const { id, method, params, result } = JSON.parse(line);
  const reply = (value: object) => emit({ id, result: value });
  switch (method) {
    case "initialize":
      check(++phase === 1 && !process.env.OPENAI_API_KEY && !process.env.CODEX_HOME && !process.env.HOME);
      check(params.clientInfo.name === "jit_h16" && params.capabilities.experimentalApi === true);
      if (scenario === "hang") continue;
      if (scenario === "bad-json") { process.stdout.write("{invalid-private-payload\n"); continue; }
      if (scenario === "oversize") { process.stdout.write("x".repeat(65537)); continue; }
      if (scenario === "invalid-utf8") { process.stdout.write(Buffer.from([0xff, 10])); continue; }
      if (scenario === "lost-init") process.exit(1);
      if (scenario === "unknown-rpc") { emit({ id, method: "unknown/request", params: {} }); continue; }
      if (scenario === "rpc-error") { emit({ id, error: { message: "private-error" } }); continue; }
      reply({ codexHome:"/test", userAgent: scenario === "bad-version" ? "jit_h16/0.177.40 " : "jit_h16/0.177.4 (test)" });
      if (scenario === "duplicate-reply") reply({});
      break;
    case "initialized":
      check(phase === 1 && id === undefined);
      initialized = true;
      break;
    case "account/read":
      check(initialized && ++phase === 2 && params.refreshToken === false);
      notify("configWarning", { summary: "private-warning" });
      reply({ workspaceRouting:{backendOrigin:"https://chatgpt.com",accountRoutingOverride:"NO_CONSTRAINT",chatgptAccountId:"test"}, account: { planType:"plus", type: scenario === "api" ? "apiKey" : "chatgpt" }, userId: scenario === "switch" ? "other" : "user", requiresOpenaiAuth: true });
      break;
    case "thread/start":
      check(++phase === 3 && params.ephemeral && params.approvalPolicy === "on-request" && params.approvalsReviewer === "user" &&
        params.sandbox === "read-only" && params.model === "fixture-model" && params.cwd === "/sandbox");
      check(params.environments.length === 0 && params.dynamicTools.length === (scenario.startsWith("screen-") ? 1 : 0) && params.config.features.shell_tool === false);
      const env = scenario === "hidden-env" ? null : scenario === "implicit-env" ? [{ environmentId: "local" }] : [];
      reply({ ...params, reasoningEffort:"high", thread: { id: threadId, ephemeral: true, environments: env },
        runtimeWorkspaceRoots: scenario === "extra-root" ? ["/sandbox"] : [], instructionSources: scenario === "instructions" ? ["extra"] : [],
        approvalsReviewer: scenario === "auto" ? "auto_review" : "user",
        sandbox: { type: scenario === "full" ? "dangerFullAccess" : "readOnly", networkAccess: scenario === "network" } });
      break;
    case "turn/start": {
      check(++phase === 4 && params.environments.length === 0 && params.threadId === threadId && params.input[0].text === "hello");
      if (scenario === "lost-start") process.exit(2);
      if (scenario === "blocked-start") continue;
      if (scenario === "early") notify("turn/started", { threadId, turn });
      reply({ turn });
      if (scenario !== "early") notify("turn/started", { threadId, turn });
      if (scenario === "interrupt" || scenario === "terminal-first" || scenario === "late-complete") continue;
      if (scenario.startsWith("retry-")) reconnect();
      if (scenario === "screen-lookup") {
        emit({ id: 88, method: "item/tool/call", params: { threadId, turnId, namespace:null, tool:"lookup", callId:"found", arguments:{q:"x"} } });
        continue;
      }
      if (scenario.startsWith("screen-")) {
        emit({ id: 88, method: "item/tool/call", params: { threadId, turnId, namespace:null, tool:"computer_use",
          callId:"frame", arguments: {action:scenario === "screen-input" ? "click" : "screenshot"} } });
        if (scenario === "screen-batch") emit({ id: 89, method: "item/tool/call", params: { threadId, turnId, namespace:null,
          tool:"computer_use", callId:"guess", arguments: {action:"click",x:1,y:2} } });
        if (scenario === "screen-pending") reconnect();
        continue;
      }
      if (scenario === "reroute") { notify("model/rerouted", { threadId }); continue; }
      if (scenario === "wrong-turn") { notify("turn/completed", { threadId, turn: { id: "other", status: "completed" } }); continue; }
      if (scenario === "wrong-thread") { notify("item/agentMessage/delta", { ...scope, threadId: "other", delta: "private" }); continue; }
      if (scenario === "unsupported") { emit({ id: 45, method: "item/tool/call", params: scope }); continue; }
      if (scenario === "burst") {
        const deltas = Array.from({ length: 320 }, (_, i) => JSON.stringify({
          method: "item/agentMessage/delta", params: { ...scope, itemId: i < 80 ? "intro" : "answer", delta: "café " },
        }));
        process.stdout.write(deltas.join("\n") + "\n");
        completed("completed");
        break;
      }
      if (scenario === "flood") {
        for (let i = 0; i < 90; i++) notify("item/agentMessage/delta", { ...scope, itemId: "item" + i, delta: "." });
        continue;
      }
      if (scenario === "eof") { process.stdout.write('{"method":"turn/comp'); process.exit(1); }
      if (scenario === "duplicate" || scenario === "callbacks" || scenario === "lost-reply") {
        emit({ id: 1, method: "item/commandExecution/requestApproval", params: { ...scope, approvalId: "first", command: "pwd" } });
        if (scenario === "lost-reply") continue;
        emit({ id: scenario === "duplicate" ? 1 : 2, method: "item/commandExecution/requestApproval", params: { ...scope, approvalId: "second", command: "ls" } });
        emit({ id: "1", method: "item/permissions/requestApproval", params: scope });
        continue;
      }
      const bytes = Buffer.from(JSON.stringify({ method: "item/agentMessage/delta", params: { ...scope, delta: "café" } }) + "\n");
      const boundary = bytes.indexOf(0xc3) + 1;
      process.stdout.write(bytes.subarray(0, boundary));
      await Bun.sleep(1);
      process.stdout.write(bytes.subarray(boundary));
      completed(scenario === "failed" ? "failed" : "completed");
      break;
    }
    case "turn/interrupt":
      check(phase === 4 && params.threadId === threadId && params.turnId === turnId);
      if (scenario === "terminal-first") {
        completed("interrupted");
        reply({});
        break;
      }
      reply({});
      completed(scenario === "late-complete" ? "completed" : "interrupted");
      break;
    case undefined:
      if (scenario.startsWith("screen-")) {
        if (scenario === "screen-batch" && id === 88) { check(result.success); break; }
        check(scenario === "screen-batch" ? id === 89 && !result.success : id === 88 && (result.success || scenario === "screen-lookup"));
        reconnect();
        notify("item/agentMessage/delta", { ...scope, delta: "observed" });
        completed();
        break;
      }
      if (scenario === "lost-reply") process.exit(1);
      check(scenario === "callbacks");
      if (phase === 4) check(id === 2 && result.decision === "decline");
      if (phase === 5) check(id === "1" && result.scope === "turn" && !Object.keys(result.permissions).length);
      if (phase === 6) check(id === 1 && result.decision === "decline");
      notify("serverRequest/resolved", { requestId: id, threadId });
      if (++phase === 7) completed();
      break;
    default: process.exit(5);
  }
}
