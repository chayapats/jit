import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { JitClientError, type JitClient } from "../client";
import type { ClientRequest } from "../client/contracts";
import type { ComputersView } from "../computers/service";
import { desktopCandidates } from "./ChatDesktop";
import { ComputerScreen } from "./ComputerScreen";
import { computerTitle, canWatch } from "./computerLabels";
import type { Copy } from "./copy";
import { Icon } from "./icons";

/** A card authorizes a specific destination. An ordinary chat first asks the owner which screen to watch. */
export type WorkspaceTarget = "choose" | { vmId: string; title: string; cardId?: string; takeoverId?: string | null };

interface Props {
  target: WorkspaceTarget;
  client: JitClient;
  t: Copy;
  botId: string | undefined;
  botName(id: string): string;
  onFailure(error: unknown): void;
  onSelect(target: WorkspaceTarget): void;
  onClose(): void;
  active: ClientRequest["row"][];
  onControl(row: ClientRequest["row"]): Promise<boolean>;
  onStop(id: string): Promise<boolean>;
}

function ScreenPicker({ client, t, onFailure, onSelect, botName, botId }: Pick<Props, "botId" | "client" | "t" | "onFailure" | "onSelect" | "botName">) {
  const [data, setData] = useState<ComputersView | null>(null);
  const [attempt, setAttempt] = useState(0), [failed, setFailed] = useState(false);
  useEffect(() => {
    const stop = new AbortController();
    setData(null); setFailed(false);
    void client.computers(stop.signal).then(view => {
      if (!stop.signal.aborted) setData(view);
    }).catch(error => {
      if (stop.signal.aborted) return;
      if (error instanceof JitClientError && ([401, 403].includes(error.status ?? 0) ||
        ["authentication_required", "authorization_required", "csrf_rejected"].includes(error.code))) onFailure(error);
      else setFailed(true);
    });
    return () => stop.abort();
  }, [client, attempt]);
  const list = (view: ComputersView) => botId ? desktopCandidates(view, botId) : view.computers.filter(item => !item.retired);
  const choices = data ? list(data).filter(item => canWatch(item) || item.state === "sleeping") : [];
  const wake = useRef<AbortController | null>(null);
  const [waking, setWaking] = useState(false);
  useEffect(() => () => wake.current?.abort(), []);
  async function watch(vmId: string, title: string, sleeping: boolean) {
    if (!sleeping) return onSelect({ vmId, title });
    if (wake.current) return;
    const request = wake.current = new AbortController();
    setWaking(true); setFailed(false);
    try {
      const result = await client.computerCommand({ contract: "s16-computer-command/v1", kind: "wake", vmId,
        requestId: crypto.randomUUID().replaceAll("-", "") }, request.signal);
      if (request.signal.aborted) return;
      if (list(result.view).some(item => item.id === vmId && canWatch(item))) onSelect({ vmId, title });
      else setData(result.view);
    } catch (error) {
      if (!request.signal.aborted) {
        if (error instanceof JitClientError && [401, 403].includes(error.status ?? 0)) onFailure(error);
        else setFailed(true);
      }
    } finally { wake.current = null; setWaking(false); }
  }
  return <section className="screen-picker">
    <h3>{t("s16.workspace.choose")}</h3>
    {!data && !failed && <p role="status">{t("s16.common.loading")}</p>}
    {failed && <p role="alert">{t("s16.common.error")}</p>}
    {data && !choices.length && <p role="status">{t("s16.workspace.none")}</p>}
    {data && choices.map(item => {
      const title = computerTitle(data.computers, item, t, botName);
      return <button type="button" key={item.id} disabled={waking} onClick={() => void watch(item.id, title, item.state === "sleeping")}>
        <Icon name="computer" /><strong>{title}</strong><span>{t(item.state === "sleeping" ? "s16.computers.wake" : "s16.screen.watch")}</span>
      </button>;
    })}
    {(failed || data) && <button className="workspace-reload" disabled={waking} type="button" onClick={() => setAttempt(value => value + 1)}>
      <Icon name="refresh" />{t("s16.common.refresh")}
    </button>}
  </section>;
}

