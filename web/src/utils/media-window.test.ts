// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { mediaWindowHash, openMediaWindow, parseMediaWindowHash } from "./media-window.js";
import { parseHash } from "./routing.js";

/** A film's own window: its address names the file, and one window serves each film. */
describe("media windows", () => {
  afterEach(() => vi.restoreAllMocks());
  const target = { path: "/films/成片 12&25/a=b.mp4", isRelative: false, sessionId: "s1", version: "10-1" };

  it("carries the file in the window's address", () => {
    expect(parseMediaWindowHash(mediaWindowHash(target))).toEqual(target);
    expect(parseHash(mediaWindowHash({ path: "out/a.mp4", isRelative: true }))).toEqual({
      page: "media-window",
      target: { path: "out/a.mp4", isRelative: true, sessionId: undefined, version: undefined },
    });
    expect(parseMediaWindowHash("#/session/s1?path=/a.mp4")).toBeNull();
  });

  it("opens one window per film, in the picture's shape", () => {
    vi.stubGlobal("screen", { availWidth: 2000, availHeight: 1000 });
    const focus = vi.fn();
    const open = vi.spyOn(window, "open").mockReturnValue({ focus } as unknown as Window);
    openMediaWindow(target, { width: 1080, height: 1920 });
    // Rendered again since: the same window, which its new address reloads.
    openMediaWindow({ ...target, version: "12-2" }, { width: 1920, height: 1080 });
    const [first, second] = open.mock.calls;
    expect(first![2]).toBe("popup,width=450,height=800");
    expect(second![2]).toBe("popup,width=1200,height=675");
    expect(second![1]).toBe(first![1]);
    expect(second![0]).not.toBe(first![0]);
    expect(focus).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });
});
