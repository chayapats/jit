import { modelName, effortName } from "../client/chat-models";
import { useEffect, useRef, useState } from "react";
import { JitClientError, type JitClient } from "../client/client";
import type { CodexAccountCommand, CodexAccountView } from "../client/codex-account";
import type { Copy } from "./copy";
import { Icon, JitBloom } from "./icons";

type Props = {
  reviewWork?: boolean; client: JitClient; t: Copy; onFailure(error: unknown): void;
  onState(view: CodexAccountView): void; onClose(): void;
};

/** The account view and one-time code live only in this modal. Reopening reads state, never starts a login. */
export function CodexSettings({ reviewWork, client, t, onFailure, onState, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [view, setView] = useState<CodexAccountView | null>(null);
  const [busy, setBusy] = useState(true), [failed, setFailed] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "manual">("idle");
  const [confirmed, setConfirmed] = useState(false);
  const [stale, setStale] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    void run();
    return () => { request.current?.abort(); request.current = null; node.close(); };
  }, []);
  useEffect(() => {
    if (view?.state !== "pending") return;
    // Re-check a handoff after returning from OpenAI. Never replay start, cancel, logout or a chat command.
    const check = () => { if (document.visibilityState === "visible" && navigator.onLine) void run("refresh"); };
    const interval = setInterval(check, 5000);
    document.addEventListener("visibilitychange", check);
    return () => { clearInterval(interval); document.removeEventListener("visibilitychange", check); };
  }, [view?.state, view?.revision, view?.code]);
  useEffect(() => {
    if (!view?.code) { setCopyState("idle"); return; }
    const timer = setTimeout(() => {
      setView(current => current?.revision === view.revision ? { state: "expired", revision: current.revision, email: null } : current);
      void run();
    }, 10 * 60_000);
    return () => clearTimeout(timer);
  }, [view?.code, view?.revision]);
  async function run(action?: CodexAccountCommand) {
    if (request.current) return;
    const controller = request.current = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    setBusy(true); setFailed(false); setStale(false); setConfirmed(false);
    try {
      const input = action && view ? { action, revision: view.revision } : undefined;
      let result = await client.codexAccount(input, controller.signal);
      if (!action && result.state === "expired" && !controller.signal.aborted) {
        result = await client.codexAccount({ action: "refresh", revision: result.revision }, controller.signal);
      }
      if (!action && reviewWork && result.state === "connected" && result.workspace === false && !controller.signal.aborted)
        result = await client.codexAccount({ action: "reviewWorkspace", revision: result.revision }, controller.signal);
      if (request.current !== controller || controller.signal.aborted) return;
      // A refresh that began before local expiry must never bring back the old code.
      setView(current => result.state === "pending" && current?.state === "pending" &&
        current.revision === result.revision && current.code ? { ...result, code: current.code } : result);
      if (!(result.state === "review" && result.workspace && (reviewWork || action === "reviewWorkspace"))) onState(result);
      if ((action === "confirmReloadOff" || action === "enableWorkspace") && result.state === "connected") onClose();
    } catch (error) {
      if (request.current !== controller) return;
      setView(null);
      if (error instanceof JitClientError && (error.status === 401 || error.status === 403)) {
        onFailure(error); onClose();
      } else {
        setStale((action === "confirmReloadOff" || action === "enableWorkspace") && error instanceof JitClientError && error.status === 409);
        setFailed(true);
      }
    } finally {
      clearTimeout(timeout);
      if (controller === request.current) { request.current = null; setBusy(false); }
    }
  }
  const active = view?.state === "connected", reviewing = view?.state === "review";
  return <dialog id="codex-settings" ref={dialog} aria-labelledby="account-title" className="account-sheet"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="account-body">
      <button type="button" className="icon-button account-close" aria-label={t("s16.common.close")} onClick={onClose}><Icon name="close" /></button>
      <JitBloom className="account-mark" />
      <h2 id="account-title">{t(reviewing ? "s16.codex.trialTitle" : active ? "s16.codex.ready" : view?.state === "pending" ? "s16.codex.finish" : "s16.codex.title")}</h2>
      <p role="status">{failed ? t(stale ? "s16.codex.trialStale" : "s16.codex.retryHint") : reviewing ? t("s16.codex.trialBalance") : view?.state === "pending" && !view.code ?
        t("s16.codex.pendingElsewhere") : view ? t(`s16.codex.${view.state}`) : t("s16.common.loading")}</p>
      {view?.email && <p className="account-email">{view.email}</p>}
      {view?.trialUntil && <div className="account-scope">
        <strong>{t("s16.start.permissions")}</strong>
        <p>{t(view.workspace ? "s16.assistant.scope" : "s16.codex.trialScope")}</p>
        {view.workspace && <p>{t("s16.start.approvals")}</p>}
        <details>
          <summary>{t("s16.start.limits")}</summary>
          <p>{t(view.workspace ? "s16.assistant.limits" : "s16.codex.trialLimits")}</p>
          {view.workspace && <p>{t("s16.start.searchEngines")}</p>}
        </details>
        {view.choices && <details>
          <summary>{t("s16.picker.scope", { count: view.choices.length })}</summary>
          {view.choices.map(item => <p key={item.model}>{modelName(item.model)} · {item.efforts.map(effortName).join(", ")}</p>)}
        </details>}
        <p>{t("s16.codex.trialUntil", { time: new Date(view.trialUntil).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) })}</p>
      </div>}
      {reviewing && <>
        <label className="account-confirm"><input type="checkbox" checked={confirmed} disabled={busy}
          onChange={event => setConfirmed(event.target.checked)} /><span>{t(view?.workspace ? "s16.assistant.confirm" : "s16.codex.trialConfirm")}</span></label>
        <button type="button" className="account-primary" disabled={!confirmed || busy}
          onClick={() => void run(view?.workspace ? "enableWorkspace" : "confirmReloadOff")}>{t(busy ? "s16.codex.trialBusy" : view?.workspace ? "s16.assistant.enable" : "s16.codex.trialStart")}</button>
      </>}
      {view?.code && <>
        <button type="button" className="account-code" onClick={async () => {
          try { await navigator.clipboard.writeText(view.code!); setCopyState("copied"); }
          catch { setCopyState("manual"); }
        }}><strong>{view.code}</strong><span aria-live="polite">{t(copyState === "copied" ? "s16.chat.copied" : copyState === "manual" ? "s16.codex.manual" : "s16.codex.copy")}</span></button>
        <a className="account-primary" href="https://auth.openai.com/codex/device" target="_blank" rel="noreferrer noopener">{t("s16.codex.device")} <Icon name="external" /></a>
      </>}
      {view?.state === "signedOut" && <button type="button" className="account-primary" disabled={busy} onClick={() => void run("start")}>{t(busy ? "s16.codex.starting" : "s16.codex.start")}</button>}
      {active && view.workspace === false && <button type="button" className="account-primary" disabled={busy} onClick={() => void run("reviewWorkspace")}>{t("s16.assistant.enable")}</button>}
      {active && <button type="button" className="account-primary" onClick={onClose}>{t("s16.codex.chat")}</button>}
      {(failed || view?.state === "unavailable") && <button type="button" className="account-primary" disabled={busy} onClick={() => void run(view ? "refresh" : undefined)}>{t("s16.codex.refresh")}</button>}
      {view && view.state !== "signedOut" && view.state !== "unavailable" && <div className="account-actions">
        <button type="button" disabled={busy} onClick={() => void run("refresh")}>{t("s16.codex.refresh")}</button>
        {view.state === "pending" ? <button type="button" disabled={busy} onClick={() => void run("cancel")}>{t("s16.common.cancel")}</button> :
          <button type="button" disabled={busy} onClick={() => void run("logout")}>{t("s16.codex.logout")}</button>}
      </div>}
    </div>
  </dialog>;
}
