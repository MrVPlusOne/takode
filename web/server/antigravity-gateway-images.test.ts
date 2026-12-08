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

/** The request `attachReadImages` sends. */
async function attachBody(...args: Parameters<typeof attachReadImages>) {
  return (await attachReadImages(...args)).body;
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

    const out = await attachBody(body, session, readFile);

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
    // Sent again with every request, so smaller than Claude's: WebP, at most 1568 px wide.
    const url = parts[1].image_url.url as string;
    expect(url).toMatch(/^data:image\/webp;base64,/);
    const meta = await sharp(Buffer.from(url.split(",")[1], "base64")).metadata();
    expect([meta.format, meta.width]).toEqual(["webp", 1568]);
    // The request Antigravity sent is not changed.
    expect(body.messages).toHaveLength(6);
  });

  it("repeats an image's first bytes in later requests without reading the file again", async () => {
    const readFile = vi.fn(async () => makeScreenshotLikePng(200, 100));
    const body = readsOf(["/w/one.png"]);
    const first = await attachBody(body, session, readFile);
    const second = await attachBody(body, session, readFile);
    expect(second.messages[2]).toEqual(first.messages[2]);
    expect(readFile).toHaveBeenCalledTimes(1);
  });

  it("shows the oldest images smaller, then leaves them out, only when a request would not fit", async () => {
    // Noise does not compress: each image stays over a megabyte as WebP, six about 7 MB.
    const pixels = Buffer.from(Array.from({ length: 1200 * 800 * 3 }, () => Math.floor(Math.random() * 256)));
    const noise = await sharp(pixels, { raw: { width: 1200, height: 800, channels: 3 } })
      .png()
      .toBuffer();
    const readFile = vi.fn(async () => noise);
    const paths = ["/w/1.png", "/w/2.png", "/w/3.png", "/w/4.png", "/w/5.png", "/w/6.png"];
    const out = await attachBody(readsOf(paths), session, readFile);
    const parts = imageParts(out);
    // Every image is still there; the oldest are smaller and say so, the newest is whole.
    expect(parts.filter((part) => part === "image")).toHaveLength(paths.length);
    expect(parts[0]).toContain("/w/1.png, made smaller");
    expect(parts.at(-2)).toBe("The image read_file read from /w/6.png:");
    expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThanOrEqual(5 * 1024 * 1024);

    // When even the smallest versions do not fit beside a long conversation's text,
    // the oldest are left out, with a note, and the newest stays.
    const long = readsOf(paths);
    long.messages.unshift({ role: "user", content: "x".repeat(5 * 1024 * 1024 - 120_000) } as any);
    const fewer = imageParts(await attachBody(long, session, readFile));
    expect(fewer.filter((part) => part === "image").length).toBeLessThan(paths.length);
    expect(fewer[0]).toContain("/w/1.png is left out");
    expect(fewer.at(-1)).toBe("image");
    expect(Buffer.byteLength(JSON.stringify(await attachBody(long, session, readFile)))).toBeLessThanOrEqual(
      5 * 1024 * 1024,
    );
  });

  it("measures the request with every image, including the ones left out", async () => {
    // The size decides when the session compacts, so images left out to fit still count.
    const readFile = vi.fn(async () => makeScreenshotLikePng(400, 300));
    const body = readsOf(["/w/1.png", "/w/2.png"]);
    const all = await attachReadImages(body, session, readFile);
    expect(all.bytes).toBeGreaterThanOrEqual(Buffer.byteLength(JSON.stringify(all.body)));
    const fitted = await attachReadImages(body, session, readFile, Buffer.byteLength(JSON.stringify(body)) + 300);
    expect(imageParts(fitted.body)).not.toContain("image");
    expect(fitted.bytes).toBe(all.bytes);
    // Without images, it is the request's own size.
    const plain = { messages: [{ role: "user", content: "hi" }] };
    expect((await attachReadImages(plain, session, readFile)).bytes).toBe(Buffer.byteLength(JSON.stringify(plain)));
  });

  it("sends no image when the text alone fills the limit", async () => {
    const body = readsOf(["/w/one.png"]);
    const readFile = vi.fn(async () => makeScreenshotLikePng(200, 100));
    const parts = imageParts(await attachBody(body, session, readFile, Buffer.byteLength(JSON.stringify(body))));
    expect(parts).toEqual([expect.stringContaining("/w/one.png is left out")]);
  });

  it("tries a failed read again only after a minute, and leaves the request alone meanwhile", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const body = readsOf(["/w/gone.png"]);
    const readFile = vi.fn(async (): Promise<Buffer> => {
      throw new Error("host offline");
    });
    expect(await attachBody(body, session, readFile)).toBe(body);
    expect(await attachBody(body, session, readFile)).toBe(body);
    expect(readFile).toHaveBeenCalledTimes(1);
    // A host back online, or a file restored, shows the image again.
    vi.setSystemTime(Date.now() + 61_000);
    readFile.mockImplementation(async () => makeScreenshotLikePng(200, 100));
    expect(imageParts(await attachBody(body, session, readFile))).toContain("image");
  });

  it("leaves requests alone when nothing read an image the model takes", async () => {
    const noImages = { messages: [{ role: "user", content: "hi" }] };
    expect(await attachBody(noImages, session, vi.fn())).toBe(noImages);
    const svg = {
      messages: [{ role: "assistant", tool_calls: [readCall("a", "/w/icon.svg")] }, binaryResult("a", "image/svg+xml")],
    };
    const readFile = vi.fn();
    expect(await attachBody(svg, session, readFile)).toBe(svg);
    expect(readFile).not.toHaveBeenCalled();
  });
});
