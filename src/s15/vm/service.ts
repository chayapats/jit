import { coreToolDefinitions } from "schway/host";
import { containsCredential } from "../../security/credentials";
import { AppError } from "../../errors";
import { createVmBackend } from "./backend";
import { VmStore, type VmRegistration } from "./store";
import { VmSshTransport } from "./transport";
import { probeVmDirectEgress } from "./network";
import { defaultVmLimits, type VmEvidence, type VmLimits, type VmManagement, type VmPolicyOperation, type VmPolicyPort, type VmSession, type VmTransfer, type WorkingVmPort } from "./types";
import { vmBytes, vmCanonical, vmFail, vmHash, vmId, vmLimits, vmPath, vmInteger, vmRecord } from "./validation";
import { fetchVmArtifact, type VmArtifactRequest } from "./acquisition";
import type { VmProxyLease } from "./proxy";
import { vmHasBinding, vmIdentityMatches, vmManagementMatches } from "./binding";
import { vmPortableTransfer } from './portable-transfer';
import { vmBackendDescriptor } from './descriptor';

/** Protected composition dependencies; the service is opt-in and never replaces the S14 computer/runtime. */
export interface WorkingVmOptions {
  store: VmStore; policy: VmPolicyPort; managers: ReadonlyMap<string, VmManagement>;
  limits?: VmLimits; now?: () => number; monotonic?: () => number; requireOwner?: (actor: object) => void;
  transport?: (registration: VmRegistration) => VmSshTransport;
  proxyLease?: (sessionId: string, expiresAt: number, authorize?: (host: string) => void) => VmProxyLease;
  /** DATA15 registry destination checks run outside the guest, before DNS and during live tunnels. */
  disclosure?: Pick<import('../disclosure').DisclosureService, 'registryLease' | 'vmInput' | 'vmOutput'>;
  artifactFetch?: typeof fetchVmArtifact;
  snapshotRetention?: number;
  /** Independent imported ancestry remains current for the entire computer, including later sessions/restores. */
  workingStateCurrent?: (vmId: string, actor: object) => void;
  expiryTimer?: (milliseconds: number, expire: () => void) => () => void;
  /**
   * TEAM16-01 idle release (explicit S16 computers only). A hypervisor-managed VM with no open session for
   * `stopAfterMs` is stopped by protected host lifecycle (`sleepIdle`) and keeps its disk; the next placed
   * work starts it again under a new generation after the same identity/egress re-verification as an owner
   * start. Absent, VMs are never stopped or started without the owner (S15 behavior).
   */
  idle?: { stopAfterMs: number };
  /**
   * DESK16-01 exclusive owner screen control (explicit S16 desktop computers only). Every work operation holds
   * a ticket from admission until it settled; `current()` refuses (`takeover_active`) once the owner asked for
   * control, so no work operation is admitted, dispatched or published under the owner's generation. Idle
   * release skips a computer the owner holds. Absent, nothing changes.
   */
  screen?: { agentInput(vmId: string): { current(): void; end(): void }; idleBlocked(vmId: string): boolean };
}
/** Registry reason of a VM that Jit stopped for idleness; only such a VM is started again on demand. */
export const vmIdleReason = "vm_idle";
/** Safe file name for a staged input: no separators, controls or leading dot; bounded and never empty. */
export function vmStagedName(name: string): string {
  const cleaned = (typeof name === "string" ? name : "").normalize("NFC").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+/, "").slice(0, 96);
  return cleaned && cleaned !== "_" ? cleaned : "file";
}
interface LiveSession { id: string; vmId: string; workId: string; attemptId: string; generation: number; mode: "work" | "system";
  sourceGuard: () => void;
  unit: string; root: string; temporary: string; deadline: number; calls: number; cancelled: boolean; closed: boolean;
  controller: AbortController; cleanupController: AbortController; tail: Promise<void>; pending: number; closing: Promise<void> | null; cancelExpiry: () => void; proxy: VmProxyLease | null; removeSignal: () => void; acquisitions: Map<string, VmPolicyOperation> }
