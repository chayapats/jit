import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webhookHandler, webhookOrigin } from "../ops/assistant/webhook";

const host = "hooks.example.org", origin = "https://" + host;
const id = "rs_" + "a".repeat(32), path = "/hooks/s16/routines/" + id;
const headers = { host, "x-forwarded-proto": "https", "x-hub-signature-256": "sha256=" + "0".repeat(64) };
const request = (suffix: string, method = "POST", extra: Record<string, string> = {}) =>
  new Request(origin + suffix, { method, headers: { ...headers, ...extra } });

test("the dedicated listener requires a separate protected HTTPS hostname and defaults off", () => {
  const base = mkdtempSync(join(tmpdir(), "jit-hooks-")), file = join(base, "webhook-origin");
  const read = () => webhookOrigin(base, "https://owner.example.org:4443");
  try {
    expect(read()).toBeUndefined();
    for (const value of ["https://owner.example.org", "http://" + host, origin + "/login", "https://user@" + host, origin + "?query", "https://*.example.org", "https://127.0.0.1"]) {
      writeFileSync(file, value, { mode: 0o600 });
      expect(read).toThrow();
    }
    writeFileSync(file, origin + "\n");
    expect(read()).toBe(origin);
    chmodSync(file, 0o644);
    expect(read).toThrow();
    unlinkSync(file);
    symlinkSync("missing", file);
    expect(read).toThrow();
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("public requests cannot reach private routes or carry browser authority", async () => {
  let invoked = 0;
  const handle = webhookHandler(origin, async () => { invoked++; return { status: 202, body: {} }; }, async () => { invoked++; });
  for (const suffix of ["/", "/s16", "/s14/login", "/owner/setup", "/api/s16/client/bootstrap", "/feeds/s16/routines/id.ics", "/assets/foo",
    "/hooks/s16/routines/rs_test", path + "/", path + "?q=1", path + "/../../../../s16", path + "%2f..%2fapi", path.toUpperCase()])
    expect((await handle(request(suffix))).status).toBe(404);
  for (const method of ["GET", "PUT", "HEAD", "DELETE", "OPTIONS"])
    expect((await handle(request(path, method))).status).toBe(404);
  expect((await handle(request(path, "POST", { host: "owner.example.org" }))).status).toBe(404);
  for (const key of ["authorization", "origin", "cookie", "sec-fetch-site", "upgrade", "content-encoding", "x-forwarded-proto"])
    expect((await handle(request(path, "POST", { [key]: "http" }))).status).toBe(403);
  expect((await handle(request(path, "POST", { "x-jit-signature": "extra" }))).status).toBe(401);
  const unsigned = request(path);
  unsigned.headers.delete("x-hub-signature-256");
  expect((await handle(unsigned)).status).toBe(401);
  expect(invoked).toBe(0);
});

test("only a newly admitted event wakes the worker and signed bytes reach the verifier unchanged", async () => {
  let wakes = 0;
  for (const outcome of ["pong", "ignored", "duplicate", "coalesced", "scheduled", "refused"]) {
    const raw = '{"name": "a b"}\n';
    const observed: string[] = [];
    const handler = webhookHandler(origin, async (source, req) => {
      observed.push(source, await req.text());
      return { status: outcome === "refused" ? 401 : 202, body: { outcome } };
    }, async () => { wakes++; });
    const response = await handler(new Request(origin + path, { method: "POST", headers, body: raw }));
    expect(observed).toEqual([id, raw]);
    expect(response.status).toBe(outcome === "refused" ? 401 : 202);
    expect(response.headers.get("cache-control")).toBe("no-store");
  }
  expect(wakes).toBe(1);
  const fail = webhookHandler(origin, async () => { throw Error("internal"); }, async () => {});
  const error = await fail(request(path));
  expect([error.status, await error.text()]).toEqual([503, ""]);
});
