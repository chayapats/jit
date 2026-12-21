import { expect, test } from "bun:test";
import { chromium, webkit } from "playwright-core";
import { th } from "../src/i18n/th";
import { en } from "../src/i18n/en";
import { trialFixture } from "./fixtures/h16-owner-trial";
import { publicReader } from "../src/s16/assistant/web";

for (const [name, engine, executablePath] of [
  ["Chromium", chromium, process.env.JIT_BROWSER_EXECUTABLE],
  ["WebKit", webkit, process.env.JIT_WEBKIT_EXECUTABLE],
] as const) {
  const run = process.env.JIT_S16_BROWSER_TESTS === "1" && executablePath ? test : test.skip;
  run(`Everyday chat in ${name} keeps the draft, language and advanced controls accessible on a phone`, async () => {
    const browser = await engine.launch({ executablePath: executablePath!, headless: true });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req => f.service.fetch(req) });
    const origin = server.url.origin;
    const f = await trialFixture(origin, { lookup: async () => null });
    try {
      const { revision } = await (await f.request("codex-account")).json();
      expect((await f.request("codex-account", { action: "enableWorkspace", revision })).ok).toBe(true);
      const page = await browser.newPage({ viewport: { width: 320, height: 640 }, locale: "en-US", serviceWorkers: "block", colorScheme: "dark" });
      page.setDefaultTimeout(7000);
      await page.context().addCookies([{ name: "jit_s14", value: f.cookie, url: origin, httpOnly: true, sameSite: "Strict" }]);
      await page.goto(origin + "/s16/chat/conversation");
      await page.locator(".empty-mark").waitFor();
      expect(await page.locator(".starter,.first-report,.sample-report,main .method-toggle").count()).toBe(0);
      expect(await page.locator(".header-needs").count()).toBe(0);
      const draft = page.locator("#message");
      expect(await draft.inputValue()).toBe("");
      await draft.fill("Draft to keep");
      await page.locator(".menu-toggle").click();
      expect(await page.locator(".files-entry").isVisible()).toBe(true);
      expect(await page.locator(".web-trigger").isVisible()).toBe(false);
      await page.locator(".settings-entry").click();
      const settings = page.locator(".preferences");
      expect(await settings.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await settings.locator("select").selectOption("th");
      await settings.getByRole("heading", { name: th["s16.nav.settings"] }).waitFor();
      await settings.locator(".account-entry").click();
      await page.locator("#codex-settings .account-close").click();
      expect(await draft.inputValue()).toBe("Draft to keep");
      await page.reload();
      await page.getByRole("heading", { name: th["s16.chat.empty"] }).waitFor();
      await page.locator(".menu-toggle").click();
      await page.locator(".files-entry").click();
      await page.getByRole("heading", { name: th["s16.artifact.library"] }).waitFor();
      expect(await page.locator(".memory-filters").isVisible()).toBe(false);
      await page.locator(".search-options > summary").click();
      expect(await page.locator(".memory-filters").isVisible()).toBe(true);
      await page.locator(".header-chat").click();
      await page.locator(".empty-mark").waitFor();
      await page.locator(".menu-toggle").click();
      expect(await page.locator(".rail .tool-menu,.rail .bot,.rail .manage-helpers").count()).toBe(0);
      await page.locator(".settings-entry").click();
      await settings.locator(".tool-menu summary").click();
      await settings.locator(".manage-helpers").click();
      expect(await settings.isVisible()).toBe(false);
      await page.locator(".copy-assistant").first().click();
      const proposal = page.locator(".bot-proposal").first();
      await proposal.getByText(th["s16.bots.proposalDuplicate"], { exact: true }).waitFor();
      expect((await (await f.request("bots")).json()).bots).toHaveLength(1);
      await proposal.getByRole("button", { name: th["s16.bots.accept"] }).click();
      await page.locator("#bot-name").waitFor();
      expect((await (await f.request("bots")).json()).bots).toHaveLength(2);
      expect(f.state.turns).toBe(0);
    } finally { await f.close(); server.stop(true); await browser.close(); }
  }, 35000);

  run(`Jit in ${name} proposes a role in chat and keeps the next assignment inside one conversation`, async () => {
    const browser = await engine.launch({ executablePath: executablePath!, headless: true });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req => f.service.fetch(req) });
    const origin = server.url.origin;
    const f = await trialFixture(origin, { lookup: async () => null });
    try {
      const { revision } = await (await f.request("codex-account")).json();
      expect((await f.request("codex-account", { action: "enableWorkspace", revision })).ok).toBe(true);
      const page = await browser.newPage({ viewport: { width: 360, height: 760 }, locale: "en-US", serviceWorkers: "block" });
      page.setDefaultTimeout(7500);
      await page.context().addCookies([{ name: "jit_s14", value: f.cookie, url: origin, httpOnly: true, sameSite: "Strict" }]);
      const chat = origin + "/s16/chat/conversation";
      await page.goto(chat);
      const send = async (text: string) => {
        await page.locator("#message").fill(text);
        await page.locator("button.send").click();
      };
      f.state.calls = [{ tool: "propose_bot", arguments: { name: "Editor", responsibility: "Review my drafts" } }];
      await send("Create an editor bot");
      const card = page.locator(".bot-message .bot-proposal");
      await card.waitFor();
      expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await card.innerText()).toContain("Review my drafts");
      expect(page.url()).toBe(chat);
      await card.getByRole("button", { name: en["s16.bots.accept"] }).click();
      await page.locator(".helper-ready").waitFor();
      expect(page.url()).toBe(chat);
      const directory = await (await f.request("bots")).json();
      const editor = directory.bots.find((item: { name: string }) => item.name === "Editor");
      expect(editor).toBeDefined();
      f.state.calls = [{ tool: "delegate", arguments: { assignments: [{ to: editor.id, task: "Check paragraph one" }] } }];
      await send("Review this paragraph for clarity");
      const detail = page.locator(".children details");
      await page.locator(".result").nth(1).waitFor();
      expect(await detail.locator("summary").innerText()).toContain("1 of 1 complete");
      expect(await detail.locator(".child-card").isVisible()).toBe(false);
      await detail.locator("summary").click();
      expect(await detail.locator(".child-card").innerText()).toContain("Editor");
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.reload();
      await page.locator(".result").nth(1).waitFor();
      expect(await page.locator(".bot-proposal,.talk-to,.rail .bot,.chat-title button").count()).toBe(0);
      expect(await page.locator(".recent button").count()).toBe(1);
      expect(await page.locator(".children .child-card").isVisible()).toBe(false);
      expect(page.url()).toBe(chat);
      await page.locator(".rail-new").click();
      await page.locator(".empty-mark").waitFor();
      expect(await page.locator(".talk-to").count()).toBe(0);
      expect(await page.locator(".chat-title h1").innerText()).toBe("Jit");
    } finally { await f.close(); server.stop(true); await browser.close(); }
  }, 35000);

  run(`ChatGPT app selection in ${name} requires review and preserves the decision on reload`, async () => {
    const browser = await engine.launch({ executablePath: executablePath!, headless: true });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req => f.service.fetch(req) });
    const origin = server.url.origin;
    const f = await trialFixture(origin, { lookup: async () => null });
    try {
      const { revision } = await (await f.request("codex-account")).json();
      expect((await f.request("codex-account", { action: "enableWorkspace", revision })).ok).toBe(true);
      const page = await browser.newPage({ viewport: { width: 390, height: 820 }, locale: "en-US", serviceWorkers: "block" });
      page.setDefaultTimeout(6500);
      await page.context().addCookies([{ name: "jit_s14", value: f.cookie, url: origin, httpOnly: true, sameSite: "Strict" }]);
      await page.goto(origin + "/s16/connections");
      const sources = page.locator("#tab-sources");
      await page.locator(".app-browser").waitFor();
      expect(await sources.getAttribute("aria-selected")).toBe("true");
      expect(await page.locator(".custom-service form").isVisible()).toBe(false);
      await page.locator(".custom-service summary").click();
      expect(await page.locator(".custom-service form").isVisible()).toBe(true);
      await page.locator(".custom-service summary").click();
      await page.getByRole("button", { name: en["s16.connections.codexList"] }).click();
      await page.getByRole("button", { name: /tracker · 35/ }).click();
      await page.getByRole("heading", { name: en["s16.connections.reviewTitle"].replace("{name}", "tracker") }).waitFor();
      const state = async () => (await (await f.request("connections")).json()).sources[0].state;
      expect(await state()).toBe("needs_review");
      expect(f.state.mcpCalls).toBe(0);
      await page.getByRole("button", { name: en["s16.connections.confirm"], exact: true }).click();
      await page.getByText(en["s16.connections.reviewed"], { exact: true }).waitFor();
      await page.reload();
      await sources.click();
      await page.getByText("ChatGPT · tracker", { exact: true }).waitFor();
      expect(await state()).toBe("active");
      expect(f.state.mcpCalls).toBe(0);
    } finally { await f.close(); server.stop(true); await browser.close(); }
  }, 30000);
  run(`assistant in ${name} handles setup, normal chat, search, reload, account and mobile navigation`, async () => {
    const browser = await engine.launch({ executablePath: executablePath!, headless: true });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req => f.service.fetch(req) });
    const origin = server.url.origin;
    const destinations: string[] = [];
    const now = Date.UTC(2026, 11, 16, 10);
    const f = await trialFixture(origin, publicReader(async url => {
      destinations.push(url);
      if (url === "https://www.goldtraders.or.th/") {
        return new Response("ประจำวันที่ 16/12/2569 เวลา 15:40 (ครั้งที่ 1) ทองคำแท่ง 96.5% รับซื้อ 58,900.00 ขายออก 59,100.00 ทองรูปพรรณ 96.5% ฐานภาษี 57,729.28 ขายออก 59,900.00");
      }
      return new Response("<rss><item><title>Jit technology</title><link>https://example.org/day</link><description>Jit technology</description><pubDate>" + new Date(now).toUTCString() + "</pubDate></item></rss>");
    }, () => now));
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
      await page.locator(".empty-mark").waitFor();
      expect(await page.locator(".starter,.sample-report").count()).toBe(0);
      for (const width of [320,375,430,1024,375]) {
        await page.setViewportSize({width, height:740});
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
          document.querySelector("button.send")!.getBoundingClientRect().right <= innerWidth)).toBe(true);
      }
      expect(await model.innerText()).toContain(th["s16.picker.auto"]);
      await draft.fill("Review the architecture and verify risks in depth");
      await page.locator('#chat-model[title*="Astra"][title*="XHigh"]').waitFor();
      await draft.fill("Hello");
      await page.locator('#chat-model[title*="Sol"][title*="Low"]').waitFor();
      expect(f.state.turns).toBe(0);
      await model.click();
      const panel = page.locator(".model-sheet");
      await panel.getByRole("button", {name:th["s16.start.medium"], exact:true}).click();
      await panel.getByRole("button", {name:th["s16.common.close"],exact:true}).click();
      await page.reload();
      expect(await model.innerText()).toContain(th["s16.start.medium"]);
      expect(await model.getAttribute("title")).toContain("Medium");
      await draft.fill("Review the architecture and verify risks in depth");
      expect(await model.getAttribute("title")).toContain("Medium");
      await model.click();
      await panel.getByRole("button", {name:th["s16.picker.auto"], exact:true}).click();
      await page.locator('#chat-model[title*="Astra"][title*="XHigh"]').waitFor();
      await panel.getByRole("button", {name:th["s16.common.close"],exact:true}).click();
      await draft.fill("private-marker");
      await model.click();
      await panel.getByRole("button", {name:th["s16.start.medium"],exact:true}).click();
      await panel.getByRole("button", {name:th["s16.common.close"],exact:true}).click();
      await page.locator("button.send").click();
      await page.locator(".result").first().waitFor();
      expect(destinations).toEqual([]);
      await draft.fill("private-unsent-marker");
      await page.locator(".menu-toggle").click();
      await page.locator(".settings-entry").click();
      if (!await page.locator(".tool-menu").evaluate(el => el.hasAttribute("open"))) await page.locator(".tool-menu summary").first().click();
      await page.locator(".web-trigger").click();
      const terms = page.locator(".web-query");
      expect(await terms.inputValue()).toBe("");
      await terms.fill("cancel this query");
      await page.locator("dialog[open] .icon-button").first().click();
      expect(await draft.inputValue()).toBe("private-unsent-marker");
      await page.locator(".menu-toggle").click();
      await page.locator(".settings-entry").click();
      if (!await page.locator(".tool-menu").evaluate(el => el.hasAttribute("open"))) await page.locator(".tool-menu summary").first().click();
      await page.locator(".web-trigger").click();
      expect(await terms.inputValue()).toBe("");
      await terms.fill("Jit technology");
      expect(destinations).toEqual([]);
      await page.locator("dialog[open] .account-primary").click();
      await page.locator('.result a[href="https://example.org/day"]').first().waitFor();
      expect(await draft.inputValue()).toBe("private-unsent-marker");
      expect(destinations.length).toBeGreaterThan(0);
      expect(destinations.every(url => url.includes("Jit%20technology") && !url.includes("private-"))).toBe(true);
      expect(await page.locator(".harness-detail,.status-done").count()).toBe(0);
      await page.locator(".menu-toggle").click();
      await page.locator(".settings-entry").click();
      if (!await page.locator(".tool-menu").evaluate(el => el.hasAttribute("open"))) await page.locator(".tool-menu summary").first().click();
      expect(await page.locator(".tool-menu button:visible").count()).toBeGreaterThan(2);
      await page.reload();
      await page.locator(".result").nth(1).waitFor();
      expect(f.state.turns).toBe(2);
      const { bots, selections } = await (await f.request("bots")).json();
      const main = bots.find((bot: { main: boolean }) => bot.main);
      const pin = selections.find((item: { selection: { effort: string } }) => item.selection.effort === "low").selection;
      const update = await f.request("bots/commands", { contract:"s16-bot-command/v1", requestId:"pin",
        kind:"bot.update", botId:main.id, expectedRevision:main.revision, name:"Jit", responsibility:main.responsibility,
        selection:pin, assignments:main.assignments });
      expect(update.ok).toBe(true);
      await page.reload();
      await draft.waitFor();
      expect(await model.count()).toBe(0);
      await draft.fill("Continue with the saved Bot");
      await page.locator("button.send").click();
      await page.locator(".result").nth(2).waitFor();
      expect(f.state.choices.at(-1)).toEndWith("/low");
      const before = f.state.turns;
      await draft.fill("ขอราคาทองวันนี้");
      await page.locator("button.send").click();
      await page.locator('.result a[href="https://www.goldtraders.or.th/"]').first().waitFor();
      expect(await page.locator(".result").last().innerText()).toContain("59,100.00");
      expect(f.state.turns).toBe(before);
      expect(await page.locator(".composer .web-trigger").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally { server.stop(true); await browser.close(); await f.close(); }
  },45000);

  run(`existing chat in ${name} opens the exact action in place and upgrades without losing the draft`, async () => {
    const browser = await engine.launch({ executablePath: executablePath!, headless: true });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req => f.service.fetch(req) });
    const origin = server.url.origin;
    const f = await trialFixture(origin, publicReader(async () => new Response("", {status:503})));
    try {
      f.state.assistant = false;
      await f.restart();
      const current = await (await f.request("codex-account")).json();
      expect((await f.request("codex-account", {action:"confirmReloadOff", revision: current.revision})).status).toBe(200);
      f.state.assistant = true;
      await f.restart();
      const choice = {model:"gpt-6.2-sol",effort:"medium"};
      expect((await f.message("Technology news today", "lookup", choice)).serviceNotice).toBe("public_search_unavailable");
      expect((await (await f.request("bootstrap")).json()).needsYou).toHaveLength(0);
      const privateQuery = await f.request("conversations/conversation/messages", {
        contract: "s16-selected-chat/v1", choice, requestId: "privateQuery", conversationId: "conversation",
        text: "user@example.org", continuation: null, web: "public-query/v1",
      });
      expect(privateQuery.ok).toBe(true);
      await f.service.drain();
      for(let i = 0; i < 4; i++) await f.message("Write a paragraph on planning " + i, "test" + i, choice);
      const page = await browser.newPage({ viewport: {width:375, height:520}, isMobile:true, hasTouch:true, locale:"th-TH", serviceWorkers:"block" });
      page.setDefaultTimeout(8500);
      await page.context().addCookies([{name:"jit_s14", value:f.cookie, url:origin, httpOnly:true, sameSite:"Strict"}]);
      await page.goto(origin + "/s16/chat/conversation");
      await page.locator("#request-test3").waitFor();
      expect(await page.locator(".transcript").evaluate(el => el.scrollTop > 0)).toBe(true);
      expect(await page.locator("#request-lookup").innerText()).toContain(th["s16.harness.webUnavailable"]);
      await page.locator("button.header-needs").click();
      await page.locator("dialog[open] .rail-item").first().click();
      await page.waitForFunction(() => document.activeElement?.id === "request-privateQuery");
      expect(new URL(page.url()).pathname).toBe("/s16/chat/conversation");
      const draft = page.locator("#message");
      await draft.fill("Keep these notes");
      await page.getByRole("button", {name:th["s16.files.attach"], exact:true}).click();
      await page.locator(".account-confirm input").check();
      await page.locator("dialog[open] .account-primary").first().click();
      await page.locator(".account-confirm").waitFor({state:"detached"});
      expect(await draft.inputValue()).toBe("Keep these notes");
      expect(f.state.turns).toBe(4);
      expect((await (await f.request("codex-account")).json()).workspace).toBe(true);
    } finally { server.stop(true); await browser.close(); await f.close(); }
  }, 60000);

  run("chat desktop in " + name + " supports mobile and split-view takeover, keeps drafts and never starts a model", async () => {
    const browser = await engine.launch({ executablePath: executablePath!, headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "th-TH", serviceWorkers: "block" });
    const png = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 1280; canvas.height = 800;
      return canvas.toDataURL().split(",")[1]!;
    });
    const inputs: unknown[] = [], errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    // A stale list can show the computer sleeping just as work wakes it. Exercise the real
    // owner command and its idempotent ready response, without starting a VM in a browser test.
    let wakes = 0;
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
      const path = new URL(req.url).pathname;
      if (path.endsWith("/computers/commands") && (await req.clone().json()).kind === "wake") wakes++;
      const response = await f.service.fetch(req);
      if (path.endsWith("/computers") && !wakes && response.ok) {
        const data = await response.json();
        data.computers[0].state = "sleeping";
        data.computers[0].sleepsAt = null;
        return Response.json(data);
      }
      return response;
    } });
    const origin = server.url.origin;
    const f = await trialFixture(origin, publicReader(), undefined, {
      async unavailable() { return null; }, async capture() { return Buffer.from(png, "base64"); },
      async send(input) { inputs.push(input); },
    });
    try {
      const { revision } = await (await f.request("codex-account")).json();
      expect((await f.request("codex-account", { action: "enableWorkspace", revision })).status).toBe(200);
      await page.context().addCookies([{ name: "jit_s14", value: f.cookie, url: origin, httpOnly: true, sameSite: "Strict" }]);
      page.setDefaultTimeout(5500);
      await page.goto(origin + "/s16/chat/conversation");
      await page.locator("#message").fill("Unsent draft");
      const view = page.getByRole("button", { name: th["s16.workspace.title"] });
      const dialog = page.locator("dialog.chat-workspace");
      for (const width of [1440, 1100, 1099, 375, 320]) {
        await page.setViewportSize({ width, height: 780 });
        await view.click();
        if (width === 1440) {
          const wake = dialog.getByRole("button", { name: new RegExp(th["s16.computers.wake"]) });
          await wake.waitFor();
          expect(wakes).toBe(0);
          await wake.click();
        } else await dialog.locator(".screen-picker button").first().click();
        await dialog.locator("img").waitFor();
        expect(wakes).toBe(1);
        expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        if (width > 900) expect(await page.evaluate(() => document.querySelector("#message")!.getBoundingClientRect().right <
          document.querySelector(".chat-workspace")!.getBoundingClientRect().left)).toBe(true);
        expect(await dialog.evaluate(el => el.matches(":modal"))).toBe(width <= 900);
        await dialog.getByRole("button", { name: th["s16.screen.takeOver"] }).click();
        const back = dialog.getByRole("button", { name: th["s16.screen.handBack"] });
        await back.waitFor();
        const before = inputs.length;
        await dialog.locator(".screen-frame").press("Enter");
        for (let i = 0; i < 30 && inputs.length === before; i++) await Bun.sleep(50);
        expect(inputs.length).toBe(before + 1);
        await back.click();
        await dialog.getByRole("button", { name: th["s16.screen.takeOver"] }).waitFor();
        await dialog.getByRole("button", { name: th["s16.screen.close"], exact: true }).click();
        expect(await page.locator("#message").inputValue()).toBe("Unsent draft");
      }
      expect(errors).toEqual([]);
      expect(f.state.turns).toBe(0);
    } finally { server.stop(true); await browser.close(); await f.close(); }
  }, 45000);
}
