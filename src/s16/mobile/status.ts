import type { ClientRequest } from "../client";
import type { MessageKey } from "../../i18n";

type Row = ClientRequest["row"];
/** A terminal decision is never a new prompt or a claim that the entire task succeeded. */
export function mobileStatus(row: Row): MessageKey {
  if (row.decision?.decision === "deny" || row.state === "denied") return "s16.card.declined";
  if (row.decision?.outcome === "unknown" || row.state === "unknown") return "s16.assistant.unknown";
  if (row.decision?.outcome === "failed" || row.decision?.outcome === "not_dispatched") return "s16.harness.failed";
  if (row.state === "stopped") return "s16.chat.stopped";
  if (row.decision?.outcome === "succeeded" || row.state === "done") return "s16.chat.done";
  if (row.decision) return "s16.card.approved";
  if (!row.needsYou && row.slips.length && row.slips.every((slip) => slip.state === "denied")) return "s16.card.declined";
  return mobileWorkStatus(row.state);
}

/** Localized progress for a work item that may have no result or approval card. */
export function mobileWorkStatus(state: string): MessageKey {
  switch (state) {
    case "done":
      return "s16.chat.done";
    case "working":
    case "inspecting":
      return "s16.chat.working";
    case "understanding":
      return "s16.chat.understanding";
    case "received":
      return "s16.chat.received";
    case "stopped":
      return "s16.chat.stopped";
    case "denied":
      return "s16.card.declined";
    case "budget_hold":
      return "s16.harness.budget";
    case "unsupported":
      return "s16.harness.unsupported";
    case "blocked":
      return "s16.harness.failed";
    case "partial":
      return "s16.harness.incomplete";
    case "unknown":
      return "s16.assistant.unknown";
    default:
      return "s16.chat.hold";
  }
}
