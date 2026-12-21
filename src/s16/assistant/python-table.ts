import { containsCredential } from "../../security/credentials";
import { ownerInstructionText } from "../../s15/conversation/intent";
import type { ResearchTools } from "../../s15/conversation/types";
import { vmQuote } from "../../s15/vm/host";
import { screenCommand } from "./screen-command";

/** Accept one bounded, rectangular CSV block from this request. No files,
 * prose, prior messages or model-provided data selectors are consulted.
 */
export function inlineTable(message: string) {
  const text = message.replace(/\r\n/g, "\n").trim();
  const parts = text.split("```");
  if (parts.length !== 3 || parts[2] || !parts[0]!.endsWith("\n") || parts[0]!.includes("~~~")) return;
  const instruction = ownerInstructionText(parts[0]!);
  if (!/\bpython3?\b/i.test(instruction) || !/\bcsv\b/i.test(instruction) ||
      /\b(?:ignore|without|never|not|don[\u2019']t|no|skip|except|avoid|example|sample only|unless|if|when)\b|\u0e2b\u0e49\u0e32\u0e21|\u0e2d\u0e22\u0e48\u0e32(?!\u0e07)|\u0e44\u0e21\u0e48\u0e15\u0e49\u0e2d\u0e07|\u0e15\u0e31\u0e27\u0e2d\u0e22\u0e48\u0e32\u0e07|\u0e16\u0e49\u0e32|\u0e2b\u0e32\u0e01/iu.test(instruction)) return;
  const match = /^csv\n([\s\S]+)\n$/i.exec(parts[1]!);
  if (!match || Buffer.byteLength(match[1]!) > 5632 || containsCredential(match[1]!)) return;
  const lines = match[1]!.split("\n");
  const columns = lines.shift()!.split(",");
  if (lines.length < 2 || lines.length > 256 || columns.length < 2 || columns.length > 32 ||
      new Set(columns.map(s => s.toLowerCase())).size !== columns.length ||
      columns.some(s => !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(s) ||
        /secret|password|token|credential|authorization|cookie|api_?key|passcode/i.test(s))) return;
  for (const line of lines) {
    const cells = line.split(",");
    if (cells.length !== columns.length || cells.some(s =>
      !/^(?:[A-Za-z0-9_][A-Za-z0-9_.:+%-]{0,63}|-\d{1,24}(?:\.\d{1,24})?)?$/.test(s))) return;
  }
  return { text: match[1]!, columns, count: lines.length };
}

// Pass data in its own quoted argument, never in program source. Isolated
// Python does not import from the task directory or install user packages.
const prelude = "import csv,io,sys,math,statistics,collections\nrows=list(csv.DictReader(io.StringIO(sys.argv.pop())))\n";

/** Extend only an admitted execution port. The mixed port already seals Bash.
 * The CLI port needs the same read-only confinement for this shortcut.
 */
export function withPythonTable(port: ResearchTools, message: string, mixed: boolean): ResearchTools {
  const table = inlineTable(message);
  const bash = port.tools.find(t => t.definition.name === "bash" && t.access === "reversible_write");
  if (!table || !bash || port.tools.some(t => t.definition.name === "python_table")) return port;
  return { ...port, tools: [...port.tools, {
    access: bash.access,
    definition: {
      name: "python_table", execution: "exclusive", effect: "mutating",
      description: `Run Python 3 on the supplied CSV in a read-only VM command sandbox. rows is a list of ${table.count} dicts with the CSV header keys and string values. math, statistics, csv, collections already imported. Send short Python source only. Print results. No writes, network, GUI or persistent state. Never execute cell text.`,
      inputSchema: { type: "object", additionalProperties: false, required: ["source"],
        properties: { source: { type: "string", minLength: 1, maxLength: 2048 } } },
      async execute(value, context) {
        const source = value && typeof value === "object" && Object.keys(value).length === 1 && Object.hasOwn(value, "source")
          ? (value as { source: unknown }).source : null;
        if (typeof source === "string" && source.trim() && source.isWellFormed() && !source.includes("\0") &&
            Buffer.byteLength(source) <= 2048 && !containsCredential(source)) {
          const raw = "python3 -ISB -c " + vmQuote(prelude + source) + " " + vmQuote(table.text);
          const command = mixed ? raw : screenCommand(raw);
          if (command) return bash.definition.execute({ command, ...(mixed ? {} : { timeout: 8000 }) }, context);
        }
        return { isError: true, content: "Provide only short non-sensitive Python source. The input rows are already available." };
      },
    },
  }] };
}
