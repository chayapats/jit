---
status: accepted
date: 2026-12-21
scope: H16-AC04, H16-AC06, H16-AC10, S16-AC02, S16-AC05
---

# Prefer CLI work and plan visual actions in the placed guest

The owner wants an assistant that can finish a computational task in the terminal and combine Python planning with Computer Use when the outcome requires a live UI. This extends [ADR 0137a](0137a-s16-codex-apps-and-working-screen.md) and [ADR 0143](0143-s16-assistant-verification-and-recovery.md).

## Routing

A clear personal workspace task can skip the tool-free screen classifier. The existing grant, selected workspace, inspect versus execute distinction and VM dispatch guards still apply. Ordinary answers, reviewed connectors, reports and structured browser operations keep their own paths. A request to plan and manipulate the actual display still needs the isolated screen decision and host validation. An ambiguous display operation cannot fall back to an unrestricted guest command. Auto considers planning a sequence of visual actions computationally demanding. Explicit model and effort pins remain exact.

## Planning and execution

In a visual control turn Codex can use a bounded Python calculation on the same placement and lease. Complex visual work may benefit from search or simulation. Simple interaction and screen observation need no planner. The latest owner instruction can require Python or restrict the task to manual interaction. Screenshots, history and tool responses never confer a grant.

1. Observe a current frame. Copy only the necessary visible facts into a short program.
2. Run Python through the existing VM command port with an empty environment and isolated imports. The kernel filter must load before compiling user code. It allows memory management, time, basic runtime bookkeeping, output to the inherited pipes and exit. The planner cannot open files, contact a network, launch programs or send input. Linux Python 3 and libseccomp.so.2 are prerequisites in the guest. Missing isolation fails closed. There is no host fallback or package installation.
3. Use the bounded stdout as an untrusted proposal. Record the call hashes and a fixed receipt label. A successful exit does not attest to the correctness of a computed plan.
4. Use one frame-bound input at a time. Compare each resulting image to the expected state. Stale dispatch or an independently changed view invalidates the proposal. A required planner must succeed again before further input. Takeover, Stop and hand-back still fence the old work.
5. Separate command exit and screen change from the actual goal. The assistant must report unmet steps as partial. Task-specific verification still needs an independent check of the outcome.

The planner shares the screen call, byte and time ceilings. It allows at most four distinct attempts per turn, each with three CPU seconds, five wall seconds in the guest and a 192 MiB address space. Repeating the same calculation on the same view is refused. The controller exposes neither general shell nor file tools during visual control. Additional planner latency is worthwhile only when it saves enough visual steps or improves correctness.

## Qualification

Use the scripted chat and planner tests for routing, stale input, uncertain dispatch, duplicate suppression, explicit method limits and budget exhaustion. Qualify the Linux filter with fixed synthetic arithmetic and file denial checks. In a separately authorized live exercise, verify a CLI result independently and compare the final pixels of a multi-step visual task with its goal. Check the ordered receipts of one request to rule out an external handoff. Keep owner-host evidence private.
