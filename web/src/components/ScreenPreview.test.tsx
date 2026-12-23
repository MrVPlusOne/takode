// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fingerTap } from "../test-fixtures/finger-tap.js";
import { setRememberedFolded } from "../utils/remembered-folds.js";
import { ScreenPreview } from "./ScreenPreview.js";

vi.mock("./Lightbox.js", () => ({ Lightbox: ({ src }: { src: string }) => <img src={src} alt="Enlarged" /> }));

const streams: FakeStream[] = [];
class FakeStream {
  onmessage?: (message: { data: string }) => void;
  close = vi.fn();
  constructor(readonly url: string) {
    streams.push(this);
  }
  show(id: string | null) {
    act(() =>
      this.onmessage?.({
        data: JSON.stringify(id && { id, threadKey: "main", label: "Chrome", timestamp: Date.now() }),
      }),
    );
  }
}

let intersect: (visible: boolean) => void;
beforeEach(() => {
  vi.stubGlobal("EventSource", FakeStream);
  vi.stubGlobal("devicePixelRatio", 2);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 150));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {
        intersect = (isIntersecting) => act(() => callback([{ isIntersecting }]));
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  streams.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("only fetches pictures when unfolded, follows new frames and clears when the agent stops", () => {
  // The fold is shared by the leader's thread and worker in this browser.
  setRememberedFolded("feed:screen-preview", true);
  const view = render(<ScreenPreview sessionId="worker" />);
  const stream = streams[0]!;
  stream.show("one");
  expect(screen.queryByRole("img")).toBeNull();
  fingerTap(screen.getByTestId("screen-preview-fold"));
  // Offscreen, even an unfolded preview must not request pixels.
  expect(screen.queryByRole("img")).toBeNull();
  intersect(true);
  expect(screen.getByRole("img")).toHaveAttribute(
    "src",
    "/api/sessions/worker/screen-preview/one?width=400&height=300",
  );
  stream.show("two");
  expect(screen.getByRole("img")).toHaveAttribute(
    "src",
    "/api/sessions/worker/screen-preview/two?width=400&height=300",
  );
  intersect(false);
  expect(screen.queryByRole("img")).toBeNull();
  intersect(true);
  fingerTap(screen.getByTestId("screen-preview-zoom"));
  expect(screen.getByRole("img")).toHaveAttribute("src", "/api/sessions/worker/screen-preview/two?full=1");
  stream.show(null);
  expect(screen.queryByTestId("screen-preview")).toBeNull();
  view.unmount();
  expect(stream.close).toHaveBeenCalledOnce();
});

it("cannot show a late frame in a different thread or session", () => {
  // A queued callback from a closed stream must not populate the newly selected worker.
  const view = render(<ScreenPreview sessionId="leader" threadKey="topic:other" />);
  streams[0]!.show("hidden");
  expect(screen.queryByTestId("screen-preview")).toBeNull();
  view.rerender(<ScreenPreview sessionId="worker" />);
  streams[0]!.show("stale");
  expect(screen.queryByTestId("screen-preview")).toBeNull();
  streams[1]!.show("visible");
  expect(screen.getByTestId("screen-preview")).toBeVisible();
});

it("disconnects while backgrounded and waits for the current picture on return", () => {
  // Mobile browsers keep tabs alive between visits. Don't keep downloading in the background.
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  setRememberedFolded("feed:screen-preview", false);
  render(<ScreenPreview sessionId="worker" />);
  streams[0]!.show("first");
  intersect(true);
  expect(screen.getByRole("img")).toBeVisible();
  hidden.mockReturnValue(true);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(streams[0]!.close).toHaveBeenCalledOnce();
  expect(screen.queryByRole("img")).toBeNull();
  hidden.mockReturnValue(false);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(streams).toHaveLength(2);
  expect(screen.queryByRole("img")).toBeNull();
});
