import type { OwnerExportService } from './export/service';
import { ownerExportLimits } from './export/contracts';
import type { SkillDirectory } from "./skills/service";
import type { SearchDirectory } from './search/service';
import type { VoiceService } from "./voice/service";
import type { VoiceCaptureCommand, VoicePlaybackCommand } from "./voice/contracts";
import { captureAudio, VoiceAudioError } from "./voice/wav";
import { skillDetail, skillFile, skillsView } from "./skills/owner-view";
import { skillLimits } from "./skills/types";
import { AppError } from "../errors";
import { createHash } from "node:crypto";
import type { ConversationApplication, ConversationHttpAuthentication } from "../s15/conversation";
import { conversationList, conversationOwnerView, conversationPendingNeeds, conversationRequestView } from "../s15/conversation/owner-view";
import { exact, parseCommandJson } from "../s15/conversation/validation";
import { claudeRouteId } from "./client/chat-models";
import { claudeCapability } from "./client/claude-account";
import { clientResponseBytes, type ClientBootstrap, type ClientCapabilities } from "./client/contracts";
import { binaryLimits } from "./files/parser";
import type { FileStore } from "./files/store";
import type { FileUploadCommand } from "./files/types";
import { memoryDetail, parseMemoryQuery, searchMemory, type S16MemoryPort } from "./memory";
import { artifactDetail, listArtifacts, parseArtifactQuery } from "./artifacts";
import type { RoutineService } from "./routines/service";
import type { NotificationService } from "./notifications/service";
import type { NativeNotificationService } from "./native-notifications/service";
import type { BrowserActionCards } from "./computers/browser-cards";
import type { ComputerNeedsYou } from "./computers/needs-you";
import type { ScreenControl } from "./computers/screen";
import type { ComputerDirectory } from "./computers/service";
import type { WorkingStateService } from './computers/working-state';
import { PolicyError } from '../s15/policy';
import type { BotDirectory } from "./bots/service";
import type { ConnectionDirectory } from "./connections/service";
import type { S16ModelsPort } from "./models";
import { connectionLimits } from "./connections/types";
import type { ProtectedBrowserPort } from './protected-browser';

/**
 * Opaque-origin, script-free rendering of one committed HTML artifact. `sandbox` without tokens disables
 * scripts, forms, popups, top navigation and downloads, and gives the document no access to service cookies
 * or the parent; every fetch directive is closed except inline style and inline data images.
 */
export const artifactPreviewPolicy = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";

