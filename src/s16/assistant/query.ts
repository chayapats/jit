import { ownerInstructionText } from "../../s15/conversation/intent";
import { greeting, offline, publicSubject, referencesWorkingView, writing } from "./lookup";

/** Never part of a search, wherever the words came from. The public reader refuses the same text. */
export const forbiddenQuery = /[\u0000-\u001f@]|:\/\/|\b(?:bearer|password|token|secret|sk-[a-z\d-]+|gh[pousr]_\w+|github_pat_\w+)\b|\d{7,}|(?:\d[ .-]?){9,}|[a-z0-9]{24}/iu;
const privateMatter = /\b(?:passwords?|passcode|otp|2fa|bearer|secret|private|confidential|patients?|salary|passport|employees?|customers?)\b|รหัสผ่าน|ส่วนตัว|ความลับ|พนักงาน|ผู้ป่วย|เงินเดือน|เลขบัตร|ชื่อจริง|ข้อมูลภายใน|เอกสารภายใน/iu;
// These words are private only when they belong to somebody.
const sharedMatter = /\b(?:address|phone|emails?|contacts?|accounts?|clients?|invoices?|token|pin|internal|personal|notes?|contract)\b|ที่อยู่|เบอร์|รหัส|บัญชี|ลูกค้า|ใบแจ้งหนี้|สัญญา|โทรศัพท์/iu;
const owned = /\b(?:my|our|mine|ours|his|her|their|i|we)\b|['’]s\b|ของ(?:เขา|เธอ|บริษัท|ลูกค้า)|(?<!ทรง|เส้น|ตัด|ย้อม|สระ|ทำ|ดัด|ยืด|ปลูก)ผม(?!ร่วง|บาง|หงอก|หยิก|สั้น|ยาว)|ฉัน|เรา|หนู/iu;
// Talk about people around the owner, or something to remember. In an earlier message this alone makes the whole exchange private.
const personal = /\b(?:me|us|remember|friends?|wife|husband|partner|sons?|daughters?|child|children|kids?|mother|father|mom|dad|parents?|brother|sister|boss|colleagues?|doctor|lawyer|broker|neighbou?rs?)\b|จำไว้|จำว่า|แฟน|ภรรยา|สามี|ลูกชาย|ลูกสาว|พ่อ|แม่|พี่|น้อง|เพื่อน|หัวหน้า|หมอ|ทนาย/iu;
const isPrivate = (sentence: string) => privateMatter.test(sentence) || forbiddenQuery.test(sentence.replace(/https?:\/\/\S+/giu, " ")) ||
  sharedMatter.test(sentence) && owned.test(sentence);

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
  "thai thailand english asia usa api cli csv pdf html json sql url faq jit owner user prefers prefer preference " +
  "ของ และ ที่ ใน เป็น มี ให้ ได้ ไม่ จะ กับ วัน นี้ นั้น อยู่ จาก แต่ หรือ ว่า แล้ว มาก ช่วย ต้อง ควร อะไร เท่าไหร่ เท่าไร อย่างไร ยังไง ไหน ทำ ใช้ ไป มา คือ การ ความ " +
  "วันนี้ พรุ่งนี้ เมื่อวาน ตอนนี้ ล่าสุด ปัจจุบัน ปีนี้ เดือน เดือนนี้ สัปดาห์ เวลา ข่าว ราคา ค่า บาท ถูก แพง ดี ดีที่สุด ที่สุด เปรียบเทียบ เทียบ รีวิว วิธี แนะนำ ข้อมูล ประเทศ ไทย ประเทศไทย จังหวัด เมือง ร้าน สถานที่ ใกล้ แถว " +
  "ทั้งหมด ใหม่ เก่า เล็ก ใหญ่ เปิด ปิด ซื้อ ขาย คน คำ ถาม ตอบ คำถาม คำตอบ อื่น บาง ทุก หลาย เพราะ เพื่อ ถ้า ยัง เคย กำลัง ขึ้น ลง เข้า ออก ก่อน หลัง เดียว สอง แบบ เรื่อง ชื่อ ด้วย เลย นะ ครับ ค่ะ อีก ทาง ตาม ต่อ โดย ซึ่ง เมื่อ เช่น หน่อย บอก หา ดู ชอบ อยาก").split(" "));

