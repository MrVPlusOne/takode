// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantStatus } from "../../shared/assistant-status.js";
import type { SdkSessionInfo } from "../types.js";

const assistant = vi.hoisted(() => ({
  status: vi.fn(),
  setPaused: vi.fn(),
  startFresh: vi.fn(),
}));
vi.mock("../api/assistant.js", () => ({ assistantApi: assistant }));

import { useStore } from "../store.js";
import { takeSettingsFocusRequest, ASSISTANT_SETTINGS_ID } from "../utils/settings-focus.js";
import { AssistantPlace, useAssistantStatusUpdates } from "./AssistantPlace.js";
import { assistantTrouble } from "./AssistantMenu.js";

/** The assistant's fixed row in the sessions panel: when it shows, what it says, and its menu. */

const session = (sessionId: string, extra: Partial<SdkSessionInfo>) =>
  ({
    sessionId,
    state: "connected",
    createdAt: 1,
    archived: false,
    ...extra,
  }) as SdkSessionInfo;
const LEADER = session("leader", { isOrchestrator: true });
const ASSISTANT = session("assistant-1", { assistant: true });

function show(sessions: SdkSessionInfo[], status: AssistantStatus = { paused: false }, current: string | null = null) {
  assistant.status.mockResolvedValue(status);
  useStore.setState({
    sdkSessions: sessions,
    assistantStatus: status,
    sessionAttention: new Map(),
    currentSessionId: current,
  });
  const onOpen = vi.fn();
  render(<Panel current={current} onOpen={onOpen} />);
  return onOpen;
}

/** The sessions panel, which keeps the status current for whichever row shows it. */
function Panel(props: { current: string | null; onOpen: (sessionId: string) => void }) {
  useAssistantStatusUpdates();
  return <AssistantPlace {...props} />;
}

const openMenu = () =>
  fireEvent.contextMenu(screen.getByTestId("assistant-place"), {
    clientX: 10,
    clientY: 10,
  });

describe("the assistant's place", () => {
  beforeEach(() => {
    for (const mock of Object.values(assistant)) mock.mockReset();
    window.location.hash = "";
  });

  it("opens its conversation, and says nothing while it works as it should", () => {
    const onOpen = show([LEADER, ASSISTANT]);
    expect(screen.getByTestId("assistant-place")).toHaveTextContent(/^Assistant$/);
    fireEvent.click(screen.getByTestId("assistant-place"));
    expect(onOpen).toHaveBeenCalledWith("assistant-1");
  });

  it("is there before the assistant has started, where a click opens its menu, and not without leaders", () => {
    // It starts with the first change a leader gives it; its place doesn't come and go meanwhile.
    const onOpen = show([LEADER, session("old", { assistant: true, archived: true })]);
    fireEvent.click(screen.getByTestId("assistant-place"));
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.getByTestId("assistant-menu-pause")).toBeInTheDocument();
    expect(screen.queryByTestId("assistant-menu-open")).not.toBeInTheDocument();
  });

  it("is not shown to someone with no leaders", () => {
    show([session("alone", {})]);
    expect(screen.queryByTestId("assistant-place")).not.toBeInTheDocument();
    expect(assistant.status).not.toHaveBeenCalled();
  });

  it("says when it is paused, on hover and in its menu, and resumes it", async () => {
    show([LEADER, ASSISTANT], { paused: true });
    expect(screen.getByTestId("assistant-place-trouble")).toHaveTextContent("Paused");
    expect(screen.getByTestId("assistant-place").title).toContain("isn't being kept up");
    openMenu();
    // A phone has no hover, so the menu opens with the same words.
    expect(screen.getByTestId("assistant-menu-note")).toHaveTextContent("isn't being kept up");
    assistant.setPaused.mockResolvedValue({ paused: false });
    assistant.status.mockResolvedValue({ paused: false });
    fireEvent.click(screen.getByText("Resume updates"));
    expect(assistant.setPaused).toHaveBeenCalledWith(false);
    await waitFor(() => expect(screen.queryByTestId("assistant-place-trouble")).not.toBeInTheDocument());
  });

  it("says why it isn't updating and when Takode tries again", () => {
    const now = new Date(2026, 11, 22, 15, 0).getTime();
    const failing = (retryAt: number, started: boolean) =>
      assistantTrouble({ paused: false, failing: { retryAt, started } }, now)!;
    expect(failing(now + 5 * 60_000, true).label).toBe("Not updating");
    expect(failing(now + 5 * 60_000, true).meaning).toMatch(/last turn failed.*tries again at 3:05\sPM/);
    // Past its time, the retry is running.
    expect(failing(now - 1000, false).meaning).toMatch(/could not start.*is trying again now/);
    expect(assistantTrouble({ paused: false }, now)).toBeUndefined();
  });

  it("starts fresh only after saying what is kept, and follows to the new conversation when the old one is open", async () => {
    show([LEADER, ASSISTANT], { paused: false }, "assistant-1");
    assistant.startFresh.mockResolvedValue({ sessionId: "assistant-2" });
    openMenu();
    // Its conversation is already on screen.
    expect(screen.queryByTestId("assistant-menu-open")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("assistant-menu-fresh"));
    expect(assistant.startFresh).not.toHaveBeenCalled();
    expect(screen.getByText(/It keeps your instructions/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("Start fresh"));
    await waitFor(() => expect(window.location.hash).toContain("assistant-2"));
  });

  it("opens Settings at the assistant's section", () => {
    show([LEADER, ASSISTANT]);
    openMenu();
    fireEvent.click(screen.getByTestId("assistant-menu-settings"));
    expect(window.location.hash).toContain("settings");
    expect(takeSettingsFocusRequest(ASSISTANT_SETTINGS_ID)).toBe(true);
  });
});
