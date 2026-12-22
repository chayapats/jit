import { outcomeReport } from "../ops/assistant/autonomy";
import { expect, test } from "bun:test";
import { trialFixture } from "./fixtures/h16-owner-trial";
import { comparisonRows, derivedPercentage, verifyCitations } from "../src/s16/assistant/figures";
import { publicTools } from "../src/s16/assistant/public-tools";

const sources = [
  { title: "April", excerpt: "Price 12.10 USD", published: null, url: "https://example.org/april" },
  { title: "May", excerpt: "Price 13.30 USD", published: null, url: "https://example.net/may" },
];
const findings = sources.map(({excerpt}, i) => ({source: i + 1, quote: excerpt}));
const rows = findings.map((f, i) => ({...f, number: i ? "13.30" : "12.10"}));

test("numbers stay bound to cited observations and search summaries require page reads", () => {
  const pages = new Map<number, string[]>();
  expect(verifyCitations("Price 12.10. [1]", sources, pages)).toBe(true);
  expect(() => verifyCitations("12.10 [2]", sources, pages)).toThrow();
  // A list number is not a figure, but the sentence behind it is still checked.
  expect(verifyCitations("1. The April price was 12.10 USD [1].\n2) May was 13.30 USD [2].", sources, pages)).toBe(true);
  expect(() => verifyCitations("1. The April price was 13.30 USD [1].", sources, pages)).toThrow();
  expect(() => verifyCitations("The price rose by 1. [2]", sources, pages)).toThrow();
  expect(() => verifyCitations("2.1 [1]", sources, pages)).toThrow();
  expect(() => verifyCitations("12.10 [1]", [{ ...sources[0]!, summary: true }], pages)).toThrow();
  pages.set(1, ["Checked 12.10 USD"]);
  verifyCitations("ราคา ๑๒.๑๐ [1]", [{...sources[0]!,summary:true}], pages);
  const evidence = sources.map(s => ({text:s.excerpt}));
  expect(comparisonRows([{...rows[0], quote:"Price 12", number:"12"}, rows[1]], evidence)).toBeNull();
  expect(comparisonRows([rows[0], rows[0]], evidence)).toBeNull();
  const euros = "Price 13.30 EUR";
  expect(comparisonRows([rows[0], {...rows[1], quote:euros}], [evidence[0]!, {text:euros}])).toBeNull();
  expect(comparisonRows(rows.toReversed(), evidence)?.difference).toBe("-1.2");
  expect(comparisonRows([{...rows[0], number:"999"}, rows[1]], evidence)).toBeNull();
});

test("an enrolled report compares two observations, corrects a bad argument and delivers a readable artifact", async () => {
  let reads = 0;
  const f = await trialFixture(undefined, { lookup: async () => ++reads === 1 ? [] : structuredClone(sources) });
  try {
    const { revision } = await (await f.request("codex-account")).json();
    await f.request("codex-account", { action:"enableWorkspace", revision });
    f.state.calls = [
      {tool:"public_lookup", arguments:{}},
      {tool:"public_lookup", arguments:{}},
      {tool:"jit_compare", arguments:{rows:[{...rows[0],number:"100"}, rows[1]]}},
      {tool:"jit_compare", arguments:{rows}},
      {tool:"file_create", arguments:{findings, assessment:"Difference of 1.20 USD."}},
    ];
    const row = await f.message("Create a report to compare the latest market news", "market", {model:"gpt-6.2-sol", effort:"medium"});
    expect(row.state).toBe("done");
    expect(f.state.successes).toEqual([false,true,false,true,true]);
    expect(reads).toBe(2);
    expect(row.files.artifacts).toHaveLength(1);
    const file = row.files.artifacts[0];
    const get = () => f.request("requests/market/artifacts/" + file.id);
    const text = await (await get()).text();
    expect(text).toContain("[1] | 12.10\n[2] | 13.30\nDifference | 1.2");
    for (const s of sources) expect(text).toContain(s.url);
    expect(Bun.CryptoHasher.hash("sha256", text, "hex")).toBe(file.sha256);
    await f.restart();
    expect(await (await get()).text()).toBe(text);
    expect(f.state.turns).toBe(1);
    expect(outcomeReport(f.service.conversation.store.db, 0, Number.MAX_SAFE_INTEGER)).toMatchObject({
      total:1, outcomes:{ observed:1, answerOnly:0 }, checks:{ artifact_readback:1, exact_quotes:1, decimal_comparison:1 },
    });
  } finally { await f.close(); }
}, 20000);

