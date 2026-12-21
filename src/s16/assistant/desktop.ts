import { approvedWebsiteOrigin, websiteSensitiveOnly } from "../../s15/browser/sites";
import { containsCredential } from "../../security/credentials";
import { AppError } from "../../errors";
import { ownerInstructionText } from "../../s15/conversation/intent";
import type { ConversationTools, ResearchTools } from "../../s15/conversation/types";
import { copy } from "../client/copy";
import type { ComputerPlan } from "./computer-plan";
import { screenShortfall, visualTools } from "./computer-use";
import { nativeTask, nativeTools, type NativeTask } from "./native";

type Task = { url: string | null; inputs: string[]; native?: NativeTask };
const condition = /\b(?:if|unless|when|don't|don’t|not|never|without|how to|how do|explain|pretend)\b|อย่า|ห้าม|ไม่ต้อง|ถ้า|หาก|เมื่อ|วิธี|สมมติ/iu;
const start = /^(?:(?:please|can you|could you)\s+|ช่วย|กรุณา|ลอง|ไป)*(?:open|visit|navigate to|browse|go to|use|read|summari[zs]e|check|click|type|select|fill|submit|เปิด|เข้า|ใช้|อ่าน|ดู|สรุป|ตรวจ|คลิก|กด|พิมพ์|กรอก)(?:\s|(?<=\p{Script=Thai}))/iu;
const desktop = /\b(?:(?:the|your|working|current) (?:working )?(?:desktop|browser)|(?:open|opened|active|current) tab|(?:in|on) (?:my |the )?(?:browser|desktop))\b|เดสก์ท็อป|เบราว์เซอร์|แท็บที่เปิด|แท็บปัจจุบัน|หน้าเว็บที่เปิด/iu;
const operations = [
  ["click", /\b(?:click|press)\b|คลิก|กดปุ่ม/iu],
  ["type", /\b(?:type|fill|enter)\b|กรอก|พิมพ์/iu],
  ["select", /\bselect\b|เลือกเมนู|เลือกตัวเลือก/iu],
  ["submit", /\bsubmit\b|ส่งแบบฟอร์ม/iu],
] as const;

/** Compatibility for browser-only compositions and hand-backs created before model selection. */
export function desktopTask(message: string): Task | null {
  const native = nativeTask(message);
  if (native) return { url: null, inputs: [], native };
  const instruction = ownerInstructionText(message);
  if (condition.test(instruction) || !start.test(instruction)) return null;
  const links: string[] = instruction.match(/https?:\/\/[^\s<>"`]+/giu) ?? [];
  if (!links.length) {
    const host = /^(?:(?:please|can you|could you)\s+|ช่วย|กรุณา)*(?:open |visit |go to |เปิด(?:เว็บไซต์|เว็บ)?\s*|เข้าเว็บ\s*)((?:[a-z0-9-]+\.)+[a-z]{2,})(?:\s|$)/iu.exec(instruction)?.[1];
    if (host) links.push("https://" + host);
    else if (!desktop.test(instruction)) return null;
  }
  if (links.length > 1) return null;
  let url: string | null = null;
  if (links[0]) {
    try {
      const target = new URL(links[0].replace(/[.,!?)]+$/, ""));
      if (target.username || target.password || target.protocol !== "https:" || target.search || target.hash || target.port ||
          !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(target.hostname) || /\.(?:internal|home|local|localhost|lan|test)$/i.test(target.hostname) || /\b(?:token|reset|invite|logout|unsubscribe|delete)\b/i.test(target.pathname)) return null;
      url = target.href;
    } catch { return null; }
  }
  const order = instruction.replace(/https?:\/\/\S+/giu, "");
  return { url, inputs: operations.filter(([, pattern]) => pattern.test(order)).map(([name]) => name) };
}

// Keep every bit of a target ID. Never substitute a stable ordinal or a page label.
function compactTarget(id: string) {
  return Buffer.from(id.slice(3), "hex").toString("base64url");
}

// Charge the complete serialized projection, including JSON escapes. Avoid throwing
// away half of a long table just because a few bytes exceed the adapter ceiling.
function fitObservation(row: { text: string; elements: unknown[]; truncated?: boolean }) {
  const ceiling = 15000;
  if (Buffer.byteLength(JSON.stringify(row)) <= ceiling) return;
  row.truncated = true;
  const original = row.text;
  row.text = "";
  while (row.elements.length && Buffer.byteLength(JSON.stringify(row)) > ceiling - 512) row.elements.pop();
  const available = ceiling - Buffer.byteLength(JSON.stringify(row));
  if (available < 0) throw new AppError("output_limit");
  let left = 0, right = original.length;
  while (left < right) {
    const mid = Math.ceil((left + right) / 2);
    if (Buffer.byteLength(JSON.stringify(original.slice(0, mid).toWellFormed())) - 2 <= available) left = mid;
    else right = mid - 1;
  }
  row.text = original.slice(0, left).toWellFormed();
}

/** Only an already admitted, owner-supplied public path can be cited.
 * Never quote redirects, form locations or URLs taken from page/model text. */
function requestedSource(instruction: string, url: string): boolean {
  if (!/\b(?:source link|link to (?:the )?source|cite (?:the )?(?:page|source)|include (?:the )?(?:url|link))\b|\u0e2d\u0e49\u0e32\u0e07(?:\u0e2d\u0e34\u0e07)?\u0e25\u0e34\u0e07\u0e01\u0e4c|\u0e02\u0e2d\u0e25\u0e34\u0e07\u0e01\u0e4c/iu.test(instruction) ||
      /\b(?:not|no|never|without|omit|avoid)\b|\u0e2b\u0e49\u0e32\u0e21|\u0e44\u0e21\u0e48\u0e15\u0e49\u0e2d\u0e07/iu.test(instruction)) return false;
  if (!/^https:\/\/[a-z0-9.-]+\/(?:[a-z0-9._-]{1,40}\/){0,8}[a-z0-9._-]{0,40}$/i.test(url) || containsCredential(url)) return false;
  const target = new URL(url);
  if (!instruction.split(/[\s<>]+/u).some(token => [url, ...(target.pathname === "/" ? [target.origin] : [])].includes(token.replace(/[,.!]$/, "")))) return false;
  try {
    return approvedWebsiteOrigin(url) === target.origin && !websiteSensitiveOnly(target.origin) &&
      !/(?:login|private|account|secret|token|password|auth|session|invite|reset|logout|unsubscribe|delete|[a-z0-9]{24})/i.test(target.pathname);
  } catch { return false; }
}

/** The desktop harness can operate only the placed desktop. Shell and file definitions never cross this boundary. */
export function desktopTools(port: ConversationTools, message: string, resumed: boolean, plan?: ComputerPlan): ResearchTools {
  if (plan?.mode === "observe" || plan?.mode === "control") {
    if (resumed) throw new AppError("desktop_unavailable");
    return visualTools(port, plan, message);
  }
  const native = plan?.mode === "app" ? nativeTask(message, true) : null;
  if (plan?.mode === "app" && !native) throw new AppError("desktop_unavailable");
  const task: Task | null = plan ? { url: plan.url, inputs: plan.mode === "operate" ? ["click", "type", "select", "submit"] : [],
    ...(native ? { native } : {}) } : desktopTask(message);
  if (task?.native) {
    if (resumed) throw new AppError("desktop_unavailable");
    return nativeTools(port, task.native, message);
  }
  const browser = port.tools.find(tool => tool.definition.name === "computer_browser");
  if (!task || !browser || browser.access !== "reversible_write") throw new AppError("desktop_unavailable");
  const t = copy(/\p{Script=Thai}/u.test(message) ? "th" : "en");
  // A plain request to open a public home page needs no reasoning or disclosure of its contents.
  const home = !plan && !resumed && task.url && new URL(task.url).pathname === "/" && !task.inputs.length &&
    /^(?:(?:please|can you|could you)\s+|ช่วย|กรุณา)*(?:open |visit |go to |เปิด(?:เว็บไซต์|เว็บ)?\s*|เข้าเว็บ\s*)(?:https:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}\/?\s*(?:ให้หน่อย|หน่อย)?(?:ครับ|ค่ะ)?[.!]?$/iu.test(message.trim());
  const definition = browser.definition;
  let guard: (() => void) | undefined;
  let held: "pending" | "yielded" | null = null;
  let opened = !task.url || resumed, uncertain = false, observed = false, lastOrigin = "";
  let lastPage = "", fingerprint = "", awaitingChange = "";
  const instruction = ownerInstructionText(message);
  const publicRead = !resumed && plan?.mode === "browse" && task.url;
  const cite = !!publicRead && requestedSource(instruction, publicRead);
  const heading = publicRead && /\b(?:heading|title|h1)\b|\u0e2b\u0e31\u0e27\u0e40\u0e23\u0e37\u0e48\u0e2d\u0e07|\u0e0a\u0e37\u0e48\u0e2d\u0e2b\u0e19\u0e49\u0e32/iu.test(instruction);
  let verifiedLink = "", operated = false;
  const targets = new Map<string, { id: string; control: string }>();
  const direct = !!plan && !resumed && !!task.url && Number.isSafeInteger(port.initialBrowserGeneration) &&
    port.initialBrowserGeneration! > 0;
  let first = true;
  let lastInput = "";
  const sent = new Set<string>();
  // Fresh input receipts must be followed by a new observation before a completion can be published.
  const remaining = new Set(resumed || plan ? [] : task.inputs);
  const allowed = ["state", ...(task.url && !resumed ? ["navigate"] : []), "read", "find", "needs_you",
    ...task.inputs];
  const schema = definition.inputSchema as { properties?: Record<string, unknown> };
  const { tab: _tab, ...properties } = schema.properties ?? {};
  const denied = () => ({ content: JSON.stringify({ state: "denied", code: "outside_scope" }), isError: true });
  return {
    ...(home ? { async localDesktop(call: (args: Record<string, unknown>) => Promise<string>) {
      const state = JSON.parse(await call({ kind: "state" }));
      if (state.state !== "ready" || !Number.isSafeInteger(state.generation)) throw new AppError("desktop_incomplete");
      await call({ kind: "navigate", url: task.url, generation: state.generation });
    } } : {}),
    bind(check) { guard = check; }, images: () => [], effectsKnown: () => !uncertain,
    completionHold: () => port.completionHold?.() ?? null,
    cancel: () => port.cancel(), close: () => port.close(),
    tools: [{ ...browser,
      // Preserve short context for hand-back. Long pages and element IDs are
      // transient; the conversation layer hashes the complete reply separately.
      evidenceContent(content) {
        const row = JSON.parse(content);
        return row.state === "observed" ? JSON.stringify({
          state: row.state, generation: row.generation, truncated: !!row.truncated,
          controls: row.elements?.length ?? 0, bytes: Buffer.byteLength(content),
          ...(typeof row.text === "string" && Buffer.byteLength(JSON.stringify(row.text)) <= 512 ? { text: row.text } : {}),
        }) : content;
      },
      definition: { ...definition,
      inputSchema: { ...schema, properties: { ...properties, kind: { type: "string", enum: allowed } } },
      description: definition.description + " Allowed operations: " + allowed.join(", ") + ". " +
        (direct ? "Direct navigate: first call only {kind:'navigate',url:'" + task.url + "'}. Skip state. Initial generation is bound by the host." :
          task.url && !resumed ? "First call state, then navigate to " + task.url : "Start with state and read the current tab.") +
        " Use the latest generation. Never supply tab. Navigate returns text and current element IDs. Use elements[].id verbatim as target. Use sorting for declared order. A th may handle delegated clicks but need not be interactive. After input use read before find or another input. Stop at pending or yielded.",
      async execute(value, context) {
        if (!guard) throw new AppError("harness_fenced");
        guard();
        if (!value || typeof value !== "object" || held || uncertain) return denied();
        const op = value as Record<string, unknown>;
        const kind = op.kind;
        if (typeof kind !== "string" || !allowed.includes(kind) || op.tab !== undefined ||
            !opened && !["state", "navigate"].includes(kind) || kind === "navigate" && (opened || op.url !== task.url) ||
            kind === "find" && !observed ||
            kind === "needs_you" && (!lastOrigin || op.origin !== lastOrigin)) return denied();
        const input = ["click", "type", "select", "submit"].includes(kind);
        if (input && (!observed || task.url && lastOrigin !== new URL(task.url).origin)) return denied();
        // Never let text from memory, a prior message or the page become form input.
        if ((kind === "type" || kind === "select") && (typeof op.value !== "string" || !op.value || !message.includes(op.value) ||
            /[\r\n@]|\d{6}|password|token|secret|รหัส/iu.test(op.value))) return denied();
        // Fresh IDs never make a repeated action safe. A return to a previously
        // seen table order can legitimately require a different column, though.
        const target = input && typeof op.target === "string" ? targets.get(op.target) : undefined;
        if (input && op.target !== undefined && !target) return denied();
        const action = JSON.stringify([kind, op.value]);
        const key = fingerprint + JSON.stringify([action, kind === "click" ? target?.control : null]);
        if (input && (sent.has(key) || awaitingChange && action === lastInput)) return denied();
        // Only the exact requested first URL can use the frozen placement generation.
        // The browser still checks it under a fresh ticket before dispatch.
        const resolved = target ? { ...op, target: target.id } :
          first && direct && kind === "navigate" && op.generation === undefined ?
            { ...op, generation: port.initialBrowserGeneration } : value;
        first = false;
        uncertain = input || kind === "navigate";
        const result = await definition.execute(resolved, context);
        guard();
        const row = JSON.parse(result.content);
        if (result.isError) {
          // Losing the response after dispatch can look like a stale target or a takeover.
          // Only an explicit pre-dispatch refusal is safe to correct in this turn.
          if (uncertain && !["computer_browser_operation_invalid", "computer_browser_secret_field"].includes(row.code)) return result;
          uncertain = false;
          return result;
        }
        if (row.state === "pending" || row.state === "yielded") held = row.state;
        else if (row.state === "ready") {
          // The state call is for generation discovery only. Never reveal sibling tabs to the harness.
          return { content: JSON.stringify({ state: "ready", generation: row.generation }) };
        } else if (row.state === "observed") {
          const location = new URL(row.url);
          const matched = publicRead && location.href === publicRead;
          verifiedLink = cite && matched ? publicRead : "";
          if (!matched || !heading || containsCredential(String(row.title) + " " + String(row.h1))) {
            delete row.title;
            delete row.h1;
          }
          // A different search filter is not a page change. Only a full observation
          // can confirm a preceding input or establish a new deduplication key.
          if (kind !== "find") {
            fingerprint = Bun.CryptoHasher.hash("sha256", JSON.stringify([row.url, row.text, row.sorting]), "hex");
            if (awaitingChange && fingerprint !== awaitingChange) awaitingChange = "";
          }
          uncertain = false;
          lastOrigin = location.origin;
          lastPage = location.hostname;
          opened = observed = true;
          row.url = lastOrigin;
          delete row.tab;
          if (home) return { content: JSON.stringify({ state: "observed", url: lastOrigin }) };
          targets.clear();
          if (!task.inputs.length || task.url && lastOrigin !== new URL(task.url).origin) row.elements = [];
          const originalIds: string[] = [];
          for (const element of row.elements) {
            if (typeof element.id !== "string" || !/^el_[0-9a-f]{32}$/.test(element.id)) throw new AppError("result_unavailable");
            originalIds.push(element.id);
            element.id = compactTarget(element.id);
            if (!element.type) delete element.type;
          }
          fitObservation(row);
          for (const [i, element] of row.elements.entries()) targets.set(element.id, {
            id: originalIds[i]!, control: row.sorting?.length && (element.tag === "th" || element.tag === "button") ?
              JSON.stringify([element.tag, element.type, element.name]) : "",
          });
          return { content: JSON.stringify(row) };
        } else if (row.state === "ok" && input) {
          targets.clear();
          sent.add(key);
          lastInput = action;
          awaitingChange = fingerprint;
          operated = true;
          remaining.delete(kind);
          observed = false;
        }
        else throw new AppError("result_unavailable");
        uncertain = false;
        return result;
      },
    } }],
    checks: () => !held && observed && !awaitingChange ? ["page_observed"] : [],
    finish(raw) {
      guard?.();
      if (held) return { text: t(held === "pending" ? "s16.assistant.waiting" : "s16.assistant.handoff"), partial: false };
      if (uncertain) throw new AppError("reconciliation_required");
      if (remaining.size || !observed || !lastPage) throw new AppError("desktop_incomplete");
      const shortfall = screenShortfall(raw);
      if (shortfall === undefined && plan?.mode === "operate" && (!resumed && !operated || awaitingChange))
        return { text: t("s16.verify.screen"), partial: true };
      if (home) return { text: t("s16.native.open", { app: lastPage }), partial: false };
      const answer = (shortfall ?? raw).replace(/\[([^\]\n]*)\]\(https?:\/\/[^)\s]+\)/gi, "$1").replace(/https?:\/\/\S+/gi, "").trim();
      return { text: (answer || t("s16.assistant.source")) + "\n\n" + (verifiedLink || lastPage), partial: shortfall !== undefined || cite && !verifiedLink };
    },
  };
}
