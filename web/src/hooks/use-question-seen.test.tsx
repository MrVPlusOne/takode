// @vitest-environment jsdom
import { act, fireEvent, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const markQuestionSeen = vi.hoisted(() => vi.fn());
vi.mock("../api.js", () => ({ api: { markQuestionSeen } }));

import { useQuestionSeen } from "./use-question-seen.js";

/** An IntersectionObserver the test drives: `show(true)` puts the card on screen. */
let show: (onScreen: boolean) => void = () => {};
let nextId = 0;

function Card({ id }: { id: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useQuestionSeen(ref, { sessionId: "leader", notificationId: id, due: true });
  return <div ref={ref}>card</div>;
}

function device(handheld: boolean) {
  vi.stubGlobal("matchMedia", () => ({ matches: handheld }));
}

// A question reported as seen never rings the phone, so a screen left on with nobody there must not
// report one: that question would wait without any sound.
describe("useQuestionSeen", () => {
  let id: string;
  beforeEach(() => {
    vi.useFakeTimers();
    markQuestionSeen.mockReset().mockResolvedValue({ ok: true });
    id = `n-${++nextId}`;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
          show = (onScreen) => callback([{ isIntersecting: onScreen }]);
        }
        observe() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("on a computer, takes someone moving or typing while the card shows", () => {
    device(false);
    render(<Card id={id} />);
    act(() => show(true));
    act(() => vi.advanceTimersByTime(10 * 60_000));
    expect(markQuestionSeen).not.toHaveBeenCalled();
    fireEvent.pointerMove(document.body);
    fireEvent.pointerMove(document.body);
    expect(markQuestionSeen.mock.calls).toEqual([["leader", id]]);
  });

  it("does not count a glance, or input after the card left the screen", () => {
    device(false);
    render(<Card id={id} />);
    act(() => show(true));
    act(() => vi.advanceTimersByTime(500));
    fireEvent.keyDown(document.body);
    act(() => show(false));
    act(() => vi.advanceTimersByTime(5_000));
    fireEvent.keyDown(document.body);
    expect(markQuestionSeen).not.toHaveBeenCalled();
  });

  it("on a phone, two seconds on screen are enough", () => {
    device(true);
    render(<Card id={id} />);
    act(() => show(true));
    act(() => vi.advanceTimersByTime(2_000));
    expect(markQuestionSeen).toHaveBeenCalledTimes(1);
  });
});
