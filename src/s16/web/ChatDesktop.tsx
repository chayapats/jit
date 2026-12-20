import { useEffect, useRef, useState } from "react";
import { JitClientError, type JitClient } from "../client";
import type { ComputersView, ComputerView } from "../computers/service";
import { ComputerScreen } from "./ComputerScreen";
import { Icon } from "./icons";
import type { Copy } from "./copy";

/** Match the current Bot's placement. Never fall back to shared when its private machine is unavailable. */
export function desktopCandidates(view: ComputersView, botId: string) {
  const placement = view.bots.find(bot => bot.id === botId)?.computer;
  return view.computers.filter(machine => !machine.retired && (placement?.kind === "private"
    ? machine.scope.kind === "private" && machine.scope.botId === botId && machine.id === placement.vmId
    : placement?.kind === "shared" && machine.scope.kind === "shared"));
}

/** Read-only until Take over. On wide screens the live desktop sits beside the conversation. */
export function ChatDesktop({ client, t, botId, name, screen, onClose, onManage, onFailure }: {
  client: JitClient; t: Copy; botId: string; name: string; screen: boolean;
  onClose(): void; onManage(): void; onFailure(error: unknown): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [candidates, setCandidates] = useState<ComputerView[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [waking, setWaking] = useState<string | null>(null);
  const [wakeFailed, setWakeFailed] = useState<string | null>(null);
  const wakeRequest = useRef<AbortController | null>(null);
  useEffect(() => () => { wakeRequest.current?.abort(); }, []);
  async function wake(vmId: string) {
    if (wakeRequest.current) return;
    const request = wakeRequest.current = new AbortController();
    setWaking(vmId);
    setWakeFailed(null);
    try {
      const result = await client.computerCommand({ contract: "s16-computer-command/v1",
        requestId: crypto.randomUUID().replaceAll("-", ""), kind: "wake", vmId }, request.signal);
      if (request.signal.aborted) return;
      setSelected(vmId);
      setCandidates(desktopCandidates(result.view, botId));
    } catch (error) {
      if (request.signal.aborted) return;
      if (error instanceof JitClientError && [401, 403].includes(error.status ?? 0)) failure.current(error);
      else setWakeFailed(vmId);
    } finally {
      wakeRequest.current = null;
      if (!request.signal.aborted) setWaking(null);
    }
  }
  const failure = useRef(onFailure);
  failure.current = onFailure;
  useEffect(() => {
    const panel = dialog.current!, narrow = matchMedia("(max-width: 1099px)");
    const layout = () => {
      if (panel.open) panel.close();
      if (narrow.matches) panel.showModal();
      else panel.show();
      panel.focus();
    };
    layout();
    narrow.addEventListener("change", layout);
    return () => { narrow.removeEventListener("change", layout); panel.close(); };
  }, []);
  useEffect(() => {
    if (!screen) return;
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const list = desktopCandidates(await client.computers(stop.signal), botId);
        if (stop.signal.aborted) return;
        setCandidates(list);
        setFailed(false);
        // Keep the same machine throughout the view. Placement changes cannot switch live input.
        if (list.length === 1 && list[0]!.state === "running") setSelected(prior => prior ?? list[0]!.id);
      } catch (error) {
        if (stop.signal.aborted) return;
        if (error instanceof JitClientError && [401, 403].includes(error.status ?? 0)) { failure.current(error); return; }
        setFailed(true);
        setCandidates(null);
      }
      timer = setTimeout(read, 3000);
    };
    void read();
    return () => { stop.abort(); clearTimeout(timer); };
  }, [botId, screen, client]);
  const machine = candidates?.find(item => item.id === selected && item.state === "running");
  const title = (item: ComputerView) => item.scope.kind === "private" ? t("s16.computers.private", { bot: name }) :
    (candidates?.length ?? 0) > 1 ? t("s16.computers.sharedN", { n: candidates!.indexOf(item) + 1 }) : t("s16.computers.shared");
  return <dialog ref={dialog} tabIndex={-1} className="chat-desktop" aria-label={t("s16.assistant.desktop")}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => { if (event.key === "Escape" && !event.defaultPrevented && !dialog.current?.matches(":modal")) onClose(); }}>
    {machine ? <ComputerScreen key={machine.id} vmId={machine.id} title={title(machine)} client={client} t={t} onFailure={onFailure} onClose={onClose} /> : <>
      <header><h2>{t("s16.assistant.desktop")}</h2>
        <button className="icon-button" aria-label={t("s16.common.close")} onClick={onClose}><Icon name="close" /></button></header>
      {!screen || failed || candidates?.length === 0 ? <p role="status">{t("s16.assistant.unconnected")}</p>
        : !candidates ? <p role="status">{t("s16.common.loading")}</p> : candidates.map(item => <div className="desktop-choice" key={item.id}>
          <strong>{title(item)}</strong>
          {item.state === "running" ? <button onClick={() => setSelected(item.id)}>{t("s16.screen.watch")}</button> :
            <span role="status">{t(`s16.computers.state.${item.state}`)}</span>}
          {item.state === "sleeping" && !item.drained && <button disabled={!!waking} onClick={() => void wake(item.id)}>
            {waking === item.id ? t("s16.computers.state.starting") : t("s16.computers.wake")}
          </button>}
          {wakeFailed === item.id && <p role="alert">{t("s16.computers.wakeFailed")}</p>}
          {item.state === "sleeping" && <p>{t("s16.computers.sleepingNote")}</p>}
        </div>)}
      <button className="memory-link" onClick={onManage}>{t("s16.assistant.manage")}</button>
    </>}
  </dialog>;
}
