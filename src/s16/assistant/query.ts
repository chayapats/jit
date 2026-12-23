import { ownerInstructionText } from "../../s15/conversation/intent";
import { cityName, greeting, offline, publicSubject, referencesWorkingView, writing } from "./lookup";

// One host check for every word that leaves Jit for a public search (ADR 0151). It refuses secrets, contact details, home
// addresses and names of private people. A city, a product or an interest may leave, because an everyday question needs it.

const credentialName = String.raw`(?:\bpass(?:word|code|phrase)s?(?! (?:manager|generator|policy|policies|rule|field|reset|recovery|strength|hint|prompt|screen)s?\b)|\bpwd|\bpin(?: code)?|\botp|\b(?:door|gate|safe|alarm|lock|entry|access|security) codes?|\b(?:api|secret|private) key|\baccess token|รหัส(?:ผ่าน|ลับ|บัตร|ประตู|เข้า|ตู้เซฟ|ปลดล็อก|เอทีเอ็ม|ไวไฟ|\s*(?:atm|wi-?fi|otp|pin)))`;
// "password: x", "the password is hunter2" and "PIN 4481" state a value. "Reset a forgotten password" does not.
const credentialValue = new RegExp(String.raw`${credentialName}(?:\s*[:=]\s*\S|[^\n.?!]{0,30}?(?:\bis\b|คือ|เป็น)\s*(?=\S*\d)\S{3,}|\s+(?=\S*\d)\S{4,})`, "iu");
// "The password is swordfish" states a value too. "The password is wrong" and "is compromised" describe one.
const described = String.raw`(?:not|no|wrong|incorrect|correct|right|invalid|valid|too|very|lost|gone|known|unknown|weak|strong|secure|insecure|safe|unsafe|(?:the )?same|hidden|empty|blank|missing|stolen|sent|set|reset|forgotten|broken|still|also|only|always|never|now|already|good|bad|best|better|enough|case|long|longer|short|shorter|old|different|important|necessary|pwned|[a-z]{2,}(?:ed|ing|able|ible))\b|อะไร|ผิด|หาย|ไหน|แบบ|ตัวเลข|สิ่ง|การ`;
const statedValue = new RegExp(String.raw`(?:\b(?:pass(?:word|code|phrase)|pwd)|รหัส(?:ผ่าน|ลับ|ไวไฟ|\s*wi-?fi))(?:\s*(?:\b(?:for|to|of|on|at)\b|ของ|เข้า|wi-?fi|ไวไฟ)[^\n.?!]{0,30}?)?\s*(?:\bis\b|คือ)\s*(?!${described})\S{3,}`, "iu");
const ownedValue = new RegExp(String.raw`(?:${credentialName}|รหัส|\btoken\b)[^\n.?!]{0,30}?(?:\bis\b|คือ)\s*(?!${described})\S`, "iu");
const credential = /\bbearer\s+\S{8}|\bsk-[a-z\d-]{6}|\bgh[pousr]_\w|\bgithub_pat_\w|[a-z\d]{24}/iu;
const email = /[^\s@]@[\p{L}\d-]+\.\p{L}{2,}/iu;

/** A phone, card, account or identity number. Years, dates, round amounts and small numbers are not one, unless they stand in the groups of a phone number. */
function longNumber(text: string): boolean {
  return (text.match(/\+?\d(?:[ .-]?\d)*/gu) ?? []).some(run => {
    if (!/(?:^|\D)(?:\d{3}|[689]\d) \d{3} \d{4}$/.test(run) && run.split(" ").every(part => /^(?:(?:19|20|25)\d\d(?:-\d\d?){0,2}|[1-9]\d{0,5}000|[1-9]\d{0,2})$/.test(part))) return false;
    return /\d{7}/.test(run) || run.replace(/\D/g, "").length > 8;
  });
}
/** Never part of a search, wherever the words came from. Every public reader refuses the same text. */
export const forbiddenQuery = (text: string): boolean => /[\u0000-\u001f]|:\/\//u.test(text) || credential.test(text) ||
  credentialValue.test(text) || statedValue.test(text) || email.test(text) || longNumber(text);

