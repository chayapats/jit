import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

const root = resolve(import.meta.dir, "../..");
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const file = (path: string) => hash(readFileSync(resolve(root, path)));
const refuse = (): never => { throw Error("h16_evidence_refused"); };
/** The fixed full inventory is shared by source and sealed service observations. */
export const suites = Object.freeze([...Array.from({ length: 16 }, (_, i) => `tests/h16-${String(i + 1).padStart(2, "0")}.test.ts`),
  "tests/h16-07.browser.test.ts", "tests/s16-bots.browser.test.ts"]);
const gaps = [
  "sealed_release_package", "independent_guest_root_and_provider_isolation",
  "owner_opt_in_and_subscription_only_login", "live_research_and_connected_disclosure",
  "approved_repository_pr_and_repair", "physical_device_en_th", "live_group_privacy_and_stop",
  "live_restart_and_recovery", "independent_observer",
] as const;

function git(...args: string[]) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0 || result.error) refuse();
  return result.stdout.trim();
}
/** Fingerprint the current clean checkout and the exact tools supplied to the fixture process. */
export function inputs() {
  if (git("status", "--porcelain", "--untracked-files=all")) refuse();
  return {
    commit: git("rev-parse", "HEAD"), tree: git("rev-parse", "HEAD^{tree}"),
    packageManifest: file("package.json"), lock: file("bun.lock"), bun: file(process.execPath),
    browser: file(process.env.JIT_BROWSER_EXECUTABLE || refuse()),
    parserLauncher: file(process.env.JIT_TEST_PYTHON || refuse()),
    protocol: file("third_party/codex/SHA256SUMS"), isolationLauncher: file("ops/evidence/h16-isolation.sh"),
    expectedOnly: {
      cli: "3a06dba71debee8e224a2456767df20081b94478eae5341af05a8ba5f132885f",
      executor: "91440e8db05c79252bc38ecc991b327db5c84f632afc64fd1024b13e8a74e059",
      kernel: "c03704b51f9bb8b4803739e4e303db0be18ae545b57e4267e6b6583837fb9dd7",
    },
    fixtures: suites.map(name => ({ name, sha256: file(name) })),
  };
}

/** Reconstruct the safe projection from independent observations. Never accept a verdict supplied by a log. */
export function fixtureSummary(log: string, status: number | null) {
  if (status !== 0 || Buffer.byteLength(log) > 8_388_608 || /\((?:skip|fail|todo)\)|^\s*\d+ (?:skip|todo)\b/m.test(log)) refuse();
  const sections = log.split(/^(tests\/[\w.-]+\.test\.ts):\s*$/m);
  const files = sections.filter((_, index) => index % 2 === 1);
  if (!isDeepStrictEqual(files.sort(), [...suites].sort())) refuse();
  for (let i = 2; i < sections.length; i += 2) if (!/^\(pass\) /m.test(sections[i]!)) refuse();
  const match = /\n\s*(\d+) pass\s+0 fail\s+(\d+) expect\(\) calls\s+Ran (\d+) tests across (\d+) files\. \[[^\n]+\]\s*$/.exec(log);
  if (!match || Number(match[1]) !== log.match(/^\(pass\) /gm)?.length || match[1] !== match[3] ||
      Number(match[4]) !== suites.length || Number(match[2]) < 1 ||
      log.match(/^\(pass\) ordinary CHAT, details, stop and recovery at /gm)?.length !== 4 ||
      !log.includes("(pass) the verified PR and outstanding checks") || !log.includes("(pass) the repair card and Stop remain")) return refuse();
  return { contract: "h16-source-fixtures/v1", tests: Number(match[1]), assertions: Number(match[2]), logSha256: hash(log),
    qualification: "blocked", missing: [...gaps] } as const;
}

/** Compare a stored projection with an independently retained result. No receipt import grants launch authority. */
export function verifyFixtureReceipt(candidate: unknown, observed: unknown, expectedSha256: string): void {
  if (!isDeepStrictEqual(candidate, observed) || hash(JSON.stringify(observed)) !== expectedSha256) refuse();
}

/** Bun writes its version banner to stdout and test results to stderr. */
export function bunFixtureSummary(stdout: string, stderr: string, status: number | null) {
  return fixtureSummary(stdout + stderr, status);
}

if (import.meta.main) {
  try {
    const before = inputs();
    const result = spawnSync(process.execPath, ["test", "--timeout", "45000", ...suites], {
      cwd: root, timeout: 600000, maxBuffer: 8_388_608, encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: "C.UTF-8", NO_COLOR: "1",
        JIT_S16_BROWSER_TESTS: "1", JIT_BROWSER_EXECUTABLE: process.env.JIT_BROWSER_EXECUTABLE,
        JIT_TEST_PYTHON: process.env.JIT_TEST_PYTHON },
    });
    if (result.error || !isDeepStrictEqual(before, inputs())) refuse();
    const receipt = { ...bunFixtureSummary(result.stdout, result.stderr, result.status), inputs: before };
    const sha256 = hash(JSON.stringify(receipt));
    verifyFixtureReceipt(JSON.parse(JSON.stringify(receipt)), receipt, sha256);
    console.log(JSON.stringify({ receipt, sha256 }));
  } catch {
    console.error("h16_evidence_refused");
    process.exitCode = 1;
  }
}
