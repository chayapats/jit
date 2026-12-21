import { ownerInstructionText } from "../../s15/conversation/intent";
import { containsCredential } from "../../security/credentials";

/** Narrow a current, already admitted CLI write to one owner-named CSV in the work root.
 * A formula, a data cell, a quoted example or a previous turn cannot choose a destination.
 */
export function csvDestination(message: string): string | undefined {
  const instruction = ownerInstructionText(message);
  const output = /(?:\b(?:create|save|write|export)\s+(?:(?:a |the )?file\s+(?:named\s+)?|(?:to|as)\s+)?|(?:สร้าง|บันทึก|เขียน|ส่งออก|\u0e17\u0e33)ไฟล์\s*(?:CSV\s+)?(?:\u0e0a\u0e37\u0e48\u0e2d\s+)?)([a-z0-9_][a-z0-9_-]{0,63}\.csv)(?=\s|[.,!](?:\s|$)|$)/iu.exec(instruction);
  if (!output || instruction.match(/\.csv\b/giu)?.length !== 1 ||
      /\b(?:if|when|unless|after|before|wait|only then|never|not|no|without|except|avoid|skip|instead|example|explain|overwrite|append|replace|existing|edit|update|ask|approve|confirm)\b|don['’]t|ถ้า|หาก|อย่า(?!ง)|ห้าม|ไม่|รอ|ก่อน|หลังจาก|ตัวอย่าง|ขออนุมัติ/iu.test(instruction)) return;
  return output[1];
}

/** Require both a current affirmative creation instruction and the VM destination.
 * A request for a download or an example never selects this path.
 */
export function namedVmCsv(message: string): string | undefined {
  const text = ownerInstructionText(message);
  if (!/^(?:(?:please|could you|can you)\s+|\u0e0a\u0e48\u0e27\u0e22\s*|\u0e01\u0e23\u0e38\u0e13\u0e32\s*)*(?:create\b|write\b|save\b|export\b|(?:\u0e17\u0e33|\u0e2a\u0e23\u0e49\u0e32\u0e07|\u0e40\u0e02\u0e35\u0e22\u0e19)\u0e44\u0e1f\u0e25\u0e4c)/iu.test(text) ||
      !/(?:\b(?:in|on|to|inside) (?:the )?(?:working )?(?:vm|workspace)\b|(?:\u0e43\u0e19|\u0e1a\u0e19)\s*VM\b)/iu.test(text) ||
      /download|attachment|https?:|(?:\u0e14\u0e32\u0e27\u0e19\u0e4c\u0e42\u0e2b\u0e25\u0e14|\u0e41\u0e19\u0e1a)/iu.test(text)) return;
  return csvDestination(message);
}

// The guest program can return data, never a path or an operation. Stringify
// cells in Python to preserve decimal formatting and large identifiers.
export const exportPrelude = [
  "import json",
  "from collections import Counter",
  "from statistics import median",
  "def great_circle_km(lat1,lon1,lat2,lon2,radius):",
  " a,b,c,d=map(math.radians,map(float,(lat1,lon1,lat2,lon2)))",
  " h=math.sin((c-a)/2)**2+math.cos(a)*math.cos(c)*math.sin((d-b)/2)**2",
  " return 2*float(radius)*math.asin(math.sqrt(min(1,h)))",
  "",
].join("\n");
const prefix = "JIT_CSV_ROWS=";
export const exportSuffix = '\nprint("\\n' + prefix + '"+json.dumps([[str(v) for v in row] for row in csv_rows],separators=(",",":")))\n';

/** Validate an untrusted result from a successful, untruncated command.
 * Support only small, rectangular, formula-free scalar tables. Fall back to
 * ordinary tools for free-form text and quoted cells.
 */
export function exportedCsv(text: string): { summary: string; csv: string } | undefined {
  const parts = text.split("\n" + prefix);
  if (parts.length !== 2) return;
  const line = parts[1]!.split("\n",1)[0]!;
  if (!line || Buffer.byteLength(line) > 4096) return;
  let rows: unknown;
  try { rows = JSON.parse(line); } catch { return; }
  if (!Array.isArray(rows) || rows.length < 2 || rows.length > 100 ||
      !Array.isArray(rows[0]) || !rows[0].length || rows[0].length > 32) return;
  const width = rows[0].length;
  const values: string[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== width ||
        row.some(cell => typeof cell !== "string" ||
          !/^(?:[a-zA-Z0-9_][a-zA-Z0-9_.:+% -]{0,95}|-\d{1,24}(?:\.\d{1,24})?)?$/.test(cell))) return;
    values.push(row.join(","));
  }
  if (rows[0].some((key: string) => !key) || new Set(rows[0]).size !== width) return;
  const csv = values.join("\n") + "\n";
  if (containsCredential(csv) || Buffer.byteLength(csv) > 3072) return;
  return {summary: parts[0]!.trimEnd(), csv};
}
