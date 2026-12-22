# S16 assistant operator guide

The Linux assistant runs as one unprivileged systemd user on the installation host.
This guide only applies to the assistant service described in [README](README.md).
The S15 installation, a working guest disk and the user's provider profile have
different lifetimes. Never point the assistant at their state directories.

## Prepare once

Use the existing private BASE, provider, TLS, HTTPS origin and profile prerequisites
from [README](README.md). Use a different absolute directory for PROFILES. Keep
the profile and BASE mode 0700. Install Bun 1.4.2, systemd, util-linux, curl,
trusted CA roots and the documented provider sandbox dependencies. Run the following
as the service user with noninteractive sudo access to the systemd and unit file
operations on that host. Use a canonical BASE path without symlinks and a stable, unique Linux machine ID.
The launcher serializes commands with flock on BASE.
It never takes a password or login token. A status of 75 means another operation is running.

Stage each reviewed release in a *new* directory. From the Git checkout on the host:

```sh
export BASE=/path/to/private/base PROFILES=/path/to/private/profiles
umask 077
release=$(git rev-parse --short=16 HEAD)
mkdir -p "$BASE/releases"
mkdir "$BASE/releases/$release"
git archive HEAD src ops vendor third_party bun.lock package.json LICENSE NOTICE | tar -x -C "$BASE/releases/$release"
(cd "$BASE/releases/$release" && bun install --frozen-lockfile --ignore-scripts)
jit="$BASE/releases/$release/ops/assistant/jit"
```

On a clean Ubuntu controller install the distribution's `bubblewrap` package.
The host launcher at `/usr/bin/bwrap` and the pinned provider helper under
`codex-resources` are separate prerequisites. Keep the distribution's user
namespace restrictions in place. A successful version check alone cannot
establish whether the service account can actually start the sandbox.

On a **new** installation only, run `"$jit" install "$BASE" "$release" "$PROFILES"`.
Before writing a unit or initializing owner state, install checks the three
binary pins and opens an empty provider in the runtime sandbox with no network,
account profile or inference call. For `installation_missing_bubblewrap`,
install the host package. For `installation_provider_preflight_failed`, check
the pins, executable temporary storage and sandbox support as the service user.
Retry the new install after correcting the dependency. If a previous attempt
already created a unit or trial directory, retain both and inspect the first
startup failure in the private service log. Never delete state to bypass
`incomplete_installation`.

This registers the unit, binds TLS to loopback port 3016 and checks the login and
private endpoints. Arrange HTTPS ingress separately. In a private terminal use
`bun "$BASE/releases/$release/ops/assistant/serve.ts" open "$BASE" "$PROFILES"`
to enroll the first owner. Never copy enrollment output into logs. Existing
installations keep their systemd environment and provider bindings.

## Claude (optional)

Claude runs through the owner's own unmodified Claude Code and signs in with the owner's own plan.
[ADR 0150](../../docs/adr/0150-claude-harness-on-an-owner-plan.md) records the terms and the limits.
A host without `BASE/claude` has no Claude, and Codex works the same in both cases.

**Install.** Each Jit release accepts one Claude Code version. This release needs 2.1.348. Install it
from Anthropic as the service user, then give Jit its path:

```sh
curl -fsSL https://claude.ai/install.sh | bash -s 2.1.348
"$jit" claude "$BASE" "$HOME/.local/share/claude/versions/2.1.348"
sudo systemctl restart jit-s16
"$jit" doctor "$BASE"
```

The `claude` command compares the file with Anthropic's published SHA-256 and copies it to
`BASE/claude/2.1.348`. It downloads the matching Agent SDK from the npm registry and starts the copy once
in an empty sandbox without a sign-in. It never changes the original file or an existing sign-in.
Restart when no work is active. A new installation can run it before `install` and needs no restart.

| Code | Meaning |
| --- | --- |
| `claude_requires_2_1_348` | The file is missing, changed or from another version. Install that version and run the command again. |
| `claude_sdk_install_failed` | The npm registry was not reachable, or the package did not match its pin. |
| `claude_sandbox_failed` | The copy did not start in the sandbox. Check bubblewrap as for `installation_provider_preflight_failed`. |

`doctor` shows `"claude"` as `off`, the installed version or `claude_requires_…`. The service log shows the same
code after `Claude is off:`.

**Sign in.** Open Settings → Claude account in Jit. Claude Code opens the sign-in on Anthropic's page. The owner
pastes the one-time code into the card. Jit never asks for a password, an API key or a token. Never copy a sign-in
from another computer.

**Allow Jit to use Claude.** The sign-in alone sends no work to Anthropic. Turn on Jit's tools with ChatGPT first,
because Claude works under the same rules. Then press **Allow Jit to use Claude** in the Claude card. After that,
Claude is a choice in the model picker of a chat, for a Bot and for a routine. Existing chats, Bots and routines
keep their model. Another Claude account needs its own press.

