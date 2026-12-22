---
status: owner direction confirmed, bounded implementation
date: 2026-12-16
scope: H16-D02, H16-D07, H16-D09, H16-AC10, CONN16-01, SKILL16-01, DELEG16-01, DESK16-01
---

# Codex apps, plugins, delegated analysis and working-screen input

The owner requested MCP, plugins, subagents and computer use from ordinary Jit chat.
[ADR 0134](0134-s16-first-party-harness.md) governs inference and billing.
[ADR 0136a](0136a-s16-automatic-lookup-and-chat-desktop.md) and the existing Jit
authority, disclosure, work and takeover contracts remain in force.

## Decision

- Discover the signed-in account's ChatGPT tools and enabled curated plugins with
  an isolated Codex app-server. It has a read-only ephemeral thread, no working
  environment and no inference turns. Only the broker can issue its MCP and plugin
  requests. Reject approval prompts. Keep the regular inference process isolated
  from ambient tools, login state in other applications and host configuration.
- Show the owner app names, counts and plugin availability. Choosing an app opens
  a tool review. The reserved codex-apps.invalid address identifies an internal
  source and is never a network destination. Bind review to the account, connection
  identifiers, plugin version and tool schemas. Recheck on open. Revoke or hold
  changed sources. A managed write requires the exact Jit action card.
- Resolve explicitly named packages and connections before public retrieval. Page
  large read catalogs through mcp_catalog and mcp_read. Preserve the original
  schema checks and disclosure controls. A curated skill is untrusted reference
  material. An executable Jit package requires separate review, a specific run
  request and the working computer.
- Direct chat can commission a temporary Codex analyst. A live parent and its
  assignment pin are required. The analyst receives assignment text without
  history, memory or further delegation. The owner's subsequent tool request
  extends this decision through [ADR 0138](0138-s16-delegated-reads.md).
  Charge both attempts to the same included-use budget, with one concurrent child slot.
- An explicit working-screen instruction may send bounded JPEG observations to
  the selected image-capable Codex model. Takeover, placement or a changed
  screen invalidates pending input. Each requested action kind can consume one
  fresh frame. Require a final observation. Do not journal pixels as text.
  Only the working VM participates. Keep sensitive sites and sign-in out of
  this path. Do not control the host desktop.

## Scope and verification

This does not install a marketplace plugin, grant access to a connected service,
import a T3 tool server or create a separate spending route. Availability varies
with the account, model, review and placement. Tool counts describe discovery,
not successful execution or blanket permission. Scripted coverage includes
catalog drift, plugin revocation, delegated scope, stale input and owner review
in Chromium and WebKit. Live tests require owner authorization and the existing
included-only subscription. Use generated test screens and public read targets
for verification without disclosing the owner's desktop or private content.
