import { chatModels, type ChatModel } from "./chat-models";

/** Private settings projection for Claude. Only the response that started a sign-in carries its link. */
export const claudeStates = ["signedOut", "pending", "connected", "changed", "expired", "quota", "billing", "unavailable"] as const;
export type ClaudeAccountState = typeof claudeStates[number];
export type ClaudeAccountCommand = "start" | "code" | "cancel" | "refresh" | "logout" | "creditsOff" | "enableChat";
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
  /** Present while signed in. False until the owner allows Jit to send its work to Anthropic under this account. */
  chat?: boolean;
  /** The models that this account offers to Jit. */
  choices?: ChatModel[];
  /** Models whose own weekly limit is used up, while the others still work. */
  limited?: { model: string; resetsAt?: number }[];
}
/** What navigation and the composer need to know. The settings card reads the account itself. */
export type ClaudeCapability = { available: true } & Pick<ClaudeAccountView, "state" | "resetsAt" | "chat" | "choices" | "limited">;
/** Project the settings view for the bootstrap. It leaves out the account email and the command revision. */
export const claudeCapability = ({ state, resetsAt, chat, choices, limited }: Omit<ClaudeAccountView, "revision" | "email">): ClaudeCapability =>
  ({ available: true, state, ...(resetsAt ? { resetsAt } : {}), ...(chat === undefined ? {} : { chat }), ...(choices ? { choices } : {}), ...(limited ? { limited } : {}) });
/** True when the owner allowed Claude and its sign-in is in place. A used-up limit does not change that. */
export const claudeReady = (claude: ClaudeCapability | undefined) => claude?.chat === true;
/** The used-up limit that stops this model now, or undefined while it can start. */
export function claudeLimit(claude: ClaudeCapability | undefined, model: string): { resetsAt?: number } | undefined {
  if (claude?.state === "quota") return claude.resetsAt ? { resetsAt: claude.resetsAt } : {};
  return claude?.limited?.find(row => row.model === model);
}
const time = (value: unknown) => Number.isSafeInteger(value) && (value as number) > 0 && (value as number) <= 8640000000000000;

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
      Object.keys(value).some(key => !["state", "revision", "email", "signInUrl", "resetsAt", "confirmCredits", "chat", "choices", "limited"].includes(key))) return null;
  if ("signInUrl" in value && (!start || value.state !== "pending" || !claudeSignInUrl(value.signInUrl))) return null;
  if ("resetsAt" in value && (value.state !== "quota" || !time(value.resetsAt))) return null;
  if ("confirmCredits" in value && (value.state !== "billing" || value.confirmCredits !== true)) return null;
  if ("chat" in value && (value.state !== "connected" && value.state !== "quota" || typeof value.chat !== "boolean")) return null;
  if ("choices" in value && (value.chat !== true || !chatModels(value.choices))) return null;
  if ("limited" in value && (!value.choices || !Array.isArray(value.limited) || value.limited.length > value.choices.length ||
      value.limited.some(row => !row || !value.choices!.some(item => item.model === row.model) || "resetsAt" in row && !time(row.resetsAt) ||
        Object.keys(row).some(key => key !== "model" && key !== "resetsAt")))) return null;
  return value;
}

/** The same rules for the smaller projection in the bootstrap. */
export function isClaudeCapability(input: unknown): input is ClaudeCapability {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const { available, ...state } = input as ClaudeCapability;
  return available === true && !["revision", "email", "signInUrl", "confirmCredits"].some(key => key in state) &&
    claudeAccountView({ ...state, revision: "00000000-0000-0000-0000-000000000000", email: null }, false) !== null;
}
