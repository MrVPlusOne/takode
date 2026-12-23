import { Mp3Encoder } from "@breezystack/lamejs";
import { READ_ALOUD_PLAYBACK_RATES } from "../shared/read-aloud-stream.js";

/**
 * Some speech requests stream slower than real time (30-40 s for a piece that normally
 * takes 3-4 s) while their headers arrive as fast as any other. In October 2026 this hit
 * random requests, up to a quarter of them in bad minutes, not particular texts. A piece
 * still unanswered after twice its usual time (see SpeechLatency), and at least
 * SPEECH_HEDGE_MIN_MS, is therefore requested again, and again after each such wait, up to
 * SPEECH_MAX_REQUESTS; the first complete answer wins and the rest are cancelled.
 */
const SPEECH_HEDGE_MIN_MS = 5_000;
const SPEECH_HEDGE_FACTOR = 2;
const SPEECH_MAX_REQUESTS = 4;
/**
 * How fast speech goes, in English letters a second, to place a piece's turn before its audio
 * says how long it lasts: Gemini's Leda (December 2026); OpenAI's voices are a little slower,
 * which only moves their requests earlier.
 */
const SPEECH_LETTERS_PER_SECOND = 17;
/** The player's fastest speed: pieces are made in time for it, so speeding up mid-read never runs dry. */
const FASTEST_PLAYBACK_RATE = Math.max(...READ_ALOUD_PLAYBACK_RATES);
/** Time for encoding, sending and downloading a piece on a slow phone connection, on top of making it. */
const SPEECH_DELIVERY_MARGIN_MS = 2_000;
/**
 * Chinese, Japanese and Korean characters each take about as long to say as three English
 * letters (Gemini's Leda, December 2026: 17 English characters a second, 5 Chinese).
 */
