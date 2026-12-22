import { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, cpSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

function requireState(ok: unknown, code: string): asserts ok { if (!ok) throw new Error(code); }
const hex = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const read = (file: string) => readFileSync(file, "utf8");
const id = () => randomUUID().replaceAll("-", "");
const name = (key: string) => { requireState(/^[a-zA-Z0-9_-]{6,80}$/.test(key), "invalid_name"); return key; };

function privateDirectory(path: string) {
  const stat = lstatSync(path);
  requireState(realpathSync(path) === resolve(path) && stat.isDirectory() && stat.uid === process.getuid!() && !(stat.mode & 0o077), "directory_not_private");
}
function sync(path: string) {
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
function replace(dir: string, file: string, value: string) {
  const tmp = join(dir, "." + id());
  writeFileSync(tmp, value, { mode: 0o600, flag: "wx" }); sync(tmp);
  renameSync(tmp, join(dir, file)); sync(dir);
}

/** Hash complete controller bytes and relative paths. No names, contents or individual hashes leave the installation. */
export async function fingerprint(root: string): Promise<string> {
  privateDirectory(root);
  const digest = createHash("sha256");
  async function inspect(dir: string) {
    for (const item of readdirSync(dir).sort()) {
      const path = join(dir, item), stat = lstatSync(path);
      requireState(stat.uid === process.getuid!() && (stat.isDirectory() || stat.isFile() && stat.nlink === 1), "unsupported_entry");
      digest.update(JSON.stringify([path.slice(root.length), stat.mode, stat.isFile() ? stat.size : null]));
      if (stat.isDirectory()) await inspect(path);
      else {
        const hash = createHash("sha256");
        for await (const part of Bun.file(path).stream()) hash.update(part);
        digest.update(hash.digest());
      }
    }
  }
  await inspect(root);
  return digest.digest("hex");
}

/** Check working copies only. Some SQLite versions create shared memory when opening a WAL. */
export function checkStores(root: string) {
  for (const item of ["id", "complete", "owner/owner.sqlite", "runtime/conversation.sqlite", "runtime/policy.sqlite",
      "runtime/bots.sqlite", "runtime/routines.sqlite", "runtime/skills.sqlite", "runtime/files.sqlite", "runtime/vm.sqlite"])
    requireState(lstatSync(join(root, item)).isFile(), "incomplete_image");
  let stores = 0;
  for (const dir of ["owner", "runtime"]) for (const file of readdirSync(join(root, dir))) {
    if (!file.endsWith(".sqlite") || file.endsWith(".runtime-lock.sqlite")) continue;
    const db = new Database(join(root, dir, file), { readonly: true });
    try {
      requireState(JSON.stringify(db.query("PRAGMA quick_check").values()) === '[["ok"]]', "integrity_failed");
      stores++;
    } finally { db.close(); }
  }
  return stores;
}

interface Point { id: string; digest: string; installation: string; release: string; binding: string }
interface RecordState { phase: "updating" | "paused" | "restoring" | "active"; point: Point; retired?: string }
export interface AssistantHost {
  stopped(): boolean;
  release(): string;
  /** Switch executable paths only. Never alter security directives, profiles or installation paths. */
  select(release: string): void;
  stop(): void; start(): void; healthy(): Promise<boolean>;
  /** Block independent activation while the owner is moving state. */
  fence(held: boolean): void;
  binding(): string;
}

/** Maintenance of one local, single-writer installation. A prior snapshot never outranks current control. */
export class AssistantOperations {
  readonly data: string;
  readonly store: string;
  constructor(readonly base: string, readonly host: AssistantHost) {
    privateDirectory(base);
    this.data = join(base, "trial");
    this.store = join(base, "recovery");
    if (!existsSync(this.store)) mkdirSync(this.store, { mode: 0o700 });
    privateDirectory(this.store);
  }
  state(): RecordState | null {
    const file = join(this.store, "state.json");
    return existsSync(file) ? JSON.parse(read(file)) : null;
  }
  private record(state: RecordState) { replace(this.store, "state.json", JSON.stringify(state)); }
  private path(key: string) { return join(this.store, name(key)); }
  private idle() {
    requireState(this.host.stopped(), "service_running");
    const db = new Database(join(this.data, "runtime/conversation.sqlite"), { readonly: true });
    try {
      requireState(!db.query("SELECT 1 FROM requests WHERE state='running' OR (state='queued' AND coalesce(json_extract(record_json,'$.control.paused'),0)<>1) LIMIT 1").get(), "unfinished_dispatch");
    } finally { db.close(); }
  }
  private async capture() {
    this.idle();
    const key = id(), dest = this.path(key);
    mkdirSync(dest, { mode: 0o700 });
    const digest = await fingerprint(this.data);
    const point: Point = { id: key, digest, release: name(this.host.release()), installation: hex(read(join(this.data, "id"))), binding: this.host.binding() };
    cpSync(this.data, join(dest, "trial"), { recursive: true, force: false, errorOnExist: true });
    requireState(this.host.stopped() && digest === await fingerprint(this.data) && digest === await fingerprint(join(dest, "trial")), "capture_changed");
    for (const relative of readdirSync(join(dest, "trial"), { recursive: true, encoding: "utf8" })) sync(join(dest, "trial", relative));
    sync(join(dest, "trial"));
    replace(dest, "manifest.json", JSON.stringify(point)); sync(this.store);
    await this.verify(key);
    return point;
  }
  async verify(key: string) {
    const path = this.path(key); privateDirectory(path);
    const point: Point = JSON.parse(read(join(path, "manifest.json")));
    requireState(point.id === key && point.digest === await fingerprint(join(path, "trial")), "corrupt_backup");
    const scratch = join(this.store, ".verify-" + id());
    try {
      cpSync(join(path, "trial"), scratch, { recursive: true });
      const stores = checkStores(scratch);
      return { point: key, stores };
    } finally {
      if (existsSync(scratch)) {
        const { rmSync } = await import("node:fs");
        rmSync(scratch, { recursive: true });
      }
    }
  }
  private async start() {
    this.host.fence(false);
    this.host.start();
    requireState(await this.host.healthy(), "service_unhealthy");
  }
  /** A normal backup restarts the same writer. Park keeps it fenced for an explicit restore and activation. */
  async maintain(action: "backup" | "park" | "update", next?: string) {
    const state = this.state();
    requireState(!state || state.phase === "active", "recover_first");
    requireState(await this.host.healthy(), "service_unhealthy");
    if (action === "update") requireState(next && name(next) !== this.host.release(), "invalid_release");
    // Journal the executable selector before taking the service offline. Recovery only switches
    // code. The placeholder never qualifies as a restorable image.
    const prior: Point = { id: "pending", release: this.host.release(), installation: hex(read(join(this.data, "id"))),
      digest: "", binding: this.host.binding() };
    this.record({ phase: "updating", point: prior });
    this.host.fence(true);
    let point: Point | undefined;
    try {
      this.host.stop();
      point = await this.capture();
      this.record({ phase: action === "park" ? "paused" : "updating", point });
      if (action === "park") return { point: point.id, paused: true };
      if (action === "update") this.host.select(next!);
      await this.start();
      this.record({ phase: "active", point });
      return { point: point.id, release: this.host.release(), healthy: true };
    } catch (error) {
      if (point) {
        this.host.stop();
        if (this.host.release() !== point.release) this.host.select(point.release);
      }
      await this.start();
      this.record({ phase: "active", point: point ?? prior });
      throw error;
    }
  }
  async recover() {
    const state = this.state();
    requireState(state?.phase === "updating", "no_interrupted_update");
    requireState(state.point.installation === hex(read(join(this.data, "id"))) && this.host.binding() === state.point.binding, "installation_changed");
    this.host.stop();
    if (this.host.release() !== state.point.release) this.host.select(state.point.release);
    await this.start();
    this.record({ phase: "active", point: state.point });
    return { recovered: true, healthy: true };
  }
  /** Restore only the current offline handoff. The parked source remains available for inspection. */
  async restore(key: string) {
    const state = this.state();
    requireState(state && ["paused", "restoring"].includes(state.phase) && state.point.id === name(key) && this.host.stopped(), "not_current_handoff");
    const point = state.point;
    requireState(this.host.binding() === point.binding && this.host.release() === point.release, "installation_changed");
    await this.verify(key);
    if (existsSync(this.data)) requireState(await fingerprint(this.data) === point.digest, "newer_state");
    const stage = join(this.store, ".restore-" + id());
    cpSync(join(this.path(key), "trial"), stage, { recursive: true });
    requireState(point.digest === await fingerprint(stage) && hex(read(join(stage, "id"))) === point.installation, "invalid_restore");
    const retired = state.retired ?? id();
    if (existsSync(this.data)) {
      requireState(await fingerprint(this.data) === point.digest && !existsSync(this.path(retired)), "newer_state");
      this.record({ phase: "restoring", point, retired });
      renameSync(this.data, this.path(retired)); sync(this.base);
    }
    requireState(this.host.stopped(), "service_running");
    renameSync(stage, this.data); sync(this.base);
    this.record({ phase: "paused", point });
    return { point: key, paused: true };
  }
  async activate(key: string) {
    const state = this.state();
    requireState(state?.phase === "paused" && state.point.id === key && this.host.stopped(), "not_current_handoff");
    const point = state.point;
    requireState(this.host.binding() === point.binding && this.host.release() === point.release &&
      point.digest === await fingerprint(this.data), "newer_state");
    this.record({ phase: "updating", point });
    await this.start(); this.record({ phase: "active", point });
    return { healthy: true };
  }
}
