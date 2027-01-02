// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  READ_ALOUD_LISTENING_INTERVAL_MS,
  READ_ALOUD_STREAM_CONTENT_TYPE,
  encodeReadAloudFrame,
} from "../shared/read-aloud-stream.js";

const input = { sessionId: "s1", messageId: "m1", text: "Hello there.", historyIndex: 4 };

/** A fetch whose responses the test releases, to observe the "preparing" state in between. */
function deferredFetch() {
  const responders: Array<(res: Response) => void> = [];
  const fetchMock = vi.fn(
    (_url: string, _init: RequestInit) => new Promise<Response>((resolve) => responders.push(resolve)),
  );
  vi.stubGlobal("fetch", fetchMock);
  // The body is read after the response resolves, so let it arrive before the test looks.
  const respond = (res: Response) =>
    act(async () => {
      responders.shift()!(res);
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    });
  return { fetchMock, respond };
}

/** A streamed read (shared/read-aloud-stream.ts): pieces of the given lengths, then done. */
const mp3 = (...seconds: number[]) => {
  const pieces = (seconds.length ? seconds : [60]).map((length) =>
    encodeReadAloudFrame({ type: "piece", seconds: length, mp3: new TextEncoder().encode(`mp3-${length}`) }),
  );
  // No record id, so no timing report joins the requests these tests count.
  const done = encodeReadAloudFrame({ type: "done", recordId: null, cached: false });
  const frames = [...pieces, done];
  const body = new Uint8Array(frames.reduce((total, frame) => total + frame.length, 0));
  frames.reduce((offset, frame) => (body.set(frame, offset), offset + frame.length), 0);
  return new Response(body, { headers: { "Content-Type": READ_ALOUD_STREAM_CONTENT_TYPE } });
};

