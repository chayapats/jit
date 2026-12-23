import { expect, test } from "bun:test";
import { workspaceTask, workspaceTools } from "../src/s16/assistant/workspace";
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

/** A guest whose folders must exist before a write, with a scripted exit code for each command. */
function shell(message: string, exit: (command: string) => number = () => 0, output: (command: string) => string = () => "") {
  const { port, files } = guest(), folders = new Set<string>(), sent: string[] = [];
  const [write, read] = port.tools as unknown as { definition: { execute(args: object): Promise<object> } }[];
  const own = write!.definition.execute;
  write!.definition.execute = async args => {
    const { path } = args as { path: string }, folder = path.split("/").slice(0, -1).join("/");
    sent.push("write");
    return folder && !folders.has(folder) ? { content: "File not found: " + path, isError: true, details: { path } } : own(args);
  };
  const bash = { access: "reversible_write", definition: { name: "bash", description: "bash", inputSchema: { type: "object" }, execution: "exclusive", effect: "mutating",
    async execute({ command }: { command: string }) {
      sent.push(command);
      if (command.startsWith("mkdir ")) folders.add(command.slice(6));
      return { content: output(command), details: { exitCode: exit(command), timedOut: false } };
    } } };
  const tools = workspaceTools({ ...port, tools: [write, read, bash] } as unknown as ConversationTools, "execute", message);
  tools.bind(() => {});
  return { files, sent, tools, call: (name: string, args: object) => tools.tools.find(t => t.definition.name === name)!.definition
    .execute(args, { workspace: { root: "/", launchCwd: "/", extraRoots: [] }, signal: new AbortController().signal }) };
}

test("a refused write may run again after its cause is gone, and a command never repeats", async () => {
  const f = shell("Create app/main.py containing ok in the VM.", command => command === "false" ? 1 : 0), file = { path: "app/main.py", content: "ok" };
  expect((await f.call("write", file)).isError).toBe(true);
  await f.call("bash", { command: "mkdir app" });
  expect((await f.call("write", file)).isError).toBeUndefined();
  expect((await f.call("write", file)).content).toContain("Already attempted");
  await f.call("bash", { command: "false" });
  expect((await f.call("bash", { command: "false" })).content).toContain("Already attempted");
  expect(f.sent).toEqual(["write", "mkdir app", "write", "false"]);
  await f.call("bash", { command: "true" });
  await f.call("read", { path: file.path });
  expect(f.tools.finish("Done.")).toEqual({ text: "Done.", partial: false });
});

test("edit, test, edit, test runs every step, and only an unchanged repeat is refused", async () => {
  let fixed = false;
  const f = shell("Create app.py and run the unit tests in the VM", command => command === "pytest" && !fixed ? 1 : 0);
  expect((await f.call("write", { path: "app.py", content: "1" })).isError).toBeUndefined();
  expect((await f.call("bash", { command: "pytest" })).isError).toBe(true);
  expect((await f.call("bash", { command: "pytest" })).content).toContain("nothing changed since");
  fixed = true;
  expect((await f.call("write", { path: "app.py", content: "2" })).isError).toBeUndefined();
  expect((await f.call("bash", { command: "pytest" })).isError).toBeUndefined();
  expect((await f.call("bash", { command: "pytest" })).content).toContain("Already attempted");
  // Going back to an earlier version is a change too.
  expect((await f.call("write", { path: "app.py", content: "1" })).isError).toBeUndefined();
  expect(f.sent).toEqual(["write", "pytest", "write", "pytest", "write"]);
});

test("a long command result keeps its start, its end and its exit code", async () => {
  const f = shell("Run the unit tests in the VM", command => command === "pytest" ? 3 : 0, () => "FIRST " + "ก".repeat(9000) + " LAST");
  for (const [command, extra] of [["pytest", "Exit code 3."], ["python3 -m unittest", ""]] as const) {
    const { content } = await f.call("bash", { command }) as { content: string };
    expect(content).toStartWith("FIRST ");
    expect(content).toContain(" LAST");
    expect(content).toContain("bytes left out");
    expect(content).toContain(extra);
    expect(content).not.toContain("\uFFFD");
    expect(Buffer.byteLength(content)).toBeLessThan(11000);
  }
});

test("a direct unittest run proves the requested tests, also from one named folder", async () => {
  const run = async (command: string, code = 0) => {
    const f = shell("Run the unit tests in the VM", () => code);
    await f.call("bash", { command });
    return [f.tools.finish("Done.").partial, f.tools.checks!()];
  };
  for (const command of ["python3 -m unittest", "python3 -m unittest -v test_slug", "cd app && python3 -m unittest -v", "cd app/tests && pytest", "go test -v ./...", "bun test"])
    expect(await run(command)).toEqual([false, ["test_exit"]]);
  expect(await run("python3 -m unittest", 1)).toEqual([true, []]);
  for (const command of ["python3 -m unittest --help", "python3 -m unittest || true", "cd app; python3 -m unittest", "cd $(id) && pytest", "echo python3 -m unittest", "python3 -m unittestx", "npx jest -v", "npm test --version"])
    expect(await run(command)).toEqual([true, ["command_exit"]]);
});

test("a request to convert something with a script is work, and a request to translate one is not", () => {
  expect(workspaceTask("ช่วยเขียนสคริปต์ Python แปลงชื่อไฟล์เป็นตัวพิมพ์เล็ก")).toBe("execute");
  expect(workspaceTask("ช่วยเขียนโค้ดนี้แล้วแปลเป็นภาษาอังกฤษ")).toBeNull();
});
