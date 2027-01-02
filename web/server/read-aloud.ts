import type { BrowserIncomingMessage } from "./session-types.js";
import { buildTranscriptionContext } from "./transcription-prompts.js";
import { findStableStarTarget } from "./starred-messages.js";
import { MAIN_THREAD_KEY, buildProjectedThreadEntries } from "../shared/thread-window.js";
import {
  SpeechJob,
  characterSpeechWeight,
  concatBytes,
  type SpeechLatency,
  type SpeechSegment,
} from "./read-aloud-speech.js";
import { GEMINI_TTS_VOICES, isGeminiSpeechModel, synthesizeGeminiSpeech } from "./read-aloud-gemini.js";
import { isGeminiReadAloudVoice, type ReadAloudVoice } from "../shared/read-aloud-voices.js";

/** The voices OpenAI's speech endpoint offers. */
export const READ_ALOUD_VOICES = [
  "marin",
  "cedar",
  "alloy",
  "ash",
  "ballad",
  "coral",
  "echo",
  "fable",
  "nova",
  "onyx",
  "sage",
  "shimmer",
  "verse",
] as const;
/** Voices the Realtime models accept; Nova, Onyx and Fable are speech-endpoint only. */
export const READ_ALOUD_REALTIME_VOICES = [
  "marin",
  "cedar",
  "alloy",
  "ash",
  "ballad",
  "coral",
  "echo",
  "sage",
  "shimmer",
  "verse",
] as const;

/** Gemini's speech model for Read aloud: the one Jiayi chose for narration (Dec 2026). */
const GEMINI_TTS_MODEL = "gemini-3.8-flash-tts";

/** Speech models the debug panel can compare, with the voices each accepts. */
export const READ_ALOUD_SPEECH_MODELS: ReadonlyArray<{ model: string; voices: readonly string[] }> = [
  { model: GEMINI_TTS_MODEL, voices: GEMINI_TTS_VOICES },
  // Google's cheaper, faster sibling, meant for read-aloud features.
  { model: "gemini-3.8-flash-lite-tts", voices: GEMINI_TTS_VOICES },
  { model: "gpt-realtime-2.1-mini", voices: READ_ALOUD_REALTIME_VOICES },
  { model: "gpt-4o-mini-tts", voices: READ_ALOUD_VOICES },
];

/** The model's whole answer when the message already reads well aloud. */
const UNCHANGED_MARKER = "UNCHANGED";
/**
 * Speech requests take at most 4,096 characters, and the time grows with piece size
 * (gpt-realtime-2.1-mini, October 2026: about 3.5 s for 350 characters, 4.7 s for 600,
 * 7.4 s for 1,000, 25 s for 4,000). Pieces of about 600 characters keep requests few
 * while each is still made well within the time the piece before it plays (Jiayi's choice).
 */
const TTS_CHUNK_TARGET_CHARS = 600;
/**
 * The first pieces are shorter, ending at a sentence. Playback starts when the first one's audio
 * is ready: about 200 characters starts audio about 1.5 s sooner than 600 (October 31, 2026:
 * 1.8-2.2 s instead of 3.4-3.7 s to the first audio on real replies). The second must be ready
 * when the first ends, about 6 s later at double speed, which Gemini misses with 600 characters
 * (December 21, 2026: ready 9 s after the first, a 1.8 s gap) but not with 400.
 */
const TTS_LEAD_CHUNK_TARGET_CHARS = [200, 400];
const TTS_CHUNK_MAX_CHARS = 4096;
/**
 * Seconds of silence between two pieces, by where the text was cut: what Gemini's Leda leaves inside
 * a piece at the same place (December 22, 2026, median of 25 minutes: 1.0 s between paragraphs, 0.6 s
 * between sentences; a listener model found a full second a touch long at a joint). A piece itself
 * ends within 0.03 s of its last word, so the next one used to start on top of it.
 */
const PIECE_PAUSE_SECONDS = { paragraph: 0.9, line: 0.75, sentence: 0.6, clause: 0.25, word: 0 };
/**
 * How long a Realtime speech request usually takes (gpt-realtime-2.1-mini, October 2026: 3.5 s for
 * 350 characters, 4.7 s for 600, 7.4 s for 1,000, 25 s for 4,000), also used for gpt-4o-mini-tts.
 */
