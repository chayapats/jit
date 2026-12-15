/** Private settings projection. Only the initiating response may carry a transient device code. */
export const codexStates = ["signedOut", "pending", "connected", "changed", "expired", "quota", "billing", "unavailable"] as const;
export type CodexAccountState = typeof codexStates[number];
export type CodexAccountCommand = "start" | "cancel" | "logout" | "refresh";
export interface CodexAccountView {
  state: CodexAccountState;
  revision: string;
  email: string | null;
  code?: string;
}

/** Reject unexpected provider fields and handoff data outside an explicit device login response. */
export function accountView(input: unknown, start: boolean): CodexAccountView | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const value = input as CodexAccountView;
  if (!codexStates.includes(value.state) || typeof value.revision !== "string" || !/^[0-9a-f-]{36}$/.test(value.revision) ||
      value.email !== null && (typeof value.email !== "string" || !/^[^\s@]{1,100}@[^\s@]{1,150}$/.test(value.email)) ||
      Object.keys(value).some(key => !["state", "revision", "email", "code"].includes(key))) return null;
  // Device handoffs from the pinned app-server can have a five-character second group.
  if ("code" in value && (!start || value.state !== "pending" || typeof value.code !== "string" ||
      !/^[A-Z0-9]{4}-[A-Z0-9]{4,5}$/.test(value.code))) return null;
  return value;
}
