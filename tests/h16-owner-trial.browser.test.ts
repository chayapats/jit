import { expect, test } from "bun:test";
import { chromium, webkit } from "playwright-core";
import { th } from "../src/i18n/th";
import { trialFixture } from "./fixtures/h16-owner-trial";

for (const [name, engine, executablePath] of [
  ["Chromium", chromium, process.env.JIT_BROWSER_EXECUTABLE],
  ["WebKit", webkit, process.env.JIT_WEBKIT_EXECUTABLE],
] as const) {
  const run = process.env.JIT_S16_BROWSER_TESTS === "1" && executablePath ? test : test.skip;
  run(`phone trial in ${name} restores a failed message for editing without dispatch or overwriting a draft`, async () => {
    const browser = await engine.launch({ executablePath: executablePath!, headless: true });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req => f.service.fetch(req) });
    const origin = server.url.origin;
    const f = await trialFixture(origin);
    try {
      const { revision } = await (await f.request("codex-account")).json();
      expect((await f.request("codex-account", { action: "confirmReloadOff", revision })).status).toBe(200);
      f.state.warning = { message: "Unrecognized" };
      const choice = { model: "gpt-6.2-sol", effort: "medium" };
      await f.message("Hello there", "incomplete", choice);
      const page = await browser.newPage({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true, locale: "th-TH", serviceWorkers: "block" });
      page.setDefaultTimeout(6500);
      await page.context().addCookies([{ name: "jit_s14", value: f.cookie, url: origin, httpOnly: true, sameSite: "Strict" }]);
      await page.goto(origin + "/s16/chat/conversation");
      const draft = page.locator("#message");
      const edit = page.getByRole("button", { name: th["s16.harness.restore"] });
      await edit.waitFor();
      await draft.fill("My new draft");
      await edit.waitFor({ state: "hidden" });
      expect(await draft.inputValue()).toBe("My new draft");
      await draft.fill("");
      await edit.click();
      expect(await draft.inputValue()).toBe("Hello there");
      expect(f.state.turns).toBe(1);
      expect(await page.locator("#chat-model").getAttribute("title")).toContain("GPT-6.2 Sol · Medium");
      await page.evaluate(() => { Storage.prototype.setItem = () => { throw new Error("blocked"); }; });
      await page.locator("#chat-model").click();
      const panel = page.locator(".model-sheet");
      await panel.getByRole("button", { name: th["s16.start.high"], exact: true }).click();
      await panel.getByText(th["s16.picker.memoryOnly"]).waitFor();
      await panel.getByRole("button", { name: th["s16.picker.apply"] }).click();
      expect(await page.locator("#chat-model").getAttribute("title")).toContain("GPT-6.2 Sol · High");
      expect(f.state.turns).toBe(1);
      await page.reload();
      await page.evaluate(() => localStorage.setItem("jit.s16.chat-choice.v1", JSON.stringify({ model: "gpt-6-luna", effort: "ultra" })));
      await page.reload();
      expect(await page.locator("#chat-model").innerText()).toContain(th["s16.picker.unavailable"]);
      await draft.fill("Do not change my selection");
      expect(await page.locator("button.send").isDisabled()).toBe(true);
      await draft.press("Enter");
      expect(await draft.inputValue()).toBe("Do not change my selection");
      expect(f.state.turns).toBe(1);
    } finally { server.stop(true); await browser.close(); await f.close(); }
  }, 30000);
  run(`phone trial in ${name} keeps a draft through exact approval and displays a scripted answer`, async () => {
    const browser = await engine.launch({ executablePath: executablePath!, headless: true });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req => f.service.fetch(req) });
    const origin = server.url.origin;
    const f = await trialFixture(origin);
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true, locale: "th-TH", serviceWorkers: "block" });
      page.setDefaultTimeout(6500);
      await page.context().addCookies([{ name: "jit_s14", value: f.cookie, url: origin, httpOnly: true, sameSite: "Strict" }]);
      await page.goto(origin + "/s16/chat/conversation");
      const draft = page.locator("#message");
      await draft.fill("Hello there");
      const picker = page.locator("#chat-model");
      await picker.click();
      const panel = page.locator(".model-sheet");
      expect(await panel.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
      await panel.locator(".model-options summary").click();
      await panel.getByRole("button", { name: "GPT-6.3 Astra" }).click();
      await panel.getByRole("button", { name: th["s16.start.high"], exact: true }).click();
      await panel.getByRole("button", { name: th["s16.common.close"], exact: true }).click();
      expect(await picker.getAttribute("title")).toContain("GPT-6.3 Astra · High");
      expect(await draft.inputValue()).toBe("Hello there");
      await page.reload();
      expect(await picker.getAttribute("title")).toContain("GPT-6.3 Astra · High");
      expect(f.state.turns).toBe(0);
      await draft.fill("Hello there");
      await page.getByRole("button", { name: th["s16.codex.reviewButton"] }).click();
      const sheet = page.locator("#codex-settings");
      const accept = sheet.getByRole("button", { name: th["s16.codex.trialStart"] });
      await sheet.getByText("owner@example.test", { exact: true }).waitFor();
      expect(await sheet.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
      expect(await accept.isDisabled()).toBe(true);
      await sheet.getByRole("checkbox").check();
      await sheet.getByRole("button", { name: th["s16.common.close"], exact: true }).click();
      await draft.press("Enter");
      expect(await accept.isDisabled()).toBe(true);
      await sheet.getByRole("checkbox").check();
      await accept.click();
      await sheet.waitFor({ state: "detached" });
      expect(f.state.turns).toBe(0);
      expect(await draft.inputValue()).toBe("Hello there");
      expect(await page.locator("body").innerText()).not.toContain("owner@example.test");
      await draft.press("Enter");
      await page.getByText("Synthetic answer", { exact: true }).first().waitFor();
      expect(f.state.turns).toBe(1);
      expect(f.state.choices).toEqual(["gpt-6.3-astra/high"]);
      await page.reload();
      await page.getByText("Synthetic answer", { exact: true }).first().waitFor();
      expect(f.state.turns).toBe(1);
      expect(await picker.getAttribute("title")).toContain("GPT-6.3 Astra · High");
      await picker.click();
      await panel.locator(".model-options summary").click();
      await panel.locator(".model-more").click();
      await panel.getByRole("button", { name: "GPT-6 Luna", exact: true }).click();
      expect(await panel.getByRole("button", { name: th["s16.start.ultra"] }).count()).toBe(0);
      await panel.getByRole("button", { name: th["s16.common.close"], exact: true }).click();
      expect(await picker.getAttribute("title")).toContain("GPT-6 Luna · High");
      await picker.click();
      await panel.getByRole("button", { name: th["s16.start.medium"], exact: true }).click();
      await page.reload();
      expect(await picker.getAttribute("title")).toContain("GPT-6 Luna · Medium");
      await page.goto(origin + "/s16/chat/another");
      expect(await picker.getAttribute("title")).toContain("GPT-6 Luna · Medium");
      expect(f.state.turns).toBe(1);
      f.state.now += 8 * 3600_000;
      await draft.fill("Renew before sending");
      await draft.press("Enter");
      await sheet.getByRole("checkbox").waitFor();
      expect(await draft.inputValue()).toBe("Renew before sending");
      expect(f.state.turns).toBe(1);
    } finally { server.stop(true); await browser.close(); await f.close(); }
  }, 30000);
}
