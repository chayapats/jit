import { Database } from "bun:sqlite";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { startVmRegistryProxy, type VmRegistryProxyOptions } from "../../src/s15/vm/proxy";
import { openClaudeAccount, type ClaudeAccount } from "../../src/s16/harness/claude-account";
import { claudeBinaries, claudeEnvironment, claudeTurnLaunch, claudeVersion, type ClaudeEffort, type ClaudeHost, type ClaudeLaunch } from "../../src/s16/harness/claude-launch";
import { computerSchema, interpretationSchema } from "../../src/s16/harness/codex";
import { claudeStatus } from "../../src/s16/harness/claude-login";
import { loadClaudeSdk, type ClaudeSdk } from "../../src/s16/harness/claude-sdk";

/**
 * The hosts that Claude Code itself contacts, from https://code.claude.com/docs/en/network-config (read 2026-12-22).
 * The other hosts in that list serve the owner's browser, updates, plugins and connectors.
 */
export const claudeHosts = ["api.anthropic.com", "claude.ai", "platform.claude.com"] as const;
const home = "/providers/claude";
const sha256 = claudeBinaries["linux-x64"];
/** Shown to the operator when the installed pair is absent, changed or from another release. */
const required = `claude_requires_${claudeVersion.replaceAll(".", "_")}`;
const sdkFile = "node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs";
/** One folder for each reviewed pair. An upgrade can be prepared in advance, and a rollback finds its own pair. */
const pairFolder = (base: string) => join(base, "claude", claudeVersion);

function check(ok: unknown, code = "claude_unavailable"): asserts ok { if (!ok) throw new Error(code); }
function checkPrivate(path: string, directory: boolean) {
  const info = lstatSync(path);
  check(info.uid === process.getuid!() && !(info.mode & 0o077) && (directory ? info.isDirectory() : info.isFile() && info.nlink === 1));
}
async function digest(path: string): Promise<string> {
  const hash = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hash.update(chunk);
  return hash.digest("hex");
}

/** The three sign-in commands, or one turn exactly as `claudeTurnLaunch` builds it. Nothing else may start. */
export function claudeLaunchAllowed(spec: ClaudeLaunch): boolean {
  const auth = { command: "/bin/claude", cwd: "/empty", isolation: "provider-only", env: { ...claudeEnvironment(home), BROWSER: "true" } };
  if (["auth status --json", "auth login --claudeai", "auth logout"].some(args => isDeepStrictEqual(spec, { ...auth, args: args.split(" ") }))) return true;
  const value = (name: string) => spec.args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? "";
  try {
    const schema = value("json-schema") || undefined;
    if (schema && ![interpretationSchema, computerSchema].some(shape => JSON.stringify(shape) === schema)) return false;
    return [[], ["any"]].some(tools => !(schema && tools.length) && isDeepStrictEqual(spec, claudeTurnLaunch({ home, tools, model: value("model"),
      effort: value("effort") as ClaudeEffort, maxTurns: Number(value("max-turns")), schema })));
  } catch { return false; }
}

/** Test seam for the network. The service uses real DNS and direct connections. */
type Network = Partial<Pick<VmRegistryProxyOptions, "resolve" | "connect" | "log">>;

/**
 * Start one executable in an empty root with one writable folder: the private configuration folder of Claude Code.
 * The caller has already checked the executable. The only way out is a proxy that allows `claudeHosts`.
 */
