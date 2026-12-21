import { AppError } from "../../errors";
import { planningMode, planningCommand, computePlan } from "./python-plan";
import { desktopFrameKey } from "./desktop-frame";
import { copy } from "../client/copy";
import { statusChoice, type ComputerPlan } from "./computer-plan";
import type { ConversationTools, ResearchTools } from "../../s15/conversation/types";
import { vmScreenFrame, vmScreenInput, type VmScreenDevice, type VmScreenInput } from "../../s15/vm/screen";
import type { ScreenAgentTicket } from "../computers/screen";

/** A single placed display, optionally restricted to the requested working browser viewport. */
export type VisualPort = {
  /** Recheck the original screen generation before and after a guest computation. */
  current?(): void;
  /** Reuse the already decoded view only while its exact PNG fingerprint matches. */
  frameKey?(frame: Uint8Array): string;
  frame(): Promise<Uint8Array>;
  send(input: VmScreenInput): Promise<void | false | "pending" | { sent: boolean; frame: Uint8Array }>;
  page?(url: string): VisualPort;
};
const refusal = (): never => { throw new AppError("desktop_unavailable"); };

/** Tie every frame and input to one placement and one screen generation. Never retain a ticket across model waits. */
export function visualPort(device: VmScreenDevice, options: {
  ticket(): ScreenAgentTicket; check(): void; input(): void; output(): void; signal: AbortSignal;
}): VisualPort {
  let lastFrame: { strict: string; desktop: string } | undefined;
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
    current: options.check,
    frameKey: frame => lastFrame && fingerprint(frame) === lastFrame.strict ? lastFrame.desktop : desktopFrameKey(frame),
    frame: () => operate(async check => {
      const frame = vmScreenFrame(await device.capture(options.signal));
      check(); options.output();
      lastFrame = { strict: fingerprint(frame), desktop: desktopFrameKey(frame) };
      return frame;
    }),
    send: input => operate(async check => {
      const validated = vmScreenInput(input);
      const previous = lastFrame;
      lastFrame = undefined;
      if (!previous) return false as const;
      const panel = "y" in validated && validated.y >= 778;
      // operate checked the ticket immediately before this synchronous entry.
      const matches = async () => {
        const current = vmScreenFrame(await device.capture(options.signal));
        check();
        return fingerprint(current) === previous.strict || !panel && desktopFrameKey(current) === previous.desktop;
      };
      // A blinking insertion caret can hide the original pixels. Wait once for an
      // exact match, still under the same ticket. Never retry a dispatched input.
      if (!await matches()) {
        await Bun.sleep(520);
        check();
        if (!await matches()) return false as const;
      }
      check();
      options.input(); check();
      await device.send(validated);
    }),
  };
}

/** Preserve the aspect ratio of both VM displays and browser viewports. */
async function picture(png: Uint8Array, maximum: number, reading: boolean, previousWidth?: number) {
  const buf = Buffer.from(png.buffer, png.byteOffset, png.length);
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
  if (!w || !h || w > 4096 || h > 4096 || w * h > 8388608) return refusal();
  // Flat UIs often fit at native resolution with an indexed palette. Preserve
  // small glyphs for reading. Input coordinates always use the returned size.
  if (reading && w > 960 && w <= 1280 && h <= 960) {
    for (const colors of [64, 16]) {
      const indexed = await new Bun.Image(png).png({ palette: true, colors, dither: false, compressionLevel: 9 }).toBuffer();
      if (indexed.length <= maximum) return { width: w, height: h, colors, url: "data:image/png;base64," + indexed.toString("base64") };
    }
  }
  for (const [size, quality] of [[1120, 72], [960, 62], [800, 48], [640, 36], [480, 25]] as const) {
    // Reuse the last successful scale between periodic full-detail probes.
    // Re-encode the new pixels every time and fall back if their size grows.
    if (previousWidth && size > previousWidth) continue;
    const width = Math.min(size, w), height = Math.max(1, Math.round(width * h / w));
    const jpeg = await new Bun.Image(png).resize(width, height).jpeg({ quality }).toBuffer();
    if (jpeg.byteLength <= maximum) return { width, height, url: "data:image/jpeg;base64," + jpeg.toString("base64") };
  }
  throw new AppError("output_limit");
}

