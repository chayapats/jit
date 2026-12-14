# H16-03 · Offline isolation probe

**Verdict on 2026-12-14 — live use unsupported.** This qualifies a narrow offline experiment on the [pinned Codex binary](../../third_party/codex/README.md). Neither the installed provider identity nor the real model catalog, billing, guest integration or resume path is qualified. The readiness function returns unavailable even for both known hashes. No route or production launcher is installed. Never infer permission to run from these observations.

## Reproduction

Use a disposable Linux x86-64 test context with explicit permission for a new KVM guest. The [launcher](../../ops/evidence/h16-isolation.sh) needs the official standalone Codex 0.177.4 layout, static BusyBox, cpio, bubblewrap, Bun and QEMU. It checks the input hashes, including the Ubuntu 7.0.0-44-generic kernel. The original run used QEMU 10.2.1, Bun 1.4.2 and the kernel from the Ubuntu amd64 package linux-image-7.0.0-44-generic version 7.0.0-44.44 (package SHA-256 b4f0f6cc3c75e77cb26666a37dff17133b9f299ae089342587a63dfe4d7320c0). Provision those separately. The probe downloads nothing.

~~~sh
H16_DISPOSABLE_VM=1 bash ops/evidence/h16-isolation.sh /path/to/verified/kernel
~~~

The launcher creates a new RAM-only guest with one vCPU and 768 MiB, a fresh controller home, private PID and network namespaces and no installed VM, state directory or credential mount. The guest has no default route. QEMU user networking restricts outbound traffic independently of guest root, with a single loopback forward into the guest. Even the controller's network namespace has no external interface. No account login, real provider traffic, public connectivity test or quota use. The outer deadline is 90 seconds. The disposable guest and its temporary files were removed after the run.

The [probe](../../ops/evidence/h16-isolation.ts) drives the official app-server through stdio using an isolated loopback Responses fixture. It reuses the real [profile and selection checks](../../src/s16/harness/isolation.ts). It does not drive the ChatGPT account check from #481. The experimental fields were inspected using the pinned CLI's generated schema. See the upstream [thread selection](https://github.com/openai/codex/blob/50c90d2e9294930c2a5ee77eb106498f1e2a096e/codex-rs/app-server-protocol/schema/typescript/v2/ThreadStartParams.ts) and [config schema](https://github.com/openai/codex/blob/50c90d2e9294930c2a5ee77eb106498f1e2a096e/codex-rs/core/config.schema.json). No new generated declarations were imported.

## Observations

| Case | Observation on the measured build |
| --- | --- |
| Empty environments alone | A shell call failed with no execution environment, but the model still saw shell, image, goal and user-input tools. Disabling shell and the other features still left user input until its own tool switch was disabled. |
| Interpretation with the complete profile | The thread reported empty environments and roots. Both model requests listed zero tools. An injected shell call returned unsupported. No project instructions reached the fixture. |
| Host tool only | The same empty selection and one explicit dynamic tool advertised only that tool. The app-server sent one callback and the fixed synthetic result reached the fixture. No host command was invoked. |
| Guest only | The app-server reported one selected guest, the expected working directory and root and ready status. Only shell and stdin tools appeared. A shell child printed the guest hostname, searched the guest marker, checked for controller-only files and wrote a proof. Guest serial independently reported that proof. Guest root also checked for missing controller files before starting the executor. |
| Conflicting workspace | The guest supplied an alternate model in project config and distinct instruction text. The selected model and supervised settings stayed fixed. Setting the project document limit to zero suppressed the guest instructions observed in the earlier control run. Hooks and plugins were disabled. |
| Loss | The guest terminated with exit code 0 before the fixture returned another shell invocation. No controller proof, second model request or command result appeared within 6.5 seconds. The probe then killed the provider process. This is a bounded observation of a stalled turn. Never wait for native failure to revoke access. |

Controller marker, instructions, synthetic provider file, policy and unrelated workspace sentinels retained their inode, access time and change time throughout the final run. Positive controls verified access-time updates. No controller proof or sentinel contents appeared in the model input. These observations cover the chosen paths only. They cannot establish arbitrary filesystem isolation.

## Remaining gates

- The fixture triggered a model-metadata fallback warning. Real model capabilities may include additional tools such as native patches. No native patch, resume, reconnect, real auth or provider-specific hosted tool is qualified. Refuse missing selections, unknown tools, unverified workspace roots and changed binaries. Start fresh only after new authorization.
- The experimental guest transport bypasses VM15's normal per-operation checks. Keep it offline. For a real integration, prefer the observed explicit dynamic callback with no native environment and narrowly scoped VM15 operations. Prove the exact tool inventory for the approved model and account first.
- The [deterministic suite](../../tests/h16-03.test.ts) exercises lease replacement, quota, workspace and transport loss, pending results and cancellation failure with a fake VM session. Installed process confinement, independent egress controls, lifecycle supervision, VM15 integration and revocation still need separate proof. The outer namespace in this experiment contains the entire fixture including QEMU. The provider reported a nested user-namespace warning there. Never use this launcher for real credentials.
