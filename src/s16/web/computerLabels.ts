import type { ComputerView } from "../computers/service";
import type { Copy } from "./copy";

/** The inventory is a hint. Only the server can admit a screen read or grant control. */
export function canWatch(item: ComputerView): boolean {
  return !item.retired && item.state === "running" && item.backend?.features.desktop !== "unavailable";
}

/** Number shared computers in full inventory order, even when the picker only shows running ones. */
export function computerTitle(computers: readonly ComputerView[], item: ComputerView, t: Copy, botName: (id: string) => string): string {
  if (item.scope.kind === "private") return t("s16.computers.private", { bot: botName(item.scope.botId) });
  const shared = computers.filter(computer => computer.scope.kind === "shared");
  return shared.length > 1 && !item.isDefault
    ? t("s16.computers.sharedN", { n: shared.findIndex(computer => computer.id === item.id) + 1 })
    : t("s16.computers.shared");
}
