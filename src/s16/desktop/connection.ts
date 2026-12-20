import { chromium, type Page } from "playwright-core";
import type { Locale } from "../../i18n";
import { en } from "../../i18n/en";
import { th } from "../../i18n/th";
import { desktopService } from "./boundary";
import { desktopBrowser, desktopIgnoredDefaults } from "./launcher";

const escape = (text: string) => text.replace(/[&<>"']/g, value => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[value]!);
/** A credential-free local choice surface. Its one binding is never installed in an authenticated browser context. */
export interface DesktopConnectionWindow { page: Page; choice: Promise<string>; close(): Promise<void> }

/**
 * Opens an ephemeral, network-denied local connect window. The callback accepts only a bounded canonical service
 * origin from this exact main frame. Destroy this whole browser before opening any protected service profile.
 */
export async function openDesktopConnection(options: { browser: string; locale: Locale; initialService?: string; headless?: boolean }): Promise<DesktopConnectionWindow> {
  const copy = options.locale === "en" ? en : th, initial = options.initialService ? desktopService(options.initialService) : "";
  const browser = await chromium.launch({ executablePath: desktopBrowser(options.browser), chromiumSandbox: true, headless: options.headless ?? false, ignoreDefaultArgs: [...desktopIgnoredDefaults] });
  try {
    const context = await browser.newContext({ viewport: { width: 760, height: 620 }, locale: options.locale === "en" ? "en-US" : "th-TH" });
    await context.route("**/*", route => route.abort("blockedbyclient"));
    const page = await context.newPage(), selected = Promise.withResolvers<string>(); void selected.promise.catch(() => {});
    let chosen = false;
    await page.exposeBinding("jitDesktopConnect", (source, value: unknown) => {
      if (chosen || source.page !== page || source.frame !== page.mainFrame() || page.url() !== "about:blank" || typeof value !== "string") return { ok: false };
      try { const origin = desktopService(value); chosen = true; selected.resolve(origin); return { ok: true }; }
      catch { return { ok: false }; }
    });
    page.once("close", () => { if (!chosen) selected.reject(new Error("desktop_connection_closed")); });
    const nonce = crypto.randomUUID().replaceAll("-", "");
    const html = `<!doctype html><html lang="${options.locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; connect-src 'none'"><title>Jit</title><style nonce="${nonce}">
      :root{color-scheme:light dark;font:16px/1.55 system-ui,sans-serif;--bg:#f7f7fc;--panel:white;--line:#e5e5ef;--ink:#201f35;--muted:#53546b;--error:#b91c38}
      @media(prefers-color-scheme:dark){:root{--bg:#171722;--panel:#222233;--line:#35354a;--ink:#f5f4ff;--muted:#c4c3d6;--error:#fca5a5}}
      *{box-sizing:border-box}
      body{margin:0;padding:24px;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink)}
      main{max-width:450px;width:100%;padding:30px;border-radius:24px;background:var(--panel);border:1px solid var(--line);box-shadow:0 4px var(--line)}
      h1{font-size:28px;margin:0 0 20px}h2{font-size:22px;margin:0}p,small{color:var(--muted)}label{display:block;margin:20px 0 8px}
      input,button{font:inherit;border-radius:14px;padding:12px;width:100%}
      input{color:inherit;background:var(--bg);border:1px solid var(--line)}
      button{margin-top:16px;background:#5945dc;color:white;border:0;font-weight:600;box-shadow:0 3px #4330b9;cursor:pointer}
      button:disabled{opacity:.5}small{display:block;margin-top:20px}#error{color:var(--error)}#error:empty{display:none}
      input:focus-visible,button:focus-visible{outline:3px solid #897bf4;outline-offset:3px}
    </style></head><body><main><h1>Jit</h1><h2>${escape(copy["s16.desktop.connectTitle"])}</h2><p>${escape(copy["s16.desktop.connectLead"])}</p><form><label for="service">${escape(copy["s16.desktop.address"])}</label><input id="service" name="service" type="url" required autocomplete="url" inputmode="url" spellcheck="false" placeholder="https://" value="${escape(initial)}" aria-describedby="error"><p id="error" role="alert"></p><button type="submit">${escape(copy["s16.desktop.connect"])}</button></form><small>${escape(copy["s16.desktop.connectPrivacy"])}</small></main><script nonce="${nonce}">const form=document.querySelector('form'),input=document.querySelector('input'),button=document.querySelector('button'),error=document.querySelector('#error');form.addEventListener('submit',async event=>{event.preventDefault();button.disabled=true;error.textContent='';try{const result=await window.jitDesktopConnect(input.value.trim());if(!result.ok){error.textContent=${JSON.stringify(copy["s16.desktop.addressInvalid"])};button.disabled=false;input.focus()}}catch{error.textContent=${JSON.stringify(copy["s16.desktop.failed"])};button.disabled=false}});input.focus();</script></body></html>`;
    await page.setContent(html, { waitUntil: "domcontentloaded" });
    return { page, choice: selected.promise, close: () => browser.close() };
  } catch { await browser.close(); throw new Error("desktop_connection_unavailable"); }
}
