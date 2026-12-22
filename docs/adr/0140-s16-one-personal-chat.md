---
status: implemented
date: 2026-12-16
scope: H16-R01, H16-R02, H16-R04, H16-R06, S16-AC01, S16-AC08, BOT16-01, DELEG16-01
---

# Jit coordinates help inside personal chat

## Owner direction

Let people describe the outcome they want to Jit. They should be able to use specialists without choosing a Bot, switching conversations or filling out a profile. Retain detailed controls for those who want them.

## Decision

This amends the explicit helper invocation in [ADR 0138](0138-s16-delegated-reads.md) and navigation in [ADR 0139](0139-s16-everyday-chat-and-settings.md). The permission and identity boundaries in [ADR 0088](0088-s16-persistent-bots-and-delegation.md) still apply.

- Start ordinary personal conversations with Jit. Keep the main navigation to new chat, search, files, recent conversations and settings. Put manual assistant management and other workspace tools in Settings under Advanced. Keep existing conversation bindings, groups, history and direct links.
- Use only the current unquoted request to offer coordination. Support ordinary requests in English and Thai, an explicit request for help and a direction to work alone. In an eligible, enrolled workspace the answering model decides whether a separate analysis would improve the result. Offering a tool adds no model turn. Prefer an eligible existing specialist for matching work. Temporary workers may use the parent's admitted reads under the same shared limits. Do not lend tools to peers or permit recursive delegation.
- Keep named sources, guest access, disclosure, account verification, billing and stop checks independent of helper selection. A child cannot expand the original task. The responsible Bot checks the contributions and answers once. Show actual progress in a collapsed summary with access to individual work, failures and stop controls. Never add a child to recent chats merely because it was assigned.
- For an ongoing responsibility or a request for a new specialist, Jit can choose a name and role and draft a card in the conversation. The exact card shows access before the owner confirms it. Acceptance adds a standing policy member. It does not start a schedule. Keep the owner in the original conversation after confirmation. A one-off assignment creates no permanent identity.
- The current grammar is a bounded way to offer host tools. It can miss paraphrases. Tool availability does not promise that every complex request uses a helper or that every recurring task needs a new Bot.

## Verification

Exercise direct replies and opt-outs, temporary reads, exact creation, peer reuse, child isolation, the phone and desktop views, reloading and settings navigation. Use isolated test stores and scripted providers by default. An explicitly authorized subscription check uses the existing included-only gates and keeps synthetic proposals outside the owner's directory.