const owned = /\b(?:my|our|mine|ours|his|her|their|i|we|owner|user)\b|ผม|ฉัน|เรา|หนู|เจ้าของ|ผู้ใช้/iu;
const kin = "friend|wife|husband|partner|girlfriend|boyfriend|son|daughter|child|mother|father|mom|dad|brother|sister|cousin|boss|manager|colleague|coworker|doctor|lawyer|broker|neighbou?r|client|customer|patient|employee|tenant|landlord|teacher";
const street = String.raw`\b\d[\d/]{0,6}[a-z]?,?\s+(?:[\p{L}.'’]+\s+){0,3}(?:street|st|road|rd|avenue|ave|lane|ln|drive|boulevard|blvd|soi|moo)\b`;
// "I live at ...", "she lives at 12 Main Street" and "my house is 12 Main Street" give a home. "Which animal lives at the North Pole?", "which hotel should I
// stay at?" and "who lives at 10 Downing Street?" do not.
const home = new RegExp(String.raw`(?<!\b(?:can|could|should|would|do|did|may|might) )\b(?:i|we|owner|user|${kin})\b(?:['’]m| am| are| is)?(?: \w+)?\s+(?:live|living|reside)s? at\b|\b(?:(?<!\b(?:who|anyone|anybody) )(?:live|living|reside)s?|(?:i|we|he|she|they)(?:['’](?:m|re|s|ll)| am| are| is| will)? stay(?:s|ing)?|(?:my|our|his|her|their|owner['’]s|user['’]s)\s+(?:\w+\s+)?(?:home|house|apartment|condo|flat|place))\b[^\n.?!]{0,20}?${street}|(?<!\b(?:ip|mac|web|e-?mail) )\baddress(?: is\b|\s*:)|บ้านเลขที่|ที่อยู่[^\n]{0,20}?(?:คือ|:)|(?:บ้าน|คอนโด)(?:ของ)?(?:ผม|ฉัน|เรา|หนู|เจ้าของ|ผู้ใช้)?\s*อยู่[^\n]*(?:ซอย|ซ\.|ถนน|ถ\.|หมู่|\d)`, "iu");
// Jit phrases a remembered fact itself, so memory also needs the shape of an address and of a secret.
const rememberedPlace = /\b(?:home|house|lives?)\b[^\n]*\b(?:condo\w*|apartment|village|soi|street|road|moo)\b|\b(?:home )?address\b|\d\/\d+\s*(?:หมู่|ม\.|ซ|ถ|soi|moo)|\b\d{1,5}\s+(?:[\p{L}.]+\s+){0,3}(?:street|st|road|rd|avenue|ave|lane|soi|moo)\b|ที่อยู่|(?:บ้าน|คอนโด|พัก|อาศัย)[^\n]*(?:ซอย|ซ\.|ถนน|ถ\.|หมู่)/iu;
const rememberedSecret = /\b(?:secret(?:ly)?|confidential|password|passcode|pin|otp)\b|ความลับ|รหัส/iu;
/** The owner calls the matter itself secret, so the whole message stays in Jit. */
const declared = /\b(?:this|it|that|these|which)(?: is|['’]s| are) (?:strictly |very |all )?(?:a secret|secret|confidential|private)\b|\bkeep (?:it|this|that|them) (?:a )?(?:secret|confidential|private|between us)\b|\b(?:do not|don['’]?t|never) (?:tell|share|disclose|reveal) (?:anyone|anybody|others|it|this|that|them|a soul)\b|\btell (?:nobody|no[ -]one)\b|\bno(?:body|[ -]one)(?: else)? (?:should|must|can|may) know\b|\bbetween you and me\b|\b(?:just|strictly|only) between us\b|\boff the record\b|\b(?:my|our|his|her|their) (?:private|confidential|secret|internal)\b(?! (?:key|pool|room|beach|villa|network|server|repo))|\bconfidential\s*:|เป็นความลับ|ความลับของ(?:ผม|ฉัน|เรา|หนู|บริษัท|ลูกค้า)|(?:อย่า|ห้าม)(?:เอาไป)?(?:บอก|เปิดเผย|แชร์|เล่า)(?:ให้)?(?:ใคร|คนอื่น)|(?:อย่า|ห้าม|ไม่อยาก)ให้(?:ใคร|คนอื่น)รู้|(?:ข้อมูล|เรื่อง|เอกสาร)(?:ส่วนตัว|ลับ|ภายใน)(?:ของ|นะ|ห้าม|อย่า)/iu;

/** A sentence that states a credential, a contact detail or a home address. Every telling word in it is refused. */
function closedSentence(sentence: string, remembered = false): boolean {
  return forbiddenQuery(sentence.replace(/https?:\/\/\S+|\s+/giu, " ")) || home.test(sentence) || owned.test(sentence) && ownedValue.test(sentence) ||
    remembered && (declared.test(sentence) || rememberedPlace.test(sentence) || rememberedSecret.test(sentence));
}

