import { useState } from "react";
import { View } from "react-native";
import type { BotGroup, GroupChange, GroupPreview } from "../../../src/s16/bots/groups";
import type { ClientBot } from "../../../src/s16/client";
import type { PanelProps } from "./Shell";
import { Action, Field, Read, uid } from "./Controls";
import { Button, Item, UiText } from "./ui";

function Editor(props: PanelProps & { bots: ClientBot[]; group?: BotGroup; close(): void }) {
  const { bots, group, session, ui, close } = props,
    t = ui.t;
  const eligible = bots.filter((b) => b.state === "active");
  const name = (id: string) => eligible.find((b) => b.id === id)?.name || id;
  const [draft, set] = useState<GroupChange>(() => {
    const roster = (group?.intervals ?? [])
      .filter((i) => i.left === null && eligible.some((b) => b.id === i.botId))
      .map((i) => i.botId);
    const lead = group && roster.includes(group.lead) ? group.lead : (roster[0] ?? eligible[0]!.id);
    return {
      id: group?.id ?? null,
      revision: group?.revision ?? 0,
      name: group?.name ?? "",
      lead,
      members: roster.length ? roster : [lead],
      archived: false,
      share: null,
    };
  });
  const [sharing, open] = useState(false),
    [review, show] = useState<{ proposal: GroupPreview; id: string }>();
  function change(update: Partial<GroupChange>) {
    set((d) => ({ ...d, ...update }));
    show(undefined);
  }
  const share = draft.share;
  if (review) {
    const exact = review.proposal.change;
    return (
      <View style={ui.styles.card}>
        <UiText ui={ui} style={ui.styles.message}>
          {exact.name} · {exact.archived ? t("s16.groups.archive") : name(exact.lead)}
        </UiText>
        <UiText ui={ui}>{exact.members.map((id) => name(id) + " · @" + id).join("\n")}</UiText>
        {exact.id && <UiText ui={ui}>{t("s16.groups.impact")}</UiText>}
        {exact.share && (
          <UiText ui={ui}>
            {t("s16.groups.recipient")} · {name(exact.share.botId)} · @{exact.share.botId}
          </UiText>
        )}
        {review.proposal.material.map((m) => (
          <View key={m.id} style={ui.styles.card}>
            <UiText ui={ui} selectable>
              {m.text}
            </UiText>
            {m.files.map((f) => (
              <UiText ui={ui} selectable key={f.id}>
                {f.name} · {f.sha256}
              </UiText>
            ))}
            <UiText ui={ui} selectable>
              {m.answer}
            </UiText>
          </View>
        ))}
        <Action
          {...props}
          secondary={false}
          label={t("s16.groups.confirm")}
          act={async () => {
            await session.perform((c) => c.confirmGroup(review.proposal, review.id));
            await session.restore();
          }}
        />
        <Button ui={ui} secondary label={t("s16.common.cancel")} onPress={() => show(undefined)} />
      </View>
    );
  }
  return (
    <View style={ui.styles.card}>
      <Field ui={ui} label={t("s16.bots.name")} value={draft.name} set={(name) => change({ name })} />
      <UiText ui={ui} style={ui.styles.message}>
        {t("s16.groups.lead")}
      </UiText>
      {eligible.map((bot) => (
        <Item
          ui={ui}
          key={bot.id}
          label={name(bot.id)}
          selected={draft.lead === bot.id}
          onPress={() => change({ lead: bot.id, members: [...new Set([...draft.members, bot.id])], share: null })}
        />
      ))}
      <UiText ui={ui}>{t("s16.groups.scope")}</UiText>
      {eligible.map(({ id }) => (
        <Item
          ui={ui}
          key={id}
          label={name(id) + " · @" + id}
          selected={draft.members.includes(id)}
          onPress={() => {
            if (id !== draft.lead)
              change({
                members: draft.members.includes(id) ? draft.members.filter((m) => m !== id) : [...draft.members, id],
                share: null,
              });
          }}
        />
      ))}
      {group && (
        <>
          <Item
            ui={ui}
            label={t("s16.groups.archive")}
            selected={draft.archived}
            onPress={() => change({ archived: !draft.archived, share: null })}
          />
          {!draft.archived && (
            <>
              <Item
                ui={ui}
                label={t("s16.groups.share")}
                selected={sharing}
                onPress={() => {
                  open(!sharing);
                  change({ share: null });
                }}
              />
              {sharing && (
                <Read {...props} identity={group.id} load={(c) => c.groupHistory(group.id)}>
                  {(entries) => (
                    <>
                      <UiText ui={ui}>{t("s16.groups.recipient")}</UiText>
                      {draft.members.map((id) => (
                        <Item
                          key={id}
                          ui={ui}
                          label={name(id) + " · @" + id}
                          selected={share?.botId === id}
                          onPress={() => change({ share: { botId: id, requestIds: [] } })}
                        />
                      ))}
                      {share &&
                        entries.map((e) => (
                          <Item
                            key={e.id}
                            ui={ui}
                            label={e.text || e.files.map((f) => f.name).join(", ")}
                            selected={share.requestIds.includes(e.id)}
                            onPress={() =>
                              change({
                                share: {
                                  ...share,
                                  requestIds: share.requestIds.includes(e.id)
                                    ? share.requestIds.filter((x) => x !== e.id)
                                    : [...share.requestIds, e.id],
                                },
                              })
                            }
                          />
                        ))}
                    </>
                  )}
                </Read>
              )}
            </>
          )}
        </>
      )}
      <Action
        {...props}
        label={t("s16.bots.review")}
        disabled={!draft.name.trim() || !!(share && !share.requestIds.length)}
        act={async () => {
          const proposal = await session.perform((c) => c.previewGroup(draft));
          show({ proposal, id: uid() });
        }}
      />
      <Button ui={ui} secondary label={t("s16.common.cancel")} onPress={close} />
    </View>
  );
}
/** An explicit membership change or selected share always goes through a server preview and a separate confirmation. */
export function Groups(props: PanelProps & { bots: ClientBot[] }) {
  const { ui, bots, go } = props,
    t = ui.t,
    [editing, edit] = useState<BotGroup | "new">();
  const canEdit = bots.some((b) => b.state === "active");
  return (
    <>
      <UiText ui={ui} style={ui.styles.message} accessibilityRole="header">
        {t("s16.groups.title")}
      </UiText>
      {editing && canEdit ? (
        <Editor {...props} {...(editing === "new" ? {} : { group: editing })} close={() => edit(undefined)} />
      ) : (
        <Read {...props} identity="groups" load={(c, s) => c.groups(s)}>
          {(groups) => (
            <>
              {groups
                .filter((g) => !g.archived)
                .map((g) => (
                  <View key={g.id} style={ui.styles.card}>
                    <Item ui={ui} name="bots" label={g.name} onPress={() => go("chats", g.id)} />
                    <UiText ui={ui}>
                      {t("s16.groups.lead")} · {bots.find((b) => b.id === g.lead)?.name || g.lead}
                    </UiText>
                    {canEdit && <Button ui={ui} secondary label={t("s16.bots.edit")} onPress={() => edit(g)} />}
                  </View>
                ))}
              {canEdit && <Button ui={ui} secondary label={t("s16.groups.new")} onPress={() => edit("new")} />}
            </>
          )}
        </Read>
      )}
    </>
  );
}
