import { AppError } from "../../errors";
import type { VmScreenInput } from "../../s15/vm/screen";
import { browserDomHelpers } from "./browser-actions";

type Send = (method: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
const keys = new Map<string, [string, number]>([
  ["left", ["ArrowLeft", 37]], ["up", ["ArrowUp", 38]], ["right", ["ArrowRight", 39]], ["down", ["ArrowDown", 40]],
  ["tab", ["Tab", 9]], ["esc", ["Escape", 27]], ["home", ["Home", 36]], ["end", ["End", 35]],
  ["pgup", ["PageUp", 33]], ["pgdn", ["PageDown", 34]],
]);

/** Observe only the selected page. No browser chrome, sibling tabs, page program or DOM snapshot enters a frame. */
export async function viewportFrame(send: Send) {
  const { data } = await send("Page.captureScreenshot", { format: "png", fromSurface: true, captureBeyondViewport: false });
  if (typeof data !== "string" || data.length > 1048576) throw new AppError("vm_screen_invalid");
  const png = Buffer.from(data, "base64");
  if (png.length < 33 || png.readUInt32BE(0) !== 0x89504e47 || png.readUInt32BE(4) !== 0x0d0a1a0a ||
      png.toString("ascii", 12, 16) !== "IHDR") throw new AppError("vm_screen_invalid");
  return png;
}

/** Dispatch navigation keys or pointer motion only. A click must rejoin the ordinary guarded target path. */
export async function viewportInput(send: Send, input: VmScreenInput): Promise<string | null> {
  if (input.kind === "key") {
    const key = keys.get(input.keys[0]!);
    if (!key || input.keys.length !== 1) throw new AppError("outside_scope");
    const [name, code] = key;
    for (const type of ["rawKeyDown", "keyUp"]) await send("Input.dispatchKeyEvent", {
      type, key: name, code: name, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code,
    });
    return null;
  }
  if (input.kind === "text") throw new AppError("outside_scope");
  const { cssVisualViewport } = await send("Page.getLayoutMetrics", {});
  const size = cssVisualViewport as { clientWidth: number; clientHeight: number } | undefined;
  if (!size || !(size.clientWidth > 0 && size.clientWidth <= 4096 && size.clientHeight > 0 && size.clientHeight <= 4096))
    throw new AppError("computer_browser_unavailable");
  const x = Math.floor(input.x * size.clientWidth / 1280), y = Math.floor(input.y * size.clientHeight / 800);
  if (input.kind === "click") {
    if (input.double || input.button !== "left") throw new AppError("outside_scope");
    // Resolve a coordinate to an opaque target. The existing inspection, card and revision checks still apply.
    const expression = `(() => {${browserDomHelpers}
      const hit=document.elementFromPoint(${x},${y});
      if(!hit || hit.closest('iframe,frame,object,embed') || secret(hit))return null;
      return ref(hit.closest('button,a,input,select,textarea,[role="button"]')||hit);
    })()`;
    const found = await send("Runtime.evaluate", { expression, returnByValue: true });
    const ref = (found.result as { value?: unknown })?.value;
    if (typeof ref !== "string" || !ref || ref.length > 128) throw new AppError("computer_browser_target_invalid");
    return ref;
  }
  await send("Input.dispatchMouseEvent", input.kind === "scroll" ?
    { type: "mouseWheel", x, y, deltaX: 0, deltaY: input.delta * 90 } : { type: "mouseMoved", x, y });
  return null;
}
