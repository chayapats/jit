import type React from "react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useWindowDimensions, ActivityIndicator, Keyboard, Pressable, ScrollView, TextInput, View } from "react-native";
import WebView from "react-native-webview";
import { cardFacts } from "../../../src/s16/client/action-card";
import { JitClientError, type ClientSnapshot } from "../../../src/s16/client";
import type { ActionSlip } from "../../../src/s15/policy";
import type { FileArtifact } from "../../../src/s16/files/types";
import type { MobileSession } from "../../../src/s16/mobile/session";
import { MobileCommands, type MobilePending } from "../../../src/s16/mobile/commands";
import { checkMobileIntent, mobileIntent, MobileDrafts } from "../../../src/s16/mobile/drafts";
import { recoverMobileCommand } from "../../../src/s16/mobile/recovery";
import { NativeFiles } from "./files";
import type { MobileVoice } from "../../../src/s16/mobile/voice";
import { usePlayback } from "./Playback";
import { VoiceControls } from "./Voice";
import { BrowserCard } from "./BrowserCard";
import { Reply } from "./Reply";
import { Action, uid, WorkControl } from "./Controls";
import { suggestedChoice } from "../../../src/s16/client/reasoning";
import { chatEfforts, modelName, effortName, type ChatChoice } from "../../../src/s16/client/chat-models";
import { reportDefault } from "../../../src/s16/client/report";
import type { Go } from "./Shell";
import { Button, Icon, Item, Tool, UiText, type Ui } from "./ui";

import { mobileStatus, mobileWorkStatus } from "../../../src/s16/mobile/status";

