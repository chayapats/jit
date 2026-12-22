import { useEffect, useRef, useState } from "react";
import { TextInput, View } from "react-native";
import type { BrowserOwnerControl } from "../../../src/s15/browser";
import type { ProtectedBrowserCommand, ProtectedBrowserView } from "../../../src/s16/protected-browser";
import { Button, UiText } from "./ui";
import type { PanelProps } from "./Shell";
import { uid } from "./Controls";
import { Frame, encode } from "./Frame";

type Payload<T> = T extends unknown ? Omit<T, "generation" | "requestId" | "contract"> : never;
type Command = Payload<ProtectedBrowserCommand>;
type Document = { generation: number; frame: string; controls: BrowserOwnerControl[] };

/** Only this mounted, foreground control holds typed values. Nothing is written to a draft, receipt, log or keychain. */
function Input({ ui, control, send }: Pick<PanelProps, "ui"> & { control: BrowserOwnerControl; send(command: Command): void }) {
  const [text, set] = useState("");
  if (control.kind === "button")
    return (
      <Button
        ui={ui}
        secondary
        label={control.label}
        onPress={() => send({ kind: "input", input: { kind: "click", field: control.id } })}
      />
    );
  return (
    <View style={ui.styles.card}>
      <UiText ui={ui}>{control.label}</UiText>
      <TextInput
        secureTextEntry
        autoCorrect={false}
        spellCheck={false}
        autoCapitalize="none"
        textContentType="none"
        autoComplete="off"
        maxLength={2000}
        accessibilityLabel={control.label}
        value={text}
        onChangeText={set}
        style={ui.styles.input}
      />
      <Button
        ui={ui}
        label={ui.t("s16.protected.enter")}
        disabled={!text}
        onPress={() => {
          set("");
          send({ kind: "input", input: { kind: "type", field: control.id, value: text } });
        }}
      />
    </View>
  );
}
/** A distinct protected owner port. Leaving the screen clears the view without handing control back. */
export function Protected({ session, ui, go }: PanelProps) {
  const [state, set] = useState<ProtectedBrowserView>(),
    [page, publish] = useState<Document>(),
    [failed, fail] = useState(false),
    [busy, block] = useState(false);
  const current = useRef<ProtectedBrowserView | undefined>(undefined),
    view = useRef<Document | undefined>(undefined),
    epoch = useRef(0),
    sending = useRef(false),
    reading = useRef(false),
    t = ui.t;
  function display(doc?: Document) {
    view.current = doc;
    publish(doc);
  }
  function accept(next: ProtectedBrowserView) {
    if (next.generation !== current.current?.generation || next.login !== "owner_control" || next.settling) display();
    current.current = next;
    set(next);
  }
  async function refresh(full = false) {
    if (reading.current || sending.current) return;
    const turn = ++epoch.current;
    reading.current = true;
    if (full) display();
    try {
      const next = await session.perform((c, s) => c.protectedBrowser(s));
      if (turn !== epoch.current) return;
      accept(next);
      if (next.login === "owner_control" && !next.settling && !view.current) {
        const [png, controls] = await session.perform((c, s) =>
          Promise.all([c.protectedBrowserBytes(next.generation, s), c.protectedBrowserControls(next.generation, s)]),
        );
        if (turn !== epoch.current) return;
        display({ generation: next.generation, frame: encode(png), controls });
      }
      fail(false);
    } catch {
      if (turn === epoch.current) {
        display();
        fail(true);
      }
    } finally {
      if (turn === epoch.current) reading.current = false;
    }
  }
  useEffect(() => {
    void refresh(true);
    const timer = setInterval(() => void refresh(), 3000);
    return () => {
      clearInterval(timer);
      epoch.current++;
      view.current = undefined;
      current.current = undefined;
    };
  }, [session]);
  async function send(command: Command) {
    if (
      !state ||
      sending.current ||
      state.generation !== current.current?.generation ||
      state.login !== current.current.login ||
      current.current.settling
    )
      return;
    if (
      command.kind === "input" &&
      (!page ||
        page !== view.current ||
        state.login !== "owner_control" ||
        page.generation !== state.generation ||
        !page.controls.some((c) => c.id === command.input.field))
    )
      return;
    const turn = ++epoch.current;
    reading.current = false;
    sending.current = true;
    block(true);
    display();
    fail(false);
    try {
      const result = await session.perform((c, s) =>
        c.protectedBrowserCommand(
          { ...command, contract: "s16-protected-browser-command/v1", requestId: uid(), generation: state.generation },
          s,
        ),
      );
      if (turn !== epoch.current) return;
      accept(result.view);
      if (command.kind === "hand_back" && !command.cancel && result.view.login === "checking") {
        const check = await session.perform((c, s) =>
          c.protectedBrowserCommand(
            {
              kind: "check_session",
              contract: "s16-protected-browser-command/v1",
              requestId: uid(),
              generation: result.view.generation,
            },
            s,
          ),
        );
        if (turn !== epoch.current) return;
        accept(check.view);
      }
    } catch {
      if (turn === epoch.current) fail(true);
      return;
    } finally {
      sending.current = false;
      if (turn === epoch.current) block(false);
    }
    if (turn === epoch.current) void refresh(true);
  }
  const driving = state?.login === "owner_control" && !state.settling && !failed;
  return (
    <>
      <UiText ui={ui}>{t("s16.protected.note")}</UiText>
      {state && !state.signIn && <UiText ui={ui}>{t("s16.protected.unsupported")}</UiText>}
      <UiText ui={ui} accessibilityLiveRegion="polite" style={ui.styles.message}>
        {t(
          busy
            ? "s16.protected.working"
            : !state
              ? "s16.common.loading"
              : state.settling
                ? "s16.protected.settling"
                : `s16.protected.${state.login}`,
        )}
      </UiText>
      {failed && <UiText ui={ui}>{t("s16.protected.disconnected")}</UiText>}
      {state?.signIn && state.login !== "owner_control" && !failed && (
        <Button
          ui={ui}
          label={t("s16.protected.takeover")}
          disabled={busy || state.settling}
          onPress={() => void send({ kind: "takeover" })}
        />
      )}
      {state?.login === "owner_control" && (
        <View style={ui.styles.actions}>
          <Button
            ui={ui}
            label={t("s16.protected.return")}
            disabled={busy || failed || state.settling}
            onPress={() => void send({ kind: "hand_back", cancel: false })}
          />
          <Button
            ui={ui}
            secondary
            label={t("s16.protected.cancel")}
            disabled={busy || failed || state.settling}
            onPress={() => void send({ kind: "hand_back", cancel: true })}
          />
        </View>
      )}
      {state?.login === "checking" && (
        <Button ui={ui} disabled={busy} label={t("s16.protected.check")} onPress={() => void send({ kind: "check_session" })} />
      )}
      {state?.reconciliation && (
        <Button
          ui={ui}
          disabled={busy || failed}
          label={t("s16.protected.reconcile")}
          onPress={() => void send({ kind: "reconcile", action: state.reconciliation! })}
        />
      )}
      <Button ui={ui} secondary label={t("s16.protected.refresh")} disabled={busy} onPress={() => void refresh(true)} />
      {driving && page && Frame && page.generation === state.generation ? (
        <>
          <Frame
            accessible
            accessibilityRole="image"
            accessibilityLabel={t("s16.protected.frame")}
            style={{ width: "100%", aspectRatio: 1.5 }}
            png={page.frame}
          />
          {page.controls.map((control) => (
            <Input key={page.generation + ":" + control.id} ui={ui} control={control} send={(c) => void send(c)} />
          ))}
        </>
      ) : (
        <UiText ui={ui}>{t("s16.protected.covered")}</UiText>
      )}
      <Button ui={ui} secondary label={t("s16.protected.close")} onPress={() => go("chats")} />
    </>
  );
}
