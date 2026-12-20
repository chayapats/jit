import { AppError } from "../../errors";
import { ownerInstructionText } from "../../s15/conversation/intent";
import type { ConversationTools, ResearchTools } from "../../s15/conversation/types";

/** Only the current owner's affirmative workspace instruction can admit a guest.
 *  The model chooses operations after admission. An inspection never gets a shell.
 */
export function workspaceTask(message: string): "inspect" | "execute" | null {
  const text = ownerInstructionText(message).replace(/^(?:(?:please|can you|could you|help me)\s+|(?:ช่วย|กรุณา)\s*)+/iu, "");
  if (!text || /\b(?:unless|if|when|don't|do not|don’t|never|without|explain|suggest|recommend|draft|translate|example|how to)\b|อย่า|ห้าม|ไม่ต้อง|ยังไม่|ไม่ให้|ถ้า|หาก|อธิบาย|ตัวอย่าง|แนะนำ|แปล|วิธี/iu.test(text)) return null;
  const guest = /\b(?:vm|terminal|workspace|shell|sandbox|working computer)\b|เครื่องทำงาน|เทอร์มินัล/iu.test(text);
  if (guest && /^(?:inspect|check|read|list|search|find|show|review)\b|^(?:ตรวจ|ดู|อ่าน|แสดง|หา|ค้น)/iu.test(text)) return "inspect";
  if (!guest && /\b(?:script for|screenplay|sales script|video script|dress code|coupon code|access code|promo code)\b|บทพูด|วิดีโอ|บทละคร/iu.test(text)) return null;
  const computing = /\b(?:python3?|javascript|typescript|node(?:\.js)?|bash|bun|code|script|program|tests?|command|pytest|npm|rust|golang)\b|โค้ด|โปรแกรม|สคริปต์|คำสั่ง|ทดสอบ/iu.test(text);
  if ((guest || computing) && /^(?:run|execute|build|implement|create|edit|write|fix|debug|test|compile|install|use|calculate|compute)\b|^(?:รัน|เรียกใช้|เขียน|สร้าง|แก้|ทดสอบ|คอมไพล์|ติดตั้ง|ใช้|คำนวณ)/iu.test(text)) return "execute";
  return null;
}

/** Expose only core tools from the currently leased guest. No host shell, browser or controller filesystem. */
export function workspaceTools(port: ConversationTools, mode: "inspect" | "execute"): ResearchTools {
  const reads = new Set(["ls", "find", "grep", "read"]);
  const writes = new Set(["write", "edit", "bash"]);
  let current: (() => void) | undefined;
  let active = false, observed = false, uncertain = false;
  const tools = port.tools.filter(({ definition, access }) =>
    access === "read" && reads.has(definition.name) ||
    mode === "execute" && access === "reversible_write" && writes.has(definition.name));
  if (!tools.length) throw new AppError("desktop_unavailable");
  return {
    bind(guard) { current = guard; }, images: () => [],
    effectsKnown: () => !active && !uncertain,
    completionHold: () => port.completionHold?.() ?? null,
    close: () => port.close(), cancel: () => port.cancel(),
    tools: tools.map(({ definition, access }) => ({
      access,
      ...(access === "read" ? { delegateRead: true as const } : {}),
      definition: { ...definition, async execute(value, context) {
        if (!current || uncertain || active) throw new AppError("outside_scope");
        current();
        active = true;
        try {
          const result = await definition.execute(value, context);
          current();
          if (!result.isError) observed = true;
          const text = result.content;
          const clipped = Buffer.byteLength(text) > 10000;
          return { ...result, content: clipped ? Buffer.from(text).subarray(0, 10000).toString("utf8") + "\n[Truncated. Narrow the request.]" : text || "(empty)" };
        } catch (error) {
          if (access !== "read") uncertain = true;
          throw error;
        } finally { active = false; }
      } },
    })),
    finish(raw) {
      current?.();
      if (!observed || active || uncertain) throw new AppError("result_unavailable");
      return { text: raw, partial: false };
    },
  };
}
