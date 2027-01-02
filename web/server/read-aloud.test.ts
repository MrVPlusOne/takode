import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserIncomingMessage } from "./session-types.js";
import {
  OPENAI_READ_ALOUD_SETTINGS,
  buildReadAloudContext,
  readAloudKeptOriginal,
  readAloudSettingsFor,
  runReadAloud,
  splitTextForSpeech,
} from "./read-aloud.js";

function user(id: string, content: string, threadKey?: string): BrowserIncomingMessage {
  return {
    type: "user_message",
    id,
    content,
    timestamp: 1,
    ...(threadKey ? { threadKey } : {}),
  } as BrowserIncomingMessage;
}

function assistant(id: string, text: string, threadKey?: string): BrowserIncomingMessage {
  return {
    type: "assistant",
    message: {
      id,
      type: "message",
      role: "assistant",
      model: "test",
      content: [{ type: "text", text }],
      stop_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
    parent_tool_use_id: null,
    timestamp: 2,
    ...(threadKey ? { threadKey } : {}),
  } as BrowserIncomingMessage;
}

/**
 * A fake OpenAI: chat completions stream `rewrite` in 20-character deltas, waiting for
 * `holdAfter` (when given) once that many characters are out; speech returns one second
 * of PCM silence. Each piece is requested twice (hedging), so `speechInputs` lists
 * each distinct piece once.
 */
function mockOpenAI(rewrite: string, finishReason = "stop", holdAfter?: { chars: number; until: Promise<void> }) {
  const speechInputs: string[] = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url.endsWith("/chat/completions")) return sseResponse(rewrite, finishReason, holdAfter);
    if (!speechInputs.includes(body.input)) speechInputs.push(body.input);
    return new Response(new Uint8Array(24_000 * 2));
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, speechInputs };
}

function sseResponse(text: string, finishReason: string, holdAfter?: { chars: number; until: Promise<void> }) {
  const encoder = new TextEncoder();
  const event = (data: unknown) => encoder.encode(`data: ${JSON.stringify(data)}\n\n`);
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (let i = 0; i < text.length; i += 20) {
        if (holdAfter && i >= holdAfter.chars && i - 20 < holdAfter.chars) await holdAfter.until;
        controller.enqueue(event({ choices: [{ delta: { content: text.slice(i, i + 20) }, finish_reason: null }] }));
      }
      controller.enqueue(event({ choices: [{ delta: {}, finish_reason: finishReason }] }));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
}

/** The speech endpoint (gpt-4o-mini-tts), which these tests fake through fetch. */
const ENDPOINT = { ...OPENAI_READ_ALOUD_SETTINGS, ttsModel: "gpt-4o-mini-tts" };

