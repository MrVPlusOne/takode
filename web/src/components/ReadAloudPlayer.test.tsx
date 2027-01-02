// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReadAloudPlayback, ReadAloudPreferences, ReadAloudState } from "../read-aloud-player.js";

const player = vi.hoisted(() => ({
  state: null as ReadAloudState | null,
  playback: { currentTime: 12, duration: 65, paused: false } as ReadAloudPlayback,
  preferences: { voice: null, openAIVoice: "cedar", playbackRate: 1 } as ReadAloudPreferences,
  geminiAvailable: true as boolean | null,
  seek: vi.fn(),
  skip: vi.fn(),
  toggle: vi.fn(),
  stop: vi.fn(),
  setRate: vi.fn(),
  setVoice: vi.fn(),
}));
vi.mock("../read-aloud-player.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../read-aloud-player.js")>()),
  useCurrentReadAloud: () => player.state,
  useReadAloudState: (messageId: string) => (player.state?.messageId === messageId ? player.state : null),
  useReadAloudPlayback: () => player.playback,
  useReadAloudPreferences: () => player.preferences,
  useReadAloudGeminiAvailable: () => player.geminiAvailable,
  refreshReadAloudVoices: vi.fn(),
  seekReadAloud: player.seek,
  skipReadAloud: player.skip,
  toggleReadAloudPause: player.toggle,
  stopReadAloud: player.stop,
  setReadAloudPlaybackRate: player.setRate,
  setReadAloudVoice: player.setVoice,
}));

import { PassageReadAloudPlayer, ReadAloudPlayer } from "./ReadAloudPlayer.js";

describe("ReadAloudPlayer", () => {
  beforeEach(() => {
    player.state = { messageId: "m1", sessionId: "s1", status: "ready" };
    player.geminiAvailable = true;
    vi.clearAllMocks();
  });

  it("shows only under the message being read, and not for a failed read", () => {
    const { rerender } = render(<ReadAloudPlayer messageId="other" />);
    expect(screen.queryByTestId("read-aloud-player")).toBeNull();
    rerender(<ReadAloudPlayer messageId="m1" />);
    expect(screen.getByTestId("read-aloud-player")).toBeVisible();
    player.state = { messageId: "m1", sessionId: "s1", status: "error", error: "boom" };
    rerender(<ReadAloudPlayer messageId="m1" />);
    expect(screen.queryByTestId("read-aloud-player")).toBeNull();
  });

  it("plays selected text in the player at the end of its message, which also says why it failed", () => {
    // The player above a long message would be out of view, and appearing there would move the text.
    const both = (
      <>
        <ReadAloudPlayer messageId="m1" />
        <PassageReadAloudPlayer messageId="m1" />
      </>
    );
    const { rerender } = render(both);
    // A read of the whole message keeps the usual player alone.
    expect(screen.queryByTestId("read-aloud-passage-player")).toBeNull();
    player.state = { messageId: "m1", sessionId: "s1", status: "ready", part: "passage" };
    rerender(<div>{both}</div>);
    expect(screen.queryByTestId("read-aloud-player")).toBeNull();
    expect(screen.getByTestId("read-aloud-passage-player")).toHaveTextContent("Reading the selected text");
    player.state = { messageId: "m1", sessionId: "s1", status: "error", error: "No key", part: "passage" };
    rerender(both);
    expect(screen.getByRole("alert")).toHaveTextContent("No key");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(player.stop).toHaveBeenCalled();
  });

  it("drives seek, skip, pause, speed, voice and close", () => {
    render(<ReadAloudPlayer messageId="m1" />);
    expect(screen.getByText("0:12")).toBeVisible();
    expect(screen.getByText("1:05")).toBeVisible();

    fireEvent.change(screen.getByRole("slider", { name: "Position" }), { target: { value: "30" } });
    expect(player.seek).toHaveBeenCalledWith(30);
    fireEvent.click(screen.getByRole("button", { name: "Back 5 seconds" }));
    expect(player.skip).toHaveBeenCalledWith(-1);
    fireEvent.click(screen.getByRole("button", { name: "Forward 5 seconds" }));
    expect(player.skip).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(player.toggle).toHaveBeenCalled();
    fireEvent.change(screen.getByRole("combobox", { name: "Playback speed" }), { target: { value: "1.5" } });
    expect(player.setRate).toHaveBeenCalledWith(1.5);
    // The voice menu offers Gemini's voices, then the four OpenAI voices Jiayi chose; by default Leda reads.
    const voice = screen.getByRole("combobox", { name: "Voice" }) as HTMLSelectElement;
    expect([...voice.querySelectorAll("optgroup")].map((group) => group.label)).toEqual(["Gemini", "OpenAI"]);
    expect([...voice.querySelectorAll("option")].map((option) => option.textContent)).toEqual([
      "Leda",
      "Aoede",
      "Charon",
      "Despina",
      "Erinome",
      "Gacrux",
      "Marin",
      "Cedar",
      "Coral",
      "Ash",
    ]);
    expect(voice.value).toBe("leda");
    fireEvent.change(voice, { target: { value: "ash" } });
    expect(player.setVoice).toHaveBeenCalledWith("ash");
    fireEvent.click(screen.getByRole("button", { name: "Stop reading aloud" }));
    expect(player.stop).toHaveBeenCalled();
  });

  it("shows the OpenAI voice and disabled Gemini voices when the server has no Gemini key", () => {
    // The server then reads the listener's OpenAI voice; the menu says why Gemini can't be picked.
    player.geminiAvailable = false;
    render(<ReadAloudPlayer messageId="m1" />);
    const voice = screen.getByRole("combobox", { name: "Voice" }) as HTMLSelectElement;
    expect(voice.value).toBe("cedar");
    expect(voice.querySelector("optgroup")?.label).toBe("Gemini (needs a key in Settings)");
    expect(screen.getByRole("option", { name: "Leda" })).toBeDisabled();
    expect(screen.getByRole("option", { name: "Cedar" })).toBeEnabled();
  });

  it("disables the controls while the audio is prepared", () => {
    player.state = { messageId: "m1", sessionId: "s1", status: "preparing" };
    render(<ReadAloudPlayer messageId="m1" />);
    expect(screen.getByText("Preparing audio…")).toBeVisible();
    expect(screen.getByRole("slider", { name: "Position" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Back 5 seconds" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Preparing audio" })).toHaveAttribute("aria-busy", "true");
  });
});
