import { Hono } from "hono";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserIncomingMessage } from "../session-types.js";
import type { ReadAloudRun, ReadAloudSettings } from "../read-aloud.js";

const mocks = vi.hoisted(() => ({ apiKey: "sk-test" as string | null, geminiApiKey: undefined as string | undefined }));
vi.mock("../transcription.js", () => ({ resolveOpenAIKey: () => mocks.apiKey }));
vi.mock("../settings-manager.js", () => ({
  getSettings: () => ({
    transcriptionConfig: { baseUrl: "https://openai.example.test/v1", geminiApiKey: mocks.geminiApiKey },
  }),
}));

import { OPENAI_READ_ALOUD_SETTINGS } from "../read-aloud.js";
import { READ_ALOUD_STREAM_CONTENT_TYPE, ReadAloudStreamDecoder } from "../../shared/read-aloud-stream.js";
import { ReadAloudRecordStore } from "../read-aloud-records.js";
import { LISTENER_GONE_MS } from "../read-aloud-listeners.js";
import { registerSessionReadAloudRoute } from "./session-read-aloud-route.js";

const history: BrowserIncomingMessage[] = [
  { type: "user_message", id: "u1", content: "Please fix the timer", timestamp: 1 } as BrowserIncomingMessage,
];

/**
 * A fake pipeline: "audio" is the voice name, so tests can tell reads apart. Like the real one it
 * hands the audio on as a piece (here one, a second long) before it returns.
 */
function fakeRun(fail = false) {
  return vi.fn(
    async (
      input: { messageText: string },
      _config: unknown,
      settings: ReadAloudSettings = OPENAI_READ_ALOUD_SETTINGS,
      playback?: { fromPiece: number; onSegment: (segment: { mp3: Uint8Array<ArrayBuffer>; seconds: number }) => void },
    ): Promise<ReadAloudRun> => {
      if (!fail) playback?.onSegment({ mp3: new TextEncoder().encode(settings.voice), seconds: 1 });
      return {
        trace: {
          settings,
          rewriteUserPrompt:
            settings.rewriteSystemPrompt === null ? null : `<MESSAGE>\n${input.messageText}\n</MESSAGE>`,
          rewriteOutput: settings.rewriteSystemPrompt === null ? null : "Spoken version.",
          rewriteCached: false,
          spokenText: "Spoken version.",
          speechParts: 1,
          rewriteMs: 5,
          speechMs: 7,
        },
        audio: fail ? null : new TextEncoder().encode(settings.voice),
        error: fail ? "OpenAI /audio/speech failed with 500: boom" : null,
      };
    },
  );
}

/** Every frame of a streamed read; pieces with their audio as text. */
async function frames(res: Response) {
  expect(res.headers.get("Content-Type")).toBe(READ_ALOUD_STREAM_CONTENT_TYPE);
  const decoder = new ReadAloudStreamDecoder();
  const out = decoder.push(new Uint8Array(await res.arrayBuffer()));
  expect(decoder.pending).toBe(false);
  return out.map((frame) =>
    frame.type === "piece"
      ? { type: "piece", seconds: frame.seconds, audio: new TextDecoder().decode(frame.mp3) }
      : frame,
  );
}

/** The record a streamed read was saved as. */
async function recordIdOf(res: Response): Promise<string | null> {
  const done = (await frames(res)).find((frame) => frame.type === "done") as { recordId: string | null } | undefined;
  return done?.recordId ?? null;
}

let root: string;