const segmenter = new Intl.Segmenter("th", { granularity: "word" });
const segments = (text: string) => [...segmenter.segment(text.toLowerCase())].filter(part => part.isWordLike).map(part => part.segment);
const tokens = (text: string) => text.match(/[\p{L}\p{M}\p{N}](?:[\p{L}\p{M}\p{N}._-]*[\p{L}\p{M}\p{N}])?/gu) ?? [];
const words = (text: string) => new Set([...segments(text), ...tokens(text).map(token => token.toLowerCase())]);
const sentences = (text: string) => text.split(/\n+|(?<=[.!?])\s+/u).filter(part => part.trim());
// General words that say nothing about the owner, also when they appear in private text. Every other word of a private text is refused.
const common = new Set(("the and for with from that this these those what when where which who how why has have had was were are not but you your yours " +
  "can could will would should may might must about into than then them they their there here also more most some any all one two three new now use used uses using get got give " +
  "make made need needs want wants like likes know find found look see show tell say said ask asked answer answers question questions being been does did done " +
  "before after again between during over under only other others another each every both few many much very just still already always never often same such own " +
  "best better good top great bad well news latest recent recently current currently today tomorrow yesterday week weeks month months year years day days hour hours minute minutes time times date dates " +
  "price prices cost costs cheap expensive rate rates compare comparison versus review reviews guide list official website site online free open closed near nearby around local national international world global " +
  "country city place places people person company business market store shop buy sell sale number name type types kind size small large big long short high low fast slow easy simple quick full part parts " +
  "first second last next old early late update updates version release change changes difference problem problems issue issues fix solution help info information data report research result results fact facts " +
  "reason cause causes effect effects benefit benefits risk risks safe safety rule rules requirement requirements plan plans service services support product products model feature features standard average total percent " +
  "home house address street road soi door code phone email thai thailand english asia usa api cli csv pdf html json sql url faq jit owner user prefers prefer preference " +
  "ของ และ ที่ ใน เป็น มี ให้ ได้ ไม่ จะ กับ วัน นี้ นั้น อยู่ จาก แต่ หรือ ว่า แล้ว มาก ช่วย ต้อง ควร อะไร เท่าไหร่ เท่าไร อย่างไร ยังไง ไหน ทำ ใช้ ไป มา คือ การ ความ " +
  "วันนี้ พรุ่งนี้ เมื่อวาน ตอนนี้ ล่าสุด ปัจจุบัน ปีนี้ เดือน เดือนนี้ สัปดาห์ เวลา ข่าว ราคา ค่า บาท ถูก แพง ดี ดีที่สุด ที่สุด เปรียบเทียบ เทียบ รีวิว วิธี แนะนำ ข้อมูล ประเทศ ไทย ประเทศไทย จังหวัด เมือง ร้าน สถานที่ ใกล้ แถว " +
  "บ้าน ซอย ถนน ประตู รหัส ที่อยู่ เบอร์ อีเมล ลูกค้า เพื่อน ลูกชาย ลูกสาว ทั้งหมด ใหม่ เก่า เล็ก ใหญ่ เปิด ปิด ซื้อ ขาย คน คำ ถาม ตอบ คำถาม คำตอบ อื่น บาง ทุก หลาย เพราะ เพื่อ ถ้า ยัง เคย กำลัง ขึ้น ลง เข้า ออก ก่อน หลัง เดียว สอง แบบ เรื่อง ชื่อ ด้วย เลย นะ ครับ ค่ะ อีก ทาง ตาม ต่อ โดย ซึ่ง เมื่อ เช่น หน่อย บอก หา ดู ชอบ อยาก").split(" "));

/** Every word of a closed text that could tell something about it. Case never matters. */
function tellingWords(text: string): string[] {
  return [...words(text), ...people(text, true)].filter(word => [...word].length > 2 && !common.has(word) && !cityName(word) && !/^(?:19|20|25)\d\d$/.test(word));
}

