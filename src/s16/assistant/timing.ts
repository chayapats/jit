import type { TransportEvent } from "../harness/session";
import type { HarnessStage } from "../../s15/conversation/types";

type Phase = HarnessStage | "preparation" | "finalResponse";
export type HarnessTiming = { ms: Partial<Record<Phase,number>>; totalMs: number; toolWaits: number; reconnects?: number; transportFailure?: Exclude<TransportEvent,"reconnecting"> };

/** Non-overlapping elapsed times for one worker admission. The final model
 * interval includes transport and any remaining reasoning. No tool arguments,
 * payloads or clock origins are persisted. These numbers never affect budgets.
 */
export function phaseTimer(now: () => number) {
  const start = now();
  let phase: Phase = "preparation", since = start, toolWaits = 0;
  let reconnects = 0, failure: HarnessTiming["transportFailure"];
  const ms: HarnessTiming["ms"] = {};
  function mark(next?: Phase) {
    const end = Math.max(since,now());
    const key = phase === "response" && next === "settlement" ? "finalResponse" : phase;
    ms[key] = (ms[key] ?? 0) + end - since;
    if (next === "tool") toolWaits++;
    since = end;
    if (next) phase = next;
  }
  return {
    mark,
    transportEvent(event: TransportEvent) {
      if (event === "reconnecting") reconnects++;
      else failure ??= event;
    },
    finish(): HarnessTiming {
      mark();
      return {ms:{...ms},totalMs:since-start,toolWaits, ...(reconnects ? {reconnects} : {}), ...(failure ? {transportFailure:failure} : {})};
    },
  };
}