/** A read whose frames the test sends one by one. */
function controlledRead() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
  const send = (frame: Parameters<typeof encodeReadAloudFrame>[0]) =>
    act(async () => {
      controller.enqueue(encodeReadAloudFrame(frame));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  return {
    response: new Response(body, { headers: { "Content-Type": READ_ALOUD_STREAM_CONTENT_TYPE } }),
    piece: (seconds: number) => send({ type: "piece", seconds, mp3: new TextEncoder().encode(`mp3-${seconds}`) }),
    done: () => send({ type: "done", recordId: "rec-1", cached: false }),
    fail: (message: string) => send({ type: "error", message }),
  };
}

let srcAtPlay: string[];
let player: typeof import("./read-aloud-player.js");

beforeEach(async () => {
  // Fresh module per test: the player keeps one audio element and the loaded preferences.
  vi.resetModules();
  localStorage.clear();
  srcAtPlay = [];
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
    srcAtPlay.push(this.src);
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  let blobCount = 0;
  URL.createObjectURL = vi.fn(() => `blob:reply-audio-${++blobCount}`);
  URL.revokeObjectURL = vi.fn();
  player = await import("./read-aloud-player.js");
});

afterEach(() => {
  act(() => player.stopReadAloud());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function lastAudio(): HTMLAudioElement {
  const calls = vi.mocked(HTMLMediaElement.prototype.play).mock.contexts;
  return calls.at(-1) as HTMLAudioElement;
}

describe("read-aloud player", () => {
  it("unlocks audio in the tap, then plays the reply's audio in the saved voice", async () => {
    const { fetchMock, respond } = deferredFetch();
    const { result } = renderHook(() => player.useReadAloudState("m1"));

    act(() => player.startReadAloud(input));

    // iOS only allows audio started inside the tap, so a silent clip plays right away.
    expect(srcAtPlay).toHaveLength(1);
    expect(srcAtPlay[0]).toMatch(/^data:audio\/wav;base64,/);
    expect(result.current?.status).toBe("preparing");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/sessions/s1/read-aloud");
    expect(JSON.parse(String(init.body))).toEqual({
      readId: expect.any(String),
      messageId: "m1",
      text: "Hello there.",
      historyIndex: 4,
      // No voice picked yet: the server reads Leda, or the OpenAI voice without a Gemini key.
      voice: null,
      openAIVoice: "marin",
    });

    await respond(mp3());

    expect(srcAtPlay[1]).toBe("blob:reply-audio-1");
    expect(result.current?.status).toBe("ready");
  });

  describe("telling the server when a read being made is no longer wanted", () => {
    // Closing the connection alone reached the server nine minutes late behind a port forward, and it
    // went on making paid audio. Every read of these tests is still being made: its piece has come,
    // its end has not.
    async function readBeingMade() {
      const { fetchMock, respond } = deferredFetch();
      act(() => player.startReadAloud(input));
      const read = controlledRead();
      await respond(read.response);
      await read.piece(40);
      const { readId } = JSON.parse(String(fetchMock.mock.calls[0]![1].body));
      const told = (what: string) =>
        fetchMock.mock.calls.filter(([url]) => url === `/api/read-aloud/reads/${readId}/${what}`);
      return { read, told };
    }

    it.each<[string, () => void]>([
      ["the player is closed", () => player.stopReadAloud()],
      ["another message is read", () => player.startReadAloud({ ...input, messageId: "m2" })],
      ["the voice changes", () => player.setReadAloudVoice("cedar")],
      ["the tab closes", () => window.dispatchEvent(new Event("pagehide"))],
    ])("says at once that it stopped when %s", async (_how, leave) => {
      const { told } = await readBeingMade();
      act(leave);
      expect(told("stop")).toHaveLength(1);
      // Sent even while the page is closing.
      expect(told("stop")[0]![1]).toMatchObject({ method: "POST", keepalive: true });
    });

    it("keeps saying that it listens, also while paused, until the read is made", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      try {
        const { read, told } = await readBeingMade();
        act(() => player.toggleReadAloudPause());
        vi.advanceTimersByTime(3 * READ_ALOUD_LISTENING_INTERVAL_MS);
        expect(told("listening")).toHaveLength(3);
        expect(told("stop")).toHaveLength(0);

        await read.done();
        vi.advanceTimersByTime(3 * READ_ALOUD_LISTENING_INTERVAL_MS);
        expect(told("listening")).toHaveLength(3);
        // Nothing is being made any more, so closing the player has nothing to stop.
        act(() => player.stopReadAloud());
        expect(told("stop")).toHaveLength(0);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("stop cancels a reply still being prepared", async () => {
    const { fetchMock, respond } = deferredFetch();
    const { result } = renderHook(() => player.useReadAloudState("m1"));

    act(() => player.startReadAloud(input));
    act(() => player.stopReadAloud());

    expect((fetchMock.mock.calls[0][1].signal as AbortSignal).aborted).toBe(true);
    expect(result.current).toBeNull();
    await respond(mp3());
    expect(srcAtPlay).toHaveLength(1);
    expect(result.current).toBeNull();
  });

  it("shows the server's error on the message", async () => {
    const { respond } = deferredFetch();
    const { result } = renderHook(() => player.useReadAloudState("m1"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    act(() => player.startReadAloud(input));
    await respond(Response.json({ error: "Read aloud failed. quota" }, { status: 502 }));

    expect(result.current).toEqual({
      messageId: "m1",
      sessionId: "s1",
      status: "error",
      error: "Read aloud failed. quota",
    });
  });

  it("keeps the player open at the end so the reply can be played again", async () => {
    const { respond } = deferredFetch();
    const { result } = renderHook(() => player.useCurrentReadAloud());
    act(() => player.startReadAloud(input));
    await respond(mp3());

    act(() => {
      lastAudio().dispatchEvent(new Event("ended"));
    });
    expect(result.current?.status).toBe("ready");

    act(() => player.stopReadAloud());
    expect(result.current).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:reply-audio-1");
  });

  it("seeks, skips 5 seconds within the audio, and applies the speed", async () => {
    const { respond } = deferredFetch();
    act(() => player.startReadAloud(input));
    await respond(mp3(60));
    const audio = lastAudio();

    act(() => player.seekReadAloud(30));
    expect(audio.currentTime).toBe(30);
    act(() => player.skipReadAloud(1));
    expect(audio.currentTime).toBe(35);
    act(() => player.skipReadAloud(-1));
    act(() => player.skipReadAloud(-1));
    expect(audio.currentTime).toBe(25);
    act(() => player.seekReadAloud(90));
    expect(audio.currentTime).toBe(60);

    act(() => player.setReadAloudPlaybackRate(1.5));
    expect(audio.playbackRate).toBe(1.5);
  });

  it("starts playing the first piece while the rest is still being made, then plays the pieces back to back", async () => {
    // The point of streaming: audio starts with the first piece instead of after the whole message.
    const { respond } = deferredFetch();
    const read = controlledRead();
    const state = renderHook(() => player.useReadAloudState("m1"));
    const playback = renderHook(() => player.useReadAloudPlayback());
    act(() => player.startReadAloud(input));
    await respond(read.response);
    expect(state.result.current?.status).toBe("preparing");

    await read.piece(2);
    expect(state.result.current?.status).toBe("ready");
    expect(srcAtPlay.at(-1)).toBe("blob:reply-audio-1");
    // The seek bar covers what has arrived so far.
    expect(playback.result.current.duration).toBe(2);

    await read.piece(3);
    expect(playback.result.current.duration).toBe(5);
    const audio = lastAudio();
    act(() => {
      audio.dispatchEvent(new Event("ended"));
    });
    await vi.waitFor(() => expect(srcAtPlay.at(-1)).toBe("blob:reply-audio-2"));
    audio.currentTime = 1;
    act(() => {
      audio.dispatchEvent(new Event("timeupdate"));
    });
    // Two seconds of the first piece plus one of the second.
    expect(playback.result.current.currentTime).toBe(3);
    // When the read is complete, the browser's timing goes to its debug record.
    const fetchMock = vi.mocked(fetch);
    await read.done();
    await vi.waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => url === "/api/read-aloud/records/rec-1/client-timing")).toBe(true),
    );
  });

  it("waits at the end of a piece for the next one, and goes on by itself when it arrives", async () => {
    const { respond } = deferredFetch();
    const read = controlledRead();
    const playback = renderHook(() => player.useReadAloudPlayback());
    act(() => player.startReadAloud(input));
    await respond(read.response);
    await read.piece(2);
    act(() => {
      lastAudio().dispatchEvent(new Event("ended"));
    });
    // Still counts as playing, not paused, while the next piece is on its way.
    expect(playback.result.current.paused).toBe(false);
    await read.piece(4);
    await vi.waitFor(() => expect(srcAtPlay.at(-1)).toBe("blob:reply-audio-2"));
    await read.done();
  });

  describe("voice input", () => {
    // Read aloud talks over a dictation, so voice input pauses it, and it does not resume when
    // the dictation ends: by then the listener usually no longer wants that message (Jiayi, Nov 16).

    it("pauses a playing read for good, and lets voiceback replace it once recording ends", async () => {
      const { respond } = deferredFetch();
      act(() => player.startReadAloud(input));
      await respond(mp3(60));
      const audio = lastAudio();
      Object.defineProperty(audio, "paused", { configurable: true, value: false });
      const plays = srcAtPlay.length;

      let release = () => {};
      act(() => void (release = player.holdReadAloudForVoiceInput()));
      expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
      Object.defineProperty(audio, "paused", { configurable: true, value: true });
      // Nothing starts by itself while recording.
      expect(player.mayStartReadAloud()).toBe(false);

      act(() => release());
      expect(srcAtPlay).toHaveLength(plays);
      expect(player.isReadAloudPausedForVoiceInput()).toBe(true);
      // The paused read no longer holds back voiceback's next arrival.
      expect(player.mayStartReadAloud()).toBe(true);

      // Played again by hand, it is the listener's read again.
      act(() => player.toggleReadAloudPause());
      expect(srcAtPlay).toHaveLength(plays + 1);
      expect(player.isReadAloudPausedForVoiceInput()).toBe(false);
      expect(player.mayStartReadAloud()).toBe(false);
    });

    it("starts a read still being prepared paused, to be played by hand", async () => {
      const { respond } = deferredFetch();
      const state = renderHook(() => player.useReadAloudState("m1"));
      const playback = renderHook(() => player.useReadAloudPlayback());
      act(() => player.startReadAloud(input));
      let release = () => {};
      act(() => void (release = player.holdReadAloudForVoiceInput()));
      await respond(mp3(10));
      act(() => release());

      // The audio is loaded and the player shows it, but only the tap's silent unlock has played.
      expect(state.result.current?.status).toBe("ready");
      expect(lastAudio().src).toBe("blob:reply-audio-1");
      expect(srcAtPlay.filter((src) => src.startsWith("blob:"))).toEqual([]);
      expect(playback.result.current.paused).toBe(true);

      act(() => player.toggleReadAloudPause());
      expect(srcAtPlay.at(-1)).toBe("blob:reply-audio-1");
    });

    it("keeps a read waiting for its next piece from going on when it arrives", async () => {
      const { respond } = deferredFetch();
      const read = controlledRead();
      const playback = renderHook(() => player.useReadAloudPlayback());
      act(() => player.startReadAloud(input));
      await respond(read.response);
      await read.piece(2);
      act(() => {
        lastAudio().dispatchEvent(new Event("ended"));
      });
      act(() => void player.holdReadAloudForVoiceInput()());
      expect(playback.result.current.paused).toBe(true);

      await read.piece(4);
      expect(srcAtPlay.at(-1)).toBe("blob:reply-audio-1");
      await read.done();
    });

    it("leaves a read the user paused alone", async () => {
      const { respond } = deferredFetch();
      act(() => player.startReadAloud(input));
      await respond(mp3(60));
      // jsdom's audio reports paused: as if the user had paused it.
      act(() => void player.holdReadAloudForVoiceInput()());
      expect(player.isReadAloudPausedForVoiceInput()).toBe(false);
      expect(player.mayStartReadAloud()).toBe(false);
    });
  });

  it("seeks across pieces, within the audio received so far", async () => {
    const { respond } = deferredFetch();
    act(() => player.startReadAloud(input));
    await respond(mp3(10, 20, 30));
    const audio = lastAudio();

    act(() => player.seekReadAloud(15));
    expect(audio.src).toBe("blob:reply-audio-2");
    await act(async () => {
      audio.dispatchEvent(new Event("loadedmetadata"));
    });
    expect(audio.currentTime).toBe(5);
    act(() => player.seekReadAloud(500));
    await act(async () => {
      audio.dispatchEvent(new Event("loadedmetadata"));
    });
    expect(audio.src).toBe("blob:reply-audio-3");
    expect(audio.currentTime).toBe(30);
  });

  it("plays what arrived when a read fails midway, then shows the error", async () => {
    const { respond } = deferredFetch();
    const read = controlledRead();
    const { result } = renderHook(() => player.useReadAloudState("m1"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    act(() => player.startReadAloud(input));
    await respond(read.response);
    await read.piece(2);
    await read.fail("Read aloud failed. quota");
    expect(result.current?.status).toBe("ready");
    act(() => {
      lastAudio().dispatchEvent(new Event("ended"));
    });
    await vi.waitFor(() =>
      expect(result.current).toMatchObject({ status: "error", error: "Read aloud failed. quota" }),
    );
  });

  it("remembers voice and speed for the next visit", async () => {
    act(() => {
      player.setReadAloudVoice("ash");
      player.setReadAloudPlaybackRate(1.25);
    });
    vi.resetModules();
    const reloaded = await import("./read-aloud-player.js");
    const { result } = renderHook(() => reloaded.useReadAloudPreferences());
    expect(result.current).toEqual({ voice: "ash", openAIVoice: "ash", playbackRate: 1.25 });
  });

  it("keeps the OpenAI voice when a Gemini voice is picked, for reads without a Gemini key", () => {
    act(() => {
      player.setReadAloudVoice("cedar");
      player.setReadAloudVoice("charon");
    });
    const { result } = renderHook(() => player.useReadAloudPreferences());
    expect(result.current).toMatchObject({ voice: "charon", openAIVoice: "cedar" });
  });

  it("moves to Gemini's default voice from a voice saved before Gemini voices, keeping it for OpenAI", async () => {
    // Jiayi asked for Gemini by default, so an OpenAI voice saved earlier (often just with a speed
    // change) no longer picks the voice; it stays the one read when there is no Gemini key.
    localStorage.setItem("cc-read-aloud-preferences", JSON.stringify({ voice: "cedar", playbackRate: 1.5 }));
    vi.resetModules();
    const reloaded = await import("./read-aloud-player.js");
    const { result } = renderHook(() => reloaded.useReadAloudPreferences());
    expect(result.current).toEqual({ voice: null, openAIVoice: "cedar", playbackRate: 1.5 });
    expect(reloaded.currentReadAloudVoice(result.current, null)).toBe("leda");
    expect(reloaded.currentReadAloudVoice(result.current, false)).toBe("cedar");
  });

  it("changing the voice reads the same message again from the same point", async () => {
    const { fetchMock, respond } = deferredFetch();
    act(() => player.startReadAloud(input));
    await respond(mp3(40));
    const audio = lastAudio();
    audio.currentTime = 10;

    act(() => player.setReadAloudVoice("cedar"));
    expect(JSON.parse(String(fetchMock.mock.calls[1][1].body)).voice).toBe("cedar");
    await respond(mp3(40));
    audio.currentTime = 0;
    // The new audio resumes a quarter of the way in, once its length is known.
    await act(async () => {
      audio.dispatchEvent(new Event("loadedmetadata"));
    });
    expect(audio.currentTime).toBe(10);
    expect(srcAtPlay.at(-1)).toBe("blob:reply-audio-2");
  });

  it("changing the voice in a later piece tells the server where listening resumes", async () => {
    // The server makes later pieces only as playback needs them, counted from where it resumes.
    const { fetchMock, respond } = deferredFetch();
    act(() => player.startReadAloud(input));
    await respond(mp3(10, 40));
    act(() => player.seekReadAloud(20));

    act(() => player.setReadAloudVoice("cedar"));
    expect(JSON.parse(String(fetchMock.mock.calls[1][1].body))).toMatchObject({ voice: "cedar", startPiece: 1 });
  });

  it("changing the voice after the end reads the message again from the start", async () => {
    const { respond } = deferredFetch();
    act(() => player.startReadAloud(input));
    await respond(mp3(40));
    const audio = lastAudio();
    Object.defineProperty(audio, "ended", { configurable: true, value: true });
    audio.currentTime = 40;

    act(() => player.setReadAloudVoice("coral"));
    await respond(mp3());
    // No resume point to wait for: the new audio plays right away, from the start.
    expect(srcAtPlay.at(-1)).toBe("blob:reply-audio-2");
  });

  it("tells voiceback when a message is read to its end, and starts nothing else until then", async () => {
    // Voiceback reads the next waiting reply only once nothing is being read.
    const { respond } = deferredFetch();
    const ended = vi.fn();
    player.onReadAloudEnd(ended);
    expect(player.mayStartReadAloud()).toBe(true);

    act(() => player.startReadAloud(input));
    expect(player.mayStartReadAloud()).toBe(false);
    await respond(mp3(10));
    const audio = lastAudio();
    Object.defineProperty(audio, "ended", { configurable: true, value: true });
    act(() => {
      audio.dispatchEvent(new Event("ended"));
    });

    expect(ended).toHaveBeenCalledWith("m1");
    expect(player.mayStartReadAloud()).toBe(true);
  });

  it("does not report a stopped read as read to its end", async () => {
    const { respond } = deferredFetch();
    const ended = vi.fn();
    player.onReadAloudEnd(ended);
    act(() => player.startReadAloud(input));
    await respond(mp3(10));
    act(() => player.stopReadAloud());
    expect(ended).not.toHaveBeenCalled();
    expect(player.mayStartReadAloud()).toBe(true);
  });

  it("unlocks audio from a tap for reads started later, but never cuts off a read", async () => {
    act(() => void player.unlockReadAloudAudio());
    expect(srcAtPlay).toHaveLength(1);
    expect(srcAtPlay[0]).toMatch(/^data:audio\/wav;base64,/);

    const { respond } = deferredFetch();
    act(() => player.startReadAloud(input));
    await respond(mp3());
    const plays = srcAtPlay.length;
    act(() => void player.unlockReadAloudAudio());
    expect(srcAtPlay).toHaveLength(plays);
  });

  it("tells the server when the text is only a selected passage", async () => {
    // Other parts, such as a draft card, are whole in themselves and are read as messages are.
    const { fetchMock, respond } = deferredFetch();
    act(() => player.startReadAloud({ ...input, part: player.READ_ALOUD_PASSAGE }));
    await respond(mp3());
    act(() => player.startReadAloud({ ...input, part: "draft:Update" }));
    const reads = fetchMock.mock.calls.filter(([url]) => url.endsWith("/read-aloud"));
    expect(reads.map(([, init]) => JSON.parse(String(init.body)).passage)).toEqual([true, undefined]);
  });

  it("reading another message replaces the current one", async () => {
    const { respond } = deferredFetch();
    const first = renderHook(() => player.useReadAloudState("m1"));
    const second = renderHook(() => player.useReadAloudState("m2"));

    act(() => player.startReadAloud(input));
    await respond(mp3());
    act(() => player.startReadAloud({ ...input, messageId: "m2" }));

    expect(first.result.current).toBeNull();
    expect(second.result.current?.status).toBe("preparing");
  });

  it("plays a deck slide by slide: each slide's narration, the next fetched ahead, moving on when one ends", async () => {
    // Playing a deck reads one slide at a time, from its notes, and turns to the next slide when the
    // audio ends; the following slide's audio is asked for while the current one plays.
    const { fetchMock, respond } = deferredFetch();
    const { result } = renderHook(() => player.useReadAloudState("deck"));
    const deck = {
      sessionId: "s1",
      messageId: "deck",
      title: "Deck",
      slides: [
        { narration: "Intro script.", shown: "# Deck" },
        { narration: "Second script.", shown: "## Two" },
        { narration: "## Three", shown: "## Three" },
      ],
    };
    const body = (call: number) => JSON.parse(String(fetchMock.mock.calls[call][1].body));

    act(() => player.playDeck(deck, 0));
    expect(result.current).toMatchObject({ status: "preparing", slide: { index: 0, count: 3 } });
    expect(body(0)).toMatchObject({ messageId: "deck", text: "Intro script.", slide: { shown: "# Deck" } });

    await respond(mp3());
    expect(result.current).toMatchObject({ status: "ready", slide: { index: 0 } });
    // The second slide is being prepared ahead.
    expect(body(1)).toMatchObject({ text: "Second script.", slide: { shown: "## Two" } });
    await respond(mp3());

    act(() => {
      lastAudio().dispatchEvent(new Event("ended"));
    });
    // Its audio was already there: no new request for slide two, which now plays.
    await vi.waitFor(() => expect(result.current).toMatchObject({ status: "ready", slide: { index: 1 } }));
    expect(srcAtPlay.at(-1)).toBe("blob:reply-audio-2");
    expect(body(2)).toMatchObject({ text: "## Three" });

    // Going back plays slide one again from its saved audio.
    act(() => player.goToPlayedSlide(0));
    await vi.waitFor(() => expect(result.current).toMatchObject({ status: "ready", slide: { index: 0 } }));
    expect(fetchMock).toHaveBeenCalledTimes(3);

    act(() => player.stopReadAloud());
    expect(result.current).toBeNull();
    expect((fetchMock.mock.calls[2][1].signal as AbortSignal).aborted).toBe(true);
  });

  it("stays on the last slide when the deck ends", async () => {
    const { respond } = deferredFetch();
    const { result } = renderHook(() => player.useReadAloudState("deck"));
    act(() =>
      player.playDeck(
        { sessionId: "s1", messageId: "deck", title: "Deck", slides: [{ narration: "a", shown: "a" }] },
        0,
      ),
    );
    await respond(mp3());
    act(() => {
      lastAudio().dispatchEvent(new Event("ended"));
    });
    expect(result.current).toMatchObject({ status: "ready", slide: { index: 0, count: 1 } });
  });
});
