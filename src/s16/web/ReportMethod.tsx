import { useEffect, useRef, useState } from "react";
import { JitClientError, type JitClient } from "../client";
import { copy, type Copy } from "./copy";
import type { SkillRecord } from "../skills/types";
import { Icon } from "./icons";

const uid = () => crypto.randomUUID().replaceAll("-", "");
type Method = "brief" | "trend";
const instruction = (method: Method, t: Copy) => t(method === "brief" ? "s16.report.brief" : "s16.report.trend");

/** The generator takes no user content. Rebuilding the previous choice reproduces the same package pin. */
export function reportPackage(method: Method, name: string) {
  const markdown = ["---", "name: " + name, "description: Summarize a selected report with source references.", "---",
    instruction(method, copy("en")), ""].join("\n");
  return { kind: "folder" as const, label: "Jit report method", files: [{ path: "SKILL.md", base64: btoa(markdown) }] };
}

interface Saved { record: SkillRecord; name: string; method: Method }
interface Review extends Saved { pin: string; hash: string; recipients: string[] }

async function inspect(client: JitClient, id: string, botId: string, candidate: boolean, signal: AbortSignal): Promise<Saved> {
  const detail = await client.skill(id, signal), record = detail.record, pkg = candidate ? detail.candidate : detail.active;
  const scope = record.review?.availability;
  if (!pkg || !/^jit-report-[a-f0-9]{12}$/.test(pkg.name) || pkg.origin.kind !== "upload" || pkg.origin.label !== "Jit report method" ||
      pkg.files.length !== 1 || pkg.files[0]?.path !== "SKILL.md" || pkg.scripts.length || pkg.dependencies.length ||
      !candidate && (record.state !== "active" || record.review?.executable || scope?.kind !== "bots" || scope.botIds.length !== 1 || scope.botIds[0] !== botId))
    throw new Error("unavailable");
  const file = await client.skillFile(id, pkg.pin, "SKILL.md", signal);
  const method = (["brief", "trend"] as const).find(key => reportPackage(key, pkg.name).files[0]!.base64 === file.base64);
  if (!method) throw new Error("unavailable");
  return { record, name: pkg.name, method };
}

