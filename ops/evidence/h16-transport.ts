import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, realpathSync } from "node:fs";

/** Classify only the pinned thread CLI's finishRun JSON. A wait has no decision identity. */
export function classifyThreadWait(exit: number, stdout: string, thread: string, run: string) {
  if (Buffer.byteLength(stdout) > 65536) return "invalid";
  let result;
  try { result = JSON.parse(stdout); } catch { return "invalid"; }
  if (result?.threadId !== thread || result.runId !== run) return "invalid";
  if (exit === 2 && result.status === "waiting" && result.reply === null && result.error === null) return "waiting";
  if (exit === 0 && result.status === "completed" && result.error === null &&
      (result.reply === null || typeof result.reply === "string")) return "completed";
  if (exit === 1 && ["failed", "cancelled", "interrupted", "rolled_back"].includes(result.status) &&
      result.reply === null && (result.error === null || typeof result.error === "string")) return "failed";
  return "invalid";
}

const pinnedSha256 = "3a06dba71debee8e224a2456767df20081b94478eae5341af05a8ba5f132885f";
const frames = [
  { id: 1, method: "initialize", params: { clientInfo: { name: "jit_h16_probe", title: "Jit", version: "0.1.0" } } },
  { method: "initialized" },
  { id: 2, method: "account/read", params: { refreshToken: false } },
  { id: 3, method: "thread/list", params: { limit: 1 } },
];

/** Offline evidence only. Expose one pinned static Linux executable in fresh, network-isolated namespaces. */
async function inspectBinary(path: string) {
  const file = realpathSync(path);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (hash.digest("hex") !== pinnedSha256) throw new Error("unqualified_binary");
  const child = spawn("/usr/bin/bwrap", [
    "--unshare-all", "--die-with-parent", "--clearenv", "--hostname", "probe",
    "--setenv", "HOME", "/home/probe", "--setenv", "CODEX_HOME", "/home/probe/.codex", "--setenv", "PATH", "/bin",
    "--ro-bind", file, "/bin/codex", "--dir", "/home/probe/.codex", "--proc", "/proc", "--dev", "/dev",
    "--tmpfs", "/tmp", "--dir", "/workspace", "--chdir", "/workspace", "/bin/codex", "app-server", "--listen", "stdio://",
  ], { env: {}, stdio: ["pipe", "pipe", "ignore"], timeout: 10_000, killSignal: "SIGKILL" });
  const closed = new Promise<boolean>(resolve => {
    child.once("error", () => resolve(false));
    child.once("close", code => resolve(code === 0));
  });
  child.stdin.on("error", () => child.kill("SIGKILL"));
  let buffer = "", size = 0, expected = 1;
  try {
    child.stdout.setEncoding("utf8");
    child.stdin.write(JSON.stringify(frames[0]) + "\n");
    for await (const chunk of child.stdout) {
      size += Buffer.byteLength(chunk);
      if (size > 65536) throw new Error("oversized_probe");
      buffer += chunk;
      while (buffer.includes("\n")) {
        const end = buffer.indexOf("\n"), frame = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (frame.id === undefined && typeof frame.method === "string") continue;
        if (expected > 3 || frame.id !== expected || frame.error || !frame.result) throw new Error("unexpected_response");
        if (expected === 1) {
          if (!frame.result.userAgent?.startsWith("jit_h16_probe/0.177.4 ") ||
              frame.result.codexHome !== "/home/probe/.codex") throw new Error("identity_mismatch");
          child.stdin.write(JSON.stringify(frames[1]) + "\n" + JSON.stringify(frames[2]) + "\n");
        } else if (expected === 2) {
          if (frame.result.account !== null || frame.result.requiresOpenaiAuth !== true) throw new Error("account_present");
          child.stdin.write(JSON.stringify(frames[3]) + "\n");
        } else {
          if (!Array.isArray(frame.result.data) || frame.result.data.length !== 0) throw new Error("history_present");
          child.stdin.end();
        }
        expected++;
      }
    }
    if (!await closed || buffer || expected !== 4) throw new Error("incomplete_probe");
    return { version: "0.177.4", sha256: pinnedSha256, account: "absent", history: "empty", turns: 0 };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
  }
}

if (import.meta.main) {
  try {
    if (!process.argv[2]) throw new Error("missing_binary");
    console.log(JSON.stringify(await inspectBinary(process.argv[2])));
  } catch {
    // Never print raw response frames, stderr, environment or host paths.
    console.error("offline_probe_failed");
    process.exitCode = 1;
  }
}
