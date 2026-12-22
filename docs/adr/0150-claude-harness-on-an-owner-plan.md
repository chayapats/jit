---
status: accepted by the owner on 2026-12-22, two slices implemented offline, no live evidence
date: 2026-12-22
scope: S16 H16-D02/D04/D08, H16-R06/R07/R08, H16-AC01/06/07
---

# Run Claude in Jit on the owner's own plan

## Decision

Add Claude as a second provider behind the [session contract of ADR 0134](0134-s16-first-party-harness.md). Jit runs the owner's own unmodified Claude Code through the Claude Agent SDK. The owner decided on 2026-12-22:

1. The deferral of Claude in H16-D08 ends. Anthropic is an accepted model recipient. Each conversation still needs its own recipient review before the first message.
2. The plan sign-in comes first. Use the method of [T3 Code](https://github.com/pingdotgg/t3code/tree/ad007308c53b465ae9aaf6830f1a558f1bf11217).
3. The plan sign-in serves the same work as in T3 Code: chat, schedules, webhooks, file reactions and Bot groups. See [Automatic work](#automatic-work).
4. The API credits included with a plan are allowed later, as a separate option. Purchased credits stay excluded, with automatic reload off. This amends H16-D04. No current work needs this option.

The owner chooses Claude for each chat, schedule, webhook, file reaction or group. Jit never changes that choice, and never falls back between Claude and Codex or from the plan to API credits. When the plan is used up, the work holds until the reported reset.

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

Read 2026-12-22. Recheck at the live gate. This is an engineering reading, not legal advice.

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
| [Plan sign-in](https://support.claude.com/en/articles/13189465-log-in-to-your-claude-account) | API keys are preferred for third-party tools, open source included. A tool may not misrepresent its identity. | Send the documented client identifier `jit/0.1.0`. Never imitate another client. |
| [API credits for subscribers](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers) | Included monthly credits need no payment method, and requests stop at zero. | The later option adds no cost if no credits are purchased. |

**Residual that the owner accepted.** T3 Code describes its method as compliant. That is T3's reading, not a statement from Anthropic, and the MIT License covers T3's source only. The hosting language above supports the method. The same page and the SDK overview leave room for a stricter reading of a product that shows the sign-in link and passes on the code. The statements on automatic use describe Anthropic's own schedulers, CI and scripts. None of them names a third-party scheduler. Anthropic can enforce its reading without notice, so a sign-in can stop working. Jit then holds the work and says so. A written answer from Anthropic would close this question.

## Boundary

The Agent SDK drives a process that Jit's own launcher starts. The adapter compares the command, arguments and environment that the SDK requests with the reviewed launch, byte for byte, and refuses any difference.

- **Tools.** Claude Code offers none of its own tools. Jit's tools are the only ones, through one in-process MCP server on the existing pipe. Jit's policy, cards, budget and leases decide every call. A call runs only after the model message that announces it arrives with the same identity and arguments. Jit records the disclosure of its tool definitions before the process receives them. The command line names only Jit's server.
- **Local settings.** No user, project or plugin settings, hooks, skills or memory files load. No session is saved.
- **File mentions.** With every tool off, the pinned Claude Code still replaces `@/path` in prompt text with the content of that file, even inside a JSON string. Quoted mail or a web page could then pull the credential file into a request. Jit turns attachments off, denies file reads in the settings, and escapes the at sign in every prompt. Offline checks with the real binary prove that the last two layers each stop the read alone.
- **Model.** The session and each answer must name the selected model. A substitute model ends the turn.
- **Versions.** The SDK and Claude Code are one pinned pair. Any other version, tool, plugin, message type or credential source ends the turn with an unknown outcome.

## Isolation

`ops/assistant/claude.ts` is the launcher. It starts only the three sign-in commands and one exact turn shape.

- **Files.** Each process gets a bubblewrap sandbox with an empty, read-only root, a temporary folder and one writable folder: the private configuration folder of Claude Code. That folder is outside Jit's state, releases and recovery points. No other Jit process mounts it. The sandbox receives no inherited environment variable.
- **Network.** The sandbox has no network of its own. One proxy allows HTTPS to `api.anthropic.com`, `claude.ai` and `platform.claude.com`. These are the hosts in [Anthropic's network requirements](https://code.claude.com/docs/en/network-config) that Claude Code itself needs. The other listed hosts serve the owner's browser, updates, plugins and connectors. Each process has its own proxy password, which ends with the process.
- **The pair.** `jit claude` copies the owner's Claude Code to `BASE/claude/<version>` after a SHA-256 check and installs the SDK next to it. The service checks both again at each start. A missing or different file leaves Claude off with a code that names the needed version. It never stops Jit or Codex.
- **Upgrades.** Versions sit side by side and the sign-in lives in the profile folder, so an upgrade or a rollback keeps the sign-in.

After a restart Jit confirms the kept sign-in without a model call. It repeats that check after an outage or a limit reset. It never repeats a sign-in, a sign-out or a turn.

## Limits and billing

Before each turn, the process that will serve it reports its account and plan limits without a model call. Jit requires the bound account, no API key, room in every window that applies to the model, and usage credits off. If Claude Code does not report the state of usage credits, the owner must confirm in the settings card that they are off. That confirmation belongs to one account and ends with a sign-out. It never overrides a report that credits are on. During a turn, any sign of paid overage or a wait for the limit to reset ends the turn. A used-up window shows its reset time. These are observations, not an independent spending ceiling.

The usage call is marked experimental in the SDK. An unexpected shape holds the account.

## Dependency

The SDK is proprietary, so Jit never copies or redistributes it. It belongs to the Claude host, next to the Claude Code executable, and is not in Jit's own lockfile. [ADR 0128](0128-s16-installed-upgrade-with-original-host-binding.md) lets an installed Jit upgrade only to a release with an unchanged lockfile, so a new root dependency would have stopped every installed host from upgrading. The adapter checks the file's SHA-256 before it loads it. [The dependency note](../../third_party/claude-agent-sdk/README.md) has the pinned package and the installation command. `jit claude` installs it.

## Delivery

| Slice | Outcome | State |
| --- | --- | --- |
| [CLAUDE16-01](https://github.com/chayapats/jit/issues/534) | Session adapter, sign-in, account binding and usage holds, proven offline | Implemented |
| [CLAUDE16-02](https://github.com/chayapats/jit/issues/535) | Settings card and isolated launcher in the installed assistant | Implemented |
| [CLAUDE16-03](https://github.com/chayapats/jit/issues/536) | Choose Claude for a chat or automatic work, with recipient review and no fallback | Next |
| [CLAUDE16-04](https://github.com/chayapats/jit/issues/537) | Live check with the owner's own sign-in | Needs the owner |

## Alternatives

- **Drive the CLI stream without the SDK.** The SDK's control messages are not a documented protocol. The SDK is the supported surface and is what T3 Code uses.
- **Jit as an MCP server for Claude Code or Claude Desktop.** This has the cleanest policy footing, but it does not put Claude in Jit's chat. It can still be added on its own.
- **Direct Messages API.** Jit would own an agent loop again, which [ADR 0135](0135-s16-schway-transition.md) set out to avoid.
- **Extract the OAuth token, offer the plan as an API, store a `claude setup-token` result, or pool accounts.** Rejected. Each one collects or passes on plan credentials, or shares an account.

## Evidence and gaps

Deterministic tests use a scripted CLI that follows recorded messages of version 2.1.348. An opt-in test runs the real binary against a local stand-in for the API, with a dummy key and empty folders. It covers one tool call, an interrupt and the file-mention layers.

The launcher tests start the real sandbox on Linux x64 in CI, with a compiled stand-in for Claude Code. An opt-in test does the same with the real 2.1.348 binary and no internet access: it installs the pair, reports no account and offers a sign-in link.

On 2026-12-22 a disposable Linux x64 environment (emulated on arm64) ran the installed service with the real Claude Code and Codex. The installer command in the operations guide produced a file with the pinned SHA-256 at the documented path. The owner route offered a `claude.ai` link, which was not in the service log or in stored state. A restart during sign-in left no process. An update and a rollback between two releases kept Claude available. A changed executable turned Claude off while Codex and the service stayed healthy.

Not verified: a real sign-in, a real plan limit report and a model answer from Anthropic. No step used the owner's account. Claude cannot be selected in Jit until CLAUDE16-03 lands.
