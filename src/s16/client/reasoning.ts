import type { ChatChoice, ChatModel } from "./chat-models";

/**
 * Pick one advertised pair before Send. No provider call, quota change or tool selection.
 * A manual choice, including a stale one, must reach the ordinary eligibility check intact.
 */
export function suggestedChoice(models: readonly ChatModel[], manual: ChatChoice | undefined,
  message: string, files: number, priorPartial: boolean): ChatChoice | undefined {
  if (manual) return manual;
  const base = models[0];
  if (!base?.efforts.length) return;
  const text = message.replace(/^\s*>.*$/gm, "").replace(/```[\s\S]*?```|"[^"]*"|“[^”]*”/g, " ");
  const compare = /\b(?:compare|assess|analyze|analyse|research|review|audit|investigate|reconcile)\b|เปรียบเทียบ|เทียบ|วิเคราะห์|วิจัย|ตรวจสอบ|ค้นคว้า/iu.test(text);
  const output = files > 0 || /\b(?:report|spreadsheet|document|presentation|csv|pdf)\b|เอกสาร|รายงาน|ตาราง/iu.test(text);
  const engineering = /\b(?:debug|refactor|implement|migration|regression|architecture|concurrency|rollback)\b|แก้บั๊ก|ออกแบบระบบ|ย้ายข้อมูล/iu.test(text);
  const verification = /\b(?:tests?|verify|validate|cross-check|sources|risks?)\b|ทดสอบ|ตรวจซ้ำ|ยืนยันผล|แหล่งข้อมูล|ความเสี่ยง/iu.test(text);
  const repair = priorPartial && /\b(?:continue|retry|fix|again|recheck)\b|ทำต่อ|อีกครั้ง|ตรวจใหม่|แก้ต่อ/iu.test(text);
  const depth = /\b(?:thoroughly|in depth|carefully|deeply)\b|ละเอียด|เชิงลึก|รอบคอบ/iu.test(text);
  const short = /\b(?:quickly|briefly|quick answer)\b|ตอบเร็ว|คร่าวๆ|สั้นๆ/iu.test(text);
  // A computational plan with live visual feedback needs both spatial and algorithmic reasoning.
  const visualPlan = /\b(?:screen|desktop|computer use|puzzle|game)\b|หน้าจอ|เกม|ปริศนา/iu.test(text) &&
    /\b(?:plan|solve|shortest|fewest|optimi[sz]e)\b|วางแผน|สั้นที่สุด|น้อยที่สุด/iu.test(text) &&
    /\b(?:click|press|play|moves|tiles|computer use)\b|คลิก|กดปุ่ม|เล่น|ขยับ/iu.test(text);
  const score = 3 * Number(visualPlan) + Number(compare) + Number(output) + Number(files > 1) + 2 * Number(engineering) +
    Number(verification) + Number(repair) + Number(depth) + Number(text.length > 2000);
  const level = short ? 0 : Math.min(score, 3);
  const heavy = models.find(item => item.model.endsWith("-astra"));
  const candidates = level === 3 && heavy ? [heavy, base] : [base];
  for (const item of candidates) {
    for (const effort of ["low","medium","high","xhigh"].slice(0, level + 1).reverse()) {
      if (item !== base && effort !== "high" && effort !== "xhigh") continue;
      if (effort === "xhigh" && !(depth || repair) || !item.efforts.includes(effort)) continue;
      return { model: item.model, effort };
    }
  }
  return { model: base.model, effort: base.efforts[0]! };
}
