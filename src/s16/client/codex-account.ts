import { chatModels, type ChatModel } from "./chat-models";

/** Private settings projection. Only the initiating response may carry a transient device code. */
export const codexStates = ["signedOut", "pending", "connected", "changed", "expired", "quota", "billing", "review", "unavailable"] as const;
export type CodexAccountState = typeof codexStates[number];
export type CodexAccountCommand = "start" | "cancel" | "logout" | "refresh" | "confirmReloadOff" | "reviewWorkspace" | "enableWorkspace";
export interface CodexAccountView {
  state: CodexAccountState;
  revision: string;
  email: string | null;
  code?: string;
  /** Disclosed only on the private, bounded trial review card or its receipt. */
  trialUntil?: number;
  workspace?: boolean;
  choices?: ChatModel[];
}

/** Reject unexpected provider fields and handoff data outside an explicit device login response. */
export function accountView(input: unknown, start: boolean): CodexAccountView | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const value = input as CodexAccountView;
  if (!codexStates.includes(value.state) || typeof value.revision !== "string" || !/^[0-9a-f-]{36}$/.test(value.revision) ||
      value.email !== null && (typeof value.email !== "string" || !/^[^\s@]{1,100}@[^\s@]{1,150}$/.test(value.email)) ||
      Object.keys(value).some(key => !["state", "revision", "email", "code", "trialUntil", "choices", "workspace"].includes(key))) return null;
  if (value.state === "review" && (!value.email || !value.trialUntil)) return null;
  if ("trialUntil" in value && (value.state !== "review" && value.state !== "connected" ||
      !Number.isSafeInteger(value.trialUntil) || value.trialUntil! < 1 || value.trialUntil! > 8640000000000000)) return null;
  if ("workspace" in value && (!value.trialUntil || typeof value.workspace !== "boolean")) return null;
  if ("choices" in value && (!value.trialUntil || !chatModels(value.choices))) return null;
  // Device handoffs from the pinned app-server can have a five-character second group.
  if ("code" in value && (!start || value.state !== "pending" || typeof value.code !== "string" ||
      !/^[A-Z0-9]{4}-[A-Z0-9]{4,5}$/.test(value.code))) return null;
  return value;
}
