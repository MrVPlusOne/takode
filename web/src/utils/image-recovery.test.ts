// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createImageRecovery } from "./image-recovery.js";

const SRC = "/api/fs/file-link/image?path=%2Ftmp%2Fshot.png&variant=thumbnail";

describe("createImageRecovery", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  const answer = (status: number, error?: string) => async () =>
    error === undefined ? new Response("", { status }) : Response.json({ error }, { status });

  it("calls an image missing only when the server says its file isn't there", async () => {
    const signal = new AbortController().signal;
    fetchMock.mockImplementation(answer(404, "File not found: /tmp/shot.png"));
    expect(await createImageRecovery(SRC).untilLoadable(signal)).toEqual({
      missing: true,
      reason: "File not found: /tmp/shot.png",
    });
    fetchMock.mockImplementation(answer(400, "file is not a supported image type"));
    expect(await createImageRecovery(SRC).untilLoadable(signal)).toEqual({
      missing: false,
      reason: "file is not a supported image type",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps asking while the server cannot be reached, however long, then loads again", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    let settled: unknown = "waiting";
    void createImageRecovery(SRC)
      .untilLoadable(new AbortController().signal)
      .then((problem) => (settled = problem));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(settled).toBe("waiting");
    // The waits grow to 15 s and stay there.
    expect(fetchMock.mock.calls.length).toBeLessThan(50);

    // A restarting server behind a proxy: the proxy answers for it, without Takode's error text.
    fetchMock.mockImplementation(async () => new Response("Bad Gateway", { status: 502 }));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(settled).toBe("waiting");

    fetchMock.mockImplementation(answer(200));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(settled).toBeNull();
  });

  it("gives up with the server's reason when the server keeps failing on the image", async () => {
    // 503 is an offline machine, which may come back; a picture that can never be read answers 500 each time.
    fetchMock.mockImplementation(answer(503, "Host laptop is offline"));
    const recovery = createImageRecovery(SRC).untilLoadable(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await recovery).toEqual({ missing: false, reason: "Host laptop is offline" });
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("stops loading again an image that is served but that the browser cannot show", async () => {
    fetchMock.mockImplementation(answer(200));
    const recovery = createImageRecovery(SRC);
    const signal = new AbortController().signal;
    expect(await recovery.untilLoadable(signal)).toBeNull();
    expect(await recovery.untilLoadable(signal)).toBeNull();
    expect(await recovery.untilLoadable(signal)).toEqual({ missing: false, reason: "the browser cannot display it" });
  });

  it("never asks about local previews or other sites' images, and stops when aborted", async () => {
    const controller = new AbortController();
    for (const src of ["blob:http://localhost/1", "https://example.com/a.png"]) {
      expect(await createImageRecovery(src).untilLoadable(controller.signal)).toMatchObject({ missing: false });
    }
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const waiting = expect(createImageRecovery(SRC).untilLoadable(controller.signal)).rejects.toBeDefined();
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await waiting;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
