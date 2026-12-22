# S16 assistant service

Use the [operator guide](OPERATIONS.md) for installation, diagnosis, update, backup and recovery.

This Linux x86-64 entry point uses the S16 protected Codex adapter, S14 owner authentication
and the persistent S15 services. The former isolated qualification path remains a separate
test configuration. No legacy installation is selected or migrated by default.

Run `bun ops/assistant/serve.ts serve BASE PROFILES [PORT]` under the installation's
unprivileged account with umask 0077. Use a private, stable base and a separate private
profile directory outside source, release, export and VM trees. The port defaults to 3016
on IPv4 loopback. The HTTPS entry point must preserve the configured Host and Origin.
Use `open` in place of `serve` from a private terminal to display a first-owner link
after starting a new installation. A configured installation returns its public URL.

- BASE contains a mode-0600 `https-origin` file, `mobile/live/tls.crt` and
  `mobile/live/tls.key`, and the verified `bin/codex`, `bin/codex-code-mode-host` and
  `codex-resources/bwrap` files pinned in the provider. Install all three from the same
  Codex 0.177.4 Linux x86-64 release. A missing or mismatched companion fails startup. It requires system bubblewrap, CA certificates and Bun.
- The legacy directory name `trial` below BASE preserves the same installation id,
  databases, vault and immutable file content. An incomplete installation is refused.
  Profiles created on a previous RAM-only trial are reused only on that boot. Reconnect
  after a host reboot to establish a protected persistent login. Never copy a login.
