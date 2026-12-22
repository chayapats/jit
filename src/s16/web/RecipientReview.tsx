import { useEffect, useRef } from "react";
import type { ChatProvider } from "../client/chat-models";
import type { Copy } from "./copy";

const names = { codex: { service: "ChatGPT", company: "OpenAI" }, claude: { service: "Claude", company: "Anthropic" } } as const;
/** The company behind a provider. Both names are brands, so they are the same in every language. */
export const companyOf = (provider: ChatProvider) => names[provider].company;

/** Nothing was sent yet. One press here sends the same message and confirms the company that receives this chat. */
export function RecipientReview({ provider, t, onSend, onFresh, onClose }: {
  provider: ChatProvider; t: Copy; onSend(): void;
  /** Continue without the earlier messages. Absent when the message has files, which belong to this chat. */
  onFresh?: (() => void) | undefined; onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), { service, company } = names[provider];
  useEffect(() => { const node = dialog.current!; node.showModal(); return () => node.close(); }, []);
  return <dialog ref={dialog} id="recipient-review" className="account-sheet" aria-labelledby="recipient-title" aria-describedby="recipient-body"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="account-body">
      <h2 id="recipient-title">{t("s16.recipient.title", { company })}</h2>
      <p id="recipient-body">{t("s16.recipient.body", { service, company, other: names[provider === "claude" ? "codex" : "claude"].service })}</p>
      <button type="button" className="account-primary" onClick={onSend}>{t("s16.recipient.send", { company })}</button>
      <div className="account-actions">
        {onFresh && <button type="button" onClick={onFresh}>{t("s16.recipient.fresh")}</button>}
        <button type="button" onClick={onClose}>{t("s16.common.cancel")}</button>
      </div>
    </div>
  </dialog>;
}
