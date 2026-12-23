import { afterEach, describe, expect, it, vi } from "vitest";
import { SpeechJob, speechWeight, type SpeechLatency } from "./read-aloud-speech.js";

/** One second of 24 kHz 16-bit silence. */
const SECOND_OF_PCM = new Uint8Array(24_000 * 2);
/** OpenAI Realtime's usual speed: a short piece's request is repeated after the 5-second minimum. */
const OPENAI: SpeechLatency = { baseMs: 1_400, msPerChar: 6 };
const GEMINI: SpeechLatency = { baseMs: 1_600, msPerChar: 13 };

function pcmSeconds(seconds: number): Uint8Array {
  return new Uint8Array(SECOND_OF_PCM.length * seconds);
}

/** `voice` seconds of sound, then `silence` seconds of near silence, as a voice really leaves it. */
function spokenPcm(voice: number, silence: number): Uint8Array {
  const samples = new Int16Array((voice + silence) * 24_000).fill(9_000, 0, voice * 24_000).fill(40, voice * 24_000);
  return new Uint8Array(samples.buffer);
}

/** Speech requests the test answers by hand, in any order. */
function manualSpeech() {
  const calls: Array<{
    text: string;
    signal: AbortSignal;
    resolve: (pcm: Uint8Array) => void;
    reject: (error: Error) => void;
  }> = [];
  const fetchPcm = vi.fn(
    (text: string, signal: AbortSignal) =>
      new Promise<Uint8Array>((resolve, reject) => {
        calls.push({ text, signal, resolve, reject });
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  );
  return { calls, fetchPcm };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("SpeechJob", () => {
  it("asks for each piece twice, takes the first answer and cancels the other", async () => {
    // About one speech request in four streams far slower than real time.
    const { calls, fetchPcm } = manualSpeech();
    const job = new SpeechJob(fetchPcm, { latency: OPENAI });
    job.add("Hello.");
    expect(calls.map((call) => call.text)).toEqual(["Hello.", "Hello."]);

    calls[1].resolve(SECOND_OF_PCM);
    const audio = await job.finish();

    expect(calls[0].signal.aborted).toBe(true);
    expect(audio[0]).toBe(0xff);
    expect(job.requests).toBe(2);
  });

  it("asks again every 5 seconds while no answer has come, up to four requests", async () => {
    // Only intervals: encoding yields with setImmediate, which must keep running.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { calls, fetchPcm } = manualSpeech();
    const job = new SpeechJob(fetchPcm, { latency: OPENAI });
    job.add("Slow piece.");
    await vi.advanceTimersByTimeAsync(4_999);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toHaveLength(4);

    calls[3].resolve(SECOND_OF_PCM);
    await job.finish();
    expect(calls.slice(0, 3).every((call) => call.signal.aborted)).toBe(true);
  });

  it("waits longer before asking again for a long piece, and can start with one request", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { calls, fetchPcm } = manualSpeech();
    const job = new SpeechJob(fetchPcm, { latency: OPENAI, initialRequests: 1 });
    job.add("x".repeat(1000)); // usually 7.4 s, so 14.8 s between requests
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(14_799);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    calls[0].resolve(SECOND_OF_PCM);
    await job.finish();
  });

  it("counts Chinese as longer to say when judging a request slow", async () => {
    // 400 Chinese characters weigh 1,200 letters: Gemini usually takes 1.6 + 15.6 s, so 34.4 s before asking again.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { calls, fetchPcm } = manualSpeech();
    const job = new SpeechJob(fetchPcm, { latency: GEMINI, initialRequests: 1 });
    job.add("字".repeat(400));
    await vi.advanceTimersByTimeAsync(34_399);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    calls[0].resolve(SECOND_OF_PCM);
    await job.finish();
    expect(speechWeight("Hi 你好")).toBe(9);
  });

  it("joins pieces in text order whatever order they arrive in", async () => {
    const { calls, fetchPcm } = manualSpeech();
    const job = new SpeechJob(fetchPcm, { latency: OPENAI });
    job.add("First.");
    job.add("Second.");
    // Second piece (calls 2-3) answers first with two seconds, first piece with one.
    calls[2].resolve(new Uint8Array(SECOND_OF_PCM.length * 2));
    calls[0].resolve(SECOND_OF_PCM);
    const audio = await job.finish();
    // Three seconds at 48 kbps is about 18 KB.
    expect(audio.length).toBeGreaterThan(16_000);
    expect(audio.length).toBeLessThan(20_000);
    expect(job.pieces).toBe(2);
  });

  it("leaves the asked-for pause between two pieces, counting the silence the voice left itself", async () => {
    // Gemini ends a piece on its last word, so the next one started on top of it.
    const { calls, fetchPcm } = manualSpeech();
    const seconds: number[] = [];
    const job = new SpeechJob(fetchPcm, {
      latency: GEMINI,
      initialRequests: 1,
      onSegment: (segment) => seconds.push(segment.seconds),
    });
    job.add("Ends on its last word.", 1);
    job.add("Ends with a pause of its own.", 1);
    job.add("Cut inside a sentence.", 0);
    calls[0].resolve(spokenPcm(2, 0));
    calls[1].resolve(spokenPcm(2, 0.4));
    calls[2].resolve(spokenPcm(2, 0));
    await job.finish();
    expect(seconds).toEqual([3, 3, 2]);
  });

  it("retries a piece whose requests both failed, then gives up with the error", async () => {
    const { calls, fetchPcm } = manualSpeech();
    const job = new SpeechJob(fetchPcm, { latency: OPENAI });
    job.add("Unlucky.");
    calls[0].reject(new Error("OpenAI /audio/speech failed with 500"));
    calls[1].reject(new Error("OpenAI /audio/speech failed with 500"));
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    calls[2].reject(new Error("OpenAI /audio/speech failed with 502"));
    await vi.waitFor(() => expect(calls).toHaveLength(4));
    calls[3].reject(new Error("OpenAI /audio/speech failed with 503"));
    await expect(job.finish()).rejects.toThrow("failed with 503");
  });

  it("cancels every request when the caller gives up", async () => {
    const { calls, fetchPcm } = manualSpeech();
    const caller = new AbortController();
    const job = new SpeechJob(fetchPcm, { latency: OPENAI, signal: caller.signal });
    job.add("One.");
    job.add("Two.");
    caller.abort();
    await expect(job.finish()).rejects.toThrow("aborted");
    expect(calls.every((call) => call.signal.aborted)).toBe(true);
  });

  describe("while someone listens", () => {
    // Only timers and the clock: encoding yields with setImmediate, which must keep running.
    const fakeClock = () =>
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    /** Usually 1 s, so a request counts as slow after the 5-second minimum: a piece is asked for 1 + 5 + 2 s (delivery) before it plays. */
    const STEADY: SpeechLatency = { baseMs: 1_000, msPerChar: 0 };
    /** About 20 s of speech at 17 letters a second. */
    const TWENTY_SECONDS_OF_TEXT = "x".repeat(340);
    /** Lets encoding (setImmediate, not faked) run until `count` pieces have been handed over, without moving the fake clock. */
    async function untilHandedOver(segments: unknown[], count: number) {
      while (segments.length < count) await new Promise((resolve) => setImmediate(resolve));
    }

    it("asks for each later piece only when playback at double speed could otherwise catch up with it", async () => {
      fakeClock();
      const { calls, fetchPcm } = manualSpeech();
      const segments: unknown[] = [];
      const job = new SpeechJob(fetchPcm, {
        latency: STEADY,
        initialRequests: 1,
        playback: { fromPiece: 0 },
        onSegment: (segment) => segments.push(segment),
      });
      for (let i = 0; i < 3; i++) job.add(TWENTY_SECONDS_OF_TEXT);
      expect(calls).toHaveLength(1);

      // The first piece is ready after 1 s and plays at once; at 2x its 20 s end at 11 s, so the
      // second piece is asked for 8 s before that.
      await vi.advanceTimersByTimeAsync(1_000);
      calls[0].resolve(pcmSeconds(20));
      await untilHandedOver(segments, 1);
      await vi.advanceTimersByTimeAsync(1_999);
      expect(calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toHaveLength(2);

      // The second piece plays from 11 s to 21 s, so the third is asked for at 13 s.
      await vi.advanceTimersByTimeAsync(1_000);
      calls[1].resolve(pcmSeconds(20));
      await untilHandedOver(segments, 2);
      await vi.advanceTimersByTimeAsync(8_999);
      expect(calls).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toHaveLength(3);
      calls[2].resolve(pcmSeconds(20));
      await job.finish();
      expect(job.requests).toBe(3);
    });

    it("asks at once for everything up to where listening starts, then paces from there", async () => {
      // A voice change resumes in the middle of the read: that piece is needed now.
      fakeClock();
      const { calls, fetchPcm } = manualSpeech();
      const segments: unknown[] = [];
      const job = new SpeechJob(fetchPcm, {
        latency: STEADY,
        initialRequests: 1,
        playback: { fromPiece: 1 },
        onSegment: (segment) => segments.push(segment),
      });
      for (let i = 0; i < 3; i++) job.add(TWENTY_SECONDS_OF_TEXT);
      expect(calls).toHaveLength(2);
      calls[0].resolve(pcmSeconds(20));
      calls[1].resolve(pcmSeconds(20));
      await untilHandedOver(segments, 2);
      // Playback started with the second piece (at 0 s), so the third is due at 10 s and asked for at 2 s.
      await vi.advanceTimersByTimeAsync(1_999);
      expect(calls).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toHaveLength(3);
      calls[2].resolve(pcmSeconds(20));
      await job.finish();
    });

    it("never asks for the pieces after the listener stops", async () => {
      fakeClock();
      const { calls, fetchPcm } = manualSpeech();
      const caller = new AbortController();
      const segments: unknown[] = [];
      const job = new SpeechJob(fetchPcm, {
        latency: STEADY,
        initialRequests: 1,
        signal: caller.signal,
        playback: { fromPiece: 0 },
        onSegment: (segment) => segments.push(segment),
      });
      for (let i = 0; i < 4; i++) job.add(TWENTY_SECONDS_OF_TEXT);
      calls[0].resolve(pcmSeconds(20));
      await untilHandedOver(segments, 1);
      caller.abort();
      await expect(job.finish()).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(calls).toHaveLength(1);
    });
  });
});
