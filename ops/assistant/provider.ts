import { Database } from "bun:sqlite";
import { existsSync, writeFileSync, renameSync } from "node:fs";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { connect } from "node:net";
import { dirname, join, basename } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { startVmRegistryProxy } from "../../src/s15/vm/proxy";
import { openAccountChannel, type CodexLoginHost } from "../../src/s16/harness/account-protocol";
import { openCodexAccount, type CodexAccount } from "../../src/s16/harness/account";

const cli = "3a06dba71debee8e224a2456767df20081b94478eae5341af05a8ba5f132885f";
const codeHost = "474a5207b4124f527318bf391460727269e56a9654238f412009926824e62052";
const helper = "512b7d47b27de10e13e86525a03d43c1a85422021b013bb15dc6384ae51f6425";
const home = "/providers/qualification";
const args = ["app-server", "--listen", "stdio://", "-c", 'forced_login_method="chatgpt"'];
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("h16_provider_refused");
}
function copyPin(from: string, to: string, sha: string) {
  const info = lstatSync(from);
  check(info.isFile() && info.size > 0 && info.size < 320_000_000);
  copyFileSync(from, to);
  check(createHash("sha256").update(readFileSync(to)).digest("hex") === sha);
  chmodSync(to, 0o500);
}

// The empty channel has no profile, proxy or authority. Only the running service
// attaches the protected login after it has passed the same offline check.
async function prepareSandbox(executable: string, scratch: string, stop: AbortController) {
  const file = realpathSync(executable),
    binary = join(scratch, "codex"),
    bwrap = join(scratch, "bwrap");
  const codeMode = join(scratch, "codex-code-mode-host");
  copyPin(join(dirname(file), "codex-code-mode-host"), codeMode, codeHost);
  copyPin(file, binary, cli);
  copyPin(join(dirname(file), "../codex-resources/bwrap"), bwrap, helper);
  const base = [
    "--unshare-all",
    "--unshare-user",
    "--disable-userns",
    "--assert-userns-disabled",
    "--die-with-parent",
    "--new-session",
    "--setenv",
    "PATH",
    "/bin",
    "--setenv",
    "HOME",
    "/empty",
    "--setenv",
    "CODEX_HOME",
    home,
    "--ro-bind",
    binary,
    "/bin/codex",
    "--ro-bind",
    bwrap,
    "/bin/bwrap",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    "--dir",
    "/empty",
    "--chdir",
    "/empty",
  ];
  let live: string[] | undefined,
    env: NodeJS.ProcessEnv = {};
  const host: CodexLoginHost = {
    sha256: cli,
    home,
    launch(spec) {
      check(
        !stop.signal.aborted &&
          isDeepStrictEqual(spec, {
            args,
            cwd: "/empty",
            env: { HOME: "/empty", CODEX_HOME: home },
            isolation: "provider-only",
          }),
      );
      return spawn("/usr/bin/bwrap", [...base, ...(live ?? ["--dir", home, "/bin/codex", ...args])], {
        cwd: "/",
        env,
        stdio: "pipe",
        timeout: live ? 0 : 20000,
        killSignal: "SIGKILL",
        signal: stop.signal,
      });
    },
  };
  const empty = await openAccountChannel(host, () => {});
  try {
    const state = await empty.request({ method: "account/read", params: { refreshToken: false } });
    check(state.requiresOpenaiAuth === true && state.account === null && !state.userId);
  } finally {
    await empty.close();
  }
  return { base, codeMode, host, attach(command: string[], environment: NodeJS.ProcessEnv) {
    live = command;
    env = environment;
  } };
}

