import { expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import { createHash } from "node:crypto";
import { renderOwnerSetup, renderOwnerSetupRefused } from "../src/s14/web-first-run";
import { renderLogin } from "../src/s14/web-pages";
import { entryPage, entryPath, entrySheet } from "../src/s16/web/entry";

test("entry pages retain protected host forms, response status, CSP, cookies and notices", async () => {
  const review = `<html><head></head><body class="s15-app"><nav class="s-nav"></nav><header class="s-hdr"></header>
    <a href="/setup#s15-setup-rules">Old setup</a>${["review", "install"].map(action =>
      `<form method="post" action="/s15/forms/rules/${action}"><input type="hidden" name="csrf" value="fixture"><button>${action}</button></form>`).join("")}</body></html>`;
  const forms = (html: string) => Array.from(parseHTML(html).document.querySelectorAll("form"), form => form.outerHTML);
  for (const html of [renderLogin("en", null, true), renderOwnerSetup("fixture", "th"), renderOwnerSetupRefused("owner_setup_link_invalid", "en", true), review]) {
    const headers = new Headers({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'self'; form-action 'self'", "Set-Cookie": "fixture=value; HttpOnly; Secure" });
    const response = entryPage(new Response(html, { status: 409, headers }));
    expect(response.status).toBe(409);
    for (const [name, value] of headers) expect(response.headers.get(name)).toBe(value);
    const result = await response.text();
    expect(forms(result)).toEqual(forms(html));
    const { document } = parseHTML(result);
    expect(document.querySelectorAll(".jit-bloom")).toHaveLength(1);
    expect(document.querySelectorAll(".s-nav,.s-setup-steps,a[href^='/setup']")).toHaveLength(0);
    expect(document.querySelector(`link[href="${entryPath}"]`)).toBeTruthy();
    if (html === review) expect(document.querySelector("a.paper-home")?.getAttribute("href")).toBe("/s16");
  }
  const redirect = new Response(null, { status: 303, headers: { Location: "/s16" } });
  expect(entryPage(redirect)).toBe(redirect);
  const sheet = entrySheet();
  expect(sheet.headers.get("cache-control")).toContain("immutable");
  expect(entryPath).toContain(createHash("sha256").update(await sheet.text()).digest("hex"));
});
