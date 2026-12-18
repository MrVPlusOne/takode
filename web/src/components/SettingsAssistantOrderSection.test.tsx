// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const mockUpdateSettings = vi.hoisted(() => vi.fn());
vi.mock("../api.js", () => ({
  api: { updateSettings: (...args: unknown[]) => mockUpdateSettings(...args) },
}));

import { useStore } from "../store.js";
import { SettingsAssistantOrderSection } from "./SettingsAssistantOrderSection.js";

describe("Assistant order setting", () => {
  afterEach(() => {
    mockUpdateSettings.mockReset();
    useStore.setState({ assistantOrderEnabled: false });
  });

  // One server setting turns on both the Scribes' labelling and the lists' order, for every browser:
  // the switch saves it, and the store (which the lists read) takes the server's answer.
  it("saves the setting and follows the server's answer", async () => {
    mockUpdateSettings.mockResolvedValue({ assistantOrderEnabled: true });
    render(<SettingsAssistantOrderSection />);
    const toggle = screen.getByRole("switch", { name: "Assistant Order" });
    expect(toggle).toHaveAttribute("aria-checked", "false");

    fireEvent.click(toggle);

    expect(mockUpdateSettings).toHaveBeenCalledWith({ assistantOrderEnabled: true });
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    expect(useStore.getState().assistantOrderEnabled).toBe(true);
  });

  it("stays off and says why when saving fails", async () => {
    mockUpdateSettings.mockRejectedValue(new Error("Server unreachable"));
    render(<SettingsAssistantOrderSection />);
    fireEvent.click(screen.getByRole("switch", { name: "Assistant Order" }));
    expect(await screen.findByText("Server unreachable")).toBeInTheDocument();
    expect(useStore.getState().assistantOrderEnabled).toBe(false);
  });
});
