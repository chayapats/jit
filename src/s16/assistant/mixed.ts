import { AppError } from "../../errors";
import { ownerInstructionText } from "../../s15/conversation/intent";
import type { ConversationTools, ResearchTools } from "../../s15/conversation/types";
import { statusChoice, type ComputerPlan } from "./computer-plan";
import { visualTools } from "./computer-use";
import { workspaceTools } from "./workspace";
import { screenCommand } from "./screen-command";
import { copy } from "../client/copy";

const terminal = /\b(?:cli|bash|shell|command line|terminal|vm workspace)\b|เทอร์มินัล|บรรทัดคำสั่ง/iu;
const file = /(?:\b(?:create|write|save|update|edit|export)\b|สร้าง|เขียน|บันทึก|แก้ไข|ส่งออก)[^.!?\n]{0,75}(?:\bfile\b|ไฟล์|[\w-]+\.[a-z0-9]{1,10}\b)/iu;
const forbidden = /\b(?:unless|if|when|before you start|only after|don't|don’t|not|no|never|avoid|skip|without|explain|example|suggest|pretend|hypothetical|translate|how to|instead of|rather than|manually|manual only|screen only|clicks only|downloadable|attached|attachment|url|website|browser|login|password|token|secret|otp|sign in|publish|send|deploy|pay|delete|approve|subagent)\b|:\/\/|อย่า(?!ง)|ห้าม|ไม่(?:ต้อง|ใช้|ให้)|ถ้า|หาก|เมื่อ|สมมติ|อธิบาย|ตัวอย่าง|วิธี|รหัส|ล็อกอิน|เข้าสู่ระบบ|อนุมัติ|เบราว์เซอร์|เว็บไซต์|ดาวน์โหลด|ไฟล์แนบ/iu;

/** Explicit current-message execution in the working VM takes priority over a generic report phrase. */
export function vmDeliverable(message: string) {
  const text = ownerInstructionText(message);
  return /^(?:(?:please|can you|could you)\s+|ช่วย|กรุณา)*(?:run|execute|use|process|build|write|create|รัน|ใช้|ประมวลผล|สร้าง|เขียน)/iu.test(text) &&
    (terminal.test(text) || /\b(?:vm|workspace)\b|เครื่องทำงาน/iu.test(text)) && file.test(text) && !forbidden.test(text);
}

/** The classifier can only narrow an explicit request for both local surfaces. */
export function mixedTask(message: string) {
  const owner = ownerInstructionText(message);
  const choice = statusChoice(message);
  // The only allowed conditional is a choice between two literals. Only
  // affirmative steps before that choice can select an additional capability.
  const text = choice ? owner.split(/\bif\b|ถ้า|หาก/iu,1)[0]! : owner;
  if (choice && forbidden.test(owner.replace(/\bif\b|ถ้า|หาก/iu,""))) return null;
  if (!/^(?:(?:please|can you|could you)\s+|ช่วย|กรุณา|ลอง)*(?:(?:run|execute|use|process|compute|calculate|solve|check|read|inspect|compare|analyze|analyse|open|start|create|write)\b|รัน|ใช้|อ่าน|ตรวจ|ทำ|เปิด|คำนวณ|วิเคราะห์|สร้าง|เขียน)/iu.test(text) ||
      forbidden.test(text) || !/\b(?:computer use|working screen|desktop|on screen|visible screen|current screen|calculator)\b|หน้าจอ|เดสก์ท็อป|เครื่องคิดเลข/iu.test(text)) return null;
  const writes = file.test(text);
  const explicit = /(?:\b(?:use|run|via|execute|using|through|in|with|from|switch to|return to|back to|alternate)\s+(?:(?:the|vm|working|guest|python3?|computer use and)\s+){0,4}(?:cli|bash|shell|terminal|command line)\b|(?:ใช้|รัน|ผ่าน|ด้วย|สลับ|กลับไป|บน)\s*(?:python3?\s*)?(?:cli|bash|shell|terminal|เทอร์มินัล|บรรทัดคำสั่ง))/iu.test(text);
  if (!explicit && !(writes && /\b(?:vm|workspace|python3?)\b|เครื่องทำงาน/iu.test(text))) return null;
  return { writes };
}

/** One guest, one lease, one budget. Shell I/O is sealed before evaluating any model input. */
export function mixedTools(port: ConversationTools, plan: ComputerPlan, message: string): ResearchTools {
  const intent = mixedTask(message);
  if (!intent || plan.url !== null || !port.visual?.current || !["observe", "control"].includes(plan.mode))
    throw new AppError("outside_scope");
  if (plan.mode === "observe" && /\b(?:click|press|type|drag|scroll|append)\b|คลิก|กดปุ่ม|พิมพ์|ลาก|เลื่อน/iu.test(ownerInstructionText(message)))
    throw new AppError("material_ambiguity");
  const current = () => port.visual!.current!();
  const screen = visualTools(port, plan, message, true);
  const t = copy(/\p{Script=Thai}/u.test(message) ? "th" : "en");
  const cli = workspaceTools(port, "execute", message);
  let busy = false, pending = false, closed = false, viewed = false, executed = false;
  let remaining = 0, bytes = 0, time = () => 0;
  const outputs = new Set(Array.from(ownerInstructionText(message).matchAll(
    /(?:\b(?:create|save|write|edit|update|export)\b|สร้าง|บันทึก|เขียน|แก้ไข|ส่งออก)\s*(?:(?:a |the )?file\s+(?:named\s+)?|ไฟล์\s*)?(?:\.\/)?([\w-]+\.[a-z0-9]{1,10})\b/giu),
    m => m[1]!));
  const guarded = (tool: ConversationTools["tools"][number], visual: boolean) => {
    const d = tool.definition;
    const bash = d.name === "bash";
    const { delegateRead: _, ...base } = tool;
    return { ...base, definition: { ...d, ...(bash ? {
      description: "Run one short foreground Bash command in the working VM. Read-only working directory and system binaries. No GUI, network, installers, background jobs, private data or writes. Use python3 -c or a short heredoc for computation. Use write then read for files when available.",
      inputSchema: { type: "object", additionalProperties: false, required: ["command"], properties: { command: {type:"string",minLength:1,maxLength:8192} } },
    } : {}), async execute(value: unknown, context: Parameters<typeof d.execute>[1]) {
      if (busy || closed || pending || !screen.effectsKnown() || !cli.effectsKnown()) throw new AppError("harness_fenced");
      if (remaining <= 0 || time() <= (bash ? 12000 : 3000) || bytes < (visual ? 24576 : 10240))
        throw new AppError("harness_budget_exhausted");
      remaining--;
      context.signal?.throwIfAborted();
      current();
      let args = value;
      if (bash) {
        const command = value && typeof value === "object" && Object.keys(value).length === 1 && Object.hasOwn(value, "command")
          ? screenCommand((value as { command: unknown }).command) : null;
        if (!command) return { content: "Supply one bounded non-sensitive command.", isError: true };
        args = { command, timeout: 8000 };
      }
      busy = true;
      try {
        const result = await d.execute(args, context);
        context.signal?.throwIfAborted();
        current();
        if (closed) throw new AppError("harness_fenced");
        const text = String(result.content);
        bytes -= Buffer.byteLength(text);
        if (visual) {
          pending = screen.inputHeld();
          if (!result.isError && !pending) viewed = true;
        } else {
          if (bash) executed = !result.isError;
          if (!result.isError && (d.name === "write" || d.name === "edit")) {
            const path = (value as { path?: unknown })?.path;
            if (typeof path === "string") outputs.delete(path.replace(/^\.\//, ""));
          }
        }
        return result;
      } finally { busy = false; }
    } } };
  };
  const terminalTools = cli.tools.filter(tool => ["bash","read","ls","find","grep",...(intent.writes ? ["write","edit"] : [])].includes(tool.definition.name));
  if (!terminalTools.some(tool => tool.definition.name === "bash") || intent.writes && !terminalTools.some(tool => tool.definition.name === "write"))
    throw new AppError("tool_unavailable");
  return {
    tools: [...screen.tools.map(tool => guarded(tool,true)), ...terminalTools.map(tool => guarded(tool,false))],
    bind(guard) { screen.bind(guard); cli.bind(guard); },
    screenBudget(count, size, clock) {
      remaining = count; bytes = size; time = clock;
      screen.screenBudget!(count, size, clock);
    },
    images() {
      const frames = screen.images();
      bytes -= Buffer.byteLength(JSON.stringify(frames));
      return frames;
    },
    effectsKnown: () => !busy && screen.effectsKnown() && cli.effectsKnown(),
    completionHold: () => screen.completionHold?.() ?? null,
    async close() { closed = true; await screen.close(); },
    async cancel() { closed = true; await screen.cancel(); },
    checks: () => [...new Set([...screen.checks!(), ...cli.checks!()])],
    finish(raw) {
      if (!this.effectsKnown()) throw new AppError("reconciliation_required");
      current();
      if (!viewed && !pending) return { partial:true, text:t("s16.verify.screen") };
      const visible = screen.finish(raw);
      if (pending || visible.partial) return visible;
      if (!executed) return { partial:true, text:t("s16.verify.execution") };
      if (intent.writes && (outputs.size || !cli.checks!().includes("file_readback"))) return { partial:true, text:t("s16.verify.readback") };
      return cli.finish(raw);
    },
  };
}
