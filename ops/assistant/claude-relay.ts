// Runs only inside the Claude sandbox. That sandbox has no network of its own, so this file forwards the opaque
// proxy traffic to one Unix socket. The command, its input and its output pass through unchanged.
import { once } from "node:events";
import { connect, createServer } from "node:net";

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
  // Bubblewrap adds PWD. Everything else in this environment is the reviewed launch and the proxy address.
  const { PWD: _, ...env } = process.env;
  const child = Bun.spawn(["/bin/claude", ...process.argv.slice(2)], { stdin: "inherit", stdout: "pipe", stderr: "inherit", env });
  // The outer pipe can fill in the middle of a frame. Wait for it instead of dropping output.
  for await (const chunk of child.stdout) {
    if (!process.stdout.write(chunk)) await once(process.stdout, "drain");
  }
  process.exit(await child.exited);
}
