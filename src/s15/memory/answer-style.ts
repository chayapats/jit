import type { MemoryClaim } from "./types";

type Style = "short" | "bullets" | "detailed" | "default";

/** Only a complete, explicit owner preference can select a presentation style. */
export function answerStyle(text: string): Style | null {
  const value = text.trim().replace(/[.!]+$/, "").replace(/\s+/g, " ");
  const en = /^(?:i (?:like|prefer) |(?:from now on,? |always )(?:please )?(?:give me |use |reply in )?)(short answers|brief answers|concise replies|bullet points|bullets|detailed answers|the default style)$/i.exec(value);
  if (en) {
    const style = en[1]!.toLowerCase();
    return style.startsWith("bullet") ? "bullets" : style.startsWith("detailed") ? "detailed" :
      style.startsWith("the default") ? "default" : "short";
  }
  const th = /^(?:(?:ผม|ฉัน|เรา)(?:ชอบ(?:คำตอบ|ให้ตอบ)|อยากให้ตอบ|ต้องการให้ตอบ)|(?:จากนี้|ต่อไป|ต่อจากนี้)(?:นี้)?(?:ขอให้|ช่วย)?ตอบ)(สั้นๆ?|กระชับ|แบบกระชับ|เป็นข้อๆ?|ละเอียด|แบบละเอียด|แบบปกติ)(?:นะ)?(?:ครับ|ค่ะ|คะ)?$/u.exec(value.replaceAll(" ", ""));
  if (!th) return null;
  const style = th[1]!;
  return style.includes("ข้อ") ? "bullets" : style.includes("ละเอียด") ? "detailed" : style.includes("ปกติ") ? "default" : "short";
}

/** Examine only the already scoped memory packet. No lookup, model call or raw text interpolation. */
export function rememberedStyle(section: string | undefined): Style | null {
  if (!section) return null;
  let packet: { authority?: string; claims?: MemoryClaim[] };
  try { packet = JSON.parse(section); } catch { return null; }
  if (packet?.authority !== "none" || !Array.isArray(packet.claims)) return null;
  let time = -1, selected: Style | null = null;
  for (const claim of packet.claims) {
    if (claim?.contract !== "s15-memory-claim/v1" || claim.authority !== "none" || claim.kind !== "fact" ||
        claim.confirmation !== "owner_stated" || claim.lifecycle !== "active" || claim.category !== "preference" ||
        !Number.isSafeInteger(claim.createdAt) || typeof claim.text !== "string" || claim.createdAt <= time) continue;
    const style = answerStyle(claim.text);
    if (style) { selected = style; time = claim.createdAt; }
  }
  return selected;
}