/** One personal instruction-only skill. Each change goes through existing import, disclosure and pin review. */
export function ReportMethod({ client, t, botId, onFailure, onUse, schedule, library = false }: {
  client: JitClient; t: Copy; botId: string; onFailure(error: unknown): void;
  onUse(text: string): void; schedule?: (() => void) | undefined; library?: boolean;
}) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(false);
  const [method, setMethod] = useState<Method>("brief");
  const [saved, setSaved] = useState<Saved | null>(null), [review, setReview] = useState<Review | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (pending.current) return;
    const job = pending.current = new AbortController();
    setBusy(true); setError(false);
    try { await action(job.signal); }
    catch (failure) {
      if (job.signal.aborted) return;
      if (failure instanceof JitClientError && [401,403].includes(failure.status ?? 0)) onFailure(failure);
      else setError(true);
    } finally { pending.current = null; setBusy(false); }
  }
  async function preview(id: string, signal: AbortSignal) {
    const info = await inspect(client, id, botId, true, signal);
    const pin = info.record.candidatePin!;
    const sharing = await client.skillRecipients(id, pin, {}, signal);
    setMethod(info.method);
    setReview({ ...info, pin, hash: sharing.hash, recipients: sharing.recipients.map(r => r.id) });
  }
  function toggle() {
    setOpen(!open);
    if (open) return;
    setSaved(null); setReview(null);
    void run(async signal => {
      const list = await client.skills(signal);
      const item = list.items.find(({ record, name }) => {
        const scope = record.review?.availability;
        return record.state !== "revoked" && /^jit-report-[a-f0-9]{12}$/.test(name) &&
          record.importSource?.kind === "folder" && record.importSource.label === "Jit report method" &&
          (!scope || scope.kind === "bots" && scope.botIds.length === 1 && scope.botIds[0] === botId);
      });
      if (!item) return;
      if (item.record.activePin) {
        const active = await inspect(client, item.record.id, botId, false, signal);
        setSaved(active); setMethod(active.method);
      }
      if (item.record.candidatePin) await preview(item.record.id, signal);
    });
  }
  function prepare() {
    void run(async signal => {
      const input = reportPackage(method, saved?.name ?? "jit-report-" + uid().slice(0, 12));
      const base = { contract: "s16-skill-command/v1" as const, requestId: uid(), input };
      const result = await client.skillCommand(saved ? { ...base, kind: "skill.update", skillId: saved.record.id,
        expectedRevision: saved.record.revision } : { ...base, kind: "skill.import" }, signal);
      await preview(result.skillId, signal);
    });
  }
  const current = !!saved && saved.method === method;
  return <div className={library ? "report-method report-library" : "report-method"}>
    <button type="button" className="method-toggle" disabled={busy} aria-expanded={open} onClick={toggle}>
      <Icon name="spark" />{t(library ? "s16.report.library" : "s16.report.open")}</button>
    {open && <section className="method-sheet" aria-busy={busy}>
      {busy && <p role="status">{t("s16.common.loading")}</p>}
      {error ? <p role="alert">{t("s16.report.unavailable")}</p> : !busy && <>
        <div className="method-actions">{(["brief", "trend"] as const).map(key => <button key={key} type="button" disabled={!!review}
          aria-pressed={key === method} onClick={() => setMethod(key)}>{t(key === "brief" ? "s16.report.compact" : "s16.report.compare")}</button>)}</div>
        <p>{instruction(method, t)}</p>
        <small>{t("s16.report.scope")}</small>
        {review ? <>
          <p>{t("s16.report.review")}</p>
          <code>{review.name} · {review.pin.slice(0, 12)} · {review.recipients.join(", ")}</code>
          <details><summary>SKILL.md</summary><pre>{atob(reportPackage(review.method, review.name).files[0]!.base64)}</pre></details>
          <button type="button" className="primary activate-method" onClick={() => void run(async signal => {
            const receipt = await client.skillCommand({ contract: "s16-skill-command/v1", requestId: uid(), kind: "skill.review",
              skillId: review.record.id, expectedRevision: review.record.revision, pin: review.pin, recipientsHash: review.hash,
              availability: { kind: "bots", botIds: [botId] }, executable: false, dependencies: {} }, signal);
            const next = await inspect(client, receipt.skillId, botId, false, signal);
            setSaved(next); setReview(null);
          })}>{t("s16.report.activate")}</button>
        </> : current && saved ? <>
          <p role="status">{t("s16.report.saved")} · {saved.name}</p>
          <div className="method-actions">
            <button type="button" className="primary use-method" onClick={() => void run(async signal => {
              const active = await inspect(client, saved.record.id, botId, false, signal);
              if (active.record.revision !== saved.record.revision || signal.aborted) throw new Error("stale");
              onUse(instruction(active.method, t)); setOpen(false);
            })}>{t("s16.report.apply")}</button>
            {saved.record.revision >= 4 && <button type="button" onClick={() => setMethod(method === "brief" ? "trend" : "brief")}>{t("s16.report.undo")}</button>}
            <button type="button" className="disable-method" onClick={() => void run(async signal => {
              await client.skillCommand({ contract: "s16-skill-command/v1", requestId: uid(), kind: "skill.revoke",
                skillId: saved.record.id, expectedRevision: saved.record.revision }, signal);
              setSaved(null); setOpen(false);
            })}>{t("s16.report.disable")}</button>
          </div>
          <small>{t("s16.report.attach")}</small>
        </> : <button type="button" className="prepare-method primary" onClick={prepare}>{t("s16.report.prepare")}</button>}
        {schedule && !review && <><button type="button" className="schedule-method" onClick={schedule}>{t("s16.report.schedule")}</button><small>{t("s16.report.scheduleHint")}</small></>}
      </>}
    </section>}
  </div>;
}
