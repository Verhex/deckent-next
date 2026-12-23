import type { Socket } from 'node:net';
import type { AgentTurnStreamEvent } from '#domain/index.js';
import { RUNTIME_SERVICE_EVENT_FRAME_EVENTS, RUNTIME_SERVICE_SCHEMA_VERSION, type SurfaceSubscriptionEvent } from '#engine/index.js';
import { encodeServiceFrame, ServiceFrameError } from './framing.js';

/**
 * Required-data channel of one `chatTurn` request (v12). Events fail closed: the producer awaits `drained()` between steps,
 * so what waits in memory is at most one step's output plus `pendingMaxBytes`. A peer that
 * disconnects, an event that cannot fit one frame, or a peer that stops reading past the pending bound aborts `signal`, and the
 * turn is cancelled by its owner. There is no bound on the stream as a whole (a turn has no budget).
 */
export interface RuntimeServiceTurnChannel {
  emit(event: AgentTurnStreamEvent): void;
  /** True only after pending frames were written to a live socket; not an acknowledgement that a person read them. */
  drained(): Promise<boolean>;
  /** Bytes of events the channel can still take before failing closed: optional presentation (streamed command output) checks it
   * and is skipped, visibly, instead of cancelling the turn. */
  room(): number;
  readonly signal: AbortSignal;
}
/** v33: the same bounded channel carries a `followSurfaceEvents` subscription's `surface` frames; its producer pulls one frame at a time. */
export type RuntimeServiceSurfaceChannel = Omit<RuntimeServiceTurnChannel, 'emit'> & { emit(event: SurfaceSubscriptionEvent): void; readonly eventBytes: number };
interface ServerTurnChannel extends RuntimeServiceTurnChannel { finish(): void; readonly eventBytes: number }

type Piece = AgentTurnStreamEvent | SurfaceSubscriptionEvent;
const textual = (event: Piece): event is Extract<AgentTurnStreamEvent, { kind: 'text' | 'reasoning' }> => 'kind' in event && (event.kind === 'text' || event.kind === 'reasoning');

