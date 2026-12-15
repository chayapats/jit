import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { RELEASE_CONTRACT } from "schway/host";
import { artifactContentHash, buildPackage, manifestMetadata } from "../package/bun-build";
import { createS16EvidenceOutput, observeS16BunTests, observeS16EvidenceSource } from "./s16-cross-client";
import { publicWeb, serviceReceipt } from "./s16-delivery";
import { s16FixturePath } from "./s16-fixture-tools";
import { readS16EvidenceMatrix } from "./s16-matrix";
import { bunFixtureSummary, inputs, suites, verifyFixtureReceipt } from "./h16-qualification";

const root = resolve(import.meta.dir, "../..");
const hash = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
function check(ok: unknown): asserts ok { if (!ok) throw Error("h16_candidate_refused"); }

/** Accept only the complete packaged lifecycle driver, including its separate Bun observations. */
export function lifecycleObservation(log: string, status: number | null) {
  const seen = observeS16BunTests(log);
  check(status === 0 && seen && seen.pass === 4 && !seen.fail && !seen.skip &&
    new Set(seen.testNameSha256).size === 4 && log.match(/^\(pass\) actual owning client\/service /gm)?.length === 4);
  return { tests: seen.pass, assertions: seen.assertions, logSha256: hash(log) };
}

function run(out: string, name: string, cwd: string, files: readonly string[], extra: NodeJS.ProcessEnv) {
  const env = { PATH: s16FixturePath(), HOME: join(out, "home"), NO_COLOR: "1", LANG: "C.UTF-8", ...extra };
  const result = spawnSync(process.execPath, ["test", "--timeout", "45000", ...files], {
    cwd, timeout: 1_500_000, maxBuffer: 8_388_608, encoding: "utf8", env,
  });
  check(!result.error);
  writeFileSync(join(out, name + ".log"), result.stdout + result.stderr, { mode: 0o600, flag: "wx" });
  return result;
}

type Canary = { binary: string; kernel: string };

/** Never infer a guest result from an exit status or a prefix of the four observations. */
export function guestObservation(stdout: string, status: number | null) {
  check(status === 0 && stdout === "none observed\ndynamic observed\nguest observed\ndisconnect observed\n");
  return { basis: "offline_synthetic_model", guest: "disposable_kvm", disconnect: "bounded_observation" };
}

function runCanary(cwd: string, canary: Canary) {
  const binary = realpathSync(canary.binary), kernel = realpathSync(canary.kernel);
  check(basename(binary) === "codex" && !dirname(binary).includes(":"));
  const env = { PATH: s16FixturePath() + ":" + dirname(binary) };
  const pins = () => ({
    cli: hash(readFileSync(binary)), executor: hash(readFileSync(join(dirname(binary), "codex-exec-server"))),
    kernel: hash(readFileSync(kernel)),
  });
  const before = pins();
  check(isDeepStrictEqual(before, inputs().expectedOnly));
  const login = spawnSync(process.execPath, ["ops/evidence/h16-provider.ts", "--offline", binary],
    { cwd, encoding: "utf8", timeout: 30000, maxBuffer: 4096, env });
  check(login.status === 0 && !login.stderr);
  const observed = JSON.parse(login.stdout);
  check(observed.contract === "h16-account-probe/v1" && observed.cli === before.cli &&
    observed.login === "absent" && observed.qualification === "blocked" && observed.turns === 0);
  const vm = spawnSync("/bin/bash", ["ops/evidence/h16-isolation.sh", kernel], {
    cwd, encoding: "utf8", timeout: 120000, maxBuffer: 65536, env: { ...env, H16_DISPOSABLE_VM: "1" },
  });
  check(!vm.stderr && isDeepStrictEqual(before, pins()));
  return { ...guestObservation(vm.stdout, vm.status), measured: before, account: "absent", vendorTurns: 0 };
}

