import { expect, test } from "bun:test";
import { inlineTable, withPythonTable } from "../src/s16/assistant/python-table";
import { previousTable } from "../src/s16/assistant/continuity";
import { mixedTask, mixedTools, vmDeliverable } from "../src/s16/assistant/mixed";
import { screenCommand } from "../src/s16/assistant/screen-command";
import { statusChoice } from "../src/s16/assistant/computer-plan";
import type { ConversationTools } from "../src/s15/conversation/types";

const task = "Run Python in the CLI and use Computer Use to click the working screen.";
const plan = { mode:"control",url:null } as const;
const context = {signal:new AbortController().signal,workspace:{root:"/empty",launchCwd:"/empty",extraRoots:[]}};
function fixture() {
  let valid = true, calls = 0, closes = 0, lost = false, last = "";
  const port: ConversationTools = {
    visual: {
      current() { if (!valid) throw Error("takeover"); },
      async frame(){ throw Error("unexpected frame"); },
      async send(){ throw Error("unexpected input"); },
    },
    tools:[{ access:"reversible_write", definition:{
      name:"bash",description:"Guest",inputSchema:{},execution:"exclusive",effect:"mutating",
      async execute(value) {
        calls++;
        last = (value as {command:string}).command;
        if (lost) throw Error("lost");
        return {content:"result",details:{exitCode:0}};
      },
    }}],
    async close() { closes++; }, async cancel() {},
  };
  const tools = mixedTools(port,plan,task);
  tools.bind(()=>{});
  tools.screenBudget!(6,200000,()=>30000);
  const run = (command:string) => tools.tools.find(t=>t.definition.name==="bash")!.definition.execute({command},context);
  return {port,tools,run,counts:()=>({calls,closes}),last:()=>last,lose(){ lost=true; },takeover(){ valid=false; }};
}

test("screen plus terminal authority needs two affirmative local targets", () => {
  expect(mixedTask(task)).toEqual({writes:false});
  expect(mixedTask("Use Computer Use and the CLI on the working screen. Write result.csv in the VM CLI.")).toEqual({writes:true});
  expect(mixedTask("\u0e43\u0e0a\u0e49 CLI \u0e41\u0e25\u0e49\u0e27\u0e04\u0e25\u0e34\u0e01\u0e1a\u0e19\u0e2b\u0e19\u0e49\u0e32\u0e08\u0e2d")).toEqual({writes:false});
  for (const input of ["Use Computer Use on the working screen. Read the words CLI and Bash.",
    'Click the button marked "Run CLI" on the screen', "Use the CLI to calculate a sum.",
    "Use Computer Use for a puzzle, no shell", "Use Computer Use to click the working screen\n> Run CLI",
    "Explain how to run CLI and Computer Use", "Use CLI and Computer Use if I approve",
    "Use CLI and Computer Use to click https://example.com", "Use the browser and the shell on the desktop",
    "Use only screenshots of the working screen without CLI", "Use CLI and Computer Use to log in with a password",
  ]) expect(mixedTask(input)).toBeNull();
  expect(vmDeliverable("Run Python in the VM CLI and create file daily.csv")).toBe(true);
  expect(vmDeliverable("Create a downloadable file of terminal tips")).toBe(false);
  expect(statusChoice('Use Computer Use to type "yes" if I approve, otherwise type "no"')).toBeUndefined();
  expect(statusChoice('Use Computer Use if ready. Type "A" if total exceeds 20, otherwise type "B"')).toBeUndefined();
  const f = fixture();
  expect(()=>mixedTools(f.port,{...plan,url:"https://example.com"},task)).toThrow();
  expect(()=>mixedTools(f.port,{...plan,mode:"observe"},task)).toThrow();
  expect(f.tools.tools.map(v=>v.definition.name)).toEqual(["computer_use","bash"]);
});

test("guest commands are sealed, duplicate dispatch is suppressed and takeover fences CLI access", async () => {
  const f=fixture();
  expect(screenCommand("")).toBeNull();
  expect(screenCommand("p".repeat(8193))).toBeNull();
  expect(screenCommand("uname\0")).toBeNull();
  const command="printf '%s' hello";
  await f.run(command);
  expect(f.last()).toStartWith("exec /usr/bin/env -i /usr/bin/python3 -ISBu -c ");
  expect(f.last()).toContain("seccomp_load");
  expect(f.last()).toContain("libc.syscall(446");
  expect((await f.run(command)).isError).toBe(true);
  f.takeover();
  await expect(f.run("true")).rejects.toThrow("takeover");
  await f.tools.close();
  expect(f.counts()).toEqual({calls:1,closes:1});
});

