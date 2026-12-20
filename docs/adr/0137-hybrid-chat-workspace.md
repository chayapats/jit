---
status: owner selected, implementation in progress
date: 2026-12-20
scope: S16 Web, S16-AC02/07, H16-AC08, JIT-01
---

# Keep chat in front and open a working computer on demand

The owner selected one combination from the three prototypes. Use Paper for
reading, Studio for using a computer alongside the conversation and Pop for
brief character feedback. Keep one product, navigation model and work history.
This revises the monochrome-only presentation decision in [ADR 0133](0133-s16-home-and-jit-design-tokens.md)
for S16 Web. Retain local fonts, system dark mode, existing narrow navigation
and real capability checks. Never animate as the sole indication of state.

Use the protected computer inventory only on demand. Let the owner choose a
running screen by name. A Needs you card already identifies its destination.
An active request in the conversation does not establish which computer it
uses. Keep task Stop separate from screen takeover. Screen control can change
while work is settling. Never infer cancellation from closing a window, never
hand back on close, and never treat takeover as a durable pause of all work.
[ADR 0090](0090-s16-watch-and-take-over-a-working-computer.md) still governs
input, leases and fencing. Sensitive logins stay in the protected owner view.

On wide screens the owner can keep the conversation open alongside the screen.
On phones the same screen opens as a focused dialog. Resizing must preserve
the live component and its lease. Closing returns focus to the opener. Do
not persist frames, typed text or selection in URLs or browser storage.

No migration, new API, remote assets or change to the default runtime.
Reverting the Web change restores the prior presentation. The separate
Computers page remains available. [ADR 0136](0136-s16-simplicity-and-owner-control.md)
still requires real-device evidence and independent work pause and recovery.
