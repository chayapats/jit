import { directPython, workspaceTask } from "../src/s16/assistant/workspace";
import { vmDeliverable } from "../src/s16/assistant/mixed";
import { expect, test } from "bun:test";
import { csvDestination, exportedCsv, exportPrelude, exportSuffix } from "../src/s16/assistant/csv-export";
import { chatFixture } from "./fixtures/h16-chat";

const task = "Run Python in the VM CLI to sum this CSV. Create file sums.csv in the VM. Read it back and verify." +
  "\n\x60\x60\x60csv\nid,value\nA,102\nB,209\n\x60\x60\x60";
const source = "csv_rows=[['id','total'],['all',sum(int(r['value']) for r in rows)]]";
const call = {tool:"python_table",arguments:{source,saveAs:"sums.csv"}};
const data = 'total 311\nJIT_CSV_ROWS=[["id","total"],["all","311"]]\n';

test("only a single affirmative owner destination can bind a table export",()=>{
  expect(csvDestination(task)).toBe("sums.csv");
  for (const change of ["Create file ../sums.csv","Create file sums.csv and other.csv","Do not create file sums.csv",
    "If asked create file sums.csv","Create file sums.csv.exe",'"Create file sums.csv"',"Create file sums.csv/child"])
    expect(csvDestination(task.replace("Create file sums.csv",change))).toBeUndefined();
  expect(csvDestination("Analyze\n\x60\x60\x60csv\nCreate file sums.csv\n\x60\x60\x60")).toBeUndefined();
});

test("the guest returns data only, keeping exact decimal cells and refusing malformed or active content",()=>{
  expect(exportedCsv(data)).toEqual({summary:"total 311",csv:"id,total\nall,311\n"});
  const rows = (x:unknown) => exportedCsv("\nJIT_CSV_ROWS="+JSON.stringify(x));
  expect(rows([["total"],["1.00"],["-0.003"]])?.csv).toBe("total\n1.00\n-0.003\n");
  for (const x of [null,[],[["x"]],[["a","b"],["r"]],[["a","a"],["x","y"]],[["h"],[{}]],
    ...["=42","+1","-1+5","@test"," h","a,b","foo\nbar","x".repeat(97)].map(v=>[["h"],[v]])])
    expect(rows(x)).toBeUndefined();
  expect(exportedCsv(data+data)).toBeUndefined();
  expect(exportedCsv(data.slice(0,-3))).toBeUndefined();
  const sample = "rows=[{'value':'102'},{'value':'209'}]\n";
  const script = "import math\n" + exportPrelude + sample + source +
    "\nassert abs(great_circle_km(0,0,0,90,10)-5*math.pi)<1e-9" + exportSuffix;
  // Only this fixed test program runs locally. Never execute a model response.
  const result = Bun.spawnSync(["python3","-ISB","-c",script]);
  expect(result.exitCode).toBe(0);
  expect(exportedCsv(result.stdout.toString())?.csv).toBe("id,total\nall,311\n");
});

async function fixture(output = data, tools = 10) {
  return chatFixture(undefined,{tune(o){
    const parent = {turns:1,activeMs:30000,inputBytes:100000,outputBytes:16384,tools};
    return {...o,computers:{idleStopMs:1800000,sweepMs:0},screen:{},
      vm:{...o.vm, transport(row){
        const vm=o.vm.transport!(row);
        const invoke=vm.invoke.bind(vm);
        vm.invoke=async (request,input)=>{
          const result=await invoke(request,input);
          if(request.op!=="spawn")return result;
          return {...result, stdout:Buffer.from(output).toString("base64"),totalBytes:Buffer.byteLength(output)};
        };
        return vm;
      }},
      codexChat:{...o.codexChat!,assistant:{reader:{lookup:async()=>null},fileResource:"computer",workspaceReady:()=>true},
        delegation:{parent,child:parent},screenImages:()=>true}};
  }});
}

