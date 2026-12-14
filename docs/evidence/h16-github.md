# H16-09 · Selected GitHub work in CHAT

This is deterministic evidence for #488, stacked on the #486 CHAT composition. Installed S16 acceptance remains open. The tests use scripted app-server frames, a local Git repository with real Bun tests, a fixture VM backend and a loopback GitHub gateway. No live subscription, deployment, GitHub account or working VM is involved.

## Owner path

The protected host must configure the approved Codex CHAT profile, an explicit coding allowance, a reviewed repository and a VM workspace with independently configured acceptance commands. The existing GitHub connection defaults have unknown production consequences and no criterion mappings. Those defaults keep publication on hold.

1. “Check which issues are ready in fixture/sandbox” reads readiness without selecting or assigning work.
2. “Select issue #42 in fixture/sandbox” records a choice. Only the next message in the same room and owner generation can refer to that choice as “that issue”.
3. “Fix that issue, open a PR and follow it until checks pass” authorizes that work. A direct “Fix issue #42 in fixture/sandbox and open a PR” stops after publication. An omitted repository requires exactly one owner-enabled repository.
4. A standing publication grant or separate exact approvals permit the push and PR. The owner sees the verified PR link, test command count, outstanding checks and review state. A PR-only assignment never initiates a merge.
5. If a CI repair requires approval, the original message shows a new one-use push card even after restart. A different observed PR head withdraws that card. Stop remains available while waiting for the owner.

## Boundaries

- The provider-only process has no native shell, checkout or GitHub credential. It can request tracked paths, bounded UTF-8 reads, text writes (including empty and whitespace-only files) in existing directories and configured tests by index. Unknown tools and unexpected native permission requests stop the attempt. There is no general-purpose shell in this profile.
- The guest creates a local commit. Jit checks out its exact head, repeats configured tests, compares the raw tree, checks ancestry, exports the bundle and requires VM settlement. The protected push path verifies the objects and diff independently. Test execution inside a guest remains cooperative evidence.
- GitHub PR creation names a mutable branch. The protected REST gateway checks the pushed head before sending and verifies it again on response and readback. A concurrent remote change can still race the API. Ambiguous receipt or scope keeps work on hold without replay.
- An explicit follow-up uses durable WORK waits. A repair starts from the previously verified head on a fresh lease under the same account, work, budget and repository. A changed base requires new direction. Stop revokes the original work. A failed handoff after PR publication preserves the link and reports a paused follow-up.

## Reproduction

Run from the repository root with Bun and Git on PATH.

~~~sh
bun test --timeout 30000 tests/h16-09.test.ts
bun test --timeout 30000 tests/s15-github*.test.ts
bun run typecheck
bun run upstream:check
(cd third_party/codex && sha256sum -c SHA256SUMS)
git diff --check
~~~

For the optional mobile projection check, supply a local Chromium executable through `JIT_BROWSER_EXECUTABLE` and set `JIT_S16_BROWSER_TESTS=1`. Browser requests are intercepted in process. Both English and Thai projections must show the PR and outstanding checks at 320 px without exposing tool logs. The held repair case also checks that the card and Stop are visible, then exercises Stop.

The [isolation evidence](h16-isolation.md) describes the separate offline binary and guest qualification. These tests do not qualify an installed provider launcher, a real GitHub integration or a host cutover.
