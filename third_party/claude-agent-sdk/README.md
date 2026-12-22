# Claude Agent SDK dependency

A host that runs Claude needs `@anthropic-ai/claude-agent-sdk` 0.3.348 from the npm registry.
[package.json](package.json) and [bun.lock](bun.lock) in this folder pin it.
© Anthropic PBC. All rights reserved. Use is subject to
[Anthropic's legal agreements](https://code.claude.com/docs/en/legal-and-compliance). It is not open source.
Never copy, patch or redistribute it in this repository or in a Jit release. Each host downloads it from the registry.

## Why it is not a dependency of Jit itself

An installed Jit accepts an upgrade only when the new release has the same lockfile and dependency tree
([ADR 0128](../../docs/adr/0128-s16-installed-upgrade-with-original-host-binding.md)). A new entry in the root
`bun.lock` would stop every installed host from upgrading. The SDK therefore belongs to the Claude host, next to the
Claude Code executable. A host without Claude never downloads it.

## Installation

`jit claude` ([operator guide](../../ops/assistant/OPERATIONS.md#claude-optional)) copies both files to
`BASE/claude/<version>` and runs:

```sh
bun install --frozen-lockfile --production --ignore-scripts --omit=optional --omit=peer
```

This adds one 5 MB package. The two `--omit` flags matter:

- The optional packages each hold a Claude Code executable of about 320 MB. The owner installs Claude Code from
  Anthropic instead, and Jit runs that unmodified file.
- The peer packages `@anthropic-ai/sdk`, `@modelcontextprotocol/sdk` and `zod` only add types and helpers that Jit
  does not use. `sdk.mjs` includes what it needs at run time.

`loadClaudeSdk` checks the SHA-256 of `sdk.mjs` before it loads the file.

## The matched pair

SDK 0.3.348 and Claude Code 2.1.348 are one reviewed pair. `manifest.json` in the SDK package holds Anthropic's
SHA-256 for each executable. `src/s16/harness/claude-launch.ts` keeps the Linux values, and a test compares them
with that file. To update, change both versions and the hash in `src/s16/harness/claude-sdk.ts` together, rerun the
offline checks in `tests/claude16-01.live.test.ts` and `tests/claude16-02.live.test.ts` with the new executable, then review the changed arguments and
messages.