/** Keep Stop independently operable even if the pause response is lost. */
export function WorkPause({ row, t, onControl }: Pick<Props, "t" | "onControl"> & { row: ClientRequest["row"] }) {
  const [pending, setPending] = useState(false), [failed, setFailed] = useState(false);
  const control = row.control;
  if (!control) return null;
  const paused = control.state !== "available";
  return <>
    {control.state !== "review" && <button type="button" className="pause-work" disabled={pending} onClick={async () => {
      setPending(true);
      try { setFailed(!await onControl(row)); } finally { setPending(false); }
    }}>{t(paused ? "s16.control.resume" : "s16.control.pause")}</button>}
    {paused && <small role="status">{t(control.state === "review" ? "s16.control.review" : control.state === "paused" ? "s16.control.paused" : "s16.control.settling")}</small>}
    {failed && <small role="alert">{t("s16.control.failed")}</small>}
  </>;
}

function StopRequest({ row, t, onStop, onControl }: { row: ClientRequest["row"]; t: Copy; onStop: Props["onStop"]; onControl: Props["onControl"] }) {
  const [pending, setPending] = useState(false);
  return <div className="workspace-request">
    <span>{row.ownerMessage || t("s16.chat.receivedFiles")}</span>
    <WorkPause row={row} t={t} onControl={onControl} />
    <button type="button" disabled={pending} onClick={async () => {
      setPending(true);
      try { await onStop(row.requestId); } finally { setPending(false); }
    }}><Icon name="stop" />{t(pending ? "s16.workspace.stopping" : "s16.chat.stop")}</button>
  </div>;
}

/** The screen remains mounted while chat revalidates and when switching between split and modal layouts.
 * Stopping an explicitly named chat request never releases control of the selected computer. */
export function ChatWorkspace(props: Props) {
  const { target, client, t, onClose, onFailure, active, onStop } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const [stopRequested, setStopRequested] = useState(false);
  async function stop(id: string) {
    setStopRequested(false);
    const acknowledged = await onStop(id);
    if (acknowledged) setStopRequested(true);
    return acknowledged;
  }
  useLayoutEffect(() => {
    const panel = dialog.current!;
    const narrow = matchMedia("(max-width: 900px)");
    const present = () => {
      const focus = document.activeElement;
      panel.close();
      if (narrow.matches) panel.showModal(); else panel.show();
      if (focus instanceof HTMLElement && panel.contains(focus)) focus.focus({ preventScroll: true });
      else panel.querySelector("h2")?.focus({ preventScroll: true });
    };
    present();
    narrow.addEventListener("change", present);
    return () => { narrow.removeEventListener("change", present); panel.close(); };
  }, []);
  return <dialog ref={dialog} className="chat-workspace" id="chat-workspace" aria-labelledby="workspace-title"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => {
      // The guest keyboard also uses Escape. Never convert a forwarded keystroke into a close.
      if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); onClose(); }
    }}>
    <header className="workspace-top">
      <Icon name="computer" /><h2 id="workspace-title" tabIndex={-1}>{t("s16.workspace.title")}</h2>
      {target === "choose" && <button className="icon-button" type="button" aria-label={t("s16.screen.close")} onClick={onClose}><Icon name="close" /></button>}
    </header>
    {active.length > 0 && <section className="workspace-work" aria-label={t("s16.workspace.work")}>
      <h3>{t("s16.workspace.work")}</h3>
      {active.map(row => <StopRequest key={row.requestId} row={row} t={t} onStop={stop} onControl={props.onControl} />)}
    </section>}
    {stopRequested && <p role="status" className="workspace-ack">{t("s16.workspace.requested")}</p>}
    {target === "choose" ? <ScreenPicker {...props} /> :
      <ComputerScreen key={target.cardId ?? target.vmId} initialControl={target.takeoverId ?? null} client={client} t={t} vmId={target.vmId} title={target.title} onFailure={onFailure} onClose={onClose} />}
  </dialog>;
}
