import { Database } from "bun:sqlite";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { startVmRegistryProxy } from "../../src/s15/vm/proxy";
import { openAccountChannel, type CodexLoginHost } from "../../src/s16/harness/account-protocol";
import { openCodexAccount, type CodexAccount } from "../../src/s16/harness/account";

const cli = "3a06dba71debee8e224a2456767df20081b94478eae5341af05a8ba5f132885f";
const helper = "512b7d47b27de10e13e86525a03d43c1a85422021b013bb15dc6384ae51f6425";
const home = "/providers/qualification";
const args = ["app-server", "--listen", "stdio://", "-c", 'forced_login_method="chatgpt"'];
function check(ok: unknown): asserts ok { if (!ok) throw Error("h16_provider_refused"); }
function copyPin(from: string, to: string, sha: string) {
  const info = lstatSync(from);
  check(info.isFile() && info.size > 0 && info.size < 320_000_000);
  copyFileSync(from, to);
  check(createHash("sha256").update(readFileSync(to)).digest("hex") === sha);
  chmodSync(to, 0o500);
}

/** Disposable account channel only. The parent holds no vendor secret or execution route. */
async function probe(executable: string, mode: string) {
  check(process.platform === "linux" && process.arch === "x64" && process.getuid!() !== 0);
  const device = mode === "--device";
  if (device) check(process.stdin.isTTY && process.stdout.isTTY);
  const scratch = mkdtempSync("/tmp/jit-h16-binary-");
  const directory = mkdtempSync("/dev/shm/jit-h16-account-");
  const db = new Database(":memory:");
  let proxy: Awaited<ReturnType<typeof startVmRegistryProxy>> | undefined;
  let account: CodexAccount | undefined;
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    const file = realpathSync(executable), binary = join(scratch, "codex"), bwrap = join(scratch, "bwrap");
    copyPin(file, binary, cli);
    copyPin(join(dirname(file), "../codex-resources/bwrap"), bwrap, helper);
    const socketPath = join(scratch, "proxy");
    const base = ["--unshare-all", "--unshare-user", "--disable-userns", "--assert-userns-disabled",
      "--die-with-parent", "--new-session", "--setenv", "PATH", "/bin", "--setenv", "HOME", "/empty",
      "--setenv", "CODEX_HOME", home, "--ro-bind", binary, "/bin/codex", "--ro-bind", bwrap, "/bin/bwrap",
      "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--dir", "/empty", "--chdir", "/empty"];
    let live: string[] | undefined, env: NodeJS.ProcessEnv = {};
    const host: CodexLoginHost = {
      sha256: cli, home,
      launch(spec) {
        check(!stop.signal.aborted && isDeepStrictEqual(spec, { args, cwd: "/empty", env: { HOME: "/empty", CODEX_HOME: home }, isolation: "provider-only" }));
        return spawn("/usr/bin/bwrap", [...base, ...(live ?? ["--dir", home, "/bin/codex", ...args])], {
          cwd: "/", env, stdio: "pipe", timeout: live ? 660000 : 20000, killSignal: "SIGKILL", signal: stop.signal,
        });
      },
    };
    const empty = await openAccountChannel(host, () => {});
    try {
      const state = await empty.request({ method: "account/read", params: { refreshToken: false } });
      check(state.requiresOpenaiAuth === true && state.account === null && !state.userId);
    } finally { await empty.close(); }
    const result = { contract: "h16-account-probe/v1", cli, helper, login: "absent", restart: "unobserved", turns: 0, qualification: "blocked" };
    if (mode === "--offline") return result;
    proxy = await startVmRegistryProxy({ hostname: "127.0.0.1", port: 0, guestHostname: "127.0.0.1", guestPort: 9040,
      socketPath, hosts: ["auth.openai.com", "chatgpt.com"], publicWeb: false, bytesPerSession: 16 * 1024 * 1024,
      maxConnections: 8, log() {}, connect(address, port) { check(port === 443); return connect({ host: address, port }); } });
    const lease = proxy.lease("h16_login", Date.now() + 660000);
    env = { HTTPS_PROXY: lease.environment.HTTPS_PROXY };
    const ro = (from: string, to = from) => ["--ro-bind", from, to];
    const libs = ["libc.so.6", "libpthread.so.0", "libdl.so.2", "libm.so.6"].flatMap(name => ro("/lib/x86_64-linux-gnu/" + name));
    const managed = join(directory, "private");
    mkdirSync(managed, { mode: 0o700 });
    live = ["--bind", managed, home, ...ro(socketPath, "/runtime/egress.sock"), ...ro(process.execPath, "/runtime/bun"),
      ...ro(join(import.meta.dir, "h16-relay.ts"), "/runtime/relay.ts"), ...ro("/etc/ssl/certs/ca-certificates.crt"),
      ...ro("/lib64/ld-linux-x86-64.so.2"), ...libs, "/runtime/bun", "/runtime/relay.ts"];
    // No provider spend proof is inferred from login or quota. This account probe cannot dispatch a turn.
    const open = () => openCodexAccount({ db, instanceId: "qualification", host, ownerGeneration: () => 1, includedOnly: () => false });
    account = await open();
    const guard = () => check(!stop.signal.aborted && (!device || process.stdin.isTTY && process.stdout.isTTY));
    const command = (action: "refresh" | "start" | "cancel") =>
      account!.command({ action, revision: account!.view().revision }, guard);
    const handoff = await command("start");
    check(handoff.code && handoff.state === "pending");
    if (!device) {
      check((await command("cancel")).state === "signedOut");
      return { ...result, login: "canceled" };
    }
    process.stdout.write("\x1b[?1049h\x1b[2J\x1b[HOpen https://auth.openai.com/codex/device on your own device.\nEnter " +
      handoff.code + " only on that page. Do not send this code to anyone.\nWaiting for sign-in. Press Ctrl+C to cancel.\n");
    let state = account.view().state;
    try {
      const deadline = Date.now() + 570000;
      while (!stop.signal.aborted && state === "pending" && Date.now() < deadline) {
        await Bun.sleep(2500);
        state = (await command("refresh")).state;
      }
      if (state === "pending" && !stop.signal.aborted) await command("cancel");
    } finally { process.stdout.write("\x1b[2J\x1b[?1049l"); }
    check(state === "billing" || state === "quota");
    const revision = account.view().revision;
    await account.close();
    account = await open();
    check(account.view().revision === revision && account.view().state === "expired");
    const restored = await command("refresh");
    check(restored.revision === revision && restored.state === state);
    return { ...result, login: "device", restart: "same_account_held", hold: state };
  } finally {
    await account?.close();
    await proxy?.close();
    db.close();
    rmSync(directory, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}

if (import.meta.main) {
  try {
    const options = process.argv.slice(2);
    check(options.length === 2 && options[1] && ["--offline", "--cancel", "--device"].includes(options[0]!));
    console.log(JSON.stringify(await probe(options[1], options[0]!)));
  } catch { console.error("h16_provider_refused"); process.exitCode = 1; }
}