// Lowercase on purpose: "my brother Nok" is a person, "Brother HL-L2350" is a printer.
const relative = new RegExp(String.raw`(?<!\b(?:e-?mail|mail|ftp|ssh|http|vpn|api|git|web|sql|desktop|password|package|file|task|window|download) )\b(?:${kin})\b,?((?:\s+(?:who|is|was|called|named))*)\s+(\p{L}[\p{L}\p{M}'’-]*)(?:\s+(\p{Lu}[\p{L}\p{M}'’-]*))?`, "gu");
const stated = new RegExp(String.raw`\b(?:[Mm]y|[Oo]ur|[Hh]is|[Hh]er|[Oo]wner['’]s|[Uu]ser['’]s|(?:${kin})['’]s)\s+(?:full |real |first |last |nick)?name\s+is\s+(\p{L}[\p{L}\p{M}'’-]*)(?:\s+(\p{Lu}[\p{L}\p{M}'’-]*))?`, "gu");
const kinThai = "แฟน|ภรรยา|เมีย|สามี|ลูกชาย|ลูกสาว|ลูก|พ่อ|แม่|พี่ชาย|พี่สาว|น้องชาย|น้องสาว|พี่|น้อง|เพื่อนร่วมงาน|เพื่อน|หัวหน้า|เจ้านาย|ลูกน้อง|หมอ|ทนาย|โบรกเกอร์|ลูกค้า|คนไข้|ผู้ป่วย|พนักงาน|ผู้เช่า";
const mineThai = "(?:ของ)?(?:ผม|ฉัน|เรา|หนู)";
const statedThai = new RegExp(String.raw`(?:(?:${kinThai})(?:${mineThai}|เขา|เธอ|คนโต|คนเล็ก)?|ผม|ฉัน|หนู|เจ้าของ|ผู้ใช้)\s*ชื่อ(?:เล่น|จริง|ว่า|คือ)?\s*([^\n]{2,60})|(?:${kinThai})${mineThai}\s*(?:คือ|:)?\s*(?=\p{Lu})([^\n]{2,60})`, "gu");
const titledThai = new Set(["คุณ", "นาย", "นาง", "นางสาว", "พี่", "น้อง", "ดร"]);
// "พี่" and "น้อง" also stand before a pet, a colleague or a verb: "น้องแมวไม่กินข้าว", "พี่ที่ทำงาน", "พี่ปวดหลัง".
const untitled = new Set("หมา แมว สุนัข กระต่าย นก ปลา ที่ เขา ปวด เจ็บ แพ้ กิน ชอบ อยาก ไม่ จะ ขอ เป็น ต้อง".split(" "));
const titled = /\b(?:Mr|Mrs|Ms|Miss|Khun|Dr|Prof)\.?\s+(\p{Lu}[\p{L}\p{M}'’-]*)(?:\s+(\p{Lu}[\p{L}\p{M}'’-]*))?/gu;

/** The start of a name in running text: two Latin words, or a Thai run with its first parts, because a dictionary splits a Thai name in odd places. */
function nameAt(text: string): string[] {
  const latin = /^[\p{Script=Latin}][\p{Script=Latin}\p{M}\d'’-]*(?:\s+\p{Lu}[\p{Script=Latin}\p{M}\d'’-]*)?/u.exec(text);
  if (latin) return latin[0].split(/\s+/);
  const run = /^[\p{Script=Thai}]{2,40}/u.exec(text)?.[0] ?? "", parts = segments(run).slice(0, 4);
  return parts.map((_, i) => parts.slice(0, i + 1).join("")).filter(part => part.length > 3);
}
/**
 * Names of private people and customers: a name beside a word such as "my client", or after "named". Memory and earlier
 * messages also count a title. The latest message does not, because a title there often belongs to a public person.
 */
