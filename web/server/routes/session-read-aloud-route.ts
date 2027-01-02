import type { Hono } from "hono";
import { replaceVisualFences, visualPlainText } from "../../shared/visual-block.js";
import { createHash } from "node:crypto";
import type { WsBridge } from "../ws-bridge.js";
import { getSettings } from "../settings-manager.js";
import { resolveOpenAIKey } from "../transcription.js";
import {
  GEMINI_READ_ALOUD_SETTINGS,
  READ_ALOUD_SPEECH_MODELS,
  READ_ALOUD_VOICES,
  buildReadAloudContext,
  readAloudSettingsFor,
  runReadAloud,
  type ReadAloudOpenAIConfig,
  type ReadAloudSettings,
} from "../read-aloud.js";
import { isGeminiSpeechModel, resolveGeminiKey } from "../read-aloud-gemini.js";
import {
  DEFAULT_OPENAI_READ_ALOUD_VOICE,
  isOpenAIReadAloudVoice,
  isReadAloudVoice,
  resolveReadAloudVoice,
} from "../../shared/read-aloud-voices.js";
import { ReadAloudListeners } from "../read-aloud-listeners.js";
import { ReadAloudRecordStore } from "../read-aloud-records.js";
import { describeReadAloudLinks } from "../read-aloud-links.js";
import { mp3Seconds } from "../read-aloud-speech.js";
import {
  READ_ALOUD_STREAM_CONTENT_TYPE,
  encodeReadAloudFrame,
  type ReadAloudStreamFrame,
} from "../../shared/read-aloud-stream.js";

const MAX_MESSAGE_CHARS = 60_000;
const MAX_SETTING_CHARS = 20_000;
const MISSING_KEY_ERROR = "Add an OpenAI API key in Settings > API Keys to use Read aloud";
const MISSING_GEMINI_KEY_ERROR = "Add a Gemini API key in Settings > API Keys to use a Gemini voice";

export interface SessionReadAloudRouteDeps {
  wsBridge: WsBridge;
  resolveId: (idOrNum: string) => string | null;
  /** Replaceable in tests; default to the real OpenAI pipeline and record folder. */
  run?: typeof runReadAloud;
  records?: ReadAloudRecordStore;
  describeLinks?: typeof describeReadAloudLinks;
}

/**
 * Read aloud: POST /sessions/:id/read-aloud streams the MP3 audio of one assistant message piece by
 * piece as it is made (shared/read-aloud-stream.ts), so playback starts with the first piece.
 * The browser sends the text it shows (so merged or thread-prefixed messages read as
 * displayed); the server adds the conversation context, rewrites with OpenAI and speaks with
 * Gemini or OpenAI using the Voice keys. The browser sends the listener's voice choice (null for
 * the default) and OpenAI voice; a Gemini voice falls back to the OpenAI one without a Gemini key.
 * `readId` names the read, so the browser can say that it still listens
 * (/read-aloud/reads/:readId/listening) or stopped (/stop); see ReadAloudListeners.
 * `startPiece` says where listening starts (a voice change resumes mid-read), so the pieces after it are made as playback needs them.
 * For one slide of a deck being played, the browser also sends `slide`, what the slide shows; the text is then the slide's narration, and the slide replaces the
 * conversation as the rewrite's context. `passage: true` says the text is only a passage the listener selected in the message. Every read is recorded for the Read Aloud debug panel, whose
 * /read-aloud/records routes list, show and replay records with other settings. A
 * message read again with the same text and settings plays its recorded audio.
 */
