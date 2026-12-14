import { createInterface } from "node:readline";

const emit = (frame: object) => process.stdout.write(JSON.stringify(frame) + "\n");
const input = createInterface({ input: process.stdin });
emit({ method: "thread/started", params: {
  environments: [{ environmentId: "guest", cwd: "/workspace", runtimeWorkspaceRoots: ["/workspace"] }],
  roots: ["/workspace"],
} });
emit({ method: "item/commandExecution/requestApproval", id: "approval-1", params: {
  threadId: "thread", turnId: "turn", itemId: "item", kind: "command", environmentId: "guest", cwd: "/workspace",
  command: "pwd", availableDecisions: ["accept", "acceptForSession", "decline"], startedAtMs: 1000,
} });
let count = 0;
for await (const line of input) {
  if (++count === 1) {
    if (line !== JSON.stringify({ id: "approval-1", result: { decision: "accept" } })) process.exit(3);
    emit({ method: "fixture/writeObserved" });
    continue;
  }
  if (line !== JSON.stringify({ method: "fixture/finish" }) || count !== 2) process.exit(4);
  if (process.argv[2] === "lost") process.exit(0);
  emit({ method: "serverRequest/resolved", params: { threadId: "thread", requestId: "approval-1" } });
}
