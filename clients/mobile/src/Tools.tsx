import { Groups } from "./Groups";
import { useState } from "react";
import { View } from "react-native";
import type {
  ClientBot,
  ClientBotDraft,
  ClientBotProposal,
  ClientConnectionCommand,
  ClientSource,
  ClientToolClass,
} from "../../../src/s16/client";
import { Action, Field, Read, uid } from "./Controls";
import { Button, Item, UiText } from "./ui";
import type { LibraryProps } from "./Library";

function Proposal(props: LibraryProps & { proposal: ClientBotProposal }) {
  const { ui, session, proposal: p, go } = props,
    t = ui.t;
  const decide = async (accept: boolean) => {
    const base = { contract: "s16-bot-command/v1" as const, requestId: uid(), proposalId: p.id };
    const receipt = await session.perform((c, s) =>
      c.botCommand(accept ? { ...base, kind: "bot.accept", proposalHash: p.proposalHash } : { ...base, kind: "bot.dismiss" }, s),
    );
    go("bots", receipt.bot?.id);
  };
  return (
    <View style={ui.styles.card}>
      <UiText ui={ui} style={ui.styles.message}>
        {t("s16.bots.review")} · {p.draft.name}
      </UiText>
      <UiText ui={ui}>{p.draft.responsibility}</UiText>
      <UiText ui={ui} selectable>
        {JSON.stringify(
          { settings: p.draft, resources: p.resources, missing: p.missing, change: p.edit, policyRevision: p.policyRevision },
          null,
          2,
        )}
      </UiText>
      <Action {...props} secondary={false} label={t(p.edit ? "s16.bots.save" : "s16.bots.accept")} act={() => decide(true)} />
      <Action {...props} label={t("s16.bots.dismiss")} act={() => decide(false)} />
    </View>
  );
}
function BotForm(props: LibraryProps & { bot: ClientBot | undefined }) {
  const { bot, session, ui } = props,
    t = ui.t;
  const [name, set] = useState(bot?.name ?? ""),
    [role, write] = useState(bot?.responsibility ?? ""),
    [copy, toggle] = useState(false),
    [proposal, show] = useState<ClientBotProposal>();
  const [memory, remember] = useState(bot?.memory ?? true),
    [assignments, assign] = useState(bot?.assignments ?? false);
  if (proposal) return <Proposal {...props} proposal={proposal} />;
  return (
    <View style={ui.styles.card}>
      {bot && (
        <Item
          ui={ui}
          selected={copy}
          label={t("s16.bots.duplicate")}
          onPress={() => {
            toggle(!copy);
            set(copy ? bot.name : "");
          }}
        />
      )}
      <Field ui={ui} label={t("s16.bots.name")} value={name} set={set} />
      {!copy && (
        <>
          <Field ui={ui} label={t("s16.bots.responsibility")} multi value={role} set={write} />
          <Item ui={ui} label={t("s16.bots.memory")} selected={memory} onPress={() => remember(!memory)} />
          <Item ui={ui} label={t("s16.bots.assignments")} selected={assignments} onPress={() => assign(!assignments)} />
        </>
      )}
      <Action
        {...props}
        disabled={!name.trim() || (!copy && !role.trim())}
        label={t("s16.bots.review")}
        act={async () => {
          const draft: ClientBotDraft = {
            contract: "s16-bot-draft/v1",
            name: name.trim(),
            responsibility: role,
            assignments,
            selection: bot?.selection ?? null,
            excluded: bot?.excluded ?? [],
            memory,
            ...(bot?.picture ? { picture: bot.picture } : {}),
          };
          show(
            await session.perform((c, s) =>
              bot
                ? copy
                  ? c.duplicateBot(bot.id, name.trim(), s)
                  : c.proposeBotEdit(bot.id, bot.revision, draft)
                : c.proposeBot(draft, s),
            ),
          );
        }}
      />
    </View>
  );
}
/** Roster, exact proposal review, conversation binding and archive impact. */
export function Bots(props: LibraryProps) {
  const { ui, session, go, id } = props,
    t = ui.t,
    [editing, edit] = useState(false),
    [archive, confirm] = useState(false);
  if (id)
    return (
      <Read {...props} identity={id} load={(c, s) => c.bot(id, s)}>
        {({ bot, conversations, impact }) => {
          const name = bot.name || t("s16.chat.title");
          return (
            <>
              <UiText ui={ui} style={ui.styles.message}>
                {name}
              </UiText>
              <UiText ui={ui}>{bot.responsibility}</UiText>
              {bot.state === "active" && (
                <>
                  <Action
                    {...props}
                    secondary={false}
                    label={t("s16.bots.chat")}
                    act={async () => {
                      const conversationId = uid();
                      await session.perform((c, s) =>
                        c.botCommand(
                          {
                            contract: "s16-bot-command/v1",
                            requestId: uid(),
                            kind: "conversation.bind",
                            botId: id,
                            conversationId,
                          },
                          s,
                        ),
                      );
                      go("chats", conversationId);
                    }}
                  />
                  <Button
                    ui={ui}
                    secondary
                    label={t("s16.bots.edit") + " · " + t("s16.bots.duplicate")}
                    onPress={() => edit(!editing)}
                  />
                  {editing && <BotForm {...props} bot={bot} />}
                </>
              )}
              {conversations.map((c) => (
                <Item
                  key={c.conversationId}
                  ui={ui}
                  name="chat"
                  label={c.firstMessage || name}
                  onPress={() => go("chats", c.conversationId)}
                />
              ))}
              {!bot.main &&
                (archive || bot.state === "archived" ? (
                  <View style={ui.styles.card}>
                    {archive && (
                      <>
                        <UiText ui={ui}>{t("s16.bots.archiveBody", { name })}</UiText>
                        <UiText ui={ui}>{t("s16.bots.archiveRunning", { n: impact.running.length })}</UiText>
                        <UiText ui={ui}>{impact.routines.map((r) => r.name).join(", ")}</UiText>
                      </>
                    )}
                    <Action
                      {...props}
                      label={t(archive ? "s16.bots.archive" : "s16.bots.restore")}
                      act={async () => {
                        await session.perform((c, s) =>
                          c.botCommand(
                            {
                              contract: "s16-bot-command/v1",
                              requestId: uid(),
                              kind: archive ? "bot.archive" : "bot.restore",
                              botId: id,
                              expectedRevision: bot.revision,
                            },
                            s,
                          ),
                        );
                        go("bots");
                      }}
                    />
                  </View>
                ) : (
                  <Button ui={ui} secondary label={t("s16.bots.archiveTitle", { name })} onPress={() => confirm(true)} />
                ))}
            </>
          );
        }}
      </Read>
    );
  return (
    <Read {...props} identity="bots" load={(c, s) => c.bots(s)}>
      {(data) => (
        <>
          {data.creation.available && <Button ui={ui} label={t("s16.bots.new")} onPress={() => edit(!editing)} />}
          {editing && <BotForm {...props} bot={undefined} />}
          {data.proposals
            .filter((p) => p.state === "pending")
            .map((p) => (
              <Proposal key={p.id} {...props} proposal={p} />
            ))}
          {data.bots.map((bot) => (
            <Item
              key={bot.id}
              ui={ui}
              name="bots"
              label={(bot.name || t("s16.chat.title")) + (bot.state === "archived" ? " · " + t("s16.bots.archived") : "")}
              onPress={() => go("bots", bot.id)}
            />
          ))}
          {data.groupsAvailable && <Groups {...props} bots={data.bots} />}
        </>
      )}
    </Read>
  );
}
/** Read an immutable package and its files. Only instruction-only packages can be enabled here. */
export function Skills(props: LibraryProps) {
  const { id, go, ui, session } = props,
    t = ui.t;
  const [url, set] = useState(""),
    [file, open] = useState(""),
    [revoke, confirm] = useState(false);
  if (id)
    return (
      <Read {...props} identity={id} load={(c, s) => c.skill(id, s)}>
        {(data) => {
          const pkg = data.candidate ?? data.active,
            record = data.record;
          const bot = session.projection.bootstrap!.bots?.find((b) => b.main);
          return pkg ? (
            <View style={ui.styles.card}>
              <UiText ui={ui} style={ui.styles.message}>
                {pkg.name} · {record.state}
              </UiText>
              <UiText ui={ui}>{pkg.description}</UiText>
              <UiText ui={ui} selectable style={ui.styles.muted}>
                {pkg.pin}
              </UiText>
              {pkg.files.map((f) => (
                <Item key={f.path} ui={ui} name="file" label={f.path} onPress={() => open(f.path)} />
              ))}
              {!!file && (
                <Read {...props} identity={file} load={(c, s) => c.skillFile(id, pkg.pin, file, s)}>
                  {(f) => (
                    <UiText ui={ui} selectable style={ui.styles.payload}>
                      {new TextDecoder().decode(Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0)))}
                    </UiText>
                  )}
                </Read>
              )}
              {record.state !== "revoked" && (
                <>
                  {data.candidate && bot && !pkg.dependencies.length && !pkg.scripts.length && (
                    <Read {...props} identity={pkg.pin} load={(c, s) => c.skillRecipients(id, pkg.pin, {}, s)}>
                      {(sharing) => (
                        <>
                          <UiText ui={ui}>
                            {t("s16.skills.recipients")} · {sharing.recipients.map((r) => r.id).join(", ")}
                          </UiText>
                          <Action
                            {...props}
                            label={t("s16.skills.confirm") + " · " + (bot.name || t("s16.chat.title"))}
                            act={async () => {
                              await session.perform((c, s) =>
                                c.skillCommand(
                                  {
                                    contract: "s16-skill-command/v1",
                                    requestId: uid(),
                                    kind: "skill.review",
                                    skillId: id,
                                    expectedRevision: record.revision,
                                    pin: pkg.pin,
                                    recipientsHash: sharing.hash,
                                    availability: { kind: "bots", botIds: [bot.id] },
                                    executable: false,
                                    dependencies: {},
                                  },
                                  s,
                                ),
                              );
                              await session.restore();
                            }}
                          />
                        </>
                      )}
                    </Read>
                  )}
                  {revoke ? (
                    <>
                      <UiText ui={ui}>{t("s16.skills.revokeNote")}</UiText>
                      <Action
                        {...props}
                        label={t("s16.skills.revoke")}
                        act={async () => {
                          await session.perform((c, s) =>
                            c.skillCommand(
                              {
                                contract: "s16-skill-command/v1",
                                requestId: uid(),
                                kind: "skill.revoke",
                                skillId: id,
                                expectedRevision: record.revision,
                              },
                              s,
                            ),
                          );
                          go("skills");
                        }}
                      />
                    </>
                  ) : (
                    <Button ui={ui} secondary label={t("s16.skills.revoke")} onPress={() => confirm(true)} />
                  )}
                </>
              )}
            </View>
          ) : (
            <UiText ui={ui}>{t("s16.skills.revokedNote")}</UiText>
          );
        }}
      </Read>
    );
  return (
    <>
      <UiText ui={ui}>{t("s16.skills.lead")}</UiText>
      <Read {...props} identity="skills" load={(c, s) => c.skills(s)}>
        {(data) => (
          <>
            {!data.items.length && <UiText ui={ui}>{t("s16.skills.empty")}</UiText>}
            {data.items.map((item) => (
              <Item
                key={item.record.id}
                ui={ui}
                name="spark"
                label={item.name + " · " + item.record.state}
                onPress={() => go("skills", item.record.id)}
              />
            ))}
          </>
        )}
      </Read>
      <Field ui={ui} label={t("s16.skills.url")} value={url} set={set} />
      <Action
        {...props}
        label={t("s16.skills.inspect")}
        disabled={!url.trim()}
        act={async () => {
          const receipt = await session.perform((c, s) =>
            c.skillCommand(
              {
                contract: "s16-skill-command/v1",
                requestId: uid(),
                kind: "skill.import",
                input: { kind: "github", url: url.trim() },
              },
              s,
            ),
          );
          go("skills", receipt.skillId);
        }}
      />
    </>
  );
}
function Source(props: LibraryProps & { source: ClientSource; run(cmd: ClientConnectionCommand): Promise<void> }) {
  const { ui, source, run } = props,
    t = ui.t,
    [review, toggle] = useState(false),
    [remove, confirm] = useState(false);
  const [choices, set] = useState<Record<string, ClientToolClass>>(() =>
    Object.fromEntries(source.tools.map((tool) => [tool.name, tool.decision ?? tool.suggested])),
  );
  const base = { contract: "s16-connection-command/v1" as const, sourceId: source.id, expectedRevision: source.revision };
  return (
    <View style={ui.styles.card}>
      <UiText ui={ui} style={ui.styles.message}>
        {source.label}
      </UiText>
      <UiText ui={ui}>
        {source.state} · {source.endpoint}
      </UiText>
      {source.catalogHash && !!source.tools.length && (
        <Button ui={ui} secondary label={t("s16.connections.review")} onPress={() => toggle(!review)} />
      )}
      {review && (
        <>
          <UiText ui={ui}>{t("s16.connections.reviewLead")}</UiText>
          {source.tools.map((tool) => (
            <View key={tool.name}>
              <UiText ui={ui} style={ui.styles.message}>
                {tool.name}
              </UiText>
              <UiText ui={ui}>{tool.description}</UiText>
              {tool.allowed.map((k) => (
                <Item
                  ui={ui}
                  key={k}
                  selected={choices[tool.name] === k}
                  label={t(`s16.connections.class.${k}`)}
                  onPress={() => set({ ...choices, [tool.name]: k })}
                />
              ))}
            </View>
          ))}
          <Action
            {...props}
            label={t("s16.connections.confirm")}
            act={() =>
              run({ ...base, requestId: uid(), kind: "source.review", catalogHash: source.catalogHash!, decisions: choices })
            }
          />
        </>
      )}
      <Action
        {...props}
        label={t("s16.connections.refresh")}
        act={() => run({ ...base, requestId: uid(), kind: "source.refresh" })}
      />
      {remove ? (
        <>
          <UiText ui={ui}>{t("s16.connections.removeConfirm", { name: source.label })}</UiText>
          <Action
            {...props}
            label={t("s16.connections.remove")}
            act={() => run({ ...base, requestId: uid(), kind: "source.remove" })}
          />
        </>
      ) : (
        <Button ui={ui} compact secondary label={t("s16.connections.remove")} onPress={() => confirm(true)} />
      )}
    </View>
  );
}
/** Discovery and review are distinct. Never request account secrets through the composer. */
export function Connections(props: LibraryProps) {
  const { session, ui } = props,
    t = ui.t,
    [list, toggle] = useState(false),
    [label, name] = useState(""),
    [endpoint, set] = useState(""),
    [document, write] = useState(""),
    [kind, choose] = useState<"mcp" | "graphql" | "openapi">("mcp");
  const run = async (command: ClientConnectionCommand) => {
    await session.perform((c, s) => c.connectionCommand(command, s));
    await session.restore();
  };
  const add = (app?: string) =>
    run({
      contract: "s16-connection-command/v1",
      requestId: uid(),
      kind: "source.add",
      sourceKind: app ? "mcp" : kind,
      label: app ?? label,
      endpoint: app ? "https://codex-apps.invalid/" + app : endpoint,
      document: app || kind === "mcp" ? null : document,
      origin: null,
      auth: { kind: "none" },
    });
  return (
    <Read {...props} identity="connections" load={(c, s) => c.connections(s)}>
      {(view) => (
        <>
          {view.codexApps && (
            <>
              <UiText ui={ui}>{t("s16.connections.codexHelp")}</UiText>
              <Button ui={ui} label={t("s16.connections.codexList")} onPress={() => toggle(!list)} />
              {list && (
                <Read {...props} identity="apps" load={(c, s) => c.codexApps(s)}>
                  {(apps) => (
                    <>
                      {apps.map((app) => (
                        <Action
                          key={app.name}
                          {...props}
                          label={app.name + " · " + app.tools}
                          disabled={view.sources.some((item) => item.endpoint === "https://codex-apps.invalid/" + app.name)}
                          act={() => add(app.name)}
                        />
                      ))}
                    </>
                  )}
                </Read>
              )}
            </>
          )}
          {!view.sources.length && <UiText ui={ui}>{t("s16.connections.sources.empty")}</UiText>}
          {view.sources.map((source) => (
            <Source key={source.id} {...props} source={source} run={run} />
          ))}
          <View style={ui.styles.card}>
            {(["mcp", "openapi", "graphql"] as const).map((k) => (
              <Item ui={ui} key={k} label={k.toUpperCase()} selected={kind === k} onPress={() => choose(k)} />
            ))}
            <Field ui={ui} label={t("s16.connections.label")} value={label} set={name} />
            <Field ui={ui} label={t("s16.connections.endpoint")} value={endpoint} set={set} />
            {kind !== "mcp" && <Field ui={ui} multi label={t(`s16.connections.document.${kind}`)} value={document} set={write} />}
            <Action
              {...props}
              label={t("s16.connections.add")}
              disabled={!label.trim() || !endpoint.startsWith("https://")}
              act={() => add()}
            />
          </View>
        </>
      )}
    </Read>
  );
}
