import { expect, test } from "bun:test";
import { workspaceTools } from "../src/s16/assistant/workspace";
import type { ConversationTools } from "../src/s15/conversation/types";

/** In-memory guest files. No VM, shell or host path. */
function guest() {
  const files = new Map<string, string>();
  const tool = (name: string, access: "read" | "reversible_write", run: (args: { path: string; content?: string }) => object) => ({ access,
    definition: { name, description: name, inputSchema: { type: "object" }, execution: "exclusive", effect: access === "read" ? "read-only" : "mutating",
      execute: async (args: { path: string; content?: string }) => run(args) } });
  return { files, port: { async cancel() {}, async close() {}, tools: [
    tool("write", "reversible_write", ({ path, content }) => { files.set(path, content!); return { content: "written", details: { resolvedPath: "/work/" + path } }; }),
    tool("read", "read", ({ path }) => { const text = files.get(path)!;
      return { content: text, details: { resolvedPath: "/work/" + path, startLine: 1, lineCount: text.split("\n").length } }; }),
  ] } as unknown as ConversationTools };
}
async function work(message: string, path: string) {
  const { port } = guest(), tools = workspaceTools(port, "execute", message);
  tools.bind(() => {});
  const call = (name: string, args: object) => tools.tools.find(t => t.definition.name === name)!.definition
    .execute(args, { workspace: { root: "/", launchCwd: "/", extraRoots: [] }, signal: new AbortController().signal });
  await call("write", { path, content: "ok" });
  await call("read", { path });
  return tools.finish("Done.");
}

test("the whole requested filename is the expected output, including every extension", async () => {
  for (const path of ["widget.test.ts", "data.v2.tar.gz", "hello.txt"]) {
    expect(await work("Create " + path + " containing ok in the VM.", path)).toEqual({ text: "Done.", partial: false });
    // A different file, even one that shares the prefix, does not satisfy the request.
    expect((await work("Create " + path + " containing ok in the VM.", "widget.test")).partial).toBe(true);
  }
  expect(await work("Create a file widget.test.ts.", "widget.test.ts")).toMatchObject({ partial: false });
});

test("a directory that looks like a filename is not recorded as an output", async () => {
  expect(await work("Create app.d/main.ts containing ok in the VM.", "app.d/main.ts")).toMatchObject({ partial: false });
});
