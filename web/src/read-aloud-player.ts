import { useSyncExternalStore } from "react";
import {
  fetchReadAloudGeminiAvailable,
  openReadAloudStream,
  reportReadAloudTiming,
  type ReadAloudStream,
} from "./api/read-aloud.js";
import { setLocalStorageItem } from "./utils/scoped-storage.js";
import {
  DEFAULT_OPENAI_READ_ALOUD_VOICE,
  isOpenAIReadAloudVoice,
  isReadAloudVoice,
  resolveReadAloudVoice,
  type OpenAIReadAloudVoice,
  type ReadAloudVoice,
} from "../shared/read-aloud-voices.js";

import { READ_ALOUD_PLAYBACK_RATES } from "../shared/read-aloud-stream.js";

export { READ_ALOUD_PLAYBACK_RATES };
const SKIP_SECONDS = 5;
const PREFERENCES_KEY = "cc-read-aloud-preferences";

export interface ReadAloudPreferences {
  /**
   * The voice picked in the player, or null for the default: Gemini's Leda, or `openAIVoice`
   * while the server has no Gemini key. Null until a voice is picked after Gemini voices arrived.
   */
  voice: ReadAloudVoice | null;
  /** The last OpenAI voice picked, read when a Gemini voice can't be. Older saves hold only this. */
  openAIVoice: OpenAIReadAloudVoice;
  playbackRate: number;
}

/** The `part` of a read of text the user selected in a message (see PassageReadAloudPlayer). */
export const READ_ALOUD_PASSAGE = "passage";

export interface ReadAloudState {
  messageId: string;
  sessionId: string;
  /** "ready" once audio is loaded, whether playing or paused. */
  status: "preparing" | "ready" | "error";
  error?: string;
  /** While a deck is played: the slide being read (from 0) and how many the deck has. */
  slide?: { index: number; count: number };
  /** The part of the message being read, such as one draft card, when not the whole message. */
  part?: string;
}

/** A slide deck to play slide by slide: what each slide says (its notes, else its text) and shows. */
export interface NarratedDeck {
  sessionId: string;
  messageId: string;
  historyIndex?: number;
  title: string;
  slides: ReadonlyArray<{ narration: string; shown: string }>;
}

/** Where the audio is; changes several times a second while playing. */
export interface ReadAloudPlayback {
  currentTime: number;
  duration: number;
  paused: boolean;
}

/**
 * A 10 ms silent WAV. iOS lets a page start audio only inside a tap, and the reply's
 * audio arrives seconds later, so the tap plays this to unlock the shared element.
 */
const SILENT_WAV =
  "data:audio/wav;base64,UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YVAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==";

const IDLE_PLAYBACK: ReadAloudPlayback = { currentTime: 0, duration: 0, paused: true };

let state: ReadAloudState | null = null;
let playback: ReadAloudPlayback = IDLE_PLAYBACK;
let preferences: ReadAloudPreferences = loadPreferences();
/** Whether the server can read with Gemini voices; unknown (null) until the player first asks. */
let geminiAvailable: boolean | null = null;
const listeners = new Set<() => void>();
/** Hear each message read through to its end (not a stopped or failed one). */
const endListeners = new Set<(messageId: string) => void>();
let audio: HTMLAudioElement | null = null;
/** The current read, from tap until stopped; aborting it cancels its requests (a played deck's slides too). */
let currentRead: AbortController | null = null;
/** The audio being loaded; a newer load (another slide, another voice) makes an older one stale. */
let currentLoad: object | null = null;
/** What the current read asked for, so a voice change can ask again. */
let currentInput: ReadAloudInput | null = null;
/**
 * The read's audio as it streams in, piece by piece (each a playable MP3), and which piece the
 * audio element holds. Pieces play one after another, so audio starts with the first.
 */
