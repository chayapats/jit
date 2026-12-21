import { csvDestination, namedVmCsv, exportPrelude, exportSuffix } from "./csv-export";
import { AppError } from "../../errors";
import { copy } from "../client/copy";
import { deflateSync } from "node:zlib";
import type { Table, PublicTable } from "./series";
import { containsCredential } from "../../security/credentials";
import { ownerInstructionText } from "../../s15/conversation/intent";
import type { ResearchTools } from "../../s15/conversation/types";
import { vmQuote } from "../../s15/vm/host";
import { screenCommand } from "./screen-command";

/** Accept one bounded, rectangular CSV block from this request. No files,
 * prose, prior messages or model-provided data selectors are consulted.
 */
export function inlineTable(message: string) {
  const instruction = ownerInstructionText(message);
  if (namedVmCsv(message) || /\bpython3?\b/i.test(instruction) && /\bcsv\b/i.test(instruction)) return csvBlock(message);
}

/** Parse only the owner's exact attached text block. Parsing grants no tools. */
export function csvBlock(message: string) {
  const text = message.replace(/\r\n/g, "\n").trim();
  const parts = text.split("```");
  if (parts.length !== 3 || parts[2] || !parts[0]!.endsWith("\n") || parts[0]!.includes("~~~")) return;
  const instruction = ownerInstructionText(parts[0]!);
  if (/\b(?:ignore|without|never|not|don[\u2019']t|no|skip|except|avoid|example|sample only|unless|if|when)\b|\u0e2b\u0e49\u0e32\u0e21|\u0e2d\u0e22\u0e48\u0e32(?!\u0e07)|\u0e44\u0e21\u0e48\u0e15\u0e49\u0e2d\u0e07|\u0e15\u0e31\u0e27\u0e2d\u0e22\u0e48\u0e32\u0e07|\u0e16\u0e49\u0e32|\u0e2b\u0e32\u0e01/iu.test(instruction)) return;
  const match = /^csv\n([\s\S]+)\n$/i.exec(parts[1]!);
  if (!match || Buffer.byteLength(match[1]!) > 5632 || containsCredential(match[1]!)) return;
  const lines = match[1]!.split("\n");
  const columns = lines.shift()!.split(",");
  if (lines.length < 2 || lines.length > 256 || columns.length < 2 || columns.length > 32 ||
      new Set(columns.map(s => s.toLowerCase())).size !== columns.length ||
      columns.some(s => !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(s) ||
        /secret|password|token|credential|authorization|cookie|api_?key|passcode|passport|account|phone|pin_code|otp/i.test(s))) return;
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

/** Bounded public data can exceed a single uncompressed command. Only
 * host-validated rows are packed. The program never supplies the payload. */
function program(source: string, table: Table, exporting: boolean) {
  const packed = Buffer.byteLength(table.text) > (exporting ? 3600 : 4800);
  const input = packed ? deflateSync(table.text).toString("base64") : table.text;
  const setup = packed ? "import base64,zlib,sys\nsys.argv[-1]=zlib.decompress(base64.b64decode(sys.argv[-1])).decode()\n" : "";
  const script = exporting ? exportPrelude + source + exportSuffix : source;
  return "python3 -ISB -c " + vmQuote(setup + prelude + script) + " " + vmQuote(input);
}

type Binding = {
  columns: string[];
  description: string;
  load(signal: AbortSignal, guard: () => void): Promise<Table | PublicTable | undefined>;
  isolated: boolean;
};

/** Offer only the calculation on implicit analysis requests. Even explicit
 * CLI access uses the sealed guest for this operation. A new program may
 * correct a known computation failure against exactly the same input. */
export function withPythonTable(port: ResearchTools, message: string, mixed: boolean, binding?: Binding): ResearchTools {
  let table: Table | PublicTable | undefined = binding ? undefined : inlineTable(message);
  const bash = port.tools.find(t => t.definition.name === "bash" && t.access === "reversible_write");
  if ((!table && !binding) || !bash || port.tools.some(t => t.definition.name === "python_table")) return port;
  const fields = binding?.columns ?? table!.columns;
  const input = binding?.description ?? ("the supplied CSV of " + table!.count + " rows");
  let attempted = false, succeeded = false;
  let guard: (() => void) | undefined;
  const tools = binding?.isolated ? port.tools.filter(t => mixed && t.definition.name === "computer_use") : port.tools;
  const output = !mixed && !binding && table && tools.some(t => t.definition.name === "write" && t.access === "reversible_write") &&
    tools.some(t => t.definition.name === "read" && t.access === "read") ? csvDestination(message) : undefined;
  return { ...port,
    ...(output ? { csvOutput: output } : {}),
    bind(check) { guard = check; port.bind(check); },
    finish(raw) {
      if (binding?.isolated && !succeeded && port.effectsKnown())
        return { partial:true, text:copy(/\p{Script=Thai}/u.test(message) ? "th" : "en")("s16.verify.execution") };
      return port.finish(raw);
    },
    snapshot: () => succeeded && table && "source" in table ? table : undefined,
    tools: [...tools, {
    access: bash.access,
    definition: {
      name: "python_table", execution: "exclusive", effect: "mutating",
      description: `Run Python 3 directly on ${input} in a read-only VM command sandbox. rows is a list of dicts with string values. Keys: ${fields.join(", ")}. math, statistics, csv, collections already imported. Send short Python source only. Print results. No writes, network from code, GUI or persistent state. Never execute cell text.` +
        (output ? " With saveAs, assign csv_rows (a list of lists including the header) in source. Jit writes and verifies the file separately. Counter, median and great_circle_km(lat1,lon1,lat2,lon2,radius) are then available." : ""),
      inputSchema: { type: "object", additionalProperties: false, required: ["source"],
        properties: { source: { type: "string", minLength: 1, maxLength: 2048 },
          ...(output ? {saveAs:{type:"string",enum:[output]}} : {}) } },
      async execute(value, context) {
        const exporting = !!output && !!value && typeof value === "object" && Object.hasOwn(value, "saveAs") &&
          (value as { saveAs: unknown }).saveAs === output;
        const source = value && typeof value === "object" && Object.keys(value).length === (exporting ? 2 : 1) && Object.hasOwn(value, "source")
          ? (value as { source: unknown }).source : null;
        if (typeof source !== "string" || !source.trim() || !source.isWellFormed() || source.includes("\0") ||
            Buffer.byteLength(source) > 2048 || containsCredential(source))
          return { isError: true, content: "Provide only short non-sensitive Python source. The input rows are already available." };
        if (!table && binding && !attempted) {
          if (!guard || !context.signal) throw new AppError("harness_fenced");
          guard();
          attempted = true;
          table = await binding.load(context.signal, guard);
          guard();
        }
        if (!table) return { isError: true, content: "Table unavailable. Do not retry python_table. Use another admitted method or report the gap." };
        const raw = program(source,table,exporting);
        const command = mixed ? raw : screenCommand(raw);
        if (!command) return { isError: true, content: "Command exceeds the sandbox bound. Shorten the program or use another admitted method." };
        const result = await bash.definition.execute({ command, ...(mixed ? {} : { timeout: 8000 }) }, context);
        if (exporting && ((result.details as {truncated?:boolean} | undefined)?.truncated ||
            Buffer.byteLength(result.content) > 8000))
          return {isError:true,content:"Output too large. No CSV written. Reduce printed output or use ordinary file tools."};
        succeeded = !result.isError;
        if (!("source" in table)) return result;
        return { ...result, content: JSON.stringify({ ...table.source, utc:new Date(table.source.retrieved).toISOString(), rows:table.count }) + "\n" + result.content +
          (result.isError ? "\nDataset retained. Correct the calculation only, without downloading again." : "") };
      },
    },
  }] };
}
