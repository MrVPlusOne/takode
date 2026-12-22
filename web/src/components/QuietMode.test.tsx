// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QuietModeState } from "../../shared/quiet-mode.js";
import { installQuietMode, useQuietModeStore } from "../utils/quiet-mode.js";
import { nextTimeOfDay, QuietModeButton, QuietModeIndicator } from "./QuietMode.js";

const HOUR = 3_600_000;
const NOW = new Date(2026, 11, 22, 23, 30).getTime();
const TEN = new Date(2026, 11, 23, 10).getTime();
let quiet: QuietModeState | null;
let posts: unknown[];

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date", "setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  quiet = null;
  posts = [];
  useQuietModeStore.setState({ quiet: null, usualReturnAt: TEN });
  // The server owns the state: the answer to a change is what the browser then shows.
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.body) {
        const change = JSON.parse(String(init.body)) as { on: boolean; until?: number };
        posts.push(change);
        quiet = change.on ? { since: NOW, ...(change.until ? { until: change.until } : {}), by: "user" } : null;
      }
      return new Response(JSON.stringify({ quiet, usualReturnAt: TEN }));
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup() {
  render(
    <>
      <QuietModeButton />
      <QuietModeIndicator />
    </>,
  );
  return { open: () => fireEvent.click(screen.getByTestId("sidebar-quiet-button")) };
}

describe("quiet mode menu", () => {
  // The user's nightly flow: the moon, then "until I'm usually back". The top bar's moon then shows on
  // every page and offers the way out.
  it("turns on until the usual return time and off again", async () => {
    const { open } = setup();
    expect(screen.queryByTestId("topbar-quiet-indicator")).not.toBeInTheDocument();
    open();
    expect(screen.queryByTestId("quiet-off")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("quiet-usual-return"));
    const indicator = await screen.findByTestId("topbar-quiet-indicator");
    expect(posts).toEqual([{ on: true, until: TEN }]);
    expect(indicator).toHaveAttribute("title", expect.stringContaining("10:00"));
    fireEvent.click(indicator);
    fireEvent.click(screen.getByTestId("quiet-off"));
    await waitFor(() => expect(screen.queryByTestId("topbar-quiet-indicator")).not.toBeInTheDocument());
    expect(posts.at(-1)).toEqual({ on: false });
  });

  it("offers hours, no end, and a time of the user's own", async () => {
    const { open } = setup();
    open();
    fireEvent.click(screen.getByTestId("quiet-3h"));
    open();
    fireEvent.click(screen.getByTestId("quiet-open"));
    open();
    fireEvent.change(screen.getByTestId("quiet-until-time"), { target: { value: "07:30" } });
    fireEvent.click(screen.getByTestId("quiet-until-set"));
    await waitFor(() => expect(posts).toHaveLength(3));
    expect((posts[0] as { until: number }).until - NOW - 3 * HOUR).toBeLessThan(10_000);
    expect(posts.slice(1)).toEqual([{ on: true }, { on: true, until: new Date(2026, 11, 23, 7, 30).getTime() }]);
  });

  // It is usual to be back at 10 the next morning, but at 11 AM that is 23 hours off: not a choice then.
  it("leaves the usual return time out when it is not near", () => {
    vi.setSystemTime(new Date(2026, 11, 22, 11));
    setup().open();
    expect(screen.queryByTestId("quiet-usual-return")).not.toBeInTheDocument();
  });

  it("says when an announced absence turned it on", () => {
    useQuietModeStore.setState({ quiet: { since: NOW, until: TEN, by: "away" } });
    setup().open();
    expect(screen.getByTestId("quiet-menu-header")).toHaveTextContent("On because you said you'd be away.");
  });

  // A page left open must stop showing it on time even if the server's word was missed.
  it("stops showing by itself at its end", async () => {
    useQuietModeStore.setState({ quiet: { since: NOW, until: NOW + HOUR, by: "user" } });
    setup();
    expect(screen.getByTestId("topbar-quiet-indicator")).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(HOUR + 100));
    expect(screen.queryByTestId("topbar-quiet-indicator")).not.toBeInTheDocument();
  });

  it("is read from the server when the page loads and when it comes back on screen", async () => {
    quiet = { since: NOW, by: "agent" };
    const stop = installQuietMode();
    await waitFor(() => expect(useQuietModeStore.getState().quiet).toEqual(quiet));
    quiet = null;
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(useQuietModeStore.getState().quiet).toBeNull());
    stop();
  });
});

describe("nextTimeOfDay", () => {
  it("is the next time the clock shows it", () => {
    expect(nextTimeOfDay("23:45", NOW)).toBe(new Date(2026, 11, 22, 23, 45).getTime());
    expect(nextTimeOfDay("09:00", NOW)).toBe(new Date(2026, 11, 23, 9).getTime());
    expect(nextTimeOfDay("", NOW)).toBeNull();
  });
});
