import { describe, expect, it } from "vitest";
import {
  LEADER_THREAD_TABS_DURATION_SUMMARY_OMITTED,
  LEADER_THREAD_TABS_PROJECTION_MAX_STATUS_SUMMARY_LENGTH,
  LEADER_THREAD_TABS_PROJECTION_MAX_TABS,
  applyLeaderThreadTabsProjectionPatch,
  createLeaderThreadTabsProjectionPatch,
  isLeaderThreadTabsProjectionValue,
  leaderThreadTabsProjectionEqual,
  reconcileLeaderThreadTabsProjectionValue,
  type LeaderThreadTabsProjectionValue,
} from "./leader-thread-tabs-projection.js";

function value(): LeaderThreadTabsProjectionValue {
  return {
    currentQuestStateVersion: 1,
    tabState: { version: 1 },
    tabs: [
      {
        threadKey: "q-1",
        questId: "q-1",
        title: "Active work",
        boardStatus: "WORKING",
        journey: {
          mode: "active",
          phaseIds: ["alignment", "work", "memory"],
          currentPhaseId: "work",
          activePhaseIndex: 1,
          phaseCount: 3,
          durationSummary: { phaseDurationsMs: [1_000], activePhaseStartedAt: 2_000 },
        },
        sourceLeaderSessionId: "leader-current",
        sourceRowCreatedAt: 10,
        workerSessionId: "worker-current",
        workerSessionNum: 42,
        ownership: "own",
        active: true,
        queued: false,
        proposed: false,
        neverStartedScheduled: false,
        completed: false,
        canClose: false,
        attention: {
          needsInput: true,
          mutedNeedsInput: false,
          reviewUnread: true,
          updatedAt: 9,
          changedAt: 9,
        },
        updatedAt: 10,
        groupChangedAt: 9,
      },
      {
        threadKey: "q-2",
        questId: "q-2",
        title: "Completed work",
        boardStatus: "MEMORY",
        journey: {
          mode: "active",
          phaseIds: ["alignment", "work", "memory"],
          currentPhaseId: "memory",
          activePhaseIndex: 2,
          phaseCount: 3,
          durationSummary: null,
        },
        sourceLeaderSessionId: null,
        sourceRowCreatedAt: null,
        workerSessionId: null,
        workerSessionNum: null,
        ownership: "own",
        active: false,
        queued: false,
        proposed: false,
        neverStartedScheduled: false,
        completed: true,
        canClose: true,
        attention: {
          needsInput: false,
          mutedNeedsInput: false,
          reviewUnread: false,
          updatedAt: 0,
          changedAt: 0,
        },
        updatedAt: 7,
        groupChangedAt: 7,
      },
    ],
    mainAttention: {
      needsInput: false,
      mutedNeedsInput: true,
      reviewUnread: false,
      updatedAt: 6,
      changedAt: 6,
    },
    threadStatuses: {
      "q-2": {
        kind: "waiting",
        label: "Thread Waiting",
        threadKey: "q-2",
        questId: "q-2",
        summary: "waiting on a reviewer",
        messageId: "assistant-2",
        timestamp: 7,
        updatedAt: 7,
      },
    },
    activePhaseSummary: [
      {
        label: "Work",
        count: 1,
        tone: "phase",
        color: "#123456",
        colorName: "blue",
      },
    ],
  };
}