let stream: ReadAloudStream | null = null;
let pieceIndex = 0;
let pieceUrl: string | null = null;
let unsubscribeStream: (() => void) | null = null;
/** A piece ended before the next one arrived: play it as soon as it does (unless paused meanwhile). */
let waitingForPiece = false;
/** The deck being played: its slide, and each slide's audio once asked for (the next is fetched ahead). */
let deck: { narration: NarratedDeck; index: number; audio: Map<number, ReadAloudStream> } | null = null;
/** Voice inputs recording now; no read starts by itself meanwhile. */
let voiceInputs = 0;
/**
 * Voice input paused the read (or it was still preparing and starts paused), and it hasn't been
 * played since. It stays paused after voice input ends: by then the listener has usually moved on.
 */
let pausedForVoiceInput = false;

interface ReadAloudInput {
  sessionId: string;
  messageId: string;
  text: string;
  historyIndex?: number;
  slide?: { shown: string };
  /** See {@link ReadAloudState.part}: names the control that started the read, which shows its error. */
  part?: string;
}

/** Where to start playing: a piece and how far into it (0-1), so a voice change resumes in place. */
interface StartPoint {
  piece: number;
  fraction: number;
}

/**
 * Read one assistant message aloud, replacing anything already playing. Must be called
 * from the tap that asked for it (see SILENT_WAV).
 */
export function startReadAloud(input: ReadAloudInput): void {
  stopReadAloud();
  currentRead = new AbortController();
  load(input, { piece: 0, fraction: 0 });
}

/**
 * Play a deck from slide `index`: each slide's narration is read aloud, and the next slide starts
 * when one ends. The deck follows `state.slide`. Must be called from the tap that asked for it.
 */
export function playDeck(narration: NarratedDeck, index: number): void {
  stopReadAloud();
  currentRead = new AbortController();
  deck = { narration, index: clampSlide(narration, index), audio: new Map() };
  load(slideInput(deck.index), { piece: 0, fraction: 0 });
}

/**
 * Let reads started later, outside a tap, play: call from a tap. Voiceback starts reads when
 * replies arrive, so its toggle unlocks the shared element (see SILENT_WAV). Does nothing while
 * something is being read, since the element is unlocked then and playing it would cut the read off.
 * Resolves to whether the page may play audio now; called outside a tap, that says whether the
 * browser allows playing without one.
 */
export function unlockReadAloudAudio(): Promise<boolean> {
  if (state) return Promise.resolve(true);
  const element = getAudioElement();
  element.src = SILENT_WAV;
  return Promise.resolve(element.play()).then(
    () => true,
    () => false,
  );
}

/**
 * Pause what is being read until the returned release is called, for voice input: the read would
 * talk over the dictation. Releasing doesn't resume it (Jiayi, Nov 16); the paused read stays in
 * the player, and voiceback may replace it with the next arrival.
 */
export function holdReadAloudForVoiceInput(): () => void {
  voiceInputs++;
  const playing =
    state?.status === "preparing" || waitingForPiece || (state?.status === "ready" && !!audio && !audio.paused);
  if (playing) {
    pausedForVoiceInput = true;
    // A read still preparing starts paused (see load); one waiting for its next piece stays put.
    waitingForPiece = false;
    audio?.pause();
    updatePlayback();
  }
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    voiceInputs--;
    notify();
  };
}

/**
 * Whether a read may start by itself (voiceback's next arrival): no voice input is recording, and
 * nothing is being read except a read voice input paused.
 */
export function mayStartReadAloud(): boolean {
  return voiceInputs === 0 && (pausedForVoiceInput || !isReadAloudBusy());
}

/** Whether voice input paused the current read and it hasn't been played since. */
export function isReadAloudPausedForVoiceInput(): boolean {
  return pausedForVoiceInput;
}

/** Calls `listener` with the message id each time a message is read through to its end. */
export function onReadAloudEnd(listener: (messageId: string) => void): () => void {
  endListeners.add(listener);
  return () => endListeners.delete(listener);
}

/** Calls `listener` whenever the read or its playback changes (often, while playing). */
export function subscribeReadAloud(listener: () => void): () => void {
  return subscribe(listener);
}

