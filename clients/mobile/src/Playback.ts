import { useEffect, useRef, useState } from "react";
import { requireOptionalNativeModule, type NativeModule } from "expo-modules-core";
import type { ClientSnapshot, ClientRequest } from "../../../src/s16/client";
import type { MobileSession } from "../../../src/s16/mobile/session";
import { mobileIntent, checkMobileIntent, type MobileIntent } from "../../../src/s16/mobile/drafts";
import Gate from "../modules/jit-native-gate";
import { uid } from "./Controls";
declare class AudioModule extends NativeModule {
  play(epoch: number, id: string, wav: string): Promise<void>;
  stop(id: string): Promise<void>;
}
const audio = requireOptionalNativeModule<AudioModule>("JitReplyAudio");
type Target = {
  intent: MobileIntent;
  id: string;
  revision: number;
  lease: string;
  expires?: ReturnType<typeof setTimeout>;
  operation?: string;
};
/** Only play an explicitly selected reply while its exact revision is still current, published and foreground. */
export function usePlayback(session: MobileSession, snapshot: ClientSnapshot, enabled: boolean) {
  const slot = useRef<Target | null>(null),
    [active, show] = useState<string | null>(null),
    [failed, fail] = useState<string | null>(null);
  function stop(cancel = true) {
    const value = slot.current;
    if (!value) return;
    slot.current = null;
    show(null);
    clearTimeout(value.expires);
    void audio?.stop(value.lease).catch(() => {});
    const { conversationId } = value.intent;
    try {
      checkMobileIntent(value.intent);
    } catch {
      return;
    }
    if (cancel && value.operation && conversationId && session.projection.phase === "ready") {
      const id = value.operation;
      void session.perform((c, s) => c.cancelVoice({ id, conversationId }, s)).catch(() => {});
    }
  }
  useEffect(() => () => stop(false), [session]);
  useEffect(() => {
    const cur = slot.current;
    if (
      cur &&
      (!enabled || !snapshot.conversation.rows.some((r) => r.requestId === cur.id && r.revision === cur.revision && r.result))
    )
      stop();
  }, [snapshot, enabled]);
  async function play(row: ClientRequest["row"]) {
    if (slot.current) {
      if (slot.current.id === row.requestId) stop();
      return;
    }
    if (!audio || !enabled || !row.result) return;
    if (!row.result.text.trim() || row.result.text.length > 2000) {
      fail(row.requestId);
      return;
    }
    const intent = mobileIntent(session);
    const value: Target = { intent, id: row.requestId, revision: row.revision, lease: uid() };
    slot.current = value;
    show(value.id);
    fail(null);
    function valid() {
      checkMobileIntent(intent);
      return (
        slot.current === value &&
        session.projection.snapshot?.conversation.rows.some(
          (r) => r.requestId === row.requestId && r.revision === row.revision && r.result?.text === row.result?.text,
        )
      );
    }
    try {
      const epoch = await Gate.status();
      if (!epoch.active || !valid()) throw Error();
      const status = await session.perform((c, s) => c.voiceStatus(s));
      if (!status.available || !valid()) throw Error();
      const request = await session.perform((c) =>
        c.preparePlayback(status.serverTime, intent.conversationId, value.id, value.revision, row.result!.text),
      );
      if (!valid()) throw Error();
      value.operation = request.requestId;
      const result = await session.perform((c, s) => c.playReply(request, s));
      if (!valid()) throw Error();
      await audio.play(epoch.epoch, value.lease, result.wavBase64);
      if (!valid()) {
        await audio.stop(value.lease);
        return;
      }
      value.expires = setTimeout(() => {
        if (slot.current === value) stop(false);
      }, result.durationMs + 100);
    } catch {
      if (slot.current === value) {
        fail(value.id);
        stop();
      }
    }
  }
  return { available: !!audio, active, failed, play };
}
