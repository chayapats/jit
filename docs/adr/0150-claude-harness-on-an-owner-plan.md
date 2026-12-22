---
status: accepted by the owner on 2026-12-22, implemented and checked live on one installed host, decision to keep the lane on is open
date: 2026-12-22
scope: S16 H16-D02/D03/D04/D08, H16-R02/R03/R06/R07/R08, H16-AC01/06/07
---

# Run Claude in Jit on the owner's own plan

## Decision

Add Claude as a second provider behind the [session contract of ADR 0134](0134-s16-first-party-harness.md). Jit runs the owner's own unmodified Claude Code through the Claude Agent SDK. The owner decided on 2026-12-22:

1. The deferral of Claude in H16-D08 ends. Anthropic is an accepted model recipient. Each conversation still needs its own recipient review before the first message.
2. The plan sign-in comes first. Use the method of [T3 Code](https://github.com/pingdotgg/t3code/tree/ad007308c53b465ae9aaf6830f1a558f1bf11217).
3. The plan sign-in serves the same work as in T3 Code: chat, schedules, webhooks, file reactions and Bot groups. See [Automatic work](#automatic-work).
4. The API credits included with a plan are allowed later, as a separate option. Purchased credits stay excluded, with automatic reload off. This amends H16-D04. No current work needs this option.

The owner chooses Claude for each chat, schedule, webhook, file reaction or group. Jit never changes that choice, and never falls back between Claude and Codex or from the plan to API credits. When the plan is used up, the work holds until the reported reset. [Choosing Claude](#choosing-claude) describes how this works in Jit.

## Sign-in

T3 Code runs `claude auth login`, shows the printed Anthropic link and passes the one-time code back to that process. Jit does the same:

1. Jit starts the unmodified `claude auth login --claudeai` in the provider sandbox, with a private configuration directory.
2. The settings page shows the link that Claude Code printed. Jit accepts only HTTPS links on Anthropic's own hosts. The owner signs in on Anthropic's page.
3. The owner pastes the one-time code from that page. Jit writes it once to the input of the same process and does not store or log it.
4. Claude Code exchanges the code with Anthropic and keeps the result. Jit then reads `claude auth status --json`.

Jit never receives, reads, copies or stores a Claude credential or session token. Protected state holds a scoped digest of the account and a revision. Signing out runs `claude auth logout`. [Provenance and the MIT notice](../../third_party/t3code/README.md) name the adapted source.

## Automatic work

The first draft of this record kept automatic and group work on Codex, because the Consumer Terms restrict automated access. The owner asked how T3 Code handles this, and to do the same.

T3 Code has no separate rule. A scheduled task or webhook stores the chosen model and starts a normal thread with it ([ScheduledTaskService.ts](https://github.com/pingdotgg/t3code/blob/ad007308c53b465ae9aaf6830f1a558f1bf11217/apps/server/src/scheduledTasks/ScheduledTaskService.ts)). [Workflows](https://github.com/pingdotgg/t3code/blob/ad007308c53b465ae9aaf6830f1a558f1bf11217/docs/user/workflows.md) add issue and pull request triggers. All of them use the same Claude Code sign-in as chat.

Anthropic's own documentation supports this reading. The Consumer Terms allow automated access where Anthropic explicitly permits it, and Anthropic documents scheduled, scripted and event-driven use of Claude Code on a plan. The rows marked "automatic" below list those statements. Jit adds these limits:

- Only the owner's own work uses the plan. Every schedule, webhook, file source and group belongs to the one owner of the installation. A Bot group holds that owner and their Bots, and no other person.
- Each automatic run passes the same account, limit and usage-credit checks as a chat turn. Its existing occurrence and run budgets still apply.
- Text from a webhook, file or web page stays quoted data. T3 Code breaks `@` mentions in webhook text for the same reason that Jit escapes them.

## What the published terms say

Read 2026-12-22 and again before the live check on the same day, with no change. Recheck before a release that changes this lane. This is an engineering reading, not legal advice.

| Source | Relevant statement | Consequence for Jit |
| --- | --- | --- |
| [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) | Third-party developers may not offer Claude.ai login in their own applications, route requests through plan credentials for their users, or "collect, store, or intermediate Claude.ai credentials or session tokens". Sign-in "must complete through Anthropic's own flow". | Claude Code runs the whole sign-in. Jit has no token field and no login of its own. |
| Same page | None of this prevents "an end user from signing in to the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code". | This is the basis for the plan sign-in. |
| Same page | A product that runs Claude Code needs the Commercial Terms, the unmodified binary, every built-in authentication method and one credential per user. | Check the binary against Anthropic's checksum. Never set `forceLoginMethod`. Detect another credential and hold. |
| Same page | Plan limits "assume ordinary, individual usage of Claude Code and the Agent SDK". | One owner, bounded concurrency, and only work that the owner set up. |
| [Consumer Terms §3](https://www.anthropic.com/legal/consumer-terms) | Automated access needs an API key, except "where we otherwise explicitly permit it". Accounts may not be shared. | Automatic work relies on the permissions in the next three rows. One account serves one owner. |
| Automatic: [scheduled tasks](https://code.claude.com/docs/en/routines) | Claude Code tasks run on a schedule, an API call or a GitHub event, and "draw down subscription usage the same way interactive sessions do". | Schedules and events are ordinary plan use of Claude Code. |
| Automatic: [authentication](https://code.claude.com/docs/en/authentication) | `claude setup-token` serves "CI pipelines, scripts, or other environments where interactive browser login isn't available" and uses the subscription. | Unattended scripts may run Claude Code on a plan. Jit does not use this token. |
| Automatic: [GitHub Actions](https://code.claude.com/docs/en/github-actions) | A `schedule` trigger can run Claude Code with a subscription token. | A scheduler outside Claude Code may start it. |
| [Agent SDK on a plan](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) | With a plan sign-in, the Agent SDK, `claude -p` "and third-party app usage still draw from your subscription limits". | The SDK and third-party apps work on a plan today. That can change. |
| [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview) | Without prior approval, a product may not offer claude.ai login or rate limits, "including agents built on the Claude Agent SDK". | See the residual below. |
| [Plan sign-in](https://support.claude.com/en/articles/13189465-log-in-to-your-claude-account) | API keys are preferred for third-party tools, open source included. Anthropic "may at its discretion allow paid subscribers who have enabled usage credits to use certain third-party tools", and may draw that use from usage credits. A tool may not misrepresent its identity or "route third-party traffic against subscription limits". | Send the documented client identifier `jit/0.1.0`. Never imitate another client. With usage credits off, the expected worst case is a refusal, not a charge. |
| [API credits for subscribers](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers) | Included monthly credits need no payment method, and requests stop at zero. | The later option adds no cost if no credits are purchased. |

**Residual that the owner accepted.** T3 Code describes its method as compliant. That is T3's reading, not a statement from Anthropic, and the MIT License covers T3's source only. The hosting language above supports the method. The same page, the SDK overview and the plan sign-in article leave room for a stricter reading of a product that shows the sign-in link and passes on the code. The statements on automatic use describe Anthropic's own schedulers, CI and scripts. None of them names a third-party scheduler. Anthropic can enforce its reading without notice, so a sign-in can stop working. Jit then holds the work and says so. A written answer from Anthropic would close this question.

## Boundary

The Agent SDK drives a process that Jit's own launcher starts. The adapter compares the command, arguments and environment that the SDK requests with the reviewed launch, byte for byte, and refuses any difference.

- **Tools.** Claude Code offers none of its own tools that can read or change anything. Its `StructuredOutput` tool appears only in a [fixed-shape turn](#fixed-shape-turns), which has no Jit tools. In every other turn Jit's tools are the only ones, through one in-process MCP server on the existing pipe. Jit's policy, cards, budget and leases decide every call. A call runs only after the model message that announces it arrives with the same identity and arguments. Jit records the disclosure of its tool definitions before the process receives them. The command line names only Jit's server.
- **Local settings.** No user, project or plugin settings, hooks, skills or memory files load. No session is saved.
- **File mentions.** With every tool off, the pinned Claude Code still replaces `@/path` in prompt text with the content of that file, even inside a JSON string. Quoted mail or a web page could then pull the credential file into a request. Jit turns attachments off, denies file reads in the settings, and escapes the at sign in every prompt. Offline checks with the real binary prove that the last two layers each stop the read alone.
- **Model.** The session and each answer must name the selected model. A substitute model ends the turn.
- **Versions.** The SDK and Claude Code are one pinned pair. Any other version, tool, plugin, message type or credential source ends the turn with an unknown outcome.

## Isolation

`ops/assistant/claude.ts` is the launcher. It starts only the three sign-in commands and turns that match the reviewed launch exactly. A turn may add one JSON schema of at most 4,096 characters, and only when it has no tools.

- **Files.** Each process gets a bubblewrap sandbox with an empty, read-only root, a temporary folder and one writable folder: the private configuration folder of Claude Code. That folder is outside Jit's state, releases and recovery points. No other Jit process mounts it. The sandbox receives no inherited environment variable.
- **Network.** The sandbox has no network of its own. One proxy allows HTTPS to `api.anthropic.com`, `claude.ai` and `platform.claude.com`. These are the hosts in [Anthropic's network requirements](https://code.claude.com/docs/en/network-config) that Claude Code itself needs. The other listed hosts serve the owner's browser, updates, plugins and connectors. Each process has its own proxy password, which ends with the process.
- **The pair.** `jit claude` copies the owner's Claude Code to `BASE/claude/<version>` after a SHA-256 check and installs the SDK next to it. The service checks both again at each start. A missing or different file leaves Claude off with a code that names the needed version. It never stops Jit or Codex.
- **Upgrades.** Versions sit side by side and the sign-in lives in the profile folder, so an upgrade or a rollback keeps the sign-in. The standing rules are a separate matter. See [Going back to an earlier release](#going-back-to-an-earlier-release).

After a restart Jit confirms the kept sign-in without a model call. It repeats that check after an outage or a limit reset. It never repeats a sign-in, a sign-out or a turn.

## Limits and billing

Before each turn, the process that will serve it reports its account and plan limits without a model call. Jit requires the bound account, no API key, room in every window that applies to the model, and usage credits off. If Claude Code does not report the state of usage credits, the owner must confirm in the settings card that they are off. That confirmation belongs to one account and ends with a sign-out. It never overrides a report that credits are on. During a turn, any sign of paid overage or a wait for the limit to reset ends the turn. A used-up window shows its reset time. The weekly limit of one model holds only that model, and a shared limit holds all of them. These are observations, not an independent spending ceiling.

The usage call is marked experimental in the SDK. An unexpected shape holds the account.

## Choosing Claude

CLAUDE16-03 lets the owner pick Claude for a chat, a Bot, a schedule, a webhook and a file reaction. The owner decided that Claude serves this work. How it does so, below, is engineering.

### One consent after the sign-in

A sign-in alone sends no work to Anthropic. The settings card then offers one button. That press does two things:

1. It adds Anthropic as a recipient, with the Claude models, to the standing rules that the owner already confirmed for the workspace. The card says that this covers messages, files, notes, web pages, connected apps and screens. The expiry, the budget, the other recipients and separately installed rules stay the same.
2. It records the consent for this Claude account. Another account needs its own press. The same account keeps its consent across a sign-out.

Work needs both. If the rules no longer name Anthropic, or are older than the consent, Claude work waits and the card offers the button again.

A second press changes nothing. Signing out stops the work but leaves Anthropic in the rules. No command takes it out, because an answer stays readable only while the rules name every company that it was sent to. Removal would hide all earlier Claude answers for good. The rules keep their own expiry, so Claude work also stops then, until the owner confirms the workspace again. That renewal neither adds nor removes Claude. A renewal with the same ChatGPT account keeps the earlier expiry, also after ChatGPT changes its model list, so earlier answers stay readable.

Jit offers `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5` and `claude-fable-5-2` by exact name, and only the models and effort levels that the signed-in Claude Code reports. This holds for a chat, a Bot and a routine, also while the plan is used up. During a sign-out Jit does not know the list. It then offers no Claude model for something new, and a stored choice stays where it is.

### Review before a chat changes company

A message carries the earlier messages of its conversation. When a different company would answer than last time, the service refuses the message with `409 anthropic_review_required` or `409 openai_review_required`. Nothing is stored and nothing is sent. The owner confirms the company, and the same message goes through. The review applies in both directions.

- In a Bot group, only the first use of a company asks. Each Bot there has its own model. A message that names a member with `@` needs only that member's account.
- A new chat that starts on Claude does not ask, because it has no earlier messages. The consent after the sign-in covers it. This is a narrow reading of decision 1.
- A schedule, webhook or file reaction does not ask at each run. The owner confirmed the model with the item. Such a run reads only the earlier messages that its own company already had, and skips the rest of the conversation.
- If a Bot's model moves to the other company while Jit reads a message, the message is held with `recipient_review_required`.

### Where the choice is stored

| Item | Stored choice | How the owner changes it |
| --- | --- | --- |
| Chat | With the message | The model picker |
| Bot | In the Bot's profile | A reviewed proposal |
| Schedule, webhook, file reaction | In the routine, as part of the proposal that the owner confirms | The routine's model setting, but not during a run |
| Bot group | None of its own. The lead and each member use their Bot's model | The Bot's profile |

Existing items keep their model. A routine without a stored choice stays on ChatGPT, even when its Bot moves to Claude. Enabling Claude does not end running work or routines that the owner confirmed earlier. Chat work has one model pinned at admission, and the policy ignores added models that the pinned work cannot use. Work without a pin ends with `stale_authority`, as after any other change of the rules.

### Checks and holds

An automatic run needs an account report that is at most 60 seconds old. Otherwise Jit reads the account again, without a model call, and the run waits. The process that serves the turn then checks the account, the limits and usage credits itself. If that check finds a hold and the run did nothing else, Jit gives the run back. An automatic run then waits like the others in this table, and a run that the owner started is refused with the reason. A held run never moves to another model or company.

| Reason | What happens to an automatic run |
| --- | --- |
| The plan or the model's limit is used up (`quota_exceeded`) | It waits for the reported reset. It uses no run and sends no notice. Later times join it, and one run starts after the reset. With the `skip` rule, a clock time that is more than ten minutes late is dropped and counted as skipped. Without a reported reset, Jit reads the account again every 15 minutes. |
| Signed out (`route_needs_login`), usage credits on or unproven (`harness_billing_unproven`), or no consent (`recipient_approval_required`) | It waits for the owner. Jit asks once, with one notice. |
| Claude is unreachable, no longer reports the model, or is off because its pinned pair is absent (`route_unavailable`) | It waits. Work on ChatGPT continues. |

If the owner starts a run by hand during a hold, Jit refuses it and names the reason, or says that a held run is already waiting. A chat message that meets a hold is kept but not sent, and shows the reason.

### Fixed-shape turns

Jit classifies messages and routines, and selects a working screen, with a turn that has no tools and one answer shape. On Claude these turns use the SDK's structured output. Claude Code then offers `StructuredOutput`, which only returns the answer. Any other tool in that turn ends it.

### Longer lists in the rules

The rules name every pair of model and effort level. The ChatGPT list alone has 64 pairs, and 64 was the limit for every list. Claude adds 20. Lists of model pairs may now hold 128 entries. All other lists keep the limit of 64.

### Known limitations

- **The ChatGPT workspace comes first.** Claude joins rules that the owner confirmed for the Codex workspace. Without them, the press fails with `workspace_required`. A Claude plan alone is not enough to use Jit.
- **Reviewed skills need another review.** A skill review names its recipients at that time. A skill reviewed before the press is not released to Anthropic until the owner reviews it again.
- **Connected apps and repositories do not.** Their approval follows the model companies that Jit currently lists. After the press, Claude work can read a connected app or repository that the owner reviewed earlier for ChatGPT, within the same rules. The consent text names connected apps for this reason. No test covers this point or the one before it. Both come from reading the code.
- **Long tool names of connected apps are shorter.** Claude Code adds the server name to each tool, and a tool name has at most 64 characters. Jit therefore shortens such names to 54 characters for both providers.
- **No delegation across companies.** A Bot cannot hand a task to a Bot on the other provider. The task ends with `selection_pinned`. A temporary helper runs on the model of its parent.
- **Auto picks only ChatGPT models.** Claude runs only where the owner chose it.
- **No web search hosted by Anthropic.** Claude searches with Jit's own `jit_search`.

## Going back to an earlier release

**After the owner has enabled Claude, a release without CLAUDE16-03 can open the state but cannot work with it.** The rules then name Anthropic, which that release does not know.

This was checked on 2026-12-22 with the composed test service and scripted providers. The current code enabled Claude and stored a Claude routine and a Claude Bot. The code of the previous release (`053d7c60`) then opened the same state:

- The service started and still showed the ChatGPT account as connected.
- Every new message was held with `authority_revoked`, on ChatGPT as well. Each request names every recipient in the rules.
- Finished answers in the conversation showed as blocked.
- Routines did not finish. One confirmed before the press was refused with `outside_scope`.
- The owner could not repair this there. Confirming the workspace again failed with `account_changed`, and adding a Bot failed.
- The previous release ignored the Claude choice of a routine. It sent one classification turn, with earlier messages of that conversation, to ChatGPT before it held the run.

Back on the current code, the earlier answers returned and both providers worked. Messages that were held in between stayed held. In the same check without the press, the previous release worked normally.

**The last point is now closed.** Saving a model in a routine stamps the routine ledger as format 5, in the same way as formats 3 and 4 in [ADR 0142](0142-automatic-schedules.md). A release that reads only formats 1 through 4 refuses that ledger with `continuity_unavailable`, so it does not start and sends nothing. The format never goes down again, also after the owner removes the choice. A routine without a stored model does not change the format.

So the way out is to return to a release with CLAUDE16-03. A recovery point does not help, because `restore` accepts only the current handoff and not an earlier state.

Not checked: this rollback on an installed service or with real providers. The refusal of format 5 follows from the format list of the previous release, and a test covers only the stamp. By reading only, the cause of the failed Bot is the older limit of 64 pairs. An `update` that returns by itself after a failed health check does so before the owner can press the button or save a model for the first time, so that case is not affected.

## Dependency

The SDK is proprietary, so Jit never copies or redistributes it. It belongs to the Claude host, next to the Claude Code executable, and is not in Jit's own lockfile. [ADR 0128](0128-s16-installed-upgrade-with-original-host-binding.md) lets an installed Jit upgrade only to a release with an unchanged lockfile, so a new root dependency would have stopped every installed host from upgrading. The adapter checks the file's SHA-256 before it loads it. [The dependency note](../../third_party/claude-agent-sdk/README.md) has the pinned package and the installation command. `jit claude` installs it.

## Delivery

| Slice | Outcome | State |
| --- | --- | --- |
| [CLAUDE16-01](https://github.com/chayapats/jit/issues/534) | Session adapter, sign-in, account binding and usage holds, proven offline | Implemented |
| [CLAUDE16-02](https://github.com/chayapats/jit/issues/535) | Settings card and isolated launcher in the installed assistant | Implemented |
| [CLAUDE16-03](https://github.com/chayapats/jit/issues/536) | Choose Claude for a chat or automatic work, with recipient review and no fallback | Implemented |
| [CLAUDE16-04](https://github.com/chayapats/jit/issues/537) | Live check with the owner's own sign-in | Checked. Sign-out and the owner's decision are open |

## Alternatives

- **Drive the CLI stream without the SDK.** The SDK's control messages are not a documented protocol. The SDK is the supported surface and is what T3 Code uses.
- **Jit as an MCP server for Claude Code or Claude Desktop.** This has the cleanest policy footing, but it does not put Claude in Jit's chat. It can still be added on its own.
- **Direct Messages API.** Jit would own an agent loop again, which [ADR 0135](0135-s16-schway-transition.md) set out to avoid.
- **Extract the OAuth token, offer the plan as an API, store a `claude setup-token` result, or pool accounts.** Rejected. Each one collects or passes on plan credentials, or shares an account.

## Evidence and gaps

Deterministic tests use a scripted CLI that follows recorded messages of version 2.1.348. An opt-in test runs the real binary against a local stand-in for the API, with a dummy key and empty folders. It covers one tool call, an interrupt, the file-mention layers and a turn with each answer shape.

For the choice of Claude, one contract suite runs the same session cases against the scripted peer of each provider. Tests of the composed service cover the consent, the review of a conversation, chat, search, a file and a coding request, the limit, billing, sign-in and consent holds, Stop, a restart, schedules, a webhook, a file reaction and a Bot group.

The launcher tests start the real sandbox on Linux x64 in CI, with a compiled stand-in for Claude Code. An opt-in test does the same with the real 2.1.348 binary and no internet access: it installs the pair, reports no account and offers a sign-in link.

On 2026-12-22 a disposable Linux x64 environment (emulated on arm64) ran the installed service with the real Claude Code and Codex. The installer command in the operations guide produced a file with the pinned SHA-256 at the documented path. The owner route offered a `claude.ai` link, which was not in the service log or in stored state. A restart during sign-in left no process. An update and a rollback between two releases kept Claude available. That was before the owner could enable Claude for work. A changed executable turned Claude off while Codex and the service stayed healthy.

The first check on the installed host found that the running service dropped the sign-in link after CLAUDE16-03 joined both providers, so the owner could not sign in. The earlier tests read the link from the account service, or skipped it. The composed test and the browser test now require it. They also cover an owner who connects Claude while the ChatGPT plan is used up.

The owner then signed in on the installed host. Chat with all four models, research, a coding task, two chats at once, a schedule, a webhook, a Bot, Stop and two restarts worked with the real account. The real limit report passed Jit's checks. The [evidence record](../evidence/h16-qualification.md#live-check-of-the-claude-plan-lane) lists the results, the faults that were found and their fixes.

Not verified live: a used-up Claude plan, a sign-out on the installed host, a file reaction, a Bot group, and ChatGPT and Claude answers side by side, because the ChatGPT plan was at its limit. Jit does not read a charge, so the owner compares the usage in the Claude settings. An answer proves that the lane works today. It does not prove that Anthropic permits it.
