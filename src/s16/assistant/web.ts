import { loadSeries, type PublicTable, type Series } from "./series";
import { lookupPlan, newsCompany, publicNews } from "./lookup";
import { exchange, thaiGold, weather } from "./live";
import { AppError } from "../../errors";

/** A public document snippet. The model receives its number, never authority over its URL. */
export interface PublicSource { summary?: true; title: string; excerpt: string; url: string; published: number | null;
  quote?: { buy: string; sell: string; jewelry: string; day: string; time: string; today: boolean };
}
export interface PublicReader {
  series?(kind: Series, signal: AbortSignal, guard: () => void, allowDirect?: boolean): Promise<PublicTable | undefined>;
  lookup(message: string, signal: AbortSignal, publicQuery?: boolean): Promise<PublicSource[] | null>;
}
function clean(value: string, length: number) {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&(?:lt|gt|amp|quot|apos|#39|#x27|nbsp);/gi,
    v => ({ "&lt;": "<", "&gt;": ">", "&amp;": "&", "&quot;": '"', "&apos;": "'", "&#39;": "'", "&#x27;": "'", "&nbsp;": " " }[v.toLowerCase()] ?? " "))
    .replace(/<[^>]{0,1024}>/g, " ").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, length).toWellFormed();
}
/** Sanitize public evidence links before they enter a numbered result. */
export function publicLink(value: string) {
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
    const title = field("title", 155), url = publicLink(field("link", 1100)), time = Date.parse(field("pubDate", 96));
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
      const url = publicLink(target.hostname === "duckduckgo.com" ? target.searchParams.get("uddg") ?? "" : target.href);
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

/** Anonymous read-only sources. Automatic retrieval uses the current owner instruction and bounded, credential-free destinations. */
export function publicReader(fetcher: (url: string, init: RequestInit) => Promise<Response> = fetch, now = Date.now): PublicReader {
  const cache = new Map<string, { until: number; values: PublicSource[] }>();
  async function load(url: string, accept: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const response = await fetcher(url, { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
      headers: { accept, "user-agent": "JitAssistant/1.0" }, signal: AbortSignal.any([signal, AbortSignal.timeout(5500)]) });
    return bounded(response);
  }
  async function read(url: string, signal: AbortSignal, dated: boolean, shared: boolean) {
    const cached = shared && cache.get(url);
    if (cached && cached.until > now()) return cached.values;
    const html = url.startsWith("https://html.duckduckgo.com/");
    const body = await load(url, html ? "text/html" : "application/rss+xml, application/xml, text/xml", signal);
    const values = html ? readResults(body) : readFeed(body, now(), dated);
    if (shared && values.length) cache.set(url, { until: now() + 300000, values });
    return values;
  }
  return {
    series: (kind, signal, guard, allowDirect) => loadSeries(kind, (url, accept) => load(url, accept, signal), now, guard, allowDirect),
    async lookup(message, signal, publicQuery = false) {
      if (publicQuery && (!message.trim() || message.length > 280 || /[\u0000-\u001f@]|:\/\/|\b(?:bearer|password|token|secret|sk-[a-z\d-]+|gh[pousr]_\w+|github_pat_\w+)\b|\d{7,}/iu.test(message)))
        throw new AppError("public_query_private");
      signal.throwIfAborted();
      const plan = publicQuery ? { kind: "search" as const, query: message.trim(), dated: publicNews.test(message) } : lookupPlan(message);
      if (!plan) return null;
      const fetchPublic = (url: string, accept: string) => load(url, accept, signal);
      if (plan.kind === "gold") return thaiGold(fetchPublic, now, signal);
      if (plan.kind === "exchange") return exchange(fetchPublic, plan, now, signal);
      if (plan.kind === "weather") return weather(fetchPublic, plan, now, signal);
      const custom = plan.kind === "search" ? plan.query : undefined;
      const dated = plan.kind === "feed" || plan.dated;
      const query = encodeURIComponent((plan.kind === "feed" ? plan.topic : plan.query) + " when:1d");
      const feeds = [
        ...(plan.kind === "search" ? dated ? [] : ["https://html.duckduckgo.com/html/?q=" + encodeURIComponent(plan.query),
          "https://www.bing.com/search?format=rss&setlang=en-US&cc=us&q=" + encodeURIComponent(plan.query)] : plan.feeds),
        ...(dated ? ["https://news.google.com/rss/search?q=" + query + "&hl=en-US&gl=US&ceid=US:en"] : []),
      ];
      const results = await Promise.all(feeds.map(url => read(url, signal, dated, !custom).catch(() => [])));
      signal.throwIfAborted();
      const seen = new Set<string>();
      const ordered = custom && !dated ? relevant(custom, results.flat()) : results.flat();
      const unique = ordered.filter(x => !seen.has(x.url) && !!seen.add(x.url));
      if (dated) unique.sort((a, b) => b.published! - a.published!);
      const company = dated && newsCompany(message);
      if (company) {
        const titles = new Set<string>();
        return unique.filter(item => {
          const title = item.title.toLowerCase().replace(/\s+-\s+[^-]+$/, "").trim();
          if (!company[0].test(title) || titles.has(title)) return false;
          titles.add(title);
          return true;
        }).slice(0, 6);
      }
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

/** When verification fails, discard the entire draft. Only quote dated, on-topic feed titles. */
export function datedHeadlines(message: string, sources: readonly PublicSource[]) {
  const company = newsCompany(message);
  if (!company) return "";
  return sources.flatMap(({ title, summary, published }, index) => {
    if (summary || published == null || !Number.isFinite(published) || !company[0].test(title) ||
        /[\[\]<>\x60*|\\\r\n]|https?:|www\./iu.test(title)) return [];
    return ["- " + new Date(published).toISOString().slice(0, 10) + " UTC · " + title + " [" + (index + 1) + "]"];
  }).slice(0, 3).join("\n");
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
