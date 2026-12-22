import { describe, expect, it } from "vitest";
import type { SdkSessionInfo, SessionNotification } from "../types.js";
import { getGlobalMutedNeedsInputEntries, getGlobalNeedsInputEntries } from "./global-needs-input.js";

function sdk(sessionId: string, overrides: Partial<SdkSessionInfo> = {}): SdkSessionInfo {
  return {
    sessionId,
    createdAt: 1,
    cwd: "/repo",
    state: "connected",
    ...overrides,
  };
}

function needsInputNotification(overrides: Partial<SessionNotification> = {}): SessionNotification {
  return {
    id: "n1",
    category: "needs-input",
    summary: "Needs input",
    timestamp: 1000,
    messageId: null,
    done: false,
    ...overrides,
  };
}

function entriesFor({
  sdkSessions,
  sessionNotifications,
}: {
  sdkSessions: SdkSessionInfo[];
  sessionNotifications: Map<string, SessionNotification[]>;
}) {
  return getGlobalNeedsInputEntries({
    sdkSessions,
    sessionNotifications,
  });
}

describe("getGlobalNeedsInputEntries", () => {
  it("ignores cached needs-input notifications when a fresh session summary says none are active", () => {
    // The global aggregate can have a full cached inbox from an earlier fetch.
    // A newer lightweight session summary is authoritative for whether that
    // cache is still allowed to drive the top-bar count and popover.
    const entries = entriesFor({
      sdkSessions: [
        sdk("s1", {
          notificationUrgency: null,
          activeNotificationCount: 0,
          activeNeedsInputNotificationCount: 0,
          notificationStatusVersion: 5,
          notificationStatusUpdatedAt: 5000,
        }),
      ],
      sessionNotifications: new Map([["s1", [needsInputNotification()]]]),
    });

    expect(entries).toEqual([]);
  });

  it("ignores stale needs-input cache when a fresh session summary has only review notifications", () => {
    const entries = entriesFor({
      sdkSessions: [
        sdk("s1", {
          notificationUrgency: "review",
          activeNotificationCount: 1,
          activeNeedsInputNotificationCount: 0,
          activeReviewNotificationCount: 1,
          notificationStatusVersion: 6,
        }),
      ],
      sessionNotifications: new Map([["s1", [needsInputNotification()]]]),
    });

    expect(entries).toEqual([]);
  });

  it("keeps genuinely active needs-input notifications visible", () => {
    const active = needsInputNotification({ id: "active" });
    const entries = entriesFor({
      sdkSessions: [
        sdk("s1", {
          notificationUrgency: "needs-input",
          activeNotificationCount: 1,
          activeNeedsInputNotificationCount: 1,
          notificationStatusVersion: 7,
        }),
      ],
      sessionNotifications: new Map([["s1", [active]]]),
    });

    expect(entries.map((entry) => entry.notification.id)).toEqual(["active"]);
  });

  it("excludes muted needs-input notifications from the active global queue", () => {
    // Muted prompts are still unresolved, but they belong in the secondary Muted backlog.
    const entries = entriesFor({
      sdkSessions: [
        sdk("s1", {
          notificationUrgency: null,
          activeNotificationCount: 0,
          activeNeedsInputNotificationCount: 0,
          mutedNeedsInputNotificationCount: 1,
          notificationStatusVersion: 8,
        }),
      ],
      sessionNotifications: new Map([["s1", [needsInputNotification({ id: "muted", muted: true })]]]),
    });

    expect(entries).toEqual([]);
  });

  it("returns muted unresolved needs-input notifications for the muted backlog", () => {
    // The muted backlog is discoverable separately from the active attention queue.
    const muted = needsInputNotification({ id: "muted", muted: true });
    const entries = getGlobalMutedNeedsInputEntries({
      sdkSessions: [
        sdk("s1", {
          notificationUrgency: null,
          activeNotificationCount: 0,
          activeNeedsInputNotificationCount: 0,
          mutedNeedsInputNotificationCount: 1,
          notificationStatusVersion: 9,
        }),
      ],
      sessionNotifications: new Map([["s1", [muted, needsInputNotification({ id: "active" })]]]),
    });

    expect(entries.map((entry) => entry.notification.id)).toEqual(["muted"]);
  });

  it("leaves out prompts from herded worker and reviewer sessions, active or muted", () => {
    // Herded sessions ask their leader, not the user, so their prompts must not reach
    // the user's bell, tab title or Next. Leaders and independent sessions still count.
    const sessionNotifications = new Map([
      ["leader", [needsInputNotification({ id: "leader-ask" })]],
      ["solo", [needsInputNotification({ id: "solo-ask" })]],
      [
        "worker",
        [needsInputNotification({ id: "worker-ask" }), needsInputNotification({ id: "worker-muted", muted: true })],
      ],
    ]);
    const sdkSessions = [sdk("leader", { isOrchestrator: true }), sdk("solo"), sdk("worker", { herdedBy: "leader" })];
    // A batch item or council member asks its batch's owner.
    sdkSessions.push(
      sdk("item", {
        batchItem: {
          batchId: "b-1",
          batchName: "sweep",
          itemKey: "one",
          ownerSessionId: "solo",
          questId: "q-1",
          worktree: false,
        },
      }),
    );
    sessionNotifications.set("item", [needsInputNotification({ id: "item-ask" })]);

    expect(
      entriesFor({ sdkSessions, sessionNotifications })
        .map((entry) => entry.notification.id)
        .sort(),
    ).toEqual(["leader-ask", "solo-ask"]);
    expect(getGlobalMutedNeedsInputEntries({ sdkSessions, sessionNotifications })).toEqual([]);
  });
});
