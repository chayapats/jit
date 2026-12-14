import { ownerInstructionText } from "../../s15/conversation/intent";
import { AppError } from "../../errors";
import { canonical, content, digest, exact, identity, integer } from "../../s15/conversation/validation";
import type { BotDirectory } from "./service";
import type { ConversationRequest } from "../../s15/conversation/types";

/** Each join opens a new interval. A leave permanently closes that interval and its grants. */
export interface GroupInterval { botId: string; joined: number; left: number | null; shares: string[] }
/** Protected group identity and ordered membership receipts, independent of immutable direct bindings. */
export interface BotGroup {
  contract: "s16-group/v1"; id: string; name: string; revision: number; generation: number;
  updatedAt?: number; archived: boolean; lead: string; intervals: GroupInterval[];
}
/** The exact owner change, including individually selected older messages. */
export interface GroupChange {
  id: string | null; revision: number; name: string; lead: string; members: string[]; archived: boolean;
  share: { botId: string; requestIds: string[] } | null;
}
type Entry = { id: string; position: number; text: string; answer: string | null; dependencies: string[]; files: { id: string; name: string; sha256: string }[] };
/** Only material still publishable by CHAT is eligible for preview. */
export interface GroupTranscript<Owner> {
  fileResource: string;
  original(groupId: string, fileId: string): { id: string; position: number } | null;
  position(): number;
  entries(owner: Owner, id: string): Entry[];
  stop(owner: Owner, id: string): void;
}
/** Preview is inert. Any changed roster, material, or policy invalidates the confirmation. */
export interface GroupPreview { change: GroupChange; material: Entry[]; hash: string }
const refuse = (): never => { throw new AppError("outside_scope", 409); };

