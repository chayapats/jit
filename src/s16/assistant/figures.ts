import { AppError } from "../../errors";
import type { PublicSource } from "./web";

// Preserve signs, percentages and decimal precision. Do not match a substring of a larger number.
function figures(text: string) {
  return (text.replace(/[๐-๙]/gu, digit => String(digit.charCodeAt(0) - 0xe50))
    .match(/[-+−]?(?:\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:\.\d+)?%?/gu) ?? [])
    .map(n => n.replaceAll(",", "").replace("−", "-").replace(/(\.\d*?)0+(?=%?$)/, "$1").replace(/\.(?=%?$)/, ""));
}

/** Numerical consistency only. This cannot establish meaning, freshness or the credibility of a source. */
export function supportedFigures(claim: string, observed: readonly string[]): boolean {
  const known = new Set(observed.flatMap(figures));
  return figures(claim).every(n => known.has(n));
}

/** Recompute a requested ledger summary from a complete attachment. A
 * fragment, repeated group, subtotal or inconsistent measure is ambiguous.
 * Emit only derived values and exact rows, never the proposed assessment.
 */
export function unitSummary(instruction: string, text: string): string[] | undefined {
  if (!/\b(?:total|sum of)(?: the)? units\b/i.test(instruction) ||
      !/\b(?:leading|top|highest|leader|largest)\b/i.test(instruction) ||
      /\b(?:not|never|without|exclude|except|only|forecast|before|after|lowest|average|percent|difference|compare|median|estimate|ascending|bottom|smallest|least|fewest)\b/i.test(instruction)) return;
  // The rows are complete, so an order over them is derived the same way as the total.
  const ranked = /\b(?:rank\w*|order(?:ed)?|sort(?:ed)?|descending|second|third|(?:top|leading|highest|largest) (?:\d{1,2}|two|three|four|five|six|seven|eight|nine|ten))\b/i.test(instruction);
  const rows: { label: string; units: number; quote: string }[] = [];
  const groups = new Set<string>();
  let measure = "";
  const statements = text.trim().split(/(?<=\.)\s+|\n+/u);
  if (/^(?:[A-Z]{1,5}\d{1,6} )?(?:region|branch|sales|shipping|inventory|warehouse|store) (?:ledger|report|totals|summary)\.$/i.test(statements[0]!)) statements.shift();
  if (/^(?:These are |All figures are )?final and distinct\.$/i.test(statements.at(-1) ?? "")) statements.pop();
  if (statements.length < 2 || statements.length > 24) return;
  for (const quote of statements) {
    const match = /^([A-Za-z][A-Za-z-]{0,30}) (shipped|sold|received|delivered|produced) (0|[1-9]\d{0,8}) units?\.?$/i.exec(quote);
    if (!match) return;
    const group = match[1]!.toLowerCase();
    if (groups.has(group) || /^(?:sub-?total|total|all|overall|net|gross|combined|other|remaining|estimated|projected|they|we)$/i.test(group)) return;
    groups.add(group);
    measure ||= match[2]!.toLowerCase();
    if (measure !== match[2]!.toLowerCase()) return;
    rows.push({label: match[1]!, units: Number(match[3]), quote});
  }
  const total = rows.reduce((sum, row) => sum + row.units, 0);
  const highest = Math.max(...rows.map(row => row.units));
  const leaders = rows.filter(row => row.units === highest).map(row => row.label);
  return ["Total units " + measure + ": " + total + ". " + (leaders.length === 1 ? "Leader: " : "Joint leaders: ") +
    leaders.join(", ") + " (" + highest + "). [1]",
    ...(ranked ? ["Ranking: " + rows.toSorted((a, b) => b.units - a.units)
      .map(row => (1 + rows.filter(other => other.units > row.units).length) + ") " + row.label + " (" + row.units + ")").join(", ") + ". [1]"] : []),
    ...rows.map(row => "“" + row.quote + "” [1]")];
}

/** A list of search links does not attest that the cited news was actually read. */
export function hasNewsEvidence(answer: string, sources: PublicSource[], pages: ReadonlyMap<number, string[]>) {
  const ids = [...answer.matchAll(/\[(\d{1,3})\]/g)].map(match => Number(match[1]));
  return ids.length > 0 && ids.every(id => {
    const source = sources[id - 1];
    return source && ((!source.summary && Number.isFinite(source.published)) || pages.get(id)?.some(text => text.trim()));
  });
}

/** Check indexed claims before adding links. A hosted search summary is not a page observation.
 * `citedOnly` leaves a figure alone when its sentence names no source, for an answer that is not a live lookup. */
