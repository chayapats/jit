---
status: accepted
date: 2026-12-20
scope: S16-AC09, H16-D04, H16-R08, H16-AC07
---

# Start confirmed personal schedules automatically

The owner asked for work to run at its scheduled time without waiting for another Start. This amends the per-occurrence restriction in [ADR 0134](0134-s16-first-party-harness.md) and [ADR 0141](0141-everyday-personal-assistant.md) for the personal S16 assistant. See [#527](https://github.com/chayapats/jit/issues/527).

## Decision

The review sheet states that saving starts future scheduled work even if the chat is closed. Only a confirmation of that exact proposal enables automatic clock starts. Include the mode in the proposal hash. Unconfirmed drafts, existing manual schedules and pending reactions retain their prior behavior. The original subscription harness outside the personal assistant still requires an explicit start.

A server clock tick can claim only the schedule slot of an active confirmed routine. Commit the proposal hash, due instant, revision, deterministic CHAT request ID and a single run debit together. A clock receipt cannot impersonate a manual command. Signed events and file revisions coalesce separately and retain their owner Start. Run now remains an explicit action. Recheck the owner generation, current policy revision, purpose, resources, access ceiling, expiry, quota and exact start binding before using the provider. A protected action still requires its own approval. No change to account permissions, paid routes or overage limits.

One occurrence runs at a time. Outstanding approvals and unacknowledged unknown effects block the next run. Keep Stop and Pause available. Resume skips times missed while paused. Downtime follows the selected skip or coalesce policy. A committed request retains its identity across restart. Never submit a second copy of a saved result.

## Upgrade and recovery

A confirmed automatic schedule stamps the routine ledger as format 3. The assistant reads formats 1 through 3. An older runtime must refuse the new format. Use a compatible release for recovery and never rewind policy or scheduling state. Pausing a schedule preserves its remaining limits. Stopping it permanently retires future occurrences.

The [schedule tests](../../tests/jit-schedules.test.ts) cover the protected assistant composition, signed reactions, restart, limits and refusal conditions. The [browser journey](../../tests/jit-report.browser.test.ts) checks the explicit save label. The [manual harness tests](../../tests/h16-11.test.ts) retain coverage for the other subscription mode.