const OPENAI_SPEECH_LATENCY: SpeechLatency = { baseMs: 1_400, msPerChar: 6 };
/**
 * Gemini speaks steadily, about 1.6 s plus a fifth of the audio's length (December 2026: 4 s for
 * a 200-character piece, 9-10 s for 600, all six of six parallel requests within half a second
 * of each other).
 */
const GEMINI_SPEECH_LATENCY: SpeechLatency = { baseMs: 1_600, msPerChar: 13 };
const OPENAI_TIMEOUT_MS = 60_000;
/** Rewrites kept so reading a message again, such as in another voice, skips the rewrite. */
const REWRITE_CACHE_LIMIT = 50;
const rewriteCache = new Map<string, string>();

const REWRITE_SYSTEM_PROMPT = `You prepare a message from Takode, an app where AI coding agents work in sessions, to be read aloud by a text-to-speech voice. The listener may not be looking at the screen, for example while driving, but can open the message later.

First decide whether the message needs rewriting to be easy to follow when heard.
- If it already reads naturally aloud (plain conversational prose with no Markdown, links, code, tables, file paths, IDs, Chinese names in pinyin or symbols that sound wrong when spoken), output exactly ${UNCHANGED_MARKER} and nothing else.
- Otherwise rewrite it:
  - Keep every key point, decision, question and caveat, with the original meaning and tone. Stay close to the original wording. Do not summarize content away, add information, or answer questions the message asks.
  - Keep the agent's voice: first person, speaking to the listener as "you".
  - Remove Markdown and symbols. Turn lists and tables into short spoken sentences.
  - Leave out code, commands, raw URLs and link targets, commit hashes, file paths, line numbers and other opaque IDs. When one matters, say what it is in words instead, such as "the settings file".
  - Write abbreviations, units and symbols the way a person would say them.
  - Write Chinese names in Chinese characters, as explained below.
  - Prefer short sentences, with a blank line between topics.
- Write in the language of the message.

Chinese names. The voice reads a Chinese name written in pinyin with English spelling rules, so Xiaoming comes out as "Zigh-oh-ming" and Ceyuan as "See-you-an", but it says Chinese characters the Mandarin way, even inside English text. So write every Chinese name in pinyin, given names and surnames alike, in Chinese characters that match its pinyin, in English and Chinese text and at every mention: Xiaoming as 晓明, Ceyuan's as 策远's, Zhiwei Tang as 唐志伟 (surname first), Kevin Xu as Kevin 徐. Use the person's own characters when the message or conversation shows them; otherwise choose common name characters with exactly those syllables. In Chinese text put no spaces around them. A message with such a name always needs rewriting. Names that are not Chinese stay as written.

Drafts. A <draft> section holds a message the agent drafted for the listener to send elsewhere, such as a Slack post with its replies; its Title and Goes to lines, when present, name it and where it goes. A message with a draft always needs rewriting. The listener wants to hear the draft itself, so read its text in full and close to word for word, only turning Markdown, links and symbols into speech as above. Introduce it in a few words, such as "Here's the draft for the T7 thread:", say where each reply starts, and mention attached files without their paths.

Questions. A <question> section is a question the agent is waiting for the listener to answer, shown in the app as a card with its suggested answers; its Title line sums it up. A message with a question always needs rewriting. Read every question in full, after a short lead-in such as "Now the question for you:", and say each one's suggested answers as choices, such as "The options are: launch all and tag them, add the lemma APIs first, or hold them back." Leave out the title when a question already says the same. Say that the listener can answer in the app, but do not answer the question yourself.

Folded sections. A <details> section shows in the app as a line with its <summary> title that the listener can unfold to see the rest; the author folded it as optional detail. A message with one always needs rewriting. Say each folded section's title in a few words and that its details are folded in the message, without reading them.

Takode links. Agents write these as Markdown links with fixed kinds of targets, and in the app each one is something the listener can tap:
- [q-42](quest:q-42): quest 42, a tracked piece of work. The message usually says what it is about.
- [q-42 feedback #3](quest:q-42:feedback:3): note 3 on quest 42, such as an agent's report on its work.
- [q-42 round 3](quest:q-42:round:3): round 3 of quest 42, one stretch of work on a quest that was reopened for its next step.
- [#5](session:5): session 5, one agent's conversation. [#5 msg 42](session:5:42): one message in it.
- [summary](session:5:notification:3): a question an agent is waiting for the listener to answer; the label sums it up.
- [title](todo:td-12): one of the listener's personal to-dos.
- [title](quest:q-42:delivery:<id>:commit:<sha>): a commit chip, a delivered code change, shown as its commit title with lines added and removed. A title such as "fix(voice): record the mic directly" is a type, an area and a summary; say it as plain words, such as "a voice fix that records the mic directly".
- [app.ts:42](file:src/app.ts:42): a file that opens when tapped. Say its name the way a person would, such as "the app file" for app.ts, without the path, extension or line.
- Ordinary web links: say what they point to, such as "a GitHub pull request".
Keep what each link means, and make sure the listener knows what they can open, but say it in whatever way sounds natural, not with a fixed phrase per link. A single link worth noticing can get its own short note, such as "The steps are in a notification you can open from this message." or "The change is attached as a commit you can open: a voice fix that records the mic directly, about 150 lines added and 9 removed." When a message has several links, do not flag each one; name things naturally as you go, then say once where it fits that they are linked, for example "The notes, files and questions mentioned here are all linked in the message." Group links of the same kind ("three related quests"). Round only large numbers, such as line counts in the hundreds. Say quest and session numbers when the message names them; leave out every other ID.

<LINK_DETAILS>, when present, gives facts the app shows about the message's links but the text does not, such as each commit's size.

<CONVERSATION_CONTEXT> holds earlier messages only to help you understand what the message refers to. Never read it aloud, quote it, or reply to it.

<ON_SCREEN>, when present, means the message is what a presenter says over one slide of a presentation, and holds what that slide shows while the listener hears it. Use it only to understand what the message points at; never read it aloud.

Before you answer, check every person's name in your text: no Chinese name may be left in pinyin.

Output only the text to speak, or ${UNCHANGED_MARKER}.`;

