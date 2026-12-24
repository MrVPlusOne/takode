// @vitest-environment jsdom
/**
 * Nothing unread is ever in Other (the user empties the list by going through all but Other). A question
 * there, dated for later or waiting on running work, used to stand for its whole thread, so new results
 * went to Other with it: one waited three hours unseen (Dec 23). Checked on what every surface reads: the
 * rows, the bell's count, Next and a leader's tabs.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../api.js", () => ({
  api: {
    getSessionNotifications: vi.fn(() => new Promise(() => {})),
    getQuestTitles: vi.fn().mockResolvedValue({ quests: [], missingQuestIds: [] }),
  },
}));

import type { AttentionTriage } from "../../shared/attention-triage.js";
import { LEADER_THREAD_TABS_PROJECTION } from "../../shared/leader-thread-tabs-projection.js";
import { syncedProjectionEntryId } from "../../shared/synced-projection.js";
import { useThreadsCount } from "../components/AttentionCount.js";
import { groupThreads } from "../components/ThreadTabGroups.js";
import { useStore } from "../store.js";
import { createLeaderThreadTabsProjectionValue } from "../test-fixtures/leader-thread-tabs-projection.js";
import type { SessionNotification } from "../types.js";
import { walkedItems } from "../utils/attention-threads.js";
import { useNextAttention } from "./useNextAttention.js";
import { useSessionAttention } from "./useSessionAttention.js";

const HOUR = 3_600_000;
const NOW = Date.now();
const DATED: AttentionTriage = {
  label: { effort: "think", waits: "next", step: "Pick a cover", at: NOW - 3 * HOUR, from: NOW + 48 * HOUR },
};
const QUESTION = {
  id: "n-1",
  category: "needs-input",
  summary: "Which cover?",
  timestamp: NOW - 4 * HOUR,
  threadKey: "q-7",
  questId: "q-7",
  messageId: "m-1",
  done: false,
} as SessionNotification;
const RESULT = {
  ...QUESTION,
  id: "n-2",
  category: "review",
  summary: "The film is ready",
  timestamp: NOW - HOUR,
  messageId: "m-2",
} as SessionNotification;

/** A leader whose q-7 holds `notifications`, labelled by `triage`. */
function setLeader(
  notifications: SessionNotification[],
  triage: Record<string, AttentionTriage>,
  assistantOrder = true,
) {
  const entryId = syncedProjectionEntryId(LEADER_THREAD_TABS_PROJECTION, "leader");
  useStore.setState({
    assistantOrderEnabled: assistantOrder,
    sdkSessions: [
      { sessionId: "leader", state: "connected", cwd: "/repo", createdAt: 1, name: "Leader", isOrchestrator: true },
    ] as never,
    sessionNotifications: new Map([["leader", notifications]]),
    sessionAttention: new Map(),
    syncedProjectionKeys: new Set([entryId]),
    syncedProjectionValues: new Map([
      [entryId, { ...createLeaderThreadTabsProjectionValue({ tabs: [] }), triage }],
    ]) as never,
  });
}

/** What each surface says: the list's rows, the bell, Next's stops and the leader's tabs. */
function surfaces() {
  const { result, unmount } = renderHook(() => ({
    rows: useNextAttention().rows,
    count: useThreadsCount().count,
    leader: useSessionAttention("leader", []),
  }));
  const { rows, count, leader } = result.current;
  const tabs = groupThreads([], leader.rows);
  const seen = {
    rows: rows.map((row) => `${row.threadKey}:${row.section}`),
    count: count && `${count.count} ${count.kind}`,
    next: leader.next?.item.key ?? null,
    stops: walkedItems(leader.rows).length,
    tabs: Object.entries(tabs).flatMap(([id, chips]) => chips.map((chip) => `${id}:${chip.threadKey}`)),
  };
  act(() => unmount());
  return seen;
}

describe("useNextAttention: an unread result in a thread whose question is in Other", () => {
  it("is to read everywhere while the question is dated for later, and leaves the row in Other once read", () => {
    setLeader([QUESTION, RESULT], { "n-1": DATED });
    expect(surfaces()).toEqual({
      rows: ["q-7:read"],
      count: "1 unread",
      next: "unread:leader:n-2",
      // Only the result: the question can't be answered yet.
      stops: 1,
      tabs: ["new-results:q-7"],
    });
    setLeader([QUESTION, { ...RESULT, done: true }], { "n-1": DATED });
    expect(surfaces()).toEqual({ rows: ["q-7:else"], count: null, next: null, stops: 0, tabs: [] });
  });

  it("is under FYI when that is its label", () => {
    const fyi: AttentionTriage = { label: { effort: "fyi", waits: "none", step: "Live now", at: NOW, through: NOW } };
    setLeader([QUESTION, RESULT], { "n-1": DATED, "q-7": fyi });
    expect(surfaces()).toMatchObject({ rows: ["q-7:fyi"], count: "1 fyi", tabs: ["fyi:q-7"] });
  });

  it("is to read while the question waits on running work", () => {
    const notYet: AttentionTriage = { ...DATED, working: true };
    notYet.label = { effort: "think", waits: "not-yet", step: "Pick a cover", at: NOW };
    setLeader([QUESTION, RESULT], { "n-1": notYet });
    expect(surfaces()).toMatchObject({ rows: ["q-7:read"], count: "1 unread" });
  });

  it("still goes with a question the user can answer now, as one row and one stop", () => {
    setLeader([QUESTION, RESULT], {});
    expect(surfaces()).toMatchObject({ rows: ["q-7:turn"], count: "1 needs-input", stops: 1 });
    // Without the assistant order there is no Other to go to: the date changes nothing.
    setLeader([QUESTION, RESULT], { "n-1": DATED }, false);
    expect(surfaces()).toMatchObject({ rows: ["q-7:turn"], count: "1 needs-input", stops: 1 });
  });
});
