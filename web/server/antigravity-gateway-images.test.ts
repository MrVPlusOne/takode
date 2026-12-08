// Tests for making images Antigravity reads with `read_file` visible through the
// gateway. Request shapes are from `agy acp` 1.5.20 recordings: a `read_file` call
// with a `Path` argument, and a tool result whose output says only "Showing binary
// file of type image/png", because the chat-completions protocol drops the image.
import { afterEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { attachReadImages, resetReadImageCacheForTest } from "./antigravity-gateway-images.js";
import { makeScreenshotLikePng } from "./test-fixtures/images.js";

afterEach(() => {
  resetReadImageCacheForTest();
  vi.useRealTimers();
});

const session = { id: "session-1", cwd: "/w" };

function readCall(id: string, path: string) {
  return { id, type: "function", function: { name: "read_file", arguments: JSON.stringify({ Path: path }) } };
}

function binaryResult(id: string, mimeType = "image/png") {
  return {
    role: "tool",
    tool_call_id: id,
    content: JSON.stringify({
      output: `Created At: 2026-12-01T10:55:20-08:00\nShowing binary file of type ${mimeType}`,
    }),
  };
}

/** A conversation where the agent read `paths` one per turn, each answered by a binary-image result. */
function readsOf(paths: string[]) {
  return {
    messages: paths.flatMap((path, index) => [
      { role: "assistant", content: null, tool_calls: [readCall(`c${index}`, path)] },
      binaryResult(`c${index}`),
    ]),
  };
}

/** The parts of the messages the gateway added: "image" for an image, the text otherwise. */
function imageParts(body: Record<string, any>): string[] {
  return body.messages
    .filter((message: any) => message.role === "user" && Array.isArray(message.content))
    .flatMap((message: any) => message.content)
    .map((part: any) => (part.type === "image_url" ? "image" : part.text));
}

describe("attachReadImages", () => {
  it("adds the images a turn read as WebP in one message after its tool results", async () => {
    const png = await makeScreenshotLikePng(2400, 1500);
    const readFile = vi.fn(async (_path: string, _maxBytes: number) => png);
    const body = {
      model: "gemini-4-neon",
      messages: [
        { role: "user", content: "What do these show?" },
        {
          role: "assistant",
          content: null,
          tool_calls: [readCall("a", "/w/one.png"), readCall("b", "/w/notes.txt"), readCall("c", "shots/two.png")],
        },
        binaryResult("a"),
        { role: "tool", tool_call_id: "b", content: JSON.stringify({ output: "plain text" }) },
        binaryResult("c"),
        { role: "assistant", content: "Looking." },
      ],
    };

    const out = await attachReadImages(body, session, readFile);

    // One message after every tool result: chat completions needs each tool result
    // right after the assistant message that called it.
    expect(out.messages.map((m: any) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "tool",
      "tool",
      "user",
      "assistant",
    ]);
    const parts = out.messages[5].content;
    expect(parts.map((part: any) => part.type)).toEqual(["text", "image_url", "text", "image_url"]);
    expect(parts[0].text).toContain("/w/one.png");
    // A relative path is read from the session's working directory.
    expect(readFile).toHaveBeenCalledWith("/w/shots/two.png", expect.any(Number));
    // Compressed like every image Takode gives a model: WebP, at most 1920 px wide.
    const url = parts[1].image_url.url as string;
    expect(url).toMatch(/^data:image\/webp;base64,/);
    const meta = await sharp(Buffer.from(url.split(",")[1], "base64")).metadata();
    expect([meta.format, meta.width]).toEqual(["webp", 1920]);
    // The request Antigravity sent is not changed.
    expect(body.messages).toHaveLength(6);
  });

  it("repeats an image's first bytes in later requests without reading the file again", async () => {
    const readFile = vi.fn(async () => makeScreenshotLikePng(200, 100));
    const body = readsOf(["/w/one.png"]);
    const first = await attachReadImages(body, session, readFile);
    const second = await attachReadImages(body, session, readFile);
    expect(second.messages[2]).toEqual(first.messages[2]);
    expect(readFile).toHaveBeenCalledTimes(1);
  });

  it("sends only the newest images that fit in the room the conversation's text leaves", async () => {
    // Noise does not compress: each image stays well over a megabyte as WebP.
    const pixels = Buffer.from(Array.from({ length: 1200 * 800 * 3 }, () => Math.floor(Math.random() * 256)));
    const noise = await sharp(pixels, { raw: { width: 1200, height: 800, channels: 3 } })
      .png()
      .toBuffer();
    const readFile = vi.fn(async () => noise);
    const paths = ["/w/1.png", "/w/2.png", "/w/3.png", "/w/4.png", "/w/5.png", "/w/6.png"];
    const out = await attachReadImages(readsOf(paths), session, readFile);
    const parts = imageParts(out);
    const sent = parts.filter((part) => part === "image").length;
    expect(sent).toBeGreaterThan(0);
    expect(sent).toBeLessThan(paths.length);
    // The oldest are the ones left out, and the request stays within Copilot's 5 MiB.
    expect(parts[0]).toContain("/w/1.png is left out");
    expect(parts.at(-1)).toBe("image");
    expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThanOrEqual(5 * 1024 * 1024);

    // A long conversation leaves less room: the same images, two megabytes of earlier
    // text (as in a leader session that failed every request with 413), fewer images.
    const long = readsOf(paths);
    long.messages.unshift({ role: "user", content: "x".repeat(2 * 1024 * 1024) } as any);
    const fewer = await attachReadImages(long, session, readFile);
    expect(imageParts(fewer).filter((part) => part === "image").length).toBeLessThan(sent);
    expect(Buffer.byteLength(JSON.stringify(fewer))).toBeLessThanOrEqual(5 * 1024 * 1024);
  });

  it("sends no image when the text alone fills the limit", async () => {
    const body = readsOf(["/w/one.png"]);
    const readFile = vi.fn(async () => makeScreenshotLikePng(200, 100));
    const parts = imageParts(await attachReadImages(body, session, readFile, Buffer.byteLength(JSON.stringify(body))));
    expect(parts).toEqual([expect.stringContaining("/w/one.png is left out")]);
  });

  it("tries a failed read again only after a minute, and leaves the request alone meanwhile", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const body = readsOf(["/w/gone.png"]);
    const readFile = vi.fn(async (): Promise<Buffer> => {
      throw new Error("host offline");
    });
    expect(await attachReadImages(body, session, readFile)).toBe(body);
    expect(await attachReadImages(body, session, readFile)).toBe(body);
    expect(readFile).toHaveBeenCalledTimes(1);
    // A host back online, or a file restored, shows the image again.
    vi.setSystemTime(Date.now() + 61_000);
    readFile.mockImplementation(async () => makeScreenshotLikePng(200, 100));
    expect(imageParts(await attachReadImages(body, session, readFile))).toContain("image");
  });

  it("leaves requests alone when nothing read an image the model takes", async () => {
    const noImages = { messages: [{ role: "user", content: "hi" }] };
    expect(await attachReadImages(noImages, session, vi.fn())).toBe(noImages);
    const svg = {
      messages: [{ role: "assistant", tool_calls: [readCall("a", "/w/icon.svg")] }, binaryResult("a", "image/svg+xml")],
    };
    const readFile = vi.fn();
    expect(await attachReadImages(svg, session, readFile)).toBe(svg);
    expect(readFile).not.toHaveBeenCalled();
  });
});
