import type { VmManagement } from "../../src/s15/vm/types";
import { VmSshTransport } from "../../src/s15/vm/transport";

const mac = "52:54:00:12:34:56";
const hash = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

/** A working computer that lives in memory. It keeps files, records each shell command, and answers every command with `output`. */
export function scriptedGuest(output: string) {
  const files = new Map<string, Buffer>(), commands: string[] = [];
  let open = 0;
  class Transport extends VmSshTransport {
    override async control(argv: readonly string[]) { return argv.some(a => a.includes("nicMacs")) ? JSON.stringify({ nicMacs: [mac] }) : JSON.stringify({ reachable: Array(6).fill(false) }); }
    override async openScope(_unit: string, _milliseconds: number, beforeStart: () => void) { beforeStart(); open++; }
    override async closeScope() { open--; return true; }
    override async invoke(request: Record<string, unknown>, settings: Parameters<VmSshTransport["invoke"]>[1]): Promise<Record<string, unknown>> {
      settings.beforeStart();
      const path = String(request.path), file = files.get(path), missing = () => Object.assign(Error("ENOENT"), { code: "ENOENT" });
      switch (request.op) {
        case "init": return {};
        case "realpath": return { path };
        case "stat": if (!file && path !== request.root) throw missing(); return { type: file ? "file" : "directory" };
        case "observe": return { token: file ? hash(file) : null, data: file && request.content === true ? file.toString("base64") : null };
        case "read": if (!file) throw missing(); return { data: file.toString("base64") };
        case "write": files.set(path, Buffer.from(String(request.data), "base64")); return {};
        case "spawn": commands.push(String(request.command)); return { stdout: Buffer.from(output).toString("base64"), stderr: "", exitCode: 0, timedOut: false, truncated: false, totalBytes: Buffer.byteLength(output) };
        default: throw Error("unscripted guest operation " + String(request.op));
      }
    }
  }
  const manager: VmManagement = {
    async inspect() { return { state: "running", identity: "fixture", boot: "boot", cpuCount: 2, memoryBytes: 1e9, diskBytes: 1e9, network: "isolated", nicMac: mac }; },
    async stop() {}, async snapshot() {}, async restore() {}, async retireSnapshot() {},
  };
  return { manager, transport: (row: { endpoint: VmSshTransport["endpoint"] }) => new Transport(row.endpoint), files, commands, /** Sessions that still hold the computer. */ open: () => open };
}
