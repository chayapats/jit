import { ownerInstructionText } from "../../s15/conversation/intent";

export const offline = /\b(?:no (?:web|internet|search)|(?:do not|don't|don’t|never) (?:use (?:the )?(?:web|internet)|search|look up|browse|go online)|offline|without (?:the web|search(?:ing)?|browsing))\b|(?:ไม่ต้อง|ห้าม|อย่า|ไม่)(?:ไป|ใช้|เปิด)?(?:ค้น|เสิร์ช|หา|เข้าเว็บ|เว็บ|อินเทอร์เน็ต|ออนไลน์)|ออฟไลน์/iu;

/** A reference to the owner's working view cannot become an implicit public topic.
 * This veto never selects a computer, grants input or overrides an explicit public query. */
export function referencesWorkingView(instruction: string): boolean {
  return /\b(?:(?:latest|current|last|visible|active|this|my|working|vm) (?:screenshot|screen|tab|window|desktop)|working computer(?: screen)?|on (?:the|my) (?:screen|desktop))\b|\u0e2b\u0e19\u0e49\u0e32\u0e08\u0e2d\s*VM\b|หน้าจอ(?:ปัจจุบัน|ล่าสุด|นี้|เครื่องทำงาน)|(?:ภาพหน้าจอ|แท็บ|หน้าต่าง)(?:ที่เปิดอยู่|ปัจจุบัน|ล่าสุด|นี้)|บนหน้าจอ/iu.test(instruction.replace(/\s+/gu, " "));
}

/** Work on the owner's own text. It must not start a public read. */
export const writing = /^(?:(?:please|can you|could you)\s+|ช่วย|กรุณา)*(?:translate|rewrite|proofread|paraphrase|draft|write a (?:poem|story)|แปล|เขียนใหม่|ตรวจคำ|ร่าง|แต่ง)/iu;
export const greeting = /^(?:hello|hi|thanks|สวัสดี|ขอบคุณ)(?:[!. ]|$)/iu;
const fresh = /\b(?:current(?:ly)?|latest|today|recent|updates?|this week|right now|live|search|research|look up|browse|sources?|price|forecast|exchange rate|score|now)\b|ล่าสุด|วันนี้|ตอนนี้|ค้นหา|ค้นคว้า|หาข้อมูล|อัปเดต|ขอแหล่ง|ราคา|พยากรณ์|ค่าเงิน|อัตราแลกเปลี่ยน|ผลบอลสด/iu;
export const publicNews = /\b(?:news|headlines?|current events|what(?:'s| is) happening|latest developments)\b|ข่าว|สถานการณ์ล่าสุด/iu;
const sensitive = /[\u0000-\u001f@]|:\/\/|\b(?:bearer|password|token|secret|sk-[a-z\d-]+|gh[pousr]_\w+|github_pat_\w+|otp|pin|passcode|2fa|private|personal|confidential|internal|my|our|me|address|phone|email|patient|customer|employee|salary|invoice|contact|passwords?)\b|(?:\d[ .-]?){6,}|รหัส|ส่วนตัว|ความลับ|ภายใน|ของฉัน|ของผม|ของเรา|พนักงาน|ผู้ป่วย|เงินเดือน|ข้อมูลลูกค้า/iu;

// A topic is a constant, never a slice of a private message. Order matters for overlapping names.
const subjects: [RegExp, string][] = [
  [/\b(?:gold|xau)\b|ทองคำ|ราคาทอง/iu, "gold price"],
  [/\b(?:bitcoin|btc)\b|บิตคอยน์?/iu, "Bitcoin BTC"],
  [/\b(?:ethereum|eth)\b|อีเธอเรียม/iu, "Ethereum ETH"],
  [/\b(?:oil prices?|crude oil)\b|ราคาน้ำมัน/iu, "oil price"],
  [/\b(?:dow jones|djia)\b|ดาวโจนส์/iu, "Dow Jones"],
  [/\bnasdaq\b/iu, "NASDAQ"], [/\bs&p 500\b/iu, "S&P 500"],
  [/\b(?:set index|thai stocks?)\b|หุ้นไทย/iu, "SET Index Thailand"],
  [/\b(?:premier league|epl)\b|พรีเมียร์ลีก/iu, "Premier League"],
  [/\bnba\b/iu, "NBA"], [/\b(?:f1|formula 1)\b/iu, "F1"],
  [/\b(?:world cup)\b|บอลโลก/iu, "FIFA World Cup"],
  [/\biphone\b|ไอโฟน/iu, "iPhone"], [/\bnvidia\b/iu, "NVIDIA"],
  [/\bapple\b|แอปเปิล/iu, "Apple"], [/\bmicrosoft\b/iu, "Microsoft"],
  [/\b(?:chatgpt|openai)\b/iu, "OpenAI ChatGPT"], [/\bgoogle\b/iu, "Google"],
  [/\bbun\b/iu, "Bun runtime"], [/\bnode\.js\b/iu, "Node.js"],
  [/\btypescript\b/iu, "TypeScript"], [/\bpython\b/iu, "Python"],
  [/\b(?:pm2\.?5|aqi)\b|ฝุ่น/iu, "PM2.5 AQI"],
];
// Keep the anonymous news query independent of any portfolio or other private details.
const equities: [RegExp, string][] = [
  [/\bmeta(?: platforms)?\b|เมตา/iu, "Meta Platforms META"],
  [/\b(?:nvda|nvidia)\b/iu, "NVIDIA NVDA"],
  [/\b(?:msft|microsoft)\b/iu, "Microsoft MSFT"],
  [/\b(?:aapl|apple)\b/iu, "Apple AAPL"],
  [/\b(?:amzn|amazon)\b/iu, "Amazon AMZN"],
  [/\b(?:googl?|alphabet)\b/iu, "Alphabet GOOGL"],
  [/\b(?:tsla|tesla)\b/iu, "Tesla TSLA"],
];

/** Current public stock news merits a dated source or a successful page observation. */
export function stockNews(message: string) {
  const text = ownerInstructionText(message);
  return publicNews.test(text) && /\b(?:stocks?|shares?|equities)\b|หุ้น/iu.test(text);
}

/** Match only a single named company. A broad market feed cannot establish a ticker match. */
export function newsCompany(message: string) {
  if (!stockNews(message)) return null;
  const text = ownerInstructionText(message);
  const companies = equities.filter(([pattern]) => pattern.test(text));
  return companies.length === 1 ? companies[0]! : null;
}

const cities: [RegExp, string, number, number][] = [
  [/bangkok|กรุงเทพ|กทม/iu, "Bangkok", 13.75, 100.5],
  [/chiang mai|เชียงใหม่/iu, "Chiang Mai", 18.79, 98.98],
  [/phuket|ภูเก็ต/iu, "Phuket", 7.88, 98.39],
  [/pattaya|พัทยา/iu, "Pattaya", 12.92, 100.88],
  [/khon kaen|ขอนแก่น/iu, "Khon Kaen", 16.44, 102.84],
  [/tokyo|โตเกียว/iu, "Tokyo", 35.68, 139.69],
  [/london|ลอนดอน/iu, "London", 51.51, -0.13],
  [/new york|นิวยอร์ก/iu, "New York", 40.71, -74.01],
];
/** A city that Jit knows by name. A city says too little about the owner to keep it out of a search. */
export const cityName = (word: string): boolean => cities.some(([match, name]) => name.toLowerCase().split(" ").includes(word) || match.exec(word)?.[0] === word);
const currencies: [RegExp, string][] = [
  [/\b(?:usd|dollars?)\b|ดอลลาร์|ดอลล่าร์/iu, "USD"], [/\b(?:jpy|yen)\b|เยน/iu, "JPY"],
  [/\b(?:eur|euro)\b|ยูโร/iu, "EUR"], [/\bgbp\b|ปอนด์/iu, "GBP"],
  [/\bcny\b|หยวน/iu, "CNY"], [/\b(?:thb|baht)\b|บาท/iu, "THB"],
];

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

type Lookup = { kind: "gold" } | { kind: "exchange"; from: string; to: string } | { kind: "weather"; city: string; latitude: number; longitude: number }
  | { kind: "search"; query: string; dated: boolean } | { kind: "feed"; topic: string; feeds: readonly string[] };

/** Choose evidence from the current authenticated message only. Explicit search terms never inherit context. */
export function lookupPlan(message: string): Lookup | null {
  const text = ownerInstructionText(message);
  if (!text || offline.test(message) || writing.test(text) || referencesWorkingView(text)) return null;
  const news = publicNews.test(text);
  if (!news && !/\b(?:spot|global|international|ounce|usd|xau)\b|โลก|สปอต|ออนซ์|ย้อนหลัง|เมื่อวาน/iu.test(text) &&
      /ราคาทอง|ทอง(?:คำ|แท่ง|รูปพรรณ)?(?:วันนี้|ตอนนี้|บาทละ|ราคา|เท่าไหร่)|\bgold (?:bar )?(?:price|rate|today)|\bprice of gold\b|\bhow much is gold\b/iu.test(text)) return { kind: "gold" };
  const city = cities.find(([match]) => match.test(text));
  if (city && /\b(?:weather|temperature|rain|forecast)\b|อากาศ|ฝนตก|กี่องศา|อุณหภูมิ/iu.test(text) && !news)
    return { kind: "weather", city: city[1], latitude: city[2], longitude: city[3] };
  const pair = currencies.filter(([match]) => match.test(text)).sort(([a], [b]) => text.search(a) - text.search(b)).map(([, code]) => code);
  if (!news && pair.length && pair.length <= 2 && (pair.length === 2 || /exchange rate|ค่าเงิน|อัตราแลกเปลี่ยน|กี่บาท|ค่าเงินบาท/iu.test(text)))
    return { kind: "exchange", from: pair[0]!, to: pair[1] ?? (pair[0] === "THB" ? "USD" : "THB") };
  // The search command names the public payload itself, just like the optional exact-terms sheet.
  const terms = /^(?:(?:please|can you|could you)\s+|ช่วย|กรุณา)*(?:search (?:the )?(?:web|internet)(?: for)?\s+|search (?:for )?|look up\s+|(?:ค้นเว็บ|ค้นหาในเว็บ|เสิร์ชเว็บ|ค้นหาข้อมูล|ค้นหา|ค้นคว้า|หาข้อมูล)(?:เรื่อง|คำว่า)?\s*)(.+)$/iu.exec(text)?.[1]?.trim();
  if (terms && text === message.trim() && terms.length <= 100 && !sensitive.test(terms) && !/\b(?:then|and|using|project|client|account|key)\b|แล้ว|จากไฟล์|ลูกค้า|บัญชี|เบอร์|ที่อยู่|เลขบัตร|ส่งให้|โครงการ|[a-z0-9]{24}/iu.test(terms) && /^[\p{L}\p{M}\p{N} .+?-]+$/u.test(terms))
    return { kind: "search", query: terms, dated: news };
  const company = newsCompany(message);
  if (company) return { kind: "search", query: company[1] + " stock news", dated: true };
  const subject = subjects.find(([match]) => match.test(text));
  if (subject && (news || fresh.test(text) || /กี่บาท|เท่าไหร่|เท่าไร/iu.test(text))) {
    const detail = news ? "news" : /\b(?:version|release)\b|เวอร์ชัน|รุ่น/iu.test(text) ? "latest release" :
      /\bprice\b|ราคา|กี่บาท/iu.test(text) ? "price today" : "latest";
    return { kind: "search", query: [subject[1], city?.[1], subject[1].endsWith(" price") && detail === "price today" ? "today" : detail].filter(Boolean).join(" "), dated: news };
  }
  if (!news && !fresh.test(text)) return null;
  const [, topic, ...feeds] = topics.find(([pattern]) => pattern.test(text))!;
  return news || topic !== "world" ? { kind: "feed", topic, feeds } : null;
}

/** The part of the owner's message that may reach a search as it is. Words that a model writes instead go through `searchScope`. */
export function publicSubject(message: string): string | null {
  const text = ownerInstructionText(message);
  if (!text || offline.test(message) || writing.test(text) || referencesWorkingView(text)) return null;
  const plan = lookupPlan(message);
  const clean = text === message.trim() && text.length <= 180 && !sensitive.test(text) &&
    !/\b(?:account|client|project|draft|customer|file|attachment|notes|contract|contact|home|manager|colleague|user)\b|ลูกค้า|บัญชี|บริษัทของ|ที่อยู่|เบอร์|ชื่อจริง|ฉัน|ของคุณ|โครงการ|ไฟล์|เอกสาร|ข้อความก่อน|[a-z0-9]{24}/iu.test(text) &&
    /^[\p{L}\p{M}\p{N} .,+%?!-]+$/u.test(text);
  if (clean && !greeting.test(text)) return text;
  if (plan?.kind === "search") return plan.query;
  if (plan?.kind === "feed") return plan.topic + " news today";
  return null;
}
