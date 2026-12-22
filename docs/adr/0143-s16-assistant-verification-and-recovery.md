---
status: implemented locally
date: 2026-12-21
scope: H16-AC01, H16-AC04–10, S16-AC01, S16-AC02, S16-AC05
---

# Bound recovery and distinguish observations from completion

The owner requested better recovery, continuity, verification, tool choice, reasoning and specialist checks. This is the engineering design for the personal S16 assistant. Production adoption and live qualification are separate. It extends [ADR 0134](0134-s16-first-party-harness.md), [ADR 0136](0136-s16-simplicity-and-owner-control.md), [ADR 0138](0138-s16-delegated-reads.md) and [ADR 0141](0141-everyday-personal-assistant.md). Existing host authority, approval and scheduling contracts continue to apply.

## Recovery

Jit owns admission, the action journal, memory, the VM and publication. The same pinned Codex app-server runs ephemeral turns. The assistant records the last boundary reached on its durable request. A synchronous OS spawn refusal with EAGAIN permits one delayed launch inside the same reservation after rechecking the guard, billing route and deadline. Neither an async exit nor a missing acknowledgement proves a safe retry. The handshake and turn acknowledgement each get at most 15 seconds within the active ceiling. A cleanup timeout after two seconds does not release an unconfirmed process slot.

A provider exit with a status or signal can precede stream closure. A late event from that exact child may settle its fenced charge once lease and effect evidence are complete. A missing event requires separate proof. During a protected update an operator may confirm one exact fenced parent chat from this service generation after backup and verified cgroup drain. Both paths leave usage charged and publication fenced. Pending effects still require their own reconciliation.

Every read attempt needs a new guarded callback, an available tool slot and remaining time. Two failures on identical read arguments block further dispatch in this turn. A different admitted read may still succeed. Mutation deduplication is scoped to the exact canonical arguments and the live work. Changed shell commands can have equivalent effects. Unknown dispatch, interrupted decisions and unconfirmed process exit retain their existing reconciliation requirements. Use the controller for Pause, Stop, takeover and hand-back. No model reply is needed for a control transition.

## Evidence and context

- A test exit is the typed successful exit of a recognized direct test command. It cannot attest to coverage, individual assertions or the honesty of a project script. Guest write verification checks the observed path and contents or edited hunks. Controller artifacts have independent byte and hash checks.
- A cited figure must occur in a numbered observation. Hosted search summaries require page evidence. An exact decimal comparison checks two quoted values, rejects recognized unit conflicts and computes the second minus the first. A directional percentage may be recomputed from a cited before/after pair for the same metric. The check does not infer equivalent units, provenance quality or substantive agreement.
- The browser and visual tools are distinct. Browser input requires fresh observations and current handles. Visual input consumes a fresh frame. A screen change can be incidental. Rejected or stale final input and an unchanged view cannot certify a change. Authentication remains an owner handoff.
- Use bounded same-room references, including artifact identities, recent method outcomes and next-step cautions. Exclude out-of-scope exchanges as a unit before first use. Never discard ancestry after disclosure. The computer receives no ordinary transcript and can recognize only fixed, private, unconfirmed method observations from currently admitted memory. Select one accessible source per identical method before constructing a new computer packet and retain its complete ancestry. A repeated observation already present in the packet creates no new dependent copy. Overlapping dependency checks share results within one synchronous traversal only. Every later guard starts fresh. Corrections, forgetting, resource withdrawal and membership checks remain authoritative.
- The model chooses among registered definitions within the frozen scope. A named reviewed MCP read can feed a separately requested private file. Direct explicit independent checks require a published contribution. Duplicate assignments cannot consume another child slice. The contribution is untrusted and never establishes factual correctness.

## Reasoning and tradeoffs

The Web and native composers suggest an advertised model and effort before sending a new eligible message. Auto uses task signals, attachments, an explicit speed preference and a previous partial result. A manual pair and an in-flight envelope stay exact. Admission and the included-only account check still decide whether the selected pair can run. No paid fallback, mid-turn model switch, additional provider, new disclosure recipient or broader tool authority is introduced.

These thresholds are heuristics. Additional effort can consume more subscription capacity. Extra durable checks can add latency and conservative verification can hold valid work. Evaluate benefit separately from completion rate using [the scripted comparison](../evidence/h16-assistant-evaluation.md). Only an approved live trial can establish actual model quality or owner-host performance.
