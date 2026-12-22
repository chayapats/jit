import { expect, test } from "bun:test";
import { join } from "node:path";
import { chromium, webkit, type Page } from "playwright-core";
import { AppError } from "../src/errors";
import { dictionaries, type Locale, type MessageKey } from "../src/i18n";
import { claudeStates, type ClaudeAccountView } from "../src/s16/client/claude-account";
import type { ClaudeAccount } from "../src/s16/harness/claude-account";
import { createS16ClientHandler } from "../src/s16/http";
import { createS16WebHandler } from "../src/s16/web/handler";
import { chatFixture } from "./fixtures/h16-chat";

const link = "https://claude.ai/oauth/authorize?code=true&state=abc", resetsAt = Date.UTC(2026, 11, 24, 18);
const shots = process.env.JIT_SCREENSHOTS;

for (const [name, engine, executablePath] of [["Chromium", chromium, process.env.JIT_BROWSER_EXECUTABLE], ["WebKit", webkit, process.env.JIT_WEBKIT_EXECUTABLE]] as const) {
  const run = process.env.JIT_S16_BROWSER_TESTS === "1" && executablePath ? test : test.skip;
  async function open(locale: Locale, width: number, check: (input: { page: Page; panel: ReturnType<Page["locator"]>; actions: string[]; t(key: MessageKey): string;
    set(state: ClaudeAccountView["state"], extra?: Partial<ClaudeAccountView>): void; show(): Promise<void>; errors: string[] }) => Promise<void>) {
    const { f } = await chatFixture(), browser = await engine.launch({ executablePath: executablePath!, headless: true }), actions: string[] = [], errors: string[] = [];
    let account: ClaudeAccountView = { state: "signedOut", revision: crypto.randomUUID(), email: null };
    const set = (state: ClaudeAccountView["state"], extra = {}) => account = { state, revision: crypto.randomUUID(), email: ["connected", "quota", "billing"].includes(state) ? "owner@example.com" : null, ...extra };
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request => serve(request) }), origin = server.url.origin;
    let serve: (request: Request) => Promise<Response> = async () => new Response(null, { status: 503 });
    try {
      const claudeAccount: ClaudeAccount = { view: () => account, close: async () => {}, connection() { throw new Error("no provider"); },
        async command(input, guard) {
          guard();
          const { action, revision, code } = input as { action: string; revision: string; code?: string };
          if (revision !== account.revision) throw new AppError("account_changed", 409);
          actions.push(action);
          if (action === "start") return { ...set("pending"), signInUrl: link };
          if (action === "code" && !code!.includes("#")) throw new AppError("claude_code_incomplete");
          if (action === "code") return code === "good#state" ? set("connected") : set("signedOut");
          if (action === "creditsOff") return set("connected");
          if (action === "cancel" || action === "logout") return set("signedOut");
          return account;
        } };
      const api = createS16ClientHandler(f.service.conversation, { origin, cookieName: "fixture", claudeAccount, authentication: {
        authenticate(token) { if (token !== "owner") throw new AppError("authentication_required", 401); return { actor: f.owner, csrf: "synthetic" }; },
        verifyCsrf(expected, supplied) { if (expected !== supplied) throw new AppError("csrf_rejected", 403); } } });
      const web = await createS16WebHandler(api, { origin });
      serve = async request => new URL(request.url).pathname.startsWith("/api/") ? api(request) : web(request);
      const page = await browser.newPage({ viewport: { width, height: 844 }, locale: locale === "th" ? "th-TH" : "en-US", serviceWorkers: "block", ...(width < 700 ? { isMobile: true, hasTouch: true } : {}) });
      page.setDefaultTimeout(7500);
      page.on("pageerror", error => errors.push(error.message));
      await page.context().addCookies([{ name: "fixture", value: "owner", url: origin, httpOnly: true, sameSite: "Strict" }]);
      const t = (key: MessageKey) => dictionaries[locale][key], panel = page.locator("#claude-settings");
      const show = async () => {
        await page.goto(origin + "/s16/chat/fixture_chat");
        await page.locator("#message").waitFor();
        await page.evaluate(() => (document.querySelector(".settings-entry") as HTMLElement).click());
        const language = page.locator(".language-control select");
        if (await language.inputValue() !== locale) await language.selectOption(locale);
        const ready = account.state === "connected";
        await page.getByRole("button", { name: t(ready ? "s16.claude.ready" : "s16.claude.title"), exact: true }).click();
        await panel.waitFor();
      };
      await check({ page, panel, actions, t, set, show, errors });
    } finally { await browser.close(); server.stop(true); await f.close(); }
  }

  for (const locale of ["th", "en"] as const) run(`every Claude account state reads well on a phone: ${locale}, ${name}`, () => open(locale, 390, async ({ page, panel, t, set, show, errors }) => {
    const states = [...claudeStates.map(state => [state, state === "quota" ? { resetsAt } : {}] as const), ["billing", { confirmCredits: true as const }] as const];
    for (const [state, extra] of states) {
      set(state, extra);
      await show();
      const text = state === "pending" ? "s16.claude.pendingElsewhere" : "confirmCredits" in extra ? "s16.claude.creditsUnknown" : `s16.claude.${state}` as const;
      await panel.getByText(t(text), { exact: true }).waitFor();
      if (state === "quota") expect(await panel.innerText()).toContain(await page.evaluate(([language, at]) =>
        new Date(at).toLocaleString(language, { dateStyle: "medium", timeStyle: "short" }), [locale, resetsAt] as const)); // In the owner's own time zone.
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        const box = await panel.evaluate(node => ({ wide: node.scrollWidth > node.clientWidth, small: [...node.querySelectorAll("button,a,input:not([type=checkbox])")].filter(item => item.getBoundingClientRect().height < 43.5).map(item => item.outerHTML.slice(0, 160) + item.getBoundingClientRect().height),
          unnamed: [...node.querySelectorAll("button,a")].filter(item => !(item.textContent || item.getAttribute("aria-label"))).length }));
        expect({ state, width, ...box }).toEqual({ state, width, wide: false, small: [], unnamed: 0 });
      }
      if (shots) await page.screenshot({ path: join(shots, `${name}-${locale}-${"confirmCredits" in extra ? "credits" : state}.png`) });
    }
    expect(errors).toEqual([]);
  }), 60_000);

  run(`the owner connects, corrects a bad paste and signs out with the keyboard in ${name}`, () => open("en", 1100, async ({ page, panel, actions, t, set, show }) => {
    await show();
    const button = (key: MessageKey) => panel.getByRole("button", { name: t(key), exact: true });
    await panel.getByText(t("s16.claude.privacy")).waitFor();
    await button("s16.claude.start").press("Enter");
    const open = panel.getByRole("link", { name: t("s16.claude.open") });
    expect(await open.getAttribute("href")).toBe(link);
    expect(await open.getAttribute("rel")).toBe("noreferrer noopener");
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("claude-title");
    if (shots) await page.screenshot({ path: join(shots, `${name}-pending-link.png`) });
    const input = panel.getByRole("textbox", { name: t("s16.claude.code") });
    await input.fill("half");
    await input.press("Enter");
    await panel.getByRole("alert").getByText(t("s16.claude.incomplete")).waitFor();
    expect(await input.getAttribute("aria-invalid")).toBe("true");
    expect(await open.count()).toBe(1); // The same page stays open for a new copy.
    if (shots) await page.screenshot({ path: join(shots, `${name}-incomplete.png`) });
    await input.fill("wrong#state");
    await input.press("Enter");
    await panel.getByText(t("s16.claude.refused")).waitFor();
    await button("s16.claude.start").press("Enter");
    await open.waitFor();
    expect(await input.inputValue()).toBe("");

    // Reopening shows neither the link nor a pasted code, and never starts again.
    await input.fill("private#code");
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
    await page.evaluate(() => (document.querySelector(".settings-entry") as HTMLElement).click());
    await page.getByRole("button", { name: t("s16.claude.title"), exact: true }).press("Enter");
    await panel.getByText(t("s16.claude.pendingElsewhere")).waitFor();
    expect(await open.count()).toBe(0);
    expect(await input.inputValue()).toBe("");
    await input.fill("good#state");
    await input.press("Enter");
    await panel.getByText(t("s16.claude.connected")).waitFor();
    await panel.getByText("owner@example.com").waitFor();
    expect(await page.locator("body").innerHTML()).not.toContain("good#state");
    expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toMatch(/claude\.ai|#state|private#code/);
    await button("s16.codex.logout").press("Enter");
    await button("s16.claude.start").waitFor();
    expect(actions).toEqual(["start", "code", "code", "start", "code", "logout"]);

    set("expired");
    await show();
    await button("s16.claude.start").press("Enter"); // One action replaces a lost sign-in.
    await open.waitFor();
    await button("s16.common.cancel").press("Enter");
    await button("s16.claude.start").waitFor();
    set("billing", { confirmCredits: true });
    await show();
    expect(await button("s16.claude.creditsDone").isDisabled()).toBe(true);
    await panel.getByRole("checkbox", { name: t("s16.claude.creditsConfirm") }).press("Space");
    await button("s16.claude.creditsDone").press("Enter");
    await panel.getByText(t("s16.claude.connected")).waitFor();
    expect(actions.slice(6)).toEqual(["refresh", "logout", "start", "cancel", "creditsOff"]);
  }), 60_000);
}
