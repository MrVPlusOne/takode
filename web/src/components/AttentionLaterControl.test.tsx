// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttentionTriage } from "../../shared/attention-triage.js";
import { LEADER_THREAD_TABS_PROJECTION } from "../../shared/leader-thread-tabs-projection.js";
import { syncedProjectionEntryId } from "../../shared/synced-projection.js";
import { useStore } from "../store.js";
import { AttentionLaterControl, useAskLook } from "./AttentionLaterControl.js";

/**
 * Not now and Bring back where the user decides about an ask (its question card, its Your turn
 * chip), and the look recorded once they leave it (its row then shows Later in plain sight).
 */

const ARRIVED = Date.now() - 60_000;

/** The leader's tab projection with these triage entries, as the server publishes it. */
function publishTriage(triage: Record<string, AttentionTriage>) {
  const entryId = syncedProjectionEntryId(LEADER_THREAD_TABS_PROJECTION, "leader");
  useStore.setState({
    assistantOrderEnabled: true,
    sdkSessions: [{ sessionId: "leader", isOrchestrator: true }] as never,
    syncedProjectionKeys: new Set([entryId]),
    syncedProjectionValues: new Map([
      [
        entryId,
        {
          currentQuestStateVersion: 1,
          tabState: null,
          tabs: [],
          mainAttention: { needsInput: false, mutedNeedsInput: false, reviewUnread: false, updatedAt: 0, changedAt: 0 },
          threadStatuses: {},
          activePhaseSummary: [],
          triage,
        },
      ],
    ]) as never,
  });
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  useStore.setState({ assistantOrderEnabled: false });
});

const posted = (action: string) =>
  fetchMock.mock.calls
    .filter(([url]) => String(url).endsWith(`/attention/${action}`))
    .map(([, init]) => JSON.parse((init as { body: string }).body));

describe("AttentionLaterControl", () => {
  it("puts an ask off with Later on its chip, and takes it back with Undo", async () => {
    publishTriage({});
    render(<AttentionLaterControl leaderId="leader" askRef="q-4" arrivedAt={ARRIVED} variant="chip" />);
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    fireEvent.click(screen.getByRole("button", { name: "Until something new arrives" }));
    // The chip's own name turns into Later, so here only the way back shows.
    const undo = await screen.findByRole("button", { name: "Undo" });
    expect(screen.queryByTestId("attention-moved-to-later")).toBeNull();
    expect(posted("not-now")).toEqual([{ ref: "q-4" }]);
    fireEvent.click(undo);
    await waitFor(() => expect(screen.getByRole("button", { name: "Later" })).toBeInTheDocument());
    expect(posted("not-now")).toEqual([{ ref: "q-4" }, { ref: "q-4", undo: true }]);
  });

  // A question's card has one button for putting it off, with both ways behind it: it used to show
  // Not now and Remind me later side by side.
  it("offers one Later on a question's card, until something new or until a time", async () => {
    publishTriage({});
    render(<AttentionLaterControl leaderId="leader" askRef="n-4" arrivedAt={ARRIVED} variant="card" />);
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    fireEvent.click(screen.getByRole("button", { name: "Until something new arrives" }));
    expect(await screen.findByTestId("attention-moved-to-later")).toHaveTextContent("Moved to Later");
    expect(posted("not-now")).toEqual([{ ref: "n-4" }]);

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    fireEvent.click(await screen.findByRole("button", { name: "Later" }));
    const before = Date.now();
    fireEvent.click(screen.getByRole("button", { name: "1 hour" }));
    await waitFor(() => expect(posted("not-now")).toHaveLength(3));
    expect(posted("not-now")[2].until - before).toBeGreaterThanOrEqual(3_600_000);
  });

  // In Later it offers only Bring back; looked at and left, only Later (a look never moves an ask,
  // so there is nothing to bring back). Not a leader, or the order off: nothing at all.
  it("offers Bring back for an ask in Later, Later otherwise, and nothing outside the order", () => {
    publishTriage({ "n-4": { notNowAt: ARRIVED + 1 } });
    const { rerender } = render(
      <AttentionLaterControl leaderId="leader" askRef="n-4" arrivedAt={ARRIVED} variant="card" />,
    );
    expect(screen.getByText("In Later")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Later" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Bring back" }));
    expect(posted("bring-to-top")).toEqual([{ ref: "n-4" }]);

    act(() => publishTriage({ "n-4": { seenAt: ARRIVED + 1 } }));
    rerender(<AttentionLaterControl leaderId="leader" askRef="n-4" arrivedAt={ARRIVED} variant="card" />);
    expect(screen.getByRole("button", { name: "Later" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Bring back" })).toBeNull();

    act(() => useStore.setState({ assistantOrderEnabled: false }));
    expect(screen.queryByRole("button", { name: "Later" })).toBeNull();
  });
});

describe("useAskLook", () => {
  /** An IntersectionObserver the test drives: `show(true)` puts the observed element on screen. */
  let show: (onScreen: boolean) => void = () => {};
  beforeEach(() => {
    vi.useFakeTimers();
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
  afterEach(() => vi.useRealTimers());

  function Card({ skip = false }: { skip?: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    useAskLook(ref, { leaderId: "leader", askRef: "n-4", active: true, skip });
    return <div ref={ref}>card</div>;
  }

  // The look counts after two seconds on screen and is sent only when the card goes (the user leaves
  // the thread), with when it began: the order never moves the ask while they read it.
  it("sends a look of two seconds when the card leaves, and none for a glance or a started answer", () => {
    publishTriage({});
    const first = render(<Card />);
    act(() => show(true));
    act(() => vi.advanceTimersByTime(2_000));
    expect(posted("seen")).toEqual([]);
    first.unmount();
    expect(posted("seen")).toEqual([{ refs: ["n-4"], since: expect.any(Number) }]);

    const glance = render(<Card />);
    act(() => show(true));
    act(() => vi.advanceTimersByTime(1_000));
    act(() => show(false));
    glance.unmount();
    const drafting = render(<Card skip />);
    act(() => show(true));
    act(() => vi.advanceTimersByTime(3_000));
    drafting.unmount();
    expect(posted("seen")).toHaveLength(1);
  });
});
