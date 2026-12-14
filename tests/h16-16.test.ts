import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { bunFixtureSummary, fixtureSummary, verifyFixtureReceipt } from "../ops/evidence/h16-qualification";
import { chatFixture } from "./fixtures/h16-chat";

const names = Array.from({ length: 16 }, (_, i) => "h16-" + String(i + 1).padStart(2, "0"));
const log = [...names, "h16-07.browser", "s16-bots.browser"].map(name => "tests/" + name + ".test.ts:\n(pass) fixture\n").join("") +
  "(pass) ordinary CHAT, details, stop and recovery at 320px in th-TH\n" +
  "(pass) ordinary CHAT, details, stop and recovery at 1440px in th-TH\n" +
  "(pass) ordinary CHAT, details, stop and recovery at 320px in en-US\n" +
  "(pass) ordinary CHAT, details, stop and recovery at 1440px in en-US\n" +
  "(pass) the verified PR and outstanding checks\n(pass) the repair card and Stop remain\n" +
  "private fixture sentinel\n 24 pass\n 0 fail\n 90 expect() calls\nRan 24 tests across 18 files. [5.2s]\n";

test("even complete fixture observations cannot qualify a live build or publish raw output", () => {
  const result = fixtureSummary(log, 0);
  expect(bunFixtureSummary("bun test v1.4.2 (744846f84)\n", log, 0).tests).toBe(24);
  expect(result.qualification).toBe("blocked");
  expect(result.missing).toContain("independent_observer");
  expect(JSON.stringify(result)).not.toContain("private fixture sentinel");
  for (const invalid of [log.replace("24 pass", "25 pass"), log.replace("07.browser", "08"),
    log.replace("0 fail", "1 fail"), log.replace("(pass)", "(skip)"), log.replace("the verified PR", "other")])
    expect(() => fixtureSummary(invalid, 0)).toThrow();
  expect(() => fixtureSummary(log, 1)).toThrow();
});

test("a different run, changed source or self-promoted verdict cannot reuse the protected digest", () => {
  const receipt = { ...fixtureSummary(log, 0), tree: "first" };
  const sha = createHash("sha256").update(JSON.stringify(receipt)).digest("hex");
  verifyFixtureReceipt(structuredClone(receipt), receipt, sha);
  for (const change of [{ tree: "later" }, { qualification: "passed" }, { missing: [] }, { token: "sentinel" }]) {
    const changed = { ...receipt, ...change };
    expect(() => verifyFixtureReceipt(changed, receipt, sha)).toThrow();
    expect(() => verifyFixtureReceipt(changed, changed, sha)).toThrow();
  }
});

test("no login means no launch, including after reopening a denied request", async () => {
  const { f, config } = await chatFixture();
  try {
    config.connected = false;
    expect((await f.chat("Hello", "denied")).code).toBe("route_needs_login");
    await f.reopen();
    await f.service.drain();
    expect(config.launches).toBe(0);
  } finally { await f.close(); }
});
