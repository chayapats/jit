import { expect, test } from "bun:test";
import { chromium, webkit } from "playwright-core";
import { th } from "../src/i18n/th";
import { en } from "../src/i18n/en";
import { trialFixture } from "./fixtures/h16-owner-trial";

for (const [locale, width, copy, fault, engine = chromium] of [
  ["en-US", 390, en, null], ["th-TH", 1440, th, null],
  ["en-US", 390, en, null, webkit],
  ["en-US", 390, en, "slow bootstrap"], ["en-US", 390, en, "lost edit receipts"],
  ["en-US", 390, en, "revocation during receipt recovery"],
] as const)
test.skipIf(process.env.JIT_S16_BROWSER_TESTS !== "1" || engine === webkit && !process.env.JIT_WEBKIT_EXECUTABLE)(
  fault ? "390px report with " + fault : `first file, reviewed method, correction, rollback and revocation in ${locale} (${engine.name()})`, async () => {
  const executablePath = engine === webkit ? process.env.JIT_WEBKIT_EXECUTABLE : process.env.JIT_BROWSER_EXECUTABLE;
  const browser = await engine.launch({ executablePath: executablePath! });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req => f.service.fetch(req) });
  const origin = server.url.origin;
  const f = await trialFixture(origin, { lookup: async () => null }, undefined, undefined, undefined, "https://hooks.example.org");
  const release = Promise.withResolvers<void>();
  try {
    const { revision } = await (await f.request("codex-account")).json();
    expect((await f.request("codex-account", { action: "enableWorkspace", revision })).ok).toBe(true);
    const page = await browser.newPage({ viewport: { width, height: 810 }, locale, serviceWorkers: "block" });
    page.setDefaultTimeout(6500);
    await page.context().addCookies([{ name: "jit_s14", value: f.cookie, url: origin, httpOnly: true, sameSite: "Strict" }]);
    let file = "";
    const start = performance.now();
    await page.goto(origin + "/s16/chat/conversation");
    await page.locator(".empty-mark").waitFor();
    expect(await page.locator(".starter,.sample-report,.first-report").count()).toBe(0);
    const attach = async (week = 2) => {
      // On navigation the initial composer can be replaced by the personal
      // composer. Use the owner's enabled button and its actual file chooser.
      const [picker] = await Promise.all([
        page.waitForEvent("filechooser"),
        page.locator(".composer").getByRole("button", { name: copy["s16.files.attach"], exact: true }).click(),
      ]);
      const upload = page.waitForResponse(res => res.request().method() === "POST" && res.url().endsWith("/uploads"));
      await picker.setFiles({
        name: "Campaign.csv", mimeType: "text/csv", buffer: Buffer.from("week,views,saves\n" +
          (week === 2 ? "1,1200,100\n2,1500,128\n" : "3,1800,156\n")),
      });
      file = (await (await upload).json()).id;
      await page.locator("button.send:enabled").waitFor();
      expect(await page.locator("#message").inputValue()).toBe("");
      expect(await page.locator(".upload-chip summary").count()).toBe(0);
    };
    await attach();
    expect(file.length).toBeGreaterThan(0);
    expect(f.state.turns).toBe(0);
    f.state.calls = [{ tool: "file_read", arguments: { id: file, offset: 0 } }];
    f.state.answer = JSON.stringify({ findings: [{ source: 1, quote: "2,1500,128" }], assessment: "128 saves in week two." });
    const revalidating = Promise.withResolvers<void>();
    if (fault === "slow bootstrap") await page.route("**/client/bootstrap", async route => {
      revalidating.resolve();
      await release.promise;
      await route.continue();
    }, { times: 1 });
    await page.locator("button.send").click();
    await page.locator(".result").first().waitFor();
    expect(await page.locator(".result").first().innerText()).toContain("128");
    expect(performance.now() - start).toBeLessThan(300000);
    expect(await page.locator(".exchange .source-details:visible,.exchange .model-usage:visible,.exchange .method-toggle:visible").count()).toBe(0);
    expect(await page.locator(".exchange").innerText()).not.toContain(copy["s16.common.details"]);
    expect(await page.locator(".exchange").innerText()).not.toContain("2,1500,128");
    const sheet = page.locator("main .method-sheet");
    const options = async () => {
      await page.locator(".answer-options > summary").first().click();
      if (fault === "slow bootstrap") {
        await revalidating.promise;
        expect(await page.locator("main .method-toggle").first().isDisabled()).toBe(true);
        expect(f.service.skills!.records()).toHaveLength(0);
        release.resolve();
      }
      await page.locator("main .method-toggle").first().click();
    };
    await options();
    await sheet.locator(".prepare-method").waitFor();
    expect(await sheet.locator(".prepare-method").evaluate(button => {
      const area = button.closest(".transcript")!.getBoundingClientRect(), box = button.getBoundingClientRect();
      return box.top >= area.top && box.bottom <= area.bottom;
    })).toBe(true);
    expect(await page.locator(".answer-sources").innerText()).toContain("2,1500,128");
    const confirm = async (first = false) => {
      await sheet.locator(".prepare-method").click();
      if (first) await sheet.locator(".activate-method").click();
      await sheet.locator(".use-method, [role=alert]").waitFor();
      expect(await sheet.getByRole("alert").allTextContents()).toEqual([]);
      expect(await sheet.locator(".use-method").isVisible()).toBe(true);
      const { items } = await (await f.request("skills")).json();
      expect(items[0].record.review.executable).toBe(false);
      expect(items[0].record.review.availability.kind).toBe("bots");
      return items[0].record.activePin;
    };
    const pin = await confirm(true);
    if (fault === "slow bootstrap") return;
    const commands: { kind: string; requestId: string }[] = [], checks: string[] = [];
    if (fault) {
      await page.route("**/skills/commands/*", async route => {
        expect(route.request().method()).toBe("GET");
        checks.push(route.request().url().split("/").at(-1)!);
        if (fault === "revocation during receipt recovery" && checks.length === 2) {
          const record = f.service.skills!.records()[0]!;
          const revoked = await f.request("skills/commands", { contract: "s16-skill-command/v1", requestId: "withdraw",
            kind: "skill.revoke", skillId: record.id, expectedRevision: record.revision });
          expect(revoked.ok).toBe(true);
        }
        await route.continue();
      });
      await page.route("**/skills/commands", async route => {
        const { kind, requestId } = route.request().postDataJSON();
        commands.push({ kind, requestId });
        // The service committed the command. Only the browser loses its response.
        const reply = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        try { expect(reply.status()).toBe(200); await route.abort("failed"); }
        finally { await reply.dispose(); }
      });
    }
    await sheet.locator(".method-actions").first().locator("button").last().click();
    if (fault === "revocation during receipt recovery") {
      await sheet.locator(".prepare-method").click();
      await sheet.getByRole("alert").waitFor();
      expect(await sheet.locator(".use-method,.activate-method").count()).toBe(0);
      expect(f.service.skills!.records()[0]!.state).toBe("revoked");
    } else expect(await confirm()).not.toBe(pin);
    if (fault) {
      expect(commands.map(c => c.kind)).toEqual(["skill.update", "skill.review"]);
      expect(checks).toEqual(commands.map(c => c.requestId));
      expect(f.service.skills!.records()).toHaveLength(1);
      expect(f.service.skills!.records()[0]!.revision).toBe(fault === "lost edit receipts" ? 4 : 5);
      return;
    }
    await sheet.getByText(copy["s16.report.undo"]).click();
    expect(await confirm()).toBe(pin);
    await sheet.locator(".use-method").click();
    await sheet.waitFor({ state: "hidden" });
    const draft = await page.locator("#message").inputValue();
    expect(draft).toContain(copy["s16.report.brief"]);
    expect(draft).not.toContain("128");
    await page.locator("#message").fill("");
    const firstFile = file;
    await attach(3);
    expect(file).not.toBe(firstFile);
    f.state.answer = JSON.stringify({ findings: [{ source: 1, quote: "3,1800,156" }], assessment: "156 saves in week three." });
    f.state.calls = [{ tool: "file_read", arguments: { id: file, offset: 0 } }];
    await page.locator("button.send").click();
    await page.locator(".result").nth(1).waitFor();
    expect(await page.locator(".owner-message").nth(1).innerText()).toContain(copy["s16.report.brief"]);
    expect(await page.locator(".result").nth(1).innerText()).toContain("156");
    expect(await page.locator(".result").nth(1).innerText()).not.toContain("128");
    expect(f.state.turns).toBe(2);
    await page.reload();
    await options();
    await sheet.locator(".schedule-method").click();
    await page.locator(".routine-sheet").waitFor();
    const schedule = page.locator(".routine-sheet");
    expect(await schedule.innerText()).not.toContain("Campaign.csv");
    await schedule.getByRole("button", { name: copy["s16.routine.sheet.review"], exact: true }).click();
    await schedule.getByText(copy["s16.routine.automatic"], { exact: true }).waitFor();
    await schedule.getByRole("button", { name: copy["s16.routine.enableSchedule"], exact: true }).click();
    await schedule.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: copy["s16.routine.pause"], exact: true }).waitFor();
    expect(await page.getByRole("button", { name: copy["s16.routine.start"], exact: true }).count()).toBe(0);
    expect((await (await f.request("routines")).json()).routines[0].routine.automaticSchedule).toBe(true);
    await page.getByText(copy["s16.routine.source.autoLead"], { exact: true }).waitFor();
    await page.locator("#routine-source-kind").selectOption("signed");
    await page.locator("#routine-source-names").fill("inbox.updated");
    await page.getByRole("button", { name: copy["s16.routine.source.enable"], exact: true }).click();
    await page.locator(".routine-source").first().waitFor();
    const { routines } = await (await f.request("routines")).json();
    const detail = await (await f.request("routines/" + routines[0].routine.id)).json();
    expect(detail.sources[0].automatic).toBe(true);
    const expected = "https://hooks.example.org" + detail.sources[0].path;
    expect(await page.locator(".routine-secret code").first().innerText()).toBe(expected);
    expect(await page.locator(".routine-source code").first().innerText()).toBe(expected);
    expect(f.state.turns).toBe(2);
    await page.goto(origin + "/s16/chat/conversation");
    const catalog = f.service.skills!.options;
    const recipients = catalog.recipients;
    catalog.recipients = () => recipients().map(r => ({ ...r, revision: r.revision + 1 }));
    await attach(4);
    f.state.calls = [{ tool: "file_read", arguments: { id: file, offset: 0 } }];
    await page.locator("button.send").click();
    await page.locator(".result").nth(2).waitFor();
    expect(await page.locator(".owner-message").nth(2).innerText()).toContain(copy["s16.report.summarize"]);
    await options();
    await sheet.locator(".activate-method").waitFor();
    expect(await sheet.locator(".use-method").count()).toBe(0);
    catalog.recipients = recipients;
    await page.reload();
    await options();
    await sheet.locator(".disable-method").click();
    await sheet.waitFor({ state: "hidden" });
    expect((await (await f.request("skills")).json()).items[0].record.state).toBe("revoked");
  } finally { release.resolve(); server.stop(true); await browser.close(); await f.close(); }
}, 60000);
