import type { ComputersView } from "../computers/service";

/** Match the current Bot's placement. Never fall back to shared when its private machine is unavailable. */
export function desktopCandidates(view: ComputersView, botId: string) {
  const placement = view.bots.find(bot => bot.id === botId)?.computer;
  return view.computers.filter(machine => !machine.retired && (placement?.kind === "private"
    ? machine.scope.kind === "private" && machine.scope.botId === botId && machine.id === placement.vmId
    : placement?.kind === "shared" && machine.scope.kind === "shared"));
}
