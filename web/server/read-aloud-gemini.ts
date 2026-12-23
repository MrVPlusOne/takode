/**
 * Speech from Gemini TTS (gemini-3.8-flash-tts), the default Read aloud voice when the server has a
 * Gemini API key. One unary Interactions request per piece, asking for headerless 24 kHz 16-bit
 * mono PCM, the same audio the OpenAI voices give, so the MP3 encoding is shared.
 */

import { GEMINI_READ_ALOUD_VOICES } from "../shared/read-aloud-voices.js";
import { characterSpeechWeight, speechWeight } from "./read-aloud-speech.js";
import { getSettings } from "./settings-manager.js";

const GEMINI_INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const GEMINI_TIMEOUT_MS = 60_000;
/**
 * Without a language, Gemini picks an accent anew for every request, so one Chinese reading moved
 * between mainland and Taiwanese Mandarin from piece to piece (December 22, 2026: a listener model
 * heard a change of person or mood at 11 of 24 joints, and at none with the language set). English stayed
 * steady by itself, and gets a slight Chinese accent from this setting, so it is sent only with
 * Chinese pieces: those at least this much Chinese, which leaves out English with Chinese names.
 */
const CHINESE_LANGUAGE = "cmn-CN";
const CHINESE_PIECE_SHARE = 0.2;

/** Gemini TTS models (gemini-*), which speak through the Interactions API with the Gemini key. */
export function isGeminiSpeechModel(model: string): boolean {
  return model.startsWith("gemini-");
}

/** Every prebuilt Gemini 3.8 TTS voice, for comparing in Read Aloud Debug. */
export const GEMINI_TTS_VOICES = [
  ...GEMINI_READ_ALOUD_VOICES,
  "zephyr",
  "puck",
  "kore",
  "fenrir",
  "orus",
  "callirrhoe",
  "autonoe",
  "enceladus",
  "iapetus",
  "umbriel",
  "algieba",
  "algenib",
  "rasalgethi",
  "laomedeia",
  "achernar",
  "alnilam",
  "schedar",
  "pulcherrima",
  "achird",
  "zubenelgenubi",
  "vindemiatrix",
  "sadachbia",
  "sadaltager",
  "sulafat",
] as const;

/** The Gemini API key from Settings > API Keys, else GEMINI_API_KEY; null when neither is set. */
export function resolveGeminiKey(): string | null {
  return getSettings().transcriptionConfig.geminiApiKey || process.env.GEMINI_API_KEY || null;
}

/**
 * Speak `text` as written. `style` is the turn-level delivery (Gemini reads `text` strictly as the
 * transcript and takes acting directions separately); an empty style sends none.
 */
export async function synthesizeGeminiSpeech(
  text: string,
  options: { model: string; voice: string; style: string; apiKey: string; signal?: AbortSignal },
): Promise<Uint8Array> {
  const style = options.style.trim();
  const timeout = AbortSignal.timeout(GEMINI_TIMEOUT_MS);
  const res = await fetch(GEMINI_INTERACTIONS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": options.apiKey },
    body: JSON.stringify({
      model: options.model,
      store: false,
      input: [
        {
          type: "user_input",
          content: [{ type: "text", text, ...(style ? { annotations: [{ type: "speech_metadata", style }] } : {}) }],
        },
      ],
      response_format: { type: "audio", mime_type: "audio/l16", sample_rate: 24_000 },
      generation_config: {
        speech_config: [
          { voice: geminiVoiceName(options.voice), ...(isChineseSpeech(text) ? { language: CHINESE_LANGUAGE } : {}) },
        ],
      },
    }),
    signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Gemini speech failed with ${res.status}: ${detail.slice(0, 300) || res.statusText}`);
  }
  const result = (await res.json()) as {
    steps?: Array<{ type?: string; content?: Array<{ type?: string; data?: string }> }>;
  };
  const audio = (result.steps ?? [])
    .filter((step) => step.type === "model_output")
    .flatMap((step) => step.content ?? [])
    .filter((part) => part.type === "audio" && part.data);
  if (audio.length === 0) throw new Error("Gemini speech returned no audio");
  return new Uint8Array(Buffer.from(audio[audio.length - 1]!.data!, "base64"));
}

/** Whether a piece is spoken in Chinese: enough of its speaking time is Chinese characters, and it is not Japanese. */
function isChineseSpeech(text: string): boolean {
  if (/[\u3041-\u30ff]/.test(text)) return false;
  let chinese = 0;
  for (const character of text) if (/\p{Script=Han}/u.test(character)) chinese += characterSpeechWeight(character);
  return chinese > 0 && chinese >= CHINESE_PIECE_SHARE * speechWeight(text);
}

/** Gemini names its voices with a capital (Leda); Takode keeps voice ids lowercase like OpenAI's. */
function geminiVoiceName(voice: string): string {
  return voice.charAt(0).toUpperCase() + voice.slice(1);
}
