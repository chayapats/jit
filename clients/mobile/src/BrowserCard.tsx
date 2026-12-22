import { useRef, useState } from "react";
import { View } from "react-native";
import type { BrowserActionCard } from "../../../src/s16/computers/browser-cards";
import type { MobileSession } from "../../../src/s16/mobile/session";
import { Button, UiText, type Ui } from "./ui";

/** Display the service's exact immutable browser card. Neither a notification nor a message can press it. */
export function BrowserCard({
  ui,
  session,
  card,
  onFailure,
}: {
  ui: Ui;
  session: MobileSession;
  card: BrowserActionCard;
  onFailure(error: unknown): void;
}) {
  const t = ui.t,
    [expanded, show] = useState(false),
    [state, set] = useState<"idle" | "working" | "failed">("idle"),
    lock = useRef(false);
  const { revision, ref: _ref, ...review } = card.facts;
  async function decide(decision: "approve" | "decline") {
    if (lock.current) return;
    const current = session.projection.snapshot?.browserCards?.find((c) => c.id === card.id);
    if (
      current?.state !== "pending" ||
      current.facts.revision !== revision ||
      current.conversationId !== session.projection.conversationId ||
      JSON.stringify(current) !== JSON.stringify(card)
    ) {
      set("failed");
      return;
    }
    lock.current = true;
    set("working");
    try {
      await session.perform((c) => c.browserCard(card.conversationId, card.id, decision));
      await session.poll();
    } catch (error) {
      set("failed");
      onFailure(error);
    }
  }
  return (
    <View style={ui.styles.card}>
      <UiText ui={ui} accessibilityRole="header" style={ui.styles.message}>
        {t("s16.browserCard.title")}
      </UiText>
      <UiText ui={ui}>
        {t("s16.card.why.required")} · S16-D07 ({card.row})
      </UiText>
      <UiText ui={ui} selectable>
        {card.facts.url}
        {"\n"}
        {card.facts.name} · {card.kind}
      </UiText>
      <Button ui={ui} secondary label={t("s16.card.allFields")} onPress={() => show(!expanded)} />
      {expanded && (
        <>
          <UiText ui={ui} selectable style={ui.styles.payload}>
            {JSON.stringify(review, null, 2)}
          </UiText>
          {card.value !== undefined && (
            <>
              <UiText ui={ui}>{t("s16.browserCard.input")}</UiText>
              <UiText ui={ui} selectable>
                {card.value}
              </UiText>
            </>
          )}
        </>
      )}
      {card.state !== "pending" ? (
        <UiText ui={ui}>{t(`s16.browserCard.${card.state}`)}</UiText>
      ) : state === "failed" ? (
        <>
          <UiText ui={ui}>{t("s16.card.failed")}</UiText>
          <Button ui={ui} label={t("s16.card.refresh")} onPress={() => void session.foreground().catch(onFailure)} />
        </>
      ) : (
        <>
          <UiText ui={ui}>{t("s16.card.once")}</UiText>
          <View style={ui.styles.actions}>
            {(["approve", "decline"] as const).map((d) => (
              <Button
                key={d}
                ui={ui}
                secondary={d === "decline"}
                disabled={state !== "idle"}
                label={t(state === "working" ? "s16.card.working" : `s16.card.${d}`)}
                onPress={() => void decide(d)}
              />
            ))}
          </View>
        </>
      )}
    </View>
  );
}
