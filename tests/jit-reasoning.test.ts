import { test, expect } from "bun:test";
import { suggestedChoice } from "../src/s16/client/reasoning";
import { trialFixture } from "./fixtures/h16-owner-trial";

test("automatic effort uses the live catalog and preserves exact pins including a withdrawn pair", () => {
  const models = [{model:"gpt-6.2-sol",efforts:["low","medium","high"]}, {model:"gpt-6.3-astra",efforts:["high","xhigh"]}];
  const choose = (text: string, files = 0, partial = false) => suggestedChoice(models, undefined, text, files, partial);
  expect(choose("Hello")?.effort).toBe("low");
  expect(choose("สรุปเอกสารนี้",1)?.effort).toBe("medium");
  expect(choose("เปรียบเทียบรายงาน",1)?.effort).toBe("high");
  expect(choose("Implement a migration and run tests")).toEqual({model:"gpt-6.3-astra",effort:"high"});
  expect(choose("ทำต่อ เปรียบเทียบรายงาน",1,true)?.effort).toBe("xhigh");
  expect(choose('Translate "implement a migration and run tests"')?.effort).toBe("low");
  expect(choose("Use Python to plan and click the tiles on the screen")).toEqual({model:"gpt-6.3-astra",effort:"high"});
  expect(choose("Run Python to calculate a sum")?.effort).toBe("low");
  expect(choose("Read the desktop screen")?.effort).toBe("low");
  models.pop();
  expect(choose("Debug and verify carefully")?.model).toBe("gpt-6.2-sol");
  const pin = {model:"gpt-6.3-astra", effort:"low"};
  expect(suggestedChoice(models, pin, "Debug and verify carefully", 1, false)).toBe(pin);
});

test("the reviewed account and exact provider negotiation still gate an automatic choice", async () => {
  const f = await trialFixture(undefined, {lookup: async () => null});
  try {
    const {revision} = await (await f.request("codex-account")).json();
    await f.request("codex-account", {action:"enableWorkspace",revision});
    const {choices} = await (await f.request("codex-account")).json();
    const text = "Review the architecture and verify risks in depth";
    const pair = suggestedChoice(choices, undefined, text, 0, false)!;
    expect(pair).toEqual({model:"gpt-6.3-astra",effort:"xhigh"});
    expect((await f.message(text,"complex",pair)).state).toBe("done");
    expect(f.state.choices).toEqual([pair.model + "/" + pair.effort]);
    f.state.downgrade = true;
    expect((await f.message(text,"changed",pair)).result).toBeNull();
    expect(f.state.turns).toBe(1);
  } finally { await f.close(); }
});
