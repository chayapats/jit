import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  TextInput,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import type { Locale } from "../../../src/i18n";
import type { ClientBootstrap, ClientSnapshot } from "../../../src/s16/client";
import { MobileCommands } from "../../../src/s16/mobile/commands";
import {
  emptyMobileConfiguration,
  mobileConfiguration,
  mobileLink,
  mobileServiceAddress,
  type MobileConfiguration,
} from "../../../src/s16/mobile/configuration";
import { MobileDrafts } from "../../../src/s16/mobile/drafts";
import { MobileNotifications } from "../../../src/s16/mobile/notifications";
import { MobileVoice } from "../../../src/s16/mobile/voice";
import { MobileWork, type MobileWorkItem } from "../../../src/s16/mobile/work";
import { nativeNoticeTarget, type NativeNotice } from "../../../src/s16/mobile/notices";
import type { MobileProjection, MobileSession } from "../../../src/s16/mobile/session";
import { mobileServiceId } from "../../../src/s16/mobile/transport";
import { mobileStatus } from "../../../src/s16/mobile/status";
import { Conversation } from "./Conversation";
import { NativeFiles, clearPickerStaging, nativeActive } from "./files";
import { createNativeSession, installNativeCrypto, nativeStore } from "./native";
import { Button, diagnostic, Icon, UiText, useUi, type Ui } from "./ui";
import { useLifecycle } from "./useLifecycle";
import { notificationOs, NotificationSettings, observeNotificationTaps } from "./Notifications";
import { voiceOs } from "./Voice";
import { Licenses } from "./Licenses";

const configurationKey = "jit.mobile.configuration.v1";
const empty: MobileProjection = Object.freeze({
  generation: 0,
  phase: "locked",
  conversationId: null,
  bootstrap: null,
  snapshot: null,
  code: null,
  authenticationRevision: 0,
});
import { Shell, Tools, pages, type Page, type Go } from "./Shell";
import { Panels } from "./Panels";
import { Studio } from "./Studio";
import { chatModels, type ChatChoice } from "../../../src/s16/client/chat-models";

installNativeCrypto();
/** Read-only recent work from protected snapshots. Navigation never resumes or resubmits work. */
function Work({
  ui,
  session,
  bootstrap,
  open,
  onFailure,
}: {
  ui: Ui;
  session: MobileSession;
  bootstrap: Omit<ClientBootstrap, "csrf">;
  open(id: string): void;
  onFailure(error: unknown): void;
}) {
  const [items, setItems] = useState<readonly MobileWorkItem[] | null>(null),
    reader = useRef<MobileWork | null>(null),
    latest = useRef({ bootstrap, onFailure });
  latest.current = { bootstrap, onFailure };
  useEffect(() => {
    let live = true;
    setItems(null);
    const work = new MobileWork(session, {
      publish(value) {
        if (live) setItems(value);
      },
      failure(error) {
        if (live) latest.current.onFailure(error);
      },
    });
    reader.current = work;
    void work.refresh(latest.current.bootstrap);
    return () => {
      live = false;
      if (reader.current === work) reader.current = null;
      work.close();
    };
  }, [session]);
  useEffect(() => {
    void reader.current?.refresh(bootstrap);
  }, [bootstrap]);
  return (
    <>
      <UiText ui={ui} accessibilityRole="header" style={ui.styles.title}>
        {ui.t("s16.mobile.work")}
      </UiText>
      {items === null ? (
        <ActivityIndicator color={ui.colors.accent} accessibilityLabel={ui.t("s16.common.loading")} />
      ) : items.length === 0 ? (
        <UiText ui={ui}>{ui.t("s16.mobile.workEmpty")}</UiText>
      ) : (
        items.map(({ conversationId, row }) => (
          <Pressable
            key={row.requestId}
            style={ui.styles.card}
            accessibilityRole="button"
            accessibilityLabel={row.decision ? ui.t(mobileStatus(row)) : row.ownerMessage + " · " + ui.t(mobileStatus(row))}
            onPress={() => open(conversationId)}
          >
            <UiText ui={ui} style={ui.styles.message}>
              {row.decision ? ui.t(mobileStatus(row)) : row.ownerMessage}
            </UiText>
            {!row.decision && <UiText ui={ui}>{ui.t(mobileStatus(row))}</UiText>}
          </Pressable>
        ))
      )}
    </>
  );
}

