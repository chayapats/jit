import type { Copy } from "./copy";

/** Only known owner guidance is rendered. Raw provider errors, RPCs and native history stay private. */
export function HarnessNotice({ t, code, accountAvailable, onAccount, onRestore }: {
  t: Copy; code: string | null; accountAvailable: boolean; onAccount(): void; onRestore: (() => void) | undefined;
}) {
  if (code === null) return <details className="harness-detail">
    <summary>{t("s16.common.details")}</summary><p>{t("s16.harness.answer")}</p>
  </details>;
  if (code === "desktop_unavailable" || code === "desktop_incomplete" || code === "reconciliation_required") {
    return <div className="notice" role="status"><p>{t(code === "desktop_unavailable" ? "s16.assistant.unconnected" :
      code === "desktop_incomplete" ? "s16.assistant.retry" : "s16.assistant.unknown")}</p></div>;
  }
  const account = code === "route_needs_login" || code === "harness_billing_unproven" || code === "quota_exceeded";
  const message = code === "route_needs_login" && accountAvailable ? "connect" :
    code === "public_search_unavailable" ? "webUnavailable" :
    code === "public_query_private" ? "webPrivate" :
    code === "tool_unavailable" ? "unsupported" :
    ["capacity_busy", "resource_busy", "sanitizer_busy"].includes(code) ? "busy" :
    ["selection_pinned", "route_choice_refused", "effort_unproven", "effort_unsupported"].includes(code) ? "selection" :
    ["artifact_required", "file_read_required", "file_work_required"].includes(code) ? "unfinishedFile" :
    ["file_unavailable", "file_integrity_failed", "file_extraction_incomplete"].includes(code) ? "fileUnavailable" :
    code === "quota_exceeded" ? "quota" :
    code === "harness_billing_unproven" ? "billing" :
    code === "harness_permission_blocked" ? "refused" :
    ["harness_unavailable", "route_unavailable", "conversation_run_incomplete", "conversation_unavailable"].includes(code) ? "incomplete" :
    code === "harness_input_limit" ? "length" :
    ["budget_exhausted", "harness_adoption_required", "harness_budget_exhausted"].includes(code) ? "budget" :
    ["memory_context_stale", "harness_fenced", "disclosure_changed", "lineage_withdrawn", "recipient_unapproved", "outside_scope"].includes(code) ? "privacy" :
    "failed";
  return <div className="notice" role="status">
    <p>{t(`s16.harness.${message}`)}</p>
    {["incomplete", "webUnavailable", "webPrivate", "unsupported", "busy", "length", "selection", "unfinishedFile", "fileUnavailable", "quota"].includes(message) && onRestore && <button type="button" onClick={onRestore}>{t("s16.harness.restore")}</button>}
    {account && accountAvailable && <button type="button" onClick={onAccount}>{t("s16.harness.open")}</button>}
  </div>;
}
