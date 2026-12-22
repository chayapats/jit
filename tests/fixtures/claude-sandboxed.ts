// Compiled into one executable that takes the place of Claude Code inside the real Linux sandbox.
// With a file named "probe" in its configuration folder it reports what it can see. Otherwise it is the scripted CLI.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";

const config = process.env.CLAUDE_CONFIG_DIR!, args = process.argv.slice(2), probe = join(config, "probe");
const wait = <T>(run: (done: (value: T) => void) => void) => new Promise<T>(run);

if (existsSync(probe)) {
  const { hosts, paths } = JSON.parse(readFileSync(probe, "utf8")) as { hosts: string[]; paths: string[] };
  const { hostname, port, username, password } = new URL(process.env.HTTPS_PROXY!);
  const authorization = "Basic " + Buffer.from(`${username}:${password}`).toString("base64");
  const through = (host: string) => wait<string>(done => {
    const socket = connect(Number(port), hostname, () => socket.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\nProxy-Authorization: ${authorization}\r\n\r\n`));
    socket.once("data", chunk => { done(chunk.toString().split(" ")[1]!); socket.destroy(); });
    socket.once("error", () => done("error"));
    socket.once("close", () => done("closed"));
  });
  const direct = await wait<string>(done => {
    const socket = connect(443, "1.1.1.1", () => { done("connected"); socket.destroy(); });
    socket.once("error", () => done("refused"));
  });
  const write = (path: string) => { try { writeFileSync(path, "x"); return true; } catch { return false; } };
  const { HTTPS_PROXY: _, ...env } = process.env;
  process.stdout.write(JSON.stringify({ loggedIn: false, args, env, cwd: process.cwd(), direct,
    root: readdirSync("/").sort(), bin: readdirSync("/bin"), providers: readdirSync("/providers"), etc: readdirSync("/etc"),
    processes: readdirSync("/proc").filter(name => /^\d+$/.test(name)).length, interfaces: Object.keys(networkInterfaces()),
    visible: paths.filter(path => existsSync(path)),
    writable: ["/bin/x", "/runtime/x", "/etc/x", "/empty/x", "/x", "/tmp/x", join(config, "x")].filter(write),
    hosts: Object.fromEntries(await Promise.all(hosts.map(async host => [host, await through(host)]))) }) + "\n");
  process.exit(1); // The same exit code as "not signed in".
}
process.argv.splice(2, 0, "normal", config);
await import("./claude-cli");