function people(text: string, titles: boolean): string[] {
  const found: (string | undefined)[] = [];
  for (const [, link = "", first = "", second] of text.matchAll(relative))
    if (/called|named/.test(link) || /^\p{Lu}/u.test(first)) found.push(first, second);
  for (const [, first, second] of text.matchAll(stated)) found.push(first, second);
  for (const [, named, beside] of text.matchAll(statedThai)) found.push(...nameAt((named ?? beside)!));
  if (titles) {
    for (const [, first, second] of text.matchAll(titled)) found.push(first, second);
    for (const part of segmenter.segment(text)) if (titledThai.has(part.segment)) {
      const rest = text.slice(part.index + part.segment.length).replace(/^[.\s]+(?:หมอ)?|^หมอ/u, "");
      if (!/^(?:พี่|น้อง)$/u.test(part.segment) || !untitled.has(segments(rest)[0] ?? "")) found.push(...nameAt(rest));
    }
  }
  return found.flatMap(name => name ? [name.toLowerCase().replace(/['’]s$/u, "")] : []).filter(name => [...name].length > 1 && !common.has(name) && !cityName(name));
}

/** Lines that the owner quotes or forwards, and long quotations. They can hold the words of somebody else. */
const quotation = /^\s*>.*$|"[^"]{60,}"|“[^”]{60,}”/gmu;
/** Split a message into the owner's own text and what it quotes. A short quotation and a code block are the owner's own: a shop name, or the error to search for. */
function split(message: string): { own: string; quoted: string[] } {
  const block = /```[\s\S]*?```|~~~[\s\S]*?~~~/gu, prose = message.replace(block, "\n");
  return { own: [prose.replace(quotation, "\n"), ...message.match(block) ?? []].join("\n").replace(/["“”]/gu, ""), quoted: prose.match(quotation) ?? [] };
}

interface Readable { subject: string | null; links: string[]; open: string[]; closed: string[] }
/** The sentences of an owner message that may lend words to a search, and those that may not. Null when it starts no search. */
function readable(message: string): Readable | null {
  const text = ownerInstructionText(message), topic = publicSubject(message), secret = declared.test(text), { own, quoted } = split(message);
  const mayLeave = (part: string) => !secret && !closedSentence(part);
  const parts = sentences(own), open = parts.filter(mayLeave), closed = [...parts.filter(part => !open.includes(part)), ...quoted];
  // The whole message is a subject only when nothing in it must stay in Jit. A fixed topic holds none of its words.
  const subject = topic === text && (closed.length || people(own, false).length) ? null : topic;
  if (!subject && (offline.test(message) || writing.test(text) || referencesWorkingView(text) || greeting.test(text) && text.length < 40)) return null;
  // Only a link outside quotations and code blocks was typed by the owner.
  const links = sentences(text).filter(mayLeave).flatMap(part => part.match(/https:\/\/[^\s<>"'\x60\[\]()]+/giu) ?? []).map(link => link.replace(/[.,;:!?]+$/, ""));
  return subject || open.length ? { subject, links: [...new Set(links)].slice(0, 4), open, closed } : null;
}

/** Text that the answering model can see. Only everyday words of it may reach a public search. */
export interface PrivateContext { memory: string | null; history: readonly { role: string; text: string }[] }
/** `subject` is safe to send as it is. `check` returns the reason when a query that the model wrote must not leave. */
export interface SearchScope { subject: string | null; links: string[]; check(query: string, context: PrivateContext): string | null }

/** Decide from the owner's latest message whether this turn may read the public web. The model cannot widen it. */
export function searchScope(message: string): SearchScope | null {
  const latest = readable(message);
  if (!latest) return null;
  const { subject, links, open, closed } = latest;
  return {
    subject,
    links,
    check(query, { memory, history }) {
      if (forbiddenQuery(query)) return "The query looks like it holds a credential, a link, an email address or a long number.";
      // What the owner typed in this message is the question, except the names and closed sentences in it.
      const typed = words([...open, ...subject ? [subject] : []].join("\n")), asked = new Set(typed);
      const named = new Set(open.flatMap(part => people(part, false))), hidden = new Set(closed.flatMap(tellingWords));
      let turnClosed = false;
      for (const { role, text } of history) {
        if (role === "owner") {
          const earlier = readable(text), { quoted } = split(text);
          // A greeting starts no search, but it hides nothing either.
          turnClosed = quoted.length > 0 || (earlier ? !earlier.open.length : !greeting.test(text));
          for (const word of words([...turnClosed ? [] : earlier?.open ?? [], earlier?.subject ?? ""].join("\n"))) asked.add(word);
          if (!turnClosed) for (const word of (earlier?.closed ?? []).flatMap(tellingWords)) hidden.add(word);
        }
        for (const part of turnClosed ? [text] : sentences(role === "owner" ? split(text).own : text)) {
          if (turnClosed || closedSentence(part)) for (const word of tellingWords(part)) hidden.add(word);
          else if (role === "owner") for (const name of people(part, true)) if (!typed.has(name)) named.add(name);
        }
      }
      for (const part of sentences(memory ? memoryText(memory) : "")) {
        if (closedSentence(part, true)) for (const word of tellingWords(part)) hidden.add(word);
        else for (const name of people(part, true)) if (!typed.has(name)) named.add(name);
      }
      const used = words(query), text = query.toLowerCase();
      const found = [...new Set([...named, ...[...hidden].filter(word => !asked.has(word))])]
        .filter(word => used.has(word) || /\p{Script=Thai}{4}/u.test(word) && text.includes(word));
      return found.length ? "Leave out these private words: " + found.slice(0, 8).join(", ") + "." : null;
    },
  };
}

function memoryText(memory: string): string {
  try {
    const leaves = (value: unknown): string[] => typeof value === "string" ? [value] :
      value && typeof value === "object" ? Object.values(value).flatMap(leaves) : [];
    return leaves(JSON.parse(memory)).join("\n");
  } catch { return memory; }
}
