import { ownerInstructionText } from "../../s15/conversation/intent";
import { AppError } from "../../errors";

/** A public document snippet. The model receives its number, never authority over its URL. */
export interface PublicSource { title: string; excerpt: string; url: string; published: number | null }
export interface PublicReader {
  lookup(message: string, signal: AbortSignal, publicQuery?: boolean): Promise<PublicSource[] | null>;
}
const topics = [
  [/(?:\b(?:tech(?:nology)?|gadgets?|apple|microsoft|android|software|openai|hardware|computers?|ai|nvidia|google)\b|เทค(?:โนโลยี)?|ไอที|มือถือ|ปัญญาประดิษฐ์)/iu, "technology", "https://techcrunch.com/feed/", "https://feeds.arstechnica.com/arstechnica/index"],
  [/(?:\b(?:sports?|football|soccer|tennis|nba|f1)\b|กีฬา|ฟุตบอล|พรีเมียร์ลีก)/iu, "sports", "https://feeds.bbci.co.uk/sport/rss.xml"],
  [/(?:\b(?:economy|business|finance|stocks?|markets?)\b|เศรษฐกิจ|หุ้น|การเงิน|ธุรกิจ)/iu, "business", "https://feeds.bbci.co.uk/news/business/rss.xml"],
  [/(?:\b(?:space|science|environment|climate)\b|อวกาศ|วิทยาศาสตร์|สิ่งแวดล้อม)/iu, "science", "https://feeds.bbci.co.uk/news/science_and_environment/rss.xml"],
  [/(?:\b(?:movies?|music|entertainment|films?)\b|บันเทิง|ภาพยนตร์|ดนตรี)/iu, "entertainment", "https://feeds.bbci.co.uk/news/entertainment_and_arts/rss.xml"],
  [/(?:\b(?:medicine|health)\b|สุขภาพ|การแพทย์)/iu, "health", "https://feeds.bbci.co.uk/news/health/rss.xml"],
  [/(?:\b(?:thailand|thai|bangkok)\b|ในประเทศ|ไทย|กรุงเทพ)/iu, "Thailand", "https://www.bangkokpost.com/rss/data/most-recent.xml"],
  [/.*/u, "world", "https://feeds.bbci.co.uk/news/world/rss.xml", "https://www.aljazeera.com/xml/rss/all.xml"],
] as const;
const news = /\b(?:news|headlines?|current events|what(?:'s| is) happening|latest developments)\b|ข่าว|สถานการณ์ล่าสุด/iu;
const fresh = /\b(?:current|latest|today|recent|updates?|this week|right now|live|search|research|look up|browse|sources?)\b|ล่าสุด|วันนี้|ตอนนี้|ค้นหา|ค้นคว้า|หาข้อมูล|อัปเดต|ขอแหล่ง/iu;
const offline = /\b(?:no web|do not (?:search|browse)|don't (?:search|browse)|offline|without (?:search|browsing))\b|ไม่ต้องค้น|ไม่ต้องหา|ห้ามค้น|อย่าค้น|ไม่ใช้อินเทอร์เน็ต/iu;

function clean(value: string, length: number) {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&(?:lt|gt|amp|quot|apos|#39|#x27|nbsp);/gi,
    v => ({ "&lt;": "<", "&gt;": ">", "&amp;": "&", "&quot;": '"', "&apos;": "'", "&#39;": "'", "&#x27;": "'", "&nbsp;": " " }[v.toLowerCase()] ?? " "))
    .replace(/<[^>]{0,1024}>/g, " ").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, length).toWellFormed();
}
function link(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.href.length > 1024 ||
        !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) || /\.(?:internal|home|local|localhost|lan|test)$/i.test(url.hostname)) return null;
    for (const key of Array.from(url.searchParams.keys())) if (/^utm_|^fbclid$|^gclid$/i.test(key)) url.searchParams.delete(key);
    return url.href.replaceAll("(", "%28").replaceAll(")", "%29");
  } catch { return null; }
}

/** RSS only. No XML entities, external references, images, scripts or linked pages are fetched. */
export function readFeed(xml: string, now: number, dated: boolean): PublicSource[] {
  if (xml.length > 1_000_000 || /<!DOCTYPE|<!ENTITY/i.test(xml)) return [];
  const results: PublicSource[] = [];
  for (const block of xml.split(/<item(?:\s[^>]{0,256})?>/i).slice(1, 41)) {
    const end = block.indexOf("</item>");
    if (end < 0) continue;
    const item = block.slice(0, end);
    const field = (key: string, n: number) => clean(new RegExp("<" + key + ">([\\s\\S]*?)</" + key + ">", "i").exec(item)?.[1] ?? "", n);
    const title = field("title", 155), url = link(field("link", 1100)), time = Date.parse(field("pubDate", 96));
    if (!title || !url || dated && (!Number.isFinite(time) || time < now - 36 * 3600000 || time > now + 300000)) continue;
    results.push({ title, url, published: dated ? time : null, excerpt: field("description", 230) });
  }
  return results;
}

// Extract just result text and the HTTPS destination. Never render or follow the search HTML.
function readResults(html: string): PublicSource[] {
  const sources: PublicSource[] = [];
  for (const result of html.split('class="result__a"').slice(1, 21)) {
    const entry = /^\s*href="([^"]{1,4096})"[^>]{0,300}>([\s\S]{1,1000}?)<\/a>/i.exec(result);
    if (!entry) continue;
    try {
      const target = new URL(entry[1]!.replaceAll("&amp;", "&"), "https://duckduckgo.com");
      const url = link(target.hostname === "duckduckgo.com" ? target.searchParams.get("uddg") ?? "" : target.href);
      const title = clean(entry[2]!, 155);
      const excerpt = clean(/class="result__snippet"[^>]{0,4096}>([\s\S]{1,2400}?)<\/a>/i.exec(result)?.[1] ?? "", 230);
      if (url && title && excerpt) sources.push({ title, excerpt, url, published: null });
    } catch { continue; }
  }
  return sources;
}

