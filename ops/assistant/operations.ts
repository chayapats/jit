import { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, cpSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
  const file = (item: string) => requireState(lstatSync(join(root, item), { throwIfNoEntry: false })?.isFile(), "incomplete_image");
  for (const item of ["id", "complete", "owner/owner.sqlite", "owner/owner.sqlite.lifecycle.sqlite", "runtime/composition.json"]) file(item);
  const manifest = JSON.parse(read(join(root, "runtime/composition.json")));
  const required = ["conversation", "policy", "bots", "routines", "skills", "files", "vm", "harness-budget", "work"];
  requireState(manifest.contract === "s15-composition/v1" && manifest.installationId === read(join(root, "id")) &&
    Array.isArray(manifest.stores) && new Set(manifest.stores).size === manifest.stores.length &&
    required.every(store => manifest.stores.includes(store + ".sqlite")), "incomplete_image");
  for (const store of manifest.stores) {
    requireState(typeof store === "string" && /^[a-z0-9-]+[.]sqlite$/.test(store), "incomplete_image");
    file(join("runtime", store));
  }
  let stores = 0;
  for (const dir of ["owner", "runtime"]) for (const file of readdirSync(join(root, dir))) {
    if (!file.endsWith(".sqlite") || file.endsWith(".runtime-lock.sqlite")) continue;
    const db = new Database(join(root, dir, file), { readonly: true });
    try {
      requireState(db.query("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1").get() &&
        JSON.stringify(db.query("PRAGMA quick_check").values()) === '[["ok"]]', "integrity_failed");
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
  stop(): void | Promise<void>; start(): void | Promise<void>; healthy(): Promise<boolean>;
  /** Block independent activation while the owner is moving state. */
  held(): boolean;
  fence(held: boolean): void;
  binding(): string;
}

/** Refuse a lost marker or missing managed installation before opening owner state or listeners. */
export function assertAssistantStartup(base: string) {
  requireState(!lstatSync(join(base, "recovery.hold"), { throwIfNoEntry: false }), "recovery_hold");
  const journal = join(base, "recovery/state.json");
  if (!existsSync(journal)) return;
  const state: RecordState = JSON.parse(read(journal));
  requireState(state.phase === "active" || state.phase === "updating", "recovery_hold");
  requireState(state.point.installation === hex(read(join(base, "trial/id"))), "installation_changed");
}

/** Pin this installation to its original Linux machine and canonical BASE, including in future cold points. */
export function bindAssistantWriter(base: string, machine: string) {
  const root = join(base, "trial"), path = join(root, "writer");
  privateDirectory(root);
  requireState(/^[a-f0-9]{32}$/.test(machine), "invalid_machine_id");
  const binding = hex(JSON.stringify([machine, base, read(join(root, "id"))]));
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    writeFileSync(path, binding, { mode: 0o600, flag: "wx" });
    sync(path); sync(root);
  }
  requireState(lstatSync(path).isFile() && read(path) === binding, "installation_changed");
}

/** Protected comparison only. This digest cannot sign in, supply a receipt or extend an expiry. */
export function workspaceIdentity(owner: string) {
  privateDirectory(owner);
  const file = "workspace-binding", path = join(owner, file);
  return {
    matches(binding: string) { return existsSync(path) && read(path) === binding; },
    remember(binding: string) {
      requireState(/^[a-f0-9]{64}$/.test(binding), "invalid_binding");
      if (!this.matches(binding)) replace(owner, file, binding);
    },
  };
}

function syncTree(root: string) {
  for (const relative of readdirSync(root, { recursive: true, encoding: "utf8" })) sync(join(root, relative));
  sync(root);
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
    syncTree(join(dest, "trial"));
    replace(dest, "manifest.json", JSON.stringify(point)); sync(this.store);
    await this.verify(key);
    return point;
  }
  async verify(key: string) {
    const path = this.path(key); privateDirectory(path);
    const point: Point = JSON.parse(read(join(path, "manifest.json")));
    const current = this.state()?.point;
    if (current?.id === key) {
      requireState(point.binding === current.binding && point.release === current.release &&
        point.digest === current.digest && point.installation === current.installation, "corrupt_backup");
    }
    requireState(point.id === key && point.installation === hex(read(join(path, "trial/id"))) && point.digest === await fingerprint(join(path, "trial")), "corrupt_backup");
    const scratch = join(this.store, ".verify-" + id());
    try {
      cpSync(join(path, "trial"), scratch, { recursive: true });
      const stores = checkStores(scratch);
      return { point: key, stores };
    } finally {
      if (existsSync(scratch)) {
        rmSync(scratch, { recursive: true });
      }
    }
  }
  private async start() {
    this.host.fence(false);
    await this.host.start();
    requireState(await this.host.healthy(), "service_unhealthy");
  }
  /** A normal backup restarts the same writer. Park keeps it fenced for an explicit restore and activation. */
  async maintain(action: "backup" | "park" | "update", next?: string, afterBackup?: () => undefined) {
    const state = this.state();
    requireState(!this.host.held() && (!state || state.phase === "active"), "recover_first");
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
      await this.host.stop();
      point = await this.capture();
      this.record({ phase: action === "park" ? "paused" : "updating", point });
      if (action === "park") return { point: point.id, paused: true };
      if (action === "update") {
        // Optional protected accounting maintenance runs only on the forward path.
        afterBackup?.();
        this.host.select(next!);
      }
      await this.start();
      this.record({ phase: "active", point });
      return { point: point.id, release: this.host.release(), healthy: true };
    } catch (error) {
      if (point) {
        await this.host.stop();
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
    await this.host.stop();
    if (this.host.release() !== state.point.release) this.host.select(state.point.release);
    await this.start();
    this.record({ phase: "active", point: state.point });
    return { recovered: true, healthy: true };
  }
  private parked(point: Point) {
    requireState(this.host.held() && this.host.stopped(), "not_current_handoff");
    requireState(this.host.binding() === point.binding && this.host.release() === point.release, "installation_changed");
  }
  /** Restore only the current offline handoff. Neither a missing tree nor an old point proves retirement. */
  async restore(key: string) {
    const state = this.state();
    requireState(state && ["paused", "restoring"].includes(state.phase) && state.point.id === name(key), "not_current_handoff");
    const point = state.point;
    this.parked(point);
    await this.verify(key);
    requireState(state.phase === "paused" ? !state.retired : !!state.retired, "missing_current_state");
    const retired = state.retired ?? id(), original = this.path(retired);
    const moved = state.phase === "restoring" && existsSync(original);
    const current = moved ? original : this.data;
    requireState(existsSync(current), "missing_current_state");
    requireState(await fingerprint(current) === point.digest, "newer_state");
    if (moved && existsSync(this.data)) {
      // The replacement was published before the last journal write.
      requireState(await fingerprint(this.data) === point.digest, "newer_state");
    } else {
      const stage = join(this.store, ".restore-" + id());
      try {
        cpSync(join(this.path(key), "trial"), stage, { recursive: true });
        requireState(point.digest === await fingerprint(stage) && hex(read(join(stage, "id"))) === point.installation, "invalid_restore");
        syncTree(stage);
        requireState(await fingerprint(current) === point.digest, "newer_state");
        this.parked(point);
        if (!moved) {
          requireState(!existsSync(original), "newer_state");
          this.record({ phase: "restoring", point, retired });
          renameSync(this.data, original); sync(this.store); sync(this.base);
        }
        requireState(!lstatSync(this.data, { throwIfNoEntry: false }), "newer_state");
        renameSync(stage, this.data); sync(this.base); sync(this.store);
      } finally {
        if (existsSync(stage)) rmSync(stage, { recursive: true });
      }
    }
    this.parked(point);
    this.record({ phase: "paused", point });
    return { point: key, paused: true };
  }
  async activate(key: string) {
    const state = this.state();
    requireState(state?.phase === "paused" && state.point.id === key, "not_current_handoff");
    const point = state.point;
    this.parked(point);
    requireState(point.digest === await fingerprint(this.data), "newer_state");
    this.parked(point);
    this.record({ phase: "updating", point });
    await this.start(); this.record({ phase: "active", point });
    return { healthy: true };
  }
}
