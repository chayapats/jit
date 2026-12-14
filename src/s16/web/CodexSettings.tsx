import { useEffect, useRef, useState } from "react";
import type { JitClient } from "../client/client";
import type { CodexAccountCommand, CodexAccountView } from "../client/codex-account";
import type { Copy } from "./copy";

/** A device code exists only in this open owner panel. Closing it drops the handoff. */
export function CodexSettings({ client, t, onFailure }: { client: JitClient; t: Copy; onFailure(error: unknown): void }) {
  const [view, setView] = useState<CodexAccountView | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!view?.code) return;
    const timer = setTimeout(() => {
      setView(current => current?.revision === view.revision ?
        { state: "expired", revision: current.revision, email: null } : current);
      void run();
    }, 10 * 60_000);
    return () => clearTimeout(timer);
  }, [view?.code, view?.revision]);
  async function run(action?: CodexAccountCommand) {
    if (request.current) return;
    const controller = request.current = new AbortController();
    setBusy(true);
    try {
      const input = action && view ? { action, revision: view.revision } : undefined;
      let result = await client.codexAccount(input, controller.signal);
      if (!action && result.state === "expired" && !controller.signal.aborted) {
        result = await client.codexAccount({ action: "refresh", revision: result.revision }, controller.signal);
      }
      if (!controller.signal.aborted) {
        const keep = result.state === "pending" && view?.revision === result.revision && view.code;
        setView(keep ? { ...result, code: keep } : result);
      }
    } catch (error) {
      if (!controller.signal.aborted) { setView(null); onFailure(error); }
    } finally {
      if (controller === request.current) { request.current = null; setBusy(false); }
    }
  }
  return <details id="codex-settings" className="desktop-panel" onToggle={event => {
    if (event.currentTarget.open) void run();
    else { request.current?.abort(); request.current = null; setView(null); setBusy(false); }
  }}>
    <summary className="rail-item"><span className="rail-label">ChatGPT · Codex</span></summary>
    <div className="desktop-settings" aria-busy={busy}>
      <p role="status">{view ? t(`s16.codex.${view.state}`) : t("s16.common.loading")}</p>
      {view?.email && <p>{view.email}</p>}
      {view?.code && <p><a href="https://auth.openai.com/codex/device" target="_blank" rel="noreferrer noopener">{t("s16.codex.device")}</a> <strong>{view.code}</strong></p>}
      {view?.state === "signedOut" && <button type="button" disabled={busy} onClick={() => void run("start")}>{t("s16.codex.start")}</button>}
      {view && view.state !== "signedOut" && view.state !== "unavailable" && <>
        <button type="button" disabled={busy} onClick={() => void run("refresh")}>{t("s16.codex.refresh")}</button>
        {view.state === "pending" ? <button type="button" disabled={busy} onClick={() => void run("cancel")}>{t("s16.common.cancel")}</button> :
          <button type="button" disabled={busy} onClick={() => void run("logout")}>{t("s16.codex.logout")}</button>}
      </>}
    </div>
  </details>;
}
