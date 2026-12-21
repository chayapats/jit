import { ownerInstructionText } from "../../s15/conversation/intent";
import type { ConversationRequest } from "../../s15/conversation/types";
import { canonical } from "../../s15/conversation/validation";
import { containsCredential } from "../../security/credentials";
import { csvBlock } from "./python-table";
import type { PublicTable, Table } from "./series";
import { cliOnly } from "./workspace";

/** A fresh topic closes the implicit reference window. No change to saved preferences or grants. */
export function freshTopic(message: string) {
  const text = ownerInstructionText(message);
  return /\b(?:new (?:topic|task|subject)|start (?:over|from scratch)|from scratch|ignore (?:all |the )?(?:earlier|previous|prior)|(?:do not|don['’]t|never|without|no) (?:reuse|reusing|history|context|(?:use|using|refer to|rely on|reference) (?:the )?(?:past|previous|prior|last|old|same|earlier|history|context)))\b|เปลี่ยนเรื่อง|เรื่องใหม่|เริ่มใหม่|เริ่มจากศูนย์|(?:อย่า|ไม่ต้อง|ห้าม|ไม่)(?:เอา|ใช้|อ้างอิง|นำ).{0,26}(?:เดิม|ก่อน|เก่า|ประวัติ)/iu.test(text);
}

/** The new message must independently request a calculation. Neither a
 * previous data source nor a correction supplies any permission to fetch. */
export function recalculate(message: string) {
  const text = ownerInstructionText(message);
  if (freshTopic(message) || !cliOnly(message) || !text || message.length > 800 || message.includes("\x60") ||
    /\b(?:fresh|refresh|today|current|latest|now|live|download|retrieve|search|update|new data|instead of|not|without|no|only after|unless|when|if|avoid|manual|example|explain|suggest|translate|file|shell|python|terminal|cli|vm|save|create|edit|send|delete|publish|approve|deploy)\b|don['’]t|:\/\/|วันนี้|ปัจจุบัน|ล่าสุด|โหลด|ค้น|ใหม่อีกครั้ง|ห้าม|อย่า(?!ง)|ไม่ต้อง|ถ้า|หาก|ตัวอย่าง|อธิบาย|ไฟล์|บันทึก|ส่งให้|ลบ/iu.test(text)) return false;
  const reference = /\b(?:same|previous|earlier|prior|last|original) (?:data(?:\s?set)?|table|rows|sample|snapshot|results?|run|ranking|series)\b|(?:ชุด|ข้อมูล|ตาราง|ตัวเลข|อันดับ|ผล|รอบ)(?:ข้อมูล)?(?:เดิม|ก่อน|ที่แล้ว)/iu.test(text);
  const change = /\b(?:switch|change|recalculate|compare|compute|calculate|rank|top|increase|extend|use .{1,32} instead|make it|redo)\b|เปลี่ยน|เพิ่ม|ลด|เทียบ|คำนวณ|จัดอันดับ|เอาเป็น|ขอเป็น/iu.test(text);
  const correction = /^(?:actually[, ]+|correction[, ]+|make it |เปลี่ยนเป็น|แก้เป็น|เอาเป็น|ขอเป็น)/iu.test(text) &&
    /\b(?:top|nearest|instead|rank|rows|places)\b|อันดับ|แทน|แถว/iu.test(text);
  return change && (reference || correction);
}

const goals = {
  nearest: /\b(?:closest|nearest|great.circle|distance)\b|ใกล้|ระยะทาง/iu,
  median: /\bmedian\b|มัธยฐาน/iu,
  mean: /\b(?:average|mean)\b|เฉลี่ย/iu,
  count: /\bcount\b|จำนวน|กี่ครั้ง/iu,
  sum: /\bsum\b|รวม/iu,
  rank: /\b(?:rank|top|bottom)\b|อันดับ/iu,
  exchange: /\b(?:exchange|thb|jpy|usd)\b|อัตราแลกเปลี่ยน/iu,
};
const places = [
  ["Bangkok", /bangkok|กรุงเทพ|กทม/iu], ["Chiang Mai", /chiang mai|เชียงใหม่/iu],
  ["Phuket", /phuket|ภูเก็ต/iu], ["Tokyo", /tokyo|โตเกียว/iu], ["London", /london|ลอนดอน/iu],
] as const;
const quantities: Record<string,number> = {five:5, ten:10, three:3, ห้า:5, สิบ:10, สาม:3};

/** Closed, descriptive owner parameters only. No commands, paths, arbitrary
 * fields, screen contents, program output or free-form summary can enter. */
export function analysisParameters(message: string, prior?: ParametersState): ParametersState {
  const text = ownerInstructionText(message);
  const goal = Object.entries(goals).filter(([,pattern]) => pattern.test(text)).map(([key])=>key);
  const location = places.find(([,pattern]) => pattern.test(text))?.[0];
  const point = /\(\s*(-?\d{1,2}(?:\.\d{1,6})?)\s*,\s*(-?\d{1,3}(?:\.\d{1,6})?)\s*\)/u.exec(text);
  const center = point && Math.abs(Number(point[1]))<=90 && Math.abs(Number(point[2]))<=180 ?
    [Number(point[1]),Number(point[2])] : undefined;
  const size = /\b(?:top|nearest|closest|bottom|latest|which|find|the)\s+(\d{1,2}|five|ten|three)\b/iu.exec(text)?.[1] ??
    /(\d{1,2}|five|ten|three|ห้า|สิบ|สาม)\s*(?:nearest|closest|earthquakes|อันดับ|รายการ)/iu.exec(text)?.[1];
  const radius = /\b(?:radius|radius of)\s+(\d{4}(?:\.\d{1,6})?)\s*km\b/iu.exec(text);
  const limit = size ? quantities[size.toLowerCase()] ?? Number(size) : prior?.limit;
  const place = location ?? (center ? undefined : prior?.location);
  const position = center ?? (location ? undefined : prior?.center);
  const radiusKm = radius ? Number(radius[1]) : prior?.radiusKm;
  return {
    goal: [...new Set([...(prior?.goal ?? []), ...goal])],
    ...(place ? {location:place} : {}),
    ...(position ? {center:position} : {}),
    ...(radiusKm ? {radiusKm} : {}),
    ...(limit ? {limit} : {}),
    tieById: /\b(?:tie|ties).{0,12}\bid\b/iu.test(text) || !!prior?.tieById,
  };
}

export type ParametersState = {goal: string[]; location?: string; center?: number[]; radiusKm?: number; limit?: number; tieById: boolean};
export type AnalysisContext = {table: PublicTable | Table; parameters: ParametersState; observed: number};

/** Call only for the immediate, published predecessor included in live MEM.
 * Even a matching resource name requires exactly the same revision. */
export function previousAnalysis(current: ConversationRequest, row: ConversationRequest, now: number): AnalysisContext | undefined {
  if (!current.authority || !row.authority || !row.memory || !row.result || row.code || row.state !== "completed" ||
      row.receipt.conversationId !== current.receipt.conversationId || row.owner.id !== current.owner.id ||
      row.owner.generation !== current.owner.generation || row.authority.policyRevision !== current.authority.policyRevision ||
      row.authority.purposeId !== current.authority.purposeId || canonical(row.authority.resources) !== canonical(current.authority.resources) ||
      row.research?.workspace !== "execute" || row.group || row.routine || row.delegation || row.computerContinuation ||
      row.actions.length || row.fileInputs || row.githubTarget || row.skillUses?.length || row.clarifications ||
      !row.checks?.includes("command_exit")) return;
  const table = row.publicTable ?? csvBlock(row.command.text);
  if (!table || containsCredential(table.text)) return;
  // Rebind only numeric, date and short identifier columns from an inline
  // table. No arbitrary owner strings, labels or prose reach a later guest.
  if (!row.publicTable && (!table.columns.every(key => /^(?:id|sku|day|date|time|value|qty|quantity|amount|price|cost|weight|score|lat|lon|latitude|longitude|mag|depth|usd|thb|jpy|[a-z])$/i.test(key)) ||
      !table.text.split("\n").slice(1).every(line => line.split(",").every(cell =>
        /^(?:-?\d{1,8}(?:\.\d{1,8})?|\d{4}-\d\d-\d\d|[a-z]{1,4}\d{0,5})$/i.test(cell))))) return;
  const observed = row.publicTable?.source.retrieved ?? row.receipt.receivedAt;
  if (now < observed || now - observed > 86400000) return;
  const text = ownerInstructionText(current.command.text);
  if (/\b(?:ecb|usd|thb|jpy)\b|ค่าเงิน/iu.test(text) && row.publicTable?.source.kind === "earthquakes" ||
      /\busgs\b|earthquake|แผ่นดินไหว/iu.test(text) && row.publicTable?.source.kind === "exchange") return;
  return {table, parameters:row.parameters ?? analysisParameters(row.command.text), observed};
}