/** The read the player shows, outside React. */
export function getReadAloudState(): ReadAloudState | null {
  return state;
}

/** Move a played deck to slide `index` and read it from its start. */
export function goToPlayedSlide(index: number): void {
  if (!deck) return;
  pausedForVoiceInput = false;
  deck.index = clampSlide(deck.narration, index);
  load(slideInput(deck.index), { piece: 0, fraction: 0 });
}

/** Stop playing the deck of `messageId`, when that deck is the one being played. */
export function stopPlayedDeck(messageId: string): void {
  if (deck?.narration.messageId === messageId) stopReadAloud();
}

/** Stop reading aloud, including a request still being prepared, and close the player. */
export function stopReadAloud(): void {
  currentRead?.abort();
  currentRead = null;
  currentLoad = null;
  currentInput = null;
  deck = null;
  pausedForVoiceInput = false;
  releaseAudio();
  setState(null);
}

export function toggleReadAloudPause(): void {
  if (!audio || !stream || state?.status !== "ready") return;
  // Played or paused by hand, the read is the listener's again.
  pausedForVoiceInput = false;
  if (waitingForPiece) {
    // Paused while the next piece is on its way: it waits instead of starting by itself.
    waitingForPiece = false;
    updatePlayback();
    return;
  }
  if (audio.paused) {
    if (finished()) return playPiece(0, 0);
    // Paused at the end of a piece whose successor has since arrived.
    if (audio.ended && stream.pieces.length > pieceIndex + 1) return playPiece(pieceIndex + 1, 0);
    if (audio.ended) {
      waitingForPiece = true;
      updatePlayback();
      return;
    }
    audio.play().catch((error: unknown) => console.error("[read-aloud] Could not resume:", error));
  } else {
    audio.pause();
  }
}

/** Go to `seconds` into the read, within the audio received so far. */
export function seekReadAloud(seconds: number): void {
  if (!audio || !stream || state?.status !== "ready") return;
  const target = Math.min(Math.max(seconds, 0), stream.seconds);
  let index = 0;
  let before = 0;
  while (index < stream.pieces.length - 1 && before + stream.pieces[index]!.seconds <= target) {
    before += stream.pieces[index]!.seconds;
    index++;
  }
  const offset = Math.min(target - before, stream.pieces[index]!.seconds);
  if (index === pieceIndex) {
    audio.currentTime = offset;
    updatePlayback();
    return;
  }
  playPiece(index, offset, !audio.paused || waitingForPiece);
}

export function skipReadAloud(direction: -1 | 1): void {
  if (audio && stream) seekReadAloud(positionSeconds() + direction * SKIP_SECONDS);
}

export function setReadAloudPlaybackRate(rate: number): void {
  savePreferences({ ...preferences, playbackRate: rate });
  if (audio) audio.playbackRate = rate;
}

/** Choose the voice for this and later reads; a message being read restarts in the new voice where it was. */
export function setReadAloudVoice(voice: ReadAloudVoice): void {
  if (voice === currentVoice()) return;
  savePreferences({
    ...preferences,
    voice,
    openAIVoice: isOpenAIReadAloudVoice(voice) ? voice : preferences.openAIVoice,
  });
  if (!currentInput) return;
  // The text is cut into the same pieces in any voice, so continue in the same piece; a finished read starts over.
  const pieceSeconds = stream?.pieces[pieceIndex]?.seconds ?? 0;
  const start: StartPoint =
    stream && audio && !finished() && pieceSeconds > 0
      ? { piece: pieceIndex, fraction: Math.min(audio.currentTime / pieceSeconds, 1) }
      : { piece: 0, fraction: 0 };
  const input = currentInput;
  currentRead?.abort();
  currentRead = new AbortController();
  deck?.audio.clear();
  load(input, start);
}

/** Read-aloud state of one message, or null when that message is not being read. */
export function useReadAloudState(messageId: string): ReadAloudState | null {
  return useSyncExternalStore(subscribe, () => (state?.messageId === messageId ? state : null));
}

