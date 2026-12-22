import { useState } from "react";
import { TextInput, View } from "react-native";
import type {
  ClientArtifactQuery,
  ClientMemoryDetail,
  ClientMemoryImpact,
  SearchQuery,
  SearchItem,
} from "../../../src/s16/client";
import { mobileIntent, checkMobileIntent, type MobileDrafts } from "../../../src/s16/mobile/drafts";
import type { MobileCommands } from "../../../src/s16/mobile/commands";
import type { NativeFiles } from "./files";
import { NativePreview } from "./Conversation";
import { Action, Read, uid, Field } from "./Controls";
import { Button, Item, Icon, UiText } from "./ui";
import type { PanelProps } from "./Shell";

export type LibraryProps = PanelProps & {
  page: string;
  id: string | null;
  drafts: MobileDrafts;
  commands: MobileCommands;
  files: NativeFiles;
};
function Labels(props: LibraryProps & { item: SearchItem }) {
  const { ui, item, session } = props,
    [text, set] = useState(item.organization.labels.join("\n")),
    [open, toggle] = useState(false);
  return open ? (
    <>
      <Field ui={ui} multi label={ui.t("s16.search.labelHint")} value={text} set={set} />
      <Action
        {...props}
        label={ui.t("s16.search.save")}
        act={async () => {
          const requestId = uid();
          await session.perform(async (c, s) => {
            const result = await c.setSearchLabels(
              {
                contract: "s16-search-labels/v1",
                requestId,
                target: item.target,
                revision: item.organization.revision,
                labels: text
                  .split("\n")
                  .map((x) => x.trim())
                  .filter(Boolean),
              },
              s,
            );
            return result.current;
          });
          await session.restore();
        }}
      />
    </>
  ) : (
    <Button ui={ui} compact secondary label={ui.t("s16.search.edit")} onPress={() => toggle(true)} />
  );
}
function Memory(props: LibraryProps & { detail: ClientMemoryDetail }) {
  const {
      ui,
      session,
      go,
      detail: { item, chain },
    } = props,
    t = ui.t;
  const [text, set] = useState(item.text),
    [impact, review] = useState<ClientMemoryImpact>(),
    [edit, correct] = useState(false);
  const change = async (kind: "memory.impact" | "memory.correct" | "memory.forget") => {
    const base = {
      contract: "s15-memory-command/v1" as const,
      requestId: uid(),
      claim: { id: item.id, revision: item.revision },
    };
    const result = await session.perform((c, s) =>
      c.memoryCommand(kind === "memory.correct" ? { ...base, kind, text } : { ...base, kind }, s),
    );
    if (result.contract === "s15-memory-impact/v1") review(result.impact);
    else go("memory");
  };
  return (
    <View style={ui.styles.card}>
      <UiText ui={ui} selectable>
        {item.text}
      </UiText>
      <UiText ui={ui} style={ui.styles.muted}>
        {item.quote}
      </UiText>
      {item.source.conversationId && (
        <Button ui={ui} secondary label={t("s16.search.open")} onPress={() => go("chats", item.source.conversationId!)} />
      )}
      {chain.map((r) => (
        <Item key={r.id} ui={ui} label={r.snippet || r.state} onPress={() => go("memory", r.id)} />
      ))}
      {item.state === "active" && (
        <>
          {edit ? (
            <>
              <Field ui={ui} label={t("s16.memory.correctLabel")} value={text} set={set} multi />
              <UiText ui={ui}>{t("s16.memory.correctHelp")}</UiText>
              <Action
                {...props}
                label={t("s16.bots.save")}
                disabled={!text.trim() || text === item.text}
                act={() => change("memory.correct")}
              />
            </>
          ) : (
            <Button ui={ui} secondary label={t("s16.memory.correct")} onPress={() => correct(true)} />
          )}
          {impact ? (
            <>
              <UiText ui={ui}>
                {t("s16.memory.forgetImpact", { ...impact, native: impact.nativeSessions, work: impact.workItems })}
              </UiText>
              <UiText ui={ui}>{t("s16.memory.forgetLimits")}</UiText>
              <Action {...props} label={t("s16.memory.forgetConfirm")} act={() => change("memory.forget")} />
            </>
          ) : (
            <Action {...props} label={t("s16.memory.forget")} act={() => change("memory.impact")} />
          )}
        </>
      )}
    </View>
  );
}
/** Search opens the owning live detail. Revision copies only the selected artifact into its own unsent draft. */
export function Library(props: LibraryProps) {
  const { ui, session, page, id, go, drafts, files } = props,
    t = ui.t;
  const [query, set] = useState(""),
    [q, submit] = useState(""),
    [after, cursor] = useState<string | null>(null),
    [offset, skip] = useState(0);
  const [kind, filter] = useState<SearchQuery["kind"]>("all"),
    [type, choose] = useState<ClientArtifactQuery["type"]>("all"),
    [options, expand] = useState(false);
  const search = page === "search",
    memory = page === "memory";
  const cap = session.projection.bootstrap!.capabilities;
  const reset = () => {
    cursor(null);
    skip(0);
  };
  const apply = () => {
    reset();
    submit(query.trim());
  };
  const key = JSON.stringify([q, after, kind, type, offset]);
  const next = (token: string | null) => (
    <View style={ui.styles.actions}>
      {after && <Button ui={ui} secondary compact label={t("s16.search.previous")} onPress={reset} />}
      {token && <Button ui={ui} compact label={t("s16.search.next")} onPress={() => cursor(token)} />}
    </View>
  );
  if (id && memory)
    return (
      <Read {...props} identity={id} load={(c, s) => c.memoryDetail(id, s)}>
        {(detail) => <Memory {...props} detail={detail} />}
      </Read>
    );
  if (id)
    return (
      <Read {...props} identity={id} load={(c, s) => c.artifact(id, s)}>
        {(detail) => {
          const { artifact, conversationId } = detail.item;
          return (
            <View style={ui.styles.card}>
              <UiText ui={ui} style={ui.styles.message}>
                {artifact.name} · {t("s16.artifact.revision", { n: detail.item.revision })}
              </UiText>
              <NativePreview
                {...props}
                artifact={artifact}
                html={detail.preview === "sandboxed_html" && cap.artifacts.available && cap.artifacts.html === "sandboxed_static"}
              />
              <Button ui={ui} label={t("s16.bots.openChild")} onPress={() => go("chats", conversationId)} />
              <Action {...props} label={t("s16.artifact.download", { name: artifact.name })} act={() => files.export(artifact)} />
              {cap.artifacts.available && cap.artifacts.revisions && (
                <>
                  <UiText ui={ui}>{t("s16.artifact.reviseHelp")}</UiText>
                  <Action
                    {...props}
                    label={t("s16.artifact.revise")}
                    act={async () => {
                      const intent = mobileIntent(session),
                        draft = drafts.get(intent.scope, conversationId);
                      if (
                        !cap.uploads.available ||
                        draft.files.length >= cap.uploads.limits.messageFiles ||
                        draft.files.reduce((sum, x) => sum + x.bytes, artifact.bytes) > cap.uploads.limits.messageBytes
                      )
                        throw Error();
                      await props.commands.requireFreeDraft(conversationId);
                      checkMobileIntent(intent);
                      const requestId = uid();
                      const upload = await session.perform((c, s) =>
                        c.artifactInput(id, { requestId, conversationId, sha256: artifact.sha256 }, s),
                      );
                      checkMobileIntent(intent);
                      const receipt = upload.receipt;
                      if (upload.state !== "ready" || !receipt) throw Error();
                      drafts.stageRevision(
                        intent,
                        conversationId,
                        draft,
                        {
                          requestId,
                          uploadId: upload.id,
                          receipt,
                          name: receipt.name,
                          sha256: receipt.sha256,
                          bytes: receipt.bytes,
                          phase: "ready",
                          code: null,
                        },
                        t("s16.artifact.reviseStart") + t("s16.artifact.reviseEnd"),
                      );
                      go("chats", conversationId);
                    }}
                  />
                </>
              )}
              <UiText ui={ui} selectable style={ui.styles.muted}>
                {artifact.mime} · {artifact.bytes} B · {artifact.sha256}
              </UiText>
              {detail.inputs.map((file) => (
                <UiText ui={ui} key={file.id}>
                  {file.name}
                </UiText>
              ))}
              {detail.revisions.map((r) => (
                <Item
                  key={r.artifact.id}
                  ui={ui}
                  label={t("s16.artifact.revision", { n: r.revision }) + " · " + r.artifact.name}
                  selected={id === r.artifact.id}
                  onPress={() => go("files", r.artifact.id)}
                />
              ))}
            </View>
          );
        }}
      </Read>
    );
  const label = t(search ? "s16.search.query" : memory ? "s16.memory.search" : "s16.artifact.search");
  return (
    <>
      {!memory && (
        <UiText ui={ui} style={ui.styles.muted}>
          {t(search ? "s16.search.lead" : "s16.artifact.libraryLead")}
        </UiText>
      )}
      <UiText ui={ui} style={ui.styles.message}>
        {label}
      </UiText>
      <View style={{ flexDirection: "row", gap: 10 }}>
        <TextInput
          accessibilityLabel={label}
          autoFocus={search}
          value={query}
          onChangeText={set}
          returnKeyType="search"
          onSubmitEditing={apply}
          placeholder={t(
            search ? "s16.search.placeholder" : memory ? "s16.memory.searchPlaceholder" : "s16.artifact.searchPlaceholder",
          )}
          placeholderTextColor={ui.colors.muted}
          style={[ui.styles.input, ui.styles.fill]}
        />
        <Button ui={ui} label={t("s16.search.submit")} onPress={apply} />
      </View>
      {!memory && <Button ui={ui} compact secondary label={t("s16.memory.filters")} onPress={() => expand(!options)} />}
      {options && (
        <View style={ui.styles.card}>
          {search
            ? (["all", ...cap.search!.kinds] as const).map((k) => (
                <Item
                  key={k}
                  ui={ui}
                  selected={k === kind}
                  label={t(`s16.search.kind.${k}`)}
                  onPress={() => {
                    filter(k);
                    reset();
                  }}
                />
              ))
            : (["all", "markdown", "text", "csv", "html"] as const).map((k) => (
                <Item
                  key={k}
                  ui={ui}
                  selected={k === type}
                  label={k === "all" ? t("s16.artifact.anyType") : k.toUpperCase()}
                  onPress={() => {
                    choose(k);
                    reset();
                  }}
                />
              ))}
        </View>
      )}
      {search ? (
        <Read
          {...props}
          identity={key}
          load={(c, s) => c.search({ q, kind, bot: null, label: null, from: null, to: null, after }, s)}
        >
          {(data) => (
            <>
              {!data.items.length && <UiText ui={ui}>{t("s16.search.empty")}</UiText>}
              {data.items.map((item) => (
                <View key={item.target.kind + item.target.id} style={ui.styles.card}>
                  <UiText ui={ui} style={ui.styles.message}>
                    {item.title}
                  </UiText>
                  <UiText ui={ui}>{item.snippet}</UiText>
                  <Action
                    {...props}
                    label={t("s16.search.open")}
                    act={async () => {
                      const { source } = await session.perform((c, s) => c.searchObject(item.target, s));
                      if (source.kind === "chat") go("chats", source.conversationId);
                      else
                        go(source.kind === "artifact" ? "files" : source.kind === "routine" ? "routines" : "memory", source.id);
                    }}
                  />
                  <Labels {...props} item={item} />
                </View>
              ))}
              {next(data.next)}
            </>
          )}
        </Read>
      ) : memory ? (
        <Read
          {...props}
          identity={key}
          load={(c, s) => c.memory({ q, kind: "all", category: "all", state: "all", bot: null, offset }, s)}
        >
          {(data) => (
            <>
              {!data.items.length && <UiText ui={ui}>{t("s16.memory.empty")}</UiText>}
              {data.items.map((item) => (
                <Item
                  ui={ui}
                  name="memory"
                  key={item.id}
                  label={item.snippet || item.state}
                  onPress={() => go("memory", item.id)}
                />
              ))}
              {offset > 0 && (
                <Button ui={ui} secondary label={t("s16.search.previous")} onPress={() => skip(offset - data.limit)} />
              )}
              {offset + data.limit < data.total && (
                <Button ui={ui} label={t("s16.search.next")} onPress={() => skip(offset + data.limit)} />
              )}
            </>
          )}
        </Read>
      ) : (
        <Read {...props} identity={key} load={(c, s) => c.artifacts({ q, type, before: after, conversation: null }, s)}>
          {(data) => (
            <>
              {!data.items.length && (
                <View style={[ui.styles.card, { alignItems: "center", paddingVertical: 34 }]}>
                  <Icon ui={ui} name="file" size={44} color={ui.colors.ok} />
                  <UiText ui={ui} style={ui.styles.muted}>
                    {t(q ? "s16.artifact.noResults" : "s16.artifact.libraryEmpty")}
                  </UiText>
                </View>
              )}
              {data.items.map((item) => (
                <Item
                  ui={ui}
                  name="file"
                  key={item.artifact.id}
                  label={item.artifact.name + " · " + t("s16.artifact.revision", { n: item.revision })}
                  onPress={() => go("files", item.artifact.id)}
                />
              ))}
              {next(data.next)}
            </>
          )}
        </Read>
      )}
    </>
  );
}
