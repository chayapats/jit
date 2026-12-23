import { ownerInstructionText } from "../../s15/conversation/intent";
import { greeting, offline, publicSubject, referencesWorkingView, writing } from "./lookup";

/** Never part of a search, wherever the words came from. The public reader refuses the same text. */
export const forbiddenQuery = /[\u0000-\u001f@]|:\/\/|\b(?:bearer|password|token|secret|sk-[a-z\d-]+|gh[pousr]_\w+|github_pat_\w+)\b|\d{7,}|(?:\d[ .-]?){9,}|[a-z0-9]{24}/iu;
const privateMatter = /\b(?:passwords?|passcode|otp|2fa|bearer|secret|private|confidential|patients?|salary|passport|employees?|customers?)\b|รหัสผ่าน|ส่วนตัว|ความลับ|พนักงาน|ผู้ป่วย|เงินเดือน|เลขบัตร|ชื่อจริง|ข้อมูลภายใน|เอกสารภายใน/iu;
// These words are private only when they belong to somebody.
const sharedMatter = /\b(?:address|phone|emails?|contacts?|accounts?|clients?|invoices?|token|pin|internal|personal|notes?|contract)\b|ที่อยู่|เบอร์|รหัส|บัญชี|ลูกค้า|ใบแจ้งหนี้|สัญญา|โทรศัพท์/iu;
const owned = /\b(?:my|our|mine|ours|his|her|their|i|we)\b|['’]s\b|ของ(?:ฉัน|ผม|เรา|หนู|เขา|เธอ|บริษัท|ลูกค้า)|(?:^|\s)(?:ผม|ฉัน|เรา|หนู)/iu;
const isPrivate = (sentence: string) => privateMatter.test(sentence) || forbiddenQuery.test(sentence.replace(/https?:\/\/\S+/giu, " ")) ||
  sharedMatter.test(sentence) && owned.test(sentence);

const segmenter = new Intl.Segmenter("th", { granularity: "word" });
const segments = (text: string) => [...segmenter.segment(text.toLowerCase())].filter(part => part.isWordLike).map(part => part.segment);
const tokens = (text: string) => text.match(/[\p{L}\p{M}\p{N}](?:[\p{L}\p{M}\p{N}._-]*[\p{L}\p{M}\p{N}])?/gu) ?? [];
const words = (text: string) => new Set([...segments(text), ...tokens(text).map(token => token.toLowerCase())]);
const sentences = (text: string) => text.split(/\n+|(?<=[.!?])\s+/u).filter(part => part.trim());
// Words that say nothing about the owner, also when they appear in private text.
const common = new Set(("the and for with from that this these those what when where which who how why has have had was were are not but you your " +
  "can could will would should about into than then them they there here also more most some any all one two new now use used using get " +
  "thai thailand english asia usa api cli csv pdf html json sql url faq jit owner user prefers " +
  "ของ และ ที่ ใน เป็น มี ให้ ได้ ไม่ จะ กับ วัน นี้ นั้น อยู่ จาก แต่ หรือ ว่า แล้ว มาก ช่วย ต้อง ควร อะไร เท่าไหร่ อย่างไร ยังไง ไหน ทำ ใช้ ไป มา คือ การ ความ").split(" "));

/** Names, numbers and identifiers. Ordinary words of a private text tell little about it. */
function identifiers(text: string): string[] {
  const found = tokens(text).filter(token => /\p{Lu}/u.test(token) && token.length > 2 || /\p{L}[._-]\p{L}/u.test(token) ||
    (token.match(/\d/g)?.length ?? 0) > 2 && !/^(?:19|20|25)\d\d$/.test(token)).map(token => token.toLowerCase());
  // A dictionary splits Thai names in odd places. Keep the whole run and its first parts, and match them as text.
  for (const [, run] of text.matchAll(/(?:คุณ|นางสาว|นาย|นาง|น้อง|ชื่อ)\s*([\p{Script=Thai}]{3,40})/gu)) {
    const [first = "", second = ""] = segments(run!);
    found.push(...new Set([run!, first, first + second].filter(part => part.length > 3)));
  }
  return found;
}
function privateWords(text: string): string[] {
  return sentences(text).flatMap(sentence => isPrivate(sentence) ? [...words(sentence)].filter(word => [...word].length > 2) : identifiers(sentence))
    .filter(word => !common.has(word));
}

/** Text that the answering model can see and that must not reach a public search. */
export interface PrivateContext { memory: string | null; history: readonly { role: string; text: string }[] }
/** `subject` is safe to send as it is. `check` returns the reason when a query that the model wrote must not leave. */
export interface SearchScope { subject: string | null; links: string[]; check(query: string, context: PrivateContext): string | null }

/** Decide from the owner's latest message whether this turn may read the public web. The model cannot widen it. */
export function searchScope(message: string): SearchScope | null {
  const text = ownerInstructionText(message), subject = publicSubject(message);
  if (!text || !subject && (offline.test(message) || writing.test(text) || referencesWorkingView(text) || greeting.test(text) && text.length < 40)) return null;
  const parts = sentences(text), open = parts.filter(part => !isPrivate(part)), closed = parts.filter(isPrivate);
  if (!subject && !open.length) return null;
  return {
    subject,
    links: [...new Set(open.flatMap(part => part.match(/https:\/\/[^\s<>"'\x60\[\]()]+/giu) ?? []).map(link => link.replace(/[.,;:!?]+$/, "")))].slice(0, 4),
    check(query, { memory, history }) {
      if (forbiddenQuery.test(query)) return "The query looks like it holds a credential, a link, an address or a long number.";
      const allowed = words([...open, ...subject ? [subject] : []].join("\n")), blocked = new Set(closed.flatMap(privateWords));
      let openTurn = false;
      for (const item of history) {
        if (item.role === "owner") {
          openTurn = publicSubject(item.text) !== null;
          if (openTurn) for (const word of words(item.text)) allowed.add(word);
        }
        // An answer to a public question was already built from public words. Every other exchange stays private.
        if (!openTurn) for (const word of privateWords(item.text)) blocked.add(word);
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
