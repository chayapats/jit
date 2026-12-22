import { FeatureHeading, Inspector } from "./Feature";
import { addressOf, destinationAt, fragmentId, type Destination } from "./navigation";
import { suggestedChoice } from "../client/reasoning";
import { ChatModelPicker, readChatChoice } from "./ChatModelPicker";
import { HarnessNotice } from "./HarnessNotice";
import { ClaudeSettings } from "./ClaudeSettings";
import { RecipientReview } from "./RecipientReview";
import { claudeModel, type ChatProvider } from "../client/chat-models";
import { claudeCapability, claudeLimit, claudeReady, type ClaudeAccountView } from "../client/claude-account";
import { CodexSettings } from "./CodexSettings";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Locale } from "../../i18n";
import { JitClient, JitClientError } from "../client";
import type { SearchLabelCommand } from "../client";
import type { ClientArtifactItem, ClientBootstrap, ClientMessage, ClientRequest, ClientSnapshot, ClientSteer } from "../client/contracts";
import type { ConversationSteer } from "../../s15/conversation/types";
import type { FileArtifact, FileReceipt, FileUploadCommand } from "../files/types";
import { ReportMethod, reportDefault } from "./ReportMethod";
import { ChatWorkspace, WorkPause, type WorkspaceTarget } from "./ChatWorkspace";
import { ProtectedBrowser } from "./ProtectedBrowser";
import { ComputerNeedsYouCard } from "./ComputerNeedsYouCard";
import { BrowserActionCard } from "./BrowserActionCard";
import { useVoice, VoiceControls } from "./VoiceControls";
import { useVoiceCall, VoiceCallControls } from './VoiceCall';
import { ActionCard } from "./ActionCard";
import { ArtifactFileCard } from "./ArtifactFileCard";
import { ArtifactLibrary } from "./ArtifactLibrary";
import { ArtifactPreview } from "./ArtifactPreview";
import { ModelUsage } from "./ModelsPanel";
import { MemoryView } from "./MemoryView";
import { ComputersView } from "./ComputersView";
import { BotsView, botName, type BotsPage } from "./BotsView";
import { BotProposalCard } from "./BotProposalCard";
import type { ClientBotsView } from "../client/contracts";
import { RoutinesView, type RoutineSeed } from "./RoutinesView";
import { ConnectionRequestCard, ConnectionsView, type ConnectionSeed } from "./ConnectionsView";
import type { ClientConnectionsView } from "../client/contracts";
import { copy } from "./copy";
import { useNotifications } from "./useNotifications";
import { OwnerExportDialog } from './OwnerExportDialog';
import { DesktopSettings } from "./DesktopSettings";
import { SearchView } from "./SearchView";
import { BotAvatar, Icon, JitBloom } from "./icons";
import { Markdown } from "./Markdown";
import type { SearchSource } from "../search/contracts";

type Chip = { key: string; name: string; bytes: number; file?: File; state: "selected" | "uploading" | "validating" | "ready" | "error"; code?: string; receipt?: FileReceipt; uploadId?: string; command?: FileUploadCommand };
type Draft = { text: string; chips: Chip[]; pending?: ClientMessage; recoveryId?: string; notFound?: boolean; pendingSteer?: ClientSteer };
const languageKey = "jit.s16.language.v1";
function initialLanguage(): Locale {
  try {
    const saved = localStorage.getItem(languageKey);
    if (saved === "en" || saved === "th") return saved;
  } catch { /* Fall back to the browser language when storage is unavailable. */ }
  return document.documentElement.lang === "en" ? "en" : "th";
}
const refreshInterval = 4000, pollLead = 2000;
const uid = () => crypto.randomUUID().replaceAll("-", "");
const empty = (): Draft => ({ text: "", chips: [] });
// A public lookup never consumes an unsent private message, even on lost-reply recovery.
function afterSend(draft: Draft): Draft {
  return draft.pending && "web" in draft.pending && draft.pending.web === "public-query/v1"
    ? { text: draft.text, chips: draft.chips } : empty();
}
const chatPath = () => /^\/s16\/chat\/([A-Za-z0-9_-]{1,128})$/.exec(location.pathname)?.[1];
/** Desktop sets the fragment before reloading. Only the new document can finish sign-in,
 * after reading the current source revision. A history event has no such authority. */
