import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { AppError } from "../../errors";
import type { ApprovedModelRoute } from "../../s15/model/types";
import type { CodexAccount } from "./account";
import type { CodexChatHost } from "./chat";
import type { ClaudeAccount } from "./claude-account";
import { claudeLaunch, openClaudeSession, type ClaudeTurn } from "./claude";
import type { ClaudeEffort } from "./claude-launch";
import { computerSchema, interpretationSchema, openCodexSession } from "./codex";
import type { HarnessScope, HarnessSession, TransportEvent } from "./session";

/** One turn as Jit describes it. Nothing here names a provider, an account or a native option. */
export interface ProviderTurn {
  readonly route: ApprovedModelRoute;
  /** Protected host registrations only. No provider offers a tool of its own. */
  readonly tools?: readonly { name: string; description: string; inputSchema: object }[];
  /** Names of the tools above that only read. A reconnect after them leaves no effect in doubt. */
  readonly reads?: readonly string[];
  /** The most tool calls that Jit will run for this turn. */
  readonly toolCalls: number;
  readonly promptBytes?: 8192 | 24576;
  /** A tool-free turn whose answer Jit parses. `routine` also fixes the shape on a provider that is free-form otherwise. */
  readonly shape?: "intent" | "routine" | "computer";
}

/** The process and the limits of one reserved attempt. */
export interface ProviderAttempt extends HarnessScope {
  readonly child: ChildProcessWithoutNullStreams;
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  readonly startupMs?: number;
  readonly transportEvent?: (event: TransportEvent) => void;
  readonly onHandshake?: () => void;
  readonly beforeRegister?: () => void;
  readonly initialScreen?: () => Promise<string>;
}

/** One owner sign-in, bound to the exact revision that was current when the work started. */
export interface ProviderConnection {
  readonly instanceId: string;
  readonly revision: string;
  /** Start the process for exactly this turn. It receives nothing yet. */
  launch(turn: ProviderTurn, screen?: boolean): ChildProcessWithoutNullStreams;
  /** Check the account in that process, then open its one session. */
  open(turn: ProviderTurn, attempt: ProviderAttempt): Promise<HarnessSession>;
  /** A separate turn that may use the provider's own web search and nothing else. Absent when Jit must search itself. */
  search?(route: ApprovedModelRoute, attempt: ProviderAttempt, observed: () => void): Promise<HarnessSession>;
  /** Why this account stopped serving during the work. The code names the owner's next step. */
  held(): string | null;
}

/** The port that chat, coding and delegated work use. Refresh confirms a kept sign-in and never starts a new one. */
export interface ChatProvider {
  /** True when the model calls tools from code that it writes. The instructions name that way of working. */
  readonly codeMode: boolean;
  connection(modelId: string): ProviderConnection;
  refresh(guard: () => void): Promise<void>;
}

/** The first reason that a check of the account gave. The session itself closes with a general error. */
function holds() {
  let code: string | null = null;
  return {
    held: () => code,
    keep(reason: string | null) { code ??= reason; },
    note<T>(check: () => T): T {
      try { return check(); } catch (error) {
        // An account that changed during the work is no hold of its own. The next request reads the new state.
        if (error instanceof AppError && error.code !== "account_changed") code ??= error.code;
        throw error;
      }
    },
  };
}

/** The existing Codex path. Every native option stays exactly as it was. */
export function codexProvider(account: CodexAccount | undefined, host: CodexChatHost): ChatProvider {
  return {
    codeMode: true,
    async refresh(guard) {
      if (account?.view().state === "expired") await account.command({ action: "refresh", revision: account.view().revision }, guard);
    },
    connection() {
      if (!account) throw new AppError("route_needs_login");
      const bound = account.connection(), { instanceId, revision, userId } = bound;
      const { held, note } = holds();
      const verifyUsage = host.verifyUsage && ((snapshot: Record<string, unknown>, rolling: boolean) => note(() => host.verifyUsage!(bound, snapshot, rolling)));
      const launch: ProviderConnection["launch"] = (_turn, screen = false) =>
        host.launch({ args: ["app-server", "--listen", "stdio://", "-c", 'forced_login_method="chatgpt"'],
          env: { HOME: "/empty", CODEX_HOME: bound.home }, cwd: "/empty", isolation: "provider-only" }, screen);
      return {
        instanceId, revision, held, launch,
        open({ route, tools, reads, shape, promptBytes }, attempt) {
          return openCodexSession({ ...attempt, cwd: "/empty", model: route.modelId, userId,
            connection: { ...bound, effort: route.selection.effort },
            ...(promptBytes ? { promptBytes } : {}), ...(tools ? { tools } : {}), ...(reads ? { reads } : {}), ...(verifyUsage ? { verifyUsage } : {}),
            ...(shape === "routine" ? { routineInterpretation: true } : shape === "computer" ? { computerSelection: true } : {}) });
        },
        ...(verifyUsage ? { search(route, attempt, observed) {
          return openCodexSession({ ...attempt, cwd: "/empty", model: route.modelId, userId,
            connection: { ...bound, effort: route.selection.effort }, verifyUsage, publicSearch: { observed } });
        } } : {}),
      };
    },
  };
}

/** Claude Code cuts a longer description. The rest moves into the schema, which it passes on whole. */
export function described(tool: { name: string; description: string; inputSchema: object }) {
  if (Buffer.byteLength(tool.description) <= 2048) return tool;
  // At most 1,900 bytes of whole characters, up to the last space if there is one.
  const head = Buffer.from(tool.description).subarray(0, 1900).toString("utf8").replace(/\uFFFD+$/, "");
  const end = head.lastIndexOf(" ") > 0 ? head.lastIndexOf(" ") : head.length;
  const own = "description" in tool.inputSchema ? String(tool.inputSchema.description) : "";
  return { name: tool.name, description: tool.description.slice(0, end) + " (The input schema continues this description.)",
    inputSchema: { ...tool.inputSchema, description: [tool.description.slice(end).trimStart(), own].filter(Boolean).join("\n\n") } };
}

/** The owner's own Claude Code, under the same work, budget and tool checks as Codex. */
export function claudeProvider(account: ClaudeAccount): ChatProvider {
  const native = (home: string, { route, tools, toolCalls, shape }: ProviderTurn): ClaudeTurn => ({ home, model: route.modelId,
    effort: route.selection.effort as ClaudeEffort,
    // One model step for each call, one for the answer and one for a call that Jit refuses. A fixed shape may need a second try.
    maxTurns: shape ? 4 : Math.min(128, toolCalls + 2),
    ...(tools ? { tools: tools.map(described) } : {}),
    ...(shape ? { schema: JSON.stringify(shape === "computer" ? computerSchema : interpretationSchema) } : {}) });
  return {
    codeMode: false,
    async refresh(guard) {
      const { state, revision } = account.view();
      if (state === "expired" || state === "unavailable") await account.command({ action: "refresh", revision }, guard);
    },
    connection(modelId) {
      const bound = account.connection(modelId), { host } = bound;
      const { held, keep, note } = holds();
      return {
        instanceId: bound.instanceId, revision: bound.revision, held,
        launch: turn => host.launch(claudeLaunch(native(host.home, turn))),
        open: (turn, attempt) => openClaudeSession({ ...attempt, ...native(host.home, turn), sdk: host.sdk,
          ...(turn.promptBytes ? { promptBytes: turn.promptBytes } : {}),
          verify: snapshot => note(() => bound.verify(snapshot)),
          verifyLimit: update => note(() => bound.verifyLimit(update)),
          refused: error => keep(bound.refused(error)) }),
      };
    },
  };
}
