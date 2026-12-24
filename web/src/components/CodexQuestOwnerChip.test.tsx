// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";

const writeClipboardTextMock = vi.hoisted(() => vi.fn(async (_text: string) => undefined));

vi.mock("../utils/copy-utils.js", () => ({
  writeClipboardText: (text: string) => writeClipboardTextMock(text),
}));

import { CodexQuestOwnerChip } from "./CodexQuestOwnerChip.js";

describe("CodexQuestOwnerChip", () => {
  it("copies an opaque Codex task ID without rendering a Takode session link", async () => {
    render(<CodexQuestOwnerChip owner={{ kind: "codex", sessionId: "01900000-7c2a-7790-8000-000000000003" }} />);

    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /copy codex task id/i }));

    await waitFor(() => {
      expect(writeClipboardTextMock).toHaveBeenCalledWith("01900000-7c2a-7790-8000-000000000003");
      expect(screen.getByText("Copied")).toBeInTheDocument();
    });
  });

  it("does not render for a Takode owner", () => {
    const { container } = render(<CodexQuestOwnerChip owner={{ kind: "takode", sessionId: "worker-1" }} />);
    expect(container).toBeEmptyDOMElement();
  });
});