/** One protected directory per installation. The owner page can read the transcript. Bots receive filtered context only. */
export class GroupDirectory<Owner> {
  constructor(readonly bots: BotDirectory<Owner>, readonly transcript: GroupTranscript<Owner>) {
    if (bots.store.db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version === 2) {
      bots.store.db.query("SELECT id, record_json FROM bot_groups LIMIT 0").all();
      bots.store.db.query("SELECT id, hash, result FROM group_receipts LIMIT 0").all();
      return;
    }
    bots.store.db.exec(`CREATE TABLE IF NOT EXISTS bot_groups(id TEXT PRIMARY KEY, record_json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS group_receipts(id TEXT PRIMARY KEY, hash TEXT NOT NULL, result TEXT NOT NULL);`);
  }
  get(id: string): BotGroup | null {
    const row = this.bots.store.db.query<{ record_json: string }, [string]>("SELECT record_json FROM bot_groups WHERE id=?").get(id);
    return row ? JSON.parse(row.record_json) : null;
  }
  private policy(owner: Owner) {
    return this.bots.options.policy.owner.current(owner as never) ?? refuse();
  }
  list(owner: Owner): BotGroup[] {
    const generation = this.policy(owner).ownerGeneration;
    return this.bots.store.db.query<{ record_json: string }, [number]>("SELECT record_json FROM bot_groups WHERE json_extract(record_json,'$.generation')=? ORDER BY rowid DESC LIMIT 32").all(generation).map(row => JSON.parse(row.record_json));
  }
  entries(owner: Owner, id: string) {
    if (this.get(id)?.generation !== this.policy(owner).ownerGeneration) refuse();
    return this.transcript.entries(owner, id);
  }
  preview(owner: Owner, raw: unknown): GroupPreview {
    exact(raw, ["id", "revision", "name", "lead", "members", "archived", "share"]);
    const change = structuredClone(raw) as unknown as GroupChange;
    const { id, revision, name, lead, members, archived, share } = change;
    if (id !== null) identity(id);
    identity(lead); integer(revision, 0); content(name, 200);
    if (!name.trim() || typeof archived !== "boolean" || !Array.isArray(members) || !members.includes(lead) ||
        members.length > 12 || new Set(members).size !== members.length) refuse();
    const policy = this.policy(owner), group = id ? this.get(id) : null;
    if (id ? !group || group.archived || group.generation !== policy.ownerGeneration || revision !== group.revision
      : revision !== 0 || archived || this.list(owner).length >= 32) refuse();
    const roster = members.map(botId => {
      identity(botId);
      const record = this.bots.profile(botId);
      if (!record || !archived && (record.state !== "active" || !policy.bots.some(b => b.id === botId))) return refuse();
      return [botId, record.revision];
    });
    let material: Entry[] = [];
    if (share !== null) {
      exact(share, ["botId", "requestIds"]);
      if (!id || archived || !members.includes(share.botId) || !Array.isArray(share.requestIds) ||
          !share.requestIds.length || share.requestIds.length > 8 || new Set(share.requestIds).size !== share.requestIds.length) return refuse();
      const entries = this.entries(owner, id);
      material = share.requestIds.map(key => entries.find(row => row.id === key) ?? refuse());
    }
    const hash = digest(canonical({ change, material, roster, policy: policy.revision, generation: policy.ownerGeneration }));
    return { change, material, hash };
  }
  confirm(owner: Owner, raw: unknown): BotGroup {
    exact(raw, ["change", "hash", "requestId"]);
    const { change, hash, requestId } = raw as unknown as { change: GroupChange; hash: string; requestId: string };
    identity(requestId);
    const policy = this.policy(owner), store = this.bots.store;
    const key = digest(canonical({ change, hash, generation: policy.ownerGeneration }));
    return store.transaction(() => {
      const prior = store.db.query<{ hash: string; result: string }, [string]>("SELECT hash,result FROM group_receipts WHERE id=?").get(requestId);
      if (prior) return prior.hash === key ? JSON.parse(prior.result) as BotGroup : refuse();
      if (this.preview(owner, change).hash !== hash) throw new AppError("stale_proposal", 409);
      const id = change.id ?? "grp_" + crypto.randomUUID().replaceAll("-", "");
      if (!change.id && (this.bots.options.conversations.started(id) || this.get(id))) return refuse();
      const position = this.transcript.position(), intervals = this.get(id)?.intervals ?? [];
      for (const item of intervals) if (item.left === null && (change.archived || !change.members.includes(item.botId))) item.left = position;
      if (!change.archived) for (const botId of change.members) {
        let interval = intervals.find(i => i.botId === botId && i.left === null);
        if (!interval) { interval = { botId, joined: position, left: null, shares: [] }; intervals.push(interval); }
        if (change.share?.botId === botId) interval.shares = [...new Set([...interval.shares, ...change.share.requestIds])];
        if (interval.shares.length > 128 || intervals.length > 512) return refuse();
      }
      const result: BotGroup = { contract: "s16-group/v1", id, revision: change.revision + 1, name: change.name,
        updatedAt: this.bots.options.now(), generation: policy.ownerGeneration, lead: change.lead, archived: change.archived, intervals };
      store.capacity();
      store.db.exec("PRAGMA user_version=2");
      if (change.id) this.transcript.stop(owner, id);
      store.db.query("INSERT OR REPLACE INTO bot_groups VALUES (?,?)").run(id, canonical(result));
      store.db.query("INSERT INTO group_receipts VALUES (?,?,?)").run(requestId, key, canonical(result));
      return result;
    });
  }
  /** Only a leading address on the authenticated owner message selects a responder. */
  responder(group: BotGroup, text: string): string | null {
    const instruction = ownerInstructionText(text);
    if (!text.trimStart().startsWith("@") || !instruction.startsWith("@")) return group.lead;
    const match = /^@([\p{L}\p{M}\p{N}_-]+)(?=$|[\s,:])/u.exec(instruction);
    if (!match || /(?:^|\s)@/u.test(instruction.slice(match[0].length))) return null;
    const ids = group.intervals.filter(item => item.left === null).map(item => item.botId);
    const target = match[1]!;
    if (ids.includes(target)) return target;
    const names = ids.filter(id => this.bots.profile(id)?.name.toLowerCase() === target.toLowerCase());
    return names.length === 1 ? names[0]! : null;
  }
  /** A child cannot inherit an assignment based on turns outside its own current interval. */
  permits(owner: Owner, parent: ConversationRequest, botId: string) {
    const group = this.get(parent.receipt.conversationId);
    if (!group || group.archived || group.revision !== parent.group?.revision || parent.group.botId !== group.lead) return false;
    const interval = group.intervals.find(item => item.left === null && item.botId === botId);
    if (!interval || !this.bots.profile(botId)?.assignments) return false;
    const visible = new Set(this.entries(owner, group.id).filter(row => row.position > interval.joined || interval.shares.includes(row.id)).map(row => row.id));
    return parent.group.dependencies.every(id => visible.has(id));
  }
  member(group: BotGroup, botId: string) {
    if (group.archived || this.bots.profile(group.lead)?.state !== "active" || this.bots.profile(botId)?.state !== "active") return refuse();
    return group.intervals.find(i => i.botId === botId && i.left === null) ?? refuse();
  }
  /** Never carry an answer across a join if it depends on hidden history. */
  context(owner: Owner, id: string, botId: string) {
    const group = this.get(id) ?? refuse(), interval = this.member(group, botId);
    const entries = this.entries(owner, id);
    const profile = this.bots.profile(botId)!;
    const allowed = entries.filter(entry => (entry.position > interval.joined || interval.shares.includes(entry.id)) &&
      (!entry.files.length || !profile.excluded.includes(this.transcript.fileResource)));
    const visible = new Set(allowed.map(entry => entry.id));
    const messages: { role: "owner" | "assistant"; text: string }[] = [], dependencies = new Set<string>();
    for (const entry of allowed.slice(-8).reverse()) {
      const next: typeof messages = [{ role: "owner", text: entry.text }];
      const answer = entry.answer && !entry.files.length && entry.dependencies.every(key => visible.has(key));
      if (answer) next.push({ role: "assistant", text: entry.answer! });
      if (entry.files.length) continue; // File bytes require a fresh guarded FILES read, never a history string.
      if (Buffer.byteLength(JSON.stringify([...next, ...messages])) > 4096) continue;
      messages.unshift(...next); dependencies.add(entry.id);
      if (answer) for (const key of entry.dependencies) dependencies.add(key);
    }
    return { messages, dependencies: [...dependencies] };
  }
  /** Historical file handles are usable only inside the same current membership interval or an explicit grant. */
  checkFiles(owner: Owner, group: BotGroup, botId: string, ids: string[]) {
    const interval = this.member(group, botId);
    if (this.policy(owner).ownerGeneration !== group.generation) refuse();
    for (const id of ids) {
      const original = this.transcript.original(group.id, id);
      if (original && original.position <= interval.joined && !interval.shares.includes(original.id)) refuse();
    }
  }
  guard(request: ConversationRequest) {
    const pin = request.group;
    if (!pin) return;
    const group = this.get(request.receipt.conversationId) ?? refuse();
    if (group.revision !== pin.revision || group.generation !== request.owner.generation) refuse();
    this.member(group, pin.botId);
  }
}
