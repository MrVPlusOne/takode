// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";

import { NavigationButtons } from "./NavigationButtons.js";

/** A stand-in for the browser's Navigation API, which jsdom lacks. */
class FakeNavigation extends EventTarget {
  canGoBack = false;
  canGoForward = false;
  move(canGoBack: boolean, canGoForward: boolean) {
    this.canGoBack = canGoBack;
    this.canGoForward = canGoForward;
    this.dispatchEvent(new Event("currententrychange"));
  }
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

// Its Recently viewed button is covered in `RecentlyViewed.test.tsx`.
describe("NavigationButtons", () => {
  // Back and Forward follow the browser's own history: each is disabled when the Navigation
  // API says there is no step in that direction, and they update as the user moves.
  it("enables back and forward from the browser's history position", () => {
    const navigation = new FakeNavigation();
    vi.stubGlobal("navigation", navigation);
    render(<NavigationButtons />);

    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Forward" })).toBeDisabled();

    act(() => navigation.move(true, false));
    expect(screen.getByRole("button", { name: "Back" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Forward" })).toBeDisabled();

    const back = vi.spyOn(history, "back").mockImplementation(() => {});
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(back).toHaveBeenCalledTimes(1);
    back.mockRestore();
  });

  // Browsers without the Navigation API cannot say where in history they are, so both
  // buttons stay usable rather than being stuck disabled.
  it("keeps both buttons enabled without the Navigation API", () => {
    render(<NavigationButtons />);
    expect(screen.getByRole("button", { name: "Back" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Forward" })).toBeEnabled();
  });
});