function relevant(query: string, results: PublicSource[]) {
  const words = Array.from(new Intl.Segmenter(undefined, { granularity: "word" }).segment(query.toLowerCase()))
    .filter(part => part.isWordLike && part.segment.length > 1 && !/^(the|an|is|of|in|what|to|for|and|how|are)$/i.test(part.segment));
  const score = (item: PublicSource) => {
    const text = (item.title + " " + item.excerpt + " " + new URL(item.url).hostname).toLowerCase();
    return words.filter(part => text.includes(part.segment)).length;
  };
  return results.filter(item => !words.length || score(item) > 0).sort((a, b) => score(b) - score(a));
}

async function bounded(response: Response) {
  const reader = response.body?.getReader();
  if (!reader || !response.ok || Number(response.headers.get("content-length")) > 1_000_000) {
    await reader?.cancel();
    return "";
  }
  const parts: Uint8Array[] = [];
  try {
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(parts).toString("utf8");
      bytes += value.length;
      if (bytes > 1_000_000) return "";
      parts.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
}

/** Anonymous read-only sources. Automatic requests use only static topics. A custom query comes from the explicit web composer. */
export function publicReader(fetcher: (url: string, init: RequestInit) => Promise<Response> = fetch, now = Date.now): PublicReader {
  const cache = new Map<string, { until: number; values: PublicSource[] }>();
  async function read(url: string, signal: AbortSignal, dated: boolean, shared: boolean) {
    const cached = shared && cache.get(url);
    if (cached && cached.until > now()) return cached.values;
    const html = url.startsWith("https://html.duckduckgo.com/");
    const response = await fetcher(url, { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
      headers: { accept: html ? "text/html" : "application/rss+xml, application/xml, text/xml", "user-agent": "JitAssistant/1.0" },
      signal: AbortSignal.any([signal, AbortSignal.timeout(5500)]) });
    const body = await bounded(response);
    const values = html ? readResults(body) : readFeed(body, now(), dated);
    if (shared && values.length) cache.set(url, { until: now() + 300000, values });
    return values;
  }
  return {
    async lookup(message, signal, publicQuery = false) {
      if (publicQuery && (!message.trim() || message.length > 280 || /[\u0000-\u001f@]|:\/\/|\b(?:bearer|password|token|secret|sk-[a-z\d-]+|gh[pousr]_\w+|github_pat_\w+)\b|\d{7,}/iu.test(message)))
        throw new AppError("public_query_private");
      const custom = publicQuery ? message.trim() : undefined;
      const text = ownerInstructionText(message);
      const topic = topics.find(([pattern]) => pattern.test(text))!;
      if (!custom && (offline.test(text) || !news.test(text) && !(fresh.test(text) && topic[1] !== "world"))) return null;
      const dated = !custom || news.test(custom);
      const query = encodeURIComponent((custom ?? topic[1]) + " when:1d");
      const feeds = [
        ...(custom ? dated ? [] : ["https://html.duckduckgo.com/html/?q=" + encodeURIComponent(custom),
          "https://www.bing.com/search?format=rss&setlang=en-US&cc=us&q=" + encodeURIComponent(custom)] : topic.slice(2) as string[]),
        ...(dated ? ["https://news.google.com/rss/search?q=" + query + "&hl=en-US&gl=US&ceid=US:en"] : []),
      ];
      const results = await Promise.all(feeds.map(url => read(url, signal, dated, !custom).catch(() => [])));
      signal.throwIfAborted();
      const seen = new Set<string>();
      const ordered = custom && !dated ? relevant(custom, results.flat()) : results.flat();
      const unique = ordered.filter(x => !seen.has(x.url) && !!seen.add(x.url));
      if (dated) unique.sort((a, b) => b.published! - a.published!);
      const hosts = new Map<string, number>();
      const diverse = unique.filter(x => {
        const host = new URL(x.url).hostname;
        const count = hosts.get(host) ?? 0;
        hosts.set(host, count + 1);
        return count < 2;
      });
      return [...diverse, ...unique.filter(x => !diverse.includes(x))].slice(0, 6);
    },
  };
}

/** Append verified source links locally so generated text cannot substitute a different destination. */
export function citePublic(answer: string, sources: PublicSource[]) {
  if (!sources.length) throw new AppError("public_search_unavailable");
  const labels = new Map<number, string>();
  const cite = (i: number) => {
    const source = sources[i - 1];
    if (!source) return "";
    const name = new URL(source.url).hostname.replace(/^www\./, "");
    labels.set(i, "[" + i + " · " + name + "](" + source.url + ")");
    return "[" + i + "]";
  };
  const body = answer.replace(/\[([^\]\n]*)\]\(https?:\/\/[^)\s]+\)/gi, "$1")
    .replace(/https?:\/\/\S+/gi, "").replace(/\[(\d{1,3})\]/g, (_, n) => cite(Number(n))).trim();
  if (!body) throw new AppError("public_search_unavailable");
  if (!labels.size) sources.slice(0, 4).forEach((_, i) => cite(i + 1));
  return body + "\n\n" + Array.from(labels.values()).join(" · ");
}
