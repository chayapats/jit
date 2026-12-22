import { useEffect, useState } from "react";
import type { BotGroup, GroupChange, GroupPreview } from "../bots/groups";
import type { JitClient } from "../client";
import type { ClientBot } from "../client/contracts";
import { claudeRouteId } from "../client/chat-models";
import type { Copy } from "./copy";

/** The owner reviews membership and each earlier message before confirming one group change. */
export function Groups({ client, t, bots, open, changed, onFailure }: {
  client: JitClient; t: Copy; bots: ClientBot[]; open(id: string): void; changed(): void; onFailure(error: unknown): boolean;
}) {
  const [groups, setGroups] = useState<BotGroup[]>([]);
  const [draft, setDraft] = useState<GroupChange>();
  const [preview, setPreview] = useState<GroupPreview & { requestId: string }>();
  const [entries, setEntries] = useState<GroupPreview["material"]>([]);
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const eligible = bots.filter(bot => bot.state === "active");
  const label = (id: string) => eligible.find(bot => bot.id === id)?.name || (eligible.some(bot => bot.main && bot.id === id) ? t("s16.bots.mainName") : id);
  const onClaude = draft?.members.filter(id => eligible.some(bot => bot.id === id && bot.selection?.route.id === claudeRouteId)) ?? [];
  function failure(error: unknown) {
    if (onFailure(error)) {
      setGroups([]); setEntries([]); change();
    } else setFailed(true);
  }
  useEffect(() => {
    const abort = new AbortController();
    void client.groups(abort.signal).then(setGroups, error => { if (!abort.signal.aborted) failure(error); });
    return () => abort.abort();
  }, [client]);
  function change(next?: GroupChange) { setDraft(next); setPreview(undefined); setFailed(false); }
  async function edit(group?: BotGroup) {
    setBusy(true); setFailed(false);
    try {
      const ids = group ? group.intervals.filter(i => i.left === null && eligible.some(b => b.id === i.botId)).map(i => i.botId) : [];
      const lead = group && ids.includes(group.lead) ? group.lead : ids[0] ?? eligible[0]!.id;
      setEntries(group ? await client.groupHistory(group.id) : []);
      change({ id: group?.id ?? null, revision: group?.revision ?? 0, name: group?.name ?? "", lead,
        members: ids.length ? ids : [lead], archived: false, share: null });
    } catch (error) { failure(error); } finally { setBusy(false); }
  }
  async function review() {
    if (!draft) return;
    setBusy(true); setFailed(false);
    try {
      if (!preview) return setPreview({ ...await client.previewGroup(draft), requestId: crypto.randomUUID() });
      const { requestId, ...reviewed } = preview;
      const saved = await client.confirmGroup(reviewed, requestId);
      setGroups(current => [saved, ...current.filter(item => item.id !== saved.id)]);
      change(); changed();
    } catch (error) { failure(error); } finally { setBusy(false); }
  }
  return <section aria-labelledby="groups-title">
    <h2 id="groups-title">{t("s16.groups.title")}</h2>
    {groups.filter(item => !item.archived).map(item => <div key={item.id} className="actions">
      <button type="button" onClick={() => open(item.id)}>{item.name}</button>
      <span>{t("s16.groups.lead")} · {label(item.lead)}</span>
      <button type="button" disabled={busy} onClick={() => void edit(item)}>{t("s16.bots.edit")}</button>
    </div>)}
    {!draft && !!eligible.length && <button type="button" disabled={busy} onClick={() => void edit()}>{t("s16.groups.new")}</button>}
    {failed && <p role="alert">{t("s16.groups.failed")}</p>}
    {draft && <fieldset className="bot-form" disabled={busy}>
      <legend>{t("s16.groups.title")}</legend>
      <label>{t("s16.bots.name")}<input maxLength={50} value={draft.name} onChange={e => change({ ...draft, name: e.target.value })} /></label>
      <label>{t("s16.groups.lead")}<select value={draft.lead} onChange={e => change({ ...draft, lead: e.target.value, members: [...new Set([...draft.members, e.target.value])] })}>
        {eligible.map(bot => <option key={bot.id} value={bot.id}>{label(bot.id)}</option>)}
      </select></label>
      <p>{t("s16.groups.scope")}</p>
      {eligible.map(bot => <label className="check" key={bot.id}><input type="checkbox" disabled={draft.lead === bot.id} checked={draft.members.includes(bot.id)}
        onChange={e => change({ ...draft, share: null, members: e.target.checked ? [...draft.members, bot.id] : draft.members.filter(id => id !== bot.id) })} />{label(bot.id)} · @{bot.id}</label>)}
      {!!onClaude.length && !draft.archived && <p>{t("s16.groups.claude", { names: onClaude.map(label).join(", ") })}</p>}
      {!!entries.length && !draft.archived && <details><summary>{t("s16.groups.share")}</summary>
        <select aria-label={t("s16.groups.recipient")} value={draft.share?.botId ?? ""} onChange={e => change({ ...draft, share: e.target.value ? { botId: e.target.value, requestIds: [] } : null })}>
          <option value="">{t("s16.groups.recipient")}</option>
          {draft.members.map(id => <option key={id} value={id}>{label(id)}</option>)}
        </select>
        {draft.share && entries.map(row => <label className="check" key={row.id}><input type="checkbox" checked={draft.share!.requestIds.includes(row.id)} onChange={e => {
          const share = draft.share!;
          change({ ...draft, share: { ...share, requestIds: e.target.checked ? [...share.requestIds, row.id] : share.requestIds.filter(id => id !== row.id) } });
        }} />{row.text}</label>)}
      </details>}
      {draft.id && <label className="check"><input type="checkbox" checked={draft.archived} onChange={e => change({ ...draft, archived: e.target.checked, share: null })} />{t("s16.groups.archive")}</label>}
      {preview && <div className="action-card" role="status">
        <strong>{draft.name} · {draft.archived ? t("s16.groups.archive") : label(draft.lead)}</strong>
        <p>{draft.members.map(label).join(", ")}</p>
        {draft.id && <p>{t("s16.groups.impact")}</p>}
        {draft.share && <strong>{t("s16.groups.recipient")} · {label(draft.share.botId)}</strong>}
        {preview.material.map(row => <blockquote key={row.id}>{row.text}{row.files.map(file => <p key={file.id}>{file.name} · {file.sha256}</p>)}<p>{row.answer}</p></blockquote>)}
      </div>}
      <div className="actions"><button type="button" className="primary" disabled={!draft.name.trim()} onClick={() => void review()}>{t(preview ? "s16.groups.confirm" : "s16.bots.review")}</button>
        <button type="button" onClick={() => change()}>{t("s16.common.cancel")}</button></div>
    </fieldset>}
  </section>;
}
