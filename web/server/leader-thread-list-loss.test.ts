import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LeaderThreadTabsProjectionValue } from "../shared/leader-thread-tabs-projection.js";
import {
  leaderThreadListLoss,
  noteLeaderThreadListLoss,
  resetLeaderThreadListLossForTest,
  type LeaderThreadListLoss,
} from "./leader-thread-list-loss.js";

/** Only the parts of a leader's list the comparison reads. */
function list(
  tabs: Record<string, string | null>,
  steps: Record<string, string> = {},
  statuses: Record<string, string> = {},
): LeaderThreadTabsProjectionValue {
  return {
    tabs: Object.entries(tabs).map(([threadKey, title]) => ({ threadKey, title })),
    threadStatuses: Object.fromEntries(Object.entries(statuses).map(([key, summary]) => [key, { summary }])),
    triage: Object.fromEntries(Object.entries(steps).map(([key, step]) => [key, { label: { step } }])),
  } as unknown as LeaderThreadTabsProjectionValue;
}

const MINUTE = 60_000;

describe("what the user misses of a leader's thread list", () => {
  it("names the lost next steps, threads, titles and status lines, not shortened text", () => {
    const whole = list(
      { "q-1": "A long title", "q-2": "Two", "q-3": "Three" },
      { "q-1": "Choose one", "q-2": "Read it" },
      { "q-1": "still building", "q-2": "done" },
    );
    const sent = list({ "q-1": "A long", "q-2": null }, { "q-1": "Choose one", "q-2": "" }, { "q-1": "", "q-2": "do" });
    // q-9 waits too, but its label was already left out of the whole value (the cap on labels).
    expect(leaderThreadListLoss(whole, sent, ["q-1", "q-2", "q-9"])?.lost).toEqual({
      "next step": ["q-2", "q-9"],
      thread: ["q-3"],
      title: ["q-2"],
      "status line": ["q-1"],
    });
    // Steps of threads the user dealt with show nowhere, so losing them is no loss.
    const withoutSteps = list({ "q-1": "A", "q-2": "T", "q-3": "T" }, {}, { "q-1": "still", "q-2": "done" });
    expect(leaderThreadListLoss(whole, withoutSteps, [])).toBeNull();
  });
});

describe("the warning about it", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    resetLeaderThreadListLossForTest();
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const steps: LeaderThreadListLoss = { bytes: 140 * 1024, lost: { "next step": ["q-1", "n-2"] } };

  it("says what was lost, for whom and by how much", () => {
    noteLeaderThreadListLoss("leader-a", steps, 0);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "[leader-thread-tabs] The thread list of leader leader-a is too big to send whole (140 KB, limit 128 KB), " +
        "so the user doesn't see: 2 next steps (q-1, n-2)",
    );
  });

  it("logs once per episode although the list is rebuilt on every save", () => {
    // The list hovers around the limit: fitting for a moment doesn't start a new episode.
    for (let minute = 0; minute < 30; minute++) {
      noteLeaderThreadListLoss("leader-a", minute % 3 === 2 ? null : steps, minute * MINUTE);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    // Another leader has its own episode.
    noteLeaderThreadListLoss("leader-b", steps, 30 * MINUTE);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("logs again when another kind of thing goes too, and after the list fitted for a while", () => {
    noteLeaderThreadListLoss("leader-a", steps, 0);
    noteLeaderThreadListLoss("leader-a", { ...steps, lost: { ...steps.lost, thread: ["q-9"] } }, MINUTE);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.lastCall?.[0]).toContain("1 thread (q-9)");
    noteLeaderThreadListLoss("leader-a", null, 2 * MINUTE);
    noteLeaderThreadListLoss("leader-a", steps, 12 * MINUTE);
    expect(warn).toHaveBeenCalledTimes(3);
  });
});
