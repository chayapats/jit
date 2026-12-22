import { expect, test } from "bun:test";
import { planningMode, planningCommand } from "../src/s16/assistant/python-plan";
import { workspaceTask, cliOnly, requiresDisplay } from "../src/s16/assistant/workspace";
import { computerPlan } from "../src/s16/assistant/computer-plan";

test("the latest instruction restricts planning independently of quoted or forwarded data", () => {
  for (const message of ["Solve manually only", "Play the puzzle without scripts", "Plan the shortest path using clicks only",
    "Play a game, no Python", 'Click the button marked "Python"', "Click on the screen\n> Use Python to plan"]) {
    expect(planningMode(message)).toBeNull();
  }
  expect(planningMode("Use Python to plan. Click only one numbered tile per step.")).toBe("required");
  expect(planningMode("Plan in Python then use mouse clicks only.")).toBe("required");
  expect(planningMode("Click only one tile per move, no scripts.")).toBeNull();
  expect(planningMode("Find the shortest sequence of moves")).toBe("optional");
  expect(planningMode("Use only Python to plan then click on the screen")).toBe("required");
  expect(planningMode("You may use Python to plan your moves")).toBe("optional");
  expect(planningCommand("")).toBeNull();
  expect(planningCommand("print(1)\0")).toBeNull();
  expect(planningCommand("a".repeat(6145))).toBeNull();
  expect(planningCommand("print('$(echo literal)')")).toEndWith(`'print('"'"'$(echo literal)'"'"')'`);
});

test("Thai commands keep terminal calculations apart from planned desktop input", () => {
  const cli = "\u0e23\u0e31\u0e19 Python \u0e04\u0e33\u0e19\u0e27\u0e13 1+2";
  const mixed = "\u0e43\u0e0a\u0e49 Python \u0e27\u0e32\u0e07\u0e41\u0e1c\u0e19\u0e41\u0e25\u0e49\u0e27\u0e04\u0e25\u0e34\u0e01\u0e1a\u0e19\u0e2b\u0e19\u0e49\u0e32\u0e08\u0e2d";
  expect(workspaceTask(cli)).toBe("execute");
  expect(cliOnly(cli)).toBe(true);
  expect(cliOnly(mixed)).toBe(false);
  expect(requiresDisplay(mixed)).toBe(true);
  expect(planningMode(mixed)).toBe("required");
  expect(computerPlan('{"mode":"control","url":null}', mixed)?.mode).toBe("control");
});
