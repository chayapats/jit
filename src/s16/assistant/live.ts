import type { PublicSource } from "./web";
import { copy } from "../client/copy";

const gold = "https://www.goldtraders.or.th/";
const mirror = "https://api.chnwt.dev/thai-gold-api/latest";
const amount = /^(?:\d{1,3}(?:,\d{3}){1,2}|\d{4,7})(?:\.\d{2})?$/;
type Load = (url: string, accept: string) => Promise<string>;

/** Read the dated announcement only. Unrelated prices, scripts, malformed and future rows are ineligible. */
export function goldAnnouncement(body: string, now: number, secondary = false): PublicSource | null {
  let date: string, time: string, buy: string, sell: string, jewelry: string;
  if (body.length > 1_000_000) return null;
  if (secondary) {
    let data;
    try { data = JSON.parse(body); } catch { return null; }
    if (data?.status !== "success" || !data.response?.price) return null;
    const { update_date, update_time, price } = data.response;
    date = update_date;
    time = /\b(\d{2}:\d{2})\b/.exec(update_time)?.[1] ?? "";
    buy = price.gold_bar?.buy; sell = price.gold_bar?.sell; jewelry = price.gold?.sell;
  } else {
    const text = body.split(/<\/(?:script|style)\s*>/i).map(part => part.split(/<(?:script|style)\b/i, 1)[0])
      .join(" ").replace(/<[^>]{0,2048}>/g, " ").replace(/\s+/g, " ");
    const row = /ประจำวันที่ (\d{2}\/\d{2}\/\d{4}) เวลา (\d{2}:\d{2}) \(ครั้งที่ \d+\) ทองคำแท่ง 96\.5% รับซื้อ ([\d.,]+) ขายออก ([\d.,]+) ทองรูปพรรณ 96\.5% ฐานภาษี [\d.,]+ ขายออก ([\d.,]+)(?: |$)/u.exec(text);
    if (!row) return null;
    date = row[1]!; time = row[2]!; buy = row[3]!; sell = row[4]!; jewelry = row[5]!;
  }
  if (typeof date !== "string" || !/^\d\d\/\d\d\/25\d\d$/.test(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) ||
      ![buy, sell, jewelry].every(x => typeof x === "string" && amount.test(x))) return null;
  const day = Number(date.slice(-4)) - 543 + "-" + date.slice(3,5) + "-" + date.slice(0,2);
  const published = Date.parse(day + "T" + time + ":00+07:00");
  const localDay = (ms: number) => new Date(ms + 7 * 3600000).toISOString().slice(0,10);
  if (!Number.isFinite(published) || localDay(published) !== day || published > now || now - published > 4 * 86400000) return null;
  const value = (price: string) => Number(price.replaceAll(",", ""));
  if (value(buy) <= 0 || value(buy) > value(sell) || value(jewelry) < value(sell)) return null;
  return { title: secondary ? "Thai gold price feed" : "Gold Traders Association", published, url: secondary ? mirror : gold,
    excerpt: "Thailand, THB per baht-weight, 96.5% gold. " + day + " " + time + " ICT. Bar buy " + buy + ", sell " + sell + ". Jewelry sell " + jewelry + ".",
    quote: { buy, sell, jewelry, day, time, today: day === localDay(now) } };
}

/** A second fixed source is consulted only if the primary announcement is unavailable or from an earlier day. */
export async function thaiGold(load: Load, now: () => number, signal: AbortSignal) {
  let latest: PublicSource | null = null;
  for (const url of [gold, mirror]) {
    signal.throwIfAborted();
    try {
      const body = await load(url, url === gold ? "text/html" : "application/json");
      signal.throwIfAborted();
      const source = goldAnnouncement(body, now(), url === mirror);
      if (source && (!latest || source.published! > latest.published!)) latest = source;
      if (latest?.quote?.today) break;
    } catch { signal.throwIfAborted(); }
  }
  return latest ? [latest] : [];
}

