type Frame = Record<string, unknown>;
const record = (value: unknown): value is Frame => !!value && typeof value === "object" && !Array.isArray(value);

/** `resetsAt` is epoch milliseconds. "billing" means that Jit cannot rule out a charge beyond the plan. */
export type ClaudeUsageState = { state: "connected" } | { state: "quota"; resetsAt?: number } |
  /** `unreported` is true when only the owner can say whether usage credits are off. */
  { state: "billing"; unreported?: true };

const billing: ClaudeUsageState = { state: "billing" };
function quota(reset: unknown): ClaudeUsageState {
  const resetsAt = typeof reset === "string" ? Date.parse(reset) : typeof reset === "number" ? reset * 1000 : NaN;
  return Number.isSafeInteger(resetsAt) && resetsAt > 0 ? { state: "quota", resetsAt } : { state: "quota" };
}

/**
 * Decide whether ordinary plan usage is available right now. Usage credits ("extra usage") bill beyond
 * the plan, so they must be off. When the CLI does not report them, `creditsOff` is the owner's own
 * confirmation. The model name selects the weekly limits that only some models have.
 */
export function claudeUsage(input: unknown, model: string, creditsOff: boolean): ClaudeUsageState {
  if (!record(input) || typeof input.subscription_type !== "string" || input.rate_limits_available !== true ||
      !record(input.rate_limits)) return billing;
  const limits = input.rate_limits, extra = limits.extra_usage;
  if (extra === null || extra === undefined) { if (!creditsOff) return { state: "billing", unreported: true }; }
  else if (!record(extra) || extra.is_enabled !== false) return billing;
  const family = /^claude-([a-z]+)/.exec(model)?.[1] ?? "";
  const scoped = limits.model_scoped ?? [];
  if (!Array.isArray(scoped)) return billing;
  const windows = [limits.five_hour, limits.seven_day, family === "opus" && limits.seven_day_opus, family === "sonnet" && limits.seven_day_sonnet,
    ...scoped.filter(entry => record(entry) && typeof entry.display_name === "string" && !!family && entry.display_name.toLowerCase().includes(family))];
  let full: ClaudeUsageState | undefined;
  for (const window of windows) {
    if (window === null || window === undefined || window === false) continue;
    // A null value means that the window has not started or is not known. The CLI then reports a refusal itself.
    if (!record(window) || window.utilization !== null && (typeof window.utilization !== "number" ||
        !Number.isFinite(window.utilization) || window.utilization < 0)) return billing;
    if (typeof window.utilization !== "number" || window.utilization < 100) continue;
    const next = quota(window.resets_at);
    // The last window to reset decides when work can continue.
    if (!full || "resetsAt" in next && (!("resetsAt" in full) || next.resetsAt! > full.resetsAt!)) full = next;
  }
  return full ?? { state: "connected" };
}

/** Judge one update during a turn. Any sign of paid overage stops the turn. */
export function claudeLimitUpdate(input: unknown): ClaudeUsageState {
  if (!record(input) || !["allowed", "allowed_warning", "rejected"].includes(input.status as string)) return billing;
  if (input.isUsingOverage === true || input.overageInUse === true || input.overageEnabled === true ||
      input.rateLimitType === "overage" || input.errorCode === "credits_required" ||
      input.overageStatus === "allowed" || input.overageStatus === "allowed_warning") return billing;
  return input.status === "rejected" ? quota(input.resetsAt) : { state: "connected" };
}
