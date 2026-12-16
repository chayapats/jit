import { expect, test } from "bun:test";
import { chromium, webkit } from "playwright-core";
import { th } from "../src/i18n/th";
import { trialFixture } from "./fixtures/h16-owner-trial";
import { publicReader } from "../src/s16/assistant/web";

for (const [name, engine, executablePath] of [
  ["Chromium", chromium, process.env.JIT_BROWSER_EXECUTABLE],
  ["WebKit", webkit, process.env.JIT_WEBKIT_EXECUTABLE],
] as const) {
  const run = process.env.JIT_S16_BROWSER_TESTS === "1" && executablePath ? test : test.skip;
  run(`assistant in ${name} handles setup, normal chat, search, reload, account and mobile navigation`, async () => {
    const browser = await engine.launch({ executablePath: executablePath!, headless: true });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req => f.service.fetch(req) });
    const origin = server.url.origin;
    const destinations: string[] = [];
    const f = await trialFixture(origin, publicReader(async url => {
      destinations.push(url);
      return new Response("<rss><item><title>Jit technology</title><link>https://example.org/day</link><description>Jit technology</description><pubDate>" + new Date().toUTCString() + "</pubDate></item></rss>");
    }));
    try {
      const errors: string[] = [];
      const page = await browser.newPage({ viewport: {width: 375, height: 740}, isMobile:true, hasTouch:true, locale:"th-TH", serviceWorkers:"block" });
      page.on("pageerror", error => errors.push(error.name));
      page.setDefaultTimeout(8500);
      await page.context().addCookies([{name:"jit_s14", value:f.cookie, url:origin, httpOnly:true, sameSite:"Strict"}]);
      await page.goto(origin + "/s16/chat/conversation");
      await page.getByRole("button",{name:th["s16.codex.reviewButton"]}).click();
      await page.locator(".account-confirm input").check();
      await page.locator("dialog[open] .account-primary").first().click();
      const model = page.locator("#chat-model");
      await model.waitFor();
      const draft = page.locator("#message");
      await page.locator(".starters .starter").first().waitFor();
      for (const width of [320,375,430,1024,375]) {
        await page.setViewportSize({width, height:740});
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
          document.querySelector("button.send")!.getBoundingClientRect().right <= innerWidth)).toBe(true);
      }
      await model.click();
      const panel = page.locator(".model-sheet");
      await panel.getByRole("button", {name:"Medium", exact:true}).click();
      await panel.getByRole("button", {name:th["s16.common.close"],exact:true}).click();
      await page.reload();
      expect(await model.innerText()).toContain("Medium");
      await draft.fill("private-marker");
      await page.locator("button.send").click();
      await page.locator(".result").first().waitFor();
      expect(destinations).toEqual([]);
      await page.locator(".web-trigger").click();
      await page.locator(".web-query").fill("Jit technology");
      expect(destinations).toEqual([]);
      await page.locator("dialog[open] .account-primary").click();
      await page.locator('.result a[href="https://example.org/day"]').first().waitFor();
      expect(destinations.length).toBeGreaterThan(0);
      expect(destinations.every(url => url.includes("Jit%20technology") && !url.includes("private-marker"))).toBe(true);
      expect(await page.locator(".harness-detail,.status-done").count()).toBe(0);
      await page.locator(".menu-toggle").click();
      await page.locator(".tool-menu summary").first().click();
      expect(await page.locator(".tool-menu button:visible").count()).toBeGreaterThan(2);
      await page.reload();
      await page.locator(".result").nth(1).waitFor();
      expect(f.state.turns).toBe(2);
      expect(errors).toEqual([]);
    } finally { server.stop(true); await browser.close(); await f.close(); }
  },45000);
}
