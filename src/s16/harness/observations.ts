import type { HarnessEvent, HarnessObservation, HarnessScope } from "./session";

/**
 * The bounded event stream of one turn, shared by every provider adapter.
 * A native turn can contain hundreds of tiny deltas. Contiguous text is joined into chunks before the
 * consumer charges and journals it. Item order, callback boundaries and the queue limit stay intact.
 */
export function harnessObservations(
  { instanceId, attemptId }: HarnessScope,
  turn: () => { threadId: string; turnId: string },
  hooks: { cancel(): Promise<void>; fail(): void },
) {
  let stream!: ReadableStreamDefaultController<HarnessEvent>;
  const events = new ReadableStream<HarnessEvent>({
    start(controller) { stream = controller; },
    cancel() { return hooks.cancel(); },
  }, { highWaterMark: 64 });
  let sequence = 0, ended = false, textBytes = 0;
  let pending: Extract<HarnessObservation, { type: "text" }> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function enqueue(data: HarnessObservation) {
    if ((stream.desiredSize ?? 0) < 1) throw new Error("overflow");
    stream.enqueue({ ...data, instanceId, attemptId, sequence: ++sequence, ...turn() });
  }
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    const chunk = pending;
    pending = undefined;
    textBytes = 0;
    if (chunk && !ended) enqueue(chunk);
  }
  return {
    events,
    emit(data: HarnessObservation) {
      if (data.type !== "text") {
        flush();
        enqueue(data);
        return;
      }
      if (!data.delta.isWellFormed()) throw new Error("invalid_text");
      const size = Buffer.byteLength(data.delta);
      if (pending && (pending.itemId !== data.itemId || textBytes + size > 2048)) flush();
      if (!pending) {
        pending = data;
        timer = setTimeout(() => { try { flush(); } catch { hooks.fail(); } }, 16);
      } else pending.delta += data.delta;
      textBytes += size;
      if (textBytes >= 2048) flush();
    },
    /** Close after the terminal observation, or drop unflushed text and report the closed error. */
    end(error?: Error) {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      pending = undefined;
      if (error) stream.error(error);
      else stream.close();
    },
  };
}
