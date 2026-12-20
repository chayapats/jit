# Jit development plan for simplicity and owner control

**Historical sequence.** Use the [Jit reset](Jit-reset.md) for current priorities. The acceptance checks below remain useful. Issue closure during the reset grants no release approval.

Proposed sequence as of 2026-12-20, based on `4f537be9`, the local [ADR 0136](../adr/0136-s16-simplicity-and-owner-control.md) and the [H16 amendment](../specs/S16-chat-first-harness.md). The work items below are planning units. They carry no GitHub claim, live-test consent or release authorization.

## What the first release should feel like

An owner opens chat and asks, “Make a Bot that summarizes this report every morning at eight.” They attach a file, review the Bot and schedule, correct the time zone, and get a cited summary now. Tomorrow they can start the pending run from the same chat. They can save the procedure, teach it a new format, undo that change, pause work and recover the installation without losing control.

Use a second, optional task to test computer control. Ask the Bot to open a sample report on a disposable desktop, take the mouse and keyboard, change the selected report and return control. The Bot must notice the change and respect the original access scope. A desktop should never be a prerequisite for basic chat.

**Scheduling constraint.** Under H16-D04 a new occurrence on the subscription waits for an authenticated owner start before inference. The schedule can queue it and send a generic notification. Opening the notification cannot start it. Describe this in the schedule preview. An unattended model run would require a separate decision on eligibility, cost and authorization.

## Starting point

