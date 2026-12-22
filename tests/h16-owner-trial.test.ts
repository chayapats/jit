import { expect, test } from "bun:test";
import { trialFixture } from "./fixtures/h16-owner-trial";

test("only the expected optional host notice for the checked text thread can precede its reply", async () => {
  const f = await trialFixture();
  try {
    const { revision } = await (await f.request("codex-account")).json();
    expect((await f.request("codex-account", { action: "confirmReloadOff", revision })).status).toBe(200);
    for (const warning of [{ threadId: "different" }, { message: "Unknown provider warning" }, { extra: true }]) {
      f.state.warning = warning;
      const row = await f.message("Hello there", "reject_" + f.state.turns);
      expect(row.result).toBeNull();
      expect(row.state).toBe("needs_you");
    }
    f.state.warning = {};
    for (const moderation of [{ threadId: "different" }, { turnId: "different" }, { extra: true }]) {
      f.state.moderation = moderation;
      const row = await f.message("Hello there", "foreign_" + f.state.turns);
      expect(row.result).toBeNull();
      expect(row.state).toBe("needs_you");
    }
    f.state.moderation = {};
    const choice = { model: "gpt-6.2-sol", effort: "medium" };
    expect(await f.message("Hello there", "accepted", choice)).toMatchObject({
      state: "done", choice, result: { text: "Synthetic answer" },
    });
    expect(f.state.turns).toBe(7);
  } finally { await f.close(); }
}, 30000);

test("one owner review unlocks only bounded text chat and persists across a restart", async () => {
  const f = await trialFixture();
  try {
    const card = await (await f.request("codex-account")).json();
    expect(card.state).toBe("review");
    const approval = { action: "confirmReloadOff", revision: card.revision };
    expect((await f.request("codex-account", approval, { "x-csrf-token": "wrong" })).status).toBe(403);
    expect((await f.request("codex-account", { ...approval, paid: true })).status).toBe(409);
    expect((await f.request("codex-account", { ...approval, revision: crypto.randomUUID() })).status).toBe(409);
    expect(JSON.stringify(await (await f.request("bootstrap")).json())).not.toContain(card.email);
    const accepted = await (await f.request("codex-account", approval)).json();
    expect(accepted.state).toBe("connected");
    expect(await (await f.request("codex-account", approval)).json()).toEqual(accepted);
    expect(f.state.turns).toBe(0);
    const answer = await f.message("Hello there", "first");
    expect(answer).toMatchObject({ state: "done", result: { text: "Synthetic answer" } });
    await f.restart();
    expect((await (await f.request("codex-account")).json()).state).toBe("connected");
    const next = await f.message("Tell me more", "second");
    expect(next).toMatchObject({ state: "done", result: { text: "Synthetic answer" } });
    expect(f.state.turns).toBe(3);
    f.state.balance = "1";
    await f.message("Hello there", "blocked");
    expect(f.state.turns).toBe(3);
    expect((await (await f.request("codex-account")).json()).state).toBe("billing");
  } finally { await f.close(); }
}, 30000);

test("a stale review, changed account, missing allowance or broader environment never authorizes a turn", async () => {
  const f = await trialFixture();
  const read = async () => (await f.request("codex-account")).json();
  const approve = (revision: string) => f.request("codex-account", { action: "confirmReloadOff", revision });
  const refresh = async () => (await f.request("codex-account", { action: "refresh", revision: (await read()).revision })).json();
  try {
    const first = await read();
    f.state.now += 601000;
    expect((await approve(first.revision)).status).toBe(409);
    const second = await read();
    f.state.user = "different";
    expect((await approve(second.revision)).status).toBe(409);
    expect((await read()).state).toBe("changed");
    f.state.user = "person";
    f.state.balance = "";
    expect((await refresh()).state).toBe("billing");
    f.state.balance = "0";
    f.state.quota = true;
    expect((await refresh()).state).toBe("quota");
    f.state.quota = false;
    f.state.negotiated = false;
    await f.restart();
    expect((await read()).state).toBe("unavailable");
    f.state.negotiated = true;
    const current = await refresh();
    expect(current.state).toBe("review");
    f.state.matched = false;
    expect((await approve(current.revision)).status).toBe(409);
    expect(f.state.turns).toBe(0);
  } finally { await f.close(); }
}, 30000);

