# Jit reset · 20 December 2026

The owner asked for a fresh backlog. Start here. Keep the working code, data, completed tests and [product principles](../adr/0136-s16-simplicity-and-owner-control.md). Reopen a technical decision when a simpler path demonstrably improves an owner or developer outcome. The owner selected the combined experience in [ADR 0137](../adr/0137-hybrid-chat-workspace.md). See [#521](https://github.com/chayapats/jit/issues/521) and the first implementation [#522](https://github.com/chayapats/jit/issues/522).

## One task across three designs

Give Jit a fictional campaign report, ask what worked and request a draft post. Verify the claim about saves on page 3. Save the method as a skill. Watch Jit prepare the artwork, pause it, take over, change the design and hand back. Confirm the pause survives. Never publish the draft. The mockup simulates these transitions. Production acceptance requires independent observation on a real computer.

- **A · Paper.** Lead with the result and supporting evidence in one quiet conversation. Show the computer on demand. Best starting point for mixed everyday work.
- **B · Studio.** Keep the conversation and the live work side by side. Favor this for repeated interventions. Collapse the extra pane on a phone.
- **C · Pop.** A character reacts to meaningful events. Clear words and stable controls remain available without motion. Favor this for a personal, approachable feel.

Use Paper by default, the Studio view when inspecting a computer and brief Pop feedback on meaningful events. Build one interface. Preserve keyboard access, reduced motion, Thai and English. Use a real action label alongside each status. Keep routine and configuration details out of the conversation until relevant.

## Four demonstrations in delivery order

| Outcome | First change | Evidence required |
| --- | --- | --- |
| 1. I can always intervene | Reproduce a stalled operation and queued write on the existing screen and request paths. Close the first observed gap. | Takeover waits for exclusive input. Stop is reachable without the model. Pause survives restart and hand-back. Late commands cannot write. Uncertain effects stay visible. Repeat on a real isolated guest before release. |
| 2. I get useful work in five minutes | Connect the existing Bot, attachment, cited answer and draft in one conversation. Include an editable routine preview. | Observe an unfamiliar owner after sign-in. Time the first accurate result. Verify source withdrawal and no duplicate report. A confirmed assistant schedule starts automatically under [ADR 0142](../adr/0142-automatic-schedules.md). |
| 3. I can teach it and extend it | Save a reviewed instruction-only skill from the successful run. Supply one read-only connector example with a fixture. | A second report works, a correction can be reversed and a developer adds a tool with zero edits to core dispatch. No private example, grant or executable is learned. |
| 4. I can recover it | Give a second operator one setup, diagnosis, update and restore guide. | Interrupt an update, restore on another host and compare history, grants, files and skill versions. Keep automation paused until single-writer ownership is verified. One owner start yields one result. |

Use [the previous checklists](S16-simplicity-and-owner-control.md) as test inputs. Prepare synthetic failures and recovery fixtures early. Keep live account, external publishing, spending and production adoption separate. Scope implementation tickets by observed gaps using the [workflow](../agents/workflow.md).

## First Web implementation · #522

Open Workspace from a chat with desktop support. Select a running computer or
use an existing Needs you card. Watch, take over and hand back through the
existing host controls. Stop addresses a named request in this conversation.
Closing the panel leaves control with the owner until hand-back or lease expiry.
An expired lease fences the computer.

The [browser fixture](../../tests/s16-computer-screen.browser.test.ts) exercises
the bundled client with a scripted screen, an outstanding host operation and
a stalled model. Chromium and WebKit covered phone layouts. Chromium also
covered a wide display. The fixture checked that an observer tab sent no
input, resizing preserved the draft, Stop targeted the right request, the
owner could still send a key after Stop and access loss removed the frame.
Use `JIT_S16_BROWSER_TESTS=1` with `JIT_BROWSER_EXECUTABLE` and
`JIT_WEBKIT_EXECUTABLE` set to the respective Playwright-compatible browsers.

## Follow-up implementation · #523 through #529

[ADR 0141](../adr/0141-everyday-personal-assistant.md) records the owner's follow-up. Start with a blank personal chat. Attach a file and press Send. The answer menu contains sources and reusable formats. A future attachment can use a reviewed format automatically. Explicit preferences can change the response style within existing memory scope.

- [#523](https://github.com/chayapats/jit/issues/523) adds durable Pause and Resume independently of Take over and Hand back. A lost running operation needs review before a new request.
- [#524](https://github.com/chayapats/jit/issues/524) adds reviewed report formats, daily schedule review and a [read-only MCP example](../../examples/report-source/README.md).
- [#525](https://github.com/chayapats/jit/issues/525) adds [operator commands and an isolated recovery drill](../../ops/assistant/OPERATIONS.md) for a single installation.
- [#526](https://github.com/chayapats/jit/issues/526) removes the sample and visible diagnostics, applies harmless owner preferences and keeps read-only service failures out of the approval inbox.
- [#527](https://github.com/chayapats/jit/issues/527) starts each eligible clock occurrence from one confirmed schedule.
- [#528](https://github.com/chayapats/jit/issues/528) runs new personal webhook and file sources on verified events without per-run Start.
- [#529](https://github.com/chayapats/jit/issues/529) provides a [separate optional listener](../../ops/assistant/tunnel/README.md) for signed deliveries only.

Preserve the distinction between live service checks, scripted failures and independent owner acceptance. The default runtime remains unchanged.

## Acceptance checks for [#521](https://github.com/chayapats/jit/issues/521)

Use these checks on the candidate revision. Keep host-specific receipts and
private observations in ignored local storage. A previous delivery test or CI
run against another commit cannot qualify a release.

| Scope | Repeatable check in this tree | Remaining evidence for the larger demonstration |
| --- | --- | --- |
| #522, #523 | `s16-computer-screen.browser` checks a stalled model and two tabs. Moving control rotates the lease. `jit-control-recovery` reopens a paused request, rejects stale control and keeps Pause across hand-back. Its guest test checks Stop during input, waits for the guest to settle and rejects late owner keys. | Observe a complete installed desktop through a real stall, including any uncertain external effect. A Stop receipt cannot prove cancellation of that effect. |
| #524, #526 | `jit-report.browser` sends two different files, checks a cited result, reviews and reverses a format, rejects a changed audience and disables reuse. It also checks explicit schedule review. `s16-assistant.browser` and the assistant suites exercise ordinary chat and preference use. `s16-connections-import` runs the read-only MCP example through discovery and review. | Observe an unfamiliar owner after sign-in and time the first correct result. Have another developer add a tool using the example. |
| #525 | `jit-assistant-operations` covers rollback without data rewind, incomplete images, stale points, both restore renames and single activation. `jit-assistant-recovery` checks history, file bytes, active and withdrawn skills, revoked authority, a paused schedule and one result across restart. | Have another operator follow the guide. The synthetic transfer tests a fresh provider profile under isolation. Moving the live writer to another machine still requires a retirement and custody protocol. |
| #527, #528 | `jit-schedules` and the routine suites exercise confirmed clock and event starts, a single debit across restart, overlap, withdrawal, protected actions and legacy behavior. | Check the installed queue and occurrence ledger before and after maintenance. Do not enroll a new source or schedule to prove an existing one survived. |
| #529 | `jit-webhook-tunnel` checks the host, method, path, signature boundary, no browser authority and wake behavior. Doctor checks both loopback listeners when configured. | Verify tunnel readiness and private route isolation separately. Attribute signed GitHub delivery evidence to the revision that received it. |

Test names refer to `tests/<name>.test.ts`. On an isolated x86 Linux test host
with GNU as, ld and QEMU, run
`JIT_QEMU_SCREEN_TESTS=1 bun test --timeout 30000 tests/jit-control-recovery.test.ts`.
The guest runs a small read-only boot image under TCG without a network interface.
It supplies its own completion signal. The model and the surrounding service
configuration are scripted. Follow the operator guide for the separate
two-host recovery rehearsal.

## Reset record

[H16 parent #479](https://github.com/chayapats/jit/issues/479), [qualification #495](https://github.com/chayapats/jit/issues/495), [cutover #496](https://github.com/chayapats/jit/issues/496) and [optional provider #497](https://github.com/chayapats/jit/issues/497) closed as `not_planned`. Keep [PR #516](https://github.com/chayapats/jit/pull/516) intact. The [qualification record](../evidence/h16-qualification.md) still requires one exact candidate, independent observations and a fresh compatibility and recovery check before retiring old S16 traffic. A closed ticket supplies no permission to deploy.

## Design references

The team inspected previews through Mobbin MCP. [Grok](https://mobbin.com/screens/f53f0654-607c-45e6-8533-1babfb09a1e3?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) and its [attachment draft](https://mobbin.com/screens/5df7b658-498f-4145-b78d-0fe9d6460441?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) informed the compact composer. [Lindy](https://mobbin.com/screens/9f4affd5-f387-4149-860e-95c83f9bbba5?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) and [ChatGPT's creation flow](https://mobbin.com/flows/6e8f0823-7698-4850-bb22-9100eff40163?tab=screens&utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) informed the split view. [Duolingo](https://mobbin.com/flows/c199f9a9-7a91-4795-8ba5-5a3c24847009?tab=screens&utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) informed short character feedback. Takeover semantics follow [Jit's screen contract](../contracts/s16-computer-screen-v1.md).