test("read retries need another callback, time, and live authority, with a hard failure bound", async () => {
  let reads = 0, time = 60000, live = true;
  const tools = publicTools("Latest news", async () => { reads++; throw Error("offline"); })!;
  const signal = new AbortController().signal;
  tools.bind(sources, async () => [], () => { if (!live) throw Error("revoked"); }, signal,
    {remainingMs: () => time, searchMs: 1000});
  const open = () => tools.tools.find(t => t.definition.name === "jit_open")!.definition.execute(
    {source:1, offset:0}, {signal, workspace:{ root:"/empty", launchCwd:"/empty", extraRoots:[] }});
  expect((await open()).isError).toBe(true);
  time = 9000;
  await open();
  live = false;
  await expect(open()).rejects.toThrow("revoked");
  expect(reads).toBe(1);
  live = true; time = 60000;
  await open(); await open();
  expect(reads).toBe(2);
  await tools.close();
});

test("restart preserves a lost acknowledgement as unknown and a blocked provider can be stopped without releasing its reply", async () => {
  const {chatFixture} = await import("./fixtures/h16-chat");
  const {f, config, hold} = await chatFixture(undefined, {tune(options) {
    return {...options, codexChat:{...options.codexChat!, assistant:{workspaceReady:()=>true, fileResource:"computer", reader:{lookup:async()=>null}}}};
  }});
  const report = () => outcomeReport(f.service.conversation.store.db, 0, Number.MAX_SAFE_INTEGER);
  try {
    config.lostAck = true;
    expect(await f.chat("Run a command in the VM", "lost")).toMatchObject({harnessStage:"turn_ack", result:null});
    config.lostAck = false;
    await f.reopen();
    expect(config.launches).toBe(1);
    expect(report()).toMatchObject({total:1, outcomes:{unknown:1}, interruptionStages:{turn_ack:1}});
    const block = hold();
    try {
      const run = f.chat("Hello", "blocked");
      await block.entered.promise;
      // The fixture writes the ack before blocking. Wait for the controller to consume it.
      for (let i = 0; i < 100 && f.service.conversation.store.request("blocked").harnessStage !== "response"; i++) await Bun.sleep(2);
      f.service.conversation.controlWork(f.owner, "blocked", true, 0);
      expect(f.service.conversation.store.request("blocked").control?.paused).toBe(true);
      f.service.conversation.stop(f.owner, "blocked");
      expect(await run).toMatchObject({state:"stopped", result:null});
      expect(report()).toMatchObject({total:2, outcomes:{unknown:1, stopped:1}, interruptionStages:{response:1}});
    } finally { block.release.resolve(); }
  } finally { await f.close(); }
}, 15000);

test("repeated failing reads spend call receipts without dispatch and permit a different observation", async () => {
  const {chatFixture} = await import("./fixtures/h16-chat");
  const {f, config, script, replies} = await chatFixture(undefined, {tune(options) {
    return {...options, codexChat:{...options.codexChat!, assistant:{workspaceReady:()=>true, fileResource:"computer", reader:{lookup:async()=>sources}}}};
  }});
  try {
    const missing = {tool:"jit_open", arguments:{source:99,offset:0}};
    script.calls = [missing,missing,missing,{tool:"jit_search",arguments:{focus:"primary"}}];
    config.reply = "Price 12.10 [1]";
    const row = await f.chat("Check the latest news", "retry");
    expect(replies[2]?.contentItems[0]?.text).toContain("No dispatch");
    expect(row.toolCalls).toBe(4);
    expect(row.checks).toContain("cited_figures");
    expect(row.result).toContain("12.10");
  } finally { await f.close(); }
});

test("derived percentages require a quoted pair for the right metric, direction, precision and denominator", () => {
  const paired = ["Campaign saves increased from 100 to 128."];
  expect(derivedPercentage("Saves grew by 28%.", paired)).toBe(true);
  expect(derivedPercentage("ยอดขายลดลง 12.5%", ["ยอดขายลดลงจาก 80 เป็น 70"])).toBe(true);
  for (const wrong of ["Saves grew by 28.1%.", "Views grew by 28%.", "Saves fell by 28%.", "Saves grew by 28%. Cost 99."])
    expect(derivedPercentage(wrong, paired)).toBe(false);
  expect(derivedPercentage("Clicks grew by 100%", ["Clicks increased from 0 to 5"])).toBe(false);
});
