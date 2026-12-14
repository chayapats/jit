import { AppError } from "../../errors";
import { ownerInstructionText } from "../../s15/conversation/intent";
import type { ConversationPolicyWork } from "../../s15/conversation/policy-port";
import type { ConversationOptions } from "../../s15/conversation/types";
import type { GithubService } from "../../s15/github/service";
import type { OwnerActor } from "../../s15/policy";
import { equal } from "../../s15/policy/validation";
import type { openCodexChat } from "./chat";

type Port = NonNullable<ConversationOptions<OwnerActor, ConversationPolicyWork>["coding"]>;

/** Only a complete, positive owner instruction may request a PR. Quotes and conditions are inert. */
function target(github: GithubService, vm: string, text: string, prior: Parameters<Port["target"]>[1]) {
  const original = text.trim();
  if (ownerInstructionText(text) !== original) return;
  const input = original.replace(/^(?:please\s+|ช่วย\s*)/iu, "").replace(/[.!]$/, "");
  const select = /^(?:select|choose|เลือก)\s*(?:issue\s*)?#([1-9]\d{0,12})(?:\s+(?:in|ใน)\s+([a-z\d_.-]+\/[a-z\d_.-]+))?$/iu.exec(input);
  const inspect = /^(?:check which issues are ready|list ready issues|ตรวจ\s*issue\s*ที่พร้อม|ดู\s*issue\s*ที่พร้อม)(?:\s+(?:in|ใน)\s+([a-z\d_.-]+\/[a-z\d_.-]+))?$/iu.exec(input);
  const pr = /^(?:implement\b|fix\b|ทำ|แก้(?:ไข)?)\s*(?:(?:issue\s*)?#([1-9]\d{0,12})|that issue|issue นั้น|อันที่เลือก)(?:\s+(?:in|ใน)\s+([a-z\d_.-]+\/[a-z\d_.-]+))?\s*(?:,\s*|and\s+|then\s+|แล้ว|และ)\s*(?:open\s+(?:a\s+)?|create\s+(?:a\s+)?|เปิด\s*|สร้าง\s*)pr(\s*,?\s*(?:and\s+|แล้ว|และ)\s*(?:follow it until checks pass|follow ci(?: and fix failures)?|ติดตาม\s*ci(?:\s*และแก้เมื่อไม่ผ่าน)?))?$/iu.exec(input);
  if (!select && !inspect && !pr) return;
  const relative = pr && !pr[1];
  if (relative && (!prior?.issue || pr[2])) return;
  try {
    const repository = github.chatRepository(relative ? prior!.repository.name : select?.[2] ?? inspect?.[1] ?? pr?.[2]);
    if (relative && !equal(repository, prior!.repository)) return;
    const issue = inspect ? null : relative ? prior!.issue : Number(select?.[1] ?? pr?.[1]);
    const mode = select ? "select" as const : inspect ? "inspect" as const : "pr" as const;
    return { repository, issue, mode, follow: !!pr?.[3], vm };
  } catch (error) {
    if (error instanceof AppError && error.code === "material_ambiguity") return;
    throw error;
  }
}

/** Protected composition coordinates one work actor and a bounded follow-up. Only Codex edits files. */
export function githubChat(github: GithubService, harness: ReturnType<typeof openCodexChat>, vmResource: string): Port {
  return {
    target: (text, prior) => target(github, vmResource, text, prior),
    progress: workId => github.chatProgress(workId),
    repairAction: workId => github.repairAction(workId),
    async run({ owner, work, request, previousPin, signal, guard, onAction, approved }) {
      const { actor, authority } = work, scope = authority.request;
      const selected = request.githubTarget;
      if (!selected || selected.mode === "select") throw new AppError("material_ambiguity");
      if (request.intent.hold || request.command.requestId !== request.interpretationRequest.requestId ||
          request.skillUses?.length) throw new AppError("tool_unavailable");
      const repo = github.chatRepository(selected.repository.name);
      if (!equal(repo, selected.repository)) throw new AppError("github_selection_changed");
      if (selected.mode === "inspect") {
        if (request.intent.kind !== "inspect" || scope.access !== "read" || !equal(scope.resources, [repo.resource])) throw new AppError("outside_scope");
        guard();
        const report = await github.discover(actor, repo.resource.id);
        const ready = report.rows.filter(r => r.state === "ready").slice(0, 20);
        return { text: ready.map(r => "[#" + r.issue + "](https://github.com/" + repo.name + "/issues/" + r.issue + ")").join(" · ") || "—" };
      }
      if (request.intent.kind !== "execute" || scope.access !== "effect" || scope.subject?.issue !== selected.issue ||
          !scope.subject || !equal(scope.subject.resource, repo.resource) || selected.vm !== vmResource ||
          !scope.resources.some(r => r.id === vmResource) ||
          scope.resources.some(r => r.id !== vmResource && !equal(r, repo.resource))) throw new AppError("outside_scope");
      guard();
      const receipt = approved ? github.approvedPublication(actor, approved) : null;
      const change = receipt ? receipt.selection : await (async () => {
        harness.admitCoding(work, previousPin);
        const report = await github.discover(actor, repo.resource.id);
        const row = report.rows.find(r => r.issue === selected.issue);
        if (!row || row.state !== "ready") throw new AppError("github_issue_not_ready");
        guard();
        const selection = await github.select(actor, { requestId: scope.requestId, reportId: report.id, issue: row.issue, base: row.base, issueVersion: row.issueVersion });
        guard();
        return github.implement(actor, selection.id, [], undefined, signal);
      })();
      const tests = change.evidence!.tests.length;
      if (!receipt) {
        guard();
        await github.publishChat(owner, actor, change.id, { kind: "push", branch: change.branch, previous: null }, onAction);
      }
      if (receipt?.operation.kind !== "pr_create") {
        guard();
        await github.publishChat(owner, actor, change.id, { kind: "pr_create", title: "Implement issue #" + change.issue,
          body: "Closes #" + change.issue + "\n\nVerified " + tests + " configured test command(s) against the proposed commit." }, onAction);
      }
      guard();
      const pull = await github.verifiedPull(actor, change.id);
      harness.guardCoding(actor);
      const url = "https://github.com/" + repo.name + "/pull/" + pull;
      return {
        text: "[PR #" + pull + "](" + url + ")",
        ...(selected.follow ? { async follow() {
          await github.babysit(owner, actor, { requestId: "follow_" + authority.id, sourceRequestId: request.receipt.rootRequestId,
            selectionId: change.id, pull, reserveCalls: 1 });
        } } : {}),
      };
    },
  };
}
