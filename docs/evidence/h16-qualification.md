# H16 release candidate evidence

The H16-AC01–09 qualification verdict is **blocked**. No live candidate
or physical device was observed. The earlier S16 delivery record belongs
to another revision and cannot qualify this source.

Run `bun ops/evidence/h16-qualification.ts` from a clean checkout after
frozen installation. Set JIT_BROWSER_EXECUTABLE to the local Chromium shell
and JIT_TEST_PYTHON to the fixture Python launcher with Pillow and Poppler.
The runner enables browser tests, runs all sixteen H16 suites plus the
CHAT and Bot browser fixtures, checks the sources and tool identities again
and emits only a bounded summary and digests. Keep the output in private
custody. Store its digest independently. Any failure or skip refuses a
successful fixture report. This command never starts the vendor binary.

The source tree, manifest, lock, protocol inventory, browser, Bun and test
inputs identify this run. Expected CLI, executor and kernel hashes come
from the offline isolation experiment. A launcher hash cannot attest its
underlying system libraries. No sealed service or guest image was measured.

| Outcome | Scripted coverage | Required independent observation |
| --- | --- | --- |
| AC01 | Account, CHAT, denied login | One real subscription, setup, follow-up and expiry |
| AC02 | Browser, FILES and disclosure | Allowed page, download, connected action and withdrawal |
| AC03 | VM and GitHub fixtures | Approved test repository, real PR, bounded repair and restart |
| AC04 | Bot settings, groups and delegation | Both entry points, one responder and cancellation |
| AC05 | Intervals, shares and withdrawal | Cross-account denial, native isolation and late output |
| AC06 | Decisions, protocol and crash handling | Real prompts, guest-root isolation and independent observer |
| AC07 | Owner start and budget journals | Live stop, quotas and uncertain usage |
| AC08 | English and Thai browser layouts | Physical device, keyboard, reconnect and stalled work |
| AC09 | Mixed SQL restore and reader fences | Installed recovery, exact package and legacy traffic audit |

Before any live test, record separate owner opt-in for the selected test
host, device, repository and subscription. Bind each observation to the
same sealed candidate, protocol, executable, guest and input identities.
Keep raw records local. Publish only reviewed sanitized verdicts. Missing,
changed or negative evidence leaves qualification blocked. A future
independent live review is required before #496. No receipt grants authority
to activate, adopt, spend, disclose or close broader S16 acceptance.