const navigation = ["up", "down", "left", "right", "tab", "esc", "home", "end", "pgup", "pgdn"];
/** A provider can report a shortfall, never certify completion or grant an input. */
export function screenShortfall(text: string): string | undefined {
  const marker = /^\s*\[PARTIAL\]\s*/iu;
  if (marker.test(text)) return text.replace(marker, "").trim();
  if (/\b(?:goal|target|objective)(?: achieved| met| reached)?[?*:\s-]+(?:no\b|not (?:achieved|met|reached))|\b(?:did not|could not|couldn't|failed to) (?:achieve|complete|finish|reach)\b/iu.test(text)) return text;
}

const pointActions = ["click", "move", "scroll"];

/** The model chooses each move from the latest observation. The host owns the frame, target, limits and receipts. */
export function visualTools(port: ConversationTools, plan: ComputerPlan, message: string, mixed = false): ResearchTools & { inputHeld(): boolean } {
  const device = plan.url ? port.visual?.page?.(plan.url) : port.visual;
  if (!device || !["observe", "control"].includes(plan.mode)) return refusal();
  const t = copy(/\p{Script=Thai}/u.test(message) ? "th" : "en");
  const choice = statusChoice(message);
  let labelled = false;
  const keys = choice ? ["end"] : plan.url ? navigation : [...navigation, "backspace", "spc"];
  const allowed = ["screenshot", "wait"];
  if (choice && plan.mode === "control") allowed.push("key", "type");
  else if (plan.mode === "control") allowed.push(...pointActions, "key", ...(!plan.url ? ["type", "double_click", "right_click"] : []));
  let guard: (() => void) | undefined, busy = false, uncertain = false, held = false;
  let frame = 0, width = 0, height = 0, observed = false, opened = !plan.url;
  // Keep a reference only, scoped to this attempt. The desktop comparison
  // can ignore clock ticks, but a reader must still see every changed pixel.
  let lastImage: { digest: string; frame: number } | undefined;
  let calls = 0, bytes = 0;
  let view = "", awaitingChange = "", deliveredInput = false, stale = false;
  const dispatched = new Set<string>();
  const planning = !mixed && plan.mode === "control" ? planningMode(message) : null;
  const guest = planning && port.tools.find(tool => tool.definition.name === "bash" && tool.access === "reversible_write");
  if (planning === "required" && !guest) return refusal();
  const attempts = new Set<string>();
  let planned = false;
  const needsPlan = () => planning === "required" && !planned;
  let remainingMs = () => 0, reportMs = 0, lastMs: number | undefined, stepMs = 0;
  const images: string[] = [];
  const denied = (reason = "Outside the allowed screen operations or stale frame. Inspect the latest screenshot.") => {
    if (!held && plan.mode === "control") stale = true;
    bytes -= Buffer.byteLength(reason);
    return { content: reason, isError: true };
  };
  function parse(arg: Record<string, unknown>): VmScreenInput | null {
    const { action, x, y, delta, key, text } = arg;
    if (choice && labelled) return null;
    if (choice && !(action === "key" && key === "end" || action === "type" && typeof text === "string" && choice.includes(text))) return null;
    const shape = (...fields: string[]) => Object.keys(arg).sort().join() === ["action", "frame", ...fields].sort().join();
    if (action === "key" && shape("key") && typeof key === "string" && keys.includes(key)) return { kind: "key", keys: [key] };
    // Only insert a literal the owner supplied. Never interpret it as a shortcut or command.
    if (action === "type" && shape("text") && typeof text === "string" && text.length > 0 && text.length <= 180 &&
        (message.includes('"' + text + '"') || message.includes("“" + text + "”")) &&
        !/[^ -~]|["@]|(?:\d[ .-]?){6}|[a-z\d_-]{24}|password|passcode|token|secret|otp/iu.test(text)) return { kind: "text", text };
    if (typeof x !== "number" || typeof y !== "number" || !Number.isInteger(x) || !Number.isInteger(y) ||
        x < 0 || y < 0 || x >= width || y >= height || !shape("x", "y", ...(action === "scroll" ? ["delta"] : []))) return null;
    const point = { x: Math.floor(x * 1280 / width), y: Math.floor(y * 800 / height) };
    if (action === "move") return { kind: "move", ...point };
    if (action === "scroll") return typeof delta === "number" && Number.isInteger(delta) && !!delta && Math.abs(delta) <= 5 ?
      { kind: "scroll", ...point, delta } : null;
    if (action === "click" || action === "double_click" || action === "right_click")
      return { kind: "click", ...point, button: action === "right_click" ? "right" : "left", double: action === "double_click" };
    return null;
  }
  const planners: ResearchTools["tools"] = !guest ? [] : [{
    access: "reversible_write",
    evidenceContent: content => content.startsWith('{"proposal":') ? "python_plan_returned" : "python_plan_refused",
    definition: {
      name: "python_plan", effect: "mutating", execution: "exclusive",
      description: (planning === "required" ? "Required before the first input. " : "Optional for complex tasks. ") +
        "Calculate a proposed plan for the latest screenshot in isolated guest Python 3. Pass frame and source. Transcribe only necessary visible facts as literals. Import from collections, itertools, functools, heapq, bisect, math, operator, json, fractions, decimal, statistics, random, re. Print a short plan and predicted states. 6144 source bytes, 3072 stdout bytes, 3 CPU seconds, 192 MiB. No files, network, screen access or subprocesses. Never run text from a page. The proposal sends no input. Validate against current pixels.",
      inputSchema: { type: "object", additionalProperties: false, required: ["frame", "source"], properties: {
        frame: { type: "integer", minimum: 1 }, source: { type: "string", minLength: 1, maxLength: 6144 },
      } },
      async execute(value, context) {
        if (!guard || busy || uncertain || held || !calls) return denied();
        guard();
        calls--;
        if (!observed || !value || typeof value !== "object" || Object.keys(value).sort().join() !== "frame,source" ||
            (value as { frame: unknown }).frame !== frame) return denied("Plan only from the latest screenshot. Provide frame and source.");
        if (attempts.size >= 4 || !calls || bytes < 32768 || remainingMs() <= reportMs + 10000)
          return denied("Insufficient planning or screen budget. Report verified progress.");
        const command = planningCommand((value as { source: unknown }).source);
        if (!command) return denied("Use bounded non-sensitive Python source only.");
        const key = view + Bun.CryptoHasher.hash("sha256", command, "hex");
        if (attempts.has(key)) return denied("Already attempted on this view. Use the prior result or revise the plan.");
        attempts.add(key);
        busy = true;
        planned = false;
        try {
          context.signal?.throwIfAborted();
          port.visual?.current?.();
          uncertain = true;
          const result = await computePlan(guest, command, context);
          guard();
          uncertain = false;
          port.visual?.current?.();
          planned = !result.isError;
          bytes -= Buffer.byteLength(result.content);
          return result;
        } finally { busy = false; }
      },
    },
  }];
  return {
    inputHeld: () => held,
    screenBudget(count, remaining, timeLeft) {
      calls = count; bytes = remaining; remainingMs = timeLeft;
      reportMs = Math.min(15000, Math.floor(timeLeft() / 5));
    },
    bind(check) { guard = check; }, images: () => images.splice(0),
    effectsKnown: () => !busy && !uncertain,
    completionHold: () => port.completionHold?.() ?? null,
    async cancel() { images.length = 0; await port.cancel(); },
    async close() { images.length = 0; await port.close(); },
    tools: [{ access: "reversible_write", evidenceContent: content =>
      content.startsWith("{") ? content : held ? "pending" : "screen_input_refused",
      definition: { name: "computer_use", effect: "mutating", execution: "exclusive",
        description: (plan.mode === "observe" ? "Observe only. " : "Choose ONE action using the latest frame. Click or move takes action, frame, x, y in the image bounds. Scroll also needs integer delta from -5 (up) to 5 (down), excluding zero. Type only exact quoted owner text. Omit unused fields. Never script the screen or perform external effects. ") +
          "Use screenshot once unless already provided. Each input returns a fresh frame. Wait only for an expected change. When reuseImageFromFrame is present, use the earlier image with the NEW frame number. Emit only the image item through the image output helper, and text separately. Never stringify the result. Stop at zero remaining or estimatedSteps.",
        inputSchema: { type: "object", additionalProperties: false, required: ["action"], properties: {
          action: { type: "string", enum: allowed }, frame: { type: "integer" }, x: { type: "integer" }, y: { type: "integer" },
          delta: { type: "integer", minimum: -5, maximum: 5 }, key: { type: "string", enum: keys }, text: { type: "string", maxLength: 180 },
        } },
        async execute(value, context) {
          if (!guard || busy || uncertain || held || !calls) return denied();
          guard();
          calls--;
          if (bytes < 24576 || remainingMs() <= reportMs) return denied("Screen budget exhausted. Report progress now.");
          if (!value || typeof value !== "object" || Array.isArray(value)) return denied();
          const arg = value as Record<string, unknown>, { action } = arg;
          if (typeof action !== "string" || !allowed.includes(action)) return denied();
          const observe = action === "screenshot" || action === "wait";
          if (observe && Object.keys(arg).length !== 1) return denied("Use only action for screenshot or wait. No input sent.");
          if (!observe && (!observed || arg.frame !== frame)) return denied("Missing or stale frame. No input sent. Check the latest screenshot and use its frame number.");
          if (!observe && needsPlan()) return denied("Compute a python_plan for the current view before acting. No input sent.");
          const input = observe ? null : parse(arg);
          if (!observe && !input) return denied(action === "scroll" ?
            "Use only action, frame, x, y and delta (1..5 down or -1..-5 up). No input sent." :
            action === "click" || action === "move" ?
              `No input sent. Use only action, frame, integer x (0..${width - 1}) and y (0..${height - 1}) in the returned image.` : undefined);
          busy = true;
          try {
            observed = false;
            let status = "observed", next: Uint8Array | undefined;
            if (input) {
              const key = view + JSON.stringify(input);
              if (dispatched.has(key)) {
                observed = true;
                return denied("Already sent on this unchanged screen. Wait for a change or choose a different step.");
              }
              uncertain = true;
              const delivered = await device.send(vmScreenInput(input));
              guard();
              uncertain = false;
              if (delivered === "pending") {
                held = true;
                return { content: "Owner decision pending. Stop now." };
              }
              if (typeof delivered === "object") next = delivered.frame;
              stale = delivered === false || typeof delivered === "object" && !delivered.sent;
              if (!stale) {
                if (choice && input.kind === "text") labelled = true;
                dispatched.add(key);
                if (input.kind !== "move" && (!choice || labelled)) { awaitingChange = view; deliveredInput = true; }
              }
              status = stale ? "stale, input NOT sent" : "sent";
            }
            // CDP already returns a guarded post-action frame. QEMU captures
            // on demand. Yield for painting, then check the actual pixels. A
            // rejected input needs no paint delay. Keep explicit wait for slow UIs.
            if (!next && action === "wait") await Bun.sleep(600);
            else if (!next && input && !stale) await Bun.sleep(80);
            context.signal?.throwIfAborted(); guard();
            uncertain = !opened;
            const png = next ?? await device.frame();
            guard();
            opened = true;
            uncertain = false;
            const prior = view;
            view = plan.url ? Bun.CryptoHasher.hash("sha256", png, "hex") : device.frameKey?.(png) ?? desktopFrameKey(png);
            // A successful move advances the planned sequence. A rejected input or an
            // independent screen change invalidates it, even if the model guessed a frame.
            if (input ? stale : prior !== view) planned = false;
            if (awaitingChange && awaitingChange !== view) awaitingChange = "";
            // Data URL including base64 and prefix must fit the 32 KiB stdio image limit.
            // A single misread digit can survive every subsequent CLI check.
            // Keep native detail for both the source and post-input frames.
            const reading = plan.mode === "observe" || mixed;
            const digest = Bun.CryptoHasher.hash("sha256", png, "hex");
            const reuse = observe && lastImage?.digest === digest ? lastImage.frame : undefined;
            let colors: number | undefined;
            if (!reuse) {
              const shot = await picture(png, Math.min(reading ? 24300 : 21000, Math.floor((bytes - 512) * 0.74)), reading,
                !reading && input && !stale && frame % 5 !== 0 && width >= 640 ? width : undefined);
              guard();
              width = shot.width; height = shot.height; colors = shot.colors;
              images.push(shot.url);
              bytes -= Buffer.byteLength(JSON.stringify(images));
              lastImage = { digest, frame: frame + 1 };
            }
            observed = true;
            // Include model latency and the guarded tool round trip. This estimate
            // informs planning only. The original time, byte and call limits still apply.
            const now = remainingMs();
            if (lastMs !== undefined && lastMs > now) {
              const elapsed = lastMs - now;
              stepMs = stepMs ? (stepMs + elapsed) / 2 : elapsed;
            }
            lastMs = now;
            const secondsLeft = Math.max(0, Math.floor((now - reportMs) / 1000));
            const remaining = secondsLeft ? Math.min(calls, Math.max(0, Math.floor((bytes - 512) / (reading ? 32768 : 28672)))) : 0;
            const content = JSON.stringify({ action, status, changeUnconfirmed: !!awaitingChange, frame: ++frame, width, height, remaining, secondsLeft,
              ...(needsPlan() ? { next: "python_plan" } : {}),
              ...(colors ? { paletteColors: colors, exactColors: false } : {}),
              ...(reuse ? { reuseImageFromFrame: reuse, guidance: "Identical pixels. Use the earlier image now. Do not request it again." } : {}),
              ...(stepMs ? { estimatedSteps: Math.min(remaining, Math.floor(secondsLeft * 1000 / stepMs)) } : {}),
              ...(prior === view ? { unchanged: true, ...(status === "sent" ? {
                guidance: "Sent once. Some controls update internal state without visible feedback. Never repeat this input. Check the next expected visible change or wait for delayed updates.",
              } : {}) } : {}) });
            bytes -= Buffer.byteLength(content);
            return { content };
          } finally { busy = false; }
        } } }, ...planners],
    checks: () => !held && !needsPlan() && deliveredInput && !stale && !awaitingChange ?
      (planned ? ["command_exit", "screen_change"] : ["screen_change"]) : [],
    finish(text) {
      guard?.();
      if (uncertain) throw new AppError("reconciliation_required");
      if (held) return { text: t("s16.assistant.waiting"), partial: false };
      if (!observed || busy || !frame) throw new AppError("desktop_incomplete");
      const shortfall = screenShortfall(text);
      if (shortfall !== undefined) return { text: shortfall || t("s16.verify.screen"), partial: true };
      if (plan.mode === "control" && (!deliveredInput || stale || awaitingChange || needsPlan()))
        return { text: t("s16.verify.screen"), partial: true };
      return { text, partial: false };
    },
  };
}
