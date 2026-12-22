---
status: owner direction confirmed, bounded implementation
date: 2026-12-16
scope: DELEG16-01, H16-D07, H16-R06, S16-AC08
---

# Tool use by temporary Codex helpers

The owner wants subagents to use tools. This amends the analysis-only restriction
in [ADR 0137a](0137a-s16-codex-apps-and-working-screen.md). Jit keeps the parent
responsible for admission, disclosure, effects, the final answer and stopping work.

## Decision

- In direct workspace chat, an explicit request for a helper can offer local
  arithmetic and safe reads. A live parent tool call sponsors the assignment.
  Check the same Bot, model binding, read access, resources, current policy
  and source ancestry. Do not copy history, memory or account credentials.
- A public helper can search the screened owner topic, open indexed sources
  and find text. Share the source index with the waiting parent. Avoid a third
  concurrent provider by using the public reader for additional searches.
  Assignment text and models cannot supply arbitrary queries or URLs.
- A named reviewed service or plugin can lend admitted reads. Workspace
  inspection borrows the parent's existing guest session for ls, read, find
  and grep. Do not forward shell, edits, scripts, desktop input, approvals
  or delegation. Peer Bots and group conversations keep their narrower rules.
- An assistant host must explicitly provide a read budget. Charge the root
  work before dispatch. Bound one helper to at most five tools, one turn,
  60 seconds and its remaining CHAT allocation. Journal each invocation on
  the child. Refuse an excess request before dispatch and allow the helper to
  summarize existing evidence within its time and byte limits. A further
  attempt stops the run. Isolated search and tool-free analysts keep their original limits.
  Recheck the waiting parent before and after reads. A cancelled or finished
  assignment cannot recover access from an earlier callback.

The live desktop test uses a temporary full-screen target in the enrolled guest.
Only verified test pixels may reach the provider. Confirm the guest's changed
pixels independently of the answer and restore the original idle state.
