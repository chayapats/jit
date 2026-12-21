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

/** Check indexed claims before adding links. A hosted search summary is not a page observation. */
export function verifyCitations(answer: string, sources: PublicSource[], pages: ReadonlyMap<number, string[]>) {
  let checked = false;
  for (const line of answer.split(/\n|(?<=[.!?])\s+(?!\s*\[\d+\])/u)) {
    const ids = [...line.matchAll(/\[(\d+)\]/g)].map(m => Number(m[1]));
    if (ids.some(id => !sources[id - 1])) throw new AppError("public_search_unavailable");
    const claim = line.replace(/^\s*\d+[.)]\s+/u, "").replace(/\[\d+\]|https?:\/\/\S+/gu, "");
    if (!figures(claim).length) continue;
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
