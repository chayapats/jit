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
  return /\b(?:new (?:topic|task|subject)|start (?:over|from scratch)|from scratch|ignore (?:all |the )?(?:earlier|previous|prior)|(?:do not|don['’]t|never|without|no) (?:reuse|reusing|history|context|(?:use|using|refer to|rely on|reference) (?:the )?(?:past|previous|prior|last|old|same|earlier|history|context)))\b|\u0e40\u0e1b\u0e25\u0e35\u0e48\u0e22\u0e19\u0e40\u0e23\u0e37\u0e48\u0e2d\u0e07|\u0e40\u0e23\u0e37\u0e48\u0e2d\u0e07\u0e43\u0e2b\u0e21\u0e48|\u0e40\u0e23\u0e34\u0e48\u0e21\u0e43\u0e2b\u0e21\u0e48|\u0e40\u0e23\u0e34\u0e48\u0e21\u0e08\u0e32\u0e01\u0e28\u0e39\u0e19\u0e22\u0e4c|(?:\u0e2d\u0e22\u0e48\u0e32|\u0e44\u0e21\u0e48\u0e15\u0e49\u0e2d\u0e07|\u0e2b\u0e49\u0e32\u0e21|\u0e44\u0e21\u0e48)(?:\u0e40\u0e2d\u0e32|\u0e43\u0e0a\u0e49|\u0e2d\u0e49\u0e32\u0e07\u0e2d\u0e34\u0e07|\u0e19\u0e33).{0,26}(?:\u0e40\u0e14\u0e34\u0e21|\u0e01\u0e48\u0e2d\u0e19|\u0e40\u0e01\u0e48\u0e32|\u0e1b\u0e23\u0e30\u0e27\u0e31\u0e15\u0e34)/iu.test(text);
}

/** The new message must independently request a calculation. Neither a
 * previous data source nor a correction supplies any permission to fetch. */
export function recalculate(message: string) {
  const text = ownerInstructionText(message);
  // A relative window inside a named snapshot is distinct from a request
  // for fresh data. Keep all other freshness and execution vetoes intact.
  const within = /^(?:please )?(?:using|from|in|on) (?:that |the )?(?:same|previous|original) (?:dataset|data set|snapshot|table|series)\b/iu.test(text)
    ? text.replace(/\blatest (?=(?:two|three|five|ten|[1-9]\d?) (?:publications|rows|entries|observations|records)\b)/iu, "")
    : text;
  if (freshTopic(message) || !cliOnly(message) || !text || message.length > 800 || message.includes("\x60") ||
    /\b(?:fresh|refresh|today|current|latest|now|live|download|retrieve|search|update|new data|instead of|not|without|no|only after|unless|when|if|avoid|manual|example|explain|suggest|translate|file|shell|python|terminal|cli|vm|save|create|edit|send|delete|publish|approve|deploy)\b|don['’]t|:\/\/|\u0e27\u0e31\u0e19\u0e19\u0e35\u0e49|\u0e1b\u0e31\u0e08\u0e08\u0e38\u0e1a\u0e31\u0e19|\u0e25\u0e48\u0e32\u0e2a\u0e38\u0e14|\u0e42\u0e2b\u0e25\u0e14|\u0e04\u0e49\u0e19|\u0e43\u0e2b\u0e21\u0e48\u0e2d\u0e35\u0e01\u0e04\u0e23\u0e31\u0e49\u0e07|\u0e2b\u0e49\u0e32\u0e21|\u0e2d\u0e22\u0e48\u0e32(?!\u0e07)|\u0e44\u0e21\u0e48\u0e15\u0e49\u0e2d\u0e07|\u0e16\u0e49\u0e32|\u0e2b\u0e32\u0e01|\u0e15\u0e31\u0e27\u0e2d\u0e22\u0e48\u0e32\u0e07|\u0e2d\u0e18\u0e34\u0e1a\u0e32\u0e22|\u0e44\u0e1f\u0e25\u0e4c|\u0e1a\u0e31\u0e19\u0e17\u0e36\u0e01|\u0e2a\u0e48\u0e07\u0e43\u0e2b\u0e49|\u0e25\u0e1a/iu.test(within)) return false;
  const reference = /\b(?:same|previous|earlier|prior|last|original) (?:data(?:\s?set)?|table|rows|sample|snapshot|results?|run|ranking|series)\b|(?:\u0e0a\u0e38\u0e14|\u0e02\u0e49\u0e2d\u0e21\u0e39\u0e25|\u0e15\u0e32\u0e23\u0e32\u0e07|\u0e15\u0e31\u0e27\u0e40\u0e25\u0e02|\u0e2d\u0e31\u0e19\u0e14\u0e31\u0e1a|\u0e1c\u0e25|\u0e23\u0e2d\u0e1a)(?:\u0e02\u0e49\u0e2d\u0e21\u0e39\u0e25)?(?:\u0e40\u0e14\u0e34\u0e21|\u0e01\u0e48\u0e2d\u0e19|\u0e17\u0e35\u0e48\u0e41\u0e25\u0e49\u0e27)/iu.test(text);
  const change = /\b(?:switch|change|recalculate|compare|compute|calculate|rank|top|increase|extend|use .{1,32} instead|make it|redo)\b|\u0e40\u0e1b\u0e25\u0e35\u0e48\u0e22\u0e19|\u0e40\u0e1e\u0e34\u0e48\u0e21|\u0e25\u0e14|\u0e40\u0e17\u0e35\u0e22\u0e1a|\u0e04\u0e33\u0e19\u0e27\u0e13|\u0e08\u0e31\u0e14\u0e2d\u0e31\u0e19\u0e14\u0e31\u0e1a|\u0e40\u0e2d\u0e32\u0e40\u0e1b\u0e47\u0e19|\u0e02\u0e2d\u0e40\u0e1b\u0e47\u0e19/iu.test(text);
  const correction = /^(?:actually[, ]+|correction[, ]+|make it |\u0e40\u0e1b\u0e25\u0e35\u0e48\u0e22\u0e19\u0e40\u0e1b\u0e47\u0e19|\u0e41\u0e01\u0e49\u0e40\u0e1b\u0e47\u0e19|\u0e40\u0e2d\u0e32\u0e40\u0e1b\u0e47\u0e19|\u0e02\u0e2d\u0e40\u0e1b\u0e47\u0e19)/iu.test(text) &&
    /\b(?:top|nearest|instead|rank|rows|places)\b|\u0e2d\u0e31\u0e19\u0e14\u0e31\u0e1a|\u0e41\u0e17\u0e19|\u0e41\u0e16\u0e27/iu.test(text);
  return change && (reference || correction);
}

/** The owner names an earlier dataset as the input itself. A provider or period in the same message then
 * only describes it. A comparison with earlier results is not enough, because it can also need new data. */
export function namesSnapshot(message: string) {
  return recalculate(message) &&
    /\bsame (?:data(?:\s?set)?|table|rows|sample|snapshot|series)\b|\b(?:using|use|reuse|from|in|on) (?:that |the |this )?(?:previous|earlier|prior|last|original) (?:data\s?set|table|sample|snapshot)\b|(?:ชุด|ข้อมูล|ตาราง)(?:ข้อมูล)?เดิม/iu
      .test(ownerInstructionText(message));
}

const goals = {
  nearest: /\b(?:closest|nearest|great.circle|distance)\b|\u0e43\u0e01\u0e25\u0e49|\u0e23\u0e30\u0e22\u0e30\u0e17\u0e32\u0e07/iu,
  median: /\bmedian\b|\u0e21\u0e31\u0e18\u0e22\u0e10\u0e32\u0e19/iu,
  mean: /\b(?:average|mean)\b|\u0e40\u0e09\u0e25\u0e35\u0e48\u0e22/iu,
  count: /\bcount\b|\u0e08\u0e33\u0e19\u0e27\u0e19|\u0e01\u0e35\u0e48\u0e04\u0e23\u0e31\u0e49\u0e07/iu,
  sum: /\bsum\b|\u0e23\u0e27\u0e21/iu,
  rank: /\b(?:rank|top|bottom)\b|\u0e2d\u0e31\u0e19\u0e14\u0e31\u0e1a/iu,
  exchange: /\b(?:exchange|thb|jpy|usd)\b|\u0e2d\u0e31\u0e15\u0e23\u0e32\u0e41\u0e25\u0e01\u0e40\u0e1b\u0e25\u0e35\u0e48\u0e22\u0e19/iu,
};
const places = [
  ["Bangkok", /bangkok|\u0e01\u0e23\u0e38\u0e07\u0e40\u0e17\u0e1e|\u0e01\u0e17\u0e21/iu], ["Chiang Mai", /chiang mai|\u0e40\u0e0a\u0e35\u0e22\u0e07\u0e43\u0e2b\u0e21\u0e48/iu],
  ["Phuket", /phuket|\u0e20\u0e39\u0e40\u0e01\u0e47\u0e15/iu], ["Tokyo", /tokyo|\u0e42\u0e15\u0e40\u0e01\u0e35\u0e22\u0e27/iu], ["London", /london|\u0e25\u0e2d\u0e19\u0e14\u0e2d\u0e19/iu],
] as const;
const quantities: Record<string,number> = {five:5, ten:10, three:3, "\u0e2b\u0e49\u0e32":5, "\u0e2a\u0e34\u0e1a":10, "\u0e2a\u0e32\u0e21":3};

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
    /(\d{1,2}|five|ten|three|\u0e2b\u0e49\u0e32|\u0e2a\u0e34\u0e1a|\u0e2a\u0e32\u0e21)\s*(?:nearest|closest|earthquakes|\u0e2d\u0e31\u0e19\u0e14\u0e31\u0e1a|\u0e23\u0e32\u0e22\u0e01\u0e32\u0e23)/iu.exec(text)?.[1];
  const radius = /(?:\bradius(?: of)?|\u0e23\u0e31\u0e28\u0e21\u0e35)\s*(\d{4}(?:\.\d{1,6})?)\s*(?:km\b|\u0e01\u0e21)/iu.exec(text);
  const ranked = goal.includes("nearest") || goal.includes("rank")
    ? /(?:^|\s)([1-9]\d?)\s*\u0e40\u0e2b\u0e15\u0e38\u0e01\u0e32\u0e23\u0e13\u0e4c/iu.exec(text)?.[1] : undefined;
  const limit = size ? quantities[size.toLowerCase()] ?? Number(size) : ranked ? Number(ranked) : prior?.limit;
  const precision = /(?:\b(?:to |round(?:ed)? to )?([0-6]|one|two|three|four) decimal(?: places?)?\b|\u0e17\u0e28\u0e19\u0e34\u0e22\u0e21\s*([0-6]|\u0e2b\u0e19\u0e36\u0e48\u0e07|\u0e2a\u0e2d\u0e07|\u0e2a\u0e32\u0e21|\u0e2a\u0e35\u0e48)\s*\u0e15\u0e33\u0e41\u0e2b\u0e19\u0e48\u0e07)/iu.exec(text);
  const digits = (precision?.[1] ?? precision?.[2])?.toLowerCase();
  const rounding = /(?:\u0e1b\u0e31\u0e14|\u0e17\u0e28\u0e19\u0e34\u0e22\u0e21)\s*([0-6])\s*\u0e15\u0e33\u0e41\u0e2b\u0e19\u0e48\u0e07/iu.exec(text);
  const decimalPlaces = rounding ? Number(rounding[1]) : digits ? (new Map([["one",1],["two",2],["three",3],["four",4],
    ["\u0e2b\u0e19\u0e36\u0e48\u0e07",1],["\u0e2a\u0e2d\u0e07",2],["\u0e2a\u0e32\u0e21",3],["\u0e2a\u0e35\u0e48",4]])).get(digits) ?? Number(digits) : prior?.decimalPlaces;
  const place = location ?? (center ? undefined : prior?.location);
  const position = center ?? (location ? undefined : prior?.center);
  const radiusKm = radius ? Number(radius[1]) : prior?.radiusKm;
  return {
    goal: [...new Set([...(prior?.goal ?? []), ...goal])],
    ...(place ? {location:place} : {}),
    ...(position ? {center:position} : {}),
    ...(radiusKm ? {radiusKm} : {}),
    ...(limit ? {limit} : {}),
    ...(decimalPlaces !== undefined ? {decimalPlaces} : {}),
    tieById: /\b(?:tie|ties).{0,12}\bid\b/iu.test(text) || !!prior?.tieById,
  };
}

export type ParametersState = {goal: string[]; location?: string; center?: number[]; radiusKm?: number; limit?: number; decimalPlaces?: number; tieById: boolean};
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
  // Categorical keys are closed, single identifiers. Pass cells as guest
  // data only. Never carry arbitrary headings, free text or tool output.
  if (!row.publicTable) {
    const category = /^(?:branch|region|category|product|item|campaign|team)$/i;
    const scalar = /^(?:id|sku|day|date|time|value|qty|quantity|amount|sales|revenue|price|cost|weight|score|lat|lon|latitude|longitude|mag|depth|usd|thb|jpy|[a-z])$/i;
    if (!table.columns.every(key => scalar.test(key) || category.test(key)) ||
        !table.text.split("\n").slice(1).every(line => line.split(",").every((cell,index) =>
          /^(?:-?\d{1,8}(?:\.\d{1,8})?|\d{4}-\d\d-\d\d|[a-z]{1,4}\d{0,5})$/i.test(cell) ||
          category.test(table.columns[index]!) && /^[a-z]{1,16}\d{0,4}$/i.test(cell)))) return;
  }
  const observed = row.publicTable?.source.retrieved ?? row.receipt.receivedAt;
  if (now < observed || now - observed > 86400000) return;
  const text = ownerInstructionText(current.command.text);
  if (/\b(?:ecb|usd|thb|jpy)\b|\u0e04\u0e48\u0e32\u0e40\u0e07\u0e34\u0e19/iu.test(text) && row.publicTable?.source.kind === "earthquakes" ||
      /\busgs\b|earthquake|\u0e41\u0e1c\u0e48\u0e19\u0e14\u0e34\u0e19\u0e44\u0e2b\u0e27/iu.test(text) && row.publicTable?.source.kind === "exchange") return;
  return {table, parameters:row.parameters ?? analysisParameters(row.command.text), observed};
}
