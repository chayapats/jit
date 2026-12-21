import { expect, test } from "bun:test";
import { trialFixture } from "./fixtures/h16-owner-trial";
import { comparisonRows, verifyCitations } from "../src/s16/assistant/figures";
import { publicTools } from "../src/s16/assistant/public-tools";

const sources = [
  { title: "April", excerpt: "Price 12.10 USD", published: null, url: "https://example.org/april" },
  { title: "May", excerpt: "Price 13.30 USD", published: null, url: "https://example.net/may" },
];
const findings = sources.map(({excerpt}, i) => ({source: i + 1, quote: excerpt}));
const rows = findings.map((f, i) => ({...f, number: i ? "13.30" : "12.10"}));

test("numbers stay bound to cited observations and search summaries require page reads", () => {
  const pages = new Map<number, string[]>();
  expect(() => verifyCitations("12.10 [2]", sources, pages)).toThrow();
  expect(() => verifyCitations("2.1 [1]", sources, pages)).toThrow();
  expect(() => verifyCitations("12.10 [1]", [{ ...sources[0]!, summary: true }], pages)).toThrow();
  pages.set(1, ["Checked 12.10 USD"]);
  verifyCitations("ราคา ๑๒.๑๐ [1]", [{...sources[0]!,summary:true}], pages);
  const evidence = sources.map(s => ({text:s.excerpt}));
  expect(comparisonRows(rows.toReversed(), evidence)?.difference).toBe("-1.2");
  expect(comparisonRows([{...rows[0], number:"999"}, rows[1]], evidence)).toBeNull();
});

test("an enrolled report compares two observations, corrects a bad argument and delivers a readable artifact", async () => {
  const f = await trialFixture(undefined, { lookup: async () => structuredClone(sources) });
  try {
    const { revision } = await (await f.request("codex-account")).json();
    await f.request("codex-account", { action:"enableWorkspace", revision });
    f.state.calls = [
      {tool:"public_lookup", arguments:{}},
      {tool:"jit_compare", arguments:{rows:[{...rows[0],number:"100"}, rows[1]]}},
      {tool:"jit_compare", arguments:{rows}},
      {tool:"file_create", arguments:{findings, assessment:"Difference of 1.20 USD."}},
    ];
    const row = await f.message("Create a report to compare the latest market news", "market", {model:"gpt-6.2-sol", effort:"medium"});
    expect(row.state).toBe("done");
    expect(f.state.successes).toEqual([true,false,true,true]);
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