/** Private roots require the native lifecycle gate and fresh owning service facts. */
export default function Application() {
  const [configuration, setConfiguration] = useState<MobileConfiguration>(emptyMobileConfiguration),
    config = useRef(configuration),
    writes = useRef(Promise.resolve());
  const [locale, setLocale] = useState<Locale>("th"),
    [origin, setOrigin] = useState(""),
    [password, setPassword] = useState(""),
    [loaded, setLoaded] = useState(false);
  const [addressChecked, setAddressChecked] = useState(false);
  const address = useMemo(() => mobileServiceAddress(origin), [origin]);
  const [session, setSession] = useState<MobileSession | null>(null),
    active = useRef<MobileSession | null>(null),
    instance = useRef(0),
    connecting = useRef(false);
  const [page, setPage] = useState<Page>("chats"),
    [error, setError] = useState<string | null>(null),
    [licenses, setLicenses] = useState(false);
  const history = useRef<{ page: Page; conversation: string; id: string | null }[]>([]);
  const [choice, setChoice] = useState<ChatChoice | null>();
  const positions = useRef(new Map<string, number>());
  const pendingLink = useRef<ReturnType<typeof mobileLink>>(null),
    pendingNotice = useRef<Readonly<NativeNotice> | null>(null),
    [detailId, setDetailId] = useState<string | null>(null),
    ui = useUi(locale, page === "workspace");
  const lifecycle = useLifecycle(active),
    subscribe = useCallback((listener: () => void) => (session ? session.subscribe(listener) : () => {}), [session]);
  const snapshot = useCallback(() => session?.projection ?? empty, [session]),
    frame = useSyncExternalStore(subscribe, snapshot, snapshot);
  const preferenceWrites = useRef(Promise.resolve());
  const scope = frame.bootstrap?.sessionScope;
  useEffect(() => {
    if (!session || !scope || choice !== undefined) return;
    let live = true;
    void (async () => {
      const key = "jit.mobile.choice.v1." + (await mobileServiceId(session.transport.origin));
      const value = await nativeStore.get(key);
      if (
        !live ||
        active.current !== session ||
        session.projection.bootstrap?.sessionScope !== scope ||
        !value ||
        value.length > 128
      )
        return;
      if (value === "null") { setChoice(null); return; }
      const { model, effort } = JSON.parse(value);
      if (chatModels([{ model, efforts: [effort] }])) setChoice((current) => current ?? { model, effort });
    })().catch(() => {});
    return () => {
      live = false;
    };
  }, [session, scope, choice]);
  function remember(value: ChatChoice | null) {
    if (!session || !isCurrent()) return;
    setChoice(value);
    preferenceWrites.current = preferenceWrites.current
      .catch(() => {})
      .then(async () => {
        const key = "jit.mobile.choice.v1." + (await mobileServiceId(session.transport.origin));
        await nativeStore.set(key, JSON.stringify(value));
      })
      .catch(() => {});
  }
  const controls = useMemo(() => {
    if (!session) return null;
    const drafts = new MobileDrafts();
    return {
      commands: new MobileCommands(session, nativeStore),
      drafts,
      files: new NativeFiles(session, drafts),
      notifications: new MobileNotifications(session, nativeStore, notificationOs("Jit")),
      voice: new MobileVoice(session, drafts, nativeStore, voiceOs),
    };
  }, [session]);
  const adopt = useCallback((next: MobileSession | null) => {
    if (active.current !== next) active.current?.retire();
    active.current = next;
    instance.current++;
    setSession(next);
    history.current = [];
    positions.current.clear();
    setChoice(undefined);
    setDetailId(null);
    setPage("chats");
    setError(null);
  }, []);
  const save = useCallback(async (next: MobileConfiguration) => {
    config.current = next;
    setConfiguration(next);
    const operation = writes.current.catch(() => {}).then(() => nativeStore.set(configurationKey, JSON.stringify(next)));
    writes.current = operation;
    await operation;
  }, []);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        clearPickerStaging();
        const restored = await mobileConfiguration(await nativeStore.get(configurationKey));
        if (!live) return;
        config.current = restored;
        setConfiguration(restored);
        setLocale(restored.locale);
        const selected = restored.services.find((service) => service.id === restored.selected);
        if (selected) {
          setOrigin(selected.origin);
          const next = createNativeSession(selected.origin);
          adopt(next);
          if (lifecycle.current.current.active) void next.restore().catch(() => {});
        }
      } catch (failure) {
        if (live) setError(diagnostic(failure));
      } finally {
        if (live) setLoaded(true);
      }
    })();
    return () => {
      live = false;
    };
  }, [adopt, lifecycle.current]);
  useEffect(() => {
    if (!session || !controls) return;
    let scope: string | undefined;
    const release = session.subscribe(() => {
      const current = session.projection,
        nextScope = current.bootstrap?.sessionScope;
      if (current.phase === "locked" || (nextScope && scope && nextScope !== scope)) {
        controls.commands.clearPrivate();
        controls.drafts.clear();
        history.current = [];
        positions.current.clear();
        setChoice(undefined);
        setPage("chats");
        setDetailId(null);
      }
      if (nextScope) scope = nextScope;
    });
    return () => {
      release();
      controls.voice.close();
      controls.commands.clearPrivate();
      controls.drafts.clear();
      history.current = [];
      positions.current.clear();
      setChoice(undefined);
      setPage("chats");
      setDetailId(null);
    };
  }, [session, controls]);
  useEffect(() => {
    if (!session || frame.phase !== "ready") return;
    const timer = setInterval(() => {
      void session.poll().catch(() => {});
    }, 5000);
    return () => clearInterval(timer);
  }, [session, frame.phase, frame.generation]);
  useEffect(() => {
    if (!session || frame.phase !== "ready" || page !== "chats" || frame.snapshot || pendingLink.current || pendingNotice.current)
      return;
    const generation = frame.generation;
    void controls!.commands.pending().then(
      (entries) => {
        if (session.projection.generation === generation)
          void navigate(entries[0]?.conversationId ?? crypto.randomUUID().replaceAll("-", ""), "chats");
      },
      (failure) => setError(diagnostic(failure)),
    );
  }, [session, frame.generation, frame.phase, page, controls]);
  function clearForeignLink(origin: string) {
    if (config.current.services.find((entry) => entry.id === pendingLink.current?.service)?.origin !== origin)
      pendingLink.current = null;
    if (config.current.services.find((entry) => entry.id === pendingNotice.current?.service)?.origin !== origin)
      pendingNotice.current = null;
  }
  async function followLink(value: string) {
    const parsed = mobileLink(value),
      service = parsed && config.current.services.find((entry) => entry.id === parsed.service);
    if (!parsed || !service) {
      setError("mobile_link_unavailable");
      return;
    }
    pendingLink.current = parsed;
    pendingNotice.current = null;
    try {
      await nativeActive();
      let next = active.current;
      if (!next || next.transport.origin !== service.origin) {
        next = createNativeSession(service.origin);
        setOrigin(service.origin);
        adopt(next);
      }
      await next.restore();
      if (active.current !== next || next.projection.phase !== "ready" || pendingLink.current !== parsed) return;
      await next.selectConversation(parsed.conversationId);
      if (parsed.requestId) {
        const request = await next.perform((client, signal) => client.request(parsed.requestId!, signal));
        if (request.conversationId !== parsed.conversationId) throw Error("mobile_link_scope_invalid");
      }
      if (active.current === next && pendingLink.current === parsed) {
        history.current = [];
        setDetailId(null);
        setPage("chats");
        pendingLink.current = null;
        await save({ ...config.current, selected: parsed.service });
      }
    } catch (failure) {
      if (diagnostic(failure) !== "mobile_response_stale") {
        setError(diagnostic(failure));
        if (active.current?.projection.phase === "ready" && !active.current.projection.snapshot) {
          pendingLink.current = null;
          pendingNotice.current = null;
          void active.current.selectConversation(crypto.randomUUID().replaceAll("-", "")).catch(() => {});
        }
      }
    }
  }
  async function followNotice(notice: Readonly<NativeNotice>) {
    const service = config.current.services.find((entry) => entry.id === notice.service);
    if (!service) {
      setError("mobile_link_unavailable");
      return;
    }
    pendingNotice.current = notice;
    pendingLink.current = null;
    try {
      const target = nativeNoticeTarget(notice);
      await nativeActive();
      let next = active.current;
      if (!next || next.transport.origin !== service.origin) {
        next = createNativeSession(service.origin);
        setOrigin(service.origin);
        adopt(next);
      }
      await next.restore();
      if (active.current !== next || next.projection.phase !== "ready" || pendingNotice.current !== notice) return;
      const conversation =
        target.kind === "conversation"
          ? target.id
          : target.kind === "home"
            ? crypto.randomUUID().replaceAll("-", "")
            : (await next.perform((client, signal) => client.routine(target.id, signal))).summary.routine.draft.conversationId;
      if (pendingNotice.current !== notice) return;
      await next.selectConversation(conversation);
      if (active.current === next && pendingNotice.current === notice) {
        history.current = [];
        setDetailId(target.kind === "routine" ? target.id : null);
        setPage(target.kind === "routine" ? "routines" : "chats");
        pendingNotice.current = null;
        await save({ ...config.current, selected: notice.service });
      }
    } catch (failure) {
      if (diagnostic(failure) !== "mobile_response_stale") {
        setError(diagnostic(failure));
        if (active.current?.projection.phase === "ready" && !active.current.projection.snapshot) {
          pendingLink.current = null;
          pendingNotice.current = null;
          void active.current.selectConversation(crypto.randomUUID().replaceAll("-", "")).catch(() => {});
        }
      }
    }
  }
  useEffect(
    () =>
      loaded
        ? observeNotificationTaps(
            (notice) => {
              void followNotice(notice);
            },
            () => setError("mobile_link_unavailable"),
          )
        : undefined,
    [loaded, adopt, save],
  );
  useEffect(() => {
    if (!loaded) return;
    let live = true;
    const listener = Linking.addEventListener("url", (event) => {
      if (live) void followLink(event.url);
    });
    void Linking.getInitialURL().then(
      (value) => {
        if (live && value) void followLink(value);
      },
      () => {
        if (live) setError("mobile_link_unavailable");
      },
    );
    return () => {
      live = false;
      listener.remove();
    };
  }, [loaded, adopt, save]);
  async function connect() {
    if (connecting.current || !lifecycle.native.active || !loaded) return;
    if (!address) {
      setAddressChecked(true);
      return;
    }
    if (!password) return;
    connecting.current = true;
    setError(null);
    setOrigin(address);
    const entered = password;
    setPassword("");
    let next: MobileSession | null = null;
    try {
      clearForeignLink(address);
      next = createNativeSession(address);
      adopt(next);
      await next.signIn(entered);
      if (active.current !== next) return;
      const id = await mobileServiceId(next.transport.origin),
        services = config.current.services.filter((service) => service.id !== id);
      if (services.length >= 8) throw Object.assign(Error(), { code: "mobile_service_limit" });
      await save({
        contract: "s16-mobile-configuration/v1",
        locale,
        selected: id,
        services: [...services, { id, origin: next.transport.origin }],
      });
      const link = pendingLink.current;
      if (link?.service === id)
        await followLink(`jit://open/${id}/${link.conversationId}${link.requestId ? "/" + link.requestId : ""}`);
      const notice = pendingNotice.current;
      if (notice?.service === id) await followNotice(notice);
    } catch (failure) {
      if (!next || active.current === next) setError(diagnostic(failure));
    } finally {
      connecting.current = false;
    }
  }
  async function chooseService(id: string) {
    const selected = config.current.services.find((service) => service.id === id);
    if (!selected) return;
    setPassword("");
    clearForeignLink(selected.origin);
    setOrigin(selected.origin);
    const next = createNativeSession(selected.origin);
    adopt(next);
    try {
      await save({ ...config.current, selected: id });
      if (active.current === next && lifecycle.current.current.active) await next.restore();
    } catch (failure) {
      if (active.current === next) setError(diagnostic(failure));
    }
  }
  function isCurrent() {
    return (
      active.current === session && session?.projection.phase === "ready" && session.projection.generation === frame.generation
    );
  }
  const go: Go = (next, id) => {
    if (!isCurrent()) return;
    pendingLink.current = null;
    pendingNotice.current = null;
    const conversation = frame.conversationId;
    if (conversation && !(page === "workspace" && next === "workspace")) {
      history.current.push({ page, conversation, id: detailId });
      if (history.current.length > 40) history.current.shift();
    }
    void navigate(
      next === "chats" && id ? id : (conversation ?? crypto.randomUUID().replaceAll("-", "")),
      next,
      next === "chats" ? null : (id ?? null),
    );
  };
  function back() {
    if (!isCurrent()) return;
    const previous = history.current.pop();
    void navigate(previous?.conversation ?? frame.conversationId, previous?.page ?? "chats", previous?.id ?? null);
  }
  async function navigate(id: string | null, nextPage = page, detail: string | null = null) {
    if (!session || !isCurrent()) return;
    setError(null);
    setDetailId(detail);
    setPage(nextPage);
    const generation = session.projection.generation + 1;
    try {
      await session.selectConversation(id);
    } catch (failure) {
      if (active.current === session && session.projection.generation === generation) setError(diagnostic(failure));
    }
  }
  async function language(value: Locale) {
    setLocale(value);
    try {
      await save({ ...config.current, locale: value });
    } catch (failure) {
      setError(diagnostic(failure));
    }
  }
  async function signOut() {
    if (!session) return;
    try {
      await session.signOut();
      controls?.drafts.clear();
      await save({ ...config.current, selected: null });
      setPassword("");
      setPage("chats");
    } catch (failure) {
      setError(diagnostic(failure));
    }
  }
  const failure = lifecycle.failure ?? error ?? frame.code,
    ready = lifecycle.ready && frame.phase === "ready" && !!frame.bootstrap && !!controls,
    selection = session?.selectionRevision;
  const onFailure = (failure: unknown) => {
    const code = diagnostic(failure);
    if (active.current === session && session?.selectionRevision === selection && code !== "mobile_response_stale")
      setError(code);
  };
  return (
    <SafeAreaProvider>
      <StatusBar barStyle={ui.dark ? "light-content" : "dark-content"} />
      <SafeAreaView style={ui.styles.safe}>
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={ui.styles.fill}>
          <View
            key={`${instance.current}:${frame.generation}:${lifecycle.native.epoch}`}
            style={ui.styles.fill}
            onLayout={() => lifecycle.acknowledge(lifecycle.native.epoch, frame.generation, session)}
          >
            {!ready && (
              <View style={ui.styles.header}>
                <UiText ui={ui} accessibilityRole="header" style={[ui.styles.brand, { flex: 1, marginLeft: 8 }]}>
                  Jit
                </UiText>
                {session && (
                  <Button
                    ui={ui}
                    secondary
                    label={ui.t("s16.common.refresh")}
                    onPress={() => {
                      void session.restore().catch(() => {});
                    }}
                  />
                )}
              </View>
            )}
            {failure && (
              <View accessibilityRole="alert" style={ui.styles.notice}>
                <UiText ui={ui}>
                  {ui.t(
                    failure === "mobile_login_failed"
                      ? "s16.mobile.checkLogin"
                      : ["mobile_request_failed", "connection_lost"].includes(failure)
                        ? "s16.mobile.privateNetwork"
                        : failure === "mobile_link_unavailable"
                          ? "s16.mobile.linkUnavailable"
                          : "s16.common.error",
                  )}
                </UiText>
                <UiText ui={ui} selectable style={ui.styles.muted}>
                  {failure}
                </UiText>
              </View>
            )}
            {!loaded || !lifecycle.ready || ["loading", "background"].includes(frame.phase) ? (
              <View style={ui.styles.center}>
                <ActivityIndicator color={ui.colors.accent} />
                <UiText ui={ui}>{ui.t("s16.mobile.checking")}</UiText>
              </View>
            ) : frame.phase === "unavailable" ? (
              <View style={ui.styles.content}>
                <UiText ui={ui}>{ui.t("s16.mobile.reconnect")}</UiText>
                <Button
                  ui={ui}
                  label={ui.t("s16.desktop.reconnect")}
                  onPress={() => {
                    void session?.restore().catch(() => {});
                  }}
                />
                <Button
                  ui={ui}
                  secondary
                  label={ui.t("s16.mobile.changeService")}
                  onPress={() => {
                    adopt(null);
                    setPassword("");
                  }}
                />
              </View>
            ) : !ready ? (
              <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={ui.styles.content}>
                <View style={{ alignItems: "center", marginVertical: 8 }}>
                  <Icon ui={ui} name="bloom" size={54} />
                </View>
                <UiText ui={ui} accessibilityRole="header" style={ui.styles.title}>
                  {ui.t("s16.mobile.connectTitle")}
                </UiText>
                <UiText ui={ui}>{ui.t("s16.mobile.connectLead")}</UiText>
                <UiText ui={ui}>{ui.t("s16.mobile.service")}</UiText>
                <TextInput
                  accessibilityLabel={ui.t("s16.mobile.service")}
                  value={origin}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  placeholder="https://jit.example.com"
                  placeholderTextColor={ui.colors.muted}
                  style={ui.styles.input}
                  onChangeText={(value) => {
                    setOrigin(value);
                    setAddressChecked(false);
                  }}
                  onBlur={() => {
                    setAddressChecked(true);
                    if (address) setOrigin(address);
                  }}
                />
                {addressChecked && !!origin && !address && (
                  <UiText ui={ui} accessibilityRole="alert" style={ui.styles.notice}>
                    {ui.t("s16.mobile.addressInvalid")}
                  </UiText>
                )}
                <UiText ui={ui}>{ui.t("s14.login.password")}</UiText>
                <TextInput
                  accessibilityLabel={ui.t("s14.login.password")}
                  value={password}
                  onChangeText={setPassword}
                  secureTextEntry
                  textContentType="password"
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={ui.styles.input}
                  onSubmitEditing={() => {
                    void connect();
                  }}
                />
                <Button
                  ui={ui}
                  label={ui.t("s16.mobile.connect")}
                  disabled={!address || !password || connecting.current}
                  onPress={() => {
                    void connect();
                  }}
                />
                {configuration.services.length > 0 && (
                  <UiText ui={ui} accessibilityRole="header">
                    {ui.t("s16.mobile.savedServices")}
                  </UiText>
                )}
                {configuration.services.map((service) => (
                  <Button
                    ui={ui}
                    secondary
                    key={service.id}
                    label={service.origin}
                    onPress={() => {
                      void chooseService(service.id);
                    }}
                  />
                ))}
                <View style={ui.styles.actions}>
                  <Button
                    ui={ui}
                    compact
                    secondary
                    label={ui.t("s16.mobile.languageEnglish")}
                    onPress={() => {
                      void language("en");
                    }}
                  />
                  <Button
                    ui={ui}
                    compact
                    secondary
                    label={ui.t("s16.mobile.languageThai")}
                    onPress={() => {
                      void language("th");
                    }}
                  />
                </View>
              </ScrollView>
            ) : (
              <Shell
                drafts={controls!.drafts}
                ui={ui}
                page={page}
                go={go}
                session={session!}
                onFailure={onFailure}
                back={back}
                canGoBack={!!history.current.length || page !== "chats"}
              >
                {page === "chats" ? (
                  frame.snapshot ? (
                    <Conversation
                      ui={ui}
                      session={session!}
                      snapshot={frame.snapshot}
                      commands={controls!.commands}
                      drafts={controls!.drafts}
                      files={controls!.files}
                      voice={controls!.voice}
                      onFailure={onFailure}
                      go={go}
                      positions={positions.current}
                      choice={choice ?? undefined}
                      setChoice={remember}
                    />
                  ) : (
                    <ActivityIndicator color={ui.colors.accent} />
                  )
                ) : (
                  <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={ui.styles.content}>
                    {page !== "work" && page !== "workspace" && (
                      <UiText ui={ui} accessibilityRole="header" style={ui.styles.title}>
                        {ui.t(pages[page])}
                      </UiText>
                    )}
                    {page === "settings" ? (
                      <>
                        <Tools ui={ui} bootstrap={frame.bootstrap!} go={go} />
                        <View style={ui.styles.card}>
                          <UiText ui={ui} style={ui.styles.message}>
                            {ui.t("s16.common.language")}
                          </UiText>
                          <View style={ui.styles.actions}>
                            {(["en", "th"] as const).map((lang) => (
                              <Button
                                key={lang}
                                ui={ui}
                                compact
                                secondary={lang !== locale}
                                label={ui.t(lang === "en" ? "s16.mobile.languageEnglish" : "s16.mobile.languageThai")}
                                onPress={() => void language(lang)}
                              />
                            ))}
                          </View>
                        </View>
                        <NotificationSettings ui={ui} control={controls!.notifications} onFailure={onFailure} />
                        <Button
                          ui={ui}
                          secondary
                          label={ui.t("s16.mobile.licenses")}
                          onPress={() => setLicenses((value) => !value)}
                        />
                        {licenses && <Licenses ui={ui} />}
                        <UiText ui={ui} selectable>
                          {session!.transport.origin}
                        </UiText>
                        <Button
                          ui={ui}
                          secondary
                          label={ui.t("s16.mobile.changeService")}
                          onPress={() => {
                            adopt(null);
                            setPassword("");
                          }}
                        />
                        <Button
                          ui={ui}
                          secondary
                          label={ui.t("s16.mobile.localSignOut")}
                          onPress={() => {
                            void signOut();
                          }}
                        />
                      </>
                    ) : page === "work" ? (
                      <Work
                        ui={ui}
                        session={session!}
                        bootstrap={frame.bootstrap!}
                        onFailure={onFailure}
                        open={(id) => go("chats", id)}
                      />
                    ) : page === "needs" ? (
                      <>
                        {frame.bootstrap!.needsYou.length === 0 && <UiText ui={ui}>{ui.t("s16.mobile.needsEmpty")}</UiText>}
                        {frame.bootstrap!.needsYou.map((item) => (
                          <View key={item.entry.id} style={ui.styles.card}>
                            <UiText ui={ui}>
                              {frame.bootstrap!.conversations.find((c) => c.conversationId === item.conversationId)
                                ?.firstMessage || ui.t("s16.chat.hold")}
                            </UiText>
                            <Button ui={ui} label={ui.t("s16.bots.openChild")} onPress={() => go("chats", item.conversationId)} />
                          </View>
                        ))}
                      </>
                    ) : page === "workspace" || page === "computers" ? (
                      <Studio
                        ui={ui}
                        go={go}
                        session={session!}
                        onFailure={onFailure}
                        inventory={page === "computers"}
                        id={detailId}
                      />
                    ) : (
                      <Panels
                        commands={controls!.commands}
                        ui={ui}
                        go={go}
                        session={session!}
                        onFailure={onFailure}
                        page={page}
                        id={detailId}
                        drafts={controls!.drafts}
                        files={controls!.files}
                      />
                    )}
                  </ScrollView>
                )}
              </Shell>
            )}
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
