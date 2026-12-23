import { namedVmCsv } from "./csv-export";
import { canonical, digest } from "../../s15/conversation/validation";
import { copy } from "../client/copy";
import { AppError } from "../../errors";
import { ownerInstructionText } from "../../s15/conversation/intent";
import type { ConversationTools, ResearchTools } from "../../s15/conversation/types";

const polite = /^(?:(?:please|can you|could you|help me),?\s+|(?:ช่วย|กรุณา)\s*)+/iu;
const place = /^(?:(?:in|on|inside)\s+(?:(?:the|my|our|this)\s+)?(?:working\s+)?(?:vm|cli|command line|terminal|workspace|shell|sandbox|computer)\b|(?:ใน|บน)\s*(?:vm|cli|terminal|workspace|shell|sandbox|เครื่องทำงาน|เทอร์มินัล))(?:\s*(?:ของ(?:ผม|ฉัน|เรา|จิต)|นี้))?[\s,:]*/iu;
/** Only the current owner's affirmative workspace instruction can admit a guest.
 *  The model chooses operations after admission. An inspection never gets a shell.
 */
export function workspaceTask(message: string): "inspect" | "execute" | null {
  const text = ownerInstructionText(message).replace(polite, "");
  // The place may come first. Only the verb test skips it. Every exclusion below still reads the whole text.
  const order = text.replace(place, "").replace(polite, "");
  if (!text || /\b(?:unless|if|when|don't|do not|don’t|never|without|explain|suggest|recommend|draft|translate|example|how to)\b|อย่า|ห้าม|ไม่ต้อง|ยังไม่|ไม่ให้|ถ้า|หาก|อธิบาย|ตัวอย่าง|แนะนำ|แปล(?!ง)|วิธี/iu.test(text)) return null;
  const guest = /\b(?:vm|cli|command line|terminal|workspace|shell|sandbox|working computer)\b|เครื่องทำงาน|เทอร์มินัล/iu.test(text);
  if (guest && namedVmCsv(message)) return "execute";
  if (guest && /^(?:inspect|check|read|list|search|find|show|review)\b|^(?:ตรวจ|ดู|อ่าน|แสดง|หา|ค้น)/iu.test(order)) return "inspect";
  if (!guest && /\b(?:script for|screenplay|sales script|video script|dress code|coupon code|access code|promo code)\b|บทพูด|วิดีโอ|บทละคร/iu.test(text)) return null;
  const computing = /\b(?:python3?|javascript|typescript|node(?:\.js)?|bash|bun|code|script|program|tests?|command|pytest|npm|rust|golang)\b|โค้ด|โปรแกรม|สคริปต์|คำสั่ง|ทดสอบ/iu.test(text);
  if ((guest || computing) && /^(?:run|execute|build|implement|create|edit|write|fix|debug|test|compile|install|use|calculate|compute|process|benchmark)\b|^(?:รัน|เรียกใช้|เขียน|สร้าง|แก้|ทดสอบ|คอมไพล์|ติดตั้ง|ใช้|คำนวณ|ประมวลผล)/iu.test(order)) return "execute";
  return null;
}

/** Short-circuit only an independently admitted CLI task with no possible display target. */
export function cliOnly(message: string): boolean {
  const text = ownerInstructionText(message);
  return !/https?:\/\/|\b(?:desktop|screen|screenshot|display|computer use|browser|window|website|webpage|tab|game|keyboard|mouse|calculator|visual(?:ly)?|gui|click|press|scroll|drag|play|sign in|login)\b|หน้าจอ|เดสก์ท็อป|เบราว์เซอร์|เว็บไซต์|เว็บเพจ|แท็บ|เกม|แป้นพิมพ์|เมาส์|หน้าต่าง|เครื่องคิดเลข|คลิก|กดปุ่ม|ลาก|เข้าสู่ระบบ/iu.test(text);
}

/** A UI instruction cannot fall through to general guest shell access on a routing miss. */
export function requiresDisplay(message: string): boolean {
  const text = ownerInstructionText(message);
  return /\b(?:computer use|(?:working|current) (?:screen|desktop|browser)|on (?:the |my )?(?:desktop|screen)|visually|game|puzzle)\b|บนหน้าจอ|หน้าจอปัจจุบัน|เกม/iu.test(text) &&
    /\b(?:click|press|play|navigate|scroll|drag|operate|control|move|select|interact|solve|type|open)\b|คลิก|กด|เล่น|เลื่อน|ลาก|ควบคุม|ขยับ|เลือก|พิมพ์|เปิด/iu.test(text);
}

/** Recognize only a direct interpreter with one literal script. A chain,
 * wrapper, substituted command, echo or masked exit cannot attest Python.
 */
export function directPython(command: string): boolean {
  const body = /^(?:\/usr\/bin\/)?python3(?: -[ISBu]+)? (.+)$/s.exec(command.trim())?.[1];
  if (!body) return false;
  if (/^-c (?:'[^']+'|"[^"$\\\x60]+")$/s.test(body)) return true;
  const script = /^(?:- )?<<\s*(['"])([A-Za-z_]\w{0,31})\1\n([\s\S]+)\n\2$/.exec(body);
  return !!script && !script[3]!.split("\n").includes(script[2]!);
}

/** Keep the start and the end. A compiler, a test runner and a stack trace put the reason last. */
function excerpt(text: string, head: number, tail: number): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= head + tail) return text;
  return bytes.subarray(0, head).toString("utf8").replace(/\uFFFD+$/, "") + `\n[${bytes.length - head - tail} bytes left out. Narrow the command to see them.]\n` +
    bytes.subarray(bytes.length - tail).toString("utf8").replace(/^\uFFFD+/, "");
}

/** Expose only core tools from the currently leased guest. No host shell, browser or controller filesystem. */
export function workspaceTools(port: ConversationTools, mode: "inspect" | "execute", message: string): ResearchTools {
  const task = ownerInstructionText(message);
  const t = copy(/\p{Script=Thai}/u.test(message) ? "th" : "en");
  const tests = /\b(?:run|execute|rerun)\b.{0,50}\b(?:tests?|pytest|vitest|jest)\b|(?:รัน|เรียกใช้).{0,20}(?:เทสต์|เทส|ทดสอบ|tests?)/iu.test(task);
  const run = tests || /^(?:(?:please|can you|could you)\s+|ช่วย|กรุณา)*(?:run\b|execute\b|รัน|เรียกใช้)/iu.test(task);
  const writeRequested = /\b(?:write|edit|create|save|update)\b.{0,60}(?:\bfile\b|[\w-]+\.\w+)|(?:เขียน|แก้|สร้าง|บันทึก)ไฟล์/iu.test(task);
  const outputs = new Set(Array.from(task.matchAll(
    /(?:\b(?:create|save|write|edit|update|export)\b|สร้าง|บันทึก|เขียน|แก้ไข|ส่งออก)\s*(?:(?:a |the )?file\s+(?:named\s+)?|ไฟล์\s*)?(?:\.\/)?([\w-]+(?:\.[\w-]+)*\.[a-z0-9]{1,10})\b(?!\.?[\w/-])/giu),
    m => m[1]!));
  const named = namedVmCsv(message);
  if (named) outputs.add(named);
  const changes = new Map<string, { text?: string; hunks?: string[] }>();
  // Each payload that already ran, with its tool. A later change makes an earlier command or whole-file write worth sending again.
  const effects = new Map<string, string>();
  let python = false;
  let acted = false, ran = false, passed = false, failed = false, verifiedFile = false;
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
    checks() {
      const checks: import("../../s15/conversation/types").HarnessCheck[] = [];
      if (verifiedFile && !changes.size) checks.push("file_readback");
      if (passed) checks.push("test_exit");
      else if (ran && !failed) {
        checks.push("command_exit");
        if (python) checks.push("python_exit");
      }
      return checks;
    },
    completionHold: () => port.completionHold?.() ?? null,
    close: () => port.close(), cancel: () => port.cancel(),
    tools: tools.map(({ definition, access }) => ({
      access,
      ...(access === "read" ? { delegateRead: true as const } : {}),
      definition: { ...definition, async execute(value, context) {
        if (!current || uncertain || active) throw new AppError("outside_scope");
        current();
        const name = definition.name;
        const args = value as Record<string, unknown>;
        const mutating = access !== "read";
        // Duplicate calls may carry different Codex RPC IDs. Never redispatch the same payload.
        const key = mutating ? digest(canonical([name, value])) : "";
        if (mutating) {
          if (effects.has(key)) return { isError: true, content: "Already attempted, and nothing changed since. The earlier result still applies. Change a file or the command before you run it again." };
          effects.set(key, name);
        }
        active = true;
        try {
          const result = await definition.execute(value, context);
          current();
          // The public guest adapter returns typed metadata. stdout is never a command status.
          const info = result.details as { exitCode?: number; timedOut?: boolean; truncated?: boolean;
            resolvedPath?: string; startLine?: number; lineCount?: number; hunks?: { newText: string }[] } | undefined;
          const path = info?.resolvedPath;
          if (name === "bash") {
            // A later command invalidates earlier test proof. Never infer runner success from stdout.
            passed = false;
            ran = false;
            python = false;
          }
          if (name === "bash" && (info?.exitCode !== 0 || info.timedOut)) {
            failed = true;
            const outcome = info?.timedOut ? "It timed out." : typeof info?.exitCode === "number" ? `Exit code ${info.exitCode}.` : "";
            return { isError: true, content: excerpt(result.content, 1500, 4500) + "\nCommand did not succeed. " + outcome + " Inspect the cause before changing the approach." };
          }
          if (result.isError && mutating) {
            failed = true;
            // A write replaces the whole file, so the same one is safe to send again after the model removed the cause.
            if (name === "write") effects.delete(key);
          }
          if (!result.isError) {
            observed = true;
            if (mutating) {
              acted = true; failed = false;
              // Edit, test, edit, test is ordinary work. An edit keeps its key: the same hunk never fits twice.
              for (const [done, tool] of effects) if (done !== key && tool !== "edit") effects.delete(done);
            }
            if (name === "bash") {
              ran = true;
              // Recognize a direct runner only, also from one named folder. Echoing a command or appending '|| true' is not proof.
              const cmd = String(args.command).trim();
              python = directPython(cmd);
              const runner = /^(?:cd [\w./-]+ && )?(?:((?:cargo|go) test|python3? -m unittest|(?:python3? -m )?pytest)|(?:bun|npm|pnpm|yarn) test|(?:npx )?(?:vitest|jest))(?: [\w./:=@-]+)*$/u.exec(cmd);
              // These flags start no test. `-v` prints more for the first group and the version for the others.
              if (runner) passed = !info?.truncated && !/(?:^|\s)(?:--(?:help|version|dry-run|listTests|list|collect-only|showConfig|passWithNoTests)|-[hV])(?:\s|=|$)/u.test(cmd) && (!!runner[1] || !/\s-v(?:\s|$)/u.test(cmd));
            }
            if (name === "write" || name === "edit") {
              passed = false;
              if (!path) throw new AppError("result_unavailable");
              if (typeof args.path === "string") outputs.delete(args.path.replace(/^\.\//, ""));
              changes.set(path, name === "write" ? { text: String(args.content) } :
                { hunks: info?.hunks?.map(h => h.newText) ?? [] });
              return { content: result.content + "\nRead this file back with read before reporting completion." };
            }
            if (name === "read" && path && changes.has(path) && info?.startLine === 1 && !info.truncated) {
              const actual = info.lineCount === 0 ? "" : result.content.split("\n").map(line => line.replace(/^ *\d+\|/, "")).join("\n");
              const expected = changes.get(path)!;
              if (expected.text !== undefined ? expected.text.replace(/\r\n/g, "\n").replace(/\n$/, "") === actual :
                  expected.hunks?.length && expected.hunks.every(part => part && actual.includes(part))) {
                changes.delete(path);
                verifiedFile = true;
              }
            }
          }
          const text = result.content;
          return { ...result, content: name === "bash" ? excerpt(text, 4000, 6000) || "(no output)" : Buffer.byteLength(text) > 10000 ?
            Buffer.from(text).subarray(0, 10000).toString("utf8").replace(/\uFFFD+$/, "") + "\n[Truncated. Narrow the request.]" : text || "(empty)" };
        } catch (error) {
          if (access !== "read") uncertain = true;
          throw error;
        } finally { active = false; }
      } },
    })),
    finish(raw) {
      current?.();
      if (active || uncertain) throw new AppError("reconciliation_required");
      if (!observed && !failed) throw new AppError("result_unavailable");
      if (failed || mode === "execute" && (!acted || run && !ran || tests && !passed || writeRequested && !verifiedFile || outputs.size) || changes.size)
        return { text: t(changes.size || outputs.size ? "s16.verify.readback" : "s16.verify.execution"), partial: true };
      if (/^\[PARTIAL\]/i.test(raw.trim())) return {text:raw.trim().slice(9).trim() || t("s16.verify.execution"), partial:true};
      return { text: raw, partial: false };
    },
  };
}
