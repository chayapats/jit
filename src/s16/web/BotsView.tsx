import { JitBloom } from "./icons";
import { FeatureHeading } from "./Feature";
import { useEffect, useRef, useState } from "react";
import type { Locale } from "../../i18n";
import { JitClientError, type JitClient } from "../client";
import type { ClientBot, ClientBotCommand, ClientBotDetail, ClientBotDraft, ClientBotProposal, ClientBotReceipt, ClientBotsView } from "../client/contracts";
import { claudeRouteId } from "../client/chat-models";
import { ModelsPanel } from "./ModelsPanel";
import { Groups } from "./Groups";
import { botLimits, botPictures } from "../bots/types";
import { BotProposalCard } from "./BotProposalCard";
import type { Copy } from "./copy";

/** Which Bots page is open. `new` may carry a proposal to edit (its draft prefills the form). */
export type BotsPage = { kind: "list" } | { kind: "bot"; id: string; seed?: ClientBotDraft } | { kind: "new"; seed?: ClientBotDraft };
/** Props for the owner Bots surface (BOT16-01). Data comes only from the protected client. */
export interface BotsViewProps {
  client: JitClient; t: Copy; locale: Locale;
  /** Server capability. When false, no request is made and no control is shown. */
  available: boolean;
  modelsAvailable?: boolean;
  onAccount?: (() => void) | undefined;
  page: BotsPage;
  onNavigate(page: BotsPage): void;
  onStartChat(botId: string): void;
  onOpenConversation(conversationId: string): void;
  /** The roster changed (created, renamed, archived, restored); navigation should refresh. */
  onChanged(): void;
  onFailure(error: unknown): void;
}
type Notice = { kind: "pending" } | { kind: "done"; text: string } | { kind: "error"; code: string } | { kind: "unknown"; command: ClientBotCommand };
const uid = () => crypto.randomUUID().replaceAll("-", "");
const code = (error: unknown) => error instanceof JitClientError ? error.code : "client_unavailable";
const privateFailure = (error: unknown) => error instanceof JitClientError && ([401, 403].includes(error.status ?? 0) || ["authentication_required", "authorization_required", "csrf_rejected"].includes(error.code));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Owner-facing Bot name: the main Bot's default name is localized; every other name is the owner's own text. */
export function botName(t: Copy, bot: Pick<ClientBot, "main" | "name"> | undefined | null): string { return !bot ? "" : bot.main && !bot.name ? t("s16.bots.mainName") : bot.name; }

/**
 * Owner Bots: roster, pending proposals, one Bot's profile and lifecycle (archive/restore/duplicate/export) and the
 * New Bot form. Every change is one explicit command that is never retried silently; creating a Bot always goes
 * through the reviewed proposal card.
 */
