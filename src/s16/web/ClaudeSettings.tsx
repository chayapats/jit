import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ClaudeAccountView } from "../client/claude-account";
import { JitClientError, type JitClient } from "../client/client";
import { modelName } from "../client/chat-models";
import { shortTime, type Copy } from "./copy";
import { Icon, JitBloom } from "./icons";

type Props = { client: JitClient; t: Copy; onFailure(error: unknown): void; onState(view: ClaudeAccountView): void; onWorkspace(): void; onClose(): void };
type Action = "start" | "code" | "cancel" | "refresh" | "logout" | "creditsOff" | "reconnect" | "enableChat";
type Problem = "failed" | "incomplete" | "refused" | "needsWorkspace";

/** The link and the one-time code live only in this open modal. Reopening reads the state and never starts a sign-in. */
export function ClaudeSettings({ client, t, onFailure, onState, onWorkspace, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null), heading = useRef<HTMLHeadingElement>(null);
  const [view, setView] = useState<ClaudeAccountView | null>(null);
  const [running, setRunning] = useState<Action | "read" | null>("read");
  const [problem, setProblem] = useState<Problem | null>(null);
  const [code, setCode] = useState(""), [confirmed, setConfirmed] = useState(false);
  const request = useRef<AbortController | null>(null), shown = useRef<string | undefined>(undefined);
  const state = view?.state, busy = running !== null;
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    void run();
    return () => { request.current?.abort(); request.current = null; node.close(); };
  }, []);
  useEffect(() => {
    // A finished step removes the control that had focus. Continue from the new heading.
    if (shown.current && state && shown.current !== state) heading.current?.focus();
    shown.current = state ?? shown.current;
  }, [state]);
  useEffect(() => {
    if (state !== "pending") return;
    // Claude Code ends an unused sign-in after ten minutes. Read the state again. Never repeat an action.
    const check = () => { if (document.visibilityState === "visible" && navigator.onLine) void run(); };
    const timer = setTimeout(check, 10 * 60_000);
    document.addEventListener("visibilitychange", check);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", check); };
  }, [state, view?.revision]);
  async function run(action?: Action) {
    if (request.current) return;
    const controller = request.current = new AbortController(), { signal } = controller;
    // Claude Code needs time to reach Anthropic. The service answers within two minutes.
    const timeout = setTimeout(() => controller.abort(), 115_000);
    setRunning(action ?? "read");
    setProblem(null);
    setConfirmed(false);
    try {
      let result: ClaudeAccountView;
      if (!action || !view) result = await client.claudeAccount(undefined, signal);
      else if (action === "code") result = await client.claudeAccount({ action, revision: view.revision, code }, signal);
      else if (action === "reconnect") {
        const { revision } = await client.claudeAccount({ action: "logout", revision: view.revision }, signal);
        result = await client.claudeAccount({ action: "start", revision }, signal);
      } else result = await client.claudeAccount({ action, revision: view.revision }, signal);
      // A kept sign-in is unconfirmed after a restart or an outage. Check it once before showing a problem.
      if (!action && (result.state === "expired" || result.state === "unavailable")) result = await client.claudeAccount({ action: "refresh", revision: result.revision }, signal);
      if (request.current !== controller || signal.aborted) return;
      setView(current => result.state === "pending" && current?.state === "pending" && current.revision === result.revision && current.signInUrl
        ? { ...result, signInUrl: current.signInUrl } : result);
      if (result.state !== "pending") setCode("");
      if (action === "code" && result.state === "signedOut") setProblem("refused");
      onState(result);
    } catch (error) {
      if (request.current !== controller) return;
      if (error instanceof JitClientError && error.code === "claude_code_incomplete") return setProblem("incomplete");
      if (error instanceof JitClientError && error.code === "workspace_required") return setProblem("needsWorkspace");
      setView(null);
      setCode("");
      if (error instanceof JitClientError && (error.status === 401 || error.status === 403)) { onFailure(error); onClose(); }
      else setProblem("failed");
    } finally {
      clearTimeout(timeout);
      if (controller === request.current) { request.current = null; setRunning(null); }
    }
  }
  function submit(event: FormEvent) { event.preventDefault(); void run("code"); }
  const title = state === "pending" ? "s16.codex.finish" : state === "connected" ? "s16.claude.ready" : "s16.claude.title";
  const status = problem === "failed" ? "s16.codex.retryHint" : problem === "refused" ? "s16.claude.refused" : problem === "needsWorkspace" ? "s16.claude.needsWorkspace" : !view ? "s16.common.loading"
    : state === "pending" && !view.signInUrl ? "s16.claude.pendingElsewhere" : view.confirmCredits ? "s16.claude.creditsUnknown" : state === "connected" && view.chat ? "s16.claude.enabled" : `s16.claude.${view.state}` as const;
  const again = state === "expired" || state === "changed";
  return <dialog id="claude-settings" ref={dialog} aria-labelledby="claude-title" className="account-sheet"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="account-body" aria-busy={busy}>
      <button type="button" className="icon-button account-close" aria-label={t("s16.common.close")} onClick={onClose}><Icon name="close" /></button>
      <JitBloom className="account-mark" />
      <h2 id="claude-title" ref={heading} tabIndex={-1}>{t(title)}</h2>
      <p role="status">{t(status)}</p>
      {view?.email && <p className="account-email">{view.email}</p>}
      {view?.resetsAt && <p>{t("s16.claude.resets", { time: shortTime(view.resetsAt) })}</p>}
      {view?.limited?.map(row => <p key={row.model}>{t("s16.claude.limited", { model: modelName(row.model) })}{row.resetsAt && <> · {t("s16.claude.resets", { time: shortTime(row.resetsAt) })}</>}</p>)}
      {view?.chat !== undefined && <p className="account-note">{t("s16.claude.consent")}</p>}
      {view?.chat === false && (problem === "needsWorkspace"
        ? <button type="button" className="account-primary" onClick={onWorkspace}>{t("s16.assistant.enable")}</button>
        : <button type="button" className="account-primary" disabled={busy} onClick={() => void run("enableChat")}>{t(running === "enableChat" ? "s16.claude.allowing" : "s16.claude.allow")}</button>)}
      {state === "pending" && <>
        {view?.signInUrl && <a className="account-primary" href={view.signInUrl} target="_blank" rel="noreferrer noopener">{t("s16.claude.open")} <Icon name="external" /></a>}
        <form className="account-form" onSubmit={submit}>
          <label htmlFor="claude-code">{t("s16.claude.code")}</label>
          <input id="claude-code" value={code} onChange={event => { setCode(event.target.value); setProblem(null); }} maxLength={4096} required
            autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="done" readOnly={busy}
            aria-invalid={problem === "incomplete"} aria-describedby={problem === "incomplete" ? "claude-code-error" : undefined} />
          {problem === "incomplete" && <p id="claude-code-error" className="field-error" role="alert">{t("s16.claude.incomplete")}</p>}
          <button className="account-primary" disabled={busy || !code.trim()}>{t(running === "code" ? "s16.claude.checking" : "s16.claude.submit")}</button>
        </form>
      </>}
      {state === "billing" && <a className="account-link" href="https://claude.ai/settings/usage" target="_blank" rel="noreferrer noopener">{t("s16.claude.creditsOpen")} <Icon name="external" /></a>}
      {view?.confirmCredits && <>
        <label className="account-confirm"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />
          <span>{t("s16.claude.creditsConfirm")}</span></label>
        <button type="button" className="account-primary" disabled={!confirmed || busy} onClick={() => void run("creditsOff")}>{t("s16.claude.creditsDone")}</button>
      </>}
      {(state === "signedOut" || again) && <button type="button" className="account-primary" disabled={busy} onClick={() => void run(again ? "reconnect" : "start")}>
        {t(running === "start" || running === "reconnect" ? "s16.claude.starting" : "s16.claude.start")}</button>}
      {(problem === "failed" || state === "unavailable") && <button type="button" className="account-primary" disabled={busy}
        onClick={() => void run(view ? "refresh" : undefined)}>{t("s16.codex.refresh")}</button>}
      {(state === "signedOut" || state === "pending") && <p className="account-note">{t("s16.claude.privacy")}</p>}
      {view && state !== "signedOut" && state !== "unavailable" && <div className="account-actions">
        {state === "pending" ? <button type="button" disabled={busy} onClick={() => void run("cancel")}>{t("s16.common.cancel")}</button> : <>
          <button type="button" disabled={busy} onClick={() => void run("refresh")}>{t("s16.codex.refresh")}</button>
          {state !== "expired" && <button type="button" disabled={busy} onClick={() => void run("logout")}>{t("s16.codex.logout")}</button>}
        </>}
      </div>}
    </div>
  </dialog>;
}
