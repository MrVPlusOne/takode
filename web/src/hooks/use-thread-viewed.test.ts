// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useThreadViewed } from "./use-thread-viewed.js";

// Jiayi, Nov 10: "focusing on a chat for more than 2 seconds counts as viewing". A view is reported to
// its session on the server, which lists it in Recently viewed and moves a leader's thread up the Threads view.

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const posted = () =>
  fetchMock.mock.calls.map(([url, init]) => [url, JSON.parse((init as RequestInit).body as string).threadKey]);

it("reports a thread once its chat has stayed focused for two seconds, and again on each new focus", () => {
  const { rerender } = renderHook((props: Parameters<typeof useThreadViewed>[0]) => useThreadViewed(props), {
    initialProps: { sessionId: "leader-1", viewKey: "q-7", focused: true },
  });
  act(() => vi.advanceTimersByTime(1_900));
  expect(fetchMock).not.toHaveBeenCalled(); // a glance on the way elsewhere is not a view
  act(() => vi.advanceTimersByTime(200));
  expect(posted()).toEqual([["/api/sessions/leader-1/thread-viewed", "q-7"]]);

  rerender({ sessionId: "leader-1", viewKey: "q-7", focused: false });
  rerender({ sessionId: "leader-1", viewKey: "q-7", focused: true });
  act(() => vi.advanceTimersByTime(2_100));
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("reports the leader log as Main's thread and nothing for Home or unfocused chats", () => {
  const { rerender } = renderHook((props: Parameters<typeof useThreadViewed>[0]) => useThreadViewed(props), {
    initialProps: { sessionId: "leader-1" as string | null, viewKey: "main" as string | null, focused: true },
  });
  act(() => vi.advanceTimersByTime(5_000));
  rerender({ sessionId: "leader-1", viewKey: "q-8", focused: false });
  act(() => vi.advanceTimersByTime(5_000));
  rerender({ sessionId: null, viewKey: "q-8", focused: true });
  act(() => vi.advanceTimersByTime(5_000));
  expect(fetchMock).not.toHaveBeenCalled();

  rerender({ sessionId: "leader-1", viewKey: "all", focused: true });
  act(() => vi.advanceTimersByTime(2_100));
  expect(posted()).toEqual([["/api/sessions/leader-1/thread-viewed", "main"]]);
});

it("reports a session without threads by itself", () => {
  // Recently viewed lists every conversation, a worker's too (Jiayi, Dec 22).
  renderHook(() => useThreadViewed({ sessionId: "worker-1", viewKey: null, focused: true }));
  act(() => vi.advanceTimersByTime(2_100));
  expect(posted()).toEqual([["/api/sessions/worker-1/thread-viewed", undefined]]);
});