const uuid = () => crypto.randomUUID().replaceAll("-", "");
/** Shared working VM with exact-unit cooperative cleanup and protected hypervisor recovery. No automatic command replay. */
export class WorkingVmService implements WorkingVmPort {
  readonly #limits: VmLimits;
  readonly #now: () => number;
  readonly #clock: () => number;
  readonly #checked = new Map<string, number>();
  readonly #live = new WeakMap<VmSession, LiveSession>();
  readonly #sessions = new Map<string, LiveSession>();
  readonly #health = new Map<string, Promise<void>>();
  readonly #managementBusy = new Set<string>();
  #reattaching: Promise<void> | null = null;
  readonly #waking = new Map<string, Promise<void>>();
  readonly #sleeping = new Map<string, Promise<void>>();
  constructor(readonly options: WorkingVmOptions) {
    this.#limits = vmLimits(options.limits ?? { ...defaultVmLimits }); this.#now = options.now ?? Date.now; this.#clock = options.monotonic ?? (() => performance.now());
    vmInteger(options.snapshotRetention ?? 3, 8);
    if (options.idle) vmInteger(options.idle.stopAfterMs, 7 * 86_400_000, 60_000);
    options.store.db.exec("CREATE TABLE IF NOT EXISTS vm_activity (vm_id TEXT PRIMARY KEY, at INTEGER NOT NULL)");
    // Existing process-local contexts are not reconstructed. Claims survive, mutation authority does not.
    options.store.transaction(() => {
      const orphans = options.store.db.query<{ vm_id: string }, []>("SELECT DISTINCT vm_id FROM vm_sessions WHERE state<>'closed'").all();
      for (const { vm_id } of orphans) this.uncertain(vm_id, "vm_reconciliation_required");
    });
  }
  private transport(row: VmRegistration): VmSshTransport { return this.options.transport?.(row) ?? new VmSshTransport(row.endpoint); }
  private uncertain(vmId: string, reason: string, generation?: number): void {
    const row = this.options.store.registration(vmId); if (generation !== undefined && row.generation !== generation) return;
    row.state = "uncertain"; row.reason = reason; this.options.store.save(row);
    for (const s of this.#sessions.values()) if (s.vmId === vmId) { s.cancelled = true; s.controller.abort(); s.proxy?.close(); }
  }
  private current(actor: object, s: LiveSession): void {
    if (s.cancelled || s.closed || this.#clock() >= s.deadline) throw new DOMException("Aborted", "AbortError");
    const row = this.options.store.registration(s.vmId);
    if (row.generation !== s.generation || row.state !== "ready" || !row.networkIsolated) vmFail(row.reason ?? "vm_fenced", 403);
    this.options.policy.assertCurrent(actor, { vmId: s.vmId, workId: s.workId, attemptId: s.attemptId, mode: s.mode });
    s.sourceGuard(); this.options.workingStateCurrent?.(s.vmId, actor);
  }
  private async health(row: VmRegistration, force = false): Promise<void> {
    if (!force && this.#checked.has(row.id) && this.#clock() - this.#checked.get(row.id)! < this.#limits.networkProbeMs) return;
    const running = this.#health.get(row.id); if (running) return running;
    const promise = (async () => {
      try {
        const manager = row.managerId ? this.options.managers.get(row.managerId) : null;
        const machine = manager ? await manager.inspect() : null;
        if (!machine || machine.state !== "running" || !vmManagementMatches(row, machine) || machine.boot !== row.boot || !await vmIdentityMatches(this.transport(row), machine, row.endpoint)) vmFail("vm_identity_unproven");
        if (machine.network === "unproven" || !await probeVmDirectEgress(this.transport(row))) vmFail("vm_network_unproven");
        const current = this.options.store.registration(row.id);
        if (current.generation !== row.generation || current.state !== "ready") vmFail("vm_fenced");
        current.networkCheckedAt = this.#now();
        if (manager?.backend) current.backend = { profile: manager.backend, cpuCount: machine.cpuCount, memoryBytes: machine.memoryBytes, diskBytes: machine.diskBytes };
        this.options.store.save(current); this.#checked.set(row.id, this.#clock());
      } catch (error) { this.uncertain(row.id, error instanceof AppError ? error.code : "vm_network_unproven", row.generation); throw error; }
    })().finally(() => { if (this.#health.get(row.id) === promise) this.#health.delete(row.id); });
    this.#health.set(row.id, promise); return promise;
  }
  /** Acquires a bounded shared work slot or an exclusive snapshot-backed system-administration slot. */
  async openAttempt(actor: object, input: Parameters<WorkingVmPort["openAttempt"]>[1]): Promise<VmSession> {
    for (const v of [input.vmId, input.workId, input.attemptId]) vmId(v);
    const access = input.access ?? "execute"; if (access !== "inspect" && access !== "execute" || access === "inspect" && input.mode === "system") vmFail("vm_invalid_setup");
    const mode = input.mode ?? "work"; if (mode !== "work" && mode !== "system") vmFail("vm_invalid_setup");
    if (input.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (this.options.idle) {
      // Join an idle stop or start already in progress before checking readiness; waiting starts nothing.
      await this.#sleeping.get(input.vmId)?.catch(() => {});
      await this.#waking.get(input.vmId)?.catch(() => {});
    }
    this.options.policy.assertCurrent(actor, { ...input, mode });
    input.guard?.(); this.options.workingStateCurrent?.(input.vmId, actor);
    if (this.options.idle) {
      const before = this.options.store.registration(input.vmId);
      if (before.state === "stopped" && before.reason === vmIdleReason) { await this.wake(before); this.options.policy.assertCurrent(actor, { ...input, mode }); }
    }
    const id = uuid(), unit = `jit-${id}.slice`, row = this.options.store.registration(input.vmId);
    if (this.#managementBusy.has(row.id)) vmFail("vm_capacity");
    if (!vmHasBinding(row)) vmFail("vm_identity_unproven");
    if (row.state !== "ready" || !row.networkIsolated) vmFail(row.reason ?? "vm_network_unproven");
    const manager = row.managerId ? this.options.managers.get(row.managerId) : null;
    if (mode === "system" && !manager) vmFail("vm_recovery_unavailable", 423);
    this.options.store.transaction(() => {
      this.options.policy.assertCurrent(actor, { ...input, mode });
      const r = this.options.store.registration(row.id);
      if (r.state !== "ready" || r.generation !== row.generation) vmFail("vm_fenced");
      const active = this.options.store.db.query<{ mode: string }, [string]>("SELECT mode FROM vm_sessions WHERE vm_id=? AND state<>'closed'").all(row.id);
      if (active.length >= Math.min(r.maxSessions, this.#limits.maxSessions) || active.some(s => s.mode === "system") || mode === "system" && active.length) vmFail("vm_capacity");
      this.options.store.db.query("INSERT INTO vm_sessions VALUES (?,?,?,?,?,?,?,?)").run(id, row.id, input.workId, input.attemptId, mode, "opening", unit, row.generation);
      this.touch(row.id);
    });
    let s: LiveSession | undefined; let managementStarted = false;
    try {
      if (mode === "system") {
        this.#managementBusy.add(row.id);
        try {
        await this.health(row, true);
        const snapshot = `jit-${uuid()}`, payload = vmCanonical({ kind: "snapshot", snapshot, vmId: row.id, generation: row.generation });
        const claim = await this.options.policy.claim(actor, { vmId: row.id, generation: row.generation, sessionId: id, workId: input.workId,
          attemptId: input.attemptId, operationId: uuid(), kind: "system_admin", payloadHash: vmHash(payload), payload, timeoutMs: 360000, outputBytes: 0 });
        try { await claim.dispatch(() => { if (input.signal?.aborted) throw new DOMException("Aborted", "AbortError"); managementStarted = true; return manager!.snapshot(snapshot); }); }
        finally { claim.release?.(); }
        const machine = await manager!.inspect();
        this.options.store.transaction(() => {
          const current = this.options.store.registration(row.id); current.generation++; current.boot = machine.boot; this.options.store.save(current);
          this.options.store.db.query("INSERT INTO vm_snapshots VALUES (?,?,?)").run(snapshot, row.id, current.generation);
          this.options.store.db.query("UPDATE vm_sessions SET generation=? WHERE id=?").run(current.generation, id);
          row.generation = current.generation; row.boot = current.boot;
        });
        await this.rotateSnapshots(actor, row, manager!, { sessionId: id, workId: input.workId, attemptId: input.attemptId, ...(input.signal ? { signal: input.signal } : {}) });
        } finally { this.#managementBusy.delete(row.id); }
      }
      await this.health(row, true);
      const root = `/var/lib/jit-work/${input.workId}/${input.attemptId}`, temporary = `${root}/.tmp-${id}`;
      s = { id, vmId: row.id, workId: input.workId, attemptId: input.attemptId, generation: row.generation, mode, unit, root, temporary, sourceGuard: input.guard ?? (() => {}),
        deadline: this.#clock() + this.#limits.sessionMs, calls: 0, cancelled: false, closed: false, controller: new AbortController(), cleanupController: new AbortController(), tail: Promise.resolve(),
        pending: 0, closing: null, cancelExpiry: () => {}, removeSignal: () => {}, acquisitions: new Map(), proxy: this.options.proxyLease?.(id, Date.now() + this.#limits.sessionMs, this.options.disclosure ? host => this.options.disclosure!.registryLease(actor, host, row.id) : undefined) ?? null };
      this.#sessions.set(id, s);
      const state = s;
      const abort = () => { void this.closeState(state).catch(() => {}); };
      input.signal?.addEventListener("abort", abort, { once: true });
      state.removeSignal = () => input.signal?.removeEventListener("abort", abort);
      const guard = () => { if (input.signal?.aborted) { state.cancelled = true; throw new DOMException("Aborted", "AbortError"); } this.current(actor, state); };
      guard();
      const call = (operation: Record<string, unknown>, kind: "read" | "write" | "shell", signal?: AbortSignal) => this.call(actor, state, operation, kind, signal);
      // Fixed, work-root-only infrastructure setup is separately claimed; it cannot dispatch a domain edit/shell.
      await call({ op: "init" }, "read");
      const backend = createVmBackend({ call, protocolError: () => this.uncertain(state.vmId, "vm_protocol_invalid", state.generation) }, root, temporary, this.#limits, {}, access);
      const transfer: VmTransfer | undefined = access === "execute" ? Object.freeze({
        put: async (file: { id: string; name: string; bytes: Uint8Array }) => {
          guard(); vmId(file.id);
          if (!(file.bytes instanceof Uint8Array) || file.bytes.length > this.#limits.fileBytes) vmFail("vm_output_limit");
          const path = vmPath(`${root}/inputs/${file.id}/${vmStagedName(file.name)}`, [root]);
          await call({ op: "write", path, data: Buffer.from(file.bytes).toString("base64"), createParents: true }, "write"); guard();
          return path;
        },
        take: async (input: string) => {
          // A relative path names a file under the work root; either way it must stay inside it.
          const path = typeof input === "string" && !input.startsWith("/") ? `${root}/${input}` : input;
          guard(); vmPath(path, [root]); if (path === root) vmFail("vm_path_denied", 403);
          const response = await call({ op: "read", path }, "read");
          let bytes: Uint8Array;
          try { vmRecord(response, ["data"]); bytes = vmBytes(response.data, this.#limits.fileBytes); } catch { this.uncertain(state.vmId, "vm_protocol_invalid", state.generation); vmFail("vm_protocol_invalid"); }
          guard(); return bytes;
        },
      }) : undefined;
      const descriptor = vmBackendDescriptor(this.options.store.registration(state.vmId), this.#limits);
      const session: VmSession = Object.freeze({ id, backend, ...(transfer ? { transfer } : {}), portable: vmPortableTransfer(root, call, guard, access),
        definitions: Object.freeze(coreToolDefinitions(backend).filter(definition => access === "execute" || ["read", "grep", "find", "ls"].includes(definition.name)).map(definition => ({ ...definition, execute: async (value: unknown, context: Parameters<typeof definition.execute>[1]) => {
          guard(); const result = await definition.execute(value, context); guard(); return result;
        }, ...(descriptor ? { description: definition.description + '\nSelected computer capability facts (not authority): ' + vmCanonical(descriptor) } : {}) }))),
        evidence: () => Object.freeze(this.options.store.evidence(id).map(e => Object.freeze(e))),
        cancel: () => this.closeState(state), close: () => this.closeState(state) });
      this.#live.set(session, state);
      state.cancelExpiry = (this.options.expiryTimer ?? ((ms, expire) => { const timer = setTimeout(expire, ms); return () => clearTimeout(timer); }))(this.#limits.sessionMs, () => { void this.closeState(state).catch(() => {}); });
      if (input.signal?.aborted) { await session.cancel(); throw new DOMException("Aborted", "AbortError"); }
      this.options.store.db.query("UPDATE vm_sessions SET state='active' WHERE id=?").run(id);
      return session;
    } catch (error) {
      if (s) await this.closeState(s).catch(() => {});
      else if (this.options.store.registration(row.id).generation === row.generation) {
        if (managementStarted) { this.uncertain(row.id, "vm_reconciliation_required", row.generation); this.options.store.db.query("UPDATE vm_sessions SET state='unknown' WHERE id=? AND generation=?").run(id, row.generation); }
        else this.options.store.db.query("UPDATE vm_sessions SET state='closed' WHERE id=? AND generation=?").run(id, row.generation);
      }
      throw error;
    }
  }
  private async enqueue<T>(actor: object, s: LiveSession, signal: AbortSignal | undefined, perform: () => Promise<T>): Promise<T> {
    this.current(actor, s); if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (++s.calls > this.#limits.calls || s.pending >= 32) vmFail("vm_limit_exhausted");
    s.pending++;
    const previous = s.tail, gate = Promise.withResolvers<void>(); s.tail = previous.then(() => gate.promise);
    await previous;
    const abort = () => { void this.closeState(s).catch(() => {}); };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      this.current(actor, s); if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      return await perform();
    } finally { signal?.removeEventListener("abort", abort); s.pending--; gate.resolve(); }
  }
  private async call(actor: object, s: LiveSession, operation: Record<string, unknown>, kind: "read" | "write" | "shell", signal?: AbortSignal): Promise<Record<string, unknown>> {
    return this.enqueue(actor, s, signal, async () => {
      const ticket = this.options.screen?.agentInput(s.vmId);
      try {
      const current = () => { this.current(actor, s); ticket?.current();
        if (kind === 'write' && typeof operation.op === 'string' && operation.op.startsWith('portable_')) this.options.store.assertPortableImport(operation.importId as string, s, operation.treeSha256);
      };
      await this.health(this.options.store.registration(s.vmId)); current();
      const id = uuid(), request: Record<string, unknown> = { v: 1, id, root: s.root, tmp: s.temporary, cap: kind === "shell" ? this.#limits.outputBytes : this.#limits.fileBytes, ...structuredClone(operation) };
      const payload = vmCanonical(request), operationId = id, payloadHash = vmHash(payload);
      if (containsCredential(payload)) vmFail("vm_credentials_denied", 403);
      const action: VmPolicyOperation = { vmId: s.vmId, generation: s.generation, sessionId: s.id, workId: s.workId, attemptId: s.attemptId,
        operationId, kind: operation.op === "init" ? "setup" : s.mode === "system" && kind === "shell" ? "system_admin" : kind, payload, payloadHash,
        timeoutMs: Math.max(1, Math.floor(Math.min(typeof operation.timeoutMs === "number" ? operation.timeoutMs + 5000 : this.#limits.commandMs, s.deadline - this.#clock()))), outputBytes: this.#limits.outputBytes };
      const claim = await this.options.policy.claim(actor, Object.freeze(action));
      try {
      const beforeStart = () => { current(); claim.guard?.(); };
      const evidence: VmEvidence = { id, vmId: s.vmId, sessionId: s.id, operationId, payloadHash, outcome: "not_dispatched", responseHash: null,
        outputBytes: null, transport: "pending", execution: "unsettled", published: false };
      this.options.store.saveEvidence(evidence);
      try {
        current();
        this.options.disclosure?.vmInput(actor, s.vmId);
        const transportRequest = request.op === "spawn" ? { ...request, env: { ...(request.env as Record<string, string>), ...s.proxy?.environment } } : request;
        const response = await claim.dispatch(() => {
          current(); evidence.outcome = "unknown"; this.options.store.saveEvidence(evidence);
          const transport = this.transport(this.options.store.registration(s.vmId)), began = this.#clock();
          const invoke = async () => {
            if (operation.op === "init") await transport.openScope(s.unit, Math.max(1, s.deadline - this.#clock()), () => current(), s.controller.signal);
            current();
            return transport.invoke(transportRequest, { unit: s.unit, timeoutMs: Math.max(1, Math.floor(action.timeoutMs - (this.#clock() - began))),
            maxBytes: Math.max(this.#limits.fileBytes, this.#limits.outputBytes) * 3 + 65536, signal: s.controller.signal, beforeStart });
          };
          return invoke();
        });
        evidence.transport = "closed"; evidence.outcome = "guest_reported"; const bytes = vmCanonical(response);
        evidence.responseHash = vmHash(bytes); evidence.outputBytes = Buffer.byteLength(bytes); this.options.store.saveEvidence(evidence); claim.observe({ ...evidence });
        current();
        return claim.publish(() => { current(); this.options.disclosure?.vmOutput(actor, s.vmId); evidence.published = true; this.options.store.saveEvidence(evidence); return response; });
      } catch (error) {
        evidence.transport = "closed"; this.options.store.saveEvidence(evidence); claim.observe({ ...evidence });
        if (error instanceof AppError && ["vm_protocol_invalid", "vm_connection_failed", "vm_transport_timeout", "vm_output_limit"].includes(error.code)) this.uncertain(s.vmId, error.code, s.generation);
        throw error;
      }
      } finally { claim.release?.(); }
      } finally { ticket?.end(); }
    });
  }
  private releaseHeld(s: LiveSession): void {
    s.acquisitions.clear();
    this.options.policy.releaseSession?.({ vmId: s.vmId, workId: s.workId, attemptId: s.attemptId, sessionId: s.id, generation: s.generation });
  }
  private retireLive(s: LiveSession): void {
    s.cancelled = true; s.closed = true; s.controller.abort(); s.cleanupController.abort(); s.proxy?.close(); s.removeSignal(); s.cancelExpiry();
    this.releaseHeld(s);
    this.#sessions.delete(s.id);
  }
  private async retireExact(row: VmRegistration, manager: VmManagement, snapshotId: string): Promise<void> {
    if (!this.options.store.db.query("SELECT id FROM vm_snapshots WHERE id=? AND vm_id=?").get(snapshotId, row.id)) vmFail("vm_snapshot_unknown");
    const pinned = this.options.store.db.query("SELECT s.id FROM vm_sessions s JOIN vm_snapshots p ON p.vm_id=s.vm_id AND p.generation=s.generation WHERE p.id=? AND s.mode='system' AND s.state<>'closed' LIMIT 1").get(snapshotId);
    if (pinned) vmFail("vm_snapshot_in_use", 423);
    if (this.options.store.registration(row.id).generation !== row.generation) vmFail("vm_fenced");
    await manager.retireSnapshot(snapshotId);
    if (this.options.store.registration(row.id).generation !== row.generation) vmFail("vm_fenced");
    this.options.store.db.query("DELETE FROM vm_snapshots WHERE id=? AND vm_id=?").run(snapshotId, row.id);
  }
  private async rotateSnapshots(actor: object, row: VmRegistration, manager: VmManagement, scope: { sessionId: string; workId: string; attemptId: string; signal?: AbortSignal }): Promise<void> {
    const old = this.options.store.db.query<{ id: string }, [string, number]>("SELECT id FROM vm_snapshots WHERE vm_id=? ORDER BY rowid DESC LIMIT 32 OFFSET ?").all(row.id, this.options.snapshotRetention ?? 3);
    for (const snapshot of old) {
      const payload = vmCanonical({ kind: "retire_snapshot", snapshot: snapshot.id, vmId: row.id, generation: row.generation });
      const claim = await this.options.policy.claim(actor, { ...scope, vmId: row.id, generation: row.generation, operationId: uuid(), kind: "system_admin", payload, payloadHash: vmHash(payload), timeoutMs: 120000, outputBytes: 0 });
      try { await claim.dispatch(() => {
        if (scope.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        this.options.policy.assertCurrent(actor, { ...scope, vmId: row.id, mode: "system" });
        return this.retireExact(row, manager, snapshot.id);
      }); } finally { claim.release?.(); }
    }
  }
  private async checkManager(row: VmRegistration, manager: VmManagement): Promise<void> {
    const machine = await manager.inspect();
    if (!vmManagementMatches(row, machine)) vmFail("vm_identity_unproven");
  }
  /** Owner-only exact retirement; an active system session's snapshot is never eligible. */
  async retireSnapshot(actor: object, input: { vmId: string; snapshotId: string }): Promise<void> {
    if (!this.options.requireOwner) vmFail("vm_owner_required", 403);
    this.options.requireOwner(actor); vmId(input.vmId); const row = this.options.store.registration(input.vmId);
    const manager = row.managerId ? this.options.managers.get(row.managerId) : null;
    if (!manager || !vmHasBinding(row)) vmFail("vm_recovery_unavailable", 423);
    if (this.#managementBusy.has(row.id)) vmFail("vm_capacity"); this.#managementBusy.add(row.id);
    try { await this.checkManager(row, manager); this.options.requireOwner(actor); await this.retireExact(row, manager, input.snapshotId); }
    finally { this.#managementBusy.delete(row.id); }
  }
  /** Owner-only read of this VM's retained protected recovery snapshots, newest first. It performs no hypervisor I/O. */
  snapshots(actor: object, vm: string): { id: string; generation: number }[] {
    if (!this.options.requireOwner) vmFail("vm_owner_required", 403);
    this.options.requireOwner(actor); vmId(vm); this.options.store.registration(vm);
    return this.options.store.db.query<{ id: string; generation: number }, [string]>("SELECT id, generation FROM vm_snapshots WHERE vm_id=? ORDER BY rowid DESC LIMIT 32").all(vm);
  }
  private closeState(s: LiveSession): Promise<void> {
    if (s.closed || this.options.store.registration(s.vmId).generation !== s.generation) { this.retireLive(s); return Promise.resolve(); }
    if (s.closing) return s.closing;
    s.cancelled = true; s.controller.abort(); s.proxy?.close(); s.removeSignal(); s.cancelExpiry();
    this.releaseHeld(s);
    this.options.store.db.query("UPDATE vm_sessions SET state='stopping' WHERE id=? AND generation=? AND state<>'closed'").run(s.id, s.generation);
    s.closing = (async () => {
      // Client/channel closure is separate from guest scope cessation. Never stop a sibling unit here.
      await s.tail;
      this.releaseHeld(s);
      if (s.closed || this.options.store.registration(s.vmId).generation !== s.generation) return;
      const row = this.options.store.registration(s.vmId);
      const empty = await this.transport(row).closeScope(s.unit, () => {
        if (s.closed || this.options.store.registration(s.vmId).generation !== s.generation) throw new DOMException("Aborted", "AbortError");
      }, s.cleanupController.signal);
      if (s.closed || this.options.store.registration(s.vmId).generation !== s.generation) return;
      if (!empty || this.options.store.registration(s.vmId).state === "uncertain") { this.uncertain(s.vmId, "vm_stop_unconfirmed", s.generation); this.options.store.db.query("UPDATE vm_sessions SET state='unknown' WHERE id=? AND generation=?").run(s.id, s.generation); vmFail("vm_stop_unconfirmed"); }
      this.options.store.transaction(() => {
        for (const evidence of this.options.store.evidence(s.id)) { evidence.execution = "guest_scope_empty"; this.options.store.saveEvidence(evidence); }
        this.options.store.db.query("UPDATE vm_sessions SET state='closed' WHERE id=?").run(s.id);
        this.touch(s.vmId);
      });
      this.retireLive(s);
    })();
    return s.closing;
  }
  private touch(vm: string): void { this.options.store.db.query("INSERT INTO vm_activity VALUES (?,?) ON CONFLICT(vm_id) DO UPDATE SET at=excluded.at").run(vm, this.#now()); }
  /** Last protected session open/close of `vm` (null before the first session); guest activity is not observed. */
  lastActivity(vm: string): number | null { vmId(vm); return this.options.store.db.query<{ at: number }, [string]>("SELECT at FROM vm_activity WHERE vm_id=?").get(vm)?.at ?? null; }
  /** Configured idle release, or null when this composition never stops VMs by itself. */
  get idleStopAfterMs(): number | null { return this.options.idle?.stopAfterMs ?? null; }
  /**
   * Protected idle sweep (TEAM16-01). Stops every ready, hypervisor-managed VM whose manager can start it
   * again, which has no open/stopping/unknown session and whose last session ended `stopAfterMs` ago. A VM
   * with no recorded activity starts its idle clock now. Returns the VMs actually stopped. Failures fence
   * the VM as uncertain; nothing is retried in a loop.
   */
  async sleepIdle(): Promise<string[]> {
    const idle = this.options.idle; if (!idle) return [];
    const stopped: string[] = [];
    for (const { id } of this.options.store.db.query<{ id: string }, []>("SELECT id FROM vm_registry ORDER BY id").all()) {
      const row = this.options.store.registration(id), manager = row.managerId ? this.options.managers.get(row.managerId) : null;
      if (row.state !== "ready" || !manager?.start || !vmHasBinding(row) || this.#managementBusy.has(id)) continue;
      if (this.options.store.db.query("SELECT 1 FROM vm_sessions WHERE vm_id=? AND state<>'closed' LIMIT 1").get(id)) continue;
      if (this.options.screen?.idleBlocked(id)) continue;
      const last = this.lastActivity(id);
      if (last === null) { this.touch(id); continue; }
      if (this.#now() - last < idle.stopAfterMs) continue;
      try { await this.sleep(row, manager); stopped.push(id); } catch { /* sleep() fenced the VM. */ }
    }
    return stopped;
  }
  /** Wake an idle computer for viewing, sharing the verified start used by work placement. */
  async wakeNow(actor: object, vm: string): Promise<void> {
    if (!this.options.requireOwner) vmFail("vm_owner_required", 403);
    this.options.requireOwner(actor);
    vmId(vm);
    const row = this.options.store.registration(vm);
    if (row.state === "ready") return;
    if (!this.options.idle || row.state !== "stopped" || row.reason !== vmIdleReason) vmFail("vm_fenced");
    await this.wake(row);
  }
  /** Owner request to release one idle VM now; refuses while any session is open. */
  async sleepNow(actor: object, vm: string): Promise<void> {
    if (!this.options.requireOwner) vmFail("vm_owner_required", 403);
    this.options.requireOwner(actor); vmId(vm); const row = this.options.store.registration(vm), manager = row.managerId ? this.options.managers.get(row.managerId) : null;
    if (!this.options.idle || !manager?.start || !vmHasBinding(row)) vmFail("vm_management_unavailable");
    if (row.state !== "ready") vmFail(row.reason ?? "vm_fenced");
    if (this.#managementBusy.has(vm)) vmFail("vm_capacity");
    await this.sleep(row, manager);
  }
  private sleep(row: VmRegistration, manager: VmManagement): Promise<void> {
    const running = this.#sleeping.get(row.id); if (running) return running;
    const promise = (async () => {
      this.#managementBusy.add(row.id);
      try {
        this.options.store.transaction(() => {
          const current = this.options.store.registration(row.id);
          if (current.state !== "ready" || current.generation !== row.generation || this.options.store.db.query("SELECT 1 FROM vm_sessions WHERE vm_id=? AND state<>'closed' LIMIT 1").get(row.id)) vmFail("vm_capacity");
          // A new generation fences any handle that could still refer to the running machine.
          current.generation++; current.state = "uncertain"; current.reason = "vm_idle_stopping"; this.options.store.save(current);
          row.generation = current.generation;
        });
        this.#checked.delete(row.id); this.#health.delete(row.id);
        try {
          await this.checkManager(row, manager);
          await manager.stop();
          if ((await manager.inspect()).state !== "stopped") vmFail("vm_stop_unconfirmed");
        } catch (error) { this.uncertain(row.id, "vm_stop_unconfirmed", row.generation); throw error; }
        this.options.store.transaction(() => {
          const current = this.options.store.registration(row.id); if (current.generation !== row.generation) vmFail("vm_fenced");
          current.state = "stopped"; current.reason = vmIdleReason; current.boot = null; current.networkIsolated = false; this.options.store.save(current);
          this.options.store.db.query("INSERT INTO vm_events(vm_id,kind,generation) VALUES (?,'idle_stop',?)").run(row.id, row.generation);
        });
      } finally { this.#managementBusy.delete(row.id); }
    })().finally(() => { if (this.#sleeping.get(row.id) === promise) this.#sleeping.delete(row.id); });
    this.#sleeping.set(row.id, promise); return promise;
  }
  /**
   * Protected on-demand start of a VM Jit stopped for idleness. Concurrent placements share one start. The
   * started machine must show the enrolled identity, NIC binding, pinned SSH guest and refused direct egress
   * before the VM is ready again; otherwise it stays fenced. Owner-stopped VMs are never started here.
   */
  private wake(row: VmRegistration): Promise<void> {
    const running = this.#waking.get(row.id); if (running) return running;
    const promise = (async () => {
      const manager = row.managerId ? this.options.managers.get(row.managerId) : null;
      if (!manager?.start || !vmHasBinding(row)) vmFail("vm_stopped", 423);
      if (this.#managementBusy.has(row.id)) vmFail("vm_capacity"); this.#managementBusy.add(row.id);
      try {
        await this.checkManager(row, manager);
        this.options.store.transaction(() => {
          const current = this.options.store.registration(row.id);
          if (current.state !== "stopped" || current.reason !== vmIdleReason || current.generation !== row.generation) vmFail("vm_fenced");
          current.generation++; current.state = "uncertain"; current.reason = "vm_waking"; this.options.store.save(current); row.generation = current.generation;
        });
        try {
          await manager.start(); const machine = await manager.inspect();
          if (machine.state !== "running" || !vmManagementMatches(row, machine) || !await vmIdentityMatches(this.transport(row), machine, row.endpoint)) vmFail("vm_identity_unproven");
          if (machine.network === "unproven" || !await probeVmDirectEgress(this.transport(row))) vmFail("vm_network_unproven");
          this.options.store.transaction(() => {
            const current = this.options.store.registration(row.id); if (current.generation !== row.generation) vmFail("vm_fenced");
            current.boot = machine.boot; current.state = "ready"; current.reason = null; current.networkIsolated = true; current.networkCheckedAt = this.#now(); this.options.store.save(current);
            this.options.store.db.query("INSERT INTO vm_events(vm_id,kind,generation) VALUES (?,'idle_start',?)").run(row.id, row.generation);
          });
          this.#checked.set(row.id, this.#clock()); this.touch(row.id);
        } catch (error) { this.uncertain(row.id, error instanceof AppError ? error.code : "vm_management_unavailable", row.generation); throw error; }
      } finally { this.#managementBusy.delete(row.id); }
    })().finally(() => { if (this.#waking.get(row.id) === promise) this.#waking.delete(row.id); });
    this.#waking.set(row.id, promise); return promise;
  }
  /** Downloads an exact separately authorized artifact, then performs a separately claimed bounded guest write. */
  async acquire(actor: object, session: VmSession, input: VmArtifactRequest & { path: string }): Promise<void> {
    input = Object.freeze(structuredClone(input));
    const s = this.#live.get(session); if (!s) vmFail("vm_session_invalid", 403); this.current(actor, s);
    vmPath(input.path, [s.root, s.temporary]); vmInteger(input.maxBytes, this.#limits.fileBytes);
    if (!/^[a-f0-9]{64}$/.test(input.sha256)) vmFail("vm_acquisition_invalid", 400);
    const payload = vmCanonical(input), operationId = uuid();
    if (containsCredential(payload)) vmFail("vm_credentials_denied", 403);
    const bytes = await this.enqueue(actor, s, undefined, async () => {
      const key = vmHash(payload), operation = s.acquisitions.get(key) ?? { vmId: s.vmId, generation: s.generation, sessionId: s.id, workId: s.workId, attemptId: s.attemptId,
        operationId, kind: 'acquire' as const, payloadHash: key, payload, timeoutMs: Math.max(1, Math.min(30000, Math.floor(s.deadline - this.#clock()))), outputBytes: input.maxBytes };
      if (s.acquisitions.size >= 64 && !s.acquisitions.has(key)) vmFail('vm_capacity', 423);
      s.acquisitions.set(key, operation);
      let claim;
      try { claim = await this.options.policy.claim(actor, operation); }
      catch (error) { if (!(error instanceof AppError) || error.status !== 423) s.acquisitions.delete(key); throw error; }
      try {
        const bytes = await claim.dispatch(() => { this.current(actor, s); return (this.options.artifactFetch ?? fetchVmArtifact)(input, s.controller.signal, { beforeRequest: () => { this.current(actor, s); claim.guard?.(); } }); });
        return claim.publish(() => { this.current(actor, s); return bytes; });
      } finally { s.acquisitions.delete(key); claim.release?.(); }
    });
    if (bytes.length > input.maxBytes || vmHash(bytes) !== input.sha256) vmFail("vm_acquisition_invalid");
    await this.call(actor, s, { op: "write", path: input.path, data: Buffer.from(bytes).toString("base64"), createParents: false }, "write");
  }
  /** Explicit owner start/re-verification after recovery. No old session, command or policy claim is resumed. */
  async start(actor: object, vm: string): Promise<void> {
    const requireOwner = this.options.requireOwner; if (!requireOwner) vmFail("vm_owner_required", 403);
    requireOwner(actor); vmId(vm); const row = this.options.store.registration(vm);
    if (row.state !== "stopped" || this.options.store.db.query("SELECT id FROM vm_sessions WHERE vm_id=? AND state<>'closed' LIMIT 1").get(vm)) vmFail("vm_fenced");
    const manager = row.managerId ? this.options.managers.get(row.managerId) : null;
    if (!manager?.start) vmFail("vm_management_unavailable");
    if (this.#managementBusy.has(vm)) vmFail("vm_capacity"); this.#managementBusy.add(vm);
    try {
    await this.checkManager(row, manager); requireOwner(actor);
    this.options.store.transaction(() => { requireOwner(actor); row.generation++; row.state = "uncertain"; row.reason = "vm_recovery_in_progress"; this.options.store.save(row); });
    await manager.start(); requireOwner(actor); const machine = await manager.inspect();
    if (!vmManagementMatches(row, machine) || !await vmIdentityMatches(this.transport(row), machine, row.endpoint)) vmFail("vm_identity_unproven");
    if (machine.network === "unproven" || !await probeVmDirectEgress(this.transport(row))) vmFail("vm_network_unproven");
    this.options.store.transaction(() => { requireOwner(actor); row.boot = machine.boot; row.state = "ready"; row.reason = null; row.networkIsolated = true; row.networkCheckedAt = this.#now(); this.options.store.save(row); });
    } finally { this.#managementBusy.delete(vm); }
  }
  /**
   * Protected controller-boot re-attachment; no owner actor, session or command is resumed. Only `ready`
   * VMs whose manager supports `resume` take part. A VM that survived the controller restart is re-verified
   * by the forced health check (hypervisor identity, boot, NIC, pinned SSH guest, direct egress). A VM that
   * was running before a host restart is started again under a new generation and admitted only after the
   * same re-verification. Failures fence the VM as uncertain; non-ready VMs stay as the owner left them.
   * Concurrent calls share one pass.
   */
  reattach(signal?: AbortSignal): Promise<void> {
    return this.#reattaching ??= (async () => {
      try {
        for (const { id } of this.options.store.db.query<{ id: string }, []>("SELECT id FROM vm_registry ORDER BY id").all()) {
          if (signal?.aborted) return;
          const row = this.options.store.registration(id), manager = row.managerId ? this.options.managers.get(row.managerId) : null;
          if (!manager?.resume || row.state !== "ready" || !vmHasBinding(row) || this.#managementBusy.has(id)) continue;
          this.#managementBusy.add(id);
          try { await this.reattachOne(row, manager, signal); } catch { /* reattachOne fenced the VM; others still re-attach. */ }
          finally { this.#managementBusy.delete(id); }
        }
      } finally { this.#reattaching = null; }
    })();
  }
  private async reattachOne(row: VmRegistration, manager: VmManagement, signal?: AbortSignal): Promise<void> {
    const fence = (error: unknown, generation = row.generation) => { this.uncertain(row.id, error instanceof AppError ? error.code : "vm_management_unavailable", generation); throw error; };
    const machine = await manager.inspect().catch(error => fence(error));
    if (machine.state === "running") { await this.health(row, true); try { await manager.reattached?.(signal); } catch { /* The VM works without its desktop lease. */ } return; }
    this.options.store.transaction(() => {
      const current = this.options.store.registration(row.id);
      if (current.generation !== row.generation || current.state !== "ready") vmFail("vm_fenced");
      current.generation++; current.state = "uncertain"; current.reason = "vm_recovery_in_progress"; this.options.store.save(current);
      row.generation = current.generation; row.state = current.state; row.reason = current.reason;
    });
    this.#checked.delete(row.id);
    try {
      if (!await manager.resume!(signal)) vmFail("vm_reconciliation_required");
      const started = await manager.inspect();
      if (started.state !== "running" || !vmManagementMatches(row, started) || !await vmIdentityMatches(this.transport(row), started, row.endpoint)) vmFail("vm_identity_unproven");
      if (started.network === "unproven" || !await probeVmDirectEgress(this.transport(row))) vmFail("vm_network_unproven");
      this.options.store.transaction(() => {
        const current = this.options.store.registration(row.id); if (current.generation !== row.generation) vmFail("vm_fenced");
        current.boot = started.boot; current.state = "ready"; current.reason = null; current.networkIsolated = true; current.networkCheckedAt = this.#now(); this.options.store.save(current);
      });
    } catch (error) { fence(error); }
  }
  /** Owner-authorized strong settlement/restore. The caller supplies a real owner verifier; no guest actor can invoke it. */
  async recover(actor: object, input: { vmId: string; snapshotId?: string }): Promise<void> {
    const requireOwner = this.options.requireOwner; if (!requireOwner) vmFail("vm_owner_required", 403);
    requireOwner(actor); vmId(input.vmId); const row = this.options.store.registration(input.vmId), manager = row.managerId ? this.options.managers.get(row.managerId) : null;
    if (!manager || !vmHasBinding(row)) vmFail("vm_recovery_unavailable", 423);
    if (input.snapshotId && !this.options.store.db.query("SELECT id FROM vm_snapshots WHERE id=? AND vm_id=?").get(input.snapshotId, row.id)) vmFail("vm_snapshot_unknown");
    if (this.#managementBusy.has(row.id)) vmFail("vm_capacity"); this.#managementBusy.add(row.id);
    try {
    await this.checkManager(row, manager); requireOwner(actor);
    this.options.store.transaction(() => { requireOwner(actor); this.uncertain(row.id, "vm_recovery_in_progress"); row.generation++; row.state = "uncertain"; row.reason = "vm_recovery_in_progress"; this.options.store.save(row); });
    for (const session of [...this.#sessions.values()]) if (session.vmId === row.id) this.retireLive(session);
    this.#checked.delete(row.id); this.#health.delete(row.id);
    await manager.stop(); requireOwner(actor);
    if ((await manager.inspect()).state !== "stopped") vmFail("vm_stop_unconfirmed");
    this.options.store.transaction(() => {
      for (const r of this.options.store.db.query<{ id: string }, [string]>("SELECT id FROM vm_sessions WHERE vm_id=?").all(row.id)) {
        for (const evidence of this.options.store.evidence(r.id)) { evidence.execution = "vm_stopped"; this.options.store.saveEvidence(evidence); }
      }
      this.options.store.db.query("UPDATE vm_sessions SET state='closed' WHERE vm_id=?").run(row.id);
    });
    this.options.store.db.query("INSERT INTO vm_events(vm_id,kind,generation) VALUES (?,'stop',?)").run(row.id, row.generation);
    if (input.snapshotId) { requireOwner(actor); await manager.restore(input.snapshotId); this.options.store.db.query("INSERT INTO vm_events(vm_id,kind,generation) VALUES (?,'restore',?)").run(row.id, row.generation); }
    const current = this.options.store.registration(row.id); current.state = "stopped"; current.reason = null; current.boot = null; current.networkIsolated = false; this.options.store.save(current);
    } finally { this.#managementBusy.delete(row.id); }
  }
}