export async function openClaudeSandbox(input: { executable: string; config: string; network?: Network | undefined }) {
  check(process.platform === "linux" && process.arch === "x64" && process.getuid!() !== 0);
  const { executable, config } = input;
  const scratch = mkdtempSync("/tmp/jit-claude-"), socketPath = join(scratch, "proxy");
  const children = new Set<ChildProcessWithoutNullStreams>();
  let launches = 0, closed = false;
  const proxy = await startVmRegistryProxy({
    hostname: "127.0.0.1", port: 0, guestHostname: "127.0.0.1", guestPort: 9040, socketPath, hosts: claudeHosts, publicWeb: false,
    bytesPerSession: 256 * 1024 * 1024, maxConnections: 8, log() {}, connect: (host, port) => connect({ host, port }), ...input.network,
  }).catch(error => { rmSync(scratch, { recursive: true, force: true }); throw error; });
  const ro = (from: string, to = from) => ["--ro-bind", from, to];
  const mounts = [
    ...ro(executable, "/bin/claude"), "--bind", config, home,
    ...ro(socketPath, "/runtime/egress.sock"), ...ro(process.execPath, "/runtime/bun"), ...ro(join(import.meta.dir, "claude-relay.ts"), "/runtime/relay.ts"),
    ...ro("/etc/ssl/certs/ca-certificates.crt"), ...ro("/lib64/ld-linux-x86-64.so.2"),
    ...["libc.so.6", "libpthread.so.0", "libdl.so.2", "libm.so.6", "librt.so.1"].flatMap(name => ro("/lib/x86_64-linux-gnu/" + name)),
  ];
  return {
    launch(spec: ClaudeLaunch): ChildProcessWithoutNullStreams {
      check(!closed && claudeLaunchAllowed(spec));
      checkPrivate(config, true);
      // The caller has a shorter deadline of its own. This one only ends a process that its caller lost.
      const timeout = spec.args[1] === "login" ? 11 * 60_000 : 315_000;
      const lease = proxy.lease(`claude_${++launches}`, Date.now() + timeout);
      const child = spawn("/usr/bin/bwrap", [
        "--unshare-all", "--unshare-user", "--disable-userns", "--assert-userns-disabled", "--die-with-parent", "--new-session",
        "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--dir", "/empty", "--chdir", "/empty", ...mounts, "--remount-ro", "/",
        ...Object.entries(spec.env).flatMap(([name, value]) => ["--setenv", name, value]),
        "/runtime/bun", "/runtime/relay.ts", ...spec.args,
      ], { cwd: "/", env: { HTTPS_PROXY: lease.environment.HTTPS_PROXY! }, stdio: "pipe", timeout, killSignal: "SIGKILL" });
      children.add(child);
      const ended = () => { children.delete(child); lease.close(); };
      child.once("close", ended);
      child.once("error", ended);
      return child;
    },
    async close() {
      closed = true;
      for (const child of children) child.kill("SIGKILL");
      await proxy.close();
      rmSync(scratch, { recursive: true, force: true });
    },
  };
}

/** Check the installed pair without starting it. Returns null when the owner has not set up Claude on this host. */
async function installedPair(base: string): Promise<{ executable: string; sdk: ClaudeSdk } | null> {
  if (!existsSync(join(base, "claude"))) return null;
  const folder = pairFolder(base), executable = join(folder, "claude");
  try {
    checkPrivate(folder, true);
    checkPrivate(executable, false);
    check(await digest(executable) === sha256);
    return { executable, sdk: await loadClaudeSdk(join(folder, sdkFile)) };
  } catch { throw new Error(required); }
}
/** One word for `doctor`: "off", the installed version, or the code that names the needed version. */
export const claudeInstallation = (base: string): Promise<string> =>
  installedPair(base).then(pair => pair ? claudeVersion : "off", (error: Error) => error.message);

/**
 * Copy the owner's own Claude Code into the private installation folder, add the matching SDK from the registry and
 * start it once in an empty sandbox without a sign-in. An existing sign-in is not touched.
 */
export async function installClaude(base: string, source: string): Promise<{ claude: string }> {
  const parent = join(base, "claude"), folder = pairFolder(base);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const staged = mkdtempSync(join(parent, ".new-"));
  try {
    const executable = join(staged, "claude");
    try {
      // The native installer keeps a link to the current version.
      const file = realpathSync(source), info = lstatSync(file);
      check(info.isFile() && info.size > 0 && info.size < 400_000_000);
      copyFileSync(file, executable, constants.COPYFILE_FICLONE);
      check(await digest(executable) === sha256);
      chmodSync(executable, 0o500);
    } catch { throw new Error(required); }
    for (const name of ["package.json", "bun.lock"]) copyFileSync(join(import.meta.dir, "../../third_party/claude-agent-sdk", name), join(staged, name));
    const added = Bun.spawnSync([process.execPath, "install", "--frozen-lockfile", "--production", "--ignore-scripts", "--omit=optional", "--omit=peer"],
      { cwd: staged, stdout: "ignore", stderr: "ignore" });
    check(added.success, "claude_sdk_install_failed");
    const sdk = await loadClaudeSdk(join(staged, sdkFile)).catch(() => { throw new Error("claude_sdk_install_failed"); });
    const config = join(staged, "empty");
    mkdirSync(config, { mode: 0o700 });
    try {
      const sandbox = await openClaudeSandbox({ executable, config });
      try { check(!(await claudeStatus({ sha256, home, sdk, launch: sandbox.launch })).signedIn); }
      finally { await sandbox.close(); }
    } catch { throw new Error("claude_sandbox_failed"); }
    rmSync(config, { recursive: true, force: true });
    if (existsSync(folder)) renameSync(folder, join(staged, "previous"));
    renameSync(staged, folder);
    rmSync(join(folder, "previous"), { recursive: true, force: true });
    return { claude: claudeVersion };
  } catch (error) {
    rmSync(staged, { recursive: true, force: true });
    throw error;
  }
}