export function createServerTurnChannel(socket: Socket, requestId: string, maxFrameBytes: number, pendingMaxBytes: number, frameKind: 'event' | 'surface' = 'event'): ServerTurnChannel {
  const controller = new AbortController();
  let pending: Piece[] = [], pendingBytes = 0, sequence = 0, scheduled = false, waiting = false, finished = false, writes = 0;
  let waiters: ((delivered: boolean) => void)[] = [];
  const envelope = Buffer.byteLength(JSON.stringify({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId, kind: frameKind,
    sequence: Number.MAX_SAFE_INTEGER, events: [] }), 'utf8') + 4;
  // Worst case JSON escapes one UTF-16 code unit as six bytes; the fixed text wrapper is under 32 bytes.
  const pieceUnits = Math.max(1, Math.floor((maxFrameBytes - envelope - 32) / 6));
  const release = (delivered: boolean) => { const resume = waiters; waiters = []; for (const wake of resume) wake(delivered); };
  const fail = (reason?: ServiceFrameError) => { if (!controller.signal.aborted) controller.abort(reason); pending = []; pendingBytes = 0; release(false); };
  const idle = () => pending.length === 0 && writes === 0 && !socket.writableNeedDrain;
  const split = (event: Piece): Piece[] => {
    if (!textual(event)) return [event];
    const pieces: Piece[] = [];
    for (let start = 0; start < event.text.length;) {
      let end = Math.min(event.text.length, start + pieceUnits);
      // Never cut a surrogate pair.
      if (end < event.text.length && /[\uD800-\uDBFF]/.test(event.text[end - 1]!)) end -= 1;
      pieces.push({ kind: event.kind, text: event.text.slice(start, end) });
      start = end;
    }
    return pieces;
  };
  const write = (force: boolean) => {
    scheduled = false;
    if (controller.signal.aborted) return;
    if (socket.destroyed || !socket.writable) { fail(); return; }
    if (!force && socket.writableNeedDrain) {
      if (!waiting) { waiting = true; socket.once('drain', () => { waiting = false; write(false); }); }
      return;
    }
    const merged: Piece[] = [];
    for (const event of pending) {
      const last = merged.at(-1);
      if (last && textual(last) && textual(event) && last.kind === event.kind) merged[merged.length - 1] = { kind: event.kind, text: last.text + event.text };
      else merged.push(event);
    }
    pending = []; pendingBytes = 0;
    let frame: Piece[] = [], frameBytes = envelope;
    const send = (): boolean => {
      if (frame.length === 0) return true;
      let bytes: Buffer;
      try { bytes = encodeServiceFrame({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId, kind: frameKind, sequence, events: frame }, maxFrameBytes); }
      catch { fail(); return false; }
      sequence += 1; frame = []; frameBytes = envelope;
      writes += 1;
      try { socket.write(bytes, error => {
        writes -= 1;
        if (error || socket.destroyed || !socket.writable) { fail(); return; }
        if (idle() && !scheduled && !finished && !controller.signal.aborted) release(true);
      }); } catch { writes -= 1; fail(); return false; }
      return true;
    };
    for (const piece of merged.flatMap(split)) {
      const bytes = Buffer.byteLength(JSON.stringify(piece), 'utf8') + 1;
      // A structured event larger than one frame cannot be split: fail closed rather than drop it.
      if (envelope + bytes > maxFrameBytes) { fail(new ServiceFrameError('SERVICE_FRAME_LIMIT')); return; }
      if (frame.length > 0 && (frame.length >= RUNTIME_SERVICE_EVENT_FRAME_EVENTS || frameBytes + bytes > maxFrameBytes) && !send()) return;
      frame.push(piece); frameBytes += bytes;
    }
    if (!send()) return;
    if (idle()) release(!finished && !controller.signal.aborted);
    else if (socket.writableNeedDrain && !waiting) { waiting = true; socket.once('drain', () => { waiting = false; if (pending.length) write(false); else if (idle()) release(!finished && !controller.signal.aborted); }); }
  };
  const disconnected = () => { if (!finished) fail(); };
  socket.once('close', disconnected);
  socket.once('error', disconnected);
  return Object.freeze({
    signal: controller.signal,
    /** Largest serialized event one frame can carry. */
    eventBytes: maxFrameBytes - envelope - 1,
    emit(event: Piece) {
      if (controller.signal.aborted || finished) return;
      const bytes = Buffer.byteLength(JSON.stringify(event), 'utf8');
      // Check before queue capacity: even a very large structured event has the same typed single-frame refusal.
      if (!textual(event) && envelope + bytes + 1 > maxFrameBytes) {
        // The preceding batch can contain the only admission receipt. Send it before the typed failure.
        if (frameKind === 'event' && pending.length) write(true);
        fail(new ServiceFrameError('SERVICE_FRAME_LIMIT')); return;
      }
      pending.push(event); pendingBytes += bytes;
      if (pendingBytes > pendingMaxBytes) { fail(); return; }
      if (!scheduled) { scheduled = true; setImmediate(() => write(false)); }
    },
    room() { return controller.signal.aborted || finished ? 0 : Math.max(0, pendingMaxBytes - pendingBytes); },
    drained() {
      if (controller.signal.aborted || finished || socket.destroyed || !socket.writable) return Promise.resolve(false);
      if (idle() && !scheduled) return Promise.resolve(true);
      return new Promise<boolean>(resolve => { waiters.push(resolve); });
    },
    /** Writes what is pending so every event precedes the final frame; the channel then ignores further events. */
    finish() {
      if (finished) return;
      write(true); finished = true; release(false);
      socket.off('close', disconnected); socket.off('error', disconnected);
    },
  });
}
