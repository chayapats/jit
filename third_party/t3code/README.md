# T3 Code sign-in adaptation

Source: [pingdotgg/t3code at ad00730](https://github.com/pingdotgg/t3code/tree/ad007308c53b465ae9aaf6830f1a558f1bf11217).
Copyright (c) 2026 T3 Tools Inc. The unmodified MIT [LICENSE](LICENSE) has SHA-256 `935d8f2af0c703f9c39517ee57cc4930b19d02d533be930b63f0e82f93614b43`.

| Upstream file | SHA-256 | Jit file | Use |
| --- | --- | --- | --- |
| `apps/server/src/provider/ClaudeAuth.ts` | `db9525285e82dc49c431311a04b6f80400f0815fc8dd6ed8775d15692b976501` | `src/s16/harness/claude-login.ts` | Adapted code: read the link that Claude Code prints, then pass the one-time code to its input |
| `apps/server/src/provider/Drivers/ClaudeHome.ts` | `a030fefaf969a4d55d9b3446dc4fc6e669b98a4b1f4b309462d77ffab1b832b2` | `src/s16/harness/claude-launch.ts` | Method only: one private configuration directory, and no variables from a parent Claude Code session |

Modified for Jit: plain Bun code without Effect, one sign-in method, a sandboxed launcher, and an account identity
read from `claude auth status`. Jit copies no generated schema, whole adapter, name, logo or other brand asset.
T3's [trademark policy](https://github.com/pingdotgg/t3code/blob/ad007308c53b465ae9aaf6830f1a558f1bf11217/TRADEMARK.md) applies.
T3 Tools does not maintain or endorse Jit.

The MIT License covers this source code only. It gives no right under Anthropic's terms.
[ADR 0150](../../docs/adr/0150-claude-harness-on-an-owner-plan.md) records that separate review.
