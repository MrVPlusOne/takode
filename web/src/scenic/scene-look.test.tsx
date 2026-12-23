// @vitest-environment jsdom
/**
 * Looking at the scenery: the ways in (the app's picture, holding a bare spot of the painting), the ways
 * out (a click or a key), Takode coming back as it was, and nothing being read meanwhile. How the
 * scene draws at each level is tested with its runner.
 */
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { THREAD_READ_DWELL_MS, useThreadReadOnScreen } from "../hooks/use-thread-read-on-screen.js";
import { useStore } from "../store.js";
import {
  conversationReadable,
  lookingAtScene,
  noteSceneOnScreen,
  SceneLookEase,
  setLookingAtScene,
} from "./scene-look.js";
import { SceneLook, SceneLookPicture } from "./SceneLook.js";
import { glide } from "./ScenicBackdrop.js";

let sceneGone: () => void = () => {};
let touch = false;

beforeEach(() => {
  vi.useFakeTimers();
  touch = false;
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("coarse") && touch }));
  useStore.setState({ scenicBackground: "starfall" });
  sceneGone = noteSceneOnScreen();
});

afterEach(() => {
  act(() => {
    setLookingAtScene(false);
    sceneGone();
  });
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The app as far as the look cares: a pane with the painting, and a card and a message box on it. */
function App() {
  const root = useRef<HTMLDivElement>(null);
  return (
    <>
      <div ref={root} data-testid="app">
        <SceneLook root={root} />
        <SceneLookPicture shown>
          <img alt="" data-testid="picture" />
        </SceneLookPicture>
        <div data-scene-pane="">
          <div data-testid="feed">
            <div data-testid="gap" />
            <div data-testid="time">3:02 PM</div>
            <div data-testid="card" style={{ backgroundColor: "white" }}>
              <p data-testid="card-text">An answer</p>
            </div>
          </div>
          <input data-testid="message-box" />
        </div>
      </div>
    </>
  );
}

const press = (testId: string) =>
  fireEvent.pointerDown(screen.getByTestId(testId), { button: 0, isPrimary: true, clientX: 50, clientY: 50 });
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe("opening and closing the look", () => {
  it("sets Takode aside from the app's picture, and a click brings it back with the message box focused", () => {
    render(<App />);
    const app = screen.getByTestId("app");
    screen.getByTestId("message-box").focus();
    fireEvent.click(screen.getByTestId("scene-look-button"));
    expect(app.dataset.sceneLook).toBe("away");
    expect(app.inert).toBe(true);
    (document.activeElement as HTMLElement).blur(); // A browser blurs what turns inert; jsdom doesn't.
    fireEvent.click(screen.getByTestId("scene-look-back"));
    expect(app.dataset.sceneLook).toBe("back");
    expect(app.inert).toBe(false);
    expect(screen.getByTestId("message-box")).toHaveFocus();
    wait(1000);
    // Nothing of the look stays on the app, so its styles touch nothing in everyday use.
    expect(app.dataset.sceneLook).toBeUndefined();
    expect(screen.queryByTestId("scene-look-back")).not.toBeInTheDocument();
  });

  it("writes the way back only once Takode is out of sight, and for a while", () => {
    render(<App />);
    fireEvent.click(screen.getByTestId("scene-look-button"));
    const words = screen.getByText("Click or press any key to go back");
    const shows = () => words.classList.contains("opacity-100");
    expect(shows()).toBe(false);
    wait(1000);
    expect(shows()).toBe(false);
    wait(400);
    expect(shows()).toBe(true);
    wait(4000);
    expect(shows()).toBe(false);
  });

  it("does not bring up a phone's keyboard on the way back", () => {
    touch = true;
    render(<App />);
    screen.getByTestId("message-box").focus();
    fireEvent.click(screen.getByTestId("scene-look-button"));
    (document.activeElement as HTMLElement).blur();
    fireEvent.click(screen.getByTestId("scene-look-back"));
    expect(screen.getByTestId("message-box")).not.toHaveFocus();
  });

  it("closes on a key without typing it, but not on a shortcut such as a screenshot's", () => {
    render(<App />);
    fireEvent.click(screen.getByTestId("scene-look-button"));
    fireEvent.keyDown(window, { key: "4", metaKey: true, shiftKey: true });
    expect(lookingAtScene()).toBe(true);
    // fireEvent returns false when the default action was prevented.
    expect(fireEvent.keyDown(window, { key: "a" })).toBe(false);
    expect(lookingAtScene()).toBe(false);
  });

  it("offers nothing without a scenic background or while no scene is on screen", () => {
    const { rerender } = render(<App />);
    act(() => sceneGone());
    sceneGone = () => {};
    expect(screen.queryByTestId("scene-look-button")).not.toBeInTheDocument();
    expect(screen.getByTestId("picture")).toBeInTheDocument();
    act(() => setLookingAtScene(true));
    expect(lookingAtScene()).toBe(false);
    act(() => {
      sceneGone = noteSceneOnScreen();
      useStore.setState({ scenicBackground: "off" });
    });
    rerender(<App />);
    expect(screen.queryByTestId("scene-look-button")).not.toBeInTheDocument();
  });

  it("ends when the scene leaves the screen", () => {
    render(<App />);
    fireEvent.click(screen.getByTestId("scene-look-button"));
    act(() => sceneGone());
    sceneGone = () => {};
    expect(screen.queryByTestId("scene-look-back")).not.toBeInTheDocument();
    expect(screen.getByTestId("app").inert).toBe(false);
  });
});

describe("finding the way in", () => {
  // Kept on the device, so each one introduces it once in a while until it has been used there.
  beforeEach(() => localStorage.clear());

  it("introduces itself for a moment, the first few times only", () => {
    for (const introduced of [true, true, true, false]) {
      const { unmount } = render(<App />);
      expect(screen.queryByTestId("scene-look-introduction") !== null).toBe(introduced);
      wait(8000);
      expect(screen.queryByTestId("scene-look-introduction")).not.toBeInTheDocument();
      unmount();
    }
  });

  it("stops introducing itself once used", () => {
    const { unmount } = render(<App />);
    fireEvent.click(screen.getByTestId("scene-look-button"));
    fireEvent.click(screen.getByTestId("scene-look-back"));
    unmount();
    render(<App />);
    expect(screen.queryByTestId("scene-look-introduction")).not.toBeInTheDocument();
  });
});

describe("holding the painting", () => {
  it("opens the look after a long hold on a bare spot, and lifting the finger does not close it", () => {
    render(<App />);
    screen.getByTestId("message-box").focus();
    press("gap");
    screen.getByTestId("message-box").blur(); // As a browser does for a press outside it.
    wait(300);
    // Takode leans away first, so a hold that is not meant is seen in time.
    expect(screen.getByTestId("app").dataset.sceneLook).toBe("leaning");
    wait(400);
    expect(lookingAtScene()).toBe(true);
    fireEvent.pointerUp(window);
    fireEvent.click(screen.getByTestId("scene-look-back"));
    expect(lookingAtScene()).toBe(true);
    wait(400);
    fireEvent.click(screen.getByTestId("scene-look-back"));
    expect(lookingAtScene()).toBe(false);
  });

  it.each([
    ["a tap", () => fireEvent.pointerUp(window)],
    ["a scroll that starts there", () => fireEvent.pointerMove(window, { clientX: 50, clientY: 70 })],
    ["a gesture the browser takes over", () => fireEvent.pointerCancel(window)],
  ])("does nothing for %s", (_name, end) => {
    render(<App />);
    press("gap");
    wait(300);
    end();
    wait(2000);
    expect(lookingAtScene()).toBe(false);
    expect(screen.getByTestId("app").dataset.sceneLook).toBeUndefined();
  });

  it.each(["card", "card-text", "time", "message-box", "scene-look-button"])("does nothing on %s", (testId) => {
    render(<App />);
    press(testId);
    wait(2000);
    expect(lookingAtScene()).toBe(false);
  });
});

describe("what arrives while you look", () => {
  it("is not read until Takode is back and has been on screen for its usual time", () => {
    const { result } = renderHook(() => useThreadReadOnScreen("leader:q-1", true));
    act(() => setLookingAtScene(true));
    expect(conversationReadable()).toBe(false);
    wait(THREAD_READ_DWELL_MS * 10);
    expect(result.current).toBe(false);
    act(() => setLookingAtScene(false));
    wait(THREAD_READ_DWELL_MS - 100);
    expect(result.current).toBe(false);
    wait(200);
    expect(result.current).toBe(true);
  });
});

describe("how alive the scene is", () => {
  it("rises and falls smoothly, picking up where it is when you change your mind", () => {
    const ease = new SceneLookEase();
    expect(ease.update(0)).toBe(0);
    setLookingAtScene(true);
    let last = 0;
    for (let at = 0.1; at < 1.2; at += 0.1) {
      const look = ease.update(at);
      expect(look).toBeGreaterThan(last);
      expect(look - last).toBeLessThan(0.1);
      last = look;
    }
    setLookingAtScene(false);
    const turned = ease.update(1.15);
    expect(turned).toBeLessThan(last);
    expect(last - turned).toBeLessThan(0.15);
    expect(ease.update(5)).toBe(0);
    setLookingAtScene(true);
    expect(ease.update(60)).toBe(1);
  });
});

describe("the scenery's way from its pane to the window", () => {
  // A pane beside an open side column, narrower than the painting, in a window wider than it.
  const pane = { left: 234, top: 37, width: 810, height: 863 };
  const window_ = { left: 0, top: 0, width: 1440, height: 900 };
  const painting = { aspect: 1.25, at: [1, 0.5] as const };
  /** Where the painting itself lies when it covers `box`. */
  const lies = (box: typeof pane) => {
    const width = Math.max(box.width, box.height * painting.aspect);
    return { left: box.left + (box.width - width) * painting.at[0], width };
  };

  it("moves everything in the painting steadily one way", () => {
    // It used to drift right and then back left: the trees at the left peeked out and left again.
    const steps = glide(pane, window_, painting);
    expect(steps[0]).toEqual(pane);
    expect(steps.at(-1)).toEqual(window_);
    for (const part of [0.05, 0.5, 0.85]) {
      const places: number[] = [];
      for (let at = 0; at <= 1.0001; at += 0.05) {
        const step = Math.min(steps.length - 2, Math.floor(at * (steps.length - 1)));
        const share = at * (steps.length - 1) - step;
        const [a, b] = [steps[step]!, steps[step + 1]!];
        const mix = (side: keyof typeof pane) => a[side] + (b[side] - a[side]) * share;
        const { left, width } = lies({
          left: mix("left"),
          top: mix("top"),
          width: mix("width"),
          height: mix("height"),
        });
        places.push(left + part * width);
      }
      const moves = places.slice(1).map((place, index) => place - places[index]!);
      for (const move of moves) expect(move).toBeCloseTo(moves[0]!, 3);
    }
  });

  it("goes straight where the painting loses the same sides in both", () => {
    expect(glide({ ...pane, width: 1170 }, window_, painting)).toHaveLength(2);
  });
});
