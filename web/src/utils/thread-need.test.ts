// @vitest-environment jsdom
/**
 * What a quest link's thread icon says: whether the quest's thread still wants something from the user.
 * It must agree with the Threads list, so it reads the same projection, and stay plain for whatever the
 * user put off or can't act on yet.
 */
import { renderHook } from "@testing-library/react";
import { LEADER_THREAD_TABS_PROJECTION } from "../../shared/leader-thread-tabs-projection.js";
import { syncedProjectionEntryId } from "../../shared/synced-projection.js";
import { useStore } from "../store.js";
import {
  createLeaderThreadTabsProjectionTab as tab,
  createLeaderThreadTabsProjectionValue,
} from "../test-fixtures/leader-thread-tabs-projection.js";
import { useThreadNeed } from "./thread-need.js";

function need(value: Record<string, unknown>, assistantOrderEnabled = false) {
  const entryId = syncedProjectionEntryId(LEADER_THREAD_TABS_PROJECTION, "leader");
  useStore.setState({
    assistantOrderEnabled,
    syncedProjectionKeys: new Set([entryId]),
    syncedProjectionValues: new Map([
      [entryId, { ...createLeaderThreadTabsProjectionValue(), threadStatuses: {}, ...value }],
    ]) as never,
  });
  return renderHook(() => useThreadNeed("leader", "q-7")).result.current;
}

const mark = { note: "Pick one", setAt: 100 };

describe("useThreadNeed", () => {
  it("names an open question before an unread result, and nothing for a quiet thread", () => {
    expect(need({ tabs: [tab("q-7", { attention: { needsInput: true, reviewUnread: true } })] })).toBe("question");
    expect(need({ tabs: [tab("q-7", { attention: { reviewUnread: true } })] })).toBe("unread");
    expect(need({ tabs: [tab("q-7"), tab("q-8", { attention: { needsInput: true } })] })).toBeNull();
  });

  it("says nothing about a question the user put off", () => {
    expect(need({ tabs: [tab("q-7", { attention: { mutedNeedsInput: true } })] })).toBeNull();
  });

  it("names the user's turn, unless its step waits on work or was put off", () => {
    expect(need({ yourTurn: { "q-7": mark } })).toBe("your-turn");
    expect(need({ yourTurn: { "q-7": mark }, threadStatuses: { "q-7": { kind: "waiting" } } })).toBeNull();
    expect(need({ yourTurn: { "q-7": { ...mark, snoozedUntil: Date.now() + 60_000 } } })).toBeNull();
    // Not now in the assistant order.
    const later = { triage: { "q-7": { notNowAt: 200 } } };
    expect(need({ yourTurn: { "q-7": mark }, ...later }, true)).toBeNull();
    expect(need({ yourTurn: { "q-7": mark } }, true)).toBe("your-turn");
  });
});
