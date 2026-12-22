# S16 chat-first harness delivery

**Historical tracker.** See the [Jit reset](Jit-reset.md) for the active queue. The last H16 tickets were retired on 2026-12-20. Their closure supplies no live evidence.

[Approved spec](../specs/S16-chat-first-harness.md) · [Design parent #479](https://github.com/chayapats/jit/issues/479) · [Session boundary](../adr/0134-s16-first-party-harness.md) · [Schway transition](../adr/0135-s16-schway-transition.md)

Each issue is one independently reviewed PR. S, M and L estimate relative implementation effort. Read current issue state and prerequisite evidence before admission. The owner and real host checks in #495 require separate opt-in. #497 is optional after Codex. Claude was deferred here and moved to [#533](https://github.com/chayapats/jit/issues/533) on 2026-12-22.

| Issue | Observable outcome | Size estimate | Direct prerequisites |
| --- | --- | --- | --- |
| [H16-01 · #480](https://github.com/chayapats/jit/issues/480) | Compare Codex stdio and the thread CLI in an offline fixture | S | None |
| [H16-02 · #481](https://github.com/chayapats/jit/issues/481) | Run one bounded Codex app-server session over Bun stdio | M | #480 |
| [H16-03 · #482](https://github.com/chayapats/jit/issues/482) | Prove tool-free interpretation and guest-only Codex execution | L | #481 |
| [H16-04 · #483](https://github.com/chayapats/jit/issues/483) | Connect one protected ChatGPT subscription through Codex | M | #481 |
| [H16-05 · #484](https://github.com/chayapats/jit/issues/484) | Bridge supervised requests to single-use owner cards | L | #481 |
| [H16-06 · #485](https://github.com/chayapats/jit/issues/485) | Reserve subscription turns and fence durable work | L | #481 |
| [H16-07 · #486](https://github.com/chayapats/jit/issues/486) | Answer the first ordinary chat through Codex without a second model | L | #482, #483, #484, #485 |
| [H16-08 · #487](https://github.com/chayapats/jit/issues/487) | Deliver grounded research and connected work from chat | L | #486 |
| [H16-09 · #488](https://github.com/chayapats/jit/issues/488) | Implement selected GitHub work and follow checks through the harness | L | #486 |
| [H16-10 · #489](https://github.com/chayapats/jit/issues/489) | Delegate bounded harness assignments and return one parent result | M | #486 |
| [H16-11 · #490](https://github.com/chayapats/jit/issues/490) | Distinguish owner follow-up from new routine execution | M | #486 |
| [H16-12 · #491](https://github.com/chayapats/jit/issues/491) | Create and edit Bots from chat or a profile with one confirmation | M | #486 |
| [H16-13 · #492](https://github.com/chayapats/jit/issues/492) | Share a group transcript only within membership intervals | L | #491 |
| [H16-14 · #493](https://github.com/chayapats/jit/issues/493) | Coordinate one group reply with mentions and bounded delegation | M | #489, #492 |
| [H16-15 · #494](https://github.com/chayapats/jit/issues/494) | Recover harness work and group state without reviving authority | L | #487, #488, #489, #490, #493 |
| [H16-16 · #495](https://github.com/chayapats/jit/issues/495) | Verify the complete owner journey on an isolated release candidate | M | #494 |
| [H16-17 · #496](https://github.com/chayapats/jit/issues/496) | Retire Schway Codex traffic for the qualified S16 path | M | #495 |
| [H16-18 · #497](https://github.com/chayapats/jit/issues/497) | Qualify optional Antigravity assignments through native ACP | L | #496 |