export interface ReadAloudSettings {
  /** Text model that decides whether the message needs rewriting for listening, and rewrites it. */
  rewriteModel: string;
  /** System prompt of the rewrite; null skips the rewrite and reads the message as written. */
  rewriteSystemPrompt: string | null;
  /**
   * Speech model: a Gemini TTS model (gemini-*, with the Gemini key), a Realtime model used as a
   * plain reader (gpt-realtime-*), or the speech endpoint's gpt-4o-mini-tts, which OpenAI plans
   * to retire on January 6, 2027.
   */
  ttsModel: string;
  voice: string;
  /** Speaking instructions sent with every speech request (Gemini: the turn's delivery style). */
  voiceStyle: string;
}

/** What Message options > Read aloud uses with an OpenAI voice. */
export const OPENAI_READ_ALOUD_SETTINGS: ReadAloudSettings = {
  rewriteModel: "gpt-5.5",
  rewriteSystemPrompt: REWRITE_SYSTEM_PROMPT,
  // Faster and far steadier than gpt-4o-mini-tts in October 2026, and its named replacement.
  ttsModel: "gpt-realtime-2.1-mini",
  voice: "marin",
  voiceStyle: "Speak in a natural, warm, conversational tone at a comfortable, unhurried pace.",
};

/**
 * What Message options > Read aloud uses with a Gemini voice. Google advises short styles: Gemini
 * reads the text strictly as written, and long style blocks make the voice drift.
 */
export const GEMINI_READ_ALOUD_SETTINGS: ReadAloudSettings = {
  ...OPENAI_READ_ALOUD_SETTINGS,
  ttsModel: GEMINI_TTS_MODEL,
  voice: "leda",
  voiceStyle: "Natural, warm and conversational, at a comfortable, unhurried pace.",
};

/** The settings for a read in `voice`. */
export function readAloudSettingsFor(voice: ReadAloudVoice): ReadAloudSettings {
  return { ...(isGeminiReadAloudVoice(voice) ? GEMINI_READ_ALOUD_SETTINGS : OPENAI_READ_ALOUD_SETTINGS), voice };
}

/** What one read aloud speaks, and what the rewrite may use to understand it. */
export interface ReadAloudInput {
  /** The message or report as shown (Markdown). */
  messageText: string;
  /** Earlier conversation, for the rewrite only. */
  conversationContext: string;
  /** Facts the app shows about the message's links but its text lacks, such as commit sizes. */
  linkDetails?: string;
  /** For a slide's narration (its speaker notes): what the slide shows meanwhile, for the rewrite only. */
  onScreen?: string;
  /** `messageText` is only a passage the listener selected in the message. */
  passage?: boolean;
}

export interface ReadAloudOpenAIConfig {
  apiKey: string;
  /** OpenAI-compatible API base, such as https://api.openai.com/v1. */
  baseUrl: string;
  /** Gemini API key, needed when the speech model is a Gemini one. */
  geminiApiKey?: string;
  /** Lets the caller cancel the upstream calls, for example when the browser gives up. */
  signal?: AbortSignal;
}

