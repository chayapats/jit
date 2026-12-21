import { createHash } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { paperStyles } from "../client/paper";
import { JitBloom } from "./icons";

// The assistant admits the shared password forms and policy review, but has no
// legacy application menu. Keep this adaptation local to those HTML responses.
const brand = renderToStaticMarkup(<JitBloom />) + "Jit";
const css = paperStyles("body") + `
body{--surface-1:var(--s1);--surface-2:var(--s2);--surface-3:var(--s3);--fg-2:var(--fg2);--fg-3:var(--fg3);--focus:var(--ember)}
body,.s-page:has(.auth-card,#s14-owner-password),.s15-app.s-app{background:var(--bg);color:var(--fg)}
.s-page{justify-content:safe center}
.s-page .s-notice-card .s-btn.primary{background:var(--brand);color:white;border-radius:14px}
.s-page :is(.auth-card,.s-setup-card:has(#s14-owner-password),.s-notice-card){
  max-width:440px;border-radius:22px;box-shadow:0 10px 32px #35251409;border:1px solid var(--line);background:var(--s1)}
.s-page .brand,.paper-home{display:inline-flex;gap:10px;align-items:center;align-self:center;font-size:22px;font-weight:700;letter-spacing:-.04em;text-decoration:none;color:var(--fg)}
.s-page :is(.auth-card,.s-notice-card) .brand{display:flex;width:100%;justify-content:center}
.jit-bloom{width:32px;height:32px;color:var(--bloom)}
.s-page :is(.auth-card,.s-setup-card:has(#s14-owner-password)) input[type=password]{background:var(--bg)}
.s-page :is(.auth-card,.s-setup-card:has(#s14-owner-password)) button.primary,.s15-app .s-btn.primary{
  background:var(--brand);color:white;box-shadow:none;border-radius:14px;border:0}
.s-page :is(.auth-card,.s-setup-card:has(#s14-owner-password)) button.primary:hover,.s15-app .s-btn.primary:hover{background:var(--brand-deep)}
.s15-app .s-hdr{min-height:62px;display:flex;align-items:center;gap:16px;border-bottom:1px solid var(--line);background:var(--bg)}
.s15-app .s-chatcol .s-scroll{background:var(--bg)}
.s15-app .s-col{max-width:860px;margin-inline:auto}
.s15-app .s-col .s-card{padding:clamp(16px,3vw,24px);border:1px solid var(--line);border-radius:18px;background:var(--s1)}
`;
/** Content address of the public styles used before loading the interactive client. */
export const entryPath = "/assets/paper." + createHash("sha256").update(css).digest("hex") + ".css";

/** No owner data, executable content or remote assets. */
export function entrySheet() {
  return new Response(css, { headers: { "Content-Type": "text/css; charset=utf-8",
    "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" } });
}

/** Preserve the host's protected forms, status codes, session headers and redirects. */
export function entryPage(response: Response) {
  if (!response.headers.get("Content-Type")?.startsWith("text/html")) return response;
  return new HTMLRewriter()
    .on("head", { element(node) { node.append(`<link rel="stylesheet" href="${entryPath}">`, { html: true }); } })
    .on(".s-page .brand", { element(node) { node.setInnerContent(brand, { html: true }); } })
    .on(".s-setup-steps, .s15-app > .s-nav, .s-hdr .s-mobile-nav, .s-hdr .s15-hdr-search, .s-hdr .s-needs, #s15-search, #s15-detail", {
      element(node) { node.remove(); },
    })
    .on('.s15-app a[href="/setup#s15-setup-rules"]', { element(node) { node.remove(); } })
    .on(".s15-app .s-hdr", { element(node) { node.prepend(`<a class="paper-home" href="/s16">${brand}</a>`, { html: true }); } })
    .transform(response);
}