/** The read the player shows, or null when nothing is being read. */
export function useCurrentReadAloud(): ReadAloudState | null {
  return useSyncExternalStore(subscribe, () => state);
}

export function useReadAloudPlayback(): ReadAloudPlayback {
  return useSyncExternalStore(subscribe, () => playback);
}

export function useReadAloudPreferences(): ReadAloudPreferences {
  return useSyncExternalStore(subscribe, () => preferences);
}

/** Whether Gemini voices can be read (null while unknown); call refreshReadAloudVoices to learn it. */
export function useReadAloudGeminiAvailable(): boolean | null {
  return useSyncExternalStore(subscribe, () => geminiAvailable);
}

/** Ask the server whether it can read with Gemini voices, such as when a player opens. Failures keep what was known. */
export function refreshReadAloudVoices(): void {
  fetchReadAloudGeminiAvailable().then(
    (available) => {
      if (available === geminiAvailable) return;
      geminiAvailable = available;
      notify();
    },
    (error: unknown) => console.warn("[read-aloud] Could not check the Gemini voices:", error),
  );
}

/**
 * The voice reads use, as far as this browser knows: the server decides when it has no Gemini key,
 * so until the player has asked, a Gemini voice is assumed to be available.
 */
export function currentReadAloudVoice(prefs: ReadAloudPreferences, gemini: boolean | null): ReadAloudVoice {
  return resolveReadAloudVoice(prefs.voice, prefs.openAIVoice, gemini ?? true);
}

/** Shows a read-aloud state without playing anything, for the Playground. */
export function previewReadAloudState(next: ReadAloudState | null, nextPlayback: ReadAloudPlayback = IDLE_PLAYBACK) {
  stopReadAloud();
  playback = nextPlayback;
  setState(next);
}

function load(input: ReadAloudInput, startAt: StartPoint): void {
  let start = startAt;
  releaseAudio();
  const element = getAudioElement();
  element.src = SILENT_WAV;
  // Only unlocks the element; a refusal here shows up when the real audio plays.
  element.play().catch(() => {});

  const token = {};
  currentLoad = token;
  currentInput = input;
  const read = {
    messageId: input.messageId,
    sessionId: input.sessionId,
    ...(input.part ? { part: input.part } : {}),
    ...(deck ? { slide: { index: deck.index, count: deck.narration.slides.length } } : {}),
  };
  setState({ ...read, status: "preparing" });
  const loaded = deck ? slideAudio(deck.index, start.piece) : openStream(input, start.piece);
  stream = loaded;
  let started = false;
  let firstPlayMs: number | null = null;
  let timingReported = false;
  const onChange = () => {
    if (currentLoad !== token) return;
    if (!started && loaded.pieces.length > start.piece) {
      started = true;
      const firstPieceAt = performance.now();
      playPiece(start.piece, start.fraction * loaded.pieces[start.piece]!.seconds, !pausedForVoiceInput, () => {
        if (currentLoad !== token) return;
        firstPlayMs = performance.now() - firstPieceAt;
        setState({ ...read, status: "ready" });
        showOnLockScreen();
        // The next slide's audio is made while this one plays, so the deck moves on without a wait.
        if (deck && deck.index + 1 < deck.narration.slides.length) slideAudio(deck.index + 1);
        onChange();
      });
      return;
    }
    if (!started && loaded.done && loaded.pieces.length > 0) {
      // The new read has fewer pieces than the point to resume at (a different rewrite): start over.
      start = { piece: 0, fraction: 0 };
      return onChange();
    }
    if (!started && (loaded.error || loaded.done)) {
      console.error("[read-aloud] Failed:", loaded.error);
      releaseAudio();
      setState({ ...read, status: "error", error: loaded.error ?? "Read aloud returned no audio" });
      return;
    }
    if (waitingForPiece && loaded.pieces.length > pieceIndex + 1) {
      waitingForPiece = false;
      playPiece(pieceIndex + 1, 0);
    } else if (waitingForPiece && loaded.error) {
      // Everything received has played; the rest never came.
      console.error("[read-aloud] Failed mid-read:", loaded.error);
      releaseAudio();
      setState({ ...read, status: "error", error: loaded.error });
      return;
    } else if (waitingForPiece && loaded.done) {
      waitingForPiece = false;
      readEnded();
    }
    if (!timingReported && firstPlayMs !== null && loaded.done && loaded.recordId) {
      timingReported = true;
      reportReadAloudTiming(loaded.recordId, {
        waitMs: loaded.waitMs,
        downloadMs: loaded.downloadMs,
        startMs: firstPlayMs,
        cached: loaded.cached,
      });
    }
    updatePlayback();
  };
  unsubscribeStream = loaded.changed(onChange);
  // A deck slide fetched ahead may have arrived already.
  onChange();
}