/** Complete immutable payload remains readable; only these current, explicit in-chat presses can decide. */
function ExactCard({
  ui,
  session,
  commands,
  slip,
  onFailure,
}: {
  ui: Ui;
  session: MobileSession;
  commands: MobileCommands;
  slip: ActionSlip;
  onFailure(error: unknown): void;
}) {
  const facts = cardFacts(slip),
    lock = useRef(false),
    [busy, setBusy] = useState(false),
    [expanded, setExpanded] = useState(!facts.known),
    [done, setDone] = useState(false);
  const press = async (decision: "approve" | "deny") => {
    if (lock.current || done) return;
    lock.current = true;
    setBusy(true);
    try {
      await commands.decide(session.projection.conversationId!, slip, decision);
      setDone(true);
      await session.poll();
    } catch (error) {
      onFailure(error);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const fields = [
    [ui.t("s16.card.to"), facts.to.join(", ")],
    [ui.t("s16.card.cc"), facts.cc.join(", ")],
    [ui.t("s16.card.bcc"), facts.bcc.join(", ")],
    [ui.t("s16.card.subject"), facts.subject],
    [ui.t("s16.card.amount"), facts.amount],
    [ui.t("s16.card.target"), facts.target],
    [ui.t("s16.card.request"), facts.request],
    ...facts.rows.map(([key, value]) => [ui.t(`s16.card.row.${key}`), value]),
    ...facts.requestFields.map((field) => [
      ui.t(field.source === "query" ? "s16.card.queryField" : "s16.card.formField", { field: field.name }),
      field.value,
    ]),
    ...(!facts.to.length
      ? [[ui.t("s16.card.recipients"), slip.action.recipients.map((recipient) => recipient.id).join(", ")]]
      : []),
  ];
  return (
    <View style={ui.styles.card}>
      <UiText ui={ui} accessibilityRole="header" style={ui.styles.message}>
        {ui.t(`s16.card.title.${facts.kind}`)}
      </UiText>
      <UiText ui={ui}>
        {ui.t(
          slip.reasonCode === "production_approval_required"
            ? "s16.card.why.production"
            : slip.reasonCode === "egress_approval_required"
              ? "s16.card.why.egress"
              : facts.firstShare.length
                ? "s16.card.why.firstShare"
                : "s16.card.why.required",
        )}
      </UiText>
      {fields
        .filter(([, value]) => value !== null && value !== "")
        .map(([label, value], index) => (
          <View key={index}>
            <UiText ui={ui} style={ui.styles.muted}>
              {label}
            </UiText>
            <UiText ui={ui} selectable>
              {value}
            </UiText>
          </View>
        ))}
      {!!facts.body && (
        <UiText ui={ui} selectable accessibilityLabel={ui.t("s16.card.body")}>
          {facts.body}
        </UiText>
      )}
      <Button ui={ui} secondary label={ui.t("s16.card.allFields")} onPress={() => setExpanded((value) => !value)} />
      {expanded && (
        <UiText ui={ui} selectable style={ui.styles.payload}>
          {facts.payloadText || ui.t("s16.card.cannotApprove")}
        </UiText>
      )}
      <UiText ui={ui} style={ui.styles.muted}>
        {ui.t("s16.card.once")}
      </UiText>
      {slip.canApprove ? (
        <Button
          ui={ui}
          label={ui.t(busy ? "s16.card.working" : "s16.card.approve")}
          disabled={busy || done}
          onPress={() => {
            void press("approve");
          }}
        />
      ) : (
        <UiText ui={ui}>{ui.t("s16.card.cannotApprove")}</UiText>
      )}
      <Button
        ui={ui}
        secondary
        label={ui.t("s16.card.decline")}
        disabled={busy || done}
        onPress={() => {
          void press("deny");
        }}
      />
    </View>
  );
}

/** HTML has no authenticated URL, JS/bridge, persistence, navigation, external resource or file capability. */
export function NativePreview({
  ui,
  session,
  artifact,
  html,
  onFailure,
}: {
  ui: Ui;
  session: MobileSession;
  artifact: FileArtifact;
  html: boolean;
  onFailure(error: unknown): void;
}) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let live = true,
      reading = false;
    const load = async () => {
      if (reading) return;
      reading = true;
      try {
        const bytes = await session.perform((client, signal) => client.artifactBytes(artifact, signal));
        if (live) setText(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      } catch (error) {
        if (live) {
          setText(null);
          onFailure(error);
        }
      } finally {
        reading = false;
      }
    };
    void load();
    const timer = setInterval(() => {
      void load();
    }, 4000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [session, artifact.id, artifact.sha256]);
  if (text === null) return <ActivityIndicator accessibilityLabel={ui.t("s16.common.loading")} color={ui.colors.accent} />;
  if (artifact.mime !== "text/html")
    return (
      <UiText ui={ui} selectable>
        {text}
      </UiText>
    );
  if (!html) return <UiText ui={ui}>{ui.t("s16.artifact.previewUnavailable")}</UiText>;
  const policy =
    "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";
  return (
    <View>
      <WebView
        accessibilityLabel={ui.t("s16.artifact.htmlFrame", { name: artifact.name })}
        style={ui.styles.preview}
        source={{
          html: `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"></head><body>${text}</body></html>`,
          baseUrl: "about:blank",
        }}
        originWhitelist={["about:blank"]}
        onShouldStartLoadWithRequest={(request) => request.url === "about:blank"}
        javaScriptEnabled={false}
        domStorageEnabled={false}
        incognito
        cacheEnabled={false}
        sharedCookiesEnabled={false}
        thirdPartyCookiesEnabled={false}
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        mixedContentMode="never"
        setSupportMultipleWindows
        onOpenWindow={() => {}}
        onFileDownload={() => {}}
        allowsLinkPreview={false}
        dataDetectorTypes="none"
        webviewDebuggingEnabled={false}
        mediaPlaybackRequiresUserAction
        allowsInlineMediaPlayback={false}
        allowsAirPlayForMediaPlayback={false}
        allowsBackForwardNavigationGestures={false}
      />
      <UiText ui={ui} style={ui.styles.muted}>
        {ui.t("s16.artifact.htmlSandboxed")}
      </UiText>
    </View>
  );
}

/** Current protected conversation, real file receipts and immutable command recovery. The transcript scrolls above a docked composer. */
export function Conversation({
  ui,
  session,
  snapshot,
  commands,
  drafts,
  files,
  voice,
  choice,
  setChoice,
  positions,
  go,
  onFailure,
}: {
  ui: Ui;
  session: MobileSession;
  snapshot: ClientSnapshot;
  commands: MobileCommands;
  drafts: MobileDrafts;
  files: NativeFiles;
  voice: MobileVoice;
  choice: ChatChoice | undefined;
  setChoice(value: ChatChoice | null): void;
  positions: Map<string, number>;
  go: Go;
  onFailure(error: unknown): void;
}) {
  const transcript = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const intent = mobileIntent(session),
    conversation = intent.conversationId;
  const uploadCapability = session.projection.bootstrap?.capabilities.uploads,
    creationLookup = uploadCapability?.available && uploadCapability.creationLookup === "s16-upload-creation/v1";
  const subscribe = useCallback((listener: () => void) => drafts.subscribe(listener), [drafts]);
  const read = useCallback(() => drafts.get(intent.scope, conversation), [drafts, intent.scope, conversation]);
  const voiceSubscribe = useCallback((listener: () => void) => voice.subscribe(listener), [voice]),
    voiceRead = useCallback(() => voice.projection, [voice]);
  const voiceState = useSyncExternalStore(voiceSubscribe, voiceRead, voiceRead);
  const draft = useSyncExternalStore(subscribe, read, read),
    lock = useRef(false),
    [busy, setBusy] = useState(false),
    [pending, setPending] = useState<readonly MobilePending[] | null>(null),
    [preview, setPreview] = useState<string | null>(null),
    [absent, setAbsent] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void commands.pending().then((value) => {
      if (!live) return;
      const entries = value.filter((entry) => entry.conversationId === conversation);
      setPending(entries);
      // Foreground and process recovery may only read the original receipt.
      if (entries[0]) void run(() => recover(entries[0]!));
    }, onFailure);
    return () => {
      live = false;
    };
  }, [commands, conversation, intent.scope]);
  const run = async (operation: () => Promise<unknown>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await operation();
    } catch (error) {
      onFailure(error);
      if (session.projection.phase === "ready")
        void commands
          .pending()
          .then((entries) => setPending(entries.filter((item) => item.conversationId === conversation)), onFailure);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const boot = session.projection.bootstrap!,
    capability = boot.capabilities,
    chat = capability.harnessChat,
    rows = snapshot.conversation.rows,
    t = ui.t;
  const playback = usePlayback(session, snapshot, !!capability.voice?.available && !voiceState.busy);
  const [picker, setPicker] = useState(false),
    [web, setWeb] = useState(false),
    [voiceOpen, showVoice] = useState(false),
    [focused, setFocused] = useState(false);
  const position = positions.get(conversation),
    follow = useRef(position === undefined);
  const bot = boot.bots?.find((b) => b.id === snapshot.botId) ?? boot.bots?.find((b) => b.main);
  const name = snapshot.groupName || bot?.name || t("s16.chat.title");
  const models = chat?.choices ?? [],
    selectable = chat?.textOnly || (chat?.assistant && bot?.main && !bot.pinned && !snapshot.groupName);
  const adaptive = chat?.assistant && chat.workspace;
  const auto = adaptive && !choice;
  const picked =
    (adaptive ? suggestedChoice(models, choice, draft.text, draft.files.length, rows.at(-1)?.state === "partial")
      : choice ?? rows.findLast((row) => row.choice)?.choice) ??
    (models[0] ? { model: models[0].model, effort: models[0].efforts[0]! } : undefined);
  const selected = models.find((m) => m.model === picked?.model),
    valid = selected && picked && selected.efforts.includes(picked.effort);
  const mode = chatEfforts.find((e) => e === picked?.effort);
  const account = capability.codexAccount?.state,
    needsAccount = !!chat && !!account && account !== "connected";
  const empty = !rows.length,
    locked = busy || voiceState.busy || pending === null || !!pending.length || bot?.state === "archived";
  const steer =
    capability.liveSteering &&
    !draft.files.length &&
    !pending?.length &&
    rows.findLast((row) => row.progress.active && (!row.control || row.control.state === "available") && row.state !== "stopped");
  const disabled =
    locked ||
    (web && (!selectable || !chat?.assistant || !!steer || draft.text.length > 280 || !!draft.files.length)) ||
    (!draft.text.trim() && !draft.files.length) ||
    draft.files.some((file) => file.phase !== "ready") ||
    !!(selectable && models.length && !valid && !steer);
  async function send() {
    if (disabled || voice.projection.busy) return;
    await run(async () => {
      checkMobileIntent(intent);
      if (steer || commands.steering(conversation)) {
        await commands.steer(conversation, steer ? steer.requestId : null, draft.text);
      } else {
        if (chat?.textOnly || chat?.assistant) {
          const current = await session.perform((client, signal) => client.codexAccount(undefined, signal));
          checkMobileIntent(intent);
          if (
            current.state !== "connected" ||
            (chat.assistant && !current.workspace && (draft.files.length || snapshot.groupName || (bot && !bot.main)))
          ) {
            go("account");
            return;
          }
          if (
            selectable &&
            (!picked || !current.choices?.some((m) => m.model === picked.model && m.efforts.includes(picked.effort)))
          ) {
            await session.poll();
            setPicker(true);
            return;
          }
        }
        let text = draft.text;
        if (chat?.assistant && !text.trim() && draft.files.length) {
          const method =
            capability.skills?.available && bot?.main && !snapshot.groupName
              ? await session.perform((c, s) => reportDefault(c, bot.id, t, s))
              : null;
          text = method ?? t("s16.report.summarize");
        }
        checkMobileIntent(intent);
        if (drafts.get(intent.scope, conversation) !== draft) return;
        await commands.send(
          conversation,
          text,
          draft.files.map((file) => ({ id: file.receipt!.id, sha256: file.receipt!.sha256 })),
          selectable ? picked : undefined,
          web,
        );
      }
      checkMobileIntent(intent);
      follow.current = true;
      setWeb(false);
      Keyboard.dismiss();
      drafts.change(intent, () => ({ text: "", files: [] }));
      setPending([]);
      await session.poll();
    });
  }
  async function recover(entry: MobilePending) {
    try {
      await recoverMobileCommand(commands, drafts, intent, entry);
      setPending((await commands.pending()).filter((item) => item.conversationId === conversation));
      setAbsent(null);
      await session.poll();
    } catch (error) {
      if (error instanceof JitClientError && error.status === 404) setAbsent(entry.requestId);
      else throw error;
    }
  }
  const retrySteer = commands.steering(conversation);
  const { height, width, fontScale } = useWindowDimensions();
  const centered =
    height >= 610 &&
    fontScale < 1.55 &&
    empty &&
    !web &&
    !focused &&
    !draft.files.length &&
    !pending?.length &&
    !voiceState.busy &&
    !needsAccount;
  return (
    <View
      style={[ui.styles.fill, centered && { justifyContent: "center", paddingBottom: Math.min(width * 0.28, height * 0.13) }]}
    >
      <ScrollView
        accessibilityElementsHidden={picker}
        importantForAccessibility={picker ? "no-hide-descendants" : "auto"}
        ref={transcript}
        keyboardDismissMode="interactive"
        style={centered ? { flexGrow: 0 } : ui.styles.fill}
        keyboardShouldPersistTaps="handled"
        contentOffset={{ x: 0, y: position ?? 0 }}
        onScroll={({ nativeEvent: e }) => {
          follow.current = e.contentSize.height - e.contentOffset.y - e.layoutMeasurement.height < 40;
          if (follow.current) positions.delete(conversation);
          else positions.set(conversation, Math.max(0, e.contentOffset.y));
        }}
        scrollEventThrottle={64}
        contentContainerStyle={[
          ui.styles.content,
          empty && { alignItems: "center", justifyContent: "center", paddingBottom: 16, flexGrow: 1 },
        ]}
        onContentSizeChange={() => {
          if (follow.current && !empty) transcript.current?.scrollToEnd({ animated: false });
        }}
      >
        {empty && (
          <>
            <View style={{ transform: [{ rotate: "-8deg" }] }}>
              <Icon ui={ui} name="bloom" size={focused ? 38 : 58} />
            </View>
            <UiText
              ui={ui}
              accessibilityRole="header"
              style={[ui.styles.title, { textAlign: "center", fontSize: 24, marginTop: -8 }]}
            >
              {t(needsAccount ? "s16.start.welcome" : "s16.chat.empty")}
            </UiText>
          </>
        )}
        {needsAccount && (
          <>
            <UiText ui={ui}>{t(account === "signedOut" ? "s16.codex.welcome" : "s16.codex.resume")}</UiText>
            <Button ui={ui} label={t("s16.codex.manage")} onPress={() => go("account")} />
          </>
        )}
        {rows
          .filter(
            (row) =>
              !row.decision ||
              !rows.some(
                (original) =>
                  original !== row &&
                  original.slips.some(
                    (slip) =>
                      slip.action.id === row.decision!.action.id &&
                      slip.action.revision === row.decision!.action.revision &&
                      slip.action.actionHash === row.decision!.action.actionHash &&
                      slip.state === "denied",
                  ),
              ),
          )
          .map((row) => (
            <View key={row.requestId} style={ui.styles.turn}>
              {!row.decision && (!!row.ownerMessage || !!row.files?.inputs.length) && (
                <View style={ui.styles.bubble}>
                  {!!row.ownerMessage && (
                    <UiText ui={ui} selectable>
                      {row.ownerMessage}
                    </UiText>
                  )}
                  {row.files?.inputs.map((file) => (
                    <UiText ui={ui} key={file.id} style={ui.styles.muted}>
                      {file.name} · {file.bytes.toLocaleString(ui.locale)} bytes
                    </UiText>
                  ))}
                </View>
              )}
              <View style={ui.styles.reply}>
                <View style={ui.styles.status}>
                  <Icon ui={ui} name="bloom" size={28} />
                  <UiText ui={ui} style={ui.styles.message}>
                    {name}
                  </UiText>
                  {!row.result && (
                    <UiText ui={ui} style={[ui.styles.muted, { flexShrink: 1 }]}>
                      {t(mobileStatus(row))}
                    </UiText>
                  )}
                </View>
                {row.result && (
                  <Reply ui={ui} go={go} session={session} onFailure={onFailure} row={row} last={row === rows.at(-1)} />
                )}
                {capability.voice?.available && playback.available && row.result && (
                  <>
                    <Button
                      ui={ui}
                      secondary
                      compact
                      label={t(playback.active === row.requestId ? "s16.voice.interrupt" : "s16.voice.listen")}
                      disabled={voiceState.busy || !!(playback.active && playback.active !== row.requestId)}
                      onPress={() => void playback.play(row)}
                    />
                    {playback.failed === row.requestId && <UiText ui={ui}>{t("s16.voice.unavailable")}</UiText>}
                  </>
                )}
                {row.steers.map((item) => (
                  <View key={item.id} style={ui.styles.bubble}>
                    <UiText ui={ui}>{item.text}</UiText>
                    <UiText ui={ui} style={ui.styles.muted}>
                      {t(`s16.steer.${item.state}`)}
                    </UiText>
                  </View>
                ))}
                {chat &&
                  !row.decision &&
                  !row.slips.length &&
                  row.ownerMessage &&
                  !row.result &&
                  !row.progress.active &&
                  !row.needsYou &&
                  !locked &&
                  !steer &&
                  !draft.text &&
                  !draft.files.length &&
                  !web &&
                  !retrySteer && (
                    <Button
                      ui={ui}
                      secondary
                      compact
                      label={t("s16.harness.restore")}
                      onPress={() => drafts.change(intent, (d) => ({ ...d, text: row.ownerMessage }))}
                    />
                  )}
                {row.responderId && row.question && <UiText ui={ui}>{t("s16.groups.address")}</UiText>}
                {row.serviceNotice && (
                  <UiText ui={ui}>
                    {t(
                      row.serviceNotice === "desktop_incomplete"
                        ? "s16.assistant.retry"
                        : row.serviceNotice === "desktop_unavailable"
                          ? "s16.assistant.unconnected"
                          : "s16.harness.incomplete",
                    )}
                  </UiText>
                )}
                {row.needsYou && !row.needsYou.slip && (
                  <UiText ui={ui}>
                    {t(row.state === "unknown" ? "s16.assistant.unknown" : "s16.chat.hold")} · {row.needsYou.code}
                  </UiText>
                )}
                {row.children?.map((child) => (
                  <Item
                    key={child.requestId}
                    ui={ui}
                    name="bots"
                    label={child.task + " · " + t(mobileWorkStatus(child.state))}
                    onPress={() => go("chats", child.conversationId)}
                  />
                ))}
                <WorkControl ui={ui} session={session} row={row} onFailure={onFailure} />
                {capability.exactDecisions &&
                  row.slips
                    .filter((slip) => slip.state === "pending")
                    .map((slip) => (
                      <ExactCard
                        key={`${slip.action.id}:${slip.action.revision}:${slip.action.actionHash}`}
                        ui={ui}
                        session={session}
                        commands={commands}
                        slip={slip}
                        onFailure={onFailure}
                      />
                    ))}
                {row.files?.artifacts.map((artifact) => (
                  <View key={artifact.id} style={ui.styles.card}>
                    <UiText ui={ui} style={ui.styles.message}>
                      {artifact.name}
                    </UiText>
                    <UiText ui={ui} selectable style={ui.styles.muted}>
                      {artifact.sha256}
                    </UiText>
                    <Button
                      ui={ui}
                      secondary
                      label={ui.t("s16.artifact.preview", { name: artifact.name })}
                      onPress={() => setPreview((current) => (current === artifact.id ? null : artifact.id))}
                    />
                    {preview === artifact.id && (
                      <NativePreview
                        ui={ui}
                        session={session}
                        artifact={artifact}
                        html={capability.artifacts.available && capability.artifacts.html === "sandboxed_static"}
                        onFailure={onFailure}
                      />
                    )}
                    <Button
                      ui={ui}
                      secondary
                      label={ui.t("s16.artifact.download", { name: artifact.name })}
                      disabled={busy}
                      onPress={() => {
                        void run(() => files.export(artifact));
                      }}
                    />
                  </View>
                ))}
              </View>
            </View>
          ))}
        {snapshot.browserCards?.map((card) => (
          <BrowserCard key={card.id + ":" + card.facts.revision} ui={ui} session={session} card={card} onFailure={onFailure} />
        ))}
        {snapshot.needsYouCards?.map((card) => (
          <View key={card.id} style={ui.styles.card}>
            <UiText ui={ui} style={ui.styles.message}>
              {t("s16.needsYou.title", { bot: name, origin: card.origin })}
            </UiText>
            <UiText ui={ui}>
              {t(`s16.needsYou.${card.reason}`)} · {t(`s16.needsYou.${card.state}`)}
            </UiText>
            {card.state === "pending" &&
              (["watch", "decline"] as const).map(
                (kind) =>
                  (kind === "watch" ? card.canWatch : card.canDecline) && (
                    <Action
                      key={kind}
                      ui={ui}
                      label={t(kind === "watch" ? "s16.needsYou.watch" : "s16.needsYou.decline")}
                      onFailure={onFailure}
                      act={async () => {
                        if (card.generation === null) return;
                        const result = await session.perform((c) =>
                          c.needsYou({
                            contract: "s16-computer-needs-you/v1",
                            requestId: uid(),
                            kind,
                            conversationId: conversation,
                            cardId: card.id,
                            generation: card.generation!,
                          }),
                        );
                        if (kind === "watch" && result.screen) go("workspace", card.vmId);
                        else await session.poll();
                      }}
                    />
                  ),
              )}
          </View>
        ))}
      </ScrollView>
      <ScrollView
        accessibilityElementsHidden={picker}
        importantForAccessibility={picker ? "no-hide-descendants" : "auto"}
        style={[ui.styles.dock, centered && { paddingHorizontal: 16 }]}
        keyboardShouldPersistTaps="handled"
        alwaysBounceVertical={false}
      >
        <View style={ui.styles.composerCard}>
          {pending === null ? (
            <ActivityIndicator color={ui.colors.accent} accessibilityLabel={ui.t("s16.common.loading")} />
          ) : pending.length > 0 ? (
            <>
              <UiText ui={ui}>{ui.t("s16.chat.unknown")}</UiText>
              {pending.map((entry) => (
                <View key={entry.requestId} style={ui.styles.card}>
                  <Button
                    ui={ui}
                    label={ui.t("s16.chat.recover")}
                    disabled={busy}
                    onPress={() => {
                      void run(() => recover(entry));
                    }}
                  />
                  {absent === entry.requestId && (
                    <>
                      <UiText ui={ui}>{ui.t("s16.mobile.originalAbsent")}</UiText>
                      {commands.canRetry(entry) ? (
                        <Button
                          ui={ui}
                          label={ui.t("s16.chat.resend")}
                          disabled={busy}
                          onPress={() => {
                            void run(async () => {
                              await commands.retry(entry.requestId);
                              checkMobileIntent(intent);
                              if (entry.kind === "message") drafts.change(intent, () => ({ text: "", files: [] }));
                              setPending((await commands.pending()).filter((item) => item.conversationId === conversation));
                              setAbsent(null);
                              await session.poll();
                            });
                          }}
                        />
                      ) : (
                        <Button
                          ui={ui}
                          secondary
                          label={ui.t("s16.mobile.composeNew")}
                          disabled={busy}
                          onPress={() => {
                            void run(async () => {
                              await commands.forgetAbsent(entry);
                              checkMobileIntent(intent);
                              drafts.change(intent, () => ({ text: "", files: [] }));
                              setPending((await commands.pending()).filter((item) => item.conversationId === conversation));
                              setAbsent(null);
                            });
                          }}
                        />
                      )}
                    </>
                  )}
                </View>
              ))}
            </>
          ) : null}
          {draft.files.map((file) => (
            <View style={ui.styles.card} key={file.requestId}>
              <UiText ui={ui}>
                {file.name} · {file.bytes.toLocaleString(ui.locale)} bytes
              </UiText>
              <UiText ui={ui}>
                {ui.t(
                  file.phase === "ready"
                    ? "s16.files.ready"
                    : file.phase === "validating"
                      ? "s16.files.validating"
                      : file.phase === "uploading"
                        ? "s16.files.uploading"
                        : "s16.files.failed",
                  { name: file.name },
                )}
              </UiText>
              {file.phase !== "ready" && (
                <Button
                  ui={ui}
                  secondary
                  label={ui.t("s16.files.recover")}
                  disabled={busy || (!file.uploadId && !creationLookup)}
                  onPress={() => {
                    void run(() => files.check(file));
                  }}
                />
              )}
              {!file.uploadId && !creationLookup && <UiText ui={ui}>{ui.t("s16.mobile.fileRecoveryUnavailable")}</UiText>}
              {file.code === "mobile_upload_select_again" && (
                <>
                  <UiText ui={ui}>{ui.t("s16.mobile.fileSelectAgainHint")}</UiText>
                  <Button
                    ui={ui}
                    secondary
                    label={ui.t("s16.mobile.fileSelectAgain")}
                    disabled={busy}
                    onPress={() => {
                      void run(() => files.resume(file));
                    }}
                  />
                </>
              )}
              <Button
                ui={ui}
                secondary
                label={ui.t("s16.files.removeFromMessage", { name: file.name })}
                disabled={busy || !!pending?.length}
                onPress={() =>
                  drafts.change(intent, (current) => ({
                    ...current,
                    files: current.files.filter((chip) => chip.requestId !== file.requestId),
                  }))
                }
              />
            </View>
          ))}
          {web && (
            <>
              <UiText ui={ui} style={ui.styles.muted}>
                {t("s16.assistant.disclosure")}
              </UiText>
              <Button ui={ui} compact secondary label={t("s16.common.close")} onPress={() => setWeb(false)} />
            </>
          )}
          {!!steer && (
            <UiText ui={ui} style={ui.styles.muted}>
              {t(chat ? "s16.harness.followUp" : "s16.steer.hint")}
            </UiText>
          )}
          {!!retrySteer && <UiText ui={ui}>{t("s16.steer.uncertain")}</UiText>}
          <TextInput
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            accessibilityLabel={ui.t(web ? "s16.assistant.query" : "s16.chat.prompt")}
            placeholder={t(web ? "s16.assistant.query" : chat?.assistant ? "s16.assistant.automatic" : "s16.chat.prompt")}
            placeholderTextColor={ui.colors.muted}
            value={draft.text}
            onChangeText={(text) => drafts.change(intent, (current) => ({ ...current, text }))}
            multiline
            editable={!locked && !retrySteer}
            style={[ui.styles.input, ui.styles.composer]}
          />
          <View style={ui.styles.composerRow}>
            {capability.uploads.available && (
              <Tool
                ui={ui}
                name="clip"
                round
                label={t("s16.files.attach")}
                disabled={locked || !!retrySteer || web || draft.files.length >= capability.uploads.limits.messageFiles}
                onPress={() => {
                  if (chat?.assistant && !chat.workspace) go("account");
                  else void run(() => files.pick());
                }}
              />
            )}
            {selectable && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("s16.picker.title")}
                disabled={locked || !!steer || !!retrySteer}
                onPress={() => {
                  Keyboard.dismiss();
                  if (models.length) setPicker(true);
                  else go("account");
                }}
                style={{ flexDirection: "row", gap: 4, minHeight: 44, alignItems: "center", flexShrink: 1 }}
              >
                <UiText ui={ui} style={[ui.styles.muted, { flexShrink: 1 }]}>
                  {web
                    ? t("s16.assistant.search")
                    : auto ? t("s16.picker.auto") : valid && mode
                      ? t(`s16.start.${mode}`)
                      : models.length
                        ? t("s16.picker.unavailable")
                        : "ChatGPT"}
                </UiText>
                <Icon ui={ui} name="chevron" size={14} />
              </Pressable>
            )}
            <View style={{ flex: 1 }} />
            {capability.voice?.available && (
              <Button
                compact
                secondary
                ui={ui}
                label={t("s16.voice.dictate")}
                disabled={locked || !!retrySteer || web || !!playback.active}
                onPress={() => showVoice(!voiceOpen)}
              />
            )}
            <Tool
              ui={ui}
              name="send"
              primary
              round
              label={t(
                busy
                  ? "s16.chat.sending"
                  : retrySteer
                    ? "s16.chat.resend"
                    : steer
                      ? "s16.steer.send"
                      : web
                        ? "s16.assistant.search"
                        : "s16.chat.send",
              )}
              disabled={disabled || (web && draft.text.length > 280)}
              onPress={() => void send()}
            />
          </View>
          {capability.voice?.available &&
            (voiceOpen || voiceState.busy || voiceState.phase === "uncertain" || voiceState.phase === "interrupted") && (
              <VoiceControls
                ui={ui}
                control={voice}
                disabled={busy || pending === null || !!pending.length || !!retrySteer || web || !!playback.active}
                onFailure={onFailure}
              />
            )}
        </View>
      </ScrollView>
      {picker && (
        <View
          accessibilityViewIsModal
          onAccessibilityEscape={() => setPicker(false)}
          style={{ position: "absolute", inset: 0, backgroundColor: "#0006", justifyContent: "flex-end" }}
        >
          <Pressable accessibilityLabel={t("s16.common.close")} onPress={() => setPicker(false)} style={{ flex: 1 }} />
          <View style={[ui.styles.card, { maxHeight: "90%" }]}>
            <View style={ui.styles.composerRow}>
              <UiText ui={ui} style={ui.styles.message}>
                {t("s16.picker.title")}
              </UiText>
              <Tool ui={ui} name="close" label={t("s16.common.close")} onPress={() => setPicker(false)} />
            </View>
            <ScrollView>
              {chat?.assistant && !draft.files.length && (web || !draft.text) && (
                <Item ui={ui} name="globe" label={t("s16.assistant.specific")} selected={web} onPress={() => setWeb(!web)} />
              )}
              {adaptive && <Item ui={ui} name="bots" label={t("s16.picker.auto")} selected={!!auto} onPress={() => setChoice(null)} />}
              {selected?.efforts.map((e) => (
                <Item
                  ui={ui}
                  key={e}
                  label={t(`s16.start.${chatEfforts.find((k) => k === e)!}`) + " · " + effortName(e)}
                  selected={!auto && e === picked?.effort}
                  onPress={() => setChoice({ model: selected.model, effort: e })}
                />
              ))}
              <UiText ui={ui} style={ui.styles.muted}>
                {t("s16.picker.model")}
              </UiText>
              {models.map((m) => (
                <Item
                  ui={ui}
                  key={m.model}
                  label={modelName(m.model)}
                  selected={picked?.model === m.model}
                  onPress={() =>
                    setChoice({
                      model: m.model,
                      effort: picked && m.efforts.includes(picked.effort) ? picked.effort : m.efforts[0]!,
                    })
                  }
                />
              ))}

              {capability.uploads.available && (
                <UiText ui={ui} style={ui.styles.muted}>
                  {t("s16.files.limits", {
                    count: capability.uploads.limits.messageFiles,
                    bytes: capability.uploads.limits.fileBytes.toLocaleString(ui.locale),
                  })}
                </UiText>
              )}
            </ScrollView>
            <Button ui={ui} label={t("s16.picker.apply")} onPress={() => setPicker(false)} />
          </View>
        </View>
      )}
    </View>
  );
}