function initialOAuth() {
  const { pathname, hash } = location;
  const match = pathname === "/s16/connections" && /^#oauth(_error)?=([A-Za-z0-9_-]{1,128})$/.exec(hash);
  return match ? { hash, sourceId: match[1] ? null : match[2]!, error: match[1] ? match[2]! : null } : null;
}
const errorCode = (error: unknown) => error instanceof JitClientError ? error.code : "client_unavailable";
const client = new JitClient({ origin: location.origin });
/** Implements the required S16 conversation/file handoff over real protected service contracts. */
function App() {
  const [locale, setLocale] = useState<Locale>(initialLanguage), t = copy(locale);
  const [view, setView] = useState(() => destinationAt(location, uid));
  const [oauth] = useState(initialOAuth);
  const [conversation, setConversation] = useState(() => view.kind === "chat" ? view.id : uid());
  const [boot, setBoot] = useState<Omit<ClientBootstrap, "csrf"> | null>(null);
  const chatView = view.kind === "chat", searching = view.kind === "search", computers = view.kind === "computers";
  const connections = view.kind === "connections";
  const botsPage = view.kind === "bots" ? view.page : null;
  const memory = view.kind === "memory";
  const routines = view.kind === "routines";
  const library = view.kind === "artifacts";
  const [snapshot, setSnapshot] = useState<ClientSnapshot | null>(null), [error, setError] = useState<string | null>(null), [drafts, setDrafts] = useState<Record<string, Draft>>(() => { const id = chatView ? fragmentId(location.hash) : undefined; return id ? { [conversation]: { ...empty(), recoveryId: id } } : {}; }), [sending, setSending] = useState(false), [menu, setMenu] = useState(false);
  const [historicalRow, setHistoricalRow] = useState<ClientRequest["row"] | null>(null);
  const searchSource = useRef<Extract<SearchSource, { kind: "chat" }> | null>(null);
  // Exact unresolved commands survive a private-view remount in RAM; authentication changes erase them.
  const [searchPending, setSearchPending] = useState<SearchLabelCommand | null>(null);
  const historicalTarget = useRef<{ id: string; conversationId: string } | null>(null), historicalFocus = useRef<string | null>(null), historicalVersion = useRef(0);
  const [authHidden, setAuthHidden] = useState(false), notice = useRef<HTMLDivElement>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [voiceSession, setVoiceSession] = useState(0);
  // Kept outside snapshot rows: refresh deliberately withholds those rows, but must not close owner control.
  const [protectedView, setProtectedView] = useState(false);
  const [workspace, setWorkspace] = useState<WorkspaceTarget | null>(null);
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem("jit.s16.collapsed") === "1"; } catch { return false; }
  });
  function toggleRail() {
    setCollapsed(!collapsed);
    try { localStorage.setItem("jit.s16.collapsed", collapsed ? "0" : "1"); } catch { /* Optional layout preference. */ }
  }
  const workspaceOpener = useRef<HTMLButtonElement>(null);
  const workspaceFromRequest = useRef<string | null>(null);
  const needsYouReturnFocus = useRef<string | null>(null);
  // CONN16-01: Connections page, a chat card's prefill and the OAuth return; chat cards come from the protected read.
  const [connectionsData, setConnectionsData] = useState<ClientConnectionsView | null>(null);
  // BOT16-01: Bots pages, the Bot chosen for a not-yet-started conversation, and chat proposal cards.
  const [createdHelper, setCreatedHelper] = useState<{ requestId: string; name: string } | null>(null);
  const [chosenBot, setChosenBot] = useState<Record<string, string>>({}), [botsData, setBotsData] = useState<ClientBotsView | null>(null);
  const [routineAttention, setRoutineAttention] = useState<number | null>(null);
  const [preview, setPreview] = useState<FileArtifact | null>(null);
  useEffect(() => { const source = !searching ? searchSource.current : null; const selected = source?.conversationId === conversation ? source : null; historicalTarget.current = selected ? { id: selected.requestId, conversationId: selected.conversationId } : null; historicalFocus.current = selected?.requestId ?? null; if (selected) searchSource.current = null; setHistoricalRow(null); setWorkspace(null); needsYouReturnFocus.current = null; }, [view]);
  useEffect(() => { if (snapshot && needsYouReturnFocus.current) { const id = needsYouReturnFocus.current; needsYouReturnFocus.current = null; (document.getElementById(`needs-you-${id}`)?.querySelector<HTMLElement>("h3") ?? composer.current)?.focus(); } }, [snapshot]);
  const sendLock = useRef(false), target = useRef(conversation), generation = useRef(0), picker = useRef<HTMLInputElement>(null), composer = useRef<HTMLTextAreaElement>(null), returnFocus = useRef<HTMLElement | null>(null), transfers = useRef(new Map<string, { stop: AbortController; cancelled: boolean }>());
  // Browser history stores an opaque handle. Its conversation is known only to this authenticated tab.
  const origins = useRef(new Map<string, string>());
  const viewTurn = useRef(0), draftsRef = useRef(drafts); draftsRef.current = drafts;
  const refreshing = useRef<{ id: string; turn: number; stop: AbortController; poll: boolean } | null>(null), privacyEpoch = useRef(0);
  const metadataRefresh = useRef(Promise.resolve());
  const [refreshingMetadata, setRefreshingMetadata] = useState(false);
  const draft = drafts[conversation] ?? empty(), capabilities = boot?.capabilities.uploads, rows = snapshot ? [...(historicalRow && !snapshot.conversation.rows.some(row => row.requestId === historicalRow.requestId) ? [historicalRow] : []), ...snapshot.conversation.rows.map(row => historicalRow?.requestId === row.requestId ? historicalRow : row)] : [];
  useEffect(() => { if (snapshot && historicalFocus.current) { const element = document.getElementById(`request-${historicalFocus.current}`); if (element) { historicalFocus.current = null; element.focus(); element.scrollIntoView({ block: "start" }); } } }, [snapshot, historicalRow]);
  const artifactCaps = boot?.capabilities.artifacts.available ? boot.capabilities.artifacts : null, libraryAvailable = artifactCaps?.library === "s16-client-artifacts/v1", htmlPreview = artifactCaps?.html === "sandboxed_static";
  const pendingId = draft.pending?.requestId ?? draft.recoveryId;
  // CHAT16-02: while a request of this conversation is running, the composer steers it; a new chat stays independent.
  const steering = boot?.capabilities.liveSteering ? rows.findLast(row => row.progress.active && (!row.control || row.control.state === "available") && row.state !== "stopped") ?? null : null;
  // A retained steer with an unknown outcome is resent only with its original ID and target, never as new work.
  const harnessChat = boot?.capabilities.harnessChat?.steering === "follow_up";
  const [accountOpen, setAccountOpen] = useState(false);
  const account = boot?.capabilities.codexAccount;
  const [claudeOpen, setClaudeOpen] = useState(false);
  const claude = boot?.capabilities.claudeAccount;
  const textOnly = boot?.capabilities.harnessChat?.textOnly === true;
  const assistant = boot?.capabilities.harnessChat?.assistant === true;
  const workspaceReady = boot?.capabilities.harnessChat?.workspace === true;
  const [reviewWork, setReviewWork] = useState(false);
  const webSheet = useRef<HTMLDialogElement>(null);
  const [terms, setTerms] = useState("");
  // Each provider keeps its own list. The automatic choice and every default come from ChatGPT, so Claude runs only when the owner picks it.
  const codexChoices = textOnly || assistant ? boot?.capabilities.harnessChat?.choices : undefined;
  const claudeChoices = assistant ? claude?.choices : undefined;
  const choices = claudeChoices ? [...codexChoices ?? [], ...claudeChoices] : codexChoices;
  const [preferredChoice, setPreferredChoice] = useState(readChatChoice);
  const picked = (draft.pending?.contract === "s16-selected-chat/v1" ? draft.pending.choice : undefined) ??
    (assistant && workspaceReady ? suggestedChoice(codexChoices ?? [], preferredChoice, draft.text,
      draft.chips.length, rows.at(-1)?.state === "partial") : preferredChoice ?? rows.findLast(row => row.choice)?.choice) ??
    (codexChoices?.[0] ? { model: codexChoices[0].model, effort: codexChoices[0].efforts[0]! } : undefined);
  /** A chat that waits for the owner to confirm which company receives it. Its draft stays in the composer. */
  const [recipient, setRecipient] = useState<{ provider: ChatProvider; query?: string | undefined } | null>(null);
  function openCodexSettings() { setMenu(false); setReviewWork(false); setAccountOpen(true); }
  function reviewWorkspace() { openCodexSettings(); setReviewWork(account?.state === "connected" && !workspaceReady); }
  function openClaudeSettings() { setMenu(false); setClaudeOpen(true); }
  function updateClaude(view: ClaudeAccountView) {
    setBoot(current => {
      if (!current?.capabilities.claudeAccount) return current;
      const { harnessChat: harness } = current.capabilities;
      return { ...current, capabilities: { ...current.capabilities, claudeAccount: claudeCapability(view),
        ...(harness?.assistant ? { harnessChat: { ...harness, workspace: harness.workspace === true || view.chat === true } } : {}) } };
    });
  }
  function updateAccount({ state, choices, workspace }: import("../client/codex-account").CodexAccountView) {
    setBoot(current => current?.capabilities.codexAccount?.available ?
      { ...current, capabilities: { ...current.capabilities, codexAccount: { available: true, state },
        ...(current.capabilities.harnessChat?.assistant ? { harnessChat: { steering: "follow_up" as const, assistant: true as const, workspace: state === "connected" && !!workspace || claudeReady(current.capabilities.claudeAccount), ...(choices ? { choices } : {}) } } : current.capabilities.harnessChat?.textOnly ? { harnessChat: { steering: "follow_up" as const,
          textOnly: true as const, ...(choices ? { choices } : {}) } } : {}) } } : current);
  }
  const steerMode = !!draft.pendingSteer || !!steering && !draft.chips.length && !pendingId;
  const notifications = useNotifications(client, { available: !!boot?.capabilities.notifications?.available, locale, onOpen: () => { void refresh().catch(() => {}); } });
  useEffect(() => {
    const offline = () => { hidePrivate("client_unavailable"); setVoiceSession(value => value + 1); }, online = () => { void bootstrap(); };
    window.addEventListener("offline", offline); window.addEventListener("online", online);
    return () => { window.removeEventListener("offline", offline); window.removeEventListener("online", online); };
  }, []);
  // BOT16-01: the roster and this conversation's Bot. A not-yet-started conversation shows the Bot chosen for it.
  const roster = boot?.bots ?? [], mainBot = roster.find(bot => bot.main);
  const currentBot = roster.find(bot => bot.id === (!rows.length && chosenBot[conversation] ? chosenBot[conversation] : snapshot?.botId)) ?? mainBot;
  const nameOf = (id: string | undefined) => { const bot = roster.find(item => item.id === id); return bot ? botName(t, bot) : id ?? t("s16.chat.title"); };
  const selectable = textOnly || assistant && !snapshot?.groupName && !!currentBot?.main && !currentBot.pinned;
  const archivedBot = currentBot?.state === "archived";
  // The account that the next message uses: the picked model's, or the one of the Bot that this chat belongs to.
  const onClaude = selectable ? !!picked && claudeModel(picked.model) : currentBot?.provider === "claude";
  const needsAccount = onClaude ? !!claude && !claudeReady(claude) : harnessChat && account?.available && account.state && account.state !== "connected";
  const openAccount = () => onClaude ? openClaudeSettings() : openCodexSettings();
  const routineChoice = selectable && onClaude ? picked : undefined;
  const providerOf = (row: ClientRequest["row"]): ChatProvider => (row.choice ? claudeModel(row.choice.model)
    : roster.find(bot => bot.id === (row.delegation?.botId ?? row.responderId ?? currentBot?.id))?.provider === "claude") ? "claude" : "codex";
  const change = (id: string, update: (draft: Draft) => Draft) => setDrafts(old => ({ ...old, [id]: update(old[id] ?? empty()) }));
  function closePreview() { const id = preview?.id; setPreview(null); if (returnFocus.current?.isConnected) returnFocus.current.focus(); else if (id) document.querySelector<HTMLElement>(`[data-preview-for="${id}"]`)?.focus(); }
  function withholdPrivateProjection(retainMutationSession = false) {
    generation.current++; privacyEpoch.current++; if (!retainMutationSession) client.clear(); refreshing.current?.stop.abort(); refreshing.current = null;
    // A lost mutation reply alone does not revoke the established session needed to recover its exact identity.
    // Retain only capabilities in that case; private bootstrap metadata and every view still have to be read again.
    setBoot(current => retainMutationSession && current ? { contract: current.contract, capabilities: current.capabilities, conversations: [], needsYou: [] } : null);
    setTerms(""); webSheet.current?.close(); setRecipient(null);
    setAccountOpen(false); setExportOpen(false); setSnapshot(null); setBotsData(null); setCreatedHelper(null); setConnectionsData(null); setRoutineAttention(null);
    setProtectedView(false); setMenu(false); readingPositions.current.clear(); origins.current.clear(); returnFocus.current = null;
    // The public desktop status and reconnect button stay reachable during revalidation.
    // Authentication failure still dismisses settings in hidePrivate.
    inbox.current?.close();
    // Detail selection can change inside a feature. Re-read only its current address,
    // never the original selection or a private form seed, when remounting.
    setView(current => current.kind === "chat" ? current : destinationAt(location, uid));
    searchSource.current = null; historicalTarget.current = null; historicalFocus.current = null; setHistoricalRow(null); needsYouReturnFocus.current = null; setWorkspace(null); setPreview(null);
  }
  function hidePrivate(error: unknown, retainMutationSession = false) {
    const code = typeof error === "string" ? error : errorCode(error); if (code === "client_response_stale") return;
    const lostAuthentication = ["authentication_required", "csrf_rejected", "authorization_required"].includes(code) || error instanceof JitClientError && [401, 403].includes(error.status ?? 0);
    withholdPrivateProjection(retainMutationSession && !lostAuthentication && navigator.onLine); setError(code);
    if (lostAuthentication) {
      preferences.current?.close();
      client.clear(); setBoot(null); setDrafts({}); setSearchPending(null); setSending(false); setAuthHidden(true);
      for (const transfer of transfers.current.values()) { transfer.cancelled = true; transfer.stop.abort(); } transfers.current.clear();
      requestAnimationFrame(() => notice.current?.focus());
    }
  }
  async function refresh(id = target.current, poll = false) {
    if (id !== target.current) return;
    const current = refreshing.current;
    // A mutation or explicit revalidation must supersede a poll that began before it.
    if (current?.id === id && current.turn === generation.current && (poll || !current.poll)) return;
    refreshing.current?.stop.abort(); const stop = new AbortController(), turn = ++generation.current; refreshing.current = { id, turn, stop, poll }; historicalVersion.current++;
    if (historicalTarget.current && document.activeElement?.id === `request-${historicalTarget.current.id}`) historicalFocus.current = historicalTarget.current.id;
    // Start the next protected read ahead of the four-second revalidation boundary.
    // Only an uninterrupted same-chat poll can replace the current view in place.
    const withhold = () => {
      if (turn !== generation.current || id !== target.current) return;
      setSnapshot(null); setHistoricalRow(null);
    };
    const deadline = poll ? setTimeout(withhold, pollLead) : undefined;
    if (!poll) withhold();
    try { const selected = historicalTarget.current, data = await client.snapshot(id, stop.signal);
      const historical = selected?.conversationId === id && !data.conversation.rows.some(row => row.requestId === selected.id) ? await client.request(selected.id, stop.signal) : null;
      if (turn !== generation.current || id !== target.current) return;
      if (historical && (historical.conversationId !== id || historical.row.requestId !== selected?.id)) throw new JitClientError("client_response_invalid", 502, "response");
      if (historicalTarget.current === selected) setHistoricalRow(historical?.row ?? null);
      setSnapshot(data); setError(null); }
    catch (error) { if (turn === generation.current && id === target.current) hidePrivate(error); }
    finally { clearTimeout(deadline); if (refreshing.current?.turn === turn) refreshing.current = null; }
  }
  /** Load any retained continuation through the guarded request endpoint, including beyond the 32-row window. */
  async function viewContinuation(requestId: string) {
    const id = target.current, epoch = privacyEpoch.current, view = viewTurn.current, version = ++historicalVersion.current;
    historicalTarget.current = { id: requestId, conversationId: id }; historicalFocus.current = requestId;
    try {
      const request = await client.request(requestId);
      if (version !== historicalVersion.current || epoch !== privacyEpoch.current || view !== viewTurn.current || id !== target.current || historicalTarget.current?.id !== requestId) return;
      if (request.conversationId !== id || request.row.requestId !== requestId) throw new JitClientError("client_response_invalid", 502, "response");
      setHistoricalRow(request.row);
    } catch (error) { if (epoch === privacyEpoch.current && view === viewTurn.current) hidePrivate(error); }
  }
  async function bootstrap() {
    const authentication = client.authenticationRevision;
    withholdPrivateProjection(); setError(null);
    setVoiceSession(value => value + 1);
    const epoch = privacyEpoch.current;
    try { const data = await client.bootstrap(); if (epoch !== privacyEpoch.current) return; const sameAuthentication = authentication === client.authenticationRevision; if (!sameAuthentication) { setDrafts({}); setChosenBot({}); setSearchPending(null); } setBoot(data); setAuthHidden(false); await refresh(); const recovery = sameAuthentication ? drafts[target.current]?.recoveryId : undefined; if (recovery && epoch === privacyEpoch.current) await recover(target.current, recovery); }
    catch (error) { if (epoch === privacyEpoch.current && errorCode(error) !== "client_response_stale") { hidePrivate(error); setBoot(null); } }
  }
  /** A conclusive owner mutation already updated its current view. Refresh navigation without discarding its receipt;
   * serialize these reads and fence the entire UI if the authenticated binding changes or a read fails. */
  function refreshMetadata() {
    const epoch = privacyEpoch.current;
    const next = metadataRefresh.current.catch(() => {}).then(async () => {
      if (epoch !== privacyEpoch.current) return;
      const authentication = client.authenticationRevision;
      // Bootstrap drops CSRF until it validates the new session. The answer can
      // already be visible, but its report controls cannot submit commands yet.
      setRefreshingMetadata(true);
      try {
        const data = await client.bootstrap(); if (epoch !== privacyEpoch.current) return;
        const changed = authentication !== client.authenticationRevision;
        if (changed) { withholdPrivateProjection(true); setDrafts({}); setChosenBot({}); setSearchPending(null); }
        setBoot(data); setAuthHidden(false);
        if (changed && chatPath()) await refresh();
      } catch (error) { if (epoch === privacyEpoch.current && errorCode(error) !== "client_response_stale") hidePrivate(error); }
      finally { setRefreshingMetadata(false); }
    });
    metadataRefresh.current = next; return next;
  }
  // All in-app navigation and Back/Forward cross the same boundary. No preview, screen
  // lease UI, private form seed or open modal follows the owner to a different page.
  function visit(next: Destination, traversal = false) {
    const list = transcript.current;
    if (list?.querySelector(".exchange")) {
      readingPositions.current.set(target.current, follow.current ? null : list.scrollTop);
    }
    viewTurn.current++;
    // A tool can resolve its chat proposal. Never replay a cached card while its fresh read is pending.
    setBotsData(null); setConnectionsData(null);
    needsYouReturnFocus.current = null;
    setPreview(null); returnFocus.current = null;
    setWorkspace(null); setProtectedView(false); setMenu(false);
    preferences.current?.close(); inbox.current?.close(); webSheet.current?.close();
    setAccountOpen(false); setExportOpen(false); setTerms(""); setRecipient(null);
    let pending: string | undefined;
    const origin = traversal ? origins.current.get(history.state) : undefined;
    if (next.kind === "chat") {
      const draft = draftsRef.current[next.id];
      pending = draft?.pending?.requestId ?? draft?.recoveryId;
    }
    const id = next.kind === "chat" ? next.id : origin;
    if (id && (next.kind === "chat" || id !== target.current)) {
      generation.current++; target.current = id; setConversation(id);
      setSnapshot(null);
    }
    const address = addressOf(next, pending);
    if (!traversal && address !== location.pathname + location.hash) {
      const handle = next.kind === "chat" ? null : uid();
      if (handle) origins.current.set(handle, target.current);
      history.pushState(handle, "", address);
    }
    // A send may already have settled while this history entry was inactive.
    if (traversal && next.kind === "chat" && address !== location.pathname + location.hash) history.replaceState(null, "", address);
    setView(next);
  }
  function openSearch() {
    if (location.pathname === "/s16/search") {
      setMenu(false); requestAnimationFrame(() => document.getElementById("installation-query")?.focus()); return;
    }
    visit({ kind: "search" });
  }
  function openSearchSource(source: SearchSource) {
    if (source.kind === 'chat') { searchSource.current = source; navigate(source.conversationId); }
    else if (source.kind === 'memory') openMemory(source.id);
    else if (source.kind === 'artifact') openLibrary(source.id);
    else openRoutines(source.id);
  }
  useEffect(() => { const hotkey = (event: KeyboardEvent) => { if (!event.defaultPrevented && !document.querySelector('dialog:modal,[role="dialog"][aria-modal="true"]') && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && boot?.capabilities.search?.available) { event.preventDefault(); openSearch(); } }; window.addEventListener('keydown', hotkey); return () => window.removeEventListener('keydown', hotkey); }, [!!boot?.capabilities.search?.available]);
  /** Routines view; a seed opens the review sheet prefilled from the composer. Nothing is saved until the owner saves. */
  function openRoutines(id: string | null = null, seed: RoutineSeed | null = null) { visit({ kind: "routines", id, seed }); }
  function openLibrary(id: string | null = null) { visit({ kind: "artifacts", id }); }
  /** Adopt the exact committed artifact into its own conversation and open the composer with an editable
   * revision request. Nothing is sent: the owner still reviews the text and presses Send. */
  async function reviseArtifact(item: ClientArtifactItem) {
    const id = item.conversationId, epoch = privacyEpoch.current, view = viewTurn.current, current = drafts[id];
    if (current?.pending || current?.recoveryId || current?.pendingSteer) { navigate(id); return; }
    // Refuse before copying when the next message has no room, instead of opening a draft without the file.
    const room = (draft: Draft | undefined) => !capabilities?.available || (draft?.chips.length ?? 0) < capabilities.limits.messageFiles && (draft?.chips.reduce((sum, chip) => sum + chip.bytes, 0) ?? 0) + item.artifact.bytes <= capabilities.limits.messageBytes;
    if (!room(current)) throw new JitClientError("file_message_limit", 413, "not_sent");
    const upload = await client.artifactInput(item.artifact.id, { requestId: uid(), conversationId: id, sha256: item.artifact.sha256 });
    if (epoch !== privacyEpoch.current) return;
    if (upload.state !== "ready" || !upload.receipt) throw new JitClientError(upload.code ?? "file_unavailable", 409, "response");
    const receipt = upload.receipt, start = t("s16.artifact.reviseStart"), template = start + t("s16.artifact.reviseEnd");
    const latest = draftsRef.current[id];
    if (latest?.pending || latest?.recoveryId || latest?.pendingSteer) return;
    if (!latest?.chips.some(chip => chip.receipt?.id === receipt.id)) {
      if (!room(latest)) throw new JitClientError("file_message_limit", 413, "response");
      change(id, draft => draft.chips.some(chip => chip.receipt?.id === receipt.id) ? draft : { ...draft, text: draft.text.trim() ? draft.text : template, chips: [...draft.chips, { key: uid(), name: receipt.name, bytes: receipt.bytes, state: "ready", receipt, uploadId: upload.id }] });
    }
    // The owner may have moved on while the copy was prepared: keep the draft, do not pull them back.
    if (view !== viewTurn.current) return;
    revisionCaret.current = { template, offset: start.length };
    navigate(id);
  }
  function openComputers() { visit({ kind: "computers" }); }
  function openBots(page: BotsPage) { visit({ kind: "bots", page }); }
  function openConnections(seed: ConnectionSeed | null = null) { visit({ kind: "connections", seed }); }
  /** A fresh conversation with this Bot. It is bound to the Bot only when its first message is sent. */
  function startChat(botId: string) { const next = uid(); setChosenBot(current => ({ ...current, [next]: botId })); navigate(next); requestAnimationFrame(() => composer.current?.focus()); }
  function openMemory(id: string | null = null) { visit({ kind: "memory", id }); }
  function navigate(id: string) { visit({ kind: "chat", id }); }
  useEffect(() => {
    if (chatView) history.replaceState(null, "", addressOf(view, fragmentId(location.hash)));
    void bootstrap();
    const pop = () => visit(destinationAt(location, uid), true);
    window.addEventListener("popstate", pop); return () => { window.removeEventListener("popstate", pop); generation.current++; privacyEpoch.current++; refreshing.current?.stop.abort(); for (const transfer of transfers.current.values()) transfer.stop.abort(); client.clear(); };
  }, []);
  useEffect(() => {
    if (!boot) return;
    void refresh(conversation);
    const poll = () => {
      if (document.visibilityState === "visible") void refresh(conversation, true);
      timer = setTimeout(poll, refreshInterval);
    };
    let timer = setTimeout(poll, refreshInterval - pollLead);
    // A suspended tab may have missed every deadline. Revalidate its transcript on return.
    const resume = () => {
      if (document.visibilityState !== "visible") return;
      clearTimeout(timer);
      void refresh(conversation);
      timer = setTimeout(poll, refreshInterval - pollLead);
    };
    document.addEventListener("visibilitychange", resume);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", resume); };
  }, [conversation, !!boot, view]);
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  // A message that waits for the Claude account shows its current state, such as when the used-up limit resets.
  const claudeHold = claude ? rows.findLast(row => ["quota_exceeded", "route_needs_login", "harness_billing_unproven"].includes(row.needsYou?.code ?? "") && providerOf(row) === "claude")?.requestId : undefined;
  useEffect(() => {
    if (!chatView || !claudeHold) return;
    const stop = new AbortController(), epoch = privacyEpoch.current;
    void client.claudeAccount(undefined, stop.signal).then(view => { if (!stop.signal.aborted && epoch === privacyEpoch.current) updateClaude(view); }).catch(() => { /* The notice still names the next step. */ });
    return () => stop.abort();
  }, [view, claudeHold]);
  // BOT16-01: chat proposal cards come from the protected Bots page read, only when a row drafted one.
  const proposalRows = rows.filter(row => row.evidence.some(evidence => evidence.tool === "propose_bot")).map(row => row.requestId).join(",");
  useEffect(() => {
    if (!chatView || !proposalRows || !boot?.capabilities.bots?.available) return;
    const stop = new AbortController(), epoch = privacyEpoch.current;
    void client.bots(stop.signal).then(data => { if (!stop.signal.aborted && epoch === privacyEpoch.current) setBotsData(data); }).catch(error => { if (!stop.signal.aborted && error instanceof JitClientError && [401, 403].includes(error.status ?? 0)) hidePrivate(error); });
    return () => stop.abort();
  }, [view, proposalRows, !!boot?.capabilities.bots?.available]);
  // CONN16-01: chat connection cards come from the protected Connections read, only when a row suggested one.
  const connectionRows = rows.filter(row => row.evidence.some(evidence => evidence.tool === "propose_connection")).map(row => row.requestId).join(",");
  useEffect(() => {
    if (!chatView || !connectionRows || !boot?.capabilities.connections?.available) return;
    const stop = new AbortController(), epoch = privacyEpoch.current;
    void client.connections(stop.signal).then(data => { if (!stop.signal.aborted && epoch === privacyEpoch.current) setConnectionsData(data); }).catch(error => { if (!stop.signal.aborted && error instanceof JitClientError && [401, 403].includes(error.status ?? 0)) hidePrivate(error); });
    return () => stop.abort();
  }, [view, connectionRows, !!boot?.capabilities.connections?.available]);
  const menuButton = useRef<HTMLButtonElement>(null);
  const rail = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const panel = rail.current;
    if (!menu || !panel) return;
    const narrow = matchMedia("(max-width: 900px)");
    const resize = () => { if (!narrow.matches) setMenu(false); };
    narrow.addEventListener("change", resize);
    panel.querySelector<HTMLElement>(".rail-new")?.focus();
    const trap = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector("dialog:modal")) return;
      if (event.key === "Escape") { event.preventDefault(); setMenu(false); return; }
      if (event.key !== "Tab") return;
      const controls = [...panel.querySelectorAll<HTMLElement>("button:enabled,a[href]")];
      const first = controls[0], last = controls.at(-1);
      if (document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    };
    document.addEventListener("keydown", trap);
    return () => {
      document.removeEventListener("keydown", trap);
      narrow.removeEventListener("change", resize);
      if (panel.contains(document.activeElement)) menuButton.current?.focus();
    };
  }, [menu]);
  async function upload(id: string, chip: Chip) {
    const transfer = { stop: new AbortController(), cancelled: false }; transfers.current.set(chip.key, transfer);
    const update = (patch: Partial<Chip>) => { if (!transfer.cancelled) change(id, draft => ({ ...draft, chips: draft.chips.map(current => current.key === chip.key ? { ...current, ...patch } : current) })); };
    let timer: ReturnType<typeof setInterval> | undefined, checking = false;
    const polling = new AbortController();
    update({ state: "uploading" });
    try {
      if (!chip.file) throw new JitClientError("file_unavailable", null, "not_sent");
      const bytes = new Uint8Array(await chip.file.arrayBuffer());
      if (transfer.cancelled) return;
      const sha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(value => value.toString(16).padStart(2, "0")).join("");
      const command = chip.command ?? { requestId: uid(), conversationId: id, name: chip.name, bytes: bytes.length, sha256 }; update({ command });
      let status = chip.uploadId ? await client.uploadStatus(chip.uploadId, transfer.stop.signal) : await client.createUpload(command, transfer.stop.signal);
      update({ uploadId: status.id });
      if (transfer.cancelled) { await client.withdrawUpload(status.id); return; }
      const uploadId = status.id;
      // The phase comes from the server journal. No transfer percentage or fabricated validation delay.
      timer = setInterval(() => {
        if (checking || transfer.cancelled || polling.signal.aborted) return;
        checking = true;
        void client.uploadStatus(uploadId, AbortSignal.any([transfer.stop.signal, polling.signal])).then(current => {
          if (!polling.signal.aborted && !transfer.stop.signal.aborted && current.state === "validating") update({ state: "validating" });
        }).catch(error => { if (!polling.signal.aborted && error instanceof JitClientError && (error.status === 401 || error.status === 403)) { hidePrivate(error.code); transfer.stop.abort(); } }).finally(() => { checking = false; });
      }, 400);
      if (status.state === "created") status = await client.uploadBytes(status.id, bytes, transfer.stop.signal);
      // An uncertain upload reply may leave a live receiver/parser. Recover identity without replaying bytes.
      const until = Date.now() + 65000;
      while (["uploading", "validating"].includes(status.state) && !transfer.stop.signal.aborted && Date.now() < until) {
        if (status.state === "validating") update({ state: "validating" });
        await new Promise<void>(resolve => setTimeout(resolve, 400));
        status = await client.uploadStatus(status.id, transfer.stop.signal);
      }
      if (transfer.cancelled) { await client.withdrawUpload(status.id); return; }
      if (status.state !== "ready" || !status.receipt) throw new JitClientError(status.code ?? "file_unavailable", 409, "response");
      update({ state: "ready", receipt: status.receipt });
    } catch (error) { if (!transfer.cancelled) { update({ state: "error", code: errorCode(error) }); if (error instanceof JitClientError && (error.status === 401 || error.status === 403)) hidePrivate(error); } }
    finally { clearInterval(timer); polling.abort(); if (transfers.current.get(chip.key) === transfer) transfers.current.delete(chip.key); }
  }
  function choose(files: FileList | File[] | null) {
    // A retained steer resends text only; no file may join the draft until it resolves.
    if (!files?.length || !capabilities?.available || pendingId || draft.pendingSteer) return;
    if (assistant && !workspaceReady) { reviewWorkspace(); return; }
    const id = conversation, selected = [...files];
    if (draft.chips.length + selected.length > capabilities.limits.messageFiles || draft.chips.reduce((sum, chip) => sum + chip.bytes, 0) + selected.reduce((sum, file) => sum + file.size, 0) > capabilities.limits.messageBytes) { setError("file_message_limit"); return; }
    const chips = selected.map(file => ({ key: uid(), file, name: file.name, bytes: file.size, state: "selected" as const }));
    change(id, draft => ({ ...draft, chips: [...draft.chips, ...chips] }));
    for (const chip of chips) {
      const extension = chip.name.split(".").at(-1)!.toLowerCase(), limit = capabilities.formats?.find(format => format.extension === extension)?.bytes ?? capabilities.limits.fileBytes;
      if (!chip.bytes || chip.bytes > limit || !capabilities.extensions.includes(extension)) change(id, draft => ({ ...draft, chips: draft.chips.map(current => current.key === chip.key ? { ...current, state: "error", code: "file_type_or_size_unavailable" } : current) }));
      else void upload(id, chip);
    }
  }
  async function remove(chip: Chip) {
    const transfer = transfers.current.get(chip.key); if (transfer) { transfer.cancelled = true; transfer.stop.abort(); }
    change(conversation, draft => ({ ...draft, chips: draft.chips.filter(current => current.key !== chip.key) }));
    if (chip.uploadId && chip.file) try { await client.withdrawUpload(chip.uploadId); } catch (error) { hidePrivate(error); }
  }
  async function selectReceipt(receipt: FileReceipt) {
    if (pendingId || draft.pendingSteer || !capabilities?.available || draft.chips.some(chip => chip.receipt?.id === receipt.id)) return;
    const id = conversation, epoch = privacyEpoch.current;
    try {
      const current = await client.uploadStatus(receipt.id);
      if (epoch !== privacyEpoch.current || target.current !== id) return;
      if (current.state !== "ready" || !current.receipt || current.conversationId !== id || current.receipt.sha256 !== receipt.sha256) throw new JitClientError("file_unavailable", 409, "response");
      if (draft.chips.length >= capabilities.limits.messageFiles || draft.chips.reduce((sum, chip) => sum + chip.bytes, 0) + current.receipt.bytes > capabilities.limits.messageBytes) throw new JitClientError("file_message_limit", 413, "not_sent");
      const chip: Chip = { key: uid(), name: current.receipt.name, bytes: current.receipt.bytes, state: "ready", receipt: current.receipt, uploadId: current.id };
      change(id, draft => draft.pending || draft.recoveryId || draft.pendingSteer || draft.chips.some(selected => selected.receipt?.id === receipt.id) || draft.chips.length >= capabilities.limits.messageFiles || draft.chips.reduce((sum, selected) => sum + selected.bytes, 0) + chip.bytes > capabilities.limits.messageBytes ? draft : { ...draft, chips: [...draft.chips, chip] }); composer.current?.focus();
    } catch (error) { if (epoch === privacyEpoch.current) hidePrivate(error); }
  }
  async function sendSteer() {
    const id = conversation, retained = draft.pendingSteer;
    if (sending || !boot || !retained && !steering) return;
    try {
      const command = retained ?? client.prepareSteer(id, steering!.requestId, draft.text);
      change(id, current => ({ ...current, pendingSteer: command })); setSending(true);
      await client.steer(command); change(id, () => empty());
      if (id === target.current) await refresh(id);
    } catch (error) {
      if (error instanceof JitClientError && (error.outcome === "not_sent" || error.outcome === "response")) change(id, ({ pendingSteer: _steer, ...current }) => current);
      if (id === target.current) hidePrivate(error, error instanceof JitClientError && error.outcome === "unknown");
    } finally { setSending(false); }
  }
  /** Moves the composer text into a fresh, independent conversation instead of steering the running work. */
  function separateConversation() { const text = draft.text, next = uid(); change(conversation, current => ({ ...current, text: "" }));
    // The same Bot answers there. A group has its own chat, so its text goes to the main Bot.
    if (currentBot && !snapshot?.groupName) setChosenBot(current => ({ ...current, [next]: currentBot.id }));
    setDrafts(current => ({ ...current, [next]: { ...empty(), text } })); navigate(next); requestAnimationFrame(() => composer.current?.focus()); }
  /** Puts an unapplied steer back into the composer; the owner decides whether to send it. */
  function reuseSteer(item: ConversationSteer) { change(conversation, current => ({ ...current, text: item.text })); requestAnimationFrame(() => composer.current?.focus()); }
  /** Take a refused message back into the composer and ask. True when the refusal was only about who receives this chat. */
  function askRecipient(id: string, error: unknown, query?: string) {
    const provider = error instanceof JitClientError && error.outcome === "response" &&
      (error.code === "anthropic_review_required" ? "claude" : error.code === "openai_review_required" ? "codex" : null);
    if (!provider) return false;
    change(id, ({ pending: _pending, notFound: _notFound, ...draft }) => draft);
    if (chatPath() === id) history.replaceState(null, "", `/s16/chat/${id}`);
    if (id === target.current) setRecipient({ provider, query });
    return true;
  }
  async function send(query?: string, reviewed?: ChatProvider) {
    const publicQuery = query !== undefined;
    if (publicQuery && (!assistant || !selectable || !query.trim() || query.length > 280 || draft.chips.length || steerMode)) return;
    if (textOnly && needsAccount) { openAccount(); return; }
    if (steerMode) return sendSteer();
    if (sending || sendLock.current || pendingId || draft.chips.some(chip => chip.state !== "ready") || !boot) return;
    const id = conversation;
    // Local drafting shortcuts only open the review form. Never interpret quoted text or attachments as commands.
    if (!publicQuery && !textOnly && boot.capabilities.bots?.available && !draft.chips.length) {
      const text = draft.text.trim();
      const localized = t("s16.bots.createPrompt");
      const create = /^(?:create|add) (?:a |an )?(?:bot (?:named |called )?(.{1,60})|(.{1,60}) (?:bot|reviewer))$/iu.exec(text);
      if (!assistant && (create || text.startsWith(localized + " "))) {
        const name = text.startsWith(localized + " ") ? text.slice(localized.length + 1) : create?.[1] ?? create?.[2] ?? "";
        openBots({ kind: "new", seed: { contract: "s16-bot-draft/v1", name, responsibility: "", excluded: [], assignments: true, selection: null } });
        return;
      }
      if (currentBot && (text === t("s16.bots.editPrompt") || /^(?:edit|customize) (?:this |my )?bot[.]?$/iu.test(text))) {
        openBots({ kind: "bot", id: currentBot.id });
        return;
      }
    }
    // In a group, a leading @ can name a member that uses another account. Only the service knows which one, so it checks that account.
    const addressed = !!snapshot?.groupName && draft.text.trimStart().startsWith("@");
    if (addressed && assistant && !workspaceReady) { reviewWorkspace(); return; }
    // Signing in is separate from sending. Preserve the unsent draft for the owner to review.
    if (needsAccount && !addressed) { openAccount(); return; }
    // One send at a time, held from the Bot binding through the message submission: a second press cannot start it twice.
    sendLock.current = true; setSending(true);
    try {
      if (addressed) { /* The service holds the message when the named Bot's account is not ready. */ }
      else if (onClaude) {
        const current = await client.claudeAccount();
        if (handoffView !== viewTurn.current || handoffPrivacy !== privacyEpoch.current || id !== target.current) return;
        updateClaude(current);
        // The card names what is missing or when the limit resets. The draft stays here.
        if (!current.chat || claudeLimit(claudeCapability(current), selectable ? picked!.model : "")) { openClaudeSettings(); return; }
        if (selectable && !current.choices?.some(m => m.model === picked!.model && m.efforts.includes(picked!.effort))) return;
      } else if (textOnly || assistant) {
        const current = await client.codexAccount();
        if (handoffView !== viewTurn.current || handoffPrivacy !== privacyEpoch.current || id !== target.current) return;
        updateAccount(current);
        if (current.state !== "connected") { openCodexSettings(); return; }
        if (assistant && !current.workspace && (draft.chips.length || currentBot && !currentBot.main || snapshot?.groupName)) { reviewWorkspace(); return; }
        if (selectable && (!picked || !current.choices?.some(m => m.model === picked.model && m.efforts.includes(picked.effort)))) return;
      }
      await bindChosen(id);
      if (handoffView !== viewTurn.current || handoffPrivacy !== privacyEpoch.current) return;
      // Attaching never starts work. An explicit Send with an empty caption asks for a summary.
      let text = query ?? draft.text;
      if (assistant && !text.trim() && draft.chips.length) {
        const method = reportTools && currentBot && boot.capabilities.skills?.available
          ? await reportDefault(client, currentBot.id, t) : null;
        if (handoffView !== viewTurn.current || id !== target.current || privacyEpoch.current !== handoffPrivacy || draftsRef.current[id] !== draft) return;
        text = method ?? t("s16.report.summarize");
      }
      const command = client.prepareMessage(id, text, draft.chips.map(chip => ({ id: chip.receipt!.id, sha256: chip.receipt!.sha256 })), selectable ? picked : undefined, publicQuery, reviewed); change(id, draft => ({ ...draft, pending: command })); setSending(true); if (chatPath() === id) history.replaceState(null, "", `/s16/chat/${id}#${command.requestId}`);
      await client.send(command); if (id === target.current) follow.current = true;
      change(id, afterSend); if (chatPath() === id) { history.replaceState(null, "", `/s16/chat/${id}`); await refresh(id); }
      setVoiceSession(value => value + 1);
      await refreshMetadata();
    } catch (error) {
      if (askRecipient(id, error, query)) return;
      if (error instanceof JitClientError && (error.outcome === "not_sent" || error.outcome === "response" && ["invalid_text", "file_unavailable", "file_count_limit", "file_message_limit", "body_too_large", "invalid_contract", "invalid_body", "outside_scope", "upload_unavailable"].includes(error.code))) change(id, ({ pending: _pending, notFound: _notFound, ...draft }) => draft);
      if (id === target.current) hidePrivate(error, error instanceof JitClientError && error.outcome === "unknown");
    } finally { sendLock.current = false; setSending(false); }
  }
  /** BOT16-01: a new conversation is bound to its chosen Bot before its first message or routine; a started one keeps its Bot. */
  async function bindChosen(id: string) {
    const chosen = chosenBot[id];
    if (!rows.length && chosen && chosen !== snapshot?.botId && boot?.capabilities.bots?.available) await client.botCommand({ contract: "s16-bot-command/v1", requestId: uid(), kind: "conversation.bind", conversationId: id, botId: chosen });
  }
  async function recover(id = conversation, requestId = drafts[id]?.pending?.requestId ?? drafts[id]?.recoveryId) {
    if (!requestId) return; const epoch = privacyEpoch.current;
    try { const found = await client.request(requestId); if (epoch !== privacyEpoch.current) return; if (found.conversationId !== id) throw new JitClientError("client_recovery_scope_mismatch", null, "response"); change(id, afterSend); if (chatPath() === id) { history.replaceState(null, "", `/s16/chat/${id}`); await refresh(id); } }
    catch (error) { if (epoch !== privacyEpoch.current) return; if (error instanceof JitClientError && error.status === 404) change(id, draft => ({ ...draft, notFound: true })); else hidePrivate(error); }
  }
  function composeReplacement() { if (!draft.recoveryId || !draft.notFound) return; change(conversation, () => empty()); history.replaceState(null, "", `/s16/chat/${conversation}`); requestAnimationFrame(() => composer.current?.focus()); }
  async function resend() { if (!draft.pending || !draft.notFound || sending) return; const id = conversation; setSending(true); try { await client.send(draft.pending); change(id, afterSend); if (chatPath() === id) { history.replaceState(null, "", `/s16/chat/${id}`); await refresh(id); } } catch (error) { if (!askRecipient(id, error, "web" in draft.pending && draft.pending.web ? draft.pending.text : undefined)) hidePrivate(error); } finally { setSending(false); } }
  const canStopGitHub = (row: ClientRequest["row"]) => !!row.github && ["active", "waiting_ci", "waiting_review", "waiting_owner", "remediating"].includes(row.github.state);
  const status = (state: string) => t(state === "done" ? "s16.chat.done" : state === "working" || state === "inspecting" ? "s16.chat.working" : state === "understanding" ? "s16.chat.understanding" : state === "received" ? "s16.chat.received" : state === "stopped" ? "s16.chat.stopped" : "s16.chat.hold");
  const artifactCards = (items: FileArtifact[]) => { const epoch = privacyEpoch.current; return items.map(artifact => <ArtifactFileCard key={artifact.id} artifact={artifact} client={client} t={t} html={htmlPreview} onPreview={(file, focus) => { returnFocus.current = focus; setPreview(file); }} onFailure={error => { if (epoch === privacyEpoch.current) hidePrivate(error); }} />); };
  const fileDetails = (file: FileReceipt) => <details className="source-details"><summary>{t("s16.files.about")}</summary><p>{t("s16.files.original")} · {file.mime} · {file.bytes.toLocaleString()} bytes</p><code>{file.sha256}</code>{file.contract === "s16-file-receipt/v2" && <><p>{t("s16.files.transformed")} · {file.representation.mime} · {file.representation.bytes.toLocaleString()} bytes</p>{file.representation.pages !== null ? <p>{t("s16.files.pages", { count: file.representation.pages })}</p> : <p>{file.representation.originalWidth} × {file.representation.originalHeight} → {file.representation.width} × {file.representation.height} px</p>}<code>{file.representation.sha256}</code></>}</details>;
  const handoffView = viewTurn.current, handoffPrivacy = privacyEpoch.current;
  function selectDetail(next: Destination) {
    if (handoffView !== viewTurn.current || handoffPrivacy !== privacyEpoch.current) return;
    history.replaceState(history.state, "", addressOf(next));
  }
  const watchNeedsYou = (vmId: string, title: string, cardId: string, takeoverId: string | null) => { if (handoffView === viewTurn.current && handoffPrivacy === privacyEpoch.current && chatPath()) { needsYouReturnFocus.current = null; closePreview(); setWorkspace({ vmId, title, cardId, takeoverId }); } };
  const voiceEnabled = chatView && !!boot?.capabilities.voice?.available && !authHidden;
  const canCapture = !pendingId && !draft.pendingSteer && !sending && !archivedBot;
  const voiceCapability = boot?.capabilities.voice, callEnabled = voiceEnabled && !!voiceCapability?.available && voiceCapability.callContract === 's16-voice-call/v1';
  const call: ReturnType<typeof useVoiceCall> = useVoiceCall({ client, enabled: callEnabled, canStart: canCapture, conversationId: conversation, scope: `${conversation}:${privacyEpoch.current}:${viewTurn.current}:${voiceSession}`, steerTarget: steering?.requestId ?? null,
    async beforeStart() { voice.cancel(); await bindChosen(conversation); }, onAccepted() { void refresh(conversation); }, onFailure: hidePrivate });
  const voice: ReturnType<typeof useVoice> = useVoice({ client, enabled: voiceEnabled && !call.active, canCapture, conversationId: conversation, scope: `${conversation}:${privacyEpoch.current}:${viewTurn.current}:${voiceSession}`, onFailure: hidePrivate,
    onTranscript(text) {
      const current = draftsRef.current[conversation] ?? empty();
      if (!canCapture || current.pending || current.pendingSteer || current.recoveryId) throw Error("voice_composer_unavailable");
      const combined = current.text ? `${current.text}\n${text}` : text;
      if (new TextEncoder().encode(combined).byteLength > 16384) throw Error("voice_text_too_large");
      change(conversation, draft => ({ ...draft, text: combined })); requestAnimationFrame(() => composer.current?.focus());
    } });
  useEffect(() => { if (snapshot) voice.currentReply(rows); }, [snapshot, historicalRow]);
  // Presentation only: which shell the main column shows, the reply whose text was just copied, and a composer that grows with its text.
  const reportTools = assistant && !!currentBot?.main && !snapshot?.groupName && !archivedBot && !needsAccount && !!capabilities?.available;
  function useMethod(text: string) {
    if (handoffPrivacy !== privacyEpoch.current || target.current !== conversation || pendingId || sending) return;
    change(conversation, current => ({ ...current, text: current.text ? current.text + "\n" + text : text }));
    requestAnimationFrame(() => composer.current?.focus());
  }
  const hasScreen = chatView && !library && !textOnly && !archivedBot && !authHidden && boot?.capabilities.computers?.available && boot.capabilities.computers.screen;
  const studio = hasScreen && !protectedView ? workspace : null;
  useEffect(() => { if (protectedView) setWorkspace(null); }, [protectedView]);
  function openWorkspace(requestId: string | null = null) {
    if (assistant && needsAccount) { openAccount(); return; }
    if (assistant && !workspaceReady) { reviewWorkspace(); return; }
    workspaceFromRequest.current = requestId;
    if (preview) closePreview();
    setMenu(false); setWorkspace("choose");
  }
  function closeWorkspace() {
    setWorkspace(null);
    if (studio && studio !== "choose" && studio.cardId) {
      needsYouReturnFocus.current = studio.cardId;
      void refresh();
    } else {
      const requestId = workspaceFromRequest.current;
      requestAnimationFrame(() => {
        const opener = requestId ? document.getElementById(`request-${requestId}`)?.querySelector<HTMLButtonElement>(".view-work") : null;
        (opener ?? workspaceOpener.current)?.focus();
      });
    }
  }
  const paused = (row: ClientRequest["row"]) => !!row.control && row.control.state !== "available";
  async function changePause(row: ClientRequest["row"]) {
    if (!row.control || handoffPrivacy !== privacyEpoch.current || target.current !== conversation) return false;
    let confirmed = false;
    try {
      await client.controlWork(row.requestId, !paused(row), row.control.version);
      confirmed = true;
    } catch (error) {
      if (handoffPrivacy === privacyEpoch.current && error instanceof JitClientError && [401,403].includes(error.status ?? 0)) hidePrivate(error);
    }
    if (handoffPrivacy === privacyEpoch.current && target.current === conversation) await refresh(conversation);
    return confirmed;
  }
  async function stopRequest(requestId: string) {
    try {
      await client.stop(requestId);
      if (handoffPrivacy !== privacyEpoch.current || target.current !== conversation) return false;
      await refresh(conversation);
      return true;
    } catch (error) {
      if (handoffPrivacy === privacyEpoch.current) hidePrivate(error);
      return false;
    }
  }
  const [copied, setCopied] = useState<string | null>(null);
  function copyReply(requestId: string, text: string) { void navigator.clipboard?.writeText(text).then(() => { setCopied(requestId); setTimeout(() => setCopied(current => current === requestId ? null : current), 1600); }).catch(() => {}); }
  useEffect(() => { const field = composer.current; if (!field) return; field.style.height = "auto"; field.style.height = `${Math.min(field.scrollHeight, Math.round(innerHeight * .32))}px`; }, [draft.text, conversation, chatView, !!boot]);
  const preferences = useRef<HTMLDialogElement>(null);
  const inbox = useRef<HTMLDialogElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const readingPositions = useRef(new Map<string, number | null>());
  const follow = useRef(true);
  const last = rows.at(-1);
  // Follow new replies only while the owner is near the end. A search or inbox jump owns focus.
  const revisionCaret = useRef<{ template: string; offset: number } | null>(null);
  const restoreReading = useRef(false);
  useLayoutEffect(() => {
    restoreReading.current = chatView;
    if (!viewTurn.current) return;
    const field = composer.current, caret = revisionCaret.current;
    revisionCaret.current = null;
    if (chatView && !searchSource.current && field) {
      const offset = caret?.template === field.value ? caret.offset : field.value.length;
      field.setSelectionRange(offset, offset);
      field.focus({ preventScroll: true });
    }
    else if (!chatView && !document.querySelector("dialog[open]")) {
      document.querySelector<HTMLElement>(".feature-heading h1")?.focus({ preventScroll: true });
    }
  }, [view]);
  useLayoutEffect(() => {
    const list = transcript.current;
    if (!list || !last) return;
    if (historicalFocus.current || searchSource.current) {
      restoreReading.current = false; follow.current = false; return;
    }
    if (restoreReading.current) {
      restoreReading.current = false;
      const top = readingPositions.current.get(conversation);
      follow.current = top == null;
      if (top != null) { list.scrollTop = top; return; }
    }
    if (!assistant || !follow.current) return;
    list.scrollTop = list.scrollHeight;
  }, [assistant, conversation, last?.requestId, last?.state, last?.result?.text, last?.children?.length, botsData, createdHelper]);
  const openInbox = () => { setMenu(false); inbox.current?.showModal(); };
  function openPending(id: string, requestId: string) {
    inbox.current?.close();
    if (conversation === id && chatView) { void viewContinuation(requestId); return; }
    searchSource.current = { kind: "chat", conversationId: id, requestId };
    navigate(id);
  }
  function toolEvidence(row: ClientRequest["row"]) {
    // Personal chat already shows these as a proposal or a work summary.
    const notes = assistant ? row.evidence.filter(item => item.isError ||
      item.tool !== "propose_bot" && !(item.tool === "delegate" && row.children?.length)) : row.evidence;
    return notes.length > 0 && <details><summary>{t("s15.library.evidence_count").replace("{n}", String(notes.length))}</summary>
      {notes.map(item => <p key={item.id}><code>{item.tool}</code> · {item.isError ? t("s16.chat.hold") : t("s16.chat.done")}</p>)}
    </details>;
  }
  function answerText(result: NonNullable<ClientRequest["row"]["result"]>) {
    return assistant && result.excerptStart ? result.text.slice(0, result.excerptStart) : result.text;
  }
  function answerOptions(row: ClientRequest["row"]) {
    const records = snapshot?.modelUsage?.records.filter(step => step.requestId === row.requestId) ?? [];
    const evidence = toolEvidence(row);
    const report = reportTools && currentBot && workspaceReady && row.result && row.state === "done" && !!row.files?.inputs.length &&
      boot?.capabilities.skills?.available && <ReportMethod client={client} t={t} botId={currentBot.id} onFailure={hidePrivate} onUse={useMethod}
        blocked={sending || refreshingMetadata}
        schedule={boot.capabilities.routines?.available ? () => openRoutines(null, { conversationId: conversation, instruction: t("s16.report.daily"), nonce: Date.now(), choice: routineChoice }) : undefined} />;
    const excerpts = assistant && row.result?.excerptStart ? row.result.text.slice(row.result.excerptStart).trim() : "";
    const navigation = assistant && row.requestId === rows.at(-1)?.requestId &&
      !row.routine && !row.delegation && !row.github && !row.githubReport && !row.slips.length &&
      (row.state === "done" || row.serviceNotice === "harness_unavailable") &&
      <button type="button" className="memory-link recent-toggle" onClick={async () => {
        try {
          await client.setRecent(row.requestId, !!row.hiddenFromRecent);
          if (handoffPrivacy !== privacyEpoch.current) return;
          await refreshMetadata();
          if (handoffPrivacy === privacyEpoch.current && target.current === conversation) await refresh(conversation);
        } catch (error) { if (handoffPrivacy === privacyEpoch.current) hidePrivate(error); }
      }}>{t(row.hiddenFromRecent ? "s16.chat.showRecent" : "s16.chat.hideRecent")}</button>;
    if (!navigation && !excerpts && !report && !evidence && !row.skills?.length && !records.length && !snapshot?.modelUsage?.truncated) return null;
    const body = <>
      {report}
      {excerpts && <section className="answer-sources"><strong>{t("s16.artifact.sources")}</strong><p>{excerpts}</p></section>}
      {snapshot?.modelUsage && <ModelUsage records={records} truncated={snapshot.modelUsage.truncated} t={t} />}
      {!!row.skills?.length && <details><summary>{t("s16.skills.used", { count: row.skills.length })}</summary><ul>{row.skills.map((use, index) => <li key={index}><code>{use.skillId}</code><br /><code>{use.pin}</code>{use.unitId && <p className="meta">{use.unitId}</p>}</li>)}</ul></details>}
      {evidence}
      {navigation}
    </>;
    return assistant ? <details className="answer-options">
      <summary className="icon-button" aria-label={t("s16.chat.options")} title={t("s16.chat.options")}><Icon name="more" /></summary>
      <div>{body}</div>
    </details> : body;
  }
  const activeChild = (state: string) => ["working", "inspecting", "understanding", "received"].includes(state);
  function childSummary(children: { state: string }[]) {
    const done = children.filter(child => child.state === "done").length;
    const incomplete = children.some(child => !activeChild(child.state) && child.state !== "done");
    return t(incomplete ? "s16.bots.partsPartial" : done === children.length ? "s16.bots.partsDone" : "s16.bots.partsWorking",
      { done, count: children.length });
  }
  const ConversationTitle = chatView ? "h1" : "div";
  function featureBody() {
    if (!boot) return !error && <p role="status">{t("s16.common.loading")}</p>;
    switch (view.kind) {
      case "chat": return null;
      case "search":
        if (!boot.capabilities.search?.available) return <p role="status">{t("s16.common.error")}</p>;
        return <SearchView key={privacyEpoch.current}
          client={client} t={t} locale={locale} kinds={boot.capabilities.search.kinds} bots={roster.map(bot => ({ id: bot.id, name: botName(t, bot) }))} pending={searchPending}
          onPendingChange={setSearchPending} onOpen={openSearchSource} onClose={() => navigate(conversation)}
          onFailure={hidePrivate} />;
      case "connections":
        return <ConnectionsView key={`${privacyEpoch.current}:${view.seed?.requestId ?? ""}`}
          client={client} t={t} locale={locale}
          available={!!boot.capabilities.connections?.available} skillsAvailable={!!boot.capabilities.skills?.available} seed={view.seed ?? null}
          oauth={!viewTurn.current && oauth?.hash === location.hash ? oauth : null}
          onFailure={hidePrivate}
          onOpenConversation={navigate} />;
      case "bots":
        return <BotsView key={privacyEpoch.current}
          client={client} t={t} locale={locale}
          available={!!boot.capabilities.bots?.available} modelsAvailable={!!boot.capabilities.models?.available}
          onAccount={account?.available ? openCodexSettings : undefined} page={view.page} onNavigate={openBots} onStartChat={startChat}
          onOpenConversation={navigate} onChanged={() => { if (handoffPrivacy === privacyEpoch.current) void refreshMetadata(); }}
          onFailure={hidePrivate} />;
      case "computers":
        return <ComputersView key={privacyEpoch.current}
          client={client} t={t} locale={locale} names={Object.fromEntries(roster.filter(bot => !bot.main).map(bot => [bot.id, bot.name]))}
          available={!!boot.capabilities.computers?.available}
          files={!!(boot.capabilities.computers?.available && boot.capabilities.computers.files)} screen={!!(boot.capabilities.computers?.available && boot.capabilities.computers.screen)}
          onFailure={hidePrivate} />;
      case "routines":
        return <RoutinesView key={`${privacyEpoch.current}:${view.id ?? ""}`}
          client={client} t={t} locale={locale}
          available={!!boot.capabilities.routines?.available} artifacts={!!(boot.capabilities.routines?.available && boot.capabilities.routines.reactions.artifacts)}
          initialRoutine={view.id} seed={view.seed ?? null}
          onFailure={hidePrivate} onClaude={claude ? openClaudeSettings : undefined}
          onOpenConversation={navigate} onAttention={value => { if (handoffPrivacy === privacyEpoch.current) setRoutineAttention(value); }} onSelect={id => selectDetail({ kind: "routines", id })} />;
      case "memory":
        return <MemoryView key={`${privacyEpoch.current}:${view.id ?? ""}`}
          client={client} t={t} locale={locale}
          available={!!boot.capabilities.memory?.available} initialClaim={view.id}
          onFailure={hidePrivate}
          onOpenConversation={navigate} onSelect={id => selectDetail({ kind: "memory", id })} />;
      case "artifacts":
        if (libraryAvailable) return <ArtifactLibrary key={`${privacyEpoch.current}:${view.id ?? ""}`}
          client={client} t={t} locale={locale} revisions={artifactCaps?.revisions === true && !!capabilities?.available} html={htmlPreview} initialArtifact={view.id}
          onFailure={hidePrivate}
          onOpenConversation={navigate} onRevise={reviseArtifact} onSelect={id => selectDetail({ kind: "artifacts", id })} />;
        return <section className="memory" aria-labelledby="library-title">
          <FeatureHeading id="library-title" title={t("s16.artifact.current")} />
          {artifactCards(rows.flatMap(row => row.files?.artifacts ?? []))}
          {!snapshot && !error && <p role="status">{t("s16.common.loading")}</p>}
          {snapshot && !rows.some(row => row.files?.artifacts.length) && <p className="memory-empty">{t("s16.artifact.empty")}</p>}
        </section>;
    }
  }
  const failure = error && <div ref={notice} tabIndex={-1} role="alert" className="notice"><p>{t(authHidden ? "s16.common.authenticationRequired" : "s16.common.error")}</p>{!assistant && <details><summary>{t("s16.common.details")}</summary><code>{error}</code></details>}</div>;
  const manageHelpers = <button className="rail-item rail-quiet manage-helpers" aria-current={botsPage ? "page" : undefined} onClick={() => openBots({ kind: "list" })}>
    <Icon name="bots" /><span className="rail-label">{t("s16.nav.allBots")}</span>
  </button>;
  const workspaceMenu = <>
      {assistant && chatView && selectable && <button type="button" className="rail-item web-trigger" aria-haspopup="dialog"
        disabled={sending || !!pendingId || steerMode || !!draft.chips.length}
        onClick={() => { setMenu(false); if (needsAccount) { openAccount(); return; } setTerms(""); webSheet.current?.showModal(); }}>
        <Icon name="globe" /><span className="rail-label">{t("s16.assistant.specific")}</span></button>}
      {!assistant && <>
      <a className="rail-item" href="/needs"><Icon name="inbox" /><span className="rail-label">{t("s16.nav.needsYou")}</span> {!!boot?.needsYou.length && <span className="count">{boot.needsYou.length}</span>}</a>
      <a className="rail-item" href="/work"><Icon name="work" /><span className="rail-label">{t("s15.nav.work")}</span></a></>}
      {boot?.capabilities.routines?.available && <button className="rail-item" aria-current={routines ? "page" : undefined} onClick={() => openRoutines()}><Icon name="repeat" /><span className="rail-label">{t("s16.nav.routines")}</span> {(routineAttention ?? boot.routines?.attention ?? 0) > 0 && <span className="count">{routineAttention ?? boot.routines?.attention}</span>}</button>}{boot?.capabilities.memory?.available ? <button className="rail-item" aria-current={memory ? "page" : undefined} onClick={() => openMemory()}><Icon name="memory" /><span className="rail-label">{t("s16.nav.memory")}</span></button> : !assistant && <a className="rail-item" href="/memory"><Icon name="memory" /><span className="rail-label">{t("s16.nav.memory")}</span></a>}{boot?.capabilities.computers?.available && <button className="rail-item" aria-current={computers ? "page" : undefined} onClick={() => openComputers()}><Icon name="computer" /><span className="rail-label">{t("s16.nav.computers")}</span></button>}{(boot?.capabilities.connections?.available || boot?.capabilities.skills?.available) ? <button className="rail-item" aria-current={connections ? "page" : undefined} onClick={() => openConnections()}><Icon name="plug" /><span className="rail-label">{t("s16.nav.connections")}</span></button> : !assistant && <a className="rail-item" href="/resources"><Icon name="plug" /><span className="rail-label">{t("s16.nav.connections")}</span></a>}
      {assistant ? boot?.capabilities.bots?.available && manageHelpers : <>
      <h2>{t("s16.nav.bots")}</h2>{roster.length ? <>{roster.filter(bot => bot.state === "active").map(bot => <button key={bot.id} className={`rail-item bot ${currentBot?.id === bot.id && !botsPage ? "selected" : ""}`} onClick={() => { if (currentBot?.id === bot.id && !rows.length && !botsPage) { navigate(conversation); return; } startChat(bot.id); }}><BotAvatar picture={bot.picture} name={botName(t, bot)} main={bot.main} /><span className="rail-label">{botName(t, bot)}</span></button>)}{manageHelpers}</> : <button className="rail-item bot selected" onClick={() => { if (searching || memory || library || routines || computers || connections) navigate(conversation); }}><BotAvatar name={t("s16.chat.title")} main /><span className="rail-label">{t("s16.chat.title")}</span></button>}
      </>}
  </>;
  return <div className={`s16-app ${assistant ? "personal" : ""} ${menu ? "nav-open" : ""} ${studio ? "workspace-open" : ""} ${collapsed ? "rail-collapsed" : ""} ${preview ? "inspector-open" : ""} ${chatView ? "chat-view" : ""}`}>
    {accountOpen && account?.available && <CodexSettings reviewWork={reviewWork} key={privacyEpoch.current} client={client} t={t} onState={updateAccount}
      onFailure={hidePrivate} onClose={() => setAccountOpen(false)} />}
    {claudeOpen && claude?.available && <ClaudeSettings key={"claude" + privacyEpoch.current} client={client} t={t} onFailure={hidePrivate} onClose={() => setClaudeOpen(false)}
      onState={updateClaude} onWorkspace={() => { setClaudeOpen(false); reviewWorkspace(); }} />}
    {recipient && <RecipientReview provider={recipient.provider} t={t} onClose={() => { setRecipient(null); composer.current?.focus(); }}
      onSend={() => { setRecipient(null); void send(recipient.query, recipient.provider); }}
      onFresh={recipient.query === undefined && !snapshot?.groupName && !draft.chips.length ? () => { setRecipient(null); separateConversation(); } : undefined} />}
    {assistant && boot && <dialog className="account-sheet" ref={inbox} aria-labelledby="inbox-title"
      onClick={event => { if (event.target === event.currentTarget) inbox.current?.close(); }}>
      <div className="account-body">
        <div className="model-heading"><h2 id="inbox-title">{t("s16.nav.needsYou")}</h2>
          <button className="icon-button" type="button" aria-label={t("s16.common.close")} onClick={() => inbox.current?.close()}><Icon name="close" /></button>
        </div>
        {boot.needsYou.map(({ conversationId, entry }) => <button className="rail-item" type="button" key={entry.id}
          onClick={() => openPending(conversationId, entry.requestId)}><Icon name="chat" /><span className="rail-label">
          {boot.conversations.find(item => item.conversationId === conversationId)?.firstMessage || t("s16.chat.receivedFiles")}</span><Icon name="external" /></button>)}
      </div>
    </dialog>}
    <a className="skip-link" href="#conversation-main" onClick={event => { event.preventDefault(); document.getElementById("conversation-main")?.focus(); }}>{t("s16.nav.chats")}</a>
    <div className="scrim" aria-hidden="true" onClick={() => setMenu(false)} />
    <nav ref={rail} className="rail" id="chat-navigation" aria-label={t("s16.common.menu")}><a className="brand" href="/s16" onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault(); navigate(conversation);
      }}><JitBloom /><span>Jit</span></a><button className="rail-item rail-new" onClick={() => navigate(uid())}><Icon name="plus" /><span className="rail-label">{t("s16.chat.new")}</span></button><button type="button" className="rail-item search-entry" aria-keyshortcuts="Meta+K Control+K" aria-current={searching ? "page" : undefined} disabled={!boot?.capabilities.search?.available} onClick={openSearch}><Icon name="search" /><span className="rail-label">{t("s16.search.title")}</span> <kbd>⌘ K</kbd></button>
      {!textOnly && <>
      {assistant && !workspaceReady && account?.state === "connected" && <button type="button" className="rail-item" onClick={reviewWorkspace}><Icon name="spark" /><span>{t("s16.assistant.enable")}</span></button>}
      <button className="rail-item files-entry" aria-current={library ? "page" : undefined} onClick={() => openLibrary()}><Icon name="file" /><span className="rail-label">{t("s16.nav.artifacts")}</span></button>
      {boot && !assistant && workspaceMenu}
      </>}
      {!!boot?.conversations.length && <h2>{t("s16.nav.recent")}</h2>}
      <div className="recent">{boot?.conversations.map(entry => <button key={entry.conversationId} aria-current={entry.conversationId === conversation && chatView ? "page" : undefined} onClick={() => navigate(entry.conversationId)}>{entry.firstMessage || t("s16.chat.receivedFiles")}</button>)}</div>
      <div className="rail-secondary">
        <button type="button" className="rail-item settings-entry" aria-haspopup="dialog"
          onClick={() => preferences.current?.showModal()}>
          <Icon name="settings" /><span className="rail-label">{t("s16.nav.settings")}</span>
          <Icon name="chevron" className="turn-right" />
        </button>
      </div>
    </nav>
    <dialog ref={preferences} className="account-sheet preferences" aria-labelledby="preferences-title"
      onClick={event => { if (event.currentTarget === event.target) preferences.current?.close(); }}>
      <div className="preferences-body">
        <div className="model-heading"><h2 id="preferences-title">{t("s16.nav.settings")}</h2>
          <button className="icon-button" type="button" aria-label={t("s16.common.close")} onClick={() => preferences.current?.close()}><Icon name="close" /></button>
        </div>
        <label className="language-control"><Icon name="globe" /><span>{t("s16.common.language")}</span> <select value={locale} onChange={event => {
          const next = event.target.value === "en" ? "en" : "th";
          setLocale(next);
          try { localStorage.setItem(languageKey, next); } catch { /* The current page still updates. */ }
        }}><option value="th">ไทย</option><option value="en">English</option></select></label>
        {boot && !textOnly && !assistant && <a className="rail-item" href="/rules" target="_blank" rel="noopener noreferrer"><Icon name="settings" /><span className="rail-label">{t("s16.start.rules")}</span></a>}{boot?.capabilities.dataExport?.available && <button type="button" className="rail-item export-entry" onClick={() => { preferences.current?.close(); setMenu(false); setExportOpen(true); }}><Icon name="download" /><span className="rail-label">{t('s16.export.title')}</span></button>}
        {account?.available && <button type="button" className="rail-item account-entry" onClick={() => { preferences.current?.close(); openCodexSettings(); }} aria-haspopup="dialog">
          <Icon name="plug" /><span className="rail-label">{t(account.state === "connected" ? "s16.codex.ready" : "s16.codex.title")}</span>{account.state === "connected" && <Icon name="check" />}
        </button>}
        {claude?.available && <button type="button" className="rail-item account-entry" onClick={() => { preferences.current?.close(); openClaudeSettings(); }} aria-haspopup="dialog">
          <Icon name="plug" /><span className="rail-label">{t(claude.state === "connected" ? "s16.claude.ready" : "s16.claude.title")}</span>{claude.state === "connected" && <Icon name="check" />}
        </button>}
        {reportTools && workspaceReady && chatView && currentBot && boot?.capabilities.skills?.available &&
          <ReportMethod key={conversation} client={client} t={t} botId={currentBot.id} onFailure={hidePrivate} blocked={sending || refreshingMetadata}
            onUse={text => { preferences.current?.close(); setMenu(false); useMethod(text); }} library />}
        {assistant && <details className="tool-menu" onClickCapture={event => {
          if (event.target instanceof Element && event.target.closest("button,a")) preferences.current?.close();
        }}>
          <summary className="rail-item"><Icon name="spark" /><span className="rail-label">{t("s16.assistant.tools")}</span><Icon name="chevron" /></summary>
          {workspaceMenu}
        </details>}
        {!textOnly && <details className="desktop-panel"><summary className="rail-item"><Icon name="desktop" /><span className="rail-label">{t("s16.desktop.title")}</span><Icon name="chevron" className="disclosure" /></summary><DesktopSettings t={t} locale={locale} onReconnect={() => { void bootstrap(); }} /></details>}
        {boot?.capabilities.notifications?.available && <div className="notify-control"><Icon name="bell" /><span>{t("s16.notify.settings")}: {t(!notifications.status ? "s16.common.loading" : notifications.status.support === "unsupported" ? "s16.notify.unsupported" : notifications.status.support === "denied" ? "s16.notify.denied" : notifications.status.code && !notifications.status.enabled ? "s16.notify.failed" : notifications.status.enabled ? "s16.notify.on" : "s16.notify.off")}</span>{notifications.status && notifications.status.support !== "unsupported" && notifications.status.support !== "denied" && <button type="button" disabled={notifications.busy} onClick={() => void (notifications.status?.enabled ? notifications.disable() : notifications.enable()).catch(() => {})}>{t(notifications.status.enabled ? "s16.notify.disable" : "s16.notify.enable")}</button>}</div>}
      </div>
    </dialog>
    <main id="conversation-main" tabIndex={-1} className={chatView && snapshot && !rows.length && !library ? "chat-empty" : undefined}><header className="chat-header"><button ref={menuButton} className="icon-button menu-toggle" aria-label={t("s16.common.menu")} aria-expanded={menu} aria-controls="chat-navigation" onClick={() => setMenu(!menu)}><Icon name="menu" /></button>
      <button className="icon-button rail-toggle" type="button" aria-controls="chat-navigation"
        aria-expanded={!collapsed} aria-label={t(collapsed ? "s16.common.menu" : "s16.common.collapse")} title={t(collapsed ? "s16.common.menu" : "s16.common.collapse")}
        onClick={toggleRail}><Icon name="sidebar" /></button>
      <div className="chat-title"><BotAvatar picture={currentBot?.picture} name={currentBot ? botName(t, currentBot) : t("s16.chat.title")} main={!currentBot || currentBot.main} /><div><ConversationTitle className="conversation-title">{chatView && snapshot?.groupName ? <button type="button" className="memory-link" onClick={() => openBots({ kind: "list" })}>{snapshot.groupName}</button> : !assistant && !textOnly && chatView && currentBot ? <button type="button" className="memory-link" onClick={() => openBots({ kind: "bot", id: currentBot.id })}>{botName(t, currentBot)}</button> : currentBot ? botName(t, currentBot) : t("s16.chat.title")}</ConversationTitle><p>{t("s16.chat.lead")}</p></div></div>
      {hasScreen && <button type="button" className="header-button workspace-toggle" ref={workspaceOpener}
        title={t(studio ? "s16.screen.close" : "s16.workspace.title")} aria-expanded={!!studio} aria-controls={studio ? "chat-workspace" : undefined}
        onClick={() => studio ? closeWorkspace() : openWorkspace()}><Icon name="computer" /><span>{t("s16.workspace.title")}</span></button>}
      {(!!error || !boot || (!searching && (!assistant || !chatView))) && <button className="icon-button" aria-label={t("s16.common.refresh")} title={t("s16.common.refresh")} onClick={() => { void bootstrap(); }}><Icon name="refresh" /></button>}
      {!chatView && <button type="button" className="header-button header-chat" aria-label={t("s16.nav.chats")} title={t("s16.codex.chat")} onClick={() => navigate(conversation)}><Icon name="chat" /><span>{t("s16.codex.chat")}</span></button>}
      {!!boot?.needsYou.length && assistant && <button type="button" className="icon-button header-needs" aria-haspopup="dialog" aria-label={`${t("s16.nav.needsYou")} ${boot.needsYou.length}`} onClick={openInbox}><Icon name="inbox" /><span className="count" aria-hidden="true">{boot.needsYou.length}</span></button>}
      {!assistant && !!boot?.needsYou.length && <a className="icon-button header-needs" href="/needs" aria-label={`${t("s16.nav.needsYou")} ${boot.needsYou.length}`}><Icon name="inbox" /><span className="count" aria-hidden="true">{boot.needsYou.length}</span></a>}
      {boot?.capabilities.protectedBrowser?.available && <button type="button" className="header-button" onClick={() => setProtectedView(true)}><Icon name="shield" /><span>{t("s16.protected.title")}</span></button>}
      <button type="button" className="icon-button header-new" aria-label={t("s16.chat.new")} onClick={() => navigate(uid())}><Icon name="compose" /></button>
      </header>
      {authHidden && <a className="button-link reauthenticate" href="/s14/login">{t("s16.assistant.signIn")}</a>}
      {protectedView && boot?.capabilities.protectedBrowser?.available && <ProtectedBrowser key={privacyEpoch.current} client={client} t={t} onClose={() => setProtectedView(false)} onFailure={hidePrivate} />}
      {!chatView ? <div className="feature-body" tabIndex={-1} key={view.kind}>
        {failure}
        {featureBody()}
      </div> : <>
      <div className="transcript" ref={transcript} onScroll={event => {
        const list = event.currentTarget;
        if (snapshot) follow.current = list.scrollHeight - list.scrollTop - list.clientHeight < 72;
      }} aria-busy={!snapshot && !error}>
        {failure}
        {!snapshot && !error && <p role="status">{t("s16.common.loading")}</p>}
        {boot?.policyUpdate && (!assistant || workspaceReady) && !library && <section className="notice policy-update" aria-labelledby="policy-update-title"><h2 id="policy-update-title">{t("s16.policy.updateTitle")}</h2><p>{t("s16.policy.updateBody")}</p><a className="button-link" href="/rules" target="_blank" rel="noopener noreferrer">{t("s16.policy.review")}</a></section>}
          {snapshot && !rows.length && <div className="empty"><JitBloom className="empty-mark" />
            <h2>{t(needsAccount ? "s16.start.welcome" : "s16.chat.empty")}</h2>{needsAccount && onClaude && claude ? <div className="account-intro">
            <p>{t(claude.state === "pending" ? "s16.claude.pendingElsewhere" : `s16.claude.${claude.state}`)}</p>
            <button type="button" className="account-primary" aria-haspopup="dialog" onClick={openClaudeSettings}>
              {t(claude.chat === false ? "s16.claude.allow" : claude.state === "signedOut" ? "s16.claude.start" : "s16.harness.claude.open")} <Icon name="external" />
            </button>
          </div> : needsAccount && account?.state ? <div className="account-intro">
            <p>{t(account.state === "signedOut" ? "s16.codex.welcome" : account.state === "pending" ? "s16.codex.resume" : `s16.codex.${account.state}`)}</p>
            <button type="button" className="account-primary" aria-haspopup="dialog" onClick={openCodexSettings}>
              {t(account.state === "signedOut" ? "s16.codex.link" : account.state === "review" ? "s16.codex.reviewButton" : "s16.codex.manage")} <Icon name="external" />
            </button>
          </div> : null}
          {!assistant && !snapshot.groupName && roster.filter(bot => bot.state === "active").length > 1 && <label className="talk-to">{t("s16.bots.talkTo")} <select value={currentBot?.id ?? ""} onChange={event => { const value = event.target.value; setChosenBot(current => ({ ...current, [conversation]: value })); }}>{roster.filter(bot => bot.state === "active").map(bot => <option key={bot.id} value={bot.id}>{botName(t, bot)}</option>)}</select></label>}</div>}
          {snapshot?.needsYouCards?.filter(card => !rows.some(row => row.requestId === card.requestId)).map(card => <ComputerNeedsYouCard key={card.id} card={card} botName={nameOf(currentBot?.id)} onWatch={watchNeedsYou} onViewContinuation={id => void viewContinuation(id)} client={client} t={t} refresh={() => void refresh()} onFailure={hidePrivate} />)}
          {snapshot?.browserCards?.filter(card => !rows.some(row => row.requestId === card.requestId)).map(card => <BrowserActionCard key={card.id} card={card} client={client} t={t} refresh={() => void refresh()} onFailure={hidePrivate} />)}
          {rows.map(row => <article className="exchange" id={`request-${row.requestId}`} tabIndex={-1} key={row.requestId}><div className={`${row.computerContinuation ? "continuation-message" : "owner-message"} ${row.routine ? "routine-message" : ""} ${row.delegation ? "assignment-message" : ""}`}>{row.computerContinuation && <p className="meta">{t("s16.continuation.label")}</p>}{row.delegation && <p className="meta">{t("s16.bots.assignmentFrom", { name: nameOf(row.delegation.fromBotId) })} · <button type="button" className="memory-link" onClick={() => navigate(row.delegation!.parentConversationId)}>{t("s16.bots.openChild")}</button></p>}{row.routine && <button type="button" className="memory-link routine-badge" onClick={() => openRoutines(row.routine!.routineId)}>{t("s16.chat.routineRun")}</button>}<p>{row.ownerMessage}</p>{!!row.steers?.length && <ul className="steers" aria-label={t("s16.steer.label")}>{row.steers.map(item => <li key={item.id} className={`steer steer-${item.state}`}><p>{item.text}</p><span className="steer-state">{t(`s16.steer.${item.state}`)}</span>{item.state === "unapplied" && <button type="button" className="memory-link" onClick={() => reuseSteer(item)}>{t("s16.steer.resend")}</button>}</li>)}</ul>}{row.files?.inputs.map(file => <div className="source-chip" key={file.id}><details className="file-options" open={!assistant}><summary><Icon name="file" />{file.name}<Icon name="chevron" /></summary>{fileDetails(file)}<button disabled={!!pendingId || draft.chips.some(chip => chip.receipt?.id === file.id)} onClick={() => void selectReceipt(file)}>{t("s16.files.useNext")}</button><button title={t("s16.files.withdrawImpact")} onClick={() => void client.withdrawUpload(file.id).then(() => refresh()).catch(error => hidePrivate(error))}>{t("s16.files.withdraw")}</button></details></div>)}</div>
            <div className="bot-message" data-working={row.progress.active && !paused(row) || undefined}><div className="bot-head"><BotAvatar name={row.delegation?.kind === "temporary" ? t("s16.bots.temporary") : nameOf(row.delegation?.botId ?? row.responderId ?? currentBot?.id)} main={row.responderId ? !!roster.find(bot => bot.id === row.responderId)?.main : row.delegation ? row.delegation.kind !== "temporary" && !!roster.find(bot => bot.id === row.delegation!.botId)?.main : !currentBot || currentBot.main} /><strong>{row.delegation?.kind === "temporary" ? t("s16.bots.temporary") : nameOf(row.delegation?.botId ?? row.responderId ?? currentBot?.id)}</strong>{(!assistant || !row.serviceNotice && row.state !== "done" && row.state !== "unsupported" && row.state !== "blocked" && row.state !== "denied" && row.state !== "partial") && <span role="status" className={`status status-${row.state}`}>{paused(row) ? t("s16.control.paused") : status(row.state)}</span>}</div>{row.result ? (row.routine && /^\s*\{\s*"outcome"\s*:\s*"no_update"\s*\}\s*$/.test(row.result.text) ? <p className="result">{t("s16.chat.nothingNew")}</p> : <Markdown className="result" text={answerText(row.result)} />) : row.files && row.state === "received" ? <p>{t("s16.chat.receivedFiles")}</p> : row.progress.active && !paused(row) ? <div className="thinking" aria-hidden="true"><span /><span /><span /></div> : null}
              {row.githubReport && <p className="limits">{t(row.result?.text === "—" ? "s16.github.noneReady" : "s16.github.readyIssues")}</p>}
              {row.github && <div className="limits" role="status">
                <p>{t("s16.github.verified", { count: row.github.tests })}</p>
                {row.github.state !== "published" && <p>{t(row.github.state === "reviewed" ? "s16.github.readyReview" :
                  row.github.state === "waiting_review" ? "s16.github.waitReview" :
                  row.github.state === "waiting_owner" && row.needsYou?.slip?.canApprove ? "s16.github.reviewRepair" :
                  row.github.state === "merged" ? "s16.github.merged" :
                  ["active", "waiting_ci", "remediating"].includes(row.github.state) ? "s16.github.waitChecks" : "s16.github.paused")}</p>}
                {!!row.github.checks.length && <p>{row.github.checks.join(", ")}</p>}
                {row.github.needsReview && !["waiting_review", "merged", "reviewed"].includes(row.github.state) && <p>{t("s16.github.waitReview")}</p>}
                {canStopGitHub(row) &&
                  <button className="stop-work" onClick={() => void stopRequest(row.requestId)}>{t("s16.github.stop")}</button>}
              </div>}
              {row.result && <div className="message-actions"><button type="button" className={copied === row.requestId ? "icon-button copied" : "icon-button"} aria-label={t(copied === row.requestId ? "s16.chat.copied" : "s16.chat.copy")} title={t(copied === row.requestId ? "s16.chat.copied" : "s16.chat.copy")} onClick={() => copyReply(row.requestId, answerText(row.result!))}><Icon name={copied === row.requestId ? "check" : "copy"} /></button>{assistant && answerOptions(row)}</div>}
              {(!assistant || !row.result) && answerOptions(row)}
              {voiceEnabled && !call.active && row.result && <button type="button" className="memory-link voice-listen" onClick={() => voice.playing === row.requestId ? voice.cancel() : void voice.play({ requestId: row.requestId, revision: row.revision, text: row.result!.text })}><Icon name="speaker" />{t(voice.playing === row.requestId ? "s16.voice.interrupt" : "s16.voice.listen")}</button>}
              {artifactCards(row.files?.artifacts ?? [])}{!!row.memory?.retained.length && <p className="limits">{boot?.capabilities.memory?.available ? <button type="button" className="memory-link" onClick={() => openMemory(row.memory!.retained[0]!.id)}>{t("s16.memory.review", { count: row.memory.retained.length })}</button> : !assistant && <a href={`/memory?claim=${encodeURIComponent(row.memory.retained[0]!.id)}`}>{t("s16.memory.review", { count: row.memory.retained.length })}</a>}</p>}{(row.progress.active || row.control) && <div className="work-controls">
                <WorkPause key={row.control?.version} row={row} t={t} onControl={changePause} />
                {hasScreen && !studio && <button type="button" className="view-work" onClick={() => openWorkspace(row.requestId)}><Icon name="computer" />{t("s16.workspace.title")}</button>}
                <button type="button" className="stop-work" onClick={() => void stopRequest(row.requestId)}><Icon name="stop" />{t("s16.chat.stop")}</button>
              </div>}
              {snapshot?.needsYouCards?.filter(card => card.requestId === row.requestId).map(card => <ComputerNeedsYouCard key={card.id} card={card} botName={nameOf(row.delegation?.botId ?? row.responderId ?? currentBot?.id)} onWatch={watchNeedsYou} onViewContinuation={id => void viewContinuation(id)} client={client} t={t} refresh={() => void refresh()} onFailure={hidePrivate} />)}
              {snapshot?.browserCards?.filter(card => card.requestId === row.requestId).map(card => <BrowserActionCard key={card.id} card={card} client={client} t={t} refresh={() => void refresh()} onFailure={hidePrivate} />)}
              {/* AUTH16-01 (S16-D08): pending exact actions are decided inline with one press; other holds keep the notice. */}
              {boot?.capabilities.exactDecisions && row.slips.some(slip => slip.state === "pending") ? row.slips.filter(slip => slip.state === "pending").map(slip => <ActionCard inlineReview={assistant} key={`${slip.action.id}:${slip.action.revision}`} slip={slip} conversationId={conversation} client={client} t={t} onDecided={() => void refresh()} />)
                : harnessChat && !row.github && !row.githubReport && !row.needsYou?.slip && !row.question && (row.needsYou || row.state === "unsupported" || !assistant && row.result) ?
                  <HarnessNotice t={t} code={row.needsYou?.code ?? row.serviceNotice ?? (row.state === "unsupported" ? "tool_unavailable" : null)}
                    onRestore={(assistant || textOnly && row.choice) && row.ownerMessage && !row.result && !row.progress.active && !sending && !steerMode &&
                      !pendingId && !draft.text && !draft.chips.length && !archivedBot ? () => {
                        change(conversation, current => current.text ? current : { ...current, text: row.ownerMessage });
                        composer.current?.focus();
                      } : undefined}
                    provider={providerOf(row)} resetsAt={claudeLimit(claude, row.choice?.model ?? "")?.resetsAt}
                    accountAvailable={providerOf(row) === "claude" ? !!claude : !!account} onAccount={providerOf(row) === "claude" ? openClaudeSettings : openCodexSettings} />
                : row.needsYou && <div className="notice">{row.needsYou.code === "skill_private_computer_required" ? <><p>{t("s16.skills.privateComputerRequired")}</p>{boot?.capabilities.computers?.available ? <button type="button" onClick={openComputers}>{t("s16.nav.computers")}</button> : <p>{t("s16.skills.privateComputerUnavailable")}</p>}</> : <p>{t("s16.chat.hold")}</p>}{row.needsYou.slip && !assistant && <a href={`/actions/${row.needsYou.slip.action.id}`}>{t("s16.chat.review")}</a>}{!assistant && <details><summary>{t("s16.common.details")}</summary><code>{row.needsYou.code}</code></details>}</div>}
              {row.responderId && row.question && <p role="status">{t("s16.groups.address")}</p>}
              {/* DELEG16-01: assignments this request handed to other Bots, with their own state; stopping one leaves the others. */}
              {!!row.children?.length && <section className="children" aria-label={t("s16.bots.children")}><details open={!assistant && !row.responderId}>
                <summary>{assistant ? childSummary(row.children) : t("s16.bots.children")}</summary><ul>{row.children.map(child => <li key={child.requestId} className="child-card">
                <strong>{child.kind === "temporary" ? t("s16.bots.temporary") : nameOf(child.botId)}</strong> <span className="status">{status(child.state)}</span>
                <p className="owner-text">{child.task}</p>
                {child.code && !["done", "working", "inspecting", "understanding", "received"].includes(child.state) && <p className="limits">{t("s16.bots.childFailed", { reason: child.code })}</p>}
                <div className="actions"><button type="button" className="memory-link" onClick={() => navigate(child.conversationId)}>{t("s16.bots.openChild")}</button>
                  {activeChild(child.state) && <button type="button" onClick={() => void client.stop(child.requestId).then(() => refresh()).catch(error => hidePrivate(error))}>{t("s16.bots.stopChild")}</button>}</div>
              </li>)}</ul></details></section>}
              {/* CONN16-01: a suggested connection is an inert card; pressing it opens the protected form for this conversation. */}
              {connectionsData?.requests.filter(item => item.requestId === row.requestId && item.state === "open").map(item => <ConnectionRequestCard key={item.id} client={client} t={t} request={item}
                onOpen={value => openConnections({ kind: value.kind, endpoint: value.endpoint, label: value.label, conversationId: value.conversationId, requestId: value.requestId })}
                onDismissed={() => setConnectionsData(current => current ? { ...current, requests: current.requests.filter(other => other.id !== item.id) } : current)} onFailure={hidePrivate} />)}
              {/* BOT16-01: a Bot the main Bot proposed in this request waits on its exact card; nothing exists before the owner accepts it. */}
              {createdHelper?.requestId === row.requestId && <p className="helper-ready" role="status"><Icon name="check" />{t("s16.bots.readyInChat", { name: createdHelper.name })}</p>}
              {botsData?.proposals.filter(item => item.source.kind === "chat" && item.source.requestId === row.requestId).map(item => <BotProposalCard key={item.id} client={client} t={t} proposal={item} choices={botsData}
                onAccepted={receipt => { setBotsData(current => current ? { ...current, proposals: current.proposals.filter(other => other.id !== item.id) } : current);
                  if (assistant && receipt.bot) {
                    setCreatedHelper({ requestId: row.requestId, name: item.draft.name });
                    void refreshMetadata();
                    composer.current?.focus();
                  } else { void bootstrap(); if (receipt.bot) openBots({ kind: "bot", id: receipt.bot.id }); } }}
                onEdit={value => openBots(value.edit ? { kind: "bot", id: value.edit.botId, seed: value.draft } : { kind: "new", seed: value.draft })} onDismissed={() => setBotsData(current => current ? { ...current, proposals: current.proposals.filter(other => other.id !== item.id) } : current)} onFailure={hidePrivate} />)}
            </div></article>)}
      </div>
      {assistant && selectable && <dialog className="account-sheet" ref={webSheet} aria-labelledby="web-title" key={conversation} onClose={() => setTerms("")}
        onClick={event => { if (event.target === event.currentTarget) webSheet.current?.close(); }}>
        <div className="account-body"><div className="model-heading"><h2 id="web-title">{t("s16.assistant.search")}</h2>
          <button type="button" className="icon-button" aria-label={t("s16.common.close")} onClick={() => webSheet.current?.close()}><Icon name="close" /></button></div>
          <textarea className="web-query" aria-label={t("s16.assistant.query")} maxLength={280} rows={3} value={terms} autoComplete="off"
            placeholder={t("s16.assistant.query")} onChange={e => setTerms(e.target.value)} />
          <p>{t("s16.assistant.disclosure")}</p>
          <button type="button" className="account-primary" disabled={sending || !terms.trim() || terms.length > 280}
            onClick={() => { webSheet.current?.close(); void send(terms); }}>{t("s16.assistant.search")}</button>
        </div>
      </dialog>}
      <form className="composer" onSubmit={event => { event.preventDefault(); void send(); }} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); if (!textOnly) choose(event.dataTransfer.files); }}>
        <div className="chips" aria-live="polite">{boot && draft.chips.map(chip => <div className="upload-chip" key={chip.key}><span>{chip.name}{!assistant && ` · ${chip.bytes.toLocaleString()} bytes`}</span><small>{chip.state === "validating" ? t("s16.files.validating") : chip.state === "uploading" ? t("s16.files.uploading", { name: chip.name }) : chip.state === "ready" ? t("s16.files.ready") : chip.state === "error" ? t("s16.files.failed") : t("s16.files.selected")}</small>{(chip.state === "uploading" || chip.state === "validating") && <progress aria-label={chip.state === "validating" ? t("s16.files.validating") : t("s16.files.uploading", { name: chip.name })} />}{chip.receipt && !assistant && fileDetails(chip.receipt)}{chip.state === "error" && <>{!assistant && <code>{chip.code}</code>}<button type="button" onClick={() => void upload(conversation, chip)}>{t("s16.files.recover")}</button></>}<button type="button" aria-label={t("s16.files.removeFromMessage", { name: chip.name })} onClick={() => void remove(chip)}><Icon name="close" /></button></div>)}</div>
        {archivedBot && <p className="notice" role="status">{t("s16.bots.archivedChat", { name: currentBot ? botName(t, currentBot) : "" })}</p>}
        {steerMode && <p className="steer-hint" role="status">{t(harnessChat ? "s16.harness.followUp" : "s16.steer.hint")} {!draft.pendingSteer && <button type="button" className="memory-link" onClick={separateConversation}>{t("s16.steer.newChat")}</button>}</p>}<label className="visually-hidden" htmlFor="message">{t("s16.chat.prompt")}</label><textarea ref={composer} id="message" rows={1} value={boot ? draft.text : ""} disabled={!boot || !!pendingId || !!draft.pendingSteer || archivedBot} placeholder={t(assistant ? draft.chips.length ? "s16.report.summarize" : "s16.assistant.automatic" : "s16.chat.prompt")} onChange={event => change(conversation, draft => ({ ...draft, text: event.target.value }))} onPaste={event => { if (event.clipboardData.files.length) { event.preventDefault(); if (!textOnly) choose(event.clipboardData.files); } }} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); void send(); } }} />
        {pendingId && !sending && <div className="notice"><p>{t(draft.recoveryId && draft.notFound ? "s16.chat.originalNotFound" : "s16.chat.unknown")}</p><button type="button" onClick={() => void recover()}>{t("s16.chat.recover")}</button>{draft.notFound && (draft.pending ? <button type="button" onClick={() => void resend()}>{"web" in draft.pending && draft.pending.web ? t("s16.assistant.search") + " · " + draft.pending.text : t("s16.chat.resend")}</button> : <button type="button" onClick={composeReplacement}>{t("s16.chat.composeReplacement")}</button>)}<code>{pendingId}</code></div>}
        {voiceEnabled && !call.active && <VoiceControls voice={voice} t={t} canCapture={canCapture} />}
        {callEnabled && <VoiceCallControls call={call} t={t} canStart={canCapture} />}
        <div className="composer-actions">
          {assistant && <>
            <input ref={picker} type="file" className="visually-hidden" multiple accept={capabilities?.available ? capabilities.extensions.map(ext => '.' + ext).join(',') : undefined} tabIndex={-1}
              onChange={event => { choose(event.target.files); event.target.value = ""; }} />
            <button type="button" className="icon-button" title={t("s16.files.attach")} aria-label={t("s16.files.attach")}
              disabled={!capabilities?.available || !!pendingId || !!draft.pendingSteer}
              onClick={() => workspaceReady ? picker.current?.click() : reviewWorkspace()}><Icon name="clip" /></button>
          </>}
          {assistant && !selectable ? null : textOnly || assistant ? choices ?
          <ChatModelPicker key={conversation} t={t} models={codexChoices ?? []} claude={assistant ? claude : undefined} onClaude={openClaudeSettings} choice={picked} disabled={sending || !!pendingId || steerMode}
            adaptive={assistant && workspaceReady} automatic={!preferredChoice} onPick={setPreferredChoice} /> :
          <button type="button" className="trial-mode" aria-haspopup="dialog" onClick={openCodexSettings}>ChatGPT <Icon name="chevron" /></button> : <><input ref={picker} type="file" className="visually-hidden" multiple accept={capabilities?.available ? capabilities.extensions.map(ext => '.' + ext).join(',') : undefined} tabIndex={-1} onChange={event => { choose(event.target.files); event.target.value = ""; }} /><button type="button" className="icon-button" aria-label={t("s16.files.attach")} disabled={!capabilities?.available || !!pendingId || !!draft.pendingSteer} title={t(capabilities?.available ? "s16.files.attach" : "s16.files.unavailable")} onClick={() => picker.current?.click()}><Icon name="clip" /></button>{boot?.capabilities.routines?.available && <button type="button" className="composer-chip" title={t("s16.chat.scheduleHint")} disabled={!!pendingId || draft.chips.length > 0} onClick={() => { const id = conversation, seed = { conversationId: id, instruction: draft.text, nonce: Date.now(), choice: routineChoice }; void bindChosen(id).then(() => { if (handoffView === viewTurn.current && handoffPrivacy === privacyEpoch.current) openRoutines(null, seed); }).catch(error => hidePrivate(error)); }}><Icon name="calendar" /><span>{t("s16.chat.schedule")}</span></button>}
          <details className="composer-info"><summary className="icon-button" aria-label={t("s16.files.about")} title={t("s16.files.about")}><Icon name="info" /></summary><div className="composer-info-body"><p className="limits">{capabilities?.available ? t("s16.files.limits", { count: capabilities.limits.messageFiles, bytes: (capabilities.textBytes ?? capabilities.limits.fileBytes).toLocaleString() }) : t("s16.files.unavailable")}</p>{capabilities?.available && <>{capabilities.binary && <p className="limits">{t("s16.files.binaryLimits", { formats: capabilities.extensions.filter(ext => ["pdf", "png", "jpg", "jpeg"].includes(ext)).join(", "), bytes: capabilities.binary.limits.originalBytes.toLocaleString(), pages: capabilities.binary.limits.pages, pixels: capabilities.binary.limits.pixels.toLocaleString(), dimension: capabilities.binary.limits.dimension })}</p>}<p className="limits">{t(capabilities.memoryContract === "s16-file-memory/v1" ? "s16.files.memoryEnabled" : "s16.files.memory")}</p>{capabilities.unavailableBinary && <p className="limits">{t(capabilities.unavailableBinary === "sanitizer_unavailable" ? "s16.files.parserUnavailable" : "s16.files.imagesUnavailable")}</p>}</>}</div></details></>}
          <button className="primary send" type="submit" aria-label={t(sending ? "s16.chat.sending" : steerMode ? "s16.steer.send" : "s16.chat.send")} title={t(sending ? "s16.chat.sending" : steerMode ? "s16.steer.send" : "s16.chat.send")} disabled={!boot || sending || archivedBot || !!pendingId || draft.chips.some(chip => chip.state !== "ready") || (!draft.text.trim() && !draft.chips.length) || !!(selectable && !needsAccount && choices && picked && !choices.some(m => m.model === picked.model && m.efforts.includes(picked.effort)))}><Icon name="send" /></button></div>
      </form>
      <p className="composer-hint">{t("s16.common.keyboard")}</p></>}
    </main>
    {studio && <ChatWorkspace key={conversation} target={studio} t={t} client={client} botName={nameOf} botId={assistant ? currentBot?.id : undefined}
      onClose={closeWorkspace} onFailure={hidePrivate} onSelect={setWorkspace} onStop={stopRequest} onControl={changePause}
      active={rows.filter(row => row.progress.active || row.control || canStopGitHub(row))} />}
    {exportOpen && boot?.capabilities.dataExport?.available && <OwnerExportDialog client={client} capability={boot.capabilities.dataExport} conversations={boot.conversations} t={t} onFailure={hidePrivate} onClose={() => { setExportOpen(false); requestAnimationFrame(() => { document.querySelector<HTMLButtonElement>(matchMedia('(max-width: 900px)').matches ? '.menu-toggle' : '.settings-entry')?.focus(); }); }} />}
    {preview && <Inspector t={t} id="chat-preview-title" title={preview.name} label={t("s16.artifact.preview", { name: preview.name })} onClose={closePreview}><p>{preview.mime} · {preview.bytes.toLocaleString()} bytes</p><details><summary>{t("s16.common.details")}</summary><code>{preview.sha256}</code><p>{t("s16.artifact.immutable")}</p></details><ArtifactPreview key={preview.id} artifact={preview} client={client} t={t} html={htmlPreview} onFailure={hidePrivate} />{libraryAvailable && <p><button type="button" className="memory-link" onClick={() => openLibrary(preview.id)}>{t("s16.artifact.openInLibrary")}</button></p>}<h3>{t("s16.artifact.sources")}</h3>{rows.find(row => row.requestId === preview.requestId)?.files?.inputs.map(file => <div key={file.id}><p>{file.name}</p>{fileDetails(file)}</div>)}</Inspector>}
  </div>;
}

const root = document.getElementById("root")!;
if (typeof globalThis.crypto?.randomUUID !== "function" || !globalThis.crypto?.subtle) {
  root.className = "notice"; root.setAttribute("role", "alert");
  root.textContent = copy(document.documentElement.lang === "en" ? "en" : "th")("s16.common.secureContext");
} else createRoot(root).render(<App />);
