import { expect, test } from "bun:test";
import { classifyThreadWait } from "../ops/evidence/h16-transport";

const waiting = { threadId: "t", runId: "r", status: "waiting", reply: null, error: null };
const classify = (exit: number, changes: Record<string, unknown>) =>
  classifyThreadWait(exit, JSON.stringify({ ...waiting, ...changes }), "t", "r");

test("the CLI reports finished work, failure or a wait, never an approval", () => {
  expect(classify(0, { status: "completed", reply: "ok" })).toBe("completed");
  for (const status of ["cancelled", "failed", "interrupted", "rolled_back"]) {
    expect(classify(1, { status })).toBe("failed");
  }
  expect(classify(2, {})).toBe("waiting");
  expect(classify(2, { reply: "approve" })).toBe("invalid");
  expect(classify(0, {})).toBe("invalid");
  expect(classify(2, { status: "completed" })).toBe("invalid");
  expect(classify(2, { runId: "later" })).toBe("invalid");
  expect(classify(2, { threadId: "other" })).toBe("invalid");
  for (const raw of ["", "{", "null", "[]", "x".repeat(65537)]) {
    expect(classifyThreadWait(2, raw, "t", "r")).toBe("invalid");
  }
});

// Original protocol examples. This measures which facts survive each wire representation.
// No simulated owner, action executor or provider is trusted to actually approve anything.
const scope = { threadId: "t", turnId: "u", itemId: "i" };
const requests = [
  { id: 11, method: "item/commandExecution/requestApproval", params: { ...scope, approvalId: "a", kind: "command", command: "pwd", cwd: "/work" } },
  { id: 12, method: "item/commandExecution/requestApproval", params: { ...scope, approvalId: "b", kind: "command", command: "ls", cwd: "/work" } },
  { id: 13, method: "item/permissions/requestApproval", params: { ...scope, permissions: { network: { enabled: true } } } },
  { id: 14, method: "item/tool/requestUserInput", params: { ...scope, questions: [{ id: "style", question: "Which format?" }] } },
];

test("one thread wait cannot distinguish a question, a permission grant or concurrent callbacks", () => {
  const waits = requests.map(() => classify(2, {}));
  expect(new Set(waits)).toEqual(new Set(["waiting"]));
  const direct = new Map(requests.map(request => [request.id, request]));
  expect(direct.size).toBe(4);
  expect(direct.get(14)?.method).toBe("item/tool/requestUserInput");
  expect(direct.get(13)?.method).toBe("item/permissions/requestApproval");
  const first = direct.get(11)!.params, second = direct.get(12)!.params;
  expect(first.itemId).toBe(second.itemId);
  expect("approvalId" in first && "approvalId" in second && first.approvalId !== second.approvalId).toBe(true);
});

test("a fresh connection cannot prove receipt of an earlier decision from an RPC id", () => {
  const key = (connection: number, id: number) => JSON.stringify([connection, scope.threadId, scope.turnId, id]);
  const pending = new Map(requests.map(request => [key(1, request.id), request.method]));
  const sent = new Set<string>();
  function deny(connection: number, id: number) {
    const callback = key(connection, id);
    const method = pending.get(callback);
    if (!method || method === "item/tool/requestUserInput") return null;
    pending.delete(callback);
    sent.add(callback);
    return { id, result: method === "item/permissions/requestApproval" ? { permissions: {}, scope: "turn" } : { decision: "decline" } };
  }
  expect(deny(1, 14)).toBeNull();
  expect(deny(1, 13)?.result.permissions).toEqual({});
  expect(deny(1, 12)).toEqual({ id: 12, result: { decision: "decline" } });
  expect(deny(1, 12)).toBeNull();
  expect(pending.has(key(1, 11))).toBe(true);
  pending.clear(); // EOF after writing a reply. Keep its unresolved receipt, retire live callbacks.
  expect(deny(2, 11)).toBeNull();
  expect(deny(2, 12)).toBeNull();
  expect(sent.has(key(1, 12))).toBe(true);
});
