import { paperStyles } from "../client/paper";
import { readFileSync } from "node:fs";
import { AppError } from "../../errors";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { dictionaries, negotiateLocale } from "../../i18n";
import { resolve } from "node:path";
import { browserLicenseHeader } from "../../../ops/package/upstream";
import { s16WorkerHeaders, s16WorkerPath, s16WorkerScript } from "./worker";
import { buildDesktopPackage, desktopDocument } from "../desktop/release";
import { staticAssets } from "../../web-assets";

// Keep the complete S16 namespaces (including dynamic keys), plus the two shared S15 labels.
// Project the dictionaries at build time so legacy screens do not travel with the phone client.
const webCopy: Bun.BunPlugin = {
  name: "jit-web-copy",
  setup(build) {
    build.onLoad({ filter: /\/src\/i18n\/(en|th)\.ts$/ }, ({ path }) => {
      const locale = path.endsWith("/th.ts") ? "th" : "en";
      const entries = Object.entries(dictionaries[locale]).filter(([key]) =>
        key.startsWith("s16.") || key === "s15.nav.work" || key === "s15.library.evidence_count");
      return { loader: "js", contents: "export const " + locale + " = " + JSON.stringify(Object.fromEntries(entries)) };
    });
  },
};

function encoding(accept: string | null) {
  const weights = new Map<string, number>();
  for (const part of accept?.split(",") ?? []) {
    const match = /^\s*(br|gzip|identity|\*)\s*(?:;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/i.exec(part);
    if (match) weights.set(match[1]!.toLowerCase(), Number(match[2] ?? 1));
  }
  const fallback = weights.get("*") ?? 0;
  const br = weights.get("br") ?? fallback, gzip = weights.get("gzip") ?? fallback;
  const identity = weights.get("identity") ?? (weights.get("*") === 0 ? 0 : undefined);
  if (Math.max(br, gzip) === 0) return identity === 0 ? "refuse" : "identity";
  if (identity && identity > Math.max(br, gzip)) return "identity";
  return br >= gzip ? "br" : "gzip";
}

/** Bun-built React surface over the protected client API. No inline script, second auth or server. */
/** The public package inventory: client, style, worklet, two icons, manifest, two shells, two typefaces and their licence text. */
export const s16PublicAssetCount = 11;
export async function createS16WebHandler(authenticate: (request: Request) => Promise<Response>, options: { origin?: string } = {}): Promise<(request: Request) => Promise<Response>> {
  const built = await Bun.build({ entrypoints: [new URL("./app.tsx", import.meta.url).pathname], target: "browser", plugins: [webCopy], minify: true, metafile: true, define: { "process.env.NODE_ENV": JSON.stringify("production") } });
  if (!built.success || built.outputs.length !== 1 || !built.metafile) throw new AppError("client_build_unavailable", 503);
  const script = browserLicenseHeader(resolve(import.meta.dir, "../../.."), built.metafile.inputs) + await built.outputs[0]!.text();
  const style = paperStyles() + paperStyles(".chat-workspace", "dark") + readFileSync(new URL("./style.css", import.meta.url), "utf8");
  const voiceWorklet = readFileSync(new URL('./voice-worklet.js', import.meta.url), 'utf8');
  const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' blob:; media-src blob:; worker-src 'self'; manifest-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'", Vary: "Cookie, Accept-Language" };
  // The Jit typefaces ship inside the public package with their SIL OFL texts, so the installed client renders offline.
  const font = (file: string) => new Uint8Array(readFileSync(new URL(`../../web-assets/fonts/${file}`, import.meta.url)));
  const fonts = [{ name: "inter.woff2", body: font("Inter-Variable.woff2"), contentType: "font/woff2" }, { name: "noto-sans-thai.woff2", body: font("NotoSansThai-Variable.woff2"), contentType: "font/woff2" },
    { name: "font-licenses.txt", body: new TextEncoder().encode(["OFL-Inter.txt", "OFL-NotoSansThai.txt"].map(file => readFileSync(new URL(`../../web-assets/fonts/${file}`, import.meta.url), "utf8")).join("\n\n")), contentType: "text/plain; charset=utf-8" }];
  const packaged = buildDesktopPackage({ script, style, worklet: voiceWorklet, fonts, icons: ([192, 512] as const).map(size => ({ size, body: staticAssets.get(`icon-${size}.png`)!.body })) });
  if (packaged.release.assets.length !== s16PublicAssetCount) throw new AppError("client_build_unavailable", 503);
  const packagedStyle = new TextDecoder().decode(packaged.bodies.get(packaged.release.assets.find(asset => asset.path.endsWith("/style.css"))!.path)!);
  const publicAssets = new Map(packaged.release.assets.map(asset => [asset.path, asset]));
  // Only public, immutable bytes are compressed. The release digest covers their decoded form.
  const variants = new Map<string, Uint8Array<ArrayBuffer>>();
  const worker = s16WorkerScript({ release: packaged.release, csp: headers["Content-Security-Policy"] });
  const publicHeaders = { ...headers, "Cache-Control": "public, max-age=31536000, immutable", "Cross-Origin-Resource-Policy": "same-origin", Vary: "" };
  return async request => {
    const url = new URL(request.url);
    if (options.origin && (url.host !== new URL(options.origin).host || request.headers.has("host") && request.headers.get("host") !== new URL(options.origin).host)) return new Response("", { status: 403, headers });
    // The notification worker carries no private data; the browser fetches its updates without relying on a session.
    if (url.pathname === s16WorkerPath) return request.method === "GET" && !url.search ? new Response(worker, { headers: s16WorkerHeaders }) : new Response("", { status: 405, headers });
    const asset = publicAssets.get(url.pathname);
    if (asset) {
      if (request.method !== "GET" || url.search) return new Response("", { status: 405, headers });
      const body = packaged.bodies.get(asset.path)!;
      const assetHeaders = { ...publicHeaders, "Content-Type": asset.contentType };
      if (!asset.path.endsWith("/client.js") && !asset.path.endsWith("/style.css")) return new Response(body, { headers: assetHeaders });
      assetHeaders.Vary = "Accept-Encoding";
      const coding = encoding(request.headers.get("accept-encoding"));
      if (coding === "refuse") return new Response(null, { status: 406, headers: { "Cache-Control": "no-store", Vary: assetHeaders.Vary } });
      if (coding === "identity") return new Response(body, { headers: assetHeaders });
      const key = coding + asset.path;
      let bytes = variants.get(key);
      if (!bytes) {
        bytes = new Uint8Array(coding === "br" ? brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } }) : gzipSync(body));
        variants.set(key, bytes);
      }
      return new Response(bytes, { headers: { ...assetHeaders, "Content-Encoding": coding } });
    }
    if (url.pathname.startsWith("/s16/assets/")) return new Response("", { status: 404, headers });
    if (url.pathname === "/s16/desktop-release.json") return request.method === "GET" && !url.search ? Response.json(packaged.release, { headers: { ...publicHeaders, "Cache-Control": "no-store" } }) : new Response("", { status: 405, headers });
    const checked = await authenticate(new Request(new URL("/api/s16/client/session", url), { headers: request.headers }));
    if (!checked.ok) return checked;
    await checked.body?.cancel();
    if (request.method !== "GET" || url.search) return new Response("", { status: 405, headers });
    if (url.pathname === "/s16/client.js") return new Response(script, { headers: { ...headers, "Content-Type": "text/javascript; charset=utf-8" } });
    if (url.pathname === '/s16/voice-worklet.js') return new Response(voiceWorklet, { headers: { ...headers, 'Content-Type': 'text/javascript; charset=utf-8' } });
    if (url.pathname === "/s16/style.css") return new Response(packagedStyle, { headers: { ...headers, "Content-Type": "text/css; charset=utf-8" } });
    if (!desktopDocument(url.pathname)) return new Response("", { status: 404, headers });
    const locale = negotiateLocale(request.headers.get("accept-language"));
    return new Response(packaged.bodies.get(packaged.release.shells[locale])!, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
  };
}
