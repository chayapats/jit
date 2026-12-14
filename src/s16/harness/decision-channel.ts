import { isDeepStrictEqual } from "node:util";
import type { RequestId } from "../../../third_party/codex/types/RequestId";
import { registerCodexCallback } from "./approval";
import type { HarnessRequest, HarnessScope } from "./session";

/** The protected callback channel binds one negotiated thread to the single-use POLICY bridge. */
export function codexDecisionChannel(scope: HarnessScope, send: (frame: unknown) => void) {
  const resolutions = new Map<RequestId, PromiseWithResolvers<void>>();
  let guest = false;
  return {
    select(environments: unknown, roots: unknown) {
      guest = isDeepStrictEqual(environments,
        [{ environmentId: "guest", cwd: "/workspace", runtimeWorkspaceRoots: ["/workspace"] }]) &&
        isDeepStrictEqual(roots, ["/workspace"]);
    },
    bind(request: HarnessRequest, rpcId: RequestId, params: Record<string, unknown>, threadId: string, turnId: string,
         live: () => boolean, consume: () => void) {
      registerCodexCallback(request, {
        ...scope, threadId, turnId, rpcId, params, guest, live,
        async reply(decision) {
          if (!live() || (decision === "accept" && (!guest || request.kind === "permissions"))) throw new Error("decision_refused");
          consume();
          const response = Promise.withResolvers<void>();
          resolutions.set(rpcId, response);
          send({ id: rpcId, result: request.kind === "permissions" ? { permissions: {}, scope: "turn" } : { decision } });
          return response.promise;
        },
      });
    },
    resolved(id: RequestId) {
      resolutions.get(id)?.resolve();
      resolutions.delete(id);
    },
    close(error: Error) {
      for (const response of resolutions.values()) response.reject(error);
      resolutions.clear();
    },
  };
}
