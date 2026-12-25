// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUiLogSink } from "../utils/ui-log-sink.js";
import { ShareNeedsTapError, downloadFileLink, nameForType, savesThroughShareSheet } from "./file-link-actions.js";

/**
 * Saving a linked file to the device. A download in the iPhone Home Screen app replaces Takode
 * with the system's file page and has no way back, so phones save through the share sheet
 * (Save Video, Save Image, Save to Files) and desktops keep the plain download.
 */
describe("downloadFileLink", () => {
  const share = vi.fn();
  /** The files the page fetched itself, each answering with half of its bytes, then all. */
  const requested: string[] = [];
  /** Whether answers say how long they are; a file streamed from another machine's doesn't. */
  let withLength = true;
  class FakeRequest {
    status = 200;
    response = new Blob(["0123456789"]);
    url = "";
    onprogress?: (event: { lengthComputable: boolean; loaded: number; total: number }) => void;
    onload?: () => void;
    onloadend?: () => void;
    open(_method: string, url: string) {
      this.url = url;
    }
    send() {
      requested.push(this.url);
      this.onprogress?.({ lengthComputable: withLength, loaded: 5, total: withLength ? 10 : 0 });
      this.onload?.();
      this.onloadend?.();
    }
    abort() {}
  }
  let touch = true;

  beforeEach(() => {
    touch = true;
    share.mockReset().mockResolvedValue(undefined);
    requested.length = 0;
    withLength = true;
    vi.stubGlobal("XMLHttpRequest", FakeRequest);
    window.matchMedia = ((query: string) => ({ matches: touch && query.includes("pointer: coarse") })) as never;
    Object.assign(navigator, { canShare: () => true, share });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("downloads on a desktop", async () => {
    touch = false;
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    expect(savesThroughShareSheet()).toBe(false);
    await downloadFileLink({ path: "/media/clip.mp4", isRelative: false, sessionId: "s1" });
    expect(click).toHaveBeenCalledTimes(1);
    expect(share).not.toHaveBeenCalled();
    expect(requested).toEqual([]);
    click.mockRestore();
  });

  // The browser couldn't show how much of another machine's file is still to come, so the page
  // fetches it and reports progress by the size the file is known to have.
  it("fetches another machine's file itself on a desktop, with progress", async () => {
    touch = false;
    withLength = false;
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:film", revokeObjectURL: () => {} }));
    const onProgress = vi.fn();
    await downloadFileLink({ path: "/data/run.tar", isRelative: false, size: 10, remote: true }, { onProgress });
    expect(onProgress).toHaveBeenCalledWith(0.5);
    expect(requested).toHaveLength(1);
    expect(click).toHaveBeenCalledTimes(1);
    click.mockRestore();
  });

  // The share sheet offers Save Video only for a file typed as video. The video comes from where it
  // plays, so the browser can reuse what it kept from watching.
  it("shares the file as a typed video on a phone, saying how far it is", async () => {
    const onProgress = vi.fn();
    await downloadFileLink(
      { path: "/media/clip.mp4", isRelative: false, sessionId: "s1", version: "10-5" },
      { onProgress },
    );
    expect(requested).toEqual(["/api/fs/file-link/media?path=%2Fmedia%2Fclip.mp4&isRelative=0&sessionId=s1&v=10-5"]);
    expect(onProgress).toHaveBeenCalledWith(0.5);
    const [{ files }] = share.mock.calls[0] as [{ files: File[] }];
    expect(files[0]!.name).toBe("clip.mp4");
    expect(files[0]!.type).toBe("video/mp4");
  });

  // A slow fetch outlasts the tap's permission to open the share sheet. The fetched file is kept,
  // so the next tap opens the sheet without fetching again; closing the sheet is not an error.
  it("asks for another tap after a slow fetch and shares the kept file on it", async () => {
    share.mockRejectedValueOnce(new DOMException("no activation", "NotAllowedError"));
    const target = { path: "/media/slow.mov", isRelative: false };
    await expect(downloadFileLink(target)).rejects.toBeInstanceOf(ShareNeedsTapError);
    await downloadFileLink(target);
    expect(requested).toHaveLength(1);
    expect(share).toHaveBeenCalledTimes(2);
  });

  // WebKit rejects with an AbortError both when the user closes the share sheet and when it could not
  // read the file to open it. The second used to pass for the first, so Save did nothing at all.
  it("tells a share sheet the user closed from one that never opened", async () => {
    const events: unknown[] = [];
    setUiLogSink((event) => events.push(event));
    const now = vi.spyOn(Date, "now");
    const target = { path: "/media/film.mp4", isRelative: false };
    const abortAfter = (ms: number, message: string) => {
      now.mockReturnValue(1_000);
      share.mockImplementationOnce(async () => {
        now.mockReturnValue(1_000 + ms);
        throw new DOMException(message, "AbortError");
      });
    };
    try {
      abortAfter(4_000, "Abort due to cancellation of share.");
      await expect(downloadFileLink(target)).resolves.toBeUndefined();
      abortAfter(4_000, "Abort due to error while reading files.");
      await expect(downloadFileLink(target)).rejects.toThrow(/did not open.*reading files/);
      // Nobody closes a sheet this fast.
      abortAfter(50, "Abort due to cancellation of share.");
      await expect(downloadFileLink(target)).rejects.toThrow(/did not open/);
      expect(events).toMatchObject([
        { k: "save", what: "closed", ms: 4_000 },
        { k: "save", what: "failed", ms: 4_000, reason: "AbortError: Abort due to error while reading files." },
        { k: "save", what: "failed", ms: 50 },
      ]);
    } finally {
      setUiLogSink(null);
      now.mockRestore();
    }
  });
});

/** A stored copy kept in another format than its upload is saved under its own type's extension. */
describe("nameForType", () => {
  it("keeps a name that matches the type and swaps one that does not", () => {
    expect(nameForType("stamp.gif", "image/gif")).toBe("stamp.gif");
    expect(nameForType("photo.jpg", "image/jpeg")).toBe("photo.jpg");
    expect(nameForType("Screenshot.png", "image/webp")).toBe("Screenshot.webp");
    expect(nameForType("1795049267731-16-bfb13e", "image/png")).toBe("1795049267731-16-bfb13e.png");
    // A type with no known extension leaves the name alone.
    expect(nameForType("diagram.svg", "image/svg+xml")).toBe("diagram.svg");
  });
});
