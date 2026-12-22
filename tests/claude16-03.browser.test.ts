import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, webkit, type Page } from "playwright-core";
import { dictionaries, type Locale, type MessageKey } from "../src/i18n";
import { loadClaudeSdk } from "../src/s16/harness/claude-sdk";
import { scriptedClaude } from "./fixtures/claude-account";
import { claudeChat, opus, sol, type ClaudeChat } from "./fixtures/claude-chat";
import { installClaudeSdk } from "./fixtures/claude-sdk";

const root = mkdtempSync(join(realpathSync(tmpdir()), "jit-claude-web-"));
const cli = scriptedClaude(root, await loadClaudeSdk(join(installClaudeSdk(root), "sdk.mjs")));
afterEach(() => { for (const child of cli.active) child.kill("SIGKILL"); });
afterAll(() => rmSync(root, { recursive: true, force: true }));
const shots = process.env.JIT_SCREENSHOTS;

for (const [name, engine, executablePath] of [["Chromium", chromium, process.env.JIT_BROWSER_EXECUTABLE], ["WebKit", webkit, process.env.JIT_WEBKIT_EXECUTABLE]] as const) {
  const run = process.env.JIT_S16_BROWSER_TESTS === "1" && executablePath ? test : test.skip;
  /** The composed service in a real browser, with both providers scripted. */
  async function open(locale: Locale, width: number, check: (input: { f: ClaudeChat; page: Page; t(key: MessageKey, values?: Record<string, string>): string; shot(label: string): Promise<void>;
    press(key: MessageKey, within?: string): Promise<void>; go(path: string): Promise<void>; advance(minutes: number): void; now(): number }) => Promise<void>) {
    let now = Date.now(), f: ClaudeChat | undefined;
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 60, fetch: request => f!.service.fetch(request) }), origin = server.url.origin;
    const browser = await engine.launch({ executablePath: executablePath!, headless: true }), errors: string[] = [];
    try {
      f = await claudeChat(cli, { origin, clock: { now: () => now, sleep: (ms, signal) => delay(ms, undefined, { signal }) } });
      const page = await browser.newPage({ viewport: { width, height: 844 }, locale: locale === "th" ? "th-TH" : "en-US", serviceWorkers: "block", ...(width < 700 ? { isMobile: true, hasTouch: true } : {}) });
      page.setDefaultTimeout(7500);
      page.on("pageerror", error => errors.push(error.message));
      await page.context().addCookies([{ name: "jit_s14", value: f.cookie, url: origin, httpOnly: true, sameSite: "Strict" }]);
      await page.addInitScript(language => { if (!localStorage.getItem("jit.s16.language.v1")) localStorage.setItem("jit.s16.language.v1", language); }, locale);
      const t = (key: MessageKey, values: Record<string, string> = {}) => Object.entries(values).reduce((text, [key, value]) => text.replaceAll(`{${key}}`, value), dictionaries[locale][key] as string);
      const shot = async (label: string) => {
        // Every open surface stays inside the screen, and every control in it can be read and touched.
        await page.waitForFunction(() => document.getAnimations().every(item => item.playState !== "running" || item.effect?.getTiming().iterations === Infinity));
        const seen = await page.evaluate(() => { const node = document.querySelector("dialog[open]") ?? document.querySelector("main")!;
          return { wide: document.documentElement.scrollWidth > innerWidth || node.scrollWidth > node.clientWidth + 1, unnamed: [...node.querySelectorAll("button,a")].filter(item => !(item.textContent || item.getAttribute("aria-label"))).length,
            small: node.matches("dialog") ? [...node.querySelectorAll("button,a")].filter(item => { const { height } = item.getBoundingClientRect(); return height > 0 && height < (innerWidth < 700 ? 39.5 : 35.5); }).map(item => `${item.getBoundingClientRect().height} ${item.outerHTML.slice(0, 120)}`) : [] }; });
        expect({ label, ...seen }).toEqual({ label, wide: false, unnamed: 0, small: [] });
        if (shots) await page.screenshot({ path: join(shots, `${name}-${locale}-${width}-${label}.png`) });
      };
      await check({ f, page, t, shot, now: () => now, advance(minutes) { now += minutes * 60_000; f!.state.now = now; },
        press: (key, within = "body") => page.locator(within).getByRole("button", { name: t(key), exact: true }).click(),
        async go(path) { await page.goto(origin + path); await page.locator("main").waitFor(); } });
      expect(errors).toEqual([]);
    } finally { await browser.close(); server.stop(true); await f?.close(); }
  }
  const picker = async (page: Page) => {
    await page.locator("#chat-model").click();
    const details = page.locator(".model-sheet .model-options");
    if (await details.getAttribute("open") === null) await details.locator("summary").click();
  };

  for (const [locale, width] of [["th", 375], ["en", 1100]] as const) run(`the owner connects Claude from the model picker and moves a chat to it: ${locale}, ${name}`, () => open(locale, width, async ({ f, page, t, press, shot, go }) => {
    await f.send("I live in Chiang Mai", "first", sol);
    await f.service.drain();
    await go("/s16/chat/conversation");
    await picker(page);
    await shot("picker-start");
    await press("s16.claude.start", ".model-sheet");
    const card = page.locator("#claude-settings");
    await card.getByRole("button", { name: t("s16.claude.start"), exact: true }).click();
    // The running service supplies the link. Without it the owner cannot reach Anthropic's page.
    expect(await card.getByRole("link", { name: t("s16.claude.open") }).getAttribute("href")).toStartWith("https://claude.ai/");
    await shot("sign-in");
    await card.getByRole("textbox", { name: t("s16.claude.code") }).fill("good#state");
    await card.getByRole("button", { name: t("s16.claude.submit"), exact: true }).click();
    // Signing in alone sends nothing to Anthropic. The owner first reads what Jit will send.
    await card.getByText(t("s16.claude.consent")).waitFor();
    await shot("consent");
    expect(f.turns()).toEqual([]);
    await card.getByRole("button", { name: t("s16.claude.allow"), exact: true }).click();
    await card.getByText(t("s16.claude.enabled")).waitFor();
    await shot("enabled");
    await page.keyboard.press("Escape");

    await picker(page);
    await page.locator(".model-list").getByRole("button", { name: "Claude Opus 5.5" }).click();
    await page.locator(".model-efforts").getByRole("button", { name: t("s16.start.high"), exact: true }).click();
    await shot("picker");
    await press("s16.picker.apply", ".model-sheet");
    expect(await page.locator("#chat-model").getAttribute("title")).toBe("Claude Opus 5.5 · High");
    expect(await page.locator("#chat-model").innerText()).toBe(`Claude · ${t("s16.start.high")}`);

    f.script({ answer: "Cool and dry this week" });
    const draft = page.locator("#message"), review = page.locator("#recipient-review");
    await draft.fill("What is the weather like there?");
    await draft.press("Enter");
    await review.waitFor();
    expect(await review.innerText()).toContain("Anthropic");
    await shot("review");
    await review.getByRole("button", { name: t("s16.common.cancel"), exact: true }).click();
    // Nothing was stored or sent, and the draft is still there.
    expect(await draft.inputValue()).toBe("What is the weather like there?");
    expect((await f.read("conversations/conversation")).conversation.rows).toHaveLength(1);
    await page.locator("button.send").click();
    await review.getByRole("button", { name: t("s16.recipient.send", { company: "Anthropic" }), exact: true }).click();
    await page.getByText("Cool and dry this week").waitFor({ timeout: 15000 });
    expect(f.turns().at(-1)).toMatchObject({ model: opus.model, effort: "high" });
    expect(await draft.inputValue()).toBe("");
    // The next message to the same company does not ask again. Another chat keeps the choice, with nothing to review.
    f.script({ answer: "Take a light jacket" });
    await draft.fill("What should I wear?");
    await draft.press("Enter");
    await page.getByText("Take a light jacket").waitFor({ timeout: 15000 });
    await shot("answer");

    // Back to ChatGPT asks again. A new chat instead takes only the draft with it.
    await picker(page);
    await page.locator(".model-list").getByRole("button", { name: "GPT-6.2 Sol" }).click();
    await press("s16.picker.apply", ".model-sheet");
    await draft.fill("Plan a picnic");
    await draft.press("Enter");
    await review.waitFor();
    expect(await review.innerText()).toContain("OpenAI");
    await review.getByRole("button", { name: t("s16.recipient.fresh"), exact: true }).click();
    await page.waitForURL(url => !url.pathname.endsWith("/conversation"));
    expect(await draft.inputValue()).toBe("Plan a picnic");
  }), 90_000);

  run(`the owner connects Claude while the ChatGPT plan is used up in ${name}`, () => open("th", 375, async ({ f, page, t, press, shot, go }) => {
    f.state.quota = true;
    await f.restart();
    await go("/s16/chat/conversation");
    // ChatGPT offers no model, so its own button opens the account card. Claude has its own entry in the settings.
    await page.locator(".menu-toggle").click();
    await page.locator(".settings-entry").click();
    await shot("quota-settings");
    await page.getByRole("button", { name: t("s16.claude.title"), exact: false }).first().click();
    const card = page.locator("#claude-settings");
    await card.getByRole("button", { name: t("s16.claude.start"), exact: true }).click();
    expect(await card.getByRole("link", { name: t("s16.claude.open") }).getAttribute("href")).toStartWith("https://claude.ai/");
    await card.getByRole("textbox", { name: t("s16.claude.code") }).fill("good#state");
    await card.getByRole("button", { name: t("s16.claude.submit"), exact: true }).click();
    await card.getByRole("button", { name: t("s16.claude.allow"), exact: true }).click();
    await card.getByText(t("s16.claude.enabled")).waitFor();
    await shot("quota-enabled");
    await page.keyboard.press("Escape");
    // Without a choice a message still belongs to ChatGPT, and its card names the used-up plan. Nothing moves to Claude.
    const draft = page.locator("#message"), chatgpt = page.locator("#codex-settings");
    await draft.fill("สวัสดี");
    await page.locator("button.send").click();
    await chatgpt.getByText(t("s16.codex.quota")).waitFor();
    await shot("quota-chatgpt");
    await page.keyboard.press("Escape");
    expect(f.turns()).toEqual([]);
    expect(await draft.inputValue()).toBe("สวัสดี");
    await picker(page);
    await shot("quota-picker");
    await page.locator(".model-list").getByRole("button", { name: "Claude Sonnet 5.5" }).click();
    await press("s16.picker.apply", ".model-sheet");
    f.script({ answer: "สวัสดีครับ" });
    await page.locator("button.send").click();
    await page.getByText("สวัสดีครับ").waitFor({ timeout: 15000 });
    expect(f.turns().at(-1)).toMatchObject({ model: "claude-sonnet-5-5" });
    await shot("quota-answer");
  }), 60_000);

  run(`a used-up Claude model shows its reset and keeps the draft in ${name}`, () => open("en", 375, async ({ f, page, t, shot, go, now }) => {
    await f.enable();
    const reset = now() + 90 * 60_000;
    f.script({ used: { opus: 100 }, resetsAt: new Date(reset).toISOString() });
    await f.press("refresh");
    await go("/s16/chat/conversation");
    await picker(page);
    const row = page.locator(".model-list").getByRole("button", { name: "Claude Opus 5.5" });
    const time = await page.evaluate(at => new Date(at).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" }), reset);
    expect(await row.innerText()).toContain(t("s16.picker.resets", { time }));
    await row.click();
    await shot("limited-picker");
    await page.locator(".model-sheet").getByRole("button", { name: t("s16.picker.apply") }).click();
    await page.locator("#message").fill("Hello");
    await page.locator("#message").press("Enter");
    const card = page.locator("#claude-settings");
    await card.getByText(t("s16.claude.limited", { model: "Claude Opus 5.5" })).waitFor();
    await shot("limited-card");
    await page.keyboard.press("Escape");
    expect(await page.locator("#message").inputValue()).toBe("Hello");
    expect(f.turns()).toEqual([]);
    // A limit that Jit learns about during the message leaves a held message with the next step.
    f.script({});
    await f.press("refresh");
    f.script({ used: { opus: 100 }, resetsAt: new Date(reset).toISOString() });
    await page.locator("#message").press("Enter");
    await page.getByText(t("s16.harness.claude.resets", { time })).waitFor({ timeout: 15000 });
    await shot("held-message");
    await page.getByRole("button", { name: t("s16.harness.claude.open"), exact: true }).click();
    await card.waitFor();
    expect(f.state.turns).toBe(0);
  }), 60_000);

  run(`the owner gives a routine and a Bot a Claude model in ${name}`, () => open("th", 375, async ({ f, page, t, press, shot, go, advance, now }) => {
    await f.enable();
    await go("/s16/routines");
    await press("s16.routine.new");
    const sheet = page.locator(".routine-sheet");
    await sheet.getByLabel(t("s16.routine.field.name"), { exact: true }).fill("Brief");
    await sheet.getByLabel(t("s16.routine.field.instruction"), { exact: true }).fill("Draft a short agenda for the morning.");
    await sheet.getByLabel(t("s16.routine.field.repeat"), { exact: true }).selectOption("interval");
    await sheet.getByLabel(t("s16.routine.field.minutes"), { exact: true }).fill("15");
    await sheet.getByText(t("s16.start.advanced"), { exact: true }).click();
    await sheet.getByLabel(t("s16.bots.model"), { exact: true }).selectOption(opus.model);
    await sheet.getByLabel(t("s16.picker.effort"), { exact: true }).selectOption("high");
    await shot("routine-model");
    await sheet.getByRole("button", { name: t("s16.routine.sheet.review"), exact: true }).click();
    await sheet.getByText(t("s16.routine.model.line", { model: "Claude Opus 5.5 · High" })).waitFor();
    expect(await sheet.innerText()).toContain(t("s16.routine.model.recipient", { company: "Anthropic" }));
    await shot("routine-review");
    await sheet.getByRole("button", { name: t("s16.routine.enableSchedule"), exact: true }).click();
    const detail = page.locator(".routine-detail");
    await detail.getByText(t("s16.routine.model.line", { model: "Claude Opus 5.5 · High" })).waitFor();

    const reset = now() + 50 * 60_000;
    f.script({ used: { opus: 100 }, resetsAt: new Date(reset).toISOString() });
    advance(16);
    const [routine] = (await f.read("routines")).routines, rows = () => f.service.routines!.occurrences(routine.routine.id);
    for (let i = 0; i < 400 && rows()[0]?.code !== "quota_exceeded"; i++) { await f.service.drain(); await Bun.sleep(5); }
    await detail.getByText(t("s16.routine.state.held"), { exact: true }).waitFor({ timeout: 15000 });
    await detail.locator(".routine-history .notice").waitFor();
    await detail.locator(".routine-history .notice").scrollIntoViewIfNeeded();
    await shot("routine-held");
    // Only the owner moves the work to another model.
    await detail.getByText(t("s16.routine.model.change"), { exact: true }).click();
    await detail.getByLabel(t("s16.bots.model"), { exact: true }).selectOption("");
    await detail.getByRole("button", { name: t("s16.routine.model.save"), exact: true }).click();
    await detail.getByText(t("s16.routine.model.defaultLine"), { exact: true }).waitFor();
    expect(f.service.routines!.routine(routine.routine.id)!.draft.choice).toBeUndefined();
    expect(f.turns().filter(turn => !turn.shaped)).toEqual([]);

    await go("/s16/bots/new");
    await page.locator("#bot-name").fill("Reader");
    await page.locator(".bot-form .advanced summary").click();
    await page.locator("#bot-model").selectOption({ label: "Claude Opus 5.5 · High" });
    await page.locator(".bot-form").getByText(t("s16.bots.claudeRecipient")).waitFor();
    await shot("bot-model");
    await page.locator(".bot-form button[type=submit]").click();
    await page.locator(".bot-proposal").getByText(t("s16.bots.claudeRecipient")).waitFor();
    await shot("bot-proposal");
  }), 90_000);

  run(`a group message goes to the Bot it names, whatever the lead's account needs, in ${name}`, () => open("en", 375, async ({ f, page, t, go }) => {
    await f.enable();
    const reader = await f.bot("Reader", opus), draft = page.locator("#message"), review = page.locator("#recipient-review");
    const send = async (text: string) => { await draft.fill(text); await draft.press("Enter"); };
    const claude = await f.group("Claude leads", [reader.id, "jit"]), codex = await f.group("ChatGPT leads", ["jit", reader.id]);
    f.script({ answer: "From Claude" });
    await f.press("logout");
    await go(`/s16/chat/${claude.id}`);
    // Without a name the lead answers, so its account comes first and the draft stays.
    await send("Hello");
    await page.locator("#claude-settings").getByRole("button", { name: t("s16.claude.start"), exact: true }).waitFor();
    await page.keyboard.press("Escape");
    expect(await draft.inputValue()).toBe("Hello");
    await send("@jit Hello");
    await page.getByText("Synthetic answer").waitFor({ timeout: 15000 });

    await f.signIn();
    const { revision } = await f.read("codex-account");
    expect((await f.request("codex-account", { action: "logout", revision })).status).toBe(200);
    await go(`/s16/chat/${codex.id}`);
    await send(`@${reader.id} Hello`);
    await page.getByText("From Claude").waitFor({ timeout: 15000 });
    expect(await review.count()).toBe(0);
    // The named Bot's own account still decides, and its message says what to do.
    await send("@jit Hello");
    await review.getByRole("button", { name: t("s16.recipient.send", { company: "OpenAI" }), exact: true }).click();
    await page.getByRole("button", { name: t("s16.harness.open"), exact: true }).waitFor({ timeout: 15000 });
  }), 60_000);

  run(`a new chat from the review keeps the Bot in ${name}`, () => open("en", 375, async ({ f, page, t, go }) => {
    await f.enable();
    const reader = await f.bot("Reader", sol), draft = page.locator("#message"), review = page.locator("#recipient-review");
    f.script({ answer: "From Claude" });
    await go("/s16/bots");
    await page.locator(".bot-card", { hasText: "Reader" }).click();
    await page.getByRole("button", { name: t("s16.bots.chat"), exact: true }).click();
    await draft.fill("Hello");
    await draft.press("Enter");
    await page.getByText("Synthetic answer").waitFor({ timeout: 15000 });
    const before = page.url();
    await f.moveBot(reader.id, opus);
    await go(new URL(before).pathname);
    await draft.fill("And now?");
    await draft.press("Enter");
    await review.getByRole("button", { name: t("s16.recipient.fresh"), exact: true }).click();
    await page.waitForURL(url => url.href !== before);
    expect(await draft.inputValue()).toBe("And now?");
    expect(await page.locator(".chat-title").innerText()).toContain("Reader");
    await draft.press("Enter");
    await page.getByText("From Claude").waitFor({ timeout: 15000 });
    const { conversation } = await f.read("conversations/" + new URL(page.url()).pathname.split("/").at(-1));
    expect(conversation.rows).toHaveLength(1);
    expect(JSON.stringify(f.turns().at(-1)!.prompt)).not.toContain("Synthetic answer");
  }), 60_000);
}
