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
