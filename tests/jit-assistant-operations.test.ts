import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { AssistantOperations, fingerprint, type AssistantHost } from "../ops/assistant/operations";

const cleanup: string[] = [];
afterEach(() => { for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "jit-install-")), root = join(base, "trial");
  cleanup.push(base);
  mkdirSync(root, { mode: 0o700 }); mkdirSync(join(root, "owner")); mkdirSync(join(root, "runtime"));
  writeFileSync(join(root, "id"), "fixture"); writeFileSync(join(root, "complete"), "ok");
  for (const name of ["owner", "conversation", "policy", "bots", "routines", "skills", "files", "vm"]) {
    const db = new Database(join(root, name === "owner" ? "owner" : "runtime", name + ".sqlite"));
    db.exec("CREATE TABLE requests(state, record_json); INSERT INTO requests VALUES('completed','{}')");
    db.close();
  }
  let held = false, stopped = false, current = "release1", binding = "install", starts = 0;
  const host: AssistantHost = {
    stopped: () => stopped, release: () => current, select(key) { current = key; },
    stop() { stopped = true; }, start() { if (held) throw Error("fenced"); stopped = false; starts++; },
    async healthy() { return !stopped && current !== "broken"; },
    fence(value) { held = value; }, binding: () => binding,
  };
  return { root, base, host, ops: new AssistantOperations(base, host), starts: () => starts, move: () => { binding = "other"; } };
}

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
  expect((await f.ops.verify(point)).stores).toBe(8);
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