/** Everything one read sent and got back, kept for the Read Aloud debug panel. */
export interface ReadAloudTrace {
  settings: ReadAloudSettings;
  /** The exact user message of the rewrite request; null when the rewrite was skipped. */
  rewriteUserPrompt: string | null;
  /** The rewrite model's answer as returned, including the UNCHANGED marker. */
  rewriteOutput: string | null;
  /** True when an identical earlier rewrite was reused instead of asking the model again. */
  rewriteCached: boolean;
  /** The text the voice read. Empty when the read failed before speech. */
  spokenText: string;
  speechParts: number;
  /** Time from the start until the rewrite was complete (0 when skipped or cached). */
  rewriteMs: number;
  /**
   * Time after the rewrite until the audio was ready; speech starts while the rewrite is still
   * streaming. While someone listens, later pieces are made only as playback needs them, so this
   * spans about half the audio's length.
   */
  speechMs: number;
  /** Speech requests sent, including duplicates sent to dodge slow ones. Missing on older records. */
  speechRequests?: number;
  /** CPU time spent encoding the MP3, part of the time above. Missing on older records. */
  encodeMs?: number;
  /** From the start until the first piece's audio was ready to play. Missing on older records. */
  firstPieceMs?: number;
}

export interface ReadAloudRun {
  trace: ReadAloudTrace;
  /** MP3 audio of the whole message (48 kbps mono, the pieces one after another), or null when the read failed. */
  audio: Uint8Array<ArrayBuffer> | null;
  error: string | null;
}

/**
 * Turn an assistant message into speech: an optional rewrite for listening, using
 * earlier conversation as context, then text-to-speech that reads the result word
 * for word. Provider failures come back as `error` with the trace so far.
 * With `playback`, someone listens while it is made: `onSegment` gets each piece's audio in order
 * as soon as it is ready, so playback can start long before the whole message is spoken, and the
 * pieces after `fromPiece` (where listening starts) are requested only as playback needs them.
 * Without it every piece is requested at once.
 */
