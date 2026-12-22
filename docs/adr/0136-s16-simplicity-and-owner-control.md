---
status: accepted product direction, proposed delivery checks, implementation in progress
date: 2026-12-20
scope: S16-AC07, S16-AC09, S16-AC13, S16-AC21, S16-AC22
---

# Make Jit easy to use, extend and operate under human control

## Decision

The owner authorizes changes across the stack, including replacement of prior ADRs. Judge changes by the three outcomes below. Record which contract changes, how existing users and data migrate and how to roll back. Prefer removing a duplicate path when replacing it. Engineering discretion grants no additional runtime authority to Bots.

Use Grok Bot as a reference for conversational setup and Hermes for reusable skills and automation. Keep one Jit conversation, permission model and work history. No second agent service is required. [ADR 0135](0135-s16-schway-transition.md) still governs inference. Preserve protected input, human-required actions and credential separation.

## Outcomes and proposed release checks

1. **Easy to use.** A new owner with a connected model can ask in ordinary language for a Bot that summarizes an uploaded report each morning. Show the proposed schedule, time zone, source and destination in chat. Let the owner correct them, run once and disable the routine there. Target a useful first result within five minutes without a terminal or knowledge of providers, tools or schedules. Measure installation and account connection separately.
2. **Easy to extend.** Let the owner save a successful procedure as a reusable skill in chat. Show what was learned, omit private examples and secrets, and support inspection, disabling and rollback. A developer following one example should be able to add a read-only tool and fixture test through a documented public interface with no edits to core dispatch. Demonstrate both paths with the same report. Pin executable versions, apply current grants on every run and deny undeclared access. Learned instructions cannot install code or grant permissions.
3. **Easy to operate.** Give the owner one documented path for installation, health checks, update, backup and recovery. On a clean Linux host, install, create a Bot and routine, back up, simulate an interrupted update and restore on a second isolated host. Verify identity, history, files, skill versions and permissions. Explain any required reconnections. Keep restored automation paused until the owner selects the active host. Prove the next report runs once and the old host cannot duplicate it.

## Human control is a condition of all three outcomes

Expose control from active work without waiting for a Bot response. Name the affected computer or task and show who controls it. Distinguish these actions in the UI and at the host boundary.

| Action | Required behavior |
| --- | --- |
| Watch | Show the current working screen without sending input. Keep protected input in its separate flow. |
| Take over | Immediately block new automated operations on that computer across Bots and routines. Show pending operations while they settle. Only announce owner control once exclusive input is established. Reject stale frames and commands from all tabs. |
| Pause work | Block further dispatch for the selected work, including retries and delegated steps. Identify anything still running or already submitted externally. Show unrelated work separately. |
| Stop work | Request cancellation through the host even if the model is unreachable. Report confirmed stops, unknown outcomes and irreversible effects separately. Never infer cancellation from a closed stream. |
| Hand back | Require an explicit owner action. Invalidate old input, inspect fresh state and recheck permissions before continuing. Never replay a queued click or retry an uncertain external action blindly. A separate pause remains in force until resumed. |

On lost control, expired lease or restart, keep automation fenced until the owner retakes or hands back control. If an operation hangs, keep Stop accessible and report what prevents takeover. A hand-back never approves a pending action. Record transitions without capturing private keystrokes.

## Delivery order and evidence

1. Start with [screen control](../../src/s16/computers/screen.ts) and the existing [Web panel](../../src/s16/web/ComputerScreen.tsx). Trace every entry point to the host gate. Test a stalled command, two competing tabs, disconnect, restart, a queued routine and a delegated write. Prove pause survives hand-back and recovery. Repeat on a real isolated computer before claiming end-to-end control.
2. Deliver the morning report from first chat through skill reuse and correction. Test with a first-time owner and a developer unfamiliar with the internals. Record time, steps, failed attempts and required core edits.
3. Repeat that scenario after update failure and restore. Publish the tested build, environment, recovery time and gaps with S16-AC22 evidence. A scripted screen device alone cannot establish real computer control.
