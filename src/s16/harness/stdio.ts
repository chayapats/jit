import type { ChildProcessWithoutNullStreams } from "node:child_process";

const writeLimit = 64 * 1024;

const fatalUtf8 = new TextDecoder("utf-8", { fatal: true });

/** Private child channel. All limits apply even when the peer never finishes a line or reads its input. */
export function childLines(child: ChildProcessWithoutNullStreams, receive: (frame: unknown) => void, lost: () => void, profile: "chat" | "directory" = "chat") {
  // Only the separate no-turn broker accepts the full first-party MCP inventory.
  const maxLine = profile === "directory" ? 6 * 1024 * 1024 : writeLimit;
  const maxTotal = profile === "directory" ? 16 * 1024 * 1024 : 2 * 1024 * 1024;
  const line = Buffer.alloc(maxLine);
  let length = 0, total = 0, closed = false;
  const exited = new Promise<void>(resolve => child.once("close", () => { lost(); resolve(); }));
  for (const source of [child, child.stdin, child.stdout, child.stderr]) source.on("error", lost);
  child.stdout.once("end", lost);
  child.stderr.on("data", (bytes: Buffer) => {
    total += bytes.length;
    if (total > maxTotal) lost();
  });
  child.stdout.on("data", (bytes: Buffer) => {
    total += bytes.length;
    if (total > maxTotal) return lost();
    try {
      for (let offset = 0; !closed && offset < bytes.length;) {
        const nl = bytes.indexOf(10, offset), end = nl === -1 ? bytes.length : nl;
        if (length + end - offset > maxLine) return lost();
        length += bytes.copy(line, length, offset, end);
        if (nl === -1) break;
        receive(JSON.parse(fatalUtf8.decode(line.subarray(0, length))));
        length = 0;
        offset = nl + 1;
      }
    } catch {
      // Parser messages and peer payloads can contain private data.
      lost();
    }
  });
  return {
    write(frame: unknown) {
      const encoded = JSON.stringify(frame) + "\n";
      if (closed || !child.stdin.writable || child.stdin.writableLength + Buffer.byteLength(encoded) > writeLimit) {
        throw new Error("harness_write_unavailable");
      }
      child.stdin.write(encoded);
    },
    close() {
      if (!closed) {
        closed = true;
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }
      return exited;
    },
  };
}
