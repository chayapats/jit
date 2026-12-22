import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, webkit, type Browser } from "playwright-core";
import { composedFixture } from "./fixtures/s15-composition";
import type { VmScreenDevice, VmScreenInput } from "../src/s15/vm/screen";
import { en } from "../src/i18n/en";
import { th } from "../src/i18n/th";

// DESK16-01 real React bundle: watch a computer's screen, take over, click and type (the field clears), send a key
// from the keyboard-capture region and hand back, in English (desktop) and Thai (mobile). Opt-in like the other S16
// browser suites.
const browserTest = process.env.JIT_S16_BROWSER_TESTS === "1" ? test : test.skip;
let browser: Browser;
beforeAll(async () => { if (process.env.JIT_S16_BROWSER_TESTS === "1") browser = await chromium.launch({ executablePath: process.env.JIT_BROWSER_EXECUTABLE || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true }); });
afterAll(async () => { await browser?.close(); }, 30000);
/** Waits (bounded) until the scripted device recorded `count` inputs. */
async function inputs(sent: unknown[], count: number): Promise<void> { for (let i = 0; i < 100 && sent.length < count; i++) await Bun.sleep(50); expect(sent).toHaveLength(count); }

/** A real 1280×800 PNG (solid colour) so the browser decodes and lays out an actual frame. */
async function frame(engine: Browser = browser): Promise<Uint8Array> {
  const page = await engine.newPage();
  try {
    const data = await page.evaluate(() => { const c = document.createElement("canvas"); c.width = 1280; c.height = 800; const g = c.getContext("2d")!; g.fillStyle = "#2b6cb0"; g.fillRect(0, 0, 1280, 800); return c.toDataURL("image/png"); });
    return new Uint8Array(Buffer.from(data.split(",")[1]!, "base64"));
  } finally { await page.close(); }
}

