import { AppError } from "../../errors";
import { codingGit, codingGitOutput } from "../../s14/coding-protocol";
import { boundedText, content, exact } from "../../s15/conversation/validation";
import type { GithubEditorInput } from "../../s15/github/workspace";
import type { HarnessToolCall } from "./session";

function tool(name: string, description: string, properties: Record<string, object>) {
  return { name, description, inputSchema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false } };
}
const path = { type: "string", maxLength: 512 };
/** Only guest files and configured commands. No arbitrary shell, Git refs, secrets or publication port. */
export const codingTools = [
  tool("jit_list", "List tracked paths relative to the selected repository.", {}),
  tool("jit_read", "Read a small UTF-8 file in the selected repository.", { path }),
  tool("jit_write", "Write a UTF-8 file in an existing directory.", { path, text: { type: "string" } }),
  tool("jit_test", "Run a configured test by zero-based index.", { index: { type: "integer", minimum: 0 } }),
];

function denied(): never { throw new AppError("outside_scope"); }

/** A fresh, credential-free checkout per admitted turn. Git arguments never come from shell text. */
export function guestEditor(input: GithubEditorInput, guard: () => void, signal: AbortSignal) {
  const { backend, path: root, tests, task } = input;
  const base = task.selection.evidence?.head ?? task.selection.base;
  const writes = new Set<string>();
  async function git(...args: string[]) {
    guard();
    const value = codingGitOutput(await codingGit(backend, root, args, signal));
    guard();
    return value;
  }
  async function head() {
    if ((await git("rev-parse", "HEAD")).trim() !== base) throw new AppError("github_selection_changed");
  }
  async function file(relative: unknown, create: boolean) {
    content(relative, 512);
    const parts = relative.split("/");
    if (parts.some(p => !p || p === "." || p === ".." || /^\.git$|^codeowners$|^\.env($|\.)/i.test(p) || /[\\:\r\n]/.test(p)) ||
        /^\.github\/workflows\//i.test(relative)) denied();
    let parent = root;
    for (const [i, name] of parts.entries()) {
      guard();
      const last = i === parts.length - 1;
      const entry = (await backend.list(parent)).find(e => e.name === name);
      parent += "/" + name;
      if (last && create && !entry) break;
      if (entry?.type !== (last ? "file" : "directory") || await backend.realpath(parent) !== parent) denied();
    }
    guard();
    return { relative, absolute: parent };
  }
  return {
    head,
    async invoke(call: HarnessToolCall) {
      guard();
      const args = call.arguments;
      switch (call.name) {
        case "jit_list":
          exact(args, []);
          return { files: (await git("ls-files")).split("\n").filter(Boolean) };
        case "jit_read": {
          exact(args, ["path"]);
          const { absolute } = await file(args.path, false);
          const chunks: Uint8Array[] = [];
          let size = 0;
          for await (const bytes of backend.readFile(absolute)) {
            guard();
            if ((size += bytes.byteLength) > 12000) throw new AppError("output_limit");
            chunks.push(bytes);
          }
          return { text: new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)) };
        }
        case "jit_write": {
          exact(args, ["path", "text"]);
          boundedText(args.text, 16384);
          const { relative, absolute } = await file(args.path, true);
          await backend.writeFileAtomically(absolute, args.text);
          writes.add(relative);
          return { written: relative };
        }
        case "jit_test": {
          exact(args, ["index"]);
          if (typeof args.index !== "number" || !Number.isSafeInteger(args.index)) denied();
          const test = tests[args.index];
          if (!test) denied();
          const result = await backend.spawn({ ...test, cwd: root, signal });
          if (result.exitCode === null || result.timedOut) throw new AppError("github_test_outcome_unknown");
          return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
        }
        default: denied();
      }
    },
    async commit() {
      if (!writes.size) throw new AppError("github_evidence_required");
      await head();
      for (const target of writes) await file(target, false);
      await git("reset", "--mixed", base);
      await git("--literal-pathspecs", "add", "--", ...writes);
      await git("-c", "user.name=Jit", "-c", "user.email=jit@localhost.invalid", "commit", "-qm", "Implement issue #" + task.issue.number);
      const commit = (await git("rev-parse", "HEAD")).trim();
      if ((await git("rev-parse", commit + "^")).trim() !== base) denied();
      return commit;
    },
  };
}
