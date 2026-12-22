import { createHash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, openSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { confirmDrainedChat } from "../../src/s16/harness/budget";
import { AssistantOperations, type AssistantHost } from "./operations";
import { webhookOrigin } from "./webhook";

const unit = "jit-s16.service", unitDir = "/etc/systemd/system", conf = unitDir + "/" + unit + ".d/60-assistant-release.conf";
const read = (path: string) => readFileSync(path, "utf8");
const check = (ok: unknown, code: string) => { if (!ok) throw new Error(code); };
function exec(args: string[], optional = false) {
  const p = Bun.spawnSync(args, { stderr: "pipe", stdout: "pipe" });
  if (!optional) check(p.success, "failed_" + args[0]!.split("/").pop());
  return p.stdout.toString().trim();
}
const admin = (...args: string[]) => exec(["/usr/bin/sudo", "-n", ...args]);
const system = (...args: string[]) => admin("/usr/bin/systemctl", ...args);
const show = (key: string) => exec(["/usr/bin/systemctl", "show", unit, "--value", "-p", key]);
function put(path: string, text: string) {
  const temp = path + "." + randomUUID();
  const p = Bun.spawnSync(["/usr/bin/sudo", "-n", "/usr/bin/tee", temp],
    { stdin: Buffer.from(text), stdout: "pipe", stderr: "pipe" });
  check(p.success && p.stdout.toString() === text, "install_failed");
  admin("/usr/bin/chmod", "0644", temp);
  admin("/usr/bin/mv", "-T", temp, path);
}
function location(path: string) {
  check(/^\/[a-zA-Z0-9_.\/-]+$/.test(path) && resolve(path) === realpathSync(path) && lstatSync(path).isDirectory(), "invalid_path");
  return path;
}
function release(base: string, key: string) {
  check(/^[A-Za-z0-9_-]{6,80}$/.test(key), "invalid_release");
  const path = location(join(base, "releases", key));
  for (const file of ["ops/assistant/serve.ts", "src/s16/http.ts", "bun.lock", "package.json"])
    check(lstatSync(join(path, file)).isFile(), "incomplete_release");
  check(existsSync(join(path, "node_modules/schway")), "install_frozen_dependencies");
  return path;
}
function hostFor(base: string): AssistantHost {
  const hold = join(base, "recovery.hold");
  const configured = () => {
    const current = show("WorkingDirectory"), key = current.split("/").pop()!;
    check(release(base, key) === current && read(conf).includes(current + "/ops/assistant/serve.ts serve " + base + " "), "wrong_installation");
    return key;
  };
  const reachable = () => {
    if (show("ActiveState") !== "active") return false;
    const target = new URL(read(join(base, "https-origin")).trim());
    check(target.protocol === "https:" && /^[a-z0-9.-]+$/.test(target.hostname), "bad_origin");
    const curl = ["/usr/bin/curl", "--disable", "--silent", "--noproxy", "*", "--max-time", "3", "-o", "/dev/null", "-w", "%{http_code}"];
    const request = (suffix: string) => exec([...curl, "--resolve",
      target.hostname + ":3016:127.0.0.1", "-H", "Host: " + target.host,
      "https://" + target.hostname + ":3016" + suffix], true);
    if (request("/s14/login") !== "200" || request("/api/s16/client/bootstrap") !== "401") return false;
    const hooks = webhookOrigin(base, target.origin);
    if (!hooks) return true;
    // Local checks only. The unsigned probe must fail before looking up any source.
    const probe = (method: string, path: string) => exec([...curl, "-X", method, "-H", "Host: " + new URL(hooks).host,
      "-H", "X-Forwarded-Proto: https", "http://127.0.0.1:3017" + path], true);
    return probe("GET", "/s14/login") === "404" && probe("GET", "/api/s16/client/bootstrap") === "404" &&
      probe("POST", "/hooks/s16/routines/rs_" + "0".repeat(32)) === "401";
  };
  return {
    release: configured,
    select(key) {
      const old = release(base, configured()), next = release(base, key);
      const source = read(conf);
      check(source.split(old).length === 3 && source.includes("WorkingDirectory=" + old + "\n"), "unrecognized_unit");
      check(read(old + "/bun.lock") === read(next + "/bun.lock"), "dependency_change_requires_review");
      put(conf, source.replaceAll(old, next)); system("daemon-reload");
      check(configured() === key, "selection_failed");
    },
    stopped: () => show("MainPID") === "0" && ["failed", "inactive"].includes(show("ActiveState")),
    stop() { system("stop", unit); },
    start() { system("reset-failed", unit); system("start", unit); },
    async healthy() {
      for (let i = 0; i < 30; i++) { if (reachable()) return true; await Bun.sleep(500); }
      return false;
    },
    held: () => existsSync(hold) && read(hold) === "paused\n",
    fence(held) {
      if (held) {
        const gate = unitDir + "/" + unit + ".d/61-maintenance.conf";
        const condition = "[Unit]\nConditionPathExists=!" + hold + "\n";
        if (!existsSync(gate)) { put(gate, condition); system("daemon-reload"); }
        check(read(gate) === condition, "maintenance_conflict");
        writeFileSync(hold, "paused\n", { mode: 0o600, flag: "wx" });
      }
      else if (existsSync(hold)) unlinkSync(hold);
      const fd = openSync(base, "r");
      try { fsyncSync(fd); } finally { closeSync(fd); }
    },
    binding() {
      const hash = createHash("sha256");
      hash.update(read("/etc/machine-id")).update(base);
      for (const key of ["https-origin", "files.json", "vmm.json", "webhook-origin"]) if (existsSync(join(base, key))) hash.update(read(join(base, key)));
      return hash.digest("hex");
    }
  };
}
async function main() {
  process.umask(0o077);
  check(process.platform === "linux" && process.getuid!() !== 0, "use_service_account");
  const [action, dir, key, profiles] = process.argv.slice(2);
  const base = location(dir!);
  check(lstatSync(base).uid === process.getuid!() && !(lstatSync(base).mode & 0o077), "directory_not_private");
  const host = hostFor(base), ops = new AssistantOperations(base, host);
  // This only adds files under BASE/claude. The service uses them from its next start.
  if (action === "claude") {
    check(key && key.startsWith("/"), "claude_path_required");
    return (await import("./claude")).installClaude(base, key!);
  }
  if (action === "install") {
    const path = release(base, key!), user = exec(["/usr/bin/id", "-un"]);
    check(profiles && location(profiles) === profiles && !profiles.startsWith(base + "/") && !base.startsWith(profiles + "/") &&
      profiles !== base && !(lstatSync(profiles).mode & 0o077) && lstatSync(profiles).uid === process.getuid!(), "profiles_not_private");
    check(/^[a-z_][a-z0-9_-]*$/.test(user) && !existsSync(join(base, "trial")) && show("LoadState") === "not-found" &&
      !existsSync(conf) && !existsSync(join(unitDir, unit)), "already_installed");
    for (const file of ["https-origin", "bin/codex", "bin/codex-code-mode-host", "codex-resources/bwrap", "mobile/live/tls.crt", "mobile/live/tls.key"])
      check(lstatSync(join(base, file)).isFile(), "installation_missing_dependency");
    const { preflightAssistantProvider } = await import("./provider");
    await preflightAssistantProvider(join(base, "bin/codex"));
    mkdirSync(join(base, "home"), { recursive: true, mode: 0o700 });
    const bun = realpathSync(process.execPath);
    check(/^\/[a-zA-Z0-9_.\/-]+$/.test(bun), "bad_bun_path");
    admin("/usr/bin/install", "-d", "-m", "0755", unitDir + "/" + unit + ".d");
    put(conf, `[Service]\nWorkingDirectory=${path}\nExecStart=\nExecStart=${bun} ${path}/ops/assistant/serve.ts serve ${base} ${profiles} 3016\n`);
    put(join(unitDir, unit), `[Unit]\nDescription=Jit assistant\nAfter=network-online.target\n[Service]\nUser=${user}\nEnvironment=HOME=${base}/home\nUMask=0077\nLimitCORE=0\nKillMode=mixed\nTimeoutStopSec=100s\nRestart=on-failure\n[Install]\nWantedBy=multi-user.target\n`);
    system("daemon-reload"); system("enable", "--now", unit);
    check(await host.healthy(), "initial_setup_failed");
    return { installed: true, release: host.release() };
  }
  check(show("User") === exec(["/usr/bin/id", "-un"]), "wrong_account");
  if (action === "recover") system("daemon-reload");
  const selected = host.release();
  switch (action) {
    case "doctor": return { release: selected, point: ops.state()?.point.id, phase: ops.state()?.phase ?? "unmanaged", healthy: !host.stopped() && await host.healthy(), held: existsSync(join(base, "recovery.hold")), claude: await (await import("./claude")).claudeInstallation(base) };
    case "verify": return ops.verify(key!);
    case "backup": case "park": return ops.maintain(action);
    case "update": {
      release(base, key!);
      if (profiles !== undefined) {
        const attemptId = /^--confirm-exit=([a-f0-9]{64})$/.exec(profiles)?.[1];
        check(attemptId && process.argv.length === 6, "invalid_exit_receipt");
        const group = "/system.slice/" + unit;
        const start = Date.parse(show("ActiveEnterTimestamp"));
        check(show("ControlGroup") === group && show("Delegate") === "no" &&
          ["mixed", "control-group"].includes(show("KillMode")) && show("SendSIGKILL") === "yes" &&
          Number.isSafeInteger(start) && start > 0, "drain_unproven");
        // The timestamp only resolves seconds. Exclude the ambiguous first second.
        return ops.maintain("update", key!, () => {
          confirmDrainedChat({
            path: join(base, "trial/runtime/harness-budget.sqlite"), installationId: read(join(base, "trial/id")),
            attemptId: attemptId!, serviceStartedAt: start + 1000,
            assertDrained() {
              check(host.held() && host.stopped() && show("ActiveState") === "inactive", "drain_unproven");
              const parent = "/sys/fs/cgroup/system.slice";
              check(read(parent + "/cgroup.events").includes("populated ") &&
                (!lstatSync(parent + "/" + unit, { throwIfNoEntry: false }) ||
                 /^populated 0$/m.test(read(parent + "/" + unit + "/cgroup.events"))), "drain_unproven");
            },
          });
        });
      }
      return ops.maintain("update", key!);
    }
    case "recover": return ops.recover();
    case "restore": return ops.restore(key!);
    case "activate": return ops.activate(key!);
    default: throw new Error("unknown_action");
  }
}
try { console.log(JSON.stringify(await main())); }
catch (failure) {
  const code = failure instanceof Error && /^[a-zA-Z0-9_]+$/.test(failure.message) ? failure.message : "operation_failed";
  console.error(JSON.stringify({ ok: false, code })); process.exitCode = 1;
}
