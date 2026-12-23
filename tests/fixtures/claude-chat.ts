import { Database } from "bun:sqlite";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HostClock } from "schway/host";
import type { PublicReader } from "../../src/s16/assistant/web";
import type { SourceNetworkPorts } from "../../src/s16/connections/net";
import { effortName, modelName } from "../../src/s16/client/chat-models";
import type { scriptedClaude } from "./claude-account";
import type { ChatScript, ChatTurnRecord } from "./claude-cli";
import { trialFixture } from "./h16-owner-trial";
import type { scriptedGuest } from "./scripted-guest";

export const opus = { model: "claude-opus-5-5", effort: "high" }, sonnet = { model: "claude-sonnet-5-5", effort: "medium" };
export const sol = { model: "gpt-6.2-sol", effort: "medium" };

/** The assistant with a connected Codex workspace and a scripted Claude Code beside it. Both use the test clock. */
export async function claudeChat(cli: ReturnType<typeof scriptedClaude>, options: { origin?: string; clock?: HostClock; reader?: PublicReader; webhookOrigin?: string; workspace?: boolean; network?: SourceNetworkPorts; storage?: { root: string; create: boolean }; guest?: ReturnType<typeof scriptedGuest> } = {}) {
  const db = new Database(":memory:");
  let run = cli.service("chat", { db });
  const { state } = run, installed = { claude: true };
  const f = await trialFixture(options.origin, options.reader ?? { lookup: async () => null }, undefined, undefined, options.clock, options.webhookOrigin, {
    ...(options.guest ? { guest: options.guest } : {}), ...(options.storage ? { storage: options.storage } : {}), ...(options.network ? { network: options.network } : {}),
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
  /** Review one Bot profile and accept it, as the owner does on the Bots page. */
  const profile = async (name: string, choice: { model: string; effort: string }, edit: object = {}) => {
    const { selection } = (await read("bots")).selections.find((item: { label: string }) => item.label === `${modelName(choice.model)} · ${effortName(choice.effort)}`);
    const draft = { contract: "s16-bot-draft/v1", name, responsibility: "Review drafts", selection, excluded: [], assignments: true };
    const proposal = await (await f.request("bots/proposals", { ...edit, draft })).json();
    const { bot } = await (await f.request("bots/commands", { contract: "s16-bot-command/v1", requestId: "accept_" + proposal.id, kind: "bot.accept", proposalId: proposal.id, proposalHash: proposal.proposalHash })).json();
    return bot as { id: string; name: string; revision: number };
  };
  return Object.assign(f, {
    bot: (name: string, choice: { model: string; effort: string }) => profile(name, choice),
    async moveBot(botId: string, choice: { model: string; effort: string }) {
      const { bot } = await read("bots/" + botId);
      return profile(bot.name, choice, { botId, expectedRevision: bot.revision });
    },
    /** The first member leads. */
    async group(name: string, members: string[]): Promise<{ id: string }> {
      const change = { id: null, revision: 0, name, members, lead: members[0], archived: false, share: null };
      const { hash } = await (await f.request("groups/preview", change)).json();
      return (await f.request("groups/confirm", { change, hash, requestId: name.replaceAll(" ", "_") })).json();
    },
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