export function registerSessionReadAloudRoute(api: Hono, deps: SessionReadAloudRouteDeps): void {
  const { wsBridge, resolveId, run = runReadAloud, describeLinks = describeReadAloudLinks } = deps;
  const records = deps.records ?? new ReadAloudRecordStore();
  const listeners = new ReadAloudListeners();

  const openAIConfig = (signal: AbortSignal): ReadAloudOpenAIConfig | null => {
    const apiKey = resolveOpenAIKey();
    if (!apiKey) return null;
    const geminiApiKey = resolveGeminiKey();
    return {
      apiKey,
      baseUrl: getSettings().transcriptionConfig.baseUrl || "https://api.openai.com/v1",
      ...(geminiApiKey ? { geminiApiKey } : {}),
      signal,
    };
  };

  /** Whether reads can use the Gemini voices, so the player shows them as available. */
  api.get("/read-aloud/voices", (c) => c.json({ geminiAvailable: !!resolveGeminiKey() }));

  api.post("/sessions/:id/read-aloud", async (c) => {
    const sessionId = resolveId(c.req.param("id"));
    const session = sessionId ? wsBridge.getSession(sessionId) : null;
    if (!sessionId || !session) return c.json({ error: "Session not found" }, 404);

    const body = await c.req.json().catch(() => ({}));
    const messageId = typeof body.messageId === "string" ? body.messageId : "";
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const historyIndex = typeof body.historyIndex === "number" ? Math.floor(body.historyIndex) : undefined;
    const readId = typeof body.readId === "string" ? body.readId : "";
    if (!messageId || !text || !readId) return c.json({ error: "messageId, text and readId are required" }, 400);
    // Where the browser starts listening: a voice change resumes mid-read (see read-aloud-player.ts).
    const startPiece = body.startPiece ?? 0;
    if (!Number.isInteger(startPiece) || startPiece < 0)
      return c.json({ error: "startPiece must be a non-negative integer" }, 400);
    const slide = readSlide(body.slide);
    if (slide === "invalid") return c.json({ error: "slide.shown must be a string" }, 400);
    const passage = body.passage === true;
    if (text.length > MAX_MESSAGE_CHARS) return c.json({ error: "This message is too long to read aloud" }, 413);
    const choice = body.voice ?? null;
    if (choice !== null && !isReadAloudVoice(choice)) return c.json({ error: `Unknown voice: ${String(choice)}` }, 400);
    const openAIVoice = body.openAIVoice ?? DEFAULT_OPENAI_READ_ALOUD_VOICE;
    if (!isOpenAIReadAloudVoice(openAIVoice)) return c.json({ error: `Unknown voice: ${String(openAIVoice)}` }, 400);
    const config = openAIConfig(c.req.raw.signal);
    if (!config) return c.json({ error: MISSING_KEY_ERROR }, 400);

    const settings = readAloudSettingsFor(resolveReadAloudVoice(choice, openAIVoice, !!config.geminiApiKey));
    const cacheKey = createHash("sha256")
      .update(
        JSON.stringify([
          sessionId,
          messageId,
          text,
          settings,
          ...(slide ? [slide.shown] : []),
          ...(passage ? ["passage"] : []),
        ]),
      )
      .digest("hex");
    const cached = await records.findCached(cacheKey).catch((error) => {
      console.warn(`[read-aloud] Could not look up earlier audio: ${error}`);
      return null;
    });
    const cachedAudio = cached ? await records.readAudio(cached.id).catch(() => null) : null;
    if (cached && cachedAudio)
      return streamResponse(async (send) => {
        send({ type: "piece", mp3: cachedAudio, seconds: mp3Seconds(cachedAudio.length) });
        send({ type: "done", recordId: cached.id, cached: true });
      }, c.req.raw.signal);

    const conversationContext = slide ? "" : buildReadAloudContext(session.messageHistory, messageId, historyIndex);
    const linkDetails = await describeLinks(text);
    // A visual is heard as its plain-text version, never as its HTML.
    const plain = (markdown: string) =>
      replaceVisualFences(markdown, (block) => `(A visual on screen: ${visualPlainText(block)})`);
    const spokenSource = plain(text);
    // A slide without notes is narrated from its own text, which then needs no second copy.
    const onScreen = slide && slide.shown.trim() && slide.shown.trim() !== text ? plain(slide.shown) : undefined;
    // Pieces go to the browser as soon as each is spoken, so playback starts with the first.
    const listener = listeners.begin(readId);
    return streamResponse(async (send, requestSignal) => {
      const signal = AbortSignal.any([requestSignal, listener.signal]);
      let sentPieces = 0;
      const result = await run(
        {
          messageText: spokenSource,
          conversationContext,
          linkDetails,
          ...(onScreen ? { onScreen } : {}),
          ...(passage ? { passage } : {}),
        },
        { ...config, signal },
        settings,
        {
          fromPiece: startPiece,
          onSegment: (segment) => {
            sentPieces++;
            send({ type: "piece", ...segment });
          },
        },
      );
      listener.end();
      const record = await records
        .create(
          {
            sessionId,
            messageId,
            messageText: text,
            conversationContext,
            linkDetails,
            ...(onScreen ? { onScreen } : {}),
            ...(passage ? { passage } : {}),
            cacheKey,
            trace: result.trace,
            error: result.error,
          },
          result.audio,
        )
        .catch((error) => {
          console.warn(`[read-aloud] Could not save the debug record: ${error}`);
          return null;
        });
      if (signal.aborted) {
        console.log(
          `[read-aloud] Session ${sessionId.slice(0, 8)} stopped after ${sentPieces} pieces: ${result.error}`,
        );
      } else if (!result.audio) {
        console.warn(`[read-aloud] Session ${sessionId.slice(0, 8)} failed: ${result.error}`);
      }
      if (!result.audio) {
        send({ type: "error", message: `Read aloud failed. ${result.error}` });
        return;
      }
      // A pipeline that only returns the whole audio (none today but test doubles) still plays.
      if (sentPieces === 0) send({ type: "piece", mp3: result.audio, seconds: mp3Seconds(result.audio.length) });
      send({ type: "done", recordId: record?.id ?? null, cached: false });
    }, c.req.raw.signal);
  });

  api.post("/read-aloud/reads/:readId/listening", (c) => {
    listeners.heard(c.req.param("readId"));
    return c.json({ ok: true });
  });

  api.post("/read-aloud/reads/:readId/stop", (c) => {
    listeners.stop(c.req.param("readId"));
    return c.json({ ok: true });
  });

  /** The browser's side of one playback: waiting, download and start times. */
  api.post("/read-aloud/records/:recordId/client-timing", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const ms = (value: unknown) =>
      typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
    const timing = { waitMs: ms(body.waitMs), downloadMs: ms(body.downloadMs), startMs: ms(body.startMs) };
    if (timing.waitMs === null || timing.downloadMs === null || timing.startMs === null) {
      return c.json({ error: "waitMs, downloadMs and startMs must be non-negative numbers" }, 400);
    }
    const saved = await records.addClientTiming(c.req.param("recordId"), {
      at: Date.now(),
      waitMs: timing.waitMs,
      downloadMs: timing.downloadMs,
      startMs: timing.startMs,
      cached: body.cached === true,
    });
    return saved ? c.json({ ok: true }) : c.json({ error: "Record not found" }, 404);
  });

  api.get("/read-aloud/records", async (c) => {
    return c.json({ records: await records.listRecent() });
  });

  api.get("/read-aloud/records/:recordId", async (c) => {
    const record = await records.get(c.req.param("recordId"));
    if (!record) return c.json({ error: "Record not found" }, 404);
    const replays = (await Promise.all(record.replayIds.map((id) => records.get(id)))).filter((r) => r !== null);
    return c.json({
      record,
      replays,
      defaults: GEMINI_READ_ALOUD_SETTINGS,
      voices: READ_ALOUD_VOICES,
      speechModels: READ_ALOUD_SPEECH_MODELS,
    });
  });

  api.get("/read-aloud/records/:recordId/audio", async (c) => {
    const audio = await records.readAudio(c.req.param("recordId"));
    if (!audio) return c.json({ error: "No audio for this record" }, 404);
    return new Response(audio, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "private, max-age=3600" } });
  });

  /** Read a recorded message again with other settings; the result is saved as a replay of it. */
  api.post("/read-aloud/records/:recordId/replay", async (c) => {
    const source = await records.get(c.req.param("recordId"));
    if (!source) return c.json({ error: "Record not found" }, 404);
    const settings = parseReplaySettings(await c.req.json().catch(() => ({})), source.trace.settings);
    if (typeof settings === "string") return c.json({ error: settings }, 400);
    const config = openAIConfig(c.req.raw.signal);
    if (!config) return c.json({ error: MISSING_KEY_ERROR }, 400);
    if (isGeminiSpeechModel(settings.ttsModel) && !config.geminiApiKey) {
      return c.json({ error: MISSING_GEMINI_KEY_ERROR }, 400);
    }

    const input = {
      messageText: source.messageText,
      conversationContext: source.conversationContext,
      linkDetails: source.linkDetails,
      ...(source.onScreen ? { onScreen: source.onScreen } : {}),
      ...(source.passage ? { passage: true } : {}),
    };
    const result = await run(input, config, settings);
    const record = await records.create(
      {
        ...input,
        sessionId: source.sessionId,
        messageId: source.messageId,
        sourceId: source.id,
        trace: result.trace,
        error: result.error,
      },
      result.audio,
    );
    return c.json({ record });
  });
}