/** Put piece `index` on the audio element at `offset` seconds, and play it unless asked not to. */
function playPiece(index: number, offset: number, play = true, onPlaying?: () => void): void {
  const element = getAudioElement();
  const piece = stream!.pieces[index]!;
  if (pieceUrl) URL.revokeObjectURL(pieceUrl);
  pieceIndex = index;
  waitingForPiece = false;
  pieceUrl = URL.createObjectURL(piece.blob);
  element.src = pieceUrl;
  element.playbackRate = preferences.playbackRate;
  const token = currentLoad;
  void (async () => {
    if (offset > 0) {
      await new Promise((resolve) => element.addEventListener("loadedmetadata", resolve, { once: true }));
      if (currentLoad !== token) return;
      element.currentTime = offset;
    }
    if (play) await element.play();
    onPlaying?.();
    updatePlayback();
  })().catch((error: unknown) => console.error("[read-aloud] Could not play:", error));
}

/** The element finished a piece: play the next, wait for it, or end the read. */
function pieceEnded(): void {
  if (!stream) return;
  if (stream.pieces.length > pieceIndex + 1) return playPiece(pieceIndex + 1, 0);
  if (stream.done) return readEnded();
  waitingForPiece = true;
  // A read that already failed shows its error now that everything received has played.
  if (stream.error) stream.notify();
  updatePlayback();
}

/** The last piece ended: a played deck moves to its next slide; a message stays at its end. */
function readEnded(): void {
  if (deck && deck.index + 1 < deck.narration.slides.length) return goToPlayedSlide(deck.index + 1);
  updatePlayback();
  if (!deck && state) for (const listener of [...endListeners]) listener(state.messageId);
}

/** The whole read has played to its end. */
function finished(): boolean {
  return !!audio?.ended && !!stream?.done && pieceIndex === stream.pieces.length - 1;
}

/** Whether a read is preparing, playing or paused, rather than finished, failed or closed. */
function isReadAloudBusy(): boolean {
  return !!state && state.status !== "error" && !finished();
}

/** Ask for a read's audio, to be listened to from piece `startPiece` (the server paces later pieces to that). */
function openStream(input: ReadAloudInput, startPiece = 0): ReadAloudStream {
  return openReadAloudStream(
    {
      ...input,
      passage: input.part === READ_ALOUD_PASSAGE,
      voice: preferences.voice,
      openAIVoice: preferences.openAIVoice,
      startPiece,
    },
    currentRead!.signal,
  );
}

/** A played slide's audio, asked for once; a failed one is asked for again when it is needed. */
function slideAudio(index: number, startPiece = 0): ReadAloudStream {
  const played = deck!;
  const known = played.audio.get(index);
  if (known && !known.error) return known;
  const audio = openStream(slideInput(index), startPiece);
  played.audio.set(index, audio);
  return audio;
}

function slideInput(index: number): ReadAloudInput {
  const { narration } = deck!;
  const slide = narration.slides[index];
  return {
    sessionId: narration.sessionId,
    messageId: narration.messageId,
    historyIndex: narration.historyIndex,
    text: slide.narration,
    slide: { shown: slide.shown },
  };
}

function clampSlide(narration: NarratedDeck, index: number): number {
  return Math.max(0, Math.min(narration.slides.length - 1, index));
}

