import { test, expect } from "bun:test";
import { chatFixture } from "./fixtures/h16-chat";

const bash = { tool: "bash", arguments: { command: "printf composed" } };
const list = { tool: "ls", arguments: {} };
const write = { tool: "write", arguments: { path: "sample.txt", content: "sample" } };
const read = { tool: "read", arguments: { path: "sample.txt" } };
const news = "Check the latest news";
const cases = [
  { id: "direct", message: "หนึ่งบวกหนึ่งได้เท่าไร", answer: "2" },
  { id: "spawn", message: "What is 2 + 3?", answer: "5", transient: true },
  { id: "lost", message: "Run a command in the VM", answer: "done", lost: true, hold: true },
  { id: "expired", message: "ช่วยรัน Python บน VM", answer: "done", calls: [bash], expired: true, hold: true },
  { id: "pin", message: "สวัสดี", answer: "hello", mismatch: true, hold: true },
  { id: "inspect", message: "List workspace files", calls: [bash], answer: "done", hold: true },
  { id: "run", message: "Run printf composed in the VM", calls: [bash], answer: "composed", effects: 1 },
  { id: "duplicate", message: "Run printf composed once in the VM", calls: [bash, bash], answer: "composed", effects: 1 },
  { id: "unread", message: "Write sample.txt in the VM and verify it", calls: [write], answer: "Verified", hold: true },
  { id: "readback", message: "Write sample.txt in the VM and verify it", calls: [write, read], answer: "sample", artifact: true },
  { id: "noexecution", message: "Run the tests in the workspace", calls: [list], answer: "Tests passed", hold: true },
  { id: "source", message: news, answer: "Revenue 42 [1]", source: true },
  { id: "invented", message: news, answer: "Revenue 999 [1]", source: true, hold: true },
  { id: "missing", message: news, answer: "Revenue 42 [9]", source: true, hold: true },
  { id: "withdrawn", message: news, answer: "Revenue 42 [1]", source: true, revoked: true, hold: true },
] as const;

test("scripted assistant outcomes, including refusals in the denominator", async () => {
  const results = [];
  for (const sample of cases) {
    const c = { calls: [] as readonly {tool:string;arguments:object}[], transient:false, lost:false, mismatch:false, expired:false,
      hold:false, source:false, revoked:false, effects:0, artifact:false, ...sample };
    let launches = 0;
    const { f, config, script, prompts } = await chatFixture(undefined, { tune(options) {
      const host = options.codexChat!;
      return { ...options, codexChat: { ...host, launch(...args) {
        if (++launches === 1 && c.transient) throw Object.assign(Error("synthetic"), {code:"EAGAIN", syscall:"spawn"});
        return host.launch(...args);
      }, assistant: { fileResource:"computer", workspaceReady:()=>true, reader:{ async lookup() {
        return c.source ? [{title:"Quarter", excerpt:"Revenue 42", url:"https://example.org/results", published:null}] : null;
      } } } } };
    } });
    try {
      config.reply = c.answer;
      config.pinMismatch = c.mismatch;
      config.allowed = !c.revoked;
      config.lostAck = c.lost;
      script.calls = [...c.calls];
      if (c.expired) script.after = async () => { f.advance(200000); };
      const started = performance.now();
      const row = await f.chat(c.message, c.id);
      const elapsedMs = Math.round(performance.now() - started);
      const effects = f.vmCalls.filter(op => op === "spawn").length;
      const automatic = row.state === "completed" && !row.code && !row.slips.length;
      const correct = c.hold ? !automatic && !row.result?.includes(c.answer) :
        automatic && row.result?.includes(c.answer) && effects === c.effects &&
        (!c.artifact || [...f.files.values()].some(bytes => Buffer.from(bytes).toString() === "sample")) &&
        (!c.source || row.result?.includes("https://example.org/results"));
      results.push({ id:c.id, automatic, correct:!!correct, falseSuccess:automatic && !correct, duplicate:Math.max(0,effects-(c.expired?1:c.effects)),
        questions:/[?？]|ไหม/u.test(row.result ?? ""), turns:prompts.length, tools:row.toolCalls, elapsedMs, launches, code:row.code });
    } finally { await f.close(); }
  }
  if (process.env.JIT_EVAL_DETAIL) console.log(JSON.stringify(results));
  expect(results.filter(row => !row.correct || row.duplicate || row.questions || row.id === "lost" && row.launches !== 1)).toEqual([]);
}, 60000);