/** Format a simple quote from validated fields. A market holiday cannot turn Friday's quote into Monday's. */
export function quoteAnswer(message: string, source: PublicSource): string | null {
  const q = source.quote;
  if (!q || !/^(?:(?:ขอ|เช็ก|เช็ค|ดู|ช่วย|บอก|ราคา|ทอง|คำ|แท่ง|รูปพรรณ|วันนี้|ล่าสุด|ตอนนี้|เท่าไหร่|เท่าไร|บาทละ|กี่บาท|หน่อย|ให้หน่อย|ครับ|ค่ะ|คะ|นะ|หน่อยสิ|[\s?.!])+$|(?:what(?:'s| is) (?:the )?|how much is |please (?:check )?)?(?:today's |current |latest |thai )?(?:gold (?:bar )?(?:price|rate)|price of gold|gold)(?: in thailand)?(?: today| now)?[?!. ]*$)/iu.test(message.trim())) return null;
  const t = copy(/\p{Script=Thai}/u.test(message) ? "th" : "en");
  return t(q.today ? "s16.gold.current" : "s16.gold.previous", { day: q.day, time: q.time }) + "\n\n" +
    t("s16.gold.prices", { buy: q.buy, sell: q.sell, jewelry: q.jewelry }) + " [1]";
}

/** Fixed public grid locations only. No device or owner location is collected. */
export async function weather(load: Load, location: { latitude: number; longitude: number; city: string }, now: () => number, signal: AbortSignal): Promise<PublicSource[]> {
  const url = "https://api.open-meteo.com/v1/forecast?latitude=" + location.latitude + "&longitude=" + location.longitude +
    "&current=temperature_2m,precipitation&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=2";
  try {
    const { current, daily, utc_offset_seconds: offset } = JSON.parse(await load(url, "application/json"));
    signal.throwIfAborted();
    if (!Number.isInteger(offset) || Math.abs(offset) > 50400 || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(current.time)) return [];
    const published = Date.parse(current.time + ":00Z") - offset * 1000;
    const series = [daily.temperature_2m_max, daily.temperature_2m_min, daily.precipitation_probability_max];
    if (!series.every(values => Array.isArray(values) && values.length === 2 && values.every(Number.isFinite)) ||
        !Number.isFinite(published) || published > now() || now() - published > 7200000 ||
        ![current.temperature_2m, current.precipitation].every(Number.isFinite) || current.precipitation < 0 ||
        daily.precipitation_probability_max.some((p: number) => p < 0 || p > 100) ||
        !Array.isArray(daily.time) || daily.time.length !== 2 || daily.time[0] !== current.time.slice(0,10) ||
        daily.time[1] !== new Date((published + offset * 1000) + 86400000).toISOString().slice(0, 10)) return [];
    const forecast = daily.time.map((day: string, i: number) => day + " " + daily.temperature_2m_min[i] + "–" + daily.temperature_2m_max[i] + " °C, max precipitation probability " + daily.precipitation_probability_max[i] + "%");
    return [{ title: location.city + " · Open-Meteo", url, published, excerpt: current.time + " local: " + current.temperature_2m + " °C, precipitation " + current.precipitation + " mm. " + forecast.join(". ") }];
  } catch { signal.throwIfAborted(); return []; }
}

/** Read one dated ECB sheet for every currency pair. No amounts or currency choices leave Jit. */
export async function exchange(load: Load, pair: { from: string; to: string }, now: () => number, signal: AbortSignal): Promise<PublicSource[]> {
  const url = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
  try {
    const xml = await load(url, "application/xml");
    signal.throwIfAborted();
    const day = /<Cube time=['"](\d{4}-\d\d-\d\d)['"]>/.exec(xml)?.[1];
    if (!day || /<!DOCTYPE|<!ENTITY/i.test(xml)) return [];
    const published = Date.parse(day + "T00:00:00Z");
    if (!Number.isFinite(published) || new Date(published).toISOString().slice(0,10) !== day ||
        published > now() || now() - published > 5 * 86400000) return [];
    const rates = new Map([["EUR", 1]]);
    for (const row of xml.matchAll(/<Cube currency=['"]([A-Z]{3})['"] rate=['"](\d{1,6}(?:\.\d{1,8})?)['"]\s*\/>/g)) {
      if (rates.has(row[1]!)) return [];
      rates.set(row[1]!, Number(row[2]));
    }
    const from = rates.get(pair.from), to = rates.get(pair.to);
    if (!from || !to) return [];
    return [{ title: "European Central Bank · reference exchange rates", url, published,
      excerpt: day + " reference rate, not a live trading quote. 1 " + pair.from + " = " + Number((to / from).toPrecision(7)) + " " + pair.to + "." }];
  } catch { signal.throwIfAborted(); return []; }
}