// Only the drivers come from Git. The disposable test tree resolves all product modules,
// runtime packages, browser sources, third-party inputs and parser scripts from the seal.
function exercisePackage(out: string, service: string, commit: string, canary?: Canary) {
  const scratch = mkdtempSync(join(tmpdir(), "jit-h16-package-"));
  try {
    const archive = join(scratch, "drivers.tar");
    const env = { PATH: s16FixturePath() };
    check(spawnSync("git", ["archive", "--format=tar", "--output=" + archive, commit, ...suites,
      "tests/fixtures", "ops/evidence", "ops/desktop", "ops/mobile"], { env, cwd: root }).status === 0);
    check(spawnSync("tar", ["-xf", archive, "-C", scratch], { env }).status === 0);
    for (const path of ["src", "node_modules", "third_party", "vendor", "ops/box", "ops/package"]) {
      symlinkSync(join(service, path), join(scratch, path));
    }
    for (const path of ["package.json", "bun.lock"]) copyFileSync(join(service, path), join(scratch, path));
    const result = run(out, "harness", scratch, suites, { JIT_S16_BROWSER_TESTS: "1",
      JIT_BROWSER_EXECUTABLE: process.env.JIT_BROWSER_EXECUTABLE, JIT_TEST_PYTHON: process.env.JIT_TEST_PYTHON });
    const { tests, assertions, logSha256, missing } = bunFixtureSummary(result.stdout, result.stderr, result.status);
    return { tests, assertions, logSha256, missing: missing.filter(gap => gap !== "sealed_release_package"),
      offline: canary ? runCanary(scratch, canary) : null };
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

/** Build and exercise one exact candidate from a clean checkout. No account, device, host or live verdict is imported. */
export async function runH16Candidate(output: string, canary?: Canary) {
  const before = inputs(), source = await observeS16EvidenceSource();
  check(source.state === "clean" && source.commit === before.commit);
  const matrix = readS16EvidenceMatrix(root), suite = "tests/s16-ops-service-release.test.ts";
  const index = matrix.profiles.find(row => row.id === "operations")?.suites.indexOf(suite);
  check(index !== undefined && index >= 0);
  const out = createS16EvidenceOutput(output), profile = join(out, "operations");
  for (const path of [profile, join(out, "home")]) mkdirSync(path, { mode: 0o700 });
  const result = run(out, "lifecycle", root, [suite], {
    JIT_S16_SERVICE_RELEASE_PACKAGE: join(profile, index + "-service-package"),
    JIT_S16_SERVICE_RELEASE_RECEIPT: join(profile, index + "-service-release.json"),
  });
  const lifecycle = lifecycleObservation(result.stdout + result.stderr, result.status);
  const captured = serviceReceipt(out, matrix, source);
  const expected = join(out, "independent-build");
  buildPackage({ srcDir: root, outDir: expected, engineContract: RELEASE_CONTRACT, engineRevision: null });
  check(artifactContentHash(expected, manifestMetadata(captured.manifest)) === captured.manifest.contentHash);
  rmSync(expected, { recursive: true });
  const web = await publicWeb(captured.directory, join(out, "web"), source.commit, captured.manifest.contentHash);
  const { missing, offline, ...harness } = exercisePackage(out, captured.directory, source.commit, canary);
  const after = serviceReceipt(out, matrix, source);
  check(isDeepStrictEqual(captured, after) && isDeepStrictEqual(before, inputs()) &&
    isDeepStrictEqual(source, await observeS16EvidenceSource()));
  const receipt = { contract: "h16-packaged-fixtures/v1", inputs: before, platform: source.platform, arch: source.arch,
    serviceSha256: captured.manifest.contentHash, dependenciesSha256: captured.dependency.dependencyHash,
    lifecycleReceiptSha256: captured.receiptSha256, lifecycle, web, harness, offline, qualification: "blocked", missing };
  const path = join(out, "receipt.json"), sha256 = hash(JSON.stringify(receipt));
  writeFileSync(path, JSON.stringify(receipt) + "\n", { flag: "wx", mode: 0o600 });
  verifyFixtureReceipt(JSON.parse(readFileSync(path, "utf8")), receipt, sha256);
  return { commit: source.commit, sha256, lifecycle, harness, webAssets: web.assets, qualification: receipt.qualification };
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    check(args[0] === "--out" && args[1] && (args.length === 2 || (args.length === 5 &&
      args[2] === "--disposable-vm" && isAbsolute(args[3]!) && isAbsolute(args[4]!))));
    // Trusted path fixtures reject group-writable ancestor directories even in the synthetic installation.
    process.umask(0o022);
    console.log(JSON.stringify(await runH16Candidate(args[1],
      args.length === 5 ? { binary: args[3]!, kernel: args[4]! } : undefined)));
  } catch { console.error("h16_candidate_refused"); process.exitCode = 1; }
}