/** Names, numbers and identifiers, also a Thai name that a dictionary splits in odd places. */
function identifiers(text: string): string[] {
  const found = tokens(text).filter(token => /\p{Lu}/u.test(token) && token.length > 2 || /\p{L}[._-]\p{L}/u.test(token) ||
    (token.match(/\d/g)?.length ?? 0) > 2 && !/^(?:19|20|25)\d\d$/.test(token)).map(token => token.toLowerCase());
  // Keep the whole run and its first parts, and match them as text.
  for (const [, run] of text.matchAll(/(?:คุณ|นางสาว|นาย|นาง|น้อง|ชื่อ)\s*([\p{Script=Thai}]{3,40})/gu)) {
    const [first = "", second = ""] = segments(run!);
    found.push(...new Set([run!, first, first + second].filter(part => part.length > 3)));
  }
  return found;
}
/** Every word of a private text that could tell something about it. Case never matters. */
function privateWords(text: string): string[] {
  return [...words(text), ...identifiers(text)].filter(word => [...word].length > 2 && !common.has(word) && !/^(?:19|20|25)\d\d$/.test(word));
}

/** The sentences of an owner message that may lend words to a search, and those that may not. Null when it starts no search. */
function readable(message: string): { text: string; subject: string | null; open: string[]; closed: string[] } | null {
  const text = ownerInstructionText(message), subject = publicSubject(message);
  if (!text || !subject && (offline.test(message) || writing.test(text) || referencesWorkingView(text) || greeting.test(text) && text.length < 40)) return null;
  const parts = sentences(text), open = parts.filter(part => !isPrivate(part)), closed = parts.filter(isPrivate);
  return subject || open.length ? { text, subject, open, closed } : null;
}

/** Text that the answering model can see and that must not reach a public search. */
export interface PrivateContext { memory: string | null; history: readonly { role: string; text: string }[] }
/** `subject` is safe to send as it is. `check` returns the reason when a query that the model wrote must not leave. */
export interface SearchScope { subject: string | null; links: string[]; check(query: string, context: PrivateContext): string | null }

/** Decide from the owner's latest message whether this turn may read the public web. The model cannot widen it. */
export function searchScope(message: string): SearchScope | null {
  const latest = readable(message);
  if (!latest) return null;
  const { subject, open, closed } = latest;
  return {
    subject,
    links: [...new Set(open.flatMap(part => part.match(/https:\/\/[^\s<>"'\x60\[\]()]+/giu) ?? []).map(link => link.replace(/[.,;:!?]+$/, "")))].slice(0, 4),
    check(query, { memory, history }) {
      if (forbiddenQuery.test(query)) return "The query looks like it holds a credential, a link, an address or a long number.";
      const allowed = words([...open, ...subject ? [subject] : []].join("\n")), blocked = new Set(closed.flatMap(privateWords));
      // An earlier exchange lends the owner's words only when all of it was public. Otherwise it lends the subject that Jit
      // itself would have sent, and every other word of the message and of its answer is private.
      let publicTurn = false;
      for (const item of history) {
        if (item.role === "owner") {
          const earlier = readable(item.text);
          publicTurn = !!earlier && !earlier.closed.length && earlier.text === item.text.trim() && !owned.test(item.text) && !personal.test(item.text);
          for (const word of words(publicTurn ? item.text : earlier?.subject ?? "")) allowed.add(word);
        }
        if (!publicTurn) for (const word of privateWords(item.text)) blocked.add(word);
      }
      if (memory) for (const word of privateWords(memoryText(memory))) blocked.add(word);
      const used = words(query), text = query.toLowerCase();
      const found = [...blocked].filter(word => !allowed.has(word) && (used.has(word) || /\p{Script=Thai}{4}/u.test(word) && text.includes(word)));
      return found.length ? "These words come from private context: " + found.slice(0, 8).join(", ") + "." : null;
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
