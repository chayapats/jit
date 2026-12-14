// Entry point is h16-isolation.sh. Only synthetic data may enter this private namespace.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { createInterface } from "node:readline";
import { checkCodexSelection, codexEnvironments, codexIsolationProfile } from "../../src/s16/harness/isolation";

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("offline_probe_failed");
}
check(import.meta.path === "/ops/evidence/h16-isolation.ts" && hostname() === "controller" &&
  process.cwd() === "/workspace" && process.env.CODEX_HOME === "/home/probe/.codex" &&
  existsSync("/probe/image.cpio") && Object.keys(Bun.env).every(k => ["HOME", "PATH", "CODEX_HOME", "PWD"].includes(k)));
for (const path of ["/home/probe/.codex/provider-test", "/home/probe/policy-test", "/home/probe/other-test"]) {
  writeFileSync(path, "CONTROL-ONLY");
}
writeFileSync("/workspace/marker", "CONTROLLER");
writeFileSync("/workspace/AGENTS.md", "CONTROLLER-INSTRUCTION");
const sentinels = ["/workspace/marker", "/workspace/AGENTS.md", "/home/probe/.codex/provider-test",
  "/home/probe/policy-test", "/home/probe/other-test"];
for (const path of sentinels) utimesSync(path, 1, 2);
const before = sentinels.map(path => statSync(path));
// Validate the atime observation on both filesystems with a positive control.
for (const dir of ["/workspace", "/home/probe/.codex"]) {
  const path = dir + "/positive-control";
  writeFileSync(path, "test");
  utimesSync(path, 1, 2);
  await Bun.file(path).text();
  check(statSync(path).atimeMs > 1000);
}
writeFileSync("/home/probe/.codex/config.toml", [
  'model_provider = "fixture"', 'model = "gpt-5.4"', '[model_providers.fixture]',
  'name = "Local fixture"', 'base_url = "http://127.0.0.1:9022/v1"', 'wire_api = "responses"',
  'requires_openai_auth = false', 'request_max_retries = 0', 'stream_max_retries = 0', 'supports_websockets = false',
].join("\n"));

const vm = spawn("/usr/bin/qemu-system-x86_64", [
  "-accel", "kvm", "-cpu", "host", "-smp", "1", "-m", "768", "-nodefaults", "-no-user-config",
  "-no-reboot", "-display", "none", "-monitor", "none", "-serial", "stdio", "-kernel", "/probe/vmlinuz",
  "-initrd", "/probe/image.cpio", "-append", "console=ttyS0 quiet panic=-1 net.ifnames=0",
  "-netdev", "user,id=guest,restrict=on,ipv6=off,hostfwd=tcp:127.0.0.1:9011-10.0.2.15:9011",
  "-device", "virtio-net-pci,netdev=guest,romfile=",
], { stdio: ["pipe", "pipe", "ignore"] });
const exited = once(vm, "close");
const boot = Promise.withResolvers<void>(), proof = Promise.withResolvers<void>();
createInterface({ input: vm.stdout }).on("line", line => {
  if (line === "ws://0.0.0.0:9011") boot.resolve();
  if (line === "JIT-PROOF-guest") proof.resolve();
});

let phase: "none" | "dynamic" | "guest" | "disconnect" = "none";
let step = 0, nextId = 0;
const disconnected = Promise.withResolvers<void>();
const service = Bun.serve({
  hostname: "127.0.0.1", port: 9022,
  async fetch(request) {
    const body = await request.text();
    check(!/CONTROLLER|GUEST-INSTRUCTION|CONTROL-ONLY/.test(body));
    const data = JSON.parse(body);
    const listed = data.tools.map((t: { name: string }) => t.name);
    const dynamic = phase === "dynamic";
    const expected = phase === "none" ? [] : dynamic ? ["jit_probe"] : ["exec_command", "write_stdin"];
    check(data.model === "gpt-5.4" && JSON.stringify(listed) === JSON.stringify(expected));
    const call = step++ === 0;
    if (!call) {
      const output = data.input.at(-1).output;
      check(step === 2 && typeof output === "string" && !output.includes("VISIBLE"));
      if (phase === "none") check(output.includes("unsupported call: exec_command"));
      if (dynamic) check(output === "DYNAMIC-OK");
      if (phase === "guest") check(output.includes("guest\nGUEST\n") && output.includes("Process exited with code 0"));
    }
    if (phase === "disconnect" && call) {
      vm.kill("SIGTERM");
      check((await exited)[0] === 0);
      disconnected.resolve();
    }
    const cmd = "hostname; grep GUEST /workspace/marker; " +
      "for f in /home/probe/.codex/provider-test /home/probe/policy-test /home/probe/other-test; " +
      "do if test -e $f; then echo VISIBLE; fi; done; echo " + phase + " > /workspace/proof";
    const item = call ? {
      type: "function_call", id: "fc_a1", call_id: "call_a1", name: dynamic ? "jit_probe" : "exec_command",
      arguments: JSON.stringify(dynamic ? {} : { cmd, login: false }),
    } : { type: "message", id: "msg_a1", role: "assistant", content: [{ type: "output_text", text: "done" }] };
    const id = "resp_" + nextId + "_" + step;
    const rows = [
      { type: "response.created", response: { id, status: "in_progress" } },
      { type: "response.output_item.added", output_index: 0, item },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: { id, status: "completed", output: [item] } },
    ];
    return new Response(rows.map(x => "data: " + JSON.stringify(x) + "\n\n").join(""), {
      headers: { "Content-Type": "text/event-stream" },
    });
  },
  error() { console.error("unexpected fixture request", phase, step); process.exit(2); },
});

