/**
 * The voices Read aloud offers, from two speech providers. Gemini's voices are the default when the
 * server has a Gemini API key (Jiayi preferred Gemini 3.8 Flash TTS's Leda to OpenAI's voices,
 * Dec 2026); without one, reads use OpenAI.
 */

/** Gemini 3.8 Flash TTS voices offered in the player, in menu order: Leda, then the ones tried for narration. */
export const GEMINI_READ_ALOUD_VOICES = ["leda", "aoede", "charon", "despina", "erinome", "gacrux"] as const;
/** OpenAI Realtime voices offered in the player, in menu order (Jiayi's picks). */
export const OPENAI_READ_ALOUD_VOICES = ["marin", "cedar", "coral", "ash"] as const;

export type GeminiReadAloudVoice = (typeof GEMINI_READ_ALOUD_VOICES)[number];
export type OpenAIReadAloudVoice = (typeof OPENAI_READ_ALOUD_VOICES)[number];
export type ReadAloudVoice = GeminiReadAloudVoice | OpenAIReadAloudVoice;

export const DEFAULT_GEMINI_READ_ALOUD_VOICE: GeminiReadAloudVoice = "leda";
export const DEFAULT_OPENAI_READ_ALOUD_VOICE: OpenAIReadAloudVoice = "marin";

export function isReadAloudVoice(value: unknown): value is ReadAloudVoice {
  return isGeminiReadAloudVoice(value) || isOpenAIReadAloudVoice(value);
}

export function isGeminiReadAloudVoice(value: unknown): value is GeminiReadAloudVoice {
  return (GEMINI_READ_ALOUD_VOICES as readonly unknown[]).includes(value);
}

export function isOpenAIReadAloudVoice(value: unknown): value is OpenAIReadAloudVoice {
  return (OPENAI_READ_ALOUD_VOICES as readonly unknown[]).includes(value);
}

/**
 * The voice a read uses. `choice` is the voice picked in the player, or null for the default:
 * Gemini's Leda. A Gemini voice needs the server's Gemini key; without it the read uses
 * `openAIVoice`, the listener's OpenAI voice.
 */
export function resolveReadAloudVoice(
  choice: ReadAloudVoice | null,
  openAIVoice: OpenAIReadAloudVoice,
  geminiAvailable: boolean,
): ReadAloudVoice {
  const wanted = choice ?? DEFAULT_GEMINI_READ_ALOUD_VOICE;
  return isGeminiReadAloudVoice(wanted) && !geminiAvailable ? openAIVoice : wanted;
}
