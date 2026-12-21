import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { cpSync, readdirSync, mkdtempSync, realpathSync, mkdirSync, rmSync, writeFileSync, readFileSync, renameSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { AssistantOperations, assertAssistantStartup, bindAssistantWriter, fingerprint, type AssistantHost } from "../ops/assistant/operations";
import { preflightAssistantProvider } from "../ops/assistant/provider";

const cleanup: string[] = [];
afterEach(() => { for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function fixture() {
  const base = mkdtempSync(join(realpathSync(tmpdir()), "jit-install-")), root = join(base, "trial");
  cleanup.push(base);
  mkdirSync(root, { mode: 0o700 }); mkdirSync(join(root, "owner")); mkdirSync(join(root, "runtime"));
  writeFileSync(join(root, "id"), "fixture"); writeFileSync(join(root, "complete"), "ok");
  const stores = ["conversation", "policy", "bots", "routines", "skills", "files", "vm", "harness-budget", "work"];
  writeFileSync(join(root, "runtime/composition.json"), JSON.stringify({
    contract: "s15-composition/v1", installationId: "fixture", stores: stores.map(s => s + ".sqlite"),
  }));
  for (const name of ["owner", "owner.sqlite.lifecycle", ...stores]) {
    const db = new Database(join(root, name.startsWith("owner") ? "owner" : "runtime", name + ".sqlite"));
    db.exec("CREATE TABLE requests(state, record_json); INSERT INTO requests VALUES('completed','{}')");
    db.close();
  }
  let held = false, stopped = false, current = "release1", binding = "install", starts = 0;
  const host: AssistantHost = {
    stopped: () => stopped, release: () => current, select(key) { current = key; },
    stop() { stopped = true; }, start() { if (held) throw Error("fenced"); stopped = false; starts++; },
    async healthy() { return !stopped && current !== "broken"; },
    held: () => held, fence(value) { held = value; }, binding: () => binding,
  };
  return { root, base, host, ops: new AssistantOperations(base, host), starts: () => starts, move: () => { binding = "other"; } };
}

test("installation preflight cannot run an unpinned provider or create owner state", async () => {
  const base = mkdtempSync(join(realpathSync(tmpdir()), "jit-preflight-"));
  cleanup.push(base);
  const bin = join(base, "bin");
  mkdirSync(bin);
  for (const binary of ["codex", "codex-code-mode-host"]) {
    writeFileSync(join(bin, binary), "unverified", { mode: 0o700 });
  }
  await expect(preflightAssistantProvider(join(bin, "codex"))).rejects.toThrow(/installation_(missing_bubblewrap|provider_preflight_failed)/);
  expect(readdirSync(base)).toEqual(["bin"]);
});

test("interrupted release selection recovers the previous executable without rewinding controller bytes", async () => {
  const f = fixture(), before = await fingerprint(f.root);
  await expect(f.ops.maintain("update", "broken")).rejects.toThrow("service_unhealthy");
  expect(f.host.release()).toBe("release1"); expect(await f.host.healthy()).toBe(true);
  expect(await fingerprint(f.root)).toBe(before);
  const state = f.ops.state()!;
  f.host.stop(); f.host.fence(true); f.host.select("broken");
  writeFileSync(join(f.root, "history"), "new");
  writeFileSync(join(f.ops.store, "state.json"), JSON.stringify({ ...state, phase: "updating" }));
  await new AssistantOperations(f.base, f.host).recover();
  expect(readFileSync(join(f.root, "history"), "utf8")).toBe("new");
  expect(f.host.release()).toBe("release1");
});

test("restore needs a parked writer, verifies all stores and allows exactly one activation", async () => {
  const f = fixture();
  const previous = await f.ops.maintain("backup");
  await expect(f.ops.restore(previous.point)).rejects.toThrow("not_current_handoff");
  const { point } = await f.ops.maintain("park");
  await expect(f.ops.restore(previous.point)).rejects.toThrow("not_current_handoff");
  expect((await f.ops.verify(point)).stores).toBe(11);
  const state = await fingerprint(f.root);
  await f.ops.restore(point);
  expect(f.host.stopped()).toBe(true);
  expect(await fingerprint(f.root)).toBe(state);
  await f.ops.activate(point);
  await expect(f.ops.activate(point)).rejects.toThrow();
  expect(f.starts()).toBe(2);
});

test("reject new state, symlinks, tampered bytes and a different host", async () => {
  const f = fixture();
  const { point } = await f.ops.maintain("park");
  writeFileSync(join(f.root, "changed"), "keep");
  await expect(f.ops.restore(point)).rejects.toThrow("newer_state");
  expect(readFileSync(join(f.root, "changed"), "utf8")).toBe("keep");
  writeFileSync(join(f.ops.store, point, "trial", "id"), "modified");
  await expect(f.ops.verify(point)).rejects.toThrow("corrupt_backup");
  symlinkSync(f.base, join(f.root, "escape"));
  await expect(fingerprint(f.root)).rejects.toThrow("unsupported_entry");
  f.move(); await expect(f.ops.restore(point)).rejects.toThrow("installation_changed");
  expect(f.starts()).toBe(0);
});

test("a parked manifest must match the journal even when the image is intact", async () => {
  const f = fixture();
  const { point } = await f.ops.maintain("park");
  const manifest = join(f.ops.store, point, "manifest.json");
  writeFileSync(manifest, JSON.stringify({ ...f.ops.state()!.point, binding: "different" }));
  await expect(f.ops.verify(point)).rejects.toThrow("corrupt_backup");
  await expect(f.ops.restore(point)).rejects.toThrow("corrupt_backup");
  expect(f.host.held() && f.host.stopped()).toBe(true);
  expect(f.starts()).toBe(0);
});

test("a missing live tree is not proof of retirement, even with a good backup", async () => {
  const f = fixture();
  const { point } = await f.ops.maintain("park");
  renameSync(f.root, join(f.base, "unaccounted"));
  await expect(f.ops.restore(point)).rejects.toThrow("missing_current_state");
  expect(f.starts()).toBe(0);
});

test("interrupted restore requires the exact retired authority and survives both renames", async () => {
  const f = fixture();
  const { point } = await f.ops.maintain("park");
  const retired = "retired1", old = join(f.ops.store, retired);
  const interrupted = JSON.stringify({ ...f.ops.state(), phase: "restoring", retired });
  writeFileSync(join(f.ops.store, "state.json"), interrupted);
  renameSync(f.root, old);
  const change = join(old, "withdrawal");
  writeFileSync(change, "revoked");
  await expect(f.ops.restore(point)).rejects.toThrow("newer_state");
  rmSync(change);
  const restarted = new AssistantOperations(f.base, f.host);
  await restarted.restore(point);
  writeFileSync(join(f.ops.store, "state.json"), interrupted);
  await restarted.restore(point);
  expect(await fingerprint(f.root)).toBe(await fingerprint(old));
  expect(f.starts()).toBe(0);
  await restarted.activate(point);
  expect(f.starts()).toBe(1);
});

test("a lost maintenance hold cannot reopen a parked installation or reinitialize lost data", async () => {
  const f = fixture();
  assertAssistantStartup(f.base);
  const { point } = await f.ops.maintain("park");
  f.host.fence(false);
  expect(() => assertAssistantStartup(f.base)).toThrow("recovery_hold");
  await expect(f.ops.restore(point)).rejects.toThrow("not_current_handoff");
  await expect(f.ops.activate(point)).rejects.toThrow("not_current_handoff");
  f.host.fence(true);
  await f.ops.activate(point);
  assertAssistantStartup(f.base);
  renameSync(f.root, join(f.base, "lost"));
  expect(() => assertAssistantStartup(f.base)).toThrow();
});

for (const file of ["owner/owner.sqlite.lifecycle.sqlite", "runtime/harness-budget.sqlite", "runtime/work.sqlite"])
  test("refuse a cold point missing " + file, async () => {
    const f = fixture();
    rmSync(join(f.root, file));
    await expect(f.ops.maintain("park")).rejects.toThrow("incomplete_image");
    expect(f.ops.state()?.phase).toBe("active");
  });

test("a copied parked controller alone cannot bootstrap a second writer", async () => {
  const f = fixture(), other = fixture(), machine = "1".repeat(32);
  bindAssistantWriter(f.base, machine);
  const { point } = await f.ops.maintain("park");
  rmSync(other.root, { recursive: true });
  cpSync(join(f.ops.store, point, "trial"), other.root, { recursive: true });
  expect(() => bindAssistantWriter(other.base, machine)).toThrow("installation_changed");
  expect(() => bindAssistantWriter(f.base, "2".repeat(32))).toThrow("installation_changed");
  await f.ops.restore(point);
  bindAssistantWriter(f.base, machine);
  await f.ops.activate(point);
});

test("exit confirmation runs only after cold capture and never during rollback", async () => {
  const f = fixture();
  let count = 0;
  function confirm(): undefined {
    count++;
    expect(f.host.held() && f.host.stopped()).toBe(true);
    expect(f.host.release()).toBe("release1");
    expect(f.ops.state()!.point.id).not.toBe("pending");
  }
  await expect(f.ops.maintain("update", "release2", () => {
    confirm();
    throw Error("drain_unproven");
  })).rejects.toThrow("drain_unproven");
  expect(await f.host.healthy()).toBe(true);
  expect(f.host.release()).toBe("release1");
  await expect(f.ops.maintain("update", "broken", confirm)).rejects.toThrow("service_unhealthy");
  expect(count).toBe(2);
  expect(await f.host.healthy()).toBe(true);
  expect(f.host.release()).toBe("release1");
});
