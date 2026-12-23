/** Protected instance and attempt identities. A native handle alone never identifies a Jit assignment. */
export interface HarnessScope {
  readonly instanceId: string;
  readonly attemptId: string;
}

/** A single live server callback. Retain the object in protected memory, never serialize it as a bearer. */
export interface HarnessRequest {
  readonly kind: "command" | "file" | "permissions";
  readonly itemId: string;
  readonly callbackId: string | null;
}

/** Internal observations only. Publication and evidence checks belong to the originating responsibility. */
export type HarnessEvent = HarnessScope & HarnessObservation & {
  readonly sequence: number;
  readonly threadId: string;
  readonly turnId: string;
};

/** Data before adding the protected correlation fields. */
export type HarnessObservation =
  | { type: "started" }
  | { type: "reconnecting" }
  | { type: "text"; itemId: string; delta: string }
  | { type: "tool"; call: HarnessToolCall }
  | { type: "request"; request: HarnessRequest }
  | { type: "terminal"; status: "completed" | "interrupted" | "failed" };

/** Closed diagnostics, independent of the remote exception and any private text. */
export type TransportEvent = "reconnecting" | "provider_error" | "protocol" | "protocol_identity" | "protocol_callback" |
  "protocol_item" | "protocol_terminal" | "protocol_method" | "protocol_reply" | "stream_lost" | "deadline" | "aborted";

/** One exact dynamic callback. The opaque object never crosses the owner projection.
 * `queued` marks a call that came while another was open, in a turn that must see each screen before the next input.
 * The host answers it without running it. */
export interface HarnessToolCall { readonly name: string; readonly arguments: unknown; readonly queued?: true }

/** A single bounded turn. Only denial is available until POLICY supplies exact owner decisions. */
export interface HarnessSession {
  readonly capabilities: { readonly interrupt: true; readonly decisions: readonly ["decline"] };
  readonly events: AsyncIterable<HarnessEvent>;
  startTurn(text: string): Promise<void>;
  respond(request: HarnessRequest, decision: "decline"): void;
  toolResult?(call: HarnessToolCall, text: string, success: boolean, images?: readonly string[]): void;
  interrupt(): Promise<void>;
  close(): Promise<void>;
}
