import { expect, test } from "bun:test";
import { chromium, webkit } from "playwright-core";
import { trialFixture } from "./fixtures/h16-owner-trial";
import { en } from "../src/i18n/en";
import { th } from "../src/i18n/th";

for (const [engine, executablePath, width, locale, labels] of [
  [chromium, process.env.JIT_BROWSER_EXECUTABLE, 1440, "en-US", en],
  [webkit, process.env.JIT_WEBKIT_EXECUTABLE, 390, "th-TH", th],
] as const) {
  const run = process.env.JIT_S16_BROWSER_TESTS === "1" && executablePath ? test : test.skip;
  run(`Paper navigation keeps one conversation, its reading position and a single pending send at ${width}`, async () => {
    const browser = await engine.launch({ executablePath: executablePath!, headless: true });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request => f.service.fetch(request) });
    const origin = server.url.origin;
    const f = await trialFixture(origin, { lookup: async () => null });
    const release = Promise.withResolvers<void>();
    try {
      const { revision } = await (await f.request("codex-account")).json();
      expect((await f.request("codex-account", { action: "enableWorkspace", revision })).ok).toBe(true);
      f.state.answer = "Reading position. ".repeat(420);
      await f.message("Explain the draft", "first", { model: "gpt-6.2-sol", effort: "medium" });
      const page = await browser.newPage({ viewport: { width, height: 844 }, locale, reducedMotion: "reduce",
        colorScheme: width === 390 ? "dark" : "light", serviceWorkers: "block" });
      page.setDefaultTimeout(5000);
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.context().addCookies([{ name: "jit_s14", value: f.cookie, url: origin, httpOnly: true, sameSite: "Strict" }]);
      const chat = origin + "/s16/chat/conversation";
      const draft = page.locator("#message"), menu = page.locator(".menu-toggle");
      const rail = async () => { if (width === 390) await menu.click(); };
      const files = async () => { await rail(); await page.locator(".files-entry").click(); await page.locator("#library-title").waitFor(); };
      const geometry = () => page.evaluate(() => {
        const box = (selector: string) => {
          const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
          return [x, y, width, height];
        };
        return [getComputedStyle(document.querySelector("main")!).backgroundColor, box(".chat-header"), box(".chat-title .jit-bloom"),
          ...[".rail-new", ".files-entry", ".search-entry", ".rail-toggle", ".menu-toggle", ".header-new"].map(box)];
      });
      await page.goto(chat);
      await page.locator(".result").waitFor();
      await page.evaluate(() => document.fonts.ready);
      const layout = await geometry();
      await draft.fill("Private unfinished draft");
      const actionColors = (selector: string) => page.locator(selector).evaluate(node => {
        const { backgroundColor, color } = getComputedStyle(node);
        return [backgroundColor, color];
      });
      const primary = width === 390 ? ["rgb(247, 244, 239)", "rgb(25, 24, 22)"] : ["rgb(40, 36, 32)", "rgb(255, 255, 255)"];
      expect(await actionColors("button.send:enabled")).toEqual(primary);
      const transcript = page.locator(".transcript");
      await transcript.evaluate(node => { node.scrollTop = 160; });
      await page.waitForFunction(() => document.querySelector(".transcript")?.scrollTop === 160);
      if (width === 390) {
        await menu.click();
        await page.keyboard.press("Escape");
        expect(await menu.evaluate(node => node === document.activeElement)).toBe(true);
      }
      await files();
      expect(await geometry()).toEqual(layout);
      expect(await actionColors(".feature-body form button.primary")).toEqual(primary);
      expect(await page.evaluate(() => JSON.stringify(history.state))).not.toContain("conversation");
      await page.locator(width === 1440 ? ".rail-new" : ".header-new").click();
      await page.locator(".empty-mark").waitFor();
      expect(await draft.inputValue()).toBe("");
      await page.goBack();
      await page.locator("#library-title").waitFor();
      if (width === 1440) {
        await page.locator(".rail-toggle").click();
        expect(await page.locator(".rail").isVisible()).toBe(false);
      }
      await page.keyboard.press("Control+k");
      await page.locator("#installation-query").waitFor();
      expect(await page.locator("#installation-query").evaluate(node => node === document.activeElement)).toBe(true);
      await page.goBack();
      await page.locator("#library-title").waitFor();
      await page.goForward();
      await page.locator("#installation-query").waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".result").waitFor();
      expect(page.url()).toBe(chat);
      expect(await draft.inputValue()).toBe("Private unfinished draft");
      expect(await transcript.evaluate(node => node.scrollTop)).toBe(160);
      if (width === 1440) {
        expect(await page.locator(".rail").isVisible()).toBe(false);
        await page.locator(".rail-toggle").click();
      }
      const advanced = async (name: string) => {
        await rail(); await page.locator(".settings-entry").click();
        const tools = page.locator(".preferences .tool-menu");
        if (await tools.getAttribute("open") === null) await tools.locator("summary").click();
        await tools.getByRole("button", { name }).click();
        await page.locator(".feature-body > section").waitFor();
        expect(await geometry()).toEqual(layout);
      };
      await advanced(labels["s16.nav.computers"]);
      await advanced(labels["s16.nav.allBots"]);
      await page.goBack();
      await page.locator("#computers-title").waitFor();
      await page.goForward();
      await page.locator("#bots-title").waitFor();
      await advanced(labels["s16.nav.routines"]);
      await advanced(labels["s16.nav.memory"]);
      await advanced(labels["s16.nav.connections"]);
      await page.locator("#tab-sources").focus();
      await page.keyboard.press("End");
      expect(await page.locator("#tab-skills").getAttribute("aria-selected")).toBe("true");
      await files();
      await page.goBack();
      expect(await page.locator("#tab-skills").getAttribute("aria-selected")).toBe("true");
      await page.locator(".header-chat").click();
      await page.locator(".result").waitFor();
      expect(await draft.inputValue()).toBe("Private unfinished draft");
      expect(await page.evaluate(() => JSON.stringify([history.state, localStorage, sessionStorage]))).not.toContain("unfinished");
      const submitted = Promise.withResolvers<void>();
      let sends = 0;
      await page.route("**/conversations/conversation/messages", async route => {
        sends++; const response = await route.fetch(); submitted.resolve();
        await release.promise; await route.fulfill({ response });
      });
      await page.locator("button.send").click();
      await submitted.promise;
      await files();
      const published = page.waitForResponse("**/client/bootstrap");
      release.resolve(); await published;
      expect(page.url()).toBe(origin + "/s16/artifacts");
      await page.goBack();
      await page.locator(".result").first().waitFor();
      expect(page.url()).toBe(chat);
      expect(await draft.inputValue()).toBe("");
      await page.goForward();
      await page.locator("#library-title").waitFor();
      if (width === 1440) await page.locator(".rail-toggle").click();
      await page.reload();
      await page.locator("#library-title").waitFor();
      expect(await page.locator(".rail").isVisible()).toBe(false);
      expect(sends).toBe(1);
      expect(errors).toEqual([]);
    } finally { release.resolve(); await browser.close(); await f.close(); server.stop(true); }
  }, 40000);
}
