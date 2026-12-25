// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UiLogEvent } from "../shared/ui-log.js";
import {
  _resetListFreshnessForTest,
  noteDetailRead,
  noteSessionListRead,
  setConnectionDoubt,
  useListCatchingUp,
} from "./list-freshness.js";
import { setUiLogSink } from "./utils/ui-log-sink.js";

let logged: UiLogEvent[];

beforeEach(() => {
  vi.useFakeTimers();
  _resetListFreshnessForTest();
  logged = [];
  setUiLogSink((event) => logged.push(event));
});

afterEach(() => {
  vi.useRealTimers();
  setUiLogSink(null);
});

const comeBack = () => document.dispatchEvent(new Event("visibilitychange"));
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe("useListCatchingUp", () => {
  it("says so when the list has been old for a second after coming back, and logs how long it was", () => {
    noteSessionListRead(Date.now(), { full: false });
    const { result } = renderHook(() => useListCatchingUp());
    wait(1000);
    comeBack();
    wait(500);
    // Most returns are done by now; a note would only blink.
    expect(result.current).toBe(false);
    wait(1000);
    expect(result.current).toBe(true);
    noteSessionListRead(Date.now(), { full: false });
    wait(500);
    expect(result.current).toBe(false);
    expect(logged).toEqual([expect.objectContaining({ k: "slow", what: "list", ms: 2000 })]);
  });

  it("covers a read that went out before the page came back, a leader's own list and failing polls", () => {
    const { result } = renderHook(() => useListCatchingUp());
    // Nothing was read yet: there is no list to be behind.
    wait(20_000);
    expect(result.current).toBe(false);

    const before = Date.now();
    wait(1000);
    comeBack();
    noteSessionListRead(before, { full: false });
    wait(1500);
    expect(result.current).toBe(true);

    noteSessionListRead(Date.now(), { full: false });
    noteDetailRead("leader", true);
    wait(500);
    expect(result.current).toBe(false);
    wait(1000);
    expect(result.current).toBe(true);
    noteDetailRead("leader", false);
    wait(500);
    expect(result.current).toBe(false);
    wait(17_000);
    expect(result.current).toBe(true);
  });

  // While the socket is in doubt a poll without its part proves nothing; one read in full does.
  it("trusts only a full read while the connection is in doubt", () => {
    const doubt = Date.now();
    noteSessionListRead(doubt, { full: false });
    setConnectionDoubt(() => doubt);
    const { result } = renderHook(() => useListCatchingUp());
    wait(1500);
    noteSessionListRead(Date.now(), { full: false });
    wait(500);
    expect(result.current).toBe(true);
    noteSessionListRead(Date.now(), { full: true });
    wait(500);
    expect(result.current).toBe(false);
  });
});