- [PR #520](https://github.com/chayapats/jit/pull/520) added a [Linux assistant entry point](../../ops/assistant/README.md) with a protected subscription, chat and workspace support. It composes existing Bots, skills, routines and optional screen control. New unconfigured source runs still default to S14. Test the intended S16 installation explicitly.
- [Screen control](../contracts/s16-computer-screen-v1.md) already handles exclusive input, pending operations and loss of control. [Request stop](../../src/s15/conversation/application.ts) reaches unfinished children. Verify dispatch and cancellation across services before adding controls. A stopped request alone cannot confirm an external operation stopped.
- The [skills](../contracts/s16-skills-v1.md), [connections](../contracts/s16-connections-v1.md), [routines](../contracts/s16-routines-v1.md) and [operations](../../src/s16/operations) implementations are starting points. Keep one authority path and one work history. Prefer a tested example over a new SDK, service or runtime selector.
- [#495](https://github.com/chayapats/jit/issues/495) was open at the initial audit and was retired during the reset. [PR #516](https://github.com/chayapats/jit/pull/516) covers part of it on a different revision. Its results and those of #520 cannot be combined into a release verdict. Keep the existing PR and ownership intact.

## Development sequence

Each row ends in an observable demonstration. Use the same synthetic report in all stages. Record which behavior is already present and add only missing behavior. The dependencies below apply to completing a demonstration. Test design and independent preparation can begin earlier.

| Order | Work and dependency | Pass condition |
| --- | --- | --- |
| 0 | **Capture the baseline.** Use a clean, versioned S16 fixture with a fake clock, scripted account, sample report and a controllable desktop device. Attempt both journeys above. | Produce a table of steps, elapsed time, manual interventions, capability gaps and the first failing step. Distinguish missing configuration from missing functionality. Repeat with no desktop. |
| 1 | **Take over a busy computer.** After 0, trace shell, file, browser, desktop, delegated and scheduled operations to the last host check before dispatch. | With two tabs, a stalled command and queued writes, new automation is denied on that computer as soon as takeover begins. Show what is settling. Accept owner input only after exclusive control. A second computer stays usable. Drop stale input after disconnect, expiry and restart. |
| 2 | **Stop stalled work.** After 1, expose Stop from active chat and the waiting computer panel. Reuse host cancellation and show the task and affected children. | With the provider silent, stop blocks new effects, retries and late publication. Distinguish requested, confirmed, already completed and unknown effects. Reconnect cannot resubmit an uncertain effect. Stop stays reachable during takeover. |
| 3 | **Pause and resume deliberately.** After 2, persist pause for the selected task and its delegated work. Keep screen ownership, task state and the routine schedule independent. | Pause survives restart and Hand back. Only explicit Resume can continue a paused task. Re-read the current screen, file revision, permissions and outstanding effects. A changed or revoked target cannot receive the old action. Keep protected input separate. |
| 4 | **First useful answer.** After 0, connect existing Bot creation, attachment handling and report output in one conversation. Test work controls before shipping. | A first-time owner can create or edit the Bot, see the selected source and receive a verifiable report in Thai or English without choosing a runtime. Correct a draft and reopen after restart without duplicate Bots or reports. |
| 5 | **Schedule from chat.** After 3 and 4, preview source, destination, time zone, next run and start requirement. Offer Run now, Edit and Disable. | Simulate downtime, duplicate events and two Start clicks. One eligible occurrence yields one result after owner start. Disabled, withdrawn or expired work makes no new model call. A running owner-started task may continue after the tab closes. |
| 6 | **Teach a reusable skill.** After 4, turn the successful procedure into a reviewable instruction-only draft. Use the existing versioned skill store. | Review the change, restrict it to one Bot, apply it to a second report, disable it and restore the previous version. Exclude private examples and secrets. A malicious report cannot install code, change grants or silently persist instructions. |
| 7 | **Extend from one example.** After 4, supply an example read-only report metadata tool using an existing supported connector, a fixture and a short guide. Combine with 6. | A developer unfamiliar with Jit adds a second field or tool from the example without editing core dispatch. Invalid input, unexpected writes, withdrawn access and a changed tool definition fail safely. Remove the example and verify the original flow. |
| 8 | **Install and maintain one service.** Begin after 0. Document one supported setup path, preflight, health view, backup, update and rollback. Reuse current installers and service lifecycle checks. | On clean Linux, explain missing prerequisites with a remedy. Present chat, file parsing and VM desktop readiness separately. An interrupted update preserves the prior runnable release and data. Show last verified backup and recovery instructions. |
| 9 | **Restore on another host.** After 3, 5–8, restore a populated backup in isolation with the original host still present. | Compare identity, history, files, grants, revocations, paused work, skill pins and outstanding effects. Report reconnections. Keep automation held until the old writer is excluded and the owner selects the active host. Then start one occurrence once. If exclusion cannot be proven, stay paused. |

## First implementation cycle

1. **Baseline and regression tests.** Start with steps 0–1. Extend [screen tests](../../tests/s16-computer-screen.test.ts), [browser tests](../../tests/s16-computer-screen.browser.test.ts) and [input queue tests](../../tests/s16-screen-input.test.ts). Simulate a stalled operation with a controllable barrier. Assert that denied writes never reach the device. Capture the first-run baseline for step 4 in the same cycle.
2. **Fix the first uncovered control gap.** Inspect [VM dispatch](../../src/s15/vm/service.ts), [screen ownership](../../src/s16/computers/screen.ts), [composition](../../src/s15/composition.ts) and [the screen panel](../../src/s16/web/ComputerScreen.tsx). If dispatch already passes, move directly to the visible Stop journey. Test the existing [request endpoint](../../src/s16/http.ts) with delayed completion, a child and an unrelated task.
3. **Prove continuity.** Trace durable work, retries and hand-back before choosing storage changes for step 3. Cover stop during a child, pause during a retry, a lost lease, restart and revoked access. Include keyboard and phone-width controls in Thai and English. Review a recording or test transcript of the two journeys before expanding scope.

Split implementation using the [repository workflow](../agents/workflow.md). Check active owners, branches and PRs first. Keep an observable outcome per PR. Any replacement ADR must name the contract removed, migration, failure behavior and rollback. Preserve S14 and legacy behavior.

## Product checks and release decisions

| Principle | Proposed acceptance check |
| --- | --- |
| Easy to use | With the model connected, measure from opening chat to the first correct sourced result. Target five minutes without terminal access or coaching. Record setup and login time separately, including failures. |
| Easy to extend | Demonstrate one owner-authored skill and one developer-authored tool. Record time, help needed and core edits. Require zero core dispatch edits. |
| Easy to operate | A second operator follows the guide on a clean host, interrupts an update and restores elsewhere. Record elapsed time, manual repairs, missing data and duplicate runs. Require no lost committed records from the backup and no duplicate work. |
| Human control | Run the failure cases from 1–3 on scripted devices and separately on an isolated real desktop. Record takeover wait, stop acknowledgement and actual termination separately. Require zero unauthorized input or repeated effects. |

**Keep release verification separate from feature work.** Prepare deterministic evidence now. Recheck [#495 qualification](../evidence/h16-qualification.md) on one frozen candidate after integration. Map H16-AC01–09 to the exact package and preserve missing observations. With separate opt-in, verify real account and spending limits, guest isolation, repository work and repair, group privacy, device control and installed recovery. Never present fixture results as live observations.

Only after the evidence requirements formerly tracked in #495 pass, take the scope of [#496](https://github.com/chayapats/jit/issues/496) through the old S16 Codex traffic audit, restore, rollback and compatibility tests. Recheck the changed build. Broader [S16-AC22](../specs/S16-rakazo-experience.md) still includes connected actions, protected login, delegation, voice and cross-client continuity. Production adoption remains a separate decision. Keep [#497](https://github.com/chayapats/jit/issues/497), extra providers and a second agent service off the critical path.
