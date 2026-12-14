import { Glob } from "bun";
import seconds from "./test-seconds.json";

export const RECOVERY_SUITE = "tests/s16-ops-candidate-quarantine.test.ts";
export const SELECTION_SUITE = "tests/s16-ops-guarded-selection.test.ts";
export const ordinaryCounts = { x64: 11, arm64: 12 } as const;
type Arch = keyof typeof ordinaryCounts;
type Suite = "recovery" | "selection";

// Prefixes in priority order. The final, implicit partition gets everything else.
// Run 1057: the 20 forward-repair crash points take ~10 minutes on ARM64 alone.
const earlyCrashes = /actual complete forward repair SIGKILL at (?:admitted|candidate|current|parent|temps|plan_intent|plan|bytes_intent|copy_chunk|copied) /;
const otherCrashes = /actual complete forward repair SIGKILL at /;
const groups = {
  arm64: {
    recovery: [
      earlyCrashes, otherCrashes,
      /forward current cohort |actual forward payload |actual copied restore /,
      /actual forward-current cohort |actual completed recovery |actual complete forward repair staging /,
      /complete forward repair (?:refuses|preflight|retains) /,
      /current|actual current-native |forward-repair /,
    ],
    selection: [/marked actual root SIGKILL /, /root job |changed |a reported /],
  },
  x64: {
    recovery: [
      // Run 1058 left slack in both x64 crash groups while the other three ran over six minutes.
      new RegExp(earlyCrashes.source + "|actual forward payload |actual copied "),
      new RegExp(otherCrashes.source + "|actual completed recovery |candidate refuses "),
      /forward current cohort |actual forward-current cohort |actual complete forward repair staging /,
      /complete forward repair /,
    ],
    selection: [/marked actual root SIGKILL |root job /],
  },
};

/** Include one group and exclude all earlier matches, even when two prefixes overlap. */
export function partitionPattern(arch: Arch, suite: Suite, index: number): string {
  const rules = groups[arch][suite];
  if (!Number.isInteger(index) || index < 0 || index > rules.length) throw new Error("invalid_partition");
  const previous = rules.slice(0, index).map(rule => rule.source).join("|");
  const include = rules[index];
  return "^" + (previous ? "(?!" + previous + ")" : "") + (include ? "(?:" + include.source + ")" : "");
}

/** Discover ordinary and partitioned test files from the checkout, independently of timing hints. */
export function testFiles(root = "."): string[] {
  return [...new Glob("tests/**/*.test.ts").scanSync({ cwd: root })].sort();
}

// Rounded slower-architecture seconds for files >= 20s from checks run 1057.
// Smaller and new files share a three-second estimate. No timing data controls admission.
const weights: Readonly<Record<string, number>> = seconds;
const cost = (file: string) => weights[file] ?? 3;

/** Assign the longest files first to the lightest shard, breaking ties by path and shard index. */
export function ordinaryShards(files: string[], arch: Arch): string[][] {
  const bins = Array.from({ length: ordinaryCounts[arch] }, () => ({ load: 0, files: [] as string[] }));
  const ordinary = files.filter(file => file !== RECOVERY_SUITE && file !== SELECTION_SUITE);
  ordinary.sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : a > b ? 1 : 0));
  for (const file of ordinary) {
    const bin = bins.reduce((a, b) => a.load <= b.load ? a : b);
    bin.files.push(file);
    bin.load += cost(file);
  }
  return bins.map(bin => bin.files.sort());
}

/** Return every matrix target required for one architecture, including both catch-all partitions. */
export function targets(arch: Arch): string[] {
  const names = (kind: string, length: number) => Array.from({ length }, (_, i) => kind + "-" + i);
  return [...names("tests", ordinaryCounts[arch]), ...names("recovery", groups[arch].recovery.length + 1),
    ...names("selection", groups[arch].selection.length + 1)];
}

/** Build explicit Bun arguments. Empty or malformed selections must never start an unfiltered run. */
export function shardArgs(arch: string, target: string, files: string[]): string[] {
  if ((arch !== "x64" && arch !== "arm64") || !targets(arch).includes(target)) throw new Error("invalid_shard");
  const [kind, part] = target.split("-");
  const index = Number(part);
  if (kind === "recovery" || kind === "selection") {
    const path = kind === "recovery" ? RECOVERY_SUITE : SELECTION_SUITE;
    if (!files.includes(path)) throw new Error("missing_partitioned_suite");
    return ["--test-name-pattern", partitionPattern(arch, kind, index), "./" + path];
  }
  const selected = ordinaryShards(files, arch)[index];
  if (!selected?.length) throw new Error("empty_shard");
  return selected.map(file => "./" + file);
}

if (import.meta.main) {
  const [arch, target, ...extra] = process.argv.slice(2);
  if (!arch || !target || extra.length) throw new Error("invalid_shard");
  const args = shardArgs(arch, target, testFiles());
  const child = Bun.spawn([process.execPath, "test", "--timeout", "30000", ...args],
    { stdin: "ignore", stdout: "inherit", stderr: "inherit" });
  process.exit(await child.exited);
}
