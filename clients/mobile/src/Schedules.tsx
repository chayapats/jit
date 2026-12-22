import { useState } from "react";
import { View } from "react-native";
import type {
  ClientRoutineDraft,
  ClientRoutineOptions,
  ClientRoutineProposal,
  ClientRoutineDetail,
} from "../../../src/s16/client";
import type { LibraryProps } from "./Library";
import { Action, Field, Read, uid } from "./Controls";
import { Button, Item, UiText, type Ui } from "./ui";

function dayName(day: number, ui: Ui) {
  return new Intl.DateTimeFormat(ui.locale, { weekday: "short", timeZone: "UTC" }).format(Date.UTC(2026, 10, 8 + day));
}
function repeatLabel(rec: ClientRoutineDraft["schedule"], ui: Ui) {
  const t = ui.t;
  if (!rec) return t("s16.routine.repeat.noneLong");
  switch (rec.kind) {
    case "once":
      return t("s16.routine.describe.once", { date: rec.date, time: rec.time });
    case "daily":
      return t("s16.routine.describe.daily", { time: rec.time });
    case "weekly":
      return rec.days.join() === "1,2,3,4,5"
        ? t("s16.routine.describe.weekdays", { time: rec.time })
        : t("s16.routine.describe.weekly", { days: rec.days.map((d) => dayName(d, ui)).join(", "), time: rec.time });
    case "interval":
      return rec.minutes % 60 === 0
        ? t("s16.routine.describe.hours", { count: rec.minutes / 60 })
        : t("s16.routine.describe.minutes", { count: rec.minutes });
  }
}
function Editor(props: LibraryProps & { options: ClientRoutineOptions; seed: string }) {
  const { options, session, go, ui } = props,
    t = ui.t;
  const [days, setDays] = useState<number[]>([1]);
  const [name, setName] = useState(Array.from(props.seed.trim().replace(/\s+/g, " ")).slice(0, 40).join("")),
    [instruction, setInstruction] = useState(props.seed);
  const [repeat, choose] = useState<"daily" | "weekdays" | "weekly" | "once" | "interval" | "none">("daily");
  const [time, setTime] = useState("09:00"),
    [zone, setZone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"),
    [date, setDate] = useState(new Date(Date.now() + 86400000).toISOString().slice(0, 10));
  const [runs, limit] = useState(String(Math.min(30, options.limits.maxRuns))),
    [end, until] = useState(new Date(Date.now() + Math.min(90, options.limits.maxDays) * 86400000).toISOString().slice(0, 10));
  const [quiet, toggle] = useState(true),
    [skip, misfire] = useState(false),
    [scope, select] = useState(options.defaults);
  const [preview, show] = useState<ClientRoutineProposal>();
  const [minutes, interval] = useState("60");
  if (!scope || !options.available) return <UiText ui={ui}>{options.code || t("s16.common.error")}</UiText>;
  const prepare = async () => {
    const schedule: ClientRoutineDraft["schedule"] =
      repeat === "none"
        ? null
        : repeat === "once"
          ? { kind: "once", time, date }
          : repeat === "weekly"
            ? { kind: "weekly", time, days }
            : repeat === "weekdays"
              ? { kind: "weekly", time, days: [1, 2, 3, 4, 5] }
              : repeat === "daily"
                ? { kind: "daily", time }
                : { kind: "interval", minutes: Number(minutes) };
    const draft: ClientRoutineDraft = {
      contract: "s16-routine-draft/v1",
      conversationId: session.projection.conversationId!,
      instruction,
      name,
      timezone: zone,
      schedule,
      quiet,
      scope,
      misfire: skip ? "skip" : "coalesce",
      limits: {
        maxRuns: Number(runs),
        endsAt: Math.min(new Date(end + "T23:59:00").getTime(), options.policyExpiresAt ?? Number.MAX_SAFE_INTEGER),
      },
    };
    show(await session.perform((c, s) => c.proposeRoutine(draft, s)));
  };
  if (preview)
    return (
      <View style={ui.styles.card}>
        <UiText ui={ui} style={ui.styles.message}>
          {t("s16.routine.sheet.reviewTitle")} · {preview.draft.name}
        </UiText>
        <UiText ui={ui}>{preview.draft.instruction}</UiText>
        <UiText ui={ui}>
          {preview.draft.timezone} · {repeatLabel(preview.draft.schedule, ui)}
        </UiText>
        <UiText ui={ui}>
          {t("s16.routine.scopeLine", {
            purpose: preview.effective.purpose.label,
            resources: preview.effective.resources.map((r) => r.label).join(", "),
            access: preview.effective.access,
          })}
        </UiText>
        <UiText ui={ui}>
          {t("s16.routine.limitsLine", {
            runs: preview.draft.limits.maxRuns,
            date: new Date(preview.draft.limits.endsAt).toLocaleString(ui.locale),
          })}
        </UiText>
        <UiText ui={ui}>{t(`s16.routine.misfire.${preview.draft.misfire}`)}</UiText>
        <UiText ui={ui}>{preview.next.map((r) => r.local).join("\n")}</UiText>
        <UiText ui={ui} style={ui.styles.message}>
          {t(preview.automaticSchedule ? "s16.routine.automatic" : "s16.routine.sheet.reviewLead")}
        </UiText>
        <Action
          {...props}
          secondary={false}
          label={t(preview.automaticSchedule ? "s16.routine.enableSchedule" : "s16.routine.sheet.save")}
          act={async () => {
            const result = await session.perform((c, s) =>
              c.routineCommand(
                { kind: "routine.confirm", requestId: uid(), draft: preview.draft, proposalHash: preview.proposalHash },
                s,
              ),
            );
            go("routines", result.routine?.id);
          }}
        />
        <Button ui={ui} secondary label={t("s16.routine.sheet.edit")} onPress={() => show(undefined)} />
      </View>
    );
  return (
    <View style={ui.styles.card}>
      <Field ui={ui} label={t("s16.routine.field.name")} value={name} set={setName} />
      <Field ui={ui} multi label={t("s16.routine.field.instruction")} value={instruction} set={setInstruction} />
      {(["daily", "weekdays", "weekly", "once", "interval", "none"] as const).map((k) => (
        <Item key={k} ui={ui} label={t(`s16.routine.repeat.${k}`)} selected={repeat === k} onPress={() => choose(k)} />
      ))}
      {repeat === "weekly" && (
        <>
          <UiText ui={ui}>{t("s16.routine.field.days")}</UiText>
          <View style={ui.styles.actions}>
            {[1, 2, 3, 4, 5, 6, 0].map((d) => (
              <Button
                key={d}
                ui={ui}
                compact
                secondary={!days.includes(d)}
                label={dayName(d, ui)}
                onPress={() =>
                  setDays((prev) => (prev.includes(d) ? prev.filter((n) => n !== d) : [...prev, d].sort((a, b) => a - b)))
                }
              />
            ))}
          </View>
        </>
      )}
      {repeat === "once" && <Field ui={ui} label={t("s16.routine.field.date")} value={date} set={setDate} />}
      {repeat === "interval" ? (
        <Field ui={ui} label={t("s16.routine.field.minutes")} value={minutes} set={interval} />
      ) : (
        repeat !== "none" && <Field ui={ui} label={t("s16.routine.field.time")} value={time} set={setTime} />
      )}
      <Field ui={ui} label={t("s16.routine.field.timezone")} value={zone} set={setZone} />
      <Field ui={ui} label={t("s16.routine.field.maxRuns")} value={runs} set={limit} />
      <Field ui={ui} label={t("s16.routine.field.endDate")} value={end} set={until} />
      <Item ui={ui} label={t("s16.routine.field.quiet")} selected={quiet} onPress={() => toggle(!quiet)} />
      <Button
        ui={ui}
        secondary
        label={t(skip ? "s16.routine.misfire.skip" : "s16.routine.misfire.coalesce")}
        onPress={() => misfire(!skip)}
      />
      <UiText ui={ui}>{t("s16.routine.field.purpose")}</UiText>
      {options.purposes.map((p) => (
        <Item
          key={p.id}
          ui={ui}
          label={p.label}
          selected={p.id === scope.purposeId}
          onPress={() => select({ ...scope, purposeId: p.id })}
        />
      ))}
      <UiText ui={ui}>{t("s16.routine.field.resources")}</UiText>
      {options.resources.map((r) => (
        <Item
          key={r.id}
          ui={ui}
          label={r.label}
          selected={scope.resourceIds.includes(r.id)}
          onPress={() =>
            select({
              ...scope,
              resourceIds: scope.resourceIds.includes(r.id)
                ? scope.resourceIds.filter((id) => id !== r.id)
                : [...scope.resourceIds, r.id],
            })
          }
        />
      ))}
      {(["read", "reversible_write", "effect"] as const).map((access) => (
        <Item
          key={access}
          ui={ui}
          label={t(
            access === "read"
              ? "s16.routine.access.read"
              : access === "effect"
                ? "s16.routine.access.effect"
                : "s16.routine.access.write",
          )}
          selected={access === scope.access}
          onPress={() => select({ ...scope, access })}
        />
      ))}
      <Action
        {...props}
        secondary={false}
        label={t("s16.routine.sheet.review")}
        disabled={!name.trim() || !instruction.trim() || (repeat === "weekly" && !days.length) || !scope.resourceIds.length}
        act={prepare}
      />
    </View>
  );
}
function Detail(props: LibraryProps & { detail: ClientRoutineDetail }) {
  const { detail, session, go, ui } = props,
    t = ui.t,
    { routine: r, display } = detail.summary;
  const [stop, confirm] = useState(false),
    [names, set] = useState(""),
    [kind, choose] = useState<"signed" | "github" | "artifact">("signed"),
    [before, page] = useState<string | null>(null),
    [secret, show] = useState("");
  const run = async (kind: string, extra: Record<string, unknown> = {}) => {
    const receipt = await session.perform((c, s) =>
      c.routineCommand({ kind: "routine." + kind, routineId: r.id, expectedRevision: r.revision, requestId: uid(), ...extra }, s),
    );
    if (receipt.secret && receipt.source?.path)
      show((receipt.source.deliveryUrl ?? session.transport.origin + receipt.source.path) + "\n" + receipt.secret);
    else await session.restore();
  };
  return (
    <>
      <View style={ui.styles.card}>
        <UiText ui={ui} style={ui.styles.message}>
          {r.draft.name} · {t(`s16.routine.state.${display}`)}
        </UiText>
        <UiText ui={ui}>{r.draft.instruction}</UiText>
        <UiText ui={ui}>
          {repeatLabel(r.draft.schedule, ui)} · {r.draft.timezone} ·{" "}
          {t("s16.routine.runsLeft", { count: detail.summary.remainingRuns })}
        </UiText>
        {r.automaticSchedule && <UiText ui={ui}>{t("s16.routine.automatic")}</UiText>}
        <UiText ui={ui}>{detail.next.map((n) => n.local).join("\n")}</UiText>
        <Button ui={ui} secondary label={t("s16.bots.openChild")} onPress={() => go("chats", r.draft.conversationId)} />
        {r.state === "active" && (
          <Action
            {...props}
            label={t("s16.routine.runNow")}
            disabled={!detail.summary.remainingRuns || detail.occurrences.some((o) => o.state === "pending")}
            act={() => run("run_now")}
          />
        )}
        {(r.state === "active" || r.state === "paused") && (
          <>
            <Action
              {...props}
              label={t(r.state === "active" ? "s16.routine.pause" : "s16.routine.resume")}
              act={() => run(r.state === "active" ? "pause" : "resume")}
            />
            {stop ? (
              <>
                <UiText ui={ui}>{t("s16.routine.stopImpact")}</UiText>
                <Action {...props} label={t("s16.routine.stopConfirm")} act={() => run("stop")} />
              </>
            ) : (
              <Button ui={ui} secondary label={t("s16.routine.stopTitle")} onPress={() => confirm(true)} />
            )}
          </>
        )}
      </View>
      {detail.occurrences.map((o) => (
        <View style={ui.styles.card} key={o.id}>
          <UiText ui={ui}>
            {t(`s16.routine.run.${o.state}`)} · {new Date(o.dueAt).toLocaleString(ui.locale)}
          </UiText>
          {o.state === "pending" && o.code === "owner_start_required" && (
            <Action
              {...props}
              label={t("s16.routine.start")}
              act={() => run("start", { occurrenceId: o.id, coalesced: o.coalesced })}
            />
          )}
          {(o.state === "unknown" || o.state === "needs_you") && !o.acknowledged && (
            <Action {...props} label={t("s16.routine.acknowledge")} act={() => run("acknowledge", { occurrenceId: o.id })} />
          )}
        </View>
      ))}
      <UiText ui={ui} style={ui.styles.message}>
        {t("s16.routine.source.title")}
      </UiText>
      {detail.sources.map((s) => (
        <View style={ui.styles.card} key={s.id}>
          <UiText ui={ui}>
            {s.kind} · {s.repository ?? s.events.join(", ")} · {s.state}
          </UiText>
          {s.state === "active" && (
            <Action {...props} label={t("s16.routine.source.revoke")} act={() => run("source.revoke", { sourceId: s.id })} />
          )}
        </View>
      ))}
      {secret ? (
        <>
          <UiText ui={ui}>{t("s16.routine.source.copyOnce")}</UiText>
          <UiText ui={ui} selectable>
            {secret}
          </UiText>
          <Action {...props} label={t("s16.common.close")} act={() => session.restore()} />
        </>
      ) : (
        r.state === "active" && (
          <>
            {(["signed", "github", "artifact"] as const).map((k) => (
              <Item
                ui={ui}
                key={k}
                label={t(`s16.routine.source.${k}`)}
                selected={k === kind}
                onPress={() => {
                  choose(k);
                  set("");
                  page(null);
                }}
              />
            ))}
            {kind === "artifact" ? (
              <Read
                {...props}
                // The service accepts only artifacts of this schedule's own conversation.
                identity={`artifacts ${r.draft.conversationId} ${before}`}
                load={(c, s) => c.artifacts({ q: "", type: "all", before, conversation: r.draft.conversationId }, s)}
              >
                {(data) => (
                  <>
                    {data.items.map((item) => (
                      <Item
                        ui={ui}
                        key={item.artifact.id}
                        label={item.artifact.name}
                        selected={names === item.artifact.id}
                        onPress={() => set(item.artifact.id)}
                      />
                    ))}
                    {before && (
                      <Button
                        ui={ui}
                        secondary
                        compact
                        label={t("s16.search.previous")}
                        onPress={() => {
                          set("");
                          page(null);
                        }}
                      />
                    )}
                    {data.next && (
                      <Button
                        ui={ui}
                        compact
                        label={t("s16.search.next")}
                        onPress={() => {
                          set("");
                          page(data.next);
                        }}
                      />
                    )}
                  </>
                )}
              </Read>
            ) : (
              <Field
                ui={ui}
                label={t(kind === "github" ? "s16.routine.source.repository" : "s16.routine.source.names")}
                value={names}
                set={set}
              />
            )}
            {kind === "github" && (
              <UiText ui={ui}>
                {t("s16.routine.source.ci")} · {t("s16.routine.source.reviewEvent")}
              </UiText>
            )}
            <UiText ui={ui}>{t(detail.automaticReactions ? "s16.routine.source.autoLead" : "s16.routine.source.lead")}</UiText>
            <Action
              {...props}
              disabled={!names.trim() || (kind !== "artifact" && r.draft.scope.access !== "read")}
              label={t(detail.automaticReactions ? "s16.routine.source.enable" : "s16.routine.source.add")}
              act={() =>
                run("source.create", {
                  source:
                    kind === "github"
                      ? { kind, repository: names, events: ["ci_completed", "review_submitted"] }
                      : kind === "artifact"
                        ? { kind, artifactId: names }
                        : { kind, events: names.split(",").map((v) => v.trim()) },
                })
              }
            />
          </>
        )
      )}
    </>
  );
}
/** A schedule can be saved only from a server-computed review of the exact draft. */
export function Schedules(props: LibraryProps) {
  const { id, ui, session, go } = props,
    t = ui.t;
  const seed = session.projection.snapshot?.conversation.rows.find((row) => row.requestId === id);
  const [editing, edit] = useState(id === "daily" || !!seed);
  if (editing)
    return (
      <Read {...props} identity="options" load={(c, s) => c.routineOptions(s)}>
        {(options) => (
          <Editor {...props} options={options} seed={id === "daily" ? t("s16.report.daily") : (seed?.ownerMessage ?? "")} />
        )}
      </Read>
    );
  if (id)
    return (
      <Read {...props} identity={id} load={(c, s) => c.routine(id, s)}>
        {(detail) => <Detail {...props} detail={detail} />}
      </Read>
    );
  return (
    <>
      <Button ui={ui} label={t("s16.routine.new")} onPress={() => edit(true)} />
      <Read {...props} identity="list" load={(c, s) => c.routines(s)}>
        {(data) => (
          <>
            {!data.routines.length && <UiText ui={ui}>{t("s16.routine.emptyHint")}</UiText>}
            {data.routines.map(({ routine, display }) => (
              <Item
                key={routine.id}
                ui={ui}
                name="calendar"
                label={routine.draft.name + " · " + t(`s16.routine.state.${display}`)}
                onPress={() => go("routines", routine.id)}
              />
            ))}
          </>
        )}
      </Read>
    </>
  );
}