test("a rolling credit update fences the result and a later logout and restart cannot restore authority", async () => {
  const f = await trialFixture();
  const read = async () => (await f.request("codex-account")).json();
  try {
    const revision = (await read()).revision;
    const approve = () => f.request("codex-account", { action: "confirmReloadOff", revision });
    const statuses = (await Promise.all([approve(), approve()])).map(res => res.status);
    expect(statuses).toContain(200);
    expect((await read()).state).toBe("connected");
    f.state.rollingCredits = true;
    const result = await f.message("Hello there", "hold");
    expect(result).toMatchObject({ state: "needs_you", result: null, needsYou: { code: "harness_billing_unproven" } });
    expect(f.state.turns).toBe(1);
    expect((await read()).state).toBe("billing");
    expect((await approve()).status).toBe(409);
    await f.request("codex-account", { action: "logout", revision: (await read()).revision });
    await f.restart();
    expect((await read()).state).toBe("signedOut");
    expect((await approve()).status).toBe(409);
  } finally { await f.close(); }
}, 30000);

test("a plan that runs out during a turn says so on that request and on the next one", async () => {
  const f = await trialFixture();
  const read = async () => (await f.request("codex-account")).json();
  try {
    expect((await f.request("codex-account", { action: "confirmReloadOff", revision: (await read()).revision })).status).toBe(200);
    f.state.rollingUsed = 100;
    const waits = { state: "needs_you", result: null, needsYou: { code: "quota_exceeded" } };
    expect(await f.message("Hello there", "during")).toMatchObject(waits);
    expect((await read()).state).toBe("quota");
    expect(await f.message("Hello there", "after")).toMatchObject(waits);
    expect(await f.message("Hello there", "chosen", { model: "gpt-6.3-astra", effort: "high" })).toMatchObject(waits);
    expect(f.state.turns).toBe(1);
  } finally { await f.close(); }
}, 30000);

test("the exact selected pair pins both phases, survives restart and cannot be silently substituted", async () => {
  const f = await trialFixture();
  const read = async () => (await f.request("codex-account")).json();
  try {
    const review = await read();
    expect(review.choices).toHaveLength(11);
    expect(review.choices.flatMap((m: { efforts: string[] }) => m.efforts)).toHaveLength(64);
    const approve = (revision: string) => f.request("codex-account", { action: "confirmReloadOff", revision });
    expect((await approve(review.revision)).status).toBe(200);
    const choice = { model: "gpt-6.3-astra", effort: "high" };
    const first = await f.message("Hello there", "picked", choice);
    expect(first).toMatchObject({ state: "done", choice });
    expect(f.state.choices).toEqual(["gpt-6.3-astra/high"]);
    await f.restart();
    const changed = { model: "gpt-6.2-sol", effort: "medium" };
    const second = await f.message("More detail please", "next", changed);
    expect(second).toMatchObject({ state: "done", choice: changed });
    expect(f.state.choices.slice(1)).toEqual(["gpt-6.2-sol/medium", "gpt-6.2-sol/medium"]);
    await expect(f.message("Hello there", "picked", changed)).rejects.toThrow("request_id_conflict");
    const invalid = await f.message("Hello there", "unlisted", { model: "gpt-6-luna", effort: "ultra" });
    expect(invalid.result).toBeNull();
    expect(f.state.turns).toBe(3);
    f.state.downgrade = true;
    const downgraded = await f.message("Hello there", "downgrade", choice);
    expect(downgraded.result).toBeNull();
    expect(f.state.turns).toBe(3);
    f.state.downgrade = false;
    f.state.drop = true;
    await f.restart();
    expect((await read()).state).toBe("review");
    expect((await approve(review.revision)).status).toBe(409);
    expect(f.state.turns).toBe(3);
  } finally { await f.close(); }
}, 30000);
