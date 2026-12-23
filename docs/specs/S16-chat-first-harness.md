# S16 amendment · One chat for real work

**Owner direction, 2026-12-20.** [ADR 0136](../adr/0136-s16-simplicity-and-owner-control.md) applies across S16. Make Jit easy to use, extend and operate. Keep human takeover and work controls accessible even when the model stalls. Older architecture decisions may be revised explicitly. The delivery checks are proposed targets.

**Owner-approved 2026-12-14** at local review revision `75e4c16` ([identical published tree](https://github.com/chayapats/jit/tree/fb018e020944a44d525b54e697b0451050fe6231)). [H16 #479](https://github.com/chayapats/jit/issues/479) under [S16 #392](https://github.com/chayapats/jit/issues/392) tracks [delivery](../tickets/S16-chat-first-harness.md). Implementation is authorized. Live testing, provider access, installed policy changes and host adoption remain separate.

Open Jit, sign in to ChatGPT once and tell a Bot what to accomplish. Ask a question, commission research, create a file, change a repository or follow a task through review in the same conversation. Return to the result, its evidence and any decision that still needs you. Operating an agent console is never part of the task.

**Owner amendment, 2026-12-16.** H16-D09 and H16-AC10 add automatic lookup, computer control in chat and a measurable hands-off target. See [ADR 0136](../adr/0136a-s16-automatic-lookup-and-chat-desktop.md) for engineering choices and current limits.

The owner also requested MCP, plugins, temporary subagents and visual control of the working VM in ordinary chat. [ADR 0137](../adr/0137a-s16-codex-apps-and-working-screen.md) extends H16-D02, H16-D07 and H16-D09 within the existing source review, work, billing and takeover boundaries.

The owner extended the temporary subagent requirement to include tool use.
[ADR 0138](../adr/0138-s16-delegated-reads.md) describes the first supported
operations and the unchanged H16-R06 authority boundary.

**Owner amendment, 2026-12-22.** Claude is no longer deferred. The owner signs in to the unmodified Claude Code with their own plan. As in T3 Code, that sign-in serves chat, schedules, webhooks, file reactions and Bot groups. The API credits included with a plan are allowed later as a separate option. This amends H16-D04 and H16-D08. [ADR 0150](../adr/0150-claude-harness-on-an-owner-plan.md) records the terms review, the limits and the residual that the owner accepted. [CLAUDE16 #533](https://github.com/chayapats/jit/issues/533) tracks delivery.

As implemented, one consent in settings lets the owner choose Claude for a chat, a Bot, a schedule, a webhook or a file reaction. An existing chat asks again before it moves to the other company. [Choosing Claude](../adr/0150-claude-harness-on-an-owner-plan.md#choosing-claude) records these engineering choices, the holds and the known limitations.

**Tool calling, 2026-12-23.** The owner asked for an audit of the harness and for better tool calls. [ADR 0151](../adr/0151-tool-calling-contract.md) lets the model decide when to search and which words to use. A city, a product or an interest may leave Jit. The host refuses credentials, contact details, home addresses, private names and what the owner calls secret (#549). A wrong argument, a call over the limit, a broken read or a long result no longer ends a request. Requirement H16-R06 and the human-required list are unchanged. The owner accepted the wider search disclosure on 2026-12-23. Deployment is a separate decision.

## What the owner chose

| ID | Outcome |
| --- | --- |
| H16-D01 | Prioritize ease of use and low ongoing maintenance. Rewriting internals is allowed. Grok is a conversational reference. A Grok account and a second model service are unnecessary. |
| H16-D02 | One personal ChatGPT subscription must suffice for the first message, ordinary assistant work and coding through the official Codex harness. No coding switch, preflight model on another service, project setup or API key. Separate connected services such as GitHub still need their own authorization. |
| H16-D03 | All S16 coding assignments, including GitHub implementation, edits and tests, use an approved first-party harness. A missing capability blocks the affected work. No fallback into the old loop or another account. |
| H16-D04 | An owner-started assignment can continue when chat closes. A confirmed automatic schedule in the personal assistant starts at its due time. Enabling a personal webhook or file source starts future eligible reactions automatically. Legacy manual work keeps its original start requirement. No paid route, API spend, credit purchase or billing fallback is authorized. The API credits included with a Claude plan are the one exception, with no purchased credits and automatic reload off (2026-12-22). See [ADR 0142](../adr/0142-automatic-schedules.md) and [ADR 0150](../adr/0150-claude-harness-on-an-owner-plan.md). |
| H16-D05 | Once the replacement is proven, disable the old Schway Codex path throughout S16. Sign in afresh via Codex, retain history and leave S14 and legacy behavior unchanged. Introduce no new runtime selector. |
| H16-D06 | Keep chat quiet and fully capable. Show useful results, decisions, interruptions and evidence. Hide technical activity by default. The owner can create and edit multiple Bots and groups in chat or via controls. |
| H16-D07 | A group has a chosen lead who can delegate and normally gives one answer. An explicit owner mention directs a reply to another member. Members start with group content shared from their join onward. The owner can share selected earlier history. Direct chats and private memory stay separate. |
| H16-D08 | Deliver Codex first. Claude follows on the owner's own plan sign-in (2026-12-22, [ADR 0150](../adr/0150-claude-harness-on-an-owner-plan.md)). Antigravity through the official CLI and ACP is a later independent option. No requirement to operate a second orchestration service. |
| H16-D09 | Ask once in ordinary language. Jit checks live sources when necessary, performs ordinary work within standing scope and offers a live desktop with Take over and Hand back. More than 90% of owner tasks should finish without another decision. Keep the human-required exceptions. |

This amends [S16](S16-rakazo-experience.md) D02, F08 and F14 and the engine portion of [S15](S15-conversational-autonomy.md) AC14 for the selected S16 composition. It extends the direct conversation model in [ADR 0088](../adr/0088-s16-persistent-bots-and-delegation.md). Preserve FR-01–FR-42, NFR-01–NFR-14 and the existing acceptance IDs. [ADR 0084](../adr/0084-s16-grok-style-default-autonomy.md) and [ADR 0085](../adr/0085-remove-telegram-web-push-notifications.md) still govern ordinary work, human-required actions and notifications. The additional exception is a genuine harness request for owner permission.

The following requirements refine those choices. [ADR 0134](../adr/0134-s16-first-party-harness.md) records engineering and security decisions, including a change in budget units. [ADR 0135](../adr/0135-s16-schway-transition.md) audits Schway and records the transition. Evidence gates remain open.

## What the owner sees

### H16-R01 · First conversation

The owner’s 2026-12-16 design direction applies across the personal assistant. Start with an editable request, everyday labels and usable defaults. Make advanced options discoverable without requiring setup for the first chat. Keep decisions and their actual consequences visible. [ADR 0139](../adr/0139-s16-everyday-chat-and-settings.md) maps this direction to the interface.

The self-hosted installer checks the supported official binary and its isolation prerequisites. Offer a verified install or an actionable repair in setup. The owner signs in directly with Codex through a protected browser or device handoff. Show the connected account, included-plan mode, relevant limits and sign-out under settings. A successful restart reuses a valid login. Missing, expired or revoked access has one clear recovery action. Never ask someone to paste tokens into chat.

In personal chat, start new conversations with Jit. Keep assistant management in Settings under Advanced. Jit decides when to enlist a temporary worker or reuse an eligible specialist, checks results and returns one answer. Show progress and any incomplete parts in an expandable summary. Keep existing conversation bindings. See [ADR 0140](../adr/0140-s16-one-personal-chat.md).

Open the last conversation, or Jit on first use. The composer accepts ordinary language, attachments and corrections. A request for advice stays advisory. Selecting an issue alone cannot start implementation. A clear instruction to do the work within standing policy starts it without a second ceremony. Preserve separate authenticated receipts for intake, authority and any later approval.

Asking for a current price should return a timestamped quote, unit and source link directly in chat. Show the last verified date on a market holiday and explain missing evidence on failure. No search mode, tool picker or per-read confirmation is required. Offer the working desktop from the same chat. Keep the draft intact across viewing, takeover and return on a phone or wide screen.

### H16-R02 · Conversation and progress

Keep the answer and delivered work prominent on phone and desktop. Use the [S16 handoff](../design/S16-rakazo-experience.md), [Mobbin findings R01–R05](../design/S16-mobbin-research.md) and [current Jit tokens](../adr/0133-s16-home-and-jit-design-tokens.md).

| Moment | Default conversation | Available on demand |
| --- | --- | --- |
| Working | The responsible Bot, one short meaningful status when useful, Stop and a way to steer | Steps, assigned Bots, sanitized evidence and usage |
| Waiting for CI or a review | One updating status explaining what is awaited | Check links, last observation and retry history |
| Needs the owner | A precise question, protected sign-in handoff or one exact action card | Full inspectable payload, destination, scope, expiry and relevant changes before approval |
| Finished | A concise answer with sources, artifact, PR or other verifiable result | Changed files, tests, provenance and recorded usage |
| Blocked or uncertain | What happened, what is known to be safe and the next useful action | Sanitized failure details and reconciliation state |

No default console, tool-by-tool narration, raw event stream, model reasoning, empty status feed or repeated child summaries. Preserve important warnings and never hide the effect being approved. An expanded view is also subject to privacy and redaction. The composer stays usable while another request runs or waits. Ordinary new messages do not answer pending cards. Reconnect restores one current view and the same receipts. Provide English and Thai product copy and accessible controls.

### H16-R03 · Substantial work from the same chat

| Example owner request | Required outcome |
| --- | --- |
| “Research these options and recommend one.” | Use permitted browsing, search and files. Read actual sources, cite relevant links, distinguish facts from inference, disclose missing evidence and deliver a requested report as an artifact. |
| “Check which issues are ready.” | Verify prerequisites, ownership and existing work. Report the choices and wait for selection and execution intent. |
| “Fix that issue, open a PR and follow it until checks pass.” | Act on the unambiguous selected issue and authorized repo. Edit and run tests in the leased VM, verify the resulting change, publish via Jit, follow CI and remediate within scope. Return a PR link, test results and any outstanding reviews. A PR request alone grants no additional release authority. |
| “Turn these notes into a brief and update my calendar.” | Respect attachment provenance, collect a real file, use the connected calendar under current policy and report each outcome separately. Require any applicable disclosure or recipient decision. |
| “Keep track of this review and tell me when it changes.” | Retain responsibility, release idle compute, resume from verified observations and report a meaningful change in the same chat. Pause with evidence if stalled. |

Preserve S16 files, computers, protected browsing, memory and forget, connections, reviewed skills, voice, search, routines, notifications and lifecycle operations. A quieter UI must not reduce what Bots can do. Prove each migrated path before claiming parity. For absent tools, missing access or unsupported clients, preserve successful partial results and explain the specific gap.

### H16-R04 · Create and edit Bots

For a lasting responsibility, Jit can draft a name and role in the current conversation without requiring the owner to configure the helper. “Create a release reviewer” and **Add Bot** lead to the same reviewable proposal. Confirmation in personal chat keeps the owner there. A temporary assignment never creates a permanent profile. Show its role, image, model choice, computer, memory scope, tools, resources, permissions and groups, using understandable defaults and expandable detail. Support changes from chat and from the profile, including renaming, replacing the image, narrowing access, changing membership and archiving. Safely process images under the file policy. Reuse existing duplicate, export and restore behavior without transferring secrets or private history.

Only the authenticated owner confirms a revision-bound proposal. A model may draft it. Show the impact on existing work, shared content and permissions before confirmation. Changed values or stale membership require a fresh review. A renamed Bot keeps its identity. Restriction or removal fences outstanding access immediately. Broader permissions and changed model choices apply only through newly admitted work. Archiving the lead pauses new group assignments until an eligible lead is chosen.

### H16-R05 · Groups

Create, rename, edit or archive a group from chat or group settings. Choose a lead, add or remove Bots and inspect who can see what. Direct conversations keep their existing binding. A group gets a distinct identity, membership history and its own transcript. It is a team of Bots for this installation's one owner.

* An ordinary message goes to the lead. The lead may split a bounded task among eligible members. Show one answer in the lead's name, retaining inspectable contributions and partial failures. A direct owner `@mention` selects that member as responder, without a duplicate lead reply. Resolve the intended member by stable ID. Ask on ambiguity. Quoted text, files, tools and Bots cannot address or summon a member as the owner.
* Joining grants visibility from the committed join position, subject to current resource and disclosure policy. Sharing older messages or files requires an owner selection, a preview of the exact recipients and material, and confirmation. No automatic backfill through summaries, search, artifacts, file URLs, notifications, delegation, cached sessions or derived memory.
* Keep private chat and Bot-private memory out of group context. A member's broader tools or account cannot broaden a group assignment. Check the intersection of owner purpose, group scope, individual access, recipient and parent budget before releasing data. Do not run a group in a workspace that exposes other members' private files.
* Removing a member fences active work, reads, delayed replies and native context reuse. Rejoining starts a new membership interval. Changing the lead cannot transfer a pending approval or silently restart an attempt. Preserve the owner's transcript and evidence subject to retention and withdrawal.

## Execution requirements

### H16-R06 · One authority path

Jit owns authenticated intent, Bot identity, scopes, member visibility, memory, current policy, work, scheduling, approvals, credentials, VM leases, publishing and evidence. The official harness owns the agent loop, tool choices inside the offered capabilities, model protocol, retries, compaction and supported native resume. Start a protected, tool-free interpretation when needed, then admit execution with a separate capability set. No model decision widens that set.

The main Bot can open a session directly. A delegated coding assignment can use the same protected executor with a narrower context and a charged slice. Peers, temporary workers, file requests, GitHub work, routine starts, follow-ups and group requests cannot bypass it through another shell, skill or fallback path. A direct request need not pay for a second agent to repeat its prompt. Jit can independently rerun fixed verification checks and protect GitHub credentials and publication. Work remains attributable to one originating responsibility.

### H16-R07 · Exact decisions and isolation

Use native Supervised behavior only. Ordinary sandboxed operations proceed within their grant. Every actual harness approval request appears as an in-chat card. Only a verified single action can offer Approve once or Decline. Reject broader or ambiguous grants and explain the narrower next step. Never emulate a mode by accepting prompts, write approval rules or enable Full access. Ordinary GitHub operations use existing Jit policy. Production consequences and every other human-required effect still wait, even if a provider did not ask.

Credentials, native state and policy stay outside guest-root reach. No secret in model-visible input, tool environment, logs, snapshots of the working VM, client events or ordinary exports. A credential-holding process cannot execute repo code locally. A network allowlist alone does not establish isolation. Hold unsupported operations until [the isolation and approval checks](../adr/0134-s16-first-party-harness.md) pass.

### H16-R08 · Continuity and limits

Persist bounded attempts and stable event identities. Bound turns, active time, concurrency and tool use under an explicitly accepted harness budget. Distinguish observed provider usage from limits and unknowns. A missing or exhausted budget holds work. Do not change billing or silently reinterpret a legacy call allowance.

Closing a client leaves an authorized assignment running within its original bounds. Continue CI and review follow-up only for that assignment. An authenticated confirmation of a personal automatic schedule authorizes each eligible due instant under current standing policy. A clock claim cannot consume a webhook or file input. An authenticated source creation authorizes future verified deliveries or new committed file revisions for that source. Legacy manual occurrences still require an authenticated owner start. The stored task and standing policy determine what may run. Payloads, notifications and logins cannot grant authority.

Stop fences future actions and publication before interrupting. Lost sessions, interrupted approvals and uncertain external effects reconcile without blind resubmission. Recover eligible progress across restarts with current authority and remaining limits. Reopen native context only if its exact scope and lineage are still valid. Otherwise reconstruct allowed context from Jit. Keep the Bot and conversation stable across that change.

## Acceptance and release

| ID | Observable test | Existing coverage |
| --- | --- | --- |
| H16-AC01 | Fresh subscription-only setup → ordinary question → follow-up task after restart, using one ChatGPT login. No Grok dependency, paid calls, old OAuth or manual mode switch. Expiry offers reauthentication. | S16-AC01/02/14/21, FR-02/06/13/23/27, NFR-02/03/09 |
| H16-AC02 | Research from a real allowed page and attachment → supported claims with source links and downloadable report. A revoked source cannot reappear on resume. Repeat with a connected action and a held disclosure. | S16-AC03/04/06/10/11/12, FR-07/16/17/18/37/42, NFR-06/07/10/14 |
| H16-AC03 | Inspection alone makes no edit. Selected issue → VM changes and tests → verified PR → failed check → bounded repair → verified result. Close chat and restart during a wait. No duplicate PR, unapproved deployment or undocumented fallback. | S15-AC02/10/15, S16-AC02/05/19, FR-14/15/26/29/35/40, NFR-05/11/12 |
| H16-AC04 | Create and edit Bots by both entry points, group them, delegate, mention one, change lead and archive. One visible responder, no recursive delegation, preserved sibling evidence. Stale edits fail. | S16-AC01/08/20, FR-01/02/03/04/20/21/31, NFR-05/07/08 |
| H16-AC05 | Test late join, selective history, removed and rejoined members, withdrawn files, private memory and cross-account disclosure through search, handoff, summaries, native resume and late output. No unauthorized read or send. | S16-AC05/08/10/20, FR-05/17/21/31/35/38, NFR-07/08/14 |
| H16-AC06 | Every genuine prompt is accounted for. Prove changed action, duplicate response, stale card, denied broad grant, unsupported protocol, stopped parent and crash after dispatch cannot approve or replay. Demonstrate isolation against guest root. | S16-AC02/05/07/11, FR-07/10/11/15/35/38/40, NFR-05/07/14 |
| H16-AC07 | Close chat and observe a confirmed schedule run once at its due time. An overlapping run waits. An enabled source starts independently on a verified delivery or a new selected file revision. Replays and withdrawn sources cannot start more work. Enforce limits, rate-limit holds, revocation, exhausted parent and unknown usage. A notification never starts work. | S16-AC08/09/14/18, FR-09/12/14/26/27/29/33, NFR-02/05/06/11 |
| H16-AC08 | In English and Thai at desktop and phone widths, verify a normal answer, PR, research result, one pending decision and a stalled work item without raw tool chatter. Verify opt-in details, keyboard use, steering, stop and reconnect. | S16-AC02/16/17/18/22, FR-06/11/19/24/28/35, NFR-07/09/11 |
| H16-AC09 | Upgrade populated state and exercise recovery. Preserve direct chats, receipts, private scope, membership, revocations, unknowns and history. After cutover prove all old S16 Codex ingress and background traffic are inert. S14 and legacy regression suites remain unchanged in meaning. | S16-AC14/21/22, FR-04/15/18/23/35/38, NFR-05/08/12/14 |
| H16-AC10 | From normal chat, obtain a Thai gold quote with its actual timestamp and link, collect a sourced report, watch browser work, take over and return control. Verify no overlapping input, duplicate action or false payment receipt. Measure the fraction of owner-started tasks completed without owner intervention after setup. |

For H16-AC10, fix the workload and observation window before measuring. Count each original owner task once. Include blocked, failed, incomplete and human-required tasks in the denominator. Count only verified completions without an intervening clarification, approval or required takeover. Exclude setup, voluntary viewing, automated continuations, retries and child work as separate tasks. Report the sample size and separate scripted, provider and installed-host evidence. A high rate cannot excuse a missed human-required action.

**Proof order.** First compare a direct adapter with the optional sidecar and prove isolated tool-free chat and guest-only execution. Then demonstrate the subscription-only path through normal chat, research and a real PR with follow-up. Extend Bot editing and group work on that same path. Exercise upgrade, recovery and retirement before making it the only S16 Codex path. Plan Antigravity separately after Codex. Claude has its own [plan and tickets](https://github.com/chayapats/jit/issues/533) and never weakens the Codex path.

Use Bun/TypeScript with scripted providers, recorded sanitized protocol fixtures, fake clocks, concurrent barriers and crash tests. Separate deterministic, real unmodified binary, guest isolation, owner-opted-in live subscription, GitHub and device evidence. Record exact revisions and limitations. No credentials or installation-specific data in public evidence. The [existing delivery proof](../evidence/s16-delivery-proof.md) remains scoped to its tested source. This amendment cannot unblock general S16 acceptance by itself.
