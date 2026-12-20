// Runs only in the account probe's isolated network namespace. Forward opaque
// proxy traffic to the single Unix socket. No account data passes through IPC.
import { connect, createServer } from "node:net";
import { once } from "node:events";

if (import.meta.main) {
  if (import.meta.path !== "/runtime/relay.ts" || process.cwd() !== "/empty") process.exit(1);
  const server = createServer(client => {
    const peer = connect("/runtime/egress.sock");
    const end = () => { peer.destroy(); client.destroy(); };
    for (const socket of [peer, client]) {
      socket.on("error", end);
      socket.on("close", end);
    }
    client.pipe(peer).pipe(client);
  });
  server.listen(9040, "127.0.0.1");
  await once(server, "listening");
  const child = Bun.spawn(["/bin/codex", "app-server", "--listen", "stdio://", "-c", 'forced_login_method="chatgpt"'], {
    stdin: "inherit", stdout: "pipe", stderr: "inherit",
    env: { PATH: "/bin", HOME: "/empty", CODEX_HOME: "/providers/qualification", HTTPS_PROXY: process.env.HTTPS_PROXY },
  });
  // Inherited Bun sockets are non-blocking. A large MCP catalog can fill the
  // socket mid-frame and cause a permanent EAGAIN in app-server. Drain a
  // dedicated child pipe and respect backpressure on the outer stream.
  for await (const chunk of child.stdout) {
    if (!process.stdout.write(chunk)) await once(process.stdout, "drain");
  }
  process.exit(await child.exited);
}