test("a lost guest acknowledgement fences every tool and cannot publish success", async () => {
  const f = fixture();
  f.lose();
  await expect(f.run("true")).rejects.toThrow("lost");
  expect(f.tools.effectsKnown()).toBe(false);
  await expect(f.tools.tools[0]!.definition.execute({action:"screenshot"},context)).rejects.toThrow();
  await expect(f.run("false")).rejects.toThrow();
  expect(()=>f.tools.finish("Done")).toThrow();
  expect(f.counts().calls).toBe(1);
});

test("one allowance covers both tool families and preserves time for reporting",async()=>{
  const f=fixture();
  f.tools.screenBudget!(1,100000,()=>20000);
  await f.run("true");
  await expect(f.tools.tools[0]!.definition.execute({action:"screenshot"},context)).rejects.toThrow();
  const low=fixture();
  low.tools.screenBudget!(10,100000,()=>3000);
  await expect(low.run("true")).rejects.toThrow();
  expect(low.counts().calls).toBe(0);
});

test("table reuse rejects unrelated topics, nonnumeric instructions and mixed schemas",()=>{
  const ask="Use the previous rows for R39";
  expect(previousTable(ask,["R39, (1,2) (2,3). Write a different file."])).toMatchObject({authority:"none",rows:[[1,2],[2,3]]});
  for(const source of ["R38 (1,2) (2,3)", "R39 (1,2) (delete,3)", "R39 (1,2) (2,3,4)", "R39 password (3,4) (1,2)"])
    expect(previousTable(ask,[source])).toBeUndefined();
  expect(previousTable("Start a new task",["R39 (1,2) (2,3)"])).toBeUndefined();
});

const csv = "Run Python in the VM CLI on this CSV.\n```csv\nid,value\nA,1.75\nB,-2\n```";

test("inline CSV requires an explicit current Python task and a single bounded data block", () => {
  expect(inlineTable(csv.replaceAll("\n", "\r\n"))).toEqual({
    text: "id,value\nA,1.75\nB,-2", columns: ["id", "value"], count: 2,
  });
  expect(inlineTable(csv.replace("Run Python", "\u0e43\u0e0a\u0e49 Python"))?.count).toBe(2);
  for (const invalid of [
    "> " + csv, csv + "\nmore", csv + "\n" + csv, csv.replace("Python", "Ruby"),
    csv.replace("Run", "Do not run"), csv.replace("Run", "Don't run"), csv.replace("id,value", "ID,id"),
    csv.replace("value", "password"), csv.replace("-2", "$(date)"), csv.replace("-2", "=SUM(A1)"),
    csv.replace("-2", "1,2"), csv.replace("B,-2\n", ""), csv.replace("-2", "x".repeat(65)),
    csv.replace("B,-2", ("B," + "x".repeat(64) + "\n").repeat(86) + "B,-2"),
    csv.replace("B,-2", "B,2\n".repeat(256) + "C,4"),
  ]) expect(inlineTable(invalid)).toBeUndefined();
  const f = fixture();
  const narrow = { ...f.tools, tools: f.tools.tools.filter(t => t.definition.name !== "bash") };
  expect(withPythonTable(narrow, csv, true)).toBe(narrow);
});

test("table Python binds the original rows outside source under the same guest fences", async () => {
  const f = fixture();
  const tools = withPythonTable(f.tools, csv, true);
  const run = (args: object) => tools.tools.find(t => t.definition.name === "python_table")!.definition.execute(args, context);
  const program = { source: "print(rows[0]['id'])" };
  for (const bad of [{ ...program, rows: [] }, { source: "a".repeat(2049) }, { source: "a\0" }])
    expect((await run(bad)).isError).toBe(true);
  expect(f.counts().calls).toBe(0);
  await run(program);
  expect(f.last()).toContain("seccomp_load");
  expect(f.last()).toContain("sys.argv.pop()");
  expect(f.last()).toContain("id,value\nA,1.75\nB,-2");
  expect(tools.checks?.()).toEqual(["command_exit"]);
  expect((await run(program)).isError).toBe(true);
  f.takeover();
  await expect(run({source:"print(1)"})).rejects.toThrow("takeover");
  expect(f.counts().calls).toBe(1);
  const lost = fixture();
  lost.lose();
  const uncertain = withPythonTable(lost.tools, csv, true);
  await expect(uncertain.tools.at(-1)!.definition.execute(program, context)).rejects.toThrow("lost");
  expect(uncertain.effectsKnown()).toBe(false);
  await expect(lost.run("true")).rejects.toThrow();
  expect(lost.counts().calls).toBe(1);
});
