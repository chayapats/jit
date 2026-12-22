import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RoutineService } from "../../src/s16/routines/service";

/** An optional installation-local hostname. A missing file keeps the second listener off. */
export function webhookOrigin(base: string, privateOrigin: string): string | undefined {
  const path = join(base, "webhook-origin");
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile() || stat.nlink !== 1 || stat.mode & 0o077 || stat.size > 300)
    throw Error("assistant_webhook_origin_invalid");
  const value = readFileSync(path, "utf8").trim();
  if (!/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value) ||
      new URL(value).hostname === new URL(privateOrigin).hostname) throw Error("assistant_webhook_origin_invalid");
  return value;
}

/**
 * Public tunnel boundary. Only a signed reaction receiver is available here.
 * Never forward an incoming URL to the private application router.
 */
export function webhookHandler(origin: string, receive: RoutineService<unknown>["receive"], drain: () => Promise<void>) {
  const host = new URL(origin).host;
  const refuse = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
  return async (request: Request): Promise<Response> => {
    try {
      const h = request.headers, url = new URL(request.url);
      const match = /^\/hooks\/s16\/routines\/(rs_[a-f0-9]{32})$/.exec(url.pathname);
      if (!match || url.search || request.method !== "POST" || h.get("host") !== host) return refuse(404);
      if (h.get("x-forwarded-proto") !== "https" ||
          ["authorization", "cookie", "origin", "sec-fetch-site", "upgrade", "content-encoding"].some(key => h.has(key)))
        return refuse(403);
      if (h.has("x-hub-signature-256") === h.has("x-jit-signature")) return refuse(401);
      const result = await receive(match[1]!, request);
      if (result.status === 202 && result.body.outcome === "scheduled") void drain().catch(() => {});
      return Response.json(result.body, { status: result.status, headers: {
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...result.headers,
      } });
    } catch {
      return refuse(503);
    }
  };
}