export function verifyCitations(answer: string, sources: PublicSource[], pages: ReadonlyMap<number, string[]>, citedOnly = false) {
  let checked = false;
  // A list number is layout, not a claim. Remove it first: its dot also looks like the end of a sentence.
  const claims = answer.replace(/^\s*(?:[#>*_]+\s*)?\d{1,3}[.)]\s+/gmu, "");
  for (const line of claims.split(/\n|(?<=[.!?])\s+(?!\s*\[\d+\])/u)) {
    const ids = [...line.matchAll(/\[(\d+)\]/g)].map(m => Number(m[1]));
    if (ids.some(id => !sources[id - 1])) throw new AppError("public_search_unavailable");
    const claim = line.replace(/\[\d+\]|https?:\/\/\S+/gu, "");
    if (!figures(claim).length || citedOnly && !ids.length) continue;
    const evidence = ids.flatMap(id => {
      const row = sources[id - 1]!;
      return [...(row.summary ? [] : [row.title, row.excerpt]), ...(pages.get(id) ?? [])];
    });
    if (!supportedFigures(claim, evidence)) throw new AppError("public_search_unavailable");
    checked = true;
  }
  return checked;
}

type Row = { source: number; quote: string; number: string };

/** Build a two-row comparison only from exact excerpts, with decimal subtraction in integer units. */
export function comparisonRows(value: unknown, evidence: readonly { text: string }[]) {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const numbers: bigint[] = [];
  const units = new Set<string>();
  // Reject explicit unit conflicts. Absence of a recognized unit is not conversion evidence.
  const unit = /\b(?:USD|EUR|GBP|JPY|THB|CNY|CAD|AUD|SGD|kg|mg|g|km|cm|mm|ml|liters?|million|billion|thousand)\b|ดอลลาร์|บาท|ยูโร|ล้าน|พัน|กิโลกรัม|กิโลเมตร|[฿$€£¥]/giu;
  for (const row of value as Row[]) {
    if (!row || Object.keys(row).sort().join() !== "number,quote,source" ||
        !Number.isSafeInteger(row.source) || typeof row.quote !== "string" || !row.quote.trim() ||
        Buffer.byteLength(row.quote) > 512 || !evidence[row.source - 1]?.text.includes(row.quote) ||
        typeof row.number !== "string" || !/^-?\d{1,14}(?:\.\d{1,6})?$/.test(row.number) ||
        !supportedFigures(row.number, [row.quote]) ||
        !supportedFigures(row.number, [evidence[row.source - 1]!.text])) return null;
    const markers = [...new Set((row.quote.match(unit) ?? []).map(s => s.toLowerCase()))].sort();
    units.add(markers.join(" "));
    const [whole, fraction = ""] = row.number.split(".");
    numbers.push(BigInt(whole + fraction.padEnd(6, "0")));
  }
  const [a, b] = value as [Row, Row];
  if (units.size > 1 || a.source === b.source && a.quote === b.quote && a.number === b.number) return null;
  const delta = numbers[1]! - numbers[0]!;
  const digits = String(delta < 0n ? -delta : delta).padStart(7, "0");
  const difference = (delta < 0n ? "-" : "") + digits.slice(0, -6) + ("." + digits.slice(-6)).replace(/0+$/, "").replace(/\.$/, "");
  return { rows: value as [Row, Row], difference };
}

/** Verify an exact directional percentage against a quoted before/after pair for the same metric.
 * No guesses for rounded rates, zero denominators, unrelated subjects or ambiguous series.
 */
export function derivedPercentage(assessment: string, quotes: readonly string[]): boolean {
  const claim = /^([\p{L}\p{M} ]{1,64}?)\s*(grew by|increased by|fell by|decreased by|เพิ่มขึ้น|ลดลง)\s*(\d{1,12}(?:\.\d{1,6})?)%[.!]?$/iu.exec(assessment.trim());
  if (!claim) return false;
  const rising = /^(?:grew|increased|เพิ่ม)/iu.test(claim[2]!);
  const metric = claim[1]!.trim().toLowerCase();
  if (!metric) return false;
  const fixed = (n: string) => {
    const [whole, fraction = ""] = n.split(".");
    return BigInt(whole + fraction.padEnd(6, "0"));
  };
  return quotes.some(quote => {
    const pair = /^([\p{L}\p{M} ]{1,120}?)\s*(increased from|grew from|fell from|decreased from|เพิ่มขึ้นจาก|เพิ่มจาก|ลดลงจาก|ลดจาก)\s*(\d{1,14}(?:\.\d{1,6})?)\s*(?:to|เป็น)\s*(\d{1,14}(?:\.\d{1,6})?)[.!]?$/iu.exec(quote.trim());
    if (!pair || !(" " + pair[1]!.trim().toLowerCase()).endsWith(" " + metric) ||
        rising !== /^(?:grew|increased|เพิ่ม)/iu.test(pair[2]!)) return false;
    const before = fixed(pair[3]!), after = fixed(pair[4]!);
    const change = rising ? after - before : before - after;
    return before > 0n && change > 0n && change * 100_000_000n === before * fixed(claim[3]!);
  });
}