export async function runReadAloud(
  input: ReadAloudInput,
  config: ReadAloudOpenAIConfig,
  settings: ReadAloudSettings,
  playback?: { fromPiece: number; onSegment: (segment: SpeechSegment) => void },
): Promise<ReadAloudRun> {
  const trace: ReadAloudTrace = {
    settings,
    rewriteUserPrompt: null,
    rewriteOutput: null,
    rewriteCached: false,
    spokenText: "",
    speechParts: 0,
    rewriteMs: 0,
    speechMs: 0,
  };
  const realtime = isRealtimeSpeechModel(settings.ttsModel);
  const gemini = isGeminiSpeechModel(settings.ttsModel);
  const speech = new SpeechJob(
    (text, signal) => {
      if (gemini) return synthesizeWithGemini(text, settings, config, signal);
      return realtime
        ? synthesizeRealtimeSpeech(text, settings, { ...config, signal })
        : synthesizeSpeech(text, settings, { ...config, signal });
    },
    {
      signal: config.signal,
      latency: gemini ? GEMINI_SPEECH_LATENCY : OPENAI_SPEECH_LATENCY,
      // Only gpt-4o-mini-tts streams slowly often enough to be worth an up-front duplicate.
      initialRequests: realtime || gemini ? 1 : 2,
      ...(playback ? { playback: { fromPiece: playback.fromPiece } } : {}),
      onSegment: (segment) => {
        trace.firstPieceMs ??= Date.now() - startedAt;
        playback?.onSegment(segment);
      },
    },
  );
  const startedAt = Date.now();
  try {
    trace.spokenText = await produceSpokenText(input, settings, config, trace, (piece) =>
      speech.add(piece.text, piece.pauseAfter),
    );
    trace.rewriteMs = trace.rewriteOutput === null || trace.rewriteCached ? 0 : Date.now() - startedAt;
    const speechStartedAt = Date.now();
    const audio = await speech.finish();
    trace.speechMs = Date.now() - speechStartedAt;
    trace.speechParts = speech.pieces;
    trace.speechRequests = speech.requests;
    trace.encodeMs = Math.round(speech.encodeMs);
    console.log(
      `[read-aloud] ${input.messageText.length} chars -> ${trace.spokenText.length} spoken, first audio ${trace.firstPieceMs}ms, rewrite ${trace.rewriteMs}ms, then speech ${trace.speechMs}ms (${speech.pieces} parts, ${speech.requests} requests, encoding ${trace.encodeMs}ms)`,
    );
    return { trace, audio, error: null };
  } catch (error) {
    speech.cancel();
    return { trace, audio: null, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The text to speak, handed to `onPiece` in speech-sized pieces as soon as each is
 * known: while a fresh rewrite is still streaming, or all at once for a cached
 * rewrite or the message as written. Fills in the rewrite part of `trace`.
 */
async function produceSpokenText(
  input: ReadAloudInput,
  settings: ReadAloudSettings,
  config: ReadAloudOpenAIConfig,
  trace: ReadAloudTrace,
  onPiece: (piece: SpeechText) => void,
): Promise<string> {
  const speakAll = (text: string) => {
    for (const piece of cutTextForSpeech(text, TTS_CHUNK_TARGET_CHARS, TTS_LEAD_CHUNK_TARGET_CHARS)) onPiece(piece);
    return text;
  };
  if (settings.rewriteSystemPrompt === null) return speakAll(input.messageText);

  trace.rewriteUserPrompt = buildRewriteUserPrompt(input);
  const cacheKey = JSON.stringify([settings.rewriteModel, settings.rewriteSystemPrompt, trace.rewriteUserPrompt]);
  const cached = rewriteCache.get(cacheKey);
  if (cached !== undefined) {
    trace.rewriteCached = true;
    trace.rewriteOutput = cached;
    rememberRewrite(cacheKey, cached);
    return speakAll(cached === UNCHANGED_MARKER ? input.messageText : cached);
  }

  // The marker is far shorter than a piece, so no piece is sent before the answer turns out to be it.
  const pieces = new SpeechPieceStream(onPiece);
  const output = await streamRewrite(trace.rewriteUserPrompt, settings, config, (delta) => pieces.push(delta));
  trace.rewriteOutput = output;
  rememberRewrite(cacheKey, output);
  if (output === UNCHANGED_MARKER) return speakAll(input.messageText);
  pieces.end();
  return output;
}

/** True when the rewrite model judged the message fine to read as written. */
export function readAloudKeptOriginal(trace: ReadAloudTrace): boolean {
  return trace.rewriteOutput === null || trace.rewriteOutput === UNCHANGED_MARKER;
}

/**
 * The conversation leading up to a message or published report, as context for its
 * rewrite. For leader thread messages only that thread counts. Falls back to the
 * latest conversation when the message is not in the history.
 */
export function buildReadAloudContext(
  history: ReadonlyArray<BrowserIncomingMessage>,
  messageId: string,
  historyIndex?: number,
): string {
  const target = locateMessage(history, messageId, historyIndex);
  if (!target) return buildTranscriptionContext([...history]);
  const earlier = history.slice(0, target.historyIndex);
  const threadHistory = buildProjectedThreadEntries(earlier, target.threadKey).map((entry) => entry.message);
  return buildTranscriptionContext(threadHistory);
}

function locateMessage(
  history: ReadonlyArray<BrowserIncomingMessage>,
  messageId: string,
  historyIndex?: number,
): { historyIndex: number; threadKey: string } | null {
  const target = findStableStarTarget(history, messageId, historyIndex);
  if (target) return { historyIndex: target.historyIndex, threadKey: target.sourceThreadKey };
  // Published reports are not message-menu targets, so the star locator skips them.
  const reportIndex = history.findIndex((entry) => entry.type === "markdown_report" && entry.id === messageId);
  if (reportIndex < 0) return null;
  const report = history[reportIndex] as Extract<BrowserIncomingMessage, { type: "markdown_report" }>;
  return { historyIndex: reportIndex, threadKey: report.threadKey || MAIN_THREAD_KEY };
}

/** One piece of the text to speak, and the seconds of silence that belong between it and the next. */
interface SpeechText {
  text: string;
  pauseAfter: number;
}

/**
 * Split text into speech pieces of at most `size` characters (the first ones `leadSizes`), each Chinese, Japanese or Korean
 * one counting three (never above the 4,096-character request limit). Each piece is cut at the best break before the
 * limit: a blank line, else a line break, else a sentence end (English or Chinese),
 * else a clause end, else a space, else a plain cut. A break is only used if it keeps the piece at least
 * half full; failing all that, the best break anywhere wins.
 */
export function splitTextForSpeech(
  text: string,
  size = TTS_CHUNK_TARGET_CHARS,
  leadSizes: readonly number[] = [],
): string[] {
  return cutTextForSpeech(text, size, leadSizes).map((piece) => piece.text);
}

/** The pieces of splitTextForSpeech, each with the pause that follows it. */
function cutTextForSpeech(text: string, size: number, leadSizes: readonly number[]): SpeechText[] {
  const pieces: SpeechText[] = [];
  let rest = normalizeSpeechText(text);
  const target = () => leadSizes[pieces.length] ?? size;
  while (rest.length > speechLimit(rest, target())) {
    const cut = findSpeechCut(rest, speechLimit(rest, target()));
    pieces.push({ text: rest.slice(0, cut).trim(), pauseAfter: pauseAtCut(rest, cut) });
    rest = rest.slice(cut).trim();
  }
  if (rest) pieces.push({ text: rest, pauseAfter: 0 });
  return pieces.filter((piece) => piece.text);
}

/** The pause a listener expects where `text` is cut at `cut`. */
function pauseAtCut(text: string, cut: number): number {
  const before = text.slice(0, cut).trimEnd();
  const space = text.slice(before.length).match(/^\s*/)![0];
  if (space.includes("\n\n")) return PIECE_PAUSE_SECONDS.paragraph;
  if (space.includes("\n")) return PIECE_PAUSE_SECONDS.line;
  if (/[.!?。！？…]["'”’」』)）]*$/.test(before)) return PIECE_PAUSE_SECONDS.sentence;
  if (/[,;:，；：、]$/.test(before)) return PIECE_PAUSE_SECONDS.clause;
  return PIECE_PAUSE_SECONDS.word;
}

/**
 * Speech breaks, best first: blank line, line break, sentence end, clause end (a comma, semicolon
 * or colon), space. Chinese has no spaces, so without its commas a long sentence was cut anywhere,
 * or a short opening sentence made a first piece of a few seconds that ended before the next was ready.
 */
const SPEECH_BREAKS = [/\n\n/g, /\n/g, /[.!?](?=\s)|[。！？]/g, /[,;:](?=\s)|[，；：、]/g, / /g];

/** Where to end the first piece of `text`, which is longer than `limit` characters. */
function findSpeechCut(text: string, limit: number): number {
  const window = text.slice(0, limit + 1);
  for (const minimum of [limit / 2, 1]) {
    for (const pattern of SPEECH_BREAKS) {
      let best = 0;
      for (const match of window.matchAll(pattern)) {
        const end = match.index + match[0].length;
        if (end <= limit && end >= minimum) best = end;
      }
      if (best > 0) return best;
    }
  }
  return limit;
}

/**
 * How many characters from the start of `text` fit a piece of `size` in speech weight (a Chinese,
 * Japanese or Korean character counts three: the wait for speech follows how long it lasts, and
 * counted plainly a Chinese first piece lasted 40 s and took Gemini 10 s instead of about 4);
 * never more than a request takes.
 */
function speechLimit(text: string, size: number): number {
  let weight = 0;
  let index = 0;
  while (index < text.length && index < TTS_CHUNK_MAX_CHARS) {
    weight += characterSpeechWeight(text[index]!);
    if (weight > size) break;
    index++;
  }
  // At least one character, so a piece always moves the text on.
  return Math.max(index, 1);
}

/** Trims lines, drops empty runs, and keeps single and blank-line breaks. */
function normalizeSpeechText(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((paragraph) =>
      paragraph
        .split("\n")
        .map((line) => line.replace(/[ \t]+/g, " ").trim())
        .filter(Boolean)
        .join("\n"),
    )
    .filter(Boolean)
    .join("\n\n");
}

function rememberRewrite(key: string, output: string): void {
  rewriteCache.delete(key);
  rewriteCache.set(key, output);
  if (rewriteCache.size > REWRITE_CACHE_LIMIT) rewriteCache.delete(rewriteCache.keys().next().value!);
}

/**
 * Sent with a selected passage, whose cut-off start or end must stay as it is. It goes with the
 * message, not in the system prompt, so whole messages keep the prompt their saved audio was made with.
 */
const PASSAGE_NOTE = [
  "The listener selected this passage in a longer message and wants to hear exactly it.",
  "It may begin or end in the middle of a sentence, a list or a table. Start with its first words and stop after its last ones: don't complete it, introduce it, or add anything from the rest of the message or the conversation.",
  "Everything in it was chosen, so leave nothing out without a word: for code or a table too long to follow by ear, say in a few words what it is. An empty first cell only means the selection starts after it: don't mention it.",
].join(" ");

function buildRewriteUserPrompt(input: ReadAloudInput): string {
  return [
    input.conversationContext ? `<CONVERSATION_CONTEXT>\n${input.conversationContext}\n</CONVERSATION_CONTEXT>` : "",
    input.linkDetails ? `<LINK_DETAILS>\n${input.linkDetails}\n</LINK_DETAILS>` : "",
    input.onScreen ? `<ON_SCREEN>\n${input.onScreen}\n</ON_SCREEN>` : "",
    input.passage ? `<SELECTED_PASSAGE>\n${PASSAGE_NOTE}\n</SELECTED_PASSAGE>` : "",
    `<MESSAGE>\n${input.messageText}\n</MESSAGE>`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Streams the rewrite, passing each text delta to `onDelta`, and returns the whole
 * answer: the text to speak, or the UNCHANGED marker.
 */
async function streamRewrite(
  userPrompt: string,
  settings: ReadAloudSettings,
  config: ReadAloudOpenAIConfig,
  onDelta: (delta: string) => void,
): Promise<string> {
  const res = await openAIRequest("/chat/completions", config, {
    model: settings.rewriteModel,
    messages: [
      { role: "system", content: settings.rewriteSystemPrompt },
      { role: "user", content: userPrompt },
    ],
    reasoning_effort: "none",
    stream: true,
  });
  let text = "";
  let finishReason: string | null = null;
  for await (const event of readServerSentEvents(res)) {
    if (event === "[DONE]") break;
    const chunk = JSON.parse(event) as {
      choices?: Array<{ delta?: { content?: string }; finish_reason?: string | null }>;
    };
    const choice = chunk.choices?.[0];
    const delta = choice?.delta?.content;
    if (delta) {
      text += delta;
      onDelta(delta);
    }
    if (choice?.finish_reason) finishReason = choice.finish_reason;
  }
  if (!text.trim()) throw new Error("The rewrite model returned no text");
  if (finishReason !== "stop") throw new Error("The rewrite model stopped before finishing");
  return text.trim();
}

/** The `data:` payloads of a server-sent event stream. */
async function* readServerSentEvents(res: Response): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const bytes of res.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(bytes, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line.startsWith("data:")) yield line.slice(5).trim();
      newline = buffer.indexOf("\n");
    }
  }
}

/**
 * Cuts streamed text into speech pieces as it arrives: once more than a piece has
 * arrived, the first piece is cut by the same rule splitTextForSpeech uses.
 */
class SpeechPieceStream {
  private pending = "";
  private sent = 0;

  constructor(
    private readonly onPiece: (piece: SpeechText) => void,
    private readonly size = TTS_CHUNK_TARGET_CHARS,
    private readonly leadSizes: readonly number[] = TTS_LEAD_CHUNK_TARGET_CHARS,
  ) {}

  private get target(): number {
    return this.leadSizes[this.sent] ?? this.size;
  }

  push(delta: string): void {
    this.pending += delta;
    // Wait for the text after the cut too, so a break at the very end is known to be one.
    while (this.pending.length > speechLimit(this.pending, this.target) + 1) {
      const normalized = normalizeSpeechText(this.pending);
      const limit = speechLimit(normalized, this.target);
      if (normalized.length <= limit) return;
      const cut = findSpeechCut(normalized, limit);
      const text = normalized.slice(0, cut).trim();
      if (text) {
        this.sent++;
        this.onPiece({ text, pauseAfter: pauseAtCut(normalized, cut) });
      }
      // Normalizing trims the end; keep it, or the next delta could join the last word.
      this.pending = normalized.slice(cut) + (this.pending.match(/\s*$/)?.[0] ?? "");
    }
  }

  end(): void {
    for (const piece of cutTextForSpeech(this.pending, this.size, this.leadSizes.slice(this.sent))) this.onPiece(piece);
    this.pending = "";
  }
}

/** The Realtime models speak through a WebSocket instead of the speech endpoint. */
export function isRealtimeSpeechModel(model: string): boolean {
  return model.startsWith("gpt-realtime");
}

/**
 * The plain reader. It once opened a piece with "Here's your text read aloud just as written."
 * (1 piece in 48, October 31, 2026), so the instructions say where to start and stop.
 */
const REALTIME_READER_INSTRUCTIONS =
  "You are a text-to-speech voice. Read the user's text aloud exactly as written, word for word, from start to end. Your first words are the text's first words and your last words are its last words: never say anything before or after it, such as an introduction or a remark that you are reading. Do not answer, comment on, summarize, skip or add anything.";

/**
 * Speech from a Realtime model used as a plain reader: one response to the text as a
 * user message, audio only, collected as 24 kHz 16-bit PCM.
 */
function synthesizeRealtimeSpeech(
  text: string,
  settings: ReadAloudSettings,
  config: ReadAloudOpenAIConfig,
): Promise<Uint8Array> {
  const url = `${config.baseUrl.replace(/\/+$/, "").replace(/^http/, "ws")}/realtime?model=${encodeURIComponent(settings.ttsModel)}`;
  return new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    // Bun's WebSocket takes request headers, which the browser one cannot.
    const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${config.apiKey}` } } as unknown as string[]);
    const fail = (error: Error) => {
      cleanup();
      ws.close();
      reject(error);
    };
    const onAbort = () => fail(new Error("Read aloud was cancelled"));
    const timer = setTimeout(() => fail(new Error("Realtime speech timed out")), OPENAI_TIMEOUT_MS);
    const cleanup = () => {
      clearTimeout(timer);
      config.signal?.removeEventListener("abort", onAbort);
    };
    if (config.signal?.aborted) return onAbort();
    config.signal?.addEventListener("abort", onAbort, { once: true });
    ws.onopen = () => {
      const instructions = [REALTIME_READER_INSTRUCTIONS, settings.voiceStyle.trim()].filter(Boolean).join(" ");
      const audio = { output: { voice: settings.voice, format: { type: "audio/pcm", rate: 24_000 } } };
      ws.send(
        JSON.stringify({
          type: "session.update",
          session: { type: "realtime", output_modalities: ["audio"], instructions, audio },
        }),
      );
      ws.send(
        JSON.stringify({
          type: "conversation.item.create",
          item: { type: "message", role: "user", content: [{ type: "input_text", text }] },
        }),
      );
      ws.send(JSON.stringify({ type: "response.create" }));
    };
    ws.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as {
        type: string;
        delta?: string;
        error?: { message?: string };
        response?: { status?: string };
      };
      if (message.type === "response.output_audio.delta" && message.delta) {
        chunks.push(Buffer.from(message.delta, "base64"));
      } else if (message.type === "error") {
        fail(new Error(`OpenAI realtime speech failed: ${message.error?.message ?? "unknown error"}`));
      } else if (message.type === "response.done") {
        cleanup();
        ws.close();
        if (message.response?.status !== "completed") {
          reject(new Error(`OpenAI realtime speech ended as ${message.response?.status ?? "unknown"}`));
          return;
        }
        resolve(concatBytes(chunks));
      }
    };
    ws.onerror = () => fail(new Error("OpenAI realtime speech connection failed"));
  });
}

function synthesizeWithGemini(
  text: string,
  settings: ReadAloudSettings,
  config: ReadAloudOpenAIConfig,
  signal: AbortSignal,
): Promise<Uint8Array> {
  if (!config.geminiApiKey)
    return Promise.reject(new Error("Add a Gemini API key in Settings > API Keys for this voice"));
  return synthesizeGeminiSpeech(text, {
    model: settings.ttsModel,
    voice: settings.voice,
    style: settings.voiceStyle,
    apiKey: config.geminiApiKey,
    signal,
  });
}

async function synthesizeSpeech(
  text: string,
  settings: ReadAloudSettings,
  config: ReadAloudOpenAIConfig,
): Promise<Uint8Array> {
  const res = await openAIRequest("/audio/speech", config, {
    model: settings.ttsModel,
    voice: settings.voice,
    input: text,
    ...(settings.voiceStyle.trim() ? { instructions: settings.voiceStyle } : {}),
    response_format: "pcm",
  });
  return new Uint8Array(await res.arrayBuffer());
}

async function openAIRequest(path: string, config: ReadAloudOpenAIConfig, body: object): Promise<Response> {
  const timeout = AbortSignal.timeout(OPENAI_TIMEOUT_MS);
  const res = await fetch(`${config.baseUrl.replace(/\/+$/, "")}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
    body: JSON.stringify(body),
    signal: config.signal ? AbortSignal.any([config.signal, timeout]) : timeout,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`OpenAI ${path} failed with ${res.status}: ${detail.slice(0, 300) || res.statusText}`);
  }
  return res;
}
