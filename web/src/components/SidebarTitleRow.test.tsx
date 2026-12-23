// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";

import { lookingAtScene, noteSceneOnScreen, setLookingAtScene } from "../scenic/scene-look.js";
import { useStore } from "../store.js";
import { SidebarTitleRow } from "./SidebarTitleRow.js";

vi.mock("../hooks/useDesktopShellLayout.js", () => ({ useDesktopShellLayout: () => false }));
vi.mock("./NavigationButtons.js", () => ({ NavigationButtons: () => null }));

// The sidebar's app logo follows Takode's theme: the night painting in the dark theme, and it
// switches live when the theme changes.
it("shows the day logo in the light theme and the night logo in the dark theme", () => {
  act(() => useStore.setState({ darkMode: false }));
  const { container } = render(<SidebarTitleRow />);
  const logo = () => container.querySelector("img")!.getAttribute("src");
  expect(logo()).toBe("/app-logo.png");

  act(() => useStore.setState({ darkMode: true }));
  expect(logo()).toBe("/app-logo-night.png");
});

// On the phone the panel covers the conversation, so it closes as the scenery opens.
it("opens the scenery from the logo while a scenic background is on screen, and closes a phone's panel", () => {
  act(() => useStore.setState({ scenicBackground: "starfall", sidebarOpen: true }));
  const gone = noteSceneOnScreen();
  render(<SidebarTitleRow search={<input />} />);
  fireEvent.click(screen.getByTestId("scene-look-button"));
  expect(lookingAtScene()).toBe(true);
  expect(useStore.getState().sidebarOpen).toBe(false);
  act(() => {
    setLookingAtScene(false);
    gone();
  });
});
