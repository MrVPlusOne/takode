// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings } from "../api.js";

const mockUpdateSettings = vi.hoisted(() => vi.fn());
const mockSetInstructions = vi.hoisted(() => vi.fn());
vi.mock("../api.js", () => ({
  api: { updateSettings: (...args: unknown[]) => mockUpdateSettings(...args) },
}));
vi.mock("../api/assistant.js", () => ({
  assistantApi: {
    setInstructions: (text: string) => mockSetInstructions(text),
  },
}));

import { SettingsAssistantSection } from "./SettingsAssistantSection.js";

describe("assistant settings", () => {
  beforeEach(() => {
    mockUpdateSettings.mockReset();
    mockSetInstructions.mockReset();
  });

  it("runs on the leaders' backend by default and saves Codex when chosen", async () => {
    mockUpdateSettings.mockResolvedValue({ assistantBackend: "codex" });
    render(<SettingsAssistantSection settings={{ assistantBackend: "auto" } as AppSettings} />);
    const select = screen.getByLabelText("Assistant backend");
    expect(select).toHaveValue("auto");
    fireEvent.change(select, { target: { value: "codex" } });
    expect(mockUpdateSettings).toHaveBeenCalledWith({ assistantBackend: "codex" });
    await waitFor(() => expect(select).toHaveValue("codex"));
  });

  it("shows the context limit in K and saves a changed one in tokens", async () => {
    // The assistant keeps running; this limit is what bounds its cost, so the user can change it here.
    mockUpdateSettings.mockResolvedValue({ assistantContextLimitTokens: 288_000 });
    render(<SettingsAssistantSection settings={{ assistantContextLimitTokens: 256_000 } as AppSettings} />);
    const input = screen.getByLabelText("Assistant context limit");
    expect(input).toHaveValue("256");
    fireEvent.click(screen.getByRole("button", { name: "Increase Assistant context limit" }));
    expect(mockUpdateSettings).toHaveBeenCalledWith({ assistantContextLimitTokens: 288_000 });
    await waitFor(() => expect(input).toHaveValue("288"));
  });

  it("edits the user's instructions for it, saving only a changed text", async () => {
    mockSetInstructions.mockResolvedValue({ instructions: "A draft I asked for is my move." });
    render(<SettingsAssistantSection settings={{ assistantInstructions: "Old." } as AppSettings} />);
    const box = screen.getByLabelText("Instructions for the assistant");
    await waitFor(() => expect(box).toHaveValue("Old."));
    expect(screen.queryByText("Save")).toBeNull();
    fireEvent.change(box, { target: { value: "A draft I asked for is my move." } });
    fireEvent.click(screen.getByText("Save"));
    expect(mockSetInstructions).toHaveBeenCalledWith("A draft I asked for is my move.");
    await waitFor(() => expect(screen.queryByText("Save")).toBeNull());
  });
});
