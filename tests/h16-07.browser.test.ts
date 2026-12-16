import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser } from "playwright-core";
import { en } from "../src/i18n/en";
import { th } from "../src/i18n/th";
import { chatFixture } from "./fixtures/h16-chat";

const enabled = process.env.JIT_S16_BROWSER_TESTS === "1";
let browser: Browser;
beforeAll(async () => {
  if (enabled) browser = await chromium.launch({ executablePath: process.env.JIT_BROWSER_EXECUTABLE!,
    headless: true, args: ["--disable-background-networking", "--no-first-run"] });
});
afterAll(async () => { await browser?.close(); });

for (const width of [320, 1440]) for (const locale of ["th-TH", "en-US"]) {
  (enabled ? test : test.skip)(`ordinary CHAT, details, stop and recovery at ${width}px in ${locale}`, async () => {
    const { f, config, hold, prompts } = await chatFixture();
    const context = await browser.newContext({ viewport: { width, height: 840 }, locale, serviceWorkers: "block" });
    const copy = locale === "th-TH" ? th : en;
    const errors: string[] = [];
    await context.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== "http://localhost:3099") { errors.push("external request"); await route.abort(); return; }
      const response = await f.request(url.pathname + url.search, request.method(), request.postData() ? request.postDataJSON() : undefined,
        { ...request.headers(), host: "localhost:3099" });
      await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    page.on("pageerror", error => errors.push(error.message));
    const composer = page.locator("#message");
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    try {
      await page.goto("http://localhost:3099/s16/chat/conversation");
      await composer.fill("Hello");
      await composer.press("Enter");
      await page.getByText(config.reply, { exact: true }).waitFor();
      expect(await fits()).toBe(true);
      expect(await page.getByText(copy["s16.harness.answer"]).isVisible()).toBe(false);
      const details = page.locator(".harness-detail summary");
      await details.focus();
      await page.keyboard.press("Enter");
      await page.getByText(copy["s16.harness.answer"]).waitFor();
      expect(await page.locator("body").innerText()).not.toContain("private activity");
      await page.reload();
      await page.getByText(config.reply, { exact: true }).waitFor();
      expect(prompts).toHaveLength(1);
      const gate = hold();
      await composer.fill("How are you?");
      await composer.press("Enter");
      await page.getByText(copy["s16.harness.followUp"], { exact: false }).first().waitFor();
      expect(await composer.isEnabled()).toBe(true);
      await page.getByRole("button", { name: copy["s16.chat.stop"], exact: true }).click();
      await page.getByText(copy["s16.chat.stopped"], { exact: true }).first().waitFor();
      gate.release.resolve();
      config.connected = false;
      await composer.fill("Hello again");
      await composer.press("Enter");
      await page.getByText(copy["s16.harness.connect"]).waitFor();
      expect(await fits()).toBe(true);
      await page.getByRole("button", { name: copy["s16.harness.open"] }).click();
      await page.locator("#codex-settings").getByRole("button", { name: copy["s16.codex.start"] }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
      await f.close();
    }
  }, 30000);
}

(enabled ? test : test.skip)("phone chat stays mounted during polling and hides private data on a failed read", async () => {
  const { f, config, prompts } = await chatFixture();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "th-TH", serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.clock.install();
  const hold = () => ({ entered: Promise.withResolvers<void>(), release: Promise.withResolvers<"ok" | "expired">() });
  let pending: ReturnType<typeof hold> | undefined;
  const release = (outcome: "ok" | "expired") => { pending?.release.resolve(outcome); pending = undefined; };
  await context.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== "http://localhost:3099") return route.abort();
    const gate = url.pathname === "/api/s16/client/conversations/conversation" ? pending : undefined;
    if (gate) {
      gate.entered.resolve();
      if (await gate.release.promise === "expired") return route.fulfill({ status: 401, json: { error: "authentication_required" } });
    }
    const response = await f.request(url.pathname + url.search, request.method(), request.postData() ? request.postDataJSON() : undefined,
      { ...request.headers(), host: "localhost:3099" });
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
  });
  try {
    await page.goto("http://localhost:3099/s16/chat/conversation");
    const home = page.locator(".chat-empty .empty");
    const loading = page.locator(".transcript").getByText(th["s16.common.loading"], { exact: true });
    const holdPoll = async () => {
      pending = hold();
      await page.clock.fastForward(4000);
      await pending.entered.promise;
      await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      expect(await loading.isVisible()).toBe(false);
    };
    await home.waitFor();
    await holdPoll();
    expect(await home.isVisible()).toBe(true);
    const complete = page.waitForResponse(r => r.url().endsWith("/conversations/conversation"));
    release("ok");
    await complete;
    const composer = page.locator("#message");
    await composer.fill("Hello");
    await composer.press("Enter");
    const reply = page.getByText(config.reply, { exact: true });
    await reply.waitFor();
    await composer.fill("Next message");
    await holdPoll();
    expect(await reply.isVisible()).toBe(true);
    expect(await composer.inputValue()).toBe("Next message");
    // The old projection still expires if its replacement stalls.
    await page.clock.fastForward(2000);
    await loading.waitFor();
    expect(await reply.count()).toBe(0);
    const received = page.waitForResponse(r => r.url().endsWith("/conversations/conversation"));
    release("ok");
    await received;
    await reply.waitFor();
    await holdPoll();
    expect(await reply.isVisible()).toBe(true);
    release("expired");
    await page.getByText(th["s16.common.authenticationRequired"], { exact: true }).waitFor();
    expect(await reply.count()).toBe(0);
    expect(prompts).toHaveLength(1);
  } finally {
    release("expired");
    await context.close();
    await f.close();
  }
}, 20000);
