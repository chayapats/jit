import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, TextInput, View } from "react-native";
import type { ClientRequest, JitClient } from "../../../src/s16/client";
import type { MobileSession } from "../../../src/s16/mobile/session";
import { Button, UiText, type Ui } from "./ui";

export const uid = () => crypto.randomUUID().replaceAll("-", "");
type Base = { ui: Ui; onFailure(error: unknown): void };
/** A distinct single-flight guard per visible action. Stop never shares a lock with Pause or Send. */
export function Action({
  ui,
  onFailure,
  label,
  act,
  secondary = true,
  disabled = false,
}: Base & { label: string; act(): Promise<unknown>; secondary?: boolean; disabled?: boolean }) {
  const lock = useRef(false),
    [busy, setBusy] = useState(false);
  async function invoke() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await act();
    } catch (error) {
      onFailure(error);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <Button
      ui={ui}
      compact
      secondary={secondary}
      label={busy ? ui.t("s16.common.loading") : label}
      disabled={disabled || busy}
      onPress={() => void invoke()}
    />
  );
}
/** A current-session read, discarded on inspector changes. */
export function Read<T>({
  ui,
  session,
  load,
  children,
  onFailure,
  identity,
}: Base & {
  session: MobileSession;
  load(client: JitClient, signal: AbortSignal): Promise<T>;
  children(value: T): ReactNode;
  identity: string;
}) {
  const [result, setResult] = useState<{ key: string; value: T }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    setResult(undefined);
    setFailed(false);
    void session.perform(load).then(
      (value) => {
        if (current) setResult({ key: identity, value });
      },
      (error) => {
        if (current) {
          setFailed(true);
          onFailure(error);
        }
      },
    );
    return () => {
      current = false;
    };
  }, [identity, session]);
  return failed ? (
    <UiText ui={ui}>{ui.t("s16.common.error")}</UiText>
  ) : result?.key === identity ? (
    <>{children(result.value)}</>
  ) : (
    <ActivityIndicator accessibilityLabel={ui.t("s16.common.loading")} color={ui.colors.text} />
  );
}
/** Native field with a persistent accessible name. */
export function Field({
  ui,
  label,
  value,
  set,
  multi = false,
}: {
  ui: Ui;
  label: string;
  value: string;
  set(text: string): void;
  multi?: boolean;
}) {
  return (
    <View style={{ gap: 6 }}>
      <UiText ui={ui} style={ui.styles.message}>
        {label}
      </UiText>
      <TextInput
        multiline={multi}
        accessibilityLabel={label}
        value={value}
        onChangeText={set}
        style={[ui.styles.input, multi && { minHeight: 96, maxHeight: 180, textAlignVertical: "top" }]}
      />
    </View>
  );
}
/** The current request's independent versioned work controls. A receipt never implies external settlement. */
export function WorkControl({ ui, session, row, onFailure }: Base & { session: MobileSession; row: ClientRequest["row"] }) {
  const { control, requestId } = row,
    [stopping, setStopping] = useState(false);
  if (!control && !row.progress.active && !row.children?.length) return null;
  const t = ui.t;
  return (
    <View style={{ gap: 8 }}>
      {control && control.state !== "available" && (
        <UiText ui={ui} accessibilityLiveRegion="polite">
          {t(
            control.state === "review"
              ? "s16.control.review"
              : control.state === "paused"
                ? "s16.control.paused"
                : "s16.control.settling",
          )}
        </UiText>
      )}
      <View style={ui.styles.actions}>
        {control && control.state !== "review" && (
          <Action
            ui={ui}
            onFailure={onFailure}
            label={t(control.state === "available" ? "s16.control.pause" : "s16.control.resume")}
            act={async () => {
              await session.perform((client, signal) =>
                client.controlWork(requestId, control.state === "available", control.version, signal),
              );
              await session.poll();
            }}
          />
        )}
        {(row.progress.active || control) && (
          <Action
            ui={ui}
            onFailure={onFailure}
            label={t("s16.chat.stop")}
            disabled={stopping}
            act={async () => {
              await session.perform((client, signal) => client.stop(requestId, signal));
              setStopping(true);
              await session.poll();
            }}
          />
        )}
      </View>
      {stopping && <UiText ui={ui}>{t("s16.workspace.requested")}</UiText>}
    </View>
  );
}