test("one table submission uses separate charged CLI, write and full read receipts", async()=>{
  const {f,script,prompts,replies}=await fixture();
  try {
    script.calls=[call];
    const r=await f.chat(task,"csvwrite");
    expect(r).toMatchObject({state:"completed",code:null,toolCalls:3});
    expect(new Set(r.checks)).toEqual(new Set(["command_exit","file_readback"]));
    expect(f.vmCalls.filter(v=>v==="write")).toHaveLength(1);
    expect(prompts.at(-1)?.owner).toBe(task.split("\n")[0]!);
    expect(replies).toHaveLength(1);
    expect(replies[0]!.contentItems[0]!.text).toContain("all,311");
  } finally {await f.close()}
},15000);

test("a wrong path, malformed output or insufficient tool slots never starts the automatic write",async()=>{
  for(const [index,row] of [{output:data,saveAs:"other.csv",tools:10},{output:"bad",saveAs:"sums.csv",tools:10},
    {output:data,saveAs:"sums.csv",tools:2}].entries()){
    const {f,script}=await fixture(row.output,row.tools);
    try {
      script.calls=[{tool:"python_table",arguments:{source,saveAs:row.saveAs}}];
      const r=await f.chat(task,"csvdeny"+index);
      expect(r.code).not.toBeNull();
      expect(f.vmCalls).not.toContain("write");
      expect(r.checks??[]).not.toContain("file_readback");
    }finally{await f.close()}
  }
},20000);

test("another callback cannot repeat the export after a verified write",async()=>{
  const {f,script,replies}=await fixture();
  try {
    script.calls=[call,{tool:"python_table",arguments:{...call.arguments,source:source+"\nprint(311)"}}];
    await f.chat(task,"csvrepeat");
    expect(f.vmCalls.filter(v=>v==="write")).toHaveLength(1);
    expect(replies.map(r=>r.success)).toEqual([true,false]);
  }finally{await f.close()}
},15000);

test("an explicit VM destination survives ordinary file language and requires the named readback",async()=>{
  const label = "\u0e0a\u0e48\u0e27\u0e22\u0e17\u0e33\u0e44\u0e1f\u0e25\u0e4c CSV \u0e0a\u0e37\u0e48\u0e2d sums.csv \u0e43\u0e19 VM";
  const input = label + task.slice(task.indexOf("\n"));
  expect(vmDeliverable(input)).toBe(true);
  expect(workspaceTask(input)).toBe("execute");
  for (const phrase of ["Create file sums.csv for download", "Explain how to create sums.csv in the VM",
    "Do not create sums.csv in the VM", "If ready create sums.csv in the VM", '"Create sums.csv in the VM"'])
    expect(vmDeliverable(phrase)).toBe(false);
  const {f,script,offers}=await fixture();
  try {
    script.calls=[call];
    const result=await f.chat(input,"named");
    expect(result.checks).toContain("file_readback");
    expect(offers.at(-1)).toContain("python_table");
    script.calls=[{tool:"write",arguments:{path:"other.csv",content:"other"}},{tool:"read",arguments:{path:"other.csv"}}];
    expect((await f.chat(input,"miss")).code).toBe("partial_result");
  } finally {await f.close()}
},15000);

test("successful direct Python invocations have method evidence without storing commands",async()=>{
  for (const cmd of ["python3 -c 'print(4)'", "/usr/bin/python3 -ISB - <<'CODE'\nprint(42)\nCODE"])
    expect(directPython(cmd)).toBe(true);
  for (const cmd of ["echo python3", "python3 -c 'exit(1)' || true", "python3 -c \"bad\"; echo ok",
    "python3 - <<'PY'\nfail()\nPY\necho hi\nPY", "python3 - <<PY\nprint(1)\nPY"])
    expect(directPython(cmd)).toBe(false);
  const {f,script}=await fixture();
  try {
    script.calls=[{tool:"bash",arguments:{command:"python3 - <<'PY'\nprint(6*7)\nPY"}}];
    expect((await f.chat("Run Python in the VM CLI to multiply six by seven","python")).checks).toContain("python_exit");
  } finally {await f.close()}
},15000);