describe("leader thread tabs projection wire contract", () => {
  it("accepts the bounded semantic tab state while rejecting malformed or oversized shapes", () => {
    const valid = value();
    expect(isLeaderThreadTabsProjectionValue(valid)).toBe(true);
    expect(isLeaderThreadTabsProjectionValue({ ...valid, tabState: null })).toBe(true);

    expect(
      isLeaderThreadTabsProjectionValue({
        ...valid,
        tabs: [valid.tabs[0], { ...valid.tabs[1]!, threadKey: valid.tabs[0]!.threadKey }],
      }),
    ).toBe(false);
    expect(
      isLeaderThreadTabsProjectionValue({
        ...valid,
        threadStatuses: {
          "q-2": {
            ...valid.threadStatuses["q-2"],
            summary: "x".repeat(LEADER_THREAD_TABS_PROJECTION_MAX_STATUS_SUMMARY_LENGTH + 1),
          },
        },
      }),
    ).toBe(false);
    expect(
      isLeaderThreadTabsProjectionValue({
        ...valid,
        tabs: Array.from({ length: LEADER_THREAD_TABS_PROJECTION_MAX_TABS + 1 }, (_, index) => ({
          ...valid.tabs[0]!,
          threadKey: `q-${index + 1}`,
          questId: `q-${index + 1}`,
        })),
      }),
    ).toBe(false);
    expect(
      isLeaderThreadTabsProjectionValue({
        ...valid,
        tabs: [
          {
            ...valid.tabs[0],
            journey: {
              ...valid.tabs[0]!.journey!,
              phaseIds: ["alignment", "work"],
            },
          },
          valid.tabs[1],
        ],
      }),
    ).toBe(false);
    const missingDurationSummary = structuredClone(valid);
    delete (missingDurationSummary.tabs[0]!.journey as Partial<NonNullable<(typeof valid.tabs)[0]["journey"]>>)
      .durationSummary;
    expect(isLeaderThreadTabsProjectionValue(missingDurationSummary)).toBe(false);

    const malformedDurationSummary = structuredClone(valid);
    malformedDurationSummary.tabs[0]!.journey!.durationSummary = {
      phaseDurationsMs: [1_000, null],
      activePhaseStartedAt: 2_000,
    };
    expect(isLeaderThreadTabsProjectionValue(malformedDurationSummary)).toBe(false);

    expect(
      isLeaderThreadTabsProjectionValue({
        ...valid,
        tabs: [{ ...valid.tabs[0], workerSessionNum: -1 }, valid.tabs[1]],
      }),
    ).toBe(false);
    expect(
      isLeaderThreadTabsProjectionValue({
        ...valid,
        currentQuestStateVersion: 2,
      }),
    ).toBe(false);
    expect(
      isLeaderThreadTabsProjectionValue({
        ...valid,
        tabs: [{ ...valid.tabs[0], neverStartedScheduled: "yes" }, valid.tabs[1]],
      }),
    ).toBe(false);
  });

  it("requires the full current-state payload atomically when version 1 is present", () => {
    const current = value();
    expect(isLeaderThreadTabsProjectionValue(current)).toBe(true);

    for (const key of [
      "sourceLeaderSessionId",
      "sourceRowCreatedAt",
      "workerSessionId",
      "workerSessionNum",
      "ownership",
    ] as const) {
      const missingIdentity = structuredClone(current);
      delete missingIdentity.tabs[0]![key];
      expect(isLeaderThreadTabsProjectionValue(missingIdentity), `missing ${key}`).toBe(false);
    }

    // Ownership is a closed set: null for non-quest threads, otherwise whose board holds the quest.
    for (const ownership of ["own", "other-leader", "off-board", null] as const) {
      const owned = structuredClone(current);
      owned.tabs[0] = { ...owned.tabs[0]!, ownership };
      expect(isLeaderThreadTabsProjectionValue(owned), `ownership ${ownership}`).toBe(true);
    }
    const unknownOwnership = structuredClone(current) as unknown as {
      tabs: Array<Record<string, unknown>>;
    };
    unknownOwnership.tabs[0]!.ownership = "someone";
    expect(isLeaderThreadTabsProjectionValue(unknownOwnership)).toBe(false);

    const missingPhaseIds = structuredClone(current);
    delete missingPhaseIds.tabs[0]!.journey!.phaseIds;
    expect(isLeaderThreadTabsProjectionValue(missingPhaseIds)).toBe(false);

    const nullIdentity = structuredClone(current);
    nullIdentity.tabs[0] = {
      ...nullIdentity.tabs[0]!,
      sourceLeaderSessionId: null,
      sourceRowCreatedAt: null,
      workerSessionId: null,
      workerSessionNum: null,
    };
    expect(isLeaderThreadTabsProjectionValue(nullIdentity)).toBe(true);

    const nullJourney = structuredClone(current);
    nullJourney.tabs[0]!.journey = null;
    expect(isLeaderThreadTabsProjectionValue(nullJourney)).toBe(true);

    const omittedTiming = structuredClone(current);
    omittedTiming.tabs[0]!.journey!.durationSummary = LEADER_THREAD_TABS_DURATION_SUMMARY_OMITTED;
    expect(isLeaderThreadTabsProjectionValue(omittedTiming)).toBe(true);

    const legacyStringSentinel = structuredClone(current);
    (legacyStringSentinel.tabs[0]!.journey as { durationSummary: unknown }).durationSummary = "omitted";
    expect(isLeaderThreadTabsProjectionValue(legacyStringSentinel)).toBe(false);
  });

  it("rejects unversioned or partial current-build payloads", () => {
    const unversioned = structuredClone(value()) as Partial<LeaderThreadTabsProjectionValue>;
    delete unversioned.currentQuestStateVersion;
    expect(isLeaderThreadTabsProjectionValue(unversioned)).toBe(false);

    for (const key of ["sourceLeaderSessionId", "sourceRowCreatedAt", "workerSessionId", "workerSessionNum"] as const) {
      const partial = structuredClone(value()) as unknown as { tabs: Array<Record<string, unknown>> };
      delete partial.tabs[0]![key];
      expect(isLeaderThreadTabsProjectionValue(partial), `missing ${key}`).toBe(false);
    }
  });

  it("distinguishes proposed from queued and preserves exact Waiting status semantics", () => {
    const proposed = value();
    proposed.tabs[0] = {
      ...proposed.tabs[0]!,
      active: false,
      proposed: true,
      boardStatus: "PROPOSED",
    };
    expect(isLeaderThreadTabsProjectionValue(proposed)).toBe(true);
    expect(proposed.tabs[0]).toMatchObject({ proposed: true, queued: false });
    expect(proposed.threadStatuses["q-2"]?.kind).toBe("waiting");
  });

  it("reuses unchanged slices, tabs, and statuses across a partial update", () => {
    const previous = value();
    const next = structuredClone(previous);
    next.tabs[0]!.attention = {
      ...next.tabs[0]!.attention,
      needsInput: false,
      updatedAt: 11,
    };
    next.tabs[0]!.updatedAt = 11;

    const reconciled = reconcileLeaderThreadTabsProjectionValue(previous, next);
    expect(reconciled).not.toBe(previous);
    expect(reconciled.tabState).toBe(previous.tabState);
    expect(reconciled.tabs).not.toBe(previous.tabs);
    expect(reconciled.tabs[0]).not.toBe(previous.tabs[0]);
    expect(reconciled.tabs[1]).toBe(previous.tabs[1]);
    expect(reconciled.mainAttention).toBe(previous.mainAttention);
    expect(reconciled.threadStatuses).toBe(previous.threadStatuses);
    expect(reconciled.activePhaseSummary).toBe(previous.activePhaseSummary);
    expect(leaderThreadTabsProjectionEqual(previous, reconciled)).toBe(false);

    const equal = reconcileLeaderThreadTabsProjectionValue(reconciled, structuredClone(reconciled));
    expect(equal).toBe(reconciled);
  });

  it("encodes a narrow status change as a field delta below the retained control payload", () => {
    const previous = value();
    const next = structuredClone(previous);
    next.threadStatuses["q-2"] = {
      ...next.threadStatuses["q-2"]!,
      summary: "changed bounded status",
      updatedAt: 8,
    };

    const patch = createLeaderThreadTabsProjectionPatch(previous, next);
    expect(patch).toEqual({ s: { "q-2": { summary: "changed bounded status", updatedAt: 8 } } });
    expect(applyLeaderThreadTabsProjectionPatch(previous, patch)).toEqual(next);

    const envelope = {
      type: "synced_projection_update",
      projection: "leader-thread-tabs",
      key: "leader",
      generation: "12345678-1234-1234-1234-123456789012",
      revision: 2,
      patch,
    };
    expect(new TextEncoder().encode(JSON.stringify(envelope)).byteLength).toBeLessThanOrEqual(236);
  });

  it("patches duration changes and explicit timing clears without projection churn", () => {
    const previous = value();
    const same = structuredClone(previous);
    expect(reconcileLeaderThreadTabsProjectionValue(previous, same)).toBe(previous);

    const advanced = structuredClone(previous);
    advanced.tabs[0]!.journey!.durationSummary = {
      phaseDurationsMs: [1_250],
      activePhaseStartedAt: 2_000,
    };
    const advancedPatch = createLeaderThreadTabsProjectionPatch(previous, advanced);
    expect(advancedPatch).toEqual({ t: { "q-1": advanced.tabs[0] } });
    expect(applyLeaderThreadTabsProjectionPatch(previous, advancedPatch)).toEqual(advanced);

    const omitted = structuredClone(advanced);
    omitted.tabs[0]!.journey!.durationSummary = LEADER_THREAD_TABS_DURATION_SUMMARY_OMITTED;
    const omittedPatch = createLeaderThreadTabsProjectionPatch(advanced, omitted);
    expect(omittedPatch).toEqual({ t: { "q-1": omitted.tabs[0] } });
    expect(applyLeaderThreadTabsProjectionPatch(advanced, omittedPatch)).toEqual(omitted);

    const cleared = structuredClone(omitted);
    cleared.tabs[0]!.journey!.durationSummary = null;
    const clearPatch = createLeaderThreadTabsProjectionPatch(omitted, cleared);
    expect(clearPatch).toEqual({ t: { "q-1": cleared.tabs[0] } });
    expect(applyLeaderThreadTabsProjectionPatch(omitted, clearPatch)).toEqual(cleared);
  });

  it("applies keyed tab add, remove, reorder, attention, status, and phase operations strictly", () => {
    const previous = value();
    const next = structuredClone(previous);
    next.tabs = [
      next.tabs[1]!,
      {
        ...next.tabs[0]!,
        threadKey: "q-4",
        questId: "q-4",
        title: "New current work",
        updatedAt: 12,
      },
    ];
    next.mainAttention = { ...next.mainAttention, mutedNeedsInput: false, updatedAt: 12 };
    delete next.threadStatuses["q-2"];
    next.activePhaseSummary = [{ label: "Memory", count: 1, tone: "phase" }];

    const patch = createLeaderThreadTabsProjectionPatch(previous, next);
    expect(patch).toEqual({
      t: { "q-1": null, "q-4": next.tabs[1] },
      o: ["q-2", "q-4"],
      a: next.mainAttention,
      s: { "q-2": null },
      p: next.activePhaseSummary,
    });
    expect(applyLeaderThreadTabsProjectionPatch(previous, patch)).toEqual(next);
  });

  it("treats a reminder-only change as a change and carries it in a patch", () => {
    // Setting or cancelling "Remind me later" changes nothing but the reminder map; the
    // server must still see a change and publish it, or browsers never learn of it.
    const previous = value();
    const next = { ...previous, threadReminders: { "q-1": { remindAt: 5_000, messageId: "m-1" } } };
    expect(leaderThreadTabsProjectionEqual(previous, next)).toBe(false);
    const patch = createLeaderThreadTabsProjectionPatch(previous, next);
    expect(patch).toEqual({ r: { "q-1": { remindAt: 5_000, messageId: "m-1" } } });
    expect(applyLeaderThreadTabsProjectionPatch(previous, patch)?.threadReminders).toEqual(next.threadReminders);
    // A plain thread's reminder is carried too.
    expect(
      isLeaderThreadTabsProjectionValue({ ...previous, threadReminders: { "topic:8df94bcb": { remindAt: 5_000 } } }),
    ).toBe(true);
    // Cancelling the last reminder sends an empty map.
    const cleared = createLeaderThreadTabsProjectionPatch(next, { ...next, threadReminders: {} });
    expect(applyLeaderThreadTabsProjectionPatch(next, cleared)?.threadReminders).toEqual({});
  });

  it("carries Your turn marks, for plain threads too, and their changes in a patch", () => {
    // The assistant marking a thread, Done, a snooze: each changes only the marks, and browsers must
    // still hear of it. Plain threads (`topic:<handle>`) carry marks like quests do.
    const previous = value();
    const marks = {
      "q-1": { note: "Choose a first game milestone", setAt: 100, messageId: "m-1" },
      "topic:8df94bcb": { note: "Decide on the scanner", setAt: 200, snoozedUntil: 9_000 },
    };
    const next = { ...previous, yourTurn: marks };
    expect(leaderThreadTabsProjectionEqual(previous, next)).toBe(false);
    const patch = createLeaderThreadTabsProjectionPatch(previous, next);
    expect(patch).toEqual({ m: marks });
    expect(applyLeaderThreadTabsProjectionPatch(previous, patch)?.yourTurn).toEqual(marks);
    const done = createLeaderThreadTabsProjectionPatch(next, { ...next, yourTurn: {} });
    expect(applyLeaderThreadTabsProjectionPatch(next, done)?.yourTurn).toEqual({});
  });

  it("carries the leader's running quests, for counts outside its tabs", () => {
    // The sessions panel's Topics mode counts running quests per topic for every leader, so the
    // quests in motion travel with the synced tab state, not only the open tabs.
    const previous = { ...value(), runningQuestIds: ["q-1"] };
    const next = { ...previous, runningQuestIds: ["q-1", "q-2"] };
    expect(leaderThreadTabsProjectionEqual(previous, next)).toBe(false);
    const patch = createLeaderThreadTabsProjectionPatch(previous, next);
    expect(patch).toEqual({ q: ["q-1", "q-2"] });
    expect(applyLeaderThreadTabsProjectionPatch(previous, patch)?.runningQuestIds).toEqual(["q-1", "q-2"]);
    expect(isLeaderThreadTabsProjectionValue({ ...previous, runningQuestIds: ["main"] })).toBe(false);
  });

  it("carries the Overview button's phase dots and patches them as a whole", () => {
    const previous = { ...value(), activePhaseDots: ["q-1:work"] };
    const next = { ...previous, activePhaseDots: ["q-1:memory"] };
    expect(leaderThreadTabsProjectionEqual(previous, next)).toBe(false);
    const patch = createLeaderThreadTabsProjectionPatch(previous, next);
    expect(patch).toEqual({ b: ["q-1:memory"] });
    expect(applyLeaderThreadTabsProjectionPatch(previous, patch)?.activePhaseDots).toEqual(["q-1:memory"]);
    // An equal list keeps the earlier value, so nothing redraws.
    expect(leaderThreadTabsProjectionEqual(previous, { ...previous, activePhaseDots: ["q-1:work"] })).toBe(true);
    expect(isLeaderThreadTabsProjectionValue({ ...previous, activePhaseDots: ["main:work"] })).toBe(false);
  });

  it("rejects malformed patches and omits no-op patches", () => {
    const previous = value();
    expect(applyLeaderThreadTabsProjectionPatch(previous, { s: { "q-2": { unknown: true } } })).toBeUndefined();
    expect(applyLeaderThreadTabsProjectionPatch(previous, { o: ["q-1"] })).toBeUndefined();
    expect(applyLeaderThreadTabsProjectionPatch(previous, { t: { "q-bad": { threadKey: "q-bad" } } })).toBeUndefined();
    expect(createLeaderThreadTabsProjectionPatch(previous, structuredClone(previous))).toBeUndefined();
  });

  it("retains required current-build authority through reconciliation", () => {
    const previous = value();
    const current = structuredClone(previous);
    current.mainAttention = { ...current.mainAttention, updatedAt: 7 };

    const reconciled = reconcileLeaderThreadTabsProjectionValue(previous, current);
    expect(reconciled).not.toBe(previous);
    expect(reconciled.currentQuestStateVersion).toBe(1);
    expect(reconciled.tabs).toBe(previous.tabs);
  });

  it("treats current phase sequences and participant identity as semantic visual changes", () => {
    const previous = value();
    const next = structuredClone(previous);
    next.tabs[0] = {
      ...next.tabs[0]!,
      sourceLeaderSessionId: "leader-next",
      sourceRowCreatedAt: 20,
      workerSessionId: "worker-next",
      workerSessionNum: 43,
      journey: {
        ...next.tabs[0]!.journey!,
        phaseIds: ["alignment", "work", "user-checkpoint", "memory"],
        activePhaseIndex: 1,
        phaseCount: 4,
      },
    };

    expect(leaderThreadTabsProjectionEqual(previous, next)).toBe(false);
    const reconciled = reconcileLeaderThreadTabsProjectionValue(previous, next);
    expect(reconciled.tabs[0]).not.toBe(previous.tabs[0]);
    expect(reconciled.tabs[1]).toBe(previous.tabs[1]);
  });

  it("treats the scheduled activation-history distinction as a semantic visual change", () => {
    const previous = value();
    previous.tabs[0] = {
      ...previous.tabs[0]!,
      active: false,
      queued: true,
      canClose: true,
      neverStartedScheduled: false,
    };
    const next = structuredClone(previous);
    next.tabs[0]!.neverStartedScheduled = true;

    expect(leaderThreadTabsProjectionEqual(previous, next)).toBe(false);
    const reconciled = reconcileLeaderThreadTabsProjectionValue(previous, next);
    expect(reconciled.tabs[0]).not.toBe(previous.tabs[0]);
    expect(reconciled.tabs[1]).toBe(previous.tabs[1]);
  });
});
