import { Hono } from "hono";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ImageStore } from "./image-store.js";
import { createTranscriptionRoutes } from "./routes/transcription.js";
import type { RouteContext } from "./routes/context.js";
import { _setTranscriptionRecordingRootForTest } from "./transcription-recordings.js";
import { _resetTranscriptionLogForTest, getTranscriptionLogIndex } from "./transcription-enhancer.js";
import { screenshotsInTime } from "./transcription-screenshots.js";
import * as settingsManager from "./settings-manager.js";

vi.mock("./settings-manager.js", () => ({
  getSettings: vi.fn(),
  GPT_TRANSCRIBE_STT_MODEL: "gpt-transcribe",
}));
vi.mock("./session-names.js", () => ({
  getName: vi.fn(),
  getAllNames: () => ({}),
}));
vi.mock("./quest-store.js", () => ({ listQuests: vi.fn(async () => []) }));
vi.mock("./tree-group-store.js", () => ({
  getState: async () => ({ groups: [], assignments: {} }),
}));

// Screenshots attached to the message being dictated go to the cleanup model as context. Real route,
// image store and image conversion over a temporary folder; the provider is a mocked fetch.

type ContentPart = { type: string; text?: string; image_url?: { url: string } };

let app: Hono;
let root: string;
/** What the cleanup requests carried as the user message, in order. */
let cleanupContents: Array<string | ContentPart[]>;
/** Answers each cleanup request; set by a test to refuse pictures. */
let answerCleanup: (content: string | ContentPart[]) => Response;

const cleaned = () =>
  Response.json({
    choices: [{ message: { content: "Cleaned." }, finish_reason: "stop" }],
  });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "transcription-screenshots-"));
  _setTranscriptionRecordingRootForTest(join(root, "recordings"));
  _resetTranscriptionLogForTest();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  cleanupContents = [];
  answerCleanup = cleaned;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      if (!url.endsWith("/chat/completions")) return Response.json({ text: "raw speech" });
      const content = JSON.parse(String(init.body)).messages[1].content;
      cleanupContents.push(content);
      return answerCleanup(content);
    }),
  );
  setEnhancement(true);
  const session = { id: "s1", state: {}, messageHistory: [], taskHistory: [] };
  app = new Hono();
  app.route(
    "/api",
    createTranscriptionRoutes({
      launcher: {
        listSessions: () => [{ sessionId: "s1" }],
        getSession: () => ({}),
        getMemorySessionSpaceSlug: () => "work",
        getSessionNum: () => undefined,
      },
      wsBridge: {
        getSession: () => session,
        broadcastToSession: vi.fn(),
        persistSessionById: vi.fn(),
      },
      imageStore: new ImageStore(join(root, "images")),
    } as unknown as RouteContext),
  );
});

