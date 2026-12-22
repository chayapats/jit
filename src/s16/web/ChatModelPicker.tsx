import { useEffect, useRef, useState } from "react";
import { chatEfforts, chatModels, effortName, modelName, type ChatChoice, type ChatModel } from "../client/chat-models";
import { claudeLimit, type ClaudeCapability } from "../client/claude-account";
import { shortTime } from "./copy";
import { Icon } from "./icons";
import type { Copy } from "./copy";

const preferenceKey = "jit.s16.chat-choice.v1";

/** Restore only display preferences. The active account catalog must still allow the pair before sending. */
export function readChatChoice(): ChatChoice | undefined {
  try {
    const value = localStorage.getItem(preferenceKey);
    if (!value || value.length > 128) return;
    const { model, effort } = JSON.parse(value);
    if (chatModels([{ model, efforts: [effort] }])) return { model, effort };
  } catch { /* Storage may be blocked or contain an invalid value. */ }
}

/** Apply each tap immediately. Closing the sheet never rolls back a selection or sends a message. */
export function ChatModelPicker({ models: own, claude, onClaude, choice, onPick, disabled, t, adaptive, automatic }: {
  /** Models of the ChatGPT account. Claude's come with its capability, so each company keeps its own list and limits. */
  models: readonly ChatModel[]; claude?: ClaudeCapability | undefined; onClaude(): void;
  choice: ChatChoice | undefined; onPick(value: ChatChoice | undefined): void; adaptive?: boolean; automatic?: boolean; disabled: boolean; t: Copy;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [all, setAll] = useState(false);
  const [memoryOnly, setMemoryOnly] = useState(false);
  const others = claude?.choices ?? [], models = [...own, ...others];
  const current = choice && models.find(m => m.model === choice.model);
  const valid = !!choice && !!current?.efforts.includes(choice.effort);
  function pick(model: string, effort: string) {
    if (disabled || !models.some(m => m.model === model && m.efforts.includes(effort))) return;
    onPick({ model, effort });
    try {
      localStorage.setItem(preferenceKey, JSON.stringify({ model, effort }));
      setMemoryOnly(false);
    } catch { setMemoryOnly(true); }
  }
  useEffect(() => { if (disabled) dialog.current?.close(); }, [disabled]);
  const mode = (value: string) => {
    const effort = chatEfforts.find(option => option === value);
    return effort ? t(`s16.start.${effort}`) : t("s16.picker.unavailable");
  };
  const everyday = current?.efforts.slice(0, 3) ?? [];
  const advanced = current?.efforts.slice(3) ?? [];
  const auto = adaptive && automatic;
  const option = (effort: string) => <button key={effort} type="button" aria-pressed={!auto && choice?.effort === effort}
    title={effortName(effort)} onClick={() => pick(current!.model, effort)}>{mode(effort)}</button>;
  const row = (item: ChatModel) => {
    const chosen = choice?.model === item.model, limit = others.includes(item) ? claudeLimit(claude, item.model) : undefined;
    return <button type="button" key={item.model} aria-pressed={chosen}
      onClick={() => pick(item.model, choice && item.efforts.includes(choice.effort) ? choice.effort : item.efforts.includes("medium") ? "medium" : item.efforts[0]!)}>
      <span>{modelName(item.model)}{limit && <small>{limit.resetsAt ? t("s16.picker.resets", { time: shortTime(limit.resetsAt) }) : t("s16.picker.limit")}</small>}</span>
      {chosen && <Icon name="check" />}
    </button>;
  };
  const label = valid ? modelName(choice.model) + " · " + effortName(choice.effort) : t("s16.picker.unavailable");
  // The composer always shows when a message would go to Claude. ChatGPT stays the unnamed default.
  const modeLabel = auto ? t("s16.picker.auto") : valid ? mode(choice.effort) : t("s16.picker.title");
  return <>
    <button type="button" className="trial-mode" id="chat-model" aria-haspopup="dialog" title={label} aria-label={modeLabel + " · " + label}
      disabled={disabled} onClick={() => {
        setAll(own.slice(3).some(m => m.model === choice?.model));
        dialog.current?.showModal();
      }}><span>{!valid ? label : others.includes(current!) ? `Claude · ${modeLabel}` : modeLabel}</span><Icon name="chevron" /></button>
    <dialog ref={dialog} className="account-sheet model-sheet" aria-labelledby="picker-heading"
      onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
      <div className="model-body">
        <div className="model-heading"><h2 id="picker-heading">{t("s16.picker.title")}</h2>
          <button type="button" className="icon-button" aria-label={t("s16.common.close")} onClick={() => dialog.current?.close()}><Icon name="close" /></button>
        </div>
        <div className="model-layout">
          <div className="model-efforts">
            <h3 id="effort-label">{t("s16.picker.effort")}</h3>
            {adaptive && <button type="button" aria-pressed={!!auto} onClick={() => {
              if (disabled) return;
              onPick(undefined);
              try { localStorage.removeItem(preferenceKey); setMemoryOnly(false); } catch { setMemoryOnly(true); }
            }}>{t("s16.picker.auto")}</button>}
            <div role="group" aria-labelledby="effort-label">{everyday.map(option)}</div>
            <p role="status">{t(!valid ? "s16.picker.unavailable" : memoryOnly ? "s16.picker.memoryOnly" : "s16.picker.hint")}{valid && adaptive && !!others.length && <> {t("s16.picker.autoScope")}</>}</p>
          </div>
          <details className="advanced model-options" open={!valid || advanced.includes(choice!.effort)}>
            <summary>{t("s16.start.model")}<small>{valid && label}</small></summary>
            {!!advanced.length && <div className="model-efforts">
              <h3>{t("s16.start.extraThinking")}</h3>
              <div role="group" aria-label={t("s16.start.extraThinking")}>{advanced.map(option)}</div>
            </div>}
            <h3>{t("s16.picker.model")}</h3>
            <div className="model-list" role="group" aria-label={t("s16.picker.model")}>
              {claude && !!own.length && <p>ChatGPT</p>}
              {(all ? own : own.slice(0, 3)).map(row)}
              {!all && own.length > 3 && <button type="button" className="model-more" onClick={() => setAll(true)}>
                {t("s16.picker.more", { count: own.length - 3 })}<Icon name="chevron" /></button>}
              {claude && <p>Claude</p>}
              {others.map(row)}
              {claude && !others.length && <button type="button" className="model-more" aria-haspopup="dialog" onClick={() => { dialog.current?.close(); onClaude(); }}>
                {t(claude.chat === false ? "s16.claude.allow" : claude.state === "signedOut" ? "s16.claude.start" : "s16.harness.claude.open")}<Icon name="external" /></button>}
            </div>
          </details>
        </div>
        <button type="button" className="account-primary" onClick={() => dialog.current?.close()}>{t("s16.picker.apply")}</button>
      </div>
    </dialog>
  </>;
}
