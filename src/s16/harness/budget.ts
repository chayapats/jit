import { types } from "node:util";
import { DurableJournal } from "../../s15/durable-journal";
import type { WorkActor, WorkAuthority, WorkPort } from "../../s15/policy";
import { digest, exact, fail, hash, id, nat } from "../../s15/policy/validation";
import type { HarnessSession } from "./session";

const dimensions = ["turns", "activeMs", "inputBytes", "outputBytes", "tools"] as const;
/** All amounts are absolute ceilings. A turn can include multiple opaque physical provider sends. */
export type HarnessLimits = Record<typeof dimensions[number], number>;
/** Supplied only by protected owner-adoption and account checks. No call-unit or money conversion. */
export interface HarnessAdoption {
  contract: "s16-harness-budget/v1";
  billing: "subscription-included-only";
  receiptId: string;
  ownerGeneration: number;
  instanceId: string;
  scopeHash: string;
  expiresAt: number;
  concurrency: number;
  limits: HarnessLimits;
  parentReserve: HarnessLimits;
}

/** A protected observation. A terminal model message alone supplies none of these proofs. */
export interface HarnessSettlement {
  processExited: boolean;
  leaseReleased: boolean;
  effectsKnown: boolean;
  providerTokens: number | null;
}

type Attempt = {
  id: string; child: string | null; state: "reserved" | "running" | "terminal" | "unknown" | "settled";
  limit: HarnessLimits; startedAt: number; deadline: number;
  inputBytes: number; outputBytes: number; tools: number;
  terminal: "completed" | "failed" | "interrupted" | null;
  fenced: boolean; publication: "none" | "claimed" | "published" | "withheld"; readback: string | null; observation: HarnessSettlement;
};
type Slice = { id: string; remaining: HarnessLimits };
type Root = {
  id: string; pin: string; parentReserve: HarnessLimits; stopped: boolean; remaining: HarnessLimits;
  children: Slice[]; attempts: Attempt[]; concurrency: number;
};
type Options = {
  binding?(work: WorkAuthority): string;
  path: string; create: boolean; installationId: string;
  policy: Pick<WorkPort, "guard">;
  /** Recheck the original account, no-overage proof, membership, disclosure and owner receipt synchronously. */
  current(work: WorkAuthority): HarnessAdoption | null;
  now(): number;
};

function limits(input: HarnessLimits): void {
  exact(input, dimensions);
  for (const key of dimensions) nat(input[key], key !== "tools");
  if (input.turns > 64 || input.activeMs > 86_400_000) fail("harness_limit_invalid");
}
function charge(remaining: HarnessLimits, slice: HarnessLimits, parent?: HarnessLimits): void {
  limits(slice);
  for (const key of dimensions) {
    const reserve = parent?.[key] ?? 0;
    if (slice[key] > remaining[key] - reserve) fail("harness_budget_exhausted");
    remaining[key] -= slice[key];
  }
}
function find(root: Root, attemptId: string) {
  const attempt = root.attempts.find(a => a.id === attemptId);
  if (!attempt) fail("attempt_context_lost");
  return attempt;
}
const budgetJournalId = 0x48423136;
// Allocation moves whole turns into children. Each reservation converts
// exactly one remaining turn into a permanent attempt. The sum never changes,
// even across Stop, a lost ack, recovery or publication. Six attempts plus
// six children with maximal identifiers and counters fit in 16 KiB.
function budgetSlot(value: unknown): number {
  const root = value as Root;
  const turns = root.remaining.turns + root.attempts.length +
    root.children.reduce((sum, child) => sum + child.remaining.turns, 0);
  return turns >= 1 && turns <= 6 && root.children.length <= turns ? 16 * 1024 : 128 * 1024;
}

function budgetJournal(path: string, installationId: string, create: boolean) {
  return new DurableJournal(path, installationId, create, budgetJournalId, undefined, undefined, budgetSlot);
}