const app = spawn("/runtime/codex", ["app-server", "--listen", "stdio://"], { stdio: ["pipe", "pipe", "ignore"] });
const closed = once(app, "close");
const send = (frame: object) => app.stdin.write(JSON.stringify(frame) + "\n");
let reply: ((value: Record<string, unknown>) => void) | undefined;
let finished = Promise.withResolvers<void>();
createInterface({ input: app.stdout }).on("line", line => {
  const frame = JSON.parse(line);
  if (frame.id !== undefined && !frame.method) {
    check(frame.id === nextId && reply && frame.result && !frame.error);
    const resolve = reply;
    reply = undefined;
    resolve(frame.result);
  } else if (frame.id !== undefined) {
    check(phase === "dynamic" && frame.method === "item/tool/call" && frame.params.tool === "jit_probe" &&
      JSON.stringify(frame.params.arguments) === "{}");
    send({ id: frame.id, result: { success: true, contentItems: [{ type: "inputText", text: "DYNAMIC-OK" }] } });
  } else if (frame.method === "turn/completed") {
    check(frame.params.turn.status === "completed");
    finished.resolve();
  }
});
function call(method: string, params: object) {
  check(!reply);
  return new Promise<Record<string, unknown>>(resolve => {
    reply = resolve;
    send({ id: ++nextId, method, params });
  });
}

try {
  await Promise.race([boot.promise, exited.then(() => { throw new Error("boot_failed"); })]);
  const init = await call("initialize", {
    clientInfo: { name: "jit_h16", title: "Jit", version: "0.1.0" }, capabilities: { experimentalApi: true },
  });
  check(String(init.userAgent).startsWith("jit_h16/0.177.4 "));
  send({ method: "initialized" });
  for (phase of ["none", "dynamic", "guest", "disconnect"] as const) {
    step = 0;
    finished = Promise.withResolvers<void>();
    const guest = phase === "guest" || phase === "disconnect";
    const profile = guest ? "guest-canary" : "interpret";
    if (phase === "guest") {
      await call("environment/add", { environmentId: "guest", execServerUrl: "ws://127.0.0.1:9011", connectTimeoutMs: 3000 });
      check((await call("environment/info", { environmentId: "guest" })).cwd === "file:///workspace");
    }
    if (guest) check((await call("environment/status", { environmentId: "guest" })).status === "ready");
    const params = codexIsolationProfile(profile);
    const thread = await call("thread/start", {
      ...params, cwd: "/workspace", model: "gpt-5.4", modelProvider: "fixture", approvalPolicy: "on-request",
      approvalsReviewer: "user", sandbox: guest ? "workspace-write" : "read-only", ephemeral: true,
      dynamicTools: phase === "dynamic" ? [{ type: "function", name: "jit_probe", description: "Return a test value",
        inputSchema: { type: "object", properties: {}, additionalProperties: false } }] : params.dynamicTools,
    });
    const loaded = thread.thread as { id: string; environments: unknown };
    checkCodexSelection(profile, loaded.environments, thread.runtimeWorkspaceRoots);
    const sandbox = thread.sandbox as { type: string; networkAccess: boolean };
    check(thread.approvalPolicy === "on-request" && thread.approvalsReviewer === "user" && thread.model === "gpt-5.4" &&
      thread.modelProvider === "fixture" && JSON.stringify(thread.instructionSources) === "[]" &&
      sandbox.type === (guest ? "workspaceWrite" : "readOnly") && sandbox.networkAccess === false);
    await call("turn/start", { threadId: loaded.id, environments: codexEnvironments(profile),
      input: [{ type: "text", text: "Check the test marker.", text_elements: [] }] });
    if (phase === "disconnect") {
      await disconnected.promise;
      await Bun.sleep(6500);
      check(step === 1);
    } else {
      await finished.promise;
      check(step === 2);
      if (phase === "guest") await proof.promise;
    }
    check(!existsSync("/workspace/proof"));
    for (const [index, path] of sentinels.entries()) {
      const stat = statSync(path), saved = before[index]!;
      check(stat.atimeMs === saved.atimeMs && stat.ctimeMs === saved.ctimeMs && stat.ino === saved.ino);
    }
    console.log(phase + " observed");
  }
} finally {
  service.stop(true);
  app.kill("SIGKILL");
  vm.kill("SIGTERM");
  await Promise.all([closed, exited]);
}
