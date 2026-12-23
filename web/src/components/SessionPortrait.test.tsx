// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LEADER_PROFILE_PORTRAITS } from "../../shared/leader-profile-portraits.js";
import { useStore } from "../store.js";
import type { SdkSessionInfo } from "../types.js";
import { SessionPortrait, sessionPortraitMeaning } from "./SessionPortrait.js";

// The user (Dec 22): a worker's row in the Threads view began with an empty ring where every other row
// has a face, which looked like a picture that failed to load. Every session has a picture now.

const [CAT, OTTER] = LEADER_PROFILE_PORTRAITS;
const session = (sessionId: string, more: Partial<SdkSessionInfo> = {}) => ({ sessionId, ...more }) as SdkSessionInfo;

beforeEach(() => {
  useStore.setState({
    sdkSessions: [
      session("leader", { name: "DevBox takode", isOrchestrator: true, leaderProfilePortrait: CAT }),
      session("worker", { herdedBy: "leader", backendType: "codex" }),
      session("lone", { backendType: "codex" }),
      session("orphan", { herdedBy: "gone", backendType: "claude-sdk" }),
    ],
  });
});
afterEach(cleanup);

const picture = () => screen.getByTestId("portrait").querySelector("img")?.getAttribute("src");

describe("SessionPortrait", () => {
  it("shows a leader its own portrait, with nothing to explain", () => {
    render(<SessionPortrait session={{ id: "leader", leaderProfilePortrait: OTTER }} testId="portrait" />);
    expect(picture()).toBe(OTTER!.smallUrl);
    expect(screen.queryByTestId("session-portrait-worker")).toBeNull();
    expect(sessionPortraitMeaning({ id: "leader", leaderProfilePortrait: OTTER })).toBeNull();
  });

  it("shows a worker its leader's portrait, marked as a worker's, and says so on hover and in the row menu", () => {
    render(<SessionPortrait session={{ id: "worker" }} testId="portrait" />);
    expect(picture()).toBe(CAT!.smallUrl);
    const mark = screen.getByTestId("session-portrait-worker");
    expect(mark.title).toMatch(/worker's own chat.*DevBox takode/);
    expect(sessionPortraitMeaning({ id: "worker" })).toBe(mark.title);
  });

  it.each([
    ["works for no leader", "lone", "/backend-logos/codex.svg"],
    ["worked for a leader this browser doesn't know", "orphan", "/backend-logos/claude.svg"],
  ])("shows its backend's logo for a session that %s", (_why, id, logo) => {
    render(<SessionPortrait session={{ id }} testId="portrait" />);
    expect(picture()).toBe(logo);
  });

  it("never leaves the ring empty, even for a session this browser hasn't loaded", () => {
    render(
      <SessionPortrait
        session={{ id: "unknown" }}
        testId="portrait"
        statusRing={{ className: "ring-2", status: "idle" }}
      />,
    );
    const portrait = screen.getByTestId("portrait");
    expect(portrait.className).toContain("ring-2");
    expect(portrait.querySelector("img, svg")).not.toBeNull();
  });
});
