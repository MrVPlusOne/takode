// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const resolve = vi.hoisted(() => vi.fn());
vi.mock("../api/file-link-actions.js", async () => ({
  ...(await vi.importActual<typeof import("../api/file-link-actions.js")>("../api/file-link-actions.js")),
  resolveFileLinkAction: resolve,
}));
import { playbackKey, savePlaybackPosition } from "../utils/playback-position.js";
import { MediaWindow } from "./MediaWindow.js";

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

// The film goes on where the side panel left it: the reason the user wanted a window at all.
it("plays the film from where the file viewer left it", async () => {
  resolve.mockResolvedValue({ absolutePath: "/films/a.mp4", exists: true, isFile: true, size: 10, modifiedAt: 1 });
  savePlaybackPosition(playbackKey("/films/a.mp4", "10-1"), 206, 704);
  render(<MediaWindow target={{ path: "a.mp4", isRelative: true, sessionId: "s1" }} />);
  const video = await waitFor(() => document.querySelector("video") ?? Promise.reject(new Error("no video yet")));
  expect(video.getAttribute("src")).toBe(
    "/api/fs/file-link/media?path=%2Ffilms%2Fa.mp4&isRelative=0&sessionId=s1&v=10-1#t=206",
  );
  expect(document.title).toBe("a.mp4");
});

it("says why there is nothing to play", async () => {
  resolve.mockResolvedValue({ absolutePath: "/films/gone.mp4", exists: false });
  render(<MediaWindow target={{ path: "/films/gone.mp4", isRelative: false }} />);
  expect((await screen.findByRole("alert")).textContent).toContain("Nothing at /films/gone.mp4");
});