export function BotsView({ client, t, locale, available, modelsAvailable, onAccount, page, onNavigate, onStartChat, onOpenConversation, onChanged, onFailure }: BotsViewProps) {
  const [data, setData] = useState<ClientBotsView | null>(null), [detail, setDetail] = useState<ClientBotDetail | null>(null), [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null), [reload, setReload] = useState(0), [proposal, setProposal] = useState<ClientBotProposal | null>(null), [confirm, setConfirm] = useState(false);
  const noticeRef = useRef<HTMLDivElement>(null), heading = useRef<HTMLHeadingElement>(null), importer = useRef<HTMLInputElement>(null), commands = useRef(0);
  const date = (value: number) => new Intl.DateTimeFormat(locale === "th" ? "th-TH" : "en-GB", { dateStyle: "medium" }).format(value);
  const fail = (error: unknown) => { if (privateFailure(error)) { onFailure(error); return true; } return false; };

  useEffect(() => {
    if (!available) return;
    const stop = new AbortController(), turn = ++commands.current;
    setDetail(null); setProposal(null); setConfirm(false);
    (async () => {
      try {
        const next = await client.bots(stop.signal); if (turn !== commands.current) return;
        setData(next); setLoadError(null);
        if (page.kind === "bot") { const one = await client.bot(page.id, stop.signal); if (turn === commands.current) setDetail(one); }
      } catch (error) { if (stop.signal.aborted || code(error) === "client_response_stale" || fail(error)) return; setLoadError(code(error)); }
    })();
    return () => stop.abort();
  }, [available, reload, page.kind, page.kind === "bot" ? page.id : ""]);
  useEffect(() => { heading.current?.focus(); }, [page.kind, page.kind === "bot" ? page.id : ""]);
  useEffect(() => { if (notice && notice.kind !== "pending") noticeRef.current?.focus(); }, [notice]);

  async function send(command: ClientBotCommand, done: (receipt: ClientBotReceipt) => string) {
    setNotice({ kind: "pending" });
    try { const receipt = await client.botCommand(command); setNotice({ kind: "done", text: done(receipt) }); onChanged(); setReload(value => value + 1); }
    catch (error) { if (fail(error)) return; setNotice(error instanceof JitClientError && error.outcome === "unknown" ? { kind: "unknown", command } : { kind: "error", code: code(error) }); }
  }
  async function review(draft: ClientBotDraft, bot?: ClientBot) {
    setNotice({ kind: "pending" });
    try { setProposal(bot ? await client.proposeBotEdit(bot.id, bot.revision, draft) : await client.proposeBot(draft)); setNotice(null); }
    catch (error) { if (fail(error)) return; setNotice({ kind: "error", code: code(error) }); }
  }
  const reviewPanel = useRef<HTMLDivElement>(null);
  useEffect(() => { if (proposal) reviewPanel.current?.focus(); }, [proposal]);
  async function duplicate(bot: ClientBot) {
    setNotice({ kind: "pending" });
    try { setProposal(await client.duplicateBot(bot.id, t("s16.bots.copyName", { name: botName(t, bot) }).slice(0, 60))); setNotice(null); }
    catch (error) { if (fail(error)) return; setNotice({ kind: "error", code: code(error) }); }
  }
  async function exportBot(bot: ClientBot) {
    try {
      const file = await client.botExport(bot.id);
      const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" })), link = document.createElement("a");
      link.href = url; link.download = `${(botName(t, bot) || "bot").replace(/[^\p{L}\p{N}_-]+/gu, "-").slice(0, 40)}.jit-bot.json`; document.body.append(link); link.click(); link.remove(); URL.revokeObjectURL(url);
    } catch (error) { if (fail(error)) return; setNotice({ kind: "error", code: code(error) }); }
  }
  async function importFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 16384) { setNotice({ kind: "error", code: "body_too_large" }); return; }
    let parsed: unknown;
    try { parsed = JSON.parse(await file.text()); } catch { setNotice({ kind: "error", code: "invalid_bot_export" }); return; }
    setNotice({ kind: "pending" });
    try { setProposal(await client.importBot(parsed)); setNotice(null); }
    catch (error) { if (fail(error)) return; setNotice({ kind: "error", code: code(error) }); }
  }
  const accepted = (receipt: ClientBotReceipt) => { setProposal(null); onChanged(); setReload(value => value + 1); setNotice({ kind: "done", text: receipt.proposal?.edit ? t("s16.bots.saved") : t("s16.bots.created", { name: receipt.bot ? botName(t, receipt.bot) : "" }) }); if (receipt.bot) onNavigate({ kind: "bot", id: receipt.bot.id }); else setReload(value => value + 1); };

  if (!available) return <section className="bots" aria-labelledby="bots-title"><FeatureHeading id="bots-title" title={t("s16.bots.title")} heading={heading} /><p>{t("s16.bots.unavailable")}</p></section>;
  const busy = notice?.kind === "pending";
  const status = <div ref={noticeRef} tabIndex={-1} role={notice?.kind === "error" || notice?.kind === "unknown" ? "alert" : "status"} aria-live="polite">
    {notice?.kind === "done" && <p className="notice ok">{notice.text}</p>}
    {notice?.kind === "error" && <p className="notice warn">{notice.code === "stale_proposal" ? t("s16.bots.stale") : t("s16.bots.failed", { reason: notice.code })}</p>}
    {notice?.kind === "unknown" && <p className="notice warn">{t("s16.bots.unknown")} <button type="button" onClick={() => void send(notice.command, () => t("s16.bots.saved"))}>{t("s16.bots.checkAgain")}</button></p>}
  </div>;
  const proposalCard = (item: ClientBotProposal) => <BotProposalCard key={item.id} client={client} t={t} proposal={item} choices={data} onAccepted={accepted} onEdit={value => { setProposal(null); onNavigate(value.edit ? { kind: "bot", id: value.edit.botId, seed: value.draft } : { kind: "new", seed: value.draft }); }} onDismissed={() => { setProposal(null); setReload(value => value + 1); }} onFailure={onFailure} />;
  const loading = <>{!data && !loadError && <p role="status">{t("s16.common.loading")}</p>}
    {loadError && <p role="alert">{t("s16.bots.loadFailed", { reason: loadError })} <button type="button" onClick={() => setReload(value => value + 1)}>{t("s16.bots.retry")}</button></p>}</>;

  if (page.kind === "new") return <section className="bots" aria-labelledby="bots-title">
    <button type="button" className="memory-link" onClick={() => onNavigate({ kind: "list" })}>← {t("s16.bots.back")}</button>
    <FeatureHeading id="bots-title" title={t("s16.bots.new")} heading={heading} />
    {loading}{status}
    {data && <BotForm key={JSON.stringify(page.seed ?? null)} t={t} data={data} initial={page.seed ?? null} onChange={() => setProposal(null)} busy={busy} submit={t("s16.bots.review")} creating onSubmit={draft => void review(draft)} />}
    {proposal && <div tabIndex={-1} ref={reviewPanel}>{proposalCard(proposal)}</div>}
  </section>;

  if (page.kind === "bot") {
    const bot = detail?.bot;
    return <section className="bots" aria-labelledby="bots-title">
      <button type="button" className="memory-link" onClick={() => onNavigate({ kind: "list" })}>← {t("s16.bots.back")}</button>
      <FeatureHeading id="bots-title" title={bot ? botName(t, bot) : t("s16.bots.title")} heading={heading} />
      {loading}{status}
      {data && !detail && !loadError && <p role="status">{t("s16.common.loading")}</p>}
      {bot && data && <>
        <p className="meta">{bot.main && <span className="pill ok">{t("s16.bots.mainBadge")}</span>} {bot.state === "archived" && <span className="pill idle">{t("s16.bots.archived")}</span>}</p>
        {bot.selectionUnavailable && <p className="notice warn">{t("s16.bots.modelUnavailable")}</p>}
        {bot.state === "active" ? <BotForm key={JSON.stringify([bot.id, bot.revision, page.seed])} t={t} data={data} main={bot.main} onChange={() => setProposal(null)} initial={page.seed ?? { contract: "s16-bot-draft/v1", name: botName(t, bot), responsibility: bot.responsibility, selection: bot.selection, excluded: bot.excluded, assignments: bot.assignments, ...(bot.picture ? { picture: bot.picture } : {}), memory: bot.memory !== false }} busy={busy} submit={t("s16.bots.review")}
          onSubmit={draft => void review(draft, bot)} />
          : bot.responsibility && <p className="owner-text">{bot.responsibility}</p>}
        {proposal?.edit && <div tabIndex={-1} ref={reviewPanel}>{proposalCard(proposal)}</div>}
        {modelsAvailable && <ModelsPanel onAccount={onAccount} client={client} t={t} onFailure={onFailure} />}
        <div className="actions">
          {bot.state === "active" && <button type="button" className="primary" onClick={() => onStartChat(bot.id)}>{t("s16.bots.chat")}</button>}
          {data.creation.available && <button type="button" disabled={busy} onClick={() => void duplicate(bot)}>{t("s16.bots.duplicate")}</button>}
          <button type="button" disabled={busy} onClick={() => void exportBot(bot)}>{t("s16.bots.export")}</button>
          {!bot.main && bot.state === "active" && <button type="button" disabled={busy} onClick={() => setConfirm(true)}>{t("s16.bots.archive")}</button>}
          {bot.state === "archived" && <button type="button" disabled={busy} onClick={() => void send({ contract: "s16-bot-command/v1", requestId: uid(), kind: "bot.restore", botId: bot.id, expectedRevision: bot.revision }, () => t("s16.bots.restored"))}>{t("s16.bots.restore")}</button>}
        </div>
        {bot.main && <p className="limits">{t("s16.bots.mainFixed")}</p>}
        {confirm && <div className="notice confirm" role="group" aria-labelledby="bot-archive-title" onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setConfirm(false); } }}>
          <h3 id="bot-archive-title">{t("s16.bots.archiveTitle", { name: botName(t, bot) })}</h3>
          <p>{t("s16.bots.archiveBody", { name: botName(t, bot) })}</p>
          {!!detail.impact.running.length && <p>{t("s16.bots.archiveRunning", { n: detail.impact.running.length })}</p>}
          {!!detail.impact.routines.length && <p>{t("s16.bots.archiveRoutines", { names: detail.impact.routines.map(item => item.name).join(", ") })}</p>}
          <button type="button" className="primary" autoFocus disabled={busy} onClick={() => { setConfirm(false); void send({ contract: "s16-bot-command/v1", requestId: uid(), kind: "bot.archive", botId: bot.id, expectedRevision: bot.revision }, receipt => t("s16.bots.archiveDone", { stopped: receipt.stopped, paused: receipt.paused })); }}>{t("s16.bots.archive")}</button>
          <button type="button" onClick={() => setConfirm(false)}>{t("s16.bots.cancel")}</button>
        </div>}
        {proposal && !proposal.edit && <div tabIndex={-1} ref={reviewPanel}>{proposalCard(proposal)}</div>}
        <h2>{t("s16.bots.conversations")}</h2>
        {!detail.conversations.length && <p>{bot.main ? t("s16.bots.noConversations") : t("s16.bots.noConversations")}</p>}
        <ul className="bot-conversations">{detail.conversations.map(item => <li key={item.conversationId}><button type="button" className="memory-link" onClick={() => onOpenConversation(item.conversationId)}>{item.assignment && <span className="pill idle">{t("s16.bots.assignment")}</span>} {item.firstMessage.slice(0, 120)}</button> <span className="meta">{date(item.latestAt)}</span></li>)}</ul>
      </>}
    </section>;
  }

  return <section className="bots" aria-labelledby="bots-title">
    <FeatureHeading id="bots-title" title={t("s16.bots.title")} heading={heading} lead={<>{t("s16.bots.lead")}</>} />
    {loading}{status}
    {data && <>
      <div className="actions">
        {data.creation.available ? <button type="button" className="primary" onClick={() => onNavigate({ kind: "new" })}>{t("s16.bots.new")}</button> : <p className="limits">{t("s16.bots.creationUnavailable", { reason: data.creation.code })}</p>}
        {data.creation.available && <><button type="button" disabled={busy} onClick={() => importer.current?.click()}>{t("s16.bots.import")}</button>
          <input ref={importer} type="file" accept=".json,application/json" className="visually-hidden" tabIndex={-1} onChange={event => { void importFile(event.target.files?.[0]); event.target.value = ""; }} /></>}
      </div>
      {proposal && <div tabIndex={-1} ref={reviewPanel}>{proposalCard(proposal)}</div>}
      {!!data.proposals.length && <><h2>{t("s16.bots.pending")}</h2>{data.proposals.filter(item => item.id !== proposal?.id).map(proposalCard)}</>}
      <ul className="bot-list" aria-label={t("s16.bots.title")}>{data.bots.map(bot => <li key={bot.id}>
        <button type="button" className="bot-card" onClick={() => onNavigate({ kind: "bot", id: bot.id })}>
          <span className="avatar" aria-hidden="true">{bot.picture ?? (bot.main ? <JitBloom /> : [...botName(t, bot)][0] ?? "?")}</span>
          <span className="body"><strong>{botName(t, bot)}</strong>{bot.main && <span className="pill ok">{t("s16.bots.mainBadge")}</span>}{bot.state === "archived" && <span className="pill idle">{t("s16.bots.archived")}</span>}
            {bot.responsibility && <span className="snippet">{bot.responsibility}</span>}
            {bot.selectionLabel && <span className="meta">{bot.selectionLabel}</span>}</span>
        </button>
        {data.creation.available && bot.state === "active" && <button className="copy-assistant" type="button"
          disabled={busy} onClick={() => void duplicate(bot)}>{t("s16.bots.duplicate")}<span className="visually-hidden"> {botName(t, bot)}</span></button>}
      </li>)}</ul>
      {data.groupsAvailable && <Groups onFailure={fail} client={client} t={t} bots={data.bots} open={onOpenConversation} changed={onChanged} />}
    </>}
    {modelsAvailable && <ModelsPanel onAccount={onAccount} client={client} t={t} onFailure={onFailure} />}
  </section>;
}