/** Check pinned binaries and an empty, isolated provider before installing a unit or initializing trial. */
export async function preflightAssistantProvider(executable: string) {
  try { accessSync("/usr/bin/bwrap", constants.X_OK); }
  catch { throw new Error("installation_missing_bubblewrap"); }
  const scratch = mkdtempSync("/tmp/jit-s16-preflight-");
  const stop = new AbortController();
  try {
    await prepareSandbox(executable, scratch, stop);
  } catch {
    throw new Error("installation_provider_preflight_failed");
  } finally {
    stop.abort();
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Dedicated profile. Login owns the private directory. Chat uses only a read-only bind of that same login. */
export async function openProvider(
  executable: string,
  ownerGeneration: () => number,
  ownerDirectory: string,
  profiles: string,
) {
  check(process.platform === "linux" && process.arch === "x64" && process.getuid!() !== 0);

  function checkPrivate(path: string, directory: boolean) {
    const info = lstatSync(path);
    check(
      info.uid === process.getuid!() &&
        !(info.mode & 0o077) &&
        (directory ? info.isDirectory() : info.isFile() && info.nlink === 1),
    );
    return info;
  }
  const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  checkPrivate(ownerDirectory, true);
  checkPrivate(profiles, true);
  const persist = join(ownerDirectory, "trial-profile.json");
  const durable = "protected-profile/v1";
  const generation = ownerGeneration();
  // Retain the current boot's original RAM-only login in place. Never export or copy it.
  // A subsequent sign-in on a new boot gets a fresh protected profile outside the checkout.
  const recovery = existsSync(persist)
    ? (() => {
        checkPrivate(persist, false);
        const r = JSON.parse(readFileSync(persist, "utf8"));
        if (r.generation !== generation || (r.boot !== boot && r.boot !== durable)) return null;
        check(r.hash === null && typeof r.home === "string" && /^jit-s16-owner-[a-zA-Z0-9]{6}$/.test(r.home));
        const path = join(r.boot === durable ? profiles : "/dev/shm", r.home);
        if (!existsSync(path)) return null;
        checkPrivate(path, true);
        check(checkPrivate(join(path, "private"), true).ino === r.inode);
        return { path, boot: r.boot };
      })()
    : null;
  let ready = false;
  const scratch = mkdtempSync("/tmp/jit-s16-binary-");
  const directory = recovery?.path ?? mkdtempSync(join(profiles, "jit-s16-owner-"));
  const dbPath = join(directory, "access.sqlite");
  if (existsSync(dbPath)) checkPrivate(dbPath, false);
  const db = new Database(dbPath, { create: true });
  const managed = join(directory, "private");
  function remember() {
    check(generation === ownerGeneration());
    const info = {
      boot: recovery?.boot ?? durable,
      home: basename(directory),
      inode: checkPrivate(managed, true).ino,
      generation,
      hash: null,
      authInode: null,
    };
    const tmp = persist + "." + process.pid + ".new";
    writeFileSync(tmp, JSON.stringify(info), { flag: "wx", mode: 0o600 });
    renameSync(tmp, persist);
  }
  let proxy: Awaited<ReturnType<typeof startVmRegistryProxy>> | undefined;
  let account: CodexAccount | undefined;
  const stop = new AbortController();
  let closed = false;
  let monitor: ReturnType<typeof setInterval> | undefined;
  let recovering: Promise<void> | undefined;
  async function close() {
    if (closed) return;
    closed = true;
    clearInterval(monitor);
    try {
      await recovering;
      await account?.close();
    } finally {
      stop.abort();
      await proxy?.close();
      db.close();
      if (!recovery && !ready) rmSync(directory, { recursive: true, force: true });
      rmSync(scratch, { recursive: true, force: true });
    }
  }
  try {
    const { base, codeMode, host, attach } = await prepareSandbox(executable, scratch, stop);
    const socketPath = join(scratch, "proxy");
    proxy = await startVmRegistryProxy({
      hostname: "127.0.0.1",
      port: 0,
      guestHostname: "127.0.0.1",
      guestPort: 9040,
      socketPath,
      hosts: ["auth.openai.com", "chatgpt.com"],
      publicWeb: false,
      bytesPerSession: 16 * 1024 * 1024,
      maxConnections: 8,
      log() {},
      connect(address, port) {
        check(port === 443);
        return connect({ host: address, port });
      },
    });
    const lease = proxy.lease("h16_login", Date.now() + 30000);
    const env = { HTTPS_PROXY: lease.environment.HTTPS_PROXY };
    const ro = (from: string, to = from) => ["--ro-bind", from, to];
    const libs = ["libc.so.6", "libpthread.so.0", "libdl.so.2", "libm.so.6"].flatMap((name) =>
      ro("/lib/x86_64-linux-gnu/" + name),
    );

    if (!recovery) mkdirSync(managed, { mode: 0o700 });
    const live = [
      "--bind",
      managed,
      home,
      ...ro(socketPath, "/runtime/egress.sock"),
      ...ro(process.execPath, "/runtime/bun"),
      ...ro(join(import.meta.dir, "../evidence/h16-relay.ts"), "/runtime/relay.ts"),
      ...ro("/etc/ssl/certs/ca-certificates.crt"),
      ...ro("/lib64/ld-linux-x86-64.so.2"),
      ...libs,
      "/runtime/bun",
      "/runtime/relay.ts",
    ];
    attach(live, env);
    // A dedicated read-only mount for an independently verified profile. No provider state enters the guest.
    let chatLeaseUntil = 0;
    const chatHost: CodexLoginHost = {
      sha256: cli,
      home,
      launch(spec, screenTurn) {
        check(
          !stop.signal.aborted &&
            isDeepStrictEqual(spec, {
              args,
              cwd: "/empty",
              env: { HOME: "/empty", CODEX_HOME: home },
              isolation: "provider-only",
            }),
        );
        checkPrivate(managed, true);
        const auth = join(managed, "auth.json");
        checkPrivate(auth, false);
        // The harness enforces its admitted deadline. Keep the outer watchdog alive through
        // a five-minute visual turn, including concurrent account or short chat launches.
        const timeout = screenTurn ? 315000 : 105000;
        chatLeaseUntil = Math.max(chatLeaseUntil, Date.now() + timeout + 15000);
        lease.renew!(chatLeaseUntil);
        // Sol and Astra route dynamic calls through the first-party JS isolate. Only the chat
        // launcher needs this companion. Never mount an operator installation or an exec-server.
        const scoped = [...ro(codeMode, "/bin/codex-code-mode-host"), "--tmpfs", home, ...ro(auth, home + "/auth.json"), ...live.slice(3)];
        return spawn("/usr/bin/bwrap", [...base, ...scoped], {
          cwd: "/",
          env,
          stdio: "pipe",
          timeout,
          killSignal: "SIGKILL",
          signal: stop.signal,
        });
      },
    };
    function matches(i: { userId: string; accountId: string; plan: string }, g: number) {
      if (closed || g !== ownerGeneration() || g !== generation) return false;
      const hash = (s: unknown) => createHash("sha256").update(JSON.stringify(s)).digest("hex");
      const r = db
        .query<
          { digest: string; generation: number },
          []
        >("SELECT digest,generation FROM h16_accounts WHERE instance='qualification'")
        .get();
      return (
        !!r &&
        r.generation === g &&
        r.digest === hash(["qualification", home, g, { userId: i.userId, accountId: i.accountId, plan: i.plan }])
      );
    }
    // Login alone cannot dispatch. The assistant separately checks the exact owner's receipt.
    const open = () =>
      openCodexAccount({ db, instanceId: "qualification", host, ownerGeneration, includedOnly: () => false });
    account = await open();
    if (recovery && account.view().state === "expired") {
      // The UI and the recovery loop must remain available during an upstream outage.
      try {
        await account.command({ action: "refresh", revision: account.view().revision }, () =>
          check(ownerGeneration() === generation),
        );
      } catch { check(ownerGeneration() === generation && account.view().state === "unavailable"); }
    }
    remember();
    ready = true;
    let busy = false,
      retryAfter = 0,
      delay = 2000;
    // Restart a failed login-only channel. Keep the protected binding and never replay a login, logout or turn.
    // A previously bound account must be revalidated on an owner request before it is shown as connected.
    monitor = setInterval(() => {
      if (closed || busy || recovering || Date.now() < retryAfter || account!.view().state !== "unavailable") return;
      busy = true;
      recovering = (async () => {
        try {
          await account!.close();
          if (!closed) {
            lease.renew!(Date.now() + 30000);
            account = await open();
            if (account.view().state === "expired")
              await account.command({ action: "refresh", revision: account.view().revision }, () =>
                check(ownerGeneration() === generation),
              );
          }
          delay = Math.min(60000, delay * 2);
        } catch {
          delay = Math.min(60000, delay * 2);
        } finally {
          retryAfter = Date.now() + delay;
          busy = false;
          recovering = undefined;
        }
      })();
    }, 2000);
    monitor.unref();
    const port: CodexAccount = {
      view: () => account!.view(),
      connection: () => account!.connection(),
      async command(input, guard) {
        guard();
        if (busy || closed || ownerGeneration() !== generation) throw new Error("account_changed");
        busy = true;
        try {
          if (account!.view().state !== "pending") lease.renew!(Date.now() + 660000);
          const result = await account!.command(input, guard);
          delay = 2000;
          guard();
          if (result.state === "billing" || result.state === "quota") {
            await account!.close();
            account = await open();
            guard();
            const again = await account.command({ action: "refresh", revision: result.revision }, guard);
            guard();
            check(again.state === result.state && again.revision === result.revision);
            return again;
          }
          return result;
        } finally {
          busy = false;
        }
      },
      close,
    };
    return { account: port, db, host: chatHost, matches };
  } catch (e) {
    await close();
    throw e;
  }
}
