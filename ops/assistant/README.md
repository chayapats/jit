# S16 assistant service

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
  `mobile/live/tls.key`, and the verified `bin/codex` and `codex-resources/bwrap`
  pair pinned in the provider. It requires system bubblewrap, CA certificates and Bun.
- The legacy directory name `trial` below BASE preserves the same installation id,
  databases, vault and immutable file content. An incomplete installation is refused.
  Profiles created on a previous RAM-only trial are reused only on that boot. Reconnect
  after a host reboot to establish a protected persistent login. Never copy a login.
- A configured local computer requires the VM15-03 split identity layout, fixed launcher,
  KVM and an installation-private `vmm.json` matching `QemuVmmOptions`. Use an independent
  image/overlay directory. Verified base images may be preloaded. The working desktop
  is prepared following workspace enrollment. Never share a guest disk or proxy socket.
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

Run the assistant tests and the H16 suites with Bun. The phone tests require the
browser flags documented in the H16 qualification notes. Scripted results do not certify a
live account, other machines or the broader qualification gates.