browserTest.each([1440, 390])("actual S16 computer screen: watch, take over, click, type and hand back at width %i", async width => {
  const png = await frame(), sent: VmScreenInput[] = [];
  const device: VmScreenDevice = { async unavailable() { return null; }, async capture() { return png; }, async send(input) { sent.push(input); } };
  const f = await composedFixture("default", false, undefined, o => ({ ...o, computers: { idleStopMs: 30 * 60_000, sweepMs: 0 }, screen: {},
    vm: { ...o.vm, managers: new Map([...o.vm.managers].map(([id, manager]) => [id, Object.assign(manager, { screen: () => device })])) } }));
  const copy = width === 1440 ? en : th, locale = width === 1440 ? "en-US" : "th-TH";
  const context = await browser.newContext({ viewport: { width, height: 900 }, locale, timezoneId: "Asia/Bangkok" });
  const errors: string[] = [], external: string[] = [];
  await context.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url()); if (url.origin !== "http://localhost:3099") { if (!url.protocol.startsWith("blob")) external.push(request.url()); await route.abort(); return; }
    const headers = { ...request.headers(), host: "localhost:3099" };
    const response = request.method() === "POST" ? await f.request(url.pathname + url.search, "POST", request.postDataJSON(), headers) : await f.request(url.pathname + url.search, request.method(), undefined, headers);
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
  });
  const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message));
  const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  const title = copy["s16.screen.title"].replace("{computer}", copy["s16.computers.shared"]);
  try {
    await page.goto("http://localhost:3099/s16/computers");
    await page.getByRole("button", { name: copy["s16.screen.watch"] }).click();
    const panel = page.getByRole("region", { name: title });
    await panel.getByRole("heading", { name: title }).waitFor();
    await panel.getByText(copy["s16.screen.state.agent"], { exact: true }).waitFor();
    const image = panel.getByRole("img", { name: copy["s16.screen.alt"].replace("{computer}", copy["s16.computers.shared"]) });
    await image.waitFor();
    expect(await image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(1280);
    // Watching sends nothing to the computer.
    await image.click(); expect(sent).toEqual([]);
    await panel.getByRole("button", { name: copy["s16.screen.takeOver"] }).click();
    await panel.getByText(copy["s16.screen.driving"], { exact: true }).waitFor();
    await panel.getByText(copy["s16.screen.state.owner"], { exact: true }).waitFor();
    const box = (await image.boundingBox())!;
    await image.click({ position: { x: box.width / 2, y: box.height / 4 } });
    await inputs(sent, 1);
    expect(sent[0]).toMatchObject({ kind: "click", button: "left", double: false });
    const click = sent[0] as Extract<VmScreenInput, { kind: "click" }>;
    // Click events carry whole CSS pixels while the laid-out frame may start on a fraction, so one CSS pixel of the frame is the bound.
    const pixel = Math.ceil(1280 / box.width);
    expect(Math.abs(click.x - 640)).toBeLessThanOrEqual(pixel); expect(Math.abs(click.y - 200)).toBeLessThanOrEqual(pixel);
    // A double click is one double click on the computer, never two singles or three presses.
    await image.dblclick({ position: { x: box.width / 2, y: box.height / 4 } });
    await inputs(sent, 2); await Bun.sleep(700);
    expect(sent).toHaveLength(2); expect(sent[1]).toMatchObject({ kind: "click", button: "left", double: true });
    // Two quick single clicks at different places both arrive, each where it was made.
    await image.click({ position: { x: box.width / 4, y: box.height / 2 } });
    await image.click({ position: { x: (box.width * 3) / 4, y: box.height / 2 } });
    await inputs(sent, 4);
    const [first, second] = sent.slice(2, 4) as Extract<VmScreenInput, { kind: "click" }>[];
    expect(first).toMatchObject({ kind: "click", button: "left", double: false }); expect(second).toMatchObject({ kind: "click", button: "left", double: false });
    expect(Math.abs(first!.x - 320)).toBeLessThanOrEqual(2); expect(Math.abs(second!.x - 960)).toBeLessThanOrEqual(2);
    const field = panel.getByLabel(copy["s16.screen.typeLabel"]);
    expect(await field.getAttribute("type")).toBe("password");
    await field.fill("Owner-Pass1"); await panel.getByRole("button", { name: copy["s16.screen.send"], exact: true }).click();
    await inputs(sent, 5);
    expect(sent[4]).toEqual({ kind: "text", text: "Owner-Pass1" }); expect(await field.inputValue()).toBe("");
    // Keyboard capture: Enter on the focused screen region reaches the computer as one key.
    await panel.locator(".screen-frame").focus(); await page.keyboard.press("Enter");
    await inputs(sent, 6);
    expect(sent[5]).toEqual({ kind: "key", keys: ["ret"] });
    // A key pressed right after a click arrives after that click, so typing lands where the owner clicked.
    await image.click({ position: { x: box.width / 2, y: box.height / 2 } });
    await panel.locator(".screen-frame").focus(); await page.keyboard.press("Escape");
    await inputs(sent, 8);
    expect(sent[6]).toMatchObject({ kind: "click", button: "left", double: false }); expect(sent[7]).toEqual({ kind: "key", keys: ["esc"] });
    expect(await noOverflow()).toBe(true);
    await panel.getByRole("button", { name: copy["s16.screen.handBack"] }).click();
    await panel.getByText(copy["s16.screen.state.agent"], { exact: true }).waitFor();
    await panel.getByRole("button", { name: copy["s16.screen.takeOver"] }).waitFor();
    await panel.getByRole("button", { name: copy["s16.screen.close"] }).click();
    await page.getByRole("button", { name: copy["s16.screen.watch"] }).waitFor();
    await page.waitForFunction(expected => document.activeElement?.textContent === expected, copy["s16.screen.watch"]);
    expect(sent).toHaveLength(8);
    expect(errors).toEqual([]); expect(external).toEqual([]);
  } finally { await context.close(); await f.close(); }
}, 60000);

browserTest.each([1440, 390])("chat workspace separates stopping work from control at width %i", width => checkWorkspace(browser, width), 45000);

const webkitTest = process.env.JIT_WEBKIT_EXECUTABLE ? browserTest : test.skip;
webkitTest("the phone workspace preserves exclusive control and native dialog focus in WebKit", async () => {
  const engine = await webkit.launch({ executablePath: process.env.JIT_WEBKIT_EXECUTABLE!, headless: true });
  try { await checkWorkspace(engine, 375); } finally { await engine.close(); }
}, 45000);

