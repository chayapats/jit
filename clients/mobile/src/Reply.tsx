import { useState } from "react";
import { Clipboard, Text, View } from "react-native";
import { effortName, modelName } from "../../../src/s16/client/chat-models";
import type { ClientRequest } from "../../../src/s16/client";
import type { PanelProps } from "./Shell";
import { Button, Tool, UiText } from "./ui";
import { Action } from "./Controls";

/** Render common Markdown as selectable native text. Model text never opens links or supplies callbacks. */
export function Reply({ ui, session, go, row, onFailure, last }: PanelProps & { row: ClientRequest["row"]; last: boolean }) {
  const t = ui.t,
    [more, toggle] = useState(false),
    [copied, setCopied] = useState(false);
  const cap = session.projection.bootstrap!.capabilities,
    result = row.result!;
  const text = result.excerptStart ? result.text.slice(0, result.excerptStart).trimEnd() : result.text;
  const sources = result.excerptStart ? result.text.slice(result.excerptStart).trim() : "";
  const recent = session.projection.bootstrap!.conversations.some((c) => c.conversationId === session.projection.conversationId);
  return (
    <>
      <UiText ui={ui} selectable style={{ lineHeight: 27 }}>
        {text
          .replace(/^[-*] /gm, "•  ")
          .split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|^#{1,4} .+$)/gm)
          .map((part, i) =>
            i % 2 === 0 ? (
              part
            ) : part.startsWith("`") ? (
              <Text key={i} style={ui.styles.payload}>
                {part.slice(1, -1)}
              </Text>
            ) : (
              <Text key={i} style={{ fontWeight: "700" }}>
                {part.startsWith("#") ? part.replace(/^#+ /, "") : part.slice(2, -2)}
              </Text>
            ),
          )}
      </UiText>
      <View style={ui.styles.actions}>
        <Tool
          ui={ui}
          name={copied ? "check" : "copy"}
          label={t(copied ? "s16.chat.copied" : "s16.chat.copy")}
          onPress={() => {
            Clipboard.setString(text);
            setCopied(true);
          }}
        />
        <Tool ui={ui} name="more" label={t("s16.chat.options")} onPress={() => toggle(!more)} />
      </View>
      {more && (
        <View style={ui.styles.card}>
          {row.choice && (
            <UiText ui={ui} style={ui.styles.muted}>
              {modelName(row.choice.model)} · {effortName(row.choice.effort)}
            </UiText>
          )}
          {!!sources && (
            <UiText ui={ui} selectable>
              {sources}
            </UiText>
          )}
          {row.evidence
            .filter(
              (note) =>
                !cap.harnessChat?.assistant ||
                note.isError ||
                (note.tool !== "propose_bot" && !(note.tool === "delegate" && row.children?.length)),
            )
            .map((note, i) => (
              <UiText ui={ui} selectable key={i}>
                {note.tool} · {t(note.isError ? "s16.chat.hold" : "s16.chat.done")}
              </UiText>
            ))}
          {cap.skills?.available && !!row.files?.inputs.length && (
            <Button ui={ui} secondary label={t("s16.report.open")} onPress={() => go("reports")} />
          )}
          {cap.routines?.available && (
            <Button ui={ui} secondary label={t("s16.chat.schedule")} onPress={() => go("routines", row.requestId)} />
          )}
          {last && !row.progress.active && (
            <Action
              ui={ui}
              label={t(recent ? "s16.chat.hideRecent" : "s16.chat.showRecent")}
              onFailure={onFailure}
              act={async () => {
                await session.perform((client, signal) => client.setRecent(row.requestId, !recent, signal));
                await session.poll();
              }}
            />
          )}
        </View>
      )}
    </>
  );
}
