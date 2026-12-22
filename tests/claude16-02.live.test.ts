import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeHosts, claudeInstallation, installClaude, openClaude, openClaudeProvider } from "../ops/assistant/claude";
import { claudeVersion } from "../src/s16/harness/claude-launch";
import { loadClaudeSdk } from "../src/s16/harness/claude-sdk";

// Opt-in on Linux x64: JIT_CLAUDE_BINARY names an unmodified Claude Code. Every connection ends at a local server that
// hangs up, so this check uses no account and sends nothing to Anthropic.
const binary = process.env.JIT_CLAUDE_BINARY;
const run = binary && process.platform === "linux" && process.arch === "x64" ? test : test.skip;
const root = mkdtempSync(join(realpathSync(tmpdir()), "jit-claude-live-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

run("the real Claude Code installs, reports no account and offers a sign-in link from the sandbox", async () => {
  const base = mkdtempSync(join(root, "base-")), profiles = mkdtempSync(join(root, "profiles-")), dialled = new Set<string>();
  expect(await installClaude(base, binary!)).toEqual({ claude: claudeVersion });
  expect(await installClaude(base, binary!)).toEqual({ claude: claudeVersion }); // A repeat replaces the same pair.
  expect(readdirSync(join(base, "claude"))).toEqual([claudeVersion]);
  expect(await claudeInstallation(base)).toBe(claudeVersion);
  const service = await openClaude({ base, profiles, installationId: "s16_live", ownerGeneration: () => 1 });
  expect(service!.view()).toMatchObject({ state: "signedOut" });
  await service!.close();

  const server = createServer(socket => { socket.on("error", () => {}); socket.end(); });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number }, denied = new Set<string>();
  const folder = join(base, "claude", claudeVersion), directory = join(profiles, "jit-claude-offline");
  const account = await openClaudeProvider({ executable: join(folder, "claude"), sdk: await loadClaudeSdk(join(folder, "node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs")),
    directory, instanceId: "claude-offline", ownerGeneration: () => 1, network: {
      log: entry => { if (entry.state === "denied") denied.add(entry.host); },
      resolve: async host => { dialled.add(host); return [{ address: "93.184.215.14", family: 4 }]; }, connect: () => connect({ host: "127.0.0.1", port }) } });
  try {
    const started = await account.command({ action: "start", revision: account.view().revision }, () => {});
    const link = new URL(started.signInUrl!);
    expect(started.state).toBe("pending");
    expect(link.protocol).toBe("https:");
    // Claude Code asks its own server to exchange this invented code. The local server refuses the connection.
    const refused = await account.command({ action: "code", revision: started.revision, code: `invented#${link.searchParams.get("state")}` }, () => {});
    expect(refused).toMatchObject({ state: "signedOut", email: null });
    console.info("link", link.origin + link.pathname, "dialled", [...dialled], "denied", [...denied], "files", readdirSync(join(directory, "private")));
    expect([...dialled].filter(host => !(claudeHosts as readonly string[]).includes(host))).toEqual([]);
    expect(dialled.has("platform.claude.com")).toBe(true);
    for (const name of readdirSync(join(directory, "private"), { recursive: true, withFileTypes: true }))
      if (name.isFile()) expect(readFileSync(join(name.parentPath, name.name), "utf8")).not.toContain("invented#");
  } finally { await account.close(); server.close(); }
}, 180_000);