/** Protected shared client adapter. It adds no engine, database, approval authority or automatic retry. */
export function createS16ClientHandler<Actor, Work>(app: ConversationApplication<Actor, Work>, options: { origin: string; cookieName: string; /** AUTH16-01 banner: true while a newer default proposal awaits the owner. */ policyUpdate?: (actor: Actor) => boolean; authentication: ConversationHttpAuthentication<Actor>; nativeNotifications?: NativeNotificationService<Actor>; codexAccount?: import("./harness/account").CodexAccount; claudeAccount?: import("./harness/claude-account").ClaudeSettings; models?: S16ModelsPort<Actor>; files?: FileStore<Actor>; imageAvailable?: () => boolean; memory?: S16MemoryPort<Actor>; routines?: RoutineService<Actor>; wake?: () => void; notifications?: NotificationService<Actor>; computers?: ComputerDirectory<Actor & object>; workingState?: WorkingStateService; /** DESK16-01 watch and take over a working computer's screen (`s16-computer-screen/v1`). */ screen?: ScreenControl<Actor>; protectedBrowser?: ProtectedBrowserPort<Actor>; browserCards?: BrowserActionCards<Actor>; needsYou?: ComputerNeedsYou<Actor>; /** BOT16-01 persistent Bots (`s16-client-bots/v1`). */ bots?: BotDirectory<Actor>; /** CONN16-01 connections (`s16-client-connections/v1`). */ connections?: ConnectionDirectory<Actor>; /** SKILL16-01 inert owner review and pin/receipt recovery. */ skills?: SkillDirectory<Actor>; /** Local speech; explicit call confirmation uses existing CHAT/steer authority. */ voice?: VoiceService<Actor>; search?: SearchDirectory<Actor>; ownerExport?: OwnerExportService<Actor> }): (request: Request) => Promise<Response> {
  const origin = new URL(options.origin);
  if (origin.origin !== options.origin || !/^[A-Za-z0-9_-]+$/.test(options.cookieName)) throw new AppError("invalid_configuration");
  const json = (value: unknown, status = 200): Response => {
    let text = JSON.stringify(value);
    if (Buffer.byteLength(text) > clientResponseBytes) { status = 413; text = JSON.stringify({ error: "client_response_limit" }); }
    return new Response(text, { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'", "Referrer-Policy": "no-referrer", Vary: "Cookie" } });
  };
  const body = async (request: Request, max = 32768): Promise<unknown> => {
    if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") throw new AppError("unsupported_content_type", 415);
    const reader = request.body?.getReader(); if (!reader) throw new AppError("invalid_body");
    try {
      const chunks: Uint8Array[] = []; let length = 0;
      for (;;) { const chunk = await reader.read(); if (chunk.done) break; length += chunk.value.length; if (length > max) { await reader.cancel(); throw new AppError("body_too_large", 413); } chunks.push(chunk.value); }
      try { return parseCommandJson(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)), max); }
      catch { throw new AppError("invalid_body"); }
    } finally { reader.releaseLock(); }
  };
  const capabilities = async (): Promise<ClientCapabilities> => {
    const files = options.files, binary = !!files?.parser && await files.parser.available(), images = binary && options.imageAvailable?.() === true;
    const textBytes = files ? Math.min(files.limits.fileBytes, files.parser ? binaryLimits.textBytes : files.limits.fileBytes) : 0;
    const formats = [ ...["txt", "md", "markdown", "csv", "tsv"].map(extension => ({ extension, mime: "text/plain", bytes: textBytes })),
      ...(binary ? [{ extension: "pdf", mime: "application/pdf", bytes: files!.limits.fileBytes }] : []),
      ...(images ? ["png", "jpg", "jpeg"].map(extension => ({ extension, mime: extension === "png" ? "image/png" : "image/jpeg", bytes: files!.limits.fileBytes })) : []) ];
    return { contract: "s16-client-capabilities/v1", revision: app.options.memory?.fileContract ? 2 : 1, textMessages: true, ...(options.codexAccount ? { codexAccount: { available: true as const, state: options.codexAccount.view().state } } : {}), ...(options.claudeAccount ? { claudeAccount: claudeCapability(options.claudeAccount.view()) } : {}), ...(options.models ? { models: { available: true as const, contract: "s16-client-models/v1" as const } } : {}), progress: "control_events", ...(options.ownerExport ? { dataExport: { available: true as const, contract: 's16-owner-export/v1' as const, sections: [...options.ownerExport.source.sections], limits: { ...ownerExportLimits } } } : {}), exactDecisions: !!(app.options.policy.actionSlips && app.options.policy.decideAction && app.options.policy.decidePending && app.options.policy.dispatchAction), liveSteering: true, ...(app.options.harness ? { harnessChat: { steering: "follow_up" as const, ...(options.codexAccount?.approveChat ? { ...(app.options.harness.assistant ? { assistant: true as const, workspace: !!app.options.harness.workspaceReady?.() } : { textOnly: true as const }), ...(options.codexAccount.view().choices ? { choices: options.codexAccount.view().choices! } : {}) } : {}) } } : {}),
      uploads: files && app.options.files ? { available: true, creationLookup: "s16-upload-creation/v1", limits: { ...files.limits }, extensions: formats.map(format => format.extension), formats, textBytes, memory: !!app.options.memory?.fileContract, ...(app.options.memory?.fileContract ? { memoryContract: app.options.memory.fileContract } : {}),
        ...(files.parser && !images ? { unavailableBinary: binary ? "images_unsupported" as const : "sanitizer_unavailable" as const } : {}),
        ...(binary ? { binary: { limits: { ...binaryLimits, originalBytes: Math.min(binaryLimits.originalBytes, files.limits.fileBytes) }, images } } : {}) } : { available: false, code: "upload_unavailable" },
      artifacts: files && app.options.files ? { available: true, preview: "escaped_text", library: "s16-client-artifacts/v1", revisions: true, html: "sandboxed_static" } : { available: false, code: "artifact_unavailable" },
      ...(options.search ? { search: { available: true as const, contract: 's16-client-search/v1' as const, kinds: ['history' as const, 'work' as const, 'memory' as const, ...(options.routines ? ['routine' as const] : []), ...(options.files ? ['artifact' as const] : [])] } } : {}),
      memory: options.memory ? { available: true, contract: "s16-client-memory/v1" } : { available: false, code: "memory_unavailable" },
      routines: options.routines ? { available: true, contract: "s16-client-routines/v1", reactions: { signed: true, github: true, artifacts: !!options.routines.options.files }, feed: true } : { available: false, code: "routines_unavailable" },
      notifications: options.notifications ? { available: true, contract: "s16-notifications/v1", transport: "web_push", serviceWorker: "/s16/sw.js", scope: "/s16/" } : { available: false, code: "notifications_unavailable" },
      ...(options.nativeNotifications ? { nativeNotifications: { available: true as const, contract: "s16-native-notifications/v1" as const, providers: options.nativeNotifications.providerStatus() } } : {}),
      computers: options.computers ? { available: true, contract: "s16-client-computers/v1", idleStopMs: options.computers.options.vm.idleStopAfterMs, files: !!(files && app.options.files), ...(options.screen ? { screen: true } : {}) } : { available: false, code: "computers_unavailable" },
      ...(options.protectedBrowser ? { protectedBrowser: { available: true as const, contract: 's16-protected-browser/v1' as const } } : {}),
      bots: options.bots ? { available: true, contract: "s16-client-bots/v1", delegation: true } : { available: false, code: "bots_unavailable" },
      skills: options.skills ? { available: true, contract: "s16-client-skills/v1" } : { available: false, code: "skills_unavailable" },
      voice: options.voice ? { available: true, contract: "s16-voice/v1", route: "local", ...(options.voice.calls ? { callContract: 's16-voice-call/v1' as const } : {}) } : { available: false, code: "voice_unavailable" },
      connections: options.connections ? { available: true, contract: "s16-client-connections/v1", kinds: ["mcp", "openapi", "graphql"], github: !!options.connections.options.github, oauth: true } : { available: false, code: "connections_unavailable" } };
  };
  return async request => {
    try {
      const url = new URL(request.url);
      if (url.origin !== origin.origin || request.headers.get("host") !== null && request.headers.get("host") !== origin.host) throw new AppError("host_rejected", 403);
      if (!["GET", "POST"].includes(request.method)) throw new AppError("method_rejected", 405);
      if (request.headers.get("sec-fetch-site") === "cross-site") throw new AppError("origin_rejected", 403);
      if (request.method === "POST" && request.headers.get("origin") !== origin.origin) throw new AppError("origin_rejected", 403);
      const cookies = (request.headers.get("cookie") ?? "").split(";").map(value => value.trim()).filter(value => value.startsWith(`${options.cookieName}=`));
      if (cookies.length !== 1) throw new AppError("authentication_required", 401);
      const authenticated = options.authentication.authenticate(cookies[0]!.slice(options.cookieName.length + 1));
      app.options.policy.requireOwner(authenticated.actor);
      if (request.method === "POST") options.authentication.verifyCsrf(authenticated.csrf, request.headers.get("x-csrf-token"));
      const currentOwner = () => {
        const current = options.authentication.authenticate(cookies[0]!.slice(options.cookieName.length + 1));
        app.options.policy.requireOwner(current.actor);
        if (request.method === "POST") options.authentication.verifyCsrf(current.csrf, request.headers.get("x-csrf-token"));
        return current.actor;
      };
      if (url.pathname === '/api/s16/client/export') {
        if (request.method !== 'POST') throw new AppError('method_rejected', 405);
        if (!options.ownerExport) throw new AppError('owner_export_unavailable', 503);
        if (url.search) throw new AppError('invalid_body');
        const input = await body(request);
        // A streamed request cannot adopt a later owner generation after its initial authentication.
        const exportOwner = () => { app.options.policy.requireOwner(authenticated.actor); return currentOwner(); };
        return options.ownerExport.publish(exportOwner, input, ({ bytes, sha256, filename }) => new Response(new Uint8Array(bytes), { headers: {
          'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(bytes.length), 'Content-Disposition': `attachment; filename="${filename}"`,
          'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'none'",
          'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin', 'X-Content-SHA256': sha256, Vary: 'Cookie',
        } }));
      }
      const callList = /^\/api\/s16\/client\/conversations\/([A-Za-z0-9_-]{1,128})\/voice\/calls$/.exec(url.pathname);
      const call = /^\/api\/s16\/client\/voice\/calls\/([A-Za-z0-9_-]{1,128})(?:\/(control|turns|captures|playback))?$/.exec(url.pathname);
      if (callList || call) {
        const voice = options.voice, calls = voice?.calls; if (!voice || !calls) throw new AppError('voice_unavailable', 503);
        if (url.search) throw new AppError('invalid_body');
        if (callList && request.method === 'GET') return json({ contract: 's16-voice-calls/v1', calls: calls.list(currentOwner, callList[1]!) });
        if (callList && request.method === 'POST') { const input = await body(request); const result = await calls.begin(currentOwner, callList[1]!, input, request.signal); currentOwner(); return json(calls.view(currentOwner, result.id), 201); }
        if (call && request.method === 'GET' && !call[2]) return json(calls.view(currentOwner, call[1]!));
        if (call && request.method === 'POST') {
          const input = await body(request);
          if (call[2] === 'control') { const result = await calls.control(currentOwner, call[1]!, input); return json(calls.view(currentOwner, result.id)); }
          if (call[2] === 'turns') { const result = calls.confirm(currentOwner, call[1]!, input); void app.drain().catch(() => {}); currentOwner(); return json(result, 202); }
          if (call[2] === 'captures') { const result = await calls.capture(currentOwner, call[1]!, input, request.signal); currentOwner(); return json(voice.inspect(currentOwner, result.id), 201); }
          if (call[2] === 'playback') {
            await calls.playback(currentOwner, call[1]!, input, request.signal);
            return voice.publishPlayback(currentOwner, (input as { request: VoicePlaybackCommand }).request, value => json(value));
          }
        }
        throw new AppError('method_rejected', 405);
      }
      const voicePath = /^\/api\/s16\/client\/voice(?:\/(playback|[A-Za-z0-9_-]{1,128})(?:\/(transcribe|cancel))?)?$/.exec(url.pathname);
      const capturePath = /^\/api\/s16\/client\/conversations\/([A-Za-z0-9_-]{1,128})\/voice\/captures$/.exec(url.pathname);
      if (voicePath || capturePath) {
        if (!options.voice) throw new AppError('voice_unavailable', 503);
        if (url.search) throw new AppError('invalid_body');
        if (capturePath && request.method === 'POST') { const capture = await options.voice.begin(currentOwner, capturePath[1]!, await body(request) as VoiceCaptureCommand, request.signal); return json(options.voice.inspect(currentOwner, capture.id), 201); }
        if (voicePath && request.method === 'GET' && !voicePath[1]) { const status = await options.voice.status(currentOwner); currentOwner(); return json(status); }
        if (voicePath?.[1] === 'playback' && !voicePath[2] && request.method === 'POST') { const input = await body(request) as VoicePlaybackCommand; await options.voice.playback(currentOwner, input, request.signal); return options.voice.publishPlayback(currentOwner, input, value => json(value)); }
        if (voicePath?.[1] && voicePath[1] !== 'playback') {
          const captureId = voicePath[1];
          if (request.method === 'GET' && !voicePath[2]) return json(options.voice.inspect(currentOwner, captureId));
          if (request.method === 'POST' && voicePath[2] === 'cancel') { exact(await body(request), []); const cancelled = await options.voice.cancel(currentOwner, captureId); currentOwner(); return json(cancelled); }
          if (request.method === 'POST' && voicePath[2] === 'transcribe') {
            if (request.headers.get('content-type') !== 'application/octet-stream' || !request.body) throw new AppError('unsupported_content_type', 415);
            const capture = options.voice.inspect(currentOwner, captureId); if (capture.state === 'expired') throw new AppError('voice_capture_expired', 409);
            const reader = request.body.getReader(), chunks: Uint8Array[] = []; let length = 0, wav: Buffer;
            try {
              for (;;) { const chunk = await reader.read(); currentOwner(); if (chunk.done) break; length += chunk.value.byteLength; if (length > captureAudio.bytes) throw new AppError('body_too_large', 413); chunks.push(chunk.value); }
              currentOwner(); wav = Buffer.concat(chunks);
            } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
            currentOwner(); await options.voice.transcribe(currentOwner, captureId, wav!, request.signal);
            return options.voice.publishTranscript(currentOwner, captureId, value => json(value));
          }
        }
        throw new AppError('method_rejected', 405);
      }
      const uploadCreation = /^\/api\/s16\/client\/conversations\/([A-Za-z0-9_-]{1,128})\/uploads\/commands\/([A-Za-z0-9_-]{1,128})$/.exec(url.pathname);
      if (uploadCreation) {
        if (!options.files || !app.options.files) throw new AppError("upload_unavailable", 503);
        if (url.search) throw new AppError("invalid_body");
        if (request.method !== "GET") throw new AppError("method_rejected", 405);
        return json(options.files.creation(currentOwner(), uploadCreation[1]!, uploadCreation[2]!));
      }
      const uploadCreate = /^\/api\/s16\/client\/conversations\/([A-Za-z0-9_-]{1,128})\/uploads$/.exec(url.pathname);
      if (uploadCreate && request.method === "POST") {
        if (!options.files || !app.options.files) throw new AppError("upload_unavailable", 503);
        if (url.search) throw new AppError("invalid_body");
        const input = await body(request);
        if (!input || typeof input !== "object" || !("conversationId" in input) || input.conversationId !== uploadCreate[1]) throw new AppError("outside_scope", 403);
        if ("name" in input && typeof input.name === "string" && /\.(pdf|png|jpe?g)$/i.test(input.name)) {
          if (!options.files.parser || !await options.files.parser.available()) throw new AppError("sanitizer_unavailable", 503);
          if (/\.(png|jpe?g)$/i.test(input.name) && options.imageAvailable?.() !== true) throw new AppError("images_unsupported", 409);
        }
        return json(options.files.create(currentOwner(), input as FileUploadCommand), 201);
      }
      const upload = /^\/api\/s16\/client\/uploads\/([A-Za-z0-9_-]{1,128})(?:\/(bytes|withdraw))?$/.exec(url.pathname);
      if (upload) {
        if (!options.files || !app.options.files) throw new AppError("upload_unavailable", 503);
        if (url.search) throw new AppError("invalid_body");
        if (request.method === "GET" && !upload[2]) return json(options.files.status(currentOwner(), upload[1]!));
        if (request.method === "POST" && upload[2] === "withdraw") { exact(await body(request), []); return json(options.files.withdraw(currentOwner(), upload[1]!)); }
        if (request.method === "POST" && upload[2] === "bytes") {
          if (request.headers.get("content-type") !== "application/octet-stream" || !request.body) throw new AppError("unsupported_content_type", 415);
          const reader = request.body.getReader();
          const bytes = new ReadableStream<Uint8Array>({ async pull(controller) {
            try { const value = await reader.read(); currentOwner(); if (value.done) controller.close(); else controller.enqueue(value.value); }
            catch (error) { controller.error(error); await reader.cancel().catch(() => {}); }
          }, async cancel() { await reader.cancel().catch(() => {}); } });
          try { return json(await options.files.write(currentOwner(), upload[1]!, bytes, request.signal)); }
          finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
        }
      }
      const library = /^\/api\/s16\/client\/artifacts(?:\/([A-Za-z0-9_-]{1,128})(?:\/(inputs))?)?$/.exec(url.pathname);
      if (library) {
        if (!options.files || !app.options.files) throw new AppError("artifact_unavailable", 503);
        if (request.method === "GET" && !library[1]) return json(listArtifacts(app, options.files, currentOwner(), parseArtifactQuery(url.searchParams)));
        if (url.search) throw new AppError("invalid_body");
        if (request.method === "GET" && !library[2]) return json(artifactDetail(app, options.files, currentOwner(), library[1]!));
        if (request.method === "POST" && library[2] === "inputs") {
          // Body streaming is an async boundary: the committed/current check uses the owner/CSRF after it.
          const input = await body(request); exact(input, ["requestId", "conversationId", "sha256"]);
          const owner = currentOwner(), current = artifactDetail(app, options.files, owner, library[1]!).item;
          if (input.conversationId !== current.conversationId) throw new AppError("outside_scope", 403);
          if (input.sha256 !== current.artifact.sha256) throw new AppError("artifact_unavailable", 409);
          return json(options.files.adoptArtifact(owner, { requestId: input.requestId as string, conversationId: current.conversationId, artifact: { id: current.artifact.id, sha256: current.artifact.sha256 } }), 201);
        }
        throw new AppError("method_rejected", 405);
      }
      const artifact = /^\/api\/s16\/client\/requests\/([A-Za-z0-9_-]{1,128})\/artifacts\/([A-Za-z0-9_-]{1,128})(\/preview)?$/.exec(url.pathname);
      if (artifact && request.method === "GET") {
        if (!options.files || !app.options.files) throw new AppError("artifact_unavailable", 503);
        if (url.search) throw new AppError("invalid_body");
        // The HTML viewer is only a same-origin iframe navigation; it is never a script-readable response.
        if (artifact[3] && (request.headers.get("sec-fetch-dest") !== "iframe" || request.headers.get("sec-fetch-site") !== "same-origin" || request.headers.get("sec-fetch-mode") !== "navigate")) throw new AppError("preview_context_rejected", 403);
        const owner = currentOwner(), row = app.view(owner, artifact[1]!);
        const committed = row.result !== null && row.state === "completed" ? row.artifacts?.find(item => item.id === artifact[2]) : null;
        if (!committed) throw new AppError("artifact_unavailable", 409);
        const output = options.files.artifact(owner, committed.id);
        if (output.artifact.sha256 !== committed.sha256 || output.artifact.workId !== row.authority?.id || output.artifact.requestId !== row.receipt.rootRequestId) throw new AppError("artifact_unavailable", 409);
        if (artifact[3]) {
          if (committed.mime !== "text/html") throw new AppError("preview_unavailable", 409);
          return new Response(new Uint8Array(output.bytes).buffer, { headers: { "Content-Type": "text/html; charset=utf-8", "Content-Length": String(committed.bytes), "Content-Security-Policy": artifactPreviewPolicy, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "Cross-Origin-Resource-Policy": "same-origin", "Permissions-Policy": "camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=(), clipboard-write=()", "X-Content-SHA256": committed.sha256, Vary: "Cookie" } });
        }
        const name = encodeURIComponent(committed.name).replace(/['()*]/g, value => '%' + value.charCodeAt(0).toString(16).toUpperCase());
        return new Response(new Uint8Array(output.bytes).buffer, { headers: { "Content-Type": "application/octet-stream", "Content-Length": String(committed.bytes), "Content-Disposition": `attachment; filename="artifact.txt"; filename*=UTF-8''${name}`, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store", "Content-Security-Policy": "default-src 'none'; sandbox", "Referrer-Policy": "no-referrer", "X-Content-SHA256": committed.sha256, Vary: "Cookie" } });
      }
      const routine = /^\/api\/s16\/client\/routines(?:\/(options|proposals|commands|[A-Za-z0-9_-]{1,128}))?$/.exec(url.pathname);
      if (routine) {
        if (!options.routines) throw new AppError("routines_unavailable", 503);
        if (url.search) throw new AppError("invalid_body");
        if (request.method === "GET" && !routine[1]) return json(options.routines.list(currentOwner()));
        if (request.method === "GET" && routine[1] === "options") return json(options.routines.choices(currentOwner()));
        if (request.method === "GET" && routine[1] && !["proposals", "commands"].includes(routine[1])) return json(options.routines.detail(currentOwner(), routine[1]));
        // Body streaming is an async boundary: owner/session and CSRF are checked again after it.
        if (request.method === "POST" && routine[1] === "proposals") { const input = await body(request); return json(options.routines.propose(currentOwner(), input)); }
        if (request.method === "POST" && routine[1] === "commands") { const input = await body(request); const receipt = options.routines.command(currentOwner(), input); options.wake?.(); return json(receipt); }
        throw new AppError("method_rejected", 405);
      }
      const nativeNotify = /^\/api\/s16\/client\/native-notifications(?:\/(subscribe|unsubscribe|devices\/([a-f0-9]{64})))?$/.exec(url.pathname);
      if (nativeNotify) {
        const native = options.nativeNotifications; if (!native) throw new AppError("native_notifications_unavailable", 503);
        if (url.search) throw new AppError("invalid_body");
        if (request.method === "GET" && !nativeNotify[1]) return json(native.settings(currentOwner()));
        if (request.method === "GET" && nativeNotify[2]) return json(native.device(currentOwner(), nativeNotify[2]));
        // Streaming can outlive an authentication or owner generation: reacquire it before each subscription write.
        if (request.method === "POST" && nativeNotify[1] === "subscribe") { const input = await body(request); return json(native.subscribe(currentOwner(), input)); }
        if (request.method === "POST" && nativeNotify[1] === "unsubscribe") { const input = await body(request); return json(native.unsubscribe(currentOwner(), input)); }
        throw new AppError("method_rejected", 405);
      }
      const notify = /^\/api\/s16\/client\/notifications(?:\/(subscribe|unsubscribe|devices\/([a-f0-9]{64})))?$/.exec(url.pathname);
      if (notify) {
        if (!options.notifications) throw new AppError("notifications_unavailable", 503);
        if (url.search) throw new AppError("invalid_body");
        if (request.method === "GET" && !notify[1]) return json(options.notifications.settings(currentOwner()));
        if (request.method === "GET" && notify[2]) return json(options.notifications.device(currentOwner(), notify[2]));
        // Body streaming is an async boundary: owner/session and CSRF are checked again after it.
        if (request.method === "POST" && notify[1] === "subscribe") { const input = await body(request); return json(options.notifications.subscribe(currentOwner(), input)); }
        if (request.method === "POST" && notify[1] === "unsubscribe") { const input = await body(request); return json(options.notifications.unsubscribe(currentOwner(), input)); }
        throw new AppError("method_rejected", 405);
      }
      const protectedBrowser = /^\/api\/s16\/client\/protected-browser(?:\/(frame|controls|commands))?$/.exec(url.pathname);
      if (protectedBrowser) {
        const port = options.protectedBrowser; if (!port) throw new AppError('browser_unavailable', 503);
        if (request.method === 'GET' && ['frame', 'controls'].includes(protectedBrowser[1] ?? '')) {
          const generation = url.searchParams.get('generation');
          if ([...url.searchParams.keys()].join() !== 'generation' || !/^[1-9][0-9]{0,15}$/.test(generation ?? '') || !Number.isSafeInteger(Number(generation))) throw new AppError('invalid_body');
          if (protectedBrowser[1] === 'controls') { const controls = await port.controls(currentOwner(), Number(generation)); currentOwner(); return json({ contract: 's16-protected-browser-controls/v1', generation: Number(generation), controls }); }
          const bytes = await port.frame(currentOwner(), Number(generation)); currentOwner();
          if (bytes.length > 8 * 1048576) throw new AppError('client_response_limit', 413);
          return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin', Vary: 'Cookie' } });
        }
        if (url.search) throw new AppError('invalid_body');
        if (request.method === 'GET' && !protectedBrowser[1]) return json(port.view(currentOwner()));
        if (request.method === 'POST' && protectedBrowser[1] === 'commands') { const input = await body(request, 16384); const result = await port.command(currentOwner(), input); currentOwner(); return json(result); }
        throw new AppError('method_rejected', 405);
      }
      const screen = /^\/api\/s16\/client\/computers\/(?:screen\/(commands)|([A-Za-z0-9_-]{1,128})\/screen(?:\/(frame))?)$/.exec(url.pathname);
      if (screen) {
        if (!options.screen) throw new AppError("screen_unavailable", 503);
        if (request.method === "GET" && screen[3]) {
          // The only query is the generation the owner last saw; a frame from any other generation is refused.
          const generation = url.searchParams.get("generation");
          if ([...url.searchParams.keys()].join() !== "generation" || !/^(0|[1-9][0-9]{0,9})$/.test(generation ?? "")) throw new AppError("invalid_body");
          const bytes = await options.screen.frame(currentOwner(), screen[2]!, Number(generation));
          return new Response(new Uint8Array(bytes), { headers: { "Content-Type": "image/png", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'", "Referrer-Policy": "no-referrer", "Cross-Origin-Resource-Policy": "same-origin", Vary: "Cookie" } });
        }
        if (url.search) throw new AppError("invalid_body");
        if (request.method === "GET" && screen[2]) return json(await options.screen.view(currentOwner(), screen[2]));
        // Body streaming is an async boundary: owner/session and CSRF are checked again after it.
        if (request.method === "POST" && screen[1]) { const input = await body(request, 4096); const result = await options.screen.command(currentOwner(), input); options.wake?.(); return json(result); }
        throw new AppError("method_rejected", 405);
      }
      if (url.pathname === "/api/s16/client/needs-you/commands") {
        if (!options.needsYou) throw new AppError("computer_browser_unavailable", 503);
        if (request.method !== "POST" || url.search) throw new AppError("method_rejected", 405);
        const input = await body(request, 4096);
        if (!input || typeof input !== "object" || !("conversationId" in input) || typeof input.conversationId !== "string") throw new AppError("invalid_body");
        const actor = currentOwner(); conversationOwnerView(app, actor, input.conversationId);
        const result = await options.needsYou.command(actor, input, () => { currentOwner(); });
        currentOwner(); return json(result);
      }
      if (url.pathname === "/api/s16/client/codex-account") {
        if (!options.codexAccount) throw new AppError("codex_login_unavailable", 503);
        if (url.search) throw new AppError("invalid_body");
        const guard = () => { app.options.policy.requireOwner(authenticated.actor); currentOwner(); };
        if (request.method === "GET") return json(options.codexAccount.view());
        const input = await body(request, 512);
        const result = options.codexAccount.approveChat && input && typeof input === "object" &&
          "action" in input && (input.action === "confirmReloadOff" || input.action === "enableWorkspace")
          ? await options.codexAccount.approveChat(input, currentOwner(), guard)
          : await options.codexAccount.command(input, guard);
        guard();
        return json(result);
      }
      if (url.pathname === "/api/s16/client/claude-account") {
        if (!options.claudeAccount) throw new AppError("claude_login_unavailable", 503);
        if (url.search) throw new AppError("invalid_body");
        const guard = () => { app.options.policy.requireOwner(authenticated.actor); currentOwner(); };
        if (request.method === "GET") return json(options.claudeAccount.view());
        // The one-time code has at most 4096 characters. Only the reply to "start" holds the sign-in link.
        const input = await body(request, 5120);
        const result = options.claudeAccount.approveChat && input && typeof input === "object" && "action" in input && input.action === "enableChat"
          ? await options.claudeAccount.approveChat(input, currentOwner(), guard)
          : await options.claudeAccount.command(input, guard);
        guard();
        return json(result);
      }
      if (url.pathname === "/api/s16/client/models") {
        if (request.method !== "GET" || url.search) throw new AppError("method_rejected", 405);
        if (!options.models) throw new AppError("models_unavailable", 503);
        return json(options.models.view(currentOwner()));
      }
      if (url.pathname === "/api/s16/client/browser-cards/decisions") {
        if (!options.browserCards) throw new AppError("computer_browser_unavailable", 503);
        if (request.method !== "POST" || url.search) throw new AppError("method_rejected", 405);
        const input = await body(request, 4096);
        if (!input || typeof input !== "object" || !("conversationId" in input) || typeof input.conversationId !== "string") throw new AppError("invalid_body");
        const actor = currentOwner(); conversationOwnerView(app, actor, input.conversationId);
        const result = await options.browserCards.decide(actor, input, () => { currentOwner(); });
        currentOwner(); return json(result);
      }
      const workingState = /^\/api\/s16\/client\/computers\/working-state(?:\/(capture|imports)|\/(packages|receipts)\/([a-f0-9]{32}))?$/.exec(url.pathname);
      if (workingState) {
        if (!options.workingState) throw new AppError('vm_portable_unavailable', 503);
        const owner = currentOwner() as unknown as import('../s15/policy').OwnerActor;
        try {
        if (request.method === 'GET' && !workingState[1] && !workingState[2]) return json(options.workingState.view(owner));
        if (request.method === 'GET' && workingState[2] === 'packages') return json(options.workingState.manifest(owner, workingState[3]!));
        if (request.method === 'GET' && workingState[2] === 'receipts') return json(options.workingState.receipt(owner, workingState[3]!));
        if (request.method === 'POST' && workingState[2] === 'receipts') { const input = await body(request); if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length) throw new AppError('invalid_body'); return json(await options.workingState.inspect(owner, workingState[3]!)); }
        if (request.method === 'POST' && workingState[1] === 'capture') return json(await options.workingState.capture(owner, await body(request)));
        if (request.method === 'POST' && workingState[1] === 'imports') return json(await options.workingState.import(owner, await body(request)));
        throw new AppError('method_rejected', 405);
        } catch (error) { if (error instanceof PolicyError) throw new AppError(error.code, 409); throw error; }
      }
      const computer = /^\/api\/s16\/client\/computers(?:\/(commands))?$/.exec(url.pathname);
      if (computer) {
        if (!options.computers) throw new AppError("computers_unavailable", 503);
        if (url.search) throw new AppError("invalid_body");
        if (request.method === "GET" && !computer[1]) return json(options.computers.view(currentOwner() as Actor & object));
        // Body streaming is an async boundary: owner/session and CSRF are checked again after it.
        if (request.method === "POST" && computer[1] === "commands") { const input = await body(request); return json(await options.computers.command(currentOwner() as Actor & object, input)); }
        throw new AppError("method_rejected", 405);
      }
      const groups = /^\/api\/s16\/client\/groups(?:\/(preview|confirm|grp_[a-f0-9]{32}))?$/.exec(url.pathname);
      if (groups) {
        const directory = options.bots?.groups;
        if (!directory) throw new AppError("bots_unavailable", 503);
        if (request.method === "GET" && !groups[1]) return json(directory.list(currentOwner()));
        if (request.method === "GET" && groups[1]?.startsWith("grp_")) return json(directory.entries(currentOwner(), groups[1]));
        if (request.method === "POST") {
          const input = await body(request);
          if (groups[1] === "preview") return json(directory.preview(currentOwner(), input));
          if (groups[1] === "confirm") return json(directory.confirm(currentOwner(), input));
        }
        throw new AppError("method_rejected", 405);
      }
      const bot = /^\/api\/s16\/client\/bots(?:\/(proposals|imports|commands|[A-Za-z0-9_-]{1,128})(?:\/(export|duplicate))?)?$/.exec(url.pathname);
      if (bot) {
        if (!options.bots) throw new AppError("bots_unavailable", 503);
        if (url.search) throw new AppError("invalid_body");
        const fixed = ["proposals", "imports", "commands"].includes(bot[1] ?? "");
        if (request.method === "GET" && !bot[1]) return json(options.bots.view(currentOwner()));
        if (request.method === "GET" && bot[1] && !fixed && !bot[2]) return json(options.bots.detail(currentOwner(), bot[1]));
        if (request.method === "GET" && bot[1] && !fixed && bot[2] === "export") return json(options.bots.exportBot(currentOwner(), bot[1]));
        // Body streaming is an async boundary: owner/session and CSRF are checked again after it.
        if (request.method === "POST" && bot[1] === "proposals" && !bot[2]) { const input = await body(request);
          if (input && typeof input === "object" && "botId" in input && "expectedRevision" in input && "draft" in input) {
            exact(input, ["botId", "expectedRevision", "draft"]);
            if (typeof input.botId !== "string" || typeof input.expectedRevision !== "number") throw new AppError("invalid_bot");
            return json(options.bots.proposeEdit(currentOwner(), input.botId, input.expectedRevision, input.draft), 201);
          }
          exact(input, ["draft"]); return json(options.bots.propose(currentOwner(), input.draft), 201); }
        if (request.method === "POST" && bot[1] === "imports" && !bot[2]) { const input = await body(request); exact(input, ["export"]); return json(options.bots.importBot(currentOwner(), input.export), 201); }
        if (request.method === "POST" && bot[1] && !fixed && bot[2] === "duplicate") { const input = await body(request); exact(input, ["name"]); return json(options.bots.duplicate(currentOwner(), bot[1], input.name), 201); }
        if (request.method === "POST" && bot[1] === "commands" && !bot[2]) { const input = await body(request); const receipt = options.bots.command(currentOwner(), input); return json(receipt); }
        throw new AppError("method_rejected", 405);
      }
      const skill = /^\/api\/s16\/client\/skills(?:\/(commands|[A-Za-z0-9_-]{1,128})(?:\/([A-Za-z0-9_-]{1,128})(?:\/(resume))?)?)?$/.exec(url.pathname);
      if (skill) {
        if (skill[3] && skill[1] !== "commands") throw new AppError("not_found", 404);
        const directory = options.skills; if (!directory) throw new AppError("skills_unavailable", 503);
        if (skill[2] !== "files" && url.search) throw new AppError("invalid_body");
        if (!skill[1] && request.method === "GET") return json(skillsView(directory, currentOwner(), (options.connections?.records() ?? []).map(record => ({ id: record.id, label: record.label, endpoint: record.endpoint, state: record.state, catalogHash: record.catalog?.hash ?? null, reviewRevision: record.review?.revision ?? null }))));
        if (skill[1] === "commands") {
          if (!skill[2] && request.method === "POST") { const input = await body(request, skillLimits.totalBytes * 2); const receipt = await directory.command(currentOwner(), input); currentOwner(); return json(receipt); }
          if (skill[2] && request.method === "GET" && !skill[3]) return json(directory.status(currentOwner(), skill[2]));
          if (skill[2] && skill[3] === "resume" && request.method === "POST") { exact(await body(request), []); const receipt = await directory.resume(currentOwner(), skill[2]); currentOwner(); return json(receipt); }
        } else if (skill[1]) {
          if (!skill[2] && request.method === "GET") return json(skillDetail(directory, currentOwner(), skill[1]));
          if (skill[2] === "files" && request.method === "GET") { if ([...url.searchParams.keys()].sort().join(",") !== "path,pin") throw new AppError("invalid_body"); return json(skillFile(directory, currentOwner(), skill[1], url.searchParams.get("pin")!, url.searchParams.get("path")!)); }
          if (skill[2] === "review-preview" && request.method === "POST") { const input = await body(request); exact(input, ["pin", "dependencies"]); return json(directory.recipients(currentOwner(), skill[1], input.pin as string, input.dependencies as import("./skills/types").SkillReview["dependencies"])); }
        }
        throw new AppError("not_found", 404);
      }
      if (url.pathname === "/api/s16/client/connections/codex-apps" && request.method === "GET") {
        currentOwner();
        if (!options.connections?.options.apps || url.search) throw new AppError("connections_unavailable", 503);
        const apps = await options.connections.options.apps.list();
        currentOwner();
        return json({ apps });
      }
      const connection = /^\/api\/s16\/client\/connections(?:\/(commands))?$/.exec(url.pathname);
      if (connection) {
        if (!options.connections) throw new AppError("connections_unavailable", 503);
        if (url.search) throw new AppError("invalid_body");
        if (request.method === "GET" && !connection[1]) return json(options.connections.view(currentOwner()));
        // A source document (OpenAPI/GraphQL) may be up to 1 MiB; owner/session and CSRF are checked again after the body.
        if (request.method === "POST" && connection[1] === "commands") { const input = await body(request, connectionLimits.documentBytes + 65_536); const owner = currentOwner(); return json(await options.connections.command(owner, input)); }
        throw new AppError("method_rejected", 405);
      }
      const search = /^\/api\/s16\/client\/search(?:\/(labels|commands\/([A-Za-z0-9_-]{1,128})|objects\/(history|work|routine|memory|artifact)\/([A-Za-z0-9_-]{1,128})))?$/.exec(url.pathname);
      if (search) {
        if (!options.search) throw new AppError('search_unavailable', 503);
        if (request.method === 'GET' && !search[1]) return json(options.search.search(currentOwner(), url.searchParams));
        if (url.search) throw new AppError('invalid_search_query');
        if (request.method === 'GET' && search[2]) return json(options.search.receipt(currentOwner(), search[2]));
        if (request.method === 'GET' && search[3] && search[4]) return json(options.search.object(currentOwner(), { kind: search[3], id: search[4] }));
        if (request.method === 'POST' && search[1] === 'labels') { const input = await body(request, 4096); return json(options.search.command(currentOwner(), input)); }
        throw new AppError('method_rejected', 405);
      }
      const memory = /^\/api\/s16\/client\/memory(?:\/(commands|[A-Za-z0-9_-]{1,128}))?$/.exec(url.pathname);
      if (memory) {
        if (!options.memory) throw new AppError("memory_unavailable", 503);
        if (request.method === "GET" && !memory[1]) return json(searchMemory(options.memory.ownerIndex(currentOwner()), parseMemoryQuery(url.searchParams)));
        if (request.method === "GET" && memory[1] && memory[1] !== "commands") { if (url.search) throw new AppError("invalid_body"); return json(memoryDetail(options.memory.ownerIndex(currentOwner()), memory[1])); }
        if (request.method === "POST" && memory[1] === "commands") {
          if (url.search) throw new AppError("invalid_body");
          // Exact-revision MEM command; the body stream is an async boundary, so owner/CSRF are rechecked.
          const input = await body(request); return json(options.memory.command(currentOwner(), input));
        }
        throw new AppError("method_rejected", 405);
      }
      if (url.pathname === "/api/s16/client/session" && request.method === "GET") { if (url.search) throw new AppError("invalid_body"); return json({ authenticated: true }); }
      if (url.pathname === "/api/s16/client/bootstrap" && request.method === "GET") {
        if (url.search) throw new AppError("invalid_body");
        const caps = await capabilities(), current = options.authentication.authenticate(cookies[0]!.slice(options.cookieName.length + 1)); app.options.policy.requireOwner(current.actor);
        const bound = options.bots, conversations = conversationList(app, current.actor, 64).map(entry => bound ? { ...entry, botId: bound.conversationBot(entry.conversationId) } : entry);
        const sessionScope = createHash("sha256").update(JSON.stringify(["s16-client-session-scope/v1", cookies[0], current.csrf])).digest("hex");
        return json({ contract: "s16-client-bootstrap/v1", csrf: current.csrf, sessionScope, capabilities: caps, conversations, ...(bound ? { bots: bound.view(current.actor).bots.map(item => ({ id: item.id, name: item.name, main: item.main, state: item.state, ...(item.selection ? { pinned: true, ...(item.selection.route.id === claudeRouteId ? { provider: "claude" as const } : {}) } : {}), ...(item.picture ? { picture: item.picture } : {}) })) } : {}), needsYou: conversationPendingNeeds(app, current.actor), ...(options.routines ? { routines: { attention: options.routines.list(current.actor).attention } } : {}), ...(options.policyUpdate?.(current.actor) ? { policyUpdate: true } : {}) } satisfies ClientBootstrap);
      }
      const conversation = /^\/api\/s16\/client\/conversations\/([A-Za-z0-9_-]{1,128})(?:\/(messages|events|decisions|steers))?$/.exec(url.pathname);
      if (conversation) {
        const conversationId = conversation[1]!;
        if (request.method === "GET" && !conversation[2]) {
          if (url.search) throw new AppError("invalid_body");
          const conversation = conversationOwnerView(app, authenticated.actor, conversationId);
          const modelUsage = options.models?.usage(currentOwner(), conversation.rows.flatMap(row => row.scopeLine ? [{ requestId: row.requestId, workId: row.scopeLine.authorityId, ...(row.scopeLine.modelStepId ? { modelStepId: row.scopeLine.modelStepId } : {}) }] : []));
          return json({ contract: "s16-client-snapshot/v1", conversation, ...(modelUsage ? { modelUsage } : {}), ...(options.browserCards ? { browserCards: options.browserCards.list(authenticated.actor, conversationId) } : {}), ...(options.needsYou ? { needsYouCards: options.needsYou.list(authenticated.actor, conversationId) } : {}), ...(options.bots ? { botId: options.bots.conversationBot(conversationId), groupName: options.bots.groups?.get(conversationId)?.name } : {}) });
        }
        if (request.method === "GET" && conversation[2] === "events") {
          if ([...url.searchParams.keys()].some(key => key !== "after") || url.searchParams.getAll("after").length > 1 || !/^(?:0|[1-9]\d{0,15})$/.test(url.searchParams.get("after") ?? "0")) throw new AppError("cursor_invalid", 409);
          return json({ contract: "s16-client-events/v1", conversationId, ...app.events(authenticated.actor, conversationId, Number(url.searchParams.get("after") ?? "0")) });
        }
        if (request.method === "POST" && conversation[2] === "steers") {
          if (url.search) throw new AppError("invalid_body");
          const input = await body(request);
          const current = options.authentication.authenticate(cookies[0]!.slice(options.cookieName.length + 1));
          app.options.policy.requireOwner(current.actor); options.authentication.verifyCsrf(current.csrf, request.headers.get("x-csrf-token"));
          if (!input || typeof input !== "object" || !("conversationId" in input) || input.conversationId !== conversationId) throw new AppError("outside_scope", 403);
          const receipt = app.steer(current.actor, input);
          void app.drain().catch(() => {});
          return json(receipt, 202);
        }
        if (request.method === "POST" && (conversation[2] === "messages" || conversation[2] === "decisions")) {
          if (url.search) throw new AppError("invalid_body");
          const input = await body(request);
          // Body streaming is an async boundary: owner/session and CSRF must still be current now.
          const current = options.authentication.authenticate(cookies[0]!.slice(options.cookieName.length + 1));
          app.options.policy.requireOwner(current.actor); options.authentication.verifyCsrf(current.csrf, request.headers.get("x-csrf-token"));
          if (!input || typeof input !== "object" || !("conversationId" in input) || input.conversationId !== conversationId) throw new AppError("outside_scope", 403);
          const receipt = conversation[2] === "decisions" ? app.decide(current.actor, input) : app.submit(current.actor, input);
          void app.drain().catch(() => {});
          return json(receipt, 202);
        }
      }
      const recent = /^\/api\/s16\/client\/requests\/([A-Za-z0-9_-]{1,128})\/recent$/.exec(url.pathname);
      if (recent && request.method === "POST") {
        if (url.search) throw new AppError("invalid_body");
        const input = await body(request); exact(input, ["visible"]);
        if (typeof input.visible !== "boolean") throw new AppError("invalid_body");
        const current = options.authentication.authenticate(cookies[0]!.slice(options.cookieName.length + 1));
        options.authentication.verifyCsrf(current.csrf, request.headers.get("x-csrf-token"));
        return json(app.setRecent(current.actor, recent[1]!, input.visible));
      }
      const control = /^\/api\/s16\/client\/requests\/([A-Za-z0-9_-]{1,128})\/(pause|resume)$/.exec(url.pathname);
      if (control && request.method === "POST") {
        if (url.search) throw new AppError("invalid_body");
        const input = await body(request); exact(input, ["version"]);
        if (typeof input.version !== "number") throw new AppError("invalid_body");
        const current = options.authentication.authenticate(cookies[0]!.slice(options.cookieName.length + 1));
        options.authentication.verifyCsrf(current.csrf, request.headers.get("x-csrf-token"));
        const result = app.controlWork(current.actor, control[1]!, control[2] === "pause", input.version);
        if (control[2] === "resume") void app.drain().catch(() => {});
        return json(result);
      }
      const work = /^\/api\/s16\/client\/requests\/([A-Za-z0-9_-]{1,128})(\/stop)?$/.exec(url.pathname);
      if (work && request.method === "GET" && !work[2]) {
        if (url.search) throw new AppError("invalid_body");
        const receipt = app.receipt(authenticated.actor, work[1]!);
        const row = conversationRequestView(app, authenticated.actor, receipt.rootRequestId);
        return json({ contract: "s16-client-request/v1", conversationId: receipt.conversationId, receipt, row });
      }
      if (work?.[2] && request.method === "POST") {
        if (url.search) throw new AppError("invalid_body");
        exact(await body(request), []);
        const current = options.authentication.authenticate(cookies[0]!.slice(options.cookieName.length + 1));
        options.authentication.verifyCsrf(current.csrf, request.headers.get("x-csrf-token"));
        app.stop(current.actor, work[1]!); return json({ state: "stop_requested" });
      }
      throw new AppError("not_found", 404);
    } catch (error) { return json({ error: error instanceof AppError || error instanceof VoiceAudioError ? error.code : "client_unavailable" }, error instanceof AppError ? error.status : error instanceof VoiceAudioError ? 400 : 503); }
  };
}
