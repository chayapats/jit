import { JitClientError, type JitClient } from "./client";
import { copy, type Copy } from "./copy";
import type { SkillCommand, SkillRecord } from "../skills/types";

export type Method = "brief" | "trend";
export const instruction = (method: Method, t: Copy) => t(method === "brief" ? "s16.report.brief" : "s16.report.trend");

/** The generator takes no user content. Rebuilding the previous choice reproduces the same package pin. */
export function reportPackage(method: Method, name: string) {
  const markdown = ["---", "name: " + name, "description: Summarize a selected report with source references.", "---",
    instruction(method, copy("en")), ""].join("\n");
  return { kind: "folder" as const, label: "Jit report method", files: [{ path: "SKILL.md", base64: btoa(markdown) }] };
}

export interface Saved { record: SkillRecord; name: string; method: Method }
export interface Review extends Saved { pin: string; hash: string; recipients: string[] }

export async function inspect(client: JitClient, id: string, botId: string, candidate: boolean, signal: AbortSignal): Promise<Saved> {
  const detail = await client.skill(id, signal), record = detail.record, pkg = candidate ? detail.candidate : detail.active;
  const scope = record.review?.availability;
  if (!pkg || !/^jit-report-[a-f0-9]{12}$/.test(pkg.name) || pkg.origin.kind !== "upload" || pkg.origin.label !== "Jit report method" ||
      pkg.files.length !== 1 || pkg.files[0]?.path !== "SKILL.md" || pkg.scripts.length || pkg.dependencies.length ||
      pkg.pin !== (candidate ? record.candidatePin : record.activePin) ||
      !candidate && (record.state !== "active" || record.review?.pin !== pkg.pin || record.review.executable || scope?.kind !== "bots" || scope.botIds.length !== 1 || scope.botIds[0] !== botId))
    throw new Error("unavailable");
  const file = await client.skillFile(id, pkg.pin, "SKILL.md", signal);
  const method = (["brief", "trend"] as const).find(key => reportPackage(key, pkg.name).files[0]!.base64 === file.base64);
  if (!method) throw new Error("unavailable");
  return { record, name: pkg.name, method };
}

export async function findMethod(client: JitClient, botId: string, signal: AbortSignal) {
  const list = await client.skills(signal);
  return list.items.find(({ record, name }) => {
    const scope = record.review?.availability;
    return record.state !== "revoked" && /^jit-report-[a-f0-9]{12}$/.test(name) &&
      record.importSource?.kind === "folder" && record.importSource.label === "Jit report method" &&
      (!scope || scope.kind === "bots" && scope.botIds.length === 1 && scope.botIds[0] === botId);
  });
}

// A reviewed format never authorizes a different audience. Re-read the revision
// after the async file and recipient reads so a concurrent withdrawal wins.
export async function changedAudience(client: JitClient, active: Saved, signal: AbortSignal): Promise<Review | null> {
  const { id, activePin, revision, review } = active.record;
  if (!activePin || !review || active.record.candidatePin) throw new Error("stale");
  const sharing = await client.skillRecipients(id, activePin, {}, signal);
  const { record } = await client.skill(id, signal);
  if (signal.aborted || record.revision !== revision || record.state !== "active" ||
      record.activePin !== activePin || record.candidatePin) throw new Error("stale");
  return sharing.hash === review.recipientsHash ? null :
    { ...active, pin: activePin, hash: sharing.hash, recipients: sharing.recipients.map(r => r.id) };
}

/** Use only a verified built-in format for an uncaptioned file. Never put imported text into the owner's message. */
export async function reportDefault(client: JitClient, botId: string, t: Copy, signal = AbortSignal.timeout(3000)): Promise<string | null> {
  try {
    const item = await findMethod(client, botId, signal);
    if (!item?.record.activePin || item.record.candidatePin) return null;
    const active = await inspect(client, item.record.id, botId, false, signal);
    if (active.record.revision !== item.record.revision || await changedAudience(client, active, signal)) return null;
    return instruction(active.method, t);
  } catch (error) {
    if (error instanceof JitClientError && [401, 403].includes(error.status ?? 0)) throw error;
    return null;
  }
}

// Losing a response can leave a committed edit. Check that exact receipt
// once in the same session. Never replay a write or resume an import here.
export async function submit(client: JitClient, command: SkillCommand, signal: AbortSignal) {
  const session = client.authenticationRevision;
  try { return await client.skillCommand(command, signal); }
  catch (error) {
    if (signal.aborted || session !== client.authenticationRevision ||
        !(error instanceof JitClientError) || error.outcome !== "unknown" ||
        error.requestId !== command.requestId || error.code !== "connection_lost") throw error;
    const status = await client.skillCommandStatus(command.requestId, signal);
    if (signal.aborted || session !== client.authenticationRevision || status.state !== "complete" ||
        "skillId" in command && status.receipt.skillId !== command.skillId) throw error;
    return status.receipt;
  }
}