**What the process can reach.** It has an empty root, one writable folder and a proxy that allows
`api.anthropic.com`, `claude.ai` and `platform.claude.com`. The writable folder is
`PROFILES/jit-claude-INSTALLATION/private`. Claude Code keeps its session there. Codex, the working computer, the
browser and Jit's tools do not receive this folder. Recovery points do not include it.

**Upgrade and roll back.** Prepare the version that the next release needs before `update`, with the `jit` of that
new release. Each version has its own folder, so a rollback finds the earlier pair. The sign-in stays in PROFILES
and serves both. If the needed version is absent, Claude stays off and the rest of Jit works.

After the owner has pressed **Allow Jit to use Claude**, do not go back to a release that lacks this button. Every
new message there is held with `authority_revoked`, on ChatGPT too, and that release cannot repair it. If a routine
stores a model, the older release does not start. In both cases, return to a release that has the button.
[ADR 0150](../../docs/adr/0150-claude-harness-on-an-owner-plan.md#going-back-to-an-earlier-release) has the details.

**Recover.** After a restart, Jit checks the kept sign-in by itself. If the card says that Claude is signed out,
connect again in the card. If the profile folder is lost, the card starts from the beginning.

**Remove.** Sign out in the card first, which runs Claude Code's own sign-out. Then remove `BASE/claude` and
restart the service. Remove `PROFILES/jit-claude-INSTALLATION` last.

## Daily operation

```sh
"$jit" doctor "$BASE"
"$jit" backup "$BASE"
"$jit" verify "$BASE" POINT
"$jit" update "$BASE" "$release"
"$jit" doctor "$BASE"
```

Doctor checks the effective release, maintenance state, TLS login and rejection
of an unauthenticated API request. If the webhook origin is configured, it also
checks that the second loopback listener rejects login and API routes with 404
and an unsigned delivery with 401. Check the tunnel and the signed-in account
separately. Let
active work settle before maintenance. The service briefly stops for a consistent
backup. Updates take their own backup. Use a migration-specific plan for changes
to dependencies or storage formats. Failed health checks select the previous
executable while keeping current control state. For interrupted selection, run
`"$jit" recover "$BASE"` and then doctor. If a check refuses a change, preserve both
release directories and inspect the service state before retrying.

## Recover without replay

If the sole missing fact is provider exit, inspect the protected receipts for
that work before updating. For one identified parent chat from the current
service generation only, use
`"$jit" update "$BASE" "$release" --confirm-exit="$attempt_digest"`.
Use the new release's wrapper. The service must own its systemd cgroup.
The command requires a verified cold backup, an inactive fenced service and
an empty or removed cgroup. It refuses incomplete tool or lease evidence,
publication attempts, child turns and ambiguous start times. A failure
selects no new executable. A confirmed exit releases concurrency while
retaining the charge, the held request and the publication fence. Never
rerun the action to repair an acknowledgement.

For a planned handoff on the same installation, choose a maintenance window:

```sh
"$jit" park "$BASE"
"$jit" verify "$BASE" POINT
"$jit" restore "$BASE" POINT
"$jit" doctor "$BASE"
"$jit" activate "$BASE" POINT
"$jit" doctor "$BASE"
```

Use the point ID returned by park. Park prevents systemd activation. Restore
verifies the manifest, store integrity, release and host binding, retains the
original directory and leaves dispatch off. An interrupted restore can be
retried with the same parked point. A missing live tree is recoverable only
between the two recorded renames, with the original still intact. Preserve
both directories and the journal on refusal. Never delete the hold to retry.
Activate starts exactly one service.
Check owner sign-in, workspace, connections and routine status. Reconnect via
the protected account view if needed. Confirmed automatic schedules run after activation under their saved misfire rules.
Newly enabled sources automatically start on verified deliveries or revisions of the selected file.
By default senders must reach the private origin. To make only signed routine
deliveries public, follow [the tunnel guide](tunnel/README.md). The optional receiver
binds a separate loopback port with no route to the owner application.
Legacy manual sources retain their original behavior. Use a release that supports
routine ledger format 3 after saving an automatic schedule, format 4 after enabling
an automatic source and format 5 after saving a model in a routine. Do not repeat an uncertain external action.

The first service start on this release records a private writer binding
in trial. Upgrade in place on the original host. A changed machine ID or
BASE refuses startup with the new reader. Legacy points lack this marker.
Do not remove it, clone the machine identity or revert to a reader that
ignores it. A local check cannot arbitrate two machines with identical
identities. Keep the private and webhook origins, parser and VM settings
unchanged throughout maintenance. A stopped installation with a missing
hold or mismatched journal needs inspection before any activation.

Verify matches the current point to its journal and checks the owner lifecycle database and every ledger named by
the runtime composition, including usage. It checks SQLite integrity on
scratch copies. Compare the installation and release separately. A passing
check cannot establish that a missing external profile is still usable.

Points contain private controller data including the owner database and vault.
Keep them under BASE on protected storage. They are **not export archives**.
The digest detects accidental change within this trusted directory. It does
not protect against a hostile service account. The image covers trial, including
history, grants, file bytes, skills, schedules and controller ledgers. The protected
provider profile, including its access receipt, is separate, as are TLS,
external credentials, tunnel configuration, infrastructure and VM disks. Keep the original host and its bindings available. A previous
online backup can be verified and inspected offline. It cannot overwrite later
authority. A missing machine, lost provider credentials or migration to a
different host requires separate custody and single-writer recovery evidence.
Do not use these commands to clone a running assistant.

## Reconnection and isolated drill

A cold point does not include a provider login. Reconnect through the protected
account view and explicitly confirm the workspace. A protected comparison digest
in the owner directory identifies the previously verified profile, owner,
installation, model choices and scope. It cannot authenticate a request. With
the same live policy and binding, confirmation keeps the revision and caps
the new receipt at the existing expiry. Check the file history after reconnect.
Changed identity, missing binding or expired policy cannot reuse that revision.
Review affected schedules and sources before enabling replacements. A revoked
policy needs separate owner review. Never reset policy to make a restore pass.

Run `bun test tests/jit-assistant-operations.test.ts tests/jit-assistant-recovery.test.ts`
with the frozen dependencies. For a two-host rehearsal, use the same revision
on both hosts. Start a dedicated shell at each checkout root and run this
block on **both** hosts. Keep each shell open for its next step.

```sh
set -eu
umask 077
mkdir -p .local
private=$(mktemp -d "$PWD/.local/rehearsal.XXXXXXXX")
printf '%s\n' "$private"
```

On the source (Linux or macOS), create and park a synthetic installation.

```sh
point=$(bun tests/fixtures/assistant-recovery.ts seed "$private/source")
test -f "$private/source/recovery.hold"
test "$(cat "$point/trial/id")" = trial_fixture
if [ "$(uname -s)" = Darwin ]; then
  COPYFILE_DISABLE=1 tar --no-xattrs -C "$point" -cf "$private/fixture.tar" fixture.json manifest.json trial
  (cd "$private" && shasum -a 256 fixture.tar >fixture.sha256)
else
  tar -C "$point" -cf "$private/fixture.tar" fixture.json manifest.json trial
  (cd "$private" && sha256sum fixture.tar >fixture.sha256)
fi
```

Keep the source stopped. Transfer only `fixture.tar` and `fixture.sha256` from
the printed source directory to the printed target directory over a trusted
channel. The checksum detects a damaged transfer. It cannot authenticate the
sender. On the isolated Linux target, verify the archive before extraction.

```sh
(cd "$private" && sha256sum --check --strict fixture.sha256)
mkdir "$private/incoming"
tar -C "$private/incoming" -xpf "$private/fixture.tar"
bun tests/fixtures/assistant-recovery.ts check "$private/incoming" "$private/target"
```

The checker refuses an existing target. It compares the complete byte image,
proves the installed writer binding refuses the copy, then exercises the test
composition with a new scripted provider. Expect `bots: 2` after replaying the
original acceptance of a second Bot. Both Bot records must match the source.
`methodReused: true` means the chat client selected the reviewed format for
Jit, withheld it from the second Bot and used it in the next report. Expect
one turn across retry and restart, the original skill pin, a revoked skill
and source, and a paused routine.
The fixture omits the optional GitHub connection ledger. The source and target
are disposable. Never substitute a real point. There is no production command
for releasing a machine binding or transferring live writer authority.

## Verify or roll back the assistant revision

Before a separately authorized rollout, identify the running unit from its current
MainPID and working directory. Compare its source manifest with the candidate,
including any changes since the last review. Stop on an unreviewed difference.
Pin the exact tested revision and keep the previous compatible release, verified
Codex and Code Mode host pair, dependency lock, desktop session revision and
protected state recovery point. Never package runtime data, credentials or
private evidence with source.

Use a disposable synthetic profile first. Verify the signed-in route is included
only, no paid fallback is available, an unauthorized client is refused, the
model picker preserves a manual choice, a generated file reads back, a stalled
turn can be paused and stopped, and takeover and hand-back preserve exclusive input.
After a permitted cutover, check the new process identity and release manifest,
readiness, retained records, pending cards and aggregate interruption stages.

For a rollback, stop new admission and drain or fence pending work. Reconcile
unknown actions against existing receipts and external observations. Never replay
a command, reuse a callback or restore an older approval. Switch only the single
writer to the previous compatible release after checking its supported store
contracts and VM session version. If it cannot open the current state, stay
parked and use the isolated recovery procedure. Never rewind live state to make
an older binary start. Repeat the readiness and control checks before resuming.
