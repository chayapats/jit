---
status: implemented locally
date: 2026-12-21
scope: H16-AC04, H16-AC06, H16-AC09, H16-AC10
---

# Verify computed CSV files and keep native reconnects in the same turn

This extends [ADR 0146](0146-bounded-analysis-and-follow-ups.md) and [ADR 0143](0143-s16-assistant-verification-and-recovery.md) for the enrolled assistant.

## Inline data

An explicit CLI calculation with a bounded inline table and one named CSV may request a verified export in the same provider callback. The owner instruction remains intact. The supplied table is already bound in the placed guest, so the prompt can omit its duplicate data block. Python runs read-only. The optional saveAs argument must match the current owner destination. Guest output can supply scalar cells only. Formula-like cells, ambiguous targets, truncated results and unsupported formats cannot trigger the automatic write. Mixed screen tasks, snapshots and implicit calculations keep their existing tool sets.

A provider callback can consume three independently guarded tool slots. The original write and read tools keep their journal entries, budgets, authority checks and mutation fences. Require full readback against the computed cells before reporting success. Report calculation correctness separately using an independent reference. Measure total latency and time between tools with the same prompt, data, model and effort.

## Native transport

The pinned server can emit a nonterminal error notification while reconnecting its own response stream. Accept only an explicit transient retry on the same acknowledged thread and turn, with no unresolved callbacks or decisions, before any operation other than successful screenshot observation. Discard abandoned answer text. Preserve prior usage, deadlines, account checks, callback identities, screen generation requirements and lost-ack fences. Never resubmit the turn or replay an effect. A completed terminal and independent settlement are still required. Keep only a reconnect count and a closed failure category in protected timing metadata. Historical generic holds cannot establish a particular transport cause.

The change adds no store or service configuration. An earlier release can ignore the optional timing fields. Use the existing idle update and rollback procedure without resuming held work.
