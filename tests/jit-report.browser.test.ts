import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { en } from "../src/i18n/en";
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
    await page.locator(".empty-mark").waitFor();
    expect(await page.locator(".starter,.sample-report,.first-report").count()).toBe(0);
    const attach = async () => {
      await page.locator(".composer input[type=file]").setInputFiles({
        name: "Campaign.csv", mimeType: "text/csv", buffer: Buffer.from("week,views,saves\n1,1200,100\n2,1500,128\n"),
      });
      await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("button.send")?.disabled);
      expect(await page.locator("#message").inputValue()).toBe("");
      expect(await page.locator(".upload-chip summary").count()).toBe(0);
    };
    await attach();
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("button.send")?.disabled);
    expect(file.length).toBeGreaterThan(0);
    expect(f.state.turns).toBe(0);
    f.state.calls = [{ tool: "file_read", arguments: { id: file, offset: 0 } }];
    f.state.answer = JSON.stringify({ findings: [{ source: 1, quote: "2,1500,128" }], assessment: "128 saves in week two." });
    await page.locator("button.send").click();
    await page.locator(".result").first().waitFor();
    expect(await page.locator(".result").first().innerText()).toContain("128");
    expect(performance.now() - start).toBeLessThan(300000);
    expect(await page.locator(".exchange .source-details:visible,.exchange .model-usage:visible,.exchange .method-toggle:visible").count()).toBe(0);
    expect(await page.locator(".exchange").innerText()).not.toContain("Details");
    expect(await page.locator(".exchange").innerText()).not.toContain("2,1500,128");
    const sheet = page.locator("main .method-sheet");
    const options = async () => {
      await page.locator(".answer-options > summary").first().click();
      await page.locator("main .method-toggle").first().click();
    };
    await options();
    expect(await page.locator(".answer-sources").innerText()).toContain("2,1500,128");
    const confirm = async (first = false) => {
      await sheet.locator(".prepare-method").click();
      if (first) await sheet.locator(".activate-method").click();
      await sheet.locator(".use-method").waitFor();
      const { items } = await (await f.request("skills")).json();
      expect(items[0].record.review.executable).toBe(false);
      expect(items[0].record.review.availability.kind).toBe("bots");
      return items[0].record.activePin;
    };
    const pin = await confirm(true);
    await sheet.locator(".method-actions").first().locator("button").last().click();
    expect(await confirm()).not.toBe(pin);
    await sheet.getByText("Restore previous method").click();
    expect(await confirm()).toBe(pin);
    await sheet.locator(".use-method").click();
    await sheet.waitFor({ state: "hidden" });
    const draft = await page.locator("#message").inputValue();
    expect(draft).toContain("three findings");
    expect(draft).not.toContain("128");
    await page.locator("#message").fill("");
    await attach();
    f.state.calls = [{ tool: "file_read", arguments: { id: file, offset: 0 } }];
    await page.locator("button.send").click();
    await page.locator(".result").nth(1).waitFor();
    expect(await page.locator(".owner-message").nth(1).innerText()).toContain("three findings");
    expect(f.state.turns).toBe(2);
    await page.reload();
    await options();
    await sheet.locator(".schedule-method").click();
    await page.locator(".routine-sheet").waitFor();
    const schedule = page.locator(".routine-sheet");
    expect(await schedule.innerText()).not.toContain("Campaign.csv");
    await schedule.getByRole("button", { name: en["s16.routine.sheet.review"], exact: true }).click();
    await schedule.getByText(en["s16.routine.automatic"], { exact: true }).waitFor();
    await schedule.getByRole("button", { name: en["s16.routine.enableSchedule"], exact: true }).click();
    await schedule.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: en["s16.routine.pause"], exact: true }).waitFor();
    expect(await page.getByRole("button", { name: en["s16.routine.start"], exact: true }).count()).toBe(0);
    expect((await (await f.request("routines")).json()).routines[0].routine.automaticSchedule).toBe(true);
    await page.getByText(en["s16.routine.source.autoLead"], { exact: true }).waitFor();
    await page.locator("#routine-source-kind").selectOption("signed");
    await page.locator("#routine-source-names").fill("inbox.updated");
    await page.getByRole("button", { name: en["s16.routine.source.enable"], exact: true }).click();
    await page.locator(".routine-source").first().waitFor();
    const { routines } = await (await f.request("routines")).json();
    const detail = await (await f.request("routines/" + routines[0].routine.id)).json();
    expect(detail.sources[0].automatic).toBe(true);
    expect(f.state.turns).toBe(2);
    await page.goto(origin + "/s16/chat/conversation");
    await options();
    await sheet.locator(".disable-method").click();
    await sheet.waitFor({ state: "hidden" });
    expect((await (await f.request("skills")).json()).items[0].record.state).toBe("revoked");
  } finally { server.stop(true); await browser.close(); await f.close(); }
}, 60000);
