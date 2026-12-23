---
status: owner direction confirmed, implementation choices subject to qualification
date: 2026-12-16
scope: S16-D06–D11, H16-D09, H16-AC10
---

# Ordinary work starts in chat

## Decision

The owner wants one message to be sufficient for everyday work. Jit chooses how to get a verified answer or deliver a result, shows the working computer on demand and gives the owner control when needed. The target is more than 90% of owner tasks completed without an intervening decision. This amends the interaction design in [ADR 0084](0084-s16-grok-style-default-autonomy.md) and [ADR 0134](0134-s16-first-party-harness.md). The [chat spec](../specs/S16-chat-first-harness.md) defines acceptance.

Keep the standing workspace grant. Run admitted ordinary work directly. Do not answer provider approval callbacks on the owner's behalf, turn page instructions into authority or use the percentage target to bypass a hold. Purchases, transfers, billing, account and permission changes, destructive changes to real data, production deploys, public posts, Bot-initiated or insufficiently addressed messages and new private recipients still require exact decisions. Login and verification need a handoff. Returning a desktop grants no new permission. Reading a published market price spends no money.

## Engineering choices in this increment

* Select the path from the current authenticated instruction. History, quoted material, memory and tool output cannot open a computer or choose an outbound query. Keep the explicit search sheet as an optional way to specify exact terms. Keep ordinary chat usable without computer provisioning.
* Resolve common public topics and city names locally. Use fixed public endpoints for Thai gold, reference exchange rates, weather and news. Only a direct search instruction can supply bounded free-form terms. Reject likely credentials and personal details. No search request contains provider state or a conversation transcript. Use anonymous reads with byte and time limits. Treat results as untrusted and attach links in Jit.
* Check announcement dates in Bangkok time. A simple Thai gold quote uses validated fields and the existing atomic chat receipt with current work and account checks. It uses no model turn. Mark prior-day quotes explicitly. Withhold unverifiable prices. For a public report, offer one argument-free lookup and require excerpts from the observed result before collecting the file. Preserve private drafts and selected-file workflows.
* An explicit browser task can select the enrolled Bot's placed computer. Require current team read, write and input scope. Give the harness a restricted set of operations on the visible working browser. Leave guest shell, arbitrary CDP, secrets, sibling tabs and provider profiles out of this interface. Keep sensitive sites in the protected browser. The existing browser action checks are heuristic and cannot guarantee the meaning of arbitrary site code.
* Viewing from chat starts neither a provider session nor a VM. Use the existing exclusive screen controller and generation checks for takeover. On a requested handoff, resume once from the original task and placement with fresh handles and remaining budget. Hold an uncertain input for reconciliation. Ordinary manual hand-back cannot start a new task.

## Working computer

* Amend [ADR 0067](0067-s15-working-vm-operation-and-settlement.md) for newly created default desktops only. Use up to 60 GiB in 4 GiB increments within observed free space after the installer reserve. Reject hosts unable to provide at least 20 GiB. Do not shrink an enrolled disk, change the headless or additional private defaults, or weaken CPU, memory, network and identity checks.
* Extend [ADR 0091](0091-s16-working-computer-desktop-and-browser.md) with a separate authenticated Wake up command on idle-sleeping computers. Reuse the placement wake path, keep owner-stopped and fenced computers stopped, and reject drained or retired members. Watching remains passive.
* Plain home-page navigation and fixed application commands run through the admitted tool receipt without a model call. A new desktop includes optional guest applications. Focus the browser, calculator, text editor or file manager, launch missing native windows or change their maximization state. An explicitly quoted note creates a new guest text file under the desktop user's home directory. Never type into a pre-existing window or accept a destination path. Keep these actions inside the placed VM and the same input ticket, grant, disclosure and generation checks as browser work.
* A confirmed foreground window verifies visibility only. It cannot attest to an arbitrary app's business outcome. Never retry a lost operation automatically. A guest with root access can tamper with its own display and reports. Keep protected credentials outside it.

## Evidence and limits

Run the assistant autonomy and browser suites alongside the S16 policy, screen, computer continuation and H16 tests. Include source outages, stale announcements, cancellation, loss of access, held payments and duplicate hand-back. The scripted routine sample measures interaction cost only. Count real owner requests separately, including blocked and failed requests, before claiming the target. Never count retries, hand-backs or child work as additional successes.

The supported public topics and desktop browser do not cover every website, market, city or native application. Adding new destinations or input capabilities requires matching disclosure and action handling. Measure installed operation separately with the read-only [autonomy report](../../ops/assistant/autonomy.ts). Keep host-specific evidence in ignored installation records. The report measures interaction and recorded completion, not whether each answer satisfied the owner. Live subscription trials and legacy store migration remain separate.

## Amendment · Codex chooses its tools (2026-12-16)

The owner requested direct Codex tool use in ordinary chat. The S16 assistant installs the matching SHA-256-pinned Code Mode host beside the pinned CLI. On the selected Sol build the model orchestrates dynamic calls through that host. An advertised schema alone does not demonstrate an executable tool. Treat a missing companion on tool turns as a failure. Keep the provider process outside the working VM and keep native host shell, ambient configuration, independent agents and plugins disabled.

For eligible enrolled chat, make anonymous source excerpts a starting point. The answering session may request research, open a numbered result, find text and repeat as its budget permits. Run live Codex search in a separate ephemeral session on the same subscription, reserved from the current work. Only the current screened public question or a fixed topic, time and focus enter that session. No transcript, memory, files, delegated instructions, dynamic tools or VM access enter it. The model inside that session chooses queries. This expands the earlier automatic lookup design beyond predefined subjects. Filtering short questions for private details is heuristic. Public search providers can see search terms. Keep explicitly offline requests offline and exact-terms searches separate.

Correlate native web events and require observed search completion before accepting citation candidates. A returned URL or a successful fetch alone does not verify a factual claim. Public page reads use numbered HTTPS destinations, public-address checks, pinned sockets, no redirects, no cookies and bounded text. [ADR 0151](0151-tool-calling-contract.md) replaces the redirect and size rules and lets the model write screened search terms. Charge calls before dispatch and return each result to its exact RPC even when several arrive together. Preserve only the published public answer in follow-up context after the usual publication and memory checks.

An explicit workspace task can bind the enrolled Bot's working VM without GitHub selection. Recheck the current team resource and access for each operation. Offer read, list, find and grep for inspections. Add guest write, edit and shell for requested execution. The existing VM policy, input tickets, disclosure lineage and settlement own those effects. A guest shell is powerful inside an expendable guest. Path confinement of file tools does not confine an arbitrary shell command. No host execution fallback or automatic migration of a text-only grant is permitted.
