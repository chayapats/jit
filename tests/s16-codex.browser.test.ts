import { expect, test } from "bun:test";
import { chromium, webkit } from "playwright-core";
import { AppError } from "../src/errors";
import { th } from "../src/i18n/th";
import { createS16ClientHandler } from "../src/s16/http";
import { createS16WebHandler } from "../src/s16/web/handler";
import type { CodexAccountView } from "../src/s16/client/codex-account";
import { chatFixture } from "./fixtures/h16-chat";

// A real socket is important here. Route fixtures which supply Origin hide WebKit's null POST origin.
for (const [name, engine, executablePath] of [
  ["Chromium", chromium, process.env.JIT_BROWSER_EXECUTABLE],
  ["WebKit", webkit, process.env.JIT_WEBKIT_EXECUTABLE],
] as const) {
  const run = process.env.JIT_S16_BROWSER_TESTS === "1" && executablePath ? test : test.skip;
  run(`phone login uses exact browser Origin and keeps the device handoff private in ${name}`, async () => {
    const { f } = await chatFixture();
    const browser = await engine.launch({ executablePath: executablePath!, headless: true });
    const actions: string[] = [];
    let failOnce = true;
    const posts: { origin: string | null; referrer: string | null }[] = [];
    let account: CodexAccountView = { state: "signedOut", revision: crypto.randomUUID(), email: null };
    let serve: (req: Request) => Promise<Response>;
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req => serve(req) });
    const origin = server.url.origin;
    try {
      const api = createS16ClientHandler(f.service.conversation, {
        origin, cookieName: "fixture", authentication: {
          authenticate(token) {
            if (token !== "owner") throw new AppError("authentication_required", 401);
            return { actor: f.owner, csrf: "synthetic" };
          },
          verifyCsrf(expected, supplied) { if (expected !== supplied) throw new AppError("csrf_rejected", 403); },
        },
        codexAccount: {
          view: () => account, close: async () => {}, connection() { throw new Error("no provider"); },
          async command(input, guard) {
            guard();
            const { action, revision } = input as { action: string; revision: string };
            if (revision !== account.revision) throw new AppError("account_changed", 409);
            actions.push(action);
            account = { state: action === "start" ? "pending" : action === "cancel" ? "signedOut" : "connected", revision: crypto.randomUUID(), email: null };
            return action === "start" ? { ...account, code: "TEST-12ABC" } : account;
          },
        },
      });
      const web = await createS16WebHandler(api, { origin });
      serve = async req => {
        if (req.method === "GET" && req.url.endsWith("/codex-account") && failOnce) {
          failOnce = false;
          return new Response(null, { status: 503 });
        }
        if (req.method === "POST") posts.push({ origin: req.headers.get("origin"), referrer: req.headers.get("referer") });
        return new URL(req.url).pathname.startsWith("/api/") ? api(req) : web(req);
      };
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "th-TH", serviceWorkers: "block" });
      page.setDefaultTimeout(7500);
      await page.context().addCookies([{ name: "fixture", value: "owner", url: origin, httpOnly: true, sameSite: "Strict" }]);
      await page.goto(origin + "/s16/chat/fixture_chat");
      await page.locator("#message").fill("A draft stays private");
      await page.getByRole("button", { name: th["s16.codex.link"] }).click();
      const panel = page.locator("#codex-settings");
      const nextPost = () => page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/codex-account"));
      await panel.getByText(th["s16.codex.retryHint"]).waitFor();
      await panel.getByRole("button", { name: th["s16.codex.refresh"] }).click();
      const started = nextPost();
      await panel.getByRole("button", { name: th["s16.codex.start"] }).click();
      expect((await started).status()).toBe(200);
      await panel.getByText("TEST-12ABC", { exact: true }).waitFor();
      expect(await panel.locator("a").getAttribute("href")).toBe("https://auth.openai.com/codex/device");
      await panel.getByRole("button", { name: th["s16.common.close"] }).click();
      await page.locator("#message").press("Enter");
      await panel.getByText(th["s16.codex.pendingElsewhere"]).waitFor();
      expect(await panel.locator(".account-code").count()).toBe(0);
      expect(actions).toEqual(["start"]);
      await panel.getByRole("button", { name: th["s16.common.cancel"] }).click();
      const startButton = panel.getByRole("button", { name: th["s16.codex.start"] });
      await startButton.evaluate(button => { (button as HTMLElement).click(); (button as HTMLElement).click(); });
      await panel.getByText("TEST-12ABC", { exact: true }).waitFor();
      const completed = nextPost();
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      expect((await completed).status()).toBe(200);
      await panel.getByText(th["s16.codex.connected"]).waitFor();
      expect(await page.locator("body").innerText()).not.toContain("TEST-12ABC");
      await panel.getByRole("button", { name: th["s16.codex.chat"] }).click();
      expect(await page.locator("#message").inputValue()).toBe("A draft stays private");
      expect(actions).toEqual(["start", "cancel", "start", "refresh"]);
      expect(posts).toHaveLength(4);
      for (const request of posts) {
        expect(request.origin).toBe(origin);
        expect([null, origin + "/"]).toContain(request.referrer);
      }
      // A valid ChatGPT login and permission to run a paid turn are independent.
      account = { state: "billing", revision: crypto.randomUUID(), email: null };
      await page.reload();
      await page.getByText(th["s16.codex.billing"], { exact: true }).waitFor();
      await page.locator("#message").fill("Do not dispatch this draft");
      await page.locator("#message").press("Enter");
      await panel.getByText(th["s16.codex.billing"], { exact: true }).waitFor();
      expect(await panel.getByRole("button", { name: th["s16.codex.start"] }).count()).toBe(0);
      expect(await panel.locator(".account-code").count()).toBe(0);
      expect(posts).toHaveLength(4);
      expect(f.vmCalls).toEqual([]);
    } finally {
      await browser.close();
      server.stop(true);
      await f.close();
    }
  }, 30000);
}
