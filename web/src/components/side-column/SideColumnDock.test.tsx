// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../api.js", () => ({ api: {} }));
vi.mock("./SideColumn.js", () => ({
  SideColumn: ({ leaderId, variant }: { leaderId: string | null; variant: string }) => (
    <div data-testid="mock-side-column" data-variant={variant}>
      {leaderId}
    </div>
  ),
}));

import { useStore } from "../../store.js";
import { useLibraryNav } from "../../utils/library-nav.js";
import { setSideSheetOpen, useSideColumnOpenState } from "../../utils/side-column-open.js";
import { openInSide, showMainView, useSideColumnStore } from "../../utils/side-column.js";
import {
  MAIN_VIEW_MIN_WIDTH,
  resetSideColumnDockForTest,
  SideColumnDock,
  SideColumnPhoneSheet,
} from "./SideColumnDock.js";

/**
 * Where the side column sits: beside the conversation on desktop, collapsible to a slim rail, with
 * a divider that can take the row beside the sessions panel less the main view's minimum; a sheet
 * on phones that stays closed until asked and keeps its place once dismissed.
 */

afterEach(() => {
  resetSideColumnDockForTest();
  useSideColumnStore.setState({ items: [], tab: undefined, focus: undefined, focusAt: undefined });
  vi.restoreAllMocks();
  localStorage.clear();
  useSideColumnOpenState.setState({ open: true, sheet: false });
  useStore.getState().reset();
});

function leaderOnScreen() {
  useStore.setState({
    sdkSessions: [{ sessionId: "l1", isOrchestrator: true, state: "connected", cwd: "/", createdAt: 1 }],
  } as never);
  return showMainView("l1", "q-2713");
}

describe("SideColumnDock", () => {
  it("starts collapsed when empty, opens when something is put there, and collapses to a rail and back", async () => {
    // An empty open column only took room beside the conversation.
    const shown = leaderOnScreen();
    render(<SideColumnDock />);
    expect(await screen.findByTestId("side-column-rail")).toBeInTheDocument();
    act(() => void openInSide({ kind: "quest", questId: "q-1" }));
    expect(await screen.findByTestId("side-column-panel")).toBeInTheDocument();
    expect(screen.getByTestId("mock-side-column")).toHaveTextContent("l1");
    act(() => useSideColumnOpenState.setState({ open: false }));
    const rail = await screen.findByTestId("side-column-rail");
    fireEvent.click(within(rail).getByRole("button", { name: "Show the side column" }));
    expect(await screen.findByTestId("side-column-panel")).toBeInTheDocument();
    shown();
  });

  it("opens the Library from the collapsed rail", async () => {
    // Jiayi (Nov 12): the collapsed rail's gallery button made the Library easy to reach.
    const shown = leaderOnScreen();
    useSideColumnOpenState.setState({ open: false });
    render(<SideColumnDock />);
    const rail = await screen.findByTestId("side-column-rail");
    fireEvent.click(within(rail).getByRole("button", { name: "Open the artifact gallery" }));
    expect(useLibraryNav.getState().leaderId).toBe("l1");
    shown();
  });

  it("starts open when the column holds something", async () => {
    useSideColumnStore.setState({ items: [{ id: "a", kind: "quest", questId: "q-1" }] });
    const shown = leaderOnScreen();
    render(<SideColumnDock />);
    expect(await screen.findByTestId("side-column-panel")).toBeInTheDocument();
    shown();
  });

  it("can take the row beside the sessions panel, less the main view's minimum", async () => {
    // Jiayi (Nov 3): the divider stopped at 820 px, about 40% of a wide window. Now only the main
    // view's minimum (MAIN_VIEW_MIN_WIDTH) limits it: a 1600 px window with a 260 px sessions panel
    // leaves a 1340 px row, so the column can be 920 px.
    vi.stubGlobal("innerWidth", 1600);
    localStorage.setItem("cc-split-widths", JSON.stringify({ "topic-panel": 0.9 }));
    useSideColumnStore.setState({ items: [{ id: "a", kind: "quest", questId: "q-1" }] });
    const shown = leaderOnScreen();
    const row = document.body.appendChild(document.createElement("div"));
    Object.defineProperty(row, "clientWidth", { value: 1340 });
    try {
      render(<SideColumnDock />, { container: row });
      const column = (await screen.findByTestId("side-column-panel")).parentElement!;
      await waitFor(() => expect(column.style.getPropertyValue("--split-w")).toBe(`${1340 - MAIN_VIEW_MIN_WIDTH}px`));
    } finally {
      shown();
      vi.unstubAllGlobals();
    }
  });
});

describe("SideColumnPhoneSheet", () => {
  it("opens as a sheet on phones, stays closed until asked, and stays mounted once dismissed", async () => {
    const { rerender } = render(<SideColumnPhoneSheet leaderId="l1" threadKey="main" />);
    expect(screen.queryByTestId("side-column-panel")).toBeNull();
    act(() => setSideSheetOpen(true));
    rerender(<SideColumnPhoneSheet leaderId="l1" threadKey="main" />);
    expect(await screen.findByTestId("mock-side-column")).toHaveAttribute("data-variant", "sheet");
    const column = screen.getByTestId("mock-side-column");
    act(() => setSideSheetOpen(false));
    // It slides away first, then hides; reopening shows the same element, so it comes back as left.
    await waitFor(() => expect(screen.queryByTestId("side-column-panel")).not.toBeVisible());
    act(() => setSideSheetOpen(true));
    expect(screen.getByTestId("side-column-panel")).toBeVisible();
    expect(screen.getByTestId("mock-side-column")).toBe(column);
  });
});