/** What the running service needs for one owner's Claude sign-in. `directory` survives releases and restarts. */
export interface ClaudeProviderOptions {
  executable: string;
  sdk: ClaudeSdk;
  directory: string;
  instanceId: string;
  ownerGeneration(): number;
  network?: Network;
  /** Test hook for the time between checks of an account that is not ready. */
  recheckMs?: number;
}

/** Open the durable sign-in of one owner. A failure here never affects Codex or the rest of Jit. */
export async function openClaudeProvider(options: ClaudeProviderOptions): Promise<ClaudeAccount> {
  const { directory, recheckMs = 60_000 } = options, config = join(directory, "private"), file = join(directory, "access.sqlite");
  for (const path of [directory, config]) {
    mkdirSync(path, { recursive: true, mode: 0o700 });
    checkPrivate(path, true);
  }
  if (existsSync(file)) checkPrivate(file, false);
  const sandbox = await openClaudeSandbox({ executable: options.executable, config, network: options.network });
  const db = new Database(file, { create: true });
  let timer: ReturnType<typeof setTimeout> | undefined, closed = false, checking: Promise<unknown> = Promise.resolve();
  try {
    chmodSync(file, 0o600);
    const host: ClaudeHost = { sha256, home, sdk: options.sdk, launch: sandbox.launch };
    const account = openClaudeAccount({ db, instanceId: options.instanceId, host, model: "claude-opus-5-5", effort: "medium",
      ownerGeneration: options.ownerGeneration });
    // Reading the account runs no model. It confirms a kept sign-in after a restart, an outage or a limit reset.
    const recheck = (revision: string) => { checking = account.command({ action: "refresh", revision }, () => {}).catch(() => {}); return checking; };
    let wait = recheckMs;
    const later = () => {
      timer = setTimeout(async () => {
        const { state, revision, resetsAt = 0 } = account.view();
        const due = state === "unavailable" || state === "quota" && Date.now() >= resetsAt;
        if (due) await recheck(revision);
        wait = due ? Math.min(wait * 2, 15 * recheckMs) : recheckMs;
        if (!closed) later();
      }, wait);
      timer.unref();
    };
    const first = account.view();
    if (first.state === "expired") void recheck(first.revision);
    later();
    return {
      ...account,
      async command(input, requireOwner) {
        requireOwner();
        await checking; // The owner's action follows a check that is already running.
        return account.command(input, requireOwner);
      },
      async close() {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        await account.close();
        await sandbox.close();
        await checking;
        db.close();
      },
    };
  } catch (error) {
    await sandbox.close();
    db.close();
    throw error;
  }
}

/** The service entry point. Returns null when Claude is not set up. Throws one clear code when the pair is wrong. */
export async function openClaude(input: { base: string; profiles: string; installationId: string; ownerGeneration(): number }): Promise<ClaudeAccount | null> {
  const pair = await installedPair(input.base);
  if (!pair) return null;
  check(/^[A-Za-z0-9_-]{1,80}$/.test(input.installationId));
  checkPrivate(input.profiles, true);
  return openClaudeProvider({ ...pair, directory: join(input.profiles, `jit-claude-${input.installationId}`),
    instanceId: `claude-${input.installationId}`, ownerGeneration: input.ownerGeneration });
}