const config = { apiKey: "test-key", baseUrl: "https://api.example.test/v1/" };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("splitTextForSpeech", () => {
  it("prefers a blank line, then a line break, then a sentence end, the latest that fits", () => {
    const line = "word ".repeat(30).trim(); // 149 characters
    // A blank line (at 300) beats a later line break (at 450) or sentence end.
    expect(splitTextForSpeech(`${line}\n${line}\n\n${line}\n${line}. ${line}`, 500)[0]).toBe(`${line}\n${line}`);
    // Without a blank line, the latest line break that fits.
    expect(splitTextForSpeech(`${line}\n${line}\n${line}\n${line}`, 500)[0]).toBe(`${line}\n${line}\n${line}`);
    // A break that would leave the piece under half full is passed over for a lesser, later one.
    expect(splitTextForSpeech(`${line}\n\n${line}. ${line}. ${line}`, 500)[0]).toBe(`${line}\n\n${line}. ${line}.`);
  });

  it("falls back to sentence ends, English or Chinese, then spaces, then a plain cut", () => {
    const sentence = `${"word ".repeat(20).trim()}.`; // 100 characters
    expect(splitTextForSpeech(`${sentence} ${sentence} ${sentence}`, 250)).toEqual([
      `${sentence} ${sentence}`,
      sentence,
    ]);
    const chinese = `${"字".repeat(99)}。`;
    // Chinese characters count three times each, so 750 holds two 100-character sentences.
    expect(splitTextForSpeech(chinese.repeat(3), 750)).toEqual([chinese.repeat(2), chinese]);
    expect(splitTextForSpeech("word ".repeat(100).trim(), 250)[0]).toBe("word ".repeat(50).trim());
    expect(splitTextForSpeech("x".repeat(600), 250)).toEqual(["x".repeat(250), "x".repeat(250), "x".repeat(100)]);
  });

  it("can cut a shorter first piece, so audio starts sooner, then the usual size", () => {
    const sentence = `${"word ".repeat(20).trim()}.`; // 100 characters
    expect(splitTextForSpeech(Array(6).fill(sentence).join(" "), 310, [150])).toEqual([
      sentence,
      Array(3).fill(sentence).join(" "),
      Array(2).fill(sentence).join(" "),
    ]);
  });

  it("sizes pieces by how long they take to say: a Chinese character counts as three letters", () => {
    // A 200-character first piece of Chinese would last about 40 s and take Gemini about 10 s to
    // speak; counted by weight it holds about 66 characters, as long to say as 200 English letters.
    const sentence = `${"字".repeat(29)}。`; // 30 characters, weight 90
    const pieces = splitTextForSpeech(sentence.repeat(10), 600, [200]);
    expect(pieces[0]).toBe(sentence.repeat(2));
    expect(pieces[1]).toBe(sentence.repeat(6));
    expect(pieces.join("")).toBe(sentence.repeat(10));
  });

  it("cuts at a comma rather than leave a short first sentence alone or cut Chinese mid-word", () => {
    // Chinese has no spaces: before commas counted, a 19-character opening sentence became a
    // first piece of under 5 s, which ended before the second piece was ready.
    const opening = `${"字".repeat(18)}。`;
    const clause = `${"字".repeat(14)}，`;
    const pieces = splitTextForSpeech(opening + clause.repeat(8), 600, [200]);
    expect(pieces[0]).toBe(opening + clause.repeat(3));
    expect(splitTextForSpeech(`${"word ".repeat(30).trim()}, ${"word ".repeat(30).trim()}`, 250)[0]).toBe(
      `${"word ".repeat(30).trim()},`,
    );
  });

  it("never goes past the 4,096-character request limit", () => {
    const chunks = splitTextForSpeech("a ".repeat(5000), 10_000);
    expect(chunks.every((chunk) => chunk.length <= 4096)).toBe(true);
    expect(chunks.join(" ").length).toBe("a ".repeat(5000).trim().length);
  });

  it("drops empty lines and extra spaces", () => {
    expect(splitTextForSpeech("\n\nHello   there.\n\n\n\n  \n\nBye.")).toEqual(["Hello there.\n\nBye."]);
  });
});

describe("buildReadAloudContext", () => {
  it("uses only the conversation before the message", () => {
    const history = [
      user("u1", "Can you fix the overlapping timer?"),
      assistant("a1", "Fixed the timer."),
      user("u2", "Thanks, now the sidebar."),
      assistant("a2", "Sidebar done."),
    ];
    const context = buildReadAloudContext(history, "a1", 1);
    expect(context).toContain("Can you fix the overlapping timer?");
    expect(context).not.toContain("Fixed the timer.");
    expect(context).not.toContain("sidebar");
  });

  it("keeps a leader quest-thread message to its own thread", () => {
    // Leader sessions interleave threads; another thread's messages would only confuse the rewrite.
    const history = [
      user("u1", "Main thread question", "main"),
      user("u2", "Quest thread question", "q-7"),
      assistant("a-main", "Main answer", "main"),
      assistant("a-quest", "Quest answer", "q-7"),
    ];
    const context = buildReadAloudContext(history, "a-quest", 3);
    expect(context).toContain("Quest thread question");
    expect(context).not.toContain("Main thread question");
  });

  it("finds a published report and uses the conversation before it in its thread", () => {
    const report = {
      type: "markdown_report",
      id: "report-1",
      timestamp: 3,
      content: "# Findings",
      source: { sessionId: "s1", reportId: "r1", sourcePath: "/tmp/report.md", sha256: "x" },
      threadKey: "q-7",
    } as BrowserIncomingMessage;
    const history = [
      user("u1", "Main question", "main"),
      user("u2", "Please write the report", "q-7"),
      report,
      user("u3", "Thanks for the report", "q-7"),
    ];
    const context = buildReadAloudContext(history, "report-1");
    expect(context).toContain("Please write the report");
    expect(context).not.toContain("Main question");
    expect(context).not.toContain("Thanks for the report");
  });

  it("falls back to the latest conversation when the message is not in the history", () => {
    const history = [user("u1", "Recent question"), assistant("a1", "Recent answer")];
    expect(buildReadAloudContext(history, "missing")).toContain("Recent question");
  });
});

