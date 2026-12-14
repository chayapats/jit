import { YAML } from "bun";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RECOVERY_SUITE, SELECTION_SUITE, ordinaryShards, shardArgs, targets, testFiles } from "../ops/ci/test-shard";

const workflow = readFileSync(join(import.meta.dir, "../.github/workflows/checks.yml"), "utf8");
interface MatrixJob {
  strategy: {
    matrix: {
      arch: string[];
      shard?: number[];
      partition?: string[];
      include: Array<{ arch: string; shard?: number; partition?: string }>;
      exclude?: unknown;
    };
    "fail-fast": boolean;
  };
  "runs-on": string;
  steps: Array<{ run?: string }>;
}
type Checks = { jobs: { tests: MatrixJob; recovery: MatrixJob; deterministic: { needs: string[]; steps: { run: string }[] } } };
const { jobs } = YAML.parse(workflow) as Checks;

for (const arch of ["x64", "arm64"] as const) {
  test(arch + " covers each ordinary file once, including future files, independent of discovery order", () => {
    const files = [...testFiles(), "tests/a future file.test.ts"];
    const shards = ordinaryShards(files, arch);
    expect(ordinaryShards([...files].reverse(), arch)).toEqual(shards);
    expect([...shards.flat(), RECOVERY_SUITE, SELECTION_SUITE].sort()).toEqual([...files].sort());
    const slow = ["point-capture", "installed-wiring", "service-release"].map(name => "tests/s16-ops-" + name + ".test.ts");
    const placements = slow.map(file => shards.findIndex(shard => shard.includes(file)));
    expect(placements).not.toContain(-1);
    expect(new Set(placements).size).toBe(slow.length);
    for (const [index, shard] of shards.entries()) {
      expect(shard.length).toBeGreaterThan(0);
      expect(shardArgs(arch, "tests-" + index, files)).toEqual(shard.map(file => "./" + file));
    }
  });

  test(arch + " partitions nested prefixes and new cases exactly once in the right suite", () => {
    const files = testFiles();
    for (const [kind, path, names] of [
      ["recovery", RECOVERY_SUITE, [
        "actual complete forward repair SIGKILL at admitted resumes",
        "actual complete forward repair SIGKILL at plan_intent resumes",
        "actual complete forward repair SIGKILL at future_boundary",
        "forward current cohort refuses corruption", "actual forward-current cohort SIGKILL at native",
        "complete forward repair retains new data", "current native custody", "actual candidate SIGKILL at plan",
      ]],
      ["selection", SELECTION_SUITE, [
        "marked actual root SIGKILL at plan", "root job starts", "changed plan refuses", "unrelated case",
      ]],
    ] as const) {
      const filters = targets(arch).filter(id => id.startsWith(kind + "-")).map(id => {
        const args = shardArgs(arch, id, files);
        expect(args[0]).toBe("--test-name-pattern");
        expect(args[2]).toBe("./" + path);
        return new RegExp(args[1]!);
      });
      for (const name of [...names, "future case", "", "future root job starts"]) {
        expect(filters.filter(filter => filter.test(name))).toHaveLength(1);
      }
      for (const filter of filters) expect(names.some(name => filter.test(name))).toBe(true);
      expect(filters.at(-1)!.test("future case")).toBe(true);
      if (kind === "recovery") {
        expect(filters[0]!.test(names[0])).toBe(true);
        expect(filters[1]!.test(names[2])).toBe(true);
      }
    }
  });

  test(arch + " runs the complete shard plan exactly once in the workflow", () => {
    const actual: string[] = [];
    for (const [job, column] of [[jobs.tests, "shard"], [jobs.recovery, "partition"]] as const) {
      const { matrix } = job.strategy;
      expect(matrix.arch).toEqual(["x64", "arm64"]);
      expect(matrix.exclude).toBeUndefined();
      expect(job.strategy["fail-fast"]).toBe(false);
      expect(job["runs-on"]).toBe("${{ matrix.arch == 'arm64' && 'ubuntu-24.04-arm' || 'ubuntu-latest' }}");
      const ids: (string | number)[] = [...matrix[column]!];
      for (const entry of matrix.include) if (entry.arch === arch) ids.push(entry[column]!);
      actual.push(...ids.map(id => column === "shard" ? "tests-" + id : String(id)));
      const argument = column === "shard" ? "tests-${{ matrix.shard }}" : "${{ matrix.partition }}";
      expect(job.steps.at(-1)!.run).toBe("bun ops/ci/test-shard.ts ${{ matrix.arch }} " + argument);
    }
    expect(actual.sort()).toEqual(targets(arch).sort());
  });
}

test("invalid, missing or empty targets refuse to run an unfiltered suite", () => {
  for (const target of ["tests-11", "tests--1", "tests-0.5", "recovery-5", "selection-2", "", "unknown-0"]) {
    expect(() => shardArgs("x64", target, [])).toThrow("invalid_shard");
  }
  expect(() => shardArgs("other", "tests-0", [])).toThrow("invalid_shard");
  expect(() => shardArgs("arm64", "tests-0", [])).toThrow("empty_shard");
  expect(() => shardArgs("x64", "recovery-0", [])).toThrow("missing_partitioned_suite");
});

test("the runner passes exact paths, applies actual Bun filters and propagates a failing child", () => {
  const root = mkdtempSync(join(tmpdir(), "jit-shards-"));
  try {
    const run = (target: string) => Bun.spawnSync([process.execPath, join(import.meta.dir, "../ops/ci/test-shard.ts"), "x64", target],
      { cwd: root, stdout: "pipe", stderr: "pipe" });
    mkdirSync(join(root, "tests"));
    writeFileSync(join(root, "tests/only file.test.ts"), 'import { test } from "bun:test"; test("ok", () => {});');
    writeFileSync(join(root, RECOVERY_SUITE), 'import { test } from "bun:test"; test("actual complete forward repair SIGKILL at plan resumes", () => {}); test("future", () => { throw Error("sentinel"); });');
    expect(run("tests-0").exitCode).toBe(0);
    expect(run("recovery-0").exitCode).toBe(0);
    const failed = run("recovery-4");
    expect(failed.exitCode).not.toBe(0);
    expect(failed.stderr.toString()).toContain("sentinel");
    expect(run("recovery-1").exitCode).not.toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("deterministic requires typecheck and every ordinary and recovery matrix job", () => {
  expect(workflow).toContain("key: bun-${{ runner.os }}-${{ matrix.arch }}-${{ hashFiles('bun.lock') }}");
  expect(jobs.deterministic.needs).toEqual(["typecheck", "tests", "recovery"]);
  for (const job of jobs.deterministic.needs) {
    expect(jobs.deterministic.steps[0]!.run).toContain('test "${{ needs.' + job + '.result }}" = success');
  }
});