/** The exact editable Bot configuration; submission creates an inert proposal for either entry point. */
function BotForm({ t, data, initial, busy, submit, creating = false, main = false, onChange, onSubmit }: { t: Copy; data: ClientBotsView; initial: ClientBotDraft | null; busy: boolean; submit: string; creating?: boolean; main?: boolean; onChange(): void; onSubmit(draft: ClientBotDraft): void }) {
  const [name, setName] = useState(initial?.name ?? ""), [responsibility, setResponsibility] = useState(initial?.responsibility ?? "");
  const [selection, setSelection] = useState<ClientBotDraft["selection"]>(() => initial?.selection ?? null);
  const selectionKey = (value: NonNullable<ClientBotDraft["selection"]>) => JSON.stringify([value.route.id, value.route.revision, value.route.generation, value.model.id, value.model.revision, value.model.generation, value.effort]);
  const unavailable = selection !== null && !data.selections.some(choice => selectionKey(choice.selection) === selectionKey(selection));
  // A choice that its account does not offer now stays only where the owner stored it before.
  const kept = initial?.selection ? selectionKey(initial.selection) : null, choices = data.selections.filter(choice => choice.offered !== false || selectionKey(choice.selection) === kept);
  const [excluded, setExcluded] = useState<string[]>(initial?.excluded ?? []), [assignments, setAssignments] = useState(initial?.assignments ?? true), [invalid, setInvalid] = useState(false);
  const roleTooLong = data.groupsAvailable && new TextEncoder().encode(JSON.stringify(responsibility.trim())).length > botLimits.harnessRoleBytes;
  const [picture, setPicture] = useState(initial?.picture);
  const [memory, setMemory] = useState(initial?.memory !== false);
  return <form className="bot-form" onChange={onChange} onSubmit={event => {
    event.preventDefault();
    if (!name.trim() || unavailable || roleTooLong) { setInvalid(true); return; }
    onSubmit({ contract: "s16-bot-draft/v1", name: name.trim(), responsibility: responsibility.trim(), selection, memory, ...(picture ? { picture } : {}), excluded: excluded.filter(id => data.resources.some(resource => resource.id === id)).sort(), assignments });
  }}>
    <label htmlFor="bot-name">{t("s16.bots.name")}</label>
    <input id="bot-name" value={name} maxLength={60} aria-invalid={invalid && !name.trim()} aria-describedby={invalid && !name.trim() ? "bot-name-error" : undefined} onChange={event => setName(event.target.value)} />
    {invalid && !name.trim() && <p id="bot-name-error" className="field-error">{t("s16.bots.nameRequired")}</p>}
    <label htmlFor="bot-responsibility">{t("s16.bots.responsibility")}</label>
    <textarea aria-invalid={!!roleTooLong} id="bot-responsibility" rows={4} maxLength={2000} value={responsibility} aria-describedby="bot-responsibility-hint" onChange={event => setResponsibility(event.target.value)} />
    <p id="bot-responsibility-hint" className="limits">{t(roleTooLong ? "s16.bots.roleTooLong" : "s16.bots.responsibilityHint")}</p>
    {creating && <p className="limits">{t("s16.start.botDefaults")}</p>}
    <details className="advanced" open={!!unavailable}>
      <summary>{t("s16.start.advanced")}</summary>
      <div className="bot-options">
    <label htmlFor="bot-picture">{t("s16.bots.picture")}</label>
    <select id="bot-picture" value={picture ?? ""} onChange={event => setPicture(botPictures.find(item => item === event.target.value))}>
      <option value="">{t("s16.bots.initial")}</option>
      {botPictures.map(item => <option key={item} value={item}>{item}</option>)}
    </select>
    <label htmlFor="bot-model">{t("s16.bots.model")}</label>
    <select id="bot-model" value={selection ? selectionKey(selection) : "default"} onChange={event => {
      if (event.target.value === "default") setSelection(null);
      else { const choice = data.selections.find(item => selectionKey(item.selection) === event.target.value); if (choice) setSelection(choice.selection); }
    }}>
      {unavailable && selection && <option value={selectionKey(selection)} disabled>{t("s16.bots.modelUnavailableChoice")}</option>}
      <option value="default">{t(main ? "s16.bots.modelInstallation" : "s16.bots.modelDefault")}</option>
      {choices.map(choice => <option key={selectionKey(choice.selection)} value={selectionKey(choice.selection)}>{choice.label}</option>)}
    </select>
    <p className="limits">{t("s16.models.pinHint")}</p>
    {selection?.route.id === claudeRouteId && <p className="limits">{t("s16.bots.claudeRecipient")}</p>}
    {invalid && unavailable && <p role="alert">{t("s16.bots.modelUnavailable")}</p>}
    {(creating || data.resources.length > 0) && <fieldset><legend>{t("s16.bots.resources")}</legend><p className="limits">{t("s16.bots.resourcesHint")}</p>
      {!data.resources.length && <p>{t("s16.bots.noResources")}</p>}
      {data.resources.map(resource => <label key={resource.id} className="check"><input type="checkbox" checked={!excluded.includes(resource.id)} onChange={event => setExcluded(current => event.target.checked ? current.filter(id => id !== resource.id) : [...current, resource.id])} /> {resource.label}</label>)}
    </fieldset>}
    <label className="check"><input type="checkbox" checked={memory} onChange={event => setMemory(event.target.checked)} /> {t("s16.bots.memory")}</label>
    <label className="check"><input type="checkbox" checked={assignments} onChange={event => setAssignments(event.target.checked)} /> {t("s16.bots.assignments")}</label>
      </div>
    </details>
    <div className="actions"><button type="submit" className="primary" disabled={busy}>{submit}</button></div>
  </form>;
}
