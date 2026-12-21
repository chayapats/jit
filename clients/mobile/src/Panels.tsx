import { useEffect, useState } from "react";
import { Linking, View } from "react-native";
import type { CodexAccountCommand, CodexAccountView } from "../../../src/s16/client/codex-account";
import { mobileIntent } from "../../../src/s16/mobile/drafts";
import {
  changedAudience,
  findMethod,
  inspect,
  instruction,
  reportPackage,
  submit,
  type Method,
  type Saved,
  type Review,
} from "../../../src/s16/client/report";
import { Action, Read, uid } from "./Controls";
import { Button, Item, UiText } from "./ui";
import { Library, type LibraryProps } from "./Library";
import type { PanelProps } from "./Shell";
import { Bots, Connections, Skills } from "./Tools";
import { Protected } from "./Protected";
import { OwnerExport } from "./Export";
import { Schedules } from "./Schedules";

function Account(props: PanelProps & { initial: CodexAccountView }) {
  const { session, ui, go } = props,
    t = ui.t,
    [view, show] = useState(props.initial),
    [checked, check] = useState(false);
  const run = async (action: CodexAccountCommand) => {
    check(false);
    const next = await session.perform((c, s) => c.codexAccount({ action, revision: view.revision }, s));
    show(next);
    await session.poll();
    if (next.state === "connected" && (action === "enableWorkspace" || action === "confirmReloadOff")) go("chats");
  };
  return (
    <View style={ui.styles.card}>
      <UiText ui={ui} style={ui.styles.message}>
        {view.email ?? t("s16.codex.title")}
      </UiText>
      <UiText ui={ui}>{t(`s16.codex.${view.state}`)}</UiText>
      {view.state === "signedOut" ? (
        <Action {...props} secondary={false} label={t("s16.codex.start")} act={() => run("start")} />
      ) : (
        <>
          {view.state === "review" && (
            <>
              <UiText ui={ui}>{t(view.workspace ? "s16.assistant.scope" : "s16.codex.trialScope")}</UiText>
              <UiText ui={ui}>{t(view.workspace ? "s16.assistant.limits" : "s16.codex.trialLimits")}</UiText>
              {view.trialUntil && (
                <UiText ui={ui}>
                  {t("s16.codex.trialUntil", { time: new Date(view.trialUntil).toLocaleString(ui.locale) })}
                </UiText>
              )}
              <Button
                ui={ui}
                secondary={!checked}
                label={(checked ? "✓ " : "○ ") + t(view.workspace ? "s16.assistant.confirm" : "s16.codex.trialConfirm")}
                onPress={() => check(!checked)}
              />
              <Action
                {...props}
                disabled={!checked}
                label={t(view.workspace ? "s16.assistant.enable" : "s16.codex.trialStart")}
                act={() => run(view.workspace ? "enableWorkspace" : "confirmReloadOff")}
              />
            </>
          )}
          {view.state === "connected" && view.workspace === false && (
            <Action {...props} label={t("s16.assistant.enable")} act={() => run("reviewWorkspace")} />
          )}
          {view.code && (
            <>
              <UiText ui={ui} selectable style={ui.styles.title}>
                {view.code}
              </UiText>
              <Button
                ui={ui}
                label={t("s16.codex.device")}
                onPress={() => void Linking.openURL("https://auth.openai.com/codex/device").catch(props.onFailure)}
              />
            </>
          )}
          <Action {...props} label={t("s16.codex.refresh")} act={() => run("refresh")} />
          <Action
            {...props}
            label={t(view.state === "pending" ? "s16.common.cancel" : "s16.codex.logout")}
            act={() => run(view.state === "pending" ? "cancel" : "logout")}
          />
        </>
      )}
      <Button ui={ui} secondary label={t("s16.codex.chat")} onPress={() => go("chats")} />
    </View>
  );
}
function Reports(props: LibraryProps) {
  const { session, ui, go, drafts } = props,
    t = ui.t;
  const bot = session.projection.bootstrap!.bots?.find((b) => b.main)?.id;
  const [saved, save] = useState<Saved>(),
    [review, reviewing] = useState<Review>(),
    [method, select] = useState<Method>("brief"),
    [loading, wait] = useState(true);
  const preview = async (id: string) =>
    session.perform(async (c, s) => {
      const candidate = await inspect(c, id, bot!, true, s),
        pin = candidate.record.candidatePin!;
      const sharing = await c.skillRecipients(id, pin, {}, s);
      return { ...candidate, pin, hash: sharing.hash, recipients: sharing.recipients.map((r) => r.id) };
    });
  useEffect(() => {
    if (!bot) return;
    void session
      .perform(async (c, s) => {
        const item = await findMethod(c, bot, s);
        if (!item) return;
        if (item.record.activePin) {
          const active = await inspect(c, item.record.id, bot, false, s);
          save(active);
          select(active.method);
          if (!item.record.candidatePin) reviewing((await changedAudience(c, active, s)) ?? undefined);
        }
        if (item.record.candidatePin) {
          const candidate = await preview(item.record.id);
          reviewing(candidate);
          select(candidate.method);
        }
      })
      .then(() => wait(false), props.onFailure);
  }, [session, bot]);
  if (!bot || loading) return <UiText ui={ui}>{t(bot ? "s16.common.loading" : "s16.report.unavailable")}</UiText>;
  return (
    <View style={ui.styles.card}>
      {!review &&
        (["brief", "trend"] as const).map((key) => (
          <Item
            key={key}
            ui={ui}
            label={t(key === "brief" ? "s16.report.compact" : "s16.report.compare")}
            selected={key === method}
            onPress={() => select(key)}
          />
        ))}
      <UiText ui={ui}>{instruction(method, t)}</UiText>
      <UiText ui={ui} style={ui.styles.muted}>
        {t("s16.report.scope")}
      </UiText>
      {review ? (
        <>
          <UiText ui={ui}>
            {t("s16.report.review")} · {review.recipients.join(", ")}
          </UiText>
          <UiText ui={ui} selectable style={ui.styles.payload}>
            {review.name} · {review.pin}
          </UiText>
          <Action
            {...props}
            label={t("s16.report.activate")}
            secondary={false}
            act={async () => {
              await session.perform((c, s) =>
                submit(
                  c,
                  {
                    contract: "s16-skill-command/v1",
                    kind: "skill.review",
                    requestId: uid(),
                    skillId: review.record.id,
                    expectedRevision: review.record.revision,
                    pin: review.pin,
                    recipientsHash: review.hash,
                    availability: { kind: "bots", botIds: [bot] },
                    dependencies: {},
                    executable: false,
                  },
                  s,
                ),
              );
              await session.restore();
            }}
          />
        </>
      ) : saved?.method === method ? (
        <>
          <UiText ui={ui}>{t("s16.report.saved")}</UiText>
          <Action
            {...props}
            label={t("s16.report.apply")}
            act={async () => {
              const intent = mobileIntent(session);
              const changed = await session.perform((c, s) => changedAudience(c, saved, s));
              if (changed) {
                reviewing(changed);
                return;
              }
              await props.commands.requireFreeDraft(intent.conversationId);
              drafts.change(intent, (d) => ({ ...d, text: [d.text, instruction(method, t)].filter(Boolean).join("\n") }));
              go("chats");
            }}
          />
          <Action
            {...props}
            label={t("s16.report.disable")}
            act={async () => {
              await session.perform((c, s) =>
                submit(
                  c,
                  {
                    contract: "s16-skill-command/v1",
                    requestId: uid(),
                    kind: "skill.revoke",
                    skillId: saved.record.id,
                    expectedRevision: saved.record.revision,
                  },
                  s,
                ),
              );
              await session.restore();
            }}
          />
        </>
      ) : (
        <Action
          {...props}
          label={t("s16.report.prepare")}
          act={async () => {
            const base = {
              contract: "s16-skill-command/v1" as const,
              requestId: uid(),
              input: reportPackage(method, saved?.name ?? "jit-report-" + uid().slice(0, 12)),
            };
            const result = await session.perform((c, s) =>
              submit(
                c,
                saved
                  ? { ...base, kind: "skill.update", skillId: saved.record.id, expectedRevision: saved.record.revision }
                  : { ...base, kind: "skill.import" },
                s,
              ),
            );
            const candidate = await preview(result.skillId);
            select(candidate.method);
            reviewing(candidate);
          }}
        />
      )}
      {session.projection.bootstrap!.capabilities.routines?.available && (
        <Button ui={ui} secondary label={t("s16.report.schedule")} onPress={() => go("routines", "daily")} />
      )}
    </View>
  );
}
/** Feature routes share one authenticated session, language and owning conversation. */
export function Panels(props: LibraryProps) {
  switch (props.page) {
    case "account":
      return (
        <Read {...props} identity="account" load={(c, s) => c.codexAccount(undefined, s)}>
          {(initial) => <Account {...props} initial={initial} />}
        </Read>
      );
    case "protected":
      return props.session.projection.bootstrap?.capabilities.protectedBrowser?.available ? (
        <Protected {...props} />
      ) : (
        <UiText ui={props.ui}>{props.ui.t("s16.protected.unsupported")}</UiText>
      );
    case "export":
      return <OwnerExport {...props} />;
    case "reports":
      return <Reports {...props} />;
    case "bots":
      return <Bots {...props} />;
    case "connections":
      return <Connections {...props} />;
    case "skills":
      return <Skills {...props} />;
    case "routines":
      return <Schedules {...props} />;
    default:
      return <Library {...props} />;
  }
}