const held = (a: Attempt) => a.state !== "settled";
const uncertain = (a: Attempt) => a.state === "unknown" || a.publication === "claimed";

/** Offline maintenance after a verified drain of the exact service generation.
 * Never repair missing tool or lease evidence, refund usage, or reopen publication. */
export function confirmDrainedChat(input: {
  path: string; installationId: string; attemptId: string; serviceStartedAt: number; assertDrained(): void;
}) {
  hash(input.attemptId);
  nat(input.serviceStartedAt, true);
  input.assertDrained();
  const journal = budgetJournal(input.path, input.installationId, false);
  try {
    journal.tx(() => {
      const roots = journal.all<Root>().filter(r => r.attempts.some(a => a.id === input.attemptId));
      if (roots.length !== 1) fail("attempt_context_lost");
      const root = roots[0]!, attempt = find(root, input.attemptId);
      if (attempt.id !== digest("h16.chat.attempt", { workId: root.id, phase: "work" }) ||
          attempt.child !== null || attempt.state !== "unknown" || attempt.fenced !== true ||
          !Number.isSafeInteger(attempt.startedAt) || attempt.startedAt < input.serviceStartedAt || attempt.terminal !== "completed" ||
          attempt.publication !== "none" || attempt.observation.processExited !== false ||
          attempt.observation.leaseReleased !== true || attempt.observation.effectsKnown !== true) fail("settlement_required");
      input.assertDrained();
      attempt.observation.processExited = true;
      attempt.state = "settled";
      journal.put(root.id, root);
    });
  } finally { journal.close(); }
}

/**
 * Separate unit journal under the same protected POLICY work. Claims commit before external writes.
 * Charges are nonrefundable reservations. Only a verified clean settlement releases concurrency.
 * Callers still own the WORK attempt, VM limits and protected publication path.
 */