afterEach(async () => {
  _setTranscriptionRecordingRootForTest(null);
  await rm(root, { recursive: true, force: true });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setEnhancement(enhancementEnabled: boolean) {
  vi.mocked(settingsManager.getSettings).mockReturnValue({
    transcriptionConfig: {
      apiKey: "fixture-key",
      sttModel: "gpt-transcribe",
      enhancementEnabled,
    },
    namerConfig: { backend: "claude" },
  } as ReturnType<typeof settingsManager.getSettings>);
}

/** Stores an uploaded picture under a fixed ID; its width tells the sent pictures apart. */
async function upload(imageId: string, width: number, height = 40) {
  const dir = join(root, "images", "s1");
  await mkdir(dir, { recursive: true });
  const png = await sharp({
    create: { width, height, channels: 3, background: "#fff" },
  })
    .png()
    .toBuffer();
  await writeFile(join(dir, `${imageId}.orig.png`), png);
}

async function transcribe(fields: Record<string, string>) {
  const form = new FormData();
  form.append("audio", new Blob(["audio"], { type: "audio/wav" }), "recording.wav");
  form.append("sessionId", "s1");
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  const res = await app.request("/api/transcribe", {
    method: "POST",
    body: form,
  });
  return res.text();
}

async function sentSizes(content: string | ContentPart[]) {
  if (typeof content === "string") return [];
  const urls = content.flatMap((part) => (part.image_url ? [part.image_url.url] : []));
  return Promise.all(
    urls.map(async (url) => {
      expect(url).toMatch(/^data:image\/webp;base64,/);
      const { width, height } = await sharp(Buffer.from(url.split(",")[1], "base64")).metadata();
      return [width, height];
    }),
  );
}

describe("screenshots as dictation context", () => {
  it.each(["dictation", "append", "edit"])("sends them before the %s request", async (mode) => {
    await upload("1-0-aa", 2048, 1024);
    expect(await transcribe({ mode, composerText: "Draft", imageIds: "1-0-aa" })).toContain("Cleaned.");
    const [content] = cleanupContents;
    expect(await sentSizes(content)).toEqual([[1920, 960]]);
    const parts = content as ContentPart[];
    expect(parts.map((part) => part.type)).toEqual(["text", "image_url", "text"]);
    expect(parts.at(-1)?.text).toContain("raw speech");
  });

  it("sends an upload as it is stored, so the names in a tall phone screenshot stay readable", async () => {
    // Scaling to 1024 px on the longer side left an iPhone screenshot 471 px wide, and the cleanup could
    // no longer read the names in it.
    const phone = await sharp({ create: { width: 1206, height: 2622, channels: 3, background: "#fff" } })
      .png()
      .toBuffer();
    const store = new ImageStore(join(root, "images"));
    const { imageId } = await store.store("s1", phone.toString("base64"), "image/png");
    await transcribe({ imageIds: imageId });
    const [size] = await sentSizes(cleanupContents[0]);
    expect(size).toEqual([883, 1920]);
    const sent = (cleanupContents[0] as ContentPart[])[1].image_url!.url.split(",")[1];
    const stored = await readFile((await store.getOriginalPath("s1", imageId))!);
    expect(Buffer.from(sent, "base64").equals(stored)).toBe(true);
  });

  it("uses the three attached last, in order, and takes them from the raw-audio query too", async () => {
    for (const [index, width] of [10, 20, 30, 40].entries()) await upload(`1-${index}-aa`, width);
    const res = await app.request("/api/transcribe?sessionId=s1&imageIds=1-0-aa,1-1-aa,1-2-aa,1-3-aa", {
      method: "POST",
      headers: { "Content-Type": "audio/wav" },
      body: "audio",
    });
    await res.text();
    expect((await sentSizes(cleanupContents[0])).map(([width]) => width)).toEqual([20, 30, 40]);
  });

  it("leaves out pictures that are gone, unreadable or not an upload ID, and keeps the rest", async () => {
    await upload("1-0-aa", 10);
    await writeFile(join(root, "images", "s1", "1-1-aa.orig.png"), "not a picture");
    await transcribe({ imageIds: "../../secret,1-0-aa,1-1-aa,1-2-aa" });
    expect((await sentSizes(cleanupContents[0])).map(([width]) => width)).toEqual([10]);
  });

  it("sends a plain text request when there is no usable picture, as before", async () => {
    await transcribe({});
    await transcribe({ imageIds: "1-9-aa" });
    expect(cleanupContents[0]).toEqual(expect.stringContaining("raw speech"));
    expect(cleanupContents[1]).toBe(cleanupContents[0]);
  });

  it("cleans up without the pictures when the provider refuses them", async () => {
    // A custom provider or model may not take pictures; the dictation still gets its cleanup.
    answerCleanup = (content) => (typeof content === "string" ? cleaned() : new Response("no images", { status: 400 }));
    await upload("1-0-aa", 10);
    expect(await transcribe({ imageIds: "1-0-aa" })).toContain("Cleaned.");
    expect(cleanupContents.at(-1)).toEqual(expect.stringContaining("raw speech"));
  });

  it("does not wait long for pictures that are slow to read", async () => {
    vi.useFakeTimers();
    try {
      const result = screenshotsInTime(new Promise(() => {}));
      await vi.advanceTimersByTimeAsync(300);
      expect(await result).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("names the pictures in the saved request and sends them again on a re-enhance", async () => {
    await upload("1-0-aa", 10);
    await transcribe({ imageIds: "1-0-aa" });
    await vi.waitFor(() => expect(getTranscriptionLogIndex()).toHaveLength(1));
    const [day] = await readdir(join(root, "recordings"));
    const [recording] = await readdir(join(root, "recordings", day));
    const saved = await readFile(join(root, "recordings", day, recording, "enhancement", "user-message.txt"), "utf-8");
    expect(saved).toContain("[screenshot 1-0-aa]");
    expect(saved).not.toContain("base64");

    const { recordingKey } = getTranscriptionLogIndex()[0];
    const res = await app.request(`/api/transcription-logs/${recordingKey}/reenhance`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(await sentSizes(cleanupContents[1])).toEqual([[10, 40]]);
  });
});
