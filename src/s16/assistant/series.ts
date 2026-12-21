import { createHash } from "node:crypto";
import { ownerInstructionText } from "../../s15/conversation/intent";
import { containsCredential } from "../../security/credentials";
import { cliOnly } from "./workspace";
import { offline, referencesWorkingView } from "./lookup";
import { csvBlock } from "./python-table";

// Endpoints are fixed by the host. Even an exact-looking link from a catalog
// may supply only its published cache suffix, never another origin or path.
const catalogs = {
  earthquakes: {
    page: "https://earthquake.usgs.gov/earthquakes/feed/v1.0/csv.php",
    feed: "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.csv",
    fields: ["time", "latitude", "longitude", "depth", "mag", "id"],
  },
  exchange: {
    page: "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html",
    feed: "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml",
    fields: ["day", "USD", "JPY", "THB"],
  },
};
export type Series = keyof typeof catalogs;
export type Table = { text: string; columns: string[]; count: number };
export type PublicTable = Table & { source: { kind: Series; catalog: string; url: string; bytes: number;
  sha256: string; retrieved: number; catalogMs: number; downloadMs: number } };

const number = /^-?\d{1,8}(?:\.\d{1,10})?$/;
function project(kind: Series, body: string, now: number): Table | undefined {
  const columns = catalogs[kind].fields;
  const rows: string[][] = [];
  if (kind === "earthquakes") {
    // The selected fields precede the first quoted free-text column (place).
    const [header, ...lines] = body.trim().split(/\r?\n/);
    const keys = header!.split(",");
    if (keys.slice(0,12).join() !== "time,latitude,longitude,depth,mag,magType,nst,gap,dmin,rms,net,id") return;
    for (const line of lines) {
      const fields = line.split(",", 13);
      if (fields.length !== 13 || fields.slice(0,12).some(v => v.includes('"'))) return;
      const [time, lat, lon, depth, mag, id] = columns.map(key => fields[keys.indexOf(key)]!);
      if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(time!) || !/^[a-z0-9]{4,18}$/i.test(id!) ||
          ![lat,lon,depth,mag].every(v => number.test(v!)) || Math.abs(+lat!) > 90 || Math.abs(+lon!) > 180 ||
          +mag! < 4.5 || +mag! > 10 || !Number.isFinite(Date.parse(time!)) ||
          Date.parse(time!) > now || now - Date.parse(time!) > 8 * 86400000) return;
      rows.push([time!, lat!, lon!, depth!, mag!, id!]);
    }
  } else {
    if (/<!DOCTYPE|<!ENTITY|<!--/i.test(body)) return;
    const days = body.split(/<Cube\s+time=/);
    if ((body.match(/\btime\s*=/g) ?? []).length !== days.length - 1) return;
    for (const block of days.slice(1)) {
      const day = /^["'](\d{4}-\d\d-\d\d)["']\s*>/.exec(block)?.[1];
      if (!day || !block.includes("</Cube>") || !Number.isFinite(Date.parse(day)) ||
          new Date(day).toISOString().slice(0,10) !== day || Date.parse(day) > now ||
          rows.length && rows.at(-1)![0]! <= day) return;
      const rates = new Map<string,string>();
      const entries = block.slice(block.indexOf(">")+1, block.indexOf("</Cube>"));
      const rest = entries.replace(/<Cube\s+currency=["']([A-Z]{3})["']\s+rate=["']([\d.]+)["']\s*\/>/g,
        (_, code, rate) => {
          if (rates.has(code) || !number.test(rate) || +rate <= 0) return "invalid";
          rates.set(code,rate);
          return "";
        });
      if (rest.trim() || !columns.slice(1).every(code => rates.has(code))) return;
      rows.push([day,...columns.slice(1).map(code => rates.get(code)!)]);
    }
    if (!rows.length || now - Date.parse(rows[0]![0]!) > 6 * 86400000) return;
  }
  const text = [columns,...rows].map(row => row.join(",")).join("\n");
  if (!rows.length || rows.length > 256 || Buffer.byteLength(text) > 14000 || containsCredential(text)) return;
  return {text, columns, count: rows.length};
}

/** Read a fresh linked public series with a guard on each anonymous request.
 * Hash the original bytes, retain only the projected date/number/ID columns.
 */
export async function loadSeries(kind: Series, load: (url: string, accept: string) => Promise<string>,
  now: () => number, guard: () => void): Promise<PublicTable | undefined> {
  const {page,feed} = catalogs[kind];
  guard();
  const start = now();
  const html = await load(page,"text/html");
  guard();
  const found = now();
  for (const match of html.replace(/<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>/gi,"")
    .matchAll(/<a\s[^>]{0,512}?\bhref\s*=\s*["']([^"'<>\s]{1,512})["']/gi)) {
    let link: URL;
    try { link = new URL(match[1]!,page); } catch { continue; }
    if (link.href !== feed && !(kind === "exchange" && link.href === feed + link.search && /^\?[a-f0-9]{32}$/i.test(link.search))) continue;
    guard();
    const raw = await load(link.href, kind === "exchange" ? "application/xml" : "text/csv");
    guard();
    const retrieved = now();
    if (!raw || raw.includes("\ufffd")) return;
    const table = project(kind,raw,retrieved);
    if (!table) return;
    return {...table, source:{kind, catalog:page, url:link.href, bytes:Buffer.byteLength(raw),
      sha256:createHash("sha256").update(raw).digest("hex"), retrieved,
      catalogMs: Math.max(0,found-start), downloadMs: Math.max(0,retrieved-found)}};
  }
}

const restrict = /\b(?:not|no|never|avoid|skip|without|only after|if|unless|when|instead of|rather than|manual|manually|explain|example|pretend|suggest|translate|how to|draft|password|secret|token|payment|delete|publish|send|deploy|subagent|downloadable|attached|attachment|mcp|plugin)\b|don['’]t|ห้าม|อย่า(?!ง)|ไม่(?:ต้อง|ใช้|ให้|เอา)|ถ้า|หาก|เมื่อ|ตัวอย่าง|อธิบาย|สมมติ|วิธี|รหัส|ส่งให้|ไฟล์แนบ/iu;
const analysis = /\b(?:nearest|closest|farthest|distance|top|bottom|rank|sum|count|average|mean|median|percentile|percentage|range|ratio|convert|compare|statistics|compute|calculate|audit|reconciliation|maximum|minimum|trend)\b|ใกล้|ไกล|ระยะทาง|อันดับ|สถิติ|คำนวณ|กี่ครั้ง|กี่รายการ|นับ|รวม|เทียบ|เฉลี่ย|สูงสุด|ต่ำสุด|มัธยฐาน|ร้อยละ|แนวโน้ม/iu;

/** Select a data input and a calculation, never ordinary VM or screen tools.
 * Unsupported windows and ambiguous source choices stay on the general path. */
export function analysisInput(message: string): Series | "inline" | undefined {
  const text = ownerInstructionText(message);
  if (!text || restrict.test(text) || !analysis.test(text) || !cliOnly(message) || referencesWorkingView(text) ||
      /\b(?:ruby|javascript|excel|sql|powershell|node|rust|bash only|shell only)\b/iu.test(text)) return;
  if (csvBlock(message)) return "inline";
  if (offline.test(message) || message.includes("\x60\x60\x60") || text.includes("@")) return;
  const quake = /\busgs\b|แผ่นดินไหว|\bearthquakes?\b/iu.test(text);
  const fx = /\becb\b|european central bank|ธนาคารกลางยุโรป/iu.test(text);
  if (quake === fx) return;
  if (quake && /4\.5(?!\d)/u.test(text) && /\b(?:(?:past|this|last|previous) week|(?:7|seven)[ -]days?|weekly)\b|(?:7|เจ็ด)\s*วัน|สัปดาห์/iu.test(text)) return "earthquakes";
  if (fx && /\b90[ -]days?\b|90\s*วัน/iu.test(text) && /\b(?:USD|THB|JPY)\b|เงินบาท|ดอลลาร์|เงินเยน/iu.test(text))
    return "exchange";
}

/** The schema is host-owned and is available before the first tool call. */
export function seriesColumns(kind: Series) { return catalogs[kind].fields; }
