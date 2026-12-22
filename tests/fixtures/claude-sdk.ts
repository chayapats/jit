import { copyFileSync, mkdtempSync } from "node:fs";
import { join } from "node:path";

/** Install the pinned Agent SDK package the way a host does, outside Jit's own dependencies. Returns its folder. */
export function installClaudeSdk(root: string): string {
  const directory = mkdtempSync(join(root, "sdk-")), source = join(import.meta.dir, "../../third_party/claude-agent-sdk");
  for (const name of ["package.json", "bun.lock"]) copyFileSync(join(source, name), join(directory, name));
  const result = Bun.spawnSync([process.execPath, "install", "--frozen-lockfile", "--production", "--ignore-scripts", "--omit=optional", "--omit=peer"],
    { cwd: directory, stdout: "ignore", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error("fixture_sdk_install_failed: " + result.stderr.toString().slice(-400));
  return join(directory, "node_modules/@anthropic-ai/claude-agent-sdk");
}