export function openHarnessBudget(options: Options) {
  const journal = budgetJournal(options.path, options.installationId, options.create);
  const publishing = new Set<string>();
  const active = new Map<string, { workId: string; stop(): void; release(): void }>();
  const clock = () => { const now = options.now(); nat(now); return now; };
  const save = (r: Root) => journal.put(r.id, r);
  function authority(actor: WorkActor) {
    const work = options.policy.guard(actor), current = options.current(work);
    if (!current) fail("harness_adoption_required");
    exact(current, ["contract", "billing", "receiptId", "ownerGeneration", "instanceId", "scopeHash", "expiresAt", "concurrency", "limits", "parentReserve"]);
    if (current.contract !== "s16-harness-budget/v1" || current.billing !== "subscription-included-only" ||
        current.ownerGeneration !== work.ownerGeneration) fail("harness_adoption_required");
    id(current.receiptId); id(current.instanceId); hash(current.scopeHash); nat(current.concurrency, true);
    nat(current.expiresAt, true); limits(current.limits);
    charge({ ...current.limits }, current.parentReserve);
    const expires = Math.min(work.expiresAt, current.expiresAt);
    if (clock() >= expires) fail("expired");
    return { work, current, expires, pin: digest("h16.adoption.v1", { work, current, ...(options.binding ? { binding: options.binding(work) } : {}) }) };
  }
  function guarded(actor: WorkActor) {
    const { work, pin, expires } = authority(actor);
    const root = journal.get<Root>(work.id);
    if (root.stopped || root.pin !== pin) fail("harness_fenced");
    return { root, expires };
  }
  // No process-local handle survives restart. Keep lost writes charged, even if the old PID disappeared.
  try {
    journal.tx(() => {
      for (const root of journal.all<Root>()) {
        let changed = false;
        for (const attempt of root.attempts) {
          if (held(attempt) && (attempt.state !== "unknown" || !attempt.fenced)) {
            attempt.state = "unknown"; attempt.fenced = true; changed = true;
          }
          if (attempt.publication === "claimed" && !attempt.fenced) { attempt.fenced = true; changed = true; }
        }
        if (changed) save(root);
      }
    });
  } catch (error) { journal.close(); throw error; }

  function fence(workId: string, attemptId: string) {
    journal.tx(() => {
      const root = journal.get<Root>(workId), attempt = find(root, attemptId);
      attempt.fenced = true;
      if (held(attempt)) attempt.state = "unknown";
      save(root);
    });
  }

  function reserve(actor: WorkActor, input: {
    attemptId: string; child: string | null; limit: HarnessLimits;
    /** Charge this one-shot child from the parent in the reservation transaction. */
    allocateChild?: boolean;
    /** Original WORK signal plus any workspace, archive, membership and quota revocations. */
    signal: AbortSignal;
    guard(): void;
  }) {
    const { attemptId, child, signal, guard } = input;
    id(attemptId); if (child !== null) id(child);
    const limit = structuredClone(input.limit);
    limits(limit);
    if (limit.turns !== 1 || signal.aborted) fail("harness_fenced");
    const workId = journal.tx(() => {
      guard();
      const { root, expires } = guarded(actor);
      const all = journal.all<Root>();
      if (all.some(r => r.attempts.some(a => a.id === attemptId))) fail("already_claimed");
      if (root.attempts.some(uncertain)) fail("reconciliation_required");
      const busy = all.filter(r => r.attempts.some(held));
      const cap = Math.min(root.concurrency, ...busy.map(r => r.concurrency));
      if (busy.reduce((n, r) => n + r.attempts.filter(held).length, 0) >= cap) fail("capacity_busy");
      if (child !== null && busy.flatMap(r => r.attempts).filter(a => a.child !== null && held(a)).length >= cap - 1) {
        fail("parent_capacity_reserved");
      }
      if (input.allocateChild) {
        if (!child || root.children.some(c => c.id === child)) fail("already_claimed");
        charge(root.remaining, limit, root.parentReserve);
        root.children.push({ id: child, remaining: { ...limit } });
      }
      const account = child === null ? root : root.children.find(c => c.id === child);
      if (!account) fail("outside_scope");
      charge(account.remaining, limit);
      const startedAt = clock(), deadline = Math.min(expires, startedAt + limit.activeMs);
      if (deadline <= startedAt) fail("expired");
      root.attempts.push({ id: attemptId, child, limit, state: "reserved", startedAt, deadline,
        inputBytes: 0, outputBytes: 0, tools: 0, terminal: null, fenced: false, publication: "none", readback: null,
        observation: { processExited: false, leaseReleased: false, effectsKnown: false, providerTokens: null } });
      save(root);
      return root.id;
    });
    const controller = new AbortController();
    let session: Pick<HarnessSession, "interrupt"> | undefined;
    function cleanup() {
      clearTimeout(timer);
      active.delete(attemptId);
      signal.removeEventListener("abort", stop);
    }
    function stop() {
      if (controller.signal.aborted || !active.has(attemptId)) return;
      try { fence(workId, attemptId); }
      finally {
        cleanup();
        controller.abort();
        if (session) void session.interrupt().catch(() => {});
      }
    }
    const delay = journal.get<Root>(workId).attempts.at(-1)!.deadline - clock();
    const timer = setTimeout(stop, Math.max(0, delay));
    timer.unref();
    active.set(attemptId, { workId, stop, release: cleanup });
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted || delay <= 0) { stop(); fail("harness_fenced"); }

    function change(state: "reserved" | "running", apply: (a: Attempt) => void) {
      if (controller.signal.aborted || !active.has(attemptId)) fail("harness_fenced");
      try {
        journal.tx(() => {
          guard();
          const { root } = guarded(actor);
          const a = find(root, attemptId), now = clock();
          if (a.fenced || a.state !== state || signal.aborted || now < a.startedAt || now >= a.deadline) fail("harness_fenced");
          apply(a); save(root);
        });
      } catch (error) { stop(); throw error; }
    }
    function bytes(a: Attempt, key: "inputBytes" | "outputBytes", text: string) {
      if (typeof text !== "string" || !text.isWellFormed()) fail("invalid_body");
      a[key] += Buffer.byteLength(text);
      if (a[key] > a.limit[key]) fail("harness_budget_exhausted");
    }
    return {
      signal: controller.signal, stop,
      /** Register only the bounded, protected catalog before the initial turn write. */
      register(text: string) { change("reserved", a => bytes(a, "inputBytes", text)); },
      async start(port: Pick<HarnessSession, "startTurn" | "interrupt">, text: string) {
        change("reserved", a => { bytes(a, "inputBytes", text); a.state = "running"; });
        session = port;
        try { await port.startTurn(text); change("running", () => {}); }
        catch (error) { stop(); throw error; }
      },
      async steer(text: string, send: () => Promise<void>) {
        change("running", a => bytes(a, "inputBytes", text));
        try { await send(); change("running", () => {}); }
        catch (error) { stop(); throw error; }
      },
      output(text: string) { change("running", a => bytes(a, "outputBytes", text)); },
      /** Charge a mediated result before returning it to the provider. */
      toolInput(text: string, ...attachments: string[]) {
        change("running", a => {
          bytes(a, "inputBytes", text);
          for (const item of attachments) bytes(a, "inputBytes", item);
        });
      },
      async tool<T>(invoke: () => Promise<T>): Promise<T> {
        change("running", a => { if (++a.tools > a.limit.tools) fail("harness_budget_exhausted"); });
        try {
          const value = await invoke();
          change("running", () => {});
          return value;
        } catch (error) { stop(); throw error; }
      },
      terminal(status: NonNullable<Attempt["terminal"]>) {
        change("running", a => {
          if (!["completed", "failed", "interrupted"].includes(status)) fail("invalid_shape");
          a.terminal = status; a.state = "terminal";
          if (status !== "completed") a.fenced = true;
        });
      },
    };
  }

  return {
    /** Reopen the exact same accepted work without resetting its balance. */
    admit(actor: WorkActor) {
      return journal.tx(() => {
        const { work, pin, current } = authority(actor);
        const previous = journal.all<Root>().find(r => r.id === work.id);
        if (previous) {
          if (previous.pin !== pin || previous.stopped) fail("harness_fenced");
          return previous.id;
        }
        save({ id: work.id, pin, parentReserve: current.parentReserve, stopped: false, remaining: current.limits, concurrency: current.concurrency,
          children: [], attempts: [] });
        return work.id;
      });
    },
    /** Allocate once from the parent. A child cannot allocate another child. */
    allocate(actor: WorkActor, child: string, amount: HarnessLimits) {
      id(child);
      journal.tx(() => {
        const { root } = guarded(actor);
        if (root.children.some(row => row.id === child)) fail("already_claimed");
        if (root.attempts.some(uncertain)) fail("reconciliation_required");
        charge(root.remaining, amount, root.parentReserve);
        root.children.push({ id: child, remaining: amount });
        save(root);
      });
    },
    reserve,
    /** Attempts that could still start now. Another request can take the place before the reservation, which decides. */
    free() {
      const busy = journal.all<Root>().filter(r => r.attempts.some(held));
      return busy.length ? Math.max(0, Math.min(...busy.map(r => r.concurrency)) - busy.reduce((n, r) => n + r.attempts.filter(held).length, 0)) : Infinity;
    },
    /** Recheck the same adoption between the last VM event and a protected publication. */
    guard(actor: WorkActor) { guarded(actor); },
    /** Trusted control-plane stop. The durable root fence precedes every interruption, including children. */
    stop(workId: string) {
      journal.tx(() => {
        const root = journal.get<Root>(workId);
        root.stopped = true;
        for (const attempt of root.attempts) {
          attempt.fenced = true;
          if (held(attempt)) attempt.state = "unknown";
        }
        save(root);
      });
      for (const run of [...active.values()]) if (run.workId === workId) run.stop();
    },
    /** Host-owned evidence only. Original transport, VM and effects must each settle independently. */
    settle(workId: string, attemptId: string, observation: HarnessSettlement, basis: "live" | "remote_verified") {
      exact(observation, ["processExited", "leaseReleased", "effectsKnown", "providerTokens"]);
      if (observation.providerTokens !== null) nat(observation.providerTokens);
      const complete = journal.tx(() => {
        const root = journal.get<Root>(workId), attempt = find(root, attemptId);
        if (attempt.state === "settled" || (basis === "live" ? !active.has(attemptId) ||
            attempt.state !== "terminal" : basis !== "remote_verified" || attempt.state !== "unknown")) fail("settlement_required");
        const prior = attempt.observation;
        for (const key of ["processExited", "leaseReleased", "effectsKnown"] as const) {
          if (typeof observation[key] !== "boolean" || (prior[key] && !observation[key])) fail("invalid_observation");
        }
        if (prior.providerTokens !== null && prior.providerTokens !== observation.providerTokens) fail("invalid_observation");
        attempt.observation = observation;
        const settled = observation.processExited && observation.leaseReleased && observation.effectsKnown;
        if (settled) {
          if (clock() >= attempt.deadline) attempt.fenced = true;
          attempt.state = "settled";
        }
        save(root);
        return settled;
      });
      if (complete) active.get(attemptId)?.release();
    },
    /** Finish async preparation before entry. Only a protected synchronous commit is allowed after the claim.
     * A lost acknowledgement remains claimed until verified readback. */
    async publish(actor: WorkActor, attemptId: string, guard: () => void, commit: () => undefined) {
      if (types.isAsyncFunction(commit)) fail("synchronous_publisher_required");
      const workId = journal.tx(() => {
        guard();
        const { root } = guarded(actor), attempt = find(root, attemptId);
        if (attempt.fenced || attempt.state !== "settled" || attempt.terminal !== "completed" ||
            attempt.publication !== "none" || root.attempts.some(uncertain)) fail("publication_withheld");
        attempt.publication = "claimed";
        save(root);
        return root.id;
      });
      publishing.add(attemptId);
      try {
        // No yield between the final authority check, the guarded write and its receipt.
        guard();
        const { root } = guarded(actor);
        if (root.id !== workId || find(root, attemptId).publication !== "claimed") fail("publication_withheld");
        if (commit() !== undefined) fail("synchronous_publisher_required");
        journal.tx(() => {
          const root = journal.get<Root>(workId);
          find(root, attemptId).publication = "published";
          save(root);
        });
      } finally { publishing.delete(attemptId); }
    },
    /** A verified receipt may settle an interrupted publication. Neither result permits replay. */
    reconcilePublication(workId: string, attemptId: string, fact: {
      basis: "remote_verified"; result: "published" | "withheld"; evidenceId: string;
    }) {
      exact(fact, ["basis", "result", "evidenceId"]);
      id(fact.evidenceId);
      journal.tx(() => {
        const root = journal.get<Root>(workId), attempt = find(root, attemptId);
        if (publishing.has(attemptId) || attempt.publication !== "claimed" || fact.basis !== "remote_verified" ||
            !["published", "withheld"].includes(fact.result)) fail("reconciliation_required");
        attempt.publication = fact.result;
        attempt.readback = fact.evidenceId;
        attempt.fenced = true;
        save(root);
      });
    },
    /** Protected accounting projection. Never serializes prompts, outputs, native handles or credentials. */
    maintenanceSource: () => journal.db,
    inspect(workId: string) { return journal.get<Root>(workId); },
    close() {
      try { for (const run of [...active.values()]) run.stop(); }
      finally { journal.close(); }
    },
  };
}
