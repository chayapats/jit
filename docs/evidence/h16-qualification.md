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

## Sealed service and optional offline VM

Use a clean checkout with the same browser and parser inputs listed above. The
candidate driver builds its own packages. It does not consume an earlier result.
The destination must be a fresh absolute path below the checkout's ignored
`.local` directory. The lifecycle fixtures need the retained original release
commit, normal frozen production dependencies and a non-root account.

```sh
bun ops/evidence/h16-candidate.ts --out "$PWD/.local/evidence/candidate"
```

With explicit permission to start a new offline guest, append
`--disposable-vm /absolute/path/to/codex /absolute/path/to/kernel`. Supply the
[isolation probe](h16-isolation.md) inputs. This runs the packaged login channel
in a fresh network namespace without credentials, then the four synthetic
app-server cases against the packaged isolation module and a disposable guest.
The command checks actual CLI, executor and kernel hashes on both sides of the
run. It never selects a working computer or connects to a provider account.

The `h16-packaged-fixtures/v1` receipt binds the four service lifecycle tests,
an independent rebuild, public Web byte comparison and the full H16 fixture
inventory to the same package. The drivers come from the exact Git archive.
Product modules and installed runtime dependencies resolve to the retained
package. The lifecycle processes use synthetic external ports. The optional
guest exercises a separate offline protocol probe. An absent guest produces
a null observation. No partial or historical result can complete the run.
Keep the private output and independent receipt digest separate. The qualification
verdict remains blocked, including after all of these checks pass.

## Isolated account experiment

On Linux x64 use the pinned standalone Codex layout from the isolation probe.
The following command performs a local signed-out check with no network.

```sh
bun ops/evidence/h16-provider.ts --offline "$(command -v codex)"
```

With separate owner opt-in, `--cancel` starts a real device handoff and immediately
cancels it without displaying a code. For an owner-present sign-in, use
`--device` instead in a private interactive terminal without session recording.
Only the owner enters the one-time code on the official Codex device page.
Do not paste it in chat or supply an existing OAuth token. No tool, thread,
model turn, GitHub action, budget approval or installed-state change is offered.

The unmodified app-server uses a fresh temporary provider directory in shared
memory. A network namespace and a finite CONNECT proxy restrict outbound TLS
to the account and ChatGPT hosts. The relay passes encrypted bytes. All other
host state stays outside the mount namespace. The experiment opens a second
app-server against that temporary directory to check the same account binding,
then removes the directory on normal exit. A hard kill can leave a temporary
directory for operator cleanup. The experiment never imports an operator login.
The account remains held even with ordinary usage available, since the CLI
snapshot alone cannot verify future paid overage settings. The result describes
account continuity only. Installation, independent enforcement and end-to-end
subscription acceptance require separate evidence.

## Owner-operated text trial

The optional [trial adapter](../../ops/evidence/h16-trial-chat.ts) is for a
separately authorized, isolated test installation. It does not activate the
installed service, qualify a release or grant repository, file or VM access.
The host must independently pin the dedicated device profile, enforce process
and network isolation and supply a protected receipt store outside the provider
sandbox. A saved identity, quota reading or successful preflight grants nothing.

Before offering setup, the adapter checks the personal workspace, included
allowance, an explicit zero credit balance and a tool-free ephemeral thread.
The account API does not report automatic reload. The owner must check the
same account in ChatGPT Settings → Usage, keep reload disabled and avoid
adding credits during the trial. If this cannot be established, leave the
card unconfirmed. An authenticated confirmation binds that observation to
the displayed account and the exact time-limited text policy. Confirmation
does not send the draft. The provider still owns billing. A conflicting
credit change during a native turn can race the local checks. This is not
an independently enforced monetary ceiling or production billing proof.

The owner can select a model and reasoning effort from the composer. The
picker follows the [T3 Code mobile interaction](https://github.com/pingdotgg/t3code/blob/34e59d77a9f679abcace3f1dd64b8ff43786a303/apps/mobile-nitro/src/features/modelPicker/ModelPicker.tsx)
with a local implementation. Only the intersection of the pinned standard
text options and the account's current catalog appears. The review includes
the exact allowed pairs. A request binds its chosen pair through interpretation,
answer, replay and follow-up, independently of other conversations. A missing
pair, changed catalog, nonstandard service tier or different negotiated effort
cannot trigger an automatic model switch.

Each interpretation and answer requires a separate reservation and a new
usage read in the sending process. An incompatible rolling update fences
publication. No tool, paid route or retry is available through this adapter.
An expired offer, unexpected workspace, logout or changed owner cannot
reuse the prior approval.

Run `bun test --timeout 30000 tests/h16-owner-trial.test.ts` for the scripted
owner, policy, restart and usage cases. For the phone journey, enable
`JIT_S16_BROWSER_TESTS=1`, set `JIT_BROWSER_EXECUTABLE` and
`JIT_WEBKIT_EXECUTABLE` and run
`bun test --timeout 30000 tests/h16-owner-trial.browser.test.ts`.
Both use synthetic accounts and answers. Neither result is live evidence.
