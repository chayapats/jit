import { freshTopic } from "./analysis-context";
import type { ConversationEvidence, ConversationRequest } from "../../s15/conversation/types";

const methods = {
  incomplete: "VM file verification was incomplete. Check the current file before changing it again.",
  readback: "VM file verification used a read after writing.",
  screen: "The screen change was unconfirmed. Check the latest frame before considering another input.",
  page: "Public research used a numbered page read to check the source.",
  recovery: "Public research returned evidence after an unsuccessful read.",
};

/** Closed host-authored observations eligible for a working computer request. */
export function allowedComputerMethods(screen: boolean): readonly string[] {
  return screen ? [methods.screen] : [methods.readback, methods.incomplete];
}

/** Computer prompts accept no free-form memory, even from a previously successful task. */
export function computerMethods(packet: string | undefined, screen: boolean) {
  if (!packet) return [];
  const data = JSON.parse(packet);
  if (data?.authority !== "none" || !Array.isArray(data.claims)) return [];
  const allowed = allowedComputerMethods(screen);
  return allowed.filter(text => data.claims.some((c: Record<string, unknown>) =>
    c.authority === "none" && c.lifecycle === "active" && c.category === "working_knowledge" &&
    c.kind === "inference" && c.text === text));
}

const names = new Set(["jit_search", "jit_open", "jit_find_in_page", "jit_compare", "public_lookup", "file_read",
  "file_create", "read", "write", "edit", "bash", "python_table", "ls", "find", "grep", "computer_use", "python_plan", "computer_browser", "delegate"]);

/** Preserve both the goal and the end of a long answer inside the existing history budget. */
export function compactReference(text: string, limit: number): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= limit) return text;
  const side = Math.floor((limit - 32) / 2);
  return bytes.subarray(0, side).toString().replace(/�$/, "") + "\n[… omitted …]\n" +
    bytes.subarray(-side).toString().replace(/^�+/, "");
}

/** Same-room reference metadata. No tool arguments, private paths, prompts or new execution handles. */
export function taskReference(row: ConversationRequest, evidence: readonly ConversationEvidence[]): string {
  const methods = evidence.filter(e => names.has(e.tool)).slice(-8).map(e => [e.tool, e.isError ? "error" : "returned"]);
  const artifacts = row.artifacts?.slice(-3).map(file => ({id:file.id, sha256:file.sha256}));
  const partial = row.code === "partial_result";
  const source = row.publicTable?.source;
  return JSON.stringify({ authority:"none", methods, artifacts, checks:row.checks,
    ...(source ? {parameters:row.parameters, source:source.url, observed:source.retrieved,
      rows:row.publicTable!.count, digest:source.sha256} : {observed:evidence.at(-1)?.at}), status:partial ? "partial" : "published",
    next:partial ? "Check the outstanding result. Do not replay earlier changes." :
      "Recheck the current state before relying on previous observations. Prior decisions do not transfer." });
}

/** Closed observations from host receipts. Never promote model prose or tool output to a learned procedure. */
export function methodObservation(row: ConversationRequest, evidence: readonly ConversationEvidence[], partial: boolean) {
  if (!row.harnessStage || row.routine || row.delegation || row.group || row.githubTarget || row.computerContinuation ||
      row.actions.length || row.fileInputs?.length || row.skillUses?.length) return;
  const good = evidence.filter(e => !e.isError).map(e => e.tool);
  if (row.research?.workspace === "execute") {
    if (partial && good.includes("write")) return methods.incomplete;
    if (!partial && good.includes("write") && good.lastIndexOf("read") > good.lastIndexOf("write"))
      return methods.readback;
  }
  if (row.research?.desktop && partial && good.includes("computer_use"))
    return methods.screen;
  if (row.intent.kind !== "answer" || partial || row.authority?.resources.length) return;
  const last = good.at(-1);
  if (last === "jit_open" || last === "jit_find_in_page") return methods.page;
  if (last === "jit_search" && evidence.slice(0,-1).some(e => e.isError && e.tool.startsWith("jit_")))
    return methods.recovery;
}

/** An explicit reference may recover one numeric table from an admitted owner
 * message. No command text, tool output, result prose or execution handles.
 */
export function previousTable(message: string, previous: readonly string[]) {
  if (freshTopic(message) || !/(?:\b(?:previous|earlier|prior|same|last)\b|ก่อนหน้า|เดิม|เมื่อกี้)/iu.test(message) ||
      !/(?:\b(?:table|matrix|rows|tuples|data|dataset|prices|rates|bundles)\b|ตาราง|ข้อมูล|ตัวเลข|ราคา)/iu.test(message)) return;
  const tags = (s: string) => s.match(/\b[a-z]{1,5}\d{1,5}\b/giu)?.map(t => t.toLowerCase()) ?? [];
  const requested = tags(message);
  for (const source of previous) {
    if (requested.length && !requested.some(tag => tags(source).includes(tag))) continue;
    if (/(?:@|:\/\/|\b(?:token|passport|password|otp|pin|credential|secret|phone|account)\b|รหัส|บัญชี|เบอร์โทร)/iu.test(source)) continue;
    const groups = [...source.matchAll(/(?:\(\s*-?\d{1,8}(?:\.\d{1,6})?(?:\s*,\s*-?\d{1,8}(?:\.\d{1,6})?){1,15}\s*\)[ \t,;\n]*){2,}/gu)];
    if (groups.length !== 1) continue;
    const table = groups[0]![0];
    const rows = [...table.matchAll(/\(([^)]+)\)/g)].map(m => m[1]!.split(",").map(v => Number(v)));
    if (rows.length > 40 || rows.some(r => r.length !== rows[0]!.length)) continue;
    const header = /\(([a-z ,]{3,128})\)[^()]{0,40}$/iu.exec(source.slice(0,groups[0]!.index))?.[1]?.split(",").map(x=>x.trim());
    const columns = header?.length === rows[0]!.length && header.every(v=>/^(?:[A-Z]|unit cost|cost|revenue|margin|volume|price|weight|size|quantity|max count|max qty|limit|capacity|hours|deadline|value|stock|reserve)$/i.test(v)) ? header : undefined;
    const rates = [...source.matchAll(/\b(\d{1,6}(?:\.\d{1,4})?) for (?:rows? )?(\d{1,2})[-–](\d{1,2})\b/giu)]
      .map(m=>({ amount:Number(m[1]), firstRow:Number(m[2]), lastRow:Number(m[3]) }));
    if (rates.length > 12 || rates.some(r=>r.firstRow < 1 || r.lastRow < r.firstRow || r.lastRow > rows.length)) continue;
    const result = { authority:"none", rows, columns, rates,
      perUsedGroup: /\bone.time (?:freight|fee|charge|cost) per used (?:group|supplier|vendor)\b/iu.test(source) };
    if (Buffer.byteLength(JSON.stringify(result)) <= 2048) return result;
  }
}
