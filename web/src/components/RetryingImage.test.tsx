// @vitest-environment jsdom

import { act, fireEvent, render, screen } from "@testing-library/react";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RetryingImage } from "./RetryingImage.js";

describe("RetryingImage", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const image = () => screen.getByRole("img", { hidden: true });

  it("tries a new image element after a passing failure, and reports only a lasting one", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("picture"));
    const onError = vi.fn();
    const onRetry = vi.fn();
    render(<RetryingImage src="/a.png" alt="a" onError={onError} onRetry={onRetry} />);
    const first = image();
    fireEvent.error(first);
    expect(onRetry).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(image()).not.toBe(first);
    expect(onError).not.toHaveBeenCalled();

    fetchSpy.mockImplementation(async () => Response.json({ error: "gone" }, { status: 404 }));
    fireEvent.error(image());
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(onError).toHaveBeenCalledExactlyOnceWith({ missing: true, reason: "gone" });
  });

  it("reports a failed local preview at once, so its server copy can take over", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const onError = vi.fn();
    render(<RetryingImage src="blob:http://localhost/1" alt="local" onError={onError} />);
    fireEvent.error(image());
    expect(onError).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("resumes when a kept conversation is shown again after it was hidden mid-wait", async () => {
    // Hiding a kept conversation runs effect cleanups but keeps the failed element.
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    const view = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <RetryingImage src="/a.png" alt="a" />
      </Activity>
    );
    const { rerender } = render(view("visible"));
    const first = image();
    fireEvent.error(first);
    await act(() => vi.advanceTimersByTimeAsync(100));
    rerender(view("hidden"));
    const asked = fetchSpy.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetchSpy).toHaveBeenCalledTimes(asked);

    fetchSpy.mockImplementation(async () => new Response("picture"));
    rerender(view("visible"));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(image()).not.toBe(first);
  });
});