- An optional `BASE/claude` folder holds the owner's Claude Code and the matching SDK. Create it with
  `jit claude`, never by hand. See [the operator guide](OPERATIONS.md#claude-optional).
- A configured local computer requires the VM15-03 split identity layout, fixed launcher,
  KVM and an installation-private `vmm.json` matching `QemuVmmOptions`. Use an independent
  image/overlay directory. Verified base images may be preloaded. The working desktop
  is prepared following workspace enrollment. The default desktop reserves the controller's
  disk headroom and selects 20–60 GiB. Existing disks are preserved. Never share a guest
  disk or proxy socket. New desktop installs request Mousepad, Galculator, PCManFM,
  wmctrl, xdotool and x11-utils from the guest package repository. Check for the same
  packages on an existing guest before enabling native work. Missing apps do not prevent
  the browser or viewer from starting.
- An optional private `files.json` uses the validated S16 binary-file config. Pin the
  sanitizer container by digest and provide rootless Podman with cgroups v2. An empty
  image-probe list enables PDF extraction only. Image inputs require independent passing
  probes for the actual model and route. A parser must remain installed after first use.
- Only verified included use is offered. No API-key path, external credential import,
  automatic login, automatic renewal or paid fallback is installed. Optional accounts,
  reviewed tools and their exact permissions still belong to the owner.
- Run a single writer. Drain active work before replacing a release. Keep the previous
  release and protected state separate. Verify unauthenticated rejection, TLS, the
  release manifest and the worker before retiring the old launcher. Never put deployment
  parameters, message bodies or account data in a release archive or service log.

## Using the assistant

Send a question such as “Thai gold price today” in the composer. The public reader checks
the Gold Traders Association and uses a secondary feed when needed. Simple quotes include
the date, Bangkok time and source. For a downloadable result, ask “Create a report on
the Thai gold price today”. Use “offline only” to skip automatic public reads. Exact
search terms remain available under Tools. Keep personal details out of search terms.

After enrollment, Codex can call `jit_search`, `jit_open` and `jit_find_in_page` during an
ordinary answer. Live web research uses a separate subscription turn on a screened
public subject, without the chat history. The same work budget covers both sessions.
Use offline mode for private questions that should never trigger public retrieval.
Ask “List files in the workspace” for read-only access or “Run Python in the VM to
calculate 234 times 567” for an execution task. These commands use the working VM.

After workspace enrollment on a configured desktop host, ask “Open https://example.org/
and summarize it”. Desktop in the chat header shows the running computer. Use Take over
for exclusive keyboard and pointer control, then Hand back. A Bot-requested handoff
continues its original work. Use Wake up to view a sleeping machine. A new computer
task wakes it automatically. Machines stopped by the owner remain stopped.

Try “Open calculator”, “Open file manager”, `Open text editor and type "Meeting notes"`,
“Maximize text editor” and “Open browser”. A note lives in a new file in the working
desktop user's home directory. Keep secrets and sensitive account work out of this VM.
A host without a desktop can still answer public questions and deliver private files.

## Apps, plugins and independent analysis

Under Tools and Bots → Connections → Tool sources, choose Show available apps.
Pick an app to review its individual tools. The list includes MCP groups and enabled
curated plugins from the current ChatGPT account. A plugin with zero MCP tools
may still offer readable skills. Review only the operations you intend to share.
Use Check again and review the new catalog after a connection or version change.
You can also add an HTTP MCP server or review an imported Jit skill separately.

Try “Use MCP github to read issue 1 in openai/codex” after review, or “Use plugin
visualize to explain how to plot these numbers”. Use the exact source label.

Tell Jit what you want to accomplish, for example “Compare the two plans and
check their totals independently”. Jit can call an existing specialist or
use a temporary helper when independent work would help. Expand the work
summary to inspect the individual tasks. To keep work with Jit, ask it to
handle the task alone.

For a recurring responsibility, try “Review my writing every week”. Jit can
suggest a name and role in chat. Review access before accepting the card.
Creating the assistant does not schedule a task. Keep chatting with Jit after
acceptance. Manual controls are in Settings → Advanced → Manage assistants.

You can still explicitly request independent analysis, for example “Use a
subagent to check 137 times 13 offline”. A temporary helper can calculate,
search the owner's public topic and read numbered pages. It can borrow scoped
workspace reads, a named reviewed plugin or read-only MCP tools when the owner
includes that resource in the request, for example “Ask a subagent to use MCP
github to read issue 1 in openai/codex”. Approval-only operations stay with the
parent. Helpers receive no transcript, private memory, shell or screen controls.

Ask “Describe the working VM screen” to send a current image to Codex. For input,
ask “Look at the working screen and click the calculator icon”. The model needs
image support. Each visual input uses the latest frame and returns a fresh observation.
Several steps may run within one budget. A repeated input on an unchanged screen
is refused. A changed frame alone cannot establish task completion. Allowed input includes a
left click, scrolling, selected named keys and short quoted printable ASCII text.
Take over to handle private or sensitive steps directly. Keep credentials out
of chat and the working screen.

For the enrolled personal assistant, Auto selects an available reasoning pair
for each new message. A manual choice stays pinned until Auto is selected again.
A missing pin requires a new choice. No selection authorizes new tools or paid use.

## Measuring automatic completion

Run `bun ops/assistant/autonomy.ts RUNTIME_DIRECTORY START_ISO END_ISO` on the controller.
The window selects original owner requests by receipt time, including the start and
excluding the end. Run after the chosen window to include recorded outcomes at query
time. Results are totals only. A null percentage means no eligible work. The report
includes failures, holds and unfinished work in the denominator, excludes automated
children and continuations, and only credits completed requests without an intervention
record or an unverified action. Do not treat it as a measure of factual accuracy.

Append `--outcomes` to the same command to inspect aggregate last stages, retry
counts and host checks without reading message content into the output. A request
can have several checks. Observed means at least one specific check was recorded.
Answer-only includes older completed requests lacking check metadata. A hold,
an unknown outcome and a partial result need different recovery steps. See
[ADR 0143](../../docs/adr/0143-s16-assistant-verification-and-recovery.md).

## Verification

Run the assistant tests and the H16 suites with Bun. The phone tests require the
browser flags documented in the H16 qualification notes. Scripted results do not certify a
live account, other machines or the broader qualification gates.
