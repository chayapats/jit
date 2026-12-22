/** Private settings projection for Claude. Only the response that started a sign-in carries its link. */
export const claudeStates = ["signedOut", "pending", "connected", "changed", "expired", "quota", "billing", "unavailable"] as const;
export type ClaudeAccountState = typeof claudeStates[number];
export type ClaudeAccountCommand = "start" | "code" | "cancel" | "refresh" | "logout" | "creditsOff";
export interface ClaudeAccountView {
  state: ClaudeAccountState;
  revision: string;
  email: string | null;
  /** Anthropic's own page. The owner signs in there, then pastes the one-time code that it shows. */
  signInUrl?: string;
  /** When a used-up limit resets, in epoch milliseconds. */
  resetsAt?: number;
  /** Claude Code did not report usage credits. Work holds until the owner confirms that they are off. */
  confirmCredits?: true;
}

const signInHosts = ["claude.ai", "claude.com", "anthropic.com"];
/** Only Anthropic's own HTTPS sign-in hosts, without embedded credentials. */
export function claudeSignInUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 16_384 || /\s/.test(value)) return false;
  const url = URL.parse(value);
  return url?.protocol === "https:" && !url.username && !url.password && !url.port &&
    signInHosts.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`));
}

/** Reject unexpected fields, and a sign-in link outside the response that started it. */
export function claudeAccountView(input: unknown, start: boolean): ClaudeAccountView | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const value = input as ClaudeAccountView;
  if (!claudeStates.includes(value.state) || typeof value.revision !== "string" || !/^[0-9a-f-]{36}$/.test(value.revision) ||
      value.email !== null && (typeof value.email !== "string" || !/^[^\s@]{1,100}@[^\s@]{1,150}$/.test(value.email)) ||
      Object.keys(value).some(key => !["state", "revision", "email", "signInUrl", "resetsAt", "confirmCredits"].includes(key))) return null;
  if ("signInUrl" in value && (!start || value.state !== "pending" || !claudeSignInUrl(value.signInUrl))) return null;
  if ("resetsAt" in value && (value.state !== "quota" || !Number.isSafeInteger(value.resetsAt) || value.resetsAt! < 1 ||
      value.resetsAt! > 8640000000000000)) return null;
  if ("confirmCredits" in value && (value.state !== "billing" || value.confirmCredits !== true)) return null;
  return value;
}