/** A played slide: what it shows. Null when absent. */
function readSlide(value: unknown): { shown: string } | null | "invalid" {
  if (value === undefined) return null;
  const shown = (value as { shown?: unknown } | null)?.shown;
  if (typeof shown !== "string" || shown.length > MAX_MESSAGE_CHARS) return "invalid";
  return { shown };
}

/**
 * A streamed Read aloud response (see shared/read-aloud-stream.ts). `produce` sends frames as it
 * goes; a failure it throws becomes an error frame. The browser going away, or cancelling the
 * stream, aborts `signal`, which cancels the OpenAI requests still running.
 */
function streamResponse(
  produce: (send: (frame: ReadAloudStreamFrame) => void, signal: AbortSignal) => Promise<void>,
  requestSignal: AbortSignal,
): Response {
  const cancelled = new AbortController();
  const signal = AbortSignal.any([requestSignal, cancelled.signal]);
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (frame: ReadAloudStreamFrame) => {
        if (!signal.aborted) controller.enqueue(encodeReadAloudFrame(frame));
      };
      try {
        await produce(send, signal);
      } catch (error) {
        send({
          type: "error",
          message: `Read aloud failed. ${error instanceof Error ? error.message : String(error)}`,
        });
      }
      if (!signal.aborted) controller.close();
    },
    cancel() {
      cancelled.abort();
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": READ_ALOUD_STREAM_CONTENT_TYPE,
      "Cache-Control": "no-store",
      // Proxies must pass each piece on as it comes instead of holding the whole response.
      "X-Accel-Buffering": "no",
    },
  });
}

/** Settings for a replay: the source's, with whatever the request overrides. Returns an error text when invalid. */
function parseReplaySettings(body: Record<string, unknown>, base: ReadAloudSettings): ReadAloudSettings | string {
  const settings = { ...base };
  for (const key of ["rewriteModel", "ttsModel", "voice", "voiceStyle"] as const) {
    const value = body[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || value.length > MAX_SETTING_CHARS) return `${key} must be a string`;
    if (key !== "voiceStyle" && !value.trim()) return `${key} must not be empty`;
    settings[key] = value.trim();
  }
  if (body.rewriteSystemPrompt !== undefined) {
    const prompt = body.rewriteSystemPrompt;
    if (prompt !== null && (typeof prompt !== "string" || !prompt.trim() || prompt.length > MAX_SETTING_CHARS)) {
      return "rewriteSystemPrompt must be a non-empty string, or null to skip the rewrite";
    }
    settings.rewriteSystemPrompt = prompt;
  }
  return settings;
}