function releaseAudio(): void {
  if (audio) {
    audio.pause();
    audio.removeAttribute("src");
  }
  if (pieceUrl) URL.revokeObjectURL(pieceUrl);
  pieceUrl = null;
  unsubscribeStream?.();
  unsubscribeStream = null;
  stream = null;
  pieceIndex = 0;
  waitingForPiece = false;
  playback = IDLE_PLAYBACK;
}

function getAudioElement(): HTMLAudioElement {
  if (audio) return audio;
  const element = new Audio();
  for (const event of ["timeupdate", "durationchange", "play", "pause", "seeked"]) {
    element.addEventListener(event, () => {
      if (pieceUrl && element.src === pieceUrl) updatePlayback();
    });
  }
  // A piece ending moves on to the next (the unlocking silence ends too, unnoticed).
  element.addEventListener("ended", () => {
    if (pieceUrl && element.src === pieceUrl) pieceEnded();
  });
  audio = element;
  return element;
}

/** Seconds into the whole read: the pieces before this one, then the element's position. */
function positionSeconds(): number {
  if (!audio || !stream) return 0;
  const before = stream.pieces.slice(0, pieceIndex).reduce((total, piece) => total + piece.seconds, 0);
  return before + audio.currentTime;
}

function updatePlayback(): void {
  if (!audio || !stream) return;
  playback = {
    currentTime: positionSeconds(),
    // Grows as pieces arrive.
    duration: stream.seconds,
    paused: audio.paused && !waitingForPiece,
  };
  notify();
}

/** Lets the lock screen and Control Center show and control what is playing; a played deck skips by slide. */
function showOnLockScreen(): void {
  if (!("mediaSession" in navigator) || typeof MediaMetadata === "undefined") return;
  const session = navigator.mediaSession;
  session.metadata = deck
    ? new MediaMetadata({
        title: deck.narration.title,
        artist: `Slide ${deck.index + 1} of ${deck.narration.slides.length}`,
      })
    : new MediaMetadata({ title: "Takode reply", artist: "Read aloud" });
  session.setActionHandler("stop", stopReadAloud);
  session.setActionHandler("seekbackward", () => skipReadAloud(-1));
  session.setActionHandler("seekforward", () => skipReadAloud(1));
  try {
    session.setActionHandler("previoustrack", deck ? () => deck && goToPlayedSlide(deck.index - 1) : null);
    session.setActionHandler("nexttrack", deck ? () => deck && goToPlayedSlide(deck.index + 1) : null);
  } catch {
    // Browsers without track actions keep the 5-second skips.
  }
}

function currentVoice(): ReadAloudVoice {
  return currentReadAloudVoice(preferences, geminiAvailable);
}

function loadPreferences(): ReadAloudPreferences {
  const defaults: ReadAloudPreferences = { voice: null, openAIVoice: DEFAULT_OPENAI_READ_ALOUD_VOICE, playbackRate: 1 };
  try {
    const saved = (JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? "null") ?? {}) as Record<string, unknown>;
    // Saved before Gemini voices: its voice is the OpenAI one, and reads now default to Gemini.
    const legacy = !("openAIVoice" in saved);
    const voice = legacy ? null : saved.voice;
    const openAIVoice = legacy ? saved.voice : saved.openAIVoice;
    return {
      voice: isReadAloudVoice(voice) ? voice : null,
      openAIVoice: isOpenAIReadAloudVoice(openAIVoice) ? openAIVoice : defaults.openAIVoice,
      playbackRate: READ_ALOUD_PLAYBACK_RATES.find((rate) => rate === saved.playbackRate) ?? defaults.playbackRate,
    };
  } catch {
    // Missing or unreadable preferences fall back to the defaults.
    return defaults;
  }
}

function savePreferences(next: ReadAloudPreferences): void {
  preferences = next;
  setLocalStorageItem(PREFERENCES_KEY, JSON.stringify(next));
  notify();
}

function setState(next: ReadAloudState | null): void {
  state = next;
  notify();
}

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
