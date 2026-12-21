import type { BotsPage } from "./BotsView";
import type { ConnectionSeed } from "./ConnectionsView";
import type { RoutineSeed } from "./RoutinesView";

/** One visible destination. Prefilled review forms are ephemeral and never enter history. */
export type Destination =
  | { kind: "chat"; id: string }
  | { kind: "search" | "computers" }
  | { kind: "bots"; page: BotsPage }
  | { kind: "connections"; seed?: ConnectionSeed | null }
  | { kind: "routines"; id: string | null; seed?: RoutineSeed | null }
  | { kind: "artifacts" | "memory"; id: string | null };

/** Only a bounded identity is a recovery or claim fragment. */
export function fragmentId(hash: string) {
  return /^#[A-Za-z0-9_-]{1,128}$/.test(hash) && hash !== "#conversation-main" && !hash.startsWith("#browser-card-values-") ? hash.slice(1) : undefined;
}

/** Parse both initial loads and history traversal without interpreting any link as a command. */
export function destinationAt({ pathname, hash }: Pick<Location, "pathname" | "hash">, newChat: () => string): Destination {
  const match = /^\/s16\/(chat|search|computers|bots|connections|memory|artifacts|routines)(?:\/([A-Za-z0-9_-]{1,128}))?$/.exec(pathname);
  const id = match?.[2] ?? null;
  switch (match?.[1]) {
    case "search": return { kind: "search" };
    case "computers": return { kind: "computers" };
    case "connections": return { kind: "connections" };
    case "memory": return { kind: "memory", id: fragmentId(hash) ?? null };
    case "bots": return { kind: "bots", page: !id ? { kind: "list" } : id === "new" ? { kind: "new" } : { kind: "bot", id } };
    case "routines": return { kind: "routines", id };
    case "artifacts": return { kind: "artifacts", id };
    default: return { kind: "chat", id: id ?? newChat() };
  }
}

/** Only the chat's own outstanding receipt may accompany its address. */
export function addressOf(view: Destination, pending?: string) {
  const base = "/s16/" + view.kind;
  switch (view.kind) {
    case "chat": return base + "/" + view.id + (pending ? "#" + pending : "");
    case "memory": return base + (view.id ? "#" + view.id : "");
    case "bots": return base + (view.page.kind === "list" ? "" : "/" + (view.page.kind === "new" ? "new" : view.page.id));
    case "routines":
    case "artifacts": return base + (view.id ? "/" + view.id : "");
    default: return base;
  }
}
