import { Database } from "bun:sqlite";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HostClock } from "schway/host";
import type { PublicReader } from "../../src/s16/assistant/web";
import type { scriptedClaude } from "./claude-account";
import type { ChatScript, ChatTurnRecord } from "./claude-cli";
import { trialFixture } from "./h16-owner-trial";
import type { scriptedGuest } from "./scripted-guest";

export const opus = { model: "claude-opus-5-5", effort: "high" }, sonnet = { model: "claude-sonnet-5-5", effort: "medium" };
export const sol = { model: "gpt-6.2-sol", effort: "medium" };

/** The assistant with a connected Codex workspace and a scripted Claude Code beside it. Both use the test clock. */
export async function claudeChat(cli: ReturnType<typeof scriptedClaude>, options: { origin?: string; clock?: HostClock; reader?: PublicReader; webhookOrigin?: string; workspace?: boolean; storage?: { root: string; create: boolean }; guest?: ReturnType<typeof scriptedGuest> } = {}) {
  const db = new Database(":memory:");
  let run = cli.service("chat", { db });
  const { state } = run, installed = { claude: true };
  const f = await trialFixture(options.origin, options.reader ?? { lookup: async () => null }, undefined, undefined, options.clock, options.webhookOrigin, {
    ...(options.guest ? { guest: options.guest } : {}), ...(options.storage ? { storage: options.storage } : {}),
    claude(now) {
      if (!installed.claude) return null;
      run = cli.service("chat", { db, state, now });
      // The host confirms a kept sign-in as soon as it starts.
      const { account } = run, checking = account.view().state === "expired" ? run.act("refresh").catch(() => {}) : undefined;
      return { ...account, async command(input, guard) { await checking; return account.command(input, guard); } };
    },
  });
  const script = (next: ChatScript) => writeFileSync(join(state, "chat.json"), JSON.stringify(next));
  script({});
  const read = async (path: string) => (await f.request(path)).json();
  const { revision } = await read("codex-account");
  if (options.workspace !== false && !(await f.request("codex-account", { action: "enableWorkspace", revision })).ok) throw Error("workspace");
  const card = async () => read("claude-account");
  const press = async (action: string, extra: object = {}) => f.request("claude-account", { action, revision: (await card()).revision, ...extra });
  return Object.assign(f, {
    script, card, press, read,
    /** Set `claude` to false before a restart to start without Claude Code. */ installed,
    /** Every turn that reached the scripted model, oldest first. */
    turns: () => existsSync(join(state, "turns.jsonl")) ? readFileSync(join(state, "turns.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as ChatTurnRecord) : [],
    claude: () => run,
    async signIn() { await press("start"); return (await press("code", { code: "good#state" })).json(); },
    async enable() { await this.signIn(); return (await press("enableChat")).json(); },
    async send(text: string, requestId: string, choice: object | undefined, extra: object = {}, conversationId = "conversation") {
      return f.request(`conversations/${conversationId}/messages`, { contract: choice ? "s16-selected-chat/v1" : "s15-conversation/v1", ...(choice ? { choice } : {}),
        requestId, conversationId, text, continuation: null, ...extra });
    },
  });
}
export type ClaudeChat = Awaited<ReturnType<typeof claudeChat>>;
