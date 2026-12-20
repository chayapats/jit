import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { trialFixture } from "./fixtures/h16-owner-trial";

const run = process.env.JIT_S16_BROWSER_TESTS === "1" ? test : test.skip;
run("first file, reviewed method, another file draft, correction, rollback and revocation", async () => {
  const browser = await chromium.launch({ executablePath: process.env.JIT_BROWSER_EXECUTABLE! });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req => f.service.fetch(req) });
  const origin = server.url.origin;
  const f = await trialFixture(origin, { lookup: async () => null });
  try {
    const { revision } = await (await f.request("codex-account")).json();
    expect((await f.request("codex-account", { action: "enableWorkspace", revision })).ok).toBe(true);
    const page = await browser.newPage({ viewport: { width: 390, height: 810 }, locale: "en-US", serviceWorkers: "block" });
    page.setDefaultTimeout(6500);
    await page.context().addCookies([{ name: "jit_s14", value: f.cookie, url: origin, httpOnly: true, sameSite: "Strict" }]);
    let file = "";
    page.on("response", async res => {
      if (res.request().method() === "POST" && res.url().endsWith("/uploads")) file = (await res.json()).id;
    });
    const start = performance.now();
    await page.goto(origin + "/s16/chat/conversation");
    await page.locator(".sample-report").click();
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("button.send")?.disabled);
    expect(file.length).toBeGreaterThan(0);
    expect(f.state.turns).toBe(0);
    f.state.calls = [{ tool: "file_read", arguments: { id: file, offset: 0 } }];
    f.state.answer = JSON.stringify({ findings: [{ source: 1, quote: "2,1500,128" }], assessment: "128 saves in week two." });
    await page.locator("button.send").click();
    await page.locator(".result").first().waitFor();
    expect(await page.locator(".result").first().innerText()).toContain("128");
    expect(performance.now() - start).toBeLessThan(300000);
    const sheet = page.locator(".method-sheet");
    await page.locator(".method-toggle").click();
    const confirm = async () => {
      await sheet.locator(".prepare-method").click();
      await sheet.locator(".activate-method").click();
      await sheet.locator(".use-method").waitFor();
      const { items } = await (await f.request("skills")).json();
      expect(items[0].record.review.executable).toBe(false);
      expect(items[0].record.review.availability.kind).toBe("bots");
      return items[0].record.activePin;
    };
    const pin = await confirm();
    await sheet.locator(".method-actions").first().locator("button").last().click();
    expect(await confirm()).not.toBe(pin);
    await sheet.getByText("Restore previous method").click();
    expect(await confirm()).toBe(pin);
    await sheet.locator(".use-method").click();
    await sheet.waitFor({ state: "hidden" });
    const draft = await page.locator("#message").inputValue();
    expect(draft).toContain("three findings");
    expect(draft).not.toContain("128");
    await page.reload();
    await page.locator(".method-toggle").click();
    await sheet.locator(".schedule-method").click();
    await page.locator(".routine-sheet").waitFor();
    expect(await page.locator(".routine-sheet").innerText()).not.toContain("Jit-sample.csv");
    await page.goto(origin + "/s16/chat/conversation");
    await page.locator(".method-toggle").click();
    await sheet.locator(".disable-method").click();
    await sheet.waitFor({ state: "hidden" });
    expect((await (await f.request("skills")).json()).items[0].record.state).toBe("revoked");
  } finally { server.stop(true); await browser.close(); await f.close(); }
}, 60000);
