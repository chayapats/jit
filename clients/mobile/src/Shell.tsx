import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Platform,
  AccessibilityInfo,
  BackHandler,
  Keyboard,
  Pressable,
  ScrollView,
  View,
  type GestureResponderEvent,
} from "react-native";
import type { ClientBootstrap } from "../../../src/s16/client";
import type { MobileDrafts } from "../../../src/s16/mobile/drafts";
import type { MobileSession } from "../../../src/s16/mobile/session";
import { Icon, Item, Tool, UiText, type Ui } from "./ui";

export const pages = {
  chats: "s16.nav.chats",
  work: "s16.mobile.work",
  needs: "s16.nav.needsYou",
  settings: "s16.nav.settings",
  search: "s16.search.title",
  files: "s16.nav.artifacts",
  bots: "s16.nav.bots",
  skills: "s16.skills.title",
  memory: "s16.nav.memory",
  connections: "s16.nav.connections",
  routines: "s16.nav.routines",
  computers: "s16.nav.computers",
  account: "s16.codex.manage",
  reports: "s16.report.library",
  export: "s16.export.title",
  protected: "s16.protected.title",
  workspace: "s16.workspace.title",
} as const;
export type Page = keyof typeof pages;
export type Go = (page: Page, id?: string) => void;
export type PanelProps = { ui: Ui; session: MobileSession; go: Go; onFailure(error: unknown): void };
type Props = PanelProps & { drafts: MobileDrafts; page: Page; back(): void; children: ReactNode; canGoBack: boolean };
type Boot = Omit<ClientBootstrap, "csrf">;
/** Show only destinations advertised by the authenticated service. */
export function Tools({ ui, bootstrap, go }: { ui: Ui; bootstrap: Boot; go: Go }) {
  const c = bootstrap.capabilities;
  return (
    <View>
      {c.codexAccount?.available && <Item ui={ui} name="spark" label={ui.t(pages.account)} onPress={() => go("account")} />}
      <Item ui={ui} name="work" label={ui.t(pages.work)} onPress={() => go("work")} />
      {c.routines?.available && (
        <Item
          ui={ui}
          name="calendar"
          label={ui.t(pages.routines) + (bootstrap.routines?.attention ? " · " + bootstrap.routines.attention : "")}
          onPress={() => go("routines")}
        />
      )}
      {c.computers?.available && <Item ui={ui} name="computer" label={ui.t(pages.computers)} onPress={() => go("computers")} />}
      {Platform.OS === "ios" && c.protectedBrowser?.available && (
        <Item ui={ui} name="globe" label={ui.t(pages.protected)} onPress={() => go("protected")} />
      )}
      {c.connections?.available && <Item ui={ui} name="plug" label={ui.t(pages.connections)} onPress={() => go("connections")} />}
      {c.bots?.available && <Item ui={ui} name="bots" label={ui.t(pages.bots)} onPress={() => go("bots")} />}
      {c.skills?.available && <Item ui={ui} name="spark" label={ui.t(pages.skills)} onPress={() => go("skills")} />}
      {c.skills?.available && c.harnessChat?.assistant && (
        <Item ui={ui} name="file" label={ui.t(pages.reports)} onPress={() => go("reports")} />
      )}
      {Platform.OS === "ios" && c.dataExport?.available && (
        <Item ui={ui} name="file" label={ui.t(pages.export)} onPress={() => go("export")} />
      )}
      {c.memory?.available && <Item ui={ui} name="memory" label={ui.t(pages.memory)} onPress={() => go("memory")} />}
    </View>
  );
}
/** Single native navigation surface. The drawer never remounts a draft or exposes obscured controls. */
export function Shell({ ui, session, drafts, go, back, page, canGoBack, children }: Props) {
  const [drawer, setDrawer] = useState(false);
  const { bootstrap, snapshot, conversationId } = session.projection;
  const boot = bootstrap!,
    cap = boot.capabilities;
  const bot = boot.bots?.find((b) => b.id === snapshot?.botId);
  const backAction = () => {
    if (drawer) setDrawer(false);
    else if (canGoBack) back();
    else return false;
    return true;
  };
  useEffect(() => {
    const listener = BackHandler.addEventListener("hardwareBackPress", backAction);
    return () => listener.remove();
  });
  const edge = useRef<{ x: number; y: number } | null>(null);
  const swipe = (e: GestureResponderEvent) => {
    const from = edge.current;
    edge.current = null;
    if (!from) return;
    const dx = e.nativeEvent.pageX - from.x,
      dy = e.nativeEvent.pageY - from.y;
    if (Math.abs(dx) < Math.max(65, Math.abs(dy) * 2)) return;
    if (drawer && dx < 0) setDrawer(false);
    else if (!drawer && from.x < 26 && dx > 0 && !backAction()) setDrawer(true);
  };
  const focus = useRef<React.ComponentRef<typeof View>>(null);
  useEffect(() => {
    const timer = setTimeout(() => {
      if (focus.current) AccessibilityInfo.sendAccessibilityEvent(focus.current, "focus");
    }, 180);
    return () => clearTimeout(timer);
  }, [drawer]);
  const start = () => go("chats", crypto.randomUUID().replaceAll("-", ""));
  const chat = page === "chats",
    studio = page === "workspace";
  const title = snapshot?.groupName || bot?.name || ui.t("s16.chat.title");
  return (
    <View
      style={ui.styles.fill}
      onAccessibilityEscape={backAction}
      onTouchStart={(e) => {
        edge.current = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY };
      }}
      onTouchEnd={swipe}
    >
      <View
        style={ui.styles.fill}
        accessibilityElementsHidden={drawer}
        importantForAccessibility={drawer ? "no-hide-descendants" : "auto"}
      >
        <View style={ui.styles.header}>
          {studio ? (
            <Tool ui={ui} name="close" label={ui.t("s16.screen.close")} onPress={back} />
          ) : (
            <Tool
              ui={ui}
              name="menu"
              label={ui.t("s16.common.menu")}
              onPress={() => {
                Keyboard.dismiss();
                setDrawer(true);
              }}
            />
          )}
          <View
            ref={drawer ? undefined : focus}
            accessible
            accessibilityRole="header"
            accessibilityLabel={studio ? ui.t(pages.workspace) : title}
            style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}
          >
            <Icon ui={ui} name="bloom" size={28} />
            <UiText ui={ui} numberOfLines={1} style={[ui.styles.message, { flex: 1 }]}>
              {studio ? ui.t(pages.workspace) : title}
            </UiText>
          </View>
          {!chat && !studio && (
            <Tool
              ui={ui}
              name="refresh"
              label={ui.t("s16.common.refresh")}
              onPress={() => void session.restore().catch(() => {})}
            />
          )}
          {boot.needsYou.length > 0 && page !== "needs" && !studio && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={ui.t(pages.needs) + " " + boot.needsYou.length}
              onPress={() => go("needs")}
              style={{ minHeight: 44, minWidth: 44, alignItems: "center", justifyContent: "center" }}
            >
              <Icon ui={ui} name="inbox" />
              <UiText
                ui={ui}
                style={{ position: "absolute", top: 0, right: 0, color: ui.colors.ember, fontWeight: "700", fontSize: 13 }}
              >
                {boot.needsYou.length}
              </UiText>
            </Pressable>
          )}
          {chat && cap.computers?.available && cap.computers.screen && (
            <Tool ui={ui} name="computer" label={ui.t("s16.assistant.desktop")} onPress={() => go("workspace")} />
          )}
          {!chat && !studio && <Tool ui={ui} name="chat" label={ui.t("s16.codex.chat")} onPress={() => go("chats")} />}
          {!studio && <Tool ui={ui} name="compose" label={ui.t("s16.chat.new")} onPress={start} />}
        </View>
        {children}
      </View>
      {drawer && (
        <View accessibilityViewIsModal style={{ position: "absolute", inset: 0, flexDirection: "row", backgroundColor: "#0007" }}>
          <View style={{ width: "79%", maxWidth: 334, backgroundColor: ui.colors.rail, paddingHorizontal: 10 }}>
            <View
              ref={focus}
              accessible
              accessibilityRole="header"
              style={{ minHeight: 62, flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 10 }}
            >
              <Icon ui={ui} name="bloom" size={30} />
              <UiText ui={ui} style={ui.styles.brand}>
                Jit
              </UiText>
            </View>
            <ScrollView style={ui.styles.fill} contentContainerStyle={{ gap: 2, paddingBottom: 16 }}>
              <Item ui={ui} name="plus" label={ui.t("s16.chat.new")} onPress={start} />
              {cap.search?.available && (
                <Item
                  ui={ui}
                  name="search"
                  selected={page === "search"}
                  label={ui.t(pages.search)}
                  onPress={() => go("search")}
                />
              )}
              {cap.artifacts.available && cap.artifacts.library && (
                <Item ui={ui} name="file" selected={page === "files"} label={ui.t(pages.files)} onPress={() => go("files")} />
              )}
              {boot.needsYou.length > 0 && (
                <Item ui={ui} name="inbox" label={ui.t(pages.needs) + " · " + boot.needsYou.length} onPress={() => go("needs")} />
              )}
              {cap.harnessChat?.assistant && !cap.harnessChat.workspace && (
                <Item ui={ui} name="spark" label={ui.t("s16.assistant.enable")} onPress={() => go("account")} />
              )}
              {drafts
                .unsent(boot.sessionScope ?? "")
                .filter((d) => !boot.conversations.some((c) => c.conversationId === d.conversationId))
                .map((d) => (
                  <Item
                    key={d.conversationId}
                    ui={ui}
                    name="compose"
                    label={ui.t("s16.mobile.unsent") + " · " + d.firstMessage}
                    selected={d.conversationId === conversationId}
                    onPress={() => go("chats", d.conversationId)}
                  />
                ))}
              {!!boot.conversations.length && (
                <UiText ui={ui} style={[ui.styles.muted, { marginLeft: 12, marginTop: 26, fontWeight: "600" }]}>
                  {ui.t("s16.nav.recent")}
                </UiText>
              )}
              {boot.conversations.map((item) => (
                <Item
                  ui={ui}
                  key={item.conversationId}
                  label={item.firstMessage || ui.t("s16.chat.title")}
                  selected={item.conversationId === conversationId}
                  onPress={() => go("chats", item.conversationId)}
                />
              ))}
            </ScrollView>
            <View style={{ borderTopWidth: 1, borderColor: ui.colors.line, paddingVertical: 6 }}>
              <Item
                ui={ui}
                name="settings"
                selected={page === "settings"}
                label={ui.t(pages.settings)}
                onPress={() => go("settings")}
              />
            </View>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={ui.t("s16.common.close")}
            style={ui.styles.fill}
            onPress={() => setDrawer(false)}
          />
        </View>
      )}
    </View>
  );
}
