---
status: accepted
date: 2026-12-20
scope: S16-AC09, H16-D04, H16-R08, H16-AC07
---

# Start confirmed schedules and enabled reactions automatically

The owner asked for work to run at its scheduled time without waiting for another Start. This amends the per-occurrence restriction in [ADR 0134](0134-s16-first-party-harness.md) and [ADR 0141](0141-everyday-personal-assistant.md) for the personal S16 assistant. See [#527](https://github.com/chayapats/jit/issues/527). The owner subsequently extended this decision to signed webhooks and watched revisions in [#528](https://github.com/chayapats/jit/issues/528).

## Decision

The review sheet states that saving starts future scheduled work even if the chat is closed. Only a confirmation of that exact proposal enables automatic clock starts. Include the mode in the proposal hash. Unconfirmed drafts, existing manual schedules and pending reactions retain their prior behavior. The original subscription harness outside the personal assistant still requires an explicit start.

A server clock tick can claim only the schedule slot of an active confirmed routine. Commit the proposal hash, due instant, revision, deterministic CHAT request ID and a single run debit together. A clock receipt cannot impersonate a manual command. Each enabled source has a separate pending slot. Run now remains an explicit action. Recheck the owner generation, current policy revision, purpose, resources, access ceiling, expiry, quota and exact start binding before using the provider. A protected action still requires its own approval. No change to account permissions, paid routes or overage limits.

The authenticated owner enables a signed webhook, selected GitHub event or watched artifact once. Future events from that source may start a run with the chat closed. Keep older sources and pending manual work manual. Check the source ID, current key revision, trigger type and confirmed routine. The start receipt binds the exact occurrence and adopted input. A verified delivery only selects a saved instruction. Its body never enters CHAT. File work uses the exact committed revision from the selected lineage within the routine's resource and access limits. A routine cannot wake itself with its own output.

One occurrence runs at a time. Outstanding approvals and unacknowledged unknown effects block the next run. Keep Stop and Pause available. Resume skips times and file revisions missed while paused. Rotation and revocation invalidate pending work for the affected source. Downtime follows the selected skip or coalesce policy. A committed request retains its identity across restart. Never submit a second copy of a saved result.

## Optional public delivery

The owner authorized a Cloudflare Tunnel for signed events in [#529](https://github.com/chayapats/jit/issues/529).
The tunnel points to a dedicated loopback listener that can call only the
routine receiver. Deny unmatched paths both at the connector and at the
listener. Retain signature verification, no browser credentials, owner-only
source creation, and the private application origin. A missing configuration
keeps public delivery off. Keep the connector credential outside Jit.

## Upgrade and recovery

A confirmed automatic schedule stamps the routine ledger as format 3. Enabling an automatic source requires format 4. Saving a model in a routine requires format 5 ([ADR 0150](0150-claude-harness-on-an-owner-plan.md#going-back-to-an-earlier-release)). The assistant reads formats 1 through 5 and never lowers the version. An older runtime must refuse the new format. Use a compatible release for recovery and never rewind policy or scheduling state. Pausing a schedule preserves its remaining limits. Stopping it permanently retires future occurrences.

The [schedule tests](../../tests/jit-schedules.test.ts) cover the protected assistant composition, signed and GitHub deliveries, file adoption, rotation, withdrawal, restart, limits and refusal conditions. The [browser journey](../../tests/jit-report.browser.test.ts) checks the save label and source activation. The [manual harness tests](../../tests/h16-11.test.ts) retain coverage for the other subscription mode.