beforeEach(async () => {
  mocks.apiKey = "sk-test";
  // Most tests run without a Gemini key, so reads fall back to OpenAI.
  mocks.geminiApiKey = undefined;
  vi.stubEnv("GEMINI_API_KEY", "");
  root = await mkdtemp(join(tmpdir(), "read-aloud-route-"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

function makeApp(run = fakeRun()) {
  const records = new ReadAloudRecordStore(root);
  const api = new Hono();
  registerSessionReadAloudRoute(api, {
    wsBridge: { getSession: (id: string) => (id === "s1" ? { messageHistory: history } : null) } as any,
    resolveId: (raw) => (raw === "s1" || raw === "12" ? "s1" : null),
    run,
    records,
    describeLinks: async (text: string) =>
      text.includes("commit") ? '- Commit chip "c": 1 lines added, 0 removed' : "",
  });
  let reads = 0;
  /** Reads get an id of their own unless the test names one, as the browser does. */
  const post = (path: string, body: unknown) =>
    api.request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(path.endsWith("/read-aloud") ? { readId: `read-${++reads}`, ...(body as object) } : body),
    });
  return { api, post, run, records };
}

/** The main route saves its debug record without waiting; wait until it is on disk. */
async function waitForRecords(records: ReadAloudRecordStore, count: number) {
  await vi.waitFor(async () => expect(await records.listRecent()).toHaveLength(count));
  return records.listRecent();
}

describe("POST /sessions/:id/read-aloud", () => {
  it("reads a visual block as its plain-text version, not its HTML", async () => {
    const { post, run } = makeApp();
    const text =
      'Here is the flow:\n\n```visual\ntitle: Landing\nalt: Submit, test once, push.\n---\n<div class="tk-flow"></div>\n```';
    await post("/sessions/s1/read-aloud", { messageId: "a2", text });
    const [input] = run.mock.calls[0] as unknown as [{ messageText: string }];
    expect(input.messageText).toContain("(A visual on screen: Landing: Submit, test once, push.)");
    expect(input.messageText).not.toContain("tk-flow");
  });

  it("streams the message's audio with the conversation as context, and records it", async () => {
    const { post, run, records } = makeApp();
    const res = await post("/sessions/12/read-aloud", { messageId: "a1", text: " Fixed it. ", historyIndex: 1 });

    expect(res.status).toBe(200);
    const received = await frames(res);
    const [summaryId] = (await records.listRecent()).map((record) => record.id);
    expect(received).toEqual([
      { type: "piece", seconds: 1, audio: "marin" },
      { type: "done", recordId: summaryId, cached: false },
    ]);
    const [input, config] = run.mock.calls[0] as unknown as [
      { messageText: string; conversationContext: string },
      { apiKey: string; baseUrl: string },
    ];
    expect(input.messageText).toBe("Fixed it.");
    expect(input.conversationContext).toContain("Please fix the timer");
    expect(config).toMatchObject({ apiKey: "sk-test", baseUrl: "https://openai.example.test/v1" });

    const [summary] = await waitForRecords(records, 1);
    expect(summary).toMatchObject({ sessionId: "s1", previewText: "Fixed it.", voice: "marin", error: null });
  });

  it("paces speech from where the browser starts listening, which a voice change moves mid-read", async () => {
    // Later pieces are made as playback needs them, counted from the piece the listener resumes at.
    const { post, run } = makeApp();
    await frames(await post("/sessions/s1/read-aloud", { messageId: "a1", text: "Hi" }));
    await frames(await post("/sessions/s1/read-aloud", { messageId: "a2", text: "Hello", startPiece: 3 }));
    const fromPieces = run.mock.calls.map((call) => (call[3] as unknown as { fromPiece: number }).fromPiece);
    expect(fromPieces).toEqual([0, 3]);
    expect((await post("/sessions/s1/read-aloud", { messageId: "a1", text: "Hi", startPiece: -1 })).status).toBe(400);
    expect((await post("/sessions/s1/read-aloud", { messageId: "a1", text: "Hi", startPiece: 1.5 })).status).toBe(400);
  });

  it("narrates a slide with the slide as context instead of the conversation, and keeps slides apart", async () => {
    // Playing a deck reads each slide's notes; the rewrite gets what the slide shows, not the chat.
    const { post, run, records } = makeApp();
    const shown = "## Why\n\n```visual\ntitle: Flow\nalt: A to B.\n---\n<div></div>\n```";
    const res = await post("/sessions/s1/read-aloud", {
      messageId: "deck",
      text: "Here is why it matters.",
      slide: { shown },
    });
    expect(res.status).toBe(200);
    const [input] = run.mock.calls[0] as unknown as [{ conversationContext: string; onScreen?: string }];
    expect(input.conversationContext).toBe("");
    expect(input.onScreen).toBe("## Why\n\n(A visual on screen: Flow: A to B.)");
    const [summary] = await waitForRecords(records, 1);
    expect((await records.get(summary.id))?.onScreen).toBe(input.onScreen);

    // A slide without notes is read from its own text, which is then not repeated as context.
    await post("/sessions/s1/read-aloud", { messageId: "deck", text: "## Plain", slide: { shown: "## Plain" } });
    expect((run.mock.calls[1] as unknown as [{ onScreen?: string }])[0].onScreen).toBeUndefined();
    // The same narration over another slide is read again, not served from the first slide's audio.
    const again = await post("/sessions/s1/read-aloud", {
      messageId: "deck",
      text: "Here is why it matters.",
      slide: { shown: "## Another slide" },
    });
    expect((await frames(again)).at(-1)).toMatchObject({ type: "done", cached: false });
    expect((await post("/sessions/s1/read-aloud", { messageId: "deck", text: "Hi", slide: { shown: 3 } })).status).toBe(
      400,
    );
  });

  it("tells the rewrite that a passage is only a selected part, and keeps that on replays", async () => {
    // A passage can hold a whole message's text, so the same text read both ways must not share audio.
    const { post, run, records } = makeApp();
    const text = "and then the tents.";
    await frames(await post("/sessions/s1/read-aloud", { messageId: "a1", text }));
    const passage = await post("/sessions/s1/read-aloud", { messageId: "a1", text, passage: true });
    expect((await frames(passage)).at(-1)).toMatchObject({ type: "done", cached: false });
    const inputs = () => run.mock.calls.map((call) => (call as unknown as [{ passage?: boolean }])[0].passage);
    expect(inputs()).toEqual([undefined, true]);
    const saved = await Promise.all((await waitForRecords(records, 2)).map(({ id }) => records.get(id)));
    const record = saved.find((candidate) => candidate?.passage)!;
    expect((await post(`/read-aloud/records/${record.id}/replay`, {})).status).toBe(200);
    expect(inputs()).toEqual([undefined, true, true]);
  });

  it("sends each piece as soon as it is ready, before the read is done", async () => {
    // Playback starts with the first piece, so it must not wait for the rest.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const run = vi.fn(async (_input: unknown, _config: unknown, settings: ReadAloudSettings, playback?: any) => {
      playback.onSegment({ mp3: new TextEncoder().encode("first"), seconds: 2 });
      await held;
      playback.onSegment({ mp3: new TextEncoder().encode("second"), seconds: 3 });
      return {
        ...(await fakeRun()({ messageText: "x" }, null, settings)),
        audio: new TextEncoder().encode("firstsecond"),
      };
    });
    const { post } = makeApp(run as never);
    const res = await post("/sessions/s1/read-aloud", { messageId: "a1", text: "Two pieces." });
    const reader = res.body!.getReader();
    const decoder = new ReadAloudStreamDecoder();
    const firstFrames = decoder.push((await reader.read()).value!);
    expect(firstFrames).toEqual([{ type: "piece", seconds: 2, mp3: new TextEncoder().encode("first") }]);
    release();
    const rest: ReturnType<ReadAloudStreamDecoder["push"]> = [];
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read())
      rest.push(...decoder.push(chunk.value));
    expect(rest.map((frame) => frame.type)).toEqual(["piece", "done"]);
  });

  it("stops the OpenAI requests when the browser cancels the stream", async () => {
    let seen: AbortSignal | undefined;
    const run = vi.fn(async (_input: unknown, config: { signal: AbortSignal }) => {
      seen = config.signal;
      await new Promise((resolve) => config.signal.addEventListener("abort", resolve));
      return { ...(await fakeRun(true)({ messageText: "x" }, null)), error: "Read aloud was cancelled" };
    });
    const { post } = makeApp(run as never);
    const res = await post("/sessions/s1/read-aloud", { messageId: "a1", text: "Stop me." });
    await vi.waitFor(() => expect(seen).toBeDefined());
    await res.body!.cancel();
    expect(seen!.aborted).toBe(true);
  });

  describe("when the listener is gone", () => {
    /** A read that goes on until its signal aborts, as one paced to playback does. */
    function endlessRun() {
      const seen: AbortSignal[] = [];
      const run = vi.fn(async (_input: unknown, config: { signal: AbortSignal }) => {
        seen.push(config.signal);
        if (!config.signal.aborted)
          await new Promise((resolve) => config.signal.addEventListener("abort", resolve, { once: true }));
        return { ...(await fakeRun(true)({ messageText: "x" }, null)), error: String(config.signal.reason) };
      });
      return { seen, ...makeApp(run as never) };
    }
    const read = { messageId: "a1", text: "A long one." };

    afterEach(() => {
      vi.useRealTimers();
    });

    it("stops a read at once when its browser says so, though the connection still looks open", async () => {
      // Behind a port forward the closed connection reached the server nine minutes late.
      const { post, seen } = endlessRun();
      const stopped = await post("/sessions/s1/read-aloud", { ...read, readId: "mine" });
      await post("/sessions/s1/read-aloud", { ...read, readId: "phone" });
      expect((await post("/read-aloud/reads/mine/stop", {})).status).toBe(200);
      expect(seen[0]!.aborted).toBe(true);
      expect((await frames(stopped)).map((frame) => frame.type)).toEqual(["error"]);
      // The same message read on another device goes on.
      expect(seen[1]!.aborted).toBe(false);
    });

    it("doesn't start a read whose stop came first", async () => {
      const { post, seen } = endlessRun();
      await post("/read-aloud/reads/quick/stop", {});
      await post("/sessions/s1/read-aloud", { ...read, readId: "quick" });
      expect(seen[0]!.aborted).toBe(true);
    });

    it("ends a read whose browser went silent, and never one that keeps saying it listens", async () => {
      // A crashed tab or lost connection says nothing. A paused read keeps saying it is wanted, at
      // least once a minute even in a background tab.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const { post, seen } = endlessRun();
      await post("/sessions/s1/read-aloud", { ...read, readId: "paused" });
      await post("/sessions/s1/read-aloud", { ...read, readId: "crashed" });
      for (let minute = 0; minute < 10; minute++) {
        vi.advanceTimersByTime(60_000);
        await post("/read-aloud/reads/paused/listening", {});
      }
      expect(seen[0]!.aborted).toBe(false);
      expect(seen[1]!.aborted).toBe(true);
      vi.advanceTimersByTime(LISTENER_GONE_MS);
      expect(seen[0]!.aborted).toBe(true);
    });
  });

  it("explains where to add a key when none is set", async () => {
    mocks.apiKey = null;
    const { post, run } = makeApp();
    const res = await post("/sessions/s1/read-aloud", { messageId: "a1", text: "Hi" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("Settings > API Keys ");
    expect(run).not.toHaveBeenCalled();
  });

  it("reads Gemini's Leda by default when a Gemini key is set, and an OpenAI voice when one is picked", async () => {
    mocks.geminiApiKey = "gemini-key";
    const { api, post, run } = makeApp();
    expect(await (await api.request("/read-aloud/voices")).json()).toEqual({ geminiAvailable: true });

    const res = await post("/sessions/s1/read-aloud", {
      messageId: "a1",
      text: "Hi",
      voice: null,
      openAIVoice: "cedar",
    });
    expect((await frames(res))[0]).toMatchObject({ type: "piece", audio: "leda" });
    const [, config, settings] = run.mock.calls[0] as unknown as [
      unknown,
      { geminiApiKey?: string },
      ReadAloudSettings,
    ];
    expect(config.geminiApiKey).toBe("gemini-key");
    expect(settings.ttsModel).toBe("gemini-3.8-flash-tts");

    const picked = await post("/sessions/s1/read-aloud", { messageId: "a1", text: "Hi", voice: "coral" });
    expect((await frames(picked))[0]).toMatchObject({ type: "piece", audio: "coral" });
    expect((run.mock.calls[1] as unknown as [unknown, unknown, ReadAloudSettings])[2].ttsModel).toBe(
      "gpt-realtime-2.1-mini",
    );
  });

  it("falls back to the listener's OpenAI voice for a Gemini voice when there is no Gemini key", async () => {
    const { api, post } = makeApp();
    expect(await (await api.request("/read-aloud/voices")).json()).toEqual({ geminiAvailable: false });
    const res = await post("/sessions/s1/read-aloud", {
      messageId: "a1",
      text: "Hi",
      voice: "charon",
      openAIVoice: "ash",
    });
    expect((await frames(res))[0]).toMatchObject({ type: "piece", audio: "ash" });
    // Without either, Marin.
    const plain = await post("/sessions/s1/read-aloud", { messageId: "a2", text: "Hi" });
    expect((await frames(plain))[0]).toMatchObject({ type: "piece", audio: "marin" });
  });

  it("rejects voices it does not offer", async () => {
    const { post } = makeApp();
    expect((await post("/sessions/s1/read-aloud", { messageId: "a1", text: "Hi", voice: "nova" })).status).toBe(400);
    expect((await post("/sessions/s1/read-aloud", { messageId: "a1", text: "Hi", openAIVoice: "leda" })).status).toBe(
      400,
    );
  });

  it("rejects unknown sessions and missing text", async () => {
    const { post } = makeApp();
    expect((await post("/sessions/nope/read-aloud", { messageId: "a1", text: "Hi" })).status).toBe(404);
    expect((await post("/sessions/s1/read-aloud", { messageId: "a1", text: "   " })).status).toBe(400);
  });

  it("reports provider failures in the stream as a readable error and records them", async () => {
    const { post, records } = makeApp(fakeRun(true));
    const res = await post("/sessions/s1/read-aloud", { messageId: "a1", text: "Hi" });
    // The response has started by then, so the failure comes as the stream's last frame.
    expect(await frames(res)).toEqual([
      { type: "error", message: "Read aloud failed. OpenAI /audio/speech failed with 500: boom" },
    ]);
    const [summary] = await waitForRecords(records, 1);
    expect(summary.error).toContain("boom");
  });
});

describe("playing a message again", () => {
  it("sends the recorded audio for the same message, text and voice instead of making it again", async () => {
    const { post, run } = makeApp();
    const first = await post("/sessions/s1/read-aloud", { messageId: "a1", text: "Fixed it.", voice: "cedar" });
    const recordId = await recordIdOf(first);
    expect(recordId).toEqual(expect.any(String));

    const again = await post("/sessions/s1/read-aloud", { messageId: "a1", text: "Fixed it.", voice: "cedar" });
    // The saved whole-message audio comes as one piece; its length follows from its size.
    expect(await frames(again)).toEqual([
      { type: "piece", seconds: expect.any(Number), audio: "cedar" },
      { type: "done", recordId, cached: true },
    ]);
    expect(run).toHaveBeenCalledTimes(1);

    // Another voice is new audio.
    await post("/sessions/s1/read-aloud", { messageId: "a1", text: "Fixed it.", voice: "coral" });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("finds earlier audio after a restart, and never reuses a failed read", async () => {
    const failing = makeApp(fakeRun(true));
    // Each read is saved by the time its stream ends.
    await frames(await failing.post("/sessions/s1/read-aloud", { messageId: "a1", text: "Fixed it." }));
    const ok = makeApp();
    await frames(await ok.post("/sessions/s1/read-aloud", { messageId: "a1", text: "Fixed it." }));
    expect(ok.run).toHaveBeenCalledTimes(1);
    // A new store over the same folder stands in for a restarted server.
    const restarted = makeApp();
    const res = await restarted.post("/sessions/s1/read-aloud", { messageId: "a1", text: "Fixed it." });
    expect((await frames(res)).at(-1)).toMatchObject({ type: "done", cached: true });
    expect(restarted.run).not.toHaveBeenCalled();
  });

  it("keeps the browser's timing on the record", async () => {
    const { api, post } = makeApp();
    const res = await post("/sessions/s1/read-aloud", { messageId: "a1", text: "Fixed it." });
    const id = (await recordIdOf(res))!;
    const timing = { waitMs: 7012.4, downloadMs: 840, startMs: 120, cached: false };
    expect((await post(`/read-aloud/records/${id}/client-timing`, timing)).status).toBe(200);
    expect((await post(`/read-aloud/records/${id}/client-timing`, { waitMs: -1 })).status).toBe(400);
    expect((await post("/read-aloud/records/missing/client-timing", timing)).status).toBe(404);
    const detail = await (await api.request(`/read-aloud/records/${id}`)).json();
    expect(detail.record.clientTimings).toEqual([
      { at: expect.any(Number), waitMs: 7012, downloadMs: 840, startMs: 120, cached: false },
    ]);
  });
});

describe("read-aloud debug records", () => {
  it("shows a record's prompts, replays it with other settings and serves both audios", async () => {
    const { api, post, run, records } = makeApp();
    await post("/sessions/s1/read-aloud", { messageId: "a1", text: "Fixed it." });
    const [summary] = await waitForRecords(records, 1);

    const replayRes = await post(`/read-aloud/records/${summary.id}/replay`, {
      voice: "cedar",
      voiceStyle: "Speak quickly.",
      rewriteSystemPrompt: null,
    });
    expect(replayRes.status).toBe(200);
    const { record: replay } = await replayRes.json();
    // The replay reuses the recorded message and context, with the new settings.
    expect(run.mock.calls[1][0]).toEqual({
      messageText: "Fixed it.",
      conversationContext: expect.stringContaining("Please fix"),
      linkDetails: "",
    });
    expect(replay.trace.settings).toMatchObject({
      voice: "cedar",
      voiceStyle: "Speak quickly.",
      rewriteSystemPrompt: null,
    });

    const detail = await (await api.request(`/read-aloud/records/${summary.id}`)).json();
    expect(detail.record.trace.rewriteUserPrompt).toBe("<MESSAGE>\nFixed it.\n</MESSAGE>");
    expect(detail.replays.map((r: { id: string }) => r.id)).toEqual([replay.id]);
    expect(detail.voices).toContain("cedar");
    expect(detail.defaults.voice).toBe("leda");

    const audio = await api.request(`/read-aloud/records/${replay.id}/audio`);
    expect(new TextDecoder().decode(await audio.arrayBuffer())).toBe("cedar");
    // Replays stay inside their source in the list.
    expect(await records.listRecent()).toHaveLength(1);
  });

  it("rejects invalid replay settings and unknown or unsafe record ids", async () => {
    const { api, post, records } = makeApp();
    await post("/sessions/s1/read-aloud", { messageId: "a1", text: "Fixed it." });
    const [summary] = await waitForRecords(records, 1);
    expect((await post(`/read-aloud/records/${summary.id}/replay`, { voice: "  " })).status).toBe(400);
    expect((await post(`/read-aloud/records/${summary.id}/replay`, { rewriteSystemPrompt: "" })).status).toBe(400);
    // A Gemini replay needs the Gemini key.
    const gemini = await post(`/read-aloud/records/${summary.id}/replay`, {
      ttsModel: "gemini-3.8-flash-tts",
      voice: "leda",
    });
    expect(gemini.status).toBe(400);
    expect((await gemini.json()).error).toContain("Gemini API key");
    expect((await api.request("/read-aloud/records/missing")).status).toBe(404);
    expect((await api.request("/read-aloud/records/..%2F..%2Fetc/audio")).status).toBe(404);
  });
});
