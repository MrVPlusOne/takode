// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { playbackKey, playbackPosition, savePlaybackPosition } from "./playback-position.js";

/** Opening a film again goes on where it was left, unless it was at its start or end, or was rendered again. */
describe("playback positions", () => {
  beforeEach(() => localStorage.clear());

  it("goes on where a file was left, and starts over near its ends", () => {
    const key = playbackKey("/films/a.mp4", "10-1");
    expect(playbackPosition(key)).toBe(0);
    savePlaybackPosition(key, 206.34, 704);
    expect(playbackPosition(key)).toBe(206.3);
    expect(playbackPosition(playbackKey("/films/a.mp4", "12-2"))).toBe(0);
    savePlaybackPosition(key, 702, 704);
    expect(playbackPosition(key)).toBe(0);
  });

  it("keeps the newest files, and starts over from an unreadable record", () => {
    for (let i = 0; i < 60; i++) savePlaybackPosition(`film-${i}`, 60, 700);
    expect(playbackPosition("film-59")).toBe(60);
    expect(playbackPosition("film-10")).toBe(60);
    expect(playbackPosition("film-9")).toBe(0);
    for (const key of Object.keys(localStorage)) localStorage.setItem(key, "{broken");
    expect(playbackPosition("film-59")).toBe(0);
  });
});
