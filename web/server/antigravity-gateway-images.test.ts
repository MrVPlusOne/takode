// Tests for making images Antigravity reads with `read_file` visible through the
// gateway. Request shapes are from `agy acp` 1.5.20 recordings: a `read_file` call
// with a `Path` argument, and a tool result whose output says only "Showing binary
// file of type image/png", because the chat-completions protocol drops the image.
import { afterEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { attachReadImages, resetReadImageCacheForTest } from "./antigravity-gateway-images.js";
import { makeScreenshotLikePng } from "./test-fixtures/images.js";

afterEach(() => resetReadImageCacheForTest());

function readCall(id: string, path: string) {
  return {
    id,
    type: "function",
    function: { name: "read_file", arguments: JSON.stringify({ Path: path }) },
  };
}

function binaryResult(id: string, mimeType: string) {
  return {
    role: "tool",
    tool_call_id: id,
    content: JSON.stringify({
      output: `Created At: 2026-12-01T10:55:20-08:00\nShowing binary file of type ${mimeType}`,
    }),
  };
}

describe("attachReadImages", () => {
  it("adds each image read_file read as WebP after the turn's tool results", async () => {
    const png = await makeScreenshotLikePng(2400, 1500);
    const readFile = vi.fn(async (_path: string, _maxBytes: number) => png);
    const body = {
      model: "gemini-4-neon",
      messages: [
        { role: "user", content: "What do these show?" },
        {
          role: "assistant",
          content: null,
          tool_calls: [readCall("a", "/w/one.png"), readCall("b", "/w/notes.txt")],
        },
        binaryResult("a", "image/png"),
        {
          role: "tool",
          tool_call_id: "b",
          content: JSON.stringify({ output: "plain text" }),
        },
        { role: "assistant", content: "Looking." },
      ],
    };

    const out = await attachReadImages(body, "session-1", readFile);

    // The image comes after both tool results: chat completions needs every tool
    // result right after the assistant message that called it.
    expect(out.messages.map((m: any) => m.role)).toEqual(["user", "assistant", "tool", "tool", "user", "assistant"]);
    const [label, image] = out.messages[4].content;
    expect(label.text).toContain("/w/one.png");
    expect(image.image_url.url).toMatch(/^data:image\/webp;base64,/);
    // Compressed like every image Takode gives a model: WebP, at most 1920 px wide.
    const meta = await sharp(Buffer.from(image.image_url.url.split(",")[1], "base64")).metadata();
    expect([meta.format, meta.width]).toEqual(["webp", 1920]);
    expect(readFile).toHaveBeenCalledWith("/w/one.png", expect.any(Number));
    // The request Antigravity sent is not changed.
    expect(body.messages).toHaveLength(5);
  });

  it("repeats an image's first bytes in later requests without reading the file again", async () => {
    const readFile = vi.fn(async () => makeScreenshotLikePng(200, 100));
    const body = {
      messages: [{ role: "assistant", tool_calls: [readCall("a", "/w/one.png")] }, binaryResult("a", "image/png")],
    };
    const first = await attachReadImages(body, "session-1", readFile);
    const second = await attachReadImages(body, "session-1", readFile);
    expect(second.messages[2]).toEqual(first.messages[2]);
    expect(readFile).toHaveBeenCalledTimes(1);
  });

  it("leaves requests alone when nothing read an image or the image cannot be read", async () => {
    const noImages = { messages: [{ role: "user", content: "hi" }] };
    expect(await attachReadImages(noImages, "s", vi.fn())).toBe(noImages);
    // A file gone from the session's machine, or an image type the model does not take.
    const failing = {
      messages: [
        {
          role: "assistant",
          tool_calls: [readCall("a", "/w/gone.png"), readCall("b", "/w/icon.svg")],
        },
        binaryResult("a", "image/png"),
        binaryResult("b", "image/svg+xml"),
      ],
    };
    const readFile = vi.fn(async () => {
      throw new Error("ENOENT");
    });
    expect(await attachReadImages(failing, "s", readFile)).toBe(failing);
    expect(readFile).toHaveBeenCalledTimes(1);
  });
});