describe("runReadAloud", () => {
  it("speaks the rewrite in pieces, a short first one, each sent on as its own MP3 as soon as it is ready", async () => {
    // Short first pieces start playback sooner and keep up with it; later pieces are about 600 characters.
    const intro = `${"word ".repeat(30).trim()}.`; // 150 characters
    const paragraph = `${"word ".repeat(60).trim()}.`; // 300 characters
    const rewrite = `${intro}\n\n${paragraph}\n\n${paragraph}\n\nThe end.`;
    const { fetchMock, speechInputs } = mockOpenAI(rewrite);
    const segments: Array<{ mp3: Uint8Array; seconds: number }> = [];

    const result = await runReadAloud({ messageText: "**Raw** text", conversationContext: "ctx" }, config, ENDPOINT, {
      fromPiece: 0,
      onSegment: (s) => segments.push(s),
    });

    expect(result.error).toBeNull();
    expect(speechInputs).toEqual([intro, paragraph, `${paragraph}\n\nThe end.`]);
    // One second of 24 kHz PCM per piece, each encoded as a 48 kbps MP3 that plays on its own.
    expect(segments.map((segment) => segment.seconds)).toEqual([1, 1, 1]);
    for (const { mp3 } of segments) {
      expect(mp3[0]).toBe(0xff);
      expect(mp3[1] & 0xe0).toBe(0xe0);
      expect(mp3.length).toBeGreaterThan(5_000);
      expect(mp3.length).toBeLessThan(8_000);
    }
    // The saved whole-message MP3 is the pieces one after another.
    const audio = result.audio!;
    expect(audio.length).toBe(segments.reduce((total, segment) => total + segment.mp3.length, 0));
    expect(Buffer.from(audio.subarray(0, segments[0]!.mp3.length)).equals(Buffer.from(segments[0]!.mp3))).toBe(true);
    const speechBody = JSON.parse(String(fetchMock.mock.calls.find(([url]) => url.endsWith("/audio/speech"))![1].body));
    expect(speechBody).toMatchObject({ model: "gpt-4o-mini-tts", voice: "marin", response_format: "pcm" });
    const [rewriteUrl, rewriteInit] = fetchMock.mock.calls[0];
    expect(rewriteUrl).toBe("https://api.example.test/v1/chat/completions");
    const rewriteBody = JSON.parse(String(rewriteInit.body));
    expect(rewriteBody).toMatchObject({ model: "gpt-5.5", stream: true, reasoning_effort: "none" });
    expect(rewriteBody.messages[0].content).toBe(OPENAI_READ_ALOUD_SETTINGS.rewriteSystemPrompt);
    // The trace keeps the exact prompts for the debug panel.
    expect(rewriteBody.messages[1].content).toBe(result.trace.rewriteUserPrompt);
    expect(result.trace.rewriteUserPrompt).toBe(
      "<CONVERSATION_CONTEXT>\nctx\n</CONVERSATION_CONTEXT>\n\n<MESSAGE>\n**Raw** text\n</MESSAGE>",
    );
    expect(result.trace).toMatchObject({
      rewriteOutput: rewrite,
      spokenText: rewrite,
      speechParts: 3,
      speechRequests: 6,
    });
  });

  it("gives the rewrite the link details the message text lacks", async () => {
    mockOpenAI("Spoken with details.");
    const result = await runReadAloud(
      {
        messageText: "Done.",
        conversationContext: "",
        linkDetails: '- Commit chip "fix: x": 3 lines added, 1 removed',
      },
      config,
      ENDPOINT,
    );
    expect(result.trace.rewriteUserPrompt).toBe(
      '<LINK_DETAILS>\n- Commit chip "fix: x": 3 lines added, 1 removed\n</LINK_DETAILS>\n\n<MESSAGE>\nDone.\n</MESSAGE>',
    );
  });

  it("says a selected passage is one in the message sent, not in the system prompt", async () => {
    // The system prompt is part of what saved audio is found by, so it must stay the same for both.
    const { fetchMock } = mockOpenAI("Spoken passage.");
    const result = await runReadAloud(
      { messageText: "and then the tents", conversationContext: "", passage: true },
      config,
      ENDPOINT,
    );
    expect(result.trace.rewriteUserPrompt).toMatch(
      /^<SELECTED_PASSAGE>\n[^]+\n<\/SELECTED_PASSAGE>\n\n<MESSAGE>\nand then the tents\n<\/MESSAGE>$/,
    );
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1].body));
    expect(body.messages[0].content).toBe(OPENAI_READ_ALOUD_SETTINGS.rewriteSystemPrompt);
  });

  it("starts speaking the first piece while the rewrite is still streaming", async () => {
    // Five distinct sentences: a short first one (the first piece is about 200 characters), then
    // four of about 250: one in the 400-character second piece, two to each later 600-character one.
    const intro = `${"intro ".repeat(25).trim()}.`;
    const [a, b, c, d] = ["alpha", "bravo", "charlie", "delta"].map(
      (word) => `${`${word} `.repeat(Math.floor(250 / (word.length + 1))).trim()}.`,
    );
    const rewrite = [intro, a, b, c, d].join(" ");
    let release!: () => void;
    const until = new Promise<void>((resolve) => (release = resolve));
    const { speechInputs } = mockOpenAI(rewrite, "stop", { chars: 900, until });

    const run = runReadAloud({ messageText: "Stream me", conversationContext: "" }, config, ENDPOINT);
    // The two short first pieces go to speech while the stream is held.
    await vi.waitFor(() => expect(speechInputs).toEqual([intro, a]));
    release();
    const result = await run;
    expect(result.error).toBeNull();
    expect(speechInputs).toEqual([intro, a, `${b} ${c}`, d]);
  });

  it("reuses the rewrite when the same message is read again", async () => {
    const { fetchMock } = mockOpenAI("Spoken once.");
    const input = { messageText: "Read me *twice*", conversationContext: "" };
    await runReadAloud(input, config, ENDPOINT);
    const second = await runReadAloud(input, config, { ...ENDPOINT, voice: "nova" });
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("/chat/completions"))).toHaveLength(1);
    expect(second.trace).toMatchObject({ rewriteCached: true, spokenText: "Spoken once.", rewriteMs: 0 });
  });

  it("speaks the original text when the model says no rewrite is needed", async () => {
    const { speechInputs } = mockOpenAI("UNCHANGED");
    const result = await runReadAloud(
      { messageText: "Done. It works now.", conversationContext: "" },
      config,
      ENDPOINT,
    );
    expect(result.error).toBeNull();
    expect(readAloudKeptOriginal(result.trace)).toBe(true);
    expect(speechInputs).toEqual(["Done. It works now."]);
  });

  it("uses the given voice and style, and skips the rewrite when its prompt is null", async () => {
    const { fetchMock } = mockOpenAI("unused");
    await runReadAloud({ messageText: "Hi there.", conversationContext: "" }, config, {
      ...ENDPOINT,
      rewriteSystemPrompt: null,
      voice: "cedar",
      voiceStyle: "Speak quickly.",
    });
    // No rewrite request; the one piece is requested twice to dodge a slow answer.
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://api.example.test/v1/audio/speech",
      "https://api.example.test/v1/audio/speech",
    ]);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toMatchObject({
      voice: "cedar",
      instructions: "Speak quickly.",
      input: "Hi there.",
    });
  });

  it("does not read a rewrite that was cut off", async () => {
    mockOpenAI("Half a sentence", "length");
    const result = await runReadAloud({ messageText: "Hi", conversationContext: "" }, config, ENDPOINT);
    expect(result.audio).toBeNull();
    expect(result.error).toContain("stopped before finishing");
  });

  it("reports provider errors with their status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("quota exceeded", { status: 429 })),
    );
    const result = await runReadAloud({ messageText: "Hi", conversationContext: "" }, config, ENDPOINT);
    expect(result.error).toBe("OpenAI /chat/completions failed with 429: quota exceeded");
  });

  it("reads an OpenAI voice through a Realtime model: one WebSocket per piece, audio only", async () => {
    // A fake Realtime server: answers each response.create with one second of PCM.
    const sockets: Array<{ url: string; sent: Array<Record<string, unknown>> }> = [];
    class FakeWebSocket {
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      private readonly record: { url: string; sent: Array<Record<string, unknown>> };
      constructor(url: string, options: { headers: Record<string, string> }) {
        expect(options.headers.Authorization).toBe("Bearer test-key");
        this.record = { url, sent: [] };
        sockets.push(this.record);
        queueMicrotask(() => this.onopen?.());
      }
      send(data: string) {
        const message = JSON.parse(data) as Record<string, unknown>;
        this.record.sent.push(message);
        if (message.type !== "response.create") return;
        const delta = Buffer.from(new Uint8Array(24_000 * 2)).toString("base64");
        queueMicrotask(() => {
          this.onmessage?.({ data: JSON.stringify({ type: "response.output_audio.delta", delta }) });
          this.onmessage?.({ data: JSON.stringify({ type: "response.done", response: { status: "completed" } }) });
        });
      }
      close() {}
    }
    vi.stubGlobal("WebSocket", FakeWebSocket);
    mockOpenAI("UNCHANGED");

    const result = await runReadAloud(
      { messageText: "Short reply.", conversationContext: "" },
      config,
      OPENAI_READ_ALOUD_SETTINGS,
    );

    expect(result.error).toBeNull();
    expect(result.trace.speechRequests).toBe(1);
    expect(sockets.map((socket) => socket.url)).toEqual([
      "wss://api.example.test/v1/realtime?model=gpt-realtime-2.1-mini",
    ]);
    const [session, item] = sockets[0].sent;
    expect(session).toMatchObject({
      type: "session.update",
      session: { output_modalities: ["audio"], audio: { output: { voice: "marin" } } },
    });
    expect(item).toMatchObject({ item: { content: [{ type: "input_text", text: "Short reply." }] } });
    expect(result.audio!.length).toBeGreaterThan(5_000);
  });

  it("reads a Gemini voice with Gemini TTS: the rewrite still from OpenAI, speech as raw PCM with a short style", async () => {
    const geminiBodies: Array<Record<string, any>> = [];
    const geminiHeaders: Array<Headers> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.endsWith("/chat/completions")) return sseResponse("Spoken by Leda.", "stop");
        expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
        geminiBodies.push(JSON.parse(String(init.body)));
        geminiHeaders.push(new Headers(init.headers));
        // The Interactions API answers with base64 audio in a model_output step.
        const data = Buffer.from(new Uint8Array(24_000 * 2)).toString("base64");
        return Response.json({ steps: [{ type: "model_output", content: [{ type: "audio", data }] }] });
      }),
    );

    const settings = readAloudSettingsFor("leda");
    const result = await runReadAloud(
      { messageText: "**Hi**", conversationContext: "" },
      { ...config, geminiApiKey: "gemini-key" },
      settings,
    );

    expect(result.error).toBeNull();
    expect(result.trace).toMatchObject({ spokenText: "Spoken by Leda.", speechRequests: 1 });
    expect(geminiHeaders[0].get("x-goog-api-key")).toBe("gemini-key");
    expect(geminiBodies[0]).toEqual({
      model: "gemini-3.8-flash-tts",
      store: false,
      input: [
        {
          type: "user_input",
          content: [
            {
              type: "text",
              text: "Spoken by Leda.",
              annotations: [{ type: "speech_metadata", style: settings.voiceStyle }],
            },
          ],
        },
      ],
      response_format: { type: "audio", mime_type: "audio/l16", sample_rate: 24_000 },
      // Gemini names voices with a capital.
      generation_config: { speech_config: [{ voice: "Leda" }] },
    });
    expect(result.audio!.length).toBeGreaterThan(5_000);
  });

  it("asks Gemini for mainland Mandarin with Chinese pieces only", async () => {
    // Without it each piece picked its own accent, and one reading moved between mainland and
    // Taiwanese Mandarin. English must not get it: it then has a slight Chinese accent.
    const languageOf = async (text: string) => {
      let language: unknown = "not asked";
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init: RequestInit) => {
          language = JSON.parse(String(init.body)).generation_config.speech_config[0].language;
          const data = Buffer.from(new Uint8Array(24_000 * 2)).toString("base64");
          return Response.json({ steps: [{ type: "model_output", content: [{ type: "audio", data }] }] });
        }),
      );
      const settings = { ...readAloudSettingsFor("leda"), rewriteSystemPrompt: null };
      await runReadAloud({ messageText: text, conversationContext: "" }, { ...config, geminiApiKey: "k" }, settings);
      return language;
    };
    expect(await languageOf("一只猫，睡在窗台上。")).toBe("cmn-CN");
    expect(await languageOf("Tony 把 eval harness 的 learning rate 调低了，今天下午 merge。")).toBe("cmn-CN");
    expect(
      await languageOf("The loading page is gone. 晓明 tried it on his phone and saw the same thing."),
    ).toBeUndefined();
    expect(await languageOf("石は地面に横たわっている。")).toBeUndefined();
  });

  it.each([
    ["a paragraph", "\n\n", 0.9],
    ["a line", "\n", 0.75],
    ["a sentence", " ", 0.6],
  ])("pauses between pieces as the voice does at the end of %s, in a rewrite and in plain text", async (_where, gap, pause) => {
    const sentence = `${"word ".repeat(35).trim()}.`; // 175 characters: the first piece ends with it
    const text = `${sentence}${gap}${sentence}`;
    // One second of sound per piece, so the rest is the pause.
    const { fetchMock } = mockOpenAI(text);
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith("/chat/completions")
        ? sseResponse(text, "stop")
        : new Response(new Int16Array(24_000).fill(9_000).buffer),
    );
    for (const settings of [ENDPOINT, { ...ENDPOINT, rewriteSystemPrompt: null }]) {
      const seconds: number[] = [];
      await runReadAloud({ messageText: text, conversationContext: "" }, config, settings, {
        fromPiece: 0,
        onSegment: (segment) => seconds.push(segment.seconds),
      });
      expect(seconds).toEqual([1 + pause, 1]);
    }
  });

  it("picks the speech model from the voice", () => {
    expect(readAloudSettingsFor("charon")).toMatchObject({ ttsModel: "gemini-3.8-flash-tts", voice: "charon" });
    expect(readAloudSettingsFor("cedar")).toMatchObject({ ttsModel: "gpt-realtime-2.1-mini", voice: "cedar" });
    // Both read the same rewrite.
    expect(readAloudSettingsFor("charon").rewriteSystemPrompt).toBe(OPENAI_READ_ALOUD_SETTINGS.rewriteSystemPrompt);
  });
});
