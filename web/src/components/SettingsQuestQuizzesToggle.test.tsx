// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import type { AppSettings } from "../api.js";

const updateSettings = vi.hoisted(() => vi.fn());
vi.mock("../api.js", () => ({ api: { updateSettings } }));

import { SettingsQuestQuizzesToggle } from "./SettingsQuestQuizzesToggle.js";

describe("SettingsQuestQuizzesToggle", () => {
  beforeEach(() => {
    updateSettings.mockReset();
  });

  it("shows the saved setting, off when the server has none, and saves a flip at once", async () => {
    // Off by default: a server that never saved the setting reports nothing.
    updateSettings.mockResolvedValue({ questQuizzesEnabled: true });
    render(<SettingsQuestQuizzesToggle settings={{} as AppSettings} />);
    const toggle = screen.getByRole("switch", { name: "Quest Quizzes" });
    expect(toggle).toHaveAttribute("aria-checked", "false");

    fireEvent.click(toggle);
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ questQuizzesEnabled: true }));
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
  });

  it("goes back to the saved value when saving fails", async () => {
    updateSettings.mockRejectedValue(new Error("offline"));
    render(<SettingsQuestQuizzesToggle settings={{ questQuizzesEnabled: true } as AppSettings} />);
    const toggle = screen.getByRole("switch", { name: "Quest Quizzes" });
    expect(toggle).toHaveAttribute("aria-checked", "true");

    fireEvent.click(toggle);
    await waitFor(() => expect(updateSettings).toHaveBeenCalled());
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
  });
});