const CJK_CHARACTER_WEIGHT = 3;
/** Sound quieter than this (of 32,768) is a pause: a piece's own silence at its end counts towards its pause. */
const PAUSE_MAX_AMPLITUDE = 330;
const CJK_CHARACTER = /[\u3000-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;
/**
 * OpenAI's own MP3 is 128 kbps, about 1 MB a minute. Speech is fetched as raw PCM and
 * encoded here at 48 kbps (about 0.36 MB a minute) for slow phone connections; at
 * 32 kbps this encoder produced unusable audio.
 */
const SPEECH_SAMPLE_RATE = 24_000;
const MP3_KBPS = 48;
/** Samples encoded between event-loop yields (about 2.4 s of audio, a few ms of CPU). */
const MP3_ENCODE_BLOCK_SAMPLES = 1152 * 50;

/** How long one character takes to say, in English letters: 3 for Chinese, Japanese and Korean, else 1. */
export function characterSpeechWeight(character: string): number {
  return CJK_CHARACTER.test(character) ? CJK_CHARACTER_WEIGHT : 1;
}

/** How long `text` takes to say, in English letters (see characterSpeechWeight). */
export function speechWeight(text: string): number {
  let weight = 0;
  for (const character of text) weight += characterSpeechWeight(character);
  return weight;
}

export type FetchSpeechPcm = (text: string, signal: AbortSignal) => Promise<Uint8Array>;

/** How long a speech request usually takes: `baseMs` plus `msPerChar` per character of speech weight. */
export interface SpeechLatency {
  baseMs: number;
  msPerChar: number;
}

/** One piece's audio, ready to play on its own: a complete MP3 and how long it lasts. */
export interface SpeechSegment {
  mp3: Uint8Array<ArrayBuffer>;
  seconds: number;
}

interface SpeechPiece {
  text: string;
  /** Silence its audio ends with, at least, in seconds. */
  pauseAfter: number;
  weight: number;
  /** Sends the piece's first request; set until then. */
  begin: (() => void) | null;
  /** Fails a piece whose request never went out. */
  fail: (error: unknown) => void;
  startedAt: number;
  /** How long its audio lasts, once encoded. */
  seconds: number | null;
}

/**
 * Speech for one message, built piece by piece and encoded as soon as a piece and every earlier
 * one have arrived. Each piece is its own complete MP3 (its own encoder, so a piece never depends
 * on bytes of the one before), handed to `onSegment` in text order so playback can start with the
 * first; the whole message's MP3 is the pieces one after another.
 *
 * Without `playback` every piece is requested as soon as it is added. With it, someone listens
 * from piece `fromPiece` on: that piece and the ones before it are requested at once, and each
 * later piece only when playback at the fastest speed could otherwise reach it before even a
 * repeated request for a slow answer would be back. Pieces never heard, because the listener
 * stopped, are then never asked for, while a later piece is still ready before the one before it
 * ends.
 */
export class SpeechJob {
  /** Speech requests sent, including duplicates. */
  requests = 0;
  /** CPU time spent encoding MP3. */
  encodeMs = 0;
  pieces = 0;
  private readonly controller = new AbortController();
  private readonly segments: Uint8Array[] = [];
  private readonly queue: SpeechPiece[] = [];
  private encoded: Promise<void> = Promise.resolve();
  /** The next piece to request, in text order. */
  private nextRequest = 0;
  private requestTimer: ReturnType<typeof setTimeout> | undefined;
  /** When the first piece heard was handed over, which is when playback starts. */
  private playbackStartedAt: number | null = null;

  private readonly latency: SpeechLatency;
  private readonly initialRequests: number;
  private readonly fromPiece: number | null;
  private readonly onSegment?: (segment: SpeechSegment) => void;

  constructor(
    private readonly fetchPcm: FetchSpeechPcm,
    options: {
      latency: SpeechLatency;
      signal?: AbortSignal;
      initialRequests?: number;
      /** Someone listens as pieces arrive, starting at piece `fromPiece`: pace the requests to that. */
      playback?: { fromPiece: number };
      onSegment?: (segment: SpeechSegment) => void;
    },
  ) {
    this.latency = options.latency;
    this.initialRequests = options.initialRequests ?? 2;
    this.fromPiece = options.playback?.fromPiece ?? null;
    this.onSegment = options.onSegment;
    if (options.signal?.aborted) this.controller.abort(options.signal.reason);
    options.signal?.addEventListener("abort", () => this.controller.abort(options.signal?.reason), { once: true });
    this.controller.signal.addEventListener(
      "abort",
      () => {
        clearTimeout(this.requestTimer);
        for (const piece of this.queue) if (piece.begin) piece.fail(this.controller.signal.reason);
      },
      { once: true },
    );
  }

  /**
   * Start speaking one more piece of text, after the pieces added before it. A voice ends a piece on
   * its last word, so `pauseAfter` gives the seconds of silence that belong between it and the next.
   */
  add(text: string, pauseAfter = 0): void {
    this.pieces++;
    let piece!: SpeechPiece;
    const pcm = new Promise<Uint8Array>((resolve, reject) => {
      piece = {
        text,
        pauseAfter,
        weight: speechWeight(text),
        begin: () => {
          piece.begin = null;
          piece.startedAt = Date.now();
          this.hedgedSpeech(piece).then(resolve, reject);
        },
        fail: reject,
        startedAt: 0,
        seconds: null,
      };
    });
    // The encode chain reports a failure; this only keeps a later piece's failure from going unhandled.
    pcm.catch(() => {});
    this.queue.push(piece);
    this.encoded = this.encoded.then(async () => this.encode(piece, await pcm));
    if (this.controller.signal.aborted) piece.fail(this.controller.signal.reason);
    else this.requestDuePieces();
  }

  /** The whole message's MP3, once every piece has arrived and been encoded. */
  async finish(): Promise<Uint8Array<ArrayBuffer>> {
    try {
      await this.encoded;
    } catch (error) {
      this.cancel();
      throw error;
    }
    return concatBytes(this.segments);
  }

  /** Stop every request still running, for example when the rewrite failed. */
  cancel(): void {
    this.controller.abort();
  }

  /** Request every piece whose turn has come, in text order, and wake up for the next one's turn. */
  private requestDuePieces(): void {
    clearTimeout(this.requestTimer);
    while (this.nextRequest < this.queue.length) {
      const wait = this.requestTime(this.nextRequest) - Date.now();
      if (wait > 0) {
        this.requestTimer = setTimeout(() => this.requestDuePieces(), wait);
        return;
      }
      this.queue[this.nextRequest++]!.begin?.();
    }
  }

  /**
   * When piece `index` must be requested: early enough that, if playback at the fastest speed
   * starts when the first piece heard is ready, its audio arrives before playback reaches it even
   * if its first request is slow enough to be sent again.
   */
  private requestTime(index: number): number {
    const from = this.fromPiece;
    if (from === null || index <= from) return -Infinity;
    const first = this.queue[from]!;
    const startsAt = this.playbackStartedAt ?? first.startedAt + this.expectedMs(first.weight);
    let heardMs = 0;
    for (let i = from; i < index; i++) {
      const piece = this.queue[i]!;
      heardMs += ((piece.seconds ?? piece.weight / SPEECH_LETTERS_PER_SECOND) * 1000) / FASTEST_PLAYBACK_RATE;
    }
    const piece = this.queue[index]!;
    return (
      startsAt + heardMs - this.hedgeAfterMs(piece.weight) - this.expectedMs(piece.weight) - SPEECH_DELIVERY_MARGIN_MS
    );
  }

  private expectedMs(weight: number): number {
    return this.latency.baseMs + this.latency.msPerChar * weight;
  }

  /** How long a request may run before the piece is requested again. */
  private hedgeAfterMs(weight: number): number {
    return Math.max(SPEECH_HEDGE_MIN_MS, SPEECH_HEDGE_FACTOR * this.expectedMs(weight));
  }

  private hedgedSpeech(piece: SpeechPiece): Promise<Uint8Array> {
    const attempts: AbortController[] = [];
    let running = 0;
    let settled = false;
    let lastError: unknown = null;
    return new Promise<Uint8Array>((resolve, reject) => {
      const finish = (outcome: () => void) => {
        settled = true;
        clearInterval(hedgeTimer);
        for (const attempt of attempts) attempt.abort();
        outcome();
      };
      const start = () => {
        if (settled || attempts.length >= SPEECH_MAX_REQUESTS) return;
        const attempt = new AbortController();
        attempts.push(attempt);
        running++;
        this.requests++;
        this.fetchPcm(piece.text, AbortSignal.any([this.controller.signal, attempt.signal])).then(
          (pcm) => {
            if (!settled) finish(() => resolve(pcm));
          },
          (error: unknown) => {
            running--;
            if (settled) return;
            lastError = error;
            if (this.controller.signal.aborted) return finish(() => reject(error));
            // An error answer gets one more try unless another request is still running.
            if (running === 0 && attempts.length < SPEECH_MAX_REQUESTS) return start();
            if (running === 0) finish(() => reject(lastError));
          },
        );
      };
      const hedgeTimer = setInterval(start, this.hedgeAfterMs(piece.weight));
      for (let i = 0; i < this.initialRequests; i++) start();
    });
  }

  /** Encode one piece's 24 kHz 16-bit mono PCM, yielding between blocks so other requests keep flowing. */
  private async encode(piece: SpeechPiece, pcm: Uint8Array): Promise<void> {
    const encoder = new Mp3Encoder(1, SPEECH_SAMPLE_RATE, MP3_KBPS);
    const frames: Uint8Array[] = [];
    const spoken = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.byteLength / 2));
    const samples = withPauseAfter(spoken, piece.pauseAfter);
    for (let start = 0; start < samples.length; start += MP3_ENCODE_BLOCK_SAMPLES) {
      const startedAt = performance.now();
      frames.push(encoder.encodeBuffer(samples.subarray(start, start + MP3_ENCODE_BLOCK_SAMPLES)));
      this.encodeMs += performance.now() - startedAt;
      await new Promise((resolve) => setImmediate(resolve));
    }
    frames.push(encoder.flush());
    const mp3 = concatBytes(frames);
    piece.seconds = samples.length / SPEECH_SAMPLE_RATE;
    this.segments.push(mp3);
    this.onSegment?.({ mp3, seconds: piece.seconds });
    if (this.segments.length - 1 === this.fromPiece) this.playbackStartedAt = Date.now();
    // Its real length (and playback's start) can move the next piece's turn.
    if (!this.controller.signal.aborted) this.requestDuePieces();
  }
}

/** The samples ending in at least `seconds` of silence, counting the silence they already end with. */
function withPauseAfter(samples: Int16Array, seconds: number): Int16Array {
  let end = samples.length;
  while (end > 0 && Math.abs(samples[end - 1]!) < PAUSE_MAX_AMPLITUDE) end--;
  const length = end + Math.round(seconds * SPEECH_SAMPLE_RATE);
  if (length <= samples.length) return samples;
  const padded = new Int16Array(length);
  padded.set(samples);
  return padded;
}

export function concatBytes(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** How long an MP3 made here lasts, from its size (constant bitrate), for audio saved before pieces were timed. */
export function mp3Seconds(bytes: number): number {
  return (bytes * 8) / (MP3_KBPS * 1000);
}