async function checkWorkspace(engine: Browser, width: number) {
  const png = await frame(engine), sent: VmScreenInput[] = [], errors: string[] = [], stops: string[] = [];
  const device: VmScreenDevice = { async unavailable() { return null; }, async capture() { return png; }, async send(input) { sent.push(input); } };
  const gate = Promise.withResolvers<void>(), started = Promise.withResolvers<void>();
  const f = await composedFixture("default", false, undefined, o => ({
    ...o, computers: { idleStopMs: 30 * 60_000, sweepMs: 0 }, screen: {},
    model: { ...o.model, scripted: route => {
      const original = o.model.scripted!(route);
      return { ...original, async *stream(request, call) {
        started.resolve(); await gate.promise;
        yield* original.stream(request, call);
      } };
    } },
    vm: { ...o.vm, managers: new Map([...o.vm.managers].map(([id, manager]) => [id, Object.assign(manager, { screen: () => device })])) },
  }));
  const copy = width === 1440 ? en : th;
  const context = await engine.newContext({ viewport: { width, height: 850 }, locale: width === 1440 ? "en-US" : "th-TH", reducedMotion: "reduce" });
  let signedOut = false, inventoryReads = 0, screenReads = 0;
  await context.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== "http://localhost:3099") { errors.push(url.origin); await route.abort(); return; }
    // WebKit also routes object URLs created from the authenticated frame response.
    if (url.protocol === "blob:") { await route.continue(); return; }
    if (url.pathname.endsWith("/computers")) inventoryReads++;
    if (url.pathname.endsWith("/screen")) screenReads++;
    if (url.pathname.endsWith("/stop")) stops.push(url.pathname);
    const headers = { ...request.headers(), host: "localhost:3099", ...(signedOut ? { cookie: "" } : {}) };
    const response = await f.request(url.pathname + url.search, request.method(), request.method() === "POST" ? request.postDataJSON() : undefined, headers);
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
  });
  context.setDefaultTimeout(8000);
  const page = await context.newPage(), chat = "http://localhost:3099/s16/chat/conversation";
  page.on("pageerror", error => errors.push(error.message));
  const workspace = page.locator(".chat-workspace"), launch = page.locator(".workspace-toggle"), draft = page.locator("#message");
  const button = (name: string) => workspace.getByRole("button", { name, exact: true });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    [...document.querySelectorAll(".chat-workspace, .composer")].every(element => element.scrollWidth <= element.clientWidth + 1));
  let drain: Promise<unknown> | undefined;
  try {
    await page.goto(chat);
    await page.locator(".chat-empty .empty-mark").waitFor();
    expect(await page.locator(".empty-mark").evaluate(e => getComputedStyle(e).animationName)).toBe("none");
    expect(inventoryReads).toBe(0);
    await draft.fill("Check the results in my workspace.");
    await page.locator(".send").click();
    await page.waitForFunction(() => !(document.getElementById("message") as HTMLTextAreaElement).value);
    drain = f.service.conversation.drain();
    await started.promise;
    const active = page.locator(".exchange:has(.work-controls)");
    await active.waitFor();
    const id = (await active.getAttribute("id"))!.slice("request-".length);
    await draft.fill("Keep this draft.");
    if (width === 1440) {
      const toggle = page.locator(".rail-toggle");
      await toggle.click();
      expect(await page.locator("#chat-navigation").isVisible()).toBe(false);
      await toggle.click();
      expect(await page.locator("#chat-navigation").isVisible()).toBe(true);
    }
    await active.locator(".view-work").click();
    await workspace.locator(".screen-picker strong").waitFor();
    expect(await workspace.evaluate(node => getComputedStyle(node).animationName)).toBe("none");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement?.matches(".view-work"));
    expect(await draft.inputValue()).toBe("Keep this draft.");
    await launch.click();
    await workspace.locator(".screen-picker strong").waitFor();
    expect(await workspace.locator("h2").evaluate(node => document.activeElement === node)).toBe(true);
    expect(screenReads).toBe(0);
    await workspace.locator(".screen-picker button").first().click();
    await workspace.locator("img").waitFor();
    expect(await workspace.evaluate(e => e.matches(":modal"))).toBe(width <= 900);
    // Studio always uses dark Paper, including when the surrounding chat is light.
    expect(await button(copy["s16.screen.takeOver"]).evaluate(node => getComputedStyle(node).backgroundColor)).toBe("rgb(247, 244, 239)");
    expect(await fits()).toBe(true);
    expect(sent).toEqual([]);

    // Real host gate holds the transition until the earlier operation settles.
    f.service.screen!.observedBrowserGeneration("vm", 19);
    const ticket = f.service.screen!.agentInput("vm");
    try {
      await button(copy["s16.screen.takeOver"]).click();
      await workspace.getByText(copy["s16.screen.state.settling"], { exact: true }).waitFor();
      expect(await workspace.locator(".screen-type").count()).toBe(0);
      expect(() => f.service.screen!.agentInput("vm")).toThrow();
      expect(await button(copy["s16.chat.stop"]).isEnabled()).toBe(true);
    } finally { ticket.end(); }
    const field = workspace.getByLabel(copy["s16.screen.typeLabel"]);
    await field.fill("unsent");
    expect(await workspace.locator("[data-driver=owner] .pill").evaluate(node => getComputedStyle(node).color)).toBe("rgb(255, 171, 132)");
    await page.setViewportSize({ width: width === 1440 ? 360 : 1080, height: 810 });
    await page.waitForFunction(modal => document.querySelector(".chat-workspace")?.matches(":modal") === modal, width > 900);
    expect(await field.inputValue()).toBe("unsent");
    if (width < 900) expect(await page.locator(".header-new").isVisible()).toBe(true);
    expect(await fits()).toBe(true);
    await page.setViewportSize({ width, height: 850 });
    await page.waitForFunction(modal => document.querySelector(".chat-workspace")?.matches(":modal") === modal, width <= 900);

    // Watching from a second tab must neither accept input nor adopt the first tab's control.
    const other = await context.newPage();
    await other.goto(chat);
    await other.locator(".workspace-toggle").click();
    await other.locator(".screen-picker button").first().click();
    await other.getByText(copy["s16.workspace.watching"], { exact: true }).waitFor();
    await other.locator(".screen-frame img").click();
    expect(await other.locator(".screen-type").count()).toBe(0);
    const original = await f.service.screen!.view(f.owner, "vm");
    await other.getByRole("button", { name: copy["s16.workspace.useHere"], exact: true }).click();
    await other.locator(".screen-type").waitFor();
    expect((await f.service.screen!.view(f.owner, "vm")).generation).toBeGreaterThan(original.generation);
    await button(copy["s16.workspace.useHere"]).click();
    await field.waitFor();
    expect(await field.inputValue()).toBe("");
    expect(sent).toEqual([]);
    if (width === 1440) {
      await other.locator(".rail-new").click();
      await other.locator(".chat-workspace").waitFor({ state: "detached" });
      expect(await other.locator(".screen-frame").count()).toBe(0);
    }
    await other.close();
    await page.bringToFront();
    await button(copy["s16.control.pause"]).click();
    await button(copy["s16.control.resume"]).waitFor();
    await button(copy["s16.screen.handBack"]).click();
    await button(copy["s16.screen.takeOver"]).waitFor();
    expect(await button(copy["s16.control.resume"]).isVisible()).toBe(true);
    await button(copy["s16.control.resume"]).click();
    await button(copy["s16.control.pause"]).waitFor();
    await button(copy["s16.screen.takeOver"]).click();
    await field.fill("unsent");
    await button(copy["s16.chat.stop"]).click();
    await page.waitForFunction(() => !document.querySelector(".workspace-request") && document.querySelector(".status-stopped"));
    await workspace.locator(".workspace-ack").waitFor();
    expect(await workspace.locator(".workspace-ack").textContent()).toBe(copy["s16.workspace.requested"]);
    expect(stops).toEqual([`/api/s16/client/requests/${id}/stop`]);
    expect(await field.inputValue()).toBe("unsent");
    expect(sent).toEqual([]);
    // Escape on the guest keyboard belongs to the guest. It must not dismiss the native dialog.
    await workspace.locator(".screen-frame").focus();
    await page.keyboard.press("Escape");
    await inputs(sent, 1);
    expect(sent).toEqual([{ kind: "key", keys: ["esc"] }]);
    expect(await workspace.isVisible()).toBe(true);
    await button(copy["s16.screen.handBack"]).click();
    await button(copy["s16.screen.takeOver"]).waitFor();
    await button(copy["s16.screen.close"]).click();
    await page.waitForFunction(() => document.activeElement?.matches(".workspace-toggle"));
    expect(await draft.inputValue()).toBe("Keep this draft.");

    await launch.click();
    await workspace.locator(".screen-picker button").first().click();
    await workspace.locator("img").waitFor();
    signedOut = true;
    await workspace.waitFor({ state: "detached" });
    expect(await page.locator(".screen-frame").count()).toBe(0);
    expect(await draft.inputValue()).toBe("");
    expect(errors).toEqual([]);
  } finally {
    gate.resolve(); await drain?.catch(() => {}); await context.close(); await f.close();
  }
}
