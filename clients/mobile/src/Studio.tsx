import { useEffect, useRef, useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { Frame, encode } from "./Frame";
import type { ComputerCommand, ComputersView } from "../../../src/s16/computers/service";
import type { ScreenCommand, ScreenView } from "../../../src/s16/computers/screen";
import type { VmScreenInput } from "../../../src/s15/vm/screen";
import { desktopCandidates } from "../../../src/s16/client/desktop-candidates";
import { computerTitle, canWatch } from "../../../src/s16/client/computer-labels";
import { mobileStatus } from "../../../src/s16/mobile/status";
import type { PanelProps } from "./Shell";
import { Action, Read, uid, WorkControl } from "./Controls";
import { Button, UiText } from "./ui";

/** A fresh screen read never acquires control. Renew only the lease acquired in this mounted view. */
function Screen({ ui, session, vmId }: PanelProps & { vmId: string }) {
  const [view, setView] = useState<ScreenView>(),
    [lease, hold] = useState<string | null>(null),
    [error, fail] = useState(false),
    [busy, block] = useState(false);
  const [frame, publish] = useState<{ generation: number; png: string }>(),
    [text, edit] = useState(""),
    [mode, setMode] = useState<"click" | "double" | "right" | "up" | "down">("click");
  const current = useRef<ScreenView | undefined>(undefined),
    lock = useRef(false),
    epoch = useRef(0),
    t = ui.t;
  const accept = (next: ScreenView) => {
    if (next.generation < (current.current?.generation ?? 0)) return;
    if (next.generation !== current.current?.generation || next.takeoverId !== current.current?.takeoverId) {
      publish(undefined);
      edit("");
      setMode("click");
    }
    current.current = next;
    setView(next);
  };
  const held = !!lease && lease === view?.takeoverId,
    driving = held && view?.state === "owner" && view.available;
  useEffect(() => {
    let live = true,
      timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const turn = epoch.current;
      try {
        const next = await session.perform((c, s) => c.screen(vmId, s));
        if (!live || turn !== epoch.current) return;
        accept(next);
        if (next.available) {
          const png = await session.perform((c, s) => c.screenBytes(vmId, next.generation, s));
          if (live && turn === epoch.current) publish({ generation: next.generation, png: encode(png) });
        } else publish(undefined);
      } catch {
        if (live && turn === epoch.current) {
          publish(undefined);
          fail(true);
        }
      } finally {
        if (live) timer = setTimeout(refresh, driving ? 600 : 1500);
      }
    }
    void refresh();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [session, vmId, driving]);
  const visible = view?.available && frame?.generation === view.generation && !!frame;
  async function send(kind: ScreenCommand["kind"], input?: VmScreenInput) {
    if (
      !view ||
      lock.current ||
      current.current?.generation !== view.generation ||
      current.current.takeoverId !== view.takeoverId
    )
      return;
    if ((kind === "input" && (!driving || !visible || !input)) || (kind === "renew" && !held)) return;
    const base = { contract: "s16-screen-command/v1" as const, requestId: uid(), vmId, generation: view.generation };
    const command: ScreenCommand =
      kind === "takeover"
        ? { ...base, kind }
        : kind === "hand_back"
          ? { ...base, kind, takeoverId: view.takeoverId }
          : kind === "input"
            ? { ...base, kind, takeoverId: lease!, input: input! }
            : { ...base, kind, takeoverId: view.takeoverId! };
    lock.current = true;
    block(true);
    epoch.current++;
    fail(false);
    try {
      const result = await session.perform((c, s) => c.screenCommand(command, s));
      if ((kind === "takeover" || kind === "transfer") && result.acquired) hold(result.view.takeoverId);
      if (kind === "hand_back") hold(null);
      accept(result.view);
    } catch {
      hold(null);
      publish(undefined);
      edit("");
      fail(true);
    } finally {
      epoch.current++;
      lock.current = false;
      block(false);
    }
  }
  useEffect(() => {
    if (!held || !view || !["owner", "settling"].includes(view.state)) return;
    const timer = setInterval(() => void send("renew"), 10000);
    return () => clearInterval(timer);
  }, [held, view?.generation, view?.state, lease]);
  if (!view) return <UiText ui={ui}>{t(error ? "s16.assistant.unconnected" : "s16.common.loading")}</UiText>;
  const observer = view.takeoverId && !held;
  return (
    <>
      <UiText ui={ui} accessibilityLiveRegion="polite" style={ui.styles.message}>
        {t(observer ? "s16.workspace.watching" : `s16.screen.state.${view.state}`)}
      </UiText>
      {error && <UiText ui={ui}>{t("s16.assistant.unknown")}</UiText>}
      {view.state === "settling" && <UiText ui={ui}>{t("s16.screen.settling")}</UiText>}
      {observer && <UiText ui={ui}>{t("s16.workspace.watchOnly")}</UiText>}
      {view.available && ["agent", "yield", "fenced"].includes(view.state) && (
        <Button
          ui={ui}
          disabled={busy}
          label={t(view.state === "fenced" ? "s16.screen.takeBack" : "s16.screen.takeOver")}
          onPress={() => void send("takeover")}
        />
      )}
      {!!observer && view.available && (
        <Button ui={ui} disabled={busy} label={t("s16.workspace.useHere")} onPress={() => void send("transfer")} />
      )}
      {(held || view.state === "fenced") && (
        <Button
          ui={ui}
          disabled={busy || view.agentBusy}
          label={t("s16.screen.handBack")}
          onPress={() => void send("hand_back")}
        />
      )}
      {driving && (
        <UiText ui={ui} style={ui.styles.muted}>
          {t("s16.screen.driving")}
        </UiText>
      )}
      {driving && visible && (
        <View style={ui.styles.actions}>
          {(["click", "double", "right", "up", "down"] as const).map((item) => (
            <Button
              ui={ui}
              key={item}
              label={t(`s16.mobile.pointer.${item}`)}
              compact
              secondary={mode !== item}
              disabled={busy}
              onPress={() => setMode(item)}
            />
          ))}
        </View>
      )}
      {visible && Frame && view.width > 0 && view.height > 0 ? (
        <Pressable
          key={view.generation}
          accessibilityRole="image"
          accessibilityLabel={t("s16.screen.alt", { computer: vmId })}
          disabled={!driving || busy}
          style={{ width: "100%", aspectRatio: view.width / view.height }}
          onPress={(event) => {
            if (typeof event.currentTarget === "number") return;
            const rect = event.currentTarget.getBoundingClientRect();
            const x = Math.floor((event.nativeEvent.locationX * view.width) / rect.width),
              y = Math.floor((event.nativeEvent.locationY * view.height) / rect.height);
            if (x >= 0 && x < view.width && y >= 0 && y < view.height)
              void send(
                "input",
                mode === "up" || mode === "down"
                  ? { kind: "scroll", x, y, delta: mode === "up" ? -3 : 3 }
                  : { kind: "click", x, y, button: mode === "right" ? "right" : "left", double: mode === "double" },
              );
          }}
        >
          <Frame pointerEvents="none" style={ui.styles.fill} png={frame.png} />
        </Pressable>
      ) : (
        <UiText ui={ui}>{t(view.available ? "s16.screen.waitingFrame" : "s16.assistant.unconnected")}</UiText>
      )}
      {driving && visible && (
        <>
          <View style={ui.styles.actions}>
            {(["ret", "esc", "tab", "backspace"] as const).map((key) => (
              <Button
                ui={ui}
                compact
                secondary
                disabled={busy}
                key={key}
                label={t(`s16.screen.key.${key}`)}
                onPress={() => void send("input", { kind: "key", keys: [key] })}
              />
            ))}
          </View>
          <UiText ui={ui} style={ui.styles.muted}>
            {t("s16.screen.typeHint")}
          </UiText>
          <TextInput
            secureTextEntry
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={256}
            style={ui.styles.input}
            value={text}
            onChangeText={edit}
            accessibilityLabel={t("s16.screen.typeLabel")}
          />
          <Button
            ui={ui}
            label={t("s16.screen.send")}
            disabled={busy || !text || /[^ -~]/.test(text)}
            onPress={() => {
              edit("");
              void send("input", { kind: "text", text });
            }}
          />
        </>
      )}
    </>
  );
}
/** The proposed assignment is inert until confirmed, including when returning to a shared machine. */
function Placement(props: PanelProps & { data: ComputersView }) {
  const { ui, session, data } = props,
    t = ui.t;
  const [review, set] = useState<{ command: ComputerCommand; name: string }>();
  return (
    <>
      <UiText ui={ui} style={ui.styles.message}>
        {t("s16.computers.bots")}
      </UiText>
      {data.bots.map((bot) => {
        const name =
          session.projection.bootstrap?.bots?.find((b) => b.id === bot.id)?.name ||
          (bot.main ? t("s16.computers.mainBot") : bot.id);
        const vmId = bot.computer.kind === "private" ? bot.computer.vmId : null;
        return (
          <View key={bot.id} style={ui.styles.card}>
            <UiText ui={ui}>
              {name} · {t(vmId ? "s16.computers.usesPrivate" : "s16.computers.usesShared")}
            </UiText>
            {(vmId || data.privateCreation.available) && (
              <Button
                ui={ui}
                secondary
                disabled={!!review}
                label={vmId ? t("s16.computers.retire") : t("s16.computers.givePrivate", { bot: name })}
                onPress={() => {
                  const base = { contract: "s16-computer-command/v1" as const, requestId: uid() };
                  set({
                    name,
                    command: vmId
                      ? { ...base, kind: "retire_private", vmId }
                      : { ...base, kind: "create_private", botId: bot.id },
                  });
                }}
              />
            )}
            {review &&
              (review.command.kind === "create_private" ? review.command.botId === bot.id : review.command.vmId === vmId) && (
                <>
                  <UiText ui={ui}>
                    {t(vmId ? "s16.computers.retireBody" : "s16.computers.givePrivateBody", { bot: review.name })}
                  </UiText>
                  <Action
                    {...props}
                    secondary={false}
                    label={t(vmId ? "s16.computers.confirmRetire" : "s16.computers.create")}
                    act={async () => {
                      await session.perform((c, s) => c.computerCommand(review.command, s));
                      await session.restore();
                    }}
                  />
                  <Button ui={ui} secondary label={t("s16.computers.cancel")} onPress={() => set(undefined)} />
                </>
              )}
          </View>
        );
      })}
      {!data.privateCreation.available && data.privateCreation.code !== "computer_local_unavailable" && (
        <UiText ui={ui} style={ui.styles.muted}>
          {t("s16.computers.privateUnavailable", { reason: data.privateCreation.code })}
        </UiText>
      )}
    </>
  );
}
/** Load inventory only on request. A private placement cannot fall back to a shared computer. */
export function Studio(props: PanelProps & { inventory: boolean; id: string | null }) {
  const { ui, session, inventory, id, go } = props,
    t = ui.t;
  const { bootstrap: boot, snapshot } = session.projection;
  const bot = snapshot?.botId ?? boot?.bots?.find((b) => b.main)?.id;
  const cap = boot!.capabilities.computers;
  const active = snapshot?.conversation.rows.filter((r) => r.control || r.progress.active) ?? [];
  return (
    <>
      {!!active.length && (
        <UiText ui={ui} style={ui.styles.message}>
          {t("s16.workspace.work")}
        </UiText>
      )}
      {active.map((row) => (
        <View key={row.requestId} style={ui.styles.card}>
          <UiText ui={ui} numberOfLines={3}>
            {row.decision ? t(mobileStatus(row)) : row.ownerMessage || t("s16.chat.receivedFiles")}
          </UiText>
          <WorkControl {...props} row={row} />
        </View>
      ))}
      <Read {...props} identity="computers" load={(c, s) => c.computers(s)}>
        {(data) => {
          const items = inventory
            ? data.computers
            : id
              ? data.computers.filter((item) => !item.retired)
              : bot
                ? desktopCandidates(data, bot)
                : [];
          const choices = items.filter((item) =>
            id ? item.id === id : inventory || canWatch(item) || item.state === "sleeping",
          );
          return (
            <>
              {inventory && (
                <>
                  <UiText ui={ui}>
                    {data.idleStopMs
                      ? t("s16.computers.lead", { minutes: Math.round(data.idleStopMs / 60000) })
                      : t("s16.computers.leadNoIdle")}
                  </UiText>
                  {cap?.available && cap.files && (
                    <UiText ui={ui} style={ui.styles.muted}>
                      {t("s16.computers.files")}
                    </UiText>
                  )}
                </>
              )}
              {!inventory && !id && (
                <UiText ui={ui} style={ui.styles.message}>
                  {t("s16.workspace.choose")}
                </UiText>
              )}
              {!choices.length && <UiText ui={ui}>{t("s16.workspace.none")}</UiText>}
              {choices.map((item) => (
                <View key={item.id} style={id ? { gap: 10 } : ui.styles.card}>
                  <UiText ui={ui} style={ui.styles.message}>
                    {computerTitle(
                      data.computers,
                      item,
                      t,
                      (b) => boot?.bots?.find((x) => x.id === b)?.name || t("s16.chat.title"),
                    )}
                  </UiText>
                  <UiText ui={ui} style={ui.styles.muted}>
                    {t(`s16.computers.state.${item.state}`)}
                  </UiText>
                  {inventory && (
                    <>
                      {item.retired && <UiText ui={ui}>{t("s16.computers.retired")}</UiText>}
                      {item.capacity > 0 && (
                        <UiText ui={ui}>{t("s16.computers.sessions", { n: item.activeSessions, max: item.capacity })}</UiText>
                      )}
                      {item.sleepsAt !== null && (
                        <UiText ui={ui}>
                          {t("s16.computers.sleepsAt", { time: new Date(item.sleepsAt).toLocaleTimeString(ui.locale) })}
                        </UiText>
                      )}
                      {item.setup && <UiText ui={ui}>{t("s16.computers.setupStep", { step: item.setup.step })}</UiText>}
                      {item.state === "setup_failed" && !item.retired && (
                        <Action
                          {...props}
                          label={t("s16.computers.retry")}
                          act={async () => {
                            await session.perform((c, s) =>
                              c.computerCommand(
                                { contract: "s16-computer-command/v1", kind: "retry_private", vmId: item.id, requestId: uid() },
                                s,
                              ),
                            );
                            await session.restore();
                          }}
                        />
                      )}
                    </>
                  )}
                  {cap?.available &&
                    cap.screen &&
                    Frame &&
                    canWatch(item) &&
                    (id ? (
                      <Screen {...props} vmId={item.id} />
                    ) : (
                      <Button ui={ui} label={t("s16.screen.watch")} onPress={() => go("workspace", item.id)} />
                    ))}
                  {((item.state === "sleeping" && !item.retired && !item.drained) ||
                    (inventory && item.state === "running" && item.activeSessions === 0 && data.idleStopMs !== null)) && (
                    <Action
                      {...props}
                      label={t(item.state === "sleeping" ? "s16.computers.wake" : "s16.computers.sleepNow")}
                      act={async () => {
                        await session.perform((c, s) =>
                          c.computerCommand(
                            {
                              contract: "s16-computer-command/v1",
                              requestId: uid(),
                              vmId: item.id,
                              kind: item.state === "sleeping" ? "wake" : "sleep",
                            },
                            s,
                          ),
                        );
                        await session.restore();
                      }}
                    />
                  )}
                </View>
              ))}
              {inventory && <Placement {...props} data={data} />}
            </>
          );
        }}
      </Read>
    </>
  );
}
