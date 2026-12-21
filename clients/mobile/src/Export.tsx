import { useState } from "react";
import { View } from "react-native";
import type { OwnerExportSection } from "../../../src/s16/export/contracts";
import type { LibraryProps } from "./Library";
import { Action, Field } from "./Controls";
import { Item, UiText } from "./ui";

function day(value: string, end: boolean) {
  if (!value) return null;
  const date = new Date(value + "T00:00:00");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || date.getDate() !== Number(value.slice(-2)) || date.getTime() < 0) return NaN;
  if (end) date.setDate(date.getDate() + 1);
  return date.getTime() - (end ? 1 : 0);
}
/** The owner chooses the scope and an OS directory before a fresh protected download. */
export function OwnerExport(props: LibraryProps) {
  const { session, ui, files } = props,
    t = ui.t,
    boot = session.projection.bootstrap!,
    cap = boot.capabilities.dataExport;
  const [sections, select] = useState<OwnerExportSection[]>(cap?.available ? cap.sections : []),
    [id, choose] = useState<string | null>(null),
    [from, start] = useState(""),
    [to, end] = useState("");
  const begin = day(from, false),
    finish = day(to, true);
  const bad = Number.isNaN(begin) || Number.isNaN(finish) || (begin !== null && finish !== null && begin > finish);
  if (!cap?.available) return <UiText ui={ui}>{t("s16.export.failed")}</UiText>;
  return (
    <>
      <UiText ui={ui}>{t("s16.export.lead")}</UiText>
      <UiText ui={ui} style={ui.styles.muted}>
        {t("s16.export.filesNote")}
      </UiText>
      <View style={ui.styles.card}>
        <UiText ui={ui} style={ui.styles.message}>
          {t("s16.export.include")}
        </UiText>
        {cap.sections.map((section) => (
          <Item
            key={section}
            ui={ui}
            label={t(`s16.export.${section}`)}
            selected={sections.includes(section)}
            onPress={() => select((s) => (s.includes(section) ? s.filter((k) => k !== section) : [...s, section]))}
          />
        ))}
      </View>
      <View style={ui.styles.card}>
        <UiText ui={ui} style={ui.styles.message}>
          {t("s16.export.scope")}
        </UiText>
        <Field ui={ui} label={t("s16.export.from") + " · YYYY-MM-DD"} value={from} set={start} />
        <Field ui={ui} label={t("s16.export.to") + " · YYYY-MM-DD"} value={to} set={end} />
        {bad && <UiText ui={ui}>{t("s16.export.dates")}</UiText>}
        <Item ui={ui} selected={id === null} label={t("s16.export.allConversations")} onPress={() => choose(null)} />
        {boot.conversations.map((c) => (
          <Item
            key={c.conversationId}
            ui={ui}
            label={c.firstMessage.slice(0, 100) || c.conversationId}
            selected={id === c.conversationId}
            onPress={() => choose(c.conversationId)}
          />
        ))}
      </View>
      <Action
        {...props}
        secondary={false}
        label={t("s16.export.download")}
        disabled={bad || !sections.length}
        act={() =>
          files.exportOwner(
            { contract: "s16-owner-export-request/v1", sections, conversationId: id, from: begin, to: finish },
            ui.t,
          )
        }
      />
    </>
  );
}
