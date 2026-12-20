import { expect, test } from "bun:test";
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedRecovery, drillRecovery } from "./fixtures/assistant-recovery";
import { trialFixture } from "./fixtures/h16-owner-trial";
import { reportPackage } from "../src/s16/web/ReportMethod";
import { assertAssistantStartup } from "../ops/assistant/operations";

test("a parked synthetic assistant survives isolated recovery without provider authority or duplicate work", async () => {
  const root = mkdtempSync(join(tmpdir(), "jit-drill-"));
  try {
    const source = join(root, "source"), destination = join(root, "destination");
    const image = await seedRecovery(source);
    expect(await drillRecovery(image, destination)).toMatchObject({
      bots: 2, methodReused: true, turns: 1, paused: true, revoked: true,
      sourceWriterRejected: true, reconnected: true,
    });
    expect(() => assertAssistantStartup(source)).toThrow("recovery_hold");
    await expect(drillRecovery(image, destination)).rejects.toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test("reviewed membership and profile renewal cannot restore a revoked standing policy", async () => {
  const f = await trialFixture(undefined, { lookup: async () => null });
  try {
    const profile = async () => (await f.request("codex-account")).json();
    const enable = async () => f.request("codex-account", { action: "enableWorkspace", revision: (await profile()).revision });
    expect((await enable()).ok).toBe(true);
    const policy = () => f.service.policy.owner.current(f.owner(), { requireUsable: true });
    const prior = policy()!;
    f.service.policy.owner.revoke(f.owner(), "withdraw", { kind: "policy" });
    await f.restart();
    expect(policy).toThrow("authority_revoked");
    const command = async (body: object) => (await f.request("skills/commands", { contract: "s16-skill-command/v1", ...body })).json();
    const { skillId, revision, pin } = await command({ requestId: "import", kind: "skill.import",
      input: reportPackage("brief", "jit-report-aaaaaaaaaaaa") });
    const { hash } = await (await f.request("skills/" + skillId + "/review-preview", { pin, dependencies: {} })).json();
    const receipt = await command({ requestId: "review", kind: "skill.review", skillId, expectedRevision: revision,
      pin, availability: { kind: "bots", botIds: ["jit"] }, executable: false, dependencies: {}, recipientsHash: hash });
    expect(receipt.policy).toBe("review_required");
    expect(policy).toThrow("authority_revoked");
    f.state.now = prior.expiresAt + 1;
    await f.restart();
    expect((await profile()).state).toBe("review");
    expect((await enable()).ok).toBe(false);
    expect(policy).toThrow("authority_revoked");
    expect(f.state.turns).toBe(0);
  } finally { await f.close(); }
}, 30000);

test("a missing profile binding cannot reuse the previous policy revision", async () => {
  const root = mkdtempSync(join(tmpdir(), "jit-profile-"));
  try {
    const image = await seedRecovery(join(root, "source"));
    const dir = join(root, "isolated");
    cpSync(join(image, "trial"), dir, { recursive: true });
    rmSync(join(dir, "owner/workspace-binding"));
    const f = await trialFixture(undefined, { lookup: async () => null }, undefined, undefined, undefined, undefined,
      { storage: { root: realpathSync(dir), create: false } });
    try {
      const previous = f.service.policy.owner.current(f.owner())!;
      const { revision } = await (await f.request("codex-account")).json();
      expect((await f.request("codex-account", { action: "enableWorkspace", revision })).ok).toBe(true);
      expect(f.service.policy.owner.current(f.owner())!.revision).toBe(previous.revision + 1);
      expect((await (await f.request("requests/campaign")).json()).row.state).toBe("blocked");
      expect(f.state.turns).toBe(0);
    } finally { await f.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
