# Claude Agent SDK dependency

Jit depends on `@anthropic-ai/claude-agent-sdk` 0.3.348 from the npm registry, pinned in `bun.lock`.
© Anthropic PBC. All rights reserved. Use is subject to
[Anthropic's legal agreements](https://code.claude.com/docs/en/legal-and-compliance). It is not open source.
Never copy, patch or redistribute it in this repository or in a Jit release. A Jit release lists the dependency,
and each installation downloads it from the registry.

## What Jit does not install

[not-installed](not-installed/package.json) is an empty stand-in. The `overrides` in `package.json` point these
packages at it, so an installation adds one 5 MB package and nothing else.

- The eight `@anthropic-ai/claude-agent-sdk-<platform>` packages. Each one holds a Claude Code executable of about
  320 MB. The owner installs Claude Code from Anthropic instead, and Jit runs that unmodified file.
- `@anthropic-ai/sdk`, `@modelcontextprotocol/sdk` and `zod`. The SDK's main entry point includes what it needs at
  run time. These packages only add types and helpers that Jit does not use.

## The matched pair

SDK 0.3.348 and Claude Code 2.1.348 are one reviewed pair. `manifest.json` in the SDK package holds Anthropic's
SHA-256 for each executable. `src/s16/harness/claude-launch.ts` keeps the Linux values, and a test compares them
with that file. To update, change both versions together, rerun the offline checks in
`tests/claude16-01.live.test.ts` with the new executable, then review the changed arguments and messages.
