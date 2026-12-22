import { AppError } from "../../errors";
import { ownerInstructionText } from "../../s15/conversation/intent";
import type { ConversationTools, ResearchTools } from "../../s15/conversation/types";
import { vmScreenFrame, vmScreenInput, type VmScreenDevice, type VmScreenInput } from "../../s15/vm/screen";
import type { ScreenAgentTicket } from "../computers/screen";

type Operation = "click" | "scroll" | "type" | "key";
type VisualTask = { actions: Operation[]; literal?: string };
/** Host-only operations on the current working screen. */
export type VisualPort = { frame(): Promise<Uint8Array>; send(input: VmScreenInput): Promise<void | false> };
const refusal = () => { throw new AppError("desktop_unavailable"); };

/** Explicit working-screen requests only. Browser and protected operations have separate admission paths. */
export function visualTask(message: string): VisualTask | null {
  const text = ownerInstructionText(message);
  if (!/^(?:(?:please|can you|could you)\s+|(?:ช่วย|ลอง|กรุณา)\s*)*(?:use computer use\b|computer use\b|(?:look at|inspect|read|show|describe|check|click|scroll|type|press|use)\b.*\b(?:screen|desktop)\b|(?:ใช้|ดู|อ่าน|ตรวจ|อธิบาย|คลิก|เลื่อน|พิมพ์|กด).*?(?:computer use|หน้าจอ|จอ VM|เดสก์ท็อป))/iu.test(text)) return null;
  const typing = /(?:\btype\s+|พิมพ์\s*)(["“]([ -~]{1,180})["”])/iu.exec(message);
  const plain = typing ? message.replace(typing[1]!, " ").trim() : message.trim();
  if (text !== plain || /https?:|\b(?:if|unless|without|don't|never|not|browser|website|login|log in|account|password|otp|captcha|2fa|secret|token|pay|purchase|buy|card|delete|send|post|publish|deploy|submit|terminal|shell|provider|credential)\b|ห้าม|ไม่ต้อง|อย่า|ถ้า|หาก|เบราว์เซอร์|เว็บ|ล็อกอิน|เข้าสู่ระบบ|รหัส|บัญชี|ยืนยัน|จ่าย|ซื้อ|ชำระ|บัตร|ส่ง|โพสต์|ลบ|เทอร์มินัล/iu.test(message)) return refusal();
  const actions: Operation[] = [];
  if (/\bclick\b|คลิก/iu.test(text)) actions.push("click");
  if (/\bscroll\b|เลื่อน/iu.test(text)) actions.push("scroll");
  if (/\bpress\b|กดปุ่ม/iu.test(text)) actions.push("key");
  if (/\btype\b|พิมพ์/iu.test(text)) {
    const literal = typing?.[2];
    if (!literal || /[@\x22]|(?:\d[ .-]?){6}|[a-z\d_-]{24}/iu.test(literal)) return refusal();
    actions.push("type");
    return { actions, literal };
  }
  return { actions };
}

/** Tie every frame and input to one placement and one screen generation. Never retain a ticket across model waits. */
export function visualPort(device: VmScreenDevice, options: {
  ticket(): ScreenAgentTicket; check(): void; input(): void; output(): void; signal: AbortSignal;
}): VisualPort {
  let lastFrame: string | undefined;
  const fingerprint = (frame: Uint8Array) => Bun.CryptoHasher.hash("sha256", frame, "hex");
  async function operate<T>(fn: (check: () => void) => Promise<T>) {
    options.check();
    const ticket = options.ticket();
    const check = () => { options.check(); ticket.current(); options.signal.throwIfAborted(); };
    try {
      check();
      if (await device.unavailable()) return refusal();
      check();
      const result = await fn(check);
      check();
      return result;
    } finally { ticket.end(); }
  }
  return {
    frame: () => operate(async check => {
      const frame = vmScreenFrame(await device.capture(options.signal));
      check(); options.output();
      lastFrame = fingerprint(frame);
      return frame;
    }),
    send: input => operate(async check => {
      const validated = vmScreenInput(input);
      const previous = lastFrame;
      lastFrame = undefined;
      if (!previous || fingerprint(vmScreenFrame(await device.capture(options.signal))) !== previous) return false as const;
      check();
      options.input(); check();
      await device.send(validated);
    }),
  };
}

/** Compress controller-generated frames into a single dynamic image item. Pixels never enter text evidence or memory. */
async function picture(png: Uint8Array) {
  for (const [width, quality] of [[960, 65], [800, 50], [640, 35], [480, 25]] as const) {
    const height = width * 5 / 8;
    const jpeg = await new Bun.Image(png).resize(width, height).jpeg({ quality }).toBuffer();
    if (jpeg.byteLength <= 21000) return { width, height, url: "data:image/jpeg;base64," + jpeg.toString("base64") };
  }
  throw new AppError("output_limit");
}

/** Each frame admits at most one matching action. A final observation is required after input. */
export function visualTools(port: ConversationTools, task: VisualTask, message: string): ResearchTools {
  const device = port.visual;
  if (!device) return refusal();
  let guard: (() => void) | undefined, busy = false, uncertain = false;
  let frame = 0, width = 0, observed = false, sent = 0;
  const images: string[] = [];
  const allowed = ["screenshot", ...task.actions];
  const remaining = new Set(task.actions);
  const denied = () => ({ content: "Operation outside the current screen request or stale frame. Observe again.", isError: true });
  const keys = ["up", "down", "left", "right", "tab", "esc", "backspace", "spc"];
  return {
    bind(check) { guard = check; }, images: () => images.splice(0),
    effectsKnown: () => !busy && !uncertain,
    async cancel() { images.length = 0; await port.cancel(); },
    async close() { images.length = 0; await port.close(); },
    tools: [{ access: "reversible_write", evidenceContent: () => "Working screen observation or input",
      definition: { name: "computer_use", effect: "mutating", execution: "exclusive",
        description: "Observe the working VM screen first. Use pixels in the returned image and the latest frame number. Each action consumes that frame. Type inserts only the exact owner-supplied literal. Never interact with protected, external or sensitive operations. Observe again after each input.",
        inputSchema: { type: "object", additionalProperties: false, required: ["action"], properties: {
          action: { type: "string", enum: allowed }, frame: { type: "integer" }, x: { type: "integer" }, y: { type: "integer" },
          delta: { type: "integer", minimum: -5, maximum: 5 }, key: { type: "string", enum: keys },
        } },
        async execute(value) {
          if (!guard || busy || uncertain || !value || typeof value !== "object" || Array.isArray(value)) return denied();
          guard();
          const arg = value as Record<string, unknown>, { action, x, y, delta, key } = arg;
          if (typeof action !== "string" || !allowed.includes(action)) return denied();
          const shape = (...fields: string[]) => Object.keys(arg).sort().join() === ["action", ...fields].sort().join();
          busy = true;
          try {
            if (action === "screenshot") {
              if (!shape() || frame >= 5) return denied();
              const shot = await picture(await device.frame());
              guard();
              width = shot.width; observed = true; images.push(shot.url);
              return { content: JSON.stringify({ frame: ++frame, width, height: shot.height }) };
            }
            if (!observed || arg.frame !== frame || sent >= 4 || !remaining.has(action as Operation)) return denied();
            let input: VmScreenInput;
            if (action === "click" || action === "scroll") {
              if (!shape("frame", "x", "y", ...(action === "scroll" ? ["delta"] : [])) ||
                typeof x !== "number" || typeof y !== "number" || !Number.isInteger(x) || !Number.isInteger(y) ||
                x < 0 || y < 0 || x >= width || y >= width * 5 / 8) return denied();
              const point = { x: Math.floor(x * 1280 / width), y: Math.floor(y * 1280 / width) };
              if (action === "click") input = { kind: "click", ...point, button: "left", double: false };
              else {
                if (typeof delta !== "number" || !Number.isInteger(delta) || !delta || Math.abs(delta) > 5) return denied();
                input = { kind: "scroll", ...point, delta };
              }
            } else if (action === "type" && task.literal && shape("frame")) input = { kind: "text", text: task.literal };
            else if (action === "key" && shape("frame", "key") && typeof key === "string" && keys.includes(key) &&
              ownerInstructionText(message).toLowerCase().split(/[^a-z]+/).includes(key)) input = { kind: "key", keys: [key] };
            else return denied();
            vmScreenInput(input);
            observed = false;
            uncertain = true;
            const delivered = await device.send(input);
            guard();
            uncertain = false;
            if (delivered === false) return denied();
            sent++;
            remaining.delete(action as Operation);
            return { content: "Input sent. Take a fresh screenshot to check the result." };
          } finally { busy = false; }
        } } }],
    finish(text) {
      guard?.();
      if (!observed || busy || uncertain || !frame || remaining.size) throw new AppError("desktop_incomplete");
      return { text, partial: false };
    },
  };
}
